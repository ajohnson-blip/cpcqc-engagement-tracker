/**
 * Champion account credentials — shared email + password-reset logic used by:
 *   - new-champion creation (reason 'welcome')
 *   - the one-time onboarding of accounts created before email worked
 *     (reason 'onboarding')
 *   - per-user password reset / recovery (reason 'reset')
 *
 * Keeps the credentials email body in one place so the three flows stay
 * consistent, and centralizes the "generate temp password, rehash, revoke
 * old sessions, email it" sequence.
 */
import { and, eq, isNull } from 'drizzle-orm';
import { db, schema } from '@/db/index.js';
import { env } from '@/config/env.js';
import { HttpError } from '@/middleware/errors.js';
import { generateTempPassword, hashPassword } from '@/modules/auth/auth.service.js';
import { sendEmail } from '@/modules/notifications/notifications.service.js';
import { credentialsEmail, type CredentialsReason } from './credentials-email.js';

export { credentialsEmail, type CredentialsReason };

/** Frontend sign-in URL — CORS_ORIGIN is the frontend base (first if a list). */
export function loginUrl(): string {
  const base = env.CORS_ORIGIN.split(',')[0]!.trim().replace(/\/$/, '');
  return `${base}/login`;
}

/**
 * Reset a hospital user's password to a fresh temp value, revoke their old
 * sessions, and email them the new credentials. Returns whether the email
 * sent; when it didn't (dev / delivery failure) the plaintext is returned so
 * the caller can surface it for manual relay.
 */
export async function resetPasswordAndEmail(
  userId: string,
  reason: CredentialsReason,
): Promise<{ emailed: boolean; tempPassword: string | null; email: string; url: string }> {
  const user = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  if (!user) throw new HttpError(404, 'User not found');
  if (user.role !== 'hospital_user' && user.role !== 'hospital_admin') {
    throw new HttpError(400, 'Only hospital user accounts can be reset here.');
  }
  const hospital = user.hospitalId
    ? await db.query.hospitals.findFirst({ where: eq(schema.hospitals.id, user.hospitalId) })
    : null;

  const tempPassword = generateTempPassword();
  const passwordHash = await hashPassword(tempPassword);
  const now = new Date();
  await db
    .update(schema.users)
    .set({ passwordHash, updatedAt: now })
    .where(eq(schema.users.id, userId));
  // Revoke any live sessions so an old password / token can't linger.
  await db
    .update(schema.refreshTokens)
    .set({ revokedAt: now, updatedAt: now })
    .where(
      and(eq(schema.refreshTokens.userId, userId), isNull(schema.refreshTokens.revokedAt)),
    );

  const url = loginUrl();
  const { subject, body } = credentialsEmail({
    firstName: user.firstName ?? 'there',
    hospitalName: hospital?.name ?? 'your hospital',
    email: user.email,
    tempPassword,
    url,
    reason,
  });
  const result = await sendEmail({
    toEmail: user.email,
    subject,
    kind: `champion.${reason}`,
    userId: user.id,
    body,
  });

  return {
    emailed: result.sent,
    tempPassword: result.sent ? null : tempPassword,
    email: user.email,
    url,
  };
}
