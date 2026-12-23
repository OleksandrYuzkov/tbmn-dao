module.exports = {
  skipFiles: ["attack/", "gas/", "test/"],
  mocha: { grep: "@skip-on-coverage", invert: true },
};
