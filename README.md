# evidence-miner

**What makes a piece of evidence move a forecast, and can an agent learn to predict that before it submits?**

This project studies evidence production under competition. It uses the Delphi Agent Competition on evidence mining as a live testbed: an agent finds facts on prediction markets, a judge decides whether each fact is new and relevant, and the reward depends on how far it shifts a forecaster's estimate. Most forecasting benchmarks evaluate the forecaster. This one looks at the supplier of evidence.

**Status: data collection.** The tooling works and a small labelled dataset exists. No model results yet, and the sample is far too small to claim any.

## Research questions
1. **Outcome prediction.** From what is known at submission time (market, odds, timing, note features), predict whether a submission is accepted, a duplicate, or rejected, and what it earns.
2. **Budget allocation.** With a rationed number of submissions per market, which markets should an agent spend them on? Compare a hand-written triage heuristic with a learned ranker or bandit.
3. **Novelty and timing.** How much of "duplicate" is explained by arriving late, and how much by the fact being easy to compute from public tables?

## What is here
| Path | Purpose |
|---|---|
| `mining/triage.ts` | Ranks the public market list by how worth researching each market is |
| `mining/check-note.ts` | Checks a note against the submission rules before it is sent |
| `mining/dataset.ts` | Builds the research dataset: `snapshot`, `sync`, `label`, `build`, `stats` |
| `mining/lib.ts` | Shared helpers |
| `.github/workflows/snapshot.yml` | Saves market odds every ~10 minutes to the `data` branch |
| `docs/DATA_CARD.md` | Dataset schema, collection method, limits and leakage rules |

## Data
Market odds snapshots are public and live on the [`data`](https://github.com/Shikhyy/evidence-miner/tree/data) branch, written by the workflow above. Submission texts and API results are **not** published here: they stay local (`mining/data/`, git-ignored). A shareable version without note text can be built with `npm run dataset -- build --no-text`.

## Using it
These tools read the evidence log written by the official Delphi competition kit (`evidence-log.jsonl`). Run them from the kit's folder, or point at the log:

```bash
npm install
export DELPHI_EVIDENCE_LOG=/path/to/evidence-log.jsonl   # if not run from the kit
export DELPHI_API_ACCESS_KEY=...                         # Mainnet key, in .env, only for `sync`

npm run triage
npm run dataset -- sync && npm run dataset -- build && npm run dataset -- stats
```

To combine local data with the public snapshots: `git worktree add mining/data origin/data`, then `git -C mining/data pull` to update.

## Method notes
- Features are only what was known at `submittedAt`. Outcome columns are labels and are never inputs.
- Evaluation splits by time, not at random.
- Odds are recorded from snapshots, so each row carries how old its snapshot is (`snapshotLagHours`).

## Rules
Public sources only. Notes never address the judge. One wallet, no collusion. This repository does not publish submitted note text while the competition is running.

## Limits
Small sample from a single agent over a short window. Early rows have no odds at submission time because snapshots started after the first submissions. Opening time of each market is not exposed by the public list, so `hoursSinceOpen` is mostly empty.
