import { csv, type BotCommand } from "../client.ts";

// Help text is generated here, from the client's live command registry,
// so the list always matches the files in commands/.
export function buildHelpText(commands: Iterable<BotCommand>, botName = "difflighted"): string {
  const sorted = [...commands].sort((a, b) => a.name.localeCompare(b.name));
  const lines = sorted.reduce(
    (out, cmd) =>
      `${out}- \`@${botName} ${cmd.usage}\`${cmd.aliases.length ? ` (aliases: ${csv(cmd.aliases)})` : ""}: ${cmd.description}
`,
    "",
  );
  return `Commands for @${botName}. Mention the bot in an issue comment, or use the slash form.
Run \`@${botName} help <command>\` for a long description and examples.

${lines}
Status answers come from DiffLighted's registry in languages/*.yml, with grammars from the grammar database in data/grammars.yml. The scan command checks GitHub Linguist as an external reference.
`;
}

export function buildCommandHelp(cmd: BotCommand, botName = "difflighted"): string {
  const aliases = cmd.aliases.length ? `Aliases: ${csv(cmd.aliases)}\n\n` : "";
  const examples = cmd.examples.length
    ? `Examples:\n${cmd.examples.reduce((out, ex) => `${out}- \`@${botName} ${ex}\`\n`, "")}`
    : "";
  return `\`@${botName} ${cmd.usage}\`: ${cmd.description}.

${cmd.longDescription}

${aliases}${examples}`;
}

export default {
  name: "help",
  description: "List the commands, or describe one command in detail",
  longDescription:
    "Without an argument, help lists every registered command with its short description and aliases. With a command name or alias as the argument, help prints that command's long description and examples. Mentions written inside code blocks do not run commands, so you can quote the examples in an issue.",
  usage: "help [command]",
  aliases: ["?", "commands", "menu"],
  examples: ["help", "help status", "help scan"],
  async execute(interaction) {
    const topic = interaction.args[0];
    if (!topic) {
      return buildHelpText(interaction.client.commands.values(), interaction.botName);
    }
    const cmd = interaction.client.getCommand(topic.toLowerCase());
    if (!cmd) {
      return `Unknown command \`${topic}\`. Run \`@${interaction.botName} help\` for the list.`;
    }
    return buildCommandHelp(cmd, interaction.botName);
  },
} satisfies BotCommand;
