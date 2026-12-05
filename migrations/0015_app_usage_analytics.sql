CREATE TABLE usage_analytics_start (singleton INTEGER PRIMARY KEY CHECK(singleton=1), started_at INTEGER NOT NULL);
INSERT INTO usage_analytics_start VALUES (1,unixepoch());

CREATE TABLE storage_usage_baseline (
  app_id TEXT NOT NULL, user_uuid TEXT NOT NULL, bytes INTEGER NOT NULL,
  PRIMARY KEY (app_id,user_uuid)
);
INSERT INTO storage_usage_baseline
SELECT app_id,user_uuid,SUM(bytes) FROM storage_allocation_projection WHERE bytes>0 GROUP BY app_id,user_uuid;

CREATE TABLE storage_usage_hours (
  app_id TEXT NOT NULL, bucket INTEGER NOT NULL, user_uuid TEXT NOT NULL,
  uploaded_bytes INTEGER NOT NULL, released_bytes INTEGER NOT NULL, delta_bytes INTEGER NOT NULL,
  PRIMARY KEY (app_id,bucket,user_uuid)
);
CREATE TRIGGER storage_usage_count_created AFTER INSERT ON storage_allocation_projection WHEN NEW.bytes>0
BEGIN
  INSERT INTO storage_usage_hours VALUES (NEW.app_id,(unixepoch()/3600)*3600,NEW.user_uuid,NEW.bytes,0,NEW.bytes)
  ON CONFLICT(app_id,bucket,user_uuid) DO UPDATE SET
    uploaded_bytes=uploaded_bytes+excluded.uploaded_bytes,delta_bytes=delta_bytes+excluded.delta_bytes;
END;
CREATE TRIGGER storage_usage_count_changed AFTER UPDATE ON storage_allocation_projection
WHEN NEW.sequence>OLD.sequence AND (NEW.bytes<>OLD.bytes OR NEW.generation<>OLD.generation)
BEGIN
  INSERT INTO storage_usage_hours VALUES (NEW.app_id,(unixepoch()/3600)*3600,NEW.user_uuid,NEW.bytes,OLD.bytes,NEW.bytes-OLD.bytes)
  ON CONFLICT(app_id,bucket,user_uuid) DO UPDATE SET uploaded_bytes=uploaded_bytes+excluded.uploaded_bytes,
    released_bytes=released_bytes+excluded.released_bytes,delta_bytes=delta_bytes+excluded.delta_bytes;
END;

CREATE TABLE ai_usage_facts (
  app_id TEXT NOT NULL, user_uuid TEXT NOT NULL, operation_id TEXT NOT NULL, model_code TEXT NOT NULL,
  recorded_at INTEGER NOT NULL, result TEXT NOT NULL CHECK(result IN ('succeeded','failed','unknown')),
  input_tokens INTEGER, output_tokens INTEGER, cached_tokens INTEGER, thinking_tokens INTEGER, total_tokens INTEGER, billed_units INTEGER,
  PRIMARY KEY(app_id,user_uuid,operation_id)
);
CREATE TABLE ai_usage_hours (
  app_id TEXT NOT NULL, bucket INTEGER NOT NULL, user_uuid TEXT NOT NULL, model_code TEXT NOT NULL,
  requests INTEGER NOT NULL, succeeded INTEGER NOT NULL, failed INTEGER NOT NULL, unknown INTEGER NOT NULL,
  input_tokens INTEGER, output_tokens INTEGER, cached_tokens INTEGER, thinking_tokens INTEGER, total_tokens INTEGER, billed_units INTEGER,
  PRIMARY KEY(app_id,bucket,user_uuid,model_code)
);
CREATE TRIGGER ai_usage_count_once AFTER INSERT ON ai_usage_facts
BEGIN
  INSERT INTO ai_usage_hours VALUES (NEW.app_id,(NEW.recorded_at/3600)*3600,NEW.user_uuid,NEW.model_code,
    1,NEW.result='succeeded',NEW.result='failed',NEW.result='unknown',NEW.input_tokens,NEW.output_tokens,
    NEW.cached_tokens,NEW.thinking_tokens,NEW.total_tokens,NEW.billed_units)
  ON CONFLICT(app_id,bucket,user_uuid,model_code) DO UPDATE SET
    requests=requests+1,succeeded=succeeded+excluded.succeeded,failed=failed+excluded.failed,unknown=unknown+excluded.unknown,
    input_tokens=CASE WHEN excluded.input_tokens IS NULL THEN input_tokens ELSE COALESCE(input_tokens,0)+excluded.input_tokens END,
    output_tokens=CASE WHEN excluded.output_tokens IS NULL THEN output_tokens ELSE COALESCE(output_tokens,0)+excluded.output_tokens END,
    cached_tokens=CASE WHEN excluded.cached_tokens IS NULL THEN cached_tokens ELSE COALESCE(cached_tokens,0)+excluded.cached_tokens END,
    thinking_tokens=CASE WHEN excluded.thinking_tokens IS NULL THEN thinking_tokens ELSE COALESCE(thinking_tokens,0)+excluded.thinking_tokens END,
    total_tokens=CASE WHEN excluded.total_tokens IS NULL THEN total_tokens ELSE COALESCE(total_tokens,0)+excluded.total_tokens END,
    billed_units=CASE WHEN excluded.billed_units IS NULL THEN billed_units ELSE COALESCE(billed_units,0)+excluded.billed_units END;
END;
