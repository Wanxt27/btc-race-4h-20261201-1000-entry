// BTC scalp race bot — btc-race-4h-20261201-1000
//
// Trades CBBTC/USDC on 1-minute bars, long only, $1,000 paper money.
// Two independent lot kinds share the single open position:
//
//   - Flush core: when the 15-minute return first crosses below -40 bps it
//     buys 30% of equity, betting the flush bounces; it exits at +150 bps
//     or -120 bps from its fill price. One core lot at most, and only on a
//     fresh crossing, so a slide that stays below -40 bps is bought once.
//   - Dip scalp: each time the close first pulls back 4 bps or more below
//     the 30-bar high, it buys 15% of equity, up to six scalp lots; each lot
//     exits whole at +50 bps or -80 bps from its own fill price. The trigger
//     is edge-based: after a buy it re-arms only once the close has climbed
//     back to within 2 bps of the high, so a slide that keeps falling is
//     never bought bar after bar.
//
// Every comparison is exact integer arithmetic on the raw price units the
// replay sends (price scale 5), so no float ever decides an order. Lots are
// tracked from the fills the harness reports, never from orders sent, so a
// rejected order never opens or closes a lot. The bot reads no clock, no
// environment and no randomness: the same bars always produce the same
// orders.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
// 100 USDC in quote units (USDC has 6 decimals): the smallest buy, and the
// smallest sell unless it empties the position.
const MIN_NOTIONAL = 100_000_000n;
// The most a fill may move from the latest close, in bps. Ordinary bars move
// far less than this, so fills are almost never refused for slippage.
const MAX_SLIPPAGE_BPS = 150;

// Dip scalp parameters (all thresholds in bps).
const SCALP_HIGH_BARS = 30;
const SCALP_DIP_BPS = 4;
const SCALP_REARM_BPS = 2;
const SCALP_MAX_LOTS = 6;
const SCALP_TAKE_BPS = 50;
const SCALP_STOP_BPS = 80;

// Flush core parameters.
const CORE_FLUSH_BARS = 15;
const CORE_FLUSH_BPS = -40;
const CORE_TAKE_BPS = 150;
const CORE_STOP_BPS = 120;

type Kind = 'scalp' | 'core';

interface Lot {
  qty: bigint;
  entry: bigint;
  kind: Kind;
}

// Gain of a lot at a close, in bps, truncated toward zero (within 1 bp).
function gainBps(close: bigint, entry: bigint): bigint {
  return ((close - entry) * 10_000n) / entry;
}

const closes: bigint[] = [];
const lots: Lot[] = [];
// client_id -> kind, for buys whose fill has not arrived yet.
const pendingBuys = new Map<string, Kind>();
// client_id -> lots a sell order covers, in the order the fill drains them.
const pendingSells = new Map<string, Lot[]>();
// Edge-trigger state, carried across bars.
let scalpArmed = true;
let prevRet15 = 0n;

function scalpLots(): number {
  let n = 0;
  for (const lot of lots) if (lot.kind === 'scalp') n++;
  return n;
}

function coreOpen(): boolean {
  for (const lot of lots) if (lot.kind === 'core') return true;
  return false;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // A new bar for our symbol extends the close history.
    for (const bar of batch.bars) {
      if (bar.symbol === SYMBOL) closes.push(BigInt(bar.c));
    }

    // Reconcile the fills of the orders sent on the previous batch. Only a
    // fill opens or closes a lot; a rejection leaves the book untouched.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        const kind = pendingBuys.get(fill.client_id);
        pendingBuys.delete(fill.client_id);
        if (fill.status === 'filled' && kind !== undefined) {
          lots.push({ qty: BigInt(fill.qty), entry: BigInt(fill.price), kind });
        }
      } else {
        const covered = pendingSells.get(fill.client_id);
        pendingSells.delete(fill.client_id);
        if (fill.status === 'filled' && covered !== undefined) {
          let left = BigInt(fill.qty);
          for (const lot of covered) {
            if (left <= 0n) break;
            const take = lot.qty < left ? lot.qty : left;
            lot.qty -= take;
            left -= take;
          }
          for (let i = lots.length - 1; i >= 0; i--) {
            if (lots[i]!.qty <= 0n) lots.splice(i, 1);
          }
        }
      }
    }

    if (state.warmingUp) return [];
    const close = state.close(SYMBOL);
    if (close === null) return [];

    const orders: OrderInput[] = [];

    // Exits first: a lot whose take-profit or stop is hit is sold whole.
    // Exits take the whole bar; no new lot opens on a bar that sells.
    let selling: Lot[] = [];
    for (const lot of lots) {
      const gain = gainBps(close, lot.entry);
      const take = lot.kind === 'core' ? CORE_TAKE_BPS : SCALP_TAKE_BPS;
      const stop = lot.kind === 'core' ? CORE_STOP_BPS : SCALP_STOP_BPS;
      if (gain >= BigInt(take) || gain <= BigInt(-stop)) selling.push(lot);
    }
    if (selling.length > 0) {
      // A sell below the minimum notional is refused unless it empties the
      // position, so a too-small lot is sold together with everything else.
      const small = selling.some(
        (lot) => state.value(SYMBOL, lot.qty, close) < MIN_NOTIONAL,
      );
      if (small && selling.length < lots.length) selling = [...lots];
      for (const lot of selling) {
        const id = state.clientId();
        pendingSells.set(id, [lot]);
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: lot.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: id,
        });
      }
      return orders;
    }

    // Flush core: only when the 15-minute return first crosses below the
    // flush line, so a slide that stays below it is bought once.
    const ret15 =
      closes.length > CORE_FLUSH_BARS
        ? ((close - closes[closes.length - 1 - CORE_FLUSH_BARS]!) * 10_000n) /
          closes[closes.length - 1 - CORE_FLUSH_BARS]!
        : 0n;
    const coreCross = ret15 <= BigInt(CORE_FLUSH_BPS) && prevRet15 > BigInt(CORE_FLUSH_BPS);
    prevRet15 = ret15;
    if (!coreOpen() && coreCross) {
      const third = (state.equity * 3n) / 10n;
      const notional = third < state.cash ? third : state.cash;
      if (notional >= MIN_NOTIONAL) {
        const id = state.clientId();
        pendingBuys.set(id, 'core');
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: notional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: id,
        });
        return orders;
      }
    }

    // Dip scalp: only on a fresh pullback of at least 4 bps below the
    // 30-bar high. The trigger re-arms once the close climbs back to
    // within 2 bps of the high, so one pullback is bought once.
    let high = 0n;
    const start = closes.length - SCALP_HIGH_BARS > 0 ? closes.length - SCALP_HIGH_BARS : 0;
    for (let i = start; i < closes.length; i++) {
      if (closes[i]! > high) high = closes[i]!;
    }
    const dip = ((high - close) * 10_000n) / close;
    if (dip < BigInt(SCALP_REARM_BPS)) scalpArmed = true;
    if (scalpArmed && scalpLots() < SCALP_MAX_LOTS && dip >= BigInt(SCALP_DIP_BPS)) {
      const share = (state.equity * 15n) / 100n;
      const notional = share < state.cash ? share : state.cash;
      if (notional >= MIN_NOTIONAL) {
        const id = state.clientId();
        pendingBuys.set(id, 'scalp');
        scalpArmed = false;
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: notional,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
          client_id: id,
        });
      }
    }

    return orders;
  },
});
