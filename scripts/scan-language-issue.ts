#!/usr/bin/env bun
/**
 * Scan an "Add a language" / "Change" issue against GitHub Linguist and
 * produce the bot reply comment (BOT_COMMENT.md + scan-result.json).
 *
 *   bun run scripts/scan-language-issue.ts [--kind add|change]
 *       [--body-file path] [--languages-file path] [--grammars-file path] [--grammar-db-file path]
 *
 * Body source: --body-file, else $ISSUE_BODY, else stdin.
 * Linguist data: --languages-file/--grammars-file, else fetched live from
 * github/linguist at $LINGUIST_REF (default "master").
 *
 * The scan is advisory: it always exits 0 when it completes (problems are
 * reported in the comment, not as a red workflow), and it never executes
 * sample code or matches the submitted heuristic regex against input
 * (compile-only check, to avoid ReDoS from untrusted issues). User-supplied
 * strings are escaped/truncated before being echoed into the comment.
 */
import { join } from "node:path";
import { parseIssue, type ParsedBody } from "@github/issue-parser";
import { load } from "js-yaml";
import { loadGrammarDatabase, type GrammarRecord } from "./bot/registry.ts";

const ROOT = join(import.meta.dir, "..");
const ISSUE_TEMPLATE_DIR = join(ROOT, ".github", "ISSUE_TEMPLATE");

/* ------------------------------------------------------------------ types */

export interface LinguistLanguage {
  type?: string;
  color?: string;
  aliases?: string[];
  extensions?: string[];
  filenames?: string[];
  interpreters?: string[];
  tm_scope?: string;
  group?: string;
  language_id?: number;
  [key: string]: unknown;
}

export type LinguistData = Record<string, LinguistLanguage>;

/** grammars.yml maps grammar source -> [scopes]; invert to scope -> sources. */
export type GrammarsData = Record<string, string[]>;

export interface LinguistIndexes {
  data: LinguistData;
  /** lowercased name or alias -> canonical name (aliases implicitly include name.downcase) */
  nameIndex: Map<string, string>;
  /** lowercased extension (with dot) -> canonical names */
  extensionIndex: Map<string, string[]>;
}

export type CheckLevel = "error" | "warning" | "ok" | "info";

export interface Check {
  level: CheckLevel;
  message: string;
}

export type IssueKind = "add" | "change";

export interface ScanResult {
  kind: IssueKind;
  /** Parsed summary fields, already sanitized for inclusion in a comment. */
  summary: Record<string, string>;
  checks: Check[];
  verdict: "ready-for-review" | "needs-info";
  labels: string[];
}

/* ------------------------------------------------------------- field access */

export function getString(parsed: ParsedBody, id: string): string {
  const v = parsed[id];
  if (typeof v === "string") return v.trim() === "_No response_" ? "" : v.trim();
  if (Array.isArray(v)) return v.join(", ").trim();
  return "";
}

function checkboxSelected(parsed: ParsedBody, id: string): boolean {
  const v = parsed[id];
  return typeof v === "object" && v !== null && !Array.isArray(v) && v.selected.length > 0;
}

export function parseList(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Sanitize untrusted user text for safe inclusion in a Markdown comment. */
export function inlineCode(raw: string, max = 90): string {
  const clean = raw.replaceAll("`", "'").replaceAll(/[\r\n]+/g, " ").trim().slice(0, max);
  return clean ? `\`${clean}\`` : "none";
}

/* ------------------------------------------------------------------ indexes */

export function buildIndexes(data: LinguistData): LinguistIndexes {
  const nameIndex = new Map<string, string>();
  const extensionIndex = new Map<string, string[]>();
  for (const [name, lang] of Object.entries(data)) {
    nameIndex.set(name.toLowerCase(), name);
    for (const alias of lang.aliases ?? []) nameIndex.set(alias.toLowerCase(), name);
    for (const ext of lang.extensions ?? []) {
      const key = ext.toLowerCase();
      const list = extensionIndex.get(key) ?? [];
      list.push(name);
      extensionIndex.set(key, list);
    }
  }
  return { data, nameIndex, extensionIndex };
}

export function buildGrammarIndex(raw: Record<string, unknown>): GrammarsData {
  const out: GrammarsData = {};
  for (const [source, scopes] of Object.entries(raw)) {
    if (!Array.isArray(scopes)) continue;
    for (const scope of scopes) {
      if (typeof scope !== "string") continue;
      (out[scope] ??= []).push(source);
    }
  }
  return out;
}

export function normalizeExtension(raw: string): string {
  const s = raw.trim().toLowerCase();
  return s.startsWith(".") ? s : `.${s}`;
}

const EXT_RE = /^\.[a-z0-9][a-z0-9._-]*$/;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const SCOPE_RE = /^source\.[A-Za-z0-9_.-]+$/;

function checkExtensionCollisions(
  rawExtensions: string[],
  excludeName: string | undefined,
  heuristic: string,
  checks: Check[],
  idx: LinguistIndexes,
): string[] {
  const normalized = rawExtensions.map(normalizeExtension);
  for (const ext of normalized) {
    if (!EXT_RE.test(ext)) {
      checks.push({ level: "error", message: `Extension ${inlineCode(ext)} is not a valid extension (expected e.g. \`.foo\`).` });
      continue;
    }
    const owners = (idx.extensionIndex.get(ext) ?? []).filter((n) => n !== excludeName);
    if (owners.length > 0) {
      const msg = `Extension ${inlineCode(ext)} is already used by ${owners.map((o) => inlineCode(o)).join(", ")} in Linguist.`;
      if (heuristic) {
        checks.push({ level: "warning", message: `${msg} A heuristic was provided, a maintainer must verify it (and upstream Linguist needs ≥2 samples per language sharing the extension).` });
      } else {
        checks.push({ level: "error", message: `${msg} A heuristic regex distinguishing the languages is required (upstream: lib/linguist/heuristics.yml).` });
      }
    }
  }
  return normalized;
}

function checkHeuristic(heuristic: string, checks: Check[]): void {
  if (!heuristic) return;
  try {
    new RegExp(heuristic); // compile-only; never matched against input (ReDoS-safe)
    checks.push({ level: "ok", message: `Heuristic regex ${inlineCode(heuristic, 60)} compiles. Note: maintainer must confirm Ruby/Onigmo compatibility upstream.` });
  } catch {
    checks.push({ level: "error", message: `Heuristic regex ${inlineCode(heuristic, 60)} does not compile.` });
  }
}

function checkGrammar(
  grammarId: string,
  tmScope: string,
  grammars: GrammarsData,
  localGrammars: GrammarRecord[] | undefined,
  checks: Check[],
): void {
  if (grammarId) {
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(grammarId)) {
      checks.push({ level: "error", message: `Grammar database ID ${inlineCode(grammarId)} must be a slug like \`typescript\`.` });
    } else if (localGrammars) {
      const record = localGrammars.find((g) => g.id === grammarId);
      if (record) {
        checks.push({ level: "ok", message: `Grammar ${inlineCode(grammarId)} is in the DiffLighted grammar database (scope ${inlineCode(record.scope ?? "none")}, v${record.version}).` });
      } else {
        checks.push({ level: "warning", message: `Grammar ${inlineCode(grammarId)} is not in the DiffLighted grammar database yet. A maintainer adds the record when this request is approved.` });
      }
    } else {
      checks.push({ level: "ok", message: `Grammar database ID ${inlineCode(grammarId)} has a valid slug.` });
    }
  }
  if (tmScope && tmScope !== "none") {
    if (!SCOPE_RE.test(tmScope)) {
      checks.push({ level: "error", message: `tm_scope ${inlineCode(tmScope)} does not look like a TextMate scope (expected e.g. \`source.foo\`, or \`none\`).` });
    } else if (tmScope in grammars) {
      checks.push({ level: "ok", message: `tm_scope ${inlineCode(tmScope)} is registered upstream (grammars.yml: ${inlineCode(grammars[tmScope][0], 70)}).` });
    } else {
      checks.push({ level: "warning", message: `tm_scope ${inlineCode(tmScope)} was not found in upstream grammars.yml, the grammar must be added upstream (script/add-grammar) before it can be highlighted like Linguist.` });
    }
  }
}

function checkSample(sample: string, licenseChecked: boolean, required: boolean, checks: Check[]): void {
  if (!sample) {
    if (required) checks.push({ level: "error", message: "No representative sample code provided. Linguist requires real-world samples (not \"Hello World\" tutorials), 2–3 preferred upstream." });
    return;
  }
  const lines = sample.split("\n").filter((l) => l.trim().length > 0).length;
  if (lines < 3) {
    checks.push({ level: "warning", message: `Sample is only ${lines} non-empty line(s), upstream samples must be representative real-world code, not just \"Hello World\"." ` });
  } else {
    checks.push({ level: "ok", message: `Sample code provided (${lines} non-empty lines). A maintainer still needs to judge representativeness/license.` });
  }
  if (!licenseChecked) {
    checks.push({ level: "error", message: "Sample license not confirmed, tick the license checkbox (sample must be your own MIT work or from an MIT/Apache-2.0/BSD source)." });
  }
}

function summarizeLinguist(name: string, lang: LinguistLanguage): string {
  const bits = [
    lang.type ? `type ${inlineCode(lang.type)}` : null,
    typeof lang.language_id === "number" ? `language_id ${inlineCode(String(lang.language_id))}` : null,
    lang.tm_scope ? `tm_scope ${inlineCode(lang.tm_scope)}` : null,
    lang.extensions?.length ? `extensions ${lang.extensions.map((e) => inlineCode(e)).join(" ")}` : null,
    lang.group ? `group ${inlineCode(lang.group)}` : null,
  ].filter(Boolean);
  return `**${name}** is known to Linguist (${bits.join(", ")}).`;
}

function finish(kind: IssueKind, summary: Record<string, string>, checks: Check[]): ScanResult {
  const hasErrors = checks.some((c) => c.level === "error");
  return {
    kind,
    summary,
    checks,
    verdict: hasErrors ? "needs-info" : "ready-for-review",
    labels: [
      "language-request",
      kind === "add" ? "add-language" : "change-language",
      hasErrors ? "needs-info" : "scan-passed",
    ],
  };
}

/* ----------------------------------------------------------------- scanners */

export function scanAdd(parsed: ParsedBody, idx: LinguistIndexes, grammars: GrammarsData, localGrammars?: GrammarRecord[]): ScanResult {
  const checks: Check[] = [];
  const name = getString(parsed, "language_name");
  const aliases = parseList(getString(parsed, "aliases"));
  const extensionsRaw = parseList(getString(parsed, "extensions"));
  const type = getString(parsed, "language_type");
  const color = getString(parsed, "color");
  const tmScope = getString(parsed, "tm_scope");
  const grammarId = getString(parsed, "grammar_id").toLowerCase();
  const sample = getString(parsed, "sample_code");
  const heuristic = getString(parsed, "heuristic");
  const usage = getString(parsed, "usage_evidence");

  const summary: Record<string, string> = {
    "Language name": inlineCode(name),
    Aliases: aliases.length ? aliases.map((a) => inlineCode(a)).join(" ") : "none",
    Extensions: extensionsRaw.length ? extensionsRaw.map((e) => inlineCode(normalizeExtension(e))).join(" ") : "none",
    Type: inlineCode(type),
    tm_scope: inlineCode(tmScope),
  };

  if (!name) checks.push({ level: "error", message: "Language name is missing." });
  const existingName = name ? idx.nameIndex.get(name.toLowerCase()) : undefined;
  if (existingName) {
    checks.push({ level: "info", message: summarizeLinguist(existingName, idx.data[existingName]) + " Adding it again usually means \"add DiffLighted support for a Linguist-known language\", then extensions/grammar should match upstream unless you are also proposing an upstream change." });
  } else if (name) {
    checks.push({ level: "warning", message: `**${inlineCode(name)}** is not in Linguist yet. For upstream Linguist that means the usage bar (≥2000 files/extension in the last year, or ≥200 for once-per-repo filenames; ≥200 unique repos guideline), 2–3 real-world samples, and an acceptable-license grammar. DiffLighted-only support does not need the upstream bar, but a maintainer must decide.` });
  }

  for (const alias of aliases) {
    const owner = idx.nameIndex.get(alias.toLowerCase());
    if (owner && owner !== existingName) {
      checks.push({ level: "error", message: `Alias ${inlineCode(alias)} already belongs to Linguist language ${inlineCode(owner)}, aliases must be unique (Linguist raises on duplicates).` });
    } else if (owner && owner === existingName) {
      checks.push({ level: "ok", message: `Alias ${inlineCode(alias)} already maps to ${inlineCode(owner)}.` });
    }
  }

  if (!extensionsRaw.length) checks.push({ level: "error", message: "No file extensions provided." });
  const extensions = checkExtensionCollisions(extensionsRaw, existingName, heuristic, checks, idx);
  if (existingName) {
    const upstream = (idx.data[existingName].extensions ?? []).map((e) => e.toLowerCase());
    const added = extensions.filter((e) => !upstream.includes(e));
    if (added.length) checks.push({ level: "warning", message: `New extension(s) ${added.map((e) => inlineCode(e)).join(" ")} are not in upstream ${inlineCode(existingName)}, upstream requires samples + in-the-wild usage evidence per extension.` });
  }

  if (!type) checks.push({ level: "error", message: "Linguist type is missing (programming / markup / data / prose)." });
  else if (!["programming", "markup", "data", "prose"].includes(type)) checks.push({ level: "error", message: `Type ${inlineCode(type)} is not a Linguist type (programming / markup / data / prose).` });

  if (color) {
    if (!COLOR_RE.test(color)) checks.push({ level: "error", message: `Color ${inlineCode(color)} is not a #RRGGBB hex color.` });
    else checks.push({ level: "ok", message: `Color ${inlineCode(color)} looks valid.` });
  } else if (type === "programming" || type === "markup") {
    checks.push({ level: "info", message: "No color provided, Linguist recommends a color (with rationale) for programming/markup languages." });
  }

  if (!grammarId) checks.push({ level: "warning", message: "No grammar database ID yet. The grammar record can be added when support is approved, but highlighting needs one eventually." });
  checkGrammar(grammarId, tmScope, grammars, localGrammars, checks);
  if (!tmScope) checks.push({ level: "warning", message: "No tm_scope provided (use `none` if there is no grammar yet)." });

  checkSample(sample, checkboxSelected(parsed, "sample_license"), true, checks);
  checkHeuristic(heuristic, checks);

  if (!usage) checks.push({ level: "error", message: "Evidence of usage (GitHub code-search URL) is missing." });
  else if (!/extension:|filename:|\/search\?/.test(usage)) checks.push({ level: "warning", message: "Usage evidence does not look like a GitHub code-search URL for the extension/filename (expected e.g. `extension:foo`)." });
  else checks.push({ level: "ok", message: "Usage evidence link provided, a maintainer must eyeball the counts/distribution (≥2000 files/yr, or ≥200 once-per-repo)." });

  return finish("add", summary, checks);
}

export function scanChange(parsed: ParsedBody, idx: LinguistIndexes, grammars: GrammarsData, localGrammars?: GrammarRecord[]): ScanResult {
  const checks: Check[] = [];
  const targetRaw = getString(parsed, "target_language");
  const changeType = getString(parsed, "change_type");
  const newName = getString(parsed, "new_name");
  const extensionsRaw = parseList(getString(parsed, "extensions"));
  const grammarId = getString(parsed, "grammar_id").toLowerCase();
  const tmScope = getString(parsed, "tm_scope");
  const heuristic = getString(parsed, "heuristic");
  const sample = getString(parsed, "sample_code");
  const reason = getString(parsed, "reason");

  const summary: Record<string, string> = {
    Target: inlineCode(targetRaw),
    "Type of change": inlineCode(changeType),
    ...(newName ? { "New name": inlineCode(newName) } : {}),
    Extensions: extensionsRaw.length ? extensionsRaw.map((e) => inlineCode(normalizeExtension(e))).join(" ") : "none",
    tm_scope: inlineCode(tmScope),
  };

  const targetName = targetRaw ? idx.nameIndex.get(targetRaw.toLowerCase()) : undefined;
  if (!targetRaw) checks.push({ level: "error", message: "Existing language name or alias is missing." });
  else if (!targetName) checks.push({ level: "error", message: `${inlineCode(targetRaw)} was not found in Linguist by name or alias. Check the spelling, or this is a DiffLighted-only language (a maintainer must confirm against the local registry once it exists).` });
  else checks.push({ level: "ok", message: `${inlineCode(targetRaw)} resolves to ${summarizeLinguist(targetName, idx.data[targetName])}` });

  if (!changeType) checks.push({ level: "error", message: "Type of change is missing." });

  if (changeType === "Rename language") {
    if (!newName) checks.push({ level: "error", message: "Rename selected but no new name provided." });
    else {
      const clash = idx.nameIndex.get(newName.toLowerCase());
      if (clash && clash !== targetName) checks.push({ level: "error", message: `New name ${inlineCode(newName)} already belongs to Linguist language ${inlineCode(clash)} (names/aliases must be unique).` });
      else checks.push({ level: "ok", message: `New name ${inlineCode(newName)} does not collide with Linguist names/aliases. Note: upstream keeps language_id stable across renames, DiffLighted should key by language_id/slug, not display name.` });
    }
  }

  if (changeType === "Add extension") {
    if (!extensionsRaw.length) checks.push({ level: "error", message: "\"Add extension\" selected but no extensions provided." });
    else {
      checkExtensionCollisions(extensionsRaw, targetName, heuristic, checks, idx);
      checkSample(sample, checkboxSelected(parsed, "sample_license"), true, checks);
    }
  }

  if (changeType === "Remove extension") {
    if (!extensionsRaw.length) checks.push({ level: "error", message: "\"Remove extension\" selected but no extensions provided." });
    else if (targetName) {
      const upstream = (idx.data[targetName].extensions ?? []).map((e) => e.toLowerCase());
      for (const e of extensionsRaw.map(normalizeExtension)) {
        if (upstream.includes(e)) checks.push({ level: "ok", message: `Extension ${inlineCode(e)} exists in upstream ${inlineCode(targetName)}, removing it is a DiffLighted-local change unless upstream agrees.` });
        else checks.push({ level: "warning", message: `Extension ${inlineCode(e)} is not in upstream ${inlineCode(targetName)} (${upstream.map((u) => inlineCode(u)).join(" ") || "none"}), check for a typo.` });
      }
    }
  }

  if (changeType === "Update grammar") {
    if (!grammarId && !tmScope) checks.push({ level: "error", message: "\"Update grammar\" selected but neither a grammar database ID nor a tm_scope was provided." });
    checkGrammar(grammarId, tmScope, grammars, localGrammars, checks);
  }

  if (changeType === "Fix heuristic") {
    if (!heuristic) checks.push({ level: "error", message: "\"Fix heuristic\" selected but no heuristic regex provided." });
    checkHeuristic(heuristic, checks);
  }
  if (heuristic && changeType !== "Fix heuristic") checkHeuristic(heuristic, checks);

  if (sample) checkSample(sample, checkboxSelected(parsed, "sample_license"), false, checks);
  if ((changeType === "Add extension" || changeType === "Fix heuristic") && !sample) {
    checks.push({ level: "warning", message: "No sample code included, samples are how a maintainer (and upstream) verify the extension/heuristic." });
  }

  if (!reason) checks.push({ level: "error", message: "Reason for the change is missing." });

  return finish("change", summary, checks);
}

/* ------------------------------------------------------------------- comment */

export function formatComment(result: ScanResult, linguistRef: string): string {
  const title = result.kind === "add" ? "Add a language" : "Change";
  const verdict =
    result.verdict === "ready-for-review"
      ? "Verdict: ready for maintainer review."
      : "Verdict: needs information. Fix the errors below.";
  const rows = Object.entries(result.summary).reduce(
    (out, [k, v]) => `${out}| ${k} | ${v} |
`,
    "",
  );
  const checks = result.checks.reduce((out, c) => `${out}- ${c.level}: ${c.message}\n`, "");
  return `<!-- difflighted-scan -->
Scan result for ${title} request, checked against [github/linguist](https://github.com/github/linguist) (\`${linguistRef}\`).

${verdict}

| Field | Value |
| --- | --- |
${rows}
Checks:

${checks}
Automated first pass. A maintainer still judges grammar quality, sample representativeness, and whether this is upstream Linguist work or DiffLighted-only support. Edit the issue body to re-scan, or comment \`@difflighted scan\`.
`;
}

/* ---------------------------------------------------------------------- main */

function argValue(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

async function loadYamlFileOrUrl(file: string | undefined, url: string): Promise<unknown> {
  const text = file ? await Bun.file(file).text() : await (await fetch(url)).text();
  return load(text);
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const bodyFile = argValue(args, "--body-file");
  const body = bodyFile
    ? await Bun.file(bodyFile).text()
    : (process.env.ISSUE_BODY ?? (await new Response(Bun.stdin.stream()).text()));

  const labels = (process.env.ISSUE_LABELS ?? "").split(",").map((s) => s.trim());
  const title = process.env.ISSUE_TITLE ?? "";
  const kindArg = argValue(args, "--kind");
  const kind: IssueKind =
    kindArg === "add" || kindArg === "change"
      ? kindArg
      : labels.includes("add-language") || title.startsWith("[Add language]")
        ? "add"
        : labels.includes("change-language") || title.startsWith("[Change]")
          ? "change"
          : "add"; // refined after parsing below if needed

  const templatePath = join(ISSUE_TEMPLATE_DIR, kind === "add" ? "add-language.yml" : "change-language.yml");
  const template = await Bun.file(templatePath).text();
  let parsed = parseIssue(body, template);
  // Fallback: if the chosen form parsed to almost nothing but the other has the
  // target field, it was the other form (e.g. title/labels missing in local runs).
  if (!kindArg && kind === "add" && !getString(parsed, "language_name") && !getString(parsed, "extensions")) {
    const altTemplate = await Bun.file(join(ISSUE_TEMPLATE_DIR, "change-language.yml")).text();
    const altParsed = parseIssue(body, altTemplate);
    if (getString(altParsed, "target_language")) {
      parsed = altParsed;
      return runScan("change", parsed, args);
    }
  }
  return runScan(kind, parsed, args);
}

async function runScan(kind: IssueKind, parsed: ParsedBody, args: string[]): Promise<number> {
  const ref = process.env.LINGUIST_REF ?? "master";
  const base = `https://raw.githubusercontent.com/github/linguist/${ref}`;
  const languagesRaw = await loadYamlFileOrUrl(
    argValue(args, "--languages-file"),
    `${base}/lib/linguist/languages.yml`,
  ) as LinguistData;
  let grammars: GrammarsData = {};
  try {
    const grammarsRaw = await loadYamlFileOrUrl(
      argValue(args, "--grammars-file"),
      `${base}/grammars.yml`,
    ) as Record<string, unknown>;
    grammars = buildGrammarIndex(grammarsRaw);
  } catch {
    console.error("warning: could not load grammars.yml; tm_scope->grammar checks skipped");
  }

  let localGrammars: GrammarRecord[] | undefined;
  try {
    const dbPath = argValue(args, "--grammar-db-file") ?? join(ROOT, "data", "grammars.yml");
    if (await Bun.file(dbPath).exists()) {
      localGrammars = [...(await loadGrammarDatabase(dbPath)).byId.values()];
    }
  } catch {
    console.error("warning: could not load the local grammar database; grammar ID checks skipped");
  }

  const idx = buildIndexes(languagesRaw);
  const result =
    kind === "add"
      ? scanAdd(parsed, idx, grammars, localGrammars)
      : scanChange(parsed, idx, grammars, localGrammars);
  const comment = formatComment(result, ref);

  await Bun.write(join(ROOT, "BOT_COMMENT.md"), comment);
  await Bun.write(join(ROOT, "scan-result.json"), JSON.stringify(result, null, 2) + "\n");
  await Bun.write(join(ROOT, "BOT_LABELS.txt"), result.labels.join("\n") + "\n");
  console.log(comment);
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
