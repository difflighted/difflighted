import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { GrammarRecord, LanguageEntry } from "./registry.ts";

export interface CommandResult {
  body: string;
  labels?: string[];
  mode?: "comment" | "upsert-scan";
}

export interface CommandInteraction {
  client: BotClient;
  commandName: string;
  args: string[];
  botName: string;
  author: string;
  authorAssociation: string;
  repository?: string;
  issue: { title: string; labels: string[]; body: string };
  registryEntries?: LanguageEntry[];
  grammars?: GrammarRecord[];
}

export interface BotCommand {
  name: string;
  description: string;
  longDescription: string;
  usage: string;
  aliases: string[];
  examples: string[];
  execute(interaction: CommandInteraction): Promise<CommandResult | string>;
}

export interface MessageCreateEvent {
  content: string;
  author: string;
  authorAssociation: string;
  repository?: string;
  botName?: string;
  issue: { title: string; labels: string[]; body: string };
  registryEntries?: LanguageEntry[];
  grammars?: GrammarRecord[];
}

export interface BotCommandInvocation {
  name: string;
  args: string[];
  mention: string;
  raw: string;
}

export function csv(items: string[]): string {
  return items.reduce((out, item, i) => `${out}${i ? ", " : ""}${item}`, "");
}

// Mentions quoted inside code are documentation, not invocations.
function stripCode(body: string): string {
  return body
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/`([^`\n]*)`/g, (_m, inner: string) =>
      inner.includes("@") || /\/\w+\s/.test(inner) ? " " : ` ${inner} `,
    );
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function parseBotCommand(
  body: string,
  botName = "difflighted",
): BotCommandInvocation | null {
  const clean = stripCode(body);
  const name = escapeRegExp(botName);
  const patterns = [
    new RegExp(`(@${name})\\b[\\s:,-]*([A-Za-z?\\-]+)?[^\\S\\n]*([^\\n]*)`, "i"),
    new RegExp(`(/${name})\\b[\\s:,-]*([A-Za-z?\\-]+)?[^\\S\\n]*([^\\n]*)`, "i"),
  ];

  let best: RegExpExecArray | null = null;
  for (const re of patterns) {
    const m = re.exec(clean);
    if (m && (!best || m.index < best.index)) best = m;
  }
  if (!best) return null;

  const raw = (best[2] ?? "").toLowerCase();
  const args = (best[3] ?? "")
    .split(/\s+/)
    .map((t) => t.replaceAll("`", "").replace(/^[,;:]+|[,;:]+$/g, ""))
    .filter(Boolean);
  return { name: raw === "" ? "help" : raw, args, mention: best[1], raw };
}

export class BotClient {
  readonly commands = new Map<string, BotCommand>();
  private readonly aliases = new Map<string, string>();

  registerCommand(command: BotCommand): this {
    if (!command.name || typeof command.execute !== "function") {
      throw new Error("invalid command module: name and execute are required");
    }
    if (this.commands.has(command.name)) {
      throw new Error(`duplicate command registered: ${command.name}`);
    }
    this.commands.set(command.name, command);
    for (const alias of command.aliases) this.aliases.set(alias, command.name);
    return this;
  }

  getCommand(name: string): BotCommand | undefined {
    return this.commands.get(name) ?? this.commands.get(this.aliases.get(name) ?? "");
  }

  // A new file in commands/ registers itself. No central list to update.
  async loadCommandsFromDirectory(dir: string): Promise<string[]> {
    const files = (await readdir(dir))
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .sort();
    const loaded: string[] = [];
    for (const file of files) {
      const mod = (await import(pathToFileURL(join(dir, file)).href)) as {
        default?: BotCommand;
      };
      if (!mod.default) throw new Error(`commands/${file}: no default export`);
      this.registerCommand(mod.default);
      loaded.push(mod.default.name);
    }
    return loaded;
  }

  async handleMessageCreate(
    event: MessageCreateEvent,
  ): Promise<CommandResult | null> {
    const botName = event.botName || "difflighted";
    const parsed = parseBotCommand(event.content, botName);
    if (!parsed) return null;

    const interaction: CommandInteraction = {
      client: this,
      commandName: parsed.name,
      args: parsed.args,
      botName,
      author: event.author,
      authorAssociation: event.authorAssociation,
      repository: event.repository,
      issue: event.issue,
      registryEntries: event.registryEntries,
      grammars: event.grammars,
    };

    const command = this.getCommand(parsed.name);
    if (!command) {
      return { body: `Unknown command \`${parsed.raw}\`. Run \`@${botName} help\` for the list of commands.` };
    }

    const result = await command.execute(interaction);
    return typeof result === "string" ? { body: result } : result;
  }
}
