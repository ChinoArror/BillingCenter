// Pure decisions for the isolated contract suite. Persistence and the provider
// adapters must enforce these decisions transactionally at their boundaries.
export function decideClaim(state, signupFact) {
  if (state === 'fulfilled' || state === 'committed') {
    return signupFact === 'aborted' ? 'conflict' : state;
  }
  if (state === 'released') return signupFact === 'committed' ? 'conflict' : state;
  if (signupFact === 'aborted') return 'released';
  if (signupFact === 'committed') return 'committed';
  return 'reconcile_required';
}

export function decideRetirement({state, action, generation, commandGeneration, due}) {
  if (action === 'paid_checkout') return 'honor_order_snapshot';
  if (generation !== commandGeneration) {
    return action === 'publish_checkout' ? 'suppress_or_expire' : 'ignore';
  }
  if (action === 'publish_checkout') return state === 'live' ? 'publish' : 'suppress_or_expire';
  if (action === 'restore') {
    if (state === 'pending' || state === 'archived') return 'restore';
    return state === 'deleted' ? 'new_generation' : 'wait';
  }
  if (state === 'executing' || state === 'unknown') return 'reconcile';
  return state === 'pending' && due ? 'execute' : 'wait';
}

export function decideStripeCreate(state, evidence) {
  if (state === 'confirmed') return 'confirmed';
  if (evidence === 'one_verified') return 'adopt';
  if (evidence === 'ambiguous') return 'manual';
  if (state === 'pending' && evidence === 'not_sent') return 'dispatch';
  return 'reconcile';
}

export function canWriteIdentity(authority, epoch, system, writerEpoch) {
  return writerEpoch === epoch && (
    (authority === 'legacy_authoritative' && system === 'legacy') ||
    (authority === 'v2_authoritative' && system === 'v2')
  );
}

export function canRevertIdentity({reverseVerified, reversible, ownerApproved}) {
  return reverseVerified && reversible && ownerApproved;
}

export function hasAppAccess({active, appOperational, riskAllowed, permanentGrant, currentPlanAccess}) {
  return active && appOperational && riskAllowed && (permanentGrant || currentPlanAccess);
}

export function isCredentialRecoveryEligible({type, approved, noticeRecorded}) {
  return type === 'beta' && approved && noticeRecorded;
}
