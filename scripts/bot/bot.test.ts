import { describe, expect, test } from "bun:test";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BotClient, parseBotCommand, type MessageCreateEvent } from "./client.ts";
import { buildApproveReply, isMaintainer } from "./commands/approve.ts";
import { buildStatusReply } from "./commands/status.ts";
import { findLanguage, loadRegistry, type LanguageEntry } from "./registry.ts";

const COMMANDS_DIR = join(import.meta.dir, "commands");

function event(content: string, extra: Partial<MessageCreateEvent> = {}): MessageCreateEvent {
  return {
    content,
    author: "alice",
    authorAssociation: "NONE",
    repository: "owner/repo",
    issue: { title: "", labels: [], body: "" },
    ...extra,
  };
}

async function loadedClient(): Promise<BotClient> {
  const client = new BotClient();
  await client.loadCommandsFromDirectory(COMMANDS_DIR);
  return client;
}

describe("parseBotCommand", () => {
  test("@mention with command and arg", () => {
    const c = parseBotCommand("@difflighted status typescript");
    expect(c?.name).toBe("status");
    expect(c?.args).toEqual(["typescript"]);
  });

  test("slash form", () => {
    expect(parseBotCommand("/difflighted scan")?.name).toBe("scan");
  });

  test("bare mention defaults to help", () => {
    expect(parseBotCommand("hey @difflighted")?.name).toBe("help");
  });

  test("alias words pass through raw (the client resolves them)", () => {
    expect(parseBotCommand("@difflighted rescan")?.name).toBe("rescan");
    expect(parseBotCommand("@difflighted state ts")?.name).toBe("state");
  });

  test("no mention -> null", () => {
    expect(parseBotCommand("just a comment about typescript")).toBeNull();
  });

  test("mention inside fenced code is ignored", () => {
    expect(parseBotCommand("example:\n```\n@difflighted status typescript\n```")).toBeNull();
  });

  test("unknown command word passes through raw for the client to resolve", () => {
    const c = parseBotCommand("@difflighted frobnicate");
    expect(c?.name).toBe("frobnicate");
    expect(c?.raw).toBe("frobnicate");
  });

  test("custom bot name", () => {
    expect(parseBotCommand("@mybot help", "mybot")?.name).toBe("help");
    expect(parseBotCommand("@difflighted help", "mybot")).toBeNull();
  });
});

describe("BotClient dispatch (discord.js-style)", () => {
  test("loadCommandsFromDirectory auto-discovers commands/*", async () => {
    const names = await loadedClient().then((c) => [...c.commands.keys()]);
    expect(names.sort()).toEqual(["approve", "help", "scan", "status"]);
  });

  test("routes a mention to execute(interaction)", async () => {
    const client = new BotClient();
    client.registerCommand({
      name: "ping",
      description: "Ping",
      longDescription: "Replies with pong.",
      usage: "ping [text]",
      aliases: [],
      examples: ["ping hello"],
      async execute(i) {
        return `pong ${i.args[0] ?? ""} from @${i.author}`;
      },
    });
    const r = await client.handleMessageCreate(event("@difflighted ping hello"));
    expect(r?.body).toBe("pong hello from @alice");
  });

  test("no mention -> null result", async () => {
    const client = await loadedClient();
    expect(await client.handleMessageCreate(event("hello"))).toBeNull();
  });

  test("help is generated from the live registry", async () => {
    const client = await loadedClient();
    const r = await client.handleMessageCreate(event("@difflighted help"));
    expect(r?.body).toContain("@difflighted status <language>");
    expect(r?.body).toContain("@difflighted approve");
  });

  test("unknown command falls back to generated help", async () => {
    const client = await loadedClient();
    const r = await client.handleMessageCreate(event("@difflighted frobnicate"));
    expect(r?.body).toContain("Unknown command `frobnicate`");
    expect(r?.body).toContain("Run `@difflighted help`");
  });
});

describe("registry", () => {
  test("loads, validates, sorts; finds by slug/name/alias", async () => {
    const dir = await mkdtemp(join(tmpdir(), "difflighted-registry-"));
    await writeFile(
      join(dir, "typescript.yml"),
      `slug: typescript
name: TypeScript
aliases: [ts]
type: programming
extensions: [.ts]
grammar: { id: typescript, version: 2 }
status: beta
`,
    );
    await writeFile(join(dir, "_example.yml"), "slug: ignored\nname: Ignored\nextensions: [.x]\n");
    const entries = await loadRegistry(dir);
    expect(entries).toHaveLength(1);
    expect(findLanguage(entries, "ts")?.slug).toBe("typescript");
    expect(findLanguage(entries, "rust")).toBeUndefined();
  });

  test("duplicate alias across files is an error", async () => {
    const dir = await mkdtemp(join(tmpdir(), "difflighted-registry-"));
    const body = (slug: string) => `slug: ${slug}\nname: ${slug}\naliases: [same]\nextensions: [.x]\n`;
    await writeFile(join(dir, "a.yml"), body("aaa"));
    await writeFile(join(dir, "b.yml"), body("bbb"));
    expect(loadRegistry(dir)).rejects.toThrow("already used");
  });
});

const ENTRY: LanguageEntry = {
  slug: "typescript",
  name: "TypeScript",
  aliases: ["ts"],
  type: "programming",
  color: "#3178c6",
  extensions: [".ts", ".mts"],
  filenames: [],
  interpreters: [],
  grammar: { id: "typescript", version: 1 },
  heuristic: null,
  status: "beta",
  samples: [],
};

describe("status / approve commands", () => {
  test("status found renders registry data (direct + via client)", async () => {
    expect(buildStatusReply([ENTRY], "ts", "owner/repo")).toContain("`.ts`");
    const client = await loadedClient();
    const r = await client.handleMessageCreate(
      event("@difflighted status ts", { registryEntries: [ENTRY] }),
    );
    expect(r?.body).toContain("Status for TypeScript (`typescript`)");
    expect(r?.body).toContain("typescript v1 from the grammar database");
  });

  test("status not found suggests the Add form", () => {
    expect(buildStatusReply([ENTRY], "rust", "owner/repo")).toContain("add-language.yml");
  });

  test("approve authorization (direct + via client labels)", async () => {
    expect(isMaintainer("alice", "MEMBER")).toBe(true);
    expect(isMaintainer("mallory", "NONE", "owner/repo")).toBe(false);
    expect(buildApproveReply(false, "mallory")).toContain("only maintainers");

    const client = await loadedClient();
    const denied = await client.handleMessageCreate(event("@difflighted approve"));
    expect(denied?.labels).toEqual([]);
    const ok = await client.handleMessageCreate(
      event("@difflighted approve", { authorAssociation: "MEMBER" }),
    );
    expect(ok?.labels).toEqual(["approved"]);
  });
});

describe("aliases and long descriptions", () => {
  test("every registered command declares aliases, examples, and a long description", async () => {
    const client = await loadedClient();
    for (const cmd of client.commands.values()) {
      expect(cmd.aliases.length).toBeGreaterThan(0);
      expect(cmd.longDescription.length).toBeGreaterThan(80);
      expect(cmd.examples.length).toBeGreaterThan(0);
    }
  });

  test("help <alias> prints the long description, aliases, and examples", async () => {
    const client = await loadedClient();
    const r = await client.handleMessageCreate(event("@difflighted help lookup"));
    expect(r?.body).toContain("Status reads only languages/*.yml");
    expect(r?.body).toContain("Aliases: state, lookup, info, show");
    expect(r?.body).toContain("@difflighted status ts");
  });

  test("aliases dispatch: state -> status, rescan -> scan", async () => {
    const client = await loadedClient();
    const st = await client.handleMessageCreate(
      event("@difflighted state ts", { registryEntries: [ENTRY] }),
    );
    expect(st?.body).toContain("Status for TypeScript");
    const sc = await client.handleMessageCreate(event("@difflighted rescan"));
    expect(sc?.body).toContain("only works on Add a language and Change issues");
  });
});

describe("antislop rules for the bot sources", () => {
  const EM_DASH = String.fromCharCode(0x2014);

  test("no array join calls, no plus-equals building, and no em dash anywhere under scripts/bot", async () => {
    const files: string[] = [];
    async function walk(dir: string): Promise<void> {
      for (const e of await readdir(dir, { withFileTypes: true })) {
        const path = join(dir, e.name);
        if (e.isDirectory()) await walk(path);
        else if (e.name.endsWith(".ts")) files.push(path);
      }
    }
    await walk(import.meta.dir);
    files.push(join(import.meta.dir, "..", "scan-language-issue.ts"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = await Bun.file(f).text();
      if (!f.endsWith("scan-language-issue.ts")) expect(text.includes("." + "join(")).toBe(false);
      expect(text.includes("+" + "=")).toBe(false);
      expect(text.includes(EM_DASH)).toBe(false);
    }
  });
});
