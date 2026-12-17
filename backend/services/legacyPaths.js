// TEMPORARY. The folders of this facility's own BindCraft2 installation as they were
// built into the module before they became settings on the module's Setup page.
// They are used for exactly two things:
//   - until a value is saved on the Setup page, "today's value counts", so campaigns
//     keep being sent and sent again as before;
//   - once, at the first start of the module that has the Setup page, they (or the
//     MODULE_BINDCRAFT2_* value in core's .env, if there was one) are SAVED there
//     (siteSettings.seedMissing), so the values live in the settings from then on.
// When every installation has done that, this file is deleted and an unset folder is
// reported as "not set" on the Setup page. Nothing else may require this file.
module.exports = {
  INSTALL_DIR: '/home/linuxhomes/software/BindCraft2',
  WEIGHTS_DIR: '/home/linuxhomes/software/bindcraft2-weights',
  COMPILE_CACHE_DIR: '/home/linuxhomes/software/bindcraft2-compile-cache',
  MAMBA_EXE: '/home/linuxhomes/software/micromamba/micromamba',
  MAMBA_ROOT_PREFIX: '/home/linuxhomes/software/micromamba'
};
