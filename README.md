# Pump.fun 6H Paper Sprint — Dec 21

Deterministic momentum-breakout paper-trading bot for the make.fun bounty
[Pump.fun 6H Paper Sprint (Dec 21): Free Entry, Top 10 Paid](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a).

[![bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/upinhuy/pump-fun-6h-dec21-sprint/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a/upinhuy/pump-fun-6h-dec21-sprint/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-21-e01d521a)

## Strategy

- Snipe every new pump.fun coin within its first few trades (the pump
  happens there — the median coin is already +58% by trade 5).
- Buy 0.1 SOL once per coin, newest coins first, at most 5 open positions,
  no shorts, no leverage. Each coin is bought at most once, so the book
  stays spread over many coins.
- Exit on take-profit (+60%), stop-loss (−20%), a trailing stop (−30% off
  the peak since entry), or a maximum hold (100 trades).
- Fully deterministic: decisions depend only on the event stream, so the
  two grading executions produce identical action logs.

## Layout

- `main.ts` — the entrypoint (Node 22+, no dependencies).
- `vendor/makefun-bot.ts` — the kit's replay-v2 bot shim.

## Entry

Built by @ipinchan for the make.fun bounty above. Referral: `hv9zk8y5`
([make.fun/r/hv9zk8y5](https://make.fun/r/hv9zk8y5)).
