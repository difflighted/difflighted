#!/usr/bin/env bun
/**
 * Render README.md from the MDX templates in .github/templates/<name>.mdx.
 *
 * Run with Bun (no build step — Bun executes TypeScript directly):
 *
 *   bun run scripts/render-readme.ts           # write README.md
 *   bun run scripts/render-readme.ts --check   # exit 1 if README.md is stale
 *
 * How it works:
 *  - Each template is real MDX, parsed with remark-mdx (the standard MDX
 *    parser: JSX is NOT compiled/evaluated by remark-mdx, it only parses).
 *  - `{expression}` nodes (mdxTextExpression / mdxFlowExpression) are
 *    evaluated against a typed context object supplied by a generator below,
 *    then spliced back into the source by byte offset. Raw Markdown
 *    formatting is therefore preserved exactly; no React/JSX runtime needed.
 *  - Typed logic lives in this file (generators), templates stay declarative.
 *    MDX expressions are parsed with acorn (plain JS), so TS annotations like
 *    `(row: LanguageEntry)` inside `{...}` do not parse — put that code here.
 *  - Templates are trusted repo code (same trust level as this script):
 *    expressions are evaluated with `new Function`.
 */
import { join } from "node:path";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMdx from "remark-mdx";
import { assertGrammarRefs, loadGrammarDatabase, loadRegistry, type LanguageEntry, type LanguageStatus } from "./bot/registry.ts";

const ROOT = join(import.meta.dir, "..");
const TEMPLATE_DIR = join(ROOT, ".github", "templates");
const REGISTRY_DIR = join(ROOT, "languages");
const GRAMMAR_DB = join(ROOT, "data", "grammars.yml");
const OUTPUT = join(ROOT, "README.md");

const parser = unified().use(remarkParse).use(remarkMdx);

/* ------------------------------------------------------------------ types */

/** Minimal mdast shape we walk (remark-mdx adds the mdx* node types). */
interface MdxNode {
  type: string;
  value?: string;
  children?: MdxNode[];
  position?: {
    start: { offset?: number; line: number; column: number };
    end: { offset?: number; line: number; column: number };
  };
}

type TemplateContext = Record<string, unknown>;

interface HeaderContext {
  title: string;
  tagline: string;
  languageCount: number;
  stableCount: number;
}

interface TableContext {
  rowsMarkdown: string;
}

interface ReadmeContext {
  generatedBanner: string;
  header: string;
  table: string;
}

const GENERATED_BANNER = `<!--
  GENERATED FILE — do not edit README.md directly.
  Edit the templates in .github/templates/ and the registry in languages/
  instead; the Bun script (scripts/render-readme.ts) regenerates README.md
  from them. DiffLighted's registry is independent of GitHub Linguist.
-->`;

/* --------------------------------------------------------- MDX rendering */

async function evaluateExpression(
  expr: string,
  ctx: TemplateContext,
  where: string,
): Promise<string> {
  const trimmed = expr.trim();
  if (trimmed === "" || trimmed.startsWith("/*")) return ""; // {/* comment */}

  const keys = Object.keys(ctx);
  const values = keys.map((k) => ctx[k]);
  // Async arrow wrapper: lets expressions use `await` if they ever need to.
  const factory = new Function(
    ...keys,
    `"use strict"; return (async () => (${expr}));`,
  ) as (...args: unknown[]) => () => Promise<unknown>;

  let result: unknown;
  try {
    result = await factory(...values)();
  } catch (err) {
    throw new Error(
      `${where}: failed to evaluate {${expr}} — ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (result == null) return "";
  if (typeof result === "string") return result;
  if (typeof result === "number" || typeof result === "boolean")
    return String(result);
  if (Array.isArray(result)) return result.map(String).join("\n");
  throw new TypeError(
    `${where}: {${expr}} produced ${typeof result}; generators must return ` +
      `string | number | boolean | string[]. For structured content, ` +
      `build the Markdown string in a typed generator in this file.`,
  );
}

function collectExpressions(node: MdxNode, out: MdxNode[], where: string): void {
  if (node.type === "mdxjsEsm") {
    throw new Error(
      `${where}: import/export blocks in templates are not supported by this renderer — ` +
        `move TypeScript logic into a typed generator in scripts/render-readme.ts.`,
    );
  }
  if (node.type.startsWith("mdxJsx")) {
    throw new Error(
      `${where}: JSX elements (<${node.type}>) are not supported when emitting Markdown — ` +
        `return a Markdown string from a generator instead.`,
    );
  }
  if (node.type === "mdxTextExpression" || node.type === "mdxFlowExpression") {
    out.push(node);
    return;
  }
  for (const child of node.children ?? []) collectExpressions(child, out, where);
}

async function renderTemplate(
  name: string,
  ctx: TemplateContext,
): Promise<string> {
  const path = join(TEMPLATE_DIR, `${name}.mdx`);
  const where = `.github/templates/${name}.mdx`;
  const source = await Bun.file(path).text();
  const tree = parser.parse(source) as unknown as MdxNode;

  const exprs: MdxNode[] = [];
  collectExpressions(tree, exprs, where);

  // Replace from the end of the file backwards so earlier offsets stay valid.
  exprs.sort(
    (a, b) => (b.position?.start.offset ?? 0) - (a.position?.start.offset ?? 0),
  );
  let out = source;
  for (const node of exprs) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start == null || end == null || typeof node.value !== "string") {
      throw new Error(`${where}: expression node without source position`);
    }
    const value = await evaluateExpression(node.value, ctx, where);
    out = out.slice(0, start) + value + out.slice(end);
  }
  return out;
}

/* -------------------------------------------------------------- generators */

function escapeCell(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", " ").trim();
}

// The table is built from DiffLighted's OWN registry (languages/*.yml),
// loaded by scripts/bot/registry.ts, never from GitHub Linguist data. Grammars are referenced from the grammar database in data/grammars.yml.
// Keep the output deterministic (loadRegistry sorts by name; no timestamps)
// or every CI run makes a new commit.

function codeSpan(text: string): string {
  return `\`${escapeCell(text)}\``;
}

function statusCell(status: LanguageStatus): string {
  switch (status) {
    case "stable": return "✅ Stable";
    case "beta": return "🧪 Beta";
    case "planned": return "📝 Planned";
  }
}

function grammarCell(e: LanguageEntry): string {
  if (!e.grammar) return "none";
  return `${codeSpan(e.grammar.id)} v${e.grammar.version}`;
}

async function generateHeader(entries: LanguageEntry[]): Promise<string> {
  const ctx: HeaderContext = {
    title: "difflighted",
    tagline: "The language savant but for your computer, your Git service",
    languageCount: entries.length,
    stableCount: entries.filter((e) => e.status === "stable").length,
  };
  return (await renderTemplate("header", { ...ctx })).trim();
}

async function generateTable(entries: LanguageEntry[]): Promise<string> {
  const rowsMarkdown = entries.length
    ? entries
        .map((e) =>
          [
            `**${escapeCell(e.name)}**`,
            e.aliases.length ? e.aliases.map(codeSpan).join(" ") : "—",
            escapeCell(e.type),
            e.extensions.map(codeSpan).join(" "),
            grammarCell(e),
            statusCell(e.status),
          ].join(" | "),
        )
        .map((row) => `| ${row} |`)
        .join("\n")
    : "| — | — | — | — | — | — |";
  const ctx: TableContext = { rowsMarkdown };
  return (await renderTemplate("table", { ...ctx })).trim();
}

/* ------------------------------------------------------------------- main */

async function main(): Promise<number> {
  const entries = await loadRegistry(REGISTRY_DIR);
  assertGrammarRefs(entries, await loadGrammarDatabase(GRAMMAR_DB));
  const header = await generateHeader(entries);
  const table = await generateTable(entries);
  const ctx: ReadmeContext = { generatedBanner: GENERATED_BANNER, header, table };
  const rendered = `${(await renderTemplate("readme", { ...ctx })).trim()}\n`;

  if (process.argv.includes("--check")) {
    const current = (await Bun.file(OUTPUT).exists())
      ? await Bun.file(OUTPUT).text()
      : "";
    if (current !== rendered) {
      console.error(
        "README.md is out of date. Regenerate it with:\n  bun run scripts/render-readme.ts",
      );
      return 1;
    }
    console.log("README.md is up to date.");
    return 0;
  }

  await Bun.write(OUTPUT, rendered);
  console.log(`Wrote ${OUTPUT}`);
  return 0;
}

process.exit(await main());
