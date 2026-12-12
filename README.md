# Grantflow

Grantflow is a Cardano hackathon prototype for paying freelancers like
grant recipients. The client locks the entire budget in one transaction.
Each tranche is released after client approval or on a scheduled monthly
date. The freelancer controls the stake key attached to the locked ADA and
can choose the pool and keep any staking rewards.

**Team:** Facundo (project direction). Built on the repository's
[cardano-init](https://github.com/input-output-hk/cardano-init) scaffold.
See the [protocol specification](spec/grant.md) and [profitability pitch](docs/pitch.pdf).

## Try it locally

Install Node.js 22+, [just](https://just.systems), Aiken v1.1.24 and
`npm install -g @bloxbean/yaci-devkit`. Then run:

1. `just -f devnet/Justfile dev` — leave this running until Yaci Store has synced.
2. `just frontend` — open **http://127.0.0.1:5173** and click **Start devnet demo**.
3. **Fund grant** as the client. Approve a milestone and copy its new output
   reference. Choose **Use freelancer** and **Withdraw ADA**. Before
   withdrawal, use **Delegate to devnet pool** to see the on-chain stake
   account and delegation. Test funds and wallets are disposable; reloading
   the page loses the demo wallets.

To try monthly vesting instead, choose **Monthly vesting**, set the first
unlock date, and enter the amount for each month. Approval is not needed for
these tranches. The dates are UTC and a month without the chosen day uses
its last day.

## Run against preprod

Stop the local devnet with `just -f devnet/Justfile clean`, which clears its
connection details. Copy [`off-chain/.env.example`](off-chain/.env.example)
to `off-chain/.env.local` and provide a preprod fee address. The CLI and
frontend use Koios without an API key. To use an externally supplied Koios
token, set `KOIOS_API_TOKEN` in `.env.local`; the frontend server keeps it out
of the browser.

The frontend expects a deployed contracts-library Settings instance. Its
operator sets `CARDANO_NETWORK=preprod` and a funded test-only `MNEMONIC`
in `.env.local`, then runs `just build-on-chain && just -f off-chain/Justfile settings-init`.
This saves the public deployment parameters to `off-chain/settings.json`
and prints the Settings script address, policy ID and grant script hash.
An existing deployment can instead be supplied with `GRANT_SETTINGS_FILE`.
Operators should publish a funded, spend-tested grant transaction alongside
the addresses when recording a deployment.

| Preprod artifact | Deployment |
| --- | --- |
| Settings address and NFT policy ID | Pending a funded preprod deployment |
| Grant payment script hash and sample staked address | Pending a funded preprod deployment |
| Grant token policy ID | Not applicable; grants do not mint a token |

Start the frontend with **`just frontend`**. Connect a funded CIP-30 wallet
configured for preprod (CIP-30 uses the same network ID for all testnets).
Use the freelancer's preprod base address, and share each `txhash#index`
out of band. Both wallets need pure-ADA collateral for Plutus actions.
The freelancer can delegate and withdraw rewards in their wallet; the app
shows the chain's reported stake account, pool and withdrawable rewards.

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
