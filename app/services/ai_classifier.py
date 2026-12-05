"""AI classification: suggest a local category + content tags for each UP via
an OpenAI-compatible chat completions endpoint.

Token strategy (batches are strictly serial by design):
- one single-turn request per batch, always the same byte-identical system
  prompt and a stable "已有分组" prefix, so provider-side prefix caching kicks
  in across consecutive batches; the free-form instruction is appended at the
  very END for the same reason;
- a compact pipe payload (no JSON quotes/braces) with relative-time annotated
  video titles (newest first), which classify far better than raw JSON lines;
- a module lock so batches never overlap — each chat completes before the
  next one starts.

Confidence workflow (thresholds come from the ai settings section):
- c >= threshold with auto_apply -> applied directly (primary group +
  membership + tags), suggestion recorded as accepted;
- review_threshold <= c < threshold, or auto_apply off -> suggestion pending
  human review;
- c < review_threshold, or the model answers 无法确定 -> unclassifiable, the
  UP gets the 待整理 status label instead of a guess.

Local categories are NOT capped: bilibili's 20-native-tag limit only applies
to native tags, not to groups_local rows (taxonomy.ensure_group is policy).
"""

from __future__ import annotations

import json
import logging
import threading
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import func
from sqlalchemy.orm import Session

from app.errors import ApiError
from app.models import AiSuggestion, GroupLocal, UpUser, Video
from app.services import memberships, taxonomy
from app.services.settings_store import get_section_raw
from app.util import utcnow

log = logging.getLogger(__name__)

PROMPT_VERSION = "v2"

_SYSTEM_PROMPT = (
    "你是B站关注列表整理助手。把每个UP按内容分入最合适的一个分组，优先使用已有分组；"
    '确实不合适才建议新分组；判断不了就把 g 输出为"无法确定"。'
    "同时给每个UP挑0-5个最能概括内容方向的标签。"
    "UP的投稿按时间倒序排列，越靠前越新：最近内容权重更高，若近期主题与历史不同以近期为准。"
    "只输出JSON数组，禁止任何其他文字："
    '[{"m":mid,"g":"分组","t":["标签1","标签2"],"c":0.94,"r":"简短理由≤20字"}]'
)

_CHAT_LOCK = threading.Lock()

# Non-thinking mode saves the dominant token share (reasoning output was
# 2-4k tokens per batch); providers that reject the extension get their
# requests downgraded automatically (see _chat).
_EXTRA_BODY: dict[str, Any] = {"enable_thinking": False}

# Reasoning models routinely spend well over 30s per 20-UP batch, so the read
# budget is generous; only the connect phase stays tight.
_CHAT_TIMEOUT = httpx.Timeout(connect=10.0, read=120.0, write=30.0, pool=10.0)

_UNCLASSIFIABLE = "无法确定"

# Duration-derived secondary groups: an UP joins 长视频 only when >=5 of its
# latest 10 uploads exceed 20 minutes, 碎片时间 when >=5 are under 5 minutes.
# These are computed server-side from cached video lengths — never taken from
# the model — and are applied only alongside a real content category, so an UP
# can never sit in one of them alone.
DURATION_GROUPS: dict[str, tuple[str, int, int]] = {
    # name -> (comparison, threshold_seconds, min_count_of_latest_10)
    "长视频": (">", 1200, 5),
    "碎片时间": ("<", 300, 5),
}


def _duration_seconds(raw: object) -> int | None:
    """Video length in seconds; accepts "SS", "MM:SS", "HH:MM:SS" and numeric strings."""
    if raw is None:
        return None
    text = str(raw).strip()
    if not text:
        return None
    parts = text.split(":")
    if all(p.isdigit() for p in parts) and len(parts) <= 3:
        seconds = 0
        for part in parts:
            seconds = seconds * 60 + int(part)
        return seconds
    try:
        return max(0, int(float(text)))
    except ValueError:
        return None


def _duration_label(seconds: int | None) -> str:
    if seconds is None:
        return ""
    minutes = seconds / 60
    return f"{minutes:.0f}分" if minutes >= 1 else "<1分"


def _duration_tallies_and_lines(
    rows: list[tuple[int, str, str | None, str | None, object]], now: datetime
) -> dict[int, dict[str, Any]]:
    """Per-UP prompt lines (latest 10, durations included) + long/short counts
    over those same 10 uploads, from one ordered row list."""
    data: dict[int, dict[str, Any]] = {}
    for up_mid, title, tname, pubdate, duration in rows:
        bucket = data.setdefault(up_mid, {"count": 0, "lines": [], "samples": [], "long10": 0, "short10": 0})
        bucket["count"] += 1
        if not title or len(bucket["lines"]) >= 10:
            continue
        rel = _relative_time(pubdate, now)
        secs = _duration_seconds(duration)
        if secs is not None:
            if secs > 1200:
                bucket["long10"] += 1
            elif secs < 300:
                bucket["short10"] += 1
        entry = f"{rel}:{title[:20]}" if rel else title[:20]
        label = _duration_label(secs)
        if label:
            entry += f"({label})"
        if tname:
            entry += f"[{tname[:6]}]"
        bucket["lines"].append(entry)
        if len(bucket["samples"]) < 3:
            bucket["samples"].append(title[:20])
    return data


def duration_groups_for_bucket(bucket: dict[str, Any] | None) -> list[str]:
    """Which duration groups an UP qualifies for, from _video_data tallies."""
    if not bucket:
        return []
    out: list[str] = []
    for name, (op, _threshold, needed) in DURATION_GROUPS.items():
        count = bucket.get("long10" if op == ">" else "short10", 0)
        if count >= needed:
            out.append(name)
    return out


def duration_groups_for(db: Session, mid: int) -> list[str]:
    """Single-UP variant used at accept time so approval enforces the same
    duration rule against current data, not stale suggestions."""
    bucket = _video_data(db, [mid], datetime.now(UTC).replace(tzinfo=None)).get(mid)
    return duration_groups_for_bucket(bucket)


def _ai_config(db: Session) -> dict[str, Any]:
    cfg = get_section_raw(db, "ai")
    if not cfg.get("base_url") or not cfg.get("api_key") or not cfg.get("model"):
        raise ApiError(400, "ai_not_configured", "AI 服务未配置：请先在设置页填写 Base URL、API Key 与模型名")
    return cfg


def _float_cfg(cfg: dict[str, Any], key: str, default: float) -> float:
    try:
        return max(0.0, min(1.0, float(cfg.get(key, default))))
    except (TypeError, ValueError):
        return default


def pick_up_mids(db: Session, batch_size: int) -> list[int]:
    """Next UPs to classify: not missing, never successfully classified."""
    rows = (
        db.query(UpUser.mid)
        .filter(UpUser.ai_status.in_(("none", "error")), UpUser.missing.is_(False))
        .order_by(UpUser.followed_at.asc(), UpUser.mid.asc())
        .limit(batch_size)
        .all()
    )
    return [row[0] for row in rows]


def _relative_time(pubdate: str | None, now: datetime) -> str | None:
    """Coarse age label for the prompt (3天前 / 2个月前 / 1年前)."""
    if not pubdate:
        return None
    try:
        dt = datetime.strptime(pubdate.strip()[:19], "%Y-%m-%d %H:%M:%S")
    except ValueError:
        return None
    seconds = max(0.0, (now - dt).total_seconds())
    if seconds < 60:
        return "刚刚"
    if seconds < 3600:
        return f"{int(seconds // 60)}分钟前"
    if seconds < 86400:
        return f"{int(seconds // 3600)}小时前"
    days = seconds / 86400
    if days < 30:
        return f"{max(1, round(days))}天前"
    if days < 365:
        return f"{int(days // 30)}个月前"
    return f"{int(days // 365)}年前"


def _video_counts(db: Session, mids: list[int]) -> dict[int, int]:
    if not mids:
        return {}
    rows = (
        db.query(Video.up_mid, func.count(Video.id))
        .filter(Video.up_mid.in_(mids))
        .group_by(Video.up_mid)
        .all()
    )
    return {mid: count for mid, count in rows}


def _video_data(db: Session, mids: list[int], now: datetime) -> dict[int, dict[str, Any]]:
    """One IN query, then per-UP: prompt lines (top 10, newest first, with
    relative timestamps and durations), evidence samples (top 3 titles),
    upload count, and long/short-duration tallies over the latest 10."""
    data: dict[int, dict[str, Any]] = {
        mid: {"count": 0, "lines": [], "samples": [], "long10": 0, "short10": 0} for mid in mids
    }
    if not mids:
        return data
    rows = (
        db.query(Video.up_mid, Video.title, Video.tname, Video.pubdate, Video.duration)
        .filter(Video.up_mid.in_(mids))
        .order_by(Video.up_mid.asc(), Video.pubdate.desc())
        .all()
    )
    data.update(_duration_tallies_and_lines([(r[0], r[1], r[2], r[3], r[4]) for r in rows], now))
    return data


def _fetch_missing_archives(db: Session, mids: list[int]) -> set[int]:
    """Fetch top uploads for UPs with no cached videos. Returns the mids a
    fetch was attempted for — evidence provenance only, never credentials."""
    counts = _video_counts(db, mids)
    missing = [mid for mid in mids if not counts.get(mid)]
    if not missing:
        return set()
    from app.services.bilibili.cookies import load_cookies
    from app.services.bilibili.followings import fetch_recent_archives

    if not load_cookies(db):
        return set()
    try:
        refreshed = fetch_recent_archives(db, missing, per_up=10, max_ups=len(missing))
        log.info("fetched archives for %d/%d unclassified UPs", refreshed, len(missing))
    except Exception:  # noqa: BLE001 - classification proceeds on cached data
        log.exception("archive prefetch failed; classifying without video data")
        return set()
    return set(missing)


def _previous_group_names(db: Session, ups: list[UpUser]) -> dict[int, str | None]:
    """Primary category at classification time, for change detection."""
    group_ids = {up.group_id for up in ups if up.group_id is not None}
    names: dict[int, str] = {}
    if group_ids:
        rows = db.query(GroupLocal.id, GroupLocal.name).filter(GroupLocal.id.in_(group_ids)).all()
        names = {gid: name for gid, name in rows}
    return {up.mid: names.get(up.group_id) for up in ups}


def _build_prompt(ups: list[UpUser], group_names: list[str], video_data: dict[int, dict[str, Any]]) -> str:
    lines = [
        f"已有分组：{'、'.join(group_names)}",
        "UP列表（mid|昵称|签名|最近投稿 相对时间:标题(时长)[分区]，最多10条，越靠前越新）：",
    ]
    for up in ups:
        sign = (up.sign or "").replace("|", "／")[:60]
        videos = ";".join(video_data.get(up.mid, {}).get("lines") or []) or "无投稿记录"
        uname = (up.uname or "").replace("|", "／")
        lines.append(f"{up.mid}|{uname}|{sign}|{videos}")
    lines.append("请输出JSON数组。")
    return "\n".join(lines)


def _clean_tags(raw: Any) -> list[str]:
    """Strip, dedupe, cap at 5 tags of at most 16 chars each."""
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    for item in raw:
        name = str(item or "").strip()[:16]
        if name and name not in out:
            out.append(name)
        if len(out) >= 5:
            break
    return out


def _normalize_keys(raw: dict[str, Any]) -> dict[str, Any]:
    """Compact keys (m/g/t/c/r) normalize onto the canonical names."""
    item: dict[str, Any] = dict(raw)
    if "m" in item and "mid" not in item:
        item["mid"] = item["m"]
    if "g" in item and "group" not in item:
        item["group"] = item["g"]
    if "t" in item and "tags" not in item:
        item["tags"] = item["t"]
    if "c" in item and "confidence" not in item:
        item["confidence"] = item["c"]
    if "r" in item and "rationale" not in item:
        item["rationale"] = item["r"]
    return item


def _parse_items(content: str) -> list[dict[str, Any]]:
    text = content.strip()
    if text.startswith("```"):
        text = text[3:]
        if text.lower().startswith("json"):
            text = text[4:]
        close = text.rfind("```")
        if close != -1:
            text = text[:close]
    start, end = text.find("["), text.rfind("]")
    if start == -1 or end <= start:
        raise ValueError("response does not contain a JSON array")
    parsed = json.loads(text[start : end + 1])
    if not isinstance(parsed, list):
        raise ValueError("response is not a JSON array")
    # Models occasionally ignore the flat format and answer
    # [{"group": "...", "ups": [{"mid": ...}, ...]}]; flatten so the run still
    # counts, then normalize keys on every item (nested ones included).
    flat: list[dict[str, Any]] = []
    for raw in parsed:
        if not isinstance(raw, dict):
            continue
        ups = raw.get("ups")
        if isinstance(ups, list) and raw.get("group"):
            flat.extend(_normalize_keys({**up, "group": raw["group"]}) for up in ups if isinstance(up, dict))
        else:
            flat.append(_normalize_keys(raw))
    return flat


_UNSUPPORTED_THINKING_PROVIDERS: set[str] = set()


def _chat(
    base_url: str,
    api_key: str,
    model: str,
    prompt: str,
    system: str | None = None,
    *,
    use_lock: bool = True,
) -> str:
    from contextlib import nullcontext

    clean_base = base_url.rstrip("/")
    provider_key = f"{clean_base}|{model}"
    guard = _CHAT_LOCK if use_lock else nullcontext()
    last_exc: Exception | None = None
    with guard:  # one conversation at a time keeps provider cache hits high for batch jobs
        for _attempt in range(2):
            try:
                payload: dict[str, Any] = {
                    "model": model,
                    "temperature": 0,
                    "messages": [
                        {"role": "system", "content": system or _SYSTEM_PROMPT},
                        {"role": "user", "content": prompt},
                    ],
                }
                if provider_key not in _UNSUPPORTED_THINKING_PROVIDERS:
                    payload.update(_EXTRA_BODY)
                resp = httpx.post(
                    clean_base + "/chat/completions",
                    headers={"Authorization": f"Bearer {api_key}"},
                    json=payload,
                    timeout=_CHAT_TIMEOUT,
                )
                if resp.status_code == 400 and "enable_thinking" in payload:
                    _UNSUPPORTED_THINKING_PROVIDERS.add(provider_key)
                    payload = {k: v for k, v in payload.items() if k != "enable_thinking"}
                    resp = httpx.post(
                        clean_base + "/chat/completions",
                        headers={"Authorization": f"Bearer {api_key}"},
                        json=payload,
                        timeout=_CHAT_TIMEOUT,
                    )
                resp.raise_for_status()
                data = resp.json()
                return str(data["choices"][0]["message"]["content"])
            except httpx.ReadTimeout as exc:
                last_exc = exc
    assert last_exc is not None
    raise last_exc


def _ups_in_order(db: Session, mids: list[int]) -> list[UpUser]:
    found = {up.mid: up for up in db.query(UpUser).filter(UpUser.mid.in_(mids)).all()}
    return [found[mid] for mid in mids if mid in found]


def classify_batch(
    db: Session,
    mids: list[int],
    instruction: str = "",
    auto_apply: bool = False,
    threshold: float = 0.9,
) -> dict:
    """Classify one batch of UPs; shared by /review/run and the job runner.

    Counter contract: classified = auto_applied + needs_review; unclassifiable
    and failed complete the partition of the batch.
    """
    result: dict[str, Any] = {
        "classified": 0,
        "auto_applied": 0,
        "needs_review": 0,
        "unclassifiable": 0,
        "failed": 0,
        "created_groups": [],
    }
    cfg = _ai_config(db)
    ups = _ups_in_order(db, mids)
    by_mid = {up.mid: up for up in ups}
    if len(by_mid) < len(mids):
        result["failed"] += len(mids) - len(ups)
    if not ups:
        return result

    previous = _previous_group_names(db, ups)
    fetched = _fetch_missing_archives(db, [up.mid for up in ups])
    now = datetime.now(UTC).replace(tzinfo=None)
    video_data = _video_data(db, [up.mid for up in ups], now)
    group_names = [g.name for g in db.query(GroupLocal).order_by(GroupLocal.sort_order).all()]
    prompt = _build_prompt(ups, group_names, video_data)
    effective_instruction = instruction.strip() or str(cfg.get("grouping_instructions") or "").strip()
    if effective_instruction:
        # appended at the END so the cached prefix (system + group list + UP
        # rows) stays byte-stable across batches with different instructions
        prompt += "\n补充要求：" + effective_instruction[:800]
    provider = urlparse(str(cfg["base_url"])).netloc
    evidence = {
        mid: {
            "video_count": video_data.get(mid, {}).get("count", 0),
            "source": "fetched" if mid in fetched else "db_cache",
            "sample_titles": video_data.get(mid, {}).get("samples", []),
        }
        for mid in video_data
    }

    try:
        content = _chat(cfg["base_url"], cfg["api_key"], cfg["model"], prompt)
        items = _parse_items(content)
    except (httpx.HTTPError, ValueError, KeyError, TypeError, json.JSONDecodeError) as exc:
        for up in ups:
            up.ai_status = "error"
        db.commit()
        log.warning("ai classification failed: %s", exc)
        raise ApiError(502, "ai_failed", f"AI 调用或解析失败：{exc}") from exc

    review_threshold = _float_cfg(cfg, "review_threshold", 0.65)
    allow_new = bool(cfg.get("allow_new_categories"))
    seen: set[int] = set()
    for item in items:
        try:
            mid = int(item.get("mid"))
        except (TypeError, ValueError):
            continue
        up = by_mid.get(mid)
        if up is None or mid in seen:
            continue
        seen.add(mid)
        # duration groups are decided by server-side video lengths only; the
        # model's opinion about them is discarded wherever it appears
        duration_tags = duration_groups_for_bucket(video_data.get(mid))
        tags = [t for t in _clean_tags(item.get("tags")) if t not in DURATION_GROUPS]
        for extra in duration_tags:
            if extra not in tags:
                tags.append(extra)
        try:
            confidence = max(0.0, min(1.0, float(item.get("confidence", 0))))
        except (TypeError, ValueError):
            confidence = 0.0
        name = str(item.get("group") or "").strip()[:64]
        if name in DURATION_GROUPS:
            name = ""  # a duration group can never be the content category
        # re-classification and post-pause batch re-runs must replace, not
        # stack: drop the previous open suggestion for this UP (decided
        # accepted/rejected history is kept)
        db.query(AiSuggestion).filter(
            AiSuggestion.up_mid == mid,
            AiSuggestion.status.in_(("pending", "unclassifiable")),
        ).delete(synchronize_session=False)
        suggestion = AiSuggestion(
            up_mid=mid,
            suggested_tags=json.dumps(tags, ensure_ascii=False),
            previous_group_name=previous.get(mid),
            evidence=json.dumps(evidence.get(mid, {}), ensure_ascii=False),
            confidence=confidence,
            rationale=str(item.get("rationale") or "")[:500],
            model=str(cfg["model"]),
            provider=provider,
            prompt_version=PROMPT_VERSION,
        )
        db.add(suggestion)
        if not name or name == _UNCLASSIFIABLE:
            suggestion.suggested_group_name = ""
            suggestion.status = "unclassifiable"
            up.ai_status = "done"
            taxonomy.set_status_labels(db, mid, ["待整理"], source="ai")
            result["unclassifiable"] += 1
            continue
        group, created = taxonomy.ensure_group(db, name, allow_create=allow_new)
        if group is None:
            # creation disabled and nothing matches: keep the raw name so a
            # human can decide (suggested_group_id stays empty)
            suggestion.suggested_group_name = name
            suggestion.status = "pending"
            up.ai_status = "pending"
            result["needs_review"] += 1
            result["classified"] += 1
            continue
        suggestion.suggested_group_name = group.name
        suggestion.suggested_group_id = group.id
        if created:
            result["created_groups"].append(group.name)
        if confidence < review_threshold:
            suggestion.status = "unclassifiable"
            up.ai_status = "done"
            taxonomy.set_status_labels(db, mid, ["待整理"], source="ai")
            result["unclassifiable"] += 1
        elif auto_apply and confidence >= threshold:
            memberships.clear_memberships(db, up)
            up.group_id = group.id  # primary
            memberships.add_membership(db, up, group.id)
            content_tags = [t for t in tags if t not in DURATION_GROUPS]
            taxonomy.set_up_tags(db, mid, content_tags, source="ai")
            # duration groups join as SECONDARY memberships next to the just
            # applied content category — never on their own
            for duration_name in duration_tags:
                duration_group, _ = taxonomy.ensure_group(db, duration_name)
                if duration_group is not None:
                    memberships.add_membership(db, up, duration_group.id)
            taxonomy.clear_status_labels(db, mid, ["待整理", "无法确定"])
            up.ai_status = "done"
            suggestion.status = "accepted"
            suggestion.decided_at = utcnow()
            result["auto_applied"] += 1
            result["classified"] += 1
        else:
            suggestion.status = "pending"
            up.ai_status = "pending"
            result["needs_review"] += 1
            result["classified"] += 1
    for up in ups:
        if up.mid not in seen:
            up.ai_status = "error"  # the model never answered for this UP
            result["failed"] += 1
    db.commit()
    return result


def run_classification(db: Session, batch_size: int = 20, instruction: str = "") -> dict:
    """Compat entry for a single manual batch; suggestions always go to
    review (never auto-applied)."""
    mids = pick_up_mids(db, batch_size)
    if not mids:
        return {
            "classified": 0,
            "auto_applied": 0,
            "needs_review": 0,
            "unclassifiable": 0,
            "failed": 0,
            "created_groups": [],
        }
    return classify_batch(db, mids, instruction=instruction, auto_apply=False)


def test_connection(db: Session) -> tuple[bool, str]:
    try:
        cfg = _ai_config(db)
    except ApiError as exc:
        return False, exc.message
    try:
        content = _chat(cfg["base_url"], cfg["api_key"], cfg["model"], "回复 pong", use_lock=False)
    except httpx.HTTPError as exc:
        return False, f"连接失败：{exc}"
    except (KeyError, ValueError) as exc:
        return False, f"响应格式异常：{exc}"
    return True, f"连接成功（模型 {cfg['model']}，回复 {content[:20]}）"


test_connection.__test__ = False  # type: ignore[attr-defined]
