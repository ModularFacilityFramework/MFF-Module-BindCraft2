// The routes, driven over HTTP against a fake core (users, workspace, Slurm
// module) and a small in-memory stand-in for the runs table. Needs `express`
// (npm install); without it this file is skipped. It cannot show that the real
// SQL is accepted by MariaDB: that is checked only by installing the module.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');

let express = null;
try { express = require('express'); } catch (err) { express = null; }
const skip = !express && 'express is not installed';

const USERS = {
  ann: { id: 5, username: 'ann', roles: [] },
  bob: { id: 6, username: 'bob', roles: [] },
  root: { id: 1, username: 'root', roles: ['administrator'] }
};

// The few statements the routes use, understood just well enough.
function fakePool() {
  const rows = [];
  const settings = {};
  let nextId = 1;
  const clone = r => ({ ...r });
  const query = async (sql, params = []) => {
    sql = sql.replace(/\s+/g, ' ').trim();
    let m;
    if (/^SELECT COALESCE\(MAX\(run_number\)/.test(sql)) {
      return [{ n: Math.max(0, ...rows.filter(r => r.owner_id === params[0]).map(r => r.run_number)) + 1 }];
    }
    if ((m = /^INSERT INTO bindcraft2_runs \((.+?)\) VALUES \((.+)\)$/.exec(sql))) {
      const columns = m[1].split(',').map(c => c.trim());
      const values = m[2].split(',').map(v => v.trim());
      let p = 0;
      const row = Object.fromEntries(columns.map((c, i) => [c, values[i] === '?' ? params[p++] : values[i].replace(/^'|'$/g, '')]));
      if (rows.some(r => r.owner_id === row.owner_id && r.run_number === row.run_number)) throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
      Object.assign(row, { id: nextId++, slurm_job_id: null, accepted_designs: null, trajectories: null, failure_reason: null, exit_code: null, submitted_at: null, status_checked_at: null });
      rows.push(row);
      return { insertId: row.id };
    }
    if ((m = /^SELECT (.+) FROM bindcraft2_runs WHERE id = \?( AND owner_id = \?)?$/.exec(sql))) {
      return rows.filter(r => r.id === params[0] && (!m[2] || r.owner_id === params[1])).map(clone);
    }
    if ((m = /^SELECT .+ FROM bindcraft2_runs( WHERE owner_id = \?)? ORDER BY id DESC LIMIT 2000$/.exec(sql))) {
      return rows.filter(r => !m[1] || r.owner_id === params[0]).sort((a, b) => b.id - a.id).map(clone);
    }
    if ((m = /^UPDATE bindcraft2_runs SET (.+) WHERE id = \?$/.exec(sql))) {
      const sets = m[1].split(',').map(c => c.split('=').map(x => x.trim()));
      const marks = sets.filter(([, v]) => v === '?').length;
      const row = rows.find(r => r.id === params[marks]);
      let p = 0;
      for (const [column, value] of sets) row[column] = value === '?' ? params[p++] : (value === 'NULL' ? null : value);
      return { affectedRows: 1 };
    }
    if (/^DELETE FROM bindcraft2_runs WHERE id = \?$/.test(sql)) {
      const at = rows.findIndex(r => r.id === params[0]);
      if (at >= 0) rows.splice(at, 1);
      return { affectedRows: 1 };
    }
    if (/^SELECT setting_key, setting_value FROM bindcraft2_settings$/.test(sql)) {
      return Object.entries(settings).map(([setting_key, v]) => ({ setting_key, setting_value: v.value }));
    }
    if (/^INSERT INTO bindcraft2_settings .* ON DUPLICATE KEY UPDATE/.test(sql)) {
      settings[params[0]] = { value: params[1], by: params[2] };
      return { affectedRows: 1 };
    }
    throw new Error(`the fake table does not understand: ${sql}`);
  };
  return { rows, settings, getConnection: async () => ({ query, release() {} }) };
}

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bc2-routes-'));
  const install = path.join(dir, 'install');
  await fs.mkdir(path.join(install, 'settings', 'core'), { recursive: true });
  await fs.writeFile(path.join(install, 'settings', 'core', 'default.json'), JSON.stringify({ min_iptm_final: 0.7, resume: true }));
  const mamba = path.join(dir, 'micromamba');
  await fs.writeFile(mamba, `#!/bin/bash
case "$*" in
  *--list-targets) echo hPDL1;;
  *--list-modalities) printf 'binder\\nVHH\\n';;
  *--list-properties) echo humanize;;
  *--list-core) echo fast;;
  *--list-settings) printf 'resume\\nseed_offset\\n';;
esac
`, { mode: 0o755 });

  const slurm = { jobs: {}, submitted: [], next: 101, refuse: null };
  const pool = fakePool();
  const coreApi = {
    pool,
    getModuleConfig: () => ({ INSTALL_DIR: install, MAMBA_EXE: mamba }),
    authenticateToken: (req, res, next) => {
      req.user = USERS[req.headers['x-test-user']];
      return req.user ? next() : res.status(401).json({ error: 'no' });
    },
    requirePage: () => (req, res, next) => next(),
    getUserWorkspacePath: async user => ({ active: true, path: path.join(dir, 'ws', String(user.id)), reason: null }),
    listUsers: async () => Object.values(USERS),
    callModule: async (token, moduleId, method, p, opts) => {
      assert.strictEqual(moduleId, 'slurm');
      if (method === 'POST' && p === '/external/jobs') {
        if (slurm.refuse) return slurm.refuse;
        const jobId = String(slurm.next++);
        slurm.jobs[jobId] = { state: 'PENDING' };
        slurm.submitted.push({ user: token, ...opts.body });
        return { ok: true, status: 200, data: { jobId } };
      }
      let m = /^\/external\/jobs\/(\d+)$/.exec(p);
      if (method === 'GET' && m) return { ok: true, status: 200, data: { ...slurm.jobs[m[1]], exitCode: slurm.jobs[m[1]].exitCode } };
      m = /^\/external\/jobs\/(\d+)\/cancel$/.exec(p);
      if (method === 'POST' && m) {
        const job = slurm.jobs[m[1]];
        if (!['PENDING', 'RUNNING'].includes(job.state)) return { ok: false, status: 409, data: { error: 'Job already finished', state: job.state }, error: 'Job already finished' };
        job.state = 'CANCELLED';
        return { ok: true, status: 200, data: { state: 'CANCELLED' } };
      }
      return { ok: false, status: 404, data: null, error: 'unknown' };
    }
  };
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/bindcraft2', require('../backend/routes/runsRoutes')(coreApi));
  app.use('/api/bindcraft2', require('../backend/routes/settingsRoutes')(coreApi));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}/api/bindcraft2`;
  const call = async (who, method, url, body) => {
    const res = await fetch(base + url, { method, headers: { 'x-test-user': who, 'content-type': 'application/json', authorization: `Bearer ${who}` }, body: body ? JSON.stringify(body) : undefined });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : await res.text() };
  };
  return { dir, slurm, pool, coreApi, call, done: async () => { await new Promise(r => server.close(r)); await fs.rm(dir, { recursive: true, force: true }); } };
}

const form = { campaignName: 'pdl1', modalities: ['binder'], targetMode: 'shipped', shippedTargets: ['hPDL1'], numberOfFinalDesigns: '3', note: 'a note' };

test('the catalog is read from the installation', { skip }, async () => {
  const s = await setup();
  try {
    const r = await s.call('ann', 'GET', '/catalog');
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.modalities.map(m => m.name), ['binder', 'VHH']);
    assert.deepStrictEqual(r.body.resources, { partition: 'gpu', cpusPerTask: 8, memory: '64G', timeLimit: '24:00:00', gpus: 1, workersPerGpu: 1 });
  } finally { await s.done(); }
});

test('a campaign is previewed, then made as a run folder and sent to Slurm as the person', { skip }, async () => {
  const s = await setup();
  try {
    const bad = await s.call('ann', 'POST', '/campaigns/preview', { ...form, modalities: ['nope'] });
    assert.strictEqual(bad.status, 400);
    const preview = await s.call('ann', 'POST', '/campaigns/preview', form);
    assert.strictEqual(preview.status, 200);
    assert.match(preview.body.runFolder, /\/ws\/5\/module-BindCraft2\/B1-pdl1$/);
    assert.strictEqual(JSON.parse(preview.body.settingsJson).target, 'hPDL1');
    assert.strictEqual(s.pool.rows.length, 0, 'a preview writes nothing');

    const made = await s.call('ann', 'POST', '/campaigns', form);
    assert.strictEqual(made.status, 201, JSON.stringify(made.body));
    assert.strictEqual(made.body.status, 'SUBMITTED');
    assert.strictEqual(made.body.slurm_job_id, '101');
    assert.strictEqual(made.body.settings_json, undefined, 'the settings are not in the list rows');
    const dir = path.join(s.dir, 'ws', '5', 'module-BindCraft2', 'B1-pdl1');
    for (const file of ['submit.sh', 'settings.json', 'metadata.json']) assert.ok((await fs.stat(path.join(dir, file))).isFile());
    assert.deepStrictEqual(JSON.parse(await fs.readFile(path.join(dir, 'metadata.json'), 'utf8')), { author: 'ann', run: 'B1-pdl1', run_note: 'a note' });
    assert.deepStrictEqual(s.slurm.submitted, [{ user: 'Bearer ann', workDir: dir, jobName: 'bc2-pdl1' }]);
    // the second one gets the next number
    const second = await s.call('ann', 'POST', '/campaigns', { ...form, campaignName: 'other' });
    assert.strictEqual(second.body.run_number, 2);
  } finally { await s.done(); }
});

test('people see their own runs; administrators see and act on everybody\'s', { skip }, async () => {
  const s = await setup();
  try {
    const made = (await s.call('ann', 'POST', '/campaigns', form)).body;
    assert.strictEqual((await s.call('ann', 'GET', '/runs')).body.runs.length, 1);
    assert.strictEqual((await s.call('bob', 'GET', '/runs')).body.runs.length, 0);
    assert.strictEqual((await s.call('bob', 'GET', '/runs?scope=all')).body.runs.length, 0, 'there is no combined list');
    for (const [method, url] of [['GET', ''], ['GET', '/results'], ['GET', '/log'], ['GET', '/settings'], ['POST', '/cancel'], ['POST', '/resubmit'], ['DELETE', '']]) {
      assert.strictEqual((await s.call('bob', method, `/runs/${made.id}${url}`)).status, 404, `${method} ${url}`);
    }
    assert.strictEqual((await s.call('root', 'GET', '/runs?scope=all')).body.runs.length, 0, 'no combined list, not even for staff');
    // staff can still open and act on a person's run by going to it
    assert.strictEqual((await s.call('root', 'GET', `/runs/${made.id}`)).body.owner_name, 'ann');
    assert.strictEqual((await s.call('root', 'GET', `/runs/${made.id}/results`)).status, 200);
    assert.strictEqual((await s.call('root', 'POST', `/runs/${made.id}/cancel`)).status, 200);
  } finally { await s.done(); }
});

test('state and progress follow Slurm and the campaign folder; results are read from it', { skip }, async () => {
  const s = await setup();
  try {
    const made = (await s.call('ann', 'POST', '/campaigns', form)).body;
    const dir = made.output_dir;
    s.slurm.jobs['101'].state = 'RUNNING';
    const running = (await s.call('ann', 'GET', `/runs/${made.id}`)).body;
    assert.strictEqual(running.status, 'RUNNING');

    await fs.mkdir(path.join(dir, 'campaign', '3_Ranked'), { recursive: true });
    await fs.writeFile(path.join(dir, 'campaign', '.campaign_state.json'), JSON.stringify({ accepted: 2, trajectories: 31, rejections: { terminated: { mpnn: 4 } } }));
    await fs.writeFile(path.join(dir, 'campaign', '3_Ranked', '!_Ranked.csv'), 'rank,design,Binder_Sequence,i_pTM\n1,d_seq0,MKV,0.9\n');
    await fs.writeFile(path.join(dir, 'campaign', '3_Ranked', 'd_seq0.cif'), 'data_d\n');
    await fs.writeFile(path.join(dir, 'slurm.out'), 'hello log\n');
    s.pool.rows[0].status_checked_at = null;
    const again = (await s.call('ann', 'GET', `/runs/${made.id}`)).body;
    assert.deepStrictEqual([again.accepted_designs, again.trajectories], [2, 31]);
    assert.deepStrictEqual(again.rejections, { terminated: { mpnn: 4 } });

    const results = (await s.call('ann', 'GET', `/runs/${made.id}/results`)).body;
    assert.strictEqual(results.designs.rows[0].i_pTM, 0.9);
    assert.deepStrictEqual(results.structures, ['d_seq0.cif']);
    assert.strictEqual((await s.call('ann', 'GET', `/runs/${made.id}/log?stream=out`)).body.text, 'hello log\n');
    assert.strictEqual((await s.call('ann', 'GET', `/runs/${made.id}/structure?file=d_seq0.cif`)).body, 'data_d\n');
    assert.strictEqual((await s.call('ann', 'GET', `/runs/${made.id}/structure?file=..%2F..%2Fsubmit.sh`)).status, 400);
    assert.strictEqual((await s.call('ann', 'GET', `/runs/${made.id}/structure?file=nothere.cif`)).status, 404);
    assert.match((await s.call('ann', 'GET', `/runs/${made.id}/settings`)).body.settingsJson, /"campaign_name": "pdl1"/);

    // it fails: the reason is stored from slurm.err
    await fs.writeFile(path.join(dir, 'slurm.err'), 'Traceback\nboom\n');
    s.slurm.jobs['101'] = { state: 'FAILED', exitCode: 1 };
    s.pool.rows[0].status_checked_at = null;
    const failed = (await s.call('ann', 'GET', `/runs/${made.id}`)).body;
    assert.strictEqual(failed.status, 'FAILED');
    assert.strictEqual(failed.exit_code, 1);
    assert.match(failed.failure_reason, /Exit code 1\.\nTraceback\nboom/);
  } finally { await s.done(); }
});

test('resubmit sends the same folder again, keeping the earlier logs; cancel and delete follow the state', { skip }, async () => {
  const s = await setup();
  try {
    const made = (await s.call('ann', 'POST', '/campaigns', form)).body;
    const dir = made.output_dir;
    assert.strictEqual((await s.call('ann', 'POST', `/runs/${made.id}/resubmit`)).status, 409, 'still with Slurm');
    assert.strictEqual((await s.call('ann', 'DELETE', `/runs/${made.id}`)).status, 409, 'still with Slurm');
    s.slurm.jobs['101'].state = 'TIMEOUT';
    s.pool.rows[0].status_checked_at = null;
    // cancelling a job that already ended is not an error: the run shows how it ended
    assert.strictEqual((await s.call('ann', 'POST', `/runs/${made.id}/cancel`)).body.status, 'TIMEOUT');
    await fs.writeFile(path.join(dir, 'slurm.out'), 'first attempt\n');
    const again = await s.call('ann', 'POST', `/runs/${made.id}/resubmit`);
    assert.strictEqual(again.status, 200);
    assert.strictEqual(again.body.slurm_job_id, '102');
    assert.strictEqual(await fs.readFile(path.join(dir, 'slurm.101.out'), 'utf8'), 'first attempt\n');
    assert.strictEqual(s.slurm.submitted[1].workDir, dir);
    assert.strictEqual((await s.call('ann', 'POST', `/runs/${made.id}/cancel`)).body.status, 'CANCELLED');
    assert.strictEqual((await s.call('ann', 'DELETE', `/runs/${made.id}`)).status, 200);
    await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
    assert.strictEqual(s.pool.rows.length, 0);
  } finally { await s.done(); }
});

test('a campaign Slurm refuses is kept as "not sent" with the reason, and can be sent again', { skip }, async () => {
  const s = await setup();
  try {
    s.slurm.refuse = { ok: false, status: 403, data: null, error: 'not a registered Slurm user' };
    const refused = await s.call('ann', 'POST', '/campaigns', form);
    assert.strictEqual(refused.status, 403);
    assert.match(refused.body.message, /Slurm did not take the job: not a registered Slurm user/);
    assert.strictEqual(refused.body.run.status, 'NOT_SENT');
    assert.strictEqual(s.pool.rows[0].status, 'NOT_SENT');
    s.slurm.refuse = { ok: false, status: 0, data: { reason: 'slurm_timeout' }, error: 'no answer' };
    s.slurm.refuse.status = 409;
    const unknown = await s.call('ann', 'POST', `/runs/${refused.body.run.id}/resubmit`);
    assert.match(unknown.body.message, /may or may not be in the Slurm queue/);
    s.slurm.refuse = null;
    const ok = await s.call('ann', 'POST', `/runs/${refused.body.run.id}/resubmit`);
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.body.status, 'SUBMITTED');
  } finally { await s.done(); }
});

test('the Setup page lists the folders, saves them, and a saved folder is used by the next campaign', { skip }, async () => {
  const s = await setup();
  try {
    const first = await s.call('root', 'GET', '/settings');
    assert.strictEqual(first.status, 200);
    assert.deepStrictEqual(first.body.settings.map(f => f.key), ['INSTALL_DIR', 'WEIGHTS_DIR', 'COMPILE_CACHE_DIR', 'MAMBA_EXE', 'MAMBA_ROOT_PREFIX']);
    const install = first.body.settings.find(f => f.key === 'INSTALL_DIR');
    assert.strictEqual(install.source, 'environment');
    assert.strictEqual(install.exists, true);
    const weights = first.body.settings.find(f => f.key === 'WEIGHTS_DIR');
    assert.strictEqual(weights.source, 'built-in', 'until one is saved, today\'s value counts');

    // today's value is in the script until a value is saved
    const before = await s.call('ann', 'POST', '/campaigns/preview', form);
    assert.match(before.body.script, /\/home\/linuxhomes\/software\/bindcraft2-weights/);

    const saved = await s.call('root', 'PUT', '/settings', { values: { WEIGHTS_DIR: '/data/bc2-weights/' } });
    assert.strictEqual(saved.status, 200);
    assert.strictEqual(saved.body.settings.find(f => f.key === 'WEIGHTS_DIR').value, '/data/bc2-weights');
    assert.strictEqual(saved.body.settings.find(f => f.key === 'WEIGHTS_DIR').source, 'saved');
    assert.strictEqual(saved.body.settings.find(f => f.key === 'WEIGHTS_DIR').exists, false, 'a folder that is not on the server is marked');
    assert.strictEqual(s.pool.settings.WEIGHTS_DIR.by, 1, 'who saved it is kept');

    const after = await s.call('ann', 'POST', '/campaigns/preview', form);
    assert.match(after.body.script, /\/data\/bc2-weights/);
    assert.doesNotMatch(after.body.script, /bindcraft2-weights/);
  } finally { await s.done(); }
});

test('a saved folder wins over the .env value; bad values are refused and nothing is saved', { skip }, async () => {
  const s = await setup();
  try {
    for (const values of [{ INSTALL_DIR: 'relative/path' }, { INSTALL_DIR: '/a/../b' }, { INSTALL_DIR: '/has space' }, { INSTALL_DIR: '' }, { NOPE: '/x' }, {}, { WEIGHTS_DIR: '/ok', INSTALL_DIR: 'bad' }]) {
      const r = await s.call('root', 'PUT', '/settings', { values });
      assert.strictEqual(r.status, 400, JSON.stringify(values));
    }
    assert.deepStrictEqual(s.pool.settings, {}, 'a refused save keeps none of its values');
    const other = path.join(s.dir, 'other-install');
    await fs.mkdir(path.join(other, 'settings', 'core'), { recursive: true });
    await fs.writeFile(path.join(other, 'settings', 'core', 'default.json'), JSON.stringify({ min_iptm_final: 0.5 }));
    const r = await s.call('root', 'PUT', '/settings', { values: { INSTALL_DIR: other } });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.body.settings.find(f => f.key === 'INSTALL_DIR').value, other);
  } finally { await s.done(); }
});

test('the first start saves today\'s folders as settings, keeps a value already saved, and uses the .env value over the built-in one', { skip }, async () => {
  const s = await setup();
  try {
    const { seedMissing } = require('../backend/services/siteSettings');
    s.pool.settings.WEIGHTS_DIR = { value: '/already/saved', by: 9 };
    const written = await seedMissing(s.coreApi, s.pool);
    assert.deepStrictEqual(written.sort(), ['COMPILE_CACHE_DIR', 'INSTALL_DIR', 'MAMBA_EXE', 'MAMBA_ROOT_PREFIX']);
    assert.strictEqual(s.pool.settings.WEIGHTS_DIR.value, '/already/saved');
    assert.strictEqual(s.pool.settings.INSTALL_DIR.value, s.coreApi.getModuleConfig().INSTALL_DIR);
    assert.strictEqual(s.pool.settings.INSTALL_DIR.by, null, 'saved by the module, not by a person');
    assert.deepStrictEqual(await seedMissing(s.coreApi, s.pool), [], 'a second start saves nothing more');
  } finally { await s.done(); }
});
