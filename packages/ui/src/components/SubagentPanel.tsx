/**
 * 右のパネルのサブエージェント。任せた指示・していること・報告を、始まった順に見せる（見るだけ）。
 * 中身はアプリを開いている間だけ持ち、保存はしない
 */
import { Bot, Check, ChevronDown, ChevronRight, CircleStop, X } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { SubagentItem, SubagentRun } from '../subagents.ts';
import { useStickToBottom } from '../stick-to-bottom.ts';
import { secondsText, useTick } from './Activity.tsx';
import { markdownComponents, ToolGroup } from './Chat.tsx';

type ToolItem = Extract<SubagentItem, { kind: 'tool' }>;

/** 続く操作を1つの枠にまとめる */
function toBlocks(items: readonly SubagentItem[]): (ToolItem[] | Extract<SubagentItem, { kind: 'text' | 'prompt' }>)[] {
  const blocks: ReturnType<typeof toBlocks> = [];
  for (const item of items) {
    const last = blocks.at(-1);
    if (item.kind !== 'tool') blocks.push(item);
    else if (Array.isArray(last)) last.push(item);
    else blocks.push([item]);
  }
  return blocks;
}

const STATUS = { running: '実行中', completed: '完了', failed: '失敗', stopped: '停止' } as const;

function StatusIcon({ status }: { status: SubagentRun['status'] }) {
  if (status === 'running') return <span className="spin" />;
  if (status === 'completed') return <Check className="s ok" />;
  return status === 'failed' ? <X className="s err" /> : <CircleStop className="s" />;
}

export function SubagentPanel({ runs, selected, onSelect }: { runs: readonly SubagentRun[]; selected?: string; onSelect(id: string): void }) {
  // 選んでいなければ、動いているもの、なければ最後のもの
  const run = runs.find((r) => r.id === selected) ?? runs.findLast((r) => r.status === 'running') ?? runs.at(-1);
  if (!run) {
    return (
      <div className="panel-empty">
        <Bot />
        <p>サブエージェントに任せた作業の中身を、ここで見られます。アプリを閉じると消えます。</p>
      </div>
    );
  }
  return (
    <div className="panel-body subagents">
      {runs.length > 1 && (
        <div className="subagent-list" role="listbox" aria-label="サブエージェント">
          {runs.map((r) => (
            <button key={r.id} type="button" role="option" aria-selected={r === run} className={r === run ? 'on' : ''} onClick={() => onSelect(r.id)}>
              <StatusIcon status={r.status} />
              <span>{r.title}</span>
            </button>
          ))}
        </div>
      )}
      <RunView key={run.id} run={run} />
    </div>
  );
}

function RunView({ run }: { run: SubagentRun }) {
  const running = run.status === 'running';
  const now = useTick(running);
  const [promptOpen, setPromptOpen] = useState(false);
  const blocks = useMemo(() => toBlocks(run.items), [run.items]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  useStickToBottom(scrollRef, colRef, `subagent:${run.id}`, true);
  const meta = [
    STATUS[run.status],
    secondsText((run.endedAt ?? now) - run.startedAt),
    ...(run.tools ? [`操作 ${run.tools} 回`] : []),
    ...(run.tokens ? [`${run.tokens.toLocaleString()} トークン`] : []),
  ].join('・');
  return (
    <>
      <div className="subagent-head">
        <div className="subagent-title">
          <StatusIcon status={run.status} />
          <span>{run.title}</span>
        </div>
        <div className="think-meta">{meta}</div>
      </div>
      <div className="subagent-scroll" ref={scrollRef}>
        <div className="subagent-col" ref={colRef}>
          {run.prompt && (
            <div className="subagent-prompt">
              <button type="button" onClick={() => setPromptOpen((o) => !o)} aria-expanded={promptOpen}>
                {promptOpen ? <ChevronDown className="s" /> : <ChevronRight className="s" />}
                任せた指示
              </button>
              {promptOpen && <div className="subagent-prompt-text">{run.prompt}</div>}
            </div>
          )}
          {blocks.map((b, i) =>
            Array.isArray(b) ? (
              <ToolGroup key={b[0]!.id} items={b} active={running && i === blocks.length - 1} />
            ) : b.kind === 'prompt' ? (
              <div key={b.id} className="subagent-prompt">
                <div className="think-meta">追加の指示</div>
                <div className="subagent-prompt-text">{b.text}</div>
              </div>
            ) : (
              <div key={b.id} className="asst">
                <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                  {b.text}
                </Markdown>
              </div>
            ),
          )}
          {running && run.thinking && (
            <div className="activity-line">
              <span className="spin" />
              <span>考え中</span>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
