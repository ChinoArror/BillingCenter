// Who qualifies for an automatic gift on a new account (the server checks the same rules in account-criteria.mjs).
export type SignupMethod = 'email' | 'invite_code' | 'google' | 'github' | 'admin';
export type Criteria = { methods: SignupMethod[]; domains: string[]; emails: string[]; join: 'and' | 'or' };
/** Editable form: the two email lists are typed as text, one entry per line (commas and spaces also separate). */
export type CriteriaForm = { methods: SignupMethod[]; domains: string; emails: string; join: 'and' | 'or' };

export const signupMethodOptions: { value: SignupMethod; label: string; hint: string }[] = [
  { value: 'email', label: 'Email sign-up', hint: 'Signed up with an email address and password' },
  { value: 'invite_code', label: 'Invitation code', hint: 'Signed up with an invitation or register code' },
  { value: 'google', label: 'Google', hint: 'Signed up with a Google account' },
  { value: 'github', label: 'GitHub', hint: 'Signed up with a GitHub account' },
  { value: 'admin', label: 'Created by an administrator', hint: 'Added by an administrator in AuthCenter' },
];

export const blankCriteria = (): CriteriaForm => ({ methods: [], domains: '', emails: '', join: 'and' });

const split = (text: string) => [...new Set(text.split(/[\s,;]+/).map(item => item.trim().toLowerCase()).filter(Boolean))];
const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const domainPattern = new RegExp(`^(?=.{1,253}$)(?:${label}\\.)+[a-z]{2,63}$`);
const emailPattern = new RegExp(`^[^\\s@]{1,64}@(?=.{1,253}$)(?:${label}\\.)+[a-z]{2,63}$`);
const cleanDomain = (value: string) => value.replace(/^(?:\*\.|\.|@)/, '');

export function criteriaFromForm(form: CriteriaForm): Criteria | null {
  const criteria: Criteria = { methods: [...form.methods], domains: split(form.domains).map(cleanDomain), emails: split(form.emails), join: form.join };
  return criteria.methods.length || criteria.domains.length || criteria.emails.length ? criteria : null;
}

export function formFromCriteria(criteria: Criteria | null | undefined): CriteriaForm {
  return criteria ? { methods: [...criteria.methods], domains: criteria.domains.join('\n'), emails: criteria.emails.join('\n'), join: criteria.join } : blankCriteria();
}

export function parseCriteria(json: string | null | undefined): Criteria | null {
  if (!json) return null;
  try { return JSON.parse(json) as Criteria; } catch { return null; }
}

/** Field errors keyed domains / emails, empty when the form is valid. */
export function validateCriteria(form: CriteriaForm): Record<string, string> {
  const errors: Record<string, string> = {};
  const domains = split(form.domains).map(cleanDomain);
  const emails = split(form.emails);
  const badDomain = domains.find(domain => !domainPattern.test(domain));
  const badEmail = emails.find(email => email.length > 254 || !emailPattern.test(email));
  if (domains.length > 100) errors.domains = 'Use up to 100 domains.';
  else if (badDomain) errors.domains = `“${badDomain}” isn’t a domain. Use a form like example.com.`;
  if (emails.length > 200) errors.emails = 'Use up to 200 email addresses.';
  else if (badEmail) errors.emails = `“${badEmail}” isn’t an email address.`;
  return errors;
}

const signupNames: Partial<Record<SignupMethod, string>> = { email: 'email', invite_code: 'an invitation code', google: 'Google', github: 'GitHub' };
const listText = (items: string[], max = 3) => items.slice(0, max).join(', ') + (items.length > max ? ` and ${items.length - max} more` : '');

/** One line for lists and the review step, for example “Google or GitHub, and email at example.com”. */
export function describeCriteria(criteria: Criteria | null): string {
  if (!criteria) return 'Every new account';
  const signups = criteria.methods.filter(method => method !== 'admin').map(method => signupNames[method]);
  const a = [criteria.methods.includes('admin') ? 'Created by an administrator' : '', signups.length ? 'Signed up with ' + signups.join(' or ') : '']
    .filter(Boolean).map((text, index) => index ? text.charAt(0).toLowerCase() + text.slice(1) : text).join(' or ');
  const parts = [criteria.domains.length ? 'at ' + listText(criteria.domains) : '', criteria.emails.length ? 'is ' + listText(criteria.emails) : ''].filter(Boolean);
  const b = parts.length ? 'Email ' + parts.join(' or ') : '';
  if (a && b) return a + (criteria.join === 'or' ? ', or ' : ', and ') + b.charAt(0).toLowerCase() + b.slice(1);
  return a || b;
}
