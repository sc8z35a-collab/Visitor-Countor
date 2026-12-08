#!/usr/bin/env python3
"""
GitHub Traffic 累計コレクター v3 (sc8z35a-collab 用)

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
   - Web サイト用 data.json は「全期間=年別・月別集計 + 直近730日=日別 +
     リポジトリ別直近365日(非ゼロ日のみ)」でコンパクト生成し、40年経っても軽い。
4. 毎日自動更新
   - GitHub Actions (.github/workflows/collect.yml) が毎日 00:10 JST に実行し、
     データと Web サイト (docs/) を自動コミットする。
5. 高性能化・高信頼化 (v3)
   - スレッドローカル HTTPS Keep-Alive コネクションプールで TLS ハンドシェイクを削減。
   - Accept-Encoding: gzip による圧縮転送とソケットタイムアウト制御。
   - traffic 取得・年別ファイル同期 DL を ThreadPoolExecutor で並列実行。
   - 429 / 5xx / 403 レート制限は Retry-After・ジッター付き指数バックオフで再試行。
   - Contents API で 1MB 超のファイルに遭遇した場合は Git Blobs API へ自動フォールバック。
   - list_repos() のレスポンスから追加 API コールなしで language / stars / forks 等を記録。
   - 年別ファイルは内容が変わった年だけ書き直す (同一内容なら skip)。

環境変数:
- TRAFFIC_TOKEN   : repo スコープ付き PAT (推奨)。無い場合は GITHUB_TOKEN。
- GH_OWNER        : 対象アカウント (既定: sc8z35a-collab)
- CONCURRENCY     : 並列実行数 (既定: 8)
- REQUEST_TIMEOUT : HTTP タイムアウト秒数 (既定: 20)
"""
import argparse
import base64
import gzip
import hashlib
import http.client
import io
import json
import os
import random
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

API = "https://api.github.com"
OWNER = os.environ.get("GH_OWNER", "sc8z35a-collab")
TOKEN = os.environ.get("TRAFFIC_TOKEN") or os.environ.get("GITHUB_TOKEN") or ""
RETENTION_YEARS = 40
SITE_DAILY_WINDOW_DAYS = 730
REPO_RECENT_WINDOW_DAYS = 365
try:
    CONCURRENCY = max(1, int(os.environ.get("CONCURRENCY", "8")))
except ValueError:
    CONCURRENCY = 8
try:
    REQUEST_TIMEOUT = max(5.0, float(os.environ.get("REQUEST_TIMEOUT", "20")))
except ValueError:
    REQUEST_TIMEOUT = 20.0
RETRY_DELAYS = (2, 4, 8)  # 429 / 5xx / レート制限時の指数バックオフ (最大3回リトライ)
MAX_RETRY_WAIT = 60.0
ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
YEARS_DIR = DATA_DIR / "years"
LEGACY_HISTORY = DATA_DIR / "history.json"  # v1 形式 (あれば自動移行)
SUMMARY_JSON_PATH = DATA_DIR / "summary.json"
SUMMARY_MD_PATH = ROOT / "SUMMARY.md"
SITE_DATA_PATH = ROOT / "docs" / "data.json"
FIELDS = ("views", "uniques", "clones", "unique_cloners")
REPO_META_EXTRA_KEYS = ("language", "stars", "forks", "description", "private", "archived", "pushed_at")


# ---------- 高性能 Keep-Alive HTTPS クライアント (標準ライブラリのみ) ----------

class _KeepAlivePool:
    """スレッドローカルに HTTPSConnection を保持し TLS ハンドシェイクを再利用する。"""

    def __init__(self):
        self._local = threading.local()
        self._ssl_ctx = ssl.create_default_context()
        self._lock = threading.Lock()
        self._all_conns = set()
        self.request_count = 0

    def _get_conn(self, scheme, host, port):
        conns = getattr(self._local, "conns", None)
        if conns is None:
            conns = {}
            self._local.conns = conns
        key = (scheme, host, port)
        conn = conns.get(key)
        if conn is None:
            if scheme == "https":
                conn = http.client.HTTPSConnection(
                    host, port, timeout=REQUEST_TIMEOUT, context=self._ssl_ctx
                )
            else:
                conn = http.client.HTTPConnection(host, port, timeout=REQUEST_TIMEOUT)
            conns[key] = conn
            with self._lock:
                self._all_conns.add(conn)
        return conn

    def _drop_conn(self, scheme, host, port):
        conns = getattr(self._local, "conns", None)
        if not conns:
            return
        conn = conns.pop((scheme, host, port), None)
        if conn is not None:
            try:
                conn.close()
            except Exception:
                pass
            with self._lock:
                self._all_conns.discard(conn)

    def request(self, url, headers, method="GET", body=None, _redirects=0):
        parsed = urllib.parse.urlsplit(url)
        scheme = parsed.scheme or "https"
        host = parsed.hostname
        port = parsed.port or (443 if scheme == "https" else 80)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        req_headers = {
            "User-Agent": "Visitor-Countor/3.0",
            "Accept-Encoding": "gzip",
            "Connection": "keep-alive",
        }
        req_headers.update(headers)
        if body is not None:
            req_headers["Content-Length"] = str(len(body))

        # Keep-alive ソケット切断時は最大1回即座に再接続して再送
        for conn_try in range(2):
            conn = self._get_conn(scheme, host, port)
            try:
                with self._lock:
                    self.request_count += 1
                conn.request(method, path, body=body, headers=req_headers)
                resp = conn.getresponse()
                raw = resp.read()
                status = resp.status
                reason = resp.reason
                resp_headers = resp.headers
                if resp_headers.get("Connection", "").lower() == "close":
                    self._drop_conn(scheme, host, port)
                break
            except (http.client.HTTPException, ConnectionError, BrokenPipeError, TimeoutError, OSError) as exc:
                self._drop_conn(scheme, host, port)
                if conn_try == 0 and method == "GET":
                    continue
                raise urllib.error.URLError(exc) from exc

        if status in (301, 302, 303, 307, 308) and _redirects < 5:
            location = resp_headers.get("Location")
            if location:
                next_url = urllib.parse.urljoin(url, location)
                next_headers = dict(headers)
                if urllib.parse.urlsplit(next_url).hostname != host:
                    next_headers.pop("Authorization", None)
                next_method = "GET" if status == 303 else method
                next_body = None if status == 303 else body
                return self.request(next_url, next_headers, method=next_method, body=next_body, _redirects=_redirects + 1)

        raw = _decode_content(raw, resp_headers.get("Content-Encoding", ""))
        if status >= 400:
            raise urllib.error.HTTPError(url, status, reason, resp_headers, io.BytesIO(raw))
        return raw, resp_headers

    def close_all(self):
        with self._lock:
            conns = list(self._all_conns)
            self._all_conns.clear()
        for conn in conns:
            try:
                conn.close()
            except Exception:
                pass
        if hasattr(self._local, "conns"):
            self._local.conns.clear()


_HTTP_POOL = _KeepAlivePool()


def _decode_content(raw, content_encoding):
    """Content-Encoding: gzip のレスポンスを透過的に伸長する。"""
    if content_encoding and "gzip" in content_encoding.lower() and raw:
        return gzip.decompress(raw)
    return raw


def _is_rate_limit_403(err):
    """403 が権限不足ではなく GitHub のレート制限 (一次/二次) かどうか判定する。"""
    if err.code != 403:
        return False
    headers = err.headers
    if not headers:
        return False
    if headers.get("Retry-After"):
        return True
    if headers.get("X-RateLimit-Remaining") == "0":
        return True
    return False


def _compute_retry_delay(attempt, err=None):
    base = float(RETRY_DELAYS[attempt])
    if err is not None and isinstance(err, urllib.error.HTTPError) and err.headers:
        retry_after = err.headers.get("Retry-After")
        if retry_after:
            try:
                base = max(base, float(retry_after))
            except ValueError:
                pass
        elif err.headers.get("X-RateLimit-Remaining") == "0":
            reset = err.headers.get("X-RateLimit-Reset")
            if reset and reset.isdigit():
                wait = max(1.0, int(reset) - time.time() + 1.0)
                base = max(base, wait)
    # ジッターを加えて並列リトライの衝突を緩和
    jitter = random.uniform(0.0, 0.5)
    return min(MAX_RETRY_WAIT, base + jitter)


def _auth_headers(accept="application/vnd.github+json"):
    headers = {
        "Accept": accept,
        "X-GitHub-Api-Version": "2022-11-28",
    }
    if TOKEN:
        headers["Authorization"] = f"Bearer {TOKEN}"
    return headers


def _request_once(url):
    raw, headers = _HTTP_POOL.request(url, _auth_headers())
    return json.loads(raw.decode("utf-8")), headers.get("Link", "")


def _request_with_retry(url):
    """429 / 5xx / 403 レート制限 / 一時的な通信エラーを指数バックオフで最大3回リトライする。"""
    for attempt in range(len(RETRY_DELAYS) + 1):
        try:
            return _request_once(url)
        except urllib.error.HTTPError as e:
            retryable = e.code == 429 or 500 <= e.code < 600 or _is_rate_limit_403(e)
            if not retryable or attempt == len(RETRY_DELAYS):
                raise
            delay = _compute_retry_delay(attempt, e)
            print(f"  retry {attempt + 1}/{len(RETRY_DELAYS)}: HTTP {e.code} -> {delay:.1f}s 待機 ({url})", file=sys.stderr)
            time.sleep(delay)
        except urllib.error.URLError:
            if attempt == len(RETRY_DELAYS):
                raise
            delay = _compute_retry_delay(attempt)
            print(f"  retry {attempt + 1}/{len(RETRY_DELAYS)}: 通信エラー -> {delay:.1f}s 待機 ({url})", file=sys.stderr)
            time.sleep(delay)


def api_get(path):
    url = API + path if path.startswith("/") else path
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


def extract_repo_meta(repo):
    """list_repos() のレスポンスから軽量メタ情報を抽出する (追加 API コール不要)。"""
    info = {}
    if repo.get("language"):
        info["language"] = repo["language"]
    if repo.get("stargazers_count"):
        info["stars"] = int(repo["stargazers_count"])
    if repo.get("forks_count"):
        info["forks"] = int(repo["forks_count"])
    desc = (repo.get("description") or "").strip()
    if desc:
        info["description"] = desc[:160]
    if repo.get("private"):
        info["private"] = True
    if repo.get("archived"):
        info["archived"] = True
    pushed = repo.get("pushed_at")
    if pushed:
        info["pushed_at"] = pushed[:10]
    return info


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
#                      "first_seen": date|None, "last_seen": date|None, ...optional meta} }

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
                prev = meta.setdefault(name, {})
                prev.update(m)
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
        for key in REPO_META_EXTRA_KEYS:
            if key in m and m[key] is not None:
                entry[key] = m[key]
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
                m = {"first_seen": e.get("first_seen"), "last_seen": e.get("last_seen")}
                for key in REPO_META_EXTRA_KEYS:
                    if key in e and e[key] is not None:
                        m[key] = e[key]
                meta[name] = m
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


# ---------- 集計 (高速化版) ----------

def _new_bucket():
    return [0, 0, 0, 0]


def _bucket_to_dict(b):
    return {"views": b[0], "uniques": b[1], "clones": b[2], "unique_cloners": b[3]}


def build_summary(store):
    now = datetime.now(timezone.utc).isoformat()
    per_repo = {}
    daily_b = {}
    monthly_b = {}
    yearly_b = {}
    tot_v = tot_u = tot_c = tot_uc = 0

    for name in sorted(store):
        entry = store[name]
        days = entry["days"]
        rv = ru = rc = ruc = 0
        ry_b = {}
        for d, day in days.items():
            v = day.get("views", 0)
            u = day.get("uniques", 0)
            c = day.get("clones", 0)
            uc = day.get("unique_cloners", 0)
            rv += v
            ru += u
            rc += c
            ruc += uc

            db = daily_b.get(d)
            if db is None:
                daily_b[d] = [v, u, c, uc]
            else:
                db[0] += v; db[1] += u; db[2] += c; db[3] += uc

            ym = d[:7]
            mb = monthly_b.get(ym)
            if mb is None:
                monthly_b[ym] = [v, u, c, uc]
            else:
                mb[0] += v; mb[1] += u; mb[2] += c; mb[3] += uc

            y = d[:4]
            yb = yearly_b.get(y)
            if yb is None:
                yearly_b[y] = [v, u, c, uc]
            else:
                yb[0] += v; yb[1] += u; yb[2] += c; yb[3] += uc

            ry = ry_b.get(y)
            if ry is None:
                ry_b[y] = [v, u, c, uc]
            else:
                ry[0] += v; ry[1] += u; ry[2] += c; ry[3] += uc

        r = {
            "views": rv,
            "uniques": ru,
            "clones": rc,
            "unique_cloners": ruc,
            "days_recorded": len(days),
            "first_seen": entry.get("first_seen"),
            "last_seen": entry.get("last_seen"),
            "yearly": {y: _bucket_to_dict(ry_b[y]) for y in sorted(ry_b)},
        }
        for key in REPO_META_EXTRA_KEYS:
            if key in entry and entry[key] is not None:
                r[key] = entry[key]
        per_repo[name] = r
        tot_v += rv
        tot_u += ru
        tot_c += rc
        tot_uc += ruc

    dates = sorted(daily_b)
    return {
        "owner": OWNER,
        "generated_at": now,
        "tracking_since": dates[0] if dates else None,
        "retention_years": RETENTION_YEARS,
        "cumulative_total": {"views": tot_v, "uniques": tot_u, "clones": tot_c, "unique_cloners": tot_uc},
        "per_repo": per_repo,
        "daily": {d: _bucket_to_dict(daily_b[d]) for d in dates},
        "monthly": {m: _bucket_to_dict(monthly_b[m]) for m in sorted(monthly_b)},
        "yearly": {y: _bucket_to_dict(yearly_b[y]) for y in sorted(yearly_b)},
    }


def build_site_data(summary, store, reference_date=None):
    """Web サイト用: 全期間は年別・月別、日別は直近730日、リポジトリ別詳細は直近365日の非ゼロ日のみに絞って軽量化 (40年対応)。"""
    ref = reference_date or date.today()
    repo_cutoff = (ref - timedelta(days=REPO_RECENT_WINDOW_DAYS)).isoformat()
    daily_cutoff = (ref - timedelta(days=SITE_DAILY_WINDOW_DAYS)).isoformat()

    repo_recent = {}
    for name, entry in sorted(store.items()):
        recent = {}
        for d in sorted(entry["days"]):
            if d < repo_cutoff:
                continue
            day = entry["days"][d]
            # 全指標 0 の日はフロントエンド側で 0 補完できるため省略し JSON を軽量化
            if day.get("views") or day.get("uniques") or day.get("clones") or day.get("unique_cloners"):
                recent[d] = day
        if recent:
            repo_recent[name] = recent

    all_daily = summary["daily"]
    if len(all_daily) > SITE_DAILY_WINDOW_DAYS:
        site_daily = {d: v for d, v in all_daily.items() if d >= daily_cutoff}
    else:
        site_daily = all_daily

    return {
        "owner": summary["owner"],
        "generated_at": summary["generated_at"],
        "tracking_since": summary["tracking_since"],
        "retention_years": summary.get("retention_years", RETENTION_YEARS),
        "cumulative_total": summary["cumulative_total"],
        "per_repo": summary["per_repo"],
        "yearly": summary["yearly"],
        "monthly": summary.get("monthly", {}),
        "daily": site_daily,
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
        f"- ユニーククローン (Unique cloners, 延べ): {t.get('unique_cloners', 0):,}",
        "",
        "## 年別合計",
        "",
        "| 年 | Views | Unique | Clones | Unique Cloners |",
        "|---|---:|---:|---:|---:|",
    ]
    for y, v in summary["yearly"].items():
        lines.append(f"| {y} | {v['views']:,} | {v['uniques']:,} | {v['clones']:,} | {v.get('unique_cloners', 0):,} |")
    lines += [
        "",
        "## リポジトリ別 累計",
        "",
        "| リポジトリ | Views | Unique | Clones | Unique Cloners | 記録日数 |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for name, r in sorted(summary["per_repo"].items(), key=lambda kv: (-kv[1]["views"], -kv[1]["clones"])):
        lines.append(
            f"| [{name}](https://github.com/{name}) | {r['views']:,} | {r['uniques']:,} | "
            f"{r['clones']:,} | {r.get('unique_cloners', 0):,} | {r['days_recorded']} |"
        )
    lines += ["", "_注: Unique は日・リポジトリをまたいだ重複排除ができないため延べ人数。Views / Clones は純粋な累計。_"]
    SUMMARY_MD_PATH.write_text("\n".join(lines) + "\n", encoding="utf-8")


# ---------- API 同期モード (SHA-256 リポジトリ対応) ----------
# Visitor-Countor は SHA-256 形式のリポジトリで、GitHub ホステッドランナーの
# git (SHA-1) では clone/fetch ができない (mismatched algorithms)。
# そのため SYNC_REPO が設定されている場合は git を一切使わず、Contents API で
# 年別データを取り込み、結果ファイルも Contents API で書き戻す。
SYNC_REPO = os.environ.get("SYNC_REPO", "")
SYNC_BRANCH = os.environ.get("SYNC_BRANCH", "main")


def _raw_request(url, accept, method="GET", payload=None):
    headers = _auth_headers(accept=accept)
    body = None
    if payload is not None:
        body = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    for attempt in range(len(RETRY_DELAYS) + 1):
        try:
            raw, _ = _HTTP_POOL.request(url, headers, method=method, body=body)
            return raw
        except urllib.error.HTTPError as e:
            retryable = e.code == 429 or 500 <= e.code < 600 or _is_rate_limit_403(e)
            if not retryable or attempt == len(RETRY_DELAYS):
                raise
            delay = _compute_retry_delay(attempt, e)
            print(f"  sync retry {attempt + 1}/{len(RETRY_DELAYS)}: HTTP {e.code} -> {delay:.1f}s 待機 ({url})", file=sys.stderr)
            time.sleep(delay)
        except urllib.error.URLError:
            if attempt == len(RETRY_DELAYS):
                raise
            delay = _compute_retry_delay(attempt)
            print(f"  sync retry {attempt + 1}/{len(RETRY_DELAYS)}: 通信エラー -> {delay:.1f}s 待機 ({url})", file=sys.stderr)
            time.sleep(delay)


def _decode_github_file_meta(meta):
    """Contents API のレスポンスから実バイト列を取得 (1MB超は Git Blobs API へフォールバック)。"""
    content = meta.get("content")
    if content:
        return base64.b64decode(content)
    sha = meta.get("sha")
    if sha and SYNC_REPO:
        blob = json.loads(
            _raw_request(f"{API}/repos/{SYNC_REPO}/git/blobs/{sha}", "application/vnd.github+json")
        )
        return base64.b64decode(blob.get("content", ""))
    return b""


def _download_one_year(ent):
    meta = json.loads(_raw_request(ent["url"], "application/vnd.github+json"))
    content = _decode_github_file_meta(meta)
    (YEARS_DIR / ent["name"]).write_bytes(content)
    return ent["name"]


def sync_download_years():
    """SYNC_REPO の data/years/*.json をローカルへ並列取り込みする。"""
    YEARS_DIR.mkdir(parents=True, exist_ok=True)
    try:
        entries = api_get(f"/repos/{SYNC_REPO}/contents/data/years?ref={SYNC_BRANCH}")
    except urllib.error.HTTPError as e:
        if e.code == 404:
            print("同期: data/years がまだ無いため新規開始")
            return
        raise
    targets = [ent for ent in entries if ent.get("name", "").endswith(".json")]
    if not targets:
        return
    with ThreadPoolExecutor(max_workers=min(CONCURRENCY, len(targets))) as ex:
        futures = [ex.submit(_download_one_year, ent) for ent in targets]
        for fut in as_completed(futures):
            print(f"同期DL: data/years/{fut.result()}")


def git_blob_oid(data, sha_len=40):
    """Git blob オブジェクトの OID (SHA-1=40桁 / SHA-256=64桁) を算出する。"""
    header = f"blob {len(data)}\0".encode("ascii")
    h = hashlib.sha256() if sha_len == 64 else hashlib.sha1()
    h.update(header)
    h.update(data)
    return h.hexdigest()


def _fetch_remote_tree_shas():
    """リモートブランチの全ファイル blob SHA を 1 回の API 呼出で取得する。"""
    try:
        tree = json.loads(
            _raw_request(
                f"{API}/repos/{SYNC_REPO}/git/trees/{SYNC_BRANCH}?recursive=1",
                "application/vnd.github+json",
            )
        )
    except (urllib.error.HTTPError, urllib.error.URLError, json.JSONDecodeError):
        return None
    if tree.get("truncated"):
        return None
    return {
        ent["path"]: ent["sha"]
        for ent in tree.get("tree", [])
        if ent.get("type") == "blob" and ent.get("path") and ent.get("sha")
    }


def needs_upload(local_bytes, remote_bytes):
    return remote_bytes != local_bytes


def sync_upload():
    """生成物を Contents API で書き戻す (1回の Tree 取得で差分判定し変更分のみ PUT)。"""
    candidates = [SUMMARY_MD_PATH, SUMMARY_JSON_PATH, SITE_DATA_PATH]
    if YEARS_DIR.exists():
        candidates += sorted(YEARS_DIR.glob("*.json"))
    remote_shas = _fetch_remote_tree_shas()
    for path in candidates:
        rel = path.relative_to(ROOT).as_posix()
        local = path.read_bytes()
        sha = None
        if remote_shas is not None:
            sha = remote_shas.get(rel)
            if sha and len(sha) in (40, 64) and git_blob_oid(local, len(sha)) == sha:
                continue  # ローカルとリモートの Git blob ハッシュが一致 -> GET も PUT も不要
        else:
            remote = None
            try:
                meta = json.loads(
                    _raw_request(
                        f"{API}/repos/{SYNC_REPO}/contents/{rel}?ref={SYNC_BRANCH}",
                        "application/vnd.github+json",
                    )
                )
                sha = meta.get("sha")
                remote = _decode_github_file_meta(meta)
            except urllib.error.HTTPError as e:
                if e.code != 404:
                    raise
            if not needs_upload(local, remote):
                continue
        payload = {
            "message": f"traffic: daily update {date.today().isoformat()} ({rel})",
            "content": base64.b64encode(local).decode("ascii"),
            "branch": SYNC_BRANCH,
        }
        if sha:
            payload["sha"] = sha
        _raw_request(
            f"{API}/repos/{SYNC_REPO}/contents/{rel}",
            "application/vnd.github+json",
            method="PUT",
            payload=payload,
        )
        print(f"同期UL: {rel}")


def write_outputs(store, today):
    summary = build_summary(store)
    DATA_DIR.mkdir(exist_ok=True)
    SUMMARY_JSON_PATH.write_text(json.dumps(summary, ensure_ascii=False, indent=1), encoding="utf-8")
    write_summary_md(summary)
    SITE_DATA_PATH.parent.mkdir(exist_ok=True)
    site_data = build_site_data(summary, store, reference_date=today)
    SITE_DATA_PATH.write_text(
        json.dumps(site_data, ensure_ascii=False, separators=(",", ":")),
        encoding="utf-8",
    )
    return summary


def main(argv=None):
    parser = argparse.ArgumentParser(description="GitHub Traffic 累計コレクター v3")
    parser.add_argument(
        "--rebuild-only",
        action="store_true",
        help="GitHub API を呼ばずローカルの data/years/*.json から集計・サイト用データを再生成する",
    )
    args = parser.parse_args(argv)

    started = time.perf_counter()
    today = date.today()
    try:
        if args.rebuild_only:
            store = load_store()
            summary = write_outputs(store, today)
            t = summary["cumulative_total"]
            elapsed = time.perf_counter() - started
            print(
                f"再生成完了 ({elapsed:.2f}s): views={t['views']} uniques={t['uniques']} "
                f"clones={t['clones']} unique_cloners={t['unique_cloners']} / リポジトリ {len(summary['per_repo'])} 件"
            )
            return 0

        if not TOKEN:
            print("警告: トークン未設定。traffic は取得できません。", file=sys.stderr)
        if SYNC_REPO:
            sync_download_years()
        store = load_store()
        repos = list_repos()
        print(f"対象リポジトリ: {len(repos)} 件 (並列度 {CONCURRENCY} / Keep-Alive + gzip)")
        names = [repo["full_name"] for repo in repos]
        repo_meta_map = {repo["full_name"]: extract_repo_meta(repo) for repo in repos}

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
            # list_repos() から得た追加メタ情報も更新
            extra = repo_meta_map.get(name, {})
            for key in REPO_META_EXTRA_KEYS:
                if key in extra:
                    entry[key] = extra[key]
                else:
                    entry.pop(key, None)
            upsert_days(entry["days"], traffic)
        if skipped:
            print(f"スキップ (権限なし) {len(skipped)} 件", file=sys.stderr)

        save_store(store, today)
        summary = write_outputs(store, today)
        t = summary["cumulative_total"]
        elapsed = time.perf_counter() - started
        print(
            f"累計: views={t['views']} uniques={t['uniques']} clones={t['clones']} "
            f"unique_cloners={t['unique_cloners']} / リポジトリ {len(summary['per_repo'])} 件 "
            f"({elapsed:.2f}s, API {_HTTP_POOL.request_count}回)"
        )
        if SYNC_REPO:
            sync_upload()
        return 0
    finally:
        _HTTP_POOL.close_all()


if __name__ == "__main__":
    sys.exit(main())
