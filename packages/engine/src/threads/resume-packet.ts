/**
 * 再開パケット：新しいセッションの最初に渡す記憶のまとめ（引継書 5.3）。
 * 小さく始め、足りなければエージェントが MCP の道具（read_thread_log など）で取りに行く。
 */
import type { GitSnapshot } from './git-state.ts';
import { formatRecentLog, type LogEntry } from './log.ts';
import { notesSection, type Rules, rulesSection } from './rules.ts';
import { renderSummary, type Summary } from './summary.ts';
import type { ThreadMeta } from './thread-store.ts';

/** 毎ターン、作者の発言に添える日本語の指定 */
export const TURN_REMINDER = '（Iolite より：返答は日本語で書いてください）';

/** 作者の発言に日本語の指定を添える（エージェントに送る文） */
export function withTurnReminder(text: string): string {
  return `${text}\n\n${TURN_REMINDER}`;
}

/** 要約が古いとき、直近の会話として渡す往復の上限 */
const MAX_RECENT_TURNS = 15;

/**
 * 再開パケットに入れる直近の往復の数。
 * 要約に入っていない往復（要約の更新より後）は、抜けないように全部渡す（上限 15）。
 */
export function recentTurnCount(turns: number, summaryTurn: number, base = 3): number {
  const stale = Math.max(turns - summaryTurn, 0);
  return Math.min(turns, Math.max(base, Math.min(stale, MAX_RECENT_TURNS)));
}

export interface ResumePacketInput {
  thread: ThreadMeta;
  turns: number;
  summaryTurn: number;
  summary?: Summary;
  /** 共通ルールとプロジェクトの決まりごと */
  rules?: Rules;
  /** 資料（project.md） */
  projectNotes?: string;
  /** 直近の往復のログ（recentTurnCount の数だけ） */
  recentLog: readonly LogEntry[];
  git?: GitSnapshot;
}

const MAX_CHANGES = 20;

export function buildResumePacket(input: ResumePacketInput): string {
  const { thread, turns, summaryTurn, summary, rules, projectNotes, recentLog, git } = input;
  const out: string[] = [];

  out.push(
    '# Iolite からの引き継ぎ',
    '',
    'あなたは Iolite（AI エージェント統合アプリ）の中で動いている。セッションは短く使い捨てで、記憶は Iolite が持っている。',
    '以下は前のセッションまでの記憶。作者から見ると同じ会話がそのまま続いているので、「引き継ぎました」などとは言わず、続きとして応じること。',
    '',
    '## Iolite での約束',
    '- 応答・コードコメント・ドキュメント・コミットメッセージは日本語で書く。セッションが長くなっても英語に切り替えない',
    '- Iolite から要約の更新を頼まれたら、MCP の道具 `write_handover`（iolite）で、変わった項目だけを更新する。タスクの区切りで自分から更新してもよい',
    '- ここにない昔の会話が必要なら `read_thread_log`（iolite）で読む',
    '- プロジェクト固有のルールは AGENTS.md / CLAUDE.md に従う',
    '- 記憶は3段階。どのプロジェクトでも変わらないことは共通ルール、プロジェクト全体に関わることは決まりごと、このスレッドの進み具合は要約に書く',
    '- 作者が「決まりにして」と言ったとき、またはスレッドをまたいで守るべきことが決まったときは `propose_rule`（iolite）で提案する。作者が OK するまで決まりにはならない。一時的なことや、コードや AGENTS.md を見れば分かることは提案しない',
    '',
    '## スレッド',
    `- タイトル：${thread.title}`,
    `- 作業場所：${thread.branch ? `ブランチ ${thread.branch}` : 'なし（相談のみ。コードは読むだけ）'}`,
    `- これまでの往復：${turns}`,
  );

  for (const section of [rulesSection(rules ?? {}), notesSection(projectNotes)]) {
    if (section) out.push('', section);
  }

  out.push('', '## スレッドの要約');
  if (summary) {
    const age = turns - summaryTurn;
    if (age > 0) out.push(`（この要約は ${age} 往復前のもの。それ以降は下の直近の会話を見ること）`);
    // 要約の見出し（##）を1段下げて、パケットの見出しとぶつからないようにする
    out.push('', renderSummary(summary).trim().replace(/^## /gm, '### '));
  } else {
    out.push('（まだ要約はない）');
  }

  if (recentLog.length > 0) {
    const turnNumbers = recentLog.map((e) => e.turn);
    out.push(
      '',
      `## 直近の会話（往復 ${Math.min(...turnNumbers)}〜${Math.max(...turnNumbers)}）`,
      '',
      formatRecentLog(recentLog),
    );
  }

  if (git) {
    out.push('', '## git の状態', `- ブランチ：${git.branch}`);
    if (git.changes.length === 0) {
      out.push('- 未コミットの変更：なし');
    } else {
      out.push(`- 未コミットの変更：${git.changes.length} 件`);
      for (const c of git.changes.slice(0, MAX_CHANGES)) out.push(`  - \`${c}\``);
      if (git.changes.length > MAX_CHANGES) out.push(`  - ほか ${git.changes.length - MAX_CHANGES} 件`);
    }
    if (git.recentCommits.length > 0) {
      out.push('- 直近のコミット：');
      for (const c of git.recentCommits) out.push(`  - ${c}`);
    }
  }

  return `${out.join('\n')}\n`;
}
