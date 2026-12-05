const MiB = 1024 ** 2;
const shared = {
  enabled:true, allow_empty:false, policy_version:1, quota_scope:'user_shared',
  multipart_threshold_bytes:32*MiB, part_size_bytes:16*MiB,
  default_concurrency:4, max_concurrency:8, max_active_uploads:4,
  reservation_ttl_seconds:3600, max_session_lifetime_seconds:86400,
  allowed_transfer_modes:['proxy','direct'],
};
export const smallFilePolicy = { ...shared,app_id:'example-small',policy_id:'small',
  max_file_size_bytes:20*MiB,multipart_enabled:false };
export const multipartPolicy = { ...shared,app_id:'example-large',policy_id:'large',
  max_file_size_bytes:3*1024**3,multipart_enabled:true };
