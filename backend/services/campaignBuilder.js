// The ONE place a campaign is put together: the form's fields in, the settings
// file, the command line's flags and the metadata file out. Nothing about what
// BindCraft2 runs is decided anywhere else (the script builder only wraps these
// in a Slurm job), so a later addition - the central MSA store, a site
// ProteinMPNN, depositing MSAs - changes this file and the script's hook only.
//
// Pure: no disk, no database, no Slurm. Everything a person typed is checked
// against a narrow shape or against what the installed BindCraft2 lists
// (catalog.js) before it is allowed into the settings file; the settings file
// is JSON, so nothing a person types is ever part of a shell command line.
class FieldError extends Error {}

const refuse = message => { throw new FieldError(message); };

const CAMPAIGN_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const TARGET_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const CHAIN_LIST = /^[A-Za-z0-9](,[A-Za-z0-9])*$/;
const SPAN_LIST = /^[A-Za-z]?[0-9]{1,5}(-[0-9]{1,5})?(,[A-Za-z]?[0-9]{1,5}(-[0-9]{1,5})?)*$/;
const METRIC_NAME = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;
const STRUCTURE_FILE = /\.(pdb|cif|mmcif)$/i;
// Core reads a JSON request body up to 1 MB, so the structure travels inside the
// request within that.
const MAX_STRUCTURE_BYTES = 900 * 1024;
const MAX_NOTE = 2000;
const MAX_OTHER_SETTINGS = 40;
const MAX_FILTERS = 20;

// Settings the form's own fields set, or that this module sets (where the
// campaign lives) or the site decides (GPU use). "Other settings" may not
// repeat them.
const FIELD_SETTINGS = [
  'modality', 'target', 'targets', 'core', 'campaign_name', 'binder_name', 'project_folder', 'binder_lengths',
  'number_of_final_designs', 'max_trajectories', 'campaign_seed', 'filters'
];
const SITE_SETTINGS = ['gpu_ids', 'design_workers', 'max_workers_per_gpu', 'auto_multi_gpu'];

function text(value, what, { max = 200, required = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) refuse(`${what} is required.`);
    return '';
  }
  if (typeof value !== 'string') refuse(`${what} must be text.`);
  if (value.length > max) refuse(`${what} is too long (at most ${max} characters).`);
  return value.trim();
}

function whole(value, what, min, max, { required = false } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) refuse(`${what} is required.`);
    return null;
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) refuse(`${what} must be a whole number from ${min} to ${max}.`);
  return n;
}

function number(value, what) {
  const n = Number(value);
  if (value === '' || value === null || typeof value === 'boolean' || !Number.isFinite(n)) refuse(`${what} must be a number.`);
  return n;
}

function namesFrom(list, allowed, what, { min = 0 } = {}) {
  const names = Array.isArray(list) ? list : [];
  const wanted = [...new Set(names.map(String))];
  const offered = new Set(allowed.map(entry => entry.name));
  for (const name of wanted) if (!offered.has(name)) refuse(`${what} "${name}" is not offered by the installed BindCraft2.`);
  if (wanted.length < min) refuse(`Pick at least ${min} ${what.toLowerCase()}.`);
  return wanted;
}

function structureTarget(upload, runDir) {
  if (!upload || typeof upload !== 'object') refuse('Upload a target structure, or pick a shipped target.');
  const filename = text(upload.filename, 'The structure file name', { max: 255, required: true });
  if (!STRUCTURE_FILE.test(filename)) refuse('The target structure must be a .pdb, .cif or .mmcif file.');
  const content = typeof upload.content === 'string' ? upload.content : '';
  if (!content) refuse('The target structure file is empty.');
  if (Buffer.byteLength(content) > MAX_STRUCTURE_BYTES) refuse('The target structure file is larger than 900 KB. Crop the target to the chains and residues the binder needs, or use a PDB file instead of mmCIF.');
  // eslint-disable-next-line no-control-regex
  if (/\u0000/.test(content)) refuse('The target structure file is not a text PDB or mmCIF file.');
  if (!/^ATOM\s|^HETATM\s|^_atom_site\./m.test(content)) refuse('The target structure file has no ATOM records.');
  const extension = filename.slice(filename.lastIndexOf('.')).toLowerCase();
  const stored = `target${extension === '.mmcif' ? '.cif' : extension}`;
  const name = text(upload.name, 'The target name', { max: 32, required: true });
  if (!TARGET_NAME.test(name)) refuse('The target name may use letters, digits, - and _ only.');
  const chains = text(upload.chains, 'The target chains', { max: 40, required: true }).replace(/\s+/g, '');
  if (!CHAIN_LIST.test(chains)) refuse('The target chains are written as letters or digits separated by commas, for example A or A,B.');
  const entry = { name, target_path: `${runDir}/${stored}`, chains };
  for (const [field, label] of [['hotspots', 'The hotspots'], ['coldspots', 'The coldspots']]) {
    const value = text(upload[field], label, { max: 400 }).replace(/\s+/g, '');
    if (!value) continue;
    if (!SPAN_LIST.test(value)) refuse(`${label} are written as residue numbers or ranges separated by commas, for example A54,A56,A66-70.`);
    entry[field] = value;
  }
  return { entry, file: { name: stored, content } };
}

function acceptance(form, catalog) {
  const given = form.thresholds && typeof form.thresholds === 'object' ? form.thresholds : {};
  const allowed = new Set(catalog.thresholds.map(t => t.key));
  const out = {};
  for (const [key, raw] of Object.entries(given)) {
    if (raw === '' || raw === null || raw === undefined) continue;
    if (!allowed.has(key)) refuse(`The threshold ${key} is not offered by the installed BindCraft2.`);
    out[key] = number(raw, `The threshold ${key}`);
  }
  return out;
}

function metricFilters(list) {
  if (list === undefined || list === null || (Array.isArray(list) && list.length === 0)) return null;
  if (!Array.isArray(list)) refuse('The filters must be a list.');
  if (list.length > MAX_FILTERS) refuse(`At most ${MAX_FILTERS} filters.`);
  const out = {};
  for (const entry of list) {
    const metric = text(entry && entry.metric, 'A filter metric', { max: 64, required: true });
    if (!METRIC_NAME.test(metric)) refuse(`The filter metric "${metric}" is not a metric name.`);
    if (out[metric]) refuse(`The filter on ${metric} is given twice.`);
    out[metric] = { threshold: number(entry.threshold, `The threshold of the ${metric} filter`), higher: entry.higher === true || entry.higher === 'true' };
  }
  return out;
}

// A value typed in the "Other settings" table: JSON where it reads as JSON
// (numbers, true/false, lists), else the text itself.
function settingValue(raw) {
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (typeof value !== 'string') return value;
  if (value === '') return refuse('A setting needs a value.');
  if (value.length > 2000) refuse('A setting value is too long.');
  try {
    return JSON.parse(value);
  } catch (err) {
    return value;
  }
}

function otherSettings(list, catalog, taken) {
  if (!Array.isArray(list) || list.length === 0) return {};
  if (list.length > MAX_OTHER_SETTINGS) refuse(`At most ${MAX_OTHER_SETTINGS} other settings.`);
  const known = new Set(catalog.knownSettings);
  const out = {};
  for (const entry of list) {
    const key = text(entry && entry.key, 'A setting name', { max: 80, required: true });
    if (!known.has(key)) refuse(`The setting ${key} is not one the installed BindCraft2 lists.`);
    if (FIELD_SETTINGS.includes(key) || taken.has(key)) refuse(`The setting ${key} has its own field above; use that.`);
    if (SITE_SETTINGS.includes(key)) refuse(`The setting ${key} is decided by the site, because a campaign gets one GPU slice.`);
    if (key in out) refuse(`The setting ${key} is given twice.`);
    out[key] = settingValue(entry.value);
  }
  return out;
}

// form: the New campaign page's fields. catalog: catalog.js's answer.
// context: { runDir (absolute, the run folder), runLabel ("B3-pdl1"), username }.
// Returns { settings, metadata, files: [[name, content]], arguments, summary }.
function buildCampaign(form, catalog, context) {
  const f = form && typeof form === 'object' ? form : {};
  const name = text(f.campaignName, 'The campaign name', { max: 48, required: true });
  if (!CAMPAIGN_NAME.test(name)) refuse('The campaign name may use letters, digits, - and _ only, and must start with a letter or digit.');
  const note = text(f.note, 'The run note', { max: MAX_NOTE });

  const modalities = namesFrom(f.modalities && f.modalities.length ? f.modalities : ['binder'], catalog.modalities, 'Modality', { min: 1 });
  const properties = namesFrom(f.properties, catalog.properties, 'Design property');
  const core = text(f.core, 'The core profile', { max: 80 });
  if (core && !catalog.cores.some(c => c.name === core)) refuse(`The core profile "${core}" is not offered by the installed BindCraft2.`);

  const settings = { modality: modalities.length === 1 ? modalities[0] : modalities };
  const files = [];
  let targetLabel;
  if (f.targetMode === 'upload') {
    const { entry, file } = structureTarget(f.upload, context.runDir);
    settings.targets = [entry];
    files.push([file.name, file.content]);
    targetLabel = `${entry.name} (uploaded)`;
  } else {
    const shipped = namesFrom(f.shippedTargets, catalog.targets, 'Target', { min: 1 });
    settings.target = shipped.length === 1 ? shipped[0] : shipped;
    targetLabel = shipped.join(' + ');
  }
  if (core) settings.core = core;
  for (const property of properties) settings[property] = true;

  settings.campaign_name = name;
  settings.project_folder = `${context.runDir}/campaign`;

  const min = whole(f.binderLengthMin, 'The smallest binder length', 5, 1500);
  const max = whole(f.binderLengthMax, 'The largest binder length', 5, 1500);
  if ((min === null) !== (max === null)) refuse('Give both binder lengths, or neither to use the modality\'s own.');
  if (min !== null) {
    if (min > max) refuse('The smallest binder length is larger than the largest.');
    settings.binder_lengths = min === max ? [min] : [min, max];
  }
  const designs = whole(f.numberOfFinalDesigns, 'The number of final designs', 1, 10000, { required: true });
  settings.number_of_final_designs = designs;
  const trajectories = whole(f.maxTrajectories, 'The most trajectories', 1, 1000000);
  if (trajectories !== null) settings.max_trajectories = trajectories;
  const seed = whole(f.campaignSeed, 'The campaign seed', 0, 2147483647);
  if (seed !== null) settings.campaign_seed = seed;

  const thresholds = acceptance(f, catalog);
  Object.assign(settings, thresholds);
  const filters = metricFilters(f.filters);
  if (filters) settings.filters = filters;
  Object.assign(settings, otherSettings(f.otherSettings, catalog, new Set(Object.keys(settings))));

  const metadata = { author: String(context.username || ''), run: context.runLabel };
  if (note) metadata.run_note = note;
  // Where a later addition (MSA store, site ProteinMPNN, MSA deposit) adds its
  // own flags: they go after the settings file and the metadata on the command line.
  const extraArguments = [];

  return {
    settings,
    metadata,
    files,
    extraArguments,
    note,
    summary: {
      name,
      modality: modalities.join(', '),
      targetLabel,
      requestedDesigns: designs,
      maxTrajectories: trajectories
    }
  };
}

module.exports = { buildCampaign, FieldError, MAX_STRUCTURE_BYTES, CAMPAIGN_NAME };
