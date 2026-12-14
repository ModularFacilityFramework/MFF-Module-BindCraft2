// Reading what a campaign wrote, and the safety of doing so (backend/services/runResults.js, jobFiles.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs/promises');
const os = require('os');
const path = require('path');
const results = require('../backend/services/runResults');
const { createJobFolder, writeJobFiles, renameJobFile, removeJobFolder, OUTSIDE } = require('../backend/services/jobFiles');

const RANKED = 'rank,design,length,Binder_Sequence,i_pTM,hash\n1,design_l63_a_seq0,63,"MKV/QQ",0.91,abc\n2,design_l60_b_seq1,60,MMM,0.85,def\n';

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bc2-results-'));
  const outside = path.join(dir, 'secret');
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, 'x.csv'), 'a,b\n1,2\n');
  const run = path.join(dir, 'ws', 'module-BindCraft2', 'B1-test');
  await createJobFolder(run, [['submit.sh', 'go']]);
  const campaign = path.join(run, 'campaign');
  await fs.mkdir(path.join(campaign, '3_Ranked'), { recursive: true });
  await fs.writeFile(path.join(campaign, '3_Ranked', '!_Ranked.csv'), RANKED);
  await fs.writeFile(path.join(campaign, '3_Ranked', 'design_l63_a_seq0.cif'), 'data_x\n');
  return { dir, run, campaign, outside, done: () => fs.rm(dir, { recursive: true, force: true }) };
}

test('CSV as Python writes it: quotes, commas and doubled quotes inside fields', () => {
  assert.deepStrictEqual(results.parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n\r\n3,\n').rows, [{ a: 'x,1', b: 'he said "hi"' }, { a: '3', b: '' }]);
  assert.deepStrictEqual(results.parseCsv(''), { columns: [], rows: [] });
});

test('the ranked table comes back with numbers as numbers and chains kept as written', async () => {
  const s = await setup();
  try {
    const ranked = await results.readRanked(s.run);
    assert.deepStrictEqual(ranked.columns, ['rank', 'design', 'length', 'Binder_Sequence', 'i_pTM', 'hash']);
    assert.strictEqual(ranked.rows[0].i_pTM, 0.91);
    assert.strictEqual(ranked.rows[0].Binder_Sequence, 'MKV/QQ');
    assert.strictEqual(ranked.rows[1].rank, 2);
    assert.deepStrictEqual(await results.listStructures(s.run), ['design_l63_a_seq0.cif']);
    assert.strictEqual(await results.readSummary(s.run), null);
  } finally {
    await s.done();
  }
});

test('progress comes from the campaign state file, else from the tables', async () => {
  const s = await setup();
  try {
    assert.deepStrictEqual(await results.readProgress(s.run), { accepted: 2, trajectories: 0, rejections: null });
    await fs.writeFile(path.join(s.campaign, '.campaign_state.json'), JSON.stringify({ accepted: 3, trajectories: 40, rejections: { terminated: { mpnn: 5 } } }));
    assert.deepStrictEqual(await results.readProgress(s.run), { accepted: 3, trajectories: 40, rejections: { terminated: { mpnn: 5 } } });
    await fs.rm(path.join(s.campaign, '.campaign_state.json'));
    await fs.rm(s.campaign, { recursive: true });
    assert.strictEqual(await results.readProgress(s.run), null);
  } finally {
    await s.done();
  }
});

test('provenance lists every campaign_metadata record with its checkpoint hashes', async () => {
  const s = await setup();
  try {
    await fs.writeFile(path.join(s.campaign, 'campaign_metadata.json'), JSON.stringify({
      version: '1.0.4', revision: 'abc', settings_digest: 'dd', metadata: { author: 'ann' }, checkpoints: { '/w/mpnn.pt': 'f00' }
    }));
    await fs.writeFile(path.join(s.campaign, 'campaign_metadata_0123456789ab.json'), JSON.stringify({ version: '1.0.5', checkpoints: {} }));
    await fs.writeFile(path.join(s.campaign, 'campaign_metadata_notahash.json'), '{}');
    const records = await results.readProvenance(s.run);
    assert.deepStrictEqual(records.map(r => r.file), ['campaign_metadata.json', 'campaign_metadata_0123456789ab.json']);
    assert.deepStrictEqual(records[0].checkpoints, [{ file: 'mpnn.pt', path: '/w/mpnn.pt', sha256: 'f00' }]);
    assert.deepStrictEqual(await results.readProvenance(path.join(s.run, '..', 'B9-none')), []);
  } finally {
    await s.done();
  }
});

test('a log is read from its end, whole lines, and only the two Slurm logs can be asked for', async () => {
  const s = await setup();
  try {
    assert.deepStrictEqual(await results.readLogTail(s.run, 'out'), { exists: false, truncated: false, text: '' });
    await fs.writeFile(path.join(s.run, 'slurm.out'), `${'x'.repeat(300 * 1024)}\nlast line\n`);
    const tail = await results.readLogTail(s.run, 'out');
    assert.strictEqual(tail.truncated, true);
    assert.ok(tail.text.endsWith('last line\n') && tail.text.length < 260 * 1024);
    await assert.rejects(results.readLogTail(s.run, '../../etc/passwd'), { code: 'EBADNAME' });
    await fs.writeFile(path.join(s.run, 'slurm.err'), 'a\nTraceback\nboom\n');
    assert.match(await results.failureText(s.run, 1), /^Exit code 1\.\na\nTraceback\nboom/);
  } finally {
    await s.done();
  }
});

test('nothing outside the run folder is ever read, whatever the campaign folder links to', async () => {
  const s = await setup();
  try {
    await fs.rm(path.join(s.campaign, '3_Ranked'), { recursive: true });
    await fs.symlink(s.outside, path.join(s.campaign, '3_Ranked'));
    assert.strictEqual(await results.readRanked(s.run), null);
    assert.deepStrictEqual(await results.listStructures(s.run), []);
    await fs.symlink(path.join(s.outside, 'x.csv'), path.join(s.campaign, 'summary.csv'));
    assert.strictEqual(await results.readSummary(s.run), null);
    await fs.symlink(path.join(s.outside, 'x.csv'), path.join(s.run, 'slurm.out'));
    assert.deepStrictEqual(await results.readLogTail(s.run, 'out'), { exists: false, truncated: false, text: '' });
    await assert.rejects(results.openStructure(s.run, '../../secret/x.cif'), { code: 'EBADNAME' });
  } finally {
    await s.done();
  }
});

test('a run folder is made new, rewritten without following links, and removed without following them', async () => {
  const s = await setup();
  try {
    await assert.rejects(createJobFolder(s.run, [['submit.sh', 'again']]), { code: 'EEXIST' });
    await assert.rejects(createJobFolder(path.join(s.run, '..', 'B2-x'), [['../escape', 'x']]), { code: OUTSIDE });
    // a link planted by the job where submit.sh goes is not followed
    await fs.rm(path.join(s.run, 'submit.sh'));
    await fs.symlink(path.join(s.outside, 'x.csv'), path.join(s.run, 'submit.sh'));
    await assert.rejects(writeJobFiles(s.run, [['submit.sh', 'new']]), { code: 'ELOOP' });
    assert.strictEqual(await fs.readFile(path.join(s.outside, 'x.csv'), 'utf8'), 'a,b\n1,2\n');
    await fs.rm(path.join(s.run, 'submit.sh'));
    await writeJobFiles(s.run, [['submit.sh', 'new']]);
    assert.strictEqual(await fs.readFile(path.join(s.run, 'submit.sh'), 'utf8'), 'new');
    await renameJobFile(s.run, 'submit.sh', 'old.sh');
    await renameJobFile(s.run, 'missing', 'whatever');
    assert.ok((await fs.stat(path.join(s.run, 'old.sh'))).isFile());
    await fs.symlink(s.outside, path.join(s.run, 'link'));
    await removeJobFolder(s.run);
    await assert.rejects(fs.lstat(s.run), { code: 'ENOENT' });
    assert.ok((await fs.stat(path.join(s.outside, 'x.csv'))).isFile());
  } finally {
    await s.done();
  }
});
