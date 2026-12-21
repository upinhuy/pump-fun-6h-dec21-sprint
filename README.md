# Pump.fun 6H Paper Sprint — Dec 21

Deterministic momentum-breakout paper-trading bot for the make.fun bounty
[Pump.fun 6H Paper Sprint (Dec 21): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a).

[![bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/upinhuy/pump-fun-6h-dec21-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/upinhuy/pump-fun-6h-dec21-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

## Strategy

- Watch every new pump.fun coin on the replay.
- Buy when a coin has real liquidity (≥ 5 SOL real reserve) and its price
  breaks ≥ 20% above its recent 12-trade low.
- Fixed 0.3 SOL per buy, at most 5 open positions, no shorts, no leverage.
- Exit on take-profit (+60%), stop-loss (−12%), a trailing stop (−25% off
  the peak since entry), or a maximum hold (400 trades).
- Fully deterministic: decisions depend only on the event stream, so the
  two grading executions produce identical action logs.

## Layout

- `main.ts` — the entrypoint (Node 22+, no dependencies).
- `vendor/makefun-bot.ts` — the kit's replay-v2 bot shim.

## Entry

Built by @ipinchan for the make.fun bounty above. Referral: `hv9zk8y5`
([make.fun/r/hv9zk8y5](https://make.fun/r/hv9zk8y5)).
