import { join } from "node:path";
import { csv, type BotCommand } from "../client.ts";
import { findLanguage, loadGrammarDatabase, loadRegistry, type GrammarRecord, type LanguageEntry } from "../registry.ts";

const ROOT = join(import.meta.dir, "..", "..", "..");

function esc(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll(/[\r\n]+/g, " ").trim();
}

function codes(items: string[]): string {
  if (!items.length) return "none";
  return items.reduce((out, item, i) => `${out}${i ? " " : ""}\`${esc(item)}\``, "");
}

const STATUS_LABEL: Record<LanguageEntry["status"], string> = {
  stable: "Stable",
  beta: "Beta",
  planned: "Planned",
};

export function buildStatusReply(
  entries: LanguageEntry[],
  query: string,
  repository?: string,
  grammars?: GrammarRecord[],
): string {
  const entry = findLanguage(entries, query);
  if (!entry) {
    const known = entries.map((e) => `\`${e.slug}\``);
    const formLink = repository
      ? `https://github.com/${repository}/issues/new?template=add-language.yml`
      : "../../issues/new?template=add-language.yml";
    return `\
\`${esc(query)}\` is not in DiffLighted's registry yet.
Registered languages: ${csv(known) || "none yet"}.
To propose it, open an Add a language issue: ${formLink}
`;
  }

  const record = entry.grammar ? grammars?.find((g) => g.id === entry.grammar?.id) : undefined;
  const scopeNote = record?.scope ? `, scope \`${record.scope}\`` : "";
  const missingNote =
    grammars && entry.grammar && !record ? ", record missing from the grammar database" : "";
  const grammar = entry.grammar
    ? `${entry.grammar.id} v${entry.grammar.version} from the grammar database${scopeNote}${missingNote}`
    : "none";

  return `\
Status for ${entry.name} (\`${entry.slug}\`) from DiffLighted's registry.

Status: ${STATUS_LABEL[entry.status]}
Type: ${esc(entry.type)}
Aliases: ${codes(entry.aliases)}
Extensions: ${codes(entry.extensions)}
Grammar: ${grammar}
Samples checked: ${entry.samples.length}
Registry file: languages/${entry.slug}.yml
${entry.homepage ? `Homepage: ${entry.homepage}\n` : ""}\
`;
}

export default {
  name: "status",
  description: "Look a language up in the DiffLighted registry by slug, name, or alias",
  longDescription:
    "Status reads only languages/*.yml, DiffLighted's own registry. It does not consult GitHub Linguist. The reply gives the status (stable, beta, or planned), the type, aliases and extensions, its grammar database record, the number of sample files, and the registry file to edit. If the language is not registered yet, the reply lists the registered slugs and links the Add a language form.",
  usage: "status <language>",
  aliases: ["state", "lookup", "info", "show"],
  examples: ["status typescript", "status ts", "status rust"],
  async execute(interaction) {
    const entries =
      interaction.registryEntries ?? (await loadRegistry(join(ROOT, "languages")));
    const grammars =
      interaction.grammars ??
      [...(await loadGrammarDatabase(join(ROOT, "data", "grammars.yml"))).byId.values()];
    const query = interaction.args.reduce((out, arg) => (out ? `${out} ${arg}` : arg), "");
    if (!query) {
      return `Usage: \`@${interaction.botName} status <language>\`. Example: \`@${interaction.botName} status typescript\`.`;
    }
    return buildStatusReply(entries, query, interaction.repository, grammars);
  },
} satisfies BotCommand;
