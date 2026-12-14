// What a campaign wrote into its run folder, read back for the pages. Every read
// goes through jobFiles.js (only ordinary files that really lie inside the run
// folder are opened: a running job can change the folder at any moment). The
// layout is BindCraft2's own:
//   campaign/3_Ranked/!_Ranked.csv, campaign/3_Ranked/<design>[_<target>].cif,
//   campaign/summary.csv, campaign/campaign_metadata*.json,
//   campaign/.campaign_state.json, and slurm.out / slurm.err beside submit.sh.
const fsp = require('fs/promises');
const path = require('path');
const { openJobFile, realJobDir, openRealDir, inside } = require('./jobFiles');

const CAMPAIGN = 'campaign';
const RANKED_DIR = `${CAMPAIGN}/3_Ranked`;
const RANKED_TABLE = `${RANKED_DIR}/!_Ranked.csv`;
const SUMMARY_FILE = `${CAMPAIGN}/summary.csv`;
const STATE_FILE = `${CAMPAIGN}/.campaign_state.json`;
const MAX_TABLE_BYTES = 32 * 1024 * 1024;
const MAX_SMALL_BYTES = 4 * 1024 * 1024;
const LOG_TAIL_BYTES = 256 * 1024;
const LOG_FILES = { out: 'slurm.out', err: 'slurm.err' };
const NO_FILE = ['ENOENT', 'ENOTDIR', 'ENOTFILE', 'EOUTSIDE'];

// CSV as BindCraft2 writes it (Python's csv module): commas, quotes doubled
// inside a quoted field, quoted fields may hold commas and line breaks.
function parseCsv(textValue) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(textValue);
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i += 1; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  if (!rows.length) return { columns: [], rows: [] };
  const columns = rows[0];
  return { columns, rows: rows.slice(1).map(r => Object.fromEntries(columns.map((c, i) => [c, r[i] === undefined ? '' : r[i]]))) };
}

// A table cell as the page sorts it: a number where it is one, else the text.
function cell(value) {
  if (value === '') return null;
  const n = Number(value);
  return /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value) && Number.isFinite(n) ? n : value;
}

async function readText(runDir, relative, maxBytes) {
  let opened;
  try {
    opened = await openJobFile(runDir, relative);
  } catch (err) {
    if (NO_FILE.includes(err.code)) return null;
    throw err;
  }
  try {
    if (opened.stat.size > maxBytes) throw Object.assign(new Error(`${path.basename(relative)} is larger than ${Math.round(maxBytes / 1048576)} MB.`), { code: 'ETOOBIG' });
    return (await opened.handle.readFile({ encoding: 'utf8' }));
  } finally {
    await opened.handle.close();
  }
}

async function readTable(runDir, relative, maxBytes = MAX_TABLE_BYTES) {
  const body = await readText(runDir, relative, maxBytes);
  if (body === null) return null;
  const { columns, rows } = parseCsv(body);
  return { columns, rows: rows.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, cell(v)]))) };
}

async function readJson(runDir, relative) {
  const body = await readText(runDir, relative, MAX_SMALL_BYTES);
  if (body === null) return null;
  try {
    return JSON.parse(body);
  } catch (err) {
    return null;
  }
}

// The campaign's accepted designs, best first (BindCraft2 writes them ranked).
const readRanked = runDir => readTable(runDir, RANKED_TABLE);

// summary.csv: campaign,scope,metric,samples,mean,std,min,max
const readSummary = runDir => readTable(runDir, SUMMARY_FILE, MAX_SMALL_BYTES * 4);

// Progress while a campaign runs: accepted designs and trajectories spent, from
// BindCraft2's own state file; failing that, from the rows of its tables.
async function readProgress(runDir) {
  const state = await readJson(runDir, STATE_FILE);
  if (state && Number.isFinite(state.accepted) && Number.isFinite(state.trajectories)) {
    return { accepted: state.accepted, trajectories: state.trajectories, rejections: state.rejections || null };
  }
  const ranked = await readTable(runDir, RANKED_TABLE, MAX_TABLE_BYTES).catch(() => null);
  const trajectories = await readTable(runDir, `${CAMPAIGN}/1_Trajectories/!_Trajectories.csv`, MAX_TABLE_BYTES).catch(() => null);
  if (!ranked && !trajectories) return null;
  return { accepted: ranked ? ranked.rows.length : 0, trajectories: trajectories ? trajectories.rows.length : 0, rejections: null };
}

// The campaign's records of what ran: version, the source revision, the settings
// digest, and the sha256 of every checkpoint used. A resumed campaign whose
// settings changed leaves another campaign_metadata_<hash>.json beside the first.
async function readProvenance(runDir) {
  let names;
  try {
    const handle = await openRealDir(path.join(await realJobDir(runDir), CAMPAIGN));
    try {
      names = await fsp.readdir(inside(handle));
    } finally {
      await handle.close();
    }
  } catch (err) {
    if (NO_FILE.includes(err.code)) return [];
    throw err;
  }
  const files = names.filter(n => /^campaign_metadata(_[0-9a-f]{12})?\.json$/.test(n)).sort();
  const records = [];
  for (const file of files) {
    const record = await readJson(runDir, `${CAMPAIGN}/${file}`);
    if (!record) continue;
    const checkpoints = Object.entries(record.checkpoints || {}).map(([filePath, sha256]) => ({ file: path.basename(filePath), path: filePath, sha256 }));
    records.push({
      file,
      version: record.version || '',
      revision: record.revision || '',
      settingsDigest: record.settings_digest || '',
      metadata: record.metadata || {},
      checkpoints
    });
  }
  return records;
}

// Structure files of 3_Ranked: names only, as a list.
async function listStructures(runDir) {
  let names;
  try {
    const handle = await openRealDir(path.join(await realJobDir(runDir), RANKED_DIR));
    try {
      names = await fsp.readdir(inside(handle));
    } finally {
      await handle.close();
    }
  } catch (err) {
    if (NO_FILE.includes(err.code)) return [];
    throw err;
  }
  return names.filter(n => /^[\w.-]+\.cif$/.test(n)).sort();
}

// One structure file of 3_Ranked, opened ({ handle, stat }); the caller closes it.
async function openStructure(runDir, file) {
  if (!/^[\w.-]+\.cif$/.test(file)) throw Object.assign(new Error('Not a structure file name.'), { code: 'EBADNAME' });
  return openJobFile(runDir, `${RANKED_DIR}/${file}`, RANKED_DIR);
}

// The end of slurm.out or slurm.err, whole lines.
async function readLogTail(runDir, stream) {
  const file = LOG_FILES[stream];
  if (!file) throw Object.assign(new Error('Unknown log.'), { code: 'EBADNAME' });
  let opened;
  try {
    opened = await openJobFile(runDir, file);
  } catch (err) {
    if (NO_FILE.includes(err.code)) return { exists: false, truncated: false, text: '' };
    throw err;
  }
  try {
    const size = opened.stat.size;
    const start = Math.max(0, size - LOG_TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    if (buffer.length) await opened.handle.read(buffer, 0, buffer.length, start);
    let body = buffer.toString('utf8');
    if (start > 0) body = body.slice(body.indexOf('\n') + 1);
    return { exists: true, truncated: start > 0, text: body };
  } finally {
    await opened.handle.close();
  }
}

// The last lines of slurm.err, with Slurm's exit code, for a run that ended badly.
async function failureText(runDir, exitCode) {
  const { text: tail } = await readLogTail(runDir, 'err').catch(() => ({ text: '' }));
  const lines = tail.split('\n').map(l => l.trimEnd()).filter(Boolean).slice(-20).join('\n');
  const head = exitCode !== null && exitCode !== undefined ? `Exit code ${exitCode}.` : '';
  return [head, lines].filter(Boolean).join('\n').slice(-4000);
}

module.exports = {
  parseCsv, readRanked, readSummary, readProgress, readProvenance, listStructures, openStructure, readLogTail, failureText,
  CAMPAIGN, LOG_FILES
};
