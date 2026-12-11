-- ArchJobs schema. Safe to re-run: every statement is idempotent.
-- Works on MySQL 8 and MariaDB 10.6+ (Hostinger). All DATETIMEs are UTC.

CREATE TABLE IF NOT EXISTS jobs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  dedupe_key CHAR(40) NOT NULL,             -- sha1 of normalized company|title|city
  title VARCHAR(300) NOT NULL,
  company VARCHAR(200) NOT NULL DEFAULT '',
  city VARCHAR(120) NOT NULL DEFAULT '',
  location_text VARCHAR(200) NULL,
  description MEDIUMTEXT NULL,
  apply_url VARCHAR(1000) NOT NULL,
  apply_url_rank TINYINT NOT NULL DEFAULT 1, -- 5 company site, 4 LinkedIn, 3 job board, 2 other site, 1 reposting site
  apply_options JSON NULL,                   -- every apply link seen [{url, publisher, kind, rank}], best first
  apply_kind VARCHAR(12) NULL,               -- kind of apply_url: company / linkedin / board / site / aggregator
  link_status VARCHAR(12) NOT NULL DEFAULT 'unknown', -- ok / broken / unknown
  sources JSON NULL,                         -- [{source, publisher, url}]
  posted_at DATETIME NULL,
  salary_text VARCHAR(200) NULL,
  salary_min INT UNSIGNED NULL,
  salary_max INT UNSIGNED NULL,
  salary_period VARCHAR(12) NULL,            -- month / year / week / day / hour
  salary_is_estimate TINYINT(1) NOT NULL DEFAULT 0,
  is_relevant TINYINT(1) NOT NULL DEFAULT 1,
  role_type VARCHAR(12) NULL,                -- internship / fresher / experienced
  is_bim TINYINT(1) NOT NULL DEFAULT 0,
  software JSON NULL,
  match_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  exp_min TINYINT UNSIGNED NULL,             -- years of experience asked for (NULL = not stated)
  exp_max TINYINT UNSIGNED NULL,             -- upper end of a range ("0-1 years"), NULL = open-ended
  exp_parsed TINYINT(1) NOT NULL DEFAULT 0,  -- 1 once exp_* were worked out (see migrate.js backfill)
  classifier VARCHAR(8) NULL,                -- freellm / groq / gemini / mail_ai / rules / manual
  classify_reason VARCHAR(300) NULL,
  classify_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  classified_at DATETIME NULL,
  is_hidden TINYINT(1) NOT NULL DEFAULT 0,
  hidden_at DATETIME NULL,
  hide_reason VARCHAR(200) NULL,
  is_archived TINYINT(1) NOT NULL DEFAULT 0,
  deadline_at DATETIME NULL,                 -- "apply by" date found in the posting
  closed_at DATETIME NULL,                   -- set when the posting closed: gone from every list
  closed_reason VARCHAR(12) NULL,            -- deadline / removed
  link_checked_at DATETIME NULL,             -- last time the apply link was checked
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  UNIQUE KEY uq_jobs_dedupe (dedupe_key),
  KEY idx_jobs_feed (is_archived, is_hidden, is_relevant, created_at),
  KEY idx_jobs_classifier (classifier, classify_attempts)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS applications (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL DEFAULT 1,
  job_id INT UNSIGNED NULL,                  -- NULL for roles found outside the feed
  title VARCHAR(300) NULL,                   -- used when job_id is NULL
  company VARCHAR(200) NULL,
  apply_url VARCHAR(1000) NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'saved', -- saved / applied / interview / offer / rejected
  applied_at DATETIME NULL,
  follow_up_at DATETIME NULL,
  contact_name VARCHAR(150) NULL,
  contact_email VARCHAR(200) NULL,
  notes TEXT NULL,
  source VARCHAR(12) NULL,                   -- gmail = created from her email, NULL = added by her
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  UNIQUE KEY uq_app_user_job (user_id, job_id),
  KEY idx_app_job (job_id),
  KEY idx_app_status (status),
  CONSTRAINT fk_app_job FOREIGN KEY (job_id) REFERENCES jobs (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS firms (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL DEFAULT 1,
  name VARCHAR(200) NOT NULL,
  city VARCHAR(120) NULL,
  type VARCHAR(40) NULL,                     -- design studio / BIM consultancy / developer / other
  website VARCHAR(500) NULL,
  contact_email VARCHAR(200) NULL,
  last_emailed_at DATETIME NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'not contacted', -- not contacted / emailed / replied / no reply
  notes TEXT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  KEY idx_firms_status (status),
  KEY idx_firms_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS fetch_log (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  source VARCHAR(30) NOT NULL,               -- jsearch / adzuna / linkedin_email / groq / digest
  run_at DATETIME NOT NULL,
  jobs_found INT UNSIGNED NOT NULL DEFAULT 0,
  jobs_new INT UNSIGNED NOT NULL DEFAULT 0,
  requests_used INT UNSIGNED NOT NULL DEFAULT 0,
  error TEXT NULL,
  KEY idx_fetch_source_run (source, run_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Small key/value store for the Settings screen and scheduler bookkeeping.
CREATE TABLE IF NOT EXISTS settings (
  k VARCHAR(64) NOT NULL PRIMARY KEY,
  v TEXT NOT NULL,                           -- JSON-encoded value
  updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Searches typed on the Jobs page. Repeating one within a few hours reuses these results instead
-- of spending another SerpApi search.
CREATE TABLE IF NOT EXISTS searches (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL DEFAULT 1,
  query VARCHAR(120) NOT NULL,
  location VARCHAR(80) NOT NULL DEFAULT '',
  searched_at DATETIME NOT NULL,
  job_ids JSON NULL,
  found INT UNSIGNED NOT NULL DEFAULT 0,
  cached TINYINT(1) NOT NULL DEFAULT 0,      -- 1 = answered from saved results (no SerpApi search spent)
  hidden TINYINT(1) NOT NULL DEFAULT 0,      -- 1 = removed from her search history
  KEY idx_searches_lookup (query, location, searched_at),
  KEY idx_searches_user (user_id, searched_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- AI tokens and requests spent per provider per IST day, for the guardrails in lib/aiBudget.js.
CREATE TABLE IF NOT EXISTS ai_usage (
  provider VARCHAR(12) NOT NULL,             -- freellm / groq / gemini / mail_ai
  day DATE NOT NULL,
  requests INT UNSIGNED NOT NULL DEFAULT 0,
  tokens INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (provider, day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- People who can sign in. Row 1 is the owner (the original password login), created by migrate.js.
CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NULL,
  google_sub VARCHAR(64) NULL,               -- Google account id
  name VARCHAR(120) NULL,
  picture VARCHAR(500) NULL,
  is_admin TINYINT(1) NOT NULL DEFAULT 0,
  gmail_token TEXT NULL,                     -- Gmail refresh token, encrypted (lib/secretBox.js)
  gmail_connected_at DATETIME NULL,
  gmail_synced_at DATETIME NULL,
  gmail_apps_synced_at DATETIME NULL,        -- last read of her application emails
  gmail_jobs_synced_at DATETIME NULL,        -- last full read of job emails from other sites
  gmail_error VARCHAR(300) NULL,
  password_hash VARCHAR(200) NULL,           -- email + password sign-in (lib/password.js), NULL = none
  plan VARCHAR(32) NULL,                     -- paid plan id from RAZORPAY_PLANS, NULL = free
  plan_expires_at DATETIME NULL,             -- the plan is active until then
  created_at DATETIME NOT NULL,
  last_login_at DATETIME NULL,
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_google (google_sub)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each person's own settings (name, cities, searches, digest). Shared ones stay in `settings`.
CREATE TABLE IF NOT EXISTS user_settings (
  user_id INT UNSIGNED NOT NULL,
  k VARCHAR(64) NOT NULL,
  v TEXT NOT NULL,
  updated_at DATETIME NOT NULL,
  PRIMARY KEY (user_id, k)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Jobs someone hid from their own feed (others still see them).
CREATE TABLE IF NOT EXISTS job_hides (
  user_id INT UNSIGNED NOT NULL,
  job_id INT UNSIGNED NOT NULL,
  reason VARCHAR(200) NULL,
  hidden_at DATETIME NOT NULL,
  PRIMARY KEY (user_id, job_id),
  KEY idx_hides_job (job_id),
  CONSTRAINT fk_hide_job FOREIGN KEY (job_id) REFERENCES jobs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Postings that closed and were deleted, so a source still listing them cannot bring them back.
CREATE TABLE IF NOT EXISTS closed_jobs (
  dedupe_key CHAR(40) NOT NULL PRIMARY KEY,
  closed_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Application emails read from someone's Gmail (applied / interview / offer / rejected ...), one
-- row per message so none is read twice, and the tracker entry each one moved.
CREATE TABLE IF NOT EXISTS mail_events (
  user_id INT UNSIGNED NOT NULL,
  gmail_id VARCHAR(32) NOT NULL,
  received_at DATETIME NOT NULL,
  from_addr VARCHAR(254) NULL,
  subject VARCHAR(300) NULL,
  kind VARCHAR(12) NOT NULL,                 -- alert / applied / interview / assessment / offer / rejected / other
  company VARCHAR(200) NULL,
  role VARCHAR(300) NULL,
  classifier VARCHAR(8) NOT NULL,            -- freellm / rules / parser (alerts)
  application_id INT UNSIGNED NULL,
  jobs_found SMALLINT UNSIGNED NULL,         -- job alerts and job emails: openings found in the email
  created_at DATETIME NOT NULL,
  PRIMARY KEY (user_id, gmail_id),
  KEY idx_mail_app (application_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Companies whose careers pages are watched (lib/companies.js is the source, migrate.js copies it
-- here). The ones with a public feed are read daily by tasks/fetchCompanies.js.
CREATE TABLE IF NOT EXISTS companies (
  slug VARCHAR(60) NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  kind VARCHAR(60) NULL,
  cities VARCHAR(300) NULL,
  careers_url VARCHAR(500) NOT NULL,
  feed_type VARCHAR(16) NULL,                -- workday / smartrecruiters / NULL = link only
  note VARCHAR(300) NULL,
  match_names JSON NULL,                     -- names its listings appear under
  sort_order SMALLINT NOT NULL DEFAULT 0,
  last_checked_at DATETIME NULL,
  last_found INT UNSIGNED NULL,              -- India design roles in the feed at the last check
  last_new INT UNSIGNED NULL,
  last_error VARCHAR(300) NULL,
  updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- "Analyse with AI" answers (lib/jobAnalysis.js), one per job, shared by everyone who opens it.
CREATE TABLE IF NOT EXISTS job_analyses (
  job_id INT UNSIGNED NOT NULL PRIMARY KEY,
  analysis JSON NOT NULL,
  version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  gateway VARCHAR(16) NOT NULL,              -- omniroute / freellm
  model VARCHAR(80) NOT NULL,
  tokens INT UNSIGNED NULL,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  KEY idx_analyses_user (created_by, created_at),
  CONSTRAINT fk_analyses_job FOREIGN KEY (job_id) REFERENCES jobs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Her document library for upload boxes (routes/documents.js). Files on disk under
-- DATA_DIR/profiles/<user id>/docs/<id>.<ext>; the CV and portfolio stay in profiles.
CREATE TABLE IF NOT EXISTS user_documents (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind VARCHAR(16) NOT NULL DEFAULT 'other', -- portfolio / resume / cover_letter / certificate / work_sample / other
  name VARCHAR(200) NOT NULL,
  size INT UNSIGNED NOT NULL,
  mime VARCHAR(80) NOT NULL,
  uploaded_at DATETIME NOT NULL,
  KEY idx_docs_user (user_id, uploaded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- CVs and cover letters tailored to one posting (lib/tailor.js). PDFs are drawn on request.
CREATE TABLE IF NOT EXISTS tailored_docs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  job_id INT UNSIGNED NULL,                  -- the ArchJobs job, when the posting is one
  page_key CHAR(40) NULL,                    -- sha1 of the posting page's host + path otherwise
  title VARCHAR(200) NULL,
  company VARCHAR(200) NULL,
  resume JSON NOT NULL,
  cover_letter JSON NULL,
  match_info JSON NULL,                      -- keyword match before and after
  dropped JSON NULL,                         -- what the checks removed, and why
  version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL,
  KEY idx_tailored_user_job (user_id, job_id),
  KEY idx_tailored_user_page (user_id, page_key),
  KEY idx_tailored_user_day (user_id, created_at),
  CONSTRAINT fk_tailored_job FOREIGN KEY (job_id) REFERENCES jobs (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Each person's CV + portfolio as read by the AI (lib/profile.js), for the fit score on every job.
-- The PDFs themselves live on disk under DATA_DIR/profiles/<user id>/.
CREATE TABLE IF NOT EXISTS profiles (
  user_id INT UNSIGNED NOT NULL PRIMARY KEY,
  resume_name VARCHAR(200) NULL,
  resume_size INT UNSIGNED NULL,
  resume_pages SMALLINT UNSIGNED NULL,
  resume_uploaded_at DATETIME NULL,
  portfolio_name VARCHAR(200) NULL,
  portfolio_size INT UNSIGNED NULL,
  portfolio_pages SMALLINT UNSIGNED NULL,
  portfolio_uploaded_at DATETIME NULL,
  profile JSON NULL,                         -- merged profile (lib/profile.js)
  pages JSON NULL,                           -- the vision model's note on each portfolio page
  warnings JSON NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'empty', -- empty / building / ready / error
  error VARCHAR(300) NULL,
  model VARCHAR(120) NULL,
  tokens INT UNSIGNED NULL,
  version SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  builds_on DATE NULL,                       -- IST day of the builds counted in builds_count
  builds_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  resume_text MEDIUMTEXT NULL,               -- the CV as text, for filling application forms (lib/fill.js)
  fills_on DATE NULL,                        -- IST day of the AI form fills counted in fills_count
  fills_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  details JSON NULL,                         -- "Application details" the person typed (lib/details.js)
  built_at DATETIME NULL,
  updated_at DATETIME NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ATS keywords (lib/atsKeywords.js): tools, skills, qualifications and standards postings ask for,
-- with the other ways they are written. Rows with source 'seed' mirror server/data/atsTerms.js
-- and are refreshed on every start; add rows with any other source to extend the list.
CREATE TABLE IF NOT EXISTS ats_terms (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  label VARCHAR(80) NOT NULL,
  kind VARCHAR(16) NOT NULL,                 -- tool / skill / qualification / standard / soft
  disciplines JSON NOT NULL,                 -- ["civil", "architecture"] or ["all"]
  aliases JSON NOT NULL,                     -- other spellings, acronyms, long forms
  source VARCHAR(16) NOT NULL DEFAULT 'seed',
  updated_at DATETIME NOT NULL,
  UNIQUE KEY uq_ats_label (label)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- The CV playbook (lib/atsPlaybook.js): weak/strong example lines shown to the AI as a style guide.
-- 'seed' rows mirror server/data/cvPlaybook.js; add rows with another source to extend it.
CREATE TABLE IF NOT EXISTS cv_examples (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ex_key VARCHAR(40) NOT NULL,
  kind VARCHAR(12) NOT NULL,                 -- bullet / project / summary
  disciplines JSON NOT NULL,
  tags JSON NOT NULL,                        -- ATS term labels the example is about
  before_text TEXT NOT NULL,
  after_text TEXT NOT NULL,
  note VARCHAR(300) NULL,
  source VARCHAR(16) NOT NULL DEFAULT 'seed',
  updated_at DATETIME NOT NULL,
  UNIQUE KEY uq_cv_example (ex_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Razorpay orders (routes/billing.js). Each paid order adds its plan's days to users.plan_expires_at.
-- Kept when an account is removed, as the record of money received.
CREATE TABLE IF NOT EXISTS payments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  plan VARCHAR(32) NOT NULL,
  days SMALLINT UNSIGNED NOT NULL,
  amount INT UNSIGNED NOT NULL,              -- in paise
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  order_id VARCHAR(40) NOT NULL,             -- Razorpay order_...
  payment_id VARCHAR(40) NULL,               -- Razorpay pay_...
  status VARCHAR(12) NOT NULL DEFAULT 'created', -- created / paid / failed
  mode VARCHAR(4) NOT NULL,                  -- test / live, from the key used, or free (a 100% coupon)
  coupon VARCHAR(24) NULL,                   -- coupon code used, if any
  list_amount INT UNSIGNED NULL,             -- the plan price before the coupon, in paise
  created_at DATETIME NOT NULL,
  paid_at DATETIME NULL,
  UNIQUE KEY uq_payments_order (order_id),
  KEY idx_payments_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One row per use of a paid feature (tailor, analysis, fill, profile), for the weekly free limits
-- (lib/quota.js). Removed with the account.
CREATE TABLE IF NOT EXISTS feature_uses (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  feature VARCHAR(16) NOT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_feature_uses_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Coupon codes for ArchJobs Pro, made by admins in Settings > Plan (lib/coupons.js). uses counts
-- paid payments. A code takes either percent_off or amount_off (paise).
CREATE TABLE IF NOT EXISTS coupons (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  code VARCHAR(24) NOT NULL,
  percent_off TINYINT UNSIGNED NULL,
  amount_off INT UNSIGNED NULL,
  plan VARCHAR(32) NULL,                     -- only this plan, or NULL for every plan
  max_uses INT UNSIGNED NULL,                -- NULL for no limit
  uses INT UNSIGNED NOT NULL DEFAULT 0,
  expires_at DATETIME NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_by INT UNSIGNED NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_coupons_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Who used which coupon, one row per person and code: the unique key is what stops one person
-- redeeming a code twice, even from two tabs at once. Kept with the payments.
CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  coupon VARCHAR(24) NOT NULL,
  user_id INT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL,
  UNIQUE KEY uq_coupon_redemptions (coupon, user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Usage statistics for the Admin page (lib/events.js): the name of an action and when, nothing
-- typed. Deleted after 180 days and with the account.
CREATE TABLE IF NOT EXISTS events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  name VARCHAR(40) NOT NULL,
  created_at DATETIME NOT NULL,
  KEY idx_events_time (created_at),
  KEY idx_events_user (user_id, created_at),
  KEY idx_events_name (name, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Feedback and bug reports sent from the app's Feedback button (lib/feedback.js): what kind, what
-- they wrote, which page and browser. Shown on the Admin page, deleted with the account.
CREATE TABLE IF NOT EXISTS feedback (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id INT UNSIGNED NOT NULL,
  kind VARCHAR(8) NOT NULL,                  -- bug / idea / other
  message TEXT NOT NULL,
  page VARCHAR(32) NULL,                     -- the app page it was sent from
  user_agent VARCHAR(255) NULL,
  status VARCHAR(8) NOT NULL DEFAULT 'new',  -- new / done
  created_at DATETIME NOT NULL,
  KEY idx_feedback_time (created_at),
  KEY idx_feedback_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
