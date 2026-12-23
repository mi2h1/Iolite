# フェーズ0 着手前の調査（2026-12-21）

引継書「9. 未確定事項・要検証」のうち、フェーズ0に関わるものを調べた結果。

## 1. Claude Code 用 ACP アダプタ

- 現行パッケージ：`@agentclientprotocol/claude-agent-acp`（調査時点 0.118.1）
  - 旧名 `@zed-industries/claude-code-acp` → `@zed-industries/claude-agent-acp` → 現在の名前。旧名は非推奨
  - ライセンス：Apache-2.0（どの名前のときも同じ）
  - ソース：https://github.com/agentclientprotocol/claude-agent-acp
- 中身は **Claude Agent SDK（TypeScript）** で、Claude Code CLI を直接ではなく SDK 経由で動かし、ACP の JSON-RPC に変換している
- クライアント側の SDK：`@agentclientprotocol/sdk`（調査時点 2.15.0）

## 2. コンテキスト使用量の取得

- ACP の `usage_update`（セッション通知）が 2026年6月に安定版になった
  - `used`（今コンテキストにあるトークン数）、`size`（コンテキストの大きさ）、任意で累計の `cost`
  - `session/load`・`session/resume` で接続し直したときも、エージェントは最新の値を送るべきとされる
- エージェント側の実装によって `used` の数え方がまちまち、という指摘がある
  → claude-agent-acp が実際に何を送るかは、ステップ2のハーネスで確かめる
- 取れない・信用できない場合の保険として、トークン数の推定も残しておく

## 3. サブスクリプション（Max プラン）の利用条件 ⚠ 要判断

公式ページ（2026-12-21 に確認）の要点：

- https://code.claude.com/docs/en/legal-and-compliance
  - 改変していない Claude Code 本体に、利用者が自分のサブスクリプションでログインすることは妨げない
  - Agent SDK を使う開発者は、Claude Console の API キー（またはクラウド事業者）で認証すべきとしている
  - 第三者の開発者が、自分のアプリに claude.ai ログインを組み込むことは認めていない
  - プランの利用上限は「普通の、個人での利用」を前提にしている
- https://code.claude.com/docs/en/agent-sdk/overview
  - 事前承認なしに、Agent SDK で作ったものに claude.ai ログインを提供することは認めていない。API キーでの認証を案内している
  - SDK 以外の言語からは、CLI をサブプロセスとして `-p` で動かす方法も案内している
- https://code.claude.com/docs/en/headless.md
  - `--bare` モードはサブスクリプションのログインを使わず、`ANTHROPIC_API_KEY` が必要
- Agent SDK 専用の月額クレジットについては、公式ページに記載が見つからなかった（ニュースでは2026年中に何度か方針が変わったと報じられている）

**読み方**：

- (a) **改変していない Claude Code CLI を自分のアプリから子プロセスとして起動し、自分のサブスクリプションで使う**：公式の文言に最も近い。個人での利用なら禁止とは書かれていない（ただし「自作アプリからなら可」と明記されてもいない）
- (b) **claude-agent-acp（Agent SDK）を自分のサブスクリプションのログインで使う**：公式は SDK には API キーを使うよう案内しており、はっきり認められているとは言えない
- (c) **claude-agent-acp を API キーで使う**：規約上は問題ないが、従量課金になる

→ **決定（2026-12-21）：(a) を採用**。エンジンが改変していない `claude` CLI を子プロセスとして起動し、作者の Max プランで使う。ACP アダプタは使わず、CLI の出力（stream-json）をエンジン側で変換する。
  エンジン側は「エージェント接続」のインターフェースで隠し、将来 (c) などに差し替えられるようにしておく。
  規約の方針は2026年中に何度か変わっているので、ときどき公式ページを見直す。

## 4. Claude Code CLI との接続（ステップ2で確認、CLI 2.1.353）

実装：`packages/engine/src/agents/claude-code/`。手で試すには `pnpm --filter @iolite/engine harness -- --cwd <フォルダ>`。

- **起動**：`claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompts host --permission-prompt-tool stdio`
  - Windows でもシェルを挟まず、本体の `claude.exe` を直接起動する（npm 版は `claude.cmd` の隣の `node_modules/@anthropic-ai/claude-code/bin/claude.exe`）
  - 最初に `control_request`（`subtype: initialize`）を送る
- **ログイン**：単体の CLI に作者が `/login` しておく必要がある。Claude デスクトップアプリのサインインは使えない（アプリのセッションから起動したプログラムには引き継がれない）
- **許可の確認**：`--permission-prompt-tool stdio` を付けると、CLI から `control_request`（`subtype: can_use_tool`）が届く。`control_response` で `allow`（元の入力を `updatedInput` で返す）か `deny`（理由付き）を返す
  - 付けないと、許可が要る操作は自動で拒否される
  - 読み取りだけの操作（ls など）は問い合わせなしで実行される
  - MCP の道具を経由する必要はなかった
- **ストリーミング**：`stream_event` の `content_block_delta`（`text_delta`）で文字が少しずつ届く。考え中の中身（thinking）は空で届く
- **使用量**：`result` の `usage.iterations` の末尾（最後のリクエスト）と、`modelUsage[モデル].contextWindow` から計算できる。ACP の `usage_update` は不要
  - 利用上限（5時間枠・7日枠の使用率）は `rate_limit_event` で届く。ステータスバーに使える
- **中断**：`control_request`（`subtype: interrupt`）で止まる。止めたターンの `result` は `is_error: true` で、使用量は入らない
- **再開**：`--resume <セッションID>` で前の会話を覚えたまま続く（自動入れ替えの前に要約させる流れに使える）
- `system/init` は毎ターンの最初に届く
- **日本語**：何も指定しないと、英語で返すことがあった（実験の1回目）。ステップ4の毎ターン指定が必要
- 作者の claude.ai のコネクタ（Gmail など）も MCP として読み込まれる。必要に応じて `--strict-mcp-config` で絞る

## 5. セーブデータの置き方（ステップ3で決めたこと）

実装：`packages/engine/src/store/`（`StateStore`、伏せ字処理 `redact.ts`）。

- **場所**：`iolite/state` ブランチを `<リポジトリの .git>/iolite/state` に worktree として取り出す
  - 作業フォルダに何も増えず、`git status` にも出ない
  - スレッドの worktree から開いても、同じ `.git`（共通のフォルダ）の下の1つを使う
- **ブランチの作り方**：コードの履歴とつながらない孤立ブランチ。空のツリーから最初のコミットを作る（`git worktree add --orphan` は git 2.42 以降なので使わない。Intel Mac の git でも動くように）
  - 手元になくリモートにあれば、リモートから取る
- **書き込み**：`write` / `writeJson` / `appendJsonl` は必ず伏せ字処理を通る。`.iolite/` の外には書けない
- **コミット**：`--no-verify` で、プロジェクトのコード向けのフック（lint など）を走らせない
  - 作者が git でコミット署名（`commit.gpgsign`）を有効にしている場合、自動保存のたびに署名を求められる可能性がある。その場合はステップ7で対応を決める
- **push**：先を越されていたら一度だけ取り込み（rebase）、送り直す。取り込みでぶつかったら rebase を取り消してエラーにする（ロックがあるので基本は起きない想定。ステップ7で扱う）
- **伏せ字**：`sk-ant-`、OpenAI の `sk-`、`AIza`、`ghp_` などの GitHub トークン、`github_pat_`、`AKIA` / `ASIA`、Slack の `xox?-`、秘密鍵ブロック
  - `.env`、`.env.local` などから、秘密らしい名前（KEY、TOKEN、SECRET、PASSWORD など）の値と、ランダムに見える値を集め、そのまま一致させて伏せる（`.env.example` は読まない）
- **ワークスペース**：専用リポジトリの名前は `iolite-home` に確定。中身の読み書きはステップ8（受付箱）で作る

## 6. スレッドとセッション管理（ステップ4で決めたこと）

実装：`packages/engine/src/threads/`（`ThreadSession`、`ThreadStore`、再開パケット、要約の書式）と `packages/mcp-iolite`。

- **セッションの起動**：スレッドで最初に発言したときに、再開パケットを組み立てて CLI を起動する
  - 再開パケットは `--append-system-prompt-file` で渡す（ヘルプには載っていないが使える。コマンドラインの長さの上限を気にしなくてよい）
  - パケットや MCP の設定ファイルは端末ローカルの一時フォルダに置く（セーブデータには入れない）
  - パケットに入れる直近の会話は「終わった往復」だけ。今送る発言は入れない（入れると1つ前の往復が押し出される不具合があった）
- **日本語の毎ターン指定**：フックではなく、エンジンが作者の発言の末尾に一文を添える（どのエージェントでも同じ方法で使える）。ログには添える前の文を残す
  - 何も指定しないと英語で返すことがあったが、指定後の実験では毎回日本語だった
- **要約（write_handover）**：MCP サーバー `iolite` の道具。変わった項目だけを渡し、書式（1行目・見出し・1,500字）を確かめてから伏せ字を通して `summary.md` に書く
  - `--allowedTools` で確認なしに使わせる。MCP サーバーには環境変数でスレッドのフォルダを渡す
  - 開発中は MCP サーバーを TypeScript のまま Node で動かす。配布版での起動方法はステップ9で決める
- **自動入れ替え**：作者に見えるターンが終わるたびに使用率を見て、しきい値（既定 40%）以上なら、裏のターンで要約の更新を頼んでからセッションを閉じる。次の発言で新しいパケットから起動する
  - 要約の更新から10往復たったら、入れ替えずに要約の更新だけを頼む
  - 裏のターンは作者に見せず、ログにも残さない。そこで iolite 以外の道具の許可を求められたら拒否する
  - タスクの区切り（ブランチを付けた、マージしたなど）では、外から `swap('task_boundary')` を呼ぶ
- **実験**（haiku、しきい値 4.5%、直近1往復だけ渡す設定で、毎ターン入れ替え）：4つのセッションをまたいで、合言葉と「2番目に決めた名前」を正しく引き継げた

## 7. 画面（ステップ5で決めたこと）

- **構成**：エンジン側に画面向けの窓口 `EngineHost`（`packages/engine/src/host/`）を置き、Electron では IPC でつなぐ。画面（`packages/ui`）は `IoliteClient` だけを見るので、将来の PWA も同じ画面を使える
- **プロジェクト一覧**：ステップ8で `iolite-home` に移すまでは、端末ローカルの `%APPDATA%\Iolite\local-projects.json`（Mac は `~/Library/Application Support/Iolite/`）に置く。「フォルダを開く」で git リポジトリのルートを登録する
- **MCP サーバーの起動**：Electron 本体を Node として使う（`ELECTRON_RUN_AS_NODE=1`）。Electron 45 の Node 24.24 で TypeScript をそのまま動かせる
- **チャット**：返答の文字の流れ・ツールのカード（折りたたみ）・許可の確認（許可／拒否）・お知らせ（入れ替え・エラー・中断）。状態は純粋な関数（`chat-state.ts`）で組み立てる
  - 日本語の変換中の Enter では送らない
  - Markdown は react-markdown（生の HTML は表示しない）。リンクは既定のブラウザで開き、画面自体は別のページに移らない
- **見た目**：OS のライト／ダークに合わせる。アクセントはアイオライトの青紫
- **確認したこと**（実物の CLI、相談のみのスレッド）：送信 → ツールのカード → 許可の確認 → 許可 → 結果、使用量と利用上限の表示、再起動後の履歴の復元
  - 相談のみのスレッドで書き込みを頼むと、エージェントは再開パケットのルールに従って書き込まなかった（作業場所を付けるのはステップ8）

## 8. 差分パネルとターミナル（ステップ6で決めたこと）

- **差分**（`packages/engine/src/host/changes.ts`）：`git status --porcelain=v1 -z` で一覧、最後のコミットとの比較で差分を出す
  - 「取り込み」は `git add`（ステージ）。「戻す」は最後のコミットの状態に戻し、コミットにないファイルは消す。元に戻せないので、画面で確認してから行う
  - 作業フォルダの外を指すパスは扱わない
  - 今はプロジェクトのルートで見る。ステップ8で、スレッドの作業場所（worktree）に切り替える
  - 返答が終わるたびに一覧を読み直す
- **ターミナル**（`apps/desktop/src/main/terminals.ts`）：node-pty 1.1.0（MIT、N-API なので Electron でもそのまま動く）＋ xterm.js 6
  - node-pty には Windows・Mac（x64・arm64）のビルド済みバイナリが同梱されている。インストール時のスクリプトは自前ビルド用なので実行しない
    - pnpm が「Ignored build scripts: node-pty」と警告するが、動作には影響しない（作者のグローバル設定 `only-built-dependencies` が優先されるため、プロジェクト側の設定では消せなかった）
  - シェルは Windows が PowerShell 7（なければ Windows PowerShell）、Mac が zsh、Linux が bash
  - 開く場所は画面から受け取らず、プロジェクトの登録から決める
  - 中身はメモリにだけ置き、セーブデータには入れない。ウィンドウを閉じる・アプリを終えるときにすべて閉じる
  - 「選択をチャットへ」で、選んだ文字をコードブロックとして入力欄に足す
  - 下部のパネルとして開く形と、cmd / WSL / Git Bash を選ぶ設定は、まだない
- **ロゴ**：`assets/` の SVG から、埋め込みの来歴情報（C2PA）を除いた写しを `packages/ui/src/assets/` に置き、上部の帯に CSS のマスクとして出す（アクセント色で塗る）。アプリのアイコン（PNG / ICO / ICNS）はステップ9のビルドで作る

## 9. 同期とロック（ステップ7で決めたこと）

実装：`packages/engine/src/sync/project-sync.ts`（`ProjectSync`）と `EngineHost` の定期処理。

- **端末 ID**：初回起動時に作り、端末ローカル（`%APPDATA%\Iolite\device.json`）に置く。端末名はホスト名
- **ロック**：セーブデータの `.iolite/lock.json`（端末ID・端末名・取得時刻・最終生存時刻）
  - プロジェクトを開いたときに、取り込み → 確認 → 書いて push の順で取りに行く。push のあとに読み直して、自分のものか確かめる
  - 取り込みで lock.json がぶつかったら、リモート側（先に push した端末）を正とする。ほかのファイルがぶつかったら取り込みを取り消してエラーにする
  - 生存時刻が10分以上古いロックだけ、確認のうえで引き取れる。新しいロックは引き取れない（「再確認」で最新の状態を見る）
  - ロックがない端末は、読むことはできるが、送信とスレッドの作成はできない
  - 保存したときにほかの端末に引き取られていたと分かったら、そのプロジェクトのセッションを止めて「使用中」に切り替える
- **定期処理**：60秒ごとに生存時刻を書き換え、3分ごとに commit・push する（生存時刻もそのときに送る）。ステータスバーの「今すぐ保存」でも送れる
- **スリープ・終了**：セッションを閉じ、保存してからロックを手放す（lock.json を消して push）。スリープから戻ったら取り直す
- **オフライン**：GitHub と同期できないときは「オフライン」として、この端末だけで作業を続ける。次に保存できたときに、だれも持っていなければロックを取り直す
- **確認したこと**（実物のアプリ＋偽の MacBook 端末、GitHub の代わりの bare リポジトリ）：使用中の表示 → 15分前のロックの引き取り → 今すぐ保存 → 相手側から使用中に見える → アプリを閉じるとロックを手放す

## 10. 受付箱と「ここで実装を始める」（ステップ8で決めたこと）

> 2026-12-21：画面の名前を「受付箱」から「アイデア」に変えた（中身・保存場所 `inbox/` はそのまま）。

実装：`packages/engine/src/workspace/`（`Workspace`・worktree・新規プロジェクト）と `EngineHost`。

- **GitHub**（2026-12-21 に作成。どちらも非公開）
  - `mi2h1/Iolite`：このリポジトリ
  - `mi2h1/iolite-home`：ワークスペース。この PC では `D:\Users\mi2h1\Documents\claude\iolite-home`
- **ワークスペース**（iolite-home の main ブランチ）
  - `projects.json`：プロジェクト一覧（ID・表示名・リポジトリの URL・1行要約）。フォルダの場所は書かない
  - `inbox/threads/`：受付箱のスレッド。`lock.json`：ワークスペースのロック（受付箱とプロジェクト一覧の書き込みを1台に絞る）
  - フォルダの場所は端末ローカル（`%APPDATA%\Iolite\project-paths.json`）。ワークスペースの場所も端末ローカルの `local-settings.json` の `workspacePath` で変えられる（既定は「ドキュメント/claude/iolite-home」）
- **プロジェクトの ID**：リモートの URL（https・ssh・末尾の .git の違いをそろえる）から作るので、どの端末でも同じになる。リモートがないリポジトリだけは端末のパスから作る
- **作業場所**：ブランチ `iolite/<スレッドID>`、場所は「<リポジトリ名>.worktrees/<スレッドID>」（リポジトリの隣）
  - セーブデータにはブランチ名だけを書き、場所は端末ごとに決める。ほかの端末で push 済みのブランチがあればそこから取り出す
  - 定期保存のときに `iolite/t-*` のブランチも push する（コミット済みの分だけ。未コミットの変更は端末間で受け渡されない）
  - 「ここで実装を始める」を押すと、要約を更新させてからセッションを入れ替え、次からは worktree で動く。差分パネルとターミナルもそのスレッドの worktree で開く
- **受付箱 → 新しいプロジェクト**：名前を入れると、ワークスペースの隣（claude フォルダ）にリポジトリを作って最初のコミット（README はスレッドの目的）をする。チェックを入れていれば `gh repo create --private` で GitHub にも作って push する。一覧に登録し、スレッドを移して（受付箱からは消す）、作業場所を付ける
  - 受付箱のスレッドは、端末ローカルの一時フォルダで動く（リポジトリがまだないため）
- **確認したこと**（試験用のワークスペース、GitHub には作らない設定）：受付箱で相談 → 新しいプロジェクト → スレッドが移り作業ブランチが付く → ターミナルが worktree で開く → ワークスペースの記録が push され、終了時にロックを手放す
- **画面**：絵文字は使わない（作者の希望）。UI の見た目の調整は、別の区切りでまとめて行う

## 11. 配布用のビルド（ステップ9で決めたこと）

- **electron-builder 26**（`apps/desktop/electron-builder.yml`）。署名なし。Windows は NSIS のインストーラー（x64）、Mac は dmg と zip（x64・arm64）
  - 手元で：`pnpm --filter @iolite/desktop dist:win`（Windows）、`dist:dir`（インストーラーなしのフォルダ）。出力は `apps/desktop/release/`
- **MCP サーバー**：electron-vite の main のビルドで `out/main/mcp-server.js` にまとめる（最上位の await は使わない）。配布版では asar の外（`app.asar.unpacked/out/main`）に出し、Electron 本体を Node として起動する
- **node-pty**：asar の外に出す。N-API のビルド済みバイナリを使うので、作り直さない（`npmRebuild: false`）
- **アイコン**：`apps/desktop/build/icon.png`（1024px）。ロゴから `apps/desktop/scripts/make-icon.mjs` で作った。electron-builder が ico / icns を作る
- **タイトルバー**：Windows は `titleBarOverlay`（OS の3つのボタンを残す）、Mac は `hiddenInset`（信号機のボタンを残す）。OS のメニュー行は出さず、上の帯のメニューとキー操作にまとめる（Mac は OS のメニューバーに既定のメニューが残る）
- **GitHub Actions**（`.github/workflows/build.yml`）：`v*` のタグなら Windows 版だけ、手動なら選んだ OS（既定は Mac。Apple Silicon のランナーで x64・arm64 の両方）を作る。チェック（Linux）→ ビルドの順で、タグのときは下書きのリリースに直接置いて、そろったら公開する。Actions の成果物には残さない（1回約 590MB で、無料枠の 0.5GB をすぐ使い切った。2026-12-24）。タグを指定しない手動のときだけ1日残す
  - 非公開リポジトリでは Mac のランナーは分数を多く使う（Linux の10倍として数えられる）ので、push のたびには動かさない
- **確認したこと**（Windows）：配布版で起動、ターミナル（node-pty）、asar の外の MCP サーバーが道具を返すこと
- 開発中に `pnpm install` の通信が切れて、一部の依存（tslib）のリンクが欠けたことがあった。`pnpm install --force` で直る（起動中の Electron を止めてから）
- **Mac での注意**：署名がないので、初回は Finder で右クリック →「開く」で開く（または `xattr -dr com.apple.quarantine /Applications/Iolite.app`）

## 12. 後回しにしたもの

- Antigravity CLI の ACP 対応と規約（フェーズ1）
- 留守番役でのログイン維持（フェーズ2）
- Intel Mac での Claude Code・agy の提供状況（ステップ9の前）
