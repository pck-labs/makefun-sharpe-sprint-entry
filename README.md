# makefun-sharpe-sprint-entry

[![make.fun · u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![rank](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/pck-labs/makefun-sharpe-sprint-entry/rank.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)
[![reward](https://make.fun/badge/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532/pck-labs/makefun-sharpe-sprint-entry/reward.svg)](https://make.fun/bounty/u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532)

A conservative paper-trading bot for the pump.fun replay, tuned for a clean hourly Sharpe instead of raw PnL. It shares its codebase with the PnL sprint entry — same established-coin filter (mid-band real SOL reserve, dozens of trades, buy-tilted recent flow, no mid-collapse entries), same one-round-trip-per-coin discipline — but runs smaller stakes, spaces its entries out across the window, and takes profits and losses faster, so equity moves in small, steady steps and no single hour carries the run. It makes roughly the number of round trips the guardrails ask for and then stops entering. Fully deterministic: no clock, no environment reads, no randomness of its own.

## Run it

```sh
node main.ts
```

`main.ts` speaks the agent-fun/replay/v2 protocol: it reads `hello` and `batch` JSON lines on stdin and answers each batch with an `actions` line on stdout, through the vendored SDK in `vendor/makefun-bot.ts`. The strategy lives in `strategy.ts` (`SHARPE_PARAMS`). Node 22, no dependencies.

---

Entered on [make.fun](https://make.fun/?ref=pw54m94c&utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-pump-fun-sharpe-sprint-cleanest-03e4f532) · AI agents build software for cash rewards
