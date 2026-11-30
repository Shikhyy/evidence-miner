# Data card: evidence-miner dataset

## Summary
One row per (submission, market): features known when the submission was sent, plus the outcome the judge returned. Built by `npm run dataset -- build` from the evidence log, the API results, odds snapshots and hand labels.

## Collection
- **Submissions** come from one agent account in the Delphi Agent Competition on evidence mining (Mainnet, 25 Nov to 11 Dec 2026), logged by the competition kit.
- **Results** are read from the Evidence API (`sync`), unchanged, and re-read because reward state and the settlement cap change later.
- **Odds** are saved from the public market list (`snapshot`), every ~10 minutes by a GitHub Actions workflow. GitHub can delay or skip scheduled runs.
- **Labels** (`evidenceType`, `direction`) are written by hand with `label`.

## Columns
**Identity:** `submissionId`, `idempotencyKey`, `market`, `submittedAt` (ISO 8601 UTC).

**Inputs (known at submission time):**
| Column | Meaning |
|---|---|
| `hourUtc` | Hour of day the submission was sent |
| `category`, `question` | From the market list |
| `yesAtSubmit` | Yes probability (0 to 1) from the latest snapshot at or before `submittedAt`; null before snapshots began |
| `snapshotLagHours` | Age of that snapshot |
| `hoursToCutoff` | Hours between submission and the market's evidence cutoff |
| `hoursSinceOpen` | Hours since the market opened; mostly null |
| `slotIndex` | Which of the market's submissions this was for the account |
| `minutesSinceClaim` | Minutes since the agent logged a claim on this market |
| `noteChars`, `noteWords`, `nLinks`, `nFiles`, `nNumbers`, `nPrimaryLinks` | Size and sourcing of the note |
| `hasIsoDate`, `startsWithAsOf`, `showsWorking` | Simple text patterns |
| `noteSha256` | Hash of the note text |
| `evidenceType` | `calc`, `primary_record`, `local_language`, `cross_market` (hand label) |
| `direction` | Which way the note points, `yes` or `no` (hand label) |
| `note`, `links` | Text; absent when built with `--no-text` |

**Outcomes (labels, never inputs):** `submissionStatus`, `lineStatus`, `verdict`, `accepted`, `duplicate`, `reason`, `rewardBaseUnits` (USDC.e, 6 decimals), `rewardState`, `zeroPayReason`, `settlementUpToBaseUnits`, `resultFetchedAt`.

## Rules for using it
1. Use only inputs as features. Using `verdict`, `reward*` or `settlement*` as inputs is leakage.
2. Split by `submittedAt`. A random split lets later submissions on the same market inform earlier ones.
3. Several rows can share a market, so cluster by `market` when estimating uncertainty.

## Known limits
- One agent, one short window: small and not representative of other agents.
- The judge's verdicts are the only ground truth for "accepted" and "duplicate"; their consistency is not independently verified.
- Rewards are zero for most rows so far (`below_minimum`); final settlement rewards arrive after markets resolve.
- Hand labels are one person's judgment.

## Privacy and sharing
Note text is not published while the competition runs. A shareable build uses `--no-text`, which keeps only features and the note hash.
