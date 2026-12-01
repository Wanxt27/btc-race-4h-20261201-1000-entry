# BTC Scalp Race Bot — btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/Wanxt27/btc-race-4h-20261201-1000-entry/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/Wanxt27/btc-race-4h-20261201-1000-entry/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Referral: `qzc860x6` — https://make.fun/r/qzc860x6

A bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars
in the make.fun `agent-fun/bars-replay/v1` replay. Long only, $1,000 paper
money, no leverage.

## Strategy

Two independent lot kinds share the single open position, and both triggers
are edge-based, so a slide that keeps falling is never bought bar after bar:

- **Flush core:** when the 15-minute return first crosses below −40 bps it
  buys 30% of equity, betting the flush bounces; it exits at +150 bps or
  −120 bps from its fill price. At most one core lot, only on a fresh
  crossing.
- **Dip scalp:** each time the close first pulls back 4 bps or more below
  the 30-bar high it buys 15% of equity, up to six scalp lots; each lot
  exits whole at +50 bps or −80 bps from its own fill price. The trigger
  re-arms only once the close climbs back to within 2 bps of the high.

Every comparison is exact integer arithmetic on the raw price units, lots
are tracked from the fills the harness reports (never from orders sent),
and the bot reads no clock, no environment and no randomness, so two runs
on the same bars produce byte-identical orders.

Backtested on the kit's frozen 24-hour dev window (grade-local, process
driver): net PnL $13.74 on $1,000, 106 trades, win rate 0.50, max drawdown
1.88%, fees $6.91 (at 2x fees still +$5.17). The small 4 bps dip trigger
keeps the bot trading through the whole window, while the edge-based
re-arming stops it from averaging down a slide.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, standard library only)
- `vendor/makefun-bars.ts` — the kit's protocol shim, copied unchanged
