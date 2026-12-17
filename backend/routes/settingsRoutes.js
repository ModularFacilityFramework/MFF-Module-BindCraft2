// The Setup page's two routes: read and save the folders of the BindCraft2
// installation. Core's page access decides who: the module's `setup` page (read to
// look, write to save). Saving is direct, no confirmation; a folder that is not there
// on the server is saved too and shown as "not found" so the person sees it.
const express = require('express');
const { FIELDS, SettingError, validateValues, saveValues, describe } = require('../services/siteSettings');

module.exports = function buildSettingsRouter(coreApi) {
  const router = express.Router();

  const fail = (res, err) => {
    if (err instanceof SettingError) return res.status(400).json({ error: 'Invalid setting', message: err.message });
    return res.status(500).json({ error: 'Request failed', message: err && err.message ? err.message : String(err) });
  };

  // GET /api/bindcraft2/settings - { settings: [{ key, label, what, value, source, exists }] }
  router.get('/settings', coreApi.authenticateToken, coreApi.requirePage('setup'), async (req, res) => {
    try {
      res.json({ settings: await describe(coreApi, coreApi.pool) });
    } catch (err) {
      fail(res, err);
    }
  });

  // PUT /api/bindcraft2/settings  { values: { KEY: '/full/path' } } - saves those keys.
  router.put('/settings', coreApi.authenticateToken, coreApi.requirePage('setup'), async (req, res) => {
    try {
      const values = validateValues(req.body && req.body.values);
      await saveValues(coreApi.pool, req.user.id, values);
      res.json({ settings: await describe(coreApi, coreApi.pool), fields: FIELDS.length });
    } catch (err) {
      fail(res, err);
    }
  });

  return router;
};
