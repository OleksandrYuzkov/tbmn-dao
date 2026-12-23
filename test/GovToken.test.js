const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, mine } = require("@nomicfoundation/hardhat-network-helpers");
const { deployDao, E } = require("./fixture");

describe("GovToken", function () {
  it("має назву, символ і ролі адміністратора", async function () {
    const { token, admin } = await loadFixture(deployDao);
    expect(await token.name()).to.equal("DAO Vote");
    expect(await token.symbol()).to.equal("VOTE");
    expect(await token.hasRole(await token.MINTER_ROLE(), admin.address)).to.equal(true);
  });

  it("карбувати може лише MINTER_ROLE", async function () {
    const { token, eve } = await loadFixture(deployDao);
    await expect(token.connect(eve).mint(eve.address, 1))
      .to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount")
      .withArgs(eve.address, await token.MINTER_ROLE());
  });

  it("не дозволяє перевищити CAP", async function () {
    const { token, admin } = await loadFixture(deployDao);
    const left = (await token.CAP()) - (await token.totalSupply());
    await expect(token.mint(admin.address, left + 1n))
      .to.be.revertedWithCustomError(token, "CapExceeded")
      .withArgs(left + 1n, left);
    await expect(token.mint(admin.address, left)).to.emit(token, "Transfer");
  });

  it("голоси з'являються лише після делегування", async function () {
    const { token, admin, eve } = await loadFixture(deployDao);
    await token.mint(eve.address, E(50));
    expect(await token.getVotes(eve.address)).to.equal(0);
    await expect(token.connect(eve).delegate(eve.address)).to.emit(token, "DelegateVotesChanged");
    expect(await token.getVotes(eve.address)).to.equal(E(50));
    expect(admin.address).to.not.equal(eve.address);
  });

  it("знімок минулого блоку не змінюється після переказу", async function () {
    const { token, alice, eve } = await loadFixture(deployDao);
    const block = await ethers.provider.getBlockNumber();
    await mine(1);
    await token.connect(alice).transfer(eve.address, E(100));
    await mine(1);
    expect(await token.getPastVotes(alice.address, block)).to.equal(E(400));
    expect(await token.getVotes(alice.address)).to.equal(E(300));
  });

  it("підтримує permit (EIP-2612)", async function () {
    const { token, alice, relayer } = await loadFixture(deployDao);
    const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
    const domain = {
      name: "DAO Vote", version: "1",
      chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await token.getAddress(),
    };
    const types = { Permit: [
      { name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" },
      { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
    ] };
    const value = { owner: alice.address, spender: relayer.address, value: E(5), nonce: 0, deadline };
    const sig = ethers.Signature.from(await alice.signTypedData(domain, types, value));
    await token.connect(relayer).permit(alice.address, relayer.address, E(5), deadline, sig.v, sig.r, sig.s);
    expect(await token.allowance(alice.address, relayer.address)).to.equal(E(5));
    expect(await token.nonces(alice.address)).to.equal(1);
    await expect(token.connect(relayer).permit(alice.address, relayer.address, E(5), deadline, sig.v, sig.r, sig.s))
      .to.be.revertedWithCustomError(token, "ERC2612InvalidSigner");
  });
});
