/** ブラウザペインの音を消しているか（端末ローカル。userData の preview-muted.json） */
import { readFileSync, writeFileSync } from 'node:fs';

export function loadPreviewMuted(file: string): boolean {
  try {
    return (JSON.parse(readFileSync(file, 'utf8')) as { muted?: unknown } | null)?.muted === true;
  } catch {
    return false;
  }
}

export function savePreviewMuted(file: string, muted: boolean): void {
  writeFileSync(file, JSON.stringify({ muted }), 'utf8');
}
