# Research: GitHub Linguist — before rewriting the README template

Status: **research complete; README template deliberately not rewritten yet.**
This round builds the issue-side scaffolding the research dictates
(issue forms + Bun scanner + bot-reply workflow, all tested). The template
rewrite plan is in §7, pending the decisions in §9.

---

## 1. What Linguist is

Linguist is GitHub's language detector. For every file it decides *which
language this is*, and that drives three things: repo language statistics,
syntax highlighting, and code search. Detection strategies run in this order,
each narrowing the candidates until one language remains
([docs/how-linguist-works.md](https://github.com/github/linguist/blob/master/docs/how-linguist-works.md)):

1. Vim/Emacs **modeline** → 2. known **filename** → 3. **shebang** →
4. **extension** → 5. XML header → 6. man-page section →
7. **heuristics** (regexes per shared extension) → 8. **naïve Bayesian classifier** (trained on samples)

Files also get excluded from stats as binary, vendored, generated, or documentation.

## 2. The three data files everything hangs off

### `lib/linguist/languages.yml` — one entry per language

Required per entry ([languages.yml header](https://raw.githubusercontent.com/github/linguist/master/lib/linguist/languages.yml)):

| Field | Meaning | DiffLighted use |
| --- | --- | --- |
| `type` | `programming` / `markup` / `data` / `prose` (or nil) | table column; only programming+markup count upstream |
| `tm_scope` | TextMate scope for highlighting (`none` = no grammar) | **keep** — this links language → grammar |
| `extensions` | incl. dot; first = primary, rest alphabetical | **keep** |

Optional:

| Field | Meaning | DiffLighted use |
| --- | --- | --- |
| `aliases` | extra names; `name.downcase` is implicit. Must be **unique** across all languages (Linguist raises on duplicates) | **keep** — bot collision check |
| `color` | CSS hex; used only for `programming`/`prose` | **keep** — swatch dot in table |
| `filenames` | specific filenames (e.g. `Makefile`, `.htaccess`) | keep if difflighted detects by filename |
| `interpreters` | shebang programs | keep if shebang detection is wanted |
| `group` | parent language; stats count toward parent | keep (e.g. TSX→TypeScript) |
| `language_id` | stable integer, **rename-proof**: "so we can rename languages in Linguist without reindexing"; assigned later, never hand-picked | **key the join on this**, not on display name |

Drop for DiffLighted: `ace_mode`, `codemirror_mode`, `codemirror_mime_type`
(editor modes), `searchable`, `wrap` — irrelevant to a git highlighting service.

### `lib/linguist/heuristics.yml` — disambiguation for shared extensions

Structure: `disambiguations:` list of `{extensions: [...], rules: [{language, pattern|negative_pattern|named_pattern|and: [...]}]}` plus reusable `named_patterns:`.
Real example our scanner caught live: **`.ts` is claimed by both TypeScript and XML upstream**, so a `.ts` file needs a heuristic to disambiguate. Lesson: extension collisions are the norm, not the exception — any language registry must carry an optional heuristic field from day one ([heuristics.yml](https://raw.githubusercontent.com/github/linguist/master/lib/linguist/heuristics.yml), [heuristics.rb](https://github.com/github/linguist/blob/master/lib/linguist/heuristics.rb)).

### `grammars.yml` (repo root) — scope → grammar source

Maps grammar source paths/repos → the TextMate scopes they provide (inverse of languages.yml's `tm_scope`). Upstream grammars are added as vendored submodules with license copies via `script/add-grammar <repo>` ([CONTRIBUTING.md](https://github.com/github/linguist/blob/main/CONTRIBUTING.md)).

## 3. Upstream's bar for "add a language" (why the bot must not promise it)

From [CONTRIBUTING.md](https://github.com/github/linguist/blob/main/CONTRIBUTING.md):

- **Usage evidence:** ≥2000 files per extension/filename indexed in the last year, or ≥200 for once-per-repo filenames (e.g. `Makefile`); ~200 unique repos guideline; distribution across users is eyeballed. Very new/hobby languages are rejected.
- **Samples:** 2–3 representative real-world samples in `samples/<Language>/` — explicitly *not* "Hello World" tutorials; license must be stated (or MIT).
- **Grammar:** TextMate/VS Code-compatible, acceptable license (MIT/BSD…), addable via `script/add-grammar`.
- `languages.yml` entry: alphabetical (capitalization first), omit `language_id` (assigned later), primary extension first.
- **Shared extension ⇒ heuristics** in `heuristics.yml` + ≥2 samples *per language* sharing it + tests; run `bundle exec rake test` and classifier cross-validation.

> DiffLighted supporting a language ≠ Linguist accepting it. The bot copy must keep those two tracks separate (a language can be DiffLighted-supported long before it clears upstream's bar).

## 4. Consuming Linguist from Bun/TypeScript

There is **no GitHub API endpoint** for the language list — the data *is* the YAML files in github/linguist. Options:

| Mode | How | Pros | Cons |
| --- | --- | --- | --- |
| **Live fetch** (scanner today) | `fetch(raw.githubusercontent.com/github/linguist/<ref>/lib/linguist/languages.yml)` + `js-yaml` | always current; zero vendoring | non-deterministic: upstream renames/extension additions change results with no repo change; every README `--check` could flap |
| **Vendored snapshot** ⭐ recommended for README | commit `data/linguist/{languages,grammars,heuristics}.yml` + source SHA; daily workflow opens a bump PR | deterministic renders; reviewable diffs; offline builds; bot and README check the *same* data | snapshot can lag until bumped (mitigated by daily bump) |
| npm `linguist-languages` | prebuilt JS data ([npm](https://www.npmjs.com/package/linguist-languages)) | typed imports, no YAML parse | release-lag behind upstream; extra dependency for data we can parse ourselves in 3 lines |

The scanner already supports both live and pinned inputs (`--languages-file` / `--grammars-file`, `$LINGUIST_REF`). **Recommendation: vendored snapshot for both README and scanner; live fetch only in the daily bump job.**

## 5. Proposed DiffLighted registry (the template rewrite's data source)

One file per supported language, e.g. `languages/typescript.yml`. Linguist-owned fields mirror upstream (snapshot wins on conflict); DiffLighted-owned fields are the point of the project:

```yaml
slug: typescript            # stable DiffLighted key
linguist_id: 378            # join key into vendored languages.yml (rename-proof)
linguist_name: TypeScript   # display, may change upstream on rename
status: stable              # stable | beta | planned   (DiffLighted-owned)
grammar:                    # DiffLighted-owned choice
  kind: textmate            # textmate | tree-sitter | none
  repo: https://github.com/microsoft/TypeScript-TmLanguage
  license: MIT
heuristic: null             # optional regex when extensions collide (ours or mirrored upstream)
samples: [samples/typescript/example.ts]   # fixtures the daily check runs
```

Everything else in the README table (color, type, extensions, aliases, `tm_scope`) is **joined from the vendored Linguist snapshot by `linguist_id`** — never hand-copied. That is the core design decision of the rewrite.

## 6. Issue flow: **Add a language** / **Change** → scan → bot reply (built this round)

```
.github/ISSUE_TEMPLATE/
├── add-language.yml     → label add-language,  title "[Add language]: …"
├── change-language.yml  → label change-language, title "[Change]: …"
└── config.yml           → blank issues disabled (forces structured, scannable forms)

issues(opened|edited, add/change) ──▶ .github/workflows/scan-language-issue.yml
  permissions: contents=read, issues=write · body via env (no expression interpolation)
  ──▶ scripts/scan-language-issue.ts  (parseIssue from @github/issue-parser + live Linguist YAML)
  ──▶ BOT_COMMENT.md ──▶ gh issue comment (upsert via <!-- difflighted-scan --> marker + --edit-last)
                      └─▶ labels: language-request, add|change-language, scan-passed|needs-info
```

Why issue *forms* + `@github/issue-parser` (GitHub's own package): form bodies are structured `### Label` sections, and `parseIssue(body, template)` returns fields keyed by form `id` with types inferred from the template ([github/issue-parser](https://github.com/github/issue-parser)) — the same pattern the `issue-ops/parser` action wraps ([Marketplace](https://github.com/marketplace/actions/issueops-form-parser)).

**Add-language checks:** name/alias lookup vs Linguist (known ⇒ "support request" semantics; unknown ⇒ upstream bar warning) · alias uniqueness · extension format + collisions (heuristic required on collision) · extensions not in upstream entry flagged · type enum · color hex · grammar URL https/GitHub + `tm_scope` presence in `grammars.yml` · sample present/≥3 lines + license checkbox · heuristic compiles (compile-only, never executed against input — ReDoS-safe) · usage-evidence looks like a code-search URL.

**Change checks:** target resolves by name *or alias* (`ts` → TypeScript) · per-type rules (rename collision / add-extension collisions + sample / remove-extension exists upstream? / grammar fields / heuristic required & compiles) · reason required · license enforced when a sample is included.

**Security posture:** untrusted body only via `$ISSUE_BODY` env; scanner never executes samples or runs the submitted regex; user strings are escaped/truncated before echoing into the comment; token is least-privilege (`issues: write` only). The `actions/github-script` docs warn expressions in scripts are evaluated as code — same injection class, avoided here by plumbing through env + `gh` ([actions/github-script](https://github.com/actions/github-script), [GitHub Docs: permissions](https://docs.github.com/en/actions/using-jobs/assigning-permissions-to-jobs)).

**Verified live:** scanning "Add TypeScript `.ts`" against real Linguist correctly reports *known language (id 378), alias ok, but `.ts` also claimed by XML → heuristic required, tm_scope registered upstream*. 10/10 unit tests pass (`bun test scripts/`), typecheck clean.

**Deliberately not in v1:** auto-creating a registry PR (phase 2: maintainer adds `approved` label → workflow generates `languages/<slug>.yml` + PR), programmatic usage counting (needs code-search API), fetching/compiling the submitted grammar.

## 7. README template rewrite plan (next step, after §9 decisions)

1. Vendor snapshot: `data/linguist/{languages,grammars,heuristics}.yml` + `data/linguist/SOURCE` (upstream SHA + date).
2. `scripts/render-readme.ts`: load `languages/*.yml` registry → join with snapshot by `linguist_id` → sorted rows (name asc, deterministic) → `{rowsMarkdown}` context for `table.mdx`; header counts derived from registry size.
3. `table.mdx` columns: ● color dot + Language · Type · Primary ext · Extensions · `tm_scope` · DiffLighted status. If rows grow past ~50, group by type under `<details>`.
4. Daily workflow: bump snapshot via PR (not direct commit — upstream diffs deserve review), re-render, and run per-language sample fixtures through DiffLighted (the "syntax checked every day" promise in the header).
5. Scanner switches default to the vendored snapshot (`--languages-file data/linguist/languages.yml`) so bot verdicts match the README exactly.

## 8. Files added this round

- `.github/ISSUE_TEMPLATE/{add-language,change-language,config}.yml`
- `scripts/scan-language-issue.ts` (+ `.test.ts`, 10 tests)
- `.github/workflows/scan-language-issue.yml`
- deps: `@github/issue-parser`, `js-yaml` (+ `@types/js-yaml`); scripts: `scan-issue`, `test`

## 9. Decisions needed before the rewrite

1. **Scope:** README table lists only DiffLighted-*supported* languages (recommended), or mirrors all ~700 Linguist languages?
2. **"Change"** means rename / ±extension / grammar / status / heuristic, as built — confirm or trim?
3. **Snapshot policy:** vendored + daily bump PR (recommended) vs live fetch?
4. **Grammar source of truth:** TextMate `tm_scope` (Linguist-aligned) and/or tree-sitter repos per language?
5. **On `scan-passed`:** bot-reply only (v1, current), or maintainer-`approved` → auto-PR with registry file (phase 2)?

## Sources

- Linguist detection & data model: [how-linguist-works.md](https://github.com/github/linguist/blob/master/docs/how-linguist-works.md) · [languages.yml](https://raw.githubusercontent.com/github/linguist/master/lib/linguist/languages.yml) · [language.rb](https://github.com/github/linguist/blob/master/lib/linguist/language.rb) · [heuristics.yml](https://raw.githubusercontent.com/github/linguist/master/lib/linguist/heuristics.yml)
- Adding languages upstream: [CONTRIBUTING.md](https://github.com/github/linguist/blob/main/CONTRIBUTING.md)
- Issue forms parsing: [github/issue-parser](https://github.com/github/issue-parser) · [issue-ops/parser](https://github.com/marketplace/actions/issueops-form-parser)
- Bot commenting/permissions: [actions/github-script](https://github.com/actions/github-script) · [GitHub Docs](https://docs.github.com/en/actions/using-jobs/assigning-permissions-to-jobs)
- JS data alternative: [linguist-languages on npm](https://www.npmjs.com/package/linguist-languages)

## 10. Decision applied (supersedes §5/§7 join-by-language_id plan)

DiffLighted is **separate from Linguist and not used by it**: the registry
(`languages/*.yml`) is DiffLighted-owned and independent — no vendored
Linguist snapshot and no `language_id` join for the README. Linguist remains
only an external reference inside the issue scanner (`scan` command).
Implemented: rewritten `.github/templates/{header,table}.mdx` fed by
`scripts/bot/registry.ts` via `scripts/render-readme.ts`, sample entries
`languages/{typescript,javascript}.yml` (status: planned — replace with real
entries), and mention commands under `scripts/bot/**`
(`@difflighted help|status|scan|approve`, workflow `bot-mention.yml`).


## 11. Addendum: DiffLighted grammar database and Actions as the bot runtime

The grammar model above (per-language `grammar` block with kind, repo, license, scope) is replaced by DiffLighted's own grammar database at `data/grammars.yml`. Languages reference records by ID and version. The upstream Linguist `grammars.yml` is now only external reference data the scanner reports, the same status Linguist `languages.yml` already had. Source of truth for DiffLighted grammars: the local database, guarded by `assertGrammarRefs` in the renderer.

On running the bot: GitHub Actions are already acting as the bot for one-shot, single-repository commands (`.github/workflows/bot-mention.yml`, `.github/workflows/scan-language-issue.yml`). GitHub's own guidance frames Actions as running inside one repository, non-persistently, while GitHub Apps run persistently on a server and subscribe centrally across installations (https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/deciding-when-to-build-a-github-app). The mention commands are stateless, so Actions stays the runtime. Move to a GitHub App only if the bot must act across repositories, hold state, or outgrow the default branch event context; an App installation token can still be minted inside Actions when the default token is not enough.
