const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { deployDao, proposeAs, PERIOD, E } = require("./fixture");

const AGAINST = 0, FOR = 1, ABSTAIN = 2;
const S = { Active: 0n, Defeated: 1n, Succeeded: 2n, Executed: 3n, Canceled: 4n };

async function withProposal() {
  const f = await deployDao();
  const id = await proposeAs(f.gov, f.alice, f.recipient, 2);
  const p = await f.gov.getProposal(id);
  return { ...f, id, deadline: p.deadline };
}

describe("Governance", function () {
  describe("створення пропозиції", function () {
    it("зберігає знімок, дедлайн і хеш опису, текст віддає подією", async function () {
      const { gov, alice, recipient } = await loadFixture(deployDao);
      const tx = await gov.connect(alice).propose(recipient.address, E(2), "Оплата хостингу");
      const block = await ethers.provider.getBlock(tx.blockNumber);
      await expect(tx).to.emit(gov, "ProposalCreated")
        .withArgs(1, alice.address, recipient.address, E(2), tx.blockNumber - 1, block.timestamp + PERIOD, "Оплата хостингу");
      const p = await gov.getProposal(1);
      expect(p.descriptionHash).to.equal(ethers.keccak256(ethers.toUtf8Bytes("Оплата хостингу")));
      expect(p.state).to.equal(S.Active);
      expect(p.quorum).to.equal(E(200));
    });

    it("відхиляє автора з голосами нижче порогу", async function () {
      const { gov, token, eve, recipient } = await loadFixture(deployDao);
      await expect(gov.connect(eve).propose(recipient.address, E(1), "x"))
        .to.be.revertedWithCustomError(gov, "BelowThreshold").withArgs(0, E(100));
      await token.mint(eve.address, E(99));
      await token.connect(eve).delegate(eve.address);
      await expect(gov.connect(eve).propose(recipient.address, E(1), "x"))
        .to.be.revertedWithCustomError(gov, "BelowThreshold").withArgs(E(99), E(100));
    });

    it("відхиляє нульову суму", async function () {
      const { gov, alice, recipient } = await loadFixture(deployDao);
      await expect(gov.connect(alice).propose(recipient.address, 0, "x")).to.be.revertedWithCustomError(gov, "ZeroAmount");
    });

    it("невідома пропозиція дає помилку", async function () {
      const { gov } = await loadFixture(deployDao);
      await expect(gov.state(7)).to.be.revertedWithCustomError(gov, "UnknownProposal").withArgs(7);
    });
  });

  describe("голосування", function () {
    it("рахує голоси за, проти і утримання з подією VoteCast", async function () {
      const { gov, id, alice, bob, carol } = await loadFixture(withProposal);
      await expect(gov.connect(alice).castVote(id, FOR)).to.emit(gov, "VoteCast").withArgs(id, alice.address, FOR, E(400));
      await gov.connect(bob).castVote(id, AGAINST);
      await gov.connect(carol).castVote(id, ABSTAIN);
      const p = await gov.getProposal(id);
      expect([p.forVotes, p.againstVotes, p.abstainVotes]).to.deep.equal([E(400), E(300), E(200)]);
    });

    it("не дає проголосувати двічі", async function () {
      const { gov, id, alice } = await loadFixture(withProposal);
      await gov.connect(alice).castVote(id, FOR);
      await expect(gov.connect(alice).castVote(id, AGAINST))
        .to.be.revertedWithCustomError(gov, "AlreadyVoted").withArgs(id, alice.address);
    });

    it("токени, отримані після знімка, не голосують", async function () {
      const { gov, token, id, alice, eve } = await loadFixture(withProposal);
      await token.connect(alice).transfer(eve.address, E(300));
      await token.connect(eve).delegate(eve.address);
      await expect(gov.connect(eve).castVote(id, FOR)).to.be.revertedWithCustomError(gov, "NoVotingPower");
      await gov.connect(alice).castVote(id, FOR);
      expect((await gov.getProposal(id)).forVotes).to.equal(E(400));
    });

    it("голос в останню секунду приймається, через секунду ні", async function () {
      const { gov, id, deadline, alice, bob } = await loadFixture(withProposal);
      await time.setNextBlockTimestamp(deadline);
      await expect(gov.connect(alice).castVote(id, FOR)).to.emit(gov, "VoteCast");
      await expect(gov.connect(bob).castVote(id, FOR))
        .to.be.revertedWithCustomError(gov, "NotActive").withArgs(id, S.Succeeded);
    });
  });

  describe("підсумок і виконання", function () {
    it("Succeeded при кворумі і перевазі «за», виконання резервує виплату в скарбниці", async function () {
      const { gov, treasury, id, alice, bob, eve, recipient } = await loadFixture(withProposal);
      await gov.connect(alice).castVote(id, FOR);
      await gov.connect(bob).castVote(id, AGAINST);
      await time.increase(PERIOD + 1);
      expect(await gov.state(id)).to.equal(S.Succeeded);
      await expect(gov.connect(eve).execute(id))
        .to.emit(gov, "ProposalExecuted").withArgs(id, eve.address)
        .and.to.emit(treasury, "Allocated").withArgs(id, recipient.address, E(2));
      expect(await gov.state(id)).to.equal(S.Executed);
      await expect(treasury.connect(recipient).withdraw()).to.changeEtherBalance(recipient, E(2));
    });

    it("Defeated, якщо кворум не досягнуто", async function () {
      const { gov, id, dave } = await loadFixture(withProposal);
      await gov.connect(dave).castVote(id, FOR);
      await time.increase(PERIOD + 1);
      expect(await gov.state(id)).to.equal(S.Defeated);
      await expect(gov.execute(id)).to.be.revertedWithCustomError(gov, "NotSucceeded").withArgs(id, S.Defeated);
    });

    it("Defeated при рівності «за» і «проти»", async function () {
      const { gov, id, bob, carol, dave } = await loadFixture(withProposal);
      await gov.connect(bob).castVote(id, FOR);
      await gov.connect(carol).castVote(id, AGAINST);
      await gov.connect(dave).castVote(id, AGAINST);
      await time.increase(PERIOD + 1);
      expect(await gov.state(id)).to.equal(S.Defeated);
    });

    it("утримання рахується в кворум, але не переважує", async function () {
      const { gov, id, carol, dave } = await loadFixture(withProposal);
      await gov.connect(dave).castVote(id, FOR);
      await gov.connect(carol).castVote(id, ABSTAIN);
      await time.increase(PERIOD + 1);
      expect(await gov.state(id)).to.equal(S.Succeeded);
    });

    it("не виконується до дедлайну і двічі", async function () {
      const { gov, id, alice } = await loadFixture(withProposal);
      await gov.connect(alice).castVote(id, FOR);
      await expect(gov.execute(id)).to.be.revertedWithCustomError(gov, "NotSucceeded").withArgs(id, S.Active);
      await time.increase(PERIOD + 1);
      await gov.execute(id);
      await expect(gov.execute(id)).to.be.revertedWithCustomError(gov, "NotSucceeded").withArgs(id, S.Executed);
    });

    it("виконання відкочується, якщо в скарбниці не вистачає коштів", async function () {
      const { gov, treasury, alice, recipient } = await loadFixture(deployDao);
      const id = await proposeAs(gov, alice, recipient, 50);
      await gov.connect(alice).castVote(id, FOR);
      await time.increase(PERIOD + 1);
      await expect(gov.execute(id)).to.be.revertedWithCustomError(treasury, "InsufficientFunds");
      expect(await gov.state(id)).to.equal(S.Succeeded);
    });
  });

  describe("скасування, пауза, параметри", function () {
    it("автор і гардіан можуть скасувати, сторонній ні", async function () {
      const { gov, alice, guardian, eve, recipient } = await loadFixture(deployDao);
      const a = await proposeAs(gov, alice, recipient);
      const b = await proposeAs(gov, alice, recipient);
      await expect(gov.connect(eve).cancel(a)).to.be.revertedWithCustomError(gov, "NotAllowedToCancel").withArgs(eve.address);
      await expect(gov.connect(alice).cancel(a)).to.emit(gov, "ProposalCanceled").withArgs(a, alice.address);
      await expect(gov.connect(guardian).cancel(b)).to.emit(gov, "ProposalCanceled");
      expect(await gov.state(a)).to.equal(S.Canceled);
      await expect(gov.connect(alice).castVote(a, FOR)).to.be.revertedWithCustomError(gov, "NotActive").withArgs(a, S.Canceled);
    });

    it("після дедлайну скасувати не можна", async function () {
      const { gov, id, alice } = await loadFixture(withProposal);
      await time.increase(PERIOD + 1);
      await expect(gov.connect(alice).cancel(id)).to.be.revertedWithCustomError(gov, "NotActive");
    });

    it("пауза блокує створення, голосування і виконання", async function () {
      const { gov, id, alice, guardian, eve, recipient } = await loadFixture(withProposal);
      await expect(gov.connect(eve).pause()).to.be.revertedWithCustomError(gov, "AccessControlUnauthorizedAccount");
      await gov.connect(guardian).pause();
      await expect(gov.connect(alice).propose(recipient.address, 1, "x")).to.be.revertedWithCustomError(gov, "EnforcedPause");
      await expect(gov.connect(alice).castVote(id, FOR)).to.be.revertedWithCustomError(gov, "EnforcedPause");
      await expect(gov.execute(id)).to.be.revertedWithCustomError(gov, "EnforcedPause");
      await expect(gov.castVoteBySig(id, FOR, alice.address, 0, "0x")).to.be.revertedWithCustomError(gov, "EnforcedPause");
      await expect(gov.connect(eve).unpause()).to.be.revertedWithCustomError(gov, "AccessControlUnauthorizedAccount");
      await gov.connect(guardian).unpause();
      await expect(gov.connect(alice).castVote(id, FOR)).to.emit(gov, "VoteCast");
    });

    it("параметри змінює лише адміністратор і лише коректні", async function () {
      const { gov, admin, eve } = await loadFixture(deployDao);
      await expect(gov.connect(eve).setParams(10, 100, 1)).to.be.revertedWithCustomError(gov, "AccessControlUnauthorizedAccount");
      await expect(gov.connect(admin).setParams(0, 100, 1)).to.be.revertedWithCustomError(gov, "InvalidParams");
      await expect(gov.connect(admin).setParams(10, 10001, 1)).to.be.revertedWithCustomError(gov, "InvalidParams");
      await expect(gov.connect(admin).setParams(10, 0, 1)).to.be.revertedWithCustomError(gov, "InvalidParams");
      await expect(gov.connect(admin).setParams(3600, 5000, E(1))).to.emit(gov, "ParamsChanged").withArgs(3600, 5000, E(1));
      expect(await gov.quorumBps()).to.equal(5000);
    });
  });

  describe("голос за підписом EIP-712", function () {
    async function ballot(gov, signer, id, support, deadline, nonce = 0) {
      const domain = {
        name: "DAO Governance", version: "1",
        chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await gov.getAddress(),
      };
      const types = { Ballot: [
        { name: "proposalId", type: "uint256" }, { name: "support", type: "uint8" }, { name: "voter", type: "address" },
        { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" },
      ] };
      return signer.signTypedData(domain, types, { proposalId: id, support, voter: signer.address, nonce, deadline });
    }

    it("виборець підписує, газ платить ретранслятор", async function () {
      const { gov, id, alice, relayer } = await loadFixture(withProposal);
      const dl = (await time.latest()) + 3600;
      const sig = await ballot(gov, alice, id, FOR, dl);
      const before = await ethers.provider.getBalance(alice.address);
      await expect(gov.connect(relayer).castVoteBySig(id, FOR, alice.address, dl, sig))
        .to.emit(gov, "VoteCast").withArgs(id, alice.address, FOR, E(400));
      expect(await ethers.provider.getBalance(alice.address)).to.equal(before);
      expect(await gov.nonces(alice.address)).to.equal(1);
    });

    it("чужий підпис, прострочений підпис і повтор відхиляються", async function () {
      const { gov, id, alice, bob, relayer } = await loadFixture(withProposal);
      const dl = (await time.latest()) + 3600;
      const bobSig = await ballot(gov, bob, id, FOR, dl);
      await expect(gov.connect(relayer).castVoteBySig(id, FOR, alice.address, dl, bobSig))
        .to.be.revertedWithCustomError(gov, "InvalidSignature");
      const old = (await time.latest()) - 1;
      const oldSig = await ballot(gov, alice, id, FOR, old);
      await expect(gov.connect(relayer).castVoteBySig(id, FOR, alice.address, old, oldSig))
        .to.be.revertedWithCustomError(gov, "SignatureExpired");
      const sig = await ballot(gov, alice, id, FOR, dl);
      await gov.connect(relayer).castVoteBySig(id, FOR, alice.address, dl, sig);
      await expect(gov.connect(relayer).castVoteBySig(id, FOR, alice.address, dl, sig))
        .to.be.revertedWithCustomError(gov, "InvalidSignature");
    });

    it("домен EIP-712 збігається з обчисленим у клієнті", async function () {
      const { gov } = await loadFixture(deployDao);
      const expected = ethers.TypedDataEncoder.hashDomain({
        name: "DAO Governance", version: "1",
        chainId: (await ethers.provider.getNetwork()).chainId, verifyingContract: await gov.getAddress(),
      });
      expect(await gov.domainSeparator()).to.equal(expected);
    });
  });

  describe("читання сторінками", function () {
    it("повертає пропозиції від найновіших з обмеженням розміру", async function () {
      const { gov, alice, recipient } = await loadFixture(deployDao);
      for (let i = 0; i < 5; i++) await proposeAs(gov, alice, recipient, 1, `p${i}`);
      const page = await gov.getProposals(0, 2);
      expect(page.map((p) => p.id)).to.deep.equal([5n, 4n]);
      const next = await gov.getProposals(4, 2);
      expect(next.map((p) => p.id)).to.deep.equal([1n]);
      expect(await gov.getProposals(5, 2)).to.have.length(0);
      expect(await gov.getProposals(0, 1000)).to.have.length(5);
    });
  });
});
