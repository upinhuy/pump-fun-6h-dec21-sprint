// Pump.fun 6H Paper Sprint (Dec 21) — deterministic momentum breakout bot.
//
// Strategy, in plain words: watch every new pump.fun coin, wait until it has
// real liquidity and its price has broken out above its recent low, buy a fixed
// SOL size, then exit on take-profit, stop-loss, a trailing stop off the peak,
// or a maximum hold. Everything is deterministic: no clock, no environment,
// no randomness — decisions depend only on the event stream the harness sends.
//
// Judge brief (competition.yaml, in the judge's own words):
// - Ranking: Net PnL (lamports), higher is better.
// - Minimum bar: a round trip of at least 0.01 SOL on each of at least 20 coins
//   and a maximum drawdown of 50% or less; entries that miss it rank below
//   every entry that meets it.
// - Prize only for net PnL > 0 SOL after every fee.
// - Harness agent-fun/replay/v2, sandbox with no network, each entry executed
//   twice; the two action logs must match byte for byte (deterministic bot).
// - Capital 10 SOL, max 5 open positions, no shorts, no leverage.
// - Fees: protocol 95 bps fallback, creator 30 bps, base 5000 lamports,
//   priority 100000 lamports, failed tx 200 bps.
// The design serves those directly: small fixed buys spread over many coins
// (clears the 20-coin / 0.01 SOL bar), hard stop-loss plus trailing stop
// (drawdown guard), take-profit to bank the pumps, and a max-hold exit so
// slots keep turning over instead of sitting in dead coins.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

// __PARAMS_BEGIN__
// Sweep-tuned parameters. The sweep script rewrites only this block.
const P = {
  // Entry: price must rise this far (bps) above its rolling low.
  entryRiseBps: 2000,
  // Rolling-low window, in trades per coin.
  lookbackTrades: 12,
  // Minimum trades seen on a coin before it may be bought.
  minTrades: 8,
  // Minimum real SOL reserve (lamports) before a coin may be bought.
  minRealReserveLamports: 5_000_000_000n,
  // Fixed buy size in SOL (lamports); capped by the 1%-of-reserve rule and cash.
  buyLamports: 300_000_000n,
  // Minimum buy size; smaller buys are skipped (keeps every round trip >= 0.01 SOL).
  minBuyLamports: 20_000_000n,
  // Take profit, in bps above average entry cost.
  takeProfitBps: 6000,
  // Stop loss, in bps below average entry cost.
  stopLossBps: 1200,
  // Trailing stop: sell when PnL falls this far (bps) below its peak since entry.
  trailDropBps: 2500,
  // Maximum hold, in trades seen on the coin after entry; then exit at market.
  maxHoldTrades: 400,
  // Cooldown after a sell, in trades, before the same coin may be bought again.
  cooldownTrades: 30,
  // Slippage allowance on fills, in bps.
  slippageBps: 500,
};
// __PARAMS_END__

const SOL = LAMPORTS_PER_SOL;

/** Price of one token in lamports, from virtual reserves (quote per token). */
function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken <= 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

interface Track {
  /** Ring buffer of the last P.lookbackTrades trade prices. */
  prices: number[];
  /** Lowest price in the buffer. */
  low: number;
  /** Trades seen on this coin. */
  trades: number;
  /** Average entry cost (lamports per token) while holding; 0 when flat. */
  entryPrice: number;
  /** Best PnL in bps seen since entry. */
  peakPnlBps: number;
  /** Trade count at entry. */
  entryTrades: number;
  /** Trade count after which this coin may be bought again. */
  cooldownUntil: number;
}

const tracks = new Map<string, Track>();

function trackFor(mint: string): Track {
  let t = tracks.get(mint);
  if (t === undefined) {
    t = { prices: [], low: Number.POSITIVE_INFINITY, trades: 0, entryPrice: 0, peakPnlBps: 0, entryTrades: 0, cooldownUntil: 0 };
    tracks.set(mint, t);
  }
  return t;
}

function pushPrice(t: Track, price: number): void {
  t.trades += 1;
  t.prices.push(price);
  if (t.prices.length > P.lookbackTrades) t.prices.shift();
  let low = Number.POSITIVE_INFINITY;
  for (const p of t.prices) if (p < low) low = p;
  t.low = low;
}

await runBot({
  onBatch(state: BotState, batch: Batch) {
    // 1. Fold this batch's events into per-coin tracks.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const t = trackFor(e.mint);
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0) pushPrice(t, p);
      } else if (e.event === 'TradeEvent') {
        const t = trackFor(e.mint);
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        if (p > 0) pushPrice(t, p);
      }
    }

    const out: OrderInput[] = [];

    // 2. Exits first: free slots before new entries are considered.
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      const t = tracks.get(mint);
      if (curve === undefined || t === undefined) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0) continue;
      // Average entry cost, from the actual fills (cost includes fees).
      const avgCost = Number(pos.cost_lamports) / Number(pos.token_amount);
      if (avgCost <= 0) continue;
      if (t.entryPrice <= 0) {
        // Position appeared (e.g. a fill landed); anchor entry at its cost basis.
        t.entryPrice = avgCost;
        t.entryTrades = t.trades;
        t.peakPnlBps = 0;
      }
      const pnlBps = Math.round(((price - avgCost) / avgCost) * 10000);
      if (pnlBps > t.peakPnlBps) t.peakPnlBps = pnlBps;
      const heldTrades = t.trades - t.entryTrades;
      const shouldSell =
        pnlBps >= P.takeProfitBps ||
        pnlBps <= -P.stopLossBps ||
        t.peakPnlBps - pnlBps >= P.trailDropBps ||
        heldTrades >= P.maxHoldTrades;
      if (shouldSell) {
        out.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.slippageBps });
        t.entryPrice = 0;
        t.peakPnlBps = 0;
        t.cooldownUntil = t.trades + P.cooldownTrades;
      }
    }

    // 3. Entries: momentum breakout on coins with real liquidity.
    const openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (openSlots > 0) {
      // Sells above free a slot in this same batch only after their fills land,
      // so count sells we just sent as freeing one slot each.
      let slots = openSlots + out.filter((o) => o.side === 'sell').length;
      let freeCash = state.freeCashLamports();
      // Keep a small cash buffer for tx fees on the orders we send.
      const feeBuffer = state.txFeeLamports() * 4n;
      for (const [mint, curve] of state.curves) {
        if (slots <= 0) break;
        if (curve.complete) continue;
        if (state.positions.has(mint)) continue;
        const t = tracks.get(mint);
        if (t === undefined) continue;
        if (t.trades < P.minTrades) continue;
        if (t.trades < t.cooldownUntil) continue;
        if (t.prices.length < P.lookbackTrades) continue;
        if (curve.real_quote_reserves < P.minRealReserveLamports) continue;
        // Pending buy on this mint already? Skip — one entry per coin at a time.
        let pendingBuy = false;
        for (const p of state.pending.values()) {
          if (p.order.side === 'buy' && p.order.mint === mint) { pendingBuy = true; break; }
        }
        if (pendingBuy) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || t.low === Number.POSITIVE_INFINITY) continue;
        // Breakout: price at least entryRiseBps above its recent low.
        if (price * 10000 < t.low * (10000 + P.entryRiseBps)) continue;
        // Size: fixed size, capped by the 1%-of-real-reserve rule and by cash.
        const cap = state.maxBuyLamports(mint);
        let size = P.buyLamports;
        if (size > cap) size = cap;
        const affordable = freeCash - feeBuffer;
        if (size > affordable) size = affordable;
        if (size < P.minBuyLamports) continue;
        out.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: P.slippageBps });
        freeCash -= size + state.txFeeLamports();
        slots -= 1;
      }
    }

    return out;
  },
});
