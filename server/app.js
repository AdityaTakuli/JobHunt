import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { googleCallback, googleStart, login, logout, me, requireAdmin, requireAuth, requireCronKey } from './auth.js';
import { config, ROOT_DIR } from './config.js';
import { zipDirectory } from './lib/zip.js';
import { accountRouter } from './routes/account.js';
import { adminRouter, postEvents, postFeedback } from './routes/admin.js';
import { analysisRouter } from './routes/analysis.js';
import { billingRouter, razorpayWebhook } from './routes/billing.js';
import { profileRouter } from './routes/profile.js';
import { tailorRouter } from './routes/tailor.js';
import { documentsRouter } from './routes/documents.js';
import { applicationsRouter } from './routes/applications.js';
import { companiesRouter } from './routes/companies.js';
import { firmsRouter } from './routes/firms.js';
import { jobsRouter } from './routes/jobs.js';
import { searchRouter } from './routes/search.js';
import { settingsRouter } from './routes/settings.js';
import { runTask, TASKS } from './tasks/index.js';

const WEB_DIST = path.join(ROOT_DIR, 'web', 'dist');
// Plain pages in web/public, open to anyone: /privacy, /terms, /refunds, /contact.
const POLICY_PAGES = ['privacy', 'terms', 'refunds', 'contact'];

// Content-Security-Policy: the page runs only its own scripts (plus the small inline theme script
// in index.html, allowed by its hash), talks only to this server, and can't be framed. A job
// title or email text that somehow carried a script would not run. Razorpay Checkout is the one
// outside script, for payments.
function contentSecurityPolicy() {
  const hashes = [];
  try {
    const html = fs.readFileSync(path.join(WEB_DIST, 'index.html'), 'utf8');
    for (const [, body] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
      hashes.push(`'sha256-${crypto.createHash('sha256').update(body).digest('base64')}'`);
    }
  } catch {
    // No build yet (development with Vite): the API alone needs no scripts.
  }
  return [
    "default-src 'self'",
    // Razorpay Checkout (Settings > Plan) loads its script and opens its payment window in a frame.
    `script-src 'self' ${hashes.join(' ')} https://checkout.razorpay.com`.replace(/\s+/g, ' '),
    // React and the animation library set style attributes.
    "style-src 'self' 'unsafe-inline'",
    // Company icons and Google profile pictures come from other sites.
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self' https://*.razorpay.com",
    'frame-src https://api.razorpay.com https://checkout.razorpay.com',
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Hostinger (and most hosts) terminate HTTPS at a proxy.
  app.set('trust proxy', 1);

  const csp = contentSecurityPolicy();
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', csp);
    // Bank and UPI pages that Razorpay opens in a popup need to report back to this window.
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(self "https://api.razorpay.com" "https://checkout.razorpay.com")');
    // Browsers that have seen the site once use HTTPS only (production is HTTPS behind a proxy).
    if (config.isProduction) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Razorpay signs the raw body, so its webhook is read before the JSON parser (and before sign-in).
  app.post('/api/billing/webhook', express.raw({ type: 'application/json', limit: '100kb' }), razorpayWebhook);
  app.use(express.json({ limit: '1mb' }));
  // API answers (job data, the extension zip) are never search results.
  app.use('/api', (req, res, next) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    next();
  });

  app.get('/api/health', (req, res) => res.json({ ok: true }));
  app.post('/api/login', login);
  app.post('/api/logout', logout);
  app.get('/api/me', me);
  app.get('/api/auth/google/start', googleStart);
  app.get('/api/auth/google/callback', googleCallback);

  // Called by Hostinger cron with ?key=CRON_SECRET. GET so a plain `curl URL` works.
  app.all('/api/cron/:task', requireCronKey, async (req, res) => {
    if (!Object.hasOwn(TASKS, req.params.task)) return res.status(404).json({ error: 'Unknown task.' });
    res.json(await runTask(req.params.task, { force: req.query.force === '1' }));
  });

  app.use('/api', requireAuth);
  app.use('/api/jobs', analysisRouter);
  app.use('/api/jobs', jobsRouter);
  app.use('/api/search', searchRouter);
  app.use('/api/applications', applicationsRouter);
  app.use('/api/firms', firmsRouter);
  app.use('/api/companies', companiesRouter);
  app.use('/api/profile', profileRouter);
  app.use('/api/tailor', tailorRouter);
  app.use('/api/documents', documentsRouter);
  app.use('/api/billing', billingRouter);
  // Usage statistics: everyone reports what they press; only admins read them.
  app.post('/api/events', postEvents);
  // Feedback and bug reports from the header's Feedback button.
  app.post('/api/feedback', postFeedback);
  app.use('/api/admin', requireAdmin, adminRouter);
  // ARCH in Chrome, zipped from extension/ (unzip, then chrome://extensions → Load unpacked).
  app.get('/api/extension.zip', async (req, res, next) => {
    try {
      const zip = await zipDirectory(path.join(ROOT_DIR, 'extension'), 'arch-in-chrome');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="arch-in-chrome.zip"');
      res.setHeader('Cache-Control', 'private, no-store');
      res.send(zip);
    } catch (err) {
      next(err);
    }
  });
  app.use('/api', accountRouter);
  app.use('/api', settingsRouter);
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // React app (built by `npm run build`).
  if (fs.existsSync(WEB_DIST)) {
    // Browsers ask for /favicon.ico on anything without an icon link (a CV PDF, robots.txt, an error
    // page): the app icon, rather than a 404 in every such tab's console.
    app.get('/favicon.ico', (req, res) => {
      res.setHeader('Cache-Control', 'public, max-age=604800');
      res.type('png').sendFile(path.join(WEB_DIST, 'icon-192.png'));
    });
    // One address per page for search engines: the .html copies redirect to the clean URLs.
    app.get('/index.html', (req, res) => res.redirect(301, '/'));
    for (const page of POLICY_PAGES) app.get(`/${page}.html`, (req, res) => res.redirect(301, `/${page}`));
    // Built files carry a content hash in their name, so they never change: cache them for a year.
    // Everything else (icons, robots.txt) for an hour; index.html is never cached (below).
    app.use(
      express.static(WEB_DIST, {
        index: false,
        maxAge: '1h',
        setHeaders: (res, filePath) => {
          if (/[\\/]assets[\\/]/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        },
      }),
    );
    // A built file that isn't here is from an older deploy: a plain 404 (not the app's HTML), so
    // the old tab's loader fails cleanly and reloads to the new build (web/src/staleBuild.js).
    app.get('/assets/{*splat}', (req, res) => res.status(404).type('text').send('Not found.'));
    // Public, for Google's consent screen, Razorpay's website check and anyone not signed in.
    for (const page of POLICY_PAGES) app.get(`/${page}`, (req, res) => res.sendFile(path.join(WEB_DIST, `${page}.html`)));
    // The app routes with #hashes, so `/` is its only real page. Any other path still shows the app
    // (an old link keeps working) but answers 404 so search engines don't index endless copies.
    app.get('/{*splat}', (req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      if (req.path !== '/') {
        res.status(404);
        res.setHeader('X-Robots-Tag', 'noindex');
      }
      res.sendFile(path.join(WEB_DIST, 'index.html'));
    });
  } else {
    app.get('/', (req, res) => res.type('text').send('API running. Build the web app with `npm run build`, or use `npm run dev`.'));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    // Body parser errors: say what is wrong in plain words, not the parser's own message.
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'The request body is not valid JSON.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large.' });
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 && config.isProduction ? 'Something went wrong.' : err.message });
  });

  return app;
}
