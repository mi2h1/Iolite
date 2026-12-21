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

## 4. 後回しにしたもの

- Antigravity CLI の ACP 対応と規約（フェーズ1）
- 留守番役でのログイン維持（フェーズ2）
- Intel Mac での Claude Code・agy の提供状況（ステップ9の前）
- `iolite-home` の名前（ステップ3の前に確認）
