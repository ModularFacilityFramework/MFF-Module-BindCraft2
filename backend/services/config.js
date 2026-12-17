// This site's own values, from core's configuration (MODULE_BINDCRAFT2_*, see
// module.manifest.json "config"). Every value has the default of the facility's
// own installation, so an unset key still gives a working module. Everything
// that ends up in a job script is checked here against a narrow shape and is
// shell-quoted again where the script is written (scriptBuilder.js).
const DEFAULTS = {
  INSTALL_DIR: '/home/linuxhomes/software/BindCraft2',
  WEIGHTS_DIR: '/home/linuxhomes/software/bindcraft2-weights',
  COMPILE_CACHE_DIR: '/home/linuxhomes/software/bindcraft2-compile-cache',
  ENV_NAME: 'bindcraft2',
  MAMBA_EXE: '/home/linuxhomes/software/micromamba/micromamba',
  MAMBA_ROOT_PREFIX: '/home/linuxhomes/software/micromamba',
  WORKERS_PER_GPU: '1',
  PARTITION: 'gpu',
  CPUS_PER_TASK: '8',
  MEMORY: '64G',
  TIME_LIMIT: '24:00:00'
};

const ABSOLUTE_PATH = /^\/[\w@%+=:,./-]*$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const MEMORY = /^[1-9][0-9]{0,5}[KMGT]?$/;
const TIME = /^([0-9]{1,3}-)?[0-9]{1,3}:[0-9]{2}(:[0-9]{2})?$/;

class ConfigError extends Error {}

function pick(raw, key) {
  const value = raw && raw[key] !== undefined && String(raw[key]).trim() !== '' ? String(raw[key]).trim() : DEFAULTS[key];
  return value;
}

function checked(key, value, ok, what) {
  if (!ok(value)) throw new ConfigError(`MODULE_BINDCRAFT2_${key} is not ${what}: ${JSON.stringify(value)}`);
  return value;
}

function integer(key, value, min, max) {
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`MODULE_BINDCRAFT2_${key} must be a whole number from ${min} to ${max}.`);
  return n;
}

// raw: coreApi.getModuleConfig(). Throws ConfigError for a value that cannot go
// into a job script.
function resolveConfig(raw) {
  const path = key => checked(key, pick(raw, key), v => ABSOLUTE_PATH.test(v) && !v.includes('..'), 'an absolute path');
  return {
    installDir: path('INSTALL_DIR'),
    weightsDir: path('WEIGHTS_DIR'),
    compileCacheDir: path('COMPILE_CACHE_DIR'),
    envName: checked('ENV_NAME', pick(raw, 'ENV_NAME'), v => NAME.test(v), 'an environment name'),
    mambaExe: path('MAMBA_EXE'),
    mambaRootPrefix: path('MAMBA_ROOT_PREFIX'),
    workersPerGpu: integer('WORKERS_PER_GPU', pick(raw, 'WORKERS_PER_GPU'), 1, 8),
    partition: checked('PARTITION', pick(raw, 'PARTITION'), v => NAME.test(v), 'a partition name'),
    cpusPerTask: integer('CPUS_PER_TASK', pick(raw, 'CPUS_PER_TASK'), 1, 96),
    memory: checked('MEMORY', pick(raw, 'MEMORY'), v => MEMORY.test(v), 'a memory size such as 64G'),
    timeLimit: checked('TIME_LIMIT', pick(raw, 'TIME_LIMIT'), v => TIME.test(v), 'a time such as 24:00:00')
  };
}

module.exports = { resolveConfig, ConfigError, DEFAULTS };
