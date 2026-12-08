-- The storage policy a registration is waiting for, so Billing → Storage can offer that App and its Create policy action.
ALTER TABLE registered_apps ADD COLUMN pending_storage_policy_id TEXT;
