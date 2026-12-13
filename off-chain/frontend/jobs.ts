import { monthlyUnlocks, protocolFee } from "../src/contract.js";

export type Role = "client" | "freelancer";
export type ReleaseMode = "milestone" | "monthly";
export type JobStatus = "open" | "in_progress" | "completed";
export type MilestoneStatus = "pending" | "submitted" | "approved" | "paid";

export interface Milestone {
  id: string;
  title: string;
  amountAda: number;
  status: MilestoneStatus;
  deliverableUrl?: string;
  deliverableNote?: string;
  submittedAt?: string;
  approvedAt?: string;
  paidAt?: string;
  utxoRef?: string;
  txHash?: string;
  unlockAt?: number;
}

export interface Job {
  id: string;
  title: string;
  description: string;
  category: string;
  clientName: string;
  clientAddress?: string;
  freelancerName?: string;
  freelancerAddress?: string;
  releaseMode: ReleaseMode;
  firstUnlockDate?: string;
  status: JobStatus;
  fundedOnChain: boolean;
  fundingTxHash?: string;
  chain?: "preprod" | "devnet";
  createdAt: string;
  milestones: Milestone[];
}

type Draft = Pick<Job, "id" | "title" | "description" | "category" | "clientName" | "clientAddress" |
  "freelancerAddress" | "releaseMode" | "firstUnlockDate" | "createdAt"> & {
  milestones: Pick<Milestone, "title" | "amountAda">[];
};

export const jobsKey = "grantflow.jobs.v1";
type StorageSlot = Pick<Storage, "getItem" | "setItem">;

export function lovelace(amount: number): bigint {
  if (!Number.isFinite(amount) || amount < 0 ||
      !/^\d+(?:\.\d{1,6})?$/.test(String(amount)) ||
      !Number.isSafeInteger(Math.round(amount * 1_000_000))) {
    throw new Error("Use ADA amounts with up to six decimal places.");
  }
  return BigInt(Math.round(amount * 1_000_000));
}

export function escrowQuote(amounts: number[]) {
  const principal = amounts.reduce((sum, value) => sum + lovelace(value), 0n);
  const fee = principal > 0n ? protocolFee(principal) : 0n;
  return {
    totalAda: Number(principal) / 1_000_000,
    openingFeeAda: Number(fee) / 1_000_000,
    totalWithFeeAda: Number(principal + fee) / 1_000_000,
  };
}

function required(value: string, label: string) {
  if (!value.trim()) throw new Error(`${label} is required.`);
  return value.trim();
}

export function createJob(draft: Draft): Job {
  if (!draft.milestones.length || draft.milestones.length > 12) {
    throw new Error("Add 1–12 milestones.");
  }
  const firstUnlockDate = draft.releaseMode === "monthly" ? draft.firstUnlockDate : undefined;
  const unlocks = draft.releaseMode === "monthly"
    ? monthlyUnlocks(firstUnlockDate ?? "", draft.milestones.length) : undefined;
  if (unlocks && unlocks[0] <= Date.parse(draft.createdAt)) throw new Error("Choose a future first unlock date.");
  return {
    ...draft,
    title: required(draft.title, "Job title"),
    description: required(draft.description, "Job description"),
    category: required(draft.category, "Category"),
    clientName: required(draft.clientName, "Client name"),
    firstUnlockDate,
    status: "open",
    fundedOnChain: false,
    milestones: draft.milestones.map(({ title, amountAda }, i) => {
      if (lovelace(amountAda) < 3_000_000n) throw new Error("Each milestone must be at least 3 ADA.");
      return {
        id: `${draft.id}-${i + 1}`,
        title: required(title, "Milestone title"),
        amountAda,
        status: "pending",
        unlockAt: unlocks?.[i],
      };
    }),
  };
}

export function claimJob(job: Job, name: string, address?: string): Job {
  if (job.status !== "open") throw new Error("This job is no longer open.");
  if (job.freelancerAddress && address && job.freelancerAddress !== address) {
    throw new Error("This job is reserved for a different freelancer address.");
  }
  return { ...job, status: "in_progress", freelancerName: required(name, "Freelancer name"),
    freelancerAddress: job.freelancerAddress ?? address };
}

function updateMilestone(job: Job, id: string, update: (milestone: Milestone) => Milestone): Job {
  if (job.status !== "in_progress") throw new Error("This job is not in progress.");
  if (!job.milestones.some((milestone) => milestone.id === id)) throw new Error("Milestone not found.");
  const milestones = job.milestones.map((milestone) => milestone.id === id ? update(milestone) : milestone);
  return { ...job, milestones, status: milestones.every((m) => m.status === "paid") ? "completed" : job.status };
}

export function deliverableLink(value: string): string | undefined {
  try {
    const url = new URL(value.trim());
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

export function submitMilestone(job: Job, id: string, url: string, note: string, at: string): Job {
  return updateMilestone(job, id, (milestone) => {
    if (milestone.status !== "pending") throw new Error("Only pending milestones can be submitted.");
    const link = deliverableLink(url);
    if (!link) throw new Error("Enter a deliverable link starting with https:// or http://.");
    return { ...milestone, status: "submitted", deliverableUrl: link, deliverableNote: note.trim(), submittedAt: at };
  });
}

type MilestoneTx = { utxoRef?: string; txHash: string };

export function approveMilestone(job: Job, id: string, at: string, tx?: MilestoneTx): Job {
  if (job.releaseMode !== "milestone") throw new Error("Monthly payouts unlock by date, not by approval.");
  return updateMilestone(job, id, (milestone) => {
    if (milestone.status !== "submitted") throw new Error("Submit a deliverable before approving it.");
    if (job.fundedOnChain && !tx?.utxoRef) throw new Error("An approved on-chain output is required.");
    return { ...milestone, ...tx, status: "approved", approvedAt: at };
  });
}

export function canWithdraw(job: Job, milestone: Milestone, now: number): boolean {
  if (job.status !== "in_progress" || milestone.status === "paid") return false;
  return job.releaseMode === "milestone" ? milestone.status === "approved"
    : milestone.unlockAt !== undefined && now >= milestone.unlockAt;
}

export function markMilestonePaid(job: Job, id: string, at: string, tx?: MilestoneTx): Job {
  return updateMilestone(job, id, (milestone) => {
    if (!canWithdraw(job, milestone, Date.parse(at))) throw new Error("This milestone is not ready to withdraw.");
    if (job.fundedOnChain && !tx) throw new Error("A confirmed on-chain payment is required.");
    return { ...milestone, ...tx, status: "paid", paidAt: at };
  });
}

export function jobSummary(job: Job) {
  const { totalAda, openingFeeAda } = escrowQuote(job.milestones.map((m) => m.amountAda));
  let inEscrow = 0n;
  let approved = 0n;
  let paid = 0n;
  for (const milestone of job.milestones) {
    const amount = lovelace(milestone.amountAda);
    if (milestone.status === "paid") paid += amount;
    else if (job.fundedOnChain || job.status !== "open") inEscrow += amount;
    if (milestone.status === "approved") approved += amount;
  }
  return {
    totalAda, openingFeeAda,
    inEscrowAda: Number(inEscrow) / 1_000_000,
    approvedAda: Number(approved) / 1_000_000,
    paidAda: Number(paid) / 1_000_000,
    progressPct: job.milestones.length
      ? Math.round(job.milestones.filter((m) => m.status === "paid").length / job.milestones.length * 100) : 0,
  };
}

function demoJobs(): Job[] {
  const createdAt = "2025-01-01T12:00:00Z";
  const seed = (id: string, title: string, category: string, description: string, clientName: string,
    milestones: [string, number][], firstUnlockDate?: string) => createJob({
    id, title, category, description, clientName, createdAt, firstUnlockDate,
    releaseMode: firstUnlockDate ? "monthly" : "milestone",
    milestones: milestones.map(([title, amountAda]) => ({ title, amountAda })),
  });
  const onboarding = seed("wallet-onboarding", "Design a Cardano wallet onboarding flow", "Design",
    "Help first-time users connect a wallet, understand test networks, and recover from common connection errors.",
    "Cedar Wallet", [["Map the onboarding journey", 120], ["Deliver an interactive prototype", 260], ["Hand off accessible components", 140]]);
  let dashboard = claimJob(seed("governance-dashboard", "Build a governance activity dashboard", "Development",
    "Make it easier for delegators to follow proposal activity and understand how DReps vote.",
    "OpenGov Studio", [["Prototype the proposal feed", 180], ["Build DRep vote detail pages", 320], ["Write deployment and handoff notes", 100]]),
  "Sam Rivera");
  const [first, second] = dashboard.milestones;
  dashboard = submitMilestone(dashboard, first.id, "https://gov.tools/", "Proposal feed reference and walkthrough.", "2025-01-08T12:00:00Z");
  dashboard = approveMilestone(dashboard, first.id, "2025-01-09T12:00:00Z");
  dashboard = markMilestonePaid(dashboard, first.id, "2025-01-09T15:00:00Z");
  dashboard = submitMilestone(dashboard, second.id, "https://gov.tools/", "Example governance workspace: review the DRep and vote views.", "2025-01-15T12:00:00Z");
  const docs = claimJob(seed("builder-docs", "Maintain the Cardano builder guides", "Documentation",
    "Publish one practical tutorial each month covering local testnets, escrow, and stake delegation.",
    "Builder Commons", [["Local testnet guide", 150], ["Escrow tutorial", 150], ["Stake delegation walkthrough", 150]], "2025-02-01"), "Nia Patel");
  return [onboarding, dashboard, docs];
}

function isJob(value: unknown): value is Job {
  if (!value || typeof value !== "object") return false;
  const job = value as Job;
  return [job.id, job.title, job.description, job.category, job.clientName, job.createdAt].every((v) => typeof v === "string") &&
    [job.clientAddress, job.freelancerName, job.freelancerAddress, job.firstUnlockDate, job.fundingTxHash]
      .every((v) => v === undefined || typeof v === "string") &&
    (job.chain === undefined || job.chain === "preprod" || job.chain === "devnet") &&
    ["open", "in_progress", "completed"].includes(job.status) && ["milestone", "monthly"].includes(job.releaseMode) &&
    typeof job.fundedOnChain === "boolean" && Array.isArray(job.milestones) && job.milestones.length > 0 &&
    job.milestones.every((m) => m && typeof m.id === "string" && typeof m.title === "string" &&
      typeof m.amountAda === "number" && lovelace(m.amountAda) >= 3_000_000n &&
      (m.unlockAt === undefined || Number.isFinite(m.unlockAt)) &&
      [m.deliverableUrl, m.deliverableNote, m.submittedAt, m.approvedAt, m.paidAt, m.utxoRef, m.txHash]
        .every((v) => v === undefined || typeof v === "string") &&
      ["pending", "submitted", "approved", "paid"].includes(m.status));
}

export function loadJobs(storage?: StorageSlot): Job[] {
  try {
    const saved = (storage ?? localStorage).getItem(jobsKey);
    if (saved !== null) {
      const jobs: unknown = JSON.parse(saved);
      if (Array.isArray(jobs) && jobs.every(isJob)) return jobs;
    }
  } catch { /* unavailable or invalid storage */ }
  return demoJobs();
}

export function saveJobs(jobs: Job[], storage?: StorageSlot): boolean {
  try {
    (storage ?? localStorage).setItem(jobsKey, JSON.stringify(jobs));
    return true;
  } catch { return false; }
}

export function resetDemoJobs(): Job[] {
  return demoJobs();
}
