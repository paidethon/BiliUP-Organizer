import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type StatsSummary, type SyncRun } from "../api";
import { useAuth } from "../auth";
import { Badge, Button, Card, ErrorState, Spinner } from "../components/ui";
import { BiliAccountCard } from "../components/bili";
import { NativeSyncCard } from "../components/dashboard/NativeSyncCard";
import { formatDate, relativeTime } from "../components/followings/helpers";

const LOGIN_BADGE: Record<string, { label: string; tone: "ok" | "warn" | "danger" }> = {
  active: { label: "已登录", tone: "ok" },
  none: { label: "未登录", tone: "danger" },
  expired: { label: "登录过期", tone: "warn" },
  risk: { label: "风控受限", tone: "warn" },
};

const SYNC_KIND_LABEL: Record<string, string> = {
  full: "完整同步",
  followings: "关注与近期投稿",
  watch_history: "观看历史",
  native_groups: "刷新原生分组",
  native_push: "推送原生分组",
  native_incremental: "定时增量推送",
  native_overwrite: "重建托管分组",
};

export default function Dashboard() {
  const { demoMode } = useAuth();
  const queryClient = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["system-stats"],
    queryFn: () => api<StatsSummary>("/system/stats"),
  });

  const recentRunsQuery = useQuery({
    queryKey: ["dashboard-sync-runs"],
    queryFn: () => api<SyncRun[]>("/bilibili/sync/runs", { query: { limit: 5 } }),
  });

  const [runId, setRunId] = useState<number | null>(null);
  const [syncNote, setSyncNote] = useState<{ ok: boolean; text: string } | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    if (runId == null) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const runs = await api<SyncRun[]>("/bilibili/sync/runs", { query: { limit: 8 } });
        if (cancelled) return;
        const mine = runs.find((r) => r.id === runId);
        if (mine) {
          if (mine.status === "success") {
            const skipped = mine.stats && typeof mine.stats.skipped === "string" ? mine.stats.skipped : null;
            if (skipped === "not_logged_in") {
              setSyncNote({ ok: false, text: "尚未登录 B 站账号，请先扫码或导入 Cookie 后再同步" });
            } else {
              setSyncNote({ ok: true, text: "同步完成（关注、投稿与观看历史已更新）" });
            }
            setRunId(null);
            void queryClient.invalidateQueries();
            return;
          }
          if (mine.status === "failed") {
            setSyncNote({ ok: false, text: `同步失败：${mine.error ?? "未知错误"}` });
            setRunId(null);
            void queryClient.invalidateQueries({ queryKey: ["dashboard-sync-runs"] });
            return;
          }
        }
      } catch {
        /* transient poll error: keep waiting */
      }
      if (!cancelled) {
        timerRef.current = window.setTimeout(() => void poll(), 2500);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, [runId, queryClient]);

  const syncMutation = useMutation({
    mutationFn: (kind: "full" | "followings" | "watch_history") =>
      api<SyncRun>("/bilibili/sync/run", { method: "POST", body: { kind } }),
    onSuccess: (res) => {
      if (res.status === "success") {
        setSyncNote({ ok: true, text: "同步已完成" });
        void queryClient.invalidateQueries();
      } else {
        setRunId(res.id);
      }
    },
    onError: (err) => {
      setRunId(null);
      setSyncNote({
        ok: false,
        text: err instanceof ApiError ? err.message : "启动同步失败",
      });
    },
  });
  const syncing = syncMutation.isPending || runId != null;

  const loginBadge = data
    ? (LOGIN_BADGE[data.login_status] ?? { label: data.login_status, tone: "warn" as const })
    : null;

  const statCards = data
    ? [
        {
          label: "总 UP 数",
          value: String(data.total_ups),
          hint: `已分组 ${data.grouped_ups}（${data.total_ups ? Math.round((data.grouped_ups / data.total_ups) * 100) : 0}%）`,
          to: "/followings",
        },
        {
          label: "未分组",
          value: String(data.ungrouped_ups),
          hint: data.ungrouped_ups > 0 ? "点击前往整理" : "全部已归类",
          to: "/followings?group_id=none",
        },
        {
          label: "断更 UP",
          value: String(data.stale_ups ?? 0),
          hint: `已取关/失效 ${data.missing_ups}`,
          to: "/followings?flag=stale",
        },
        {
          label: "本地分组",
          value: String(data.groups),
          hint: "多对多分类体系",
          to: "/groups",
        },
        {
          label: "待审建议",
          value: String(data.pending_suggestions),
          hint: "AI 分组与标签建议",
          to: "/review",
        },
        {
          label: "开放提醒",
          value: String(data.open_reminders),
          hint: data.open_reminders > 0 ? "存在未读提醒" : "一切正常",
          to: "/reminders",
        },
        {
          label: "追踪视频",
          value: String(data.videos_tracked),
          hint: "已缓存投稿与分区",
          to: "/history",
        },
        {
          label: "最近同步",
          value: relativeTime(data.last_sync),
          hint: data.last_sync ? formatDate(data.last_sync) : "从未同步",
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-center gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-bold">仪表盘</h1>
            {demoMode && <Badge tone="warn">演示模式</Badge>}
            {loginBadge && <Badge tone={loginBadge.tone}>B 站{loginBadge.label}</Badge>}
          </div>
          <p className="text-xs text-slate-500 mt-0.5">关注列表、观看历史与多维分类总览</p>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {syncNote && !syncing && (
            <span className={`text-xs ${syncNote.ok ? "text-emerald-300" : "text-red-400"}`} role="status">
              {syncNote.text}
            </span>
          )}
          {syncing && (
            <span className="text-xs text-slate-400" role="status">
              正在后台执行同步（严格限速防风控）…
            </span>
          )}
          <Button
            variant="ghost"
            onClick={() => {
              setSyncNote(null);
              syncMutation.mutate("watch_history");
            }}
            disabled={syncing}
            title="仅同步近期观看历史"
          >
            仅同步历史
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setSyncNote(null);
              syncMutation.mutate("full");
            }}
            disabled={syncing}
            aria-label="立即执行完整同步"
          >
            {syncing && (
              <span
                aria-hidden="true"
                className="inline-block h-3.5 w-3.5 rounded-full border-2 border-white/70 border-t-transparent animate-spin"
              />
            )}
            {syncing ? "同步中…" : "立即同步"}
          </Button>
        </div>
      </header>

      {isLoading && <Spinner label="正在加载统计数据…" />}
      {error && <ErrorState message={error instanceof Error ? error.message : String(error)} />}

      {data && (
        <section aria-label="统计概览" className="grid grid-cols-2 md:grid-cols-4 gap-3">
          {statCards.map((card) => {
            const body = (
              <Card className={`h-full ${card.to ? "surface-interactive" : ""}`}>
                <p className="text-xs text-slate-500">{card.label}</p>
                <p className="text-2xl font-bold mt-1.5 tabular-nums tracking-tight">{card.value}</p>
                {card.hint && <p className="text-xs text-slate-500 mt-1.5 truncate">{card.hint}</p>}
              </Card>
            );
            return card.to ? (
              <Link
                key={card.label}
                to={card.to}
                className="block rounded-[var(--lumi-radius)] focus-visible:outline-2 focus-visible:outline-indigo-400"
                aria-label={`${card.label}：${card.value}，前往查看`}
              >
                {body}
              </Link>
            ) : (
              <div key={card.label}>{body}</div>
            );
          })}
        </section>
      )}

      <section aria-label="快捷操作" className="grid gap-3 md:grid-cols-2">
        <BiliAccountCard />

        <Card className="flex flex-col justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">快捷工作流</h2>
            <p className="text-xs text-slate-500 mt-0.5">常用整理、AI 分类审核与周报入口</p>
            <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
              <Link
                to="/followings?group_id=none"
                className="rounded-xl border border-slate-700/60 bg-slate-900/40 px-3 py-2 text-indigo-300 hover:border-indigo-400/50 transition-colors"
                aria-label="前往关注管理"
              >
                → 整理未分组与断更 UP
              </Link>
              <Link
                to="/review"
                className="rounded-xl border border-slate-700/60 bg-slate-900/40 px-3 py-2 text-indigo-300 hover:border-indigo-400/50 transition-colors"
                aria-label="前往 AI 审核"
              >
                → 审核 AI 分组建议
              </Link>
              <Link
                to="/groups"
                className="rounded-xl border border-slate-700/60 bg-slate-900/40 px-3 py-2 text-indigo-300 hover:border-indigo-400/50 transition-colors"
                aria-label="前往本地分组"
              >
                → 管理本地分组与合并
              </Link>
              <Link
                to="/weekly-report"
                className="rounded-xl border border-slate-700/60 bg-slate-900/40 px-3 py-2 text-indigo-300 hover:border-indigo-400/50 transition-colors"
                aria-label="前往周报"
              >
                → 查看本周观看洞察周报
              </Link>
            </div>
          </div>

          {(recentRunsQuery.data ?? []).length > 0 && (
            <div className="pt-2 border-t border-slate-800/80">
              <p className="text-xs text-slate-500 mb-1.5">最近同步记录</p>
              <div className="space-y-1 text-xs">
                {(recentRunsQuery.data ?? []).slice(0, 3).map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2 text-slate-400">
                    <span className="truncate">
                      #{r.id} {SYNC_KIND_LABEL[r.kind] ?? r.kind}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-slate-500">{relativeTime(r.finished_at ?? r.started_at)}</span>
                      <Badge tone={r.status === "success" ? "ok" : r.status === "running" ? "info" : "danger"}>
                        {r.status === "success" ? "成功" : r.status === "running" ? "运行中" : "失败"}
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        <div className="md:col-span-2">
          <NativeSyncCard />
        </div>
      </section>
    </div>
  );
}
