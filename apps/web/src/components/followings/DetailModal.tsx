import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Group } from "../../api";
import { Badge, Button, ErrorState, Input, Modal, Select, Spinner } from "../ui";
import {
  GroupBadge,
  StatusLabelBadge,
  TagBadge,
  UpAvatar,
  formatDate,
  formatDuration,
  normalizeMediaUrl,
  parseDate,
  relativeTime,
} from "./helpers";

interface DetailVideo {
  bvid: string;
  title: string;
  pubdate: string;
  cover: string | null;
  duration: string | number | null;
}

interface DetailSuggestion {
  id: number;
  suggested_group_name: string;
  confidence: number;
  rationale: string;
  model: string;
  status: string;
  created_at: string;
}

interface DetailReminder {
  id: number;
  rule_key: string;
  title: string;
  body: string;
  severity: "info" | "warning" | "critical";
}

interface FollowingDetail {
  up: {
    mid: number;
    uname: string;
    sign: string;
    face: string;
    group_id: number | null;
    group_name: string | null;
    groups?: { id: number; name: string; color: string }[];
    tags?: { id: number; name: string; color: string }[];
    status_labels?: string[];
    followed_at: string | null;
    last_video_at: string | null;
    last_watched_at: string | null;
    watched_count: number;
    missing: boolean;
    blacklisted: boolean;
    snoozed_until: string | null;
  };
  videos: DetailVideo[];
  suggestions: DetailSuggestion[];
  reminders: DetailReminder[];
}

const SEVERITY_TONE: Record<DetailReminder["severity"], "info" | "warn" | "danger"> = {
  info: "info",
  warning: "warn",
  critical: "danger",
};

const QUICK_STATUSES = ["重点关注", "待整理", "吃灰"] as const;

export function FollowingDetailModal({
  mid,
  onClose,
}: {
  mid: number | null;
  onClose: () => void;
}) {
  const open = mid != null;
  const queryClient = useQueryClient();
  const [groupSelect, setGroupSelect] = useState("");
  const [newTag, setNewTag] = useState("");

  const { data, isLoading, error } = useQuery({
    queryKey: ["followings", "detail", mid],
    queryFn: () => api<FollowingDetail>(`/followings/${mid}`),
    enabled: open,
  });

  const groupsQuery = useQuery({
    queryKey: ["groups"],
    queryFn: () => api<Group[]>("/groups"),
    enabled: open,
  });

  const editMutation = useMutation({
    mutationFn: (vars: { action: string; params?: Record<string, unknown> }) =>
      api("/followings/bulk", {
        method: "POST",
        body: { mids: [mid!], action: vars.action, params: vars.params ?? {} },
      }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["followings"] });
      void queryClient.invalidateQueries({ queryKey: ["groups"] });
      void queryClient.invalidateQueries({ queryKey: ["tags"] });
    },
  });

  const snoozed = data?.up.snoozed_until
    ? (parseDate(data.up.snoozed_until)?.getTime() ?? 0) > Date.now()
    : false;

  return (
    <Modal open={open} title="UP 主详情" onClose={onClose}>
      {isLoading && <Spinner label="正在加载详情…" />}
      {error && <ErrorState message={error instanceof Error ? error.message : String(error)} />}
      {data && (
        <div className="space-y-5 text-sm">
          <section className="flex items-start gap-3.5" aria-label="基本信息">
            <UpAvatar face={data.up.face} uname={data.up.uname} size={52} />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <a
                  href={`https://space.bilibili.com/${data.up.mid}`}
                  target="_blank"
                  rel="noreferrer"
                  className="text-base font-semibold hover:text-indigo-300 transition-colors"
                >
                  {data.up.uname} ↗
                </a>
                <span className="text-xs text-slate-500 tabular-nums">MID {data.up.mid}</span>
                {data.up.missing && <Badge tone="danger">已取关</Badge>}
                {data.up.blacklisted && <Badge tone="danger">黑名单</Badge>}
                {snoozed && <Badge tone="info">提醒暂停中</Badge>}
              </div>
              {data.up.sign && <p className="text-xs text-slate-400 mt-1 leading-relaxed">{data.up.sign}</p>}

              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 mt-3 text-xs text-slate-400">
                <div className="flex gap-1">
                  <dt className="text-slate-500">关注于：</dt>
                  <dd>{formatDate(data.up.followed_at)}</dd>
                </div>
                <div className="flex gap-1">
                  <dt className="text-slate-500">最近投稿：</dt>
                  <dd>{relativeTime(data.up.last_video_at)}</dd>
                </div>
                <div className="flex gap-1">
                  <dt className="text-slate-500">最近观看：</dt>
                  <dd>{data.up.last_watched_at ? relativeTime(data.up.last_watched_at) : "从未"}</dd>
                </div>
                <div className="flex gap-1">
                  <dt className="text-slate-500">已看视频：</dt>
                  <dd className="tabular-nums">{data.up.watched_count} 个</dd>
                </div>
                {data.up.snoozed_until && (
                  <div className="flex gap-1 col-span-2">
                    <dt className="text-slate-500">暂停提醒至：</dt>
                    <dd>{formatDate(data.up.snoozed_until)}</dd>
                  </div>
                )}
              </dl>
            </div>
          </section>

          <section className="rounded-xl border border-slate-800 bg-slate-900/40 p-3 space-y-3" aria-label="分组与标签编辑">
            <div className="space-y-1.5">
              <p className="text-xs text-slate-400 font-medium">所属本地分组</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {(data.up.groups ?? []).length === 0 && <GroupBadge color={undefined} name={null} />}
                {(data.up.groups ?? []).map((g) => (
                  <span key={g.id} className="inline-flex items-center gap-1">
                    <GroupBadge color={g.color} name={g.name} />
                    <button
                      type="button"
                      disabled={editMutation.isPending}
                      onClick={() => editMutation.mutate({ action: "remove_from_group", params: { group_id: g.id } })}
                      className="text-xs text-slate-500 hover:text-red-300"
                      title={`移出分组 ${g.name}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <div className="flex items-center gap-1 ml-auto">
                  <Select
                    value={groupSelect}
                    onChange={(e) => setGroupSelect(e.target.value)}
                    className="py-1 text-xs"
                  >
                    <option value="">加入分组…</option>
                    {(groupsQuery.data ?? []).map((g) => (
                      <option key={g.id} value={String(g.id)}>
                        {g.name}
                      </option>
                    ))}
                  </Select>
                  <Button
                    variant="subtle"
                    className="text-xs py-1 px-2"
                    disabled={!groupSelect || editMutation.isPending}
                    onClick={() => {
                      editMutation.mutate({ action: "add_to_group", params: { group_id: Number(groupSelect) } });
                      setGroupSelect("");
                    }}
                  >
                    添加
                  </Button>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs text-slate-400 font-medium">内容标签与状态</p>
              <div className="flex flex-wrap items-center gap-1.5">
                {(data.up.tags ?? []).map((t) => (
                  <span key={t.id} className="inline-flex items-center gap-0.5">
                    <TagBadge name={t.name} color={t.color} />
                    <button
                      type="button"
                      disabled={editMutation.isPending}
                      onClick={() => editMutation.mutate({ action: "remove_tags", params: { tags: [t.name] } })}
                      className="text-xs text-slate-500 hover:text-red-300"
                      title={`移除标签 ${t.name}`}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <div className="flex items-center gap-1">
                  <Input
                    value={newTag}
                    onChange={(e) => setNewTag(e.target.value)}
                    placeholder="新标签…"
                    className="py-0.5 px-2 text-xs w-24"
                  />
                  <Button
                    variant="ghost"
                    className="text-xs py-0.5 px-2"
                    disabled={!newTag.trim() || editMutation.isPending}
                    onClick={() => {
                      editMutation.mutate({ action: "add_tags", params: { tags: [newTag.trim()] } });
                      setNewTag("");
                    }}
                  >
                    ＋标签
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {(data.up.status_labels ?? []).map((lbl) => (
                  <span key={lbl} className="inline-flex items-center gap-0.5">
                    <StatusLabelBadge label={lbl} />
                    <button
                      type="button"
                      disabled={editMutation.isPending}
                      onClick={() => editMutation.mutate({ action: "clear_status", params: { labels: [lbl] } })}
                      className="text-xs text-slate-500 hover:text-red-300"
                    >
                      ×
                    </button>
                  </span>
                ))}
                {QUICK_STATUSES.filter((s) => !(data.up.status_labels ?? []).includes(s)).map((lbl) => (
                  <button
                    key={lbl}
                    type="button"
                    disabled={editMutation.isPending}
                    onClick={() => editMutation.mutate({ action: "set_status", params: { labels: [lbl] } })}
                    className="px-2 py-0.5 rounded-full text-xs border border-dashed border-slate-700 text-slate-400 hover:text-white hover:border-slate-500"
                  >
                    ＋{lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-800">
              <Button
                variant="subtle"
                className="text-xs py-1 px-2.5"
                disabled={editMutation.isPending}
                onClick={() => editMutation.mutate({ action: "mark_watched" })}
              >
                标记已看
              </Button>
              <Button
                variant="ghost"
                className="text-xs py-1 px-2.5"
                disabled={editMutation.isPending}
                onClick={() =>
                  editMutation.mutate(
                    snoozed ? { action: "unsnooze" } : { action: "snooze", params: { days: 7 } },
                  )
                }
              >
                {snoozed ? "取消暂停提醒" : "暂停提醒 7 天"}
              </Button>
              <Button
                variant="ghost"
                className="text-xs py-1 px-2.5"
                disabled={editMutation.isPending}
                onClick={() =>
                  editMutation.mutate({ action: "blacklist", params: { value: !data.up.blacklisted } })
                }
              >
                {data.up.blacklisted ? "移出黑名单" : "加入黑名单"}
              </Button>
            </div>
          </section>

          <section aria-label="最近投稿">
            <h4 className="text-xs text-slate-400 uppercase tracking-wide mb-2">最近投稿（{data.videos.length}）</h4>
            {data.videos.length === 0 ? (
              <p className="text-xs text-slate-500">暂无已缓存投稿记录</p>
            ) : (
              <ul className="space-y-1.5">
                {data.videos.map((v) => {
                  const coverUrl = normalizeMediaUrl(v.cover);
                  return (
                    <li
                      key={v.bvid}
                      className="flex items-center gap-2.5 justify-between bg-slate-900/50 rounded-xl px-3 py-2 border border-slate-800/60"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {coverUrl && (
                          <img
                            src={coverUrl}
                            alt=""
                            width={56}
                            height={36}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-14 h-9 rounded object-cover shrink-0 bg-slate-800"
                          />
                        )}
                        <a
                          href={`https://www.bilibili.com/video/${v.bvid}`}
                          target="_blank"
                          rel="noreferrer"
                          className="truncate max-w-[270px] text-slate-200 hover:text-indigo-300 transition-colors"
                          aria-label={`打开视频 ${v.title}`}
                        >
                          {v.title}
                        </a>
                      </div>
                      <span className="text-xs text-slate-500 whitespace-nowrap tabular-nums">
                        {relativeTime(v.pubdate)} · {formatDuration(v.duration)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section aria-label="AI 建议">
            <h4 className="text-xs text-slate-400 uppercase tracking-wide mb-2">AI 分组建议</h4>
            {data.suggestions.length === 0 ? (
              <p className="text-xs text-slate-500">暂无 AI 建议</p>
            ) : (
              <ul className="space-y-1.5">
                {data.suggestions.map((s) => (
                  <li key={s.id} className="bg-slate-900/50 rounded-xl px-3 py-2 border border-slate-800/60">
                    <div className="flex items-center gap-2">
                      <Badge tone={s.status === "pending" ? "warn" : "info"}>
                        {s.status === "pending" ? "待审核" : s.status}
                      </Badge>
                      <span className="text-slate-200">建议分组：{s.suggested_group_name || "未分组"}</span>
                      <span className="text-xs text-slate-500 tabular-nums">
                        置信度 {(s.confidence * 100).toFixed(0)}%
                      </span>
                    </div>
                    {s.rationale && <p className="text-xs text-slate-400 mt-1">{s.rationale}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-label="开放提醒">
            <h4 className="text-xs text-slate-400 uppercase tracking-wide mb-2">提醒</h4>
            {data.reminders.length === 0 ? (
              <p className="text-xs text-slate-500">暂无开放提醒</p>
            ) : (
              <ul className="space-y-1.5">
                {data.reminders.map((r) => (
                  <li key={r.id} className="bg-slate-900/50 rounded-xl px-3 py-2 border border-slate-800/60">
                    <div className="flex items-center gap-2">
                      <Badge tone={SEVERITY_TONE[r.severity]}>{r.title}</Badge>
                      <span className="text-xs text-slate-500">{r.rule_key}</span>
                    </div>
                    {r.body && <p className="text-xs text-slate-400 mt-1">{r.body}</p>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Modal>
  );
}
