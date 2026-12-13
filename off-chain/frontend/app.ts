import {
  BrowserWallet, certificate, customNetwork, deserializeAddress,
  MeshWallet, resolveRewardAddress, TxBuilder, YaciProvider,
  type BuiltTx, type NetworkInput, type TxWallet, type UTxO,
} from "@meshsdk/core";
import { GrantContract, hasBundledBlueprint, readTranche, trancheAmount } from "../src/contract.js";
import { launchSettings, settingsRefFor, type SettingsDeployment } from "../src/settings.js";
import { sequentialWallet, walletRead } from "./browser-wallet.js";
import { devnetPool, devnetRewardAccount } from "./devnet-stake.js";
import { preprodProvider } from "./preprod-provider.js";
import {
  approveMilestone, canWithdraw, claimJob, createJob, deliverableLink, escrowQuote, jobsKey, jobSummary,
  loadJobs, lovelace, markMilestonePaid, resetDemoJobs, saveJobs, submitMilestone,
  type Job, type JobStatus, type Milestone, type ReleaseMode, type Role,
} from "./jobs.js";

declare const __GRANT_CONFIG__: {
  devnet: boolean; faucet: boolean; pools: boolean;
  feeAddress: string; deployment: SettingsDeployment | null; preprodUrl: string;
};
const config = __GRANT_CONFIG__;
const provider = config.devnet
  ? new YaciProvider(location.origin + "/grant-indexer/", config.faucet ? location.origin + "/grant-admin" : undefined)
  : preprodProvider(config.preprodUrl, location.origin);
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const field = (id: string) => $<HTMLInputElement>(id);
const button = (id: string) => $<HTMLButtonElement>(id);
const text = (id: string, message: string) => { $(id).textContent = message; };
const ref = (utxo: UTxO) => `${utxo.input.txHash}#${utxo.input.outputIndex}`;
const ada = (amount: bigint) => (Number(amount) / 1_000_000).toLocaleString("en", { maximumFractionDigits: 6 });
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const chain = config.devnet ? "devnet" : "preprod";
const roleKey = "grantflow.role.v1";
const displayAda = (amount: number) => `${amount.toLocaleString("en", { maximumFractionDigits: 6 })} ADA`;
const calendarDate = (value: string | number) => new Intl.DateTimeFormat("en", {
  dateStyle: "medium", timeZone: "UTC",
}).format(new Date(value));
const now = () => new Date().toISOString();
let network: NetworkInput = "preprod";
let deployment = config.deployment;
let feeAddress = config.feeAddress;
let wallet: TxWallet | undefined;
let demos: { client: MeshWallet; freelancer: MeshWallet; freelancerAddress: string } | undefined;
let walletAddress = "";
let current: UTxO | undefined;
let busy = false;
let jobs = loadJobs();
let role: Role = "client";
try { if (localStorage.getItem(roleKey) === "freelancer") role = "freelancer"; } catch { /* storage unavailable */ }
let view: "board" | "posting" | "workspace" = "board";
let filter: "all" | JobStatus = "all";
let selected: Job["id"] | undefined;
const selectedJob = () => jobs.find((job) => job.id === selected);
const walletReady = () => !!wallet && !!deployment && hasBundledBlueprint();
const hasChainTx = (job: Job) => job.fundedOnChain || !!job.fundingTxHash;
const linkedTranche = (utxo: UTxO) => jobs.some((job) => job.chain === chain &&
  job.milestones.some((m) => m.utxoRef === ref(utxo)));

const SVG_NS = "http://www.w3.org/2000/svg";

function icon(paths: string[], size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.75");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

const iconCheck = () => icon(["M5 12.5l4.5 4.5L19 7.5"]);
const iconExternal = () => icon(["M15 3h6v6", "M10 14L21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"]);
const iconArrowRight = () => icon(["M5 12h14", "M13 6l6 6-6 6"]);

function contract() {
  if (!wallet || !deployment) throw new Error("Connect a wallet and configure Settings first.");
  return new GrantContract({ provider, network, wallet, settings: settingsRefFor(deployment, 0) });
}

function notice(message: string, error = false) {
  text("notice", message);
  $("notice").classList.toggle("error", error);
}

function updateRoleHint() {
  text("role-hint", role === "client"
    ? "Client mode: post jobs, review submitted deliverables, and approve milestone payouts. Demo data stays in this browser."
    : "Freelancer mode: claim open jobs, submit deliverable links, and withdraw approved or unlocked ADA payouts.");
}

function renderHeroStats() {
  const totals = jobs.reduce((acc, job) => {
    const summary = jobSummary(job);
    acc.totalAda += summary.totalAda;
    acc.paidMilestones += job.milestones.filter((m) => m.status === "paid").length;
    acc.totalMilestones += job.milestones.length;
    if (job.status !== "completed") acc.activeJobs += 1;
    return acc;
  }, { totalAda: 0, paidMilestones: 0, totalMilestones: 0, activeJobs: 0 });

  const stats: [string, string][] = [
    ["Volume", `${totals.totalAda.toLocaleString("en", { maximumFractionDigits: 2 })} ADA`],
    ["Paid", `${totals.paidMilestones}/${totals.totalMilestones}`],
    ["Active", String(totals.activeJobs)],
  ];
  $("hero-stats").replaceChildren(...stats.map(([label, value]) => {
    const cell = node("div");
    cell.append(node("dt", "", label), node("dd", "", value));
    return cell;
  }));
}

function controls() {
  const tranche = current && readTranche(current);
  const ownKey = walletAddress ? deserializeAddress(walletAddress).pubKeyHash : "";
  const linked = !!current && linkedTranche(current);
  button("setup").hidden = !config.devnet || !!wallet;
  button("setup").textContent = demos ? "Use devnet wallets" : "Start devnet demo";
  button("setup").disabled = busy || !config.faucet;
  button("connect").hidden = $("wallets").hidden = config.devnet || !!wallet;
  button("connect").disabled = busy;
  button("disconnect").hidden = !wallet;
  button("disconnect").disabled = busy;
  button("reset").disabled = busy;
  $("wallet-status").classList.toggle("connected", !!wallet);
  for (const candidate of ["client", "freelancer"]) {
    button(candidate).setAttribute("aria-pressed", String(role === candidate));
    button(candidate).disabled = busy;
  }
  updateRoleHint();
  button("post").hidden = role !== "client";
  for (const id of ["post", "back", "cancel-post", "brand-home"]) button(id).disabled = busy;
  button("lookup").disabled = busy || !walletReady();
  $("linked-tranche").hidden = !linked;
  button("approve").hidden = button("withdraw").hidden = linked;
  button("approve").disabled = !walletReady() || busy || tranche?.schedule.state !== "pending" || tranche.client !== ownKey;
  button("withdraw").disabled = !walletReady() || busy || !tranche || tranche.schedule.state === "pending" ||
    tranche.freelancer !== ownKey || (tranche.schedule.state === "timed" && tranche.schedule.unlockAt > Date.now());
  button("delegate").hidden = !config.pools || !tranche || tranche.freelancer !== ownKey;
  button("delegate").disabled = busy;
  document.querySelectorAll<HTMLButtonElement>("button[data-operation]").forEach((item) => {
    item.disabled = busy || item.dataset.allowed === "false" || Number(item.dataset.unlock) > Date.now();
  });
}

async function run(message: string, action: () => void | Promise<void>) {
  if (busy) return;
  busy = true;
  controls();
  notice(message);
  try { await action(); }
  catch (error) { notice(error instanceof Error ? error.message : "Request failed; try again.", true); }
  finally { busy = false; controls(); }
}

async function waitForOutputs(txHash: string, at?: string, expected: string[] = []): Promise<UTxO[]> {
  notice(`Waiting for confirmation · ${txHash}`);
  for (let i = 0; i < 90; i++) {
    try {
      const outputs = await provider.fetchUTxOs(txHash);
      if (outputs.length && expected.every((reference) => outputs.some((u) => ref(u) === reference)) &&
          (!at || (await provider.fetchAddressUTxOs(at)).some((u) => u.input.txHash === txHash))) {
        return outputs;
      }
    } catch { /* not indexed yet */ }
    await wait(2000);
  }
  throw new Error(`Submitted but not yet indexed: ${txHash}. Check the chain before retrying.`);
}

async function send(built: BuiltTx) {
  notice("Waiting for wallet signature…");
  await built.sign();
  await built.submit();
}

async function confirm(built: BuiltTx, at?: string): Promise<UTxO[]> {
  await send(built);
  return waitForOutputs(built.txHash, at);
}

async function selectWallet(next: BrowserWallet | MeshWallet, label: string) {
  const address = next instanceof BrowserWallet
    ? await walletRead("getChangeAddress", () => next.getChangeAddress())
    : await next.getChangeAddress();
  wallet = next instanceof BrowserWallet ? sequentialWallet(next) : next;
  walletAddress = address;
  text("wallet-status", `${label} connected`);
  text("wallet-info", `${label} · ${walletAddress}`);
}

async function setup() {
  if (!(provider instanceof YaciProvider)) return;
  if (demos) {
    await selectWallet(demos[role], `Demo ${role}`);
    return;
  }
  let slotLengthMs = 1000;
  let epochLength = 432_000;
  try {
    const genesis = await provider.get("genesis");
    if (Number(genesis.slot_length) > 0) slotLengthMs = Number(genesis.slot_length) * 1000;
    if (Number(genesis.epoch_length) > 0) epochLength = Number(genesis.epoch_length);
  } catch { /* Yaci Store may not serve genesis */ }
  const block = await provider.get("blocks/latest");
  network = customNetwork({ name: "devnet", systemStart: block.time * 1000 - block.slot * slotLengthMs, slotLengthMs, epochLength });
  const makeWallet = async () => {
    const demo = new MeshWallet({
      networkId: 0, fetcher: provider, submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() as string[] },
    });
    await demo.init();
    return demo;
  };
  const [client, freelancer, feeWallet] = await Promise.all([makeWallet(), makeWallet(), makeWallet()]);
  const clientAddress = await client.getChangeAddress();
  const recipientAddress = await freelancer.getChangeAddress();
  for (const address of [clientAddress, recipientAddress]) {
    await provider.addressTopup(address, "1000");
    await provider.addressTopup(address, "10");
    for (let i = 0; i < 30; i++) {
      if ((await provider.fetchAddressUTxOs(address)).length >= 2) break;
      if (i === 29) throw new Error("Devnet faucet outputs were not indexed.");
      await wait(1000);
    }
  }
  const launch = await launchSettings({ provider, network, wallet: client });
  await confirm(launch.built, clientAddress);
  deployment = launch.deployment;
  feeAddress = await feeWallet.getChangeAddress();
  demos = { client, freelancer, freelancerAddress: recipientAddress };
  await selectWallet(demos[role], `Demo ${role}`);
  notice("Devnet ready. Take a job as freelancer to attach the test wallet, then fund it as client.");
}

async function delegation(stakeKey: string, rewardAddress: string) {
  try {
    const account = config.pools ? await devnetRewardAccount(stakeKey) : await provider.fetchAccountInfo(rewardAddress);
    return account?.poolId
      ? `Delegated to ${account.poolId} · ${ada(BigInt(account.rewards ?? "0"))} ADA withdrawable rewards`
      : "No pool delegation reported. The freelancer can delegate and claim rewards using their wallet.";
  } catch {
    return "Stake account not indexed or not registered. The freelancer controls this stake key.";
  }
}

async function show(utxo: UTxO) {
  const tranche = readTranche(utxo);
  current = utxo;
  const schedule = tranche.schedule;
  $("tranche").hidden = false;
  field("reference").value = ref(utxo);
  text("tranche-state", `${ada(trancheAmount(utxo))} ADA · ${schedule.state === "pending" ? "Awaiting approval" :
    schedule.state === "approved" ? "Approved" : `Unlocks ${calendarDate(schedule.unlockAt)} UTC`}`);
  const rewardAddress = resolveRewardAddress(utxo.output.address);
  text("reward-address", rewardAddress);
  text("delegation", "Looking up delegation…");
  text("delegation", await delegation(tranche.stakeKey, rewardAddress));
}

function clearTranche() {
  current = undefined;
  $("tranche").hidden = true;
}

function parseRef(value: string) {
  const match = /^([0-9a-f]{64})#(\d+)$/i.exec(value.trim());
  if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error("Use a transaction hash followed by # and its output index.");
  return { txHash: match[1].toLowerCase(), outputIndex: Number(match[2]) };
}

async function release(prior: UTxO, action: "approve" | "withdraw") {
  const grant = contract();
  const built = await grant.act(prior, action);
  const nextAddress = action === "approve" ? prior.output.address : grant.payoutAddress(readTranche(prior));
  const expected = built.outputs.find((output) => output.label === (action === "approve" ? "approved" : "payout"));
  if (!expected) throw new Error("The release output could not be identified.");
  const expectedRef = `${expected.txHash}#${expected.outputIndex}`;
  await send(built);
  const outputs = await waitForOutputs(built.txHash, nextAddress, [expectedRef]);
  return { utxo: outputs.find((output) => ref(output) === expectedRef)!, txHash: built.txHash };
}

$<HTMLFormElement>("open").onsubmit = (event) => {
  event.preventDefault();
  void run("Looking up the on-chain output…", async () => {
    clearTranche();
    await show(await contract().load(parseRef(field("reference").value)));
    notice("Tranche loaded from chain.");
  });
};
for (const action of ["approve", "withdraw"] as const) {
  button(action).onclick = () => void run("Building the release transaction…", async () => {
    if (!current || linkedTranche(current)) return;
    const prior = current;
    const { utxo, txHash } = await release(prior, action);
    if (action === "approve") {
      await show(utxo);
      notice("Milestone approved. Share the new output reference with the freelancer.");
    } else {
      clearTranche();
      notice(`${ada(trancheAmount(prior))} ADA withdrawn by the freelancer · ${txHash}`);
    }
  });
}

button("delegate").onclick = () => void run("Preparing the freelancer’s delegation…", async () => {
  if (!wallet || !current) return;
  const stake = resolveRewardAddress(current.output.address);
  const [pool, account] = await Promise.all([devnetPool(), devnetRewardAccount(readTranche(current).stakeKey)]);
  const part = account ? certificate.stakeDelegation({ stake, pool }) : certificate.stakeRegistrationAndDelegation({ stake, pool });
  const built = await new TxBuilder({ network, provider }).build([part], { payer: wallet });
  await confirm(built, walletAddress);
  await show(current);
  if (view === "workspace") renderWorkspace();
  notice(`Freelancer delegation confirmed · ${built.txHash}`);
});

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", content?: string): HTMLElementTagNameMap[K] {
  const item = document.createElement(tag);
  item.className = className;
  if (content !== undefined) item.textContent = content;
  return item;
}

function action(label: string, click: () => void, className = "", allowed = true, trailingIcon?: SVGSVGElement) {
  const item = node("button", className);
  item.type = "button";
  item.dataset.operation = "";
  item.dataset.allowed = String(allowed);
  item.append(node("span", "", label));
  if (trailingIcon) item.append(trailingIcon);
  item.onclick = click;
  return item;
}

const jobLabels = { open: "Open", in_progress: "In progress", completed: "Completed" };
const milestoneLabels = { pending: "Pending", submitted: "Submitted", approved: "Approved", paid: "Paid" };
const filterLabels: Record<"all" | JobStatus, string> = { all: "All", open: "Open", in_progress: "In progress", completed: "Completed" };
const statusPill = (status: string, label: string) => node("span", `pill status-${status}`, label);

function switchRole(candidate: Role, reason?: string, focusTarget?: string) {
  if (role === candidate) return;
  void run("Switching roles…", async () => {
    if (demos && wallet) await selectWallet(demos[candidate], `Demo ${candidate}`);
    role = candidate;
    try { localStorage.setItem(roleKey, role); } catch { /* storage unavailable */ }
    if (view === "posting" && role === "freelancer") navigate("board");
    else {
      render();
      if (focusTarget) $(focusTarget)?.focus();
    }
    notice(reason ?? (role === "client" ? "Viewing as Client." : "Viewing as Freelancer."));
  });
}

function metrics(list: HTMLDListElement, values: [string, number][]) {
  list.replaceChildren(...values.map(([label, value]) => {
    const cell = node("div");
    cell.append(node("dt", "", label), node("dd", "", displayAda(value)));
    return cell;
  }));
}

function progress(job: Job) {
  const summary = jobSummary(job);
  const wrap = node("div", "progress");
  const caption = node("div", "progress-caption");
  const paid = job.milestones.filter((milestone) => milestone.status === "paid").length;
  caption.append(node("span", "", `${paid} of ${job.milestones.length} milestones paid`),
    node("strong", "", `${summary.progressPct}%`));
  const track = node("progress");
  track.max = 100;
  track.value = summary.progressPct;
  track.setAttribute("aria-label", `Payment progress for ${job.title}`);
  wrap.append(caption, track);
  return wrap;
}

function storeJobs(updated: Job[]) {
  jobs = updated;
  return saveJobs(jobs);
}

function updateJob(job: Job) {
  return storeJobs(jobs.map((item) => item.id === job.id ? job : item));
}

function syncJobs(latest: Job[]) {
  jobs = latest;
  if (view === "workspace" && !selectedJob()) {
    view = "board";
    selected = undefined;
  }
  render();
}

function reportSaved(message: string, saved: boolean) {
  notice(saved ? message : `${message} Browser storage is unavailable; changes won’t survive a reload.`, !saved);
}

function navigate(next: typeof view, id?: string) {
  view = next;
  selected = id;
  render();
  $(next === "workspace" ? "project-title" : `${next}-title`).focus();
}

function takeJob(job: Job) {
  void run("Taking job…", () => {
    if (role !== "freelancer") throw new Error("Switch to the Freelancer role to take a job.");
    const next = claimJob(job, "You (Freelancer)", walletAddress || undefined);
    const saved = updateJob(next);
    navigate("workspace", job.id);
    reportSaved("Job accepted. Submit a deliverable when your first milestone is ready.", saved);
  });
}

function renderBoard() {
  const visible = jobs.filter((job) => filter === "all" || job.status === filter);
  text("job-count", `${visible.length} of ${jobs.length} ${jobs.length === 1 ? "job" : "jobs"}`);
  const counts: Record<"all" | JobStatus, number> = {
    all: jobs.length,
    open: jobs.filter((j) => j.status === "open").length,
    in_progress: jobs.filter((j) => j.status === "in_progress").length,
    completed: jobs.filter((j) => j.status === "completed").length,
  };
  document.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((item) => {
    const key = item.dataset.filter as "all" | JobStatus;
    item.setAttribute("aria-pressed", String(key === filter));
    item.replaceChildren(
      node("span", "", filterLabels[key]),
      node("span", "filter-count", String(counts[key])),
    );
  });
  const list = $("jobs");
  let primaryTakeUsed = false;
  list.replaceChildren(...visible.map((job) => {
    const card = node("article", "card job");
    const labels = node("div", "job-labels");
    labels.append(node("span", "eyebrow", job.category), statusPill(job.status, jobLabels[job.status]));
    const bylineText = job.freelancerName ? `${job.clientName} · ${job.freelancerName}` : job.clientName;
    const description = node("p", "job-description", job.description);
    const info = node("div", "job-budget");
    info.append(
      node("span", "budget-amount", displayAda(jobSummary(job).totalAda)),
      node("span", "budget-mode", job.releaseMode === "monthly" ? "Monthly vesting" : "Client-approved"),
    );
    const actions = node("div", "actions job-actions");
    if (job.status === "open" && role === "freelancer") {
      const btnClass = primaryTakeUsed ? "quiet" : "";
      primaryTakeUsed = true;
      actions.append(action("Take job", () => takeJob(job), btnClass));
    }
    actions.append(action("Open workspace", () => navigate("workspace", job.id), "quiet", true, iconArrowRight()));
    card.append(labels, node("h3", "job-title", job.title), node("p", "byline", bylineText), description, info, progress(job), actions);
    return card;
  }));
  if (!visible.length) {
    const empty = node("div", "card empty-state");
    empty.append(
      node("h3", "", `No ${filterLabels[filter].toLowerCase()} jobs yet`),
      node("p", "hint", filter === "completed"
        ? "Jobs move here automatically once every milestone has been withdrawn or marked paid."
        : "Switch filters or post a new job to populate this view."),
      action("Show all jobs", () => {
        filter = "all";
        render();
        document.querySelector<HTMLButtonElement>('[data-filter="all"]')?.focus();
      }, "quiet"),
    );
    list.append(empty);
  }
}

function quote() {
  const amounts = Array.from($("milestone-fields").querySelectorAll<HTMLInputElement>(".amount"), (input) => input.valueAsNumber);
  const estimate = escrowQuote(amounts.filter((amount) => Number.isFinite(amount)).filter((amount) => {
    try { return lovelace(amount) >= 3_000_000n; } catch { return false; }
  }));
  metrics($<HTMLDListElement>("quote"), [
    ["Principal", estimate.totalAda], ["Opening fee", estimate.openingFeeAda], ["Total before network fee", estimate.totalWithFeeAda],
  ]);
  $("date-label").hidden = field("mode").value !== "monthly";
  field("first-date").required = !$("date-label").hidden;
  const rows = Array.from($("milestone-fields").children);
  button("add-milestone").disabled = rows.length >= 12;
  rows.forEach((row, index) => {
    row.querySelector("label > span")!.textContent = `Milestone ${index + 1} title`;
    const remove = row.querySelector("button")!;
    remove.disabled = rows.length === 1;
    remove.dataset.allowed = String(rows.length > 1);
    remove.setAttribute("aria-label", `Remove milestone ${index + 1}`);
  });
}

function milestoneField(focus = false) {
  const row = node("div", "milestone-field");
  const titleLabel = node("label");
  const title = node("input", "milestone-title");
  title.required = true;
  title.maxLength = 120;
  title.placeholder = "e.g. Deliver the first prototype";
  titleLabel.append(node("span"), title);
  const amountLabel = node("label", "", "Amount (ADA)");
  const amount = node("input", "amount");
  amount.type = "number";
  amount.min = "3";
  amount.step = "0.000001";
  amount.required = true;
  amount.placeholder = "50";
  amountLabel.append(amount);
  const remove = action("Remove", () => { row.remove(); quote(); button("add-milestone").focus(); }, "text-button");
  row.append(titleLabel, amountLabel, remove);
  $("milestone-fields").append(row);
  quote();
  if (focus) title.focus();
}

function fundingIssue(job: Job): string | undefined {
  if (!walletReady() || !feeAddress) return "The testnet Settings deployment, blueprint and fee address are required.";
  if (job.status !== "in_progress") return "A freelancer needs to take this job first.";
  if (config.devnet && demos && job.freelancerAddress && job.freelancerAddress !== demos.freelancerAddress) {
    return "This job uses a discarded devnet wallet. Switch to Freelancer and update it to the current devnet wallet before funding.";
  }
  if (job.clientAddress && walletAddress !== job.clientAddress) return "Connect the client wallet used to post this job.";
  if (!job.freelancerAddress) return "The freelancer must attach a testnet wallet before funding.";
  if (job.milestones.some((m) => m.status === "approved" || m.status === "paid")) {
    return "A job with simulated releases cannot be funded on-chain.";
  }
  if (job.milestones[0].unlockAt !== undefined && job.milestones[0].unlockAt <= Date.now()) {
    return "The first monthly unlock date must still be in the future when you fund.";
  }
}

async function confirmFunding(job: Job, script: string, saved: boolean) {
  await waitForOutputs(job.fundingTxHash!, script, job.milestones.map((m) => m.utxoRef!));
  const stored = updateJob({ ...job, fundedOnChain: true });
  render();
  reportSaved(`Escrow funded on ${chain} · ${job.fundingTxHash}`, saved && stored);
}

async function fundLatestJob(id: Job["id"]) {
  const latest = loadJobs();
  const job = latest.find((item) => item.id === id);
  syncJobs(latest);
  if (!job) throw new Error("This job is no longer available in browser storage.");
  if (job.fundedOnChain) {
    notice("This job is already funded on-chain in another tab.");
    return;
  }
  if (job.fundingTxHash) {
    if (job.chain !== chain) throw new Error(`This job belongs to ${job.chain}.`);
    const script = contract().address(deserializeAddress(job.freelancerAddress!).stakeCredentialHash);
    await confirmFunding(job, script, true);
    return;
  }
  const issue = fundingIssue(job);
  if (issue) throw new Error(issue);
  const quote = escrowQuote(job.milestones.map((m) => m.amountAda));
  if (!window.confirm(`Lock ${displayAda(quote.totalAda)} for this freelancer on ${chain}? You will pay ${displayAda(quote.totalWithFeeAda)} plus the network fee. Escrow has no refunds.`)) {
    notice("");
    return;
  }
  notice("Building the escrow deposit…");
  const address = job.freelancerAddress!;
  const grant = contract();
  const built = await grant.create(address, job.milestones.map((m) => lovelace(m.amountAda)), feeAddress,
    job.releaseMode === "monthly" ? job.milestones.map((m) => m.unlockAt!) : undefined);
  const script = grant.address(deserializeAddress(address).stakeCredentialHash);
  const milestones = job.milestones.map((milestone, index) => {
    const output = built.outputs.find((item) => item.label === `tranche${index}`);
    if (!output) throw new Error("The escrow outputs could not be identified.");
    return { ...milestone, utxoRef: `${built.txHash}#${output.outputIndex}` };
  });
  await send(built);
  const pending: Job = { ...job, clientAddress: walletAddress, chain, fundingTxHash: built.txHash, milestones };
  const saved = updateJob(pending);
  render();
  await confirmFunding(pending, script, saved);
}

function fundJob(job: Job) {
  void run("Checking escrow status…", async () => {
    if (role !== "client") throw new Error("Only the client can fund a job.");
    if (!navigator.locks) return fundLatestJob(job.id);
    await navigator.locks.request(`grantflow.fund.${job.id}`, () => fundLatestJob(job.id));
  });
}

function jobWalletIssue(job: Job, as: Role) {
  if (!hasChainTx(job)) return undefined;
  if (chain !== job.chain) return `This job belongs to ${job.chain}.`;
  if (!job.fundedOnChain) return "Check the funding transaction before releasing escrow.";
  if (!walletReady()) return `Connect the ${as} wallet to release on-chain escrow.`;
  if (walletAddress !== (as === "client" ? job.clientAddress : job.freelancerAddress)) {
    return `Switch to the ${as}’s wallet to release this tranche.`;
  }
}

function changeMilestone(job: Job, milestone: Milestone, change: "approve" | "withdraw") {
  void run(change === "approve" ? "Approving milestone…" : "Withdrawing ADA…", async () => {
    const as = change === "approve" ? "client" : "freelancer";
    if (role !== as) throw new Error(`Switch to the ${as} role first.`);
    const issue = jobWalletIssue(job, as);
    if (issue) throw new Error(issue);
    if (change === "approve" && (job.releaseMode !== "milestone" || milestone.status !== "submitted")) {
      throw new Error("Submit a deliverable before approving it.");
    }
    if (change === "withdraw" && !canWithdraw(job, milestone, Date.now())) throw new Error("This milestone is not ready to withdraw.");
    let tx: { txHash: string; utxoRef?: string } | undefined;
    if (job.fundedOnChain) {
      if (!milestone.utxoRef) throw new Error("This milestone has no on-chain output reference.");
      const prior = await contract().load(parseRef(milestone.utxoRef));
      const result = await release(prior, change);
      tx = { txHash: result.txHash, utxoRef: change === "approve" ? ref(result.utxo) : milestone.utxoRef };
      if (current && ref(current) === ref(prior)) clearTranche();
    }
    const saved = updateJob(change === "approve" ? approveMilestone(job, milestone.id, now(), tx)
      : markMilestonePaid(job, milestone.id, now(), tx));
    render();
    $("project-title").focus();
    reportSaved(change === "approve" ? "Milestone approved. The freelancer can withdraw the payment."
      : `${displayAda(milestone.amountAda)} ${job.fundedOnChain ? "withdrawn" : "marked paid in the demo"}.`, saved);
  });
}

function submissionForm(job: Job, milestone: Milestone) {
  const form = node("form", "submission");
  const link = node("input");
  link.type = "url";
  link.required = true;
  link.maxLength = 2000;
  link.placeholder = "https://…";
  const linkLabel = node("label", "", "Deliverable link");
  linkLabel.append(link);
  const note = node("textarea");
  note.rows = 2;
  note.maxLength = 2000;
  note.placeholder = "What should the client review?";
  const noteLabel = node("label", "", "Note (optional)");
  noteLabel.append(note);
  const submit = node("button", "", "Submit deliverable");
  submit.type = "submit";
  submit.dataset.operation = "";
  form.append(linkLabel, noteLabel, submit);
  form.onsubmit = (event) => {
    event.preventDefault();
    void run("Submitting deliverable…", () => {
      if (role !== "freelancer") throw new Error("Switch to the Freelancer role to submit work.");
      const saved = updateJob(submitMilestone(job, milestone.id, link.value, note.value, now()));
      render();
      $("project-title").focus();
      reportSaved("Deliverable submitted. Switch to Client to review it.", saved);
    });
  };
  return form;
}

function roleHandoff(message: string, target: Role, buttonLabel: string) {
  const box = node("div", "role-handoff");
  box.append(
    node("p", "", message),
    action(buttonLabel, () => switchRole(target, undefined, "project-title"), "quiet"),
  );
  return box;
}

function timelineItem(job: Job, milestone: Milestone, index: number) {
  const item = node("li", "timeline-item");
  item.dataset.status = milestone.status;

  const marker = node("span", "timeline-node");
  marker.setAttribute("aria-hidden", "true");
  if (milestone.status === "paid") marker.append(iconCheck());

  const highlightClass =
    milestone.status === "submitted" && role === "client" && job.releaseMode === "milestone" ? " is-review" :
    milestone.status === "approved" && role === "freelancer" ? " is-ready" : "";

  const card = node("article", `card milestone${highlightClass}`);
  const heading = node("div", "section-header");
  const title = node("div");
  title.append(node("p", "eyebrow", `${job.releaseMode === "monthly" ? "Month" : "Milestone"} ${index + 1}`),
    node("h3", "", milestone.title));
  const labels = node("div", "milestone-labels");
  labels.append(statusPill(milestone.status, milestoneLabels[milestone.status]), node("strong", "milestone-amount", displayAda(milestone.amountAda)));
  heading.append(title, labels);
  card.append(heading);

  if (milestone.unlockAt !== undefined) {
    card.append(node("p", "hint", `Unlock date: ${calendarDate(milestone.unlockAt)} UTC · No client approval needed`));
  }
  const when = milestone.paidAt ?? milestone.approvedAt ?? milestone.submittedAt;
  if (when && Number.isFinite(Date.parse(when))) {
    card.append(node("p", "hint", `${milestoneLabels[milestone.status]} ${calendarDate(when)}`));
  }
  const link = milestone.deliverableUrl && deliverableLink(milestone.deliverableUrl);
  if (link) {
    const review = node("div", "deliverable");
    const anchor = node("a");
    anchor.href = link;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    anchor.setAttribute("aria-label", `Open deliverable for ${milestone.title} in a new tab`);
    anchor.append(node("span", "", "Open deliverable"), iconExternal());
    review.append(anchor);
    if (milestone.deliverableNote) review.append(node("p", "", milestone.deliverableNote));
    card.append(review);
  }
  if (job.status === "in_progress") {
    if (role === "freelancer" && milestone.status === "pending") card.append(submissionForm(job, milestone));
    const issue = jobWalletIssue(job, role);
    if (role === "client" && milestone.status === "submitted" && job.releaseMode === "milestone") {
      card.append(action("Approve milestone", () => changeMilestone(job, milestone, "approve"), "", !issue));
      if (issue) card.append(node("p", "hint", issue));
    }
    if (role === "freelancer" && (milestone.status === "approved" || (milestone.unlockAt !== undefined && milestone.status !== "paid"))) {
      const withdraw = action("Withdraw ADA", () => changeMilestone(job, milestone, "withdraw"), "", !issue);
      if (milestone.unlockAt !== undefined) withdraw.dataset.unlock = String(milestone.unlockAt);
      card.append(withdraw);
      if (issue) card.append(node("p", "hint", issue));
    }
    if (!hasChainTx(job)) {
      const firstPendingId = job.milestones.find((m) => m.status === "pending")?.id;
      if (role === "client" && milestone.status === "approved") {
        card.append(roleHandoff("Approved and ready for payout.", "freelancer", "Switch to Freelancer to withdraw"));
      } else if (role === "client" && milestone.status === "pending" && milestone.id === firstPendingId) {
        card.append(roleHandoff("Waiting for freelancer deliverable.", "freelancer", "Switch to Freelancer to submit"));
      } else if (role === "freelancer" && milestone.status === "submitted" && job.releaseMode === "milestone") {
        card.append(roleHandoff("Waiting for client review.", "client", "Switch to Client to approve"));
      }
    }
  }
  if (milestone.utxoRef && milestone.status !== "paid") {
    const inspect = action("Inspect on-chain output", () => {
      $<HTMLDetailsElement>("technical").open = true;
      field("reference").value = milestone.utxoRef!;
      field("reference").focus();
      if (walletReady()) $<HTMLFormElement>("open").requestSubmit();
    }, "text-button inspect");
    card.append(inspect);
  }
  if (milestone.txHash) card.append(node("p", "mono", `Release transaction: ${milestone.txHash}`));
  item.append(marker, card);
  return item;
}

function stakingPanel(job: Job) {
  const panel = node("aside", "staking");
  panel.append(node("h3", "", "Freelancer staking"),
    node("p", "", "The freelancer controls the stake key. Once delegated, locked ADA contributes to their stake and any rewards go to their wallet."));
  if (!job.fundedOnChain) {
    panel.append(node("p", "hint", hasChainTx(job) ? "Awaiting escrow confirmation." : "Staking and payouts are simulated in this workspace until it is funded on-chain."));
  } else if (job.chain !== chain) {
    panel.append(node("p", "hint", `Live staking data is available on ${job.chain}.`));
  } else if (job.freelancerAddress) {
    const reward = resolveRewardAddress(job.freelancerAddress);
    const status = node("p", "hint", "Looking up live delegation…");
    panel.append(node("p", "mono", reward), status);
    void delegation(deserializeAddress(job.freelancerAddress).stakeCredentialHash, reward)
      .then((message) => { status.textContent = message; });
  }
  return panel;
}

function renderWorkspace() {
  const job = selectedJob();
  if (!job) return;
  const header = node("section", "card project-header");
  const labels = node("div", "job-labels");
  labels.append(node("span", "eyebrow", job.category), statusPill(job.status, jobLabels[job.status]));
  const title = node("h2", "", job.title);
  title.id = "project-title";
  title.tabIndex = -1;
  const meta = node("div", "project-meta");
  meta.append(
    node("span", "byline", `Client: ${job.clientName}`),
    node("span", "byline", `Freelancer: ${job.freelancerName ?? "Not assigned"}`),
    node("span", "pill", job.releaseMode === "monthly" ? "Monthly vesting" : "Client-approved milestones"),
  );
  header.append(labels, title, meta, node("p", "project-description", job.description));

  const actionArea = node("div", "workspace-actions");
  if (job.status === "open" && role === "freelancer") {
    actionArea.append(action("Take job", () => takeJob(job)));
  } else if (job.status === "open" && role === "client" && !hasChainTx(job)) {
    actionArea.append(roleHandoff("Open for a freelancer to claim.", "freelancer", "Switch to Freelancer to take job"));
  }
  const replaceDemoWallet = config.devnet && demos?.freelancerAddress === walletAddress &&
    !!job.freelancerAddress && job.freelancerAddress !== walletAddress;
  if (job.status === "in_progress" && role === "freelancer" && walletAddress &&
      (!job.freelancerAddress || replaceDemoWallet) && !hasChainTx(job)) {
    actionArea.append(action(replaceDemoWallet ? "Update freelancer wallet" : "Attach freelancer wallet", () => void run("Attaching wallet…", () => {
      const saved = updateJob({ ...job, freelancerAddress: walletAddress });
      render();
      $("project-title").focus();
      reportSaved("Freelancer wallet attached. The client can now fund escrow.", saved);
    }), "quiet"));
  }
  if (role === "client" && wallet && !job.fundedOnChain) {
    const issue = job.fundingTxHash
      ? job.chain !== chain ? `This job belongs to ${job.chain}.` : !walletReady() ? "Connect to the configured testnet to check funding." : undefined
      : fundingIssue(job);
    actionArea.append(action(job.fundingTxHash ? "Check funding transaction" : "Fund escrow on-chain", () => fundJob(job), "", !issue));
    if (issue) actionArea.append(node("p", "hint", issue));
  }
  if (actionArea.children.length) header.append(actionArea);

  const escrow = node("section", "card escrow");
  const escrowHeading = node("div", "section-header");
  const badge = job.fundedOnChain ? `On-chain · ${job.chain}` : job.fundingTxHash ? "Funding pending" : "Demo · Simulated";
  escrowHeading.append(node("h3", "", "Escrow & staking"), node("span", "pill escrow-mode", badge));
  const values = jobSummary(job);
  const list = node("dl", "metrics");
  metrics(list, [["Total", values.totalAda], ["In escrow", values.inEscrowAda], ["Approved", values.approvedAda], ["Paid", values.paidAda]]);
  escrow.append(escrowHeading, list, progress(job), stakingPanel(job));
  if (job.fundingTxHash) escrow.append(node("p", "mono", `Funding transaction: ${job.fundingTxHash}`));

  const summaryColumn = node("div", "workspace-summary");
  summaryColumn.append(header, escrow);

  const timeline = node("section", "project-timeline");
  const timelineHead = node("div", "timeline-head");
  timelineHead.append(node("p", "eyebrow", "Work & payments"), node("h3", "timeline-title", "Milestone timeline"));
  if (job.status === "open") timelineHead.append(node("p", "hint", "This job is open. The freelancer can submit work after taking it."));
  timeline.append(timelineHead);
  const entries = node("ol", "timeline");
  entries.append(...job.milestones.map((milestone, index) => timelineItem(job, milestone, index)));
  timeline.append(entries);
  $("project").replaceChildren(summaryColumn, timeline);
}

function render() {
  renderHeroStats();
  for (const section of ["board", "posting", "workspace"] as const) $(section).hidden = section !== view;
  if (view === "board") renderBoard();
  if (view === "workspace") renderWorkspace();
  controls();
}

function disconnected() {
  text("wallet-status", "Not connected");
  text("wallet-info", config.devnet
    ? config.faucet ? "Start two disposable test wallets using the local faucet. Reloading loses these wallets." : "Start the local devnet with its standard just recipe to enable the faucet."
    : "Use a funded Cardano preprod wallet with Plutus collateral. A wallet is not required for the interactive demo.");
}

button("setup").onclick = () => void run("Preparing local devnet wallets…", async () => { await setup(); render(); });
for (const candidate of ["client", "freelancer"] as const) {
  button(candidate).onclick = () => switchRole(candidate);
}
button("connect").onclick = () => void run("Requesting wallet access…", async () => {
  const id = field("wallets").value;
  if (!id) throw new Error("Select a CIP-30 wallet. If none is listed, install a preprod wallet and reload.");
  const next = await BrowserWallet.enable(id);
  if (await walletRead("getNetworkId", () => next.getNetworkId()) !== 0) throw new Error("Switch your wallet to Cardano preprod first.");
  await selectWallet(next, id);
  render();
  notice(walletReady() ? "Wallet connected. Check that it is set to preprod, not preview."
    : "Wallet connected. Configure Settings and build the grant blueprint to transact.", !walletReady());
});
button("disconnect").onclick = () => void run("Disconnecting wallet…", () => {
  wallet = undefined;
  walletAddress = "";
  clearTranche();
  disconnected();
  render();
  notice("Wallet disconnected. You can still use the interactive demo.");
});
button("reset").onclick = () => void run("Resetting demo…", () => {
  const retained = jobs.filter(hasChainTx);
  const saved = storeJobs([...retained, ...resetDemoJobs().filter((job) => !retained.some((item) => item.id === job.id))]);
  filter = "all";
  navigate("board");
  reportSaved("Demo jobs reset. On-chain jobs were kept.", saved);
});
document.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((item) => {
  item.onclick = () => { filter = item.dataset.filter as typeof filter; render(); };
});
button("post").onclick = () => navigate("posting");
button("back").onclick = button("cancel-post").onclick = () => navigate("board");
button("brand-home").onclick = () => { if (view !== "board") navigate("board"); };
button("add-milestone").onclick = () => milestoneField(true);
$<HTMLFormElement>("create").oninput = quote;
$<HTMLFormElement>("create").onsubmit = (event) => {
  event.preventDefault();
  void run("Posting job…", () => {
    if (role !== "client") throw new Error("Switch to the Client role to post a job.");
    const milestones = Array.from($("milestone-fields").children, (row) => ({
      title: row.querySelector<HTMLInputElement>(".milestone-title")!.value,
      amountAda: row.querySelector<HTMLInputElement>(".amount")!.valueAsNumber,
    }));
    const beneficiary = field("beneficiary").value.trim();
    if (beneficiary) {
      try {
        const parsed = deserializeAddress(beneficiary);
        if (!beneficiary.startsWith("addr_test1") || !parsed.pubKeyHash || !parsed.stakeCredentialHash) throw new Error();
      } catch {
        throw new Error("Enter a testnet freelancer base address with payment and stake keys, or leave it blank.");
      }
    }
    const job = createJob({
      id: crypto.randomUUID(), title: field("job-title").value, description: field("description").value,
      category: field("category").value, clientName: "You (Client)", clientAddress: walletAddress || undefined,
      freelancerAddress: beneficiary || undefined, releaseMode: field("mode").value as ReleaseMode,
      firstUnlockDate: field("first-date").value, createdAt: now(), milestones,
    });
    const saved = storeJobs([job, ...jobs]);
    $<HTMLFormElement>("create").reset();
    $("milestone-fields").replaceChildren();
    milestoneField();
    filter = "all";
    navigate("workspace", job.id);
    reportSaved("Job posted. Switch to Freelancer to take it.", saved);
  });
};

text("network", config.devnet ? "Local devnet" : "Cardano preprod");
disconnected();
if (!config.devnet) {
  for (const installed of BrowserWallet.getInstalledWallets()) {
    const option = document.createElement("option");
    option.value = installed.id;
    option.textContent = installed.name;
    $("wallets").append(option);
  }
}
milestoneField();
render();
window.addEventListener("storage", (event) => {
  if ((event.key === jobsKey || event.key === null) && event.storageArea === window.localStorage) {
    syncJobs(loadJobs());
  }
});
setInterval(controls, 10_000);
