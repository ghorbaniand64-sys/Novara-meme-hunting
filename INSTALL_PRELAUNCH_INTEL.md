# NOVARA Pre-Launch Intelligence — installation

This update adds a separate read-only pre-launch scanner while preserving the Solana hunter, TON Jetton hunter, Aurelia Pulse integration, and the existing 5-minute GitHub Actions schedule.

## Files to replace/add

Replace the existing files in the repository with the matching files from this package:

- `novara_meme_hunter.mjs`
- `novara_ton_jetton_hunter.mjs`
- `.github/workflows/novara-meme-hunter.yml` (copy the package workflow into this exact path)

Add the new file:

- `novara_prelaunch_intel.mjs`

Keep the state directory `data/` and do not delete existing state JSON files.

## GitHub Actions secrets and variables

No new API key is required for the built-in Metaplex upcoming-launch endpoint or public RSS feeds.

Keep the existing secrets/variable:

- Secret `TELEGRAM_TOKEN`
- Variable `NOVARA_CHAT_ID`
- Secret `SOLANA_RPC_URL`
- Secret `PUMPPORTAL_API_KEY`
- Secret `AURELIA_API_KEY`
- Secret `TONCENTER_API_KEY` (optional, for the existing TON Jetton hunter)

Optional repository/environment variable:

- `NOVARA_PRELAUNCH_RSS_URLS`: extra public RSS/Atom feed URLs, separated by semicolons. The scanner already includes a Tonstarter feed URL and a Google News RSS query for TON/Solana upcoming launches and presales.

The workflow reads `NOVARA_PRELAUNCH_RSS_URLS` from the `production` environment variables. If you do not add it, the built-in sources still run.

## What the new scanner does

- Solana: reads Metaplex Genesis public API `GET https://api.metaplex.com/v1/launches?status=upcoming&network=solana-mainnet` and alerts only launches with a future start time within the configured horizon.
- TON and cross-chain public announcements: reads the configured RSS/Atom feeds and applies keyword/evidence scoring before sending an alert.
- Deduplicates alerts in `data/prelaunch_intel_state.json` and persists this ledger through the workflow artifact/persist job.
- Sends alerts to the same personal Telegram destination configured by `NOVARA_CHAT_ID`.
- Does not buy, sign, create wallets, or place orders.

## Important limitations

A pre-launch alert means that a public upcoming launch/presale record or announcement was found. It does not prove that the token has already been created, that trading will open on time, or that the project is safe. Metaplex Genesis upcoming listings are a documented scheduled-launch source for Solana. TON coverage in this first release depends on public announcement feeds; it is not a direct index of every TON launchpad contract. Add trusted TON launchpad RSS/Atom URLs to `NOVARA_PRELAUNCH_RSS_URLS` as you identify them.

This scanner cannot predict anonymous, unannounced token creation several minutes in advance. It only reports publicly observable evidence that exists before token creation.
