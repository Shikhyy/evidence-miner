/**
 * Market triage for the Delphi evidence-mining competition.
 *
 * Reads the public market list, keeps markets worth researching, ranks them, and says how many of
 * our 3 submissions are already used (from evidence-log.jsonl). Makes no authenticated call.
 *
 * Usage:
 *   npm run triage                       ranked shortlist
 *   npm run triage -- --all              also show excluded markets and why
 *   npm run triage -- --dump             print the first raw market, to see the real field names
 *   npm run triage -- --file markets.json   read a local file instead of the live list
 *   npm run triage -- --min 0.2 --max 0.8 --min-hours 6
 *
 * The market list shape was not public when this was written (the list was empty), so field names
 * are matched loosely. If a market shows "?" for a field, run --dump and adjust KEYS below.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { KEYS, PRIMARY_HINT, pick, readJsonl, toTime, yesProb, type Raw } from "./lib.js";

const URL_LIST = process.env.DELPHI_MARKETS_URL ?? "https://competition.delphi.fyi/markets.json";
const LOG = process.env.DELPHI_EVIDENCE_LOG ?? "evidence-log.jsonl";

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const has = (n: string) => process.argv.includes(`--${n}`);


type Market = {
  address: string;
  question: string;
  category: string;
  yes: number | null;
  cutoffMs: number | null;
  hoursToCutoff: number | null;
  sources: string;
  hasCriteria: boolean;
  usedSlots: number;
  claims: number;
  score: number;
  excluded?: string;
};


function slotsUsed(log: Raw[], address: string): { used: number; claims: number } {
  const keys = new Set<string>();
  let claims = 0;
  for (const e of log) {
    if (String(e.marketAddress ?? "").toLowerCase() !== address.toLowerCase()) continue;
    if (e.claim) claims++;
    else if (e.status !== undefined) keys.add(e.idempotencyKey ?? e.id ?? JSON.stringify(e));
  }
  return { used: keys.size, claims };
}

async function main() {
  const lo = parseFloat(arg("min") ?? "0.2");
  const hi = parseFloat(arg("max") ?? "0.8");
  const minHours = parseFloat(arg("min-hours") ?? "6");

  const raw: any = arg("file")
    ? JSON.parse(readFileSync(arg("file")!, "utf8"))
    : await fetch(URL_LIST, { headers: { "user-agent": "research-agent" } }).then((r) => {
        if (!r.ok) throw new Error(`market list answered ${r.status}`);
        return r.json();
      });
  const list: Raw[] = Array.isArray(raw) ? raw : (raw.markets ?? raw.data ?? []);

  if (has("dump")) {
    console.log(JSON.stringify(list[0] ?? "(the list is empty)", null, 2));
    return;
  }
  if (list.length === 0) {
    console.log("The market list is empty. Nothing to triage yet.");
    return;
  }

  const log = readJsonl(LOG);
  const now = Date.now();
  const markets: Market[] = list.map((m) => {
    const address = String(pick(m, KEYS.address) ?? "?");
    const yes = yesProb(m);
    const cutoffMs = toTime(pick(m, KEYS.cutoff)) ?? (() => {
      // docs: cutoff is 24h before close unless the list says otherwise
      const close = toTime(pick(m, KEYS.close));
      return close === null ? null : close - 24 * 3600 * 1000;
    })();
    const hoursToCutoff = cutoffMs === null ? null : (cutoffMs - now) / 3600000;
    const sourcesRaw = pick(m, KEYS.sources);
    const sources = Array.isArray(sourcesRaw) ? sourcesRaw.join(", ") : String(sourcesRaw ?? "");
    const criteria = pick(m, KEYS.criteria);
    const { used, claims } = slotsUsed(log, address);

    let excluded: string | undefined;
    if (address === "?") excluded = "no address field";
    else if (used >= 3) excluded = "all 3 submissions used";
    else if (hoursToCutoff !== null && hoursToCutoff < minHours) excluded = `cutoff in ${hoursToCutoff.toFixed(1)}h`;
    else if (yes !== null && (yes < lo || yes > hi)) excluded = `odds ${(yes * 100).toFixed(0)}% outside ${lo * 100}-${hi * 100}%`;

    const oddsScore = yes === null ? 0.5 : Math.max(0, 1 - Math.abs(yes - 0.5) / 0.3);
    const timeScore = hoursToCutoff === null ? 0.5 : Math.min(1, hoursToCutoff / 72);
    const srcScore = PRIMARY_HINT.test(`${sources} ${criteria ?? ""}`) ? 1 : sources ? 0.6 : 0.3;
    const slotScore = (3 - used) / 3;
    const score = 0.4 * oddsScore + 0.2 * timeScore + 0.3 * srcScore + 0.1 * slotScore;

    return {
      address,
      question: String(pick(m, KEYS.question) ?? "?"),
      category: String(pick(m, KEYS.category) ?? "?"),
      yes,
      cutoffMs,
      hoursToCutoff,
      sources: sources || "?",
      hasCriteria: criteria !== undefined,
      usedSlots: used,
      claims,
      score: Math.round(score * 100) / 100,
      excluded,
    };
  });

  const keep = markets.filter((m) => !m.excluded).sort((a, b) => b.score - a.score);
  const drop = markets.filter((m) => m.excluded);

  console.log(`${list.length} markets, ${keep.length} worth researching\n`);
  for (const m of keep) {
    console.log(
      `[${m.score.toFixed(2)}] ${m.question}\n` +
        `   ${m.address}  ${m.category}  yes ${m.yes === null ? "?" : (m.yes * 100).toFixed(0) + "%"}  ` +
        `cutoff ${m.hoursToCutoff === null ? "?" : m.hoursToCutoff.toFixed(0) + "h"}  slots used ${m.usedSlots}/3` +
        `${m.claims ? `  claims ${m.claims}` : ""}\n` +
        `   sources: ${m.sources}${m.hasCriteria ? "" : "  (no resolution criteria in list: read them before researching)"}\n` +
        `   next: npm run evidence -- entry-state --market ${m.address}\n`,
    );
  }
  if (has("all")) {
    console.log("Excluded:");
    for (const m of drop) console.log(`  - ${m.question} (${m.address}): ${m.excluded}`);
  }

  mkdirSync("mining/state", { recursive: true });
  writeFileSync("mining/state/triage.json", JSON.stringify({ at: new Date().toISOString(), keep, drop }, null, 2));
  console.log("Saved mining/state/triage.json");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
