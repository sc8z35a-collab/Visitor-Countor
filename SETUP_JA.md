# 導入手順 (約5分・3ステップ)

対象アカウント: **sc8z35a-collab** (公開リポジトリ80件を確認済み)

このシステムは GitHub 上で動き続ける必要があるため、専用リポジトリに置く。
Traffic データは「リポジトリの持ち主のトークン」でしか取れないので、
PAT の発行だけは本人の操作が必須。

---

## ステップ1: 専用リポジトリを作ってコードを入れる

1. https://github.com/new でリポジトリを作成
   - 名前: `github-traffic-tracker` (何でもよい)
   - Public / Private どちらでも可 (Private 推奨: 閲覧数を公開しないため)
2. このフォルダの中身をそのまま push する

```bash
cd github-traffic-tracker
git init
git add .
git commit -m "init traffic tracker"
git branch -M main
git remote add origin https://github.com/sc8z35a-collab/github-traffic-tracker.git
git push -u origin main
```

※ リポジトリ作成時に「Add a README」を付けた場合は、先に `git pull --rebase origin main` する。

## ステップ2: PAT (アクセストークン) を発行する

1. https://github.com/settings/tokens/new (classic token)
2. Note: `traffic-tracker` / Expiration: **No expiration** (切れると記録が止まる)
3. スコープ: **`repo`** にチェック (これで全リポジトリの traffic が読める)
4. Generate token → 表示された `ghp_...` をコピー (この画面でしか見られない)

## ステップ3: トークンを Secrets に登録して初回実行

1. 作ったリポジトリ → `Settings` → `Secrets and variables` → `Actions`
2. `New repository secret` → Name: `TRAFFIC_TOKEN` / Secret: コピーした `ghp_...`
3. リポジトリ → `Settings` → `Actions` → `General` →
   Workflow permissions を **Read and write permissions** にする (データの自動コミット用)
4. `Actions` タブ → `Collect GitHub Traffic` → `Run workflow` で初回実行

成功すると `SUMMARY.md` に累計が表示され、以後は **毎日 00:10 (JST) に自動実行** される。

## ステップ4: 一覧 Web サイトを公開する (GitHub Pages)

1. リポジトリ → `Settings` → `Pages`
2. Source: **Deploy from a branch** / Branch: `main` / Folder: **`/docs`** → Save
3. 数分後に `https://sc8z35a-collab.github.io/github-traffic-tracker/` で公開される

サイトの中身 (累計カード・日別グラフ・年別合計・リポジトリ一覧表・検索/並び替え・
リポジトリをクリックすると年別と直近14日の詳細) は、毎日の自動実行で
`docs/data.json` が更新されるたびに自動で最新化される。手作業は不要。

---

## 注意

- 累計は「記録開始日」からの合計。開始前の過去分は GitHub 側に残っていないため復元不可。
  ただし初回実行時に直近14日分は遡って取り込まれる。
- Unique visitors はリポジトリ・日をまたいだ重複排除ができないため「延べ人数」。
  Views (閲覧数) は純粋な累計として正確。
- PAT を更新したらステップ3の Secret も差し替えること。
