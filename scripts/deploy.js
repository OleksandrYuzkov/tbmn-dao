const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const { ethers, network } = hre;

async function main() {
  const signers = await ethers.getSigners();
  const deployer = signers[0];
  const votingPeriod = Number(process.env.VOTING_PERIOD || (network.name === "sepolia" ? 300 : 3 * 86400));
  const quorumBps = Number(process.env.QUORUM_BPS || 2000);
  const threshold = ethers.parseEther(process.env.PROPOSAL_THRESHOLD || "100");
  const owners = (process.env.MULTISIG_OWNERS || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (owners.length === 0) owners.push(deployer.address, ...signers.slice(1, 3).map((s) => s.address));
  const msThreshold = Number(process.env.MULTISIG_THRESHOLD || Math.min(2, owners.length));
  const guardian = process.env.GUARDIAN || deployer.address;

  const startBlock = await ethers.provider.getBlockNumber();
  console.log(`мережа ${network.name}, розгортає ${deployer.address}`);
  const ms = await (await ethers.deployContract("MultiSig", [owners, msThreshold])).waitForDeployment();
  const token = await (await ethers.deployContract("GovToken", [deployer.address])).waitForDeployment();
  const treasury = await (await ethers.deployContract("Treasury", [deployer.address, guardian])).waitForDeployment();
  const gov = await (await ethers.deployContract("Governance", [
    await token.getAddress(), await treasury.getAddress(), deployer.address, guardian, votingPeriod, quorumBps, threshold,
  ])).waitForDeployment();

  await (await treasury.grantRole(await treasury.EXECUTOR_ROLE(), await gov.getAddress())).wait();
  const ADMIN = ethers.ZeroHash;
  for (const c of [token, treasury, gov]) {
    await (await c.grantRole(ADMIN, await ms.getAddress())).wait();
    await (await c.renounceRole(ADMIN, deployer.address)).wait();
  }

  const out = {
    network: network.name,
    chainId: Number((await ethers.provider.getNetwork()).chainId),
    deployer: deployer.address,
    params: { votingPeriod, quorumBps, threshold: threshold.toString(), multisigOwners: owners, multisigThreshold: msThreshold, guardian },
    contracts: {
      MultiSig: await ms.getAddress(),
      GovToken: await token.getAddress(),
      Treasury: await treasury.getAddress(),
      Governance: await gov.getAddress(),
    },
    startBlock,
    deployedAt: new Date().toISOString(),
  };
  fs.mkdirSync("deployments", { recursive: true });
  fs.writeFileSync(path.join("deployments", `${network.name}.json`), JSON.stringify(out, null, 2));
  exportFrontend(out);
  console.log(JSON.stringify(out.contracts, null, 2));
}

function exportFrontend(out) {
  const dir = path.join("frontend", "src", "generated");
  fs.mkdirSync(dir, { recursive: true });
  const abis = {};
  for (const name of ["GovToken", "Treasury", "Governance", "MultiSig"]) {
    abis[name] = hre.artifacts.readArtifactSync(name).abi;
  }
  fs.writeFileSync(path.join(dir, "abi.json"), JSON.stringify(abis));
  const file = path.join(dir, "deployments.json");
  const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  all[out.chainId] = out;
  fs.writeFileSync(file, JSON.stringify(all, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
