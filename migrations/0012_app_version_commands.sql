ALTER TABLE registered_apps ADD COLUMN registry_operation_id TEXT;

CREATE TABLE billing_app_version_commands (
  operation_id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
  revision INTEGER NOT NULL CHECK(revision>0),
  config_json TEXT NOT NULL CHECK(json_valid(config_json)),
  applied_at INTEGER NOT NULL DEFAULT(unixepoch()),
  UNIQUE(app_id,revision)
);

CREATE TABLE app_catalog_configuration_tasks (
  app_id TEXT NOT NULL REFERENCES registered_apps(app_id),
  task_type TEXT NOT NULL CHECK(task_type IN ('lifetime','custom')),
  revision INTEGER NOT NULL CHECK(revision>0),
  state TEXT NOT NULL CHECK(state IN ('configuration_required','retired')),
  updated_at INTEGER NOT NULL DEFAULT(unixepoch()),
  PRIMARY KEY(app_id,task_type)
);
