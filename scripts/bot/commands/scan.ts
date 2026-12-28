import { join } from "node:path";
import { parseIssue, type ParsedBody } from "@github/issue-parser";
import { load } from "js-yaml";
import {
  buildGrammarIndex,
  buildIndexes,
  formatComment,
  getString,
  scanAdd,
  scanChange,
  type GrammarsData,
  type IssueKind,
  type LinguistData,
} from "../../scan-language-issue.ts";
import type { BotCommand, CommandInteraction } from "../client.ts";
import { loadGrammarDatabase } from "../registry.ts";

const TEMPLATE_DIR = join(import.meta.dir, "..", "..", "..", ".github", "ISSUE_TEMPLATE");

async function fetchYaml(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`fetch ${url} -> ${res.status}`);
  return load(await res.text());
}

export function inferKind(labels: string[], title: string): IssueKind {
  if (labels.includes("change-language") || title.startsWith("[Change]")) return "change";
  return "add";
}

async function executeScan(interaction: CommandInteraction) {
  const issueBody = interaction.issue.body;
  if (!issueBody.trim()) {
    return {
      body: "`scan` only works on Add a language and Change issues created from the issue forms.",
    };
  }

  const addTemplate = await Bun.file(join(TEMPLATE_DIR, "add-language.yml")).text();
  const changeTemplate = await Bun.file(join(TEMPLATE_DIR, "change-language.yml")).text();
  let kind = inferKind(interaction.issue.labels, interaction.issue.title);
  let parsed: ParsedBody =
    kind === "add" ? parseIssue(issueBody, addTemplate) : parseIssue(issueBody, changeTemplate);

  // The title or labels can be missing on hand-written issues. Try the
  // other form before giving up on the parse.
  if (kind === "add" && !getString(parsed, "language_name")) {
    const alt = parseIssue(issueBody, changeTemplate);
    if (getString(alt, "target_language")) { kind = "change"; parsed = alt; }
  } else if (kind === "change" && !getString(parsed, "target_language")) {
    const alt = parseIssue(issueBody, addTemplate);
    if (getString(alt, "language_name")) { kind = "add"; parsed = alt; }
  }

  const ref = process.env.LINGUIST_REF ?? "master";
  const base = `https://raw.githubusercontent.com/github/linguist/${ref}`;
  let languages: LinguistData;
  try {
    languages = (await fetchYaml(`${base}/lib/linguist/languages.yml`)) as LinguistData;
  } catch (err) {
    return {
      body: `Could not fetch the Linguist reference data (${err instanceof Error ? err.message : String(err)}). Please run \`@${interaction.botName} scan\` again in a moment.`,
    };
  }
  let grammars: GrammarsData = {};
  try {
    grammars = buildGrammarIndex((await fetchYaml(`${base}/grammars.yml`)) as Record<string, unknown>);
  } catch {
    // Scope checks are best effort. The scan still reports everything else.
  }

  let localGrammars;
  try {
    localGrammars = [
      ...(await loadGrammarDatabase(join(import.meta.dir, "..", "..", "..", "data", "grammars.yml"))).byId.values(),
    ];
  } catch {
    localGrammars = undefined;
  }

  const idx = buildIndexes(languages);
  const result =
    kind === "add"
      ? scanAdd(parsed, idx, grammars, localGrammars)
      : scanChange(parsed, idx, grammars, localGrammars);
  return { body: formatComment(result, ref), labels: result.labels, mode: "upsert-scan" as const };
}

export default {
  name: "scan",
  description: "Re-scan this Add a language or Change issue against the Linguist reference data",
  longDescription:
    "Scan parses the issue form fields and checks them against the current GitHub Linguist languages.yml and grammars.yml data. It reports whether the name or an alias already exists upstream, whether an extension is already claimed by another language, whether a heuristic regex is needed and compiles, and whether the grammar scope is registered upstream. It never runs the sample code that was submitted. When a scan comment already exists on the issue, scan edits that comment in place.",
  usage: "scan",
  aliases: ["rescan", "validate", "analyze", "analyse"],
  examples: ["scan"],
  async execute(interaction) {
    return executeScan(interaction);
  },
} satisfies BotCommand;
