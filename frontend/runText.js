// Plain functions (no React) that turn what the server sends into the words and
// files the pages show. Kept apart so they can be tested without a browser.

const STATUS_WORDS = {
  NOT_SENT: 'Not sent',
  SUBMITTED: 'Sent to Slurm',
  PENDING: 'Waiting in the queue',
  CONFIGURING: 'Starting',
  RUNNING: 'Running',
  COMPLETING: 'Finishing',
  COMPLETED: 'Finished',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  TIMEOUT: 'Ran out of time',
  OUT_OF_MEMORY: 'Ran out of memory',
  NODE_FAIL: 'Node failed',
  PREEMPTED: 'Pre-empted',
  SUSPENDED: 'Suspended'
};

const ENDED = ['COMPLETED', 'FAILED', 'CANCELLED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY', 'PREEMPTED', 'DEADLINE', 'BOOT_FAIL'];

export const isEnded = status => ENDED.includes(status);
export const isWithSlurm = status => status !== 'NOT_SENT' && !ENDED.includes(status);
export const isBad = status => ['NOT_SENT', 'FAILED', 'TIMEOUT', 'NODE_FAIL', 'OUT_OF_MEMORY', 'BOOT_FAIL', 'DEADLINE'].includes(status);

export function statusWords(status) {
  if (!status) return '';
  return STATUS_WORDS[status] || String(status).charAt(0) + String(status).slice(1).toLowerCase().replace(/_/g, ' ');
}

// "B3-pdl1"
export const runLabel = run => `B${run.run_number}-${run.name}`;

// "4 of 10 designs, 212 trajectories (of at most 500)"
export function progressText(run) {
  if (run.accepted_designs === null || run.accepted_designs === undefined) return '';
  const designs = `${run.accepted_designs} of ${run.requested_designs} designs`;
  const trajectories = run.trajectories === null || run.trajectories === undefined ? '' : `${run.trajectories} trajectories`;
  const limit = run.max_trajectories ? ` (at most ${run.max_trajectories})` : '';
  return trajectories ? `${designs}, ${trajectories}${limit}` : designs;
}

// The share of the requested designs found, 0 to 100, for a progress bar.
export function progressPercent(run) {
  if (!run.requested_designs || run.accepted_designs === null || run.accepted_designs === undefined) return 0;
  return Math.max(0, Math.min(100, Math.round((100 * run.accepted_designs) / run.requested_designs)));
}

// The binder's chains as separate sequences; BindCraft2 writes "/" between chains.
export const chainsOf = sequence => String(sequence || '').split('/').map(s => s.trim()).filter(Boolean);

// FASTA text of designs (rows of the ranked table).
export function fastaFor(rows) {
  const records = [];
  for (const row of rows) {
    const chains = chainsOf(row.Binder_Sequence);
    chains.forEach((sequence, index) => {
      const name = chains.length > 1 ? `${row.design}_chain${index + 1}` : String(row.design);
      const rank = row.rank !== undefined && row.rank !== null && row.rank !== '' ? ` rank=${row.rank}` : '';
      records.push(`>${name}${rank}\n${sequence}`);
    });
  }
  return records.length ? `${records.join('\n')}\n` : '';
}

// The structure file of a ranked design: BindCraft2 names it <design>.cif, and
// <design>_<target>.cif when a design has one per target.
export function structuresFor(design, structures) {
  return structures.filter(file => file === `${design}.cif` || file.startsWith(`${design}_`));
}

// The ranked table's columns that are not worth a place in the first view.
export const HIDDEN_BY_DEFAULT = /^(settings_|meta_)|^(hash|Binder_Sequence|Interface_Binder_Residues|Interface_Target_Residues)$/;

export const PREFERRED_COLUMNS = [
  'rank', 'design', 'length', 'i_pTM', 'i_pAE', 'i_pDAE', 'pLDDT', 'pTM', 'Hotspot_Contact_Fraction', 'Binder_RMSD',
  'Off_Epitope_Contact_Fraction', 'Interface_BuriedArea', 'Backbone_Clashes', 'All_Atom_Clashes'
];

// The columns shown at first: the preferred ones that the table has, else the
// first ones that are not hidden by default.
export function defaultColumns(columns) {
  const preferred = PREFERRED_COLUMNS.filter(c => columns.includes(c));
  if (preferred.length) return preferred;
  return columns.filter(c => !HIDDEN_BY_DEFAULT.test(c)).slice(0, 12);
}

export function columnType(rows, column) {
  const filled = rows.map(r => r[column]).filter(v => v !== null && v !== undefined && v !== '');
  return filled.length && filled.every(v => typeof v === 'number') ? 'number' : 'text';
}

export function showCell(value) {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(Math.round(value * 1000) / 1000);
  return String(value);
}

// The form fields an example campaign of the installed BindCraft2 fills in.
// `catalog` is the server's /catalog answer; what the form cannot hold is
// returned in `notes` so a person is told rather than left guessing.
export function formFromExample(example, catalog) {
  const s = example.settings || {};
  const notes = [];
  const form = {};
  const modalities = Array.isArray(s.modality) ? s.modality : (s.modality ? [s.modality] : []);
  form.modalities = modalities.filter(m => catalog.modalities.some(c => c.name === m));
  if (form.modalities.length !== modalities.length) notes.push('Some of its modalities are not installed.');
  const shipped = Array.isArray(s.target) ? s.target : (s.target ? [s.target] : []);
  if (s.targets) {
    form.targetMode = 'upload';
    notes.push('This example uses a target file of its own: upload yours and give its chains and hotspots.');
  } else {
    form.targetMode = 'shipped';
    form.shippedTargets = shipped.filter(t => catalog.targets.some(c => c.name === t));
  }
  form.properties = catalog.properties.filter(p => s[p.name] === true).map(p => p.name);
  if (s.core && catalog.cores.some(c => c.name === s.core)) form.core = s.core;
  if (Array.isArray(s.binder_lengths) && s.binder_lengths.length) {
    form.binderLengthMin = String(Math.min(...s.binder_lengths));
    form.binderLengthMax = String(Math.max(...s.binder_lengths));
  }
  if (s.number_of_final_designs !== undefined) form.numberOfFinalDesigns = String(s.number_of_final_designs);
  if (s.max_trajectories !== undefined) form.maxTrajectories = String(s.max_trajectories);
  if (s.campaign_seed !== undefined) form.campaignSeed = String(s.campaign_seed);
  form.thresholds = {};
  for (const t of catalog.thresholds) if (typeof s[t.key] === 'number') form.thresholds[t.key] = String(s[t.key]);
  if (s.filters && typeof s.filters === 'object') {
    form.filters = Object.entries(s.filters).map(([metric, f]) => ({ metric, threshold: String(f.threshold), higher: f.higher === true }));
  }
  if (typeof s.campaign_name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(s.campaign_name)) form.campaignName = s.campaign_name;
  return { form, notes };
}
