// The settings file, the metadata and what is refused (backend/services/campaignBuilder.js).
const test = require('node:test');
const assert = require('node:assert');
const { buildCampaign, FieldError } = require('../backend/services/campaignBuilder');
const { catalog } = require('./helpers');

const context = { runDir: '/ws/module-BindCraft2/B3-pdl1', runLabel: 'B3-pdl1', username: 'ann' };
const base = { campaignName: 'pdl1', modalities: ['binder'], targetMode: 'shipped', shippedTargets: ['hPDL1'], numberOfFinalDesigns: '10' };
const build = (extra = {}) => buildCampaign({ ...base, ...extra }, catalog, context);
const refused = (extra, pattern) => assert.throws(() => build(extra), error => error instanceof FieldError && pattern.test(error.message));

test('a shipped target campaign becomes a plain settings file inside its own run folder', () => {
  const { settings, metadata, summary } = build({ properties: ['humanize'], note: 'first try' });
  assert.deepStrictEqual(settings, {
    modality: 'binder',
    target: 'hPDL1',
    humanize: true,
    campaign_name: 'pdl1',
    project_folder: '/ws/module-BindCraft2/B3-pdl1/campaign',
    number_of_final_designs: 10
  });
  assert.deepStrictEqual(metadata, { author: 'ann', run: 'B3-pdl1', run_note: 'first try' });
  assert.strictEqual(summary.targetLabel, 'hPDL1');
});

test('several modalities and targets stay lists, a single one is a string', () => {
  const { settings } = build({ modalities: ['binder', 'VHH'], shippedTargets: ['hPDL1', 'hIL7Ra'] });
  assert.deepStrictEqual(settings.modality, ['binder', 'VHH']);
  assert.deepStrictEqual(settings.target, ['hPDL1', 'hIL7Ra']);
});

test('names the installed BindCraft2 does not list are refused', () => {
  refused({ modalities: ['nonsense'] }, /not offered/);
  refused({ shippedTargets: ['nope'] }, /not offered/);
  refused({ properties: ['teleport'] }, /not offered/);
  refused({ core: 'warp' }, /not offered/);
  refused({ shippedTargets: [] }, /at least 1 target/);
  refused({ thresholds: { min_nonsense: '0.5' } }, /not offered/);
});

test('an uploaded structure replaces the shipped targets and is written beside the settings', () => {
  const upload = { filename: 'my.pdb', content: 'ATOM      1  N   MET A   1      11.1  22.2  33.3  1.00 20.00           N\n', name: 'mine', chains: 'A', hotspots: 'A54, A56,A66-70' };
  const { settings, files, summary } = build({ targetMode: 'upload', shippedTargets: ['hPDL1'], upload });
  assert.strictEqual(settings.target, undefined);
  assert.deepStrictEqual(settings.targets, [{ name: 'mine', target_path: '/ws/module-BindCraft2/B3-pdl1/target.pdb', chains: 'A', hotspots: 'A54,A56,A66-70' }]);
  assert.deepStrictEqual(files.map(f => f[0]), ['target.pdb']);
  assert.strictEqual(summary.targetLabel, 'mine (uploaded)');
  refused({ targetMode: 'upload', upload: { ...upload, filename: 'x.txt' } }, /\.pdb, \.cif/);
  refused({ targetMode: 'upload', upload: { ...upload, content: 'hello' } }, /no ATOM/);
  refused({ targetMode: 'upload', upload: { ...upload, content: '' } }, /empty/);
  refused({ targetMode: 'upload', upload: { ...upload, chains: 'A;B' } }, /chains/);
  refused({ targetMode: 'upload', upload: { ...upload, hotspots: 'A54;rm -rf' } }, /hotspots/);
  refused({ targetMode: 'upload', upload: { ...upload, name: '../x' } }, /target name/);
});

test('binder lengths, counts and the seed are whole numbers within limits', () => {
  assert.deepStrictEqual(build({ binderLengthMin: '60', binderLengthMax: '90' }).settings.binder_lengths, [60, 90]);
  assert.deepStrictEqual(build({ binderLengthMin: '70', binderLengthMax: '70' }).settings.binder_lengths, [70]);
  assert.strictEqual(build({ maxTrajectories: '500', campaignSeed: '7' }).settings.max_trajectories, 500);
  refused({ binderLengthMin: '60' }, /both binder lengths/);
  refused({ binderLengthMin: '90', binderLengthMax: '60' }, /larger than/);
  refused({ numberOfFinalDesigns: '0' }, /from 1 to/);
  refused({ numberOfFinalDesigns: '' }, /required/);
  refused({ maxTrajectories: '1.5' }, /whole number/);
});

test('campaign names that could be a path are refused', () => {
  for (const name of ['', '../x', 'a b', 'a/b', '-x', 'x'.repeat(49)]) refused({ campaignName: name }, /campaign name/);
});

test('thresholds and filters go in as numbers; filters need a real metric name', () => {
  const { settings } = build({ thresholds: { min_iptm_final: '0.8', min_plddt_refine: '' }, filters: [{ metric: 'i_pTM', threshold: '0.9', higher: true }, { metric: 'Binder_RMSD', threshold: '3', higher: false }] });
  assert.strictEqual(settings.min_iptm_final, 0.8);
  assert.strictEqual(settings.min_plddt_refine, undefined);
  assert.deepStrictEqual(settings.filters, { i_pTM: { threshold: 0.9, higher: true }, Binder_RMSD: { threshold: 3, higher: false } });
  refused({ filters: [{ metric: 'a; b', threshold: '1' }] }, /not a metric name/);
  refused({ filters: [{ metric: 'i_pTM', threshold: 'x' }] }, /must be a number/);
  refused({ filters: [{ metric: 'i_pTM', threshold: '1' }, { metric: 'i_pTM', threshold: '2' }] }, /twice/);
});

test('other settings must be ones BindCraft2 lists, and may not repeat a field above or the site\'s own', () => {
  const { settings } = build({ otherSettings: [{ key: 'resume', value: 'false' }, { key: 'seed_offset', value: '12' }] });
  assert.strictEqual(settings.resume, false);
  assert.strictEqual(settings.seed_offset, 12);
  refused({ otherSettings: [{ key: 'made_up', value: '1' }] }, /not one the installed/);
  refused({ otherSettings: [{ key: 'campaign_name', value: 'x' }] }, /own field/);
  refused({ otherSettings: [{ key: 'min_iptm_final', value: '0.5' }], thresholds: { min_iptm_final: '0.8' } }, /own field/);
  refused({ otherSettings: [{ key: 'gpu_ids', value: '[0,1]' }] }, /decided by the site/);
  refused({ otherSettings: [{ key: 'resume', value: '1' }, { key: 'resume', value: '2' }] }, /twice/);
});

test('text typed by a person only ever reaches the JSON, never a command', () => {
  const { settings, extraArguments } = build({ note: "$(touch /tmp/x); `id` ' \" ", otherSettings: [{ key: 'seed_offset', value: '$(rm -rf ~)' }] });
  assert.strictEqual(settings.seed_offset, '$(rm -rf ~)');
  assert.deepStrictEqual(extraArguments, []);
});
