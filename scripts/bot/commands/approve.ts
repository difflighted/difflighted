import type { BotCommand } from "../client.ts";

export function isMaintainer(
  author: string,
  association: string,
  repository?: string,
): boolean {
  const a = association.toUpperCase();
  if (a === "OWNER" || a === "MEMBER" || a === "COLLABORATOR") return true;
  const owner = repository?.split("/")[0];
  return !!owner && !!author && owner.toLowerCase() === author.toLowerCase();
}

export function buildApproveReply(ok: boolean, author: string, botName = "difflighted"): string {
  return ok
    ? `\
Approved by @${author}. A maintainer will turn this into a languages/<slug>.yml registry entry in a separate change. The bot does not write the registry itself.
`
    : `\
@${author}, only maintainers can approve language requests. A maintainer can approve this issue by commenting \`@${botName} approve\`.
`;
}

export default {
  name: "approve",
  description: "Maintainers only. Approve this request and add the approved label",
  longDescription:
    "Approve checks the comment author's association on GitHub. Repository owners, members, and collaborators can approve, and so can the repository owner. Approval adds the approved label only. It does not create a registry file or a pull request. A maintainer turns an approved request into a languages/<slug>.yml entry in a separate change.",
  usage: "approve",
  aliases: ["accept", "approved", "ok"],
  examples: ["approve"],
  async execute(interaction) {
    const ok = isMaintainer(
      interaction.author,
      interaction.authorAssociation,
      interaction.repository,
    );
    return {
      body: buildApproveReply(ok, interaction.author || interaction.botName, interaction.botName),
      labels: ok ? ["approved"] : [],
    };
  },
} satisfies BotCommand;
