// Job emails from any sender other than LinkedIn's alerts: job sites (Glassdoor, Naukri, Indeed,
// Internshala...), company newsletters, "we're hiring" posts, placement-cell mail. No layout is
// assumed: the email becomes plain text with its links numbered [L1], [L2]..., the AI lists the
// openings it holds (lib/mailTriage.js, extractJobs), and each one becomes a job row here.

import * as cheerio from 'cheerio';
import { cleanText, decodeEntities, hostOf, isHttpUrl, normalizeCity } from '../lib/normalize.js';
import { parseDeadline } from '../lib/deadline.js';
import { safeFetch } from '../lib/safeFetch.js';
import { parseSalary } from '../lib/salary.js';
import { DAY_MS } from '../lib/time.js';

export const SOURCE = 'job_email';
// Enough for a long digest (~40 openings) while keeping each call well inside the token budget.
export const MAX_EMAIL_CHARS = 9_000;
export const MAX_JOBS = 60;

// Links that never open a job: unsubscribe, settings, legal, app stores, social profiles.
const NOT_A_JOB_LINK = /unsubscribe|preferences|manage (settings|alerts|notifications)|privacy|terms|help ?cent|view (it )?(in|on) (your )?browser|app ?store|google play|^(facebook|twitter|x|instagram|youtube|linkedin)$/i;
const SKIP_HOSTS = ['facebook.com', 'twitter.com', 'x.com', 'instagram.com', 'youtube.com', 'apps.apple.com', 'play.google.com'];

// Footer lines: everything after these is unsubscribe text and addresses, not jobs.
const FOOTER = /^(this (message|email) was sent to|you (are )?receiv(ed|ing) this|to unsubscribe|unsubscribe\b|copyright|©)/i;

/**
 * Plain text of an email with its links numbered, for the AI.
 * @returns { text, links } where links[n - 1] is the URL behind [Ln]
 */
export function emailToText({ html, text }) {
  const links = [];
  const ids = new Map();
  const linkId = (url) => {
    if (!ids.has(url)) {
      links.push(url);
      ids.set(url, links.length);
    }
    return ids.get(url);
  };
  const usable = (url, label) => /^https?:\/\//i.test(url) && !NOT_A_JOB_LINK.test(label.trim()) && !SKIP_HOSTS.some((h) => hostOf(url) === h || hostOf(url).endsWith(`.${h}`));

  let lines;
  if (html) {
    const $ = cheerio.load(html);
    $('script, style, head, title').remove();
    // Hidden preview text repeats the subject.
    $('[style*="display:none"], [style*="display: none"]').remove();
    $('img').each((_, img) => {
      const alt = $(img).attr('alt');
      $(img).replaceWith(alt && alt.length > 1 ? ` ${alt} ` : ' ');
    });
    $('a[href]').each((_, a) => {
      const url = String($(a).attr('href')).trim();
      const label = $(a).text().replace(/\s+/g, ' ');
      if (!usable(url, label)) return;
      const n = linkId(url);
      // A link around a whole job card is marked at both ends, so it is clear which job it opens.
      if ($(a).find('table, div, p, td, tr, br, h1, h2, h3, h4, li').length) $(a).prepend(`\n[L${n}]\n`).append(`\n[/L${n}]\n`);
      else $(a).append(` [L${n}]`);
    });
    $('br').replaceWith('\n');
    $('p, div, td, th, tr, table, li, h1, h2, h3, h4, h5, h6').each((_, el) => {
      $(el).append('\n');
    });
    lines = decodeEntities($.root().text()).split('\n');
  } else {
    lines = String(text || '')
      .replace(/https?:\/\/[^\s<>"')\]]+/gi, (url) => (usable(url, '') ? `[L${linkId(url)}]` : ''))
      .split(/\r?\n/);
  }

  const out = [];
  for (const raw of lines) {
    const line = raw.replace(/[\u034f\s\u00a0\u200b-\u200d\ufeff]+/g, ' ').trim();
    if (!line || /^[·•|\-–—_=*\s]+$/.test(line)) continue;
    if (FOOTER.test(line) && out.length > 5) break;
    if (out[out.length - 1] !== line) out.push(line);
  }
  return { text: out.join('\n').slice(0, MAX_EMAIL_CHARS), links };
}

// Cheap check before spending AI tokens: an email that lists openings has a link and job words.
const JOB_WORDS = /\b(jobs?|hiring|vacanc(y|ies)|openings?|intern(ship)?s?|careers?|positions?|roles?|apply|recruit(ment|ing)?|walk-?in)\b/i;
export function mightListJobs({ subject, text }, links) {
  return links.length > 0 && JOB_WORDS.test(`${subject || ''}\n${text || ''}`);
}

export const JOB_EMAIL_PROMPT = `You read one email from a job seeker's inbox and list the job openings it contains.
Links in the email are written as [L1], [L2] and so on; a link wrapped around a whole job card is
written [L3] at its start and [/L3] at its end.

Reply with one JSON object and nothing else:
{
  "jobs": [
    {
      "title": string,              // the job title, as written
      "company": string | null,     // the employer (not the job site that sent the email), without ratings
      "location": string | null,    // city or area as written, e.g. "Bengaluru", "Remote", "India"
      "salary": string | null,      // pay or stipend exactly as written, e.g. "₹3M - ₹4M"
      "posted_days_ago": integer | null, // 0 for "just posted" or hours; "3d" = 3; null if not shown
      "apply_by": string | null,    // last date to apply, exactly as written, e.g. "30 Nov 2026"
      "link": string | null         // the [L..] link that opens this job, written like "L3"
    }
  ]
}
List every opening in a job alert, job recommendation, newsletter, hiring post or placement email.
Do not invent anything: copy titles and companies as written, and leave out "see more jobs",
"create alert", course, event and unsubscribe links.
Reply {"jobs": []} when the email lists no openings: updates on her own applications, OTPs,
receipts, ads for courses or paid plans, general newsletters.`;

export function jobEmailPrompt(mail, emailText) {
  return [`From: ${mail.from || 'unknown'}`, `Subject: ${mail.subject || '(no subject)'}`, '', emailText || '(empty)'].join('\n');
}

const str = (value, max) => {
  if (typeof value !== 'string') return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text && !/^(null|unknown|n\/a|none)$/i.test(text) ? text.slice(0, max) : null;
};

// Strict check of the AI answer. Returns { jobs } or null when the shape is wrong.
export function validateJobList(value) {
  if (!value || typeof value !== 'object' || !Array.isArray(value.jobs)) return null;
  const jobs = [];
  for (const j of value.jobs.slice(0, MAX_JOBS)) {
    if (!j || typeof j !== 'object') continue;
    const title = str(j.title, 300);
    if (!title || title.length < 2) continue;
    const days = Number.isInteger(j.posted_days_ago) && j.posted_days_ago >= 0 && j.posted_days_ago <= 90 ? j.posted_days_ago : null;
    const link = typeof j.link === 'string' ? j.link.trim().match(/^\[?L(\d{1,4})\]?$/i)?.[1] : null;
    jobs.push({
      title,
      company: str(j.company, 200),
      location: str(j.location, 200),
      salary: str(j.salary, 120),
      postedDaysAgo: days,
      applyBy: str(j.apply_by, 60),
      link: link ? Number(link) : null,
    });
  }
  return { jobs };
}

// "Glassdoor Jobs <noreply@glassdoor.com>" -> "Glassdoor"; falls back to the sender's domain.
export function publisherOf({ fromName, fromAddress }) {
  const name = String(fromName || '')
    .replace(/\b(job ?alerts?|jobs?|alerts?|careers?|team|no-?reply|notifications?|updates?|recruit(ment|ing)?)\b/gi, '')
    .replace(/[\s\-–|:,.]+$/g, '')
    .replace(/^[\s\-–|:,.]+/g, '')
    .trim();
  if (name.length >= 2) return name.slice(0, 80);
  const domain = String(fromAddress || '').split('@')[1] || '';
  const parts = domain.split('.').filter((p) => !['mail', 'email', 'e', 'em', 'info', 'news', 'alerts', 'jobs', 'co', 'com', 'in', 'org', 'net', 'io'].includes(p));
  const base = parts[parts.length - 1] || domain;
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Email';
}

// The AI's openings -> job rows for ingestJobs. Openings without a link to open are left out:
// the Jobs list needs somewhere to send her.
export function jobsFromEmail(found, { links, mail }) {
  const publisher = publisherOf(mail);
  const receivedAt = mail.receivedAt || new Date();
  const out = [];
  for (const j of found.jobs) {
    const url = j.link ? links[j.link - 1] : null;
    if (!url) continue;
    const salary = j.salary ? parseSalary(j.salary) || { text: j.salary, min: null, max: null, period: null } : null;
    out.push({
      source: SOURCE,
      title: cleanText(j.title, 300),
      company: cleanText(stripRating(j.company || ''), 200),
      locationText: cleanText(j.location || '', 200),
      city: normalizeCity(j.location || ''),
      description: '',
      applyUrl: url,
      publisher,
      postedAt: j.postedDaysAgo != null ? new Date(receivedAt.getTime() - j.postedDaysAgo * DAY_MS) : receivedAt,
      deadlineAt: j.applyBy ? parseDeadline(`Apply by ${j.applyBy}`, receivedAt) : null,
      salary,
    });
  }
  return out;
}

// Query parameters that only track the click (or carry her identity) and are dropped once a
// link has been followed to the job page.
const TRACKING_PARAM = /^(utm_\w*|mc_\w*|_hs\w*|trk\w*|tracking\w*|hsenc|hsmi|ref|refid|src|campaign|cid|eid|uid|userid|user_id|email|e|em|token|sig|signature|hash|fbclid|gclid|clickid|click_id|lid|sid)$/i;

export function stripTracking(url) {
  try {
    const u = new URL(url);
    for (const key of [...u.searchParams.keys()]) if (TRACKING_PARAM.test(key)) u.searchParams.delete(key);
    u.hash = '';
    return u.toString();
  } catch {
    return url;
  }
}

// Glassdoor alert links (/partner/jobListing.htm?jobListingId=...&jrtk=...&uido=...) carry her
// account and a click token that expires, and Glassdoor answers servers with a 403 "Security"
// page, so they can't be followed. The listing id is all a link needs: /job-listing/j?jl=<id> is
// Glassdoor's own share link and stays valid while the job is up. Indian site, since the jobs
// here are in India; a named listing page keeps its path (it spells out title and employer).
const GLASSDOOR_HOST = /(^|\.)glassdoor\.[a-z.]+$/i;
const GLASSDOOR_SITE = 'https://www.glassdoor.co.in';

/** Glassdoor's lasting link for a Glassdoor job URL, or null when it isn't one. */
export function glassdoorJobLink(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!GLASSDOOR_HOST.test(u.hostname)) return null;
  const id = (u.searchParams.get('jobListingId') || u.searchParams.get('jl') || '').match(/^\d{5,20}$/)?.[0];
  if (!id) return null;
  const named = /^\/job-listing\/[^/]+-JV_[^/]*\.htm$/i.test(u.pathname) ? u.pathname : '/job-listing/j';
  return `${GLASSDOOR_SITE}${named}?jl=${id}`;
}

/**
 * Email links usually go through a click tracker carrying her identity. Follows the redirects to
 * the job page itself and drops the tracking parameters, so the shared Jobs list holds a clean
 * link. Keeps the original link when it can't be followed.
 */
export async function resolveJobLink(url, { fetchImpl = safeFetch, timeoutMs = 8_000, maxHops = 6 } = {}) {
  const direct = glassdoorJobLink(url);
  if (direct) return direct;
  let current = url;
  try {
    for (let hop = 0; hop < maxHops; hop += 1) {
      const res = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126 Safari/537.36' },
      });
      res.body?.cancel?.().catch(() => {});
      const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!location) break;
      const next = new URL(location, current).toString();
      // A tracker that sends the link to a private address: keep the last public one.
      if (!isHttpUrl(next)) break;
      current = next;
    }
  } catch {
    // Timeout or network error: keep what was reached so far.
  }
  // A tracker that was never left still needs its own parameters to work.
  return glassdoorJobLink(current) || (current === url ? url : stripTracking(current));
}

const aligned = (a, b) => Boolean(a && b) && (a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`));

/**
 * Did Gmail confirm the sender is who the From line says (DMARC, or DKIM / SPF for the same
 * domain)? Anyone can write "From: Glassdoor <noreply@glassdoor.com>"; Gmail checks and records
 * the result in the Authentication-Results header it puts at the top. Only that first header,
 * from mx.google.com, is trusted: a forger can add their own lower down. Mail without one never
 * came in from outside (her own messages, imports), so it counts as hers.
 * @param headerLines mailparser's headerLines: [{ key, line }] in message order
 */
export function senderVerified(headerLines, fromAddress) {
  const first = (headerLines || []).find((h) => h.key === 'authentication-results');
  if (!first) return true;
  const text = String(first.line)
    .replace(/^authentication-results:\s*/i, '')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  if (!/^mx\.google\.com\s*;/.test(text)) return false;
  const domain = String(fromAddress || '').toLowerCase().split('@')[1] || '';
  if (/\bdmarc=pass\b/.test(text)) return true;
  for (const m of text.matchAll(/\bdkim=pass\b[^;]*?\bheader\.(?:i=[^@\s;]*@|d=)([a-z0-9.-]+)/g)) if (aligned(m[1], domain)) return true;
  for (const m of text.matchAll(/\bspf=pass\b[^;]*?\bsmtp\.mailfrom=(?:[^@\s;]*@)?([a-z0-9.-]+)/g)) if (aligned(m[1], domain)) return true;
  return false;
}

// ---- Names from the job link itself ----
// Glassdoor job links spell out the title and employer: /job-listing/senior-architect-wsp-JV_IC2940587_KO0,16_KE17,20.htm
// means title = slug[0..16] ("senior-architect"), employer = slug[17..20] ("wsp"). Reading a busy
// alert email, the AI can pair a title with the card next to it; the link can't be wrong.
const slugOf = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const fromSlug = (s, { acronym = false } = {}) => {
  const words = s.split('-').filter(Boolean);
  if (acronym && words.length === 1 && words[0].length <= 4) return words[0].toUpperCase();
  return words.map((w) => (/^(and|of|the|for|in|at)$/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ').replace(/^./, (c) => c.toUpperCase());
};

/** { title, company } read from a Glassdoor job-listing URL (lowercase slugs), or null. */
export function glassdoorListing(url) {
  let path;
  try {
    const u = new URL(url);
    if (!/(^|\.)glassdoor\.[a-z.]+$/i.test(u.hostname)) return null;
    path = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  const m = path.match(/\/job-listing\/(.+?)-JV_[^/]*?KO(\d+),(\d+)(?:_KE(\d+),(\d+))?[^/]*\.htm$/i);
  if (!m) return null;
  const slug = m[1];
  const title = slug.slice(Number(m[2]), Number(m[3])).replace(/^-+|-+$/g, '');
  const company = m[4] != null ? slug.slice(Number(m[4]), Number(m[5])).replace(/^-+|-+$/g, '') : '';
  return title ? { title, company: company || null } : null;
}

// Star ratings Glassdoor prints after the employer ("buildAhome 3.9 ★").
// A bare number stays ("Studio 7"): only "3.9" or a number with a star is a rating.
export const stripRating = (company) =>
  String(company || '')
    .replace(/\s+\d(?:\.\d)?\s*★\s*$|\s+\d\.\d\s*$|\s*★\s*$/, '')
    .trim();

/**
 * Checks a job's title and company against what its link says, and corrects them when they
 * disagree (keeping the email's capitalisation when they agree). Returns the job.
 */
export function namesFromLink(job) {
  job.company = stripRating(job.company);
  const listing = glassdoorListing(job.applyUrl);
  if (!listing) return job;
  if (slugOf(job.title) !== listing.title) job.title = fromSlug(listing.title);
  if (listing.company && slugOf(job.company) !== listing.company) job.company = fromSlug(listing.company, { acronym: true });
  return job;
}
