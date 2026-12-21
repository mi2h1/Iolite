/**
 * 初期設定（ウィザード）。
 * 1. 必要なもの：git・gh・Claude Code があるか、ログインしているか（ログインはアプリ内のターミナルで）
 * 2. 作業フォルダ：iolite-home をそこに置く（あれば使う・GitHub から引き継ぐ・新しく作る）
 * 3. 引き継ぎ：Claude からのインポート（飛ばしてもよい）
 * 飛ばしたときは、既定の作業フォルダに iolite-home を新しく作り、この端末だけで使い始める。
 */
import { AlertCircle, Check, Download, FolderOpen, LogIn, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { IoliteClient, SetupMode, SetupStatus, TerminalRun } from '../client.ts';
import { AgentIcon } from './AgentIcon.tsx';
import { TerminalPanel } from './TerminalPanel.tsx';

type SetupApi = NonNullable<IoliteClient['setup']>;

export interface SetupWizardProps {
  api: SetupApi;
  terminal?: IoliteClient['terminal'];
  /** 作業フォルダを使い始めた（プロジェクトの一覧を読み直す） */
  onApplied(): void;
  /** Claude からのインポートを開く（使えない環境では undefined） */
  onImport?: () => void;
  /** 閉じる（初回でも、作業フォルダを用意したあとなら閉じてよい） */
  onClose(): void;
  /** メニューから開いたか（初回でなければ、飛ばすの代わりに閉じる） */
  fromMenu: boolean;
}

type Step = 'tools' | 'folder' | 'import';

const STEPS: { id: Step; label: string }[] = [
  { id: 'tools', label: '必要なもの' },
  { id: 'folder', label: '作業フォルダ' },
  { id: 'import', label: '引き継ぎ' },
];

function ToolRow({ ok, name, detail, action }: { ok: boolean; name: string; detail: string; action?: React.ReactNode }) {
  return (
    <div className={`setup-tool${ok ? ' ok' : ''}`}>
      {ok ? <Check className="s" /> : <AlertCircle className="s" />}
      <span className="setup-tool-text">
        <b>{name}</b>
        <small>{detail}</small>
      </span>
      {action}
    </div>
  );
}

export function SetupWizard({ api, terminal, onApplied, onImport, onClose, fromMenu }: SetupWizardProps) {
  const [step, setStep] = useState<Step>('tools');
  const [status, setStatus] = useState<SetupStatus>();
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string>();
  const [base, setBase] = useState('');
  const [hasHome, setHasHome] = useState(false);
  const [mode, setMode] = useState<SetupMode>('create');
  const [github, setGithub] = useState(true);
  const [working, setWorking] = useState(false);
  const [applied, setApplied] = useState(false);
  /** ログインのターミナル（押すたびに新しく開く） */
  const [login, setLogin] = useState<{ key: number; run: TerminalRun }>();

  /** 状態を読み直す（エフェクトの中から同期で状態を変えないよう、更新は読み終わってから） */
  const load = useCallback(
    () =>
      api
        .status()
        .then((s) => {
          setStatus(s);
          setBase((b) => b || (s.needed ? s.defaultBase : s.base));
        })
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err))),
    [api],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const refresh = () => {
    setChecking(true);
    void load().finally(() => setChecking(false));
  };

  // 作業フォルダを変えたら、そこに iolite-home があるかを見て、選べるものを決める
  useEffect(() => {
    if (!base) return;
    let alive = true;
    void api.inspect(base).then(({ hasHome: found }) => {
      if (!alive) return;
      setHasHome(found);
      setMode(found ? 'existing' : status?.remoteHome ? 'clone' : 'create');
    });
    return () => {
      alive = false;
    };
  }, [api, base, status?.remoteHome]);

  const tools = status?.tools;
  const ghReady = !!tools?.gh.loggedIn;

  const apply = async (options: { base: string; mode: SetupMode; github?: boolean }) => {
    setWorking(true);
    setError(undefined);
    try {
      await api.apply(options);
      setApplied(true);
      onApplied();
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setWorking(false);
    }
  };

  /** 飛ばす：既定の作業フォルダに iolite-home を作り（あれば使い）、この端末だけで始める */
  const skip = async () => {
    if (fromMenu || applied) {
      onClose();
      return;
    }
    const target = status?.defaultBase ?? base;
    const found = (await api.inspect(target)).hasHome;
    if (await apply({ base: target, mode: found ? 'existing' : 'create', github: false })) onClose();
  };

  const openLogin = (run: TerminalRun) => setLogin((l) => ({ key: (l?.key ?? 0) + 1, run }));

  return (
    <div className="setup" role="dialog" aria-modal="true" aria-labelledby="setup-title">
      <div className="setup-card">
        <header className="setup-head">
          <h2 id="setup-title">Iolite の初期設定</h2>
          <ol className="setup-steps">
            {STEPS.map((s, i) => (
              <li key={s.id} className={s.id === step ? 'on' : ''}>
                <span className="num">{i + 1}</span>
                {s.label}
              </li>
            ))}
          </ol>
        </header>

        <div className="setup-body">
          {step === 'tools' && (
            <>
              <p className="setup-lead">Iolite が使うものを確かめます。ログインは、下に開くターミナルで行います。</p>
              {!tools ? (
                <div className="import-empty">
                  <span className="spin" /> 確認中
                </div>
              ) : (
                <div className="setup-tools">
                  <ToolRow ok={tools.git} name="Git" detail={tools.git ? 'インストール済み' : 'インストールしてください'} />
                  <ToolRow
                    ok={ghReady}
                    name="GitHub CLI（gh）"
                    detail={
                      !tools.gh.installed
                        ? 'インストールしてください（端末どうしの同期と更新に使います）'
                        : ghReady
                          ? `${tools.gh.login} でログイン中`
                          : '未ログイン（端末どうしの同期と更新に使います）'
                    }
                    action={
                      tools.gh.installed && !ghReady && terminal ? (
                        <button type="button" className="btn" onClick={() => openLogin('gh-login')}>
                          <LogIn className="s" />
                          ログイン
                        </button>
                      ) : undefined
                    }
                  />
                  <ToolRow
                    ok={tools.claude.loggedIn}
                    name="Claude Code"
                    detail={
                      !tools.claude.installed
                        ? 'インストールしてください'
                        : tools.claude.loggedIn
                          ? `ログイン中${tools.claude.plan ? `（${tools.claude.plan}）` : ''}`
                          : '未ログイン'
                    }
                    action={
                      tools.claude.installed && !tools.claude.loggedIn && terminal ? (
                        <button type="button" className="btn" onClick={() => openLogin('claude-login')}>
                          <AgentIcon />
                          ログイン
                        </button>
                      ) : undefined
                    }
                  />
                </div>
              )}
              {login && terminal && (
                <div className="setup-term">
                  <TerminalPanel api={terminal} projectId="" onSendToChat={() => undefined} runRequest={login} />
                </div>
              )}
              <div className="setup-row">
                <button type="button" className="btn ghost" onClick={refresh} disabled={checking}>
                  <RefreshCw className={`s${checking ? ' spin-icon' : ''}`} />
                  再確認
                </button>
              </div>
            </>
          )}

          {step === 'folder' && (
            <>
              <p className="setup-lead">
                作業フォルダに、端末どうしで共有するセーブデータ（iolite-home）を置きます。新しく作るプロジェクトも、ここに作ります。
              </p>
              <label className="field">
                作業フォルダ
                <span className="setup-path">
                  <input value={base} onChange={(e) => setBase(e.target.value)} disabled={working || applied} />
                  <button
                    type="button"
                    className="btn"
                    disabled={working || applied}
                    onClick={() => void api.pickFolder().then((p) => p && setBase(p))}
                  >
                    <FolderOpen className="s" />
                    選択
                  </button>
                </span>
              </label>
              <div className="setup-modes" role="radiogroup" aria-label="iolite-home の用意のしかた">
                {hasHome ? (
                  <label className="check">
                    <input type="radio" checked readOnly />
                    このフォルダの iolite-home を使う
                  </label>
                ) : (
                  <>
                    {status?.remoteHome && (
                      <label className="check">
                        <input type="radio" checked={mode === 'clone'} onChange={() => setMode('clone')} disabled={working || applied} />
                        GitHub の iolite-home を引き継ぐ（ほかの端末で使用中）
                      </label>
                    )}
                    <label className="check">
                      <input type="radio" checked={mode === 'create'} onChange={() => setMode('create')} disabled={working || applied} />
                      新しく作る
                    </label>
                    {mode === 'create' && (
                      <label className="check setup-sub">
                        <input
                          type="checkbox"
                          checked={github && ghReady}
                          onChange={(e) => setGithub(e.target.checked)}
                          disabled={!ghReady || working || applied}
                        />
                        GitHub に非公開リポジトリを作成（端末どうしで同期）
                      </label>
                    )}
                  </>
                )}
              </div>
              {applied && (
                <p className="setup-done">
                  <Check className="s" />
                  作業フォルダの準備ができました
                </p>
              )}
            </>
          )}

          {step === 'import' && (
            <>
              <p className="setup-lead">
                Claude のデスクトップアプリで作業していたなら、セッションの続きとメモリーを取り込めます。あとからメニューの「Claude
                からインポート」でもできます。
              </p>
              {onImport && (
                <button type="button" className="btn lg" onClick={onImport}>
                  <Download className="s" />
                  Claude からインポート
                </button>
              )}
            </>
          )}
          {error && <p className="field-error">{error}</p>}
        </div>

        <footer className="dlg-foot setup-foot">
          {step !== 'import' && (
            <button type="button" className="btn ghost" onClick={() => void skip()} disabled={working}>
              {fromMenu || applied ? '閉じる' : 'スキップ'}
            </button>
          )}
          <span className="spacer" />
          {step === 'folder' && !applied && (
            <button type="button" className="btn lg" onClick={() => setStep('tools')} disabled={working}>
              戻る
            </button>
          )}
          {step === 'tools' && (
            <button type="button" className="btn lg primary" onClick={() => setStep('folder')} disabled={!tools}>
              次へ
            </button>
          )}
          {step === 'folder' &&
            (applied ? (
              <button type="button" className="btn lg primary" onClick={() => setStep('import')}>
                次へ
              </button>
            ) : (
              <button
                type="button"
                className="btn lg primary"
                disabled={!base.trim() || working}
                onClick={() => void apply({ base: base.trim(), mode: hasHome ? 'existing' : mode, github: mode === 'create' && github && ghReady })}
              >
                {working && <span className="spin" />}
                {working ? '準備中' : 'この場所で始める'}
              </button>
            ))}
          {step === 'import' && (
            <button type="button" className="btn lg primary" onClick={onClose}>
              完了
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
