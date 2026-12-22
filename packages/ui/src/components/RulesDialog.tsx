/**
 * ルールを見て直す画面と、エージェントからの提案の帯。
 * - 共通ルール：どのプロジェクトでも変わらないこと（全スレッドに渡す）
 * - プロジェクトの決まりごと：そのプロジェクトの全スレッドに渡す
 * スレッドの引き継ぎ（要約）は Iolite が自動で更新するので、ここには出さない。
 */
import type { RuleProposal, RuleScope, RulesView } from '@iolite/engine';
import { BookText, ScrollText } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

/** 毎回渡すので短く保つ（エンジンの RULE_LIMITS と同じ） */
const LIMITS: Record<RuleScope, number> = { common: 1000, project: 1500 };

const HINTS: Record<RuleScope, { about: string; placeholder: string }> = {
  common: {
    about: 'どのプロジェクトでも守ること。すべてのスレッドに毎回渡します。パスワードや鍵は書かないでください。',
    placeholder: '- 返答は日本語\n- 開発は Windows と Mac で行う',
  },
  project: {
    about: 'このプロジェクト全体に関わること。プロジェクトのすべてのスレッドに毎回渡します。パスワードや鍵は書かないでください。',
    placeholder: '- 目的\n- 構成とデザイン\n- 反映の手順',
  },
};

export interface RulesDialogProps {
  /** プロジェクトの名前（アイデアを開いているときは undefined。共通ルールだけを出す） */
  projectName?: string;
  rules: RulesView;
  readOnly: boolean;
  onSave(scope: RuleScope, text: string): Promise<void>;
  onClose(): void;
}

export function RulesDialog({ projectName, rules, readOnly, onSave, onClose }: RulesDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [scope, setScope] = useState<RuleScope>(projectName ? 'project' : 'common');
  const [drafts, setDrafts] = useState<Record<RuleScope, string>>({
    common: rules.common?.trim() ?? '',
    project: rules.project?.trim() ?? '',
  });
  const [saved, setSaved] = useState(drafts);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, []);

  const text = drafts[scope];
  const count = [...text.trim()].length;
  const over = count > LIMITS[scope];
  const dirty = (['common', 'project'] as const).some((s) => drafts[s] !== saved[s]);

  const save = async () => {
    setWorking(true);
    setError(undefined);
    try {
      await onSave(scope, text);
      setSaved((s) => ({ ...s, [scope]: text }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(false);
    }
  };

  return (
    <dialog
      ref={ref}
      className="dlg rules-dlg"
      aria-labelledby="rules-title"
      onCancel={(e) => {
        e.preventDefault();
        // 書きかけがあれば、Esc では閉じない
        if (!working && !dirty) onClose();
      }}
    >
      <div className="dlg-top">
        <div className="dlg-ic">
          <ScrollText />
        </div>
        <div>
          <h2 id="rules-title">ルール</h2>
          <p>{HINTS[scope].about}</p>
        </div>
      </div>
      <div className="rules-tabs" role="tablist">
        {projectName && (
          <button type="button" role="tab" aria-selected={scope === 'project'} onClick={() => setScope('project')}>
            {projectName} の決まりごと{drafts.project !== saved.project ? '（未保存）' : ''}
          </button>
        )}
        <button type="button" role="tab" aria-selected={scope === 'common'} onClick={() => setScope('common')}>
          共通ルール{drafts.common !== saved.common ? '（未保存）' : ''}
        </button>
      </div>
      <textarea
        className="rules-text"
        aria-label={scope === 'common' ? '共通ルール' : 'プロジェクトの決まりごと'}
        value={text}
        placeholder={HINTS[scope].placeholder}
        readOnly={readOnly || working}
        onChange={(e) => setDrafts((d) => ({ ...d, [scope]: e.target.value }))}
      />
      <div className="rules-meta">
        <span className={over ? 'over' : ''}>
          {count.toLocaleString()} / {LIMITS[scope].toLocaleString()}字
        </span>
        {scope === 'project' && rules.notes.length > 0 && (
          <span title={rules.notes.map((n) => n.title).join('\n')}>
            <BookText className="s" />
            資料 {rules.notes.length} 件（必要なときに AI が読みます）
          </span>
        )}
      </div>
      {error && (
        <p className="rules-error" role="alert">
          {error}
        </p>
      )}
      <div className="dlg-foot">
        <button type="button" className="btn lg" onClick={onClose} disabled={working}>
          {dirty ? '保存せずに閉じる' : '閉じる'}
        </button>
        {!readOnly && (
          <button type="button" className="btn lg primary" onClick={() => void save()} disabled={working || over || text === saved[scope]}>
            {working && <span className="spin" />}
            保存
          </button>
        )}
      </div>
    </dialog>
  );
}

/** エージェントからの提案。OK するまで決まりには入らない */
export function RuleProposalBanner({
  proposals,
  projectName,
  working,
  onAnswer,
}: {
  proposals: RuleProposal[];
  projectName: string;
  working: boolean;
  onAnswer(id: string, accept: boolean): void;
}) {
  const p = proposals[0];
  if (!p) return null;
  return (
    <div className="banner info rule-proposal" role="status">
      <ScrollText />
      <div>
        <strong>
          {p.scope === 'common' ? '共通ルール' : `${projectName} の決まりごと`}
          {p.replaces ? 'の変更の提案' : 'への追加の提案'}
          {proposals.length > 1 ? `（ほか ${proposals.length - 1} 件）` : ''}
        </strong>
        <span className="rule-text">{p.rule}</span>
        {p.replaces && <small>変更前：{p.replaces}</small>}
        {p.reason && <small>理由：{p.reason}</small>}
      </div>
      <span className="spacer" />
      <button type="button" className="btn" disabled={working} onClick={() => onAnswer(p.id, false)}>
        却下
      </button>
      <button type="button" className="btn primary" disabled={working} onClick={() => onAnswer(p.id, true)}>
        {p.replaces ? '変更' : '追加'}
      </button>
    </div>
  );
}
