/**
 * MCP サーバー `iolite`（stdio）。エンジンがエージェントの起動時に --mcp-config で登録する。
 * 環境変数：
 *   IOLITE_THREAD_DIR     スレッドのフォルダ（必須）
 *   IOLITE_PROJECT_ROOT   プロジェクトのルート（.env から伏せ字の値を集める）
 *   IOLITE_SUMMARY_LIMIT  要約の上限（文字数）
 */
import { collectEnvSecrets } from '@iolite/engine';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { contextFromEnv, readThreadLog, type ToolResult, writeHandover } from './handlers.ts';

const ctx = contextFromEnv(process.env);
const projectRoot = process.env['IOLITE_PROJECT_ROOT'];
if (projectRoot) ctx.knownSecrets = collectEnvSecrets(projectRoot);

const server = new McpServer({ name: 'iolite', version: '0.0.0' });

const asContent = (r: ToolResult) => ({ content: [{ type: 'text' as const, text: r.text }], isError: r.isError });

const section = (what: string) =>
  z.string().optional().describe(`${what}。変わったときだけ渡す（渡さなければ今のまま）。箇条書き可`);

server.registerTool(
  'write_handover',
  {
    description:
      'このスレッドの要約を更新する。セッションが入れ替わっても続きから作業できるように、' +
      '変わった項目だけを渡す。全体で約1,500字以内。Iolite から頼まれたとき、またはタスクの区切りで呼ぶ。',
    inputSchema: {
      now: z.string().optional().describe('今やっていること（1行。一覧画面に表示される）'),
      purpose: section('目的'),
      decisions: section('決定事項'),
      progress: section('進捗'),
      next: section('次にやること'),
      open: section('未解決の質問・課題'),
    },
  },
  async (input) => asContent(await writeHandover(ctx, input)),
);

server.registerTool(
  'read_thread_log',
  {
    description:
      'このスレッドの過去の会話ログを読む。再開時に渡された直近の会話より前のことを確かめたいときに使う。' +
      '範囲を指定しなければ直近5往復。',
    inputSchema: {
      last: z.number().int().positive().optional().describe('直近の何往復を読むか'),
      from: z.number().int().positive().optional().describe('読み始める往復の番号'),
      to: z.number().int().positive().optional().describe('読み終える往復の番号'),
    },
  },
  async (input) => asContent(await readThreadLog(ctx, input)),
);

// まとめた JavaScript（CommonJS）でも動くように、最上位の await は使わない
server.connect(new StdioServerTransport()).catch((err: unknown) => {
  console.error('MCP サーバー iolite を起動できませんでした', err);
  process.exit(1);
});
