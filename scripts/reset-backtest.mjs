/**
 * Walk-forward backtest for the RESET CALL / RESET PUT engine.
 *
 * Replays the exact evaluateResetMarket() used by the app over cached real
 * Deriv tick history (scripts/.cache/reset-ticks.json, fetched through the
 * app's own market gateway). Each evaluated tick becomes one 5-tick contract:
 *   model A: simple exit-vs-entry (Rise/Fall proxy)
 *   model B: exit-vs-entry and the reset barrier (k * ATR7) never touched
 *
 * Run: node --experimental-strip-types scripts/reset-backtest.mjs
 */
import { readFileSync } from 'node:fs';
import { evaluateResetMarket } from '../src/services/digit-analyser/reset-strategy.ts';

const CACHE = process.env.RESET_BT_CACHE || new URL('./.cache/reset-ticks.json', import.meta.url);
const WARMUP = Number(process.env.RESET_BT_WARMUP || 500);
const STEP = Number(process.env.RESET_BT_STEP || 3);
const DURATION = 5;
const PAYOUT = Number(process.env.RESET_BT_PAYOUT || 0.92);
const BARRIER_K = Number(process.env.RESET_BT_BARRIER_K || 2);
/** Real 5-tick Reset profit per unit stake (quote: 1.61x payout → 0.61). */
const RESET_PROFIT = Number(process.env.RESET_BT_PROFIT || 0.61);
/** The broker resets the barrier once, at this tick after entry. */
const RESET_AT = 2;

const cache = JSON.parse(readFileSync(CACHE, 'utf8'));
const markets = cache.markets;

const confidenceBucket = confidence => {
    if (confidence >= 90) return '90-100';
    if (confidence >= 80) return '80-89';
    if (confidence >= 70) return '70-79';
    if (confidence >= 60) return '60-69';
    if (confidence >= 50) return '50-59';
    return '<50';
};

const band = confidence => (confidence >= 80 ? 'execute(>=80)' : confidence >= 65 ? 'wait(65-79)' : 'reject(<65)');
const empty = () => ({ n: 0, win_a: 0, win_b: 0, win_r: 0, profit_a: 0, profit_b: 0, profit_r: 0 });

const totals = new Map();
const buckets = new Map();
const perSymbol = new Map();

for (const [symbol, data] of Object.entries(markets)) {
    const quotes = data.prices;
    const epochs = data.times;
    const n = quotes.length;
    const symbolStats = { evaluated: 0, p80: 0, p65: 0 };
    for (let i = WARMUP; i <= n - DURATION - 1; i += STEP) {
        const window = quotes.slice(0, i + 1);
        const last_epoch = epochs[i] ?? null;
        const now = last_epoch ? last_epoch * 1000 + 1000 : Date.now();
        for (const contract of ['RESETCALL', 'RESETPUT']) {
            const ev = evaluateResetMarket({
                symbol,
                market_name: symbol,
                contract,
                prices: window,
                last_epoch,
                now,
            });
            if (!ev.indicators) continue;
            symbolStats.evaluated++;
            if (ev.confidence >= 80) symbolStats.p80++;
            if (ev.confidence >= 65) symbolStats.p65++;

            const entry = quotes[i];
            const exit = quotes[i + DURATION];
            const atr = ev.indicators.atr7;
            const path = quotes.slice(i + 1, i + DURATION + 1);
            const up = contract === 'RESETCALL';
            const win_a = up ? exit > entry : exit < entry;
            const barrier = up ? entry - BARRIER_K * atr : entry + BARRIER_K * atr;
            const win_b = up ? win_a && Math.min(...path) > barrier : win_a && Math.max(...path) < barrier;
            // Real Reset contract: the barrier resets once, to the tick at
            // entry + 2, but only when that tick is worse for the buyer.
            const reset_spot = quotes[i + RESET_AT];
            const reset_barrier = up ? Math.min(entry, reset_spot) : Math.max(entry, reset_spot);
            const win_r = up ? exit > reset_barrier : exit < reset_barrier;

            const key = band(ev.confidence);
            if (!totals.has(key)) totals.set(key, empty());
            const t = totals.get(key);
            t.n++;
            t.win_a += win_a ? 1 : 0;
            t.win_b += win_b ? 1 : 0;
            t.win_r += win_r ? 1 : 0;
            t.profit_a += win_a ? PAYOUT : -1;
            t.profit_b += win_b ? PAYOUT : -1;
            t.profit_r += win_r ? RESET_PROFIT : -1;

            const bkey = confidenceBucket(ev.confidence);
            if (!buckets.has(bkey)) buckets.set(bkey, empty());
            const b = buckets.get(bkey);
            b.n++;
            b.win_a += win_a ? 1 : 0;
            b.win_b += win_b ? 1 : 0;
            b.win_r += win_r ? 1 : 0;
            b.profit_a += win_a ? PAYOUT : -1;
            b.profit_b += win_b ? PAYOUT : -1;
            b.profit_r += win_r ? RESET_PROFIT : -1;
        }
    }
    perSymbol.set(symbol, symbolStats);
}

const pct = value => `${(value * 100).toFixed(1)}%`;
const evt = (profit, n) => (n ? (profit / n).toFixed(3) : '—');
const order = ['execute(>=80)', 'wait(65-79)', 'reject(<65)'];

console.log(`markets=${Object.keys(markets).length} payout=${PAYOUT}/${RESET_PROFIT} barrier=${BARRIER_K}xATR7 step=${STEP}`);
console.log('\n=== pooled by decision band ===');
for (const key of order) {
    const t = totals.get(key);
    if (!t) {
        console.log(`${key}: none`);
        continue;
    }
    console.log(
        `${key.padEnd(14)} n=${String(t.n).padStart(6)} · winA ${pct(t.win_a / t.n)} · winB ${pct(
            t.win_b / t.n
        )} · winRESET ${pct(t.win_r / t.n)} · EV_A ${evt(t.profit_a, t.n)} · EV_RESET ${evt(t.profit_r, t.n)}`
    );
}
console.log(`break-even: model A ${pct(1 / (1 + PAYOUT))} · reset ${pct(1 / (1 + RESET_PROFIT))}`);

console.log('\n=== calibration by confidence bucket ===');
for (const key of ['<50', '50-59', '60-69', '70-79', '80-89', '90-100']) {
    const b = buckets.get(key);
    if (!b) continue;
    console.log(
        `${key.padEnd(7)} n=${String(b.n).padStart(6)} · winA ${pct(b.win_a / b.n)} · winRESET ${pct(
            b.win_r / b.n
        )} · EV_RESET ${evt(b.profit_r, b.n)}`
    );
}

console.log('\n=== per market ===');
let avg80 = 0;
let avg65 = 0;
for (const [symbol, s] of [...perSymbol.entries()].sort()) {
    if (!s.evaluated) continue;
    const p80 = s.p80 / s.evaluated;
    const p65 = s.p65 / s.evaluated;
    avg80 += p80;
    avg65 += p65;
    console.log(`${symbol.padEnd(9)} evals=${String(s.evaluated).padStart(5)} · P(conf>=80)=${pct(p80)} · P(conf>=65)=${pct(p65)}`);
}
const count = [...perSymbol.values()].filter(s => s.evaluated).length;
avg80 /= count;
avg65 /= count;
console.log(`\naverage per market: P(>=80)=${pct(avg80)} · P(>=65)=${pct(avg65)}`);
for (const universe of [13, 19]) {
    console.log(
        `P(scan of ${universe} markets has >=80) ≈ ${pct(1 - Math.pow(1 - avg80, universe))} · >=65 ≈ ${pct(
            1 - Math.pow(1 - avg65, universe)
        )}`
    );
}
