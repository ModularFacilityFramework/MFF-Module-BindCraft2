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
const go = rows => summarise(rows, { day, from, to }, names, to);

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
  const build = createDailyReport({ coreApi: { listUsers: async () => { throw new Error('down'); } }, pool });
  const out = await build({ day, from, to });
  assert.equal(queries.length, 1);
  assert.equal(released, 1);
  assert.match(queries[0].sql, /bindcraft2_runs/);
  assert.match(out.sentence, /1 campaign finished \(4 designs accepted\)/);
});

test('build says nothing when the table has nothing for the day', async () => {
  const pool = { getConnection: async () => ({ query: async () => [], release: () => {} }) };
  const out = await createDailyReport({ coreApi: { listUsers: async () => [] }, pool })({ day, from, to });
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
