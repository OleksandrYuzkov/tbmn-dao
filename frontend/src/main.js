import { ethers } from "ethers";
import ABI from "./generated/abi.json";
import DEPLOYMENTS from "./generated/deployments.json";

const STATES = ["Активна", "Відхилена", "Ухвалена", "Виконана", "Скасована"];
const SUPPORT = ["проти", "за", "утримався"];
const LOCAL_RPC = "http://127.0.0.1:8545";
const PAGE = 5;
const EXPLORERS = { 11155111: "https://sepolia.etherscan.io" };
const NETWORKS = { 11155111: "Sepolia", 31337: "Hardhat (локальна)" };
const ERRORS = {
  BelowThreshold: "Недостатньо голосів, щоб створити пропозицію: потрібен поріг делегованих голосів на попередній блок.",
  NotActive: "Голосування за цією пропозицією вже закрите або скасоване.",
  NotSucceeded: "Пропозиція ще не ухвалена: дочекайтеся дедлайну або вона не набрала кворуму.",
  AlreadyVoted: "Ви вже проголосували за цю пропозицію.",
  NoVotingPower: "На момент знімка у вас не було делегованих голосів.",
  NotAllowedToCancel: "Скасувати може лише автор або гардіан.",
  ZeroAmount: "Сума має бути більшою за нуль.",
  InsufficientFunds: "У скарбниці недостатньо вільних коштів.",
  NothingToWithdraw: "Вам нічого не призначено до виплати.",
  EnforcedPause: "Систему поставлено на паузу гардіаном.",
  AccessControlUnauthorizedAccount: "У вашого акаунта немає потрібної ролі.",
  UnknownProposal: "Такої пропозиції не існує.",
  InvalidSignature: "Підпис бюлетеня недійсний.",
};

const $ = (id) => document.getElementById(id);
let provider, signer, account, chainId, d, token, treasury, gov;
let offset = 0;
let devMode = false;
const descriptions = new Map();

function toast(html, kind = "") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.innerHTML = html;
  $("toasts").prepend(el);
  if (kind) setTimeout(() => el.remove(), 15000);
  return el;
}

function txLink(hash) {
  const base = EXPLORERS[chainId];
  const short = `${hash.slice(0, 10)}…${hash.slice(-6)}`;
  return base ? `<a href="${base}/tx/${hash}" target="_blank">${short}</a>` : `<span class="mono">${short}</span>`;
}

function explain(e) {
  const data = e?.data ?? e?.info?.error?.data ?? e?.error?.data;
  for (const c of [gov, treasury, token]) {
    if (!c || !data) continue;
    try {
      const parsed = c.interface.parseError(typeof data === "string" ? data : data.data);
      if (parsed) return ERRORS[parsed.name] || `Контракт відхилив транзакцію: ${parsed.name}`;
    } catch {}
  }
  if (e?.code === "ACTION_REJECTED" || e?.info?.error?.code === 4001) return "Транзакцію відхилено в гаманці.";
  if (e?.code === "INSUFFICIENT_FUNDS") return "Недостатньо ETH для оплати газу.";
  return e?.shortMessage || e?.message || String(e);
}

async function send(label, fn) {
  const t = toast(`<b>${label}</b><br>Підтвердьте транзакцію в гаманці…`);
  try {
    const tx = await fn();
    t.innerHTML = `<b>${label}</b><br>Очікує підтвердження: ${txLink(tx.hash)}`;
    const rc = await tx.wait();
    t.className = "toast ok";
    t.innerHTML = `<b>${label}</b><br>Підтверджено в блоці ${rc.blockNumber}: ${txLink(tx.hash)}`;
    setTimeout(() => t.remove(), 15000);
    await refresh();
  } catch (e) {
    t.className = "toast err";
    t.innerHTML = `<b>${label}: помилка</b><br>${explain(e)}`;
    setTimeout(() => t.remove(), 20000);
  }
}

async function connectMetaMask() {
  if (!window.ethereum) {
    toast("MetaMask не знайдено. Встановіть розширення або відкрийте сторінку з ?dev=1 для локальної мережі.", "err");
    return;
  }
  provider = new ethers.BrowserProvider(window.ethereum);
  await provider.send("eth_requestAccounts", []);
  signer = await provider.getSigner();
  window.ethereum.on("accountsChanged", () => location.reload());
  window.ethereum.on("chainChanged", () => location.reload());
  await setup();
}

async function connectDev() {
  devMode = true;
  provider = new ethers.JsonRpcProvider(LOCAL_RPC);
  const accounts = await provider.listAccounts();
  const sel = $("devAccount");
  const names = ["alice", "bob", "carol", "dave", "eve", "recipient"];
  sel.innerHTML = accounts.slice(0, 6).map((a, i) => `<option value="${i}">${names[i]} ${a.address.slice(0, 8)}…</option>`).join("");
  sel.hidden = false;
  sel.value = new URLSearchParams(location.search).get("acc") || "0";
  sel.onchange = async () => { signer = await provider.getSigner(Number(sel.value)); await setup(); };
  signer = await provider.getSigner(Number(sel.value));
  $("connect").textContent = "Локальний режим";
  $("connect").disabled = true;
  $("warp").hidden = false;
  await setup();
}

async function setup() {
  account = await signer.getAddress();
  chainId = Number((await provider.getNetwork()).chainId);
  $("account").textContent = `${account.slice(0, 6)}…${account.slice(-4)}`;
  d = DEPLOYMENTS[chainId];
  const net = $("net");
  net.textContent = NETWORKS[chainId] || `chainId ${chainId}`;
  if (!d) {
    net.className = "badge bad";
    $("netWarn").hidden = false;
    $("netWarn").innerHTML = `Контракти не розгорнуті в мережі ${net.textContent}. Перемкніться на ` +
      Object.keys(DEPLOYMENTS).map((c) => `<button data-chain="${c}" class="ghost">${NETWORKS[c] || c}</button>`).join(" ");
    $("netWarn").querySelectorAll("button").forEach((b) => (b.onclick = () => switchChain(Number(b.dataset.chain))));
    return;
  }
  net.className = "badge ok";
  $("netWarn").hidden = true;
  token = new ethers.Contract(d.contracts.GovToken, ABI.GovToken, signer);
  treasury = new ethers.Contract(d.contracts.Treasury, ABI.Treasury, signer);
  gov = new ethers.Contract(d.contracts.Governance, ABI.Governance, signer);
  subscribe();
  await refresh();
}

async function switchChain(id) {
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: ethers.toQuantity(id) }] });
  } catch (e) {
    toast(explain(e), "err");
  }
}

let subscribed = false;
function subscribe() {
  if (subscribed) return;
  subscribed = true;
  const on = (c, ev, fmt) => c.on(ev, (...args) => {
    toast(`Подія ${ev}: ${fmt(...args)}`, "ok");
    refresh();
  });
  on(gov, "ProposalCreated", (id, who) => `пропозиція #${id} від ${who.slice(0, 8)}`);
  on(gov, "VoteCast", (id, who, s, w) => `#${id}: ${who.slice(0, 8)} ${SUPPORT[Number(s)]}, ${ethers.formatEther(w)} голосів`);
  on(gov, "ProposalExecuted", (id) => `пропозицію #${id} виконано`);
  on(treasury, "Withdrawn", (who, a) => `${who.slice(0, 8)} забрав ${ethers.formatEther(a)} ETH`);
  on(treasury, "Deposited", (who, a) => `внесок ${ethers.formatEther(a)} ETH`);
}

const fmt = (v, digits = 4) => Number(ethers.formatEther(v)).toLocaleString("uk-UA", { maximumFractionDigits: digits });

async function loadHistory() {
  const from = d.startBlock || 0;
  const evs = [];
  for (const [c, names] of [[gov, ["ProposalCreated", "VoteCast", "ProposalExecuted", "ProposalCanceled"]], [treasury, ["Deposited", "Allocated", "Withdrawn"]]]) {
    for (const n of names) evs.push(...(await c.queryFilter(n, from)));
  }
  evs.sort((a, b) => a.blockNumber - b.blockNumber || a.index - b.index);
  for (const e of evs) if (e.eventName === "ProposalCreated") descriptions.set(e.args.id.toString(), e.args.description);
  const line = (e) => {
    const a = e.args;
    switch (e.eventName) {
      case "ProposalCreated": return `пропозиція #${a.id}: ${fmt(a.amount)} ETH → ${a.recipient.slice(0, 8)}…, «${a.description}»`;
      case "VoteCast": return `#${a.id}: ${a.voter.slice(0, 8)}… ${SUPPORT[Number(a.support)]}, ${fmt(a.weight, 0)} голосів`;
      case "ProposalExecuted": return `#${a.id} виконано, виконавець ${a.executor.slice(0, 8)}…`;
      case "ProposalCanceled": return `#${a.id} скасовано`;
      case "Deposited": return `внесок ${fmt(a.amount)} ETH від ${a.from.slice(0, 8)}…`;
      case "Allocated": return `скарбниця: #${a.proposalId} → ${a.recipient.slice(0, 8)}… ${fmt(a.amount)} ETH зарезервовано`;
      case "Withdrawn": return `${a.recipient.slice(0, 8)}… забрав ${fmt(a.amount)} ETH`;
    }
  };
  $("history").innerHTML = evs.slice(-25).reverse()
    .map((e) => `<div>блок ${e.blockNumber} · ${line(e)} · ${txLink(e.transactionHash)}</div>`).join("") || "подій ще немає";
}

async function refresh() {
  if (!gov) return;
  const [bal, votes, delegatee, owed, tBal, tFree, tOwed, q, period, thr, count] = await Promise.all([
    token.balanceOf(account), token.getVotes(account), token.delegates(account), treasury.owed(account),
    provider.getBalance(d.contracts.Treasury), treasury.available(), treasury.totalOwed(),
    gov.quorumBps(), gov.votingPeriod(), gov.proposalThreshold(), gov.proposalCount(),
  ]);
  $("bal").textContent = fmt(bal, 2);
  $("votes").textContent = fmt(votes, 2);
  $("delegatee").textContent = delegatee === ethers.ZeroAddress ? "не делеговано" : `${delegatee.slice(0, 8)}…`;
  $("delegate").disabled = delegatee === account;
  $("owed").textContent = `${fmt(owed)} ETH`;
  $("withdraw").disabled = owed === 0n;
  $("tBal").textContent = `${fmt(tBal)} ETH`;
  $("tFree").textContent = `${fmt(tFree)} ETH`;
  $("tOwed").textContent = `${fmt(tOwed)} ETH`;
  $("params").textContent = `${Number(q) / 100} % / ${Math.round(Number(period) / 3600)} год / ${fmt(thr, 0)} VOTE`;
  await loadHistory();
  const page = await gov.getProposals(offset, PAGE);
  const now = (await provider.getBlock("latest")).timestamp;
  const voted = await Promise.all(page.map((p) => gov.hasVoted(p.id, account)));
  $("proposals").innerHTML = page.map((p, i) => card(p, voted[i], now)).join("") || "<div class='small'>пропозицій ще немає</div>";
  $("page").textContent = count ? `${offset + 1}–${offset + page.length} з ${count}` : "";
  $("prev").disabled = offset === 0;
  $("next").disabled = offset + PAGE >= Number(count);
  document.querySelectorAll("[data-vote]").forEach((b) => (b.onclick = () => {
    const [id, s] = b.dataset.vote.split(":");
    send(`Голос «${SUPPORT[s]}» за #${id}`, () => gov.castVote(id, Number(s)));
  }));
  document.querySelectorAll("[data-exec]").forEach((b) => (b.onclick = () => send(`Виконання #${b.dataset.exec}`, () => gov.execute(b.dataset.exec))));
  document.querySelectorAll("[data-cancel]").forEach((b) => (b.onclick = () => send(`Скасування #${b.dataset.cancel}`, () => gov.cancel(b.dataset.cancel))));
}

function card(p, voted, now) {
  const total = p.forVotes + p.againstVotes + p.abstainVotes;
  const pct = (v) => (total === 0n ? 0 : Number((v * 10000n) / total) / 100);
  const st = Number(p.state);
  const left = Number(p.deadline) - now;
  const timeText = st === 0 ? (left > 0 ? `до дедлайну ${Math.floor(left / 3600)} год ${Math.floor((left % 3600) / 60)} хв` : "дедлайн минув") : "";
  const quorumOk = p.forVotes + p.abstainVotes >= p.quorum;
  const actions = st === 0
    ? (voted ? "<span class='small'>ви вже проголосували</span>"
      : `<button data-vote="${p.id}:1">За</button> <button data-vote="${p.id}:0" class="ghost">Проти</button> <button data-vote="${p.id}:2" class="ghost">Утриматися</button>`)
      + (p.proposer === account ? ` <button data-cancel="${p.id}" class="ghost">Скасувати</button>` : "")
    : st === 2 ? `<button data-exec="${p.id}">Виконати</button>` : "";
  return `<div class="proposal">
    <div class="top"><b>#${p.id}</b><span class="state s${st}">${STATES[st]}</span>
      <span>${fmt(p.amount)} ETH → <span class="mono">${p.recipient.slice(0, 10)}…</span></span>
      <span class="small">${timeText}</span></div>
    <div>${descriptions.get(p.id.toString()) || "(опис у події ProposalCreated)"}</div>
    <div class="bar"><div class="f" style="width:${pct(p.forVotes)}%"></div><div class="a" style="width:${pct(p.againstVotes)}%"></div><div class="x" style="width:${pct(p.abstainVotes)}%"></div></div>
    <div class="small">за ${fmt(p.forVotes, 0)} · проти ${fmt(p.againstVotes, 0)} · утрим. ${fmt(p.abstainVotes, 0)} · кворум ${fmt(p.quorum, 0)} ${quorumOk ? "досягнуто" : "не досягнуто"} · знімок блоку ${p.snapshot}</div>
    <div>${actions}</div></div>`;
}

$("connect").onclick = connectMetaMask;
$("delegate").onclick = () => send("Делегування собі", () => token.delegate(account));
$("withdraw").onclick = () => send("Отримання виплати", () => treasury.withdraw());
$("donateBtn").onclick = () => {
  const v = $("donate").value;
  if (!v || Number(v) <= 0) return toast("Вкажіть суму внеску більшу за нуль.", "err");
  send(`Внесок ${v} ETH`, () => signer.sendTransaction({ to: d.contracts.Treasury, value: ethers.parseEther(v) }));
};
$("propose").onclick = () => {
  const to = $("pRecipient").value.trim();
  const amt = $("pAmount").value;
  const text = $("pText").value.trim();
  if (!ethers.isAddress(to)) return toast("Невірна адреса отримувача.", "err");
  if (!amt || Number(amt) <= 0) return toast("Сума має бути більшою за нуль.", "err");
  if (!text) return toast("Додайте опис пропозиції.", "err");
  send("Створення пропозиції", () => gov.propose(to, ethers.parseEther(amt), text));
};
$("prev").onclick = () => { offset = Math.max(0, offset - PAGE); refresh(); };
$("next").onclick = () => { offset += PAGE; refresh(); };
$("warp").onclick = async () => {
  await provider.send("evm_increaseTime", [3 * 86400 + 1]);
  await provider.send("evm_mine", []);
  toast("Час локальної мережі перемотано на 3 доби вперед.", "ok");
  refresh();
};

if (new URLSearchParams(location.search).has("dev")) connectDev();
else if (window.ethereum) window.ethereum.request({ method: "eth_accounts" }).then((a) => a.length && connectMetaMask());
