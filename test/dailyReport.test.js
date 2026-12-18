const test = require('node:test');
const assert = require('node:assert/strict');
const { summarise, createDailyReport, FAILED_STATES } = require('../backend/services/dailyReport');

// The day that ended: 16/12/2026 00:00 to 17/12/2026 00:00, server time.
const from = new Date(2026, 11, 16, 0, 0, 0);
const to = new Date(2026, 11, 17, 0, 0, 0);
const day = '2026-12-16';
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m, 0);

let n = 0;
function run(over) {
  n += 1;
  return {
    id: n, owner_id: 1, run_number: n, name: `c${n}`, status: 'COMPLETED', slurm_job_id: 1000 + n,
    failure_reason: null, accepted_designs: 0, created_at: at(16, 8), submitted_at: at(16, 8), status_checked_at: at(16, 12),
    ...over
  };
}
const names = new Map([[1, 'Ann Lee (ann)']]);
// What core's coreApi.dates gives, for the two functions the report uses.
const two = v => String(v).padStart(2, '0');
const dates = {
  toIsoDate: d => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`,
  formatDateTime: d => `${two(d.getDate())}/${two(d.getMonth() + 1)}/${d.getFullYear()} ${two(d.getHours())}:${two(d.getMinutes())}`
};
const go = rows => summarise(rows, { day, from, to }, names, to, { dates });

test('nothing recorded gives null, so core says nothing', () => {
  assert.equal(go([]), null);
  // a run from long ago that ended long ago is not part of this day
  assert.equal(go([run({ submitted_at: at(1, 8), status_checked_at: at(1, 12) })]), null);
});

test('counts finished, failed, running and waiting; accepted designs of finished ones', () => {
  const out = go([
    run({ accepted_designs: 12 }),
    run({ accepted_designs: 3 }),
    run({ status: 'FAILED', failure_reason: 'out of memory on the card' }),
    run({ status: 'RUNNING', status_checked_at: at(16, 23, 55) }),
    run({ status: 'PENDING', submitted_at: at(16, 22), status_checked_at: at(16, 23, 59) })
  ]);
  assert.deepEqual(out.figures.map(f => [f.label, f.value]), [['Finished', '2'], ['Failed', '1'], ['Running', '1'], ['Waiting', '1']]);
  assert.match(out.sentence, /2 campaigns finished \(15 designs accepted\), 1 failed, 1 running, 1 waiting/);
  assert.ok(out.sentence.length <= 300);
  assert.equal(out.light, 'watch');
  assert.equal(out.needs.length, 1);
  assert.match(out.needs[0].text, /B\d+ "c\d+" \(Ann Lee \(ann\)\) ended badly: failed: out of memory/);
  assert.equal(out.needs[0].link.path, '/dashboard?tab=bindcraft2');
});

test('requeued, preempted and cancelled runs are not failures', () => {
  assert.ok(!FAILED_STATES.includes('PREEMPTED') && !FAILED_STATES.includes('CANCELLED'));
  const out = go([
    run({ status: 'PREEMPTED' }),
    run({ status: 'CANCELLED' }),
    run({ status: 'REQUEUED', status_checked_at: at(16, 23, 50) }),
    run({ status: 'COMPLETED', accepted_designs: 1 })
  ]);
  assert.equal(out.figures[1].value, '0');
  assert.equal(out.needs.length, 0);
  assert.equal(out.light, 'ok');
  // the requeued job is back in the queue: waiting, not failed
  assert.equal(out.figures[3].value, '1');
});

test('a campaign waiting very long for a GPU becomes an item; a short wait does not', () => {
  const out = go([
    run({ status: 'PENDING', submitted_at: at(15, 6), status_checked_at: at(16, 23, 58), run_number: 7, name: 'slow' }),
    run({ status: 'PENDING', submitted_at: at(16, 20), status_checked_at: at(16, 23, 58) })
  ]);
  assert.equal(out.figures[3].value, '2');
  assert.equal(out.needs.length, 1);
  assert.match(out.needs[0].text, /B7 "slow".* has waited 42 h for a GPU \(sent 15\/12\/2026 06:00\)/);
  assert.equal(out.light, 'watch');
});

test('a stored state that is old is said to be unknown, not counted as running or waiting', () => {
  const out = go([run({ status: 'PENDING', submitted_at: at(10, 9), status_checked_at: null })]);
  assert.equal(out.figures[3].value, '0');
  assert.equal(out.needs.length, 0);
  assert.match(out.sentence, /1 run was not looked at lately/);
  assert.equal(out.light, 'ok');
});

test('several failures and no finish is a problem', () => {
  const out = go([run({ status: 'FAILED' }), run({ status: 'TIMEOUT' }), run({ status: 'NODE_FAIL' })]);
  assert.equal(out.light, 'problem');
  assert.equal(out.needs.length, 3);
});

test('a run that could not be sent is not counted', () => {
  assert.equal(go([run({ status: 'NOT_SENT', slurm_job_id: null, submitted_at: null, status_checked_at: null, created_at: at(16, 9) })]), null);
});

test('the answer fits core: at most 10 items, 4 figures, 4 links, 300 characters, a bars graph', () => {
  const rows = [];
  for (let i = 0; i < 25; i += 1) rows.push(run({ status: 'FAILED', failure_reason: 'x'.repeat(500) }));
  const out = go(rows);
  assert.equal(out.needs.length, 10);
  assert.equal(out.figures.length, 4);
  assert.ok(out.links.length <= 4);
  assert.ok(out.sentence.length <= 300);
  for (const need of out.needs) assert.ok(need.text.length <= 200 && need.link.label.length <= 60);
  for (const f of out.figures) assert.ok(f.label.length <= 30 && f.value.length <= 20);
  for (const need of out.needs) assert.ok(need.link.path.startsWith('/') && !need.link.path.startsWith('//'));
  assert.equal(out.graph.type, 'bars');
  assert.ok(out.graph.series.length <= 3 && out.graph.labels.length <= 31);
  for (const series of out.graph.series) assert.equal(series.values.length, out.graph.labels.length);
});

test('the graph counts campaigns sent per day, labels are YYYY-MM-DD, last day is the day that ended', () => {
  const out = go([
    run({ submitted_at: at(16, 9) }), run({ submitted_at: at(16, 10), status: 'FAILED' }),
    run({ submitted_at: at(15, 9), status_checked_at: at(15, 12) }),
    run({ submitted_at: at(3, 9), status_checked_at: at(3, 12) })
  ]);
  const { labels, series } = out.graph;
  assert.equal(labels.length, 14);
  assert.equal(labels[labels.length - 1], '2026-12-16');
  assert.equal(labels[0], '2026-12-03');
  const sent = series.find(s => s.name === 'Sent');
  assert.deepEqual(sent.values.slice(-2), [1, 2]);
  assert.equal(sent.values[0], 1);
  assert.equal(series.find(s => s.name === 'Ended badly').values[labels.length - 1], 1);
  assert.equal(series.find(s => s.name === 'Ended badly').bad, true);
});

test('no date in the text is year-first or month-first', () => {
  const out = go([run({ status: 'PENDING', submitted_at: at(15, 6), status_checked_at: at(16, 23, 58) })]);
  const text = JSON.stringify(out.needs) + out.sentence;
  assert.ok(!/\d{4}-\d{2}-\d{2}/.test(text));
  assert.match(text, /15\/12\/2026 06:00/);
});

test('build reads the database once and works without names', async () => {
  const queries = [];
  let released = 0;
  const pool = {
    getConnection: async () => ({
      query: async (sql, params) => { queries.push({ sql, params }); return [run({ accepted_designs: 4 })]; },
      release: () => { released += 1; }
    })
  };
  const build = createDailyReport({ coreApi: { dates, listUsers: async () => { throw new Error('down'); } }, pool });
  const out = await build({ day, from, to });
  assert.equal(queries.length, 1);
  assert.equal(released, 1);
  assert.match(queries[0].sql, /bindcraft2_runs/);
  assert.match(out.sentence, /1 campaign finished \(4 designs accepted\)/);
});

test('build says nothing when the table has nothing for the day', async () => {
  const pool = { getConnection: async () => ({ query: async () => [], release: () => {} }) };
  const out = await createDailyReport({ coreApi: { dates, listUsers: async () => [] }, pool })({ day, from, to });
  assert.equal(out, null);
});

test('registration is guarded: an older core without registerDailyReport loads, and a throwing core does too', () => {
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (request, ...rest) {
    if (request === 'express') return { Router: () => ({ use() {}, get() {}, post() {}, delete() {} }) };
    if (request === 'mariadb') return { createPool: () => ({}) };
    return orig.call(this, request, ...rest);
  };
  try {
    for (const key of Object.keys(require.cache)) if (/MFF-Module-BindCraft2\/backend\//.test(key)) delete require.cache[key];
    const register = require('../backend/index');
    const base = { getModuleConfig: () => ({}), authenticateToken: () => {}, requirePage: () => () => {} };
    assert.doesNotThrow(() => register({ ...base }));
    const calls = [];
    const result = register({ ...base, registerDailyReport: (build, opts) => calls.push({ build, opts }) });
    assert.equal(result.moduleId, 'bindcraft2');
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].opts, { area: 'prediction' });
    assert.equal(typeof calls[0].build, 'function');
    assert.doesNotThrow(() => register({ ...base, registerDailyReport: () => { throw new Error('refused'); } }));
  } finally {
    Module._load = orig;
  }
});

// ---- asking Slurm once while the report is made ----

function fakePool(initial) {
  const table = initial.map(r => ({ ...r }));
  const log = { selects: 0, updates: [], released: 0 };
  return {
    table, log,
    getConnection: async () => ({
      query: async (sql, params) => {
        if (/^\s*SELECT/i.test(sql)) { log.selects += 1; return table.map(r => ({ ...r })); }
        const [status, exit_code, failure_reason, accepted_designs, trajectories, status_checked_at, id] = params;
        log.updates.push({ status, exit_code, failure_reason, accepted_designs, trajectories, status_checked_at, id });
        Object.assign(table.find(r => r.id === id), { status, exit_code, failure_reason, accepted_designs, trajectories, status_checked_at });
        return { affectedRows: 1 };
      },
      release: () => { log.released += 1; }
    })
  };
}
const noNames = { dates, listUsers: async () => [] };
const answer = jobs => async () => jobs;
const epoch = date => Math.floor(date.getTime() / 1000);


test('one question to Slurm with every unfinished job id; the answer is stored; the run is counted by its REAL end time', async () => {
  // sent on the 15th, ended at 22:10 on the 16th while nobody had the Runs page open
  const stale = run({ id: 101, status: 'RUNNING', slurm_job_id: 5001, output_dir: '/nonexistent/b1', submitted_at: at(15, 9), status_checked_at: at(15, 10), accepted_designs: null });
  const failedOne = run({ id: 102, status: 'PENDING', slurm_job_id: 5002, output_dir: '/nonexistent/b2', submitted_at: at(16, 7), status_checked_at: null });
  const done = run({ id: 103, status: 'COMPLETED', slurm_job_id: 5003, submitted_at: at(10, 9), status_checked_at: at(10, 12) });
  const pool = fakePool([stale, failedOne, done]);
  const asked = [];
  const build = createDailyReport({
    coreApi: noNames, pool,
    askStates: async ids => { asked.push(ids); return [
      { jobId: 5001, state: 'COMPLETED', startedAt: epoch(at(15, 10)), endedAt: epoch(at(16, 22, 10)), reason: null, requeued: false },
      { jobId: 5002, state: 'OUT_OF_MEMORY', startedAt: null, endedAt: epoch(at(16, 3)), reason: 'OutOfMemory', requeued: false }
    ]; }
  });
  const out = await build({ day, from, to });
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].sort(), [5001, 5002]); // the finished job is not asked about
  assert.equal(pool.log.updates.length, 2);
  const stored = pool.table.find(r => r.id === 101);
  assert.equal(stored.status, 'COMPLETED');
  assert.equal(stored.exit_code, null); // Slurm gives no exit code
  assert.equal(+stored.status_checked_at, +at(16, 22, 10)); // the real end time, not "now"
  assert.equal(pool.table.find(r => r.id === 102).status, 'OUT_OF_MEMORY');
  assert.equal(pool.log.released, 2);
  assert.deepEqual(out.figures.map(f => [f.label, f.value]), [['Finished', '1'], ['Failed', '1'], ['Running', '0'], ['Waiting', '0']]);
  assert.doesNotMatch(out.sentence, /not looked at lately/);
  assert.equal(out.needs.length, 1);
});

test('a run that ended on an earlier day is not counted in this day', async () => {
  const old = run({ id: 201, status: 'RUNNING', slurm_job_id: 6001, output_dir: '/nonexistent/x', submitted_at: at(10, 9), status_checked_at: at(10, 10) });
  const pool = fakePool([old]);
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool, askStates: answer([{ jobId: 6001, state: 'FAILED', endedAt: epoch(at(12, 9)), requeued: false }]) })({ day, from, to });
  assert.equal(out, null);
  assert.equal(pool.table[0].status, 'FAILED');
});

test('a job still queued stays waiting and its record is fresh again, so it is not "not looked at"', async () => {
  const waiting = run({ id: 301, status: 'PENDING', slurm_job_id: 7001, submitted_at: at(14, 9), status_checked_at: at(14, 9, 5) });
  const pool = fakePool([waiting]);
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool, askStates: answer([{ jobId: 7001, state: 'PENDING', endedAt: null, requeued: false }]) })({ day, from, to });
  assert.equal(out.figures[3].value, '1');
  assert.equal(out.needs.length, 1);
  assert.match(out.needs[0].text, /has waited .* for a GPU/);
  assert.doesNotMatch(out.sentence, /not looked at lately/);
});

test('with no answer from Slurm (none, a throw, or too slow) the table is used and the "not looked at lately" line stays', async () => {
  const mk = () => fakePool([run({ id: 401, status: 'PENDING', slurm_job_id: 8001, submitted_at: at(10, 9), status_checked_at: null })]);
  const hang = () => new Promise(() => {});
  for (const askStates of [async () => null, async () => { throw new Error('down'); }, hang, async () => [], async () => ({ nonsense: true })]) {
    const pool = mk();
    const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool, askStates, waitMs: 30 })({ day, from, to });
    assert.match(out.sentence, /1 run was not looked at lately/);
    assert.equal(out.figures[3].value, '0');
    assert.equal(pool.log.updates.length, 0, 'nothing stored without an answer');
  }
});

test('the default is no answer until core hands over a way to ask Slurm', async () => {
  const pool = fakePool([run({ id: 501, status: 'PENDING', slurm_job_id: 9001, submitted_at: at(10, 9), status_checked_at: null })]);
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool })({ day, from, to });
  assert.match(out.sentence, /not looked at lately/);
  assert.equal(pool.log.updates.length, 0);
});

test('nothing unfinished means Slurm is not asked at all', async () => {
  const pool = fakePool([run({ id: 601, status: 'COMPLETED', accepted_designs: 2 })]);
  let asked = 0;
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool, askStates: async () => { asked += 1; return null; } })({ day, from, to });
  assert.equal(asked, 0);
  assert.match(out.sentence, /1 campaign finished/);
});

test('state words from Slurm are read as the first word, in capitals; epoch seconds become dates; odd entries are dropped', () => {
  const { normaliseStates } = require('../backend/services/slurmStates');
  const map = normaliseStates([
    { jobId: 1, state: 'cancelled by 1234', endedAt: 1765879200, requeued: false },
    { jobId: 'x', state: 'RUNNING' }, { jobId: 2 }, { jobId: 3, state: 'RUNNING', endedAt: null, requeued: true }
  ]);
  assert.equal(map.get(1).state, 'CANCELLED');
  assert.equal(+map.get(1).endTime, 1765879200 * 1000);
  assert.equal(map.size, 2);
  assert.equal(map.get(3).endTime, null);
  assert.equal(map.get(3).requeued, true);
  assert.equal(normaliseStates(null).size, 0);
});

test('core hands build its jobStates function; it is asked with the job numbers and null or absent means no answer', async () => {
  const seen = [];
  const jobStates = async ids => { seen.push(ids); return [{ jobId: 9101, state: 'RUNNING', startedAt: epoch(at(16, 1)), endedAt: null, reason: null, requeued: false }]; };
  const row = () => run({ id: 701, status: 'PENDING', slurm_job_id: 9101, submitted_at: at(16, 0, 30), status_checked_at: null });
  const pool = fakePool([row()]);
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool })({ day, from, to, jobStates });
  assert.deepEqual(seen, [[9101]]);
  assert.equal(pool.table[0].status, 'RUNNING');
  assert.equal(out.figures[2].value, '1');
  for (const missing of [null, undefined]) {
    const p = fakePool([row()]);
    const o = await createDailyReport({ clock: () => to, coreApi: noNames, pool: p })({ day, from, to, jobStates: missing });
    assert.match(o.sentence, /not looked at lately/);
    assert.doesNotMatch(o.sentence, /could not be read/);
  }
});

test('when Slurm cannot be read the report says so and does not count zero', async () => {
  const pool = fakePool([run({ id: 801, status: 'RUNNING', slurm_job_id: 9201, submitted_at: at(16, 2), status_checked_at: at(16, 23, 50) })]);
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool, askStates: async () => { throw new Error('squeue down'); } })({ day, from, to });
  assert.match(out.sentence, /Slurm could not be read just now/);
  assert.equal(out.figures[2].value, '1'); // the recorded state still stands, with the warning
  assert.equal(pool.log.updates.length, 0);
  // and an empty day with Slurm unreadable is still said, not silently dropped
  const quiet = await createDailyReport({ clock: () => to, coreApi: noNames, pool: fakePool([run({ id: 802, status: 'PENDING', slurm_job_id: 9202, submitted_at: at(10, 9), status_checked_at: null })]), askStates: async () => { throw new Error('x'); } })({ day, from, to });
  assert.match(quiet.sentence, /Slurm could not be read just now/);
});

test('a requeued or preempted job is waiting again, never ended or failed', async () => {
  const preempted = run({ id: 901, status: 'RUNNING', slurm_job_id: 9301, submitted_at: at(14, 9), status_checked_at: at(15, 9) });
  const again = run({ id: 902, status: 'RUNNING', slurm_job_id: 9302, submitted_at: at(14, 9), status_checked_at: at(15, 9) });
  const pool = fakePool([preempted, again]);
  const out = await createDailyReport({ clock: () => to, coreApi: noNames, pool, askStates: answer([
    { jobId: 9301, state: 'PREEMPTED', endedAt: epoch(at(16, 5)), requeued: true },
    { jobId: 9302, state: 'PENDING', endedAt: null, requeued: true }
  ]) })({ day, from, to });
  assert.deepEqual(pool.table.map(r => r.status), ['REQUEUED', 'REQUEUED']);
  assert.equal(out.figures[1].value, '0');
  assert.equal(out.figures[0].value, '0');
  assert.equal(out.figures[3].value, '2');
  assert.equal(out.needs.length, 0); // not "waited long": the wait started at the requeue
});
