import { useState, type ChangeEvent, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  apiFormData,
  type AuditItem,
  type BackupItem,
  type FeedItem,
  type Group,
} from "../../api";
import { Badge, Button, Input, Select } from "../ui";
import { formatDate } from "../followings/helpers";

function errText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : fallback;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function FeedsManagementSection() {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [groupId, setGroupId] = useState("");
  const [maxItems, setMaxItems] = useState("50");
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [error, setError] = useState("");

  const feedsQuery = useQuery({
    queryKey: ["feeds"],
    queryFn: () => api<FeedItem[]>("/feeds"),
  });

  const groupsQuery = useQuery({
    queryKey: ["groups"],
    queryFn: () => api<Group[]>("/groups"),
  });

  const createMutation = useMutation({
    mutationFn: () =>
      api<FeedItem>("/feeds", {
        method: "POST",
        body: {
          name: name.trim(),
          group_id: groupId ? Number(groupId) : null,
          max_items: Math.max(5, Math.min(200, Number(maxItems) || 50)),
        },
      }),
    onSuccess: () => {
      setName("");
      setGroupId("");
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["feeds"] });
    },
    onError: (err) => setError(errText(err, "创建订阅源失败")),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api(`/feeds/${id}`, { method: "DELETE" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["feeds"] }),
    onError: (err) => setError(errText(err, "删除订阅源失败")),
  });

  function handleCreate(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    createMutation.mutate();
  }

  async function copyUrl(feed: FeedItem) {
    const url = `${window.location.origin}/feed/${feed.token}.xml`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(feed.id);
      window.setTimeout(() => setCopiedId(null), 2000);
    } catch {
      window.prompt("复制订阅地址：", url);
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <form className="flex flex-wrap items-end gap-2" onSubmit={handleCreate}>
        <label className="flex flex-col gap-1 text-xs text-slate-400 flex-1 min-w-[160px]">
          订阅源名称
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：全部重要 UP / 科技数码源"
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          限定分组
          <Select value={groupId} onChange={(e) => setGroupId(e.target.value)} className="min-w-[140px]">
            <option value="">全部已关注 UP</option>
            {(groupsQuery.data ?? []).map((g) => (
              <option key={g.id} value={String(g.id)}>
                {g.name}
              </option>
            ))}
          </Select>
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400 w-24">
          条数上限
          <Input
            type="number"
            min={5}
            max={200}
            value={maxItems}
            onChange={(e) => setMaxItems(e.target.value)}
          />
        </label>
        <Button type="submit" variant="primary" disabled={createMutation.isPending || !name.trim()}>
          {createMutation.isPending ? "创建中…" : "新建订阅源"}
        </Button>
      </form>

      {error && (
        <p className="text-xs text-red-400" role="alert">
          {error}
        </p>
      )}

      {(feedsQuery.data ?? []).length === 0 ? (
        <p className="text-xs text-slate-500">暂无 Atom 订阅源，创建后可直接添加至任意 RSS 阅读器。</p>
      ) : (
        <div className="space-y-2">
          {(feedsQuery.data ?? []).map((f) => (
            <div
              key={f.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/45 px-3 py-2 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-medium text-slate-200">{f.name}</span>
                  <Badge tone="info">{f.group_name ?? "全部关注"}</Badge>
                  <span className="text-slate-500">上限 {f.max_items} 条</span>
                </div>
                <p className="text-slate-500 font-mono truncate mt-0.5">
                  {window.location.origin}/feed/{f.token}.xml
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <Button variant="subtle" className="text-xs py-1 px-2.5" onClick={() => void copyUrl(f)}>
                  {copiedId === f.id ? "已复制 ✓" : "复制链接"}
                </Button>
                <a
                  href={`/feed/${f.token}.xml`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-2.5 py-1 rounded-[var(--lumi-radius-sm)] border border-slate-700 text-slate-300 hover:bg-white/5"
                >
                  打开
                </a>
                <Button
                  variant="ghost"
                  className="text-xs py-1 px-2 text-red-300"
                  disabled={deleteMutation.isPending}
                  onClick={() => {
                    if (window.confirm(`确认删除订阅源「${f.name}」？原 Token 链接将立即失效。`)) {
                      deleteMutation.mutate(f.id);
                    }
                  }}
                >
                  删除
                </Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function BackupsManagementSection() {
  const queryClient = useQueryClient();
  const [note, setNote] = useState("");
  const [statusMsg, setStatusMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const backupsQuery = useQuery({
    queryKey: ["system-backups"],
    queryFn: () => api<BackupItem[]>("/system/backups"),
  });

  const createMutation = useMutation({
    mutationFn: () => api<BackupItem>("/system/backups", { method: "POST", query: { note: note.trim() || undefined } }),
    onSuccess: (row) => {
      setNote("");
      setStatusMsg({ ok: true, text: `已创建数据库备份：${row.filename}` });
      void queryClient.invalidateQueries({ queryKey: ["system-backups"] });
    },
    onError: (err) => setStatusMsg({ ok: false, text: errText(err, "备份失败") }),
  });

  const restoreMutation = useMutation({
    mutationFn: (file: File) => {
      const fd = new FormData();
      fd.append("file", file);
      return apiFormData<{ ok: boolean; message: string }>("/system/backups/restore", fd);
    },
    onSuccess: (res) => {
      setStatusMsg({ ok: true, text: res.message || "数据库已恢复" });
      void queryClient.invalidateQueries();
    },
    onError: (err) => setStatusMsg({ ok: false, text: errText(err, "恢复数据库失败") }),
  });

  function onRestoreFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (
      window.confirm(
        `确认用备份文件「${file.name}」覆盖当前数据库？系统会先自动保存当前数据库快照为 .before-restore.db。`,
      )
    ) {
      restoreMutation.mutate(file);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-xs text-slate-400 flex-1 min-w-[180px]">
          备份备注（可选）
          <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：大规模整理前备份" />
        </label>
        <Button variant="primary" disabled={createMutation.isPending} onClick={() => createMutation.mutate()}>
          {createMutation.isPending ? "备份中…" : "立即创建备份"}
        </Button>
        <label className="px-3 py-1.5 rounded-[var(--lumi-radius-sm)] text-sm border border-slate-700 text-slate-200 hover:bg-white/5 cursor-pointer">
          {restoreMutation.isPending ? "恢复中…" : "从 .db 文件恢复…"}
          <input type="file" accept=".db,.sqlite,.sqlite3" className="hidden" onChange={onRestoreFile} />
        </label>
      </div>

      {statusMsg && (
        <p className={`text-xs ${statusMsg.ok ? "text-emerald-300" : "text-red-400"}`} role="status">
          {statusMsg.text}
        </p>
      )}

      {(backupsQuery.data ?? []).length === 0 ? (
        <p className="text-xs text-slate-500">暂无备份记录（系统每日 03:00 UTC 也会自动创建定时快照）。</p>
      ) : (
        <div className="space-y-1.5 max-h-60 overflow-y-auto">
          {(backupsQuery.data ?? []).map((b) => (
            <div
              key={b.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/45 px-3 py-2 text-xs"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-slate-200 truncate">{b.filename}</span>
                  <Badge tone={b.kind === "scheduled" ? "info" : "ok"}>
                    {b.kind === "scheduled" ? "定时" : "手动"}
                  </Badge>
                  <span className="text-slate-500 tabular-nums">{formatBytes(b.size_bytes)}</span>
                </div>
                <p className="text-slate-500 mt-0.5">
                  {formatDate(b.created_at)}
                  {b.note ? ` · ${b.note}` : ""}
                </p>
              </div>
              <a
                href={`/api/v1/system/backups/${b.id}/download`}
                className="px-2.5 py-1 rounded-[var(--lumi-radius-sm)] border border-slate-700 text-indigo-300 hover:bg-white/5"
              >
                下载
              </a>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function AuditLogSection() {
  const auditQuery = useQuery({
    queryKey: ["system-audit"],
    queryFn: () => api<AuditItem[]>("/system/audit", { query: { page: 1, page_size: 40 } }),
  });

  const rows = auditQuery.data ?? [];
  return (
    <div className="space-y-2 text-xs">
      {rows.length === 0 ? (
        <p className="text-slate-500">暂无审计日志记录。</p>
      ) : (
        <div className="overflow-x-auto max-h-72 overflow-y-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="text-slate-400 border-b border-slate-800">
                <th className="py-1.5 px-2">时间（上海）</th>
                <th className="py-1.5 px-2">操作人</th>
                <th className="py-1.5 px-2">动作</th>
                <th className="py-1.5 px-2">详情</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-800/50 hover:bg-white/[0.02]">
                  <td className="py-1.5 px-2 whitespace-nowrap text-slate-400 tabular-nums">{formatDate(r.at)}</td>
                  <td className="py-1.5 px-2 whitespace-nowrap text-slate-300">{r.actor}</td>
                  <td className="py-1.5 px-2 whitespace-nowrap font-mono text-indigo-300">{r.action}</td>
                  <td className="py-1.5 px-2 text-slate-500 truncate max-w-[320px]" title={r.detail_json ?? ""}>
                    {r.entity_type ? `${r.entity_type}${r.entity_id ? `#${r.entity_id}` : ""} ` : ""}
                    {r.detail_json ?? ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function AccountSecuritySection() {
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const infoQuery = useQuery({
    queryKey: ["system-info"],
    queryFn: () =>
      api<{ version: string; app_env: string; demo_mode: boolean; scheduler_enabled: boolean }>("/system/info"),
  });

  const pwdMutation = useMutation({
    mutationFn: () =>
      api("/auth/change-password", {
        method: "POST",
        body: { old_password: oldPassword, new_password: newPassword },
      }),
    onSuccess: () => {
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setMsg({ ok: true, text: "管理员密码已更新" });
    },
    onError: (err) => setMsg({ ok: false, text: errText(err, "修改密码失败") }),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    if (newPassword.length < 8) {
      setMsg({ ok: false, text: "新密码长度至少 8 位" });
      return;
    }
    if (newPassword !== confirmPassword) {
      setMsg({ ok: false, text: "两次输入的新密码不一致" });
      return;
    }
    pwdMutation.mutate();
  }

  return (
    <div className="space-y-4 text-sm">
      {infoQuery.data && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400 pb-3 border-b border-slate-800">
          <span>系统版本：v{infoQuery.data.version}</span>
          <span>· 环境：{infoQuery.data.app_env}</span>
          <span>· 后台调度器：{infoQuery.data.scheduler_enabled ? "已启用" : "未启用"}</span>
        </div>
      )}

      <form className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end" onSubmit={submit}>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          当前密码
          <Input
            type="password"
            value={oldPassword}
            onChange={(e) => setOldPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          新密码（至少 8 位）
          <Input
            type="password"
            minLength={8}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-slate-400">
          确认新密码
          <Input
            type="password"
            minLength={8}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            autoComplete="new-password"
            required
          />
        </label>
        <div className="sm:col-span-3 flex items-center gap-3">
          <Button type="submit" variant="primary" disabled={pwdMutation.isPending}>
            {pwdMutation.isPending ? "更新中…" : "修改管理员密码"}
          </Button>
          {msg && (
            <span className={`text-xs ${msg.ok ? "text-emerald-300" : "text-red-400"}`} role="status">
              {msg.text}
            </span>
          )}
        </div>
      </form>
    </div>
  );
}
