import { describe, expect, it } from 'vitest';
import { credentialsEmail } from './credentials-email.js';

describe('the welcome email for a new champion account', () => {
  const email = credentialsEmail({
    firstName: 'Jordan',
    hospitalName: 'Example Valley Hospital',
    email: 'jordan.lee@example.test',
    tempPassword: 'temp-123',
    url: 'https://tracker.example.test/login',
    reason: 'welcome',
  });

  it('says what the tracker is for: the SB 24-175 engagement requirement', () => {
    expect(email.subject).toBe('Your CPCQC Engagement Tracker account');
    expect(email.body).toContain('This tool helps Example Valley Hospital monitor its engagement activities');
    expect(email.body).toContain('Senate Bill 24-175, codified at C.R.S. § 25-52-106.5(6)(a)(II)');
    expect(email.body).toContain('at least one CPCQC-led quality improvement initiative');
  });

  it('gives the sign-in details and asks for a new password', () => {
    expect(email.body.startsWith('Hi Jordan,')).toBe(true);
    expect(email.body).toContain('Sign in here: https://tracker.example.test/login');
    expect(email.body).toContain('Email:    jordan.lee@example.test');
    expect(email.body).toContain('Password: temp-123');
    expect(email.body).toContain('Account → Change password');
  });
});
