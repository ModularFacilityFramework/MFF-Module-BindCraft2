// This module's part of mff-core's daily report (coreApi.registerDailyReport,
// core >= 0.1.379): one sentence about the campaigns of the day that ended, a few
// figures, the failed and the long-waiting ones as items with a link, and a graph.
//
// It reads ONLY what the module already stores in bindcraft2_runs: no call to
// Slurm, no run folder, no other module. That has one consequence worth knowing:
// a run's state is stored when somebody looks at it (the Runs page reads Slurm
// every few seconds while it is open). So
//   - "finished" and "failed" are the runs whose end was recorded in that day
//     (status_checked_at is when it was recorded; a run that ended while nobody
//     looked is recorded when somebody next opens it);
//   - "running" and "waiting" count only runs whose stored state is recent
//     (RECORD_FRESH_MS); older records are said to be unknown, not guessed at.
// Requeued and preempted jobs are not failures (Slurm puts them back in the queue),
// and a campaign the person cancelled themselves is not a problem either.
const { TERMINAL_STATES, NOT_SENT } = require('./jobStates');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Ended badly, in Slurm's own words. CANCELLED (the person's own choice), COMPLETED
// and PREEMPTED (put back in the queue) are deliberately not here.
const FAILED_STATES = ['FAILED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY', 'DEADLINE', 'BOOT_FAIL'];
// With Slurm and using a card (or about to): everything else with Slurm is waiting.
const RUNNING_STATES = ['RUNNING', 'COMPLETING', 'CONFIGURING', 'SIGNALING', 'STAGE_OUT', 'RESIZING'];

// Back in the queue after a node problem or preemption: waiting, but the time since
// the campaign was first sent says nothing about this wait, so never "waited long".
const REQUEUED = /^REQUEUE|^PREEMPT/;

// A stored state is trusted for this long after it was recorded.
const RECORD_FRESH_MS = 6 * HOUR_MS;
// "Waiting very long for a GPU": handed to Slurm this long ago and still not running.
const LONG_WAIT_MS = 12 * HOUR_MS;
const GRAPH_DAYS = 14;
const MAX_ITEMS = 10;
const MAX_SENTENCE = 300;

const RUNS_LINK = { label: 'Open the BindCraft2 runs', path: '/dashboard?tab=bindcraft2' };

const pad = n => String(n).padStart(2, '0');
// 'YYYY-MM-DD' of a Date in server time (the label core shows as dd/MM).
const dayKey = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
// dd/MM/yyyy HH:mm, the only way a date is written in text here.
function dateTime(date) {
  return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
const toDate = value => (value ? new Date(value) : null);
const within = (value, from, to) => value && value >= from && value < to;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function waitText(ms) {
  const hours = Math.round(ms / HOUR_MS);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} days`;
}

function shorten(text, max) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

// "B12 'name' of Ann Lee" - who it belongs to, so a facility manager can tell.
function label(run, names) {
  const who = names.get(run.owner_id);
  return `B${run.run_number} "${run.name}"${who ? ` (${who})` : ''}`;
}

function failureWords(run) {
  const state = String(run.status || '').toLowerCase().replace(/_/g, ' ');
  const reason = shorten(run.failure_reason, 140);
  return reason ? `${state}: ${reason}` : state;
}

// rows: the runs table rows to look at (see loadRows). names: Map owner_id -> name.
// Pure: no database, no clock except `now`, so it can be tested on its own.
function summarise(rows, { day, from, to }, names = new Map(), now = new Date()) {
  const runs = rows.map(row => ({
    ...row,
    created: toDate(row.created_at),
    submitted: toDate(row.submitted_at),
    checked: toDate(row.status_checked_at)
  }));

  const sent = runs.filter(r => within(r.submitted, from, to));
  const ended = runs.filter(r => TERMINAL_STATES.includes(r.status) && within(r.checked, from, to));
  const finished = ended.filter(r => r.status === 'COMPLETED');
  const failed = ended.filter(r => FAILED_STATES.includes(r.status));

  // With Slurm right now (as far as the module has recorded it).
  const withSlurm = runs.filter(r => r.status !== NOT_SENT && !TERMINAL_STATES.includes(r.status) && r.slurm_job_id);
  const recordedAt = r => r.checked || r.submitted;
  const fresh = r => recordedAt(r) && recordedAt(r) >= new Date(to.getTime() - RECORD_FRESH_MS) && recordedAt(r) < to;
  const known = withSlurm.filter(fresh);
  const unknown = withSlurm.filter(r => !fresh(r) && recordedAt(r) && recordedAt(r) < to);
  const running = known.filter(r => RUNNING_STATES.includes(r.status));
  const waiting = known.filter(r => !RUNNING_STATES.includes(r.status));
  const longWaiting = waiting
    .filter(r => !REQUEUED.test(r.status) && r.submitted && to.getTime() - r.submitted.getTime() >= LONG_WAIT_MS)
    .sort((a, b) => a.submitted - b.submitted);

  // Designs the finished campaigns of the day came out with.
  const accepted = finished.reduce((sum, r) => sum + (Number.isFinite(Number(r.accepted_designs)) ? Number(r.accepted_designs) : 0), 0);

  // Graph: campaigns handed to Slurm per day, the last GRAPH_DAYS days, and how many of
  // those that ended badly (by the day they were sent, as far as recorded).
  const labels = [];
  const perDay = new Map();
  for (let i = GRAPH_DAYS - 1; i >= 0; i -= 1) {
    const key = dayKey(new Date(from.getTime() - i * DAY_MS));
    labels.push(key);
    perDay.set(key, { sent: 0, failed: 0 });
  }
  for (const r of runs) {
    if (!r.submitted) continue;
    const slot = perDay.get(dayKey(r.submitted));
    if (!slot) continue;
    slot.sent += 1;
    if (FAILED_STATES.includes(r.status)) slot.failed += 1;
  }

  const needs = [];
  for (const r of failed.slice(0, MAX_ITEMS)) {
    needs.push({ text: `${label(r, names)} ended badly: ${failureWords(r)}.`, link: RUNS_LINK });
  }
  for (const r of longWaiting) {
    if (needs.length >= MAX_ITEMS) break;
    needs.push({ text: `${label(r, names)} has waited ${waitText(to.getTime() - r.submitted.getTime())} for a GPU (sent ${dateTime(r.submitted)}).`, link: RUNS_LINK });
  }

  const anything = sent.length || ended.length || running.length || waiting.length || unknown.length;
  if (!anything) return null;

  let light = 'ok';
  if (failed.length || longWaiting.length) light = 'watch';
  if (failed.length >= 3 && !finished.length) light = 'problem';

  const parts = [];
  parts.push(`${plural(finished.length, 'campaign', 'campaigns')} finished${finished.length ? ` (${plural(accepted, 'design', 'designs')} accepted)` : ''}`);
  parts.push(`${failed.length} failed`);
  if (running.length) parts.push(`${running.length} running`);
  if (waiting.length) parts.push(`${waiting.length} waiting${longWaiting.length ? `, ${longWaiting.length} for a long time` : ''}`);
  let sentence = `BindCraft2: ${parts.join(', ')}.`;
  if (unknown.length) sentence += ` ${plural(unknown.length, 'run was', 'runs were')} not looked at lately, so their state is not known here.`;

  return {
    light,
    sentence: shorten(sentence, MAX_SENTENCE),
    needs,
    figures: [
      { label: 'Finished', value: String(finished.length) },
      { label: 'Failed', value: String(failed.length) },
      { label: 'Running', value: String(running.length) },
      { label: 'Waiting', value: String(waiting.length) }
    ],
    links: [{ label: 'BindCraft2 runs', path: RUNS_LINK.path }],
    graph: {
      type: 'bars',
      title: 'Campaigns sent per day',
      labels,
      series: [
        { name: 'Sent', values: labels.map(k => perDay.get(k).sent), bad: false },
        { name: 'Ended badly', values: labels.map(k => perDay.get(k).failed), bad: true }
      ]
    }
  };
}

// The rows the report can need: ended or sent in the graph window or the day, or
// still with Slurm. One query, no per-run work.
async function loadRows(pool, { from, to }) {
  const since = new Date(from.getTime() - (GRAPH_DAYS - 1) * DAY_MS);
  const conn = await pool.getConnection();
  try {
    return await conn.query(
      `SELECT id, owner_id, run_number, name, status, slurm_job_id, failure_reason, accepted_designs,
              created_at, submitted_at, status_checked_at
         FROM bindcraft2_runs
        WHERE (submitted_at >= ? AND submitted_at < ?)
           OR (status_checked_at >= ? AND status_checked_at < ?)
           OR (slurm_job_id IS NOT NULL AND status NOT IN (${TERMINAL_STATES.map(() => '?').join(',')}, ?))
        ORDER BY id DESC LIMIT 5000`,
      [since, to, from, to, ...TERMINAL_STATES, NOT_SENT]
    );
  } finally {
    conn.release();
  }
}

async function userNames(coreApi) {
  const names = new Map();
  try {
    for (const u of await coreApi.listUsers()) {
      const full = [u.first_name, u.last_name].filter(Boolean).join(' ').trim();
      names.set(u.id, full ? `${full} (${u.username})` : u.username);
    }
  } catch (err) {
    // names are a courtesy; the report stands without them
  }
  return names;
}

// build({ day, from, to }) for registerDailyReport.
function createDailyReport({ coreApi, pool }) {
  return async function build({ day, from, to }) {
    const rows = await loadRows(pool, { from, to });
    const names = rows.length ? await userNames(coreApi) : new Map();
    return summarise(rows, { day, from, to }, names);
  };
}

module.exports = { createDailyReport, summarise, loadRows, FAILED_STATES, RUNNING_STATES, LONG_WAIT_MS, RECORD_FRESH_MS, dateTime };
