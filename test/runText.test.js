// The words, files and form fills of the pages (frontend/runText.js).
const test = require('node:test');
const assert = require('node:assert');
const { catalog, loadFrontend } = require('./helpers');

const t = loadFrontend('runText.js');
// values made inside the loader's sandbox have another Array, which deepStrictEqual refuses
const plain = value => JSON.parse(JSON.stringify(value));

test('a state is shown in plain words and ended states are told from running ones', () => {
  assert.strictEqual(t.statusWords('PENDING'), 'Waiting in the queue');
  assert.strictEqual(t.statusWords('NOT_SENT'), 'Not sent');
  assert.strictEqual(t.statusWords('SOME_NEW_STATE'), 'Some new state');
  assert.ok(t.isWithSlurm('RUNNING') && t.isWithSlurm('PENDING') && !t.isWithSlurm('COMPLETED') && !t.isWithSlurm('NOT_SENT'));
  assert.ok(t.isBad('FAILED') && t.isBad('NOT_SENT') && !t.isBad('CANCELLED') && !t.isBad('COMPLETED'));
});

test('progress is accepted designs of those wanted, and trajectories spent', () => {
  const run = { accepted_designs: 4, requested_designs: 10, trajectories: 212, max_trajectories: 500 };
  assert.strictEqual(t.progressText(run), '4 of 10 designs, 212 trajectories (at most 500)');
  assert.strictEqual(t.progressPercent(run), 40);
  assert.strictEqual(t.progressText({ accepted_designs: null }), '');
  assert.strictEqual(t.progressPercent({ accepted_designs: 30, requested_designs: 10 }), 100);
});

test('FASTA has one record per chain, named by design', () => {
  assert.strictEqual(t.fastaFor([{ design: 'd1', rank: 1, Binder_Sequence: 'AAA/BBB' }, { design: 'd2', Binder_Sequence: 'CC' }]),
    '>d1_chain1 rank=1\nAAA\n>d1_chain2 rank=1\nBBB\n>d2\nCC\n');
  assert.strictEqual(t.fastaFor([]), '');
});

test('the structure files of a design are found by name', () => {
  assert.deepStrictEqual(plain(t.structuresFor('d1', ['d1.cif', 'd1_hPDL1.cif', 'd10.cif', 'd2.cif'])), ['d1.cif', 'd1_hPDL1.cif']);
});

test('the ranked table shows the main metrics first and a column is typed by its values', () => {
  assert.deepStrictEqual(plain(t.defaultColumns(['rank', 'design', 'hash', 'i_pTM', 'meta_x'])), ['rank', 'design', 'i_pTM']);
  assert.strictEqual(t.columnType([{ a: 1 }, { a: 2.5 }, { a: null }], 'a'), 'number');
  assert.strictEqual(t.columnType([{ a: 1 }, { a: 'x' }], 'a'), 'text');
  assert.strictEqual(t.showCell(0.912345), '0.912');
  assert.strictEqual(t.showCell(null), '');
});

test('an example campaign fills in the form and says what it could not', () => {
  const { form, notes } = plain(t.formFromExample({ settings: {
    modality: ['binder', 'gone'], target: 'hPDL1', humanize: true, number_of_final_designs: 25, binder_lengths: [90, 60],
    min_iptm_final: 0.8, filters: { i_pTM: { threshold: 0.9, higher: true } }, campaign_name: 'pdl1'
  } }, catalog));
  assert.deepStrictEqual(form.modalities, ['binder']);
  assert.deepStrictEqual(form.shippedTargets, ['hPDL1']);
  assert.deepStrictEqual(form.properties, ['humanize']);
  assert.deepStrictEqual([form.binderLengthMin, form.binderLengthMax, form.numberOfFinalDesigns], ['60', '90', '25']);
  assert.deepStrictEqual(form.thresholds, { min_iptm_final: '0.8' });
  assert.deepStrictEqual(form.filters, [{ metric: 'i_pTM', threshold: '0.9', higher: true }]);
  assert.strictEqual(form.campaignName, 'pdl1');
  assert.deepStrictEqual(notes, ['Some of its modalities are not installed.']);
  const own = plain(t.formFromExample({ settings: { modality: 'binder', targets: [{ name: 'x' }] } }, catalog));
  assert.strictEqual(own.form.targetMode, 'upload');
  assert.match(own.notes[0], /target file of its own/);
});
