// Everything this module needs from core comes through coreApi (passed into
// register() in ../index.js and down to here) - never via a relative require
// into an mff-core checkout. See docs/MFF-Core_module-core-api.md.
//
// A campaign is one run: a row in bindcraft2_runs and a folder
// <user workspace>/module-BindCraft2/B<n>-<name>/ holding submit.sh,
// settings.json, metadata.json (and an uploaded target structure) and, once it
// runs, slurm.out / slurm.err and BindCraft2's own campaign/ folder. The job goes
// to Slurm through the Slurm module, as the person who sends it.
const express = require('express');
const { pipeline } = require('stream/promises');
const { resolveConfig, ConfigError } = require('../services/config');
const { createCatalog } = require('../services/catalog');
const { buildCampaign, FieldError } = require('../services/campaignBuilder');
const { buildSubmitScript, commandLine, SETTINGS_FILE, METADATA_FILE, SUBMIT_FILE } = require('../services/scriptBuilder');
const slurmClient = require('../services/slurmClient');
const results = require('../services/runResults');
const { createJobFolder, writeJobFiles, renameJobFile, removeJobFolder, realJobDir } = require('../services/jobFiles');
const { TERMINAL_STATES, NOT_SENT, inFlight } = require('../services/jobStates');

const STAFF_ROLES = ['administrator', 'developer'];
const isStaff = user => Array.isArray(user && user.roles) && user.roles.some(role => STAFF_ROLES.includes(role));
// A state is read from Slurm again only when the stored one is older than this.
const STATUS_FRESH_MS = 5000;
const NO_FILE = ['ENOENT', 'ENOTDIR', 'ENOTFILE', 'EOUTSIDE'];
const LIST_COLUMNS = `id, owner_id, run_number, name, output_dir, status, slurm_job_id, note, modality, target_label,
  requested_designs, max_trajectories, accepted_designs, trajectories, failure_reason, exit_code, created_at, submitted_at`;

const jsonForLine = value => JSON.stringify(value, null, 2);

// The run folder of run number n of this person.
function runFolder(workspacePath, number, name) {
  return `${workspacePath}/module-BindCraft2/B${number}-${name}`.replace(/\/+/g, '/');
}

function problem(res, err, fallbackStatus = 500) {
  if (err instanceof FieldError) return res.status(400).json({ error: 'Invalid campaign', message: err.message });
  if (err instanceof ConfigError) return res.status(500).json({ error: 'BindCraft2 module configuration', message: err.message });
  if (err && NO_FILE.includes(err.code)) return res.status(404).json({ error: 'Not found', message: 'That file is not there.' });
  if (err && err.code === 'EBADNAME') return res.status(400).json({ error: 'Bad name', message: err.message });
  if (err && err.code === 'ETOOBIG') return res.status(413).json({ error: 'Too large', message: err.message });
  return res.status(fallbackStatus).json({ error: 'Request failed', message: err && err.message ? err.message : String(err) });
}

function sendTime(row) {
  return row.submitted_at || row.created_at;
}

module.exports = function buildRunsRouter(coreApi) {
  const router = express.Router();
  let config = null;
  let catalog = null;
  // The site's values are read when first needed (not at load): a value added to
  // core's .env is seen after the backend restarts, as for every module.
  const site = () => {
    if (!config) {
      config = resolveConfig(coreApi.getModuleConfig());
      catalog = createCatalog(config);
    }
    return { config, catalog };
  };
  const slurmFor = req => slurmClient.asCaller(coreApi, req.headers.authorization);

  async function ownerName(userId) {
    const users = await coreApi.listUsers();
    const found = users.find(u => u.id === userId);
    return found ? found.username : '';
  }

  // The run, if the caller may act on it: their own, or any for an
  // administrator or developer. Others' runs look like missing ones.
  async function actableRun(conn, req) {
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return null;
    const rows = isStaff(req.user)
      ? await conn.query('SELECT * FROM bindcraft2_runs WHERE id = ?', [id])
      : await conn.query('SELECT * FROM bindcraft2_runs WHERE id = ? AND owner_id = ?', [id, req.user.id]);
    return rows[0] || null;
  }

  // Reads progress off the run folder into the row.
  async function storeProgress(conn, run) {
    let progress = null;
    try {
      progress = await results.readProgress(run.output_dir);
    } catch (err) {
      progress = null;
    }
    if (!progress) return run;
    if (progress.accepted !== run.accepted_designs || progress.trajectories !== run.trajectories) {
      await conn.query('UPDATE bindcraft2_runs SET accepted_designs = ?, trajectories = ? WHERE id = ?', [progress.accepted, progress.trajectories, run.id]);
      return { ...run, accepted_designs: progress.accepted, trajectories: progress.trajectories };
    }
    return run;
  }

  // Slurm's state of a run, stored; progress read from the folder while it runs and
  // once more when it has ended. A run that ended badly gets the reason stored.
  async function refreshRun(req, conn, run) {
    if (!run.slurm_job_id || !inFlight(run.status)) return run;
    if (run.status_checked_at && Date.now() - new Date(run.status_checked_at).getTime() < STATUS_FRESH_MS) return run;
    const result = await slurmClient.getJobStatus(slurmFor(req), run.slurm_job_id);
    if (!result.success) return run;
    const state = result.state || run.status;
    const ended = TERMINAL_STATES.includes(state);
    let failure = null;
    if (ended && state !== 'COMPLETED') failure = await results.failureText(run.output_dir, result.exitCode).catch(() => null);
    const exitCode = ended && Number.isFinite(Number(result.exitCode)) ? Number(result.exitCode) : null;
    await conn.query(
      'UPDATE bindcraft2_runs SET status = ?, exit_code = ?, failure_reason = ?, status_checked_at = ? WHERE id = ?',
      [state, exitCode, failure || null, new Date(), run.id]
    );
    const updated = { ...run, status: state, exit_code: exitCode, failure_reason: failure || null, status_checked_at: new Date() };
    return storeProgress(conn, updated);
  }

  // Hands a run's job to Slurm and stores what came of it.
  async function sendRun(req, conn, run) {
    const result = await slurmClient.submitJob(slurmFor(req), { workDir: run.output_dir, jobName: `bc2-${run.name}` });
    if (!result.success) {
      const reason = result.unknown
        ? `The job may or may not be in the Slurm queue: no answer came back. Check your queue in Slurm before using Resubmit or Delete.\n${result.error}`
        : `Slurm did not take the job: ${result.error}`;
      await conn.query('UPDATE bindcraft2_runs SET status = ?, failure_reason = ?, exit_code = NULL WHERE id = ?', [NOT_SENT, reason, run.id]);
      return { ok: false, status: result.status || 502, run: { ...run, status: NOT_SENT, failure_reason: reason } };
    }
    const now = new Date();
    await conn.query(
      'UPDATE bindcraft2_runs SET status = ?, slurm_job_id = ?, submitted_at = ?, status_checked_at = NULL, failure_reason = NULL, exit_code = NULL WHERE id = ?',
      ['SUBMITTED', result.jobId, now, run.id]
    );
    return { ok: true, run: { ...run, status: 'SUBMITTED', slurm_job_id: result.jobId, submitted_at: now, failure_reason: null, exit_code: null } };
  }

  async function noteFailure(conn, run, message) {
    await conn.query('UPDATE bindcraft2_runs SET status = ?, failure_reason = ? WHERE id = ?', [NOT_SENT, message, run.id]);
    return { ...run, status: NOT_SENT, failure_reason: message };
  }

  const present = row => {
    const { settings_json: settings, command_line: command, ...rest } = row;
    return rest;
  };

  // GET /api/bindcraft2/catalog - what the installed BindCraft2 offers, and what a
  // campaign will ask Slurm for.
  router.get('/catalog', coreApi.authenticateToken, coreApi.requirePage(['new', 'runs']), async (req, res) => {
    try {
      const { config: c, catalog: cat } = site();
      let listed;
      try {
        listed = await cat.get();
      } catch (err) {
        return res.status(503).json({ error: 'BindCraft2 cannot be read', message: `The installed BindCraft2 could not be listed: ${err.stderr || err.message}` });
      }
      res.json({
        ...listed,
        resources: { partition: c.partition, cpusPerTask: c.cpusPerTask, memory: c.memory, timeLimit: c.timeLimit, gpus: 1, workersPerGpu: c.workersPerGpu }
      });
    } catch (err) {
      problem(res, err);
    }
  });

  // Builds a campaign for a person: used by the preview and by the real thing.
  async function assemble(req, body, runNumber) {
    const { config: c, catalog: cat } = site();
    const workspace = await coreApi.getUserWorkspacePath(req.user);
    if (!workspace.active) {
      const err = new Error('Workspace storage is not available for this account, so campaigns cannot be made. Ask an administrator to switch it on.');
      err.status = 503;
      throw err;
    }
    const listed = await cat.get();
    const name = body && typeof body.campaignName === 'string' ? body.campaignName.trim() : '';
    const runDir = runFolder(workspace.path, runNumber, name || 'campaign');
    const built = buildCampaign(body, listed, { runDir, runLabel: `B${runNumber}-${name}`, username: req.user.username });
    const script = buildSubmitScript({ jobName: `bc2-${built.summary.name}`, config: c, extraArguments: built.extraArguments });
    return { built, script, runDir };
  }

  const nextNumber = async (conn, ownerId) =>
    (await conn.query('SELECT COALESCE(MAX(run_number), 0) + 1 AS n FROM bindcraft2_runs WHERE owner_id = ?', [ownerId]))[0].n;

  // POST /api/bindcraft2/campaigns/preview - what a campaign would run: the settings
  // file, the metadata, the command and the Slurm script. Writes and sends nothing.
  router.post('/campaigns/preview', coreApi.authenticateToken, coreApi.requirePage('new'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const { built, script, runDir } = await assemble(req, req.body, await nextNumber(conn, req.user.id));
      res.json({
        runFolder: runDir,
        settingsJson: jsonForLine(built.settings),
        metadataJson: jsonForLine(built.metadata),
        command: commandLine(built.extraArguments),
        script,
        files: [SUBMIT_FILE, SETTINGS_FILE, METADATA_FILE, ...built.files.map(([name]) => name)]
      });
    } catch (err) {
      problem(res, err, err.status || 500);
    } finally {
      conn.release();
    }
  });

  // POST /api/bindcraft2/campaigns - makes the run folder and sends the job to Slurm.
  // A run that could not be sent still exists (status NOT_SENT, the reason on it) so
  // it can be resubmitted.
  router.post('/campaigns', coreApi.authenticateToken, coreApi.requirePage('new'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      let run = null;
      let made = null;
      for (let attempt = 0; attempt < 5 && !run; attempt += 1) {
        const number = await nextNumber(conn, req.user.id);
        made = await assemble(req, req.body, number);
        const { built, runDir } = made;
        try {
          const insert = await conn.query(
            `INSERT INTO bindcraft2_runs (owner_id, run_number, name, output_dir, status, settings_json, command_line, note,
               modality, target_label, requested_designs, max_trajectories, created_at)
             VALUES (?, ?, ?, ?, 'NOT_SENT', ?, ?, ?, ?, ?, ?, ?, ?)`,
            [req.user.id, number, built.summary.name, runDir, jsonForLine(built.settings), commandLine(built.extraArguments), built.note || null,
              built.summary.modality, built.summary.targetLabel, built.summary.requestedDesigns, built.summary.maxTrajectories, new Date()]
          );
          run = (await conn.query('SELECT * FROM bindcraft2_runs WHERE id = ?', [insert.insertId]))[0];
        } catch (err) {
          if (err.code !== 'ER_DUP_ENTRY') throw err;
        }
      }
      if (!run) return res.status(409).json({ error: 'Busy', message: 'Another campaign was made at the same moment. Try again.' });

      const { built, script } = made;
      try {
        await createJobFolder(run.output_dir, [
          [SUBMIT_FILE, script],
          [SETTINGS_FILE, jsonForLine(built.settings)],
          [METADATA_FILE, jsonForLine(built.metadata)],
          ...built.files
        ]);
      } catch (err) {
        const failed = await noteFailure(conn, run, `The run folder could not be made: ${err.message.replace(/\/proc\/self\/fd\/\d+/g, '<run folder>')}`);
        return res.status(502).json({ error: 'Campaign made but not sent', message: failed.failure_reason, run: present(failed) });
      }
      const sent = await sendRun(req, conn, run);
      if (!sent.ok) return res.status(sent.status >= 400 && sent.status < 600 ? sent.status : 502).json({ error: 'Campaign made but not sent', message: sent.run.failure_reason, run: present(sent.run) });
      res.status(201).json(present(sent.run));
    } catch (err) {
      problem(res, err, err.status || 500);
    } finally {
      conn.release();
    }
  });

  // GET /api/bindcraft2/runs - the caller's own runs; ?scope=all for an
  // administrator or developer: every user's.
  router.get('/runs', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const all = req.query.scope === 'all' && isStaff(req.user);
      const rows = all
        ? await conn.query(`SELECT ${LIST_COLUMNS} FROM bindcraft2_runs ORDER BY id DESC LIMIT 2000`)
        : await conn.query(`SELECT ${LIST_COLUMNS} FROM bindcraft2_runs WHERE owner_id = ? ORDER BY id DESC LIMIT 2000`, [req.user.id]);
      const refreshed = [];
      // every run still with Slurm is read again; the others stay as stored
      const live = rows.filter(r => inFlight(r.status)).slice(0, 40);
      const byId = new Map(live.map(r => [r.id, r]));
      await Promise.all(live.map(async r => {
        const full = (await conn.query('SELECT * FROM bindcraft2_runs WHERE id = ?', [r.id]))[0];
        if (!full) return;
        const fresh = await refreshRun(req, conn, await storeProgress(conn, full));
        byId.set(r.id, fresh);
      }));
      const users = all ? await coreApi.listUsers() : [];
      const names = new Map(users.map(u => [u.id, u.username]));
      for (const row of rows) {
        const row2 = byId.has(row.id) ? present(byId.get(row.id)) : row;
        refreshed.push({ ...row2, ...(all ? { owner_name: names.get(row.owner_id) || '' } : {}) });
      }
      res.json({ runs: refreshed, scope: all ? 'all' : 'own', canSeeAll: isStaff(req.user) });
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // GET /api/bindcraft2/runs/:id - one run, with the settings file and the
  // command it ran.
  router.get('/runs/:id', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      let run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      run = await refreshRun(req, conn, await storeProgress(conn, run));
      const progress = await results.readProgress(run.output_dir).catch(() => null);
      res.json({ ...run, sent_at: sendTime(run), owner_name: await ownerName(run.owner_id), rejections: progress ? progress.rejections : null });
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // GET /api/bindcraft2/runs/:id/results - the ranked designs, the campaign
  // statistics (summary.csv), the provenance records and the structure files.
  router.get('/runs/:id/results', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      const [designs, summary, provenance, structures] = await Promise.all([
        results.readRanked(run.output_dir).catch(err => (NO_FILE.includes(err.code) ? null : Promise.reject(err))),
        results.readSummary(run.output_dir).catch(() => null),
        results.readProvenance(run.output_dir).catch(() => []),
        results.listStructures(run.output_dir).catch(() => [])
      ]);
      res.json({
        designs: designs || { columns: [], rows: [] },
        summary: summary || { columns: [], rows: [] },
        provenance,
        structures
      });
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // GET /api/bindcraft2/runs/:id/settings - the settings file and command the run was made with.
  router.get('/runs/:id/settings', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      res.json({ settingsJson: run.settings_json || '', command: run.command_line || '' });
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // GET /api/bindcraft2/runs/:id/log?stream=out|err - the end of slurm.out or slurm.err.
  router.get('/runs/:id/log', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      res.json(await results.readLogTail(run.output_dir, req.query.stream === 'err' ? 'err' : 'out'));
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // GET /api/bindcraft2/runs/:id/structure?file=<design>.cif - one accepted structure.
  router.get('/runs/:id/structure', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    let opened = null;
    try {
      const run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      const file = String(req.query.file || '');
      opened = await results.openStructure(run.output_dir, file);
      res.setHeader('Content-Type', 'chemical/x-cif');
      res.setHeader('Content-Disposition', `attachment; filename="${file}"`);
      res.setHeader('Content-Length', opened.stat.size);
      const stream = opened.handle.createReadStream({ autoClose: true });
      opened = null;
      await pipeline(stream, res);
    } catch (err) {
      if (opened) await opened.handle.close().catch(() => {});
      if (!res.headersSent) problem(res, err);
      else res.destroy();
    } finally {
      conn.release();
    }
  });

  // POST /api/bindcraft2/runs/:id/resubmit - sends the same run again, into the same
  // folder. BindCraft2 carries on from what the folder already holds (its "resume"
  // setting is on by default), so a stopped campaign continues.
  router.post('/runs/:id/resubmit', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      let run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      run = await refreshRun(req, conn, run);
      if (inFlight(run.status)) return res.status(409).json({ error: 'Run is still with Slurm', message: 'This run is still with Slurm. Cancel it first.' });
      try {
        await realJobDir(run.output_dir);
      } catch (err) {
        return res.status(409).json({ error: 'Run folder is gone', message: 'The folder of this run is not there any more, so it cannot be sent again. Start a new campaign.' });
      }
      const { config: c } = site();
      // the earlier attempt's logs stay beside the new ones
      if (run.slurm_job_id) {
        await renameJobFile(run.output_dir, 'slurm.out', `slurm.${run.slurm_job_id}.out`);
        await renameJobFile(run.output_dir, 'slurm.err', `slurm.${run.slurm_job_id}.err`);
      }
      await writeJobFiles(run.output_dir, [[SUBMIT_FILE, buildSubmitScript({ jobName: `bc2-${run.name}`, config: c })]]);
      const sent = await sendRun(req, conn, run);
      if (!sent.ok) return res.status(sent.status >= 400 && sent.status < 600 ? sent.status : 502).json({ error: 'Run not sent', message: sent.run.failure_reason, run: present(sent.run) });
      res.json(present(sent.run));
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // POST /api/bindcraft2/runs/:id/cancel
  router.post('/runs/:id/cancel', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      if (!run.slurm_job_id || !inFlight(run.status)) return res.status(409).json({ error: 'Nothing to cancel', message: 'This run is not with Slurm.' });
      const result = await slurmClient.cancelJob(slurmFor(req), run.slurm_job_id);
      if (!result.success) return res.status(result.status >= 400 && result.status < 600 ? result.status : 502).json({ error: 'Failed to cancel', message: result.error });
      await conn.query('UPDATE bindcraft2_runs SET status = ?, status_checked_at = NULL WHERE id = ?', [result.state, run.id]);
      const fresh = (await conn.query('SELECT * FROM bindcraft2_runs WHERE id = ?', [run.id]))[0];
      res.json(present(await storeProgress(conn, fresh)));
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  // DELETE /api/bindcraft2/runs/:id - removes the run folder and the run. Permanent;
  // refused while the run is with Slurm. The folder goes first: if that fails the run
  // stays, so Delete can be tried again.
  router.delete('/runs/:id', coreApi.authenticateToken, coreApi.requirePage('runs'), async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      let run = await actableRun(conn, req);
      if (!run) return res.status(404).json({ error: 'Run not found' });
      run = await refreshRun(req, conn, run);
      if (inFlight(run.status)) return res.status(409).json({ error: 'Run is still with Slurm', message: 'This run is still with Slurm. Cancel it first.' });
      try {
        await removeJobFolder(run.output_dir);
      } catch (err) {
        return res.status(502).json({ error: 'Failed to delete the run folder', message: err.message });
      }
      await conn.query('DELETE FROM bindcraft2_runs WHERE id = ?', [run.id]);
      res.json({ success: true });
    } catch (err) {
      problem(res, err);
    } finally {
      conn.release();
    }
  });

  return router;
};
