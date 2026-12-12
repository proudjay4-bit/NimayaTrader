/**
 * Conditional-edge search for RESET CALL / RESET PUT on cached real ticks.
 * For every evaluated tick we record the strategy checks plus a few extra
 * features and whether the real 5-tick Reset contract would have won
 * (barrier resets once, at entry + 2, to the worse spot for the buyer).
 *
 * Each group is reported on a time split: training (first 60% of each
 * market's ticks) and test (the remaining 40%).
 *
 * Run: node --experimental-strip-types scripts/reset-edge-analysis.mjs
 */
import { readFileSync } from 'node:fs';
import {
    evaluateResetMarket,
    emaSeries,
    rsiLast,
    atrLast,
} from '../src/services/digit-analyser/reset-strategy.ts';

const CACHE = process.env.RESET_BT_CACHE || new URL('./.cache/reset-ticks.json', import.meta.url);
const WARMUP = 500;
const STEP = 3;
const EXIT_AT = 5;
const RESET_AT = 2;

const cache = JSON.parse(readFileSync(CACHE, 'utf8'));

/** group key -> [trainStats, testStats] */
const groups = new Map();
const add = (key, part, win) => {
    if (!groups.has(key)) groups.set(key, [
        { n: 0, win: 0 },
        { n: 0, win: 0 },
    ]);
    const stat = groups.get(key)[part];
    stat.n++;
    stat.win += win ? 1 : 0;
};

const pct = v => (v === null ? '—' : `${(v * 100).toFixed(1)}%`);
const seg = (stat, min = 300) => (stat.n >= min ? pct(stat.win / stat.n) : `${pct(stat.win / Math.max(stat.n, 1))}(n=${stat.n})`);

for (const [symbol, data] of Object.entries(cache.markets)) {
    const quotes = data.prices;
    const epochs = data.times;
    const n = quotes.length;
    const split = Math.floor(n * 0.6);
    for (let i = WARMUP; i <= n - EXIT_AT - 1; i += STEP) {
        const part = i < split ? 0 : 1;
        const window = quotes.slice(0, i + 1);
        const last_epoch = epochs[i] ?? null;
        const now = last_epoch ? last_epoch * 1000 + 1000 : Date.now();
        const atr = atrLast(window, 7);
        if (!Number.isFinite(atr) || atr <= 0) continue;
        const ret5 = (quotes[i] - quotes[i - 5]) / atr;
        const ret20 = (quotes[i] - quotes[i - 20]) / atr;
        const ema = emaSeries(window, 13);
        const ema13 = ema[ema.length - 1];
        const ema13_prev = ema[ema.length - 6] ?? ema13;
        const ema_slope = (ema13 - ema13_prev) / atr;
        const rsi = rsiLast(window, 7);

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
            const up = contract === 'RESETCALL';
            const entry = quotes[i];
            const exit = quotes[i + EXIT_AT];
            const p2 = quotes[i + RESET_AT];
            const barrier = up ? Math.min(entry, p2) : Math.max(entry, p2);
            const win = up ? exit > barrier : exit < barrier;

            const conf = ev.confidence;
            const checks = Object.fromEntries(ev.checks.map(c => [c.key, c.score]));
            const adx = ev.indicators.adx7;
            const dir_ret5 = up ? ret5 : -ret5;
            const dir_ret20 = up ? ret20 : -ret20;
            const dir_slope = up ? ema_slope : -ema_slope;
            const rsi_dir = up ? rsi - 50 : 50 - rsi;

            add(`conf>=${conf >= 90 ? 90 : conf >= 80 ? 80 : conf >= 65 ? 65 : 0}`, part, win);
            add(`family:${/^stp/.test(symbol) ? 'step' : /^JD/.test(symbol) ? 'jump' : 'vol'}`, part, win);
            add(`adx:${adx >= 30 ? '>=30' : adx >= 20 ? '20-30' : '<20'}`, part, win);
            add(`di:${checks.adx >= 0.5 ? 'aligned' : 'against'}`, part, win);
            add(`ema:${checks.ema === 1 ? 'full' : checks.ema >= 0.5 ? 'half' : 'none'}`, part, win);
            add(`macd:${checks.macd >= 0.65 ? 'aligned' : 'flat'}`, part, win);
            add(`structure:${checks.price_action >= 0.6 ? 'match' : checks.price_action >= 0.2 ? 'mixed' : 'opposite'}`, part, win);
            add(`ret5z:${dir_ret5 >= 1 ? 'fav>1' : dir_ret5 <= -1 ? 'adv<-1' : 'mid'}`, part, win);
            add(`ret20z:${dir_ret20 >= 1.5 ? 'fav>1.5' : dir_ret20 <= -1.5 ? 'adv<-1.5' : 'mid'}`, part, win);
            add(`slopez:${dir_slope >= 0.05 ? 'fav' : dir_slope <= -0.05 ? 'adv' : 'flat'}`, part, win);
            add(`rsidir:${rsi_dir >= 10 ? 'strong' : rsi_dir <= -10 ? 'weak' : 'mid'}`, part, win);
            // Fade: bet the opposite side of the short-term move.
            add(`fade:${dir_ret5 <= -1 ? 'strong-against' : dir_ret5 >= 1 ? 'strong-with' : 'none'}`, part, win);
            add(`combo:${conf >= 80 && checks.ema === 1 && checks.macd >= 0.65 && checks.adx >= 0.5 ? 'all' : 'other'}`, part, win);
            add(`combo2:${conf >= 80 && dir_ret20 >= 1 ? 'trend+conf' : 'other'}`, part, win);
            add(`hour:${new Date((epochs[i] || 0) * 1000).getUTCHours()}`, part, win);
        }
    }
}

const rows = [...groups.entries()]
    .filter(([, s]) => s[0].n + s[1].n >= 600)
    .map(([key, [train, test]]) => ({
        key,
        train,
        test,
        combined: { n: train.n + test.n, win: train.win + test.win },
    }))
    .sort((a, b) => b.combined.win / b.combined.n - a.combined.win / a.combined.n);

console.log(`break-even win rate: 62.1% (payout 1.61x)`);
console.log('group'.padEnd(28), 'train'.padEnd(14), 'test'.padEnd(14), 'combined');
for (const row of rows) {
    console.log(
        row.key.padEnd(28),
        seg(row.train).padEnd(14),
        seg(row.test).padEnd(14),
        `${pct(row.combined.win / row.combined.n)} (n=${row.combined.n})`
    );
}
