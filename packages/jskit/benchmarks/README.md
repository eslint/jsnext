# Benchmarks

Three benchmarks compare `@eslint/jskit` with the tools it aims to replace:

| Directory             | Question it answers                                             | Time                              |
| --------------------- | --------------------------------------------------------------- | --------------------------------- |
| [`parse/`](./parse)   | How fast is the parser compared with other parsers?             | Several minutes per suite         |
| [`scope/`](./scope)   | How fast is scope analysis compared with other analyzers?       | Under a minute                    |
| [`eslint/`](./eslint) | How much faster does ESLint finish when it uses `eslintParser`? | An hour or more for every project |

## Before you start

Run `npm install` at the root of the repository. The commands below then run
from `packages/jskit`.

The benchmarks measure the bundles in `dist/`, not the source. The npm scripts
build first, but running a benchmark with `node` does not, so run
`npm run build` after changing the source.

The parser and ESLint benchmarks also use the native implementation when it is
built. Building it needs a Rust toolchain:

```bash
npm run build --workspace=@eslint/jskit-native
```

Run this one from the root of the repository. Without the native
implementation, the parser benchmark skips its native rows and the ESLint
benchmark measures the TypeScript implementation.

## Quick reference

```bash
npm run test:performance           # the parser, then the scope analyzer
npm run test:performance:eslint    # ESLint, end to end
npm run build:performance-chart    # the parser, plus a chart of the results
```

`test:performance` runs two benchmarks in a row, and npm passes extra arguments
only to the second. To pass options to the parser or scope benchmark, run its
file with `node` as shown below.

## Parser

```bash
node benchmarks/parse/benchmark.js                  # every suite
node benchmarks/parse/benchmark.js --suite=ts       # one suite: js, ts, or jsx
node benchmarks/parse/benchmark.js some-file.ts     # a file of your own
node benchmarks/parse/benchmark.js --json=out.json  # also write the results
```

This parses a generated source file of about 200 KB per suite. The contenders
are `espree`, `acorn`, `meriyah`, `oxc-parser`, `@babel/parser`,
`@babel/eslint-parser`, and `@typescript-eslint/parser`, each in the suites
whose syntax it supports.

A file of your own can be JavaScript, JSX, or TypeScript, but not `.tsx`. The
benchmark reads `.tsx` files as TypeScript without JSX, so contenders fail on any
element in them.

Results come in two tiers. **Compare numbers only within a tier**, because the
tiers do different amounts of work:

- **AST only** is the least work that produces a syntax tree. `jskit` has a row
  here for each stage: `parse()` alone, with `validate()`, and with `toAST()`.
- **ESLint job** is what ESLint asks a parser for: a tree, tokens, and comments,
  all with `range` and `loc`.

Each contender runs in its own process, so that none is slowed by memory another
one uses. It is sampled 15 times over three passes, and the table shows:

| Column  | Meaning                                                            |
| ------- | ------------------------------------------------------------------ |
| `ops/s` | Median number of times per second the whole file was parsed.       |
| `MB/s`  | The same result as source text per second.                         |
| `x`     | How many times faster than the **slowest** row in the tier.        |
| `±`     | How far the samples disagreed. A large value means a busy machine. |

A message about skipping `@typescript-eslint/parser` with TypeScript 7 is
expected, because that parser does not support TypeScript 7 yet.

### Drawing a chart

`npm run build:performance-chart` runs every suite and writes
`benchmarks/parse/results.json` and `benchmarks/parse/results.svg`. Git ignores
both. To redraw the chart from existing results:

```bash
node benchmarks/parse/chart.js benchmarks/parse/results.json benchmarks/parse/results.svg
```

The chart needs results from a full run, not from a single suite or file.

## Scope analyzer

```bash
node benchmarks/scope/benchmark.js                      # every suite
node benchmarks/scope/benchmark.js --suite=ts-analysis  # one suite
```

This uses the same generated files, and compares with `eslint-scope` for
JavaScript and JSX and `@typescript-eslint/scope-manager` for TypeScript. There
are two kinds of suite:

- **`js-analysis`, `ts-analysis`, `jsx-analysis`** time scope analysis alone.
  Parsing happens before the clock starts. They include both `analyze()`, which
  reads the parser's binary output, and `analyzeTree()`, which reads an ESTree
  tree.
- **`js-full`, `ts-full`** time parsing and scope analysis together.

Unlike the parser benchmark, the `x` column is relative to the **fastest** row,
so the best result is `1.00x`. Contenders within a suite share a process and are
measured once, with no `±` to show how steady the result was, so repeat a run
before relying on it. This benchmark always measures the TypeScript
implementation.

## ESLint, end to end

```bash
node benchmarks/eslint/benchmark.js                             # every project
node benchmarks/eslint/benchmark.js eslint                      # one project
node benchmarks/eslint/benchmark.js eslint --configs=none,all   # some rule sets
node benchmarks/eslint/benchmark.js eslint --configs=none --runs=1  # a quick look
```

This lints whole codebases twice, once with the parser each would use today and
once with `eslintParser`. It shows what a faster parser is worth to somebody
running ESLint, which depends on how much of the run is spent in rules.

| Project  | Language   | Current parser              | Rule sets                                  |
| -------- | ---------- | --------------------------- | ------------------------------------------ |
| `eslint` | JavaScript | `espree`                    | `none`, `recommended`, `all`               |
| `vscode` | TypeScript | `@typescript-eslint/parser` | `none`, `recommended`, `typescript-eslint` |

**The first run downloads the projects.** They are cloned at fixed tags into
`.benchmark-projects/` at the root of the repository, which Git ignores. Delete
that directory to reclaim the space.

| Option         | Default         | What it does                                |
| -------------- | --------------- | ------------------------------------------- |
| `--configs`    | every rule set  | Rule sets to run, separated by commas.      |
| `--runs`       | `3`             | How many times to time each combination.    |
| `--no-profile` | profiling is on | Skips the breakdown of where the time went. |
| `--json`       | none            | A file to write the results to.             |

Each sample is a whole process, from Node.js starting to the last file being
linted. The projects' own ESLint configurations are not used, and no type
information is generated. Set `JSKIT_NATIVE=0` to measure the TypeScript
implementation; the first line of output says which one ran.

### Reading the output

- **`speedup`** is the current parser's median time divided by `jskit`'s, so
  anything above `1.00x` means `jskit` was faster.
- **A line starting with `DIFFERENT`** means the two parsers led to different
  numbers of files, problems, or parsing errors. Look into it before trusting
  the speedup, because the two runs did not do the same work.
- **"Where the time went"** gives each part of the job as a share of the run. It
  comes from an extra run under the CPU profiler, which is not counted in the
  timings. The profiles stay in `.benchmark-projects/profiles/` and open in
  Chrome DevTools or VS Code.

### Adding a project

Add an entry to [`eslint/projects.js`](./eslint/projects.js). The comment at the
top of that file describes each field.

## Getting results you can trust

- **Close other programs and let the machine cool down.** Heat slows some
  contenders more than others, so it changes the ratios as well as the times.
- **Compare ratios from the same run**, not absolute numbers from different
  runs or machines.
- **Treat a large `±` as a reason to run again.**
- **Pin the run to one kind of core** if your processor has several, as many
  laptops do. Otherwise the operating system may move part of the run to slower
  cores. In PowerShell, this keeps everything started from the same window on
  cores 0 to 3:

    ```powershell
    [Diagnostics.Process]::GetCurrentProcess().ProcessorAffinity = [IntPtr]0xF
    ```

## Published results

- [Parser performance](../docs/parse/performance.md)
- [Scope analyzer performance](../docs/scope/performance.md)
