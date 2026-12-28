import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseIssue } from "@github/issue-parser";
import {
  buildGrammarIndex,
  buildIndexes,
  formatComment,
  scanAdd,
  scanChange,
  type LinguistData,
} from "./scan-language-issue.ts";

const TEMPLATE_DIR = join(import.meta.dir, "..", ".github", "ISSUE_TEMPLATE");
const addTemplate = await Bun.file(join(TEMPLATE_DIR, "add-language.yml")).text();
const changeTemplate = await Bun.file(join(TEMPLATE_DIR, "change-language.yml")).text();

const LINGUIST: LinguistData = {
  TypeScript: {
    type: "programming",
    color: "#3178c6",
    aliases: ["ts"],
    extensions: [".ts"],
    tm_scope: "source.ts",
    language_id: 380,
  },
  JavaScript: {
    type: "programming",
    color: "#f1e05a",
    aliases: ["js", "node"],
    extensions: [".js"],
    tm_scope: "source.js",
    language_id: 183,
  },
  C: { type: "programming", extensions: [".c", ".h"], tm_scope: "source.c" },
  "C++": { type: "programming", aliases: ["cpp"], extensions: [".cpp", ".h"], tm_scope: "source.c++" },
};
const GRAMMARS = buildGrammarIndex({
  "vendor/grammars/TypeScript": ["source.ts"],
  "vendor/grammars/JavaScript": ["source.js"],
});
const idx = buildIndexes(LINGUIST);

function section(label: string, value: string): string {
  return `### ${label}\n\n${value}\n`;
}

const LICENSE_OK =
  "- [x] The sample is my own work released under MIT, or is from a source with an accepted license (MIT/Apache-2.0/BSD) linked above.";

function addBody(overrides: Record<string, string> = {}): string {
  const f = {
    "Language name": "Zorblax",
    "Aliases (comma-separated)": "zor",
    "File extensions (comma-separated)": ".zorblax",
    "Linguist type": "programming",
    "Color (hex, optional)": "#A774FF",
    "TextMate scope (tm_scope)": "source.zorblax",
    "Grammar database ID": "zorblax",
    "Representative sample code": "zorblax main {\n  connect(port)\n  serve()\n}\n",
    "Heuristic regex (if your extension is shared)": "",
    "Evidence of usage (GitHub code-search URL)": "https://github.com/search?q=extension%3Azorblax&type=code",
    "Sample license": LICENSE_OK,
    ...overrides,
  };
  return Object.entries(f).map(([k, v]) => section(k, v)).join("\n");
}

function changeBody(overrides: Record<string, string> = {}): string {
  const f = {
    "Existing language name or alias": "ts",
    "Type of change": "Rename language",
    "New name (rename only)": "TypeScriptNext",
    "File extensions (comma-separated)": "",
    "Grammar database ID": "",
    "TextMate scope (tm_scope)": "",
    "Heuristic regex": "",
    "Representative sample code (optional unless adding an extension)": "",
    "Reason for the change": "Upstream renamed it.",
    "Sample license": "",
    ...overrides,
  };
  return Object.entries(f).map(([k, v]) => section(k, v)).join("\n");
}

describe("scanAdd", () => {
  test("clean new language passes with no errors", () => {
    const r = scanAdd(parseIssue(addBody(), addTemplate), idx, GRAMMARS);
    expect(r.verdict).toBe("ready-for-review");
    expect(r.checks.some((c) => c.level === "error")).toBe(false);
    expect(r.labels).toContain("scan-passed");
  });

  test("existing language with its own extension is a support request, no heuristic needed", () => {
    const body = addBody({
      "Language name": "TypeScript",
      "File extensions (comma-separated)": ".ts",
      "TextMate scope (tm_scope)": "source.ts",
    });
    const r = scanAdd(parseIssue(body, addTemplate), idx, GRAMMARS);
    expect(r.verdict).toBe("ready-for-review");
    expect(r.checks.some((c) => c.level === "info" && c.message.includes("known to Linguist"))).toBe(true);
    // .ts is TypeScript's own extension: collision check excludes itself,
    // and there is no *new*-extension warning either.
    expect(r.checks.some((c) => c.message.includes("already used by"))).toBe(false);
    expect(r.checks.some((c) => c.message.includes("not in upstream"))).toBe(false);
  });

  test("duplicate alias is an error", () => {
    const body = addBody({ "Aliases (comma-separated)": "js" });
    const r = scanAdd(parseIssue(body, addTemplate), idx, GRAMMARS);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("already belongs"))).toBe(true);
  });

  test("shared extension of a different language requires heuristic", () => {
    const body = addBody({ "File extensions (comma-separated)": ".h" });
    const r = scanAdd(parseIssue(body, addTemplate), idx, GRAMMARS);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("already used by"))).toBe(true);
  });

  test("missing license confirmation is an error", () => {
    const body = addBody({ "Sample license": "- [ ] The sample is my own work released under MIT, or is from a source with an accepted license (MIT/Apache-2.0/BSD) linked above." });
    const r = scanAdd(parseIssue(body, addTemplate), idx, GRAMMARS);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("license"))).toBe(true);
  });
});

describe("scanChange", () => {
  test("rename via alias resolves target and passes", () => {
    const r = scanChange(parseIssue(changeBody(), changeTemplate), idx, GRAMMARS);
    expect(r.verdict).toBe("ready-for-review");
    expect(r.checks.some((c) => c.message.includes("resolves to **TypeScript**"))).toBe(true);
  });

  test("rename to an existing name is an error", () => {
    const body = changeBody({ "New name (rename only)": "JavaScript" });
    const r = scanChange(parseIssue(body, changeTemplate), idx, GRAMMARS);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("already belongs"))).toBe(true);
  });

  test("add shared extension without heuristic is an error", () => {
    const body = changeBody({
      "Type of change": "Add extension",
      "New name (rename only)": "",
      "File extensions (comma-separated)": ".h",
      "Representative sample code (optional unless adding an extension)": "int main() {\n  return 0;\n}\n",
      "Sample license": "- [x] If I included sample code, it is my own work released under MIT, or from a source with an accepted license (MIT/Apache-2.0/BSD).",
    });
    const r = scanChange(parseIssue(body, changeTemplate), idx, GRAMMARS);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("already used by"))).toBe(true);
  });

  test("unknown target is an error", () => {
    const body = changeBody({ "Existing language name or alias": "Nosuchlang" });
    const r = scanChange(parseIssue(body, changeTemplate), idx, GRAMMARS);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("was not found"))).toBe(true);
  });
});

describe("formatComment", () => {
  test("contains upsert marker and verdict", () => {
    const r = scanAdd(parseIssue(addBody(), addTemplate), idx, GRAMMARS);
    const comment = formatComment(r, "master");
    expect(comment).toContain("<!-- difflighted-scan -->");
    expect(comment).toContain("ready for maintainer review");
    expect(comment).toContain("Zorblax");
  });
});

describe("grammar database checks", () => {
  test("grammar ID present in the local database passes with scope and version", () => {
    const body = addBody();
    const local = [{ id: "zorblax", name: "Zorblax", scope: "source.zorblax", version: 3 }];
    const r = scanAdd(parseIssue(body, addTemplate), idx, GRAMMARS, local);
    expect(r.checks.some((c) => c.level === "ok" && c.message.includes("grammar database (scope"))).toBe(true);
  });

  test("grammar ID missing from the local database is a warning, not an error", () => {
    const body = addBody();
    const r = scanAdd(parseIssue(body, addTemplate), idx, GRAMMARS, []);
    expect(r.checks.some((c) => c.level === "warning" && c.message.includes("not in the DiffLighted grammar database"))).toBe(true);
    expect(r.checks.some((c) => c.level === "error" && c.message.includes("grammar"))).toBe(false);
  });
});
