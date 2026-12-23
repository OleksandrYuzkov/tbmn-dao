const { ethers } = require("hardhat");

const DAY = 24 * 60 * 60;
const PERIOD = 3 * DAY;
const QUORUM_BPS = 2000;
const THRESHOLD = ethers.parseEther("100");
const E = (n) => ethers.parseEther(String(n));

async function deployDao() {
  const [admin, guardian, alice, bob, carol, dave, eve, recipient, relayer] = await ethers.getSigners();
  const token = await ethers.deployContract("GovToken", [admin.address]);
  const treasury = await ethers.deployContract("Treasury", [admin.address, guardian.address]);
  const gov = await ethers.deployContract("Governance", [
    await token.getAddress(),
    await treasury.getAddress(),
    admin.address,
    guardian.address,
    PERIOD,
    QUORUM_BPS,
    THRESHOLD,
  ]);
  await treasury.grantRole(await treasury.EXECUTOR_ROLE(), await gov.getAddress());
  for (const [who, amount] of [[alice, 400], [bob, 300], [carol, 200], [dave, 100]]) {
    await token.mint(who.address, E(amount));
    await token.connect(who).delegate(who.address);
  }
  await admin.sendTransaction({ to: await treasury.getAddress(), value: E(10) });
  return { token, treasury, gov, admin, guardian, alice, bob, carol, dave, eve, recipient, relayer };
}

async function proposeAs(gov, signer, recipient, amountEth = 1, text = "Оплата хостингу") {
  const tx = await gov.connect(signer).propose(recipient.address ?? recipient, E(amountEth), text);
  const rc = await tx.wait();
  const ev = rc.logs.map((l) => gov.interface.parseLog(l)).find((l) => l && l.name === "ProposalCreated");
  return ev.args.id;
}

module.exports = { deployDao, proposeAs, DAY, PERIOD, QUORUM_BPS, THRESHOLD, E };
