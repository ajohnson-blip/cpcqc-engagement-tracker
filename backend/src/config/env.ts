import 'dotenv/config';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3001),
  APP_BASE_URL: z.string().url().default('http://localhost:3001'),

  DATABASE_URL: z.string().min(1),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 chars'),
  JWT_REFRESH_SECRET: z.string().min(32, 'JWT_REFRESH_SECRET must be at least 32 chars'),
  // Session length. The access token is a stateless JWT: it cannot be revoked
  // before it expires, so this is also the worst-case window after a logout in
  // which a stolen token still works. 8h keeps staff signed in for a full
  // workday; the refresh token (rotated on every use) is an IDLE timeout — an
  // active user's 45 days is continually reset.
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().positive().default(28800), // 8 hours
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(45),

  COOKIE_DOMAIN: z.string().default('localhost'),
  COOKIE_SECURE: z
    .string()
    .transform((v) => v === 'true' || v === '1')
    .default('false'),

  SENDGRID_API_KEY: z.string().optional(),
  // Sending identity for all outbound mail. NOT qi@cpcqc.org: that is a Google
  // Group, and sending *from* a group address means replies fan out to every
  // member and bounce handling is unreliable. Groups are fine as recipients —
  // issue reports and interest-form notices still go to qi@cpcqc.org.
  EMAIL_FROM: z.string().email().default('education@cpcqc.org'),
  // Interest and enrollment correspondence comes from the QI lead rather than
  // the shared education mailbox, so hospitals reply to a named person. Kept as
  // an env var, not a literal: when the role changes this is a dashboard edit
  // rather than a code change and deploy.
  EMAIL_FROM_ENROLLMENT: z.string().email().default('ajohnson@cpcqc.org'),

  CORS_ORIGIN: z.string().default('http://localhost:3000'),

  /**
   * Public base URL of the FRONTEND, used to build links people click in email
   * (password reset, account setup). Optional: defaults to the first
   * CORS_ORIGIN entry, which is by definition the frontend origin and is known
   * good in production — if it were wrong the browser app wouldn't work at all.
   *
   * Deliberately NOT APP_BASE_URL: that one is documented as the backend's own
   * URL, so a link built from it would 404. Set this only if the frontend is
   * reachable at an address that isn't the first CORS origin.
   */
  PUBLIC_APP_URL: z.string().url().optional(),

  /**
   * Master switch for data synchronisation, whatever its source.
   *
   * Defaults to DISABLED on purpose. CPCQC paused all syncs in October 2026
   * while the data-protection arrangements for the hosting environment were
   * settled, and the default has been left off since: a fresh or reset
   * environment should not start syncing on its own.
   *
   * Named for syncing rather than for REDCap because a deployment using the
   * CHA assessment service never contacts REDCap, and this still gates it.
   *
   * Because the default is off, a fresh or reset environment stays paused, and
   * resuming is a deliberate act rather than something that happens by
   * accident. Set SYNC_ENABLED=true to resume.
   */
  SYNC_ENABLED: z
    .string()
    .transform((v) => v === 'true' || v === '1')
    .default('false'),

  /**
   * Where syncs get their data in THIS deployment.
   *
   * 'redcap' queries REDCap directly and needs the REDCap tokens and a hosting
   * tier cleared for patient-level data. 'cha' reads the newest assessment
   * file CHA has delivered and needs neither — that deployment never contacts
   * REDCap at all.
   *
   * It is per-environment rather than per-request because the capability is:
   * the Engagement Tracker Workspace holds no REDCap tokens by design, so
   * 'redcap' is not something it could do, and offering it as a runtime choice
   * would only produce a confusing failure.
   */
  SYNC_SOURCE: z.enum(['redcap', 'cha']).default('redcap'),

  /**
   * The token CHA's nightly script presents when it delivers its assessment
   * file (POST /integrations/cha/assessment-files). Unset, or shorter than 32
   * characters, and this deployment refuses deliveries — so a deployment that
   * does not use CHA's file never accepts one.
   *
   * A SECRET shared with CHA (their DELIVERY_TOKEN). Rotate it on both sides;
   * no deploy needed. Generate one with:
   *   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   */
  CHA_ASSESSMENT_TOKEN: z.string().optional(),

  /**
   * The token the daily freshness check presents
   * (POST /integrations/cha/freshness-check), sent by a Render cron job. A
   * SECRET, separate from CHA_ASSESSMENT_TOKEN because it is CPCQC's, not
   * shared with CHA. Unset or shorter than 32 characters and the check is
   * refused. Generate one as for CHA_ASSESSMENT_TOKEN.
   */
  CHA_CHECK_TOKEN: z.string().optional(),

  /**
   * Who the freshness check emails when CHA's file is late or a program's run
   * failed: comma-separated addresses (the plan names Luis Montes at CHA and
   * Jamie Arroway). Empty, or with an address that isn't one, and an alert
   * fails the check instead of sending — never the backend's start-up.
   */
  CHA_ALERT_TO: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  // REDCap (Vanderbilt) integration. The API URL is shared across all CPCQC
  // REDCap projects; each project has its own per-project token. Tokens are
  // SECRETS — set them as Render environment variables, never in code.
  REDCAP_API_URL: z.string().url().default('https://redcap.vumc.org/api/'),
  REDCAP_SPARK_TOKEN: z.string().optional(),
  REDCAP_NEST_TOKEN: z.string().optional(),
  REDCAP_SOAR_TOKEN: z.string().optional(),
  // TtT uses TWO projects. The patient-level token is PHI — hospital-level
  // engagement only; never export/store patient identifiers.
  REDCAP_TTT_HOSPITAL_TOKEN: z.string().optional(),
  REDCAP_TTT_PATIENT_TOKEN: z.string().optional(),
  // Denver Health enters its TtT patient forms in a THIRD project — the CHoSEN
  // Dyadic project. Optional: when set, the TtT sync folds DH's eligible Dyadic
  // maternal forms into DH's patient-form counts so it stops false-flagging as a
  // linkage gap. Also PHI — we only ever count rows. REDCAP_TTT_DYADIC_DH_DAG is
  // DH's Data Access Group *in the Dyadic project*, which is spelled differently
  // from the TtT projects: 'denver_health_medi', confirmed by CHA (Oct 2026).
  REDCAP_TTT_DYADIC_TOKEN: z.string().optional(),
  REDCAP_TTT_DYADIC_DH_DAG: z.string().default('denver_health_medi'),

  // CHoSEN Dyadic is a different collaborative and may live on a different
  // REDCap instance than the CPCQC projects. Leave unset to reuse
  // REDCAP_API_URL; set it only if Dyadic is hosted elsewhere.
  REDCAP_TTT_DYADIC_API_URL: z.string().url().optional(),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment variables:', parsed.error.flatten().fieldErrors);
  throw new Error('Invalid environment configuration');
}

export const env = parsed.data;

/**
 * zod's .url() delegates to `new URL()`, which accepts ANY scheme — so a typo
 * like "ttps://example.org" parses cleanly and then silently produces dead
 * links in email. Warn rather than throw: refusing to boot over a cosmetic URL
 * would take the whole service down for a link-formatting problem.
 */
function warnIfNotHttpUrl(name: string, value: string | undefined): void {
  if (!value) return;
  if (/^https?:\/\//i.test(value.trim())) return;
  // eslint-disable-next-line no-console
  console.warn(
    `[env] ${name}="${value}" does not start with http:// or https://. ` +
      'Links built from it will not work. Check for a typo (e.g. "ttps://").',
  );
}
warnIfNotHttpUrl('APP_BASE_URL', env.APP_BASE_URL);
warnIfNotHttpUrl('PUBLIC_APP_URL', env.PUBLIC_APP_URL);
warnIfNotHttpUrl('CORS_ORIGIN', env.CORS_ORIGIN.split(',')[0]);

/**
 * Base URL for links a human clicks in an email. Always the frontend.
 * Trailing slash stripped so callers can safely append "/path".
 *
 * Note this ignores APP_BASE_URL by design — that is the backend's own origin,
 * so a link built from it lands on the API and 404s instead of the page.
 */
export function frontendBaseUrl(): string {
  const raw = env.PUBLIC_APP_URL ?? env.CORS_ORIGIN.split(',')[0];
  return raw.trim().replace(/\/+$/, '');
}
