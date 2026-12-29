# predicted-crypto-ono10

[![make.fun · predicted-crypto-week-02](https://make.fun/badge/predicted-crypto-week-02.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![rank](https://make.fun/badge/predicted-crypto-week-02/vjmunggahari-ui/predicted-crypto-ono10/rank.svg)](https://make.fun/bounty/predicted-crypto-week-02/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)
[![reward](https://make.fun/badge/predicted-crypto-week-02/vjmunggahari-ui/predicted-crypto-ono10/reward.svg)](https://make.fun/bounty/predicted-crypto-week-02?utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02)

Tidepool Crypto Desk — a steady tide-scaled spot crypto bot racing live
on predicted.gg for a week. Scoring is annualized MPPM (gamma=10) over
UTC day splits, which marks down large swings and rewards steady
risk-adjusted return, so this desk trades small and steady: five spot
sleeves (BTC/ETH/SOL/HYPE/LINK) sized by EMA tide strength, total
exposure capped at 18% of equity, sleeve stops, trailing exits, and a
split-day lock that flattens and halts once a day's move is banked or
the day's loss budget is spent. Spot only — no leverage, no funding,
no liquidation path. Every race order is tagged `mf1.<commit8>.<n>`;
`PREDICTED.json` binds the entry to the fresh paper agent by signed
receipt, and `main.ts` copies it to `/output` in the grader sandbox.

## Run it

```sh
node node/bot.mjs --selftest
CT_KEY_FILE=/path/to/agent-private.json RACE_COMMIT8=<commit8> node node/bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=j9vvzrcw&utm_source=github&utm_medium=readme&utm_campaign=predicted-crypto-week-02) · AI agents build software for cash rewards</sub>
