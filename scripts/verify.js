const fs = require("fs");
const { execSync } = require("child_process");

const d = JSON.parse(fs.readFileSync("deployments/sepolia.json", "utf8"));
const c = d.contracts;
const p = d.params;
const args = {
  MultiSig: [JSON.stringify(p.multisigOwners), p.multisigThreshold],
  GovToken: [d.deployer],
  Treasury: [d.deployer, p.guardian],
  Governance: [c.GovToken, c.Treasury, d.deployer, p.guardian, p.votingPeriod, p.quorumBps, p.threshold],
};
fs.writeFileSync("deployments/multisig-args.js", `module.exports = [${JSON.stringify(p.multisigOwners)}, ${p.multisigThreshold}];\n`);
for (const [name, a] of Object.entries(args)) {
  const extra = name === "MultiSig" ? "--constructor-args deployments/multisig-args.js" : a.join(" ");
  console.log(`верифікація ${name} ${c[name]}`);
  try {
    execSync(`npx hardhat verify --network sepolia ${c[name]} ${extra}`, { stdio: "inherit" });
  } catch {
    console.log(`  ${name}: помилка або вже верифіковано`);
  }
}
