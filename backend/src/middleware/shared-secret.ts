/**
 * Server-to-server endpoints authenticated by a shared secret sent as a bearer
 * token: CHA's file delivery, and the daily freshness check.
 *
 * Fails closed. An endpoint answers only once a strong secret is configured,
 * and the check runs before any body is read, so an unauthenticated caller
 * never gets a parse.
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { HttpError } from '@/middleware/errors.js';

// Below this, a token is too guessable to guard an endpoint at all.
export const MIN_SECRET_LENGTH = 32;

function sameSecret(presented: string, expected: string): boolean {
  // Hashed first so the comparison is constant-time whatever the lengths.
  const a = createHash('sha256').update(presented).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

/**
 * `expected` is read per request, so a rotated secret takes effect without a
 * restart wherever the environment allows it. `notConfigured` is the 503
 * message for a deployment without the secret.
 */
export function requireSharedSecret(expected: () => string | undefined, notConfigured: string): RequestHandler {
  return (req, _res, next) => {
    const secret = expected() ?? '';
    if (secret.length < MIN_SECRET_LENGTH) {
      next(new HttpError(503, notConfigured));
      return;
    }
    const m = /^Bearer\s+(\S+)$/.exec(req.get('authorization') ?? '');
    if (!m || !sameSecret(m[1]!, secret)) {
      next(new HttpError(401, 'Missing or invalid token.'));
      return;
    }
    next();
  };
}
