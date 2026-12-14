// Run states, in one place. The Slurm module owns the vocabulary for runs that
// reached Slurm (passed through verbatim - see slurmClient.js); this module adds
// one of its own for a run that did not:
//   'NOT_SENT' - the run folder was made but Slurm did not take the job (the
//                reason is on the run); Resubmit sends it again.
const TERMINAL_STATES = ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY', 'PREEMPTED', 'DEADLINE', 'BOOT_FAIL'];
const NOT_SENT = 'NOT_SENT';

// With Slurm (queued or running): cannot be resubmitted or deleted.
const inFlight = status => status !== NOT_SENT && !TERMINAL_STATES.includes(status);

module.exports = { TERMINAL_STATES, NOT_SENT, inFlight };
