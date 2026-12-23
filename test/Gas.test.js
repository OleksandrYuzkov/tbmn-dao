const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { deployDao, E } = require("./fixture");

describe("Оптимізації газу @skip-on-coverage", function () {
  it("оптимізована версія дешевша за першу на propose і castVote", async function () {
    const { token, gov, alice, bob, recipient } = await loadFixture(deployDao);
    const old = await ethers.deployContract("GovernanceUnoptimized", [await token.getAddress(), 3 * 86400, E(100)]);
    await mine(1);
    const text = "Оплата хостингу і домену для сайту DAO на рік уперед";
    const g = async (p) => (await (await p).wait()).gasUsed;
    const oldProp = await g(old.connect(alice).propose(recipient.address, E(1), text));
    const newProp = await g(gov.connect(alice).propose(recipient.address, E(1), text));
    const oldVote = await g(old.connect(bob).castVote(1, 1));
    const newVote = await g(gov.connect(bob).castVote(1, 1));
    const fs = require("fs");
    fs.mkdirSync("reports", { recursive: true });
    fs.writeFileSync("reports/gas_compare.json", JSON.stringify({
      propose: { before: Number(oldProp), after: Number(newProp) },
      castVote: { before: Number(oldVote), after: Number(newVote) },
      descriptionBytes: Buffer.byteLength(text),
    }, null, 1));
    expect(newProp).to.be.lessThan(oldProp);
    expect(newVote).to.be.lessThan(oldVote);
    await expect(old.connect(bob).castVote(1, 1)).to.be.revertedWithCustomError(old, "AlreadyVoted");
  });
});
