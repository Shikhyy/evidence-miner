/**
 * Helpers shared by the mining tools (triage.ts, dataset.ts). They match the market list loosely
 * because its field names were not public when this was written; adjust KEYS if a field shows "?".
 */
import { existsSync, readFileSync } from "node:fs";

export type Raw = Record<string, any>;

export const KEYS = {
  address: ["marketAddress", "address", "market", "id"],
  question: ["question", "title", "name"],
  category: ["category", "topic"],
  odds: ["yesProbability", "yesOdds", "impliedProbability", "probability", "yesPrice", "odds", "yes"],
  cutoff: ["evidenceCutoff", "evidenceCutoffAt", "evidence_cutoff", "cutoff", "evidenceDeadline"],
  close: ["closesAt", "closeTime", "closeAt", "close", "resolvesAt", "settlesAt", "endsAt"],
  opened: ["openedAt", "opensAt", "createdAt", "startsAt", "startAt", "openTime"],
  criteria: ["resolutionCriteria", "criteria", "resolution", "rules"],
  sources: ["dataSources", "sources", "primarySource", "source"],
  pot: ["rewardPot", "rewardPots", "pot", "pots"],
};

export function pick(m: Raw, keys: string[]): any {
  for (const k of keys) if (m[k] !== undefined && m[k] !== null && m[k] !== "") return m[k];
  // one level down (metadata / market objects)
  for (const nested of ["metadata", "market", "details"]) {
    if (m[nested] && typeof m[nested] === "object") {
      const v = pick(m[nested], keys);
      if (v !== undefined) return v;
    }
  }
  return undefined;
}

/** Probability of Yes as 0..1, or null. Accepts 0.4, 40, "40%", or arrays of outcomes/prices. */
export function yesProb(m: Raw): number | null {
  const v = pick(m, KEYS.odds);
  const num = (x: any): number | null => {
    if (typeof x === "string") x = parseFloat(x.replace("%", ""));
    if (typeof x !== "number" || Number.isNaN(x)) return null;
    return x > 1 ? x / 100 : x;
  };
  if (Array.isArray(v)) return num(v[0]);
  if (v && typeof v === "object") return num(v.yes ?? v.Yes ?? v[0]);
  const direct = num(v);
  if (direct !== null) return direct;
  for (const k of ["prices", "spotImpliedProbabilities", "spotPrices", "outcomePrices"]) {
    const arr = m[k] ?? m.metadata?.[k];
    if (Array.isArray(arr)) return num(arr[0]);
  }
  return null;
}

export function toTime(v: any): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? null : t;
}

export const PRIMARY_HINT =
  /\.gov\b|\.gob\b|\.int\b|europa\.eu|sec\.gov|federalreserve|bls\.gov|census|statistics|stats\.|central ?bank|parliament|court|docket|gazette|official|registry|register|github\.com|ietf|w3\.org/i;

/** Reads a JSONL file, skipping blank or damaged lines. */
export function readJsonl(path: string): Raw[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

/** Numbers worth checking: with a decimal, a % or a thousands separator, or 4+ digits (not years). */
export function numbersIn(text: string): string[] {
  const found = text.match(/\d[\d,]*\.?\d*%?/g) ?? [];
  const keep = new Set<string>();
  for (const f of found) {
    const clean = f.replace(/[,.]$/, "");
    const digits = clean.replace(/[^\d]/g, "");
    if (/^20\d{2}$/.test(digits) && clean === digits) continue; // a year
    if (clean.includes(".") || clean.includes("%") || clean.includes(",") || digits.length >= 4) keep.add(clean);
  }
  return [...keep];
}
