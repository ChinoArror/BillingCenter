import assert from 'node:assert/strict';
import test from 'node:test';
import { decideClaim, decideRetirement, decideStripeCreate, canWriteIdentity, canRevertIdentity, hasAppAccess, isCredentialRecoveryEligible } from '../src/contract-model.mjs';

test('an unknown signup claim keeps the last unit occupied; confirmed outcomes are terminal', () => {
  assert.equal(decideClaim('reserved', 'unknown'), 'reconcile_required');
  assert.equal(decideClaim('reconcile_required', 'unknown'), 'reconcile_required');
  assert.equal(decideClaim('reconcile_required', 'committed'), 'committed');
  assert.equal(decideClaim('committed', 'aborted'), 'conflict');
  assert.equal(decideClaim('reserved', 'aborted'), 'released');
  assert.equal(decideClaim('released', 'committed'), 'conflict');
  assert.equal(decideClaim('fulfilled', 'committed'), 'fulfilled');
});

test('a stale retirement cannot mutate a restored generation or release an unknown side effect', () => {
  const decide = (state, action, changes = {}) => decideRetirement({state, action, generation: 2, commandGeneration: 2, due: true, ...changes});
  assert.equal(decide('pending', 'execute', {due:false}), 'wait');
  assert.equal(decide('live', 'execute', {commandGeneration:1}), 'ignore');
  assert.equal(decide('pending', 'restore'), 'restore');
  assert.equal(decide('pending', 'execute'), 'execute');
  assert.equal(decide('executing', 'restore'), 'wait');
  assert.equal(decide('archived', 'restore'), 'restore');
  assert.equal(decide('deleted', 'restore'), 'new_generation');
  assert.equal(decide('live', 'publish_checkout', {commandGeneration:1}), 'suppress_or_expire');
  assert.equal(decide('unknown', 'execute'), 'reconcile');
  assert.equal(decide('pending', 'publish_checkout'), 'suppress_or_expire');
  assert.equal(decide('unknown', 'paid_checkout'), 'honor_order_snapshot');
});

test('an unknown Stripe create schedules reconciliation even after the key may have expired', () => {
  assert.equal(decideStripeCreate('unknown', 'missing'), 'reconcile');
  assert.equal(decideStripeCreate('unknown', 'one_verified'), 'adopt');
  assert.equal(decideStripeCreate('unknown', 'ambiguous'), 'manual');
  assert.equal(decideStripeCreate('pending', 'not_sent'), 'dispatch');
});

test('identity write epoch fences legacy even before billing has written', () => {
  assert.equal(canWriteIdentity('legacy_authoritative', 4, 'legacy', 4), true);
  assert.equal(canWriteIdentity('frozen', 5, 'legacy', 5), false);
  assert.equal(canWriteIdentity('v2_authoritative', 6, 'legacy', 4), false);
  assert.equal(canWriteIdentity('v2_authoritative', 6, 'v2', 6), true);
  assert.equal(canRevertIdentity({reverseVerified: true, reversible: true, ownerApproved: false}), false);
  assert.equal(canRevertIdentity({reverseVerified: true, reversible: true, ownerApproved: true}), true);
});

test('grandfathered access outlives a catalog type change and credential visibility needs separate consent', () => {
  const owner = {active:true, appOperational:true, riskAllowed:true, permanentGrant:true, currentPlanAccess:false};
  assert.equal(hasAppAccess(owner), true);
  assert.equal(hasAppAccess({...owner, riskAllowed:false}), false);
  assert.equal(hasAppAccess({...owner, appOperational:false}), false);
  assert.equal(hasAppAccess({...owner, permanentGrant:false}), false);
  assert.equal(isCredentialRecoveryEligible({type:'beta', approved:false, noticeRecorded:true}), false);
  assert.equal(isCredentialRecoveryEligible({type:'user', approved:true, noticeRecorded:true}), false);
  assert.equal(isCredentialRecoveryEligible({type:'beta', approved:true, noticeRecorded:true}), true);
});
