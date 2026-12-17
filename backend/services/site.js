// The site's values and the catalog built from them, read when needed: a folder
// saved on the Setup page counts from the next request, no restart. The catalog (it
// asks BindCraft2 itself, slowly) is rebuilt only when a value changed.
const { resolveConfig } = require('./config');
const { createCatalog } = require('./catalog');
const { effectiveRaw } = require('./siteSettings');

function createSite(coreApi, pool) {
  let signature = null;
  let current = null;
  return async function site() {
    const config = resolveConfig(await effectiveRaw(coreApi, pool));
    const sig = JSON.stringify(config);
    if (sig !== signature) {
      current = { config, catalog: createCatalog(config) };
      signature = sig;
    }
    return current;
  };
}

module.exports = { createSite };
