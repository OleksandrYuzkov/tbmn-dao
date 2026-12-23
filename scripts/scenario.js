const fs = require("fs");
const { ethers, network } = require("hardhat");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function step(label, txPromise) {
  const tx = await txPromise;
  const rc = await tx.wait();
  if (network.name === "sepolia") await sleep(8000);
  console.log(`${label.padEnd(44)} tx ${tx.hash}  газ ${rc.gasUsed}`);
  return rc;
}

async function at(rc, fn) {
  for (let i = 0; ; i++) {
    try {
      return await fn({ blockTag: rc.blockNumber });
    } catch (e) {
      if (i >= 10) throw e;
      await sleep(3000);
    }
  }
}

async function main() {
  const d = JSON.parse(fs.readFileSync(`deployments/${network.name}.json`, "utf8"));
  const s = await ethers.getSigners();
  const local = network.name !== "sepolia";
  const [alice, bob, carol] = local ? [s[0], s[1], s[2]] : [s[0], s[0], s[0]];
  const recipient = local ? s[5] : s[0];
  const gov = await ethers.getContractAt("Governance", d.contracts.Governance);
  const treasury = await ethers.getContractAt("Treasury", d.contracts.Treasury);
  const amount = ethers.parseEther(local ? "1" : "0.001");

  const rc = await step("1. alice створює пропозицію", gov.connect(alice).propose(recipient.address, amount, "Оплата хостингу DAO на рік"));
  const id = rc.logs.map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } })
    .find((l) => l && l.name === "ProposalCreated").args.id;
  let last = await step("2. alice голосує «за»", gov.connect(alice).castVote(id, 1));
  if (local) {
    await step("3. bob голосує «за»", gov.connect(bob).castVote(id, 1));
    last = await step("4. carol голосує «проти»", gov.connect(carol).castVote(id, 0));
  }
  const p = await at(last, (o) => gov.getProposal(id, o));
  console.log(`   голоси: за ${ethers.formatEther(p.forVotes)}, проти ${ethers.formatEther(p.againstVotes)}, кворум ${ethers.formatEther(p.quorum)}`);
  if (local) {
    await network.provider.send("evm_increaseTime", [Number(d.params.votingPeriod) + 1]);
    await network.provider.send("evm_mine");
    console.log("   час перемотано за дедлайн");
  } else {
    const wait = Number(p.deadline) - Math.floor(Date.now() / 1000) + 20;
    console.log(`   очікування дедлайну ${wait} с`);
    await sleep(wait * 1000);
  }
  console.log(`   стан: ${["Active", "Defeated", "Succeeded", "Executed", "Canceled"][Number(await gov.state(id))]}`);
  const ex = await step("5. виконання пропозиції", gov.connect(carol).execute(id));
  console.log(`   отримувачу зарезервовано ${ethers.formatEther(await at(ex, (o) => treasury.owed(recipient.address, o)))} ETH`);
  const wd = await step("6. отримувач забирає виплату", treasury.connect(recipient).withdraw());
  console.log(`   стан: ${["Active", "Defeated", "Succeeded", "Executed", "Canceled"][Number(await at(wd, (o) => gov.state(id, o)))]}, борг ${await at(wd, (o) => treasury.owed(recipient.address, o))}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
