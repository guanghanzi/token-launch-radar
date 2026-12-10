// The token launch radar model.
//
// Everything on the board is derived from the sealed snapshot alone. The snapshot holds every
// protocol DefiLlama tracked at the fetch date, with TVL, a seven-day TVL change, a listing date
// and — for the 129 protocols that already have one — a token market cap. The radar's job:
//
//   1. Separate the protocols that record no token from the ones whose token already trades.
//   2. Set the ones that will never launch aside (exchanges, bridges, wrapped or staked products
//      of a token that already trades, superseded versions) and say why, in the open.
//   3. Price the rest as if they launched today: implied value = TVL x the market-cap-to-TVL
//      multiple the snapshot's own tokenised protocols trade at in the same category, adjusted
//      for the week's momentum, for how long the protocol has run with no token, and for how
//      many chains it runs on. No name is priced by hand; every figure can be recomputed from
//      the snapshot's own rows.
//   4. Give every ranked protocol a farm plan with amounts, costs and time.
//
// The model is deterministic: the same snapshot always writes the same board, byte for byte.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'launch-multiple-3';

/** Peer ratios are shrunk toward the global median with this many phantom peers. */
export const SHRINKAGE_PEERS = 5;

/** Board size: the 40 watchlist protocols plus the strongest early finds below the floor. */
export const BOARD_ROWS = 220;

/** How many set-aside protocols the dashboard lists with their reasons. */
export const ASIDE_ROWS = 24;

export class SnapshotError extends Error {}

/** A protocol records no token when all three token fields are empty. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

const SET_ASIDE_CATEGORIES: ReadonlyMap<string, string> = new Map([
  ['CEX', 'a centralised exchange: its business is the venue itself, and the snapshot records no token launch to price'],
  ['Bridge', 'a bridge: a transport product whose value accrues to a parent token or to fees, not to a launch of its own'],
  ['Canonical Bridge', 'a canonical bridge: chain infrastructure, not a protocol that launches a token of its own'],
  ['Liquid Staking', 'a liquid staking product of a token that already trades: the value sits with the underlying asset'],
  ['Liquid Restaking', 'a liquid restaking product of a token that already trades: the value sits with the underlying asset'],
  ['Restaked BTC', 'a restaked product of a token that already trades: the value sits with the underlying asset'],
]);

const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/**
 * Why a pre-token protocol is set aside instead of ranked, or null when it belongs on the board.
 * The tests mirror the house watchlist rule: versioned successors, wrapped or staked products and
 * exchange house products are not launches waiting to happen.
 */
export function setAsideReason(p: SnapshotProtocol): string | null {
  if (p.category !== null && SET_ASIDE_CATEGORIES.has(p.category)) {
    return SET_ASIDE_CATEGORIES.get(p.category)!;
  }
  if (/(?:\s)(?:V\d+|v\d+|\d+\.\d+)$/.test(p.name)) {
    return 'a later version of a protocol line: any launch belongs to the line as a whole, not to this version';
  }
  if (/\b(wrapped|staked|staking)\b/i.test(p.name)) {
    return 'a wrapped or staked product of a token that already trades: the value sits with the underlying asset';
  }
  for (const exchange of EXCHANGE_PREFIXES) {
    if (p.name === exchange || p.name.startsWith(`${exchange} `)) {
      return 'an exchange house product: the venue already has its own token or equity story elsewhere';
    }
  }
  return null;
}

/** Whole days between the day DefiLlama began tracking a protocol and the snapshot date. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface CategoryMultiple {
  category: string;
  multiple: number;
  peers: number;
}

export interface ModelContext {
  /** Median market-cap-to-TVL multiple across every tokenised protocol in the snapshot. */
  globalMultiple: number;
  /** The winsorising cap: the 90th percentile of the tokenised protocols' ratios. */
  peerRatioCap: number;
  /** Per-category multiples from tokenised peers, keyed by category name. */
  byCategory: Map<string, CategoryMultiple>;
  watchlist: ReadonlySet<string>;
}

/**
 * The multiples are read off the snapshot's own tokenised protocols, never set by hand.
 * Two guards keep one odd peer from pricing a whole category: every peer ratio is winsorised
 * at the snapshot's own 90th percentile before any median is taken (a single micro-cap token
 * trading at hundreds of times its TVL is a fact about that token, not about its category),
 * and impliedValue shrinks each category median toward the global median by peer count.
 */
export function buildContext(snapshot: Snapshot): ModelContext {
  const ratios: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    ratios.push(p.mcap_usd / p.tvl_usd);
  }
  ratios.sort((a, b) => a - b);
  const globalMultiple = ratios.length > 0 ? median(ratios) : 1;
  const peerRatioCap = ratios.length > 0 ? ratios[Math.floor(0.9 * (ratios.length - 1))]! : 1;
  const perCategory = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0 || p.category === null) continue;
    const list = perCategory.get(p.category) ?? [];
    list.push(clamp(p.mcap_usd / p.tvl_usd, 0.02, peerRatioCap));
    perCategory.set(p.category, list);
  }
  const byCategory = new Map<string, CategoryMultiple>();
  for (const [category, list] of perCategory) {
    byCategory.set(category, { category, multiple: median(list), peers: list.length });
  }
  return { globalMultiple, peerRatioCap, byCategory, watchlist: new Set(snapshot.watchlist) };
}

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

export interface Valuation {
  implied: number;
  /** The market-cap-to-TVL multiple applied, and where it came from. */
  multiple: number;
  multiplePeers: number;
  multipleSource: 'category' | 'blended' | 'global';
  momentumMult: number;
  maturityMult: number;
  breadthMult: number;
  age: number | null;
  confidence: 'High' | 'Medium' | 'Low';
}

/**
 * Price one pre-token protocol as if it launched today.
 *
 * implied = TVL x multiple x momentum x maturity x breadth, where the multiple is the median
 * market-cap-to-TVL ratio of the snapshot's tokenised protocols in the same category (blended
 * toward the global median when a category has only one or two tokenised peers), momentum follows
 * the week's TVL change, maturity rewards years run with no token, and breadth rewards chains.
 */
export function impliedValue(p: SnapshotProtocol, asOf: string, ctx: ModelContext): Valuation {
  const entry = p.category === null ? undefined : ctx.byCategory.get(p.category);
  let multiple: number;
  let multiplePeers = 0;
  let multipleSource: Valuation['multipleSource'] = 'global';
  if (entry !== undefined) {
    // Shrink the category median toward the global median by peer count: a category with one
    // tokenised peer borrows most of its multiple from the whole snapshot, and only a category
    // with a deep peer set prices mostly on its own.
    multiple = (entry.multiple * entry.peers + ctx.globalMultiple * SHRINKAGE_PEERS) / (entry.peers + SHRINKAGE_PEERS);
    multiplePeers = entry.peers;
    multipleSource = entry.peers >= 3 ? 'category' : 'blended';
  } else {
    multiple = ctx.globalMultiple;
  }
  multiple = clamp(multiple, 0.05, 6);

  const momentumMult = p.change_7d === null ? 1 : 1 + (clamp(p.change_7d, -40, 40) / 100) * 0.4;
  const age = ageDays(asOf, p.listed_at);
  const maturityMult = age === null ? 1 : 1 + Math.min(age / 365.25, 5) * 0.05;
  const breadthMult = 1 + Math.min(Math.max(p.chains.length - 1, 0), 7) * 0.015;

  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * momentumMult * maturityMult * breadthMult));
  // Confidence grades the peer support behind the multiple: a category priced on three or
  // more tokenised peers is High, one or two peers Medium, the bare global median Low.
  const confidence: Valuation['confidence'] = multiplePeers >= 3 ? 'High' : multiplePeers >= 1 ? 'Medium' : 'Low';
  return { implied, multiple, multiplePeers, multipleSource, momentumMult, maturityMult, breadthMult, age, confidence };
}

/** Typical all-in network fee for one transaction on a chain, as planning figures. */
function chainFee(chain: string): string {
  switch (chain) {
    case 'Ethereum':
      return 'about $3-$12 per transaction in gas at typical fees';
    case 'Bitcoin':
      return 'about $1-$5 per transaction in miner fees';
    case 'Solana':
      return 'under $0.05 per transaction in fees';
    case 'Tron':
      return 'about $1-$3 per transaction in energy and bandwidth';
    default:
      return 'about $0.05-$0.50 per transaction in gas on this layer-2 or sidechain';
  }
}

/** A working-capital band scaled to the protocol's size: small next to its TVL, real enough to count. */
function capitalBand(tvl: number): string {
  if (tvl >= 1_000_000_000) return '$1,000-$10,000';
  if (tvl >= 100_000_000) return '$500-$5,000';
  if (tvl >= 10_000_000) return '$250-$2,500';
  return '$100-$1,000';
}

interface FarmFamily {
  core: (p: SnapshotProtocol, band: string) => string;
  second: (p: SnapshotProtocol, band: string) => string;
  risk: (p: SnapshotProtocol) => string;
}

const FAMILIES: Record<string, FarmFamily> = {
  Lending: {
    core: (p, band) =>
      `Supply ${band} of a blue-chip asset (ETH or a major stablecoin) as collateral in ${p.name}'s main market and keep it supplied; supplied balances are the activity most lending launches reward.`,
    second: (p) =>
      `Borrow against the position at no more than 50% loan-to-value and re-supply part of the borrow, then repay and redraw monthly so the account shows two-sided use, not a parked deposit.`,
    risk: (p) =>
      `Watch the health factor weekly and keep it above 1.6: a fast market move can liquidate the collateral, and liquidation losses outweigh any launch allocation.`,
  },
  Dexs: {
    core: (p, band) =>
      `Add ${band} of liquidity to ${p.name}'s flagship pool (a major pair such as ETH/USDC) inside a +/-10% range and leave it in place; pool share over time is the record that matters.`,
    second: (p) =>
      `Swap through the same wallet in both directions two or three times a week in normal sizes ($100-$500), so the account reads as a real trader rather than a one-off visitor.`,
    risk: (p) =>
      `Rebalance the range when the price leaves it and expect impermanent loss versus holding; keep the position small enough that a bad month costs less than the likely allocation is worth.`,
  },
  Yield: {
    core: (p, band) =>
      `Deposit ${band} into ${p.name}'s flagship vault and hold the vault shares in the same wallet; time-weighted balances are what a launch snapshot can see.`,
    second: (p) =>
      `Split a second tranche across two more of its vaults with different strategies, and harvest or compound the yield monthly so the account shows ongoing management.`,
    risk: (p) =>
      `Read the vault's strategy and withdrawal terms before depositing: some vaults lock funds or route them through external protocols, which stacks smart-contract risk.`,
  },
  RWA: {
    core: (p, band) =>
      `Complete ${p.name}'s onboarding (KYC where the product requires it) and subscribe ${band} to its flagship real-world-asset product, such as tokenised treasury bills or private credit.`,
    second: (p) =>
      `Hold the position through at least one full interest or coupon cycle and collect the payout on-chain, then roll it into the next cycle instead of withdrawing.`,
    risk: (p) =>
      `Check the issuer, the custodian and the redemption window before subscribing: RWA products can gate withdrawals, and the legal claim sits off-chain even when the token is on-chain.`,
  },
  'Risk Curators': {
    core: (p, band) =>
      `Allocate ${band} to a vault on ${p.name} run by a curator with published strategy notes; curator vaults are where this protocol's usage, and any future distribution, concentrates.`,
    second: (p) =>
      `Split a second allocation across a vault from a different curator and compare their reported yields monthly, moving funds only when a curator's strategy or risk report changes.`,
    risk: (p) =>
      `Read each vault's collateral list and caps before depositing: as a depositor you carry the curator's risk choices, including any bad debt their markets take on.`,
  },
  'Onchain Capital Allocator': {
    core: (p, band) =>
      `Deposit ${band} into ${p.name}'s flagship allocation strategy and keep it there for a full quarter; allocators reward capital that stays through their rebalancing cycles.`,
    second: (p) =>
      `Follow the strategy's published reports and add on the same schedule the allocator rebalances, so deposits line up with its own activity record.`,
    risk: (p) =>
      `Trace where the strategy routes capital before depositing: an allocator stacks the risk of every protocol underneath it, not just its own contracts.`,
  },
  'Basis Trading': {
    core: (p, band) =>
      `If ${p.name}'s basis product is open in your region, deposit ${band} of stablecoins into it; the position is delta-neutral, so the record is capital supplied, not market direction.`,
    second: (p) =>
      `Keep the deposit in place across both positive and negative funding regimes (check the reported funding weekly) rather than chasing the weeks with the highest yield.`,
    risk: (p) =>
      `Basis strategies can pay negative carry for weeks and depend on exchange counterparties; size the position so a quarter of low or negative funding is acceptable.`,
  },
  CDP: {
    core: (p, band) =>
      `Open a vault in ${p.name} with ${band} of ETH collateral and mint its stablecoin at no more than half the maximum ratio, then hold the minted coins in the same wallet.`,
    second: (p) =>
      `Put part of the minted stablecoin to work in the protocol's own pools or stability module, and top up collateral whenever the ratio drifts 20% toward liquidation.`,
    risk: (p) =>
      `Set a price alert well above the liquidation level and keep spare collateral ready: CDP positions are lost to volatility, not to time.`,
  },
  Chain: {
    core: (p, band) =>
      `Bridge ${band} to ${p.name} and use it weekly in the chain's own applications (its main exchange, lending market and NFT venue), so the wallet builds a genuine on-chain history there.`,
    second: (p) =>
      `Hold a balance on the chain continuously rather than bridging in and out, and interact with at least five distinct native contracts a month.`,
    risk: (p) =>
      `Bridge risk is the chain's biggest single point of failure: split funds across two routes where possible and never bridge more than the farming plan needs.`,
  },
  Restaking: {
    core: (p, band) =>
      `Restake ${band} of ETH or a liquid staking token through ${p.name}'s own vault and choose operators with published performance records; restaked balance over time is the visible record.`,
    second: (p) =>
      `Keep the restaked position untouched through at least one full rewards period and claim any points or rewards into the same wallet as they accrue.`,
    risk: (p) =>
      `Restaking adds slashing exposure on top of staking: read which services secure the position and what a slashing event would cost before increasing size.`,
  },
  'Staking Pool': {
    core: (p, band) =>
      `Stake ${band} of the native asset through ${p.name} and hold the resulting position in the staking wallet for a full rewards cycle.`,
    second: (p) =>
      `Vote or delegate in the protocol's governance with the staked position where it offers one, and claim and re-stake rewards monthly.`,
    risk: (p) =>
      `Check the unbonding period before staking: staked funds can be locked for weeks, and the lock runs regardless of what the market does.`,
  },
  Payments: {
    core: (p, band) =>
      `Open an account with ${p.name}, complete its verification, and route real payments through it monthly, keeping an average balance in the ${band} range.`,
    second: (p) =>
      `Use the product's card, transfer or payout features as they apply to you, so the account shows the payment volume the service is built around.`,
    risk: (p) =>
      `Keep records of every payment and stay inside the service's terms for your country: payment accounts are closed for terms breaches, which ends any eligibility with them.`,
  },
  Insurance: {
    core: (p, band) =>
      `Either buy a small cover policy through ${p.name} for a position you actually hold, or supply ${band} of capacity to one of its pools; both are the usage a launch would reward.`,
    second: (p) =>
      `Renew the cover or roll the capacity position through at least two cycles, and participate in any claims or governance votes your position entitles you to.`,
    risk: (p) =>
      `Read what the cover excludes before relying on it, and treat capacity supplied as at-risk capital: it is the money claims are paid from.`,
  },
};

const DEFAULT_FAMILY: FarmFamily = {
  core: (p, band) =>
    `Use ${p.name}'s flagship product with a real position of ${band} and keep it active; a balance held over time is the record any launch snapshot can measure.`,
  second: (p) =>
    `Return weekly for a genuine transaction in the same wallet (a deposit, a trade, a renewal) so the account shows a pattern of use rather than a single visit.`,
  risk: (p) =>
    `Start at the small end of the band and read the protocol's audit and contract terms first: an unaudited or upgradeable contract can lose the whole position.`,
};

/**
 * A concrete farm plan for one protocol: what to do, with amounts, costs and time.
 * Every step is generated from the protocol's own snapshot row (its name, category, main chain
 * and size), so no two plans are identical and none promises an airdrop exists.
 */
export function farmSteps(p: SnapshotProtocol, ctx: ModelContext): string[] {
  const band = capitalBand(p.tvl_usd);
  const mainChain = p.chains[0] ?? 'Ethereum';
  const family = (p.category !== null && FAMILIES[p.category]) || DEFAULT_FAMILY;
  const watch = ctx.watchlist.has(p.slug)
    ? ` ${p.name} sits on the snapshot's $50M-plus watchlist, so it is one of the board's core names.`
    : '';
  return [
    `Set up a fresh wallet for ${p.name} and fund it on ${mainChain} with ${band} of working capital; expect ${chainFee(mainChain)}. A dedicated wallet keeps the activity record clean and caps the downside.${watch}`,
    family.core(p, band),
    family.second(p, band),
    `Join ${p.name}'s official points, quests or rewards program if one is live and link this same wallet; then screenshot the position every week, because eligibility snapshots are usually taken without warning.`,
    family.risk(p),
    `Spend 15 minutes a week reviewing the position and ${p.name}'s official channels and governance forum for token, points-season or snapshot announcements, and keep dated records of every deposit in case a claim opens.`,
  ];
}

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
}

export interface RadarRow extends BoardRow {
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  watchlist: boolean;
  multiple: number;
  implied_multiple: number;
  momentum_mult: number;
  maturity_mult: number;
  breadth_mult: number;
  confidence: 'High' | 'Medium' | 'Low';
  farm_steps: string[];
}

export interface AsideRow {
  slug: string;
  name: string;
  category: string | null;
  tvl_usd: number;
  reason: string;
}

export interface RadarData {
  as_of: string;
  floor_usd: number;
  model_version: string;
  global_multiple: number;
  peer_ratio_cap: number;
  scanned: number;
  tokenised: number;
  pre_token: number;
  rows: RadarRow[];
  aside: AsideRow[];
  categories: { category: string; multiple: number; peers: number }[];
}

/** Rank every rankable pre-token protocol and cut the board, the watchlist always included. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const ctx = buildContext(snapshot);
  const scored: { p: SnapshotProtocol; v: Valuation }[] = [];
  const aside: AsideRow[] = [];
  let tokenised = 0;
  let preToken = 0;
  for (const p of snapshot.protocols) {
    if (!recordsNoToken(p)) {
      tokenised += 1;
      continue;
    }
    preToken += 1;
    const reason = setAsideReason(p);
    if (reason !== null) {
      aside.push({ slug: p.slug, name: p.name, category: p.category, tvl_usd: p.tvl_usd, reason });
      continue;
    }
    scored.push({ p, v: impliedValue(p, snapshot.as_of, ctx) });
  }
  const byValue = (a: { p: SnapshotProtocol; v: Valuation }, b: { p: SnapshotProtocol; v: Valuation }): number =>
    b.v.implied - a.v.implied || (a.p.slug < b.p.slug ? -1 : 1);
  scored.sort(byValue);
  aside.sort((a, b) => b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));

  const chosen = scored.slice(0, BOARD_ROWS);
  const chosenSlugs = new Set(chosen.map((c) => c.p.slug));
  for (const item of scored) {
    if (ctx.watchlist.has(item.p.slug) && !chosenSlugs.has(item.p.slug)) {
      chosen.push(item);
      chosenSlugs.add(item.p.slug);
    }
  }
  chosen.sort(byValue);

  const board: BoardRow[] = [];
  const rows: RadarRow[] = [];
  chosen.forEach((item, index) => {
    const steps = farmSteps(item.p, ctx);
    const rank = index + 1;
    board.push({ slug: item.p.slug, name: item.p.name, rank, implied_value_usd: item.v.implied, farm_steps: steps });
    rows.push({
      slug: item.p.slug,
      name: item.p.name,
      rank,
      implied_value_usd: item.v.implied,
      farm_steps: steps,
      category: item.p.category,
      chains: item.p.chains,
      tvl_usd: item.p.tvl_usd,
      change_7d: item.p.change_7d,
      listed_at: item.p.listed_at,
      age_days: item.v.age,
      watchlist: ctx.watchlist.has(item.p.slug),
      multiple: Math.round(item.v.multiple * 1000) / 1000,
      implied_multiple: Math.round((item.v.implied / item.p.tvl_usd) * 1000) / 1000,
      momentum_mult: Math.round(item.v.momentumMult * 1000) / 1000,
      maturity_mult: Math.round(item.v.maturityMult * 1000) / 1000,
      breadth_mult: Math.round(item.v.breadthMult * 1000) / 1000,
      confidence: item.v.confidence,
    });
  });

  const categories = [...ctx.byCategory.values()]
    .map((c) => ({ category: c.category, multiple: Math.round(c.multiple * 1000) / 1000, peers: c.peers }))
    .sort((a, b) => (a.category < b.category ? -1 : 1));

  const radar: RadarData = {
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    global_multiple: Math.round(ctx.globalMultiple * 1000) / 1000,
    peer_ratio_cap: Math.round(ctx.peerRatioCap * 1000) / 1000,
    scanned: snapshot.protocols.length,
    tokenised: tokenised,
    pre_token: preToken,
    rows,
    aside: aside.slice(0, ASIDE_ROWS),
    categories,
  };
  return { board, radar };
}

/** The data script the dashboard reads: the same figures as the board, with the working shown. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar).replace(/</g, '\\u003c')};\n`;
}

/** Read and validate the sealed snapshot; anything malformed stops the run with a clear error. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('the snapshot is not valid JSON');
  }
  const snap = raw as Partial<Snapshot>;
  if (typeof snap.as_of !== 'string' || typeof snap.floor_usd !== 'number' || !Array.isArray(snap.protocols) || !Array.isArray(snap.watchlist)) {
    throw new SnapshotError('the snapshot lacks as_of, floor_usd, protocols or watchlist');
  }
  for (const p of snap.protocols as SnapshotProtocol[]) {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Array.isArray(p.chains)) {
      throw new SnapshotError(`a protocol row is malformed near slug ${String(p?.slug)}`);
    }
  }
  return snap as Snapshot;
}

/** The gate's board rules, checked before anything is written: null when the board is clean. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board holds ${board.length} rows, outside 100-4000`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  for (const [index, row] of board.entries()) {
    if (!slugs.has(row.slug)) return `row ${row.slug} names no protocol in the snapshot`;
    if (seen.has(row.slug)) return `slug ${row.slug} appears twice`;
    seen.add(row.slug);
    if (row.rank !== index + 1) return `ranks are not exactly 1..N at ${row.slug}`;
    if (!Number.isInteger(row.implied_value_usd) || row.implied_value_usd <= 0) return `implied value at ${row.slug} is not a positive whole number`;
    if (row.implied_value_usd > previous) return `implied value rises at rank ${row.rank}`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `${row.slug} holds ${row.farm_steps.length} farm steps, outside 3-12`;
    for (const step of row.farm_steps) {
      const length = step.trim().length;
      if (length < 20 || length > 600) return `a farm step at ${row.slug} runs ${length} characters, outside 20-600`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol ${slug} is missing from the board`;
  }
  return null;
}
