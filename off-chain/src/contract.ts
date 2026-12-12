import {
  applyParamsToScript, deserializeAddress, deserializeDatum, guard,
  mConStr0, mConStr1, mConStr2, networkConfig, output, pubKeyAddress,
  referenceInput, resolveRewardAddress, resolveScriptHash, serializeAddressObj,
  serializePlutusScript, spend, TxBuilder, validity,
  type BuiltTx, type IFetcher, type ISubmitter, type NetworkInput,
  type TxWallet, type UTxO,
} from "@meshsdk/core";

import { bundledBlueprint } from "./blueprint.generated.js";

export type SeedUtxo = { txHash: string; outputIndex: number };
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};
export type SettingsRef = { policyId: string; tokenName: string; address: string };
export type GrantProvider = IFetcher & ISubmitter;
export type Schedule = { state: "pending" } | { state: "approved" } | { state: "timed"; unlockAt: number };
export type Tranche = { client: string; freelancer: string; stakeKey: string; schedule: Schedule };

const keyHash = /^[0-9a-f]{56}$/;
const minimumTranche = 3_000_000n;

export const hasBundledBlueprint = () => bundledBlueprint !== null;

export async function findSettingsUtxo(fetcher: IFetcher, settings: SettingsRef) {
  const utxos = await fetcher.fetchAddressUTxOs(settings.address, settings.policyId + settings.tokenName);
  return utxos.find((utxo) => utxo.output.plutusData !== undefined);
}

export function grantScript(settings: SettingsRef) {
  const script = bundledBlueprint?.validators.find(({ title }) => title.endsWith(".grant.spend"));
  if (!script) throw new Error("Grant validator unavailable. Build the on-chain blueprint first.");
  return {
    code: applyParamsToScript(script.compiledCode, [settings.policyId, settings.tokenName]),
    version: "V3" as const,
  };
}

export function protocolFee(principal: bigint) {
  const onePercent = (principal + 99n) / 100n;
  return onePercent < 1_000_000n ? 1_000_000n : onePercent;
}

export function monthlyUnlocks(first: string, months: number): number[] {
  const date = new Date(`${first}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(first) || !Number.isFinite(+date) ||
      date.toISOString().slice(0, 10) !== first || !Number.isInteger(months) || months < 1 || months > 12) {
    throw new Error("Enter a valid first unlock date and a term of 1–12 months.");
  }
  return Array.from({ length: months }, (_, i) => {
    const month = new Date(date);
    month.setUTCDate(1);
    month.setUTCMonth(month.getUTCMonth() + i + 1, 0);
    month.setUTCDate(Math.min(date.getUTCDate(), month.getUTCDate()));
    return +month;
  });
}

function datum(tranche: Tranche) {
  const schedule = tranche.schedule;
  return mConStr0([
    tranche.client, tranche.freelancer, tranche.stakeKey,
    schedule.state === "pending" ? mConStr0([]) :
      schedule.state === "approved" ? mConStr1([]) :
      mConStr2([schedule.unlockAt]),
  ]);
}

export function readTranche(utxo: UTxO): Tranche {
  type Field = { constructor: number; fields?: Field[]; bytes?: string; int?: number };
  const data = deserializeDatum<Field>(utxo.output.plutusData ?? "");
  const [client, freelancer, stakeKey, schedule] = data.fields ?? [];
  const ms = Number(schedule?.fields?.[0]?.int);
  const state: Schedule | null =
    Number(schedule?.constructor) === 0 && schedule?.fields?.length === 0 ? { state: "pending" } :
    Number(schedule?.constructor) === 1 && schedule?.fields?.length === 0 ? { state: "approved" } :
    Number(schedule?.constructor) === 2 && schedule?.fields?.length === 1 && Number.isSafeInteger(ms) && ms > 0
      ? { state: "timed", unlockAt: ms } : null;
  if (Number(data.constructor) !== 0 || data.fields?.length !== 4 || !state ||
      ![client?.bytes, freelancer?.bytes, stakeKey?.bytes].every((key) => key && keyHash.test(key))) {
    throw new Error("Invalid grant datum.");
  }
  return { client: client.bytes!, freelancer: freelancer.bytes!, stakeKey: stakeKey.bytes!, schedule: state };
}

export function trancheAmount(utxo: UTxO): bigint {
  const [ada] = utxo.output.amount;
  if (utxo.output.amount.length !== 1 || ada?.unit !== "lovelace" || BigInt(ada.quantity) <= 0n) {
    throw new Error("Grant tranches must contain only ADA.");
  }
  return BigInt(ada.quantity);
}

type Input = { provider: GrantProvider; wallet: TxWallet; network: NetworkInput; settings: SettingsRef };

export class GrantContract {
  private readonly builder: TxBuilder;
  private readonly script: ReturnType<typeof grantScript>;
  private readonly networkId: number;

  constructor(private readonly input: Input) {
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.script = grantScript(input.settings);
    this.networkId = networkConfig(input.network).networkId;
  }

  get paymentScriptHash() {
    return resolveScriptHash(this.script.code, this.script.version);
  }

  address(stakeKey: string): string {
    return serializePlutusScript(this.script, stakeKey, this.networkId).address;
  }

  payoutAddress(tranche: Tranche) {
    return serializeAddressObj(pubKeyAddress(tranche.freelancer, tranche.stakeKey), this.networkId);
  }

  async create(freelancerAddress: string, amounts: bigint[], feeAddress: string, unlocks?: number[]): Promise<BuiltTx> {
    const { changeAddress } = await this.builder.readPayer(this.input.wallet);
    const client = deserializeAddress(changeAddress).pubKeyHash;
    const { pubKeyHash: freelancer, stakeCredentialHash: stakeKey } = deserializeAddress(freelancerAddress);
    const tranche: Tranche = { client, freelancer, stakeKey, schedule: { state: "pending" } };
    if (!keyHash.test(client) || !keyHash.test(freelancer) || !keyHash.test(stakeKey) ||
        this.payoutAddress(tranche) !== freelancerAddress) {
      throw new Error("Enter the freelancer's base address with payment and stake keys on this network.");
    }
    if (amounts.length < 1 || amounts.length > 12 || amounts.some((amount) => amount < minimumTranche)) {
      throw new Error("Enter 1–12 tranches, with at least 3 ADA per tranche.");
    }
    if (unlocks && (unlocks.length !== amounts.length ||
        unlocks.some((time, i) => !Number.isSafeInteger(time) || time <= Date.now() || (i > 0 && time <= unlocks[i - 1])))) {
      throw new Error("Unlock dates must be future dates in ascending order.");
    }
    const activeSettings = await findSettingsUtxo(this.input.provider, this.input.settings);
    if (!activeSettings) throw new Error("Deploy Settings before funding a grant.");
    const parts = amounts.map((lovelace, i) => output({
      address: this.address(stakeKey),
      value: { lovelace },
      datum: { type: "inline", data: datum(unlocks
        ? { ...tranche, schedule: { state: "timed", unlockAt: unlocks[i] } } : tranche) },
      label: `tranche${i}`,
    }));
    return this.builder.build([...parts, output({
      address: feeAddress,
      value: { lovelace: protocolFee(amounts.reduce((sum, amount) => sum + amount, 0n)) },
      label: "openingFee",
    })], { payer: this.input.wallet });
  }

  async load(ref: SeedUtxo): Promise<UTxO> {
    const found = (await this.input.provider.fetchUTxOs(ref.txHash))
      .find((utxo) => utxo.input.outputIndex === ref.outputIndex);
    if (!found || !found.output.plutusData) throw new Error("Grant output not found.");
    const tranche = readTranche(found);
    if (found.output.address !== this.address(tranche.stakeKey)) {
      throw new Error("This output does not belong to the configured grant validator.");
    }
    trancheAmount(found);
    const current = await this.input.provider.fetchAddressUTxOs(found.output.address);
    if (!current.some((utxo) => utxo.input.txHash === ref.txHash && utxo.input.outputIndex === ref.outputIndex)) {
      throw new Error("This grant output has already been spent.");
    }
    return found;
  }

  async delegation(stakeKey: string) {
    const rewardAddress = resolveRewardAddress(this.address(stakeKey));
    return { rewardAddress, account: await this.input.provider.fetchAccountInfo(rewardAddress) };
  }

  async act(utxo: UTxO, action: "approve" | "withdraw"): Promise<BuiltTx> {
    const tranche = readTranche(utxo);
    const amount = trancheAmount(utxo);
    if (utxo.output.address !== this.address(tranche.stakeKey)) throw new Error("Invalid grant address.");
    const { changeAddress } = await this.builder.readPayer(this.input.wallet);
    const ownKey = deserializeAddress(changeAddress).pubKeyHash;
    const approve = action === "approve";
    const signer = approve ? tranche.client : tranche.freelancer;
    if (ownKey !== signer) throw new Error(approve ? "Connect the client wallet." : "Connect the freelancer wallet.");
    if (approve && tranche.schedule.state !== "pending") throw new Error("Only pending milestones can be approved.");
    if (!approve && tranche.schedule.state === "pending") throw new Error("Client approval is required.");
    const unlock = tranche.schedule.state === "timed" ? tranche.schedule.unlockAt : undefined;
    if (unlock !== undefined) {
      const block = await this.input.provider.get("blocks/latest");
      if (Number(block.time) * 1000 < unlock) throw new Error("This tranche has not vested yet.");
    }
    const settings = await findSettingsUtxo(this.input.provider, this.input.settings);
    if (!settings) throw new Error("Settings output not found.");
    const recipient = approve
      ? output({ address: utxo.output.address, value: { lovelace: amount }, label: "approved",
          datum: { type: "inline", data: datum({ ...tranche, schedule: { state: "approved" } }) } })
      : output({ address: this.payoutAddress(tranche), value: { lovelace: amount }, label: "payout" });
    return this.builder.build([
      spend.plutus({ utxo, script: this.script, redeemer: { data: approve ? mConStr0([]) : mConStr1([]) } }),
      referenceInput({ utxo: settings }),
      guard.pubKey({ keyHash: signer }),
      recipient,
      ...(unlock === undefined ? [] : [validity({ from: unlock })]),
    ], { payer: this.input.wallet });
  }
}
