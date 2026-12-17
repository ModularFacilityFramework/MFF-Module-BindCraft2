-- This module's own tables. No migrations, ever - this file is the single
-- source of truth for this module's schema, edited directly (same rule as
-- mff-core's own App_backend/install/schema.sql). Every table MUST be
-- prefixed with module.manifest.json's tablePrefix ("bindcraft2_").
--
-- Imported by mff-core's own moduleDatabaseProvisioner.js, against this
-- module's own dedicated database (mff_module_<id>) created for it at
-- Install/Update time - see backend/config/database.js's header comment and
-- mff-core's docs/MFF-Core_module-database-provisioning.md.

-- One row per BindCraft2 campaign a user has sent (or tried to send) to Slurm.
-- Everything BindCraft2 itself writes (trajectories, ranked designs, summary,
-- campaign_metadata.json) stays in the run folder on disk and is read from
-- there; this table holds only what the module needs to find, list and
-- control the run.
CREATE TABLE IF NOT EXISTS bindcraft2_runs (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  owner_id BIGINT NOT NULL,
  -- Per-owner sequential number (1, 2, 3, ...), shown as "B<run_number>" and
  -- used to name the run folder <workspace>/module-BindCraft2/B<n>-<name>.
  run_number INT NOT NULL,
  -- The campaign name the user typed (letters, digits, - and _), also the
  -- campaign_name in the settings file and the Slurm job name "bc2-<name>".
  name VARCHAR(64) NOT NULL,
  output_dir VARCHAR(1024) NOT NULL,
  -- Slurm's own job-state words, passed through, plus 'NOT_SENT' for a run
  -- that could not be handed to Slurm (see failure_reason). Free-form, not
  -- ENUM: the Slurm module owns this vocabulary.
  status VARCHAR(24) NOT NULL DEFAULT 'NOT_SENT',
  slurm_job_id BIGINT NULL,
  -- The settings file exactly as written to the run folder, and the command
  -- line the job runs, so the run detail shows what ran even if the folder
  -- is gone.
  settings_json MEDIUMTEXT NOT NULL,
  command_line TEXT NOT NULL,
  note TEXT NULL,
  -- Shown in the Runs table (plain text, from the same form).
  modality VARCHAR(255) NOT NULL DEFAULT '',
  target_label VARCHAR(255) NOT NULL DEFAULT '',
  requested_designs INT NULL,
  max_trajectories INT NULL,
  -- Last progress read from the run folder (accepted designs, trajectories
  -- spent), kept so the list can show it without reading every folder.
  accepted_designs INT NULL,
  trajectories INT NULL,
  failure_reason TEXT NULL,
  exit_code INT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  submitted_at DATETIME(3) NULL,
  status_checked_at DATETIME(3) NULL,
  KEY idx_owner_id (owner_id),
  UNIQUE KEY uniq_owner_run_number (owner_id, run_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- The module's Setup page: one row per setting (the folders of the BindCraft2
-- installation). updated_by is the person who saved it, NULL for the value the
-- module saved by itself the first time it started.
CREATE TABLE IF NOT EXISTS bindcraft2_settings (
  setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
  setting_value VARCHAR(1024) NOT NULL,
  updated_by BIGINT NULL,
  updated_at DATETIME(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
