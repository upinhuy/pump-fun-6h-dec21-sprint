// Pump.fun 6H Paper Sprint (Dec 21) — deterministic momentum breakout bot.
//
// Strategy, in plain words: snipe every new pump.fun coin within its first
// few trades (the pump happens there — median coin is already +58% by trade
// 5), buy a fixed 0.1 SOL once per coin, newest coins first, then exit on
// take-profit, stop-loss, a trailing stop off the peak, or a maximum hold.
// Each coin is bought at most once: re-buys starve new coins of the 5 slots
// and concentrate the book, and the judge's minimum bar needs 20 distinct
// coins with a round trip each. Everything is deterministic: no clock, no
// environment, no randomness — decisions depend only on the event stream
// the harness sends.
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
  // Entry mode: 'breakout' buys a rise above the rolling low; 'dip' buys a
  // pullback below the rolling high.
  mode: 'sniper',
  // Entry: price must rise this far (bps) above its rolling low (breakout).
  entryRiseBps: 2000,
  // Entry: price must fall this far (bps) below its rolling high (dip).
  dipBps: 2000,
  // Minimum high/low spread inside the window (bps) for a dip entry.
  dipSpreadBps: 1500,
  // Rolling-low window, in trades per coin.
  lookbackTrades: 12,
  // Minimum trades seen on a coin before it may be bought.
  minTrades: 2,
  // Minimum real SOL reserve (lamports) before a coin may be bought.
  minRealReserveLamports: 1_000_000_000n,
  // Fixed buy size in SOL (lamports); capped by the 1%-of-reserve rule and cash.
  buyLamports: 100_000_000n,
  // Minimum buy size; smaller buys are skipped (keeps every round trip >= 0.01 SOL).
  minBuyLamports: 20_000_000n,
  // Take profit, in bps above average entry cost.
  takeProfitBps: 6000,
  // Stop loss, in bps below average entry cost.
  stopLossBps: 2000,
  // Trailing stop: sell when PnL falls this far (bps) below its peak since entry.
  trailDropBps: 3000,
  // Maximum hold, in trades seen on the coin after entry; then exit at market.
  maxHoldTrades: 100,
  // Cooldown after a sell, in trades, before the same coin may be bought again.
  cooldownTrades: 30,
  // Slippage allowance on fills, in bps.
  slippageBps: 1000,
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
  /** Highest price in the buffer. */
  high: number;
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

// Coins already bought once this run: never re-buy the same coin. Re-buys
// starve new coins of the 5 slots and concentrate the book in a few names;
// the judge's minimum bar needs 20 distinct coins with a round trip each,
// so breadth is bought once per coin only.
const boughtOnce = new Set<string>();

function trackFor(mint: string): Track {
  let t = tracks.get(mint);
  if (t === undefined) {
    t = { prices: [], low: Number.POSITIVE_INFINITY, high: 0, trades: 0, entryPrice: 0, peakPnlBps: 0, entryTrades: 0, cooldownUntil: 0 };
    tracks.set(mint, t);
  }
  return t;
}

function pushPrice(t: Track, price: number): void {
  t.trades += 1;
  t.prices.push(price);
  if (t.prices.length > P.lookbackTrades) t.prices.shift();
  let low = Number.POSITIVE_INFINITY;
  let high = 0;
  for (const p of t.prices) { if (p < low) low = p; if (p > high) high = p; }
  t.low = low;
  t.high = high;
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
      // Newest coins first: the pump happens in a coin's first few trades,
      // so a slot must go to the freshest candidate, not the oldest name
      // still sitting in the map.
      for (const [mint, curve] of [...state.curves].reverse()) {
        if (slots <= 0) break;
        if (curve.complete) continue;
        if (state.positions.has(mint)) continue;
        if (boughtOnce.has(mint)) continue;
        const t = tracks.get(mint);
        if (t === undefined) continue;
        if (t.trades < P.minTrades) continue;
        if (t.trades < t.cooldownUntil) continue;
        if (P.mode !== 'sniper' && t.prices.length < P.lookbackTrades) continue;
        if (curve.real_quote_reserves < P.minRealReserveLamports) continue;
        // Pending buy on this mint already? Skip — one entry per coin at a time.
        let pendingBuy = false;
        for (const p of state.pending.values()) {
          if (p.order.side === 'buy' && p.order.mint === mint) { pendingBuy = true; break; }
        }
        if (pendingBuy) continue;
        const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (price <= 0 || t.low === Number.POSITIVE_INFINITY) continue;
        if (P.mode === 'sniper') {
          // Sniper: buy as soon as the coin has a few trades and real
          // liquidity (minTrades / minRealReserveLamports already checked
          // above); the pump happens in the first few trades, so there is
          // no price condition — speed is the edge.
        } else if (P.mode === 'breakout') {
          // Breakout: price at least entryRiseBps above its recent low.
          if (price * 10000 < t.low * (10000 + P.entryRiseBps)) continue;
        } else {
          // Dip: price at least dipBps below its recent high, after a real move.
          if (t.high * 10000 < t.low * (10000 + P.dipSpreadBps)) continue;
          if (price * 10000 > t.high * (10000 - P.dipBps)) continue;
        }
        // Size: fixed size, capped by the 1%-of-real-reserve rule and by cash.
        const cap = state.maxBuyLamports(mint);
        let size = P.buyLamports;
        if (size > cap) size = cap;
        const affordable = freeCash - feeBuffer;
        if (size > affordable) size = affordable;
        if (size < P.minBuyLamports) continue;
        out.push({ side: 'buy', mint, quote_lamports: size, max_slippage_bps: P.slippageBps });
        boughtOnce.add(mint);
        freeCash -= size + state.txFeeLamports();
        slots -= 1;
      }
    }

    return out;
  },
});
