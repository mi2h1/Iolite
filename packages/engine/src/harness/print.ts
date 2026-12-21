/** ハーネス共通：イベントを端末に表示する */
import { styleText } from 'node:util';
import type { ThreadEvent } from '../threads/thread-session.ts';

export const dim = (s: string) => styleText('dim', s);

export const short = (v: unknown, n = 160) => {
  const s = typeof v === 'string' ? v : (JSON.stringify(v) ?? '');
  return s.length > n ? `${s.slice(0, n)}…` : s;
};

/** 返答の文字の流れを途中で切るときに改行を入れるための状態 */
export interface PrintState {
  streaming: boolean;
}

export function endStream(state: PrintState) {
  if (state.streaming) process.stdout.write('\n');
  state.streaming = false;
}

/** permission_request 以外のイベントを表示する（許可の確認は呼び出し側で扱う） */
export function printEvent(e: ThreadEvent, state: PrintState): void {
  switch (e.type) {
    case 'session_started':
      endStream(state);
      console.log(dim(`[セッション] ${e.sessionId} / ${e.model}`));
      break;
    case 'thinking':
      endStream(state);
      console.log(dim('[考え中…]'));
      break;
    case 'text_delta':
      if (!state.streaming) process.stdout.write(styleText('cyan', 'Claude> '));
      state.streaming = true;
      process.stdout.write(e.text);
      break;
    case 'tool_call':
      endStream(state);
      console.log(styleText('magenta', `[ツール] ${e.name} ${short(e.input)}`));
      break;
    case 'tool_result':
      console.log(dim(`[結果${e.isError ? '・エラー' : ''}] ${short(e.content)}`));
      break;
    case 'turn_completed': {
      endStream(state);
      const u = e.contextUsage;
      const usage = u
        ? `コンテキスト ${u.used.toLocaleString()} / ${u.size.toLocaleString()}（${(u.ratio * 100).toFixed(1)}%）`
        : 'コンテキスト不明';
      const cost = e.costUsd !== undefined ? ` / 参考料金 $${e.costUsd.toFixed(4)}` : '';
      console.log(dim(`[完了${e.isError ? '・エラー' : ''}] ${usage}${cost}`));
      if (e.isError && e.resultText) console.log(styleText('red', e.resultText));
      break;
    }
    case 'rate_limit':
      console.log(
        dim(`[利用上限] ${e.windows.map((w) => `${w.name} ${(w.utilization * 100).toFixed(0)}%`).join(' / ')}`),
      );
      break;
    case 'stderr':
      process.stderr.write(styleText('red', e.text));
      break;
    case 'exited':
      endStream(state);
      console.log(dim(`[終了] コード ${e.code}`));
      break;
    case 'summary_updated':
      console.log(styleText('yellow', '[要約を更新しました]'));
      break;
    case 'session_swapped':
      console.log(
        styleText(
          'yellow',
          `[セッションを入れ替えました：${e.reason}${e.summaryUpdated ? '' : '（要約は更新されませんでした）'}]`,
        ),
      );
      break;
    default:
      break;
  }
}
