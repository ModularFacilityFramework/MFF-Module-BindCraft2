// What the catalog reads from the installed BindCraft2 (backend/services/catalog.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const { createCatalog, parseNames, parseExamplesTable } = require('../backend/services/catalog');
const { resolveConfig } = require('../backend/services/config');

test('only name lines of a listing are used, not warnings printed before them', () => {
  assert.deepStrictEqual(parseNames('WARNING: something odd here\nhPDL1\n\n  hIL7Ra  \nE0000 jax: CUDA error\n'), ['hPDL1', 'hIL7Ra']);
});

test('the examples table of the BindCraft2 README gives file, kind and description', () => {
  const rows = parseExamplesTable('| File | Kind | What |\n|---|---|---|\n| [pdl1.json](pdl1.json) | Quickstart | The `hPDL1` target. |\nnot a row\n');
  assert.deepStrictEqual(rows, [{ file: 'pdl1.json', kind: 'Quickstart', description: 'The `hPDL1` target.' }]);
});

test('the catalog is read once, from the listings and the files of the installation', async () => {
  const install = await fs.mkdtemp(path.join(os.tmpdir(), 'bc2-catalog-'));
  try {
    await fs.mkdir(path.join(install, 'settings', 'core'), { recursive: true });
    await fs.mkdir(path.join(install, 'settings', 'modality'), { recursive: true });
    await fs.mkdir(path.join(install, 'examples'));
    await fs.writeFile(path.join(install, 'settings', 'core', 'default.json'), JSON.stringify({ min_iptm_final: 0.7, resume: true, min_ptm_final: 'x' }));
    await fs.writeFile(path.join(install, 'settings', 'modality', 'binder.json'), JSON.stringify({ description: 'A de novo binder' }));
    await fs.writeFile(path.join(install, 'pyproject.toml'), 'name = "bindcraft"\nversion = "9.9.9"\n');
    await fs.writeFile(path.join(install, 'examples', 'README.md'), '| [a.json](a.json) | Kind | Does a |\n');
    await fs.writeFile(path.join(install, 'examples', 'a.json'), JSON.stringify({ modality: 'binder' }));
    const calls = [];
    const exec = async (file, args) => {
      calls.push(args.join(' '));
      const flag = args[args.length - 1];
      return { '--list-targets': 'hPDL1\n', '--list-modalities': 'binder\nVHH\n', '--list-properties': 'humanize\n', '--list-core': 'fast\n', '--list-settings': 'resume\nseed_offset\n' }[flag];
    };
    const config = { ...resolveConfig({}), installDir: install };
    const catalog = createCatalog(config, { exec });
    const one = await catalog.get();
    await catalog.get();
    assert.strictEqual(calls.length, 5, 'the five listings are asked once, then kept');
    assert.ok(calls.every(c => c.startsWith('run -n bindcraft2 bindcraft design --list-')));
    assert.strictEqual(one.version, '9.9.9');
    assert.deepStrictEqual(one.modalities, [{ name: 'binder', description: 'A de novo binder' }, { name: 'VHH', description: '' }]);
    assert.deepStrictEqual(one.thresholds, [{ key: 'min_iptm_final', default: 0.7 }]);
    assert.ok(one.knownSettings.includes('min_iptm_final') && one.knownSettings.includes('seed_offset'));
    assert.deepStrictEqual(one.examples, [{ file: 'a.json', kind: 'Kind', description: 'Does a', settings: { modality: 'binder' } }]);
  } finally {
    await fs.rm(install, { recursive: true, force: true });
  }
});

test('a BindCraft2 that lists no modalities is reported, not cached', async () => {
  const catalog = createCatalog(resolveConfig({ INSTALL_DIR: '/nonexistent' }), { exec: async () => '' });
  await assert.rejects(catalog.get(), /listed no modalities/);
});
