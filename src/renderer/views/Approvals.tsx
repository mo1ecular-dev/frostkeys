import type { ApprovalRequest } from '../../shared/types';
import { run, useApp } from '../lib/state';
import { Pill, useModal } from '../ui/controls';
import { AgreeButton, Outline } from './Review';

/** Claude asks here before it moves the mouse, types or opens something. */
export function Approvals() {
  const request = useApp((s) => s.approvals[0]);
  return request ? <Ask key={request.id} request={request} /> : null;
}

const ago = (at: number) => {
  const minutes = Math.round((Date.now() - at) / 60_000);
  return minutes < 1 ? 'just now' : minutes === 1 ? 'a minute ago' : minutes < 60 ? `${minutes} minutes ago` : `at ${new Date(at).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`;
};

function Ask({ request }: { request: ApprovalRequest }) {
  // Modal, so nothing behind it can take focus. It starts on "No", so a stray Enter cannot approve.
  const dialog = useModal((d) => d.querySelector<HTMLElement>('.ask-actions button'));
  const answer = (allow: boolean) => void run(window.frostkey.answerApproval(request.id, allow));
  const plays = request.kind === 'run';
  return (
    <dialog ref={dialog} className="dialog ask popover" role="alertdialog" aria-labelledby="ask-title ask-name" aria-describedby="ask-detail" onCancel={(e) => { e.preventDefault(); answer(false); }}>
      <p className="ask-lead" id="ask-title">{plays ? 'Claude wants to run a macro' : 'Claude wants to open an app'}</p>
      <h2 id="ask-name">{request.name}</h2>
      <p id="ask-detail">{request.detail}{request.changedAt !== null && ` Claude changed this macro ${ago(request.changedAt)}.`}</p>
      {request.steps.length > 0 && <Outline lines={request.steps} />}
      <div className="ask-actions">
        <Pill onClick={() => answer(false)}>No</Pill>
        <AgreeButton onClick={() => answer(true)}>{plays ? 'Run it' : 'Open it'}</AgreeButton>
      </div>
      <button type="button" className="link-button" onClick={() => { answer(false); void run(window.frostkey.updateSettings({ mcpOn: false })); }}>Say no and disconnect Claude</button>
    </dialog>
  );
}
