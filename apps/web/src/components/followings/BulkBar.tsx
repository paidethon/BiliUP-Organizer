import { useState } from "react";
import type { Group } from "../../api";
import { Button, Input, Select } from "../ui";

const EXPLICIT_STATUS_OPTIONS = ["重点关注", "待整理", "吃灰", "活跃", "新关注"] as const;

export interface BulkBarProps {
  selectedCount: number;
  selectAllFiltered: boolean;
  groups: Group[];
  pending: boolean;
  targetGroup: string;
  onTargetGroupChange: (value: string) => void;
  onAddToGroup: () => void;
  onRemoveFromGroup: () => void;
  onSetGroup: (groupId: number) => void;
  onReplaceGroup: (groupId: number) => void;
  onClearGroup: () => void;
  onMarkWatched: () => void;
  onBlacklist: () => void;
  onUnblacklist: () => void;
  onRestore: () => void;
  onSnooze: () => void;
  onUnsnooze: () => void;
  onAddTags: (tags: string[]) => void;
  onRemoveTags: (tags: string[]) => void;
  onSetStatus: (labels: string[]) => void;
  onClearStatus: () => void;
  onUnfollow: () => void;
  onClearSelection: () => void;
}

export function FollowingsBulkBar(props: BulkBarProps) {
  const count = props.selectedCount;
  const [moreOpen, setMoreOpen] = useState(false);
  const [tagText, setTagText] = useState("");
  const [statusLabel, setStatusLabel] = useState<string>(EXPLICIT_STATUS_OPTIONS[0]);

  function parsedTags(): string[] {
    return tagText
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  return (
    <div
      className="surface glow p-3 space-y-2 text-sm sticky bottom-2 z-20"
      style={{ backgroundColor: "color-mix(in srgb, var(--lumi-surface) 95%, transparent)" }}
      role="toolbar"
      aria-label={`已选中 ${count} 个 UP 的批量操作`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-slate-300">
          {props.selectAllFiltered ? (
            <>
              已选择全部筛选结果 <strong className="text-indigo-300 tabular-nums">{count}</strong> 个
            </>
          ) : (
            <>
              已选 <strong className="text-indigo-300 tabular-nums">{count}</strong> 个
            </>
          )}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Select
            value={props.targetGroup}
            onChange={(e) => props.onTargetGroupChange(e.target.value)}
            aria-label="选择目标分组"
            className="min-w-[136px]"
          >
            <option value="">选择分组…</option>
            {props.groups.map((g) => (
              <option key={g.id} value={String(g.id)}>
                {g.name}
              </option>
            ))}
          </Select>
          <Button variant="primary" disabled={!props.targetGroup || props.pending} onClick={props.onAddToGroup}>
            添加到分组
          </Button>
          <Button variant="subtle" disabled={!props.targetGroup || props.pending} onClick={props.onRemoveFromGroup}>
            从分组移除
          </Button>
          <Button
            variant="ghost"
            disabled={!props.targetGroup || props.pending}
            onClick={() => {
              const gid = Number(props.targetGroup);
              if (!Number.isNaN(gid)) props.onReplaceGroup(gid);
            }}
            title="清空所选 UP 的其他分组，仅保留该分组"
          >
            替换为该组
          </Button>
          <Button
            variant="ghost"
            disabled={!props.targetGroup || props.pending}
            onClick={() => {
              const gid = Number(props.targetGroup);
              if (!Number.isNaN(gid)) props.onSetGroup(gid);
            }}
            title="设为主分组，保留其他分组关系"
          >
            设为主分组
          </Button>
        </div>

        <Button variant="subtle" disabled={props.pending} onClick={props.onClearGroup} aria-label="清除所选 UP 的全部分组">
          清除全部分组
        </Button>
        <Button variant="subtle" disabled={props.pending} onClick={props.onMarkWatched} aria-label="将所选标记为已看">
          标记已看
        </Button>
        <Button variant="subtle" disabled={props.pending} onClick={props.onSnooze} aria-label="将所选暂停提醒 7 天">
          暂停 7 天
        </Button>
        <Button variant="subtle" disabled={props.pending} onClick={props.onBlacklist} aria-label="将所选加入黑名单">
          加入黑名单
        </Button>
        <Button variant="subtle" disabled={props.pending} onClick={props.onRestore} aria-label="恢复所选（清除已取关标记）">
          恢复
        </Button>
        <Button variant="ghost" onClick={() => setMoreOpen((v) => !v)}>
          {moreOpen ? "收起更多" : "标签 / 状态 / 更多"}
        </Button>
        <button
          type="button"
          onClick={props.onClearSelection}
          aria-label="清除选择"
          className="ml-auto text-xs text-slate-400 hover:text-white underline underline-offset-2"
        >
          清除选择
        </button>
      </div>

      {moreOpen && (
        <div className="pt-2 border-t border-slate-700/60 flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            <Input
              value={tagText}
              onChange={(e) => setTagText(e.target.value)}
              placeholder="输入标签（空格/逗号分隔）"
              className="py-1 text-xs w-44"
            />
            <Button
              variant="subtle"
              disabled={props.pending || parsedTags().length === 0}
              onClick={() => {
                props.onAddTags(parsedTags());
                setTagText("");
              }}
            >
              打标签
            </Button>
            <Button
              variant="ghost"
              disabled={props.pending || parsedTags().length === 0}
              onClick={() => {
                props.onRemoveTags(parsedTags());
                setTagText("");
              }}
            >
              移除标签
            </Button>
          </div>

          <div className="flex items-center gap-1.5">
            <Select
              value={statusLabel}
              onChange={(e) => setStatusLabel(e.target.value)}
              className="py-1 text-xs"
            >
              {EXPLICIT_STATUS_OPTIONS.map((opt) => (
                <option key={opt} value={opt}>
                  {opt}
                </option>
              ))}
            </Select>
            <Button variant="subtle" disabled={props.pending} onClick={() => props.onSetStatus([statusLabel])}>
              标记状态
            </Button>
            <Button variant="ghost" disabled={props.pending} onClick={props.onClearStatus}>
              清空状态标签
            </Button>
          </div>

          <Button variant="ghost" disabled={props.pending} onClick={props.onUnsnooze}>
            取消暂停
          </Button>
          <Button variant="ghost" disabled={props.pending} onClick={props.onUnblacklist}>
            移出黑名单
          </Button>
          <Button
            variant="danger"
            disabled={props.pending}
            onClick={() => {
              if (
                window.confirm(
                  `确认在 B 站取消关注选中的 ${count} 个 UP 主？该操作将直接调用 B 站取关接口！`,
                )
              ) {
                props.onUnfollow();
              }
            }}
          >
            远端取关…
          </Button>
        </div>
      )}
    </div>
  );
}
