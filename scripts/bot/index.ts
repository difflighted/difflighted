#!/usr/bin/env bun
import { join } from "node:path";
import { BotClient, csv, type MessageCreateEvent } from "./client.ts";

const ROOT = join(import.meta.dir, "..", "..");

// Issue text arrives through env vars. Interpolating it into a shell
// command would let issue text inject commands, so it stays data here.
function eventFromEnv(env: NodeJS.ProcessEnv = process.env): MessageCreateEvent {
  return {
    content: env.COMMENT_BODY ?? "",
    author: env.COMMENT_AUTHOR ?? "",
    authorAssociation: env.COMMENT_AUTHOR_ASSOCIATION ?? "",
    repository: env.GITHUB_REPOSITORY || undefined,
    botName: env.BOT_NAME || "difflighted",
    issue: {
      title: env.ISSUE_TITLE ?? "",
      labels: (env.ISSUE_LABELS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
      body: env.ISSUE_BODY ?? "",
    },
  };
}

async function main(): Promise<number> {
  const client = new BotClient();
  const loaded = await client.loadCommandsFromDirectory(join(import.meta.dir, "commands"));
  console.error(`loaded commands: ${csv(loaded)}`);

  const result = await client.handleMessageCreate(eventFromEnv());
  if (!result) {
    console.log("no bot mention found; nothing to do");
    return 0;
  }

  const labelsText = (result.labels ?? []).reduce((out, label) => `${out}${label}\n`, "");

  await Bun.write(
    join(ROOT, "BOT_COMMENT.md"),
    result.body.endsWith("\n") ? result.body : result.body + "\n",
  );
  await Bun.write(join(ROOT, "BOT_LABELS.txt"), labelsText);
  await Bun.write(join(ROOT, "REPLY_MODE.txt"), `${result.mode ?? "comment"}\n`);
  await Bun.write(
    join(ROOT, "bot-result.json"),
    JSON.stringify({ mode: result.mode ?? "comment", labels: result.labels ?? [] }, null, 2) + "\n",
  );
  console.log(result.body);
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}
