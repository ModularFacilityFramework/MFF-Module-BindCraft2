// A call to another module's routes, bound to ONE person:
// (method, path, options) -> callModule-style { ok, status, data, error }.
// asCaller: a person's own request - their own token, passed straight through.
function asCaller(coreApi, token, moduleId) {
  return (method, path, options) => coreApi.callModule(token, moduleId, method, path, options);
}

module.exports = { asCaller };
