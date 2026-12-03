# GitHub Traffic Tracker — sc8z35a-collab

自分の全リポジトリの閲覧数・閲覧者数を **毎日自動で記録し、全期間の累計** を作るシステム。

## なぜ必要か

GitHub の Traffic API は **直近14日分** しか返さない。放置すると過去分は消える。
このシステムは毎日 00:10 (JST) に GitHub Actions が自動実行され、日別データを
`data/history.json` に蓄積する。同じ日付は上書き方式なので二重計上は起きない。

## 何が記録されるか

- 全リポジトリ (公開80件 + トークンで見える private) が対象
- Views (閲覧数) / Unique visitors (閲覧者数) / Clones / Unique cloners
- 結果は `SUMMARY.md` (ダッシュボード) と `data/summary.json` に自動更新される

## v2 の設計 (2026-12-04 追加要件)

- **日付の重複なし**: 日別データは日付キーで upsert。何度取り直しても二重計上しない
- **新規リポジトリ対応**: 実行ごとに所有リポジトリを全件再取得するので、
  新しく作ったリポジトリは次回実行から自動で対象に入る。削除/改名された
  リポジトリの過去データも保持する
- **最大40年対応**: データは年別ファイル `data/years/<YYYY>.json` に分割保存し、
  保持は今年から40年前まで。サイト用データは「全期間=年別集計 + 直近365日=日別」
  に絞るので、40年経っても重くならない
- **一覧 Web サイト**: `docs/index.html` (GitHub Pages)。累計カード、日別グラフ、
  年別合計、リポジトリ一覧 (検索・並び替え・クリックで詳細)。毎日自動更新される

## 導入手順

`SETUP_JA.md` を参照 (所要 約5分、やることは3つだけ)。

## ローカル実行

```bash
TRAFFIC_TOKEN=xxxxx GH_OWNER=sc8z35a-collab python3 collect.py
```

## テスト

```bash
python3 tests/test_collect.py
```
