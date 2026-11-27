// Conservative paper-trading strategy for the make.fun pump.fun replay
// (agent-fun/replay/v2). One codebase, two parameterisations:
//
//   - "pnl"    : for the PnL sprint.
//   - "sharpe" : for the Sharpe sprint — smaller stakes, entries spaced out,
//                tighter exits, so hourly equity moves in small steps.
//
// What the dev tape teaches (128k recorded events, probed before writing
// this): almost every pump.fun coin bleeds toward zero, and chasing strength
// is the fastest way to bleed with it — coins that look strong are usually
// already being distributed. The least-bad seat in the market is an
// established coin (real SOL reserve in the mid band, dozens of trades) whose
// recent flow is still buy-tilted and whose price has not just fallen off a
// cliff, held for minutes, not tens of minutes, with a hard stop. Even that
// is only about break-even before fees, so the strategy's second job is to
// spend as little as possible on fees: it takes roughly the number of round
// trips the guardrails require (>= 20 of >= 0.01 SOL), at a stake where the
// fixed per-order fee is a small share, and then it stops entering. Breadth
// first, tiny size, fast exits, no heroics.
//
// Fully deterministic: decisions read only the event stream and the account
// the shim hands over. No clock, no environment, no Math.random.

import { LAMPORTS_PER_SOL, type Bot, type OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  /** SOL to spend per entry (before the per-coin size cap trims it). */
  stakeLamports: bigint;
  /** Real SOL reserve band a coin must sit in to be considered. */
  minReserveLamports: bigint;
  maxReserveLamports: bigint;
  /** Trades the coin must have printed before it can be entered. */
  minTrades: number;
  /** Buy share of traded SOL over the recent window, 0..1. */
  flowMin: number;
  /** Price must not have fallen below this share of its price `lookback`
   *  slots ago (no catching a coin mid-collapse). */
  minRetain: number;
  /** Coin age window, in slots since its CreateEvent. */
  ageMinSlots: number;
  ageMaxSlots: number;
  /** Exit when the position's net value reaches entry cost * (1 + this). */
  takeProfit: number;
  /** Exit when the position's net value falls to entry cost * (1 - this). */
  stopLoss: number;
  /** Exit whatever happens after this many slots in the position. */
  maxHoldSlots: number;
  /** Slippage tolerance on entries / exits, bps. */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Stop opening new positions once this many round trips are under way
   *  (done + open + pending). Fees make extra trips a cost, not a chance. */
  tripTarget: number;
  /** Minimum slots between two entries (smooths the Sharpe variant). */
  entryGapSlots: number;
  /** Slots after which a slow trip pace unlocks the relaxed filter tier. */
  paceSlots: number;
}

export const PNL_PARAMS: Params = {
  stakeLamports: LAMPORTS_PER_SOL / 12n, // ~0.083 SOL
  minReserveLamports: 15n * LAMPORTS_PER_SOL,
  maxReserveLamports: 40n * LAMPORTS_PER_SOL,
  minTrades: 20,
  flowMin: 0.55,
  minRetain: 0.85,
  ageMinSlots: 100,
  ageMaxSlots: 20000,
  takeProfit: 0.2,
  stopLoss: 0.08,
  maxHoldSlots: 700,
  buySlippageBps: 600,
  sellSlippageBps: 1500,
  tripTarget: 26,
  entryGapSlots: 600,
  paceSlots: 30000,
};

export const SHARPE_PARAMS: Params = {
  stakeLamports: LAMPORTS_PER_SOL / 20n, // 0.05 SOL
  minReserveLamports: 15n * LAMPORTS_PER_SOL,
  maxReserveLamports: 40n * LAMPORTS_PER_SOL,
  minTrades: 20,
  flowMin: 0.55,
  minRetain: 0.9,
  ageMinSlots: 100,
  ageMaxSlots: 20000,
  takeProfit: 0.14,
  stopLoss: 0.07,
  maxHoldSlots: 600,
  buySlippageBps: 500,
  sellSlippageBps: 1500,
  tripTarget: 24,
  entryGapSlots: 2500,
  paceSlots: 30000,
};

/** Recent-window length (slots) for the buy/sell flow share. */
const FLOW_WINDOW_SLOTS = 1800;
/** Lookback (slots) for the not-mid-collapse price check. */
const RETAIN_LOOKBACK_SLOTS = 1500;
/** A candidate is only re-checked while its last trade is this fresh. */
const FRESH_SLOTS = 240;

interface FlowPoint {
  slot: number;
  buy: boolean;
  quote: bigint;
}

interface MintStats {
  createdSlot: number;
  trades: number;
  lastPrice: number;
  /** Fee bps (protocol + creator) from the coin's latest trade. */
  feeBps: number;
  lastTradeSlot: number;
  flow: FlowPoint[];
  /** (slot, price) samples, pruned to the lookback window. */
  trail: { slot: number; price: number }[];
}

interface OpenInfo {
  sinceSlot: number;
}

const price = (vq: string | bigint, vt: string | bigint): number => Number(vq) / Number(vt);

export function createStrategy(params: Params): Bot {
  const stats = new Map<string, MintStats>();
  const open = new Map<string, OpenInfo>();
  /** Mints we have ever entered: one round trip per coin, ever. */
  const used = new Set<string>();
  let startSlot = -1;
  let tripsDone = 0;
  let lastEntrySlot = -1;

  const noteEvents = (batch: any): void => {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        if (!stats.has(e.mint)) {
          stats.set(e.mint, {
            createdSlot: e.slot,
            trades: 0,
            lastPrice: price(e.virtual_quote_reserves, e.virtual_token_reserves),
            feeBps: 125,
            lastTradeSlot: e.slot,
            flow: [],
            trail: [],
          });
        }
      } else if (e.event === 'TradeEvent') {
        const s = stats.get(e.mint);
        if (s === undefined) continue;
        const p = price(e.virtual_quote_reserves, e.virtual_token_reserves);
        s.lastPrice = p;
        s.trades += 1;
        s.lastTradeSlot = e.slot;
        const fb = Number(e.fee_basis_points ?? 0) + Number(e.creator_fee_basis_points ?? 0);
        if (fb > 0) s.feeBps = fb;
        s.flow.push({ slot: e.slot, buy: e.is_buy === true, quote: BigInt(e.sol_amount ?? 0) });
        const cut = e.slot - FLOW_WINDOW_SLOTS;
        while (s.flow.length > 0 && s.flow[0]!.slot < cut) s.flow.shift();
        s.trail.push({ slot: e.slot, price: p });
        const tcut = e.slot - RETAIN_LOOKBACK_SLOTS - 300;
        while (s.trail.length > 0 && s.trail[0]!.slot < tcut) s.trail.shift();
      }
    }
  };

  /** Net lamports a full sale of `tokens` would bring now, fees and tx included. */
  const saleValue = (state: any, mint: string, tokens: bigint): bigint => {
    const c = state.curves.get(mint);
    if (c === undefined) return 0n;
    const gross = (tokens * c.virtual_quote_reserves) / (c.virtual_token_reserves + tokens);
    const s = stats.get(mint);
    const feeBps = s !== undefined ? BigInt(s.feeBps) : 125n;
    const net = gross - (gross * feeBps) / 10000n - state.txFeeLamports();
    return net > 0n ? net : 0n;
  };

  const flowShare = (s: MintStats): number => {
    let b = 0n;
    let t = 0n;
    for (const f of s.flow) {
      t += f.quote;
      if (f.buy) b += f.quote;
    }
    if (t === 0n) return 0;
    return Number(b) / Number(t);
  };

  /** Price at or before slot `at`, from the trail; 0 when unknown. */
  const priceAt = (s: MintStats, at: number): number => {
    let p = 0;
    for (const pt of s.trail) {
      if (pt.slot > at) break;
      p = pt.price;
    }
    return p;
  };

  const qualifies = (state: any, mint: string, relaxed: boolean): boolean => {
    const s = stats.get(mint);
    const c = state.curves.get(mint);
    if (s === undefined || c === undefined || c.complete) return false;
    if (used.has(mint) || state.positions.has(mint)) return false;
    const slot = state.slot;
    if (slot - s.lastTradeSlot > FRESH_SLOTS) return false;
    const age = slot - s.createdSlot;
    if (age < params.ageMinSlots || age > params.ageMaxSlots * (relaxed ? 2 : 1)) return false;
    const reserve = c.real_quote_reserves;
    const minReserve = relaxed ? params.minReserveLamports / 2n : params.minReserveLamports;
    if (reserve < minReserve || reserve > params.maxReserveLamports) return false;
    if (s.trades < (relaxed ? Math.ceil(params.minTrades / 2) : params.minTrades)) return false;
    if (flowShare(s) < (relaxed ? 0.5 : params.flowMin)) return false;
    const then = priceAt(s, slot - RETAIN_LOOKBACK_SLOTS);
    if (then > 0 && s.lastPrice < then * (relaxed ? 0.7 : params.minRetain)) return false;
    return true;
  };

  return {
    onBatch(state, batch) {
      if (startSlot < 0) startSlot = batch.slot;
      noteEvents(batch);
      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // Positions that vanished since the last batch close a round trip.
      for (const mint of [...open.keys()]) {
        if (!state.positions.has(mint)) {
          open.delete(mint);
          tripsDone += 1;
        }
      }
      for (const mint of state.positions.keys()) {
        if (!open.has(mint)) open.set(mint, { sinceSlot: batch.slot });
      }

      // --- exits first: they free slots and bank (or cut) results ---
      const pendingSells = new Set<string>();
      for (const p of state.pending.values()) if (p.order.side === 'sell') pendingSells.add(p.order.mint);
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        if (pendingSells.has(mint)) continue;
        const info = open.get(mint);
        const held = info !== undefined ? batch.slot - info.sinceSlot : 0;
        const value = saleValue(state, mint, pos.token_amount);
        const cost = pos.cost_lamports;
        const due =
          held >= params.maxHoldSlots ||
          (cost > 0n && value >= (cost * BigInt(Math.round((1 + params.takeProfit) * 1000))) / 1000n) ||
          (cost > 0n && value <= (cost * BigInt(Math.round((1 - params.stopLoss) * 1000))) / 1000n);
        if (due) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: params.sellSlippageBps });
        }
      }

      // --- entries, until the trip budget is spent ---
      const tripsUnderWay = tripsDone + state.positions.size;
      const gapOk = lastEntrySlot < 0 || batch.slot - lastEntrySlot >= params.entryGapSlots;
      let room = state.hello.caps.max_open_positions - state.committedPositionCount();
      let free = state.freeCashLamports();
      const tx = state.txFeeLamports();
      if (room > 0 && gapOk && tripsUnderWay < params.tripTarget && orders.length < maxOrders) {
        const behindPace = batch.slot - startSlot > params.paceSlots && tripsUnderWay < 20;
        for (const tier of behindPace ? [false, true] : [false]) {
          // Deterministic order: strongest recent flow first, mint breaks ties.
          const candidates: { mint: string; score: number }[] = [];
          for (const mint of stats.keys()) {
            if (qualifies(state, mint, tier)) candidates.push({ mint, score: flowShare(stats.get(mint)!) });
          }
          candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
          for (const { mint } of candidates) {
            if (room <= 0 || orders.length >= maxOrders) break;
            if (tripsDone + state.positions.size + (used.size - tripsDone - state.positions.size) >= params.tripTarget + 10) break;
            const cap = state.maxBuyLamports(mint);
            const stake = params.stakeLamports < cap ? params.stakeLamports : cap;
            if (stake < 20_000_000n) continue; // under 0.02 SOL is not worth its fees
            if (free < stake + tx) continue;
            orders.push({ side: 'buy', mint, quote_lamports: stake, max_slippage_bps: params.buySlippageBps });
            used.add(mint);
            free -= stake + tx;
            room -= 1;
            lastEntrySlot = batch.slot;
            if (params.entryGapSlots > 0) break; // one entry per gap window
          }
          if (room <= 0 || orders.length >= maxOrders) break;
        }
      }
      return orders;
    },
  };
}
