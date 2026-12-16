/**
 * The email that gives a hospital champion their sign-in details: new
 * account, onboarding, reminder or password reset. Pure, so it is testable
 * without a database; champion-accounts.service.ts sends it.
 */
export type CredentialsReason = 'welcome' | 'onboarding' | 'reset' | 'reminder';

export interface CredentialsEmailParams {
  firstName: string;
  hospitalName: string;
  email: string;
  tempPassword: string;
  url: string;
  reason: CredentialsReason;
}

export function credentialsEmail(p: CredentialsEmailParams): {
  subject: string;
  body: string;
} {
  const subject =
    p.reason === 'reset'
      ? 'Your CPCQC Engagement Tracker password was reset'
      : p.reason === 'reminder'
        ? 'Reminder: your CPCQC Engagement Tracker account is ready'
        : 'Your CPCQC Engagement Tracker account';

  // Lead paragraph(s) explaining *why* they're getting this message now, an
  // optional change-password line, and a closing — all by reason.
  let intro: string;
  let changeLine: string;
  let closing: string;

  if (p.reason === 'onboarding') {
    // Copy provided by CPCQC for the one-time onboarding of accounts created
    // before email was available. References SB 24-175 / C.R.S. statute.
    intro =
      `The CPCQC Hospital Engagement Tracker has undergone significant improvements. This tool ` +
      `helps your hospital monitor engagement activities and progress toward meeting the ` +
      `requirements of Senate Bill 24-175, codified at C.R.S. § 25-52-106.5(6)(a)(II), which ` +
      `requires all Colorado hospitals with labor and delivery services to participate ` +
      `annually in at least one CPCQC-led quality improvement initiative.\n\n` +
      `With the updated Engagement Tracker now available, we are sending your sign-in ` +
      `information so you can reset your password and access the platform.`;
    changeLine =
      `After signing in, please set a new password under Account → Change password. ` +
      `The temporary password above is for first-time access only.`;
    closing = `Please reach out to the CPCQC team if you have any questions or need support.`;
  } else if (p.reason === 'welcome') {
    // What the tracker is for, in the wording CPCQC approved for onboarding.
    intro =
      `A CPCQC program manager has set up your account for the CPCQC Hospital Engagement ` +
      `Tracker. This tool helps ${p.hospitalName} monitor its engagement activities and ` +
      `progress toward meeting the requirements of Senate Bill 24-175, codified at ` +
      `C.R.S. § 25-52-106.5(6)(a)(II), which requires all Colorado hospitals with labor and ` +
      `delivery services to participate annually in at least one CPCQC-led quality ` +
      `improvement initiative.`;
    changeLine =
      `Please change your password right after your first sign-in (Account → Change ` +
      `password). The temporary password above is for first-time access only.`;
    closing = `Questions? qi@cpcqc.org`;
  } else if (p.reason === 'reminder') {
    // Follow-up to the onboarding email for champions who never signed in.
    intro =
      `A couple of weeks ago we emailed your sign-in details for the CPCQC Hospital ` +
      `Engagement Tracker — the dashboard where ${p.hospitalName} tracks its perinatal QI ` +
      `engagement toward the Senate Bill 24-175 requirement (C.R.S. § 25-52-106.5(6)(a)(II)). ` +
      `Our records show your hospital's team hasn't signed in yet, so we're following up with a ` +
      `fresh temporary password below in case the first message was missed.`;
    changeLine =
      `After signing in, please set a new password under Account → Change password. ` +
      `The temporary password above is for first-time access only.`;
    closing = `Need help getting in? Just reply, or reach the CPCQC team at qi@cpcqc.org.`;
  } else {
    // reset
    intro =
      `Your CPCQC Engagement Tracker password has been reset by a CPCQC program manager. ` +
      `Use the temporary password below to sign back in.`;
    changeLine = `Please choose a new password right after you sign in (Account → Change password).`;
    closing = `Questions? qi@cpcqc.org`;
  }

  const parts = [
    `Hi ${p.firstName},`,
    intro,
    `Sign in here: ${p.url}\n  Email:    ${p.email}\n  Password: ${p.tempPassword}`,
  ];
  if (changeLine) parts.push(changeLine);
  parts.push(closing);

  return { subject, body: parts.join('\n\n') };
}
