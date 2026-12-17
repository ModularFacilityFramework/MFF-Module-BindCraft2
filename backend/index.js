// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see
// docs/MFF-Core_module-core-api.md for the full coreApi contract. This file
// is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const createPool = require('./config/database');
const buildRunsRouter = require('./routes/runsRoutes');
const buildSettingsRouter = require('./routes/settingsRoutes');
const { seedMissing } = require('./services/siteSettings');
const { createDailyReport } = require('./services/dailyReport');

module.exports = function register(coreApi) {
  // createPool needs coreApi.getModuleConfig(), which is only bound to this
  // module's own id once register() is actually called - can't build the
  // pool at require() time (see config/database.js).
  const moduleApi = { ...coreApi, pool: createPool(coreApi) };
  const router = express.Router();
  router.use(buildRunsRouter(moduleApi));
  router.use(buildSettingsRouter(moduleApi));
  // Once: save today's folders as the Setup page's values, so nothing changes for
  // campaigns being sent now. Never stops the module from loading; the value counts
  // as before until it is saved.
  seedMissing(moduleApi, moduleApi.pool).catch(err => {
    console.warn(`[bindcraft2] the folders could not be saved as settings yet: ${err && err.message ? err.message : err}`);
  });
  // This module's part of the daily report (core >= 0.1.379). An older core has no
  // registerDailyReport, and a refusal here must never stop the module loading.
  if (typeof coreApi.registerDailyReport === 'function') {
    try {
      coreApi.registerDailyReport(createDailyReport({ coreApi, pool: moduleApi.pool }), { area: 'prediction' });
    } catch (err) {
      console.warn(`[bindcraft2] daily report not registered: ${err && err.message ? err.message : err}`);
    }
  }
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
