// Who qualifies for an automatic gift on a new account.
//   Group A  how the account was created: email sign-up, invitation code, Google, GitHub, created by an administrator
//   Group B  the account's email: a domain (subdomains included) or a full address
// Any selection within a group satisfies that group. With both groups in use the rule joins them with AND or OR; a group
// with no selections is not applied, and no selections at all means every new account qualifies.
export const signupMethods = ['email', 'invite_code', 'google', 'github', 'admin'];
const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const domainPattern = new RegExp(`^(?=.{1,253}$)(?:${label}\\.)+[a-z]{2,63}$`);
const emailPattern = new RegExp(`^[^\\s@]{1,64}@(?=.{1,253}$)(?:${label}\\.)+[a-z]{2,63}$`);
export const criteriaLimits = { domains: 100, emails: 200 };

/** A reported email, lowercased, or null when missing or not an email address. */
export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && emailPattern.test(email) ? email : null;
}

const cleanDomain = value => typeof value === 'string' ? value.trim().toLowerCase().replace(/^(?:\*\.|\.|@)/, '') : '';

/** Validates criteria from an administrator: { criteria } (null when nothing is selected) or { error }. */
export function normalizeCriteria(input) {
  if (input === null || input === undefined) return { criteria: null };
  if (typeof input !== 'object' || Array.isArray(input)) return { error: 'invalid_rule_criteria' };
  const list = value => value === undefined || value === null ? [] : Array.isArray(value) ? value : null;
  const methods = list(input.methods), domains = list(input.domains), emails = list(input.emails);
  if (!methods || !domains || !emails) return { error: 'invalid_rule_criteria' };
  if (!methods.every(method => signupMethods.includes(method))) return { error: 'invalid_rule_criteria' };
  if (domains.length > criteriaLimits.domains || emails.length > criteriaLimits.emails) return { error: 'too_many_rule_criteria' };
  const cleanDomains = [...new Set(domains.map(cleanDomain))];
  if (!cleanDomains.every(domain => domainPattern.test(domain))) return { error: 'invalid_rule_domain' };
  const cleanEmails = [...new Set(emails.map(normalizeEmail))];
  if (cleanEmails.includes(null)) return { error: 'invalid_rule_email' };
  if (input.join !== undefined && input.join !== 'and' && input.join !== 'or') return { error: 'invalid_rule_criteria' };
  const criteria = { methods: signupMethods.filter(method => methods.includes(method)), domains: cleanDomains, emails: cleanEmails, join: input.join === 'or' ? 'or' : 'and' };
  return { criteria: criteria.methods.length || criteria.domains.length || criteria.emails.length ? criteria : null };
}

export function domainMatches(email, domain) {
  const host = email.slice(email.lastIndexOf('@') + 1);
  return host === domain || host.endsWith('.' + domain);
}

/** Whether a registration event ({ signup_method, email }) qualifies under stored criteria (JSON text or null). */
export function matchesCriteria(criteriaJson, event) {
  if (!criteriaJson) return true;
  let criteria;
  try { criteria = JSON.parse(criteriaJson); } catch { return false; }
  const groupA = criteria.methods?.length ? criteria.methods.includes(event.signup_method) : null;
  const email = typeof event.email === 'string' ? event.email : '';
  const groupB = criteria.domains?.length || criteria.emails?.length
    ? Boolean(email) && ((criteria.emails ?? []).includes(email) || (criteria.domains ?? []).some(domain => domainMatches(email, domain)))
    : null;
  if (groupA === null && groupB === null) return true;
  if (groupA === null) return groupB;
  if (groupB === null) return groupA;
  return criteria.join === 'or' ? groupA || groupB : groupA && groupB;
}
