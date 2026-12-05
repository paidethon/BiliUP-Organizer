import { useEffect, useState } from "react";
import { Badge } from "../ui";
import {
  formatDateTimeShanghai,
  parseStamp,
  relativeTime as shanghaiRelativeTime,
} from "../../lib/time";

/** Upgrade http:// or protocol-relative Bilibili CDN URLs to https:// so CSP img-src allows them. */
export function normalizeMediaUrl(url: string | null | undefined): string {
  const raw = (url ?? "").trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("http://")) return `https://${raw.slice("http://".length)}`;
  return raw;
}

/** Parse backend naive-UTC "YYYY-MM-DD HH:MM:SS" (or ISO) timestamps into accurate UTC Date instants. */
export function parseDate(value: string | null | undefined): Date | null {
  return parseStamp(value);
}

/** "3 天前" style relative label in UTC-correct wall time, or "—" when unknown. */
export function relativeTime(value: string | null | undefined): string {
  return shanghaiRelativeTime(value);
}

/** Whole days since the timestamp (0 when in the future), or null when unknown. */
export function daysSince(value: string | null | undefined): number | null {
  const d = parseStamp(value);
  if (!d) return null;
  return Math.max(0, Math.floor((Date.now() - d.getTime()) / 86_400_000));
}

/** Localized Asia/Shanghai timestamp for tooltips / detail views. */
export function formatDate(value: string | null | undefined): string {
  return formatDateTimeShanghai(value);
}

/** 视频时长：后端存储为 "mm:ss" 文本；数字则格式化为 mm:ss。 */
export function formatDuration(seconds: string | number | null | undefined): string {
  if (seconds == null || seconds === "") return "—";
  if (typeof seconds === "string") return seconds.includes(":") ? seconds : "—";
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

/** UP 主头像；加载失败或无头像时退化为首字占位。自动转 HTTPS 并设置 no-referrer。 */
export function UpAvatar({ face, uname, size = 32 }: { face: string; uname: string; size?: number }) {
  const safeFace = normalizeMediaUrl(face);
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    setHidden(false);
  }, [safeFace]);

  const style = { width: size, height: size };
  if (hidden || !safeFace) {
    return (
      <span
        aria-hidden="true"
        style={style}
        className="flex items-center justify-center rounded-full bg-indigo-500/20 text-xs font-medium text-indigo-300 shrink-0 select-none"
      >
        {uname.slice(0, 1) || "?"}
      </span>
    );
  }
  return (
    <img
      src={safeFace}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setHidden(true)}
      className="rounded-full object-cover shrink-0 ring-1 ring-white/10"
    />
  );
}

/** 组色圆点 + 组名徽标；无分组时显示灰色「未分组」。 */
export function GroupBadge({
  color,
  name,
}: {
  color: string | undefined;
  name: string | null | undefined;
}) {
  if (!name) {
    return <span className="px-2 py-0.5 rounded-full text-xs bg-slate-700/40 text-slate-400">未分组</span>;
  }
  return (
    <span
      className="px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap"
      style={color ? { backgroundColor: `${color}24`, color } : undefined}
    >
      {color && (
        <span
          aria-hidden="true"
          className="inline-block w-2 h-2 rounded-full mr-1 align-middle"
          style={{ backgroundColor: color }}
        />
      )}
      {name}
    </span>
  );
}

/** 标签小徽标：内联 tag.color 作为边框与文字色，超长截断。 */
export function TagBadge({ name, color }: { name: string; color?: string | null }) {
  return (
    <span
      title={name}
      className="px-1.5 py-0.5 rounded-full text-xs border whitespace-nowrap max-w-[110px] truncate align-middle"
      style={color ? { borderColor: `${color}88`, color } : undefined}
    >
      {name}
    </span>
  );
}

const STATUS_WARN_LABELS = new Set(["待整理", "吃灰", "无法确定"]);

/** 状态标签 → Badge tone：待整理/吃灰/无法确定 → warn，重点关注等 → info。 */
export function StatusLabelBadge({ label }: { label: string }) {
  return <Badge tone={STATUS_WARN_LABELS.has(label) ? "warn" : "info"}>{label}</Badge>;
}
