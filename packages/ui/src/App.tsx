export interface AppProps {
  /** 画面を動かしている環境の説明（例：「Electron 45 / win32」） */
  runtimeLabel: string;
}

/** 仮の画面。ステップ5でスレッド一覧とチャットに置き換える */
export function App({ runtimeLabel }: AppProps) {
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: 24 }}>
      <h1 style={{ margin: 0 }}>Iolite</h1>
      <p>AI エージェント統合デスクトップアプリ（雛形）</p>
      <p style={{ color: '#666' }}>{runtimeLabel}</p>
    </main>
  );
}
