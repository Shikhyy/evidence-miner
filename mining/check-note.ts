/**
 * Pre-submit checker for an evidence submission. Run it before `npm run evidence -- submit`.
 * Every submission slot is permanent, so a note that fails here should not be sent.
 *
 * Usage:
 *   npm run check-note -- --note-file note.txt --link https://... [--link https://...] [--file table.csv]
 *
 * Checks (limits are from reference/competition.md and reference/evidence.md):
 *   - at most 3 items in total (the note, each link, each file); note up to 8,000 characters
 *   - files: allowed types, 10 MB in total
 *   - links: valid https, fetched once the way the judge does it (basic fetch, no browser); sites that
 *     usually fail (X, Reddit, paywalls, logins) and pages that look JavaScript-only are flagged
 *   - numbers in the note are looked for in the fetched pages and in text/CSV attachments
 *   - the note has a date, names its source, and does not address the judge or argue without a fact
 *
 * Exit code 1 on any FAIL. WARN means "look at it", not "do not send".
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname } from "node:path";

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const args = (n: string) => process.argv.flatMap((a, i) => (a === `--${n}` ? [process.argv[i + 1] ?? ""] : []));

type Level = "FAIL" | "WARN" | "OK";
const results: { level: Level; msg: string }[] = [];
const add = (level: Level, msg: string) => results.push({ level, msg });

const ALLOWED = new Set([".png", ".jpg", ".jpeg", ".webp", ".pdf", ".txt", ".doc", ".docx", ".csv"]);
const TEXTY = new Set([".txt", ".csv"]);
const HARD_HOSTS = /(^|\.)(x\.com|twitter\.com|reddit\.com|facebook\.com|instagram\.com|linkedin\.com|t\.me|tiktok\.com|youtube\.com)$/i;
const MANIPULATION = /\b(judge|forecaster)\b|ignore (all|previous|the above)|you (must|should|need to)|should be accepted|accept this|give (it )?(a )?(high|full) (score|reward)|verdict|reward me|system prompt/i;
const OPINION = /\b(i think|i believe|probably|likely to|seems? like|looks? likely|should resolve|will surely|obviously|clearly)\b/i;
const DATE = /\b(20\d{2}-\d{2}-\d{2}|\d{1,2}[ /.-](jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[ /.-]20\d{2}|(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d{1,2},? 20\d{2}|\d{1,2}\/\d{1,2}\/20\d{2})\b/i;

/** Numbers worth checking: with a decimal, a % or a thousands separator, or 4+ digits (not years). */
function numbersIn(text: string): string[] {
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

const strip = (s: string) => s.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ");

async function main() {
  const noteFile = arg("note-file");
  const note = noteFile ? (existsSync(noteFile) ? readFileSync(noteFile, "utf8").trim() : "") : (arg("note") ?? "");
  const links = args("link");
  const files = args("file");

  if (!noteFile && !arg("note")) add("FAIL", "no note given (--note-file or --note)");
  else if (!note) add("FAIL", `note is empty or ${noteFile} does not exist`);

  // --- limits
  const items = (note ? 1 : 0) + links.length + files.length;
  if (items > 3) add("FAIL", `${items} items: the limit is 3 in total (note + links + files). Drop ${items - 3}`);
  else add("OK", `${items}/3 items`);
  if (note.length > 8000) add("FAIL", `note is ${note.length} characters, the limit is 8,000`);
  if (note.length > 0 && note.length < 250) add("WARN", `note is only ${note.length} characters: is it fact, source, relevance and working?`);

  // --- files
  let bytes = 0;
  const fileText: string[] = [];
  for (const f of files) {
    if (!existsSync(f)) {
      add("FAIL", `file not found: ${f}`);
      continue;
    }
    const ext = extname(f).toLowerCase();
    if (!ALLOWED.has(ext)) add("FAIL", `${f}: type ${ext || "(none)"} is not allowed (PNG, JPEG, WebP, PDF, TXT, DOC, DOCX, CSV)`);
    bytes += statSync(f).size;
    if (TEXTY.has(ext)) fileText.push(readFileSync(f, "utf8"));
  }
  if (bytes > 10 * 1024 * 1024) add("FAIL", `files total ${(bytes / 1048576).toFixed(1)} MB, the limit is 10 MB`);

  // --- links, fetched once, the way the judge does
  const pages: string[] = [];
  for (const l of links) {
    let u: URL;
    try {
      u = new URL(l);
    } catch {
      add("FAIL", `not a valid URL: ${l}`);
      continue;
    }
    if (/\s/.test(l)) add("FAIL", `URL has a space: ${l}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") add("FAIL", `${l}: only http(s) links`);
    if (HARD_HOSTS.test(u.hostname)) {
      add("WARN", `${u.hostname} usually fails a basic fetch: paste the key text in the note and attach a screenshot showing the URL and date`);
      continue;
    }
    try {
      const r = await fetch(l, { redirect: "follow", signal: AbortSignal.timeout(20000), headers: { "user-agent": "Mozilla/5.0 (compatible; evidence-check)" } });
      const type = r.headers.get("content-type") ?? "";
      if (!r.ok) {
        add("WARN", `${l} answered ${r.status}: the judge may see only the URL. Attach the document and keep the link`);
        continue;
      }
      if (/pdf|csv|octet/i.test(type)) {
        add("OK", `${l} fetched (${type.split(";")[0]}); text not checked`);
        continue;
      }
      const text = strip(await r.text());
      pages.push(text);
      const words = text.split(/\s+/).filter(Boolean).length;
      if (words < 80) add("WARN", `${l} returned only ${words} words: probably built with JavaScript. Attach the page (PDF or screenshot) and keep the link`);
      else add("OK", `${l} fetched, ${words} words`);
    } catch (e) {
      add("WARN", `${l} could not be fetched (${e instanceof Error ? e.message : e}): attach the document and keep the link`);
    }
  }

  // --- note content
  if (note) {
    if (links.length === 0 && files.length === 0) add("WARN", "no link or file: the judge can only read your text. Link the original record");
    if (!DATE.test(note)) add("WARN", "no date found in the note: give the date of the fact and of the source");
    if (!/https?:\/\//.test(note) && links.length === 0) add("WARN", "the source is not named or linked");
    const m = note.match(MANIPULATION);
    if (m) add("FAIL", `"${m[0]}": do not address the judge or tell it what to conclude. Say what the fact is and why it bears on the criteria`);
    const o = note.match(OPINION);
    if (o) add("WARN", `"${o[0]}": opinion without a fact earns nothing. Lead with the fact`);
    if (note.length > 1500) add("WARN", "only the first part of a long source is read: put the part that matters first");

    // numbers in the note should be findable in what the judge can read
    const haystack = [...pages, ...fileText].join("\n").replace(/,/g, "");
    if (haystack) {
      const missing = numbersIn(note).filter((n) => !haystack.includes(n.replace(/,/g, "")));
      if (missing.length) {
        add("WARN", `numbers not found in the fetched pages or text attachments: ${missing.slice(0, 12).join(", ")}. Fine for numbers you computed (show the working), a problem for numbers you took from the source`);
      } else add("OK", "every number in the note appears in the sources");
    }
  }

  // --- report
  const order: Record<Level, number> = { FAIL: 0, WARN: 1, OK: 2 };
  for (const r of results.sort((a, b) => order[a.level] - order[b.level])) console.log(`${r.level.padEnd(4)}  ${r.msg}`);
  const fails = results.filter((r) => r.level === "FAIL").length;
  const warns = results.filter((r) => r.level === "WARN").length;
  console.log(`\n${fails ? "DO NOT SEND" : warns ? "REVIEW THE WARNINGS, then send" : "READY"} (${fails} fail, ${warns} warn)`);
  console.log("Before sending: npm run evidence -- list --market <address>   (is this fact already submitted?)");
  process.exit(fails ? 1 : 0);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
