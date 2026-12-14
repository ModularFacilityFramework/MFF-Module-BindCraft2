// What the installed BindCraft2 offers, read at run time so the pages follow
// the installed version: the target, modality, design-property and core-profile
// names come from `bindcraft design --list-*` (a listing only: no GPU, nothing
// is designed, about 0.2 s each), the settings BindCraft2 accepts from
// `--list-settings`, and the descriptions, defaults and example campaigns from
// the files the installation itself ships and its own help reads. Nothing is
// hard-coded here except where those files are.
const { execFile } = require('child_process');
const fsp = require('fs/promises');
const path = require('path');

const LIST_FLAGS = {
  targets: '--list-targets',
  modalities: '--list-modalities',
  properties: '--list-properties',
  cores: '--list-core',
  settings: '--list-settings'
};
const TIERS = { targets: 'target', modalities: 'modality', properties: 'property', cores: 'core' };
const CACHE_MS = 5 * 60 * 1000;
const NAME_LINE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/;

// The acceptance thresholds the New campaign page offers as fields, by the
// installed version's own defaults file: only those it has are shown.
const THRESHOLD_KEYS = [
  'min_plddt_refine', 'min_plddt_mutate', 'min_iptm_final', 'min_ptm_final', 'max_ipae_final', 'min_monomer_plddt_final'
];

function run(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 30000, maxBuffer: 1024 * 1024, ...options }, (err, stdout, stderr) => {
      if (err) return reject(Object.assign(err, { stderr }));
      resolve(stdout);
    });
  });
}

// Lines of a listing that are names (jax or conda may print warnings first).
function parseNames(stdout) {
  return String(stdout).split('\n').map(line => line.trim()).filter(line => NAME_LINE.test(line));
}

async function readJson(file) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch (err) {
    return null;
  }
}

async function describePresets(installDir, tier, names) {
  return Promise.all(names.map(async name => {
    const preset = await readJson(path.join(installDir, 'settings', tier, `${name}.json`));
    return { name, description: preset && typeof preset.description === 'string' ? preset.description : '' };
  }));
}

// The rows of examples/README.md's table: | [file.json](file.json) | Kind | What it requests |
function parseExamplesTable(markdown) {
  const rows = [];
  for (const line of String(markdown).split('\n')) {
    const m = /^\|\s*\[([\w.-]+\.json)\]\([^)]*\)\s*\|\s*([^|]*?)\s*\|\s*([^|]*?)\s*\|\s*$/.exec(line);
    if (m) rows.push({ file: m[1], kind: m[2], description: m[3] });
  }
  return rows;
}

// A version's example campaign files, each with the form fields it fills in.
async function readExamples(installDir) {
  let table = [];
  try {
    table = parseExamplesTable(await fsp.readFile(path.join(installDir, 'examples', 'README.md'), 'utf8'));
  } catch (err) {
    table = [];
  }
  const examples = [];
  for (const row of table) {
    const body = await readJson(path.join(installDir, 'examples', row.file));
    if (body) examples.push({ ...row, settings: body });
  }
  return examples;
}

async function readVersion(installDir) {
  try {
    const text = await fsp.readFile(path.join(installDir, 'pyproject.toml'), 'utf8');
    const m = /^version\s*=\s*"([^"]+)"/m.exec(text);
    return m ? m[1] : '';
  } catch (err) {
    return '';
  }
}

// config: services/config.js. exec: (file, args, options) => stdout, replaceable in tests.
function createCatalog(config, { exec = run, now = Date.now } = {}) {
  let cached = null;

  async function list(kind) {
    const args = ['run', '-n', config.envName, 'bindcraft', 'design', LIST_FLAGS[kind]];
    const stdout = await exec(config.mambaExe, args, { env: { ...process.env, MAMBA_ROOT_PREFIX: config.mambaRootPrefix } });
    return parseNames(stdout);
  }

  async function build() {
    const [targets, modalities, properties, cores, settings] = await Promise.all(Object.keys(LIST_FLAGS).map(list));
    const defaults = await readJson(path.join(config.installDir, 'settings', 'core', 'default.json')) || {};
    const known = new Set([...settings, ...Object.keys(defaults)]);
    return {
      version: await readVersion(config.installDir),
      targets: await describePresets(config.installDir, TIERS.targets, targets),
      modalities: await describePresets(config.installDir, TIERS.modalities, modalities),
      properties: await describePresets(config.installDir, TIERS.properties, properties),
      cores: await describePresets(config.installDir, TIERS.cores, cores),
      settings: settings.sort(),
      knownSettings: [...known].sort(),
      thresholds: THRESHOLD_KEYS.filter(key => typeof defaults[key] === 'number').map(key => ({ key, default: defaults[key] })),
      examples: await readExamples(config.installDir)
    };
  }

  return {
    // The listing, kept for five minutes; a failed read is not kept.
    async get() {
      if (cached && now() - cached.at < CACHE_MS) return cached.value;
      const value = await build();
      if (!value.modalities.length) throw new Error('BindCraft2 listed no modalities; is it installed at the configured folder and environment?');
      cached = { at: now(), value };
      return value;
    },
    forget() { cached = null; }
  };
}

module.exports = { createCatalog, parseNames, parseExamplesTable, THRESHOLD_KEYS };
