# AGENTS.md — Iolite で作業する AI エージェント向けのルール

## 言葉づかい

- **応答・コードコメント・ドキュメント・コミットメッセージは日本語で書く**（識別子や固有名詞は英語のままでよい）
- 長いセッションの途中でも、英語に切り替えない

## このリポジトリ

Iolite は、複数の AI コーディングエージェント（Claude Code、Antigravity CLI など）を1つのデスクトップアプリから使うための私用アプリ。

- 仕様と決定事項：[docs/HANDOVER.md](docs/HANDOVER.md)（まずここを読む）
- 調査メモ：[docs/notes/](docs/notes/)
- 進め方：HANDOVER の「8. フェーズ0の実装順」に沿って、**1ステップずつ動作確認し、作者に結果を見せてから次へ進む**

### 構成（pnpm ワークスペース）

| 場所 | 役割 |
|---|---|
| `apps/desktop` | Electron アプリ（electron-vite。main / preload / renderer） |
| `apps/web` | スマホ用 PWA（フェーズ2で追加） |
| `packages/engine` | エンジン：エージェント操作・セーブデータ・git 同期・ロック。Electron の中でも、画面なしのサーバーとしても動かす |
| `packages/server` | 画面なしのエンジン（常時起動サーバー）と、アプリからつなぐ部品。待ち受けは `127.0.0.1` か Tailscale のアドレスだけ（[手順](docs/notes/server-setup.md)） |
| `packages/ui` | 画面（React）。Electron と PWA で共有する |
| `packages/mcp-iolite` | どのエージェントにも同じ道具を渡す MCP サーバー `iolite` |

- ワークスペースのパッケージは TypeScript のソースをそのまま公開し（`exports` が `./src/index.ts`）、使う側でバンドルする
- `apps/desktop` では `@iolite/*` を **devDependencies** に置く（electron-vite が main / preload に同梱するため）
- エンジンは画面に依存させない。画面とは IPC（将来は Tailscale 経由の通信）でやりとりする

### コマンド

```powershell
pnpm install      # 依存パッケージの導入
pnpm dev          # デスクトップアプリを開発モードで起動
pnpm build        # デスクトップアプリをビルド
pnpm check        # lint・型チェック・テストをまとめて実行（コミット前に必ず通す）

# エンジン経由で Claude Code CLI と対話する簡易ハーネス（/exit で終了）
pnpm --filter @iolite/engine harness -- --cwd <作業フォルダ> --model haiku

# スレッド・要約・セッションの自動入れ替えを試すハーネス（/exit /swap /summary /threads /save）
pnpm --filter @iolite/engine thread -- --repo <リポジトリ> --model haiku [--thread <ID>] [--threshold 0.4]
```

- **開発版（Iolite Dev）**：直したものを作者がすぐ試せるよう、この PC で `pnpm --filter @iolite/desktop dist:dev` を動かす（10秒ほど）。`apps/desktop/release-dev/win-unpacked/Iolite Dev.exe` ができ、デスクトップのショートカットから開く。Iolite Dev を開いたままだと作り直せないので、`"Iolite Dev.exe" --quit` で終了させてから動かす（保存してから終わる。通知領域に残す設定のときは、閉じる合図では終わらない）。開発版は端末の情報と画面の状態（userData）が別で、更新は確かめない。作業フォルダの場所とプロジェクトのフォルダの記録（local-settings.json・project-paths.json）はリリース版のものを共有する。セーブデータ（iolite-home）はリリース版と同じものを使い、別の端末として扱う（同時に開くと片方は閲覧のみ）
- **リリース**（作者が「リリースして」と言ったとき）：`apps/desktop/package.json` の `version` を上げてコミットし、`v<版>` のタグを付けて main とタグを push する。Actions が **Windows 版だけ**をビルドして GitHub Releases に置き、入っているアプリはそこから更新を落とす（gh のログインを借りる）。版は基本はパッチを上げ、機能が増えたらマイナーを上げる。**Mac 版は大きな区切りのときだけ**、作者が「Mac 版も」と言ったら `gh workflow run build.yml --ref v<版> -f target=mac` でそのリリースに足す（料金が高く、マシンの空き待ちで止まることもあるため。Mac のアプリは Mac 版がある版だけを更新として見る）
- Claude Code はエンジンが単体の `claude` CLI を子プロセスとして起動して使う。CLI には作者が `/login` しておくこと（詳細は [docs/notes/phase0-research.md](docs/notes/phase0-research.md)）

## 書き方

- **Windows / Mac / Linux のどれでも動く書き方にする**
  - パスは `node:path` で組み立てる。`\` や `/` を文字列で直書きしない
  - シェルに依存するコマンド（PowerShell / zsh / bash）は、エンジン側で OS ごとに切り替える
  - 改行コードはリポジトリ内では LF（`.gitattributes` で統一済み）
- TypeScript は strict。`any` は使わず、外から来るデータは型を確かめてから使う
- テストは Vitest。ロジックを足したらテストも足す
- 依存パッケージを増やすときは、ライセンスと保守状況を確認し、理由を作者に伝える

## セキュリティ（必ず守る）

過去に、インターネットに公開された開発サーバー（root で動く Vite）から VPS が侵害され、Claude Code の認証情報・SSH 鍵・GitHub トークンを持ち出された。同じ形を作らない。

### 禁止パターン（見つけたら作業を止めて作者に確認する）

- 開発・プレビュー用のサーバー（`vite`、`electron-vite dev`、`vite preview` など）を `0.0.0.0` や `--host` で待ち受ける、リバースプロキシやトンネルで外に出す
  - **待ち受けは必ず `127.0.0.1`**
- アプリやエージェントを root で動かす（systemd は `User=`、Dockerfile は `USER` を必ず指定）
- データベースやキャッシュのポートを外に公開する
- サーバーに強い権限の秘密情報を置く（全リポジトリに書ける GitHub トークン、別サーバーへの SSH 秘密鍵、個人アカウントの認証情報）

### Iolite 固有のルール

- 留守番役（OCI）やスマホ用画面は **Tailscale 経由のみ**。ポートを外に開けない
- **セーブデータ（`iolite/state`、`iolite-home`）に秘密情報を入れない**。保存前に伏せ字処理を通す（`sk-ant-`、`AIza`、`ghp_`、`github_pat_`、`AKIA`、秘密鍵ブロック、`.env` 由来の値など）。`settings.json` にも鍵を入れない
- ターミナルの中身はセーブデータに入れない（端末ローカルのみ）。他の端末のターミナルを開く機能は既定オフで、Tailscale 経由のみ
- 他プロジェクトは**読み取り専用**で参照する。書き込みはそれぞれのプロジェクトのスレッドで行う
- Electron は `contextIsolation: true`、`sandbox: true`、`nodeIntegration: false` を崩さない。画面に渡す機能は preload の `contextBridge` で必要な分だけ公開する
- `.env` や認証情報のファイルをコミットしない

### AI へのお願い

- 公開が必要なものは、ビルドした静的ファイルを配信する方法を第一候補にする
- 「開発サーバーを外から見たい」と言われたら、そのまま公開する手順は出さず、SSH ポートフォワードや Tailscale を提案する
- 上の禁止パターンに当てはまる構成を、自分で作らない・提案しない
