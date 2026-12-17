# BindCraft2

An [MFF-core](../mff-core) feature module that runs [BindCraft2](https://github.com/PacesaLab/BindCraft2) design
campaigns on the facility's Slurm cluster. A person sets a campaign up in the browser, the module writes the
settings file and a Slurm script into a run folder in their own workspace, the Slurm module sends it to the GPU
partition, and the module reads the finished designs back for display. The module never designs anything itself: it
builds a settings file, calls the `bindcraft` command through Slurm, and shows the numbers BindCraft2 wrote.

## Pages

Declared in `module.manifest.json`, shown according to core's Access page (read or write per page).

- **New campaign** (`new`): target (a target shipped with the installed BindCraft2, or an uploaded PDB/mmCIF with
  chains and hotspots), modality, design properties, core profile, binder lengths, number of final designs, most
  trajectories, acceptance thresholds, per-metric filters, other settings (any setting the installed BindCraft2 lists),
  a run note. "Show the settings" shows the exact `settings.json`, `metadata.json`, command and Slurm script before
  anything is sent. The form is kept as a draft per user.
- **Runs** (`runs`): the person's campaigns with the Slurm state, progress (accepted designs of those wanted and
  trajectories spent), Cancel, Resubmit and Delete. The page lists only the person's own runs; no page pools every user's runs. An
  administrator or developer can open and act on another person's run (the routes accept its id). Opening a run shows its **detail**: ranked designs (sortable, all metrics, binder sequence to
  copy or download as FASTA, the `.cif`), campaign statistics (`summary.csv`), what ran (BindCraft2 version, source
  revision, checkpoint SHA-256 from `campaign_metadata.json`), the settings used, and the Slurm log.

Every date is shown day month year; every table has ascending and descending sort buttons; every page keeps its
state (tab, open run, filters, search, sort, open sections, shown columns, the draft) per user.

## How a campaign runs

- One run = one row in `bindcraft2_runs` and one folder `<user workspace>/module-BindCraft2/B<n>-<name>/` holding
  `submit.sh`, `settings.json`, `metadata.json` (author, run, note), an uploaded `target.pdb`/`target.cif`, then
  `slurm.out`, `slurm.err` and BindCraft2's own `campaign/` folder (`project_folder`).
- The job is sent through the Slurm module (`POST /external/jobs`, needs `slurm` >= 0.1.87, which lists this module as
  a caller) as the person who sends it, named `bc2-<name>`.
- The script asks for one GPU (`--gres=gpu:1` on partition `gpu`; on the MIG card Slurm hands out one 24 GB slice and
  sets `CUDA_VISIBLE_DEVICES`), activates the site's `bindcraft2` micromamba environment, sets `BINDCRAFT_WEIGHTS`,
  `BINDCRAFT_WORKERS_PER_GPU` and `JAX_COMPILATION_CACHE_DIR` (per-user cache folder, mode 700, under the shared cache root, with one subfolder per card name; the root is setgid+sticky), refuses to
  start if more than one GPU device is visible, and runs
  `bindcraft design settings.json --metadata metadata.json`.
- Resubmit sends the same folder again: BindCraft2's `resume` setting (on by default) continues from what the folder
  holds. The earlier attempt's logs are renamed `slurm.<job id>.out` / `.err`.
- The lists of targets, modalities, design properties, core profiles and settings are read from the installed
  BindCraft2 (`bindcraft design --list-*`, about 0.2 s each, no GPU) and cached for five minutes; descriptions,
  default thresholds and the example campaigns come from the installation's own `settings/` and `examples/` files.

## Structure

```
module.manifest.json            # id, label, version, tablePrefix, mountPath, pages, config keys
backend/index.js                # register(coreApi)
backend/routes/runsRoutes.js    # every route (catalog, preview, campaigns, runs, results, log, structure)
backend/services/
  config.js                     # site values (MODULE_BINDCRAFT2_*), with this site's defaults, validated
  catalog.js                    # what the installed BindCraft2 offers
  campaignBuilder.js            # THE one place a campaign is put together: form -> settings, metadata, flags
  scriptBuilder.js              # the Slurm script, with a hook for extra environment and arguments
  runResults.js                 # reads a run folder (ranked table, summary, provenance, log, structures)
  jobFiles.js                   # run folders: made new, read and removed without following links
  slurmClient.js, moduleCall.js # the Slurm module's /external API through coreApi.callModule
backend/db/schema.sql           # bindcraft2_runs (single source of truth, no migrations)
frontend/                       # index.js, components/ (Tab, NewCampaign, Runs, RunDetail), runText.js, dates.js
test/                           # node --test (npm test)
docs/                           # symlink to the shared documentation repo; never edited here
```

Left open on purpose (nothing is built for them yet; `campaignBuilder.js` and the script's hook are where they go):
whether campaigns use the central MSA store and genetic databases, whether a site ProteinMPNN replaces the weights
shipped with BindCraft2, and whether designed binders get their MSAs deposited centrally.

## Site settings

**Setup page** (a tab of the module, for people who hold the module's `setup` page in core's Access page; administrators and developers always): the five folders of the BindCraft2 installation on the server - the installation, the weights, the compile cache, the micromamba program and the micromamba folder. A save applies from the next campaign on, with no restart; campaigns already sent are not changed. Values are kept in the module's own table `bindcraft2_settings`.

Until a folder is saved there, today's value counts, and the first time the module starts with the Setup page it saves today's values itself (the one in core's `.env` as `MODULE_BINDCRAFT2_<KEY>` if there is one, else the value in `backend/services/legacyPaths.js`). That file is temporary: once every installation has done this it is deleted, and an unset folder is then shown as not set.

The other values are optional, set in core's `App_backend/.env` as `MODULE_BINDCRAFT2_<KEY>` (restart the backend):

| Key | Default |
|---|---|
| `ENV_NAME` | `bindcraft2` |
| `WORKERS_PER_GPU` | `1` |
| `PARTITION`, `CPUS_PER_TASK`, `MEMORY`, `TIME_LIMIT` | `gpu`, `8`, `64G`, `24:00:00` |

## Daily report

With core 0.1.379 or later the module adds its part to the daily report (area `prediction`): one sentence (campaigns finished, failed, running, waiting), four figures, the failed campaigns and the ones waiting very long for a GPU (12 hours or more) as items with a link, and a graph of campaigns sent per day. Code: `backend/services/dailyReport.js`, `backend/services/slurmStates.js`.

When the report is made it first asks Slurm once, read-only, for the state and end time of every campaign not yet finished. Core hands the report's `build` function a `jobStates` function for this (needs core 0.1.380 or later and the Slurm module 0.1.89 or later; it is null or absent otherwise). The answer is stored in `bindcraft2_runs` (the end time in `status_checked_at`), and finished and failed campaigns are counted by their real end time, so the report is right when nobody opened the Runs page. A job Slurm says was requeued or preempted is waiting again, never failed, and never "waited long". The person's own cancellations are not failures either.

If Slurm cannot be read, the report says so and does not count zero. If there is no way to ask (older core, Slurm not installed), the table is used as it is: a state recorded more than 6 hours ago is reported as "not looked at lately" instead of guessed at. A campaign that could not be sent to Slurm is not counted. An older core without `registerDailyReport` loads the module as before.

## Tests

```bash
nvm use
npm install
npm test
```

The pure parts (campaign builder, script builder, config, catalog, result readers, run-folder safety, frontend text
helpers, screen rules) run with `node --test`. `test/runsRoutes.test.js` drives the routes against a fake database
and needs `express` installed; without it that file is skipped.

## Installing into a real mff-core checkout

Full mechanism: `docs/MFF-Core_module-database-provisioning.md`. A fresh Install provisions this module's database and
user and writes `MODULE_BINDCRAFT2_DB_*` into `App_backend/.env` itself. This module requires `slurm`.
