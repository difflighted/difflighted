// DiffLighted's own registry. Linguist data is never the source of the table.
// The issue scanner uses Linguist only as an external reference.
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { load } from "js-yaml";

export type LanguageStatus = "stable" | "beta" | "planned" | "dev" | "unplanned" | "rejected";

/** A language's pointer into the grammar database (data/grammars.yml). */
export interface LanguageGrammar {
  id: string;
  version: number;
}

/** One grammar record in the database. */
export interface GrammarRecord {
  id: string;
  name: string;
  scope?: string;
  version: number;
}

export interface LanguageEntry {
  slug: string;
  name: string;
  aliases: string[];
  type: string;
  color?: string;
  extensions: string[];
  filenames: string[];
  interpreters: string[];
  grammar: LanguageGrammar | null;
  heuristic: string | null;
  status: LanguageStatus;
  samples: string[];
  homepage?: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9_-]*$/;
const STATUSES: LanguageStatus[] = ["stable", "beta", "planned", "dev", "unplanned", "rejected"];

function asStringArray(v: unknown, where: string, field: string): string[] {
  if (v == null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
    throw new Error(`${where}: ${field} must be a list of strings`);
  }
  return v as string[];
}

function normalizeEntry(raw: unknown, where: string): LanguageEntry {
  if (typeof raw !== "object" || raw === null) {
    throw new Error(`${where}: registry entry must be a YAML mapping`);
  }
  const r = raw as Record<string, unknown>;
  const slug = typeof r.slug === "string" ? r.slug.trim().toLowerCase() : "";
  const name = typeof r.name === "string" ? r.name.trim() : "";
  if (!SLUG_RE.test(slug)) throw new Error(`${where}: slug ${JSON.stringify(r.slug)} must match ${SLUG_RE}`);
  if (!name) throw new Error(`${where}: name is required`);

  const extensions = asStringArray(r.extensions, where, "extensions").map((e) =>
    e.startsWith(".") ? e.toLowerCase() : `.${e.toLowerCase()}`,
  );
  if (extensions.length === 0) throw new Error(`${where}: at least one extension is required`);

  const status = (typeof r.status === "string" ? r.status : "planned") as LanguageStatus;
  if (!STATUSES.includes(status)) {
    throw new Error(`${where}: status ${JSON.stringify(r.status)} must be one of stable, beta, planned, dev, unplanned, rejected`);
  }

  let grammar: LanguageGrammar | null = null;
  if (r.grammar != null) {
    if (typeof r.grammar !== "object") throw new Error(`${where}: grammar must be a mapping with id and version`);
    const g = r.grammar as Record<string, unknown>;
    const id = typeof g.id === "string" ? g.id.trim().toLowerCase() : "";
    if (!SLUG_RE.test(id)) throw new Error(`${where}: grammar.id must be a slug like "typescript"`);
    const version = g.version == null ? 1 : g.version;
    if (!Number.isInteger(version) || (version as number) < 1) throw new Error(`${where}: grammar.version must be a positive integer`);
    grammar = { id, version: version as number };
  }

  return {
    slug,
    name,
    aliases: asStringArray(r.aliases, where, "aliases"),
    type: typeof r.type === "string" && r.type.trim() ? r.type.trim() : "programming",
    color: typeof r.color === "string" && r.color.trim() ? r.color.trim() : undefined,
    extensions,
    filenames: asStringArray(r.filenames, where, "filenames"),
    interpreters: asStringArray(r.interpreters, where, "interpreters"),
    grammar,
    heuristic: typeof r.heuristic === "string" && r.heuristic.trim() ? r.heuristic.trim() : null,
    status,
    samples: asStringArray(r.samples, where, "samples"),
    homepage: typeof r.homepage === "string" && r.homepage.trim() ? r.homepage.trim() : undefined,
  };
}

/** Load + validate every registry entry in `dir`, sorted by display name. */
export async function loadRegistry(dir: string): Promise<LanguageEntry[]> {
  const files = (await readdir(dir))
    .filter((f) => /\.(ya?ml)$/i.test(f) && !f.startsWith("_") && !f.startsWith("."))
    .sort();

  const entries: LanguageEntry[] = [];
  const seenSlug = new Map<string, string>();
  const seenName = new Map<string, string>(); // lower(name|alias) -> file

  for (const file of files) {
    const where = `languages/${file}`;
    const entry = normalizeEntry(load(await Bun.file(join(dir, file)).text()), where);

    if (seenSlug.has(entry.slug)) throw new Error(`${where}: duplicate slug (also in ${seenSlug.get(entry.slug)})`);
    seenSlug.set(entry.slug, file);

    for (const key of [entry.name.toLowerCase(), entry.slug, ...entry.aliases.map((a) => a.toLowerCase())]) {
      const prev = seenName.get(key);
      if (prev && prev !== file) throw new Error(`${where}: name/alias ${JSON.stringify(key)} already used in ${prev}`);
      seenName.set(key, file);
    }
    entries.push(entry);
  }

  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

export interface GrammarDatabase {
  byId: Map<string, GrammarRecord>;
}

/** Load the grammar database (data/grammars.yml: a `grammars:` list). */
export async function loadGrammarDatabase(path: string): Promise<GrammarDatabase> {
  const raw = load(await Bun.file(path).text()) as { grammars?: unknown } | null;
  if (!raw || !Array.isArray(raw.grammars)) {
    throw new Error("grammar database must be a mapping with a grammars list");
  }
  const byId = new Map<string, GrammarRecord>();
  for (const item of raw.grammars as Record<string, unknown>[]) {
    const id = typeof item.id === "string" ? item.id.trim().toLowerCase() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!SLUG_RE.test(id)) throw new Error(`grammar database: bad grammar id ${JSON.stringify(item.id)}`);
    if (!name) throw new Error(`grammar database: grammar ${id} needs a name`);
    if (byId.has(id)) throw new Error(`grammar database: duplicate grammar id ${id}`);
    const version = item.version == null ? 1 : item.version;
    if (!Number.isInteger(version) || (version as number) < 1) {
      throw new Error(`grammar database: grammar ${id} version must be a positive integer`);
    }
    byId.set(id, {
      id,
      name,
      scope: typeof item.scope === "string" && item.scope.trim() ? item.scope.trim() : undefined,
      version: version as number,
    });
  }
  return { byId };
}

/** Fail when a language points at a grammar record that does not exist. */
export function assertGrammarRefs(entries: LanguageEntry[], db: GrammarDatabase): void {
  const missing: string[] = [];
  for (const e of entries) {
    if (e.grammar && !db.byId.has(e.grammar.id)) missing.push(`${e.slug} -> ${e.grammar.id}`);
  }
  if (missing.length) {
    const list = missing.reduce((out, m, i) => `${out}${i ? ", " : ""}${m}`, "");
    throw new Error(`languages reference missing grammar database records: ${list}`);
  }
}

/** Find an entry by slug, display name, or alias (case-insensitive). */
export function findLanguage(entries: LanguageEntry[], query: string): LanguageEntry | undefined {
  const wanted = [query.trim().toLowerCase(), query.trim().split(/\s+/)[0]?.toLowerCase() ?? ""].filter(Boolean);
  for (const q of wanted) {
    const hit = entries.find(
      (e) =>
        e.slug === q ||
        e.name.toLowerCase() === q ||
        e.aliases.some((a) => a.toLowerCase() === q),
    );
    if (hit) return hit;
  }
  return undefined;
}
