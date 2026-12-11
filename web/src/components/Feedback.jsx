import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import { IconMessage } from '../icons.jsx';
import { Dialog } from './Dialog.jsx';
import { useToast } from './Toast.jsx';

const KINDS = [
  { id: 'bug', label: 'Bug' },
  { id: 'idea', label: 'Idea' },
  { id: 'other', label: 'Other' },
];
const MAX = 4000;
const PLACEHOLDER = {
  bug: 'What were you doing, and what went wrong? For example: "I pressed Tailor my CV on a BIM job and it kept loading."',
  idea: 'What would make ArchJobs more useful for you?',
  other: 'Anything you want to tell us.',
};

// Opens the feedback form from anywhere, e.g. the crash screen: openFeedback({ kind: 'bug', message }).
export function openFeedback(detail = {}) {
  window.dispatchEvent(new CustomEvent('aj:feedback', { detail }));
}

const currentPage = () => window.location.hash.replace(/^#\/?/, '').split('?')[0] || 'jobs';

// The Feedback button in the header and its form. Sends what they wrote, the kind, and the page
// they were on; the server adds the browser. Goes to the Admin page and the owner's inbox.
export default function FeedbackButton() {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState('bug');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const page = useRef('jobs');
  const box = useRef(null);

  const show = (detail = {}) => {
    page.current = currentPage();
    if (detail.kind) setKind(detail.kind);
    if (detail.message) setMessage(detail.message);
    setError('');
    setOpen(true);
  };

  useEffect(() => {
    const onAsk = (e) => show(e.detail || {});
    window.addEventListener('aj:feedback', onAsk);
    return () => window.removeEventListener('aj:feedback', onAsk);
  }, []);

  useEffect(() => {
    if (open) setTimeout(() => box.current?.focus(), 30);
  }, [open]);

  const close = () => {
    setOpen(false);
    setSending(false);
  };

  const send = async () => {
    if (sending) return;
    if (message.trim().length < 3) return setError('Write a few words first.');
    setSending(true);
    setError('');
    try {
      await api('/feedback', { method: 'POST', body: { kind, message, page: page.current } });
      setMessage('');
      setKind('bug');
      close();
      toast({ message: kind === 'bug' ? 'Thanks! The bug report was sent.' : 'Thanks! Your feedback was sent.' });
    } catch (err) {
      setError(err.message);
      setSending(false);
    }
  };

  return (
    <>
      <button type="button" className="icon-btn feedback-btn" onClick={() => show()} aria-label="Send feedback or report a bug" title="Feedback">
        <IconMessage />
        <span className="feedback-btn-label">Feedback</span>
      </button>
      <Dialog
        open={open}
        title="Send feedback"
        onClose={close}
        onSubmit={send}
        error={error}
        actions={
          <>
            <button type="button" className="btn" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={sending}>
              {sending ? 'Sending…' : 'Send'}
            </button>
          </>
        }
      >
        <div className="feedback-form">
          <div className="segmented feedback-kinds" role="group" aria-label="What is it about?">
            {KINDS.map((k) => (
              <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>
                {k.label}
              </button>
            ))}
          </div>
          <label className="field">
            <span className="visually-hidden">Your message</span>
            <textarea
              ref={box}
              className="input feedback-text"
              rows={6}
              maxLength={MAX}
              value={message}
              placeholder={PLACEHOLDER[kind]}
              onChange={(e) => setMessage(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  send();
                }
              }}
            />
          </label>
          <p className="small feedback-note">
            Sent with the page you're on and your browser, so problems are easier to find. We reply by email when we can.
            {message.length > MAX - 400 && <span className="feedback-count"> {MAX - message.length} characters left.</span>}
          </p>
        </div>
      </Dialog>
    </>
  );
}
