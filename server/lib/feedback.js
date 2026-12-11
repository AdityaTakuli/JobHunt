// Feedback and bug reports sent from inside the app (the Feedback button in the header). Saved
// for the Admin page and, when mail is set up, emailed to the owner. Deleted with the account.

import { config } from '../config.js';
import { query } from '../db/pool.js';
import { escapeHtml, mailConfigured, sendMail } from './mailer.js';

export const FEEDBACK_KINDS = { bug: 'Bug', idea: 'Idea', other: 'Other' };
export const MESSAGE_MAX = 4000;
// At most this many reports per person per hour, so a stuck button can't flood the inbox.
export const HOURLY_LIMIT = 10;

const oneLine = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max);

// What the form sent, checked: { kind, message, page, version } or { error }.
export function cleanFeedback(body = {}) {
  const kind = Object.hasOwn(FEEDBACK_KINDS, body.kind) ? body.kind : 'other';
  const message = String(body.message ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim();
  if (message.length < 3) return { error: 'Write a few words about what happened or what you would like.' };
  if (message.length > MESSAGE_MAX) return { error: `That's a long one. Keep it under ${MESSAGE_MAX.toLocaleString('en-IN')} characters.` };
  // The app page it was sent from ("jobs", "tracker"...), never a full address.
  const page = /^[a-z][a-z-]{0,30}$/.test(body.page) ? body.page : null;
  return { kind, message, page };
}

export async function saveFeedback(user, input, userAgent) {
  const [recent] = await query('SELECT COUNT(*) AS n FROM feedback WHERE user_id = ? AND created_at >= ?', [user.id, new Date(Date.now() - 3_600_000)]);
  if (Number(recent.n) >= HOURLY_LIMIT) {
    throw Object.assign(new Error('Thanks, that is plenty for now. Try again in an hour.'), { status: 429 });
  }
  const row = { user_id: user.id, kind: input.kind, message: input.message, page: input.page, user_agent: oneLine(userAgent, 255) || null, status: 'new', created_at: new Date() };
  const res = await query('INSERT INTO feedback SET ?', [row]);
  notifyOwner({ ...row, id: res.insertId }, user).catch((err) => console.error('[feedback] email failed:', err.message));
  return res.insertId;
}

// One email per report to the owner (or the first admin), with Reply going to the person.
async function notifyOwner(row, user) {
  const to = config.auth.ownerEmail || config.auth.adminEmails[0];
  if (!to || !mailConfigured()) return;
  const who = user.name ? `${user.name}${user.email ? ` <${user.email}>` : ''}` : user.email || `Account ${user.id}`;
  const label = FEEDBACK_KINDS[row.kind];
  const preview = oneLine(row.message, 60);
  await sendMail({
    to,
    replyTo: user.email || undefined,
    subject: `ArchJobs ${label.toLowerCase()}: ${preview}`,
    text: `${label} from ${who}\nPage: ${row.page || 'unknown'}\nBrowser: ${row.user_agent || 'unknown'}\n\n${row.message}\n\nSee all feedback on the Admin page.`,
    html: `<p><strong>${escapeHtml(label)}</strong> from ${escapeHtml(who)}<br>Page: ${escapeHtml(row.page || 'unknown')}<br>
      <small>${escapeHtml(row.user_agent || '')}</small></p><p style="white-space:pre-wrap">${escapeHtml(row.message)}</p>
      <p><small>See all feedback on the Admin page.</small></p>`,
  });
}

export async function listFeedback() {
  const rows = await query(
    `SELECT f.id, f.kind, f.message, f.page, f.user_agent, f.status, f.created_at, u.id AS user_id, u.name, u.email
       FROM feedback f LEFT JOIN users u ON u.id = f.user_id ORDER BY f.id DESC LIMIT 500`,
  );
  return rows.map((f) => ({
    id: f.id,
    kind: f.kind,
    message: f.message,
    page: f.page,
    userAgent: f.user_agent,
    status: f.status,
    createdAt: f.created_at,
    user: { id: f.user_id, name: f.name, email: f.email },
  }));
}

export async function setFeedbackStatus(id, status) {
  if (!['new', 'done'].includes(status)) throw Object.assign(new Error('Status is new or done.'), { status: 400 });
  const res = await query('UPDATE feedback SET status = ? WHERE id = ?', [status, id]);
  return res.affectedRows > 0;
}
