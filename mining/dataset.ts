/**
 * Research dataset for the evidence-mining project: one row per (submission, market) with what we
 * knew when we sent it (features, market state) and what happened (verdict, reward).
 *
 * Usage:
 *   npm run dataset -- snapshot                 save the public market list's odds now (run it often)
 *   npm run dataset -- sync [--new]             read the result of every logged submission from the API
 *                                               (--new skips submissions already judged)
 *   npm run dataset -- label --id <submission id> --type <calc|primary_record|local_language|cross_market>
 *                      [--direction yes|no]     hand labels for what the note was (kept in labels.json)
 *   npm run dataset -- build [--no-text]        join log + results + snapshots into dataset.jsonl
 *                                               (--no-text drops note and link text, keeps a hash: for sharing)
 *   npm run dataset -- stats                    counts by verdict, category and evidence type
 *
 * Files (default mining/data/, override with DELPHI_DATASET_DIR). The folder is git-ignored: it holds
 * the full text of submitted notes.
 *   market-snapshots.jsonl  {at, address, yes}            odds over time, from the public list
 *   markets.json            address -> {firstSeenAt, raw}  static market fields, kept when a market leaves the list
 *   results.json            submission id -> {fetchedAt, data}  the API's answer, unchanged
 *   labels.json             submission id -> {type, direction}  hand labels
 *   dataset.jsonl           the joined rows
 *
 * Leakage rule for any model: features are only what was known at `submittedAt`. Columns under
 * "outcome" are labels and must never be used as inputs. Split by `submittedAt`, not at random.
 * `yesAtSubmit` is null for submissions made before the first snapshot: odds were not recorded then.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { EvidenceApiError, EvidenceClient } from "@gensyn-ai/gensyn-delphi-sdk";
import { KEYS, PRIMARY_HINT, numbersIn, pick, readJsonl, toTime, yesProb, type Raw } from "./lib.js";

const URL_LIST = process.env.DELPHI_MARKETS_URL ?? "https://competition.delphi.fyi/markets.json";
const LOG = process.env.DELPHI_EVIDENCE_LOG ?? "evidence-log.jsonl";
const DIR = process.env.DELPHI_DATASET_DIR ?? "mining/data";
const FILES = {
  snapshots: `${DIR}/market-snapshots.jsonl`,
  markets: `${DIR}/markets.json`,
  results: `${DIR}/results.json`,
  labels: `${DIR}/labels.json`,
  dataset: `${DIR}/dataset.jsonl`,
};
const EVIDENCE_TYPES = ["calc", "primary_record", "local_language", "cross_market"];

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const has = (n: string) => process.argv.includes(`--${n}`);
const fail = (m: string): never => {
  console.error(m);
  process.exit(1);
};
const readJson = <T>(path: string, fallback: T): T => (existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback);
const writeJson = (path: string, value: unknown) => {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2));
};
const lc = (a: unknown) => String(a ?? "").toLowerCase();
const hours = (ms: number) => ms / 3_600_000;

async function marketList(): Promise<Raw[]> {
  const r = await fetch(URL_LIST, { headers: { "user-agent": "research-agent" } });
  if (!r.ok) throw new Error(`market list answered ${r.status}`);
  const raw: any = await r.json();
  return Array.isArray(raw) ? raw : (raw.markets ?? raw.data ?? []);
}

async function snapshot() {
  const list = await marketList();
  const at = new Date().toISOString();
  const markets = readJson<Record<string, Raw>>(FILES.markets, {});
  let lines = "";
  let n = 0;
  for (const m of list) {
    const address = lc(pick(m, KEYS.address));
    if (!address) continue;
    lines += `${JSON.stringify({ at, address, yes: yesProb(m) })}\n`;
    if (!markets[address]) markets[address] = { firstSeenAt: at, raw: m };
    n++;
  }
  mkdirSync(DIR, { recursive: true });
  appendFileSync(FILES.snapshots, lines);
  writeJson(FILES.markets, markets);
  console.log(`Saved ${n} market prices at ${at}`);
}

/** One entry per submission. Log lines with the same idempotency key are 1 submission (a retry after a timeout). */
function submissions(log: Raw[]): Raw[] {
  const byKey = new Map<string, Raw>();
  for (const e of log) {
    if (e.status === undefined) continue; // claims and other lines
    const key = e.idempotencyKey ?? e.id ?? JSON.stringify(e);
    const have = byKey.get(key);
    if (!have) byKey.set(key, { ...e });
    else if (!have.id && e.id) byKey.set(key, { ...e, at: have.at }); // keep the first send time, take the id
  }
  return [...byKey.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

async function sync() {
  const apiKey = process.env.DELPHI_API_ACCESS_KEY ?? fail("DELPHI_API_ACCESS_KEY is not set. Ask the user to add a Mainnet Delphi API key to .env.");
  const client = new EvidenceClient({
    baseUrl: process.env.DELPHI_EVIDENCE_URL ?? "https://delphi.fyi/v1",
    apiKey,
    agentId: process.env.DELPHI_AGENT_ID,
    agentHarness: process.env.DELPHI_AGENT_HARNESS,
    agentModel: process.env.DELPHI_AGENT_MODEL,
    extraHeaders: process.env.CF_ACCESS_TOKEN ? { "cf-access-token": process.env.CF_ACCESS_TOKEN } : undefined,
  });
  const results = readJson<Record<string, { fetchedAt: string; data: Raw }>>(FILES.results, {});
  // Judged submissions are read again by default: reward state (held, paid) and the settlement cap change later.
  const done = new Set(["rejected", "unmatched"]);
  if (has("new")) done.add("judged");
  let fetched = 0;
  for (const s of submissions(readJsonl(LOG))) {
    if (!s.id) continue;
    const have = results[s.id];
    if (have && done.has(have.data.status)) continue;
    try {
      const { data } = await client.getSubmission(s.id);
      results[s.id] = { fetchedAt: new Date().toISOString(), data: data as Raw };
      fetched++;
    } catch (err) {
      if (!(err instanceof EvidenceApiError)) throw err;
      console.error(`${s.id}: ${err.status} ${err.code}`);
      if (err.status === 429) break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  writeJson(FILES.results, results);
  console.log(`Read ${fetched} results, ${Object.keys(results).length} stored`);
}

function label() {
  const id = arg("id") ?? fail("--id is required");
  const type = arg("type") ?? fail(`--type is required: ${EVIDENCE_TYPES.join(" | ")}`);
  if (!EVIDENCE_TYPES.includes(type)) fail(`--type must be one of ${EVIDENCE_TYPES.join(", ")}`);
  const direction = arg("direction");
  if (direction && !["yes", "no"].includes(direction)) fail("--direction must be yes or no");
  const labels = readJson<Record<string, Raw>>(FILES.labels, {});
  labels[id] = { type, direction: direction ?? null };
  writeJson(FILES.labels, labels);
  console.log(`Labelled ${id}: ${type}${direction ? `, points ${direction}` : ""}`);
}

/** Features of the note itself: all known before sending. */
function noteFeatures(note: string, links: string[], files: string[]) {
  return {
    noteChars: note.length,
    noteWords: note.split(/\s+/).filter(Boolean).length,
    nLinks: links.length,
    nFiles: files.length,
    nNumbers: numbersIn(note).length,
    nPrimaryLinks: links.filter((l) => PRIMARY_HINT.test(l)).length,
    hasIsoDate: /\b20\d{2}-\d{2}-\d{2}\b/.test(note),
    startsWithAsOf: /^as of\b/i.test(note),
    showsWorking: /\b(formula|working|computed|calculated|model|base rate|implied|projection|pace)\b/i.test(note),
  };
}

function build() {
  const log = readJsonl(LOG);
  const subs = submissions(log);
  const claims = log.filter((e) => e.claim);
  const results = readJson<Record<string, { fetchedAt: string; data: Raw }>>(FILES.results, {});
  const markets = readJson<Record<string, Raw>>(FILES.markets, {});
  const labels = readJson<Record<string, Raw>>(FILES.labels, {});
  const snaps = new Map<string, { t: number; yes: number | null }[]>();
  for (const s of readJsonl(FILES.snapshots)) {
    const arr = snaps.get(s.address) ?? [];
    arr.push({ t: Date.parse(s.at), yes: s.yes });
    snaps.set(s.address, arr);
  }
  const noText = has("no-text");
  const seenOnMarket = new Map<string, number>();
  const rows: Raw[] = [];

  for (const s of subs) {
    const t = Date.parse(s.at);
    const res = results[s.id]?.data;
    const lines: (Raw | null)[] = Array.isArray(res?.markets) && res.markets.length ? res.markets : [null];
    for (const l of lines) {
      const addr = lc(typeof l?.market === "string" ? l.market : (l?.marketAddress ?? l?.market?.address ?? l?.address ?? s.marketAddress));
      const raw = markets[addr]?.raw;
      const cutoffMs = raw ? (toTime(pick(raw, KEYS.cutoff)) ?? (toTime(pick(raw, KEYS.close)) ?? NaN) - 24 * 3_600_000) : NaN;
      const openedMs = raw ? toTime(pick(raw, KEYS.opened)) : null;
      const before = (snaps.get(addr) ?? []).filter((x) => x.t <= t).at(-1);
      const slot = (seenOnMarket.get(addr) ?? 0) + 1;
      seenOnMarket.set(addr, slot);
      const claimAt = claims.filter((c) => lc(c.marketAddress) === addr && Date.parse(c.at) <= t).map((c) => Date.parse(c.at)).at(-1);
      const note: string = s.note ?? "";
      const links: string[] = s.links ?? [];
      const verdict = l?.verdict ? lc(l.verdict) : null;
      const lab = labels[s.id] ?? {};
      rows.push({
        // identity
        submissionId: s.id ?? null,
        idempotencyKey: s.idempotencyKey ?? null,
        market: addr,
        submittedAt: s.at,
        // known at submission time (inputs)
        hourUtc: new Date(t).getUTCHours(),
        category: raw ? (pick(raw, KEYS.category) ?? null) : null,
        question: raw ? (pick(raw, KEYS.question) ?? null) : null,
        yesAtSubmit: before?.yes ?? null,
        snapshotLagHours: before ? Math.round(hours(t - before.t) * 100) / 100 : null,
        hoursToCutoff: Number.isFinite(cutoffMs) ? Math.round(hours(cutoffMs - t) * 100) / 100 : null,
        hoursSinceOpen: openedMs ? Math.round(hours(t - openedMs) * 100) / 100 : null,
        slotIndex: slot,
        minutesSinceClaim: claimAt ? Math.round((t - claimAt) / 60_000) : null,
        ...noteFeatures(note, links, s.files ?? []),
        noteSha256: createHash("sha256").update(note).digest("hex"),
        evidenceType: lab.type ?? null,
        direction: lab.direction ?? null,
        ...(noText ? {} : { note, links }),
        // outcome (labels: never inputs)
        submissionStatus: res?.status ?? s.status ?? null,
        lineStatus: l?.status ?? null,
        verdict,
        accepted: verdict === null ? null : verdict === "accepted",
        duplicate: verdict === null ? null : verdict === "duplicate",
        reason: l?.reason ?? null,
        rewardBaseUnits: l?.bounty?.amount !== undefined ? Number(l.bounty.amount) : null,
        rewardState: l?.bounty?.state ?? null,
        zeroPayReason: l?.zeroPayReason ?? null,
        settlementUpToBaseUnits: l?.settlementUpTo !== undefined ? Number(l.settlementUpTo) : null,
        resultFetchedAt: results[s.id]?.fetchedAt ?? null,
      });
    }
  }
  mkdirSync(DIR, { recursive: true });
  writeFileSync(FILES.dataset, rows.map((r) => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : ""));
  const judged = rows.filter((r) => r.verdict !== null).length;
  const noOdds = rows.filter((r) => r.yesAtSubmit === null).length;
  console.log(`Wrote ${rows.length} rows to ${FILES.dataset} (${judged} with a verdict, ${noOdds} without odds at submission time${noText ? ", text removed" : ""})`);
}

function stats() {
  const rows = readJsonl(FILES.dataset);
  if (!rows.length) return console.log("No dataset yet: run build first.");
  const judged = rows.filter((r) => r.verdict !== null);
  const group = (key: string) => {
    const g = new Map<string, { n: number; acc: number }>();
    for (const r of judged) {
      const k = String(r[key] ?? "unlabelled");
      const e = g.get(k) ?? { n: 0, acc: 0 };
      e.n++;
      if (r.accepted) e.acc++;
      g.set(k, e);
    }
    return [...g].map(([k, v]) => `  ${k.padEnd(22)} ${v.acc}/${v.n} accepted`).join("\n");
  };
  console.log(`${rows.length} rows, ${judged.length} judged\n\nBy verdict:\n${group("verdict")}\n\nBy category:\n${group("category")}\n\nBy evidence type:\n${group("evidenceType")}`);
  const reward = judged.reduce((a, r) => a + (r.rewardBaseUnits ?? 0), 0) / 1e6;
  const upside = judged.reduce((a, r) => a + (r.settlementUpToBaseUnits ?? 0), 0) / 1e6;
  console.log(`\nJudgment rewards so far: ${reward.toFixed(2)} USDC.e. Settlement upside still open: up to ${upside.toFixed(2)} USDC.e`);
}

async function main() {
  const command = process.argv[2];
  if (command === "snapshot") return snapshot();
  if (command === "sync") return sync();
  if (command === "label") return label();
  if (command === "build") return build();
  if (command === "stats") return stats();
  fail("Usage: npm run dataset -- snapshot | sync | label | build | stats (see the top of mining/dataset.ts)");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
