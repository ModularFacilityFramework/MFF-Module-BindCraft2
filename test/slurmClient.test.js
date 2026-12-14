// Run with `npm test`. Checks how a failed call to the Slurm module is
// described to this module's users, for a signed-in user who is NOT a
// developer: core answers 404 when that user's role has no grant on the Slurm
// module (moduleAccessGate), 403 when Slurm itself refuses them.
const test = require('node:test');
const assert = require('node:assert');
const slurmClient = require('../backend/services/slurmClient');

// A `call` bound to one person, as slurmClient.asCaller() builds it.
function fakeCoreApi(result) {
  return slurmClient.asCaller({ callModule: async () => result }, 'Bearer x');
}

test('slurm module not granted to the caller (404) is reported as a 403 with a plain reason', async () => {
  const core = fakeCoreApi({ ok: false, status: 404, data: { error: 'Not found' }, error: 'Not found' });
  const submit = await slurmClient.submitJob(core, { workDir: '/w', jobName: 'j' });
  assert.deepStrictEqual([submit.success, submit.status], [false, 403]);
  assert.match(submit.error, /granted access to the Slurm module/);

  const status = await slurmClient.getJobStatus(core, 12);
  assert.deepStrictEqual([status.success, status.status], [false, 403]);
});

test("Slurm's own per-user refusal (403) keeps its message and its own reason", async () => {
  const core = fakeCoreApi({ ok: false, status: 403, data: {}, error: 'not a registered Slurm user' });
  const r = await slurmClient.submitJob(core, { workDir: '/w', jobName: 'j' });
  assert.deepStrictEqual([r.success, r.status], [false, 403]);
  assert.strictEqual(r.error, 'not a registered Slurm user');
  assert.deepStrictEqual(slurmClient.describeFailure({ status: 403, error: 'x' }).reason, 'no_slurm_access');
});

test('module not installed / network failure (status 0) is "unreachable" and unchanged', async () => {
  const core = fakeCoreApi({ ok: false, status: 0, data: null, error: "Module 'slurm' is not installed/active" });
  const r = await slurmClient.getJobStatus(core, 5);
  assert.deepStrictEqual([r.success, r.status], [false, 0]);
  assert.strictEqual(r.error, "Module 'slurm' is not installed/active");
  assert.strictEqual(slurmClient.describeFailure({ status: 0, error: 'e' }).reason, 'unreachable');
});

test('a successful submit sends only the folder and the job name, as the caller', async () => {
  const calls = [];
  const core = { callModule: async (...args) => { calls.push(args); return { ok: true, status: 200, data: { jobId: '7' } }; } };
  const r = await slurmClient.submitJob(slurmClient.asCaller(core, 'Bearer x'), { workDir: '/w', jobName: 'bc2-a' });
  assert.deepStrictEqual(r, { success: true, jobId: '7' });
  assert.strictEqual(calls[0][0], 'Bearer x');
  assert.deepStrictEqual(calls[0].slice(1, 4), ['slurm', 'POST', '/external/jobs']);
  assert.deepStrictEqual(calls[0][4].body, { workDir: '/w', jobName: 'bc2-a' });
});

test('cancelling a job that has already finished is not a failure', async () => {
  const done = fakeCoreApi({ ok: false, status: 409, data: { error: 'Job already finished', state: 'COMPLETED' }, error: 'Job already finished' });
  assert.deepStrictEqual(await slurmClient.cancelJob(done, 9), { success: true, alreadyFinished: true, state: 'COMPLETED' });
  const ok = fakeCoreApi({ ok: true, status: 200, data: { jobId: 9, state: 'CANCELLED' } });
  assert.deepStrictEqual(await slurmClient.cancelJob(ok, 9), { success: true, state: 'CANCELLED' });
  const refused = fakeCoreApi({ ok: false, status: 502, data: null, error: 'scancel failed' });
  assert.deepStrictEqual(await slurmClient.cancelJob(refused, 9), { success: false, error: 'scancel failed', status: 502 });
});

test('a submit that got no answer is marked as unknown, so it is not sent again by itself', async () => {
  const said = fakeCoreApi({ ok: false, status: 409, data: { reason: 'slurm_timeout' }, error: 'sbatch did not answer' });
  assert.strictEqual((await slurmClient.submitJob(said, { workDir: '/w' })).unknown, true);

  const slow = slurmClient.asCaller({
    callModule: () => new Promise(resolve => setTimeout(() => resolve({ ok: false, status: 0, data: null, error: 'timed out' }), 60))
  }, 'Bearer x');
  assert.strictEqual((await slurmClient.submitJob(slow, { workDir: '/w' }, { timeoutMs: 50 })).unknown, true);

  // refused at once: nothing was sent, trying again later is safe
  const down = fakeCoreApi({ ok: false, status: 0, data: null, error: 'not installed' });
  assert.strictEqual((await slurmClient.submitJob(down, { workDir: '/w' })).unknown, undefined);
});
