import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import QRCode from "qrcode";
import { api, ApiError } from "../api";
import { Badge, Button, Card, ErrorState, Modal, Spinner } from "./ui";
import { formatDate, normalizeMediaUrl } from "./followings/helpers";

export interface BilibiliAccount {
  login_status: string;
  mid: number | null;
  uname: string | null;
  avatar: string | null;
  cookie_updated_at: string | null;
  risk_flag: boolean;
  cookie_masked: string;
}

interface QrStartOut {
  qrcode_key: string;
  qr_url: string;
  expires_at: string;
}

interface QrPollOut {
  status: "waiting" | "scanned" | "confirmed" | "expired";
  account?: BilibiliAccount | null;
}

type QrPhase = "starting" | "waiting" | "scanned" | "confirmed" | "expired" | "failed";

const PHASE_TEXT: Record<QrPhase, string> = {
  starting: "正在获取二维码…",
  waiting: "请使用哔哩哔哩 App 扫描二维码",
  scanned: "已扫描，请在手机上确认登录",
  confirmed: "登录成功，正在刷新数据…",
  expired: "二维码已过期",
  failed: "二维码获取失败",
};

function QrLoginModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [phase, setPhase] = useState<QrPhase>("starting");
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrcodeKey, setQrcodeKey] = useState<string | null>(null);
  const [error, setError] = useState("");

  const start = useCallback(async () => {
    setPhase("starting");
    setQrDataUrl(null);
    setQrcodeKey(null);
    setError("");
    try {
      const res = await api<QrStartOut>("/bilibili/qr/start", { method: "POST" });
      const dataUrl = await QRCode.toDataURL(res.qr_url, { margin: 2, width: 220 });
      setQrDataUrl(dataUrl);
      setQrcodeKey(res.qrcode_key);
      setPhase("waiting");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "获取二维码失败，请重试");
      setPhase("failed");
    }
  }, []);

  useEffect(() => {
    if (open) void start();
    else {
      setPhase("starting");
      setQrDataUrl(null);
      setQrcodeKey(null);
      setError("");
    }
  }, [open, start]);

  useEffect(() => {
    if (!open || !qrcodeKey || phase === "confirmed" || phase === "expired" || phase === "failed") return;
    let stopped = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await api<QrPollOut>("/bilibili/qr/poll", { query: { qrcode_key: qrcodeKey } });
        if (stopped) return;
        if (res.status === "confirmed") {
          setPhase("confirmed");
          await queryClient.invalidateQueries();
          window.setTimeout(onClose, 800);
        } else if (res.status === "expired") {
          setPhase("expired");
        } else if (res.status === "scanned") {
          setPhase("scanned");
        }
      } catch {
        // retry next tick
      }
    }, 2000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [open, qrcodeKey, phase, queryClient, onClose]);

  return (
    <Modal open={open} title="扫码登录哔哩哔哩" onClose={onClose}>
      <div className="flex flex-col items-center gap-3 py-2">
        {qrDataUrl ? (
          <img src={qrDataUrl} alt="登录二维码" width={220} height={220} className="rounded-xl bg-white p-2 shadow-sm" />
        ) : phase === "starting" ? (
          <Spinner label="正在获取二维码…" />
        ) : (
          <div
            aria-hidden="true"
            className="w-[220px] h-[220px] rounded-xl bg-slate-900/70 flex items-center justify-center text-slate-500 text-sm"
          >
            无二维码
          </div>
        )}
        <p className="text-sm" role="status" aria-live="polite">
          {phase === "failed" ? (
            <span className="text-red-400">{error || PHASE_TEXT.failed}</span>
          ) : phase === "expired" || phase === "confirmed" ? (
            <span className={phase === "confirmed" ? "text-emerald-300" : "text-amber-300"}>{PHASE_TEXT[phase]}</span>
          ) : (
            <span className="text-slate-400">{PHASE_TEXT[phase]}</span>
          )}
        </p>
        {phase === "expired" && (
          <Button variant="primary" onClick={() => void start()} aria-label="重新获取二维码">
            重新获取
          </Button>
        )}
        <p className="text-xs text-slate-500 text-center">
          扫码确认后仅在本地数据库保存 B 站 Cookie，不会上传第三方服务器。
        </p>
      </div>
    </Modal>
  );
}

function CookieLoginModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [cookieText, setCookieText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setCookieText("");
      setError("");
      setBusy(false);
    }
  }, [open]);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setCookieText(typeof reader.result === "string" ? reader.result : "");
      setError("");
    };
    reader.readAsText(file);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!cookieText.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api("/bilibili/cookie", { method: "POST", body: { cookie: cookieText } });
      setCookieText("");
      await queryClient.invalidateQueries();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "保存 Cookie 失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="导入 B 站 Cookie" onClose={onClose}>
      <form className="space-y-3" onSubmit={submit}>
        <p className="text-xs text-slate-400 leading-relaxed">
          支持粘贴请求头 <code>SESSDATA=...; bili_jct=...</code>、JSON 或浏览器导出的 Netscape{" "}
          <code>cookies.txt</code>。系统会在内存中自动丢弃非 <code>bilibili.com</code> 域名的条目，仅加密保存在本地数据库。
        </p>
        <div>
          <label className="inline-flex items-center gap-2 text-xs text-indigo-300 cursor-pointer hover:underline">
            <span>从本地文件读取 cookies.txt</span>
            <input type="file" accept=".txt,.json,text/plain" className="hidden" onChange={handleFileChange} />
          </label>
        </div>
        <label className="block text-xs text-slate-400">
          Cookie 内容（至少包含 SESSDATA，建议包含 bili_jct 与 DedeUserID）
          <textarea
            rows={5}
            value={cookieText}
            onChange={(e) => setCookieText(e.target.value)}
            placeholder="SESSDATA=...; bili_jct=...; DedeUserID=..."
            className="mt-1.5 w-full bg-slate-900/75 border border-slate-700/80 rounded-[var(--lumi-radius-sm)] px-3 py-2 text-xs font-mono outline-none focus:border-indigo-400"
            required
          />
        </label>
        {error && (
          <p className="text-xs text-red-400" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !cookieText.trim()}>
            {busy ? "验证并保存中…" : "验证并保存"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

const LOGIN_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "danger" }> = {
  active: { label: "已登录", tone: "ok" },
  none: { label: "未登录", tone: "danger" },
  expired: { label: "已过期", tone: "warn" },
  risk: { label: "风控受限", tone: "warn" },
};

export function BiliAccountCard() {
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["bilibili-account"],
    queryFn: () => api<BilibiliAccount>("/bilibili/account"),
  });
  const [qrOpen, setQrOpen] = useState(false);
  const [cookieOpen, setCookieOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const closeQr = useCallback(() => setQrOpen(false), []);
  const closeCookie = useCallback(() => setCookieOpen(false), []);

  const verifyMutation = useMutation({
    mutationFn: () => api<BilibiliAccount>("/bilibili/account/verify", { method: "POST" }),
    onSuccess: (acct) => {
      setNote(acct.login_status === "active" ? "Cookie 状态有效" : "Cookie 已失效，请重新登录");
      void queryClient.invalidateQueries({ queryKey: ["bilibili-account"] });
      void queryClient.invalidateQueries({ queryKey: ["system-stats"] });
    },
    onError: (err) => setNote(err instanceof ApiError ? err.message : "检测失败"),
  });

  const logoutMutation = useMutation({
    mutationFn: () => api<BilibiliAccount>("/bilibili/logout", { method: "POST" }),
    onSuccess: () => {
      setNote("已清除本地保存的 B 站登录凭据");
      void queryClient.invalidateQueries({ queryKey: ["bilibili-account"] });
      void queryClient.invalidateQueries({ queryKey: ["system-stats"] });
    },
  });

  const status = data ? (LOGIN_STATUS[data.login_status] ?? { label: data.login_status, tone: "warn" as const }) : null;
  const loggedIn = data?.login_status === "active";

  return (
    <Card className="flex flex-col justify-between gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold">B 站账号</h2>
            {status && <Badge tone={status.tone}>{status.label}</Badge>}
            {data?.risk_flag && <Badge tone="warn">风控风险</Badge>}
          </div>
          {isLoading && <Spinner label="正在获取账号信息…" />}
          {error && <ErrorState message={error instanceof Error ? error.message : String(error)} />}
          {data && (
            <div className="mt-3 flex items-center gap-3 min-w-0">
              {loggedIn ? (
                <>
                  <AccountAvatar avatar={data.avatar ?? ""} uname={data.uname ?? ""} />
                  <div className="min-w-0 text-sm">
                    <p className="font-medium truncate">{data.uname ?? "未知用户"}</p>
                    <p className="text-xs text-slate-500 truncate">
                      MID {data.mid ?? "—"} · 更新于 {formatDate(data.cookie_updated_at)}
                    </p>
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-400 leading-relaxed">
                  尚未绑定有效的 B 站凭据，扫码或导入 Cookie 后即可同步关注列表、近期投稿与观看历史。
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80">
        {!loggedIn ? (
          <>
            <Button variant="primary" onClick={() => setQrOpen(true)} aria-label="扫码登录哔哩哔哩">
              扫码登录
            </Button>
            <Button variant="subtle" onClick={() => setCookieOpen(true)}>
              导入 Cookie
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="subtle"
              onClick={() => verifyMutation.mutate()}
              disabled={verifyMutation.isPending}
            >
              {verifyMutation.isPending ? "检测中…" : "检测状态"}
            </Button>
            <Button variant="ghost" onClick={() => setCookieOpen(true)}>
              更新 Cookie
            </Button>
            <Button variant="ghost" onClick={() => setQrOpen(true)}>
              重新扫码
            </Button>
            <Button
              variant="ghost"
              className="ml-auto text-slate-400 hover:text-red-300"
              disabled={logoutMutation.isPending}
              onClick={() => {
                if (window.confirm("确认清除本地保存的 B 站 Cookie？（不会影响已同步的本地数据）")) {
                  logoutMutation.mutate();
                }
              }}
            >
              退出 B 站
            </Button>
          </>
        )}
        {note && (
          <span className="text-xs text-slate-400 w-full mt-0.5" role="status">
            {note}
          </span>
        )}
      </div>

      <QrLoginModal open={qrOpen} onClose={closeQr} />
      <CookieLoginModal open={cookieOpen} onClose={closeCookie} />
    </Card>
  );
}

function AccountAvatar({ avatar, uname }: { avatar: string; uname: string }) {
  const safeAvatar = normalizeMediaUrl(avatar);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setHidden(false);
  }, [safeAvatar]);

  if (hidden || !safeAvatar) {
    return (
      <span
        aria-hidden="true"
        className="w-10 h-10 rounded-full bg-indigo-500/20 flex items-center justify-center font-medium text-indigo-300 shrink-0"
      >
        {uname.slice(0, 1) || "?"}
      </span>
    );
  }
  return (
    <img
      src={safeAvatar}
      alt=""
      width={40}
      height={40}
      referrerPolicy="no-referrer"
      onError={() => setHidden(true)}
      className="w-10 h-10 rounded-full object-cover shrink-0 ring-1 ring-white/10"
    />
  );
}
