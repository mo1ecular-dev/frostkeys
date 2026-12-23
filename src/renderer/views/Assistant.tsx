import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage, ClaudeActivity, ClaudeChange, ConnectInfo } from '../../shared/types';
import { takeBack } from '../lib/changes';
import { run, useApp } from '../lib/state';
import { toast } from '../lib/toast';
import { Dialog, IconButton, Pill } from '../ui/controls';
import { Icon } from '../ui/Icon';

const IDEAS = ['Make a macro that clicks every 100 ms until I stop it', 'Press E, wait 2 seconds, and repeat 50 times', 'Hold W and jump every 3 seconds'];

export function AssistantView({ onOpenMacro }: { onOpenMacro: (id: string) => void }) {
  const messages = useApp((s) => s.assistant.messages);
  const claudeCode = useApp((s) => s.assistant.claudeCode);
  const mcp = useApp((s) => s.mcp);
  const activity = useApp((s) => s.activity);
  const changes = useApp((s) => s.changes);
  const asks = useApp((s) => s.settings.claudeRuns === 'ask');
  const end = useRef<HTMLDivElement>(null);
  const last = messages.at(-1);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages.length, last?.text, last?.actions.length]);
  const send = (text: string) => void run(window.frostkey.sendChat(text));

  return (
    <div className="split assistant">
      <aside className="connect scroll">
        <h2>Claude</h2>
        <p className={`status ${mcp.status === 'on' ? 'is-on' : ''}`}>
          {mcp.status === 'on' ? (mcp.clients[0] ? `Connected to ${clientName(mcp.clients[0].name)}` : 'Ready to connect')
            : mcp.status === 'starting' ? 'Starting' : mcp.status === 'error' ? mcp.error : 'Connection is off'}
        </p>
        {mcp.status === 'on' && mcp.error && <p className="hint">{mcp.error}</p>}
        {mcp.status === 'off'
          ? <Pill className="is-primary" onClick={() => void run(window.frostkey.updateSettings({ mcpOn: true }))}>Turn on</Pill>
          : <Connections />}
        {changes.length > 0 && <Changes items={changes} />}
        {activity.length > 0 && <History items={activity} />}
      </aside>
      <section className="chat">
        {messages.length > 0 && (
          <header className="chat-head"><h2>Chat</h2><button type="button" className="link-button" onClick={() => void run(window.frostkey.clearChat())}>Clear</button></header>
        )}
        <div className="chat-scroll scroll">
          {!messages.length && (
            <div className="chat-start">
              <h1>What should I automate?</h1>
              {claudeCode === 'missing' ? (
                <p>Chatting here uses Claude Code, which isn't on this computer yet. Install it and sign in, or connect the Claude app on the left and ask there.</p>
              ) : (
                <p>Claude can make, change and run your macros. {asks ? 'It asks before it runs anything.' : 'It can run them without asking, which you can change in Settings.'}</p>
              )}
              {claudeCode === 'missing'
                ? <Pill icon="link" onClick={() => void run(window.frostkey.openExternal('https://claude.com/claude-code'))}>Get Claude Code</Pill>
                : <div className="ideas">{IDEAS.map((i) => <button key={i} type="button" className="row card" onClick={() => send(i)}><span className="row-text">{i}</span><Icon name="arrow" size={20} /></button>)}</div>}
            </div>
          )}
          {messages.map((m) => <Message key={m.id} message={m} onOpenMacro={onOpenMacro} />)}
          <div ref={end} />
        </div>
      </section>
    </div>
  );
}

const clientName = (raw: string) => (/code/i.test(raw) ? 'Claude Code' : /claude/i.test(raw) ? 'the Claude app' : raw);

function Connections() {
  const [busy, setBusy] = useState<'desktop' | 'code' | null>(null);
  const [info, setInfo] = useState<ConnectInfo | null>(null);
  const go = async (which: 'desktop' | 'code') => {
    setBusy(which);
    const result = await (which === 'desktop' ? window.frostkey.connectClaudeDesktop() : window.frostkey.connectClaudeCode());
    setBusy(null);
    if (!result.ok) return void run(Promise.resolve(result));
    toast(which === 'desktop' ? 'Claude is opening. Choose Install there to finish.' : 'Added to Claude Code. Start a new session to use it.');
  };
  return (
    <div className="stack">
      <Pill icon="spark" disabled={busy !== null} onClick={() => void go('desktop')}>{busy === 'desktop' ? 'Opening…' : 'Connect Claude app'}</Pill>
      <Pill icon="text" disabled={busy !== null} onClick={() => void go('code')}>{busy === 'code' ? 'Connecting…' : 'Connect Claude Code'}</Pill>
      <button type="button" className="link-button" onClick={() => void run(window.frostkey.getConnectInfo()).then((i) => i && setInfo(i))}>Connect by hand</button>
      {info && (
        <Dialog title="Connect by hand" onClose={() => setInfo(null)}>
          <div className="stack">
            <CopyBox label="Claude Code, in a terminal" text={info.claudeCodeCommand} />
            <CopyBox label="Any other MCP app" text={info.configJson} />
            <p className="hint">These contain a private key to your Frostkey. Don't share them.</p>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function CopyBox({ label, text }: { label: string; text: string }) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <div className="copybox card">
        <pre className="scroll">{text}</pre>
        <IconButton icon="copy" size={18} label="Copy" onClick={() => void navigator.clipboard.writeText(text).then(() => toast('Copied.'))} />
      </div>
    </div>
  );
}

/** What Claude did to macros that were already there. */
function Changes({ items }: { items: ClaudeChange[] }) {
  return (
    <div className="history">
      <h3>Changed by Claude <button type="button" className="link-button" title="Forget the earlier versions" onClick={() => void run(window.frostkey.clearChanges())}>Clear</button></h3>
      <ul>{items.map((c) => (
        <li key={c.id}>
          <span>{c.kind === 'deleted' ? 'Deleted' : c.kind === 'undone' ? 'Took back' : 'Changed'} "{c.name}"</span>
          <button type="button" className="link-button" onClick={() => void takeBack(c)}>{c.kind === 'undone' ? 'Redo' : 'Undo'}</button>
        </li>
      ))}</ul>
    </div>
  );
}

function History({ items }: { items: ClaudeActivity[] }) {
  return (
    <div className="history">
      <h3>Recent</h3>
      <ul>{items.slice(0, 20).map((a) => <li key={a.id} className={a.ok ? '' : 'is-bad'}><span>{a.text}</span><time>{new Date(a.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}</time></li>)}</ul>
    </div>
  );
}

function Message({ message: m, onOpenMacro }: { message: ChatMessage; onOpenMacro: (id: string) => void }) {
  const macros = useApp((s) => s.macros);
  // Macro names Claude mentions become links to the editor.
  const mentioned = m.role === 'assistant' && !m.streaming ? macros.filter((x) => x.name.length > 2 && m.text.includes(x.name)).slice(0, 3) : [];
  return (
    <div className={`message is-${m.role}`}>
      {m.actions.length > 0 && <ul className="actions">{m.actions.map((a, i) => <li key={i}><Icon name="check" size={15} />{a}</li>)}</ul>}
      {m.text ? <div className="bubble">{m.role === 'user' ? m.text : <RichText text={m.text} />}</div> : m.streaming && <div className="bubble thinking"><i /><i /><i /></div>}
      {mentioned.map((x) => <Pill key={x.id} icon="settings" onClick={() => onOpenMacro(x.id)}>Open {x.name}</Pill>)}
    </div>
  );
}

/** Paragraphs, lists, bold and code. Everything else stays as plain text, and nothing is treated as HTML. */
function RichText({ text }: { text: string }) {
  const blocks = text.replace(/\r/g, '').split(/\n{2,}|\n(?=\s*(?:[-*]|\d+\.)\s)/).filter((b) => b.trim());
  return blocks.map((block, i) => {
    const item = /^\s*(?:[-*]|\d+\.)\s+([\s\S]*)$/.exec(block);
    return item ? <p key={i} className="bullet">{inline(item[1]!)}</p> : <p key={i}>{inline(block.replace(/^#+\s*/, ''))}</p>;
  });
}
function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b>
      : part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code> : part);
}
