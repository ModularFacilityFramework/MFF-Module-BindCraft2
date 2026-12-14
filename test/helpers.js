// Shared by the tests: a catalog like the installed BindCraft2's answer, and a
// loader for the frontend's plain-JS files (they are ES modules for the browser).
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const catalog = {
  version: '1.0.4',
  targets: [{ name: 'hPDL1', description: '' }, { name: 'hIL7Ra', description: '' }],
  modalities: [{ name: 'binder', description: '' }, { name: 'VHH', description: '' }],
  properties: [{ name: 'humanize', description: '' }, { name: 'solubilize', description: '' }],
  cores: [{ name: 'fast', description: '' }],
  settings: ['number_of_final_designs', 'max_trajectories', 'resume', 'min_iptm_final', 'seed_offset'],
  knownSettings: ['number_of_final_designs', 'max_trajectories', 'resume', 'min_iptm_final', 'seed_offset', 'gpu_ids', 'min_plddt_refine', 'campaign_name'],
  thresholds: [{ key: 'min_iptm_final', default: 0.7 }, { key: 'min_plddt_refine', default: 0.6 }],
  examples: []
};

function loadFrontend(...files) {
  const plain = src => src.replace(/^import .*$/gm, '').replace(/^export /gm, '');
  const source = files.map(f => plain(fs.readFileSync(path.join(__dirname, '..', 'frontend', f), 'utf8'))).join('\n');
  const sandbox = { module: { exports: {} } };
  const names = [...source.matchAll(/^(?:const|function) ([A-Za-z_]\w*)/gm)].map(m => m[1]);
  vm.runInNewContext(`${source}\nmodule.exports = { ${names.join(', ')} };`, sandbox);
  return sandbox.module.exports;
}

module.exports = { catalog, loadFrontend };
