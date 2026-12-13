import {
  BrowserWallet, certificate, customNetwork, deserializeAddress,
  MeshWallet, resolveRewardAddress, TxBuilder, YaciProvider,
  type BuiltTx, type NetworkInput, type TxWallet, type UTxO,
} from "@meshsdk/core";
import { GrantContract, monthlyUnlocks, protocolFee, readTranche, trancheAmount } from "../src/contract.js";
import { launchSettings, settingsRefFor, type SettingsDeployment } from "../src/settings.js";
import { sequentialWallet, walletRead } from "./browser-wallet.js";
import { devnetPool, devnetRewardAccount } from "./devnet-stake.js";
import { preprodProvider } from "./preprod-provider.js";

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
let network: NetworkInput = "preprod";
let deployment = config.deployment;
let feeAddress = config.feeAddress;
let wallet: TxWallet | undefined;
let demos: { client: MeshWallet; freelancer: MeshWallet } | undefined;
let walletAddress = "";
let current: UTxO | undefined;
let busy = false;
const created: { reference: string; label: string; spent?: boolean }[] = [];

function contract() {
  if (!wallet || !deployment) throw new Error("Connect a wallet and configure Settings first.");
  return new GrantContract({ provider, network, wallet, settings: settingsRefFor(deployment, 0) });
}

function notice(message: string, error = false) {
  text("notice", message);
  $("notice").classList.toggle("error", error);
}

function controls() {
  const ready = Boolean(wallet && deployment);
  const tranche = current && readTranche(current);
  const ownKey = walletAddress ? deserializeAddress(walletAddress).pubKeyHash : "";
  button("setup").hidden = !config.devnet || !!demos;
  button("setup").disabled = busy || !config.faucet;
  button("connect").hidden = $("wallets").hidden = config.devnet;
  button("connect").disabled = busy;
  for (const role of ["client", "freelancer"]) {
    button(role).hidden = !demos;
    button(role).disabled = busy;
  }
  button("deposit").disabled = busy || !ready || !feeAddress;
  button("lookup").disabled = busy || !ready;
  button("approve").disabled = busy || tranche?.schedule.state !== "pending" || tranche.client !== ownKey;
  button("withdraw").disabled = busy || !tranche || tranche.schedule.state === "pending" ||
    tranche.freelancer !== ownKey || (tranche.schedule.state === "timed" && tranche.schedule.unlockAt > Date.now());
  button("delegate").hidden = !config.pools || !tranche || tranche.freelancer !== ownKey;
  button("delegate").disabled = busy;
  document.querySelectorAll<HTMLButtonElement>(".entry button").forEach((item) => { item.disabled = busy; });
}

async function run(message: string, action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  controls();
  notice(message);
  try { await action(); }
  catch (error) { notice(error instanceof Error ? error.message : "Chain request failed; try again.", true); }
  finally { busy = false; controls(); }
}

async function confirm(built: BuiltTx, at?: string): Promise<UTxO[]> {
  notice("Waiting for wallet signature…");
  await built.sign();
  await built.submit();
  notice(`Waiting for confirmation · ${built.txHash}`);
  for (let i = 0; i < 90; i++) {
    try {
      const outputs = await provider.fetchUTxOs(built.txHash);
      if (outputs.length && (!at || (await provider.fetchAddressUTxOs(at)).some((u) => u.input.txHash === built.txHash))) {
        return outputs;
      }
    } catch { /* not indexed yet */ }
    await wait(2000);
  }
  throw new Error(`Submitted but not yet indexed: ${built.txHash}. Check the chain before retrying.`);
}

async function selectWallet(next: BrowserWallet | MeshWallet, label: string) {
  const address = next instanceof BrowserWallet
    ? await walletRead("getChangeAddress", () => next.getChangeAddress())
    : await next.getChangeAddress();
  wallet = next instanceof BrowserWallet ? sequentialWallet(next) : next;
  walletAddress = address;
  text("wallet-info", `${label} · ${walletAddress}`);
}

async function setup() {
  if (!(provider instanceof YaciProvider)) return;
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
  demos = { client, freelancer };
  field("beneficiary").value = recipientAddress;
  await selectWallet(client, "Demo client");
  notice("Devnet ready. Fund a grant, approve a milestone as client, then switch to the freelancer to withdraw.");
}

function amounts() {
  return field("amounts").value.split(",").map((entry) => {
    const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(entry.trim());
    if (!match) throw new Error("Enter comma-separated ADA amounts with up to six decimal places.");
    return BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
  });
}

function quote() {
  try {
    const principal = amounts().reduce((sum, amount) => sum + amount, 0n);
    text("quote", `${ada(principal)} ADA principal + ${ada(protocolFee(principal))} ADA opening fee + network fee.`);
  } catch { text("quote", "Use comma-separated amounts, e.g. 30, 45, 25."); }
  $("date-label").hidden = field("mode").value !== "monthly";
  field("first-date").required = !$("date-label").hidden;
}

async function show(utxo: UTxO) {
  current = utxo;
  const tranche = readTranche(utxo);
  const schedule = tranche.schedule;
  $("tranche").hidden = false;
  field("reference").value = ref(utxo);
  text("tranche-state", `${ada(trancheAmount(utxo))} ADA · ${schedule.state === "pending" ? "Awaiting approval" :
    schedule.state === "approved" ? "Approved" : `Unlocks ${new Date(schedule.unlockAt).toISOString().slice(0, 10)} UTC`}`);
  text("reward-address", resolveRewardAddress(utxo.output.address));
  text("delegation", "Looking up delegation…");
  try {
    const account = config.pools ? await devnetRewardAccount(tranche.stakeKey)
      : (await contract().delegation(tranche.stakeKey)).account;
    text("delegation", account?.poolId
      ? `Delegated to ${account.poolId} · ${ada(BigInt(account.rewards ?? "0"))} ADA withdrawable rewards`
      : "No pool delegation reported. The freelancer can delegate and claim rewards using their wallet.");
  } catch {
    text("delegation", "Stake account not indexed or not registered. The freelancer controls this stake key.");
  }
}

function renderCreated() {
  $("created").replaceChildren(...created.map((entry) => {
    const item = document.createElement("div");
    item.className = "entry";
    const details = document.createElement("div");
    const label = document.createElement("strong");
    label.textContent = entry.label;
    const reference = document.createElement("div");
    reference.className = "mono";
    reference.textContent = entry.reference;
    details.append(label, reference);
    const open = document.createElement("button");
    open.type = "button";
    open.className = "quiet";
    open.textContent = "Open";
    open.onclick = () => {
      field("reference").value = entry.reference;
      $<HTMLFormElement>("open").requestSubmit();
    };
    item.append(details);
    if (!entry.spent) item.append(open);
    return item;
  }));
}

button("setup").onclick = () => void run("Starting two funded test wallets and launching Settings…", setup);
for (const role of ["client", "freelancer"] as const) {
  button(role).onclick = () => void run("Switching demo wallet…", async () => {
    if (demos) await selectWallet(demos[role], `Demo ${role}`);
    if (current) await show(current);
    notice(`Using demo ${role} wallet.`);
  });
}
button("connect").onclick = () => void run("Requesting wallet access…", async () => {
  const id = field("wallets").value;
  if (!id) throw new Error("Install a CIP-30 wallet with a funded preprod account and reload.");
  const next = await BrowserWallet.enable(id);
  if (await walletRead("getNetworkId", () => next.getNetworkId()) !== 0) throw new Error("Switch your wallet to Cardano preprod first.");
  await selectWallet(next, id);
  notice(deployment ? "Wallet connected. Make sure it is configured for preprod, not preview." : "Wallet connected; deploy and configure preprod Settings to transact.");
});
$<HTMLFormElement>("create").onsubmit = (event) => {
  event.preventDefault();
  void run("Building the upfront deposit…", async () => {
    const parts = amounts();
    const dates = field("mode").value === "monthly" ? monthlyUnlocks(field("first-date").value, parts.length) : undefined;
    const address = field("beneficiary").value.trim();
    const grant = contract();
    const script = grant.address(deserializeAddress(address).stakeCredentialHash);
    const built = await grant.create(address, parts, feeAddress, dates);
    const locked = (await confirm(built, script)).filter((utxo) => utxo.output.address === script);
    locked.forEach((utxo, i) => created.unshift({
      reference: ref(utxo), label: `${dates ? "Month" : "Milestone"} ${i + 1} · ${ada(trancheAmount(utxo))} ADA`,
    }));
    renderCreated();
    if (locked.length) await show(locked[0]);
    notice(`Grant funded · ${locked.length} tranches locked · ${built.txHash}`);
  });
};
$<HTMLFormElement>("open").onsubmit = (event) => {
  event.preventDefault();
  void run("Looking up the on-chain output…", async () => {
    const match = /^([0-9a-f]{64})#(\d+)$/i.exec(field("reference").value.trim());
    if (!match || !Number.isSafeInteger(Number(match[2]))) throw new Error("Use a transaction hash followed by # and its output index.");
    current = undefined;
    $("tranche").hidden = true;
    await show(await contract().load({ txHash: match[1].toLowerCase(), outputIndex: Number(match[2]) }));
    notice("Tranche loaded from chain.");
  });
};
for (const action of ["approve", "withdraw"] as const) {
  button(action).onclick = () => void run("Building the release transaction…", async () => {
    if (!current) return;
    const prior = current;
    const grant = contract();
    const built = await grant.act(prior, action);
    const nextAddress = action === "approve" ? prior.output.address : grant.payoutAddress(readTranche(prior));
    const outputs = await confirm(built, nextAddress);
    const next = outputs.find((utxo) => utxo.output.address === prior.output.address && utxo.output.plutusData);
    const entry = created.find((item) => item.reference === ref(prior));
    if (action === "approve" && next) {
      if (entry) { entry.reference = ref(next); entry.label += " · Approved"; }
      await show(next);
      notice(`Milestone approved · share the new output reference with the freelancer.`);
    } else {
      if (entry) { entry.spent = true; entry.label += " · Withdrawn"; }
      current = undefined;
      $("tranche").hidden = true;
      notice(`${ada(trancheAmount(prior))} ADA withdrawn by the freelancer · ${built.txHash}`);
    }
    renderCreated();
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
  notice(`Freelancer delegation confirmed · ${built.txHash}`);
});

text("network", config.devnet ? "LOCAL DEVNET" : "CARDANO PREPROD");
text("wallet-info", config.devnet ? "Create throwaway test wallets using the local faucet." : "Use a funded preprod wallet with Plutus collateral.");
if (!config.devnet) {
  for (const installed of BrowserWallet.getInstalledWallets()) {
    const option = document.createElement("option");
    option.value = installed.id;
    option.textContent = installed.name;
    $("wallets").append(option);
  }
  if (!deployment || !feeAddress) notice("Configure the preprod Settings deployment and fee address before funding.", true);
} else if (!config.faucet) notice("Local faucet not configured. Start the devnet with its standard just recipe.", true);
field("amounts").oninput = field("mode").onchange = quote;
quote();
controls();
setInterval(controls, 10_000);
