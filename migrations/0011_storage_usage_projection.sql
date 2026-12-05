CREATE TABLE storage_allocation_projection (
    user_uuid TEXT NOT NULL,
    app_id TEXT NOT NULL,
    object_id TEXT NOT NULL,
    generation INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    sequence INTEGER NOT NULL,
    observed_at INTEGER NOT NULL,
    PRIMARY KEY(user_uuid,app_id,object_id)
);
CREATE INDEX storage_allocation_projection_app ON storage_allocation_projection(app_id,user_uuid);

INSERT INTO storage_allocation_projection(user_uuid,app_id,object_id,generation,bytes,sequence,observed_at)
SELECT user_uuid,app_id,object_id,generation,bytes,sequence,occurred_at FROM (
    SELECT user_uuid,json_extract(payload,'$.app') AS app_id,json_extract(payload,'$.object_id') AS object_id,
      json_extract(payload,'$.generation') AS generation,
      CASE WHEN kind='storage_removed' THEN 0 ELSE json_extract(payload,'$.bytes') END AS bytes,
      sequence,occurred_at,
      ROW_NUMBER() OVER(PARTITION BY user_uuid,json_extract(payload,'$.app'),json_extract(payload,'$.object_id')
        ORDER BY sequence DESC) AS rank
    FROM quota_usage_events WHERE kind IN ('storage_committed','storage_removed')
      AND json_type(payload,'$.app')='text' AND json_type(payload,'$.object_id')='text'
      AND json_type(payload,'$.generation')='integer'
      AND (kind='storage_removed' OR json_type(payload,'$.bytes')='integer')
) WHERE rank=1;

CREATE TABLE storage_threshold_state (
    user_uuid TEXT NOT NULL,
    percent INTEGER NOT NULL,
    above INTEGER NOT NULL CHECK(above IN (0,1)),
    sequence INTEGER NOT NULL,
    PRIMARY KEY(user_uuid,percent)
);
