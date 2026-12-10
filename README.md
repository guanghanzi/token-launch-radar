# token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/guanghanzi/token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/guanghanzi/token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar built from DefiLlama's sealed protocol snapshot: it finds the protocols that record no token yet, prices each one as if it launched today — TVL times the market-cap-to-TVL multiple its tokenised peers trade at, adjusted for momentum, years run tokenless and chain reach — and pairs every rank with a concrete farm plan. Exchanges, bridges and wrapped or staked products are set aside in the open, each with its reason.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path-to-snapshot.json>
```

Node 22.18 or later, standard library only. The run writes `board.json` (the ranked board),
`data.js` (the same board with the model's working), `dashboard/` (a static page that renders
with no network), `screenshots/` and `dossier.json` into the output directory. Open
`out/dashboard/index.html` in a browser to use the radar: search, filter by category, chain or
watchlist, sort five ways, and select any row for its valuation breakdown and farm plan.

## How the model works

- **Separation.** A protocol records no token when the snapshot carries neither a token id nor a
  symbol for it. Those protocols are the radar's field; the tokenised ones are its yardstick.
- **Set aside.** Centralised exchanges, bridges, liquid staking/restaking and other wrapped or
  staked products, superseded versions and exchange house products are never ranked — the
  dashboard lists the largest of them with the reason for each.
- **Implied value.** `TVL × category multiple × momentum × maturity × breadth`. The category
  multiple is the median market-cap-to-TVL ratio of the snapshot's own tokenised protocols in
  that category, winsorised at the snapshot's 90th percentile so a single outlier peer cannot
  price a whole category, and shrunk toward the global median in proportion to how few
  tokenised peers the category has.
  Momentum follows the week's TVL change (clamped at ±40%), maturity adds 5% per year run with
  no token (up to five years), breadth adds 1.5% per extra chain (up to seven). No protocol is
  priced by hand, and the dashboard shows every input behind every number.
- **Farm plans.** Each row carries six concrete steps generated from the protocol's category,
  main chain and size: wallet setup with fee expectations, the core position to hold, the
  recurring activity that builds a record, points-program hygiene, the specific risk to watch,
  and a weekly review habit. Amounts are planning bands, not advice.

## Layout

- `main.ts` — the entrypoint: reads the snapshot, writes the board, data, dashboard, screenshots and dossier.
- `lib/model.ts` — the model: separation, set-asides, valuation, farm plans, board validation.
- `vendor/makefun-board.ts` — the make.fun dossier library from the competition kit, vendored unchanged.
- `dashboard/` — the static page (HTML, CSS, JS; no framework, no network).
- `screenshots/` — the board, a protocol detail view and a filtered view, captured from the page itself.

---

<sub>Entered on [make.fun](https://make.fun/?ref={referral_code}&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
