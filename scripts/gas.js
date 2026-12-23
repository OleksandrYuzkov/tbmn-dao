const { execSync } = require("child_process");

const files = ["GovToken", "Treasury", "Governance", "MultiSigAndAttack"].map((f) => `test/${f}.test.js`).join(" ");
execSync(`npx hardhat test ${files}`, { stdio: "inherit", env: { ...process.env, REPORT_GAS: "1" } });
execSync("npx hardhat test test/Gas.test.js", { stdio: "inherit" });
