// The module's Setup page values: the folders of the BindCraft2 installation. They
// are saved in bindcraft2_settings (one row per key) and edited on the Setup page by
// whoever holds the module's `setup` page (administrators and developers by default).
// A saved value wins over a MODULE_BINDCRAFT2_* value in core's .env, which wins over
// today's built-in value (legacyPaths.js, temporary).
const fs = require('fs/promises');
const LEGACY_PATHS = require('./legacyPaths');
const { ABSOLUTE_PATH } = require('./config');

const FIELDS = [
  { key: 'INSTALL_DIR', label: 'BindCraft2 installation folder', what: 'the folder BindCraft2 is installed in (the clone is the installation)' },
  { key: 'WEIGHTS_DIR', label: 'Weights folder', what: 'the folder with the AlphaFold weights' },
  { key: 'COMPILE_CACHE_DIR', label: 'Compile cache folder', what: 'the folder that holds the compiled code of the cards; every user gets a private folder of their own under it' },
  { key: 'MAMBA_EXE', label: 'micromamba program', what: 'the micromamba program that starts BindCraft2' },
  { key: 'MAMBA_ROOT_PREFIX', label: 'micromamba folder', what: 'the micromamba root folder' }
];
const KEYS = FIELDS.map(f => f.key);

class SettingError extends Error {}

// values: { KEY: 'text' }. Only the five keys, each an absolute path of plain
// characters (it ends up in a job script, which also quotes it again).
function validateValues(values) {
  if (!values || typeof values !== 'object' || Array.isArray(values)) throw new SettingError('Nothing to save.');
  const clean = {};
  for (const [key, raw] of Object.entries(values)) {
    const field = FIELDS.find(f => f.key === key);
    if (!field) throw new SettingError(`"${key}" is not a setting of this module.`);
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) throw new SettingError(`${field.label}: enter the full path.`);
    if (value.length > 1000 || !ABSOLUTE_PATH.test(value) || value.includes('..')) {
      throw new SettingError(`${field.label}: enter a full path starting with / (letters, digits and - _ . / only, no ..).`);
    }
    clean[key] = value.replace(/\/+$/, '') || '/';
  }
  if (!Object.keys(clean).length) throw new SettingError('Nothing to save.');
  return clean;
}

async function readSaved(pool) {
  const conn = await pool.getConnection();
  try {
    const rows = await conn.query('SELECT setting_key, setting_value FROM bindcraft2_settings');
    return Object.fromEntries(rows.filter(r => KEYS.includes(r.setting_key)).map(r => [r.setting_key, r.setting_value]));
  } finally {
    conn.release();
  }
}

async function saveValues(pool, userId, values) {
  const conn = await pool.getConnection();
  try {
    for (const [key, value] of Object.entries(values)) {
      await conn.query(
        'INSERT INTO bindcraft2_settings (setting_key, setting_value, updated_by, updated_at) VALUES (?, ?, ?, ?) '
        + 'ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)',
        [key, value, userId === undefined ? null : userId, new Date()]
      );
    }
  } finally {
    conn.release();
  }
}

// What core's .env gives (MODULE_BINDCRAFT2_*, as coreApi.getModuleConfig() returns it).
const fromEnvironment = (raw, key) => (raw && raw[key] !== undefined && String(raw[key]).trim() !== '' ? String(raw[key]).trim() : null);

// The values the module works with: the whole configuration of core's .env with the
// saved folders over it. resolveConfig (config.js) fills in whatever is still unset.
async function effectiveRaw(coreApi, pool) {
  return { ...(coreApi.getModuleConfig() || {}), ...(await readSaved(pool)) };
}

// Once: every folder with no saved value gets today's value saved - the value from
// core's .env if there is one, else the built-in one - so that nothing changes for
// campaigns being sent now and the value is on the Setup page from the start.
async function seedMissing(coreApi, pool) {
  const saved = await readSaved(pool);
  const raw = coreApi.getModuleConfig() || {};
  const missing = {};
  for (const key of KEYS) {
    if (saved[key] !== undefined) continue;
    const value = fromEnvironment(raw, key) || LEGACY_PATHS[key];
    if (value && ABSOLUTE_PATH.test(value) && !value.includes('..')) missing[key] = value;
  }
  if (Object.keys(missing).length) await saveValues(pool, null, missing);
  return Object.keys(missing);
}

// For the Setup page: each folder with its value and whether it is there on the server.
async function describe(coreApi, pool) {
  const saved = await readSaved(pool);
  const raw = coreApi.getModuleConfig() || {};
  const out = [];
  for (const field of FIELDS) {
    const source = saved[field.key] !== undefined ? 'saved' : (fromEnvironment(raw, field.key) ? 'environment' : 'built-in');
    const value = saved[field.key] !== undefined ? saved[field.key] : (fromEnvironment(raw, field.key) || LEGACY_PATHS[field.key] || '');
    let exists = false;
    try { await fs.stat(value); exists = true; } catch (err) { exists = false; }
    out.push({ key: field.key, label: field.label, what: field.what, value, source, exists });
  }
  return out;
}

module.exports = { FIELDS, KEYS, SettingError, validateValues, readSaved, saveValues, effectiveRaw, seedMissing, describe };
