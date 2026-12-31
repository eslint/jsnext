# Parsing

`parse()`, `validate()`, and `toAST()` in full: every option, the errors they
raise, how JSX is handled, how the ESLint parser object differs, and how to
read the binary buffer without building a tree.

The [package README](../../README.md#parsing) has the short version.

## Usage

```js
import {
	parse,
	validate,
	toAST,
	AstReader,
	TokenReader,
	readLineStarts,
	readParents,
} from "@eslint/jskit";

const code = `const greeting: string = "hello";`;

// Phase 1: source text -> one binary buffer. Throws on syntax errors.
const result = parse(code, { tokens: true });

result; // ArrayBuffer: the AST, the tokens, and the line offsets
new AstReader(result); // the binary AST
new TokenReader(result); // every token, including comments
readLineStarts(result); // Uint32Array: the offset each line begins at

// Each node's parent, for a parse that was asked for one.
readParents(parse(code, { parents: true }));

// Phase 2: context-dependent checks.
const problems = validate(result, { sourceType: "module", dialect: "ts" });
// => []

validate(result, { dialect: "js" });
// => [{ message: 'TypeScript syntax is not allowed ...', lineNumber: 1, column: 15 }, ...]
// (one problem per TypeScript-only node, so the report points at each of them)

// Phase 3: an ESTree AST. Decoding only — validation is the separate pass above.
const ast = toAST(result, { sourceType: "module", dialect: "ts" });

ast.type; // "Program"
ast.body[0].declarations[0].id.typeAnnotation.type; // "TSTypeAnnotation"
```

### `parse(code, options?)`

Returns one `ArrayBuffer` holding the encoded AST, the offset of every line,
and — when asked for — the encoded token stream, a copy of the source text,
and each node's parent. `AstReader`, `TokenReader`, `readLineStarts()`, and
`readParents()` read the regions; each takes the whole buffer and finds its
own.

| Option       | Default    | Meaning                                                                                     |
| ------------ | ---------- | ------------------------------------------------------------------------------------------- |
| `sourceType` | `"module"` | Whether to read the text as a script, an ES module, or a CommonJS module.                   |
| `jsx`        | `false`    | How a `<` in expression position reads: as JSX, the `.tsx` way, or not, the `.ts` way.      |
| `dialect`    | `"ts"`     | How a `<` after an expression reads: type arguments, or a comparison.                       |
| `tokens`     | `false`    | Store the token records (comments included), so `TokenReader` and `toAST()` can read them.  |
| `source`     | `false`    | Copy the source text into the buffer, so it can be read in a process that did not parse it. |
| `parents`    | `false`    | Derive each node's parent, so a tool can climb from a node to its context.                  |

`sourceType` is the one interpretation question phase 1 cannot leave to phase
2, because two readings of the same text can both be valid and produce
different trees:

```js
toAST(parse("await.x;", { sourceType: "script", tokens: true })).body[0]
	.expression.type;
// => "MemberExpression" — `await` is an ordinary name in a script

parse("await.x;", { sourceType: "module" });
// => throws: `await` is an operator in a module, and `.x` is not an operand
```

The same goes for Annex B's HTML-like comments: `a <!--b` is `a` followed by a
comment in a script, and `a < !(--b)` in a module. The choice is recorded in the
buffer, so `validate()` and `toAST()` read it back and need not be told again —
and refuse to be told the opposite, since the tree was built the other way.

`jsx` is the other such question. `<T>() => x` is a generic arrow function in
a `.ts` file and an unclosed JSX element in a `.tsx` file, and no tree stands
for both, so which way to read a `<` in expression position has to come from
outside the text:

- **`jsx: true`** reads it the way a `.tsx` file does: JSX directly, with a
  generic arrow only behind the unambiguous `<T,>` and `<T extends ...>`
  spellings, and no `<T>expr` type assertions at all.
- **`jsx: false`** — the default — reads it the way a `.ts` file does: a type
  assertion or a generic arrow, never JSX. An element in the text is a syntax
  error.

That error would ordinarily describe a broken type assertion — `<div/>` reads
as `Expected '>' but found '/'` — so a parse that fails without `jsx: true`
is tried once more the `.tsx` way. When that succeeds and the tree holds an
element, the error names the cause instead:

```js
parse("const f = (p: Props): JSX.Element => <div />;");
// => throws "JSX syntax is not allowed unless the jsx option is enabled. (1:38)"
```

The message and position are the ones `validate()` gives for the same mistake.
A text broken the `.tsx` way too keeps its original error. The second parse
happens only on the way to throwing, so nothing that parses pays for it.

There is no setting that accepts both. A permissive middle would have to try
JSX speculatively and fall back to the assertion, which costs a substantial
share of the parse on JSX-heavy files and goes quadratic on files that lean on
`<T>expr` assertions — and every caller already knows which kind of file it
has.

Unlike `sourceType`, the choice is not recorded in the buffer: a JSX node
either is in the tree or is not, and the later phases read the tree rather
than re-deciding. `validate()`'s own `jsx` option still says whether the JSX
that parsed is _allowed_.

`dialect` is the third such question, and the one a `<` _after_ an expression
poses:

```js
// The same eleven characters, read two ways.
parse("f < A , B > ( a + b )", { dialect: "js" });
// => two comparisons: `(f < A)` and `(B > (a + b))`, which is what `espree` does

parse("f < A , B > ( a + b )", { dialect: "ts" });
// => one call to `f` with the explicit type arguments `<A, B>`
```

- **`dialect: "ts"`** — the default — reads a type argument list whenever one
  fits and a call, a tagged template, or an end of expression follows the `>`,
  and falls back to the comparisons otherwise.
- **`dialect: "js"`** never reads type arguments there, so the `<` is always a
  comparison.

There is no permissive middle to add, because `"ts"` already is one: the `>`
has to be followed by something that can only continue a call, so every
program `"js"` accepts at that spot, `"ts"` accepts the same way. `f < A, B >
c` is two comparisons under both. Naming `"js"` narrows rather than widens.

It settles one more: whether a `:` in the middle of a conditional can begin an
arrow's return type. `a ? (b) : c => d : e` has one under `"ts"`, and is a
syntax error under `"js"`, where a `:` there always separates the branches.
That is also what lets `"js"` read `a ? b ? (c) : d => e : f`, which is valid
JavaScript that TypeScript rejects.

Beyond those two it changes nothing. TypeScript syntax that is not
ambiguous still parses under `dialect: "js"` — the option does not turn phase
1 into a JavaScript-only parser:

```js
const result = parse("let x: number = 1;", { dialect: "js" });
// parses; the annotation is in the tree

validate(result, { dialect: "js" });
// => 'TypeScript syntax is not allowed when the dialect is "js".'
```

Decorators go the same way, with a report of their own — `'Decorators are not
allowed when the dialect is "js".'` — once per decorator, a parameter's
included.

Like `jsx`, the choice is not recorded in the buffer: type arguments either
are in the tree or are not. And like `jsx`, `parse()`'s option and
`validate()`'s option of the same name are independent — `parse()`'s says how
the text reads, `validate()`'s says whether what parsed is allowed. Passing
`"js"` to one and not the other is legal and occasionally useful, but the
ESLint parser object passes the same value to both, because a file is one
language or the other.

The tokens are roughly a third of the buffer, and the consumers that read only
the tree — `validate()`, scope analysis, control flow analysis — never look at
them, so they are only stored when `tokens` asks for them. `TokenReader`
throws on a buffer parsed without it, rather than reporting a program with no
tokens in it. `toAST()` follows the buffer instead: its `Program` carries the
token and comment lists exactly when the records are there, and neither
property otherwise — the shape `espree` produces on the same choice, and the
reason a consumer that wants only the tree skips both the storing and the
materializing by leaving `tokens` off. The ESLint parser object always asks
for them, because ESLint's rules read tokens as freely as nodes.

Reading text off a buffer works either way in the process that parsed, because
the original string is cached against the buffer. Turn `source` on when
the buffer will be transferred to a worker, written to disk, or otherwise read
elsewhere — it adds roughly a sixth to the buffer, so it is not carried unless
it is asked for. Reading text off a transferred buffer that was parsed without
it throws and says so. See
[`embedded-source.md`](./embedded-source.md).

Throws a `ParseError` for an invalid token or an invalid sequence of tokens.
The error carries `index` (0-based offset), `lineNumber`, and `column` (both
1-based), and its message ends with `(line:column)`.

```js
import { parse, ParseError } from "@eslint/jskit";

try {
	parse("var a = ;");
} catch (error) {
	error instanceof ParseError; // true
	error.message; // "Unexpected token ';' (1:9)"
	error.index; // 8
	error.lineNumber; // 1
	error.column; // 9
}
```

Everything that is merely _not allowed here_ — a `with` statement in strict
mode, a redeclared binding, an octal literal, TypeScript syntax in a `.js`
file — parses without complaint and is reported by `validate()` instead.

### `validate(result, options)`

Returns an array of `{ message, lineNumber, column }`, in source order. The
position is spelled the way `ParseError` spells one — both 1-based — so fatal
and non-fatal problems can be reported through the same code path.

| Option        | Values                               | Default             |
| ------------- | ------------------------------------ | ------------------- |
| `sourceType`  | `"script"`, `"module"`, `"commonjs"` | what `parse()` used |
| `dialect`     | `"js"`, `"ts"`                       | `"ts"`              |
| `jsx`         | `true`, `false`                      | `false`             |
| `declaration` | `true`, `false`                      | `false`             |
| `text`        | the program text                     | none                |

`sourceType` normally need not be passed, since the buffer records what
`parse()` was told. Its use is to narrow `"script"` to `"commonjs"` — the two
parse identically and differ only in what is allowed here. Naming the opposite
side of the module line throws.

`declaration` says the file is a TypeScript declaration file — a `.d.ts`.
Everything in one is ambient: it describes what exists elsewhere rather than
bringing anything into being, so `export const x: number;` is a complete
declaration there while the same line in a `.ts` is a `const` missing its
initializer. Nothing in the text says which kind of file it is — TypeScript
goes by the name — so it has to be told, the same way `dialect` and `jsx` do.
Anything written under a `declare` is ambient without this being set.

`text` supplies the program for a buffer that cannot otherwise reach it — one
parsed without `{ source: true }` and then read outside the process that
parsed it. It is a fallback, never an override, and a text of the wrong
length throws. See
[`embedded-source.md`](./embedded-source.md#the-text-option-the-fallback-for-a-buffer-already-shipped).

It currently reports:

- `import` and `export` outside a module
- a JSX closing tag whose name does not match its opening tag
- JSX when the `jsx` option is off
- TypeScript syntax when the dialect is `"js"`
- `with` in strict mode, and octal literals in strict mode
- strict-mode reserved words used as bindings
- duplicate lexical declarations, and `var`/`let` collisions
- `const` without an initializer, outside an ambient declaration
- `eval` or `arguments` bound or assigned to in strict code, and `arguments`
  mentioned in a class field initializer or a static block
- `return` outside a function

### `toAST(result, options)`

Returns the ESTree `Program` node. When the buffer was parsed with
`{ tokens: true }`, the `Program` also carries `tokens` and `comments` —
which is what ESLint reads. On a buffer parsed without them it carries
neither property and reports the tree alone, which is the smaller job to ask
for when tokens are not wanted: materializing them is a third or so of a
decode.

Decoding is all it does: nothing here checks whether the program is
_allowed_. Validation is a separate pass over the same buffer, so run
`validate()` alongside it when the problems matter — neither pass needs the
other, and skipping the one you don't need is the point of the split.

It takes the two `validate()` options that change the _tree_ rather than what
is allowed in it:

| Option       | Values                               | Default             |
| ------------ | ------------------------------------ | ------------------- |
| `sourceType` | `"script"`, `"module"`, `"commonjs"` | what `parse()` used |
| `dialect`    | `"js"`, `"ts"`                       | `"ts"`              |
| `text`       | the program text                     | none                |

`sourceType` follows the same rule as `validate()`'s: the buffer records what
`parse()` was told, so it is only for narrowing `"script"` to `"commonjs"`,
and naming the opposite side of the module line throws. `dialect` decides
which reference parser's shape comes out — under `"js"` the TypeScript-only
properties are omitted entirely, matching `espree`; under `"ts"` they are
present and `null` when absent, matching `@typescript-eslint/parser`. `jsx`
and `declaration` are not options here, because neither changes the tree.
`text` is the same fallback `validate()` takes, for a buffer that cannot
otherwise reach its program text.

The tree is ready for [scope analysis](../scope/api.md#from-source-text-back-to-your-tree)
as it comes. Run `analyze()` over the same parse result — in Rust, when
`@eslint/jskit-native` is installed — and pass this `Program` to
`toScopeManager()`, `Scopes`, or `toScopeTree()`, and every node they hand
back is one of this tree's own objects. The decode records each object it
makes under its node index, against the `Program`, and that is what the
scope buffer's handles are resolved through. It is stored on the `Program`
under a non-enumerable `Symbol.for("@eslint/jskit.decodedNodes")`, so
`Object.keys()`, spread, `JSON.stringify()`, and deep equality never see
it, and a copy of the tree — `structuredClone()`, say — does not carry it.
Recording it costs `toAST()` about a tenth of its time.

## Using it with ESLint

`eslintParser` is a ready-made parser object. Drop it into `languageOptions`
and you are done — there are no low-level calls to make.
[Configuring `eslintParser`](../eslint-parser.md) is the guide to its options
and common setups; this section covers what it returns.

```js
// eslint.config.js
import { eslintParser } from "@eslint/jskit";

export default [
	{
		files: ["**/*.js", "**/*.ts", "**/*.tsx"],
		languageOptions: {
			parser: eslintParser,
		},
	},
];
```

ESLint calls `parseForESLint()` on it, which hands back three things rather
than one:

```js
const { ast, scopeManager, visitorKeys } = eslintParser.parseForESLint(code, {
	filePath: "example.ts",
});
```

- **`ast`** is what `parse()` returns — the same tree, with the same positions.
  `parse()` is still there for anything that wants only that.
- **`scopeManager`** is the scope graph over that very tree, so a rule asking
  for the scope of a node gets an answer about the node object it is holding.
  It is built the way any caller of the public API would build it:
  `analyze()` over the parse buffer — in Rust, when `@eslint/jskit-native`
  is installed — and `toScopeManager()` handed the decoded `Program`, so
  nothing walks the tree a second time to number it.
  ESLint takes it in place of running `eslint-scope`, which is what makes scope
  analysis understand TypeScript: `eslint-scope` walks past a type annotation
  without seeing the bindings and references inside it.
- **`visitorKeys`** is [`VISITOR_KEYS`](#visitor_keys), which ESLint needs for
  the same reason — without it, nothing inside a TypeScript-only property is
  ever visited, and rules see those nodes with no `parent`.

The options are ESLint's own. `sourceType` comes from
`languageOptions.sourceType`, and `ecmaFeatures.globalReturn` and
`ecmaFeatures.impliedStrict` are read where `espree` reads them, so a
configuration written for `espree` keeps working. `ecmaVersion` is ignored:
this parser implements the latest ECMAScript and nothing else.

It differs from `toAST()` in five ways, each because ESLint requires it:

- **Nodes, tokens, and comments carry `range` and `loc`.** ESLint refuses an
  AST without them. Everywhere else they are still left off.
- **Validation runs, and its first problem is thrown.** `toAST()` does not
  validate at all, and ESLint has no notion of a non-fatal parse problem: a
  file either parses or it doesn't. So the parser object runs both passes
  itself, and the first problem becomes a `ParseError`, which ESLint turns
  into a fatal lint message on the right line — the same thing its own
  parsers do.
- **The dialect comes from the file name.** `.js`, `.cjs`, `.mjs`, and `.jsx`
  are parsed as JavaScript, so TypeScript syntax in them is reported rather
  than quietly accepted; everything else is parsed as TypeScript. Pass an
  explicit `dialect` in `parserOptions` to override that. It reaches both
  phases, which is what makes `f < A, B > (a + b)` two comparisons in a `.js`
  file and a call with type arguments in a `.ts` one — matching `espree` and
  `@typescript-eslint/parser` respectively. The cost is that TypeScript
  written in a `.js` file by mistake fails to parse rather than drawing the
  "TypeScript syntax is not allowed" message; a wrong tree for a valid
  program is the worse of the two.
- **Declaration files come from the file name too.** `.d.ts`, `.d.mts`, and
  `.d.cts` are treated as ambient, so a `const` in one needs no initializer.
  Pass an explicit `declaration` in `parserOptions` to override that.
- **JSX comes from the file name too.** `.jsx` and `.tsx` files accept JSX and
  every other extension reports it, so neither needs configuring. Pass an
  explicit `ecmaFeatures.jsx` in `parserOptions` to override that — the same
  place `espree` reads it from, so a configuration written for `espree` keeps
  working:

    ```js
    languageOptions: {
    	parser: eslintParser,
    	parserOptions: {
    		ecmaFeatures: { jsx: true },
    	},
    }
    ```

`sourceType` is taken from the `languageOptions.sourceType` that ESLint already
resolves for you.

`range` and `loc` are ordinary properties here, exactly as `espree` produces
them, so anything that copies, enumerates, or serializes a node behaves the
same way.

Note that ESLint's built-in `no-undef` and `no-unused-vars` still misread
TypeScript, though less than they would with `eslint-scope` underneath them:
the scope graph resolves type references and counts a type-only import as used,
but `no-undef` reports a type from any TypeScript standard library that
`parserOptions.lib` does not name, which by default includes the DOM (see
[Deviations](../../../../docs/deviations.md#the-typescript-standard-library)),
and `no-unused-vars` reports the parameters of a declaration-only signature,
which have nowhere to be used. Turn them off for `**/*.ts`, exactly as
`typescript-eslint` does. This repository's own
[`eslint.config.js`](../../../../eslint.config.js) is a worked example: the toolkit lints its own
source.

### `VISITOR_KEYS`

Which properties of each node kind hold its children, in the order a walk
should visit them — the table `parseForESLint()` hands ESLint, and the one to
hand anything else that walks a tree:

```js
import { VISITOR_KEYS } from "@eslint/jskit";

VISITOR_KEYS.TSTypeAliasDeclaration; // ["id", "typeParameters", "typeAnnotation"]
```

It states every kind this parser can produce, and states them the way
`@typescript-eslint/visitor-keys` does, key for key and in the same order —
`tests/parse/visitor-keys.test.ts` compares the two entry by entry. The
JavaScript entries are a superset of `eslint-visitor-keys`: they carry the
TypeScript properties as well, which a `dialect: "js"` tree simply does not
have.

## AST shape

- Parsing JavaScript produces the same AST as [`espree`](https://github.com/eslint/espree)
  with `ecmaVersion: "latest"`.
- Parsing TypeScript produces the same AST as
  [`@typescript-eslint/parser`](https://typescript-eslint.io/), except that
  properties which that parser leaves `undefined` are `null` here.
- JSX produces the same nodes as both, matching whichever the `dialect` selects.
- Nodes and tokens carry `start` and `end` offsets. They do not carry `range`
  or `loc`; use `readLineStarts()`, or the `LineIndex` helper built on it, if
  you need line and column numbers. The one exception is
  [the ESLint parser](#using-it-with-eslint), which adds both because ESLint
  requires them.

The `dialect` option decides which of the two shapes you get. In `"js"` mode the
TypeScript-only properties (`importKind`, `typeAnnotation`, and friends) are
left off entirely, so the output is structurally identical to `espree`'s.
Decorators are the one exception: they are a JavaScript proposal, so a class
or a class member keeps its `decorators` in `"js"` mode, while a parameter —
where only TypeScript allows one — has none. `validate()` reports every
decorator under `dialect: "js"` all the same, because no engine runs them yet
and `espree` does not parse them.

## JSX

JSX is opt-in, in both phases: pass `jsx: true` to `parse()` so the text is
read as JSX, and to `validate()` so it is allowed. Both dialects support it,
and each produces the JSX nodes its reference parser produces. `toAST()`
takes no `jsx` option, because the elements are either in the buffer or not.

```js
const result = parse("<ul>{items.map(i => <li key={i}>{i}</li>)}</ul>;", {
	jsx: true,
	tokens: true,
});

validate(result, { jsx: true }); // => []
const ast = toAST(result);
```

Without `jsx: true`, `parse()` reads a `<` in expression position the way a
`.ts` file does — as an old-style `<T>value` type assertion — so an element
throws a `ParseError`, which names the missing option when the text would have
parsed as JSX. See [`parse()`](#parsecode-options) above for what each
mode does. The two options are independent: `parse({ jsx: true })` says how
the text reads, and `validate(..., { jsx: true })` says JSX is allowed. Leaving
`validate()`'s off for a buffer parsed with `parse()`'s on reports every JSX
element and fragment as syntax that is not allowed here, one problem per
outermost element rather than one per node.

**A mismatched closing tag is not a parse error.** `<div>{x}</span>` produces a
well-shaped tree, so it parses and `validate()` reports the mismatch. That
follows the same rule as everything else here: only text that cannot be shaped
into a tree throws.

### Verified against the reference parsers

`npm run test:conformance` parses every JavaScript and TypeScript file it can find
under this workspace's `node_modules` with both this parser and the reference
parser and compares the results structurally — several thousand files, ASTs,
tokens, and comments alike, with zero differences. JSX has no real-world corpus
to point it at, so it is covered by the fixture suite instead: every sample in
`tests/parse/fixtures/jsx.json` is compared against both `espree` and
`@typescript-eslint/parser`. [`scripts/README.md`](../../scripts/README.md)
explains what each script covers.

There is one deliberate deviation: `espree` leaves `start` and `end` undefined
on merged template tokens unless its `range` option is on. This parser always
fills them in.

## Binary format

A parse produces one buffer. It begins with a 64-byte header holding a magic
number, a format version, the size of one node record and of one token record,
and the byte offset of every region that follows: the nodes, the child lists,
the tokens, the line offsets, and the source text. Readers must honor the
recorded sizes and offsets rather than assume constants — that is what lets a
later version add fields, or grow the header itself, without breaking existing
consumers. Node kinds and token kinds are numbers assigned from append-only
ranges, so new node types and token types slot in without renumbering the old
ones.

### Token records

Fixed 16-byte records:

| Offset | Size | Contents                                                          |
| ------ | ---- | ----------------------------------------------------------------- |
| 0      | 4    | start offset                                                      |
| 4      | 4    | end offset                                                        |
| 8      | 2    | kind (fine-grained: every keyword, punctuator, and JSX form)      |
| 10     | 2    | flags (line break before, contains escapes, legacy octal, …)      |
| 12     | 4    | auxiliary data (for a regular expression, where the pattern ends) |

Comments are recorded in source order alongside everything else.

### Node records

Fixed 48-byte records, followed by the optional parent table and a list region
holding child indexes. Each record is twelve 32-bit words: start, end, kind,
flags, and eight slots whose meaning depends on the kind. Node index `0` is the
"no node" sentinel, so a slot holding `0` always decodes to `null`.

### The parent table

One word per node: the index of the node that holds it. `reader.parent(node)`
reads one entry and `readParents(result)` returns the whole table as a view
onto the buffer, so a tool can climb to an enclosing function or statement
without having walked down from the root to get there. The root's parent is
`NO_NODE`.

The region is only there when `parse()` was given `{ parents: true }`, because
deriving it is a pass over every node record and costs a few percent of a
parse. Both readers throw on a buffer that was parsed without it — reporting
`NO_NODE` for everything would be indistinguishable from a tree in which no
node has a parent.

### The source text

The buffer can carry a copy of the source as UTF-16, which is what lets
`validate()` and `toAST()` work from the parse result alone anywhere, and makes
the buffer safe to transfer to a worker. It does not by default; see
the `source` option above.

### Reading the buffer directly

```js
import { parse, AstReader, N_Identifier, NO_NODE } from "@eslint/jskit";

// `parents` is what makes the guard below possible; it is off by default.
const reader = new AstReader(parse("const answer = 42;", { parents: true }));

// Walk without materializing a single node object.
for (let node = 1; node < reader.nodeCount; node++) {
	if (reader.parent(node) === NO_NODE && node !== reader.root) {
		continue; // a record the parser allocated and abandoned
	}

	if (reader.kind(node) === N_Identifier) {
		console.log(reader.text(node)); // "answer"
	}
}
```

`nodeCount` counts index slots, not nodes in the tree: the sentinel at 0, every
live node, and the occasional record the parser allocated and then walked away
from. Those are unreachable from the root, so `toAST()` and `validate()` never
see one, but an index walk does — in `new Map()` the `new` is one, and without
the guard above it comes back as a third `Identifier`. They are about 0.3% of
the records in a large corpus, and having no parent is what identifies them.

## Design notes

A few decisions are worth knowing about if you plan to read the source.
[`architecture.md`](./architecture.md) is the full specification: how the
scanner and parser work, the exact layout of the binary buffer, and the
invariants to respect when changing them.

**The scanner is driven by the parser, one token at a time.** That is what lets
`/` resolve into either division or a regular expression, and `}` into either a
punctuator or the continuation of a template literal, without guessing. The
parser tells the scanner whether a `{` opened a block or an object literal, and
whether a `(` belongs to a statement head.

The same mechanism is what makes JSX possible at all. JSX is not a rearrangement
of JavaScript tokens - `<div>a + b</div>` has one text token where JavaScript
would see five, `foo-bar` is one name where JavaScript sees three, and an
attribute's `"a\nb"` has no escape sequence in it - so the parser asks for the
next token in a JSX mode (`nextJsxText`, `nextJsxName`, `nextJsxAttributeValue`)
rather than letting the scanner guess. Each mode falls back to ordinary scanning
when the text at that position is not the JSX-specific form.

**Classification is table-driven.** Character classes are bit masks in a
`Uint8Array` indexed by character code. Keywords are recognized from a rolling
hash of their character codes and confirmed with a character-by-character
comparison, so no substring is ever created to decide whether a word is a
keyword. Operator precedence, the coarse token type, and which slots of a node
hold children are all lookup tables.

**Nothing intermediate is allocated during parsing.** Child lists are gathered
on a shared scratch stack and flushed into the list region once their length is
known. Speculative parses — the ones needed to tell `(a: T) => x` from `(a)` —
rewind the node writer and the scanner rather than building throwaway objects.

## Known limitations

- **`await` used as a name in a module is only caught where it is bound.**
  `var await = 1` in a module is reported; a bare reference such as
  `function f() { await.x; }` is not. `await` is reserved throughout module
  code, function bodies included.
- Scope analysis in `validate()` covers declarations and redeclarations. It does
  not resolve references or report unused bindings — that is ESLint's job.
