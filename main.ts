// Pump.fun 6H Paper Sprint — "Seed, Judge Early, Ladder Up".
//
// v7: revert the v6 half-sell (it added a tx fee per scalp and the
// leftover half mostly faded anyway: v6 -0.121 vs v5 -0.099). Instead,
// tighten the seed filter: only seed coins whose opening buys already
// total >= 1.5 SOL — a stronger opening tape should mean a better
// seed. Everything else is v5.
//   - v2/v3 judged coins at 90-180 slots, by which time the move was
//     already over and the fade had started; the 2-SOL confirmation bar
//     was too weak (v3's 0.15 SOL adds at +25% averaged -0.0196 SOL —
//     they bought local tops). The 5 coins that earned both adds in v2
//     averaged +0.0265 SOL, so scaling works only on truly proven coins.
//   - v4 judges EARLY (45 slots) on a STRONGER tape (>= 4 SOL net buying
//     from >= 5 buyers), dumps the rest by 90 slots, scales in SMALL
//     steps (0.05 SOL) up a price ladder so each add needs the coin to
//     keep rising, and locks gains early: a -15% hard stop, a trailing
//     stop that arms at +20% and sells after a 15% give-back, and a fixed
//     +80% take-profit. Total exposure per coin stays capped at 0.21 SOL,
//     so no single runner can dominate the result.
//
// Shape:
//   1. Seed — as soon as a launch is buyable (size cap >= 0.005 SOL),
//      buy a tiny 0.01 SOL ticket if the opening tape is alive (a few
//      buys totalling >= 0.5 SOL, net buying positive, creator not
//      selling, price not already pumped > +50% vs create).
//   2. Judge early — at 45 slots after creation, keep the coin only if
//      cumulative net buying reached >= 4 SOL from >= 5 distinct buyers
//      with the price still up >= +5%; otherwise dump the seed by 90 slots.
//   3. Ladder — a confirmed coin gets 0.05 SOL adds as its mark/cost
//      ratio crosses +20%, +40%, +70%, +120%, each gated on deepening
//      real liquidity (3/5/8/12 SOL). An add only happens while the coin
//      keeps making new highs against its (rising) average cost.
//   4. Exit — sell everything at a -15% stop, a +80% take-profit, a
//      trailing stop (arms +20%, sells after a 15% give-back), when the
//      creator dumps while we hold, when a confirmed-but-flat coin sits
//      1500 slots, or at 3600 slots at the latest.
//
// Deterministic: no clock, no environment, no Math.random. All decisions
// come from the harness state (slots, reserves, fills, account).
//
// Run by the grader as `node /bot/main.ts` with this directory mounted
// at /bot; the protocol shim is vendored beside it.

import { LAMPORTS_PER_SOL, runBot, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

// ---- seed ----
const SEED_MIN_CAP = SOL / 200n; // 0.005 SOL: first buyable moment
const SEED_STAKE = SOL / 100n; // 0.01 SOL ticket
const SEED_MAX_PRICE_BPS = 12_000; // skip if already pumped > +20% vs create
const SEED_MIN_BUY_TRADES = 2;
const SEED_MAX_AGE_SLOTS = 30; // seeds only on very young launches
const SEED_MIN_BUY_SOL = (SOL * 3n) / 2n; // opening buys must total >= 1.5 SOL

// ---- judge early ----
const JUDGE_MIN_AGE_SLOTS = 45;
const JUDGE_MAX_AGE_SLOTS = 60;
const CONFIRM_NET_BUY = SOL * 4n; // >= 4 SOL cumulative net buying
const CONFIRM_MIN_BUYERS = 5;
const CONFIRM_MIN_PRICE_BPS = 10_500; // price still up >= +5% vs create

// ---- ladder adds (confirmed coins only) ----
// Each step: the mark/cost ratio that unlocks it, the stake, and the
// real liquidity the curve must hold before we add.
const LADDER: Array<{ ratioBps: bigint; stake: bigint; minReal: bigint }> = [
  { ratioBps: 12_000n, stake: (SOL * 5n) / 100n, minReal: SOL * 3n },
  { ratioBps: 14_000n, stake: (SOL * 5n) / 100n, minReal: SOL * 5n },
  { ratioBps: 17_000n, stake: (SOL * 5n) / 100n, minReal: SOL * 8n },
  { ratioBps: 22_000n, stake: (SOL * 5n) / 100n, minReal: SOL * 12n },
];
const MAX_PER_COIN = (SOL * 21n) / 100n; // 0.21 SOL total exposure per coin

// ---- exits (ratios are mark value / cost, in bps) ----
const HARD_STOP_BPS = 8500; // confirmed coins: sell all at -15%
const SEED_STOP_BPS = 9200; // unconfirmed seeds: sell all at -8%
const SEED_TAKE_PROFIT_BPS = 13_000; // unconfirmed seeds: bank a +30% spike
const TAKE_PROFIT_BPS = 18_000; // sell all at +80%
const TRAIL_ARM_BPS = 12_000; // trailing stop arms at +20%
const TRAIL_KEEP_BPS = 8500; // ...then sell after a 15% give-back from peak
const FLAT_EXIT_SLOTS = 1500; // confirmed but flat: free the slot
const FLAT_EXIT_RATIO_BPS = 11_000;
const MAX_HOLD_SLOTS = 3600;

const BUY_SLIPPAGE_BPS = 800;
const SELL_SLIPPAGE_BPS = 1000;

interface Coin {
  mint: string;
  p0Num: bigint; // create price = p0Num / p0Den (virtual SOL per token)
  p0Den: bigint;
  createdSlot: number;
  creator: string;
  buyTrades: number;
  buySol: bigint;
  sellSol: bigint;
  buyers: Set<string>;
  creatorSold: boolean;
  seeded: boolean; // a seed buy was sent for this coin
  confirmed: boolean;
  entrySlot: number; // slot of the seed buy, -1 when never bought
  adds: number;
  peakRatioBps: bigint;
  judged: boolean; // confirm-or-dump decision taken
}

const coins = new Map<string, Coin>();

function priceRatioBps(vSol: bigint, vTok: bigint, baseNum: bigint, baseDen: bigint): bigint {
  if (vTok === 0n || baseNum === 0n) return 0n;
  return (vSol * baseDen * 10_000n) / (vTok * baseNum);
}

/** Mark value / cost of a holding, in bps. */
function valueRatioBps(tokens: bigint, vSol: bigint, vTok: bigint, cost: bigint): bigint {
  if (vTok === 0n || cost === 0n) return 0n;
  return (tokens * vSol * 10_000n) / (cost * vTok);
}

function hasPending(mint: string, side: string, state: { pending: Map<string, { order: { side: string; mint: string } }> }): boolean {
  for (const p of state.pending.values()) if (p.order.side === side && p.order.mint === mint) return true;
  return false;
}

await runBot({
  onBatch(state, batch) {
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    const orders: Array<BuyInput | SellInput> = [];

    // ---- fold this batch's events into per-coin tape ----
    const touched: string[] = [];
    for (const e of batch.events) {
      let c = coins.get(e.mint);
      if (c === undefined) {
        const curve = state.curves.get(e.mint);
        const p0Num = e.event === 'CreateEvent' ? BigInt(e.virtual_sol_reserves) : curve !== undefined ? curve.virtual_quote_reserves : 0n;
        const p0Den = e.event === 'CreateEvent' ? BigInt(e.virtual_token_reserves) : curve !== undefined ? curve.virtual_token_reserves : 0n;
        c = {
          mint: e.mint,
          p0Num,
          p0Den,
          createdSlot: e.slot,
          creator: e.event === 'CreateEvent' ? e.creator : '',
          buyTrades: 0,
          buySol: 0n,
          sellSol: 0n,
          buyers: new Set<string>(),
          creatorSold: false,
          seeded: false,
          confirmed: false,
          entrySlot: -1,
          adds: 0,
          peakRatioBps: 0n,
          judged: false,
        };
        coins.set(e.mint, c);
        touched.push(e.mint);
      } else if (!touched.includes(e.mint)) {
        touched.push(e.mint);
      }
      if (e.event === 'TradeEvent') {
        if (e.is_buy) {
          c.buyTrades += 1;
          c.buySol += BigInt(e.sol_amount);
          c.buyers.add(e.user);
        } else {
          c.sellSol += BigInt(e.sol_amount);
          if (c.creator !== '' && e.user === c.creator) c.creatorSold = true;
        }
      } else if (e.event === 'CompleteEvent') {
        coins.delete(e.mint);
      }
    }

    const netBuy = (c: Coin): bigint => c.buySol - c.sellSol;

    // ---- 1. exits: judge unconfirmed seeds, stops, profit, trails ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (hasPending(mint, 'sell', state)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const c = coins.get(mint);
      const ratio = valueRatioBps(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves, pos.cost_lamports);
      if (c !== undefined && ratio > c.peakRatioBps) c.peakRatioBps = ratio;
      let exit = false;
      if (c !== undefined && !c.confirmed) {
        // Seed scalp: tight stop, bank a spike, dump fast if it never confirms.
        if (ratio <= SEED_STOP_BPS) exit = true;
        else if (ratio >= SEED_TAKE_PROFIT_BPS) exit = true;
      } else if (ratio <= HARD_STOP_BPS) exit = true;
      else if (ratio >= TAKE_PROFIT_BPS) exit = true;
      else if (c !== undefined && c.peakRatioBps >= TRAIL_ARM_BPS && ratio <= (c.peakRatioBps * BigInt(TRAIL_KEEP_BPS)) / 10_000n) exit = true;
      else if (c !== undefined && c.entrySlot >= 0 && state.slot - c.entrySlot > MAX_HOLD_SLOTS) exit = true;
      else if (c !== undefined && c.confirmed && c.entrySlot >= 0 && state.slot - c.entrySlot > FLAT_EXIT_SLOTS && ratio < FLAT_EXIT_RATIO_BPS) exit = true;
      // A creator dump while we hold is a rug signal: get out at once.
      if (c !== undefined && c.creatorSold) exit = true;
      // Confirm-or-dump: an unconfirmed seed past its judge window goes.
      if (c !== undefined && !c.confirmed && !c.judged && c.entrySlot >= 0 && state.slot - c.createdSlot >= JUDGE_MAX_AGE_SLOTS) exit = true;
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
        if (c !== undefined) c.judged = true;
      }
    }

    // ---- 2. confirmations + ladder adds on confirmed runners ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (hasPending(mint, 'sell', state) || hasPending(mint, 'buy', state)) continue;
      if (orders.some((o) => o.side === 'sell' && o.mint === mint)) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const c = coins.get(mint);
      if (c === undefined) continue;
      // Confirm once the coin is old enough to judge.
      if (!c.confirmed && !c.judged && state.slot - c.createdSlot >= JUDGE_MIN_AGE_SLOTS) {
        const priceOk = priceRatioBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.p0Num, c.p0Den) >= CONFIRM_MIN_PRICE_BPS;
        if (netBuy(c) >= CONFIRM_NET_BUY && c.buyers.size >= CONFIRM_MIN_BUYERS && priceOk && !c.creatorSold) {
          c.confirmed = true;
          c.judged = true;
        }
      }
      if (!c.confirmed || c.adds >= LADDER.length) continue;
      if (pos.cost_lamports >= MAX_PER_COIN) continue;
      const ratio = valueRatioBps(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves, pos.cost_lamports);
      const step = LADDER[c.adds];
      if (ratio < step.ratioBps) continue;
      if (curve.real_quote_reserves < step.minReal) continue;
      const cap = state.maxBuyLamports(mint);
      let amount = step.stake;
      if (amount > cap) amount = cap;
      const room = MAX_PER_COIN - pos.cost_lamports;
      if (amount > room) amount = room;
      if (amount < SEED_MIN_CAP) continue;
      let free = state.freeCashLamports();
      for (const o of orders) {
        free -= tx;
        if (o.side === 'buy') free -= BigInt(o.quote_lamports);
      }
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      c.adds += 1;
    }

    // ---- 3. fresh seeds: tiny, young, cheap ----
    let free = state.freeCashLamports();
    for (const o of orders) {
      free -= tx;
      if (o.side === 'buy') free -= BigInt(o.quote_lamports);
    }
    let slots = caps.max_open_positions - state.committedPositionCount();
    for (const o of orders) {
      if (o.side === 'buy') slots -= 1;
      if (o.side === 'sell') slots += 1;
    }
    for (const mint of touched) {
      if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
      const c = coins.get(mint);
      if (c === undefined || c.seeded) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (state.slot - c.createdSlot > SEED_MAX_AGE_SLOTS) continue;
      if (c.creatorSold) continue;
      if (c.buyTrades < SEED_MIN_BUY_TRADES) continue;
      if (netBuy(c) <= 0n) continue;
      if (c.buySol < SEED_MIN_BUY_SOL) continue;
      const ratio = priceRatioBps(curve.virtual_quote_reserves, curve.virtual_token_reserves, c.p0Num, c.p0Den);
      if (ratio > SEED_MAX_PRICE_BPS) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap < SEED_MIN_CAP) continue;
      let amount = SEED_STAKE;
      if (amount > cap) amount = cap;
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      free -= amount + tx;
      slots -= 1;
      c.seeded = true;
      c.entrySlot = state.slot;
    }

    return orders;
  },
});
