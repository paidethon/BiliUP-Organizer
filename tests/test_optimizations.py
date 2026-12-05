"""Regression tests for backend sync, scheduling, native-group, LumiRSS, stats, and cookie fixes."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qsl

import httpx
import pytest
import respx
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

os.environ.setdefault("DEMO_MODE", "1")
os.environ.setdefault("APP_ENV", "test")
os.environ.setdefault("ENABLE_SCHEDULER", "0")
os.environ.setdefault("DATA_DIR", str(Path(tempfile.mkdtemp(prefix="biliup-opt-"))))

from app.config import get_settings, reset_settings_cache  # noqa: E402

reset_settings_cache()
get_settings()

from app.models import (  # noqa: E402
    AiSuggestion,
    Base,
    BilibiliAccount,
    GroupLocal,
    GroupMember,
    LumirssPushLog,
    NativeGroupMap,
    Reminder,
    UpUser,
    Video,
    WatchHistory,
)
from app.schemas import ReviewDecideIn  # noqa: E402
from app.services import lumirss as lumirss_service  # noqa: E402
from app.services import native_sync  # noqa: E402
from app.services import stats as stats_service  # noqa: E402
from app.services import sync as sync_service  # noqa: E402
from app.services.bilibili.client import API_BASE, BiliClient  # noqa: E402
from app.services.bilibili.cookies import parse_cookie_input  # noqa: E402
from app.services.settings_store import update_section  # noqa: E402

FAKE_COOKIES = {"SESSDATA": "fake_sess", "bili_jct": "fake_jct", "DedeUserID": "42"}
WBI_IMG_STEM = "0" * 32
WBI_SUB_STEM = "1" * 32


def _envelope(data: object) -> httpx.Response:
    return httpx.Response(200, json={"code": 0, "message": "0", "data": data})


@pytest.fixture
def db() -> Session:
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine)
    session = sessionmaker(bind=engine, expire_on_commit=False)()
    session.add(BilibiliAccount(id=1, login_status="active", cookie_json=json.dumps(FAKE_COOKIES)))
    session.commit()
    try:
        yield session
    finally:
        session.close()
        engine.dispose()


def test_parse_cookie_input_filters_netscape_to_bilibili_only() -> None:
    netscape = "\n".join(
        [
            "# Netscape HTTP Cookie File",
            ".bilibili.com\tTRUE\t/\tTRUE\t1999999999\tSESSDATA\tsess_val_123",
            "#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t1999999999\tbili_jct\tjct_val_456",
            ".google.com\tTRUE\t/\tTRUE\t1999999999\tSID\tshould_not_keep",
            "passport.bilibili.com\tFALSE\t/\tTRUE\t1999999999\tDedeUserID\t12345",
        ]
    )
    parsed = parse_cookie_input(netscape)
    assert parsed == {
        "SESSDATA": "sess_val_123",
        "bili_jct": "jct_val_456",
        "DedeUserID": "12345",
    }
    assert "SID" not in parsed


def test_parse_cookie_input_header_and_json() -> None:
    assert parse_cookie_input("Cookie: SESSDATA=a,b; bili_jct=c") == {"SESSDATA": "a,b", "bili_jct": "c"}
    assert parse_cookie_input('{"SESSDATA": "x", "bili_jct": "y"}') == {"SESSDATA": "x", "bili_jct": "y"}


@respx.mock
def test_zero_upload_ups_do_not_starve_archive_refresh(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(BiliClient, "_throttle", lambda self: None)
    respx.get(f"{API_BASE}/x/web-interface/nav").mock(
        return_value=_envelope(
            {
                "isLogin": True,
                "mid": 42,
                "wbi_img": {
                    "img_url": f"https://i0.hdslb.com/bfs/wbi/{WBI_IMG_STEM}.png",
                    "sub_url": f"https://i0.hdslb.com/bfs/wbi/{WBI_SUB_STEM}.png",
                },
            }
        )
    )
    # 40 zero-upload UPs + 1 active UP
    for i in range(40):
        db.add(UpUser(mid=1000 + i, uname=f"空投稿{i}", last_video_at=None))
    db.add(UpUser(mid=2001, uname="活跃UP", last_video_at="2020-01-01 00:00:00"))
    db.commit()

    def _arc_handler(request: httpx.Request) -> httpx.Response:
        mid = int(request.url.params["mid"])
        if mid == 2001:
            return _envelope(
                {
                    "list": {
                        "vlist": [
                            {
                                "bvid": "BV1active",
                                "title": "新稿件",
                                "created": 1702204169,
                                "pic": "http://i0.hdslb.com/cover.jpg",
                                "length": "04:20",
                            }
                        ]
                    },
                    "page": {"count": 1},
                }
            )
        return _envelope({"list": {"vlist": []}, "page": {"count": 0}})

    respx.get(f"{API_BASE}/x/space/wbi/arc/search").mock(side_effect=_arc_handler)

    # First run refreshes the 40 never-synced UPs and stamps archives_synced_at
    assert sync_service.refresh_archives(db) == 40
    # Second run is NOT starved by the 40 zero-upload UPs and reaches mid 2001
    assert sync_service.refresh_archives(db) == 1

    active = db.query(UpUser).filter(UpUser.mid == 2001).one()
    assert active.last_video_bvid == "BV1active"
    assert active.archives_synced_at is not None
    video = db.query(Video).filter(Video.bvid == "BV1active").one()
    assert video.cover == "https://i0.hdslb.com/cover.jpg"


def test_followings_sync_preserves_upstream_followed_at(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.services.bilibili import followings as followings_module

    monkeypatch.setattr(
        followings_module,
        "fetch_followings",
        lambda _db: [
            {
                "mid": 301,
                "uname": "老关注UP",
                "sign": "",
                "face": "",
                "official_type": -1,
                "special": False,
                "followed_at": "2021-05-20 13:14:00",
            }
        ],
    )
    sync_service.run_followings_sync(db)
    up = db.query(UpUser).filter(UpUser.mid == 301).one()
    assert up.followed_at == "2021-05-20 13:14:00"


@respx.mock
def test_native_import_and_auto_bind_same_name_tag(db: Session, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(BiliClient, "_throttle", lambda self: None)
    db.add_all([UpUser(mid=501, uname="UP501"), UpUser(mid=502, uname="UP502")])
    existing_local = GroupLocal(name="科技数码", color="#6366f1")
    db.add(existing_local)
    db.commit()

    respx.get(f"{API_BASE}/x/relation/tags").mock(
        return_value=_envelope(
            [
                {"tagid": 0, "name": "默认分组", "count": 0, "tip": ""},
                {"tagid": -10, "name": "特别关注", "count": 1, "tip": ""},
                {"tagid": 11, "name": "科技数码", "count": 1, "tip": ""},
                {"tagid": 12, "name": "独立游戏", "count": 2, "tip": ""},
            ]
        )
    )
    respx.get(f"{API_BASE}/x/relation/tag").mock(
        side_effect=lambda req: _envelope(
            [{"mid": 501}] if int(req.url.params["tagid"]) == 11 else [{"mid": 501}, {"mid": 502}]
        )
    )

    result = native_sync.import_remote_groups(db)
    assert result["imported_tags"] == 2
    assert result["created_groups"] == 1  # 科技数码 reused, 独立游戏 created
    assert result["memberships_added"] == 3
    game_group = db.query(GroupLocal).filter(GroupLocal.name == "独立游戏").one()
    assert db.query(GroupMember).filter(GroupMember.up_mid == 501).count() == 2

    # Unbind 独立游戏, then verify manual map_native_group re-binds cleanly
    native_sync.map_native_group(db, 12, None)
    assert db.query(NativeGroupMap).filter(NativeGroupMap.bili_tag_id == 12).one().local_group_id is None
    remapped = native_sync.map_native_group(db, 12, game_group.id)
    assert remapped["local_group_id"] == game_group.id


@respx.mock
def test_push_overwrite_preserves_multigroup_and_unmanaged_tags(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(BiliClient, "_throttle", lambda self: None)
    g1 = GroupLocal(name="组一")
    g2 = GroupLocal(name="组二")
    db.add_all([g1, g2])
    db.flush()
    db.add(UpUser(mid=601, uname="多组UP", group_id=g1.id))
    db.add_all([GroupMember(up_mid=601, group_id=g1.id), GroupMember(up_mid=601, group_id=g2.id)])
    db.add_all(
        [
            NativeGroupMap(bili_tag_id=1, bili_tag_name="组一", local_group_id=g1.id),
            NativeGroupMap(bili_tag_id=2, bili_tag_name="组二", local_group_id=g2.id),
        ]
    )
    db.commit()

    next_tid = {"v": 20}
    add_calls: list[dict[str, str]] = []

    respx.get(f"{API_BASE}/x/relation/tags").mock(
        return_value=_envelope(
            [
                {"tagid": 1, "name": "组一", "count": 1, "tip": ""},
                {"tagid": 2, "name": "组二", "count": 1, "tip": ""},
                {"tagid": 99, "name": "未托管保留组", "count": 1, "tip": ""},
            ]
        )
    )
    respx.get(f"{API_BASE}/x/relation/tag").mock(return_value=_envelope([{"mid": 601}]))
    respx.get(f"{API_BASE}/x/relation/tag/user").mock(
        return_value=_envelope({"-10": "特别关注", "1": "组一", "99": "未托管保留组"})
    )
    respx.post(f"{API_BASE}/x/relation/tag/del").mock(return_value=_envelope({}))

    def _create(_req: httpx.Request) -> httpx.Response:
        next_tid["v"] += 1
        return _envelope({"tagid": next_tid["v"]})

    respx.post(f"{API_BASE}/x/relation/tag/create").mock(side_effect=_create)

    def _add(req: httpx.Request) -> httpx.Response:
        add_calls.append(dict(parse_qsl(req.content.decode())))
        return _envelope({})

    respx.post(f"{API_BASE}/x/relation/tags/addUsers").mock(side_effect=_add)

    res = native_sync.push_overwrite(db)
    assert res["placed"] == 1
    assert len(add_calls) == 1
    # Must contain BOTH new managed tags (21, 22) AND unmanaged tags (-10, 99) in one atomic call!
    assert add_calls[0]["fids"] == "601"
    assert set(add_calls[0]["tagids"].split(",")) == {"-10", "21", "22", "99"}


@respx.mock
def test_lumirss_dedups_by_bvid_and_auto_resolves_reminder(
    db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.services.lumirss.time.sleep", lambda _s: None)
    update_section(
        db,
        "lumirss",
        {"base_url": "http://lumi.opt", "token": "tok", "inbox_endpoint": "/ingest", "enabled": True},
    )
    db.add(UpUser(mid=701, uname="LumiUP"))
    now = datetime.now(UTC)
    # Video A uploaded 1 hour ago, already pushed
    v_pushed = Video(
        bvid="BV1pushed",
        up_mid=701,
        title="已推送",
        pubdate=(now - timedelta(hours=1)).strftime("%Y-%m-%d %H:%M:%S"),
    )
    # Video B uploaded 3 hours ago (OLDER pubdate than last push!), newly discovered by archive sync
    v_missed = Video(
        bvid="BV1missed",
        up_mid=701,
        title="补抓视频",
        pubdate=(now - timedelta(hours=3)).strftime("%Y-%m-%d %H:%M:%S"),
    )
    db.add_all([v_pushed, v_missed])
    db.add(LumirssPushLog(bvid="BV1pushed", status="success", created_at=now.strftime("%Y-%m-%d %H:%M:%S")))
    db.add(
        Reminder(
            rule_key="lumirss_failure",
            severity="warning",
            title="LumiRSS 推送失败",
            body="old error",
            entity_type="system",
            entity_id="lumirss",
            dedup_key="lumirss_failure:system",
            status="open",
        )
    )
    db.commit()

    respx.post("http://lumi.opt/ingest").mock(return_value=httpx.Response(200, json={"status": "created"}))
    out = lumirss_service.push_pending(db)
    assert out == {"pushed": 1, "failed": 0}
    pushed_bvids = {r.bvid for r in db.query(LumirssPushLog).filter(LumirssPushLog.status == "success").all()}
    assert "BV1missed" in pushed_bvids
    assert (
        db.query(Reminder).filter(Reminder.dedup_key == "lumirss_failure:system").one().status == "resolved"
    )


def test_heatmap_multi_week_counts_per_date_not_multiplied(db: Session) -> None:
    # One watch on Monday 2026-09-21 20:00 Shanghai (UTC 12:00), zero on Monday 2026-09-28
    db.add(
        WatchHistory(
            bvid="BV1hm1",
            up_mid=801,
            title="热力图测试",
            view_at="2026-09-21 12:00:00",
            progress=60,
            duration_seconds=120,
        )
    )
    db.commit()
    now = datetime(2026, 10, 6, 0, 0, tzinfo=UTC)
    payload = stats_service.range_stats(db, date(2026, 9, 21), date(2026, 10, 5), extras=True, now=now)
    days = {d["date"]: d for d in payload["heatmap"]["days"]}
    assert days["2026-09-21"]["hours"][20]["views"] == 1
    assert days["2026-09-28"]["hours"][20]["views"] == 0


def test_review_decide_accepts_override_and_unclassifiable(db: Session) -> None:
    from app.api.review_routes import decide as decide_route

    class _Admin:
        username = "tester"

    g_wrong = GroupLocal(name="错误建议组")
    g_right = GroupLocal(name="人工修正组")
    db.add_all([g_wrong, g_right])
    db.flush()
    up = UpUser(mid=901, uname="待修正UP", ai_status="done")
    db.add(up)
    s = AiSuggestion(
        up_mid=901,
        suggested_group_id=g_wrong.id,
        suggested_group_name=g_wrong.name,
        suggested_tags=json.dumps(["旧标签"]),
        confidence=0.4,
        model="m",
        status="unclassifiable",
    )
    db.add(s)
    db.commit()

    res = decide_route(
        ReviewDecideIn(
            ids=[s.id],
            decision="accept",
            override_group_id=g_right.id,
            override_tags=["新标签A"],
        ),
        _Admin(),
        db,
    )
    assert res["applied"] == 1
    db.refresh(up)
    assert up.group_id == g_right.id
    member_gids = {gm.group_id for gm in db.query(GroupMember).filter(GroupMember.up_mid == 901).all()}
    assert member_gids == {g_right.id}  # wrong group was NEVER added!


def test_rich_history_and_multi_week_trends_analytics(db: Session) -> None:
    g_tech = GroupLocal(name="数码")
    db.add(g_tech)
    db.flush()
    up_f = UpUser(mid=5001, uname="已关注数码UP", group_id=g_tech.id, missing=False)
    db.add(up_f)
    db.add(GroupMember(up_mid=5001, group_id=g_tech.id))
    db.add(
        Video(
            bvid="BV1fresh",
            up_mid=5001,
            title="首发评测",
            pubdate="2026-10-01 10:00:00",
            tname="数码",
        )
    )
    # 2026-10-01 14:30 UTC = 2026-10-01 22:30 Shanghai (evening daypart)
    db.add_all(
        [
            WatchHistory(
                bvid="BV1fresh",
                up_mid=5001,
                title="首发评测",
                view_at="2026-10-01 14:30:00",
                progress=-1,
                duration_seconds=600,
            ),
            WatchHistory(
                bvid="BV1wild",
                up_mid=9999,
                title="野生推荐视频",
                view_at="2026-10-01 14:45:00",
                progress=150,
                duration_seconds=300,
            ),
        ]
    )
    db.commit()

    now = datetime(2026, 10, 4, 12, 0, tzinfo=UTC)
    full = stats_service.range_stats(
        db,
        date(2026, 9, 28),
        date(2026, 10, 5),
        include_prev=True,
        extras=True,
        now=now,
    )
    assert full["views"] == 2
    assert full["finished_count"] == 1
    assert full["avg_completion_pct"] == 75.0
    assert full["followed_split"]["followed_views"] == 1
    assert full["followed_split"]["unfollowed_views"] == 1
    assert len(full["unfollowed_top_ups"]) == 1
    assert full["unfollowed_top_ups"][0]["mid"] == 9999
    assert full["video_age_buckets"]["fresh_7d_ratio"] == 1.0
    assert any(dp["key"] == "evening" and dp["views"] == 2 for dp in full["dayparts"])
    assert full["insights"]["peak_hour"]["hour"] == 22

    # Scoped by group_id filters out unfollowed UP 9999
    scoped = stats_service.range_stats(
        db,
        date(2026, 9, 28),
        date(2026, 10, 5),
        group_id=g_tech.id,
        extras=True,
        now=now,
    )
    assert scoped["views"] == 1
    assert scoped["distinct_ups"] == 1

    trends = stats_service.multi_week_trends(db, anchor_week_start=date(2026, 9, 28), weeks=4, now=now)
    assert len(trends["weeks"]) == 4
    assert trends["weeks"][-1]["views"] == 2
    assert "数码" in trends["group_series"]["groups"]
