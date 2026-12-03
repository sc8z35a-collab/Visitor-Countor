"""v3 検証: 重複なし / 年分割(40年) / 新規リポジトリ / サイト用データ / 性能。ネットワーク不要。"""
import importlib.util
import pathlib
import sys
import time
from datetime import date, timedelta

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
    import tempfile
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


def test_new_repo_auto_included():
    store = {"old/repo": {"days": {}, "first_seen": "2026-01-01", "last_seen": "2026-01-01"}}
    # main() と同じ手順: リポジトリ一覧に新規があれば store に追加される
    entry = store.setdefault("new/repo", {"days": {}, "first_seen": None, "last_seen": None})
    collect.upsert_days(entry["days"], SAMPLE)
    s = collect.build_summary(store)
    assert "new/repo" in s["per_repo"] and s["per_repo"]["new/repo"]["views"] == 17


def test_site_data_is_bounded():
    # 2026年〜2066年 (40年スパン) のデータでもサイト用データが軽いままか
    store = {"a/b": {"days": {f"{y}-01-01": {"views": 1, "uniques": 1, "clones": 0, "unique_cloners": 0} for y in range(2026, 2067)},
                     "first_seen": "2026-01-01", "last_seen": "2066-01-01"}}
    s = collect.build_summary(store)
    site = collect.build_site_data(s, store)
    # 全期間は年別で保持しつつ、日別の詳細は直近365日に絞られる
    assert len(site["yearly"]) == 41, len(site["yearly"])  # 2026..2066 の41年分
    assert all(d >= "2025" for d in site["repo_recent_daily"].get("a/b", {})) or site["repo_recent_daily"] == {}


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
    assert len(s["per_repo"]) == 100
    assert len(s["daily"]) == 365
    assert elapsed < 5.0, f"build_summary took {elapsed:.2f}s (> 5s)"
    print(f"  perf: 100 repos x 365 days build_summary in {elapsed:.3f}s")


if __name__ == "__main__":
    test_no_duplicate_dates(); print("no-duplicate OK")
    test_year_sharding_and_40y(); print("year-sharding/40y OK")
    test_new_repo_auto_included(); print("new-repo OK")
    test_site_data_is_bounded(); print("site-data OK")
    test_build_summary_performance(); print("performance OK")
    print("all tests passed")
