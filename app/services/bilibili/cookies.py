from __future__ import annotations

import json

from sqlalchemy.orm import Session

from app.auth import get_bilibili_account


def load_cookies(db: Session) -> dict[str, str]:
    """Stored Bilibili cookies for the account row (empty dict when logged out)."""
    account = get_bilibili_account(db)
    if not account.cookie_json:
        return {}
    try:
        data: dict[str, str] = json.loads(account.cookie_json)
        return data
    except json.JSONDecodeError:
        return {}


def _is_bilibili_domain(domain: str) -> bool:
    cleaned = domain.strip().lower()
    if cleaned.startswith("#httponly_"):
        cleaned = cleaned[len("#httponly_") :].strip()
    cleaned = cleaned.lstrip(".")
    return cleaned == "bilibili.com" or cleaned.endswith(".bilibili.com")


def parse_cookie_input(raw: str) -> dict[str, str]:
    """Parse Bilibili cookies from a Cookie header, JSON map, or Netscape cookies.txt.

    Filters strictly to ``bilibili.com`` domains when reading Netscape cookie
    files so third-party cookies in a full browser export are discarded
    immediately in memory and never persisted.
    """
    text = (raw or "").strip()
    if not text:
        return {}

    if text.startswith("{") and text.endswith("}"):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                return {
                    str(k).strip(): str(v).strip()
                    for k, v in parsed.items()
                    if str(k).strip() and str(v).strip()
                }
        except json.JSONDecodeError:
            pass

    lines = [line.strip() for line in text.splitlines() if line.strip()]
    is_netscape = any(
        "\t" in line and (not line.startswith("#") or line.lower().startswith("#httponly_")) for line in lines
    )
    if is_netscape:
        cookies: dict[str, str] = {}
        for line in lines:
            lower = line.lower()
            if line.startswith("#") and not lower.startswith("#httponly_"):
                continue
            parts = line.split("\t")
            if len(parts) < 7:
                continue
            domain, _flag, _path, _secure, _expiry, name, value = (
                parts[0],
                parts[1],
                parts[2],
                parts[3],
                parts[4],
                parts[5].strip(),
                parts[6].strip(),
            )
            if not _is_bilibili_domain(domain):
                continue
            if name and value:
                cookies[name] = value
        return cookies

    # Standard Cookie header or newline/semicolon separated key=value pairs
    if text.lower().startswith("cookie:"):
        text = text.split(":", 1)[1].strip()
    cookies = {}
    for chunk in text.replace("\r", ";").replace("\n", ";").split(";"):
        chunk = chunk.strip()
        if not chunk or "=" not in chunk:
            continue
        k, v = chunk.split("=", 1)
        k = k.strip()
        v = v.strip()
        if k and v:
            cookies[k] = v
    return cookies
