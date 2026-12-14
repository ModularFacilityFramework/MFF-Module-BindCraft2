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
  const guard = script.slice(script.indexOf('devices=$('), script.indexOf('# Compiled code'));
  const two = spawnSync('bash', ['-c', guard], { env: { CUDA_VISIBLE_DEVICES: '0,1', PATH: process.env.PATH } });
  assert.strictEqual(two.status, 3);
  assert.match(String(two.stderr), /exactly one is needed/);
  assert.strictEqual(spawnSync('bash', ['-c', guard], { env: { CUDA_VISIBLE_DEVICES: 'MIG-abc', PATH: process.env.PATH } }).status, 0);
  assert.strictEqual(spawnSync('bash', ['-c', guard], { env: { PATH: process.env.PATH } }).status, 3);
});

test('the compile cache is private to the user, with one folder per card below it', () => {
  assert.match(script, /cache_root='\/home\/linuxhomes\/software\/bindcraft2-compile-cache'/);
  assert.match(script, /user_cache="\$cache_root\/\$\(id -un\)"/);
  assert.match(script, /chmod 700 "\$user_cache"/);
  assert.match(script, /export JAX_COMPILATION_CACHE_DIR="\$user_cache\/\$card"/);
  assert.doesNotMatch(script, /JAX_COMPILATION_CACHE_DIR="\$cache_root/);
  assert.ok(script.indexOf('chmod 700') < script.indexOf('export JAX_COMPILATION_CACHE_DIR'));
});

test('the cache folder is made 700 for the user, and refused when it belongs to somebody else', async () => {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bc2-cache-'));
  try {
    const custom = buildSubmitScript({ jobName: 'x', config: { ...config, compileCacheDir: root } });
    // a fake nvidia-smi names the card
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'nvidia-smi'), '#!/bin/bash\necho "NVIDIA RTX 6000"\n', { mode: 0o755 });
    const part = custom.slice(custom.indexOf('# Compiled code'), custom.indexOf('bindcraft design settings.json'));
    const run = () => spawnSync('bash', ['-c', `${part}\necho "CACHE=$JAX_COMPILATION_CACHE_DIR"`], { env: { CUDA_VISIBLE_DEVICES: '0', PATH: `${bin}:${process.env.PATH}` }, encoding: 'utf8' });
    const user = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
    const out = run();
    assert.match(out.stdout, new RegExp(`CACHE=${root}/${user}/NVIDIA_RTX_6000\\n`));
    assert.strictEqual(fs.statSync(path.join(root, user)).mode & 0o777, 0o700);
    assert.ok(fs.statSync(path.join(root, user, 'NVIDIA_RTX_6000')).isDirectory());
    // a folder of that name that is not the user's (here: a link to somebody's) is not used
    fs.rmSync(path.join(root, user), { recursive: true });
    fs.mkdirSync(path.join(root, 'elsewhere'));
    fs.symlinkSync(path.join(root, 'elsewhere'), path.join(root, user));
    const linked = run();
    assert.doesNotMatch(linked.stdout, /CACHE=.+\S/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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
