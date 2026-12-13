# Grantflow

Grantflow is a Cardano hackathon prototype for paying freelancers like
grant recipients. The client locks the entire budget in one transaction.
Each tranche is released after client approval or on a scheduled monthly
date. The freelancer controls the stake key attached to the locked ADA and
can choose the pool and keep any staking rewards.

**Team:** 1Devz — Facundo (sole member). Built on the repository's
[cardano-init](https://github.com/input-output-hk/cardano-init) scaffold.
See the [protocol specification](spec/grant.md) and [profitability pitch](docs/pitch.pdf).

## Try the interactive demo

Open [Grantflow](https://grantflow-omega-beige.vercel.app/) without a wallet.
As **Client**, post a job or open the governance dashboard's submitted
milestone. Switch to **Freelancer** to take an open job, submit a deliverable
link, or withdraw an approved payment. Switch back to **Client** to review
and approve submissions. The workspace shows milestones through payment.
Jobs and deliverables are stored in this browser, not shared across devices;
demo payments are simulated.

## Try it locally

Install Node.js 22+, [just](https://just.systems), Aiken v1.1.24 and
`npm install -g @bloxbean/yaci-devkit`. Then run:

1. `just -f devnet/Justfile dev` — leave this running until Yaci Store has synced.
2. `just frontend` — open **http://127.0.0.1:5173** and click **Start devnet demo**.
3. Switch to **Freelancer** and take an open job. Switch to **Client** and
   choose **Fund escrow on-chain** in its workspace. As **Freelancer**, submit
   a deliverable, then approve it as **Client** and withdraw as
   **Freelancer**. To delegate before withdrawal, select **Inspect on-chain
   output** on a milestone, then **Delegate to devnet pool** in the technical
   details. Test funds and wallets are disposable; reloading the page loses
   the demo wallets.

To try monthly vesting instead, choose **Monthly vesting**, set the first
unlock date, and enter the amount for each month. Approval is not needed for
these tranches. The dates are UTC and a month without the chosen day uses
its last day.

## Run against preprod

Stop the local devnet with `just -f devnet/Justfile clean`, which clears its
connection details. Copy [`off-chain/.env.example`](off-chain/.env.example)
to `off-chain/.env.local` and provide a preprod fee address. The CLI and
frontend use Koios without an API key. To use an externally supplied Koios
token with the CLI or `just frontend`, set `KOIOS_API_TOKEN` in `.env.local`.
The local frontend proxy keeps it out of the browser.

The frontend expects a deployed contracts-library Settings instance. Its
operator sets `CARDANO_NETWORK=preprod` and a funded test-only `MNEMONIC`
in `.env.local`, then runs `just build-on-chain && just -f off-chain/Justfile settings-init`.
This saves the public deployment parameters to `off-chain/settings.json`
and prints the Settings script address, policy ID and grant script hash.
To use the deployment below instead of launching your own, save these public
parameters to `off-chain/settings.json` (or set `GRANT_SETTINGS_FILE` to the
absolute path of the file). You do not need the operator's mnemonic to use
the frontend.

```json
{
  "seedUtxo": {
    "txHash": "e95d131707d8a9d98562088776990d1a8719215d4d70691677114f3f6783a477",
    "outputIndex": 0
  },
  "authKeyHash": "edebc032e52ba19c3411120d25a189affa26e41b2a5dac51f009cfb6",
  "applyDelay": 0
}
```

### Verified preprod deployment

| Artifact | Value |
| --- | --- |
| Settings script address | [`addr_test1wprj98ulkhem5ct2hrn7rl5msrhms8u2ax57vv7qzmfhfucrq4gz2`](https://preprod.cexplorer.io/address/addr_test1wprj98ulkhem5ct2hrn7rl5msrhms8u2ax57vv7qzmfhfucrq4gz2) |
| Settings NFT policy ID | [`47229f9fb5f3ba616ab8e7e1fe9b80efb81f8ae9a9e633c016d374f3`](https://preprod.cexplorer.io/policy/47229f9fb5f3ba616ab8e7e1fe9b80efb81f8ae9a9e633c016d374f3) |
| Grant payment script hash | `b5664258460b7d697079fcfe04a97a90874e8de6848d7694139cc2ec` |
| Sample staked grant address | [`addr_test1zz6kvsjcgc9h66ts0870up9f02ggwn5du6zg6a55zwwv9mp2urqlhgutwh56a8zty8xm6qks96hp9jr0qvm5y5r08muq5ufuaw`](https://preprod.cexplorer.io/address/addr_test1zz6kvsjcgc9h66ts0870up9f02ggwn5du6zg6a55zwwv9mp2urqlhgutwh56a8zty8xm6qks96hp9jr0qvm5y5r08muq5ufuaw) |

Grant deposits hold ADA only, so there is no separate grant token policy ID.
The sample address uses the test freelancer's stake key; new grants derive
their own address from their freelancer's stake key.

| Confirmed transaction | Preprod explorer |
| --- | --- |
| Launch Settings | [`d98f993f4a4690c0bbb744fe6b0803206141b34a12b000be447d9216bfafe34c`](https://preprod.cexplorer.io/tx/d98f993f4a4690c0bbb744fe6b0803206141b34a12b000be447d9216bfafe34c) |
| Fund 5 and 7 ADA milestones | [`a0f7e4b7bf6fafbe9021c607932525bc3bb4e8b4be89d8eec442318abf642de7`](https://preprod.cexplorer.io/tx/a0f7e4b7bf6fafbe9021c607932525bc3bb4e8b4be89d8eec442318abf642de7) |
| Pause | [Propose](https://preprod.cexplorer.io/tx/fce5995b3b602a3a2b19fd274055799f4e52f18d133a0f7034e558d5a1e2320e) · [Apply](https://preprod.cexplorer.io/tx/e4e527dca7620ec7a36db3c72d6029021a7232c10e48d496e2e646b9f3ecaab9) |
| Unpause | [Propose](https://preprod.cexplorer.io/tx/4f2d9e9de4638220b05ac05f676c8bae8142eec047c1cab00d587cd5db9720e1) · [Apply](https://preprod.cexplorer.io/tx/c8d16077680c4a3344dfd6a7a0b5cbd28fe1e2809c31e1c45a456f83bc131248) |
| Client approves 5 ADA milestone | [`bff8e4c7187dd887ae46761a7bad4503ea8bed401f1fd771dcee2ebdca0f23b1`](https://preprod.cexplorer.io/tx/bff8e4c7187dd887ae46761a7bad4503ea8bed401f1fd771dcee2ebdca0f23b1) |
| Freelancer withdraws 5 ADA | [`76bf1de9705223c025fbf85d619275cae80ae43013fdedbb3bd37797b085a2a4`](https://preprod.cexplorer.io/tx/76bf1de9705223c025fbf85d619275cae80ae43013fdedbb3bd37797b085a2a4) |
| Fund monthly tranches | [`ec9221db3746e289e9b6a8f931a6a55e877c6807895b36941b11ee85bf0e89c0`](https://preprod.cexplorer.io/tx/ec9221db3746e289e9b6a8f931a6a55e877c6807895b36941b11ee85bf0e89c0) |
| Fund 3 ADA milestone in browser via CIP-30 test adapter | [`e2ab492848d1752f99f03db642c53d300281550cb46a78effd3268f3e7e0d6fb`](https://preprod.cexplorer.io/tx/e2ab492848d1752f99f03db642c53d300281550cb46a78effd3268f3e7e0d6fb) |

The app rejected wrong-role and unapproved milestone actions before
submission. The preprod evaluator rejected approval while paused; approval
and withdrawal succeeded after unpausing. The monthly tranches were tested
before their unlock dates (2026-12-19 and 2027-01-19, both at 00:00 UTC).
The browser also showed the first monthly tranche with withdrawal disabled.

Start the frontend with **`just frontend`**. Connect a funded CIP-30 wallet
configured for preprod (CIP-30 uses the same network ID for all testnets).
Use the freelancer's preprod base address, and share each `txhash#index`
out of band. Both wallets need pure-ADA collateral for Plutus actions.
The freelancer can delegate and withdraw rewards in their wallet; the app
shows the chain's reported stake account, pool and withdrawable rewards.

### Hosted frontend

Vercel URL: **https://grantflow-omega-beige.vercel.app/**.

Build locally from the repository root with Aiken v1.1.24 and Node.js 22+:

```bash
just build-on-chain
(
  cd off-chain
  npm ci
  npm run bundle-blueprint
  INDEXER_URL='' GRANT_BASE_PATH=/ GRANT_SETTINGS_FILE="$PWD/preprod-settings.json" \
    GRANT_FEE_ADDRESS=addr_test1qrk7hspju546r8p5zyfq6fdp3xhl5fhyrv49mtz37qyuldssjur0g8cjl2zzksywf8gt33566xekhs0ymh9mx88avejsuhfey5 \
    npm exec -- vite build frontend --config frontend/vite.config.ts
)
```

This uses the [public preprod Settings parameters](off-chain/preprod-settings.json)
and the opening fee recipient from the 5 and 7 ADA funding transaction above.
Use another preprod fee address if needed. `GRANT_BASE_PATH` defaults to `/`.

With the Vercel CLI authenticated to the `nuwas-projects` scope, upload
only the deployment configuration and compiled files from a fresh
directory outside the Git checkout:

```bash
deploy_dir="$(mktemp -d "$HOME/grantflow-vercel.XXXXXX")"
cp vercel.json "$deploy_dir/"
cp -R off-chain/frontend/dist "$deploy_dir/"
(cd "$deploy_dir" && npx vercel deploy --prod --yes --name grantflow --scope nuwas-projects)
```

Vercel serves the compiled `dist` without installing dependencies or running
Aiken. Its rewrite sends same-origin `/grant-preprod` requests to Koios
preprod without an API token. No Koios token is bundled into the site.

## Build and test

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The required mode launches and tears down a throwaway Yaci devnet, runs
the Aiken validator and MeshJS suites, and verifies funding, pause/unpause,
milestone approval and withdrawal against the live ledger. Stop a
persistent devnet before running it.

The V3 grant validator uses the pinned beta
[contracts-library](https://github.com/input-output-hk/contracts-library)
Settings NFT as a reference input. The Settings operator can pause spends
but cannot redirect them. The app charges 1% at funding, with a 1 ADA
minimum; direct deposits can bypass the app fee. The prototype is not
audited, has no refunds, and should not be used on mainnet.
