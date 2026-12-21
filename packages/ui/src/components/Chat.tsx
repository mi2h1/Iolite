import { type KeyboardEvent, type ReactNode, useEffect, useRef } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { ChatItem, ChatState } from '../chat-state.ts';
import { toolDetail, toolHeadline, toolLabel } from '../format.ts';

/** リンクは新しいウィンドウ扱いにする（Electron 側で既定のブラウザに回す） */
const markdownComponents = {
  a: (props: { href?: string; children?: ReactNode }) => (
    <a href={props.href} target="_blank" rel="noreferrer">
      {props.children}
    </a>
  ),
};

function Message({ text, streaming }: { text: string; streaming: boolean }) {
  return (
    <div className={`assistant-message${streaming ? ' streaming' : ''}`}>
      <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {text}
      </Markdown>
    </div>
  );
}

function ToolCard({ item }: { item: Extract<ChatItem, { kind: 'tool' }> }) {
  const headline = toolHeadline(item.name, item.input);
  const state = item.result === undefined ? '' : item.isError ? ' error' : ' done';
  return (
    <details className={`card tool-card${state}`}>
      <summary>
        <span className="tool-name">{toolLabel(item.name)}</span>
        <span className="tool-headline">{headline}</span>
      </summary>
      <pre className="card-pre">{toolDetail(item.input)}</pre>
      {item.result !== undefined && (
        <>
          <div className="card-label">{item.isError ? '結果（エラー）' : '結果'}</div>
          <pre className="card-pre">{item.result || '（なし）'}</pre>
        </>
      )}
    </details>
  );
}

function PermissionCard({
  item,
  onAnswer,
}: {
  item: Extract<ChatItem, { kind: 'permission' }>;
  onAnswer(behavior: 'allow' | 'deny'): void;
}) {
  return (
    <div className={`card permission-card${item.resolved ? ` resolved ${item.resolved}` : ''}`} role="group" aria-label="許可の確認">
      <div className="permission-title">
        <strong>{toolLabel(item.toolName)}</strong> を実行してよいですか？
      </div>
      {item.description && <div className="permission-description">{item.description}</div>}
      <pre className="card-pre">{toolDetail(item.input)}</pre>
      {item.resolved ? (
        <div className="permission-result">{item.resolved === 'allow' ? '許可しました' : '拒否しました'}</div>
      ) : (
        <div className="permission-actions">
          <button type="button" className="primary" onClick={() => onAnswer('allow')}>
            許可
          </button>
          <button type="button" onClick={() => onAnswer('deny')}>
            拒否
          </button>
        </div>
      )}
    </div>
  );
}

export interface ChatProps {
  chat: ChatState;
  /** 入力中の文（スレッドごとに App が持つ。ターミナルの選択を貼れるように） */
  draft: string;
  onDraftChange(text: string): void;
  /** 送信できない（ほかの端末で使用中など） */
  readOnly?: boolean;
  onSend(text: string): void;
  onInterrupt(): void;
  onPermission(requestId: string, behavior: 'allow' | 'deny'): void;
}

export function Chat({ chat, draft, onDraftChange: setDraft, readOnly = false, onSend, onInterrupt, onPermission }: ChatProps) {
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastItem = chat.items.at(-1);

  // 新しい項目や流れてくる文字に合わせて下まで送る
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [chat.items.length, lastItem, chat.thinking]);

  const submit = () => {
    const text = draft.trim();
    if (!text || chat.busy || readOnly) return;
    onSend(text);
    setDraft('');
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // 日本語の変換中の Enter では送らない
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <section className="chat" aria-label="チャット">
      <div className="messages">
        {chat.items.length === 0 && !chat.busy && (
          <div className="empty-chat muted">相談や作業の内容を書いて始めてください。</div>
        )}
        {chat.items.map((item) => {
          switch (item.kind) {
            case 'user':
              return (
                <div key={item.id} className="user-message">
                  {item.text}
                </div>
              );
            case 'assistant':
              return <Message key={item.id} text={item.text} streaming={item.streaming} />;
            case 'tool':
              return <ToolCard key={item.id} item={item} />;
            case 'permission':
              return <PermissionCard key={item.id} item={item} onAnswer={(b) => onPermission(item.id, b)} />;
            case 'notice':
              return (
                <div key={item.id} className={`notice ${item.tone}`}>
                  {item.text}
                </div>
              );
          }
        })}
        {chat.busy && chat.thinking && <div className="thinking muted">考え中…</div>}
        <div ref={bottomRef} />
      </div>

      <div className="composer">
        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={readOnly ? 'ほかの端末で使用中のため、送信できません' : 'メッセージを入力（Enter で送信、Shift+Enter で改行）'}
          disabled={readOnly}
          rows={3}
          aria-label="メッセージ"
        />
        {chat.busy ? (
          <button type="button" onClick={onInterrupt} title="返答を止める">
            停止
          </button>
        ) : (
          <button type="button" className="primary" onClick={submit} disabled={!draft.trim() || readOnly}>
            送信
          </button>
        )}
      </div>
    </section>
  );
}
