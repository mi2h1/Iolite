import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { MessageSquarePlus, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { IoliteClient, TerminalInfo, TerminalRun } from '../client.ts';

type TerminalApi = NonNullable<IoliteClient['terminal']>;

interface Instance {
  term: Terminal;
  fit: FitAddon;
}

/** 画面の色に合わせたターミナルの配色 */
function themeFromCss(): Terminal['options']['theme'] {
  const css = getComputedStyle(document.documentElement);
  const v = (name: string) => css.getPropertyValue(name).trim();
  return { background: v('--surface'), foreground: v('--text'), cursor: v('--accent'), selectionBackground: v('--accent-soft') };
}

function TerminalView({
  api,
  info,
  active,
  register,
}: {
  api: TerminalApi;
  info: TerminalInfo;
  active: boolean;
  register(id: string, instance: Instance | undefined): void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const term = new Terminal({
      fontFamily: "'Cascadia Mono', 'SF Mono', Consolas, 'BIZ UDGothic', monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: themeFromCss(),
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    const input = term.onData((data) => api.write(info.id, data));
    const resized = term.onResize(({ cols, rows }) => api.resize(info.id, cols, rows));
    register(info.id, { term, fit });

    // 枠の大きさが変わったら合わせる（見えていないときは 0 になるので飛ばす）
    const observer = new ResizeObserver(() => {
      if (el.clientWidth > 0 && el.clientHeight > 0) fit.fit();
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      input.dispose();
      resized.dispose();
      register(info.id, undefined);
      term.dispose();
    };
  }, [api, info.id, register]);

  return <div ref={ref} className="terminal-view" hidden={!active} />;
}

export interface TerminalPanelProps {
  api: TerminalApi;
  projectId: string;
  /** 新しく開くターミナルの場所（このスレッドの作業場所。なければプロジェクトのルート） */
  threadId?: string;
  /** 選んだ文字をチャットの入力欄に送る */
  onSendToChat(text: string): void;
  /** これが変わるたびに、決まった手順を実行するターミナルを新しく開く（ログインなど） */
  runRequest?: { key: number; run: TerminalRun };
}

export function TerminalPanel({ api, projectId, threadId, onSendToChat, runRequest }: TerminalPanelProps) {
  const [terminals, setTerminals] = useState<(TerminalInfo & { exited?: number })[]>([]);
  const [activeId, setActiveId] = useState<string>();
  /** 開けなかったときの理由 */
  const [openError, setOpenError] = useState<string>();
  const instances = useRef(new Map<string, Instance>());
  /** 画面ができる前に届いた出力 */
  const pending = useRef(new Map<string, string>());

  // 出力は1か所で受けて、それぞれのターミナルに配る
  useEffect(
    () =>
      api.onEvent((e) => {
        if (e.type === 'data') {
          const instance = instances.current.get(e.id);
          if (instance) instance.term.write(e.data);
          else pending.current.set(e.id, (pending.current.get(e.id) ?? '') + e.data);
        } else {
          setTerminals((list) => list.map((t) => (t.id === e.id ? { ...t, exited: e.exitCode } : t)));
        }
      }),
    [api],
  );

  // プロジェクトを離れるとき（パネルが消えるとき）は、開いたターミナルを閉じる
  useEffect(() => {
    const opened = instances.current;
    return () => {
      for (const id of opened.keys()) api.kill(id);
    };
  }, [api, projectId]);

  const register = useCallback((id: string, instance: Instance | undefined) => {
    if (instance) {
      instances.current.set(id, instance);
      const buffered = pending.current.get(id);
      if (buffered) instance.term.write(buffered);
      pending.current.delete(id);
    } else {
      instances.current.delete(id);
    }
  }, []);

  const open = async (run?: TerminalRun) => {
    let info: TerminalInfo;
    try {
      info = await api.create(projectId, 80, 24, threadId, run);
    } catch (e) {
      // IPC のエラーは「Error invoking remote method …: Error: 理由」の形なので、理由だけを出す
      const message = e instanceof Error ? e.message : String(e);
      setOpenError(message.replace(/^.*Error: /, ''));
      return;
    }
    setOpenError(undefined);
    setTerminals((list) => [...list, info]);
    setActiveId(info.id);
  };

  // 最初に1つ開く。ログインなどの依頼が来たら、その手順を実行するターミナルを新しく開く
  const opened = useRef(false);
  const handledKey = useRef<number | undefined>(undefined);
  const requestKey = runRequest?.key;
  useEffect(() => {
    const pending = runRequest && runRequest.key !== handledKey.current ? runRequest : undefined;
    if (pending) handledKey.current = pending.key;
    if (!opened.current) {
      opened.current = true;
      void open(pending?.run);
    } else if (pending) {
      void open(pending.run);
    }
    // 依頼の番号が変わったときだけ動けばよい
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const close = (id: string) => {
    api.kill(id);
    setTerminals((list) => {
      const next = list.filter((t) => t.id !== id);
      if (activeId === id) setActiveId(next.at(-1)?.id);
      return next;
    });
  };

  const sendSelection = () => {
    const selection = activeId ? instances.current.get(activeId)?.term.getSelection() : '';
    if (selection?.trim()) onSendToChat(selection);
  };

  return (
    <div className="panel-body">
      <div className="pt">
        <div role="tablist" style={{ display: 'flex', gap: 2, minWidth: 0, overflowX: 'auto' }}>
          {terminals.map((t, i) => (
            <span key={t.id} className={`terminal-tab${t.id === activeId ? ' on' : ''}`}>
              <button type="button" role="tab" aria-selected={t.id === activeId} onClick={() => setActiveId(t.id)}>
                {t.title} {i + 1}
                {t.exited !== undefined && '（終了）'}
              </button>
              <button
                type="button"
                className="icon-btn"
                aria-label={`${t.title} ${i + 1} を閉じる`}
                title="閉じる"
                onClick={() => close(t.id)}
              >
                <X className="s" />
              </button>
            </span>
          ))}
          <button type="button" className="icon-btn" onClick={() => void open()} title="ターミナルを追加" aria-label="ターミナルを追加">
            <Plus />
          </button>
        </div>
        <span className="spacer" />
        <button type="button" className="btn ghost" onClick={sendSelection} title="選択した文字をチャットの入力欄に貼り付け">
          <MessageSquarePlus className="s" />
          チャットに送る
        </button>
      </div>
      <div className="terminal-area">
        {terminals.map((t) => (
          <TerminalView key={t.id} api={api} info={t} active={t.id === activeId} register={register} />
        ))}
        {terminals.length === 0 && (
          <div className="panel-empty">
            {openError ? `ターミナルを開けませんでした（${openError}）` : 'ターミナルなし'}
          </div>
        )}
      </div>
    </div>
  );
}
