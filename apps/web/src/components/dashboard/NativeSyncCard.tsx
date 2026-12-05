import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  ApiError,
  nativeImportGroups,
  nativeMapGroup,
  nativePushPlan,
  nativePushRun,
  nativeSyncRemoteTags,
  type Group,
  type NativeGroupMapItem,
  type NativePlan,
  type SyncRun,
} from "../../api";
import { Button, Card, Badge, Select } from "../ui";

function errText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : err instanceof Error ? err.message : fallback;
}

interface ConvergePlan extends NativePlan {
  managed_tags?: Record<string, number>;
  unmapped_local_groups?: string[];
  would_bind_existing?: string[];
  would_create_tags?: string[];
  over_limit_groups?: string[];
  stale_mappings_cleared?: string[];
  to_add?: Record<string, number[]>;
  to_remove?: Record<string, number[]>;
  planned_up_writes?: number;
  would_place?: number;
  total_managed_memberships?: number;
  tag_reads_complete?: boolean;
  protected_remote_tags?: string[];
  unmanaged_note?: string;
  skipped_cancelled?: number[];
}

type Mode = "append" | "replace";

export function NativeSyncCard() {
  const queryClient = useQueryClient();
  const [plan, setPlan] = useState<ConvergePlan | null>(null);
  const [mode, setMode] = useState<Mode>("append");
  const [showMappings, setShowMappings] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState("");

  const runs = useQuery({
    queryKey: ["bilibili", "sync-runs-native"],
    queryFn: () => api<SyncRun[]>("/bilibili/sync/runs", { query: { limit: 5 } }),
    refetchInterval: (query) => {
      const rows = query.state.data ?? [];
      return rows.some((r) => r.kind === "native_push" && r.status === "running") ? 2500 : false;
    },
  });

  const nativeGroupsQuery = useQuery({
    queryKey: ["bilibili-native-groups"],
    queryFn: () => api<NativeGroupMapItem[]>("/bilibili/native-groups"),
    enabled: showMappings,
  });

  const localGroupsQuery = useQuery({
    queryKey: ["groups"],
    queryFn: () => api<Group[]>("/groups"),
    enabled: showMappings,
  });

  const importMutation = useMutation({
    mutationFn: () => nativeImportGroups(),
    onSuccess: (res) => {
      if (res.skipped === "not_logged_in") {
        setError("未登录 B 站账号，无法导入原生分组");
        return;
      }
      setError("");
      setResult({
        ok: true,
        text: `已从 B 站导入 ${res.imported_tags} 个原生分组（新建本地组 ${res.created_groups} 个，补齐成员关系 ${res.memberships_added} 条）`,
      });
      void queryClient.invalidateQueries();
    },
    onError: (err) => setError(errText(err, "导入 B 站分组失败")),
  });

  const refreshTagsMutation = useMutation({
    mutationFn: () => nativeSyncRemoteTags(),
    onSuccess: () => {
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["bilibili-native-groups"] });
    },
    onError: (err) => setError(errText(err, "刷新远端分组失败")),
  });

  const mapMutation = useMutation({
    mutationFn: ({ tagId, localGroupId }: { tagId: number; localGroupId: number | null }) =>
      nativeMapGroup(tagId, localGroupId),
    onSuccess: () => {
      setError("");
      void queryClient.invalidateQueries({ queryKey: ["bilibili-native-groups"] });
    },
    onError: (err) => setError(errText(err, "更新映射失败")),
  });

  const previewMutation = useMutation({
    mutationFn: (m: Mode) => nativePushPlan(m),
    onSuccess: (res) => {
      setPlan(res as unknown as ConvergePlan);
      setMode(((res as unknown as ConvergePlan).mode as Mode) ?? "append");
      setError("");
      setResult(null);
    },
    onError: (err) => setError(errText(err, "预览失败")),
  });

  const overwritePreview = useMutation({
    mutationFn: () =>
      api<ConvergePlan>("/bilibili/native-groups/push-overwrite", { method: "POST", body: { dry_run: true } }),
    onSuccess: (res) => {
      setPlan({ ...res, mode: "overwrite" });
      setError("");
    },
    onError: (err) => setError(errText(err, "预览失败")),
  });

  const overwritePush = useMutation({
    mutationFn: () =>
      api<Record<string, unknown>>("/bilibili/native-groups/push-overwrite", {
        method: "POST",
        body: { dry_run: false },
      }),
    onSuccess: () => {
      setPlan(null);
      setResult({
        ok: true,
        text: "已按本地分组重建托管的 B 站原生分组（推送前已自动备份；多分组与未托管远端分组保持不变）",
      });
      void queryClient.invalidateQueries();
    },
    onError: (err) => setError(errText(err, "推送失败")),
  });

  const pushRun = useMutation({
    mutationFn: (m: Mode) => nativePushRun(m),
    onSuccess: () => {
      setPlan(null);
      setResult({ ok: true, text: "同步任务已提交，正在后台执行（见下方任务状态）" });
      void queryClient.invalidateQueries({ queryKey: ["bilibili", "sync-runs-native"] });
    },
    onError: (err) => setError(errText(err, "提交失败")),
  });

  const busy =
    previewMutation.isPending ||
    overwritePreview.isPending ||
    overwritePush.isPending ||
    pushRun.isPending ||
    importMutation.isPending;

  const nativeRun = (runs.data ?? []).find((r) => r.kind === "native_push");
  const customNativeTags = (nativeGroupsQuery.data ?? []).filter((t) => t.bili_tag_id > 0);

  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">B 站原生分组同步</h2>
          <span className="text-xs text-slate-500">支持双向拉取导入、映射管理与安全预览写回（写入前自动备份）</span>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="subtle"
            disabled={busy}
            onClick={() => importMutation.mutate()}
            title="将 B 站现有的自定义关注分组与成员非破坏性地导入到本地分组"
          >
            {importMutation.isPending ? "导入中…" : "从 B 站导入分组"}
          </Button>
          <Button variant="ghost" onClick={() => setShowMappings((v) => !v)}>
            {showMappings ? "收起映射管理" : "管理分组映射"}
          </Button>
        </div>
      </div>

      <p className="text-xs text-slate-500 leading-relaxed">
        首次使用可先点击「从 B 站导入分组」拉取现有分组及成员；将本地分组写回 B 站（上限 20 个自定义分组）时请先预览，默认「追加」模式保留未托管分组与特别关注。若提示推送未开启，请先前往「设置 → 同步」勾选允许推送。
      </p>

      {showMappings && (
        <div className="rounded-[var(--lumi-radius-sm)] border border-slate-700/70 bg-slate-900/45 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-300">
              B 站自定义分组 ↔ 本地分组映射（共 {customNativeTags.length} / 20 个远端分组）
            </p>
            <Button
              variant="ghost"
              className="text-xs py-1 px-2"
              disabled={refreshTagsMutation.isPending}
              onClick={() => refreshTagsMutation.mutate()}
            >
              {refreshTagsMutation.isPending ? "刷新中…" : "刷新远端列表"}
            </Button>
          </div>
          {customNativeTags.length === 0 ? (
            <p className="text-xs text-slate-500">
              暂无已缓存的 B 站自定义分组，点击右上角「刷新远端列表」或「从 B 站导入分组」获取。
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {customNativeTags.map((tag) => (
                <label
                  key={tag.bili_tag_id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/50 px-2.5 py-1.5 text-xs"
                >
                  <span className="truncate font-medium text-slate-300" title={`#${tag.bili_tag_id} ${tag.bili_tag_name}`}>
                    {tag.bili_tag_name}
                  </span>
                  <Select
                    className="text-xs py-1 px-2 max-w-[140px]"
                    value={tag.local_group_id ?? ""}
                    disabled={mapMutation.isPending}
                    onChange={(e) => {
                      const val = e.target.value ? Number(e.target.value) : null;
                      mapMutation.mutate({ tagId: tag.bili_tag_id, localGroupId: val });
                    }}
                  >
                    <option value="">未绑定（保护）</option>
                    {(localGroupsQuery.data ?? []).map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                </label>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="subtle" onClick={() => previewMutation.mutate("append")} disabled={busy}>
          {previewMutation.isPending && mode === "append" ? "预览中…" : "预览追加同步（推荐）"}
        </Button>
        <Button variant="subtle" onClick={() => previewMutation.mutate("replace")} disabled={busy}>
          预览替换同步
        </Button>
        {plan && plan.mode !== "overwrite" && (
          <Button
            variant={plan.mode === "replace" ? "danger" : "primary"}
            disabled={busy}
            onClick={() => {
              const text =
                plan.mode === "replace"
                  ? "替换模式会从「托管范围内」移除多余关系（未托管分组仍保留）。确认执行？将先自动备份。"
                  : "确认按计划追加写入 B 站原生分组？将先自动备份现有分组。";
              if (window.confirm(text)) pushRun.mutate(plan.mode as Mode);
            }}
          >
            {pushRun.isPending ? "提交中…" : "执行同步（后台任务）"}
          </Button>
        )}
        <Button variant="ghost" onClick={() => overwritePreview.mutate()} disabled={busy}>
          重建托管标签（Dry Run）
        </Button>
        {plan?.mode === "overwrite" && (
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              if (window.confirm("确认重建托管的原生标签？将先自动备份；未托管的远端分组不会被删除。"))
                overwritePush.mutate();
            }}
          >
            {overwritePush.isPending ? "执行中…" : "确认重建"}
          </Button>
        )}
      </div>

      {result && (
        <p className={`text-xs ${result.ok ? "text-emerald-300" : "text-red-300"}`} role="status">
          {result.text}
        </p>
      )}
      {error && (
        <p className="text-xs text-red-300" role="alert">
          {error}
        </p>
      )}

      {nativeRun && (
        <div className="rounded-[var(--lumi-radius-sm)] border border-slate-700/70 bg-slate-900/40 p-2.5 text-xs text-slate-300 flex flex-wrap items-center gap-2">
          <span className="text-slate-400">最近推送任务 #{nativeRun.id}：</span>
          {nativeRun.status === "running" ? (
            <Badge tone="info">运行中</Badge>
          ) : nativeRun.status === "success" ? (
            <Badge tone="ok">成功</Badge>
          ) : (
            <Badge tone="danger">失败</Badge>
          )}
          {nativeRun.stats && (
            <span>
              写入 {String(nativeRun.stats.written_ups ?? 0)} · 校验通过 {String(nativeRun.stats.verified_ups ?? 0)}
              {nativeRun.stats.bound_existing_tags ? ` · 自动绑定同名组 ${String(nativeRun.stats.bound_existing_tags)}` : ""}
              {nativeRun.stats.created_tags ? ` · 新建远端组 ${String(nativeRun.stats.created_tags)}` : ""}
              {nativeRun.stats.failed_ups ? ` · 校验失败 ${String(nativeRun.stats.failed_ups)}` : ""}
              {Array.isArray(nativeRun.stats.skipped_cancelled_mids) &&
                nativeRun.stats.skipped_cancelled_mids.length > 0 &&
                ` · 已注销跳过 ${nativeRun.stats.skipped_cancelled_mids.length}`}
            </span>
          )}
          {nativeRun.error && <span className="text-red-300">{nativeRun.error}</span>}
        </div>
      )}

      {plan && (
        <div className="rounded-[var(--lumi-radius)] border border-slate-700/70 bg-slate-900/45 p-3.5 text-xs text-slate-300 space-y-1.5">
          <p className="font-medium text-slate-200">
            {plan.mode === "append" && "追加计划（R ∪ D：远端现有关系全部保留，补齐本地分组）"}
            {plan.mode === "replace" && "替换计划（托管范围内 (R − M) ∪ D：清除托管范围多余关系，未托管分组保留）"}
            {plan.mode === "overwrite" && "托管范围重建计划（仅重建映射到本地分组的标签）"}
          </p>
          {plan.managed_tags && (
            <p>
              托管标签：{Object.entries(plan.managed_tags).map(([name, id]) => `${name}(#${id})`).join("、") || "无"}
            </p>
          )}
          {plan.mode === "overwrite" && plan.protected_remote_tags && (
            <p>保护（不删除）：{plan.protected_remote_tags.join("、") || "无未托管标签"}</p>
          )}
          {plan.to_add && (
            <p>
              预计补齐成员：
              {Object.entries(plan.to_add)
                .map(([tag, mids]) => `组#${tag} +${mids.length}`)
                .join("；") || "无"}
            </p>
          )}
          {plan.to_remove && (
            <p>
              预计移除成员：
              {Object.entries(plan.to_remove)
                .map(([tag, mids]) => `组#${tag} -${mids.length}`)
                .join("；") || "无"}
            </p>
          )}
          {typeof plan.planned_up_writes === "number" && <p>预计写入已映射组 UP 数：{plan.planned_up_writes}</p>}
          {typeof plan.would_place === "number" && <p>预计变更成员关系数：{plan.would_place}</p>}
          {plan.would_bind_existing && plan.would_bind_existing.length > 0 && (
            <p className="text-emerald-300">
              ✓ 发现同名远端分组，执行时将自动绑定而不重复创建：{plan.would_bind_existing.join("、")}
            </p>
          )}
          {plan.would_create_tags && plan.would_create_tags.length > 0 && (
            <p className="text-indigo-300">
              + 执行时将在 B 站新建以下分组：{plan.would_create_tags.join("、")}
            </p>
          )}
          {plan.over_limit_groups && plan.over_limit_groups.length > 0 && (
            <p className="text-amber-300">
              ⚠ 超出 B 站 20 个自定义分组上限，以下分组将仅保留在本地：{plan.over_limit_groups.join("、")}
            </p>
          )}
          {plan.skipped_cancelled && plan.skipped_cancelled.length > 0 && (
            <p className="text-amber-300">
              ⚠ {plan.skipped_cancelled.length} 个 UP 的 B 站账号已注销，将自动跳过（mid：
              {plan.skipped_cancelled.join("、")}）。
            </p>
          )}
          {plan.tag_reads_complete === false && (
            <p className="text-amber-300">⚠ 远端成员读取被页数上限截断，写入前请确认。</p>
          )}
          {plan.stale_mappings_cleared?.length ? (
            <p className="text-amber-300">
              ⚠ 已清理 {plan.stale_mappings_cleared.length} 条失效映射：{plan.stale_mappings_cleared.join("、")}。
            </p>
          ) : null}
          {!plan.would_bind_existing?.length && !plan.would_create_tags?.length && plan.unmapped_local_groups?.length ? (
            <p className="text-amber-300">未映射到原生标签的本地分组：{plan.unmapped_local_groups.join("、")}</p>
          ) : null}
          {plan.notes?.map((n) => (
            <p key={n} className="text-slate-500">
              {n}
            </p>
          ))}
        </div>
      )}
    </Card>
  );
}
