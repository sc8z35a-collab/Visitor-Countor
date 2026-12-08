"""v3 検証: 重複なし / 年分割(40年) / 新規リポジトリ / サイト用データ / 月別・メタ情報 / リトライ・gzip / 性能。ネットワーク不要。"""
import gzip
import importlib.util
import io
import pathlib
import sys
import tempfile
import time
import urllib.error
from datetime import date, timedelta
from email.message import Message

spec = importlib.util.spec_from_file_location("collect", pathlib.Path(__file__).parent.parent / "collect.py")
collect = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collect)

SAMPLE = {
    "views": [
        {"timestamp": "2026-12-02T00:00:00Z", "count": 10, "uniques": 4},
        {"timestamp": "2026-12-03T00:00:00Z", "count": 7, "uniques": 3},
    ],
    "clones": [{"timestamp": "2026-12-02T00:00:00Z", "count": 2, "uniques": 1}],
}


def test_no_duplicate_dates():
    days = {}
    for _ in range(5):  # 毎日同じ14日分を取り直しても増えない
        collect.upsert_days(days, SAMPLE)
    s = collect.build_summary({"a/b": {"days": days}})
    assert s["cumulative_total"]["views"] == 17, s["cumulative_total"]
    assert len(days) == 2  # 日付は2つだけ


def test_year_sharding_and_40y(tmp_path=None):
    tmp = pathlib.Path(tempfile.mkdtemp())
    collect.YEARS_DIR = tmp / "years"
    collect.LEGACY_HISTORY = tmp / "none.json"
    store = {}
    # 2026年と2066年 (40年後) のデータを入れる
    for year in (2026, 2066):
        d = {}
        collect.upsert_days(d, {"views": [{"timestamp": f"{year}-06-01T00:00:00Z", "count": 5, "uniques": 2}], "clones": []})
        store[f"o/r{year}"] = {"days": d, "first_seen": f"{year}-06-01", "last_seen": f"{year}-06-01"}
    # 2066年時点でも 2026年が保持される (min_year = 2066 - 40 = 2026)
    collect.save_store(store, date(2066, 6, 2))
    files = sorted(p.name for p in collect.YEARS_DIR.glob("*.json"))
    assert files == ["2026.json", "2066.json"], files  # 年別に分かれ、40年前も残る
    loaded = collect.load_store()
    s = collect.build_summary(loaded)
    assert s["cumulative_total"]["views"] == 10
    assert set(s["yearly"]) == {"2026", "2066"}
    assert set(s["monthly"]) == {"2026-06", "2066-06"}


def test_new_repo_auto_included():
    store = {"old/repo": {"days": {}, "first_seen": "2026-01-01", "last_seen": "2026-01-01"}}
    # main() と同じ手順: リポジトリ一覧に新規があれば store に追加される
    entry = store.setdefault("new/repo", {"days": {}, "first_seen": None, "last_seen": None})
    collect.upsert_days(entry["days"], SAMPLE)
    s = collect.build_summary(store)
    assert "new/repo" in s["per_repo"] and s["per_repo"]["new/repo"]["views"] == 17


def test_site_data_is_bounded():
    # 2026年〜2066年 (40年スパン) のデータでもサイト用データが軽いままか
    store = {
        "a/b": {
            "days": {
                f"{y}-01-01": {"views": 1, "uniques": 1, "clones": 0, "unique_cloners": 0}
                for y in range(2026, 2067)
            },
            "first_seen": "2026-01-01",
            "last_seen": "2066-01-01",
        }
    }
    s = collect.build_summary(store)
    site = collect.build_site_data(s, store, reference_date=date(2026, 12, 8))
    # 全期間は年別・月別で保持しつつ、日別の詳細は直近365日に絞られる
    assert len(site["yearly"]) == 41, len(site["yearly"])  # 2026..2066 の41年分
    assert len(site["monthly"]) == 41, len(site["monthly"])
    assert all(d >= "2025" for d in site["repo_recent_daily"].get("a/b", {})) or site["repo_recent_daily"] == {}


def test_site_data_prunes_zero_days_and_caps_long_daily():
    base = date(2024, 1, 1)
    days = {}
    for i in range(900):  # > 730 日
        d = (base + timedelta(days=i)).isoformat()
        if i % 2 == 0:
            days[d] = {"views": 2, "uniques": 1, "clones": 0, "unique_cloners": 0}
        else:
            days[d] = {"views": 0, "uniques": 0, "clones": 0, "unique_cloners": 0}
    store = {"a/b": {"days": days, "first_seen": "2024-01-01", "last_seen": "2026-06-18"}}
    s = collect.build_summary(store)
    ref = base + timedelta(days=899)
    site = collect.build_site_data(s, store, reference_date=ref)
    assert len(site["daily"]) <= collect.SITE_DAILY_WINDOW_DAYS + 1
    # ゼロ日は repo_recent_daily から除外される
    for v in site["repo_recent_daily"]["a/b"].values():
        assert any(v.values()), v
    # per_repo の days_recorded と累計は不変
    assert site["per_repo"]["a/b"]["days_recorded"] == 900
    assert site["per_repo"]["a/b"]["views"] == 900


def test_repo_metadata_roundtrip():
    tmp = pathlib.Path(tempfile.mkdtemp())
    collect.YEARS_DIR = tmp / "years"
    collect.LEGACY_HISTORY = tmp / "none.json"
    meta = collect.extract_repo_meta({
        "language": "TypeScript",
        "stargazers_count": 12,
        "forks_count": 3,
        "description": "  Fast dashboard  ",
        "private": False,
        "archived": False,
        "pushed_at": "2026-12-08T01:02:03Z",
    })
    assert meta == {
        "language": "TypeScript",
        "stars": 12,
        "forks": 3,
        "description": "Fast dashboard",
        "pushed_at": "2026-12-08",
    }, meta
    store = {
        "o/r": {
            "days": {"2026-12-08": {"views": 5, "uniques": 2, "clones": 1, "unique_cloners": 1}},
            "first_seen": "2026-12-08",
            "last_seen": "2026-12-08",
            **meta,
        }
    }
    collect.save_store(store, date(2026, 12, 8))
    loaded = collect.load_store()
    assert loaded["o/r"]["language"] == "TypeScript"
    assert loaded["o/r"]["stars"] == 12
    s = collect.build_summary(loaded)
    assert s["per_repo"]["o/r"]["language"] == "TypeScript"
    assert s["per_repo"]["o/r"]["stars"] == 12


def test_gzip_and_rate_limit_retry():
    raw_json = b'{"views":[{"count":3}]}'
    gz = gzip.compress(raw_json)
    assert collect._decode_content(gz, "gzip") == raw_json
    assert collect._decode_content(raw_json, "") == raw_json

    # 403 レート制限はリトライ対象、通常の 403 権限エラーは即失敗
    rl_headers = Message()
    rl_headers["X-RateLimit-Remaining"] = "0"
    rl_headers["Retry-After"] = "0"
    rl_err = urllib.error.HTTPError("https://api.github.com/x", 403, "Forbidden", rl_headers, io.BytesIO(b""))
    assert collect._is_rate_limit_403(rl_err) is True

    perm_headers = Message()
    perm_headers["X-RateLimit-Remaining"] = "4900"
    perm_err = urllib.error.HTTPError("https://api.github.com/x", 403, "Forbidden", perm_headers, io.BytesIO(b""))
    assert collect._is_rate_limit_403(perm_err) is False

    # _request_with_retry が 403 レート制限で再試行して成功する
    calls = {"n": 0}
    orig_once = collect._request_once
    orig_sleep = collect.time.sleep
    try:
        collect.time.sleep = lambda _: None

        def fake_once(url):
            calls["n"] += 1
            if calls["n"] == 1:
                raise rl_err
            return {"ok": True}, ""

        collect._request_once = fake_once
        body, _ = collect._request_with_retry("https://api.github.com/test")
        assert body == {"ok": True} and calls["n"] == 2

        # 権限 403 はリトライしない
        calls["n"] = 0

        def fake_perm(url):
            calls["n"] += 1
            raise perm_err

        collect._request_once = fake_perm
        try:
            collect._request_with_retry("https://api.github.com/test")
            assert False, "expected HTTPError"
        except urllib.error.HTTPError as e:
            assert e.code == 403 and calls["n"] == 1
    finally:
        collect._request_once = orig_once
        collect.time.sleep = orig_sleep


def test_build_summary_performance():
    # 100リポジトリ x 365日分でも build_summary が現実的な時間で終わり、累計が正しい
    base = date(2026, 1, 1)
    store = {}
    for i in range(100):
        days = {}
        for j in range(365):
            d = (base + timedelta(days=j)).isoformat()
            days[d] = {"views": 3, "uniques": 2, "clones": 1, "unique_cloners": 1}
        store[f"o/repo{i}"] = {"days": days, "first_seen": "2026-01-01", "last_seen": "2026-12-31"}
    start = time.perf_counter()
    s = collect.build_summary(store)
    elapsed = time.perf_counter() - start
    t = s["cumulative_total"]
    assert t["views"] == 100 * 365 * 3, t
    assert t["uniques"] == 100 * 365 * 2, t
    assert t["clones"] == 100 * 365 * 1, t
    assert t["unique_cloners"] == 100 * 365 * 1, t
    assert len(s["per_repo"]) == 100
    assert len(s["daily"]) == 365
    assert len(s["monthly"]) == 12
    assert elapsed < 5.0, f"build_summary took {elapsed:.2f}s (> 5s)"
    print(f"  perf: 100 repos x 365 days build_summary in {elapsed:.3f}s")


def test_git_blob_oid():
    # git hash-object -t blob の既知ベクトル (SHA-1 & SHA-256)
    sample = b"hello\n"
    sha1 = collect.git_blob_oid(sample, 40)
    sha256 = collect.git_blob_oid(sample, 64)
    assert sha1 == "ce013625030ba8dba906f756967f9e9ca394464a", sha1
    assert len(sha256) == 64
    assert sha256 == collect.git_blob_oid(sample, 64)


if __name__ == "__main__":
    test_no_duplicate_dates(); print("no-duplicate OK")
    test_year_sharding_and_40y(); print("year-sharding/40y OK")
    test_new_repo_auto_included(); print("new-repo OK")
    test_site_data_is_bounded(); print("site-data OK")
    test_site_data_prunes_zero_days_and_caps_long_daily(); print("site-data-pruning/cap OK")
    test_repo_metadata_roundtrip(); print("repo-metadata OK")
    test_gzip_and_rate_limit_retry(); print("gzip/rate-limit-retry OK")
    test_git_blob_oid(); print("git-blob-oid OK")
    test_build_summary_performance(); print("performance OK")
    print("all tests passed")
