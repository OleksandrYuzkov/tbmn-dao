const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-network-helpers");
const { deployDao, E } = require("./fixture");

async function withMultisig() {
  const f = await deployDao();
  const [o1, o2, o3] = [f.admin, f.bob, f.carol];
  const ms = await ethers.deployContract("MultiSig", [[o1.address, o2.address, o3.address], 2]);
  const ADMIN = await f.gov.DEFAULT_ADMIN_ROLE();
  await f.gov.grantRole(ADMIN, await ms.getAddress());
  await f.gov.renounceRole(ADMIN, f.admin.address);
  return { ...f, ms, o1, o2, o3, ADMIN };
}

describe("MultiSig", function () {
  it("перевіряє список власників і поріг", async function () {
    const [a, b] = await ethers.getSigners();
    const F = await ethers.getContractFactory("MultiSig");
    await expect(F.deploy([], 1)).to.be.revertedWithCustomError(F, "BadOwners");
    await expect(F.deploy([a.address], 2)).to.be.revertedWithCustomError(F, "BadOwners");
    await expect(F.deploy([a.address], 0)).to.be.revertedWithCustomError(F, "BadOwners");
    await expect(F.deploy([a.address, a.address], 1)).to.be.revertedWithCustomError(F, "BadOwners");
    await expect(F.deploy([a.address, ethers.ZeroAddress], 1)).to.be.revertedWithCustomError(F, "BadOwners");
    const ms = await F.deploy([a.address, b.address], 2);
    expect(await ms.threshold()).to.equal(2);
  });

  it("адмін-дія виконується лише після 2 з 3 підтверджень", async function () {
    const { gov, ms, o1, o2, admin } = await loadFixture(withMultisig);
    await expect(gov.connect(admin).setParams(3600, 3000, 1)).to.be.revertedWithCustomError(gov, "AccessControlUnauthorizedAccount");
    const data = gov.interface.encodeFunctionData("setParams", [3600, 3000, E(1)]);
    await expect(ms.connect(o1).submit(await gov.getAddress(), 0, data)).to.emit(ms, "Submitted");
    await expect(ms.connect(o1).execute(0)).to.be.revertedWithCustomError(ms, "NotEnoughConfirmations").withArgs(1, 2);
    await expect(ms.connect(o2).confirm(0)).to.emit(ms, "Confirmed").withArgs(0, o2.address);
    await expect(ms.connect(o2).execute(0)).to.emit(gov, "ParamsChanged").withArgs(3600, 3000, E(1));
    expect((await ms.getTx(0)).executed).to.equal(true);
    await expect(ms.connect(o1).execute(0)).to.be.revertedWithCustomError(ms, "AlreadyExecuted");
  });

  it("сторонній не може пропонувати, повторно підтверджувати не можна, відкликання працює", async function () {
    const { gov, ms, o1, o2, eve } = await loadFixture(withMultisig);
    const data = gov.interface.encodeFunctionData("setParams", [3600, 3000, 1]);
    await expect(ms.connect(eve).submit(await gov.getAddress(), 0, data)).to.be.revertedWithCustomError(ms, "NotOwner");
    await ms.connect(o1).submit(await gov.getAddress(), 0, data);
    await expect(ms.connect(o1).confirm(0)).to.be.revertedWithCustomError(ms, "AlreadyConfirmed");
    await expect(ms.connect(o2).revoke(0)).to.be.revertedWithCustomError(ms, "NotConfirmed");
    await expect(ms.connect(o1).revoke(0)).to.emit(ms, "Revoked");
    expect((await ms.getTx(0)).confirmations).to.equal(0);
    await expect(ms.getTx(5)).to.be.revertedWithCustomError(ms, "UnknownTx");
    await expect(ms.connect(o1).confirm(5)).to.be.revertedWithCustomError(ms, "UnknownTx");
    expect(await ms.txCount()).to.equal(1);
  });

  it("після виконання підтвердження і відкликання закриті, сторонні не можуть діяти", async function () {
    const { gov, ms, o1, o2, o3, eve } = await loadFixture(withMultisig);
    const data = gov.interface.encodeFunctionData("setParams", [3600, 3000, 1]);
    await ms.connect(o1).submit(await gov.getAddress(), 0, data);
    await expect(ms.connect(eve).confirm(0)).to.be.revertedWithCustomError(ms, "NotOwner");
    await expect(ms.connect(eve).revoke(0)).to.be.revertedWithCustomError(ms, "NotOwner");
    await expect(ms.connect(eve).execute(0)).to.be.revertedWithCustomError(ms, "NotOwner");
    await ms.connect(o2).confirm(0);
    await ms.connect(o2).execute(0);
    await expect(ms.connect(o3).confirm(0)).to.be.revertedWithCustomError(ms, "AlreadyExecuted");
    await expect(ms.connect(o1).revoke(0)).to.be.revertedWithCustomError(ms, "AlreadyExecuted");
    await expect(ms.connect(o1).execute(9)).to.be.revertedWithCustomError(ms, "UnknownTx");
  });

  it("мультипідпис приймає ETH і може переказати його рішенням власників", async function () {
    const { ms, o1, o2, eve } = await loadFixture(withMultisig);
    await o1.sendTransaction({ to: await ms.getAddress(), value: E(1) });
    await ms.connect(o1).submit(eve.address, E(1), "0x");
    await ms.connect(o2).confirm(0);
    await expect(ms.connect(o2).execute(0)).to.changeEtherBalance(eve, E(1));
  });

  it("невдалий виклик повертає причину CallFailed", async function () {
    const { gov, ms, o1, o2 } = await loadFixture(withMultisig);
    const data = gov.interface.encodeFunctionData("setParams", [0, 3000, 1]);
    await ms.connect(o1).submit(await gov.getAddress(), 0, data);
    await ms.connect(o2).confirm(0);
    await expect(ms.connect(o2).execute(0)).to.be.revertedWithCustomError(ms, "CallFailed");
  });
});

describe("Атака повторного входу", function () {
  async function setup(name) {
    const [deployer, executor, donor] = await ethers.getSigners();
    const vault = name === "VulnerableTreasury"
      ? await ethers.deployContract(name, [executor.address])
      : await ethers.deployContract(name, [deployer.address, deployer.address]);
    if (name === "Treasury") await vault.grantRole(await vault.EXECUTOR_ROLE(), executor.address);
    await donor.sendTransaction({ to: await vault.getAddress(), value: E(10) });
    const attacker = await ethers.deployContract("ReentrancyAttacker", [await vault.getAddress()]);
    await vault.connect(executor).allocate(await attacker.getAddress(), E(1), 1);
    return { vault, attacker };
  }

  it("вразлива скарбниця: атакувальник з правом на 1 ETH виводить усі 10", async function () {
    const { vault, attacker } = await setup("VulnerableTreasury");
    await attacker.attack(20);
    expect(await ethers.provider.getBalance(await vault.getAddress())).to.equal(0);
    expect(await ethers.provider.getBalance(await attacker.getAddress())).to.equal(E(10));
    expect(await attacker.reentries()).to.equal(9);
  });

  it("виправлена скарбниця: та сама атака відкочується, кошти на місці", async function () {
    const { vault, attacker } = await setup("Treasury");
    await expect(attacker.attack(20)).to.be.revertedWithCustomError(vault, "TransferFailed");
    expect(await ethers.provider.getBalance(await vault.getAddress())).to.equal(E(10));
    expect(await vault.owed(await attacker.getAddress())).to.equal(E(1));
    await attacker.attack(0);
    expect(await ethers.provider.getBalance(await attacker.getAddress())).to.equal(E(1));
  });
});
