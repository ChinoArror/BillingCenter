import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanEmail, formatAmount, formatPaidAt } from '../src/receipts.mjs';

test('receipt amounts and dates are formatted for people, from minor units and epoch seconds', () => {
  assert.equal(formatAmount(3000, 'hkd'), 'HK$30.00');
  assert.equal(formatAmount(1234, 'usd'), '$12.34');
  assert.equal(formatAmount(500, 'jpy'), '¥500');
  assert.match(formatPaidAt(1796809668), /^December 9, 2026 at \d{1,2}:\d{2} (AM|PM) GMT\+8$/);
});

test('only plausible addresses are accepted as an extra receipt recipient', () => {
  assert.equal(cleanEmail(' buyer@example.com '), 'buyer@example.com');
  for (const bad of ['', 'no-at-sign', 'a@b', '<x>@example.com', null, 42]) assert.equal(cleanEmail(bad), null);
});
