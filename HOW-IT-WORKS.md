# Generating `README.md` from `.github/templates/<name>.mdx` with Bun + TypeScript

Ready-to-copy skeleton (tested locally with Bun 1.5.0). This replaces the
earlier Python/marker version: **comment-marker pairs are no longer needed** —
each generated section is its own named MDX template file, and the whole
`README.md` is rendered from them.

```
readme-action-example/
├── .github/
│   ├── templates/
│   │   ├── readme.mdx      # main assembly: {generatedBanner} {header} {table}
│   │   ├── header.mdx      # title / tagline / warning section
│   │   └── table.mdx       # example-table section
│   └── workflows/update-readme.yml
├── scripts/
│   └── render-readme.ts    # Bun + TypeScript renderer (the only code)
├── package.json            # unified + remark-parse + remark-mdx (+ typescript, bun-types)
├── bun.lock
├── tsconfig.json
└── README.md               # generated — never edit by hand
```

## How rendering works

1. **Parse, don't compile.** `@mdx-js/mdx` compiles MDX to JavaScript and
   needs a JSX runtime (React/Preact/…) to evaluate it — wrong tool when your
   output is a Markdown *string*. Instead the script parses each template
   with **`remark-mdx`**, which "does not handle how MDX is compiled to
   JavaScript or evaluated" — it only produces the syntax tree
   ([mdxjs.com/packages/remark-mdx](https://mdxjs.com/packages/remark-mdx)).
2. **Splice by offset.** Every `{expression}` becomes an
   `mdxTextExpression`/`mdxFlowExpression` node with source offsets. The
   script evaluates it against a typed context and replaces exactly that
   byte range in the raw source — so your Markdown formatting survives
   untouched, and replacements run end-of-file backwards so offsets stay valid.
3. **Generators compose sections.** `generateHeader()` renders `header.mdx`,
   `generateTable()` renders `table.mdx`, then `readme.mdx` assembles them:
   `{header}` and `{table}` are just context values.

## TypeScript: where it does and doesn't work

- ✅ **In the script**: generators, contexts (`HeaderContext`, `TableContext`,
  `ReadmeContext`), and data types (`ExampleRow`) are fully typed TS.
  `bun run typecheck` (`tsc --noEmit`) checks them; Bun runs the TS directly
  with no build step (`Bun.file`, `Bun.write`, `import.meta.dir`).
- ❌ **Inside `{…}` in templates**: MDX expressions are parsed by acorn
  (plain JavaScript). Verified locally: `{(r: string) => r}` fails with
  `Could not parse expression with acorn`. Keep template expressions to
  identifier lookups / simple calls (`{rowsMarkdown}`, `{title}`) and put
  real logic in typed generator functions in `render-readme.ts`.
- 🚫 **No imports/exports or JSX components in templates**: the renderer
  throws a clear error on `mdxjsEsm` / `mdxJsx*` nodes. Return Markdown
  strings from generators instead.
- ⚠️ **MDX comments ≠ HTML comments**: `<!-- … -->` in an `.mdx` file is a
  parse error (`<!` starts a JSX tag). Use `{/* … */}` in templates. That's
  also why the generated-file banner lives in the script as a string
  (`GENERATED_BANNER`) injected via `{generatedBanner}` — the *output*
  README can contain a real HTML comment, the *template* cannot.
- Expressions are evaluated with `new Function` against the context:
  templates are trusted repo code, same trust level as the script itself.

## Adding a new section `<name>`

1. Create `.github/templates/<name>.mdx` using `{placeholders}` for its data.
2. Add a typed context + generator in `scripts/render-readme.ts`, e.g.
   `async function generateBadges() { const ctx: BadgesContext = {...}; return renderTemplate("badges", {...ctx}); }`
3. Reference it from `readme.mdx` (`{badges}`) and add it to `ReadmeContext`.

## Commands

```bash
bun install                                  # once (CI uses --frozen-lockfile)
bun run scripts/render-readme.ts             # write README.md
bun run render                               # same, via package.json
bun run scripts/render-readme.ts --check     # exit 1 if README.md is stale (CI gate)
bun run typecheck                            # tsc --noEmit
```

## GitHub Actions

`.github/workflows/update-readme.yml` — `oven-sh/setup-bun`, then
`bun install --frozen-lockfile` → `bun run typecheck` →
`bun run scripts/render-readme.ts` → commit back if changed.
Triggers: push touching templates/script/deps, daily cron, `workflow_dispatch`.

Committing back (unchanged from the Python version):

1. **Direct commit** (skeleton): `git add README.md && git commit && git push`
   gated on `git diff --quiet`; needs `permissions: contents: write`.
   Equivalent: `stefanzweifel/git-auto-commit-action`.
2. **Pull request** if `main` is protected: `peter-evans/create-pull-request`
   (maintains one bot PR per branch; needs `pull-requests: write` + the repo
   setting allowing Actions to create PRs).
3. **Check-only**: `--check` mode on `pull_request` to fail stale READMEs.

## Gotchas

- **Permissions**: any `permissions:` block sets unnamed scopes to `none`;
  grant `contents: write` deliberately. `persist-credentials` on checkout
  must stay `true` or the push has no credentials.
- **`GITHUB_TOKEN` pushes don't trigger workflows** — prevents loops; CI
  won't re-run on the bot commit (`[skip ci]` in the message is backup).
- **Determinism**: sort generated rows, no timestamps in output, or every
  run produces a bot commit.
- **Race conditions**: the `concurrency:` group queues runs so pushes don't
  collide.
- **`paths:` must include everything generators read** (e.g. `examples/**`),
  or data-only pushes won't regenerate.
- **Commit `bun.lock`** and use `--frozen-lockfile` in CI for reproducible installs.

---

## Grammar database

DiffLighted grammars live in `data/grammars.yml`, DiffLighted's own database: one record per grammar (`id`, `name`, `scope`, `version`). Each entry in `languages/*.yml` references a record by ID and pins a version (`grammar: {id: typescript, version: 1}`), or `grammar: null` when no grammar exists yet.

The renderer fails when a language references a missing record, so the README table and the database cannot drift apart. The `status` command prints the record's scope and version. The issue scanner checks a submitted grammar ID against the local database (warning when the record does not exist yet, since a maintainer adds it on approval) and still reports the upstream Linguist `grammars.yml` entry as external reference information.

Help text is generated by `scripts/bot/commands/help.ts`, not the client, so the command list always matches the files in `commands/`.

---

## Language issues, Linguist reference & bot mention commands

Research: `RESEARCH-LINGUIST.md`. **Decision applied: DiffLighted is
independent of GitHub Linguist.** The README table is generated from
DiffLighted's own registry — `languages/*.yml`, loaded/validated by
`scripts/bot/registry.ts` (slug, name, aliases, type, color, extensions,
filenames, interpreters, grammar {kind: textmate|tree-sitter|none, repo,
license, scope}, heuristic, status: stable|beta|planned, samples, homepage).
Linguist data is never used as the table's source; the issue scanner
consults it only as an external reference.

- `.github/ISSUE_TEMPLATE/add-language.yml` + `change-language.yml` — structured forms (blank issues disabled)
- `scripts/scan-language-issue.ts` — Bun/TS scanner: parses the form (`@github/issue-parser`), checks name/aliases/extensions/grammar/samples against Linguist `languages.yml` + `grammars.yml`, emits the bot comment + labels (`bun run scan-issue`, tests: `bun test scripts/`)
- `.github/workflows/scan-language-issue.yml` — on issue opened/edited: scan → upsert bot reply (`<!-- difflighted-scan -->`) → apply labels
- `scripts/bot/**` — mention commands, discord.js style, lean layout:
  - `commands/*.ts` — one file per command. Each file default-exports
    `{ name, description, longDescription, usage, aliases, examples, execute(interaction) }`:
    `help.ts` (aliases ?, commands, menu), `status.ts` (state, lookup, info, show),
    `scan.ts` (rescan, validate, analyze, analyse), `approve.ts` (accept, approved, ok).
    Adding a command means dropping in a new file. Nothing central to edit.
  - `client.ts` — `BotClient` (command collection plus alias map),
    `loadCommandsFromDirectory()` (registers every `commands/*.ts`),
    mention parsing, help generation, and dispatch. `@difflighted help`
    lists short descriptions and aliases. `@difflighted help <command or alias>`
    prints that command's long description and examples.
  - `index.ts` — entry point. Builds the event from the Actions env
    (untrusted text stays in env vars, never in a shell string), dispatches
    it, and writes the effects (`BOT_COMMENT.md`, `BOT_LABELS.txt`,
    `REPLY_MODE.txt`) for the workflow to apply.
  - `registry.ts` — loader for DiffLighted's independent `languages/*.yml`.
  - Style rules enforced by test: no array `.join()` string building in
    `scripts/bot` (template literals and explicit loops instead), no em
    dash character, no emoji in bot replies, no banner comments. Bot copy
    follows the antislop copywriting rules (plain sentences, sentence case).
  - Test locally: `COMMENT_BODY='@difflighted status ts' bun run scripts/bot/index.ts`
  - `bun test scripts/` covers parsing, alias dispatch, command loading,
    registry validation, status and approve, plus the style rules above.
