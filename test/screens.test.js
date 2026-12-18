// Rules that hold for every screen of the module, checked on the source.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const files = dir => fs.readdirSync(dir, { withFileTypes: true })
  .flatMap(entry => (entry.isDirectory() ? files(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
const sources = files(path.join(__dirname, '..', 'frontend')).filter(name => name.endsWith('.js'));
const read = name => fs.readFileSync(path.join(__dirname, '..', 'frontend', name), 'utf8');

test('no browser popup and nothing opens in a new tab or window', () => {
  for (const file of sources) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /\b(window\.)?(confirm|alert|prompt)\(/, file);
    assert.doesNotMatch(text, /window\.open\(|_blank/, file);
  }
});

test('every date shown is day month year, through core\'s formatter', () => {
  for (const file of sources) {
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /toLocale(Date|Time)?String|toISOString|Intl\.DateTimeFormat|type="date"|datetime-local/, file);
  }
  assert.match(read('components/Runs.js'), /coreApi\.dates\.formatDateTime\(run\.submitted_at \|\| run\.created_at/);
  assert.match(read('components/RunDetail.js'), /coreApi\.dates\.formatDateTime\(run\.created_at/);
});

test('the date column of the runs table is sorted by the real moment, not the text', () => {
  assert.match(read('components/Runs.js'), /sent: \{ value: r => r\.submitted_at \|\| r\.created_at, type: 'date' \}/);
});

test('every table has sort buttons on its columns and remembers the sort per user', () => {
  for (const file of ['components/Runs.js', 'components/RunDetail.js']) {
    const text = read(file);
    assert.match(text, /useSortedRows/, file);
    assert.match(text, /<SortHeader/, file);
    for (const m of text.matchAll(/rememberAs: '([^']+)'/g)) assert.match(m[1], /^bindcraft2\./, file);
  }
  const names = sources.flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/(useSortedRows|useSearchedRows)\([^]*?rememberAs: '([^']+)'/g)].map(m => `${m[1]}:${m[2]}`));
  assert.strictEqual(new Set(names).size, names.length, 'each table has its own rememberAs');
});

test('the long tables have core\'s search box above them', () => {
  for (const file of ['components/Runs.js', 'components/RunDetail.js']) {
    assert.match(read(file), /coreApi\.useSearchedRows\(/, file);
    assert.match(read(file), /<coreApi\.ui\.SearchBox search=/, file);
  }
});

test('every page keeps its state per user', () => {
  assert.match(read('components/BindCraft2Tab.js'), /coreApi\.usePageState\('bindcraft2\.tab'/);
  assert.match(read('components/BindCraft2Tab.js'), /coreApi\.usePageState\('bindcraft2\.runs\.open'/);
  assert.match(read('components/NewCampaign.js'), /coreApi\.usePageState\('bindcraft2\.new\.draft'/);
  for (const key of ['runs.filter']) assert.match(read('components/Runs.js'), new RegExp(`coreApi\\.usePageState\\('bindcraft2\\.${key.replace('.', '\\.')}'`));
  for (const key of ['detail.stream', 'detail.design', 'detail.columns']) assert.match(read('components/RunDetail.js'), new RegExp(`coreApi\\.usePageState\\('bindcraft2\\.${key.replace('.', '\\.')}'`));
});

test('no page or route pools every user\'s runs into one list', () => {
  assert.doesNotMatch(read('components/Runs.js'), /scope|everyone|Everybody|owner/i);
  const routes = fs.readFileSync(path.join(__dirname, '..', 'backend', 'routes', 'runsRoutes.js'), 'utf8');
  assert.doesNotMatch(routes, /scope=all|req\.query\.scope|FROM bindcraft2_runs ORDER BY/);
});

test('the manifest keeps no access settings of its own and uses core\'s pages', () => {
  const manifest = require('../module.manifest.json');
  assert.deepStrictEqual(manifest.pages.map(p => p.key), ['new', 'runs']);
  assert.strictEqual(manifest.id, 'bindcraft2');
  assert.strictEqual(manifest.tablePrefix, 'bindcraft2_');
  assert.deepStrictEqual(manifest.requires, ['slurm']);
  const schema = fs.readFileSync(path.join(__dirname, '..', 'backend', 'db', 'schema.sql'), 'utf8');
  for (const [, table] of schema.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? `?(\w+)`?/g)) assert.ok(table.startsWith('bindcraft2_'), table);
});
