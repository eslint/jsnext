---
name: add-syntax
description: Add new JavaScript or TypeScript syntax to @eslint/jskit, or finish syntax that is only partly supported, and prove the result correct. Use when implementing a language proposal or a new TypeScript release's syntax, when a program parses that should be rejected or is rejected that should parse, or when asked to "implement", "support", or "add" a language feature. Covers writing the cases, choosing the phase a rejection belongs to, the scope, flow, and type analyses, the Rust mirror, and every conformance run that checks the work.
---

# Adding syntax

A language feature is not one change. It is a set of programs that must
parse, a set that must be rejected, and a question for each analysis
downstream of the parser: does this syntax mean anything to you? Most of the
work is finding out where the answer is currently wrong, and **no corpus in
this repository will find it for you** — `node_modules` is working code that
predates the feature, and test262 covers less than it appears to. When
Explicit Resource Management was finished, test262 reported `missed=0` while
`export using x`, `for (using of of [])`, and `await using` in a synchronous
function were all accepted.

So the cases come first, and you write them.

`check-syntax.mjs` takes those cases and checks each one against everything
with an opinion: both implementations, the reference parser, and both scope
entry points. Use it after every step.

All paths are relative to the repository root. Build before anything else,
and again after every source change — every script reads `dist/`:

```bash
npm run build
```

## 1. Find out what is already there

Syntax is often half-supported, and the half that exists tells you the
conventions to follow.

```bash
git grep -n -i "<keyword>" -- packages/jskit/src packages/jskit/tests packages/jskit/docs
```

Read `packages/jskit/scripts/parse/262-exclusions.mjs` too. A proposal listed
there is not implemented at all; one its comments call out as "deliberately
absent" is. Deleting an entry and running the test262 script is how to see
what implementing it would take.

## 2. Write the cases

Work from the grammar in the specification or the proposal, not from
examples. For each production, write the program that uses it, and for each
restriction — a lookahead, a `[no LineTerminator here]`, a grammar parameter
such as `~Pattern`, an early error — write the program that breaks it. The
restrictions are where the bugs are. The ones worth writing every time:

- the keyword as an **ordinary identifier**, wherever it is contextual:
  `using = 1`, `using(x)`, `using\nx`, `using[x]`;
- the keyword written with a **Unicode escape**, which must not be the keyword;
- every **position**: a block, a function body, a `for` head of each kind, a
  `switch` case, a class static block, a single-statement position, after a
  label, after `export`, the top level of a script and of a module;
- every **context `await` or `yield` depends on**: a synchronous function, an
  arrow function inside an async one, a parameter default, a static block;
- **redeclaration** against `var`, `let`, a function, a parameter, and a catch
  parameter;
- in TypeScript: with a **type annotation**, and in an **ambient context**
  (`declare`, a `.d.ts` file).

Put them in a JSON file. `cases.example.json` shows the shape:

```json
[
	{ "code": "for (using of []) ;", "sourceType": "script" },
	{ "code": "using a: Resource = open();", "dialect": "ts" },
	{ "code": "export using a = 1;", "expect": "invalid" }
]
```

`sourceType` defaults to `"module"`, `dialect` to `"js"`, `jsx` to `false`,
and `expect` to `"valid"`. Then:

```bash
node .agents/skills/add-syntax/check-syntax.mjs cases.json
```

```
#2 [js module] "export using a = 1;"
  FAIL  accepted, but the case says it must be rejected

cases=79 failures=7 notes=0
```

It prints only the cases with something to say, and exits non-zero when any
check fails. Every `FAIL` is the list of work.

**Settle a case you are unsure of by reading the grammar, then check what
the references do** — `espree` for JavaScript, `@typescript-eslint/parser` and
`tsc` for TypeScript. Where they disagree with the grammar, the grammar wins
for JavaScript. `@typescript-eslint/parser` enforces few of the rules `tsc`
does, so it accepting a program proves nothing about validity; the driver
prints a `note` rather than a failure when it does.

## 3. Decide which phase rejects each invalid case

`AGENTS.md` has the rule in full. The short form:

- **`parse()` throws** when the tokens cannot be shaped into a tree. An
  `await using` declaration in a synchronous function is three names in a
  row, so it is a parse error — exactly as `await x` is there.
- **`validate()` reports** when the tree can be built and is merely not
  allowed here. `export using x` builds a perfectly good tree, so it is a
  validation problem even though `espree` throws for it.

A reference parser throwing does not decide it. Whether
`@typescript-eslint/parser` can build a tree for the program is a good hint
that one exists.

Follow the neighbors for anything in between. `await` in a class static
block parses and is reported by `validate()`, so `await using` and `for await`
there are too.

## 4. Implement it

In the TypeScript sources first, under `packages/jskit/src/parse/`:

| What                                    | Where                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------ |
| A new token or keyword                  | `token-kinds.ts`, `tokenizer.ts`                                         |
| Statement and declaration grammar       | `parser.ts`                                                              |
| Expressions, types, JSX                 | `parser-expressions.ts`, `parser-types.ts`, `parser-jsx.ts`              |
| Static-semantics rules                  | `validate.ts`                                                            |
| A new node kind                         | the [`add-node-type`](../add-node-type/SKILL.md) skill — seven sites     |
| A flag or packed field on existing node | `node-kinds.ts`, the decoder schema in `scripts/parse/to-ast-shapes.mjs` |

A lookahead that decides between two readings saves and restores the
tokenizer (`usingStartsBinding()` in `parser.ts` is the pattern). A check
that throws belongs after the restore, so the error points at the token the
construct starts on.

Then ask each analysis whether the syntax means anything to it:

- **Scope** (`src/scope/`). Does it bind a name, reference one, or open a
  scope? A new node kind needs a `slot-names.ts` entry or the tree walk
  silently stops descending. A decision of the walk goes in `referencer.ts`
  and lands on both entry points.
- **Flow** (`src/flow/flow-walker.ts`). Does it branch, jump, loop, suspend,
  or run code at a point other than where it is written? The architecture
  doc says anything that differs from runtime control flow and is not in its
  "Deliberate imprecision" list is a bug, so either model it or add it to
  the list — do not leave it silent. An implicit `finally`-like action can
  reuse the `try` context: `#openDisposal()` and `#closeDisposal()` do that
  for `await using`.
- **Types** (`src/types/types-walker.ts`). Does it carry a type a rule would
  ask about? If not, do nothing: untyped is the analysis' honest default.

## 5. Mirror it in Rust

Every buffer producer and the validator exist twice. The Rust sources under
`packages/jskit-native/crates/jskit-core/src/` mirror the TypeScript ones
file by file — `parser/statements.rs` beside `parser.ts`, `validator.rs`
beside `validate.ts`, `flow/walker.rs` beside `flow-walker.ts` — and a change
to a buffer or a diagnostic must be made in both, **with the same message
text**. Block allocation order in the flow walker is part of the buffer:
allocate blocks and add edges in the same order on both sides.

```bash
npm run build --workspace=@eslint/jskit-native
```

Constants are not shared between Rust files the way the TypeScript barrel
shares them; a mask such as `DECL_MASK` is defined per file.

Re-run `check-syntax.mjs`. With the binding built it compares the two
implementations on every case: the same verdict, the same messages, and
byte-identical parse, scope, flow, and type buffers.

## 6. Add the tests

| The case                               | Goes in                                                   | Checked against                                    |
| -------------------------------------- | --------------------------------------------------------- | -------------------------------------------------- |
| Valid JavaScript, legal in a module    | `tests/parse/fixtures/javascript.json`                    | `espree`                                           |
| Valid TypeScript                       | `tests/parse/fixtures/typescript.json`                    | `@typescript-eslint/parser`                        |
| Valid JSX / TSX                        | `tests/parse/fixtures/jsx.json`, `tsx.json`               | both                                               |
| Valid, but only in a script            | the `valid` list in `tests/parse/test262.test.ts`         | nothing — it must parse and validate cleanly       |
| Invalid, either phase                  | `tests/parse/fixtures/invalid-javascript.json`            | must be rejected                                   |
| The exact message of a validation rule | `tests/parse/validate.test.ts`                            | —                                                  |
| What it binds and references           | `tests/scope/fixtures/javascript.json`, `typescript.json` | `eslint-scope`, `@typescript-eslint/scope-manager` |
| What the graph looks like              | `tests/flow/`                                             | the tests are the contract                         |

A fixture belongs in a `fixtures/*.json` file only if the reference parser
accepts it. Check that the reference at the version in `node_modules`
actually supports the syntax before relying on it:
`check-syntax.mjs` prints a note when it does not.

## 7. Validate

In this order; each catches what the one before cannot.

```bash
# 1. Your cases, both implementations, the references.
node .agents/skills/add-syntax/check-syntax.mjs cases.json --emit <dir>

# 2. The fast suite, and the native parity tests.
npm test

# 3. The differential tools over your cases, as files. `--emit` wrote them.
node packages/jskit-native/tools/diff-parse.mjs <dir>
node packages/jskit-native/tools/diff-validate.mjs <dir>
node packages/jskit-native/tools/diff-graph.mjs <dir>

# 4. The differential corpus. Minutes; mismatch=0 and threw=0 are the standard.
npm run test:conformance

# 5. test262 and TypeScript's own suite: the rejections.
git clone --depth 1 https://github.com/tc39/test262
npm run test:conformance:ecmascript --workspace=@eslint/jskit -- <path>/test262
git clone --depth 1 --branch v6.0.3 --filter=blob:none --sparse https://github.com/microsoft/TypeScript
cd TypeScript && git sparse-checkout set tests/cases && cd ..
npm run test:conformance:typescript --workspace=@eslint/jskit -- <path>/TypeScript

# 6. The static checks.
npm run lint
npm run fmt:check
```

Give the two corpus checkouts as absolute paths: npm runs those scripts from
`packages/jskit`, and a relative path is resolved from there.

Point `diff-validate.mjs` and `diff-graph.mjs` at the test262 directory for
the feature as well (`test/language/statements/<feature>`): it is the one
corpus full of programs that should produce problems.

ESLint's own rule tests (`npm run test:conformance:eslint`) are worth running
when the syntax changes what an existing rule sees — a new declaration kind,
a new kind of reference.

### Reading the two rejection runs

**test262** is graded against zero. A new `missed` is a rule you have not
implemented; a new `overzealous` is a valid program you broke. Compare
against a run on the unmodified tree before concluding either is yours —
`git stash`, build, run, `git stash pop`, build.

**TypeScript's suite** is graded per rule, against
`scripts/parse/ts-negative-baseline.json`, and it moves in both directions
for good reasons:

- A `missed` count going down is a rule you implemented.
- A new `overzealous` entry under your new message is usually this parser
  being right and `@typescript-eslint/parser` being lenient. Run with
  `--verbose` to get the file names, read each file, and check that `tsc`
  itself would report it.
- A file can move between messages. `obj.fn<number> = f` used to fail to
  parse and now parses and is reported as an invalid assignment target; one
  count went down and another went up, and neither is a regression.

Once every changed count is explained, re-run with `--update` and say in the
commit message what moved and why. `--update` writes the file in a layout
`prettier` rejects, so format it afterwards from the repository root.

## 8. Update the documents

- `packages/jskit/scripts/parse/262-exclusions.mjs` — remove the feature
  from `UNSUPPORTED_FEATURES` once it is implemented.
- `docs/deviations.md` — only if the output deliberately differs from a
  reference. A difference that is not listed there is a bug.
- The `architecture.md` of each analysis whose behavior changed. The flow
  one states the count of its deliberate imprecisions in three places:
  itself, `docs/flow/api.md`, and `AGENTS.md`.

## Gotchas

- **`missed=0` on test262 does not mean the rejections are complete.** It
  means every rejection test262 happens to contain is handled. Your cases
  file is the only test of the ones it does not.
- **Run `prettier` from the repository root, never from a package.** The
  fixture directories are in the root `.prettierignore`; run it from
  `packages/jskit` and it reformats every fixture file.
- **Do not write backslashes through a shell heredoc.** A fixture that should
  hold a Unicode escape arrives holding the character it names, and tests
  the opposite of what it says. Build the string in a script file (`String.fromCharCode(92)`),
  then read the fixture back and look at it.
- **A rule that moves from `validate()` to `parse()` breaks tests that
  assert its message.** The `messages()` helper in `validate.test.ts` calls
  `parse()` first, so it throws instead of returning a list. Assert the
  parse error with `expect(() => parse(...)).toThrow(...)`.
- **Do not rebuild while a corpus run is in flight.** The runs read `dist/`
  and load the native binary; rebuilding under them gives results that
  belong to neither build, and on Windows the binary is locked.
- **A stray checkout under `.claude/worktrees/` is picked up by root-level
  `npx vitest`, `npm run lint`, and `prettier --check .`.** Failures naming
  a path there are not from your change. `npm test` is scoped to the
  workspaces and is unaffected.
- **A reference parser may not know the syntax yet.** Then there is no tree
  to compare and the fixture cannot go in a `fixtures/*.json` file; put the
  valid cases in `tests/parse/test262.test.ts` and say so in the commit.

## Background

- [`AGENTS.md`](../../../AGENTS.md) — the phase rule, the two kinds of test,
  and what each conformance run can and cannot prove.
- [`packages/jskit/docs/parse/architecture.md`](../../../packages/jskit/docs/parse/architecture.md)
  — the tokenizer, the parser, and the binary formats.
- [`packages/jskit/docs/flow/architecture.md`](../../../packages/jskit/docs/flow/architecture.md)
  — the graph, and the list of what it deliberately does not model.
- [`packages/jskit/scripts/README.md`](../../../packages/jskit/scripts/README.md)
  — what each conformance script covers.
- [`add-node-type`](../add-node-type/SKILL.md) — the registration sites for a
  new node kind, and the driver that checks them.
