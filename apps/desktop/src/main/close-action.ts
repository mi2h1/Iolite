/**
 * ウィンドウの閉じるボタンを押したときの動き（端末ローカル。userData の close-action.json）。
 * quit：終了する（既定）。tray：終了せず、通知領域に残す
 */
import { readFileSync, writeFileSync } from 'node:fs';

export const CLOSE_ACTIONS = ['quit', 'tray'] as const;
export type CloseAction = (typeof CLOSE_ACTIONS)[number];
export const isCloseAction = (v: unknown): v is CloseAction =>
  typeof v === 'string' && (CLOSE_ACTIONS as readonly string[]).includes(v);

export function loadCloseAction(file: string): CloseAction {
  try {
    const v = (JSON.parse(readFileSync(file, 'utf8')) as { closeAction?: unknown } | null)?.closeAction;
    return isCloseAction(v) ? v : 'quit';
  } catch {
    return 'quit';
  }
}

export function saveCloseAction(file: string, closeAction: CloseAction): void {
  writeFileSync(file, JSON.stringify({ closeAction }), 'utf8');
}
