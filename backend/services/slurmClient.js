const moduleCall = require('./moduleCall');

// Thin wrapper around coreApi.callModule() for the Slurm module's own
// /external/* routes (docs/MFF-Module-SLURM_slurm-config.md, "External API for
// other modules"). There is no coreApi.slurm.* and never will be - core stays
// generic; naming and interpreting a specific module's API is this module's own
// job, built on that one primitive.
//
// Every function takes `call`, a function (method, path, options) ->
// callModule-style result, bound to ONE person's own token (asCaller below):
// Slurm sees that same person and applies its own per-user gate. callModule
// never throws - "module not installed", network errors and non-2xx answers
// all come back as { ok: false, status, error } - so none of these need
// try/catch, they check r.ok.

// Turns a failed callModule() result into what this module reports to its own
// users. Three different things can come back and they need different words:
//  - 403: the Slurm module itself refused this person (not a registered Slurm
//    user, see "Access gate") - reason 'no_slurm_access', message passed through.
//  - 404: core's module access gate answered for Slurm because this person has
//    not been granted the Slurm MODULE (callModule sends the caller's own token
//    through that gate). The routes this module calls all exist, so a 404 here
//    means the gate. Reported as a 403 with a plain explanation - reason
//    'no_slurm_module_access'.
//  - anything else (status 0: not installed/active, no token, timeout, network):
//    reason 'unreachable', status and message unchanged.
const NO_MODULE_ACCESS_MESSAGE =
  "Your account hasn't been granted access to the Slurm module, so campaigns can't be submitted or checked. Ask an administrator to grant it.";

function describeFailure(r) {
  if (r.status === 404) return { status: 403, error: NO_MODULE_ACCESS_MESSAGE, reason: 'no_slurm_module_access' };
  if (r.status === 403) return { status: 403, error: r.error, reason: 'no_slurm_access' };
  return { status: r.status, error: r.error, reason: 'unreachable' };
}

function asCaller(coreApi, token) {
  return moduleCall.asCaller(coreApi, token, 'slurm');
}

// workDir must already exist on disk and already contain a submit.sh script plus
// the job's input files, written there by the CALLER (this module) before this
// is called; the Slurm module never creates, writes or reads anything in it.
//
// `unknown` on a failure: no answer came back, so the job MAY be in the queue
// and must not be sent again by itself. Either Slurm says so ('slurm_timeout')
// or the call here ran out of time. SUBMIT_TIMEOUT_MS is longer than Slurm can
// take to answer (an account check, then up to 75 s for sbatch), so that its
// own answer is the one normally received.
const SUBMIT_TIMEOUT_MS = 120 * 1000;

async function submitJob(call, { workDir, jobName }, { timeoutMs = SUBMIT_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const r = await call('POST', '/external/jobs', { body: { workDir, jobName }, timeoutMs });
  if (!r.ok) {
    const f = describeFailure(r);
    const unknown = (r.data && r.data.reason === 'slurm_timeout')
      || (r.status === 0 && Date.now() - started >= timeoutMs * 0.99);
    return { success: false, error: f.error, status: f.status, ...(unknown ? { unknown: true } : {}) };
  }
  return { success: true, jobId: r.data.jobId };
}

async function getJobStatus(call, jobId) {
  const r = await call('GET', `/external/jobs/${jobId}`);
  if (!r.ok) { const f = describeFailure(r); return { success: false, error: f.error, status: f.status }; }
  return { success: true, ...r.data };
}

// 409 { error: 'Job already finished' } is not a failure to the person: the job is over.
async function cancelJob(call, jobId) {
  const r = await call('POST', `/external/jobs/${jobId}/cancel`);
  if (r.ok) return { success: true, state: (r.data && r.data.state) || 'CANCELLED' };
  if (r.status === 409 && r.data && r.data.state) return { success: true, alreadyFinished: true, state: r.data.state };
  const f = describeFailure(r);
  return { success: false, error: f.error, status: f.status };
}

module.exports = { asCaller, submitJob, getJobStatus, cancelJob, describeFailure };
