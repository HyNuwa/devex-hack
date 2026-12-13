# Freelancer grants

A client funds every tranche in one transaction. Each tranche is a distinct
ADA-only UTxO. Clients and freelancers share its funding transaction hash and
output index; approval produces a new reference. For a monthly grant, the
creation UI schedules each tranche at the same UTC date of successive months
(clamped to the last day for shorter months).

Posting a job, claiming it, and attaching deliverables are off-chain
workspace actions saved in the current browser. They do not move ADA and
are not validator inputs. The interactive demo simulates payouts. Once a
job has on-chain funding, the workspace advances approvals and payments
only after a transaction confirms; monthly tranches still unlock by date.

The script payment credential is parameterized by the contracts-library
Settings NFT. The stake credential is the freelancer's wallet stake key, so
the freelancer can register and delegate it and withdraw rewards through
their wallet without the client. The wallet and escrow contribute to the same
stake account. The validator checks that this credential is preserved.

| Action | Signer | State | Validator checks |
|---|---|---|---|
| Approve | Client | Pending milestone | Recreate the complete tranche at the same address with an Approved datum and unchanged keys |
| Withdraw | Freelancer | Approved milestone or a timed tranche at/after its date | Pay at least all locked lovelace to the freelancer's fixed base address |

Transaction fees are paid by separate wallet inputs. Only one input with this
validator's payment credential may be spent in a transaction, so outputs
cannot be reused to satisfy two tranches. Settings may pause approval and
withdrawal, but cannot redirect funds. There is no cancellation or refund;
review beneficiary, amounts and dates before funding. No custom token is
minted by the grant; the Settings NFT is minted by contracts-library.

The standard frontend collects a 1% opening fee (at least 1 ADA for output
minimums) in a separate output, on top of the principal. This is an
application fee, not enforced for direct on-chain deposits.
