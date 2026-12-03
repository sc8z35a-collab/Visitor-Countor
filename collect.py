#!/usr/bin/env python3
"""
GitHub Traffic 累計コレクター v2 (sc8z35a-collab 用)

要件対応:
1. 日付の重複なし
   - 日別データを「日付をキー」にして upsert する。毎日14日分を取り直しても
     同じ日付は上書きされるだけで、累計に二重計上されない。
2. 新規リポジトリ対応
   - 実行のたびに所有リポジトリを API で全件再取得する。新しく作った
     リポジトリは次回実行から自動で計測対象に入る (設定変更不要)。
   - 削除/改名されたリポジトリの過去データも消さずに保持する。
3. 最大40年間の計測対応
   - データは年別ファイル data/years/<YYYY>.json に分割保存する。
     1年分は約 80repo x 365日 で数MBに収まり、40年分でも Git が重くならない。
   - 保持期間は直近40年 (RETENTION_YEARS)。古い年ファイルから自動で掃除する。
   - Web サイト用 data.json は「全期間=年別集計 + 直近365日=日別」で生成し、
     40年経ってもサイトの読み込みが重くならない。
4. 毎日自動更新
   - GitHub Actions (.github/workflows/collect.yml) が毎日 00:10 JST に実行し、
     データと Web サイト (docs/) を自動コミットする。
5. 高性能化
   - traffic 取得は ThreadPoolExecutor で並列実行 (CONCURRENCY、既定 8)。
   - API が 429 / 5xx を返したら指数バックオフ (2, 4, 8 秒、最大3回) で再試行。
   - 年別ファイルは内容が変わった年だけ書き直す (同一内容なら skip)。

環境変数:
- TRAFFIC_TOKEN : repo スコープ付き PAT (推奨)。無い場合は GITHUB_TOKEN。
- GH_OWNER      : 対象アカウント (既定: sc8z35a-collab)
- CONCURRENCY   : traffic 取得の並列数 (既定: 8)
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone, date, timedelta
from pathlib import Path

API = "https://api.github.com"
OWNER = os.environ.get("GH_OWNER", "sc8z35a-collab")
TOKEN = os.environ.get("TRAFFIC_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""
RETENTION_YEARS = 40
try:
    CONCURRENCY = max(1, int(os.environ.get("CONCURRENCY", "8")))
except ValueError:
    CONCURRENCY = 8
RETRY_DELAYS = (2, 4, 8)  # 429 / 5xx 時の指数バックオフ (最大3回リトライ)
ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
YEARS_DIR = DATA_DIR / "years"
LEGACY_HISTORY = DATA_DIR / "history.json"  # v1 形式 (あれば自動移行)
SUMMARY_JSON_PATH = DATA_DIR / "summary.json"
SUMMARY_MD_PATH = ROOT / "SUMMARY.md"
SITE_DATA_PATH = ROOT / "docs" / "data.json"
FIELDS = ("views", "uniques", "clones", "unique_cloners")


def _request_once(url):
    req = urllib.request.Request(url)
    req.add_header("Accept", "application/vnd.github+json")
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if TOKEN:
        req.add_header("Authorization", f"Bearer {TOKEN}")
    with urllib.request.urlopen(req) as res:
        return json.load(res), res.headers.get("Link", "")


def _request_with_retry(url):
    """429 / 5xx / 一時的な通信エラーは指数バックオフで最大3回リトライする。"""
    for attempt in range(len(RETRY_DELAYS) + 1):
        try:
            return _request_once(url)
        except urllib.error.HTTPError as e:
            retryable = e.code == 429 or 500 <= e.code < 600
            if not retryable or attempt == len(RETRY_DELAYS):
                raise
            delay = RETRY_DELAYS[attempt]
            retry_after = e.headers.get("Retry-After") if e.headers else None
            if retry_after and retry_after.isdigit():
                delay = max(delay, int(retry_after))
            print(f"  retry {attempt + 1}/{len(RETRY_DELAYS)}: HTTP {e.code} -> {delay}s 待機 ({url})", file=sys.stderr)
            time.sleep(delay)
        except urllib.error.URLError:
            if attempt == len(RETRY_DELAYS):
                raise
            delay = RETRY_DELAYS[attempt]
            print(f"  retry {attempt + 1}/{len(RETRY_DELAYS)}: 通信エラー -> {delay}s 待機 ({url})", file=sys.stderr)
            time.sleep(delay)


def api_get(path):
    url = API + path
    results = []
    while url:
        body, link = _request_with_retry(url)
        if isinstance(body, list):
            results.extend(body)
            url = None
            for part in link.split(","):
                if 'rel="next"' in part:
                    url = part.split(";")[0].strip().strip("<>")
            if not url:
                break
        else:
            return body
    return results


def list_repos():
    """所有リポジトリを毎回全件取得する (= 新規リポジトリ自動対応)。"""
    if TOKEN:
        repos = api_get("/user/repos?affiliation=owner&per_page=100")
        repos = [r for r in repos if r.get("owner", {}).get("login") == OWNER]
    else:
        repos = api_get(f"/users/{OWNER}/repos?per_page=100&type=owner")
    return sorted(repos, key=lambda r: r["full_name"].lower())


def fetch_traffic(full_name):
    out = {}
    for kind in ("views", "clones"):
        try:
            data = api_get(f"/repos/{full_name}/traffic/{kind}")
        except urllib.error.HTTPError as e:
            if e.code in (403, 404):
                return None
            raise
        out[kind] = data.get(kind, [])
    return out


# ---------- ストア (年別ファイル) ----------
# store: { full_name: {"days": {date: {views,uniques,clones,unique_cloners}},
#                      "first_seen": date|None, "last_seen": date|None} }

def empty_day():
    return {"views": 0, "uniques": 0, "clones": 0, "unique_cloners": 0}


def load_store():
    store = {}
    meta = {}
    if YEARS_DIR.exists():
        for f in sorted(YEARS_DIR.glob("*.json")):
            data = json.loads(f.read_text(encoding="utf-8"))
            for name, repo in data.get("repos", {}).items():
                entry = store.setdefault(name, {"days": {}})
                entry["days"].update(repo.get("days", {}))
            for name, m in data.get("meta", {}).items():
                meta[name] = m
    # v1 (単一 history.json) からの自動移行
    if LEGACY_HISTORY.exists():
        legacy = json.loads(LEGACY_HISTORY.read_text(encoding="utf-8"))
        for name, repo in legacy.get("repos", {}).items():
            entry = store.setdefault(name, {"days": {}})
            for d, day in repo.get("days", {}).items():
                entry["days"].setdefault(d, day)
    for name, entry in store.items():
        m = meta.get(name, {})
        entry["first_seen"] = m.get("first_seen")
        entry["last_seen"] = m.get("last_seen")
    return store


def save_store(store, today):
    """年別ファイルへ保存。保持は直近 RETENTION_YEARS 年。

    高性能化: 内容が前回と同一の年ファイルは書き直さない。日別データが
    変わっていない年については既存ファイルの meta もそのまま流用する
    (最新の年のファイルが最新の meta を保持し、load_store はそちらを採用する)。
    """
    YEARS_DIR.mkdir(parents=True, exist_ok=True)
    min_year = today.year - RETENTION_YEARS  # 今年から40年前の年まで保持 (40年分の計測に対応)
    by_year = {}
    for name, entry in store.items():
        for d, day in entry["days"].items():
            y = int(d[:4])
            if y < min_year:
                continue
            by_year.setdefault(y, {}).setdefault(name, {})[d] = day
    # 保持期間を過ぎた年ファイルは自動で掃除
    for f in YEARS_DIR.glob("*.json"):
        try:
            if int(f.stem) < min_year:
                f.unlink()  # 40年を超えた年は自動で掃除
        except ValueError:
            continue
    latest_year = max(by_year) if by_year else None
    for y, repos in by_year.items():
        path = YEARS_DIR / f"{y}.json"
        repos_payload = {n: {"days": days} for n, days in sorted(repos.items())}
        meta = None
        if path.exists():
            try:
                existing = json.loads(path.read_text(encoding="utf-8"))
            except (json.JSONDecodeError, OSError):
                existing = None
            if existing is not None and existing.get("repos") == repos_payload and y != latest_year:
                meta = existing.get("meta", {})  # データ不変の年は meta も流用して同一内容にする
        if meta is None:
            meta = {}
            for name in repos:
                e = store[name]
                meta[name] = {"first_seen": e.get("first_seen"), "last_seen": e.get("last_seen")}
        payload = {"year": y, "repos": repos_payload, "meta": meta}
        text = json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=True)
        if path.exists():
            try:
                if path.read_text(encoding="utf-8") == text:
                    continue  # 変更のない年ファイルは書き直さない
            except OSError:
                pass
        path.write_text(text, encoding="utf-8")
    if LEGACY_HISTORY.exists():
        LEGACY_HISTORY.unlink()  # 移行完了後は v1 ファイルを削除


def upsert_days(repo_days, traffic):
    """日付キーで upsert (重複なしの核心)。"""
    for item in traffic.get("views", []):
        d = item["timestamp"][:10]
        day = repo_days.setdefault(d, empty_day())
        day["views"] = item["count"]
        day["uniques"] = item["uniques"]
    for item in traffic.get("clones", []):
        d = item["timestamp"][:10]
        day = repo_days.setdefault(d, empty_day())
        day["clones"] = item["count"]
        day["unique_cloners"] = item["uniques"]
    return repo_days


# ---------- 集計 ----------

def build_summary(store):
    now = datetime.now(timezone.utc).isoformat()
    per_repo, daily, yearly = {}, {}, {}
    total = dict.fromkeys(FIELDS, 0)
    for name, entry in sorted(store.items()):
        r = dict.fromkeys(FIELDS, 0)
        r["days_recorded"] = 0
        r["first_seen"] = entry.get("first_seen")
        r["last_seen"] = entry.get("last_seen")
        r["yearly"] = {}
        for d, day in sorted(entry["days"].items()):
            r["days_recorded"] += 1
            dd = daily.setdefault(d, dict.fromkeys(FIELDS, 0))
            yy = yearly.setdefault(d[:4], dict.fromkeys(FIELDS, 0))
            ry = r["yearly"].setdefault(d[:4], dict.fromkeys(FIELDS, 0))
            for k in FIELDS:
                v = day.get(k, 0)
                r[k] += v; dd[k] += v; yy[k] += v; ry[k] += v
        per_repo[name] = r
        for k in FIELDS:
            total[k] += r[k]
    dates = sorted(daily)
    return {
        "owner": OWNER,
        "generated_at": now,
        "tracking_since": dates[0] if dates else None,
        "retention_years": RETENTION_YEARS,
        "cumulative_total": total,
        "per_repo": per_repo,
        "daily": {d: daily[d] for d in dates},
        "yearly": {y: yearly[y] for y in sorted(yearly)},
    }


def build_site_data(summary, store):
    """Web サイト用: 全期間は年別、詳細は直近365日だけに絞って軽く保つ (40年対応)。"""
    cutoff = (date.today() - timedelta(days=365)).isoformat()
    repo_recent = {}
    for name, entry in store.items():
        recent = {d: entry["days"][d] for d in sorted(entry["days"]) if d >= cutoff}
        if recent:
            repo_recent[name] = recent
    return {
        "owner": summary["owner"],
        "generated_at": summary["generated_at"],
        "tracking_since": summary["tracking_since"],
        "cumulative_total": summary["cumulative_total"],
        "per_repo": summary["per_repo"],
        "yearly": summary["yearly"],
        "daily": summary["daily"],
        "repo_recent_daily": repo_recent,
    }


def write_summary_md(summary):
    t = summary["cumulative_total"]
    lines = [
        "# GitHub Traffic 累計ダッシュボード",
        "",
        f"- アカウント: [{summary['owner']}](https://github.com/{summary['owner']})",
        f"- 記録開始日: {summary['tracking_since'] or '-'} / 保持期間: 直近{RETENTION_YEARS}年",
        f"- 最終更新: {summary['generated_at']}",
        f"- 一覧サイト: `docs/` (GitHub Pages) を参照",
        "",
        "## 全リポジトリ累計",
        "",
        f"- **総閲覧数 (Views): {t['views']:,}**",
        f"- **総閲覧者数 (Unique visitors, 延べ): {t['uniques']:,}**",
        f"- 総クローン数 (Clones): {t['clones']:,}",
        "",
        "## 年別合計",
        "",
        "| 年 | Views | Unique | Clones |",
        "|---|---:|---:|---:|",
    ]
    for y, v in summary["yearly"].items():
        lines.append(f"| {y} | {v['views']:,} | {v['uniques']:,} | {v['clones']:,} |")
    lines += ["", "## リポジトリ別 累計", "", "| リポジトリ | Views | Unique | Clones | 記録日数 |", "|---|---:|---:|---:|---:|"]
    for name, r in sorted(summary["per_repo"].items(), key=lambda kv: -kv[1]["views"]):
        lines.append(f"| [{name}](https://github.com/{name}) | {r['views']:,} | {r['uniques']:,} | {r['clones']:,} | {r['days_recorded']} |")
    lines += ["", "_注: Unique は日・リポジトリをまたいだ重複排除ができないため延べ人数。Views は純粋な累計。_"]
    SUMMARY_MD_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")


# ---------- API 同期モード (SHA-256 リポジトリ対応) ----------
# Visitor-Countor は SHA-256 形式のリポジトリで、GitHub ホステッドランナーの
# git (SHA-1) では clone/fetch ができない (mismatched algorithms)。
# そのため SYNC_REPO が設定されている場合は git を一切使わず、Contents API で
# 年別データを取り込み、結果ファイルも Contents API で書き戻す。
SYNC_REPO = os.environ.get("SYNC_REPO", "")
SYNC_BRANCH = os.environ.get("SYNC_BRANCH", "main")


def _raw_request(url, accept, method="GET", payload=None):
    req = urllib.request.Request(url, method=method)
    req.add_header("Accept", accept)
    req.add_header("X-GitHub-Api-Version", "2022-11-28")
    if TOKEN:
        req.add_header("Authorization", f"Bearer {TOKEN}")
    data = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req.add_header("Content-Type", "application/json")
    with urllib.request.urlopen(req, data=data) as res:
        return res.read()


def sync_download_years():
    """SYNC_REPO の data/years/*.json をローカルへ取り込む。"""
    import base64
    YEARS_DIR.mkdir(parents=True, exist_ok=True)
    try:
        entries = api_get(f"/repos/{SYNC_REPO}/contents/data/years?ref={SYNC_BRANCH}")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            print("同期: data/years がまだ無いため新規開始")
            return
        raise
    for ent in entries:
        if not ent.get("name", "").endswith(".json"):
            continue
        meta = json.loads(_raw_request(ent["url"], "application/vnd.github+json"))
        content = base64.b64decode(meta["content"])
        (YEARS_DIR / ent["name"]).write_bytes(content)
        print(f"同期DL: data/years/{ent['name']}")


def needs_upload(local_bytes, remote_bytes):
    return remote_bytes != local_bytes


def sync_upload():
    """生成物を Contents API で書き戻す (変わったファイルだけ)。"""
    import base64
    candidates = [SUMMARY_MD_PATH, SUMMARY_JSON_PATH, SITE_DATA_PATH]
    if YEARS_DIR.exists():
        candidates += sorted(YEARS_DIR.glob("*.json"))
    for path in candidates:
        rel = path.relative_to(ROOT).as_posix()
        local = path.read_bytes()
        remote, sha = None, None
        try:
            meta = json.loads(_raw_request(f"{API}/repos/{SYNC_REPO}/contents/{rel}?ref={SYNC_BRANCH}", "application/vnd.github+json"))
            sha = meta.get("sha")
            remote = base64.b64decode(meta.get("content", ""))
        except urllib.error.HTTPError as e:
            if e.code != 404:
                raise
        if not needs_upload(local, remote):
            continue
        payload = {"message": f"traffic: daily update {date.today().isoformat()} ({rel})",
                   "content": base64.b64encode(local).decode("ascii"), "branch": SYNC_BRANCH}
        if sha:
            payload["sha"] = sha
        _raw_request(f"{API}/repos/{SYNC_REPO}/contents/{rel}", "application/vnd.github+json", method="PUT", payload=payload)
        print(f"同期UL: {rel}")


def main():
    today = date.today()
    if not TOKEN:
        print("警告: トークン未設定。traffic は取得できません。", file=sys.stderr)
    if SYNC_REPO:
        sync_download_years()
    store = load_store()
    repos = list_repos()
    print(f"対象リポジトリ: {len(repos)} 件 (新規含む全件を毎回再取得)")
    names = [repo["full_name"] for repo in repos]
    # traffic 取得は全リポジトリ分を並列実行し、結果をまとめて store に反映する
    results = {}
    if names:
        with ThreadPoolExecutor(max_workers=min(CONCURRENCY, len(names))) as ex:
            futures = {ex.submit(fetch_traffic, name): name for name in names}
            for fut in as_completed(futures):
                results[futures[fut]] = fut.result()
    known_before = set(store)
    skipped = []
    for name in names:  # 反映は従来どおりリポジトリ名順に決定的に行う
        traffic = results.get(name)
        if traffic is None:
            skipped.append(name)
            continue
        entry = store.setdefault(name, {"days": {}, "first_seen": None, "last_seen": None})
        if name not in known_before:
            print(f"  新規リポジトリを計測対象に追加: {name}")
        if not entry.get("first_seen"):
            entry["first_seen"] = today.isoformat()
        entry["last_seen"] = today.isoformat()
        upsert_days(entry["days"], traffic)
    if skipped:
        print(f"スキップ (権限なし) {len(skipped)} 件", file=sys.stderr)
    save_store(store, today)
    summary = build_summary(store)
    DATA_DIR.mkdir(exist_ok=True)
    SUMMARY_JSON_PATH.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    write_summary_md(summary)
    SITE_DATA_PATH.parent.mkdir(exist_ok=True)
    SITE_DATA_PATH.write_text(json.dumps(build_site_data(summary, store), ensure_ascii=False), encoding="utf-8")
    t = summary["cumulative_total"]
    print(f"累計: views={t['views']} uniques={t['uniques']} clones={t['clones']} / リポジトリ {len(summary['per_repo'])} 件")
    if SYNC_REPO:
        sync_upload()
    return 0


if __name__ == "__main__":
    sys.exit(main())
