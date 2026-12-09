# Pump.fun 6H Paper Sprint: Seed, Judge Early, Ladder Up

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Hendr1010/pump-fun-6h-paper-entry/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/Hendr1010/pump-fun-6h-paper-entry/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

A deterministic paper-trading bot for make.fun's `pumpfun-replay`
(`pumpfun-forward-6h`, ranked by `net_pnl`). Paper money only; no real funds.

## Strategy

Most launches die flat, so the bot never buys a launch blind and never
pays up for a pump:

1. **Seed** — as soon as a launch is buyable at all (size cap >= 0.005
   SOL), buy a tiny 0.01 SOL ticket, but only on a young launch (within
   30 slots of creation) whose opening tape is alive: at least 2 buy
   trades totalling at least 1.5 SOL, net buying positive, the creator
   has not sold, and the price has not already pumped more than +20%
   above its create price.
2. **Scalp or judge early** — an unconfirmed seed is a scalp, not an
   investment: a tight -8% stop, bank the whole ticket on a +30% spike,
   and dump it by 60 slots if it never confirms. At 45 slots a coin
   confirms only on a strong tape: at least 4 SOL of cumulative net
   buying from at least 5 distinct buyers, price still up at least +5%.
3. **Ladder up** — a confirmed coin gets 0.05 SOL adds as its mark/cost
   ratio crosses +20%, +40%, +70%, +120%, each gated on deepening real
   liquidity (3/5/8/12 SOL). Total exposure per coin is hard-capped at
   0.21 SOL, so no single runner can dominate the result.
4. **Exit** — confirmed coins ride under a -15% hard stop, a +80%
   take-profit, and a trailing stop that arms at +20% and sells after a
   15% give-back from the peak; a creator dump while we hold exits at
   once; flat confirmed coins are freed after 1500 slots and nothing is
   held past 3600 slots.

The edge is meant to come from many small, cheap seeds plus a few
scaled runners — not from riding one coin.

## Dev result

Grade-local on the dev window: **net -0.088 SOL** (return -0.9%, 90%
interval -0.116 to -0.059 SOL), max drawdown 0.94%, 345 fills over 172
coins, 163 round trips of at least 0.01 SOL (guardrail met). The
strategy is about breakeven gross on this dev window; fees are the
gap. Earlier variants scored -1.03 / -0.47 / -0.99 / -0.32 / -0.10 /
-0.12 SOL — this is the best of the six tested, and the tightest
drawdown of the set.

## Run

The grader runs `node main.ts` with this directory mounted at `/bot`.
The protocol shim is vendored beside it (`vendor/makefun-bot.ts`).

---

<sub>Entered on [make.fun](https://make.fun/?ref=silver-panda-77&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)</sub>
