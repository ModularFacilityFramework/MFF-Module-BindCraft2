// The ONE place the daily report asks Slurm anything: the state and end time of a
// list of jobs, read-only, while the report is being made (no user in flight).
//
// Core hands the report's build function `jobStates` (core's registerJobStates, set
// up by the Slurm module); it is null when Slurm is not installed or not registered
// there, and an older core does not pass it at all. Called with up to 1000 job
// numbers it answers one row per job Slurm knows (unknown ids are left out):
//   { jobId, state, startedAt, endedAt, reason, requeued }
// state is Slurm's own word, the times are epoch seconds or null, reason a string or
// null, requeued true for a job that was preempted or is waiting/running again after
// being put back - never a failure. There is no exit code. An array job is one row.
// It REJECTS when Slurm cannot be read; the report then says so and does not count
// zero. The folder of a run that failed supplies the reason instead.
//
// readJobStates returns null when there is no way to ask, the rows otherwise, and
// lets a rejection through.
async function readJobStates(jobStates, jobIds) {
  if (typeof jobStates !== 'function') return null;
  return jobStates(jobIds);
}

const seconds = value => {
  const n = Number(value);
  return value !== null && value !== undefined && Number.isFinite(n) && n > 0 ? new Date(n * 1000) : null;
};

// The report works with a Map jobId -> { state, endTime, requeued }. Unknown or
// unreadable entries are dropped, never guessed at.
function normaliseStates(answer) {
  const out = new Map();
  const jobs = Array.isArray(answer) ? answer : (answer && Array.isArray(answer.jobs) ? answer.jobs : []);
  for (const job of jobs) {
    const id = Number(job && job.jobId);
    const state = String((job && job.state) || '').trim().split(/[\s+]/)[0].toUpperCase();
    if (!Number.isFinite(id) || !state) continue;
    out.set(id, { state, endTime: seconds(job.endedAt), requeued: job.requeued === true });
  }
  return out;
}

module.exports = { readJobStates, normaliseStates };
