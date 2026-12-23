const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { deployDao, E } = require("./fixture");

async function withExecutor() {
  const f = await deployDao();
  await f.treasury.grantRole(await f.treasury.EXECUTOR_ROLE(), f.relayer.address);
  return f;
}

describe("Treasury", function () {
  it("приймає внески з подією Deposited", async function () {
    const { treasury, eve } = await loadFixture(withExecutor);
    await expect(eve.sendTransaction({ to: await treasury.getAddress(), value: E(1) }))
      .to.emit(treasury, "Deposited").withArgs(eve.address, E(1));
    expect(await treasury.available()).to.equal(E(11));
  });

  it("allocate доступний лише EXECUTOR_ROLE", async function () {
    const { treasury, eve } = await loadFixture(withExecutor);
    await expect(treasury.connect(eve).allocate(eve.address, 1, 1))
      .to.be.revertedWithCustomError(treasury, "AccessControlUnauthorizedAccount");
  });

  it("відхиляє нульову адресу, нульову суму і нестачу коштів", async function () {
    const { treasury, relayer, eve } = await loadFixture(withExecutor);
    const t = treasury.connect(relayer);
    await expect(t.allocate(ethers.ZeroAddress, 1, 1)).to.be.revertedWithCustomError(treasury, "ZeroAddress");
    await expect(t.allocate(eve.address, 0, 1)).to.be.revertedWithCustomError(treasury, "ZeroAmount");
    await expect(t.allocate(eve.address, E(11), 1))
      .to.be.revertedWithCustomError(treasury, "InsufficientFunds").withArgs(E(11), E(10));
  });

  it("резервує кошти: зарезервоване не можна призначити вдруге", async function () {
    const { treasury, relayer, eve, recipient } = await loadFixture(withExecutor);
    await expect(treasury.connect(relayer).allocate(eve.address, E(7), 3))
      .to.emit(treasury, "Allocated").withArgs(3, eve.address, E(7));
    expect(await treasury.available()).to.equal(E(3));
    await expect(treasury.connect(relayer).allocate(recipient.address, E(4), 4))
      .to.be.revertedWithCustomError(treasury, "InsufficientFunds");
  });

  it("отримувач сам забирає виплату (pull payment)", async function () {
    const { treasury, relayer, eve } = await loadFixture(withExecutor);
    await treasury.connect(relayer).allocate(eve.address, E(2), 1);
    const tx = treasury.connect(eve).withdraw();
    await expect(tx).to.changeEtherBalances([eve, treasury], [E(2), -E(2)]);
    await expect(tx).to.emit(treasury, "Withdrawn").withArgs(eve.address, E(2));
    expect(await treasury.owed(eve.address)).to.equal(0);
    expect(await treasury.totalOwed()).to.equal(0);
  });

  it("withdraw без боргу відхиляється", async function () {
    const { treasury, eve } = await loadFixture(withExecutor);
    await expect(treasury.connect(eve).withdraw()).to.be.revertedWithCustomError(treasury, "NothingToWithdraw");
  });

  it("отримувач, що відхиляє ETH, не блокує інших", async function () {
    const { treasury, relayer, eve } = await loadFixture(withExecutor);
    const bad = await ethers.deployContract("RejectEther");
    await treasury.connect(relayer).allocate(await bad.getAddress(), E(1), 1);
    await treasury.connect(relayer).allocate(eve.address, E(1), 2);
    await expect(bad.pull(await treasury.getAddress())).to.be.revertedWithCustomError(treasury, "TransferFailed");
    await expect(treasury.connect(eve).withdraw()).to.changeEtherBalance(eve, E(1));
  });

  it("пауза зупиняє allocate і withdraw, ставить її лише гардіан", async function () {
    const { treasury, guardian, relayer, eve } = await loadFixture(withExecutor);
    await treasury.connect(relayer).allocate(eve.address, E(1), 1);
    await expect(treasury.connect(eve).pause()).to.be.revertedWithCustomError(treasury, "AccessControlUnauthorizedAccount");
    await expect(treasury.connect(guardian).pause()).to.emit(treasury, "Paused");
    await expect(treasury.connect(eve).withdraw()).to.be.revertedWithCustomError(treasury, "EnforcedPause");
    await expect(treasury.connect(relayer).allocate(eve.address, 1, 2)).to.be.revertedWithCustomError(treasury, "EnforcedPause");
    await expect(treasury.connect(eve).unpause()).to.be.revertedWithCustomError(treasury, "AccessControlUnauthorizedAccount");
    await expect(treasury.connect(guardian).unpause()).to.emit(treasury, "Unpaused");
    await expect(treasury.connect(eve).withdraw()).to.emit(treasury, "Withdrawn");
  });
});
