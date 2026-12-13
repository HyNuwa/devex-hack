import { describe, expect, it } from "vitest";
import {
  approveMilestone, canWithdraw, claimJob, createJob, escrowQuote, jobSummary,
  loadJobs, markMilestonePaid, resetDemoJobs, saveJobs, submitMilestone,
} from "./jobs.js";

const at = "2026-01-02T12:00:00Z";
const draft = {
  id: "test", title: " Interface review ", description: "Review the mobile wallet", category: "Design",
  clientName: "Client", releaseMode: "milestone" as const, createdAt: at,
  milestones: [{ title: "Audit", amountAda: 30.000001 }, { title: "Demo", amountAda: 120 }],
};
const submit = (job: ReturnType<typeof createJob>, id: string) =>
  submitMilestone(job, id, "https://example.com/audit", " Prototype notes ", at);

describe("Grantflow jobs", () => {
  it("posts, claims, submits, approves, withdraws, and completes without changing earlier snapshots", () => {
    const open = createJob(draft);
    expect(open).toMatchObject({ title: "Interface review", status: "open", fundedOnChain: false });
    expect(jobSummary(open)).toEqual({
      totalAda: 150.000001, openingFeeAda: 1.500001, inEscrowAda: 0, approvedAda: 0, paidAda: 0, progressPct: 0,
    });
    const [first, second] = open.milestones;
    const claimed = claimJob(open, "Freelancer", "addr_test");
    expect(claimed).toMatchObject({ status: "in_progress", freelancerName: "Freelancer", freelancerAddress: "addr_test" });
    const submitted = submit(claimed, first.id);
    expect(submitted.milestones[0]).toMatchObject({
      status: "submitted", deliverableUrl: "https://example.com/audit", deliverableNote: "Prototype notes", submittedAt: at,
    });
    const approved = approveMilestone(submitted, first.id, at);
    expect(approved.milestones[0]).toMatchObject({ status: "approved", approvedAt: at });
    expect(jobSummary(approved)).toMatchObject({ inEscrowAda: 150.000001, approvedAda: 30.000001 });
    const paid = markMilestonePaid(approved, first.id, at);
    expect(paid.milestones[0]).toMatchObject({ status: "paid", paidAt: at });
    expect(jobSummary(paid)).toMatchObject({ inEscrowAda: 120, approvedAda: 0, paidAda: 30.000001, progressPct: 50 });
    const completed = markMilestonePaid(approveMilestone(submit(paid, second.id), second.id, at), second.id, at);
    expect(completed.status).toBe("completed");
    expect(jobSummary(completed)).toMatchObject({ inEscrowAda: 0, paidAda: 150.000001, progressPct: 100 });
    expect(open.status).toBe("open");
    expect(claimed.milestones[0].status).toBe("pending");
  });

  it("validates budgets, identities and lifecycle transitions", () => {
    expect(escrowQuote([])).toEqual({ totalAda: 0, openingFeeAda: 0, totalWithFeeAda: 0 });
    expect(escrowQuote([30])).toEqual({ totalAda: 30, openingFeeAda: 1, totalWithFeeAda: 31 });
    expect(() => createJob({ ...draft, milestones: [] })).toThrow("1–12");
    expect(() => createJob({ ...draft, milestones: [{ title: "Small", amountAda: 2 }] })).toThrow("at least 3 ADA");
    expect(() => createJob({ ...draft, milestones: [{ title: "Precise", amountAda: 3.0000001 }] })).toThrow("six decimal places");
    const open = createJob({ ...draft, freelancerAddress: "reserved" });
    const id = open.milestones[0].id;
    expect(() => claimJob(open, "Freelancer", "other")).toThrow("reserved");
    expect(() => submit(open, id)).toThrow("not in progress");
    const job = claimJob(open, "Freelancer", "reserved");
    expect(() => claimJob(job, "Other")).toThrow("no longer open");
    expect(() => submit(job, "missing")).toThrow("not found");
    expect(() => submitMilestone(job, id, "javascript:alert(1)", "", at)).toThrow("deliverable link");
    expect(() => submitMilestone(job, id, "", "", at)).toThrow("deliverable link");
    expect(() => approveMilestone(job, id, at)).toThrow("Submit a deliverable");
    expect(() => markMilestonePaid(job, id, at)).toThrow("not ready");
    const submitted = submit(job, id);
    expect(() => submit(submitted, id)).toThrow("Only pending");
    expect(() => approveMilestone({ ...submitted, fundedOnChain: true }, id, at)).toThrow("on-chain output");
    const approved = approveMilestone({ ...submitted, fundedOnChain: true }, id, at, { utxoRef: "new#0", txHash: "new" });
    expect(approved.milestones[0]).toMatchObject({ utxoRef: "new#0", txHash: "new" });
    expect(() => markMilestonePaid(approved, id, at)).toThrow("confirmed");
    expect(markMilestonePaid(approved, id, at, { txHash: "payment" }).milestones[0].txHash).toBe("payment");
  });

  it("unlocks monthly tranches at their UTC dates without client approval", () => {
    expect(() => createJob({ ...draft, releaseMode: "monthly" })).toThrow("valid first unlock date");
    expect(() => createJob({ ...draft, releaseMode: "monthly", firstUnlockDate: "2026-01-01" })).toThrow("future");
    const job = claimJob(createJob({ ...draft, releaseMode: "monthly", firstUnlockDate: "2026-01-31" }), "Freelancer");
    const [first, second] = job.milestones;
    expect(second.unlockAt).toBe(Date.parse("2026-02-28T00:00:00Z"));
    expect(canWithdraw(job, first, Date.parse(at))).toBe(false);
    expect(() => approveMilestone(submit(job, first.id), first.id, at)).toThrow("unlock by date");
    expect(markMilestonePaid(job, first.id, "2026-01-31T00:00:00Z").milestones[0].status).toBe("paid");
  });

  it("seeds and resets demo jobs, persists empty and changed lists, and handles bad storage", () => {
    let stored: string | null = null;
    const storage = { getItem: () => stored, setItem: (_: string, value: string) => { stored = value; } };
    const seeds = loadJobs(storage);
    expect(seeds.map((job) => job.status)).toEqual(["open", "in_progress", "in_progress"]);
    expect(seeds[1].milestones.map((m) => m.status)).toEqual(["paid", "submitted", "pending"]);
    expect(seeds[2].releaseMode).toBe("monthly");
    expect(saveJobs([], storage)).toBe(true);
    expect(loadJobs(storage)).toEqual([]);
    saveJobs([createJob(draft)], storage);
    expect(loadJobs(storage)).toEqual([createJob(draft)]);
    for (const invalid of ["{", '[{"id":"not a job"}]']) {
      stored = invalid;
      expect(loadJobs(storage)).toEqual(seeds);
    }
    expect(resetDemoJobs()).toEqual(seeds);
    const unavailable = { getItem: () => { throw Error(); }, setItem: () => { throw Error(); } };
    expect(loadJobs(unavailable)).toEqual(seeds);
    expect(saveJobs(seeds, unavailable)).toBe(false);
  });
});
