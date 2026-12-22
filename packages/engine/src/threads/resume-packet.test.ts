import { describe, expect, it } from 'vitest';
import type { LogEntry } from './log.ts';
import { buildResumePacket, recentTurnCount, withTurnReminder } from './resume-packet.ts';
import { mergeSummary, emptySummary } from './summary.ts';
import type { ThreadMeta } from './thread-store.ts';

const thread: ThreadMeta = {
  id: 't-1',
  title: 'セッション管理',
  status: 'active',
  createdAt: '2026-12-21T00:00:00Z',
  related: [],
};

const log: LogEntry[] = [
  { ts: '', turn: 9, role: 'user', text: '入れ替えはどうする？' },
  { ts: '', turn: 9, role: 'tool', name: 'Read', input: '{"file_path":"a.ts"}' },
  { ts: '', turn: 9, role: 'assistant', text: '40% で入れ替えます' },
];

describe('recentTurnCount', () => {
  it('要約が新しければ既定の3往復', () => {
    expect(recentTurnCount(10, 10)).toBe(3);
    expect(recentTurnCount(10, 7)).toBe(3);
  });
  it('要約に入っていない往復は、抜けないように全部渡す（上限 15）', () => {
    expect(recentTurnCount(10, 5)).toBe(5);
    expect(recentTurnCount(19, 10)).toBe(9);
    expect(recentTurnCount(30, 0)).toBe(15);
  });
  it('往復の数を超えない', () => {
    expect(recentTurnCount(1, 0)).toBe(1);
    expect(recentTurnCount(0, 0)).toBe(0);
  });
});

describe('buildResumePacket', () => {
  it('ルール・要約・直近の会話・git の状態を入れる', () => {
    const summary = mergeSummary(emptySummary(), { now: '入れ替えを実装中', sections: { 目的: '短いセッション' } });
    const packet = buildResumePacket({
      thread: { ...thread, branch: 'iolite/t-1' },
      turns: 12,
      summaryTurn: 10,
      summary,
      rules: { common: '- 返答は日本語', project: '- 反映は言われたときだけ' },
      projectNotes: '# Iolite\n記憶はアプリが持つ',
      recentLog: log,
      git: { branch: 'iolite/t-1', changes: [' M a.ts'], recentCommits: ['abc123 最初'] },
    });
    expect(packet).toContain('日本語で書く');
    expect(packet).toContain('write_handover');
    expect(packet).toContain('ブランチ iolite/t-1');
    expect(packet).toContain('記憶はアプリが持つ');
    expect(packet.indexOf('- 返答は日本語')).toBeLessThan(packet.indexOf('- 反映は言われたときだけ'));
    expect(packet).toContain('この要約は 2 往復前のもの');
    expect(packet).toContain('入れ替えを実装中');
    expect(packet).toContain('## 直近の会話（往復 9〜9）');
    expect(packet).toContain('**作者**: 入れ替えはどうする？');
    expect(packet).toContain('[ツール] Read');
    expect(packet).toContain('`' + ' M a.ts' + '`');
    expect(packet).toContain('abc123 最初');
  });

  it('要約もログもない最初のセッションでも組み立てられる', () => {
    const packet = buildResumePacket({ thread, turns: 0, summaryTurn: 0, recentLog: [] });
    expect(packet).toContain('（まだ要約はない）');
    expect(packet).toContain('作業場所：なし（相談のみ');
    expect(packet).not.toContain('直近の会話');
  });
});

describe('withTurnReminder', () => {
  it('作者の発言の後ろに日本語の指定を添える', () => {
    expect(withTurnReminder('こんにちは')).toBe('こんにちは\n\n（Iolite より：返答は日本語で書いてください）');
  });
});
