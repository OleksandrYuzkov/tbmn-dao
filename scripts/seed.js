const fs = require("fs");
const { ethers, network } = require("hardhat");

async function main() {
  const d = JSON.parse(fs.readFileSync(`deployments/${network.name}.json`, "utf8"));
  const signers = await ethers.getSigners();
  const token = await ethers.getContractAt("GovToken", d.contracts.GovToken);
  const local = network.name !== "sepolia";
  const plan = local
    ? [[signers[0], 400], [signers[1], 300], [signers[2], 200], [signers[3], 100]]
    : [[signers[0], 1000]];
  for (const [s, amount] of plan) {
    await (await token.mint(s.address, ethers.parseEther(String(amount)))).wait();
    if (s.address === signers[0].address) {
      await (await token.delegate(s.address)).wait();
    } else {
      await (await token.connect(s).delegate(s.address)).wait();
    }
    console.log(`${s.address}: ${amount} VOTE, делеговано собі`);
  }
  const fund = ethers.parseEther(local ? "10" : process.env.TREASURY_FUND || "0.01");
  await (await signers[0].sendTransaction({ to: d.contracts.Treasury, value: fund })).wait();
  console.log(`скарбниця поповнена на ${ethers.formatEther(fund)} ETH`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
