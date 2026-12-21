# Antigravity CLI（agy）の調査メモ

2026-12-22 時点。agy 1.6.1（Windows：`%LOCALAPPDATA%\agy\bin\agy.exe`。PATH には入らない）。

## 規約

- 公式の利用規約（第6条）と FAQ で、改造していない CLI を用意された使い方で動かすことは認められている。
  名前が挙がっている例：ACP で別のアプリの画面から包んで使う、別のハーネスから呼ぶ、ヘッドレス（`agy -p`）で使う
- 禁止：ログインの情報（OAuth トークンなど）をほかのソフトで直接使う、CLI の改造・迂回、素のモデルの代わりとして使う、契約の共有・転売
- 違反したときは Antigravity の利用だけが止まる（異議申し立てあり。Google アカウント全体には影響しない、とされている）
- フォーラムには「一般向けの契約では不可」とする回答もあるが、Google の社員かは確かめられず、いまの公式の文書とも合わない。
  人がいないところでの自動の呼び出し（定期的な問い合わせなど）は意見が割れているので避ける
- 出典：https://antigravity.google/terms ・ https://antigravity.google/docs/faq/ ・ https://antigravity.google/docs/cli/acp/

## Iolite での方針

- 公式の文書で名前が挙がっている `agy acp`（ACP、stdio の JSON-RPC 2.0）で動かす
- ログインは agy 自身にさせる（`agy login`）。Iolite はログインの情報に触らない
- agy のスレッドは作者が送ったときだけ動かす。裏での定期的な問い合わせはしない

## ACP で確かめたこと

- `initialize`：`loadSession`、セッションの `resume`・`fork`・`load`・`list`・`close`、画像・音声の添付、MCP（http も可）。
  独自の拡張（`_meta.antigravity`）に `systemPrompt.append`（引き継ぎを渡せる）・`turnUsage`・`autoReview`
- `session/new` の返事：`models`（gemini-4-neon-high など、思考の量ごとの ID）、`modes`（default・accept-edits・auto・plan）、
  `configOptions`（`model` と `thought_level` の選択）
- `session/update` の知らせ：
  - `agent_message_chunk`（返答の文）
  - `tool_call` ・ `tool_call_update`（name・args・kind（edit など）・title・status）
  - `usage_update`（`used` / `size`。コンテキストの使用量。size は約 100 万）
  - `session_info_update`（自動で付くタイトル）
  - `available_commands_update`（goal・compact・schedule などのスラッシュコマンド）
- 返答の終わり：`session/prompt` の結果に `stopReason` と使ったトークン数
- 試した範囲では、思考の中身（`agent_thought_chunk`）は来なかった（思考のトークン数だけ）
- default モードでも、作業フォルダの中のファイルの書き込みでは許可の確認が来なかった（設定しだいとみられる）

## 利用量

- `agy usage` で、メッセージを送らずに取れる。Gemini と「Claude・GPT」で、それぞれ5時間・週の枠の残り（%）とリセットの時刻

## まだ確かめていないこと

- `session/new` に stdio の MCP サーバー（Iolite の道具）を渡せるか
- 許可の確認（`session/request_permission`）の中身と、コマンドの実行のときの動き
- 返答の途中の追記・取り消し（ACP の `session/cancel`）
