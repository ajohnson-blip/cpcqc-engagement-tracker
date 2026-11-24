/**
 * POST /integrations/cha/freshness-check[?test=true]
 *
 * The daily check on CHA's assessment file, called by a Render cron job
 * (scripts/cha-freshness-ping.sh). Server to server, authenticated by
 * CHA_CHECK_TOKEN. Emails CHA_ALERT_TO only when something is wrong, or with
 * ?test=true to prove the email path.
 *
 *   200 { ok, stale, problems, emailed, ... }   checked; emailed if needed
 *   401 missing or wrong token
 *   502 an alert was due but the email failed
 *   503 no token configured, or an alert was due with no recipients
 *
 * The 5xx answers make the cron run fail, so a check that couldn't warn anyone
 * is itself visible in Render.
 */
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { env } from '@/config/env.js';
import { requireSharedSecret } from '@/middleware/shared-secret.js';
import { runChaFreshnessCheck } from './cha-freshness.service.js';

export const CHA_FRESHNESS_PATH = '/integrations/cha/freshness-check';

// Once a day, plus the odd manual run or retry.
const limiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

const router = Router();

router.post(
  '/',
  limiter,
  requireSharedSecret(() => env.CHA_CHECK_TOKEN, 'This deployment is not configured for the CHA freshness check.'),
  async (req, res) => {
    const test = req.query.test === 'true' || req.query.test === '1';
    res.json(await runChaFreshnessCheck({ test }));
  },
);

export default router;
