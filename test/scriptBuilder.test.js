// The Slurm script and the site configuration it is made from.
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const { buildSubmitScript, commandLine } = require('../backend/services/scriptBuilder');
const { resolveConfig, ConfigError } = require('../backend/services/config');

const config = resolveConfig({});
const script = buildSubmitScript({ jobName: 'bc2-pdl1', config });

test('the defaults are this site\'s BindCraft2 installation', () => {
  assert.strictEqual(config.installDir, '/home/linuxhomes/software/BindCraft2');
  assert.strictEqual(config.weightsDir, '/home/linuxhomes/software/bindcraft2-weights');
  assert.strictEqual(config.compileCacheDir, '/home/linuxhomes/software/bindcraft2-compile-cache');
  assert.strictEqual(config.workersPerGpu, 1);
});

test('the script asks Slurm for one GPU slice and runs the design command', () => {
  assert.match(script, /^#!\/bin\/bash\n#SBATCH --job-name=bc2-pdl1\n/);
  assert.match(script, /#SBATCH --partition=gpu\n#SBATCH --gres=gpu:1\n/);
  assert.match(script, /#SBATCH --cpus-per-task=8\n#SBATCH --mem=64G\n#SBATCH --time=24:00:00\n/);
  assert.match(script, /^micromamba activate 'bindcraft2'$/m);
  assert.match(script, /^export BINDCRAFT_WEIGHTS='\/home\/linuxhomes\/software\/bindcraft2-weights'$/m);
  assert.match(script, /^export BINDCRAFT_WORKERS_PER_GPU='1'$/m);
  assert.match(script, /^bindcraft design settings\.json --metadata metadata\.json$/m);
  assert.strictEqual(commandLine(), 'bindcraft design settings.json --metadata metadata.json');
});

test('the script is valid bash and never starts with more than one GPU device', () => {
  assert.strictEqual(spawnSync('bash', ['-n'], { input: script }).status, 0);
  assert.match(script, /exit 3/);
  assert.ok(script.indexOf('exit 3') < script.indexOf('bindcraft design'));
  // run only the guard, with two devices visible and then one
  const guard = script.slice(script.indexOf('devices=$('), script.indexOf('# One compile cache'));
  const two = spawnSync('bash', ['-c', guard], { env: { CUDA_VISIBLE_DEVICES: '0,1', PATH: process.env.PATH } });
  assert.strictEqual(two.status, 3);
  assert.match(String(two.stderr), /exactly one is needed/);
  assert.strictEqual(spawnSync('bash', ['-c', guard], { env: { CUDA_VISIBLE_DEVICES: 'MIG-abc', PATH: process.env.PATH } }).status, 0);
  assert.strictEqual(spawnSync('bash', ['-c', guard], { env: { PATH: process.env.PATH } }).status, 3);
});

test('the compile cache gets one folder per card, written by the script, not set to the shared root', () => {
  assert.match(script, /cache_root='\/home\/linuxhomes\/software\/bindcraft2-compile-cache'/);
  assert.match(script, /export JAX_COMPILATION_CACHE_DIR="\$cache_root\/\$card"/);
  assert.doesNotMatch(script, /^export JAX_COMPILATION_CACHE_DIR='/m);
});

test('extra environment and arguments for a later addition are quoted', () => {
  const extra = buildSubmitScript({ jobName: 'bc2-a', config, extraEnvironment: ["MSA_STORE=/x y/it's"], extraArguments: ['--set', 'a=b c'] });
  assert.match(extra, /^export MSA_STORE='\/x y\/it'\\''s'$/m);
  assert.match(extra, /^bindcraft design settings\.json --metadata metadata\.json '--set' 'a=b c'$/m);
  assert.strictEqual(spawnSync('bash', ['-n'], { input: extra }).status, 0);
  assert.throws(() => buildSubmitScript({ jobName: 'x', config, extraEnvironment: ['lower=1'] }), /Not an environment line/);
});

test('a site value that could break out of the script is refused', () => {
  for (const bad of [{ INSTALL_DIR: '/a; rm -rf /' }, { WEIGHTS_DIR: 'relative/path' }, { ENV_NAME: "x'y" }, { MEMORY: '64G; id' }, { TIME_LIMIT: 'forever' },
    { WORKERS_PER_GPU: '0' }, { CPUS_PER_TASK: 'many' }, { PARTITION: 'gpu --wrap=id' }, { COMPILE_CACHE_DIR: '/a/../b' }]) {
    assert.throws(() => resolveConfig(bad), ConfigError, JSON.stringify(bad));
  }
  assert.strictEqual(resolveConfig({ MEMORY: '128G', TIME_LIMIT: '2-00:00:00', PARTITION: 'gpu2' }).memory, '128G');
});
