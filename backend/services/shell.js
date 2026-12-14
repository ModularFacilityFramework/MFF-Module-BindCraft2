// A value as one shell word.
const shellQuote = value => `'${String(value).replace(/'/g, "'\\''")}'`;

module.exports = { shellQuote };
