const identifier = /^[A-Za-z0-9._:-]{1,160}$/;

export async function importLegacyLifetime(db, input) {
  const { receiptReference, sourceRevision, userUuid, appId, verified } = input;
  if (verified !== true || ![receiptReference,sourceRevision,userUuid,appId].every(value => typeof value === 'string' && identifier.test(value))) {
    throw new Error('Verified lifetime purchase evidence required');
  }
  const match = () => db.prepare('SELECT source_revision,user_uuid,app_id FROM legacy_lifetime_imports WHERE receipt_reference=?')
    .bind(receiptReference).first();
  const replay = row => {
    if (row.source_revision !== sourceRevision || row.user_uuid !== userUuid || row.app_id !== appId) {
      throw new Error('Lifetime purchase evidence conflicts with the existing import');
    }
    return { applied:false };
  };
  const previous = await match();
  if (previous) return replay(previous);
  try {
    await db.batch([
      db.prepare('INSERT INTO legacy_lifetime_imports(receipt_reference,source_revision,user_uuid,app_id) VALUES (?,?,?,?)')
        .bind(receiptReference,sourceRevision,userUuid,appId),
      db.prepare(`INSERT INTO app_entitlements(entitlement_id,user_uuid,app_id,source,source_event_id,permanent)
        VALUES (?,?,?,'legacy_access',?,1)`)
        .bind('legacy-lifetime:' + receiptReference,userUuid,appId,receiptReference),
    ]);
  } catch {
    const concurrent = await match();
    if (concurrent) return replay(concurrent);
    throw new Error('Target rejected lifetime access import');
  }
  return { applied:true };
}
