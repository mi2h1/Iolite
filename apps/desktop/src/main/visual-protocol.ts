/**
 * 図・デザイン案を映す枠の土台を、専用の場所（iolite-visual:）で配る。
 * 本体（file:）と別の場所にするのは、本体の安全設定をゆるめずに、枠の中だけでスクリプトを動かすため
 */
import { VISUAL_CSP, VISUAL_FRAME_HTML, VISUAL_SCHEME } from '@iolite/ui/visual-frame';
import { protocol } from 'electron';

/** アプリの準備が終わる前に呼ぶ */
export function registerVisualScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: VISUAL_SCHEME, privileges: { standard: true, secure: true } }]);
}

/** アプリの準備が終わったら、ウィンドウを作る前に呼ぶ */
export function serveVisualFrame(): void {
  protocol.handle(
    VISUAL_SCHEME,
    () =>
      new Response(VISUAL_FRAME_HTML, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': VISUAL_CSP, 'x-content-type-options': 'nosniff' },
      }),
  );
}
