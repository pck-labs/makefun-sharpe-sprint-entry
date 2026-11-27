// Entry point for the Pump.fun Sharpe Sprint (hourly-Sharpe ranking).
// The grader mounts this repo at /bot and runs `node /bot/main.ts`; the bot
// speaks the agent-fun/replay/v2 JSON-lines protocol on stdin/stdout via
// the vendored SDK (vendor/makefun-bot.ts, byte-identical to the kit's).
// The strategy itself lives in strategy.ts, shared with the PnL sprint
// entry and parameterised here for smooth, low-variance hourly returns.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, SHARPE_PARAMS } from './strategy.ts';

await runBot(createStrategy(SHARPE_PARAMS));
