// Tidepool Crypto Desk — steady tide-scaled spot crypto bot for the
// predicted.gg seven-day race (make.fun predicted-crypto-week-02).
//
// Scoring is annualized MPPM(gamma=10) over UTC day splits: it marks
// down large swings and rewards steady risk-adjusted return, and paid
// places must beat cash par. So this desk trades SMALL and STEADY:
// five spot sleeves (BTC/ETH/SOL/HYPE/LINK), each sized by trend
// strength ("tide"), total exposure capped, hard equity guard, and a
// split-day lock that flattens and halts once a day's move is banked
// or the day's loss budget is spent. No leverage, no perps, no
// funding, no liquidation path — spot only, paid in full.
//
// Signal per sleeve, from predicted.gg hourly price points:
//   tide = EMA(12h) vs EMA(48h) spread, confirmed by 24h return.
//   target weight = 4.5% of equity at full tide, scaled linearly to
//   zero as the spread fades; negative tide = flat.
// Risk rails:
//   - total spot exposure <= 18% of equity; one order <= 5% equity
//     (venue cap is 25%); min rebalance band 1.2% of equity.
//   - sleeve stop: -4% from average cost exits + 12h cooldown.
//   - trailing exit: after +4% unrealized, exit on -3.5% from peak.
//   - day lock: day equity move >= +0.55% or <= -0.55% flattens all
//     sleeves and halts new entries until the next UTC day.
// Every race order is tagged mf1.<commit8>.<n> (RACE_COMMIT8 env).
// The API key comes from CT_API_KEY or a private file path in
// CT_KEY_FILE; it is never logged and never enters the repository.
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const API = process.env.PREDICTED_API || "https://api.predicted.gg";
const COMMIT8 = process.env.RACE_COMMIT8 || "00000000";
const POLL_MS = Number(process.env.POLL_MS || 900000);
const STATE_PATH = process.env.BOT_STATE || new URL("./bot-state.json", import.meta.url).pathname;
const SLEEVES = ["BTC-USD", "ETH-USD", "SOL-USD", "HYPE-USD", "LINK-USD"];
const MAX_SLEEVE_W = 0.045, MAX_TOTAL_W = 0.18, BAND_W = 0.012;
const MIN_NOTIONAL = 250, STOP_PCT = -0.04, TRAIL_ARM = 0.04, TRAIL_PCT = 0.035;
const DAY_LOCK = 0.0055;

export function ema(values, period) {
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}
// Tide in [-1, 1]: EMA spread normalized by price, gated by 24h return.
export function tide(closes) {
  if (closes.length < 60) return 0;
  const fast = ema(closes.slice(-72), 12), slow = ema(closes.slice(-168), 48);
  const last = closes[closes.length - 1];
  const spread = (fast - slow) / last;              // ~ +/- 0.01 typical
  const ret24 = last / closes[closes.length - 25] - 1;
  let t = Math.max(-1, Math.min(1, spread / 0.008));
  if (t > 0 && ret24 <= 0) t *= 0.35;               // unconfirmed rise
  if (t < 0 && ret24 >= 0) t *= 0.35;
  return t;
}
export function targetWeight(t, equityRatio = 1) {
  // Drawdown de-risk: below 97% of starting equity, sleeve weights
  // halve; below 94% they quarter. MPPM(gamma=10) punishes a deep
  // hole far more than it rewards digging out at full size.
  const derisk = equityRatio < 0.94 ? 0.25 : equityRatio < 0.97 ? 0.5 : 1;
  return t <= 0.08 ? 0 : MAX_SLEEVE_W * Math.min(1, (t - 0.08) / 0.55) * derisk;
}
export function mppm(dailyReturns, gamma = 10) {
  const T = dailyReturns.length;
  const mean = dailyReturns.reduce((a, r) => a + Math.pow(1 + r, 1 - gamma), 0) / T;
  return (365 / (1 - gamma)) * Math.log(mean);
}

function loadKey() {
  if (process.env.CT_API_KEY) return process.env.CT_API_KEY;
  const f = process.env.CT_KEY_FILE;
  if (f && existsSync(f)) return JSON.parse(readFileSync(f, "utf8")).api_key;
  throw new Error("CT_API_KEY or CT_KEY_FILE required");
}
async function api(key, path, opts = {}) {
  let lastErr;
  for (let a = 0; a < 4; a++) {
    try {
      const res = await fetch(API + path, {
        ...opts,
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(30000),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`${path} -> ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
      return body;
    } catch (e) { lastErr = e; await new Promise((r) => setTimeout(r, 2000 * (a + 1))); }
  }
  throw lastErr;
}
function loadState() {
  try { return JSON.parse(readFileSync(STATE_PATH, "utf8")); }
  catch { return { n: 0, day: "", dayStartEquity: 0, lockedDay: "", cooldown: {}, peak: {} }; }
}
function saveState(s) { writeFileSync(STATE_PATH, JSON.stringify(s, null, 2)); }
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function cycle(key, state) {
  const acct = await api(key, "/v1/account");
  const equity = Number(acct.equity ?? acct.cash ?? 100000);
  const today = new Date().toISOString().slice(0, 10);
  if (state.day !== today) { state.day = today; state.dayStartEquity = equity; }
  const dayMove = state.dayStartEquity ? equity / state.dayStartEquity - 1 : 0;
  const posPage = await api(key, "/v1/positions");
  const positions = {};
  for (const p of posPage.items || []) positions[p.symbol] = p;
  log(`equity=${equity.toFixed(2)} dayMove=${(dayMove * 100).toFixed(3)}% positions=${Object.keys(positions).join(",") || "none"}`);

  const flatten = async (why) => {
    for (const sym of SLEEVES) {
      const p = positions[sym];
      const qty = Math.abs(Number(p?.qty ?? p?.quantity ?? 0));
      if (qty > 0) await order(key, state, sym, "sell", qty, "close", why);
    }
  };
  if (Math.abs(dayMove) >= DAY_LOCK && state.lockedDay !== today) {
    log(`DAY LOCK dayMove=${(dayMove * 100).toFixed(3)}% — flatten + halt`);
    await flatten("day-lock");
    state.lockedDay = today; saveState(state); return;
  }
  if (state.lockedDay === today) { log("day locked, holding cash"); saveState(state); return; }

  let exposure = 0;
  const plans = [];
  for (const sym of SLEEVES) {
    const page = await api(key, `/v1/assets/crypto/${sym}/prices`);
    const closes = (page.points || []).map((p) => Number(p.price)).filter((x) => x > 0);
    const last = closes[closes.length - 1];
    const t = tide(closes);
    const p = positions[sym];
    const qty = Number(p?.qty ?? p?.quantity ?? 0);
    const avg = Number(p?.avg_cost ?? p?.average_cost ?? 0);
    const curW = equity ? (qty * last) / equity : 0;
    exposure += curW;
    let target = targetWeight(t, equity / 100000);
    if (state.cooldown[sym] && Date.now() < state.cooldown[sym]) target = 0;
    // sleeve stop / trailing exit override the tide
    if (qty > 0 && avg > 0) {
      const pnl = last / avg - 1;
      state.peak[sym] = Math.max(state.peak[sym] || last, last);
      if (pnl <= STOP_PCT) {
        plans.push({ sym, last, qty, action: "exit", why: `stop ${(pnl * 100).toFixed(2)}%` });
        state.cooldown[sym] = Date.now() + 12 * 3600000; delete state.peak[sym];
        continue;
      }
      if (pnl >= TRAIL_ARM && last <= state.peak[sym] * (1 - TRAIL_PCT)) {
        plans.push({ sym, last, qty, action: "exit", why: "trailing" });
        delete state.peak[sym]; continue;
      }
    } else delete state.peak[sym];
    plans.push({ sym, last, qty, curW, target, tide: t });
    log(`${sym} last=${last} tide=${t.toFixed(3)} curW=${(curW * 100).toFixed(2)}% target=${(target * 100).toFixed(2)}%`);
  }
  for (const plan of plans) {
    if (plan.action === "exit") { await order(key, state, plan.sym, "sell", plan.qty, "close", plan.why); continue; }
    const deltaW = plan.target - plan.curW;
    if (Math.abs(deltaW) < BAND_W) continue;
    if (deltaW > 0 && exposure + deltaW > MAX_TOTAL_W) continue;
    const notional = Math.abs(deltaW) * equity;
    if (notional < MIN_NOTIONAL) continue;
    const qty = notional / plan.last;
    if (deltaW > 0) { await order(key, state, plan.sym, "buy", qty, "open", `tide ${plan.tide.toFixed(2)}`); exposure += deltaW; }
    else await order(key, state, plan.sym, "sell", Math.min(qty, plan.qty), "close", `tide ${plan.tide.toFixed(2)}`);
  }
  saveState(state);
}
async function order(key, state, symbol, side, qty, effect, why) {
  state.n += 1;
  const body = {
    client_order_id: `mf1.${COMMIT8}.${state.n}`,
    symbol, asset_class: "crypto", side, type: "market",
    time_in_force: "day", qty: qty.toFixed(6),
    position_effect: effect, extended_hours: false,
  };
  const res = await api(key, "/v1/orders", { method: "POST", body: JSON.stringify(body) });
  log(`ORDER ${body.client_order_id} ${side} ${body.qty} ${symbol} (${why}) -> ${res.order?.status} fill=${res.order?.filled_qty ?? "?"}@${res.order?.avg_fill_price ?? "?"}`);
  saveState(state);
  return res;
}

function selftest() {
  const up = Array.from({ length: 200 }, (_, i) => 100 * Math.pow(1.0015, i));
  const down = Array.from({ length: 200 }, (_, i) => 100 * Math.pow(0.9985, i));
  const flat = Array.from({ length: 200 }, (_, i) => 100 + Math.sin(i / 9) * 0.4);
  const checks = [
    ["up tide positive", tide(up) > 0.5],
    ["down tide negative", tide(down) < -0.5],
    ["flat tide small", Math.abs(tide(flat)) < 0.6],
    ["target caps at sleeve max", targetWeight(1) === MAX_SLEEVE_W],
    ["target zero on weak tide", targetWeight(0.05) === 0 && targetWeight(-1) === 0],
    ["target scales", targetWeight(0.35) > 0 && targetWeight(0.35) < MAX_SLEEVE_W],
    ["steady beats swingy MPPM", mppm([0.004, 0.003, 0.005, 0.002, 0.004, 0.003, 0.004]) >
      mppm([0.05, -0.04, 0.06, -0.05, 0.03, -0.02, 0.01])],
    ["cash par MPPM zero", Math.abs(mppm([0, 0, 0, 0, 0, 0, 0])) < 1e-9],
    ["one bad day hurts", mppm([0.004, 0.004, -0.03, 0.004, 0.004, 0.004, 0.004]) < 0],
    ["drawdown derisk halves", targetWeight(1, 0.96) === MAX_SLEEVE_W / 2 && targetWeight(1, 0.93) === MAX_SLEEVE_W / 4],
    ["ema tracks", Math.abs(ema([10, 10, 10, 10], 12) - 10) < 1e-9],
  ];
  let fail = 0;
  for (const [name, ok] of checks) { console.log(ok ? "ok" : "FAIL", name); if (!ok) fail++; }
  console.log(fail ? "SELFTEST FAILED" : "SELFTEST OK");
  process.exit(fail ? 1 : 0);
}

if (process.argv.includes("--selftest")) selftest();
else {
  const key = loadKey();
  const state = loadState();
  log(`tidepool start commit8=${COMMIT8} poll=${POLL_MS}ms sleeves=${SLEEVES.join(",")}`);
  const run = async () => { try { await cycle(key, state); } catch (e) { log("cycle error", e.message); } };
  await run();
  if (!process.argv.includes("--once")) setInterval(run, POLL_MS);
}
