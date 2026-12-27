import { Check, ChevronRight, Menu } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { AppCommand, CloseAction, ThemeName } from '../client.ts';

interface Item {
  label: string;
  /** 表示だけのキー操作 */
  keys?: string;
  command?: AppCommand;
  onSelect?: () => void;
  /** 入・切の項目なら、いまの状態（チェックを付ける） */
  checked?: boolean;
}

export interface AppMenuProps {
  onCommand?(command: AppCommand): void;
  onAddProject(): void;
  onNewThread(): void;
  canNewThread: boolean;
  /** Claude Code CLI のログインを始める（使えない環境では undefined） */
  onLogin?: () => void;
  /** アカウント：サービスごとのログインの状態（ログイン済みは表示だけ、未ログインは押してログイン） */
  accounts?: { label: string; onSelect?: () => void }[];
  /** Claude からのインポートを開く（使えない環境では undefined） */
  onImport?: () => void;
  /** 更新を確かめる（使えない環境では undefined） */
  onCheckUpdate?: () => void;
  /** 初期設定を開く（使えない環境では undefined） */
  onSetup?: () => void;
  /** Iolite のフォルダの設定を開く（使えない環境では undefined） */
  onFolder?: () => void;
  /** サーバーモードの設定を開く（使えない環境では undefined） */
  onServer?: () => void;
  /** 画面のテーマ（いまのものと、選んだとき） */
  theme?: ThemeName;
  onTheme?: (theme: ThemeName) => void;
  /** 閉じるボタンを押したときの動き（いまのものと、選んだとき。選べない環境では undefined） */
  closeAction?: CloseAction;
  onCloseAction?: (action: CloseAction) => void;
  /** 左パネルのスレッドを名前だけにする（コンパクト表示）。いまの状態と切り替え */
  compactThreads?: boolean;
  onToggleCompactThreads?: () => void;
  /** アーカイブしたスレッドの一覧を開く（使えない環境では undefined） */
  onArchive?: () => void;
  /** ルール（共通ルール・プロジェクトの決まりごと）を開く */
  onRules?: () => void;
  runtimeLabel: string;
  /** Mac ではキー操作の表記を Cmd にする */
  mac: boolean;
}

/**
 * OS のメニュー行の代わりに、上の帯に置くメニュー。
 * よく使う操作だけを、まとまりごとに並べる。
 */
export function AppMenu({
  onCommand,
  onAddProject,
  onNewThread,
  canNewThread,
  onLogin,
  accounts,
  onImport,
  onCheckUpdate,
  onSetup,
  onFolder,
  onServer,
  theme,
  onTheme,
  closeAction,
  onCloseAction,
  compactThreads,
  onToggleCompactThreads,
  onArchive,
  onRules,
  runtimeLabel,
  mac,
}: AppMenuProps) {
  const [open, setOpen] = useState(false);
  const [about, setAbout] = useState(false);
  /** 開いている大分類（子のメニューを出しているもの） */
  const [sub, setSub] = useState<string>();
  const ref = useRef<HTMLDivElement>(null);
  const mod = mac ? 'Cmd' : 'Ctrl';

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const sections: { title: string; items: (Item & { disabled?: boolean })[] }[] = [
    {
      title: 'ファイル',
      items: [
        { label: '新しいスレッド', onSelect: onNewThread, disabled: !canNewThread },
        { label: 'プロジェクトを追加', onSelect: onAddProject },
        ...(onRules ? [{ label: 'ルール', onSelect: onRules }] : []),
        ...(onArchive ? [{ label: 'アーカイブしたスレッド', onSelect: onArchive }] : []),
        ...(onImport ? [{ label: 'Claude からインポート', onSelect: onImport }] : []),
        ...(onSetup ? [{ label: '初期設定', onSelect: onSetup }] : []),
        ...(onFolder ? [{ label: 'Iolite のフォルダ', onSelect: onFolder }] : []),
        ...(onServer ? [{ label: 'サーバー', onSelect: onServer }] : []),
        ...(onCloseAction ? [{ label: '終了', command: 'quit' as const }] : []),
      ],
    },
    {
      title: '表示',
      items: [
        ...(onTheme
          ? (
              [
                ['system', 'テーマ：システムに合わせる'],
                ['dark', 'テーマ：ダーク'],
                ['light', 'テーマ：ライト'],
                ['black', 'テーマ：ブラック'],
              ] as const
            ).map(([value, label]) => ({ label, onSelect: () => onTheme(value), checked: theme === value }))
          : []),
        ...(onToggleCompactThreads
          ? [{ label: 'スレッドを名前だけで表示', onSelect: onToggleCompactThreads, checked: !!compactThreads }]
          : []),
        ...(onCloseAction
          ? (
              [
                ['quit', '閉じるボタン：終了する'],
                ['tray', '閉じるボタン：通知領域に残す'],
              ] as const
            ).map(([value, label]) => ({ label, onSelect: () => onCloseAction(value), checked: closeAction === value }))
          : []),
        { label: '拡大', keys: `${mod}+=`, command: 'zoom-in' },
        { label: '縮小', keys: `${mod}+-`, command: 'zoom-out' },
        { label: '実際のサイズ', keys: `${mod}+0`, command: 'zoom-reset' },
        { label: '全画面表示', keys: mac ? 'Ctrl+Cmd+F' : 'F11', command: 'fullscreen' },
      ],
    },
    {
      title: '開発',
      items: [
        { label: '再読み込み', keys: `${mod}+R`, command: 'reload' },
        { label: '開発者ツール', keys: mac ? 'Alt+Cmd+I' : 'F12', command: 'devtools' },
      ],
    },
    {
      title: 'アカウント',
      items: accounts
        ? accounts.map((a) => ({ label: a.label, onSelect: a.onSelect, disabled: !a.onSelect }))
        : onLogin
          ? [{ label: 'Claude Code にログイン', onSelect: onLogin }]
          : [],
    },
    {
      title: 'ヘルプ',
      items: [
        ...(onCheckUpdate ? [{ label: '更新を確認', onSelect: onCheckUpdate }] : []),
        { label: 'Iolite について', onSelect: () => setAbout((a) => !a) },
      ],
    },
  ];

  const choose = (item: Item) => {
    if (item.label !== 'Iolite について') setOpen(false);
    if (item.command) onCommand?.(item.command);
    item.onSelect?.();
  };

  return (
    <div className="app-menu" ref={ref}>
      <button
        type="button"
        className={`icon-btn${open ? ' on' : ''}`}
        onClick={() => {
          setOpen((o) => !o);
          setAbout(false);
          setSub(undefined);
        }}
        aria-expanded={open}
        aria-haspopup="menu"
        title="メニュー"
        aria-label="メニュー"
      >
        <Menu />
      </button>
      {open && (
        <div className="menu app-menu-list" role="menu" onMouseLeave={() => setSub(undefined)}>
          {sections.map((s) => {
            // デスクトップ版の操作が使えない環境では、その項目を出さない
            const items = s.items.filter((i) => !i.command || onCommand);
            if (items.length === 0) return null;
            const isOpen = sub === s.title;
            return (
              <div key={s.title} className="app-menu-cat" onMouseEnter={() => setSub(s.title)}>
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={isOpen}
                  className={isOpen ? 'on' : ''}
                  onClick={() => setSub((v) => (v === s.title ? undefined : s.title))}
                  onKeyDown={(e) => {
                    if (e.key === 'ArrowRight') setSub(s.title);
                    if (e.key === 'ArrowLeft') setSub(undefined);
                  }}
                >
                  <span>{s.title}</span>
                  <ChevronRight className="s menu-chev" />
                </button>
                {isOpen && (
                  <div className="menu app-submenu" role="menu" aria-label={s.title}>
                    {items.map((item) => (
                      <button
                        key={item.label}
                        type="button"
                        role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                        aria-checked={item.checked}
                        onClick={() => choose(item)}
                        disabled={item.disabled}
                      >
                        <span>{item.label}</span>
                        {item.keys && <span className="menu-keys">{item.keys}</span>}
                        {item.checked !== undefined && (
                          <Check className={`s menu-check${item.checked ? '' : ' off'}`} aria-hidden="true" />
                        )}
                      </button>
                    ))}
                    {s.title === 'ヘルプ' && about && <div className="menu-about">{runtimeLabel}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
