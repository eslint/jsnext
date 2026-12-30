# Scope analysis

`analyze()`, `analyzeTree()`, and the three consumers of the buffer they
produce, in full: every option, the shape of the scope graph, and the three
places the two reference analyzers disagree.

The [package README](../../README.md#scope-analysis) has the short version.

## Terms

The buffer, `Scopes`, and `toScopeTree()` use their own names for some of
the things `eslint-scope` names. Each row is one kind of record, or one idea,
and the right-hand column is what `toScopeManager()` turns it into.

| Term                  | Means                                                                                                                                                                                                                                                                                                                                                                                            | `eslint-scope`                               |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| **scope**             | A region of the program with its own bindings: the global scope, a module, a function, a block, a class, and so on.                                                                                                                                                                                                                                                                              | `Scope`                                      |
| **symbol**            | One binding of one name in one scope. A name declared twice in the same scope — `var f; function f() {}` — is one symbol with two definitions. Declarations, `lib` and configured globals, each non-arrow function's `arguments`, the inner name of a named function or class expression, and implicit globals each create one. References, property names, labels, and unresolved names do not. | `Variable`                                   |
| **definition**        | One declaration of a symbol: the node that declares it and what kind of declaration it is. A symbol has zero or more.                                                                                                                                                                                                                                                                            | `Definition`                                 |
| **reference**         | One use of a name at an identifier, with whether it reads, writes, or both. It points at the symbol it resolved to, or at nothing.                                                                                                                                                                                                                                                               | `Reference`                                  |
| **resolved**          | A reference whose name some enclosing scope binds, or a `lib` or configured global supplies.                                                                                                                                                                                                                                                                                                     | `reference.resolved`                         |
| **unresolved**        | A reference nothing binds. It passes out through every scope's `through` list to the global scope's, which is what `no-undef` reports.                                                                                                                                                                                                                                                           | `reference.resolved === null`                |
| **through**           | A scope's references that it, and every scope inside it, could not resolve: what it closes over, or, for the global scope, what is unresolved.                                                                                                                                                                                                                                                   | `scope.through`                              |
| **configured global** | A name supplied by the `globals` option. It is a symbol in the global scope with no definitions, and stops being one the moment the file declares the name itself.                                                                                                                                                                                                                               | an entry in `globalScope.set` with no `defs` |
| **`lib` global**      | A name TypeScript's standard library declares, from whichever `lib` the option names — `esnext` by default. Like a configured global it has no definitions, but it is a value, a type, or both, resolves only the references it can stand for, and is declared only when one does.                                                                                                               | an entry in `globalScope.set` with no `defs` |
| **implicit global**   | A name a sloppy-mode assignment creates on the global object (`x = 1` with no `x` declared). The reference stays unresolved; a symbol for the name goes on the global scope's `implicit` list, never its own variables. Strict code and modules create none.                                                                                                                                     | `globalScope.implicit`                       |
| **binding origin**    | Where the symbol a reference resolved to was introduced, as a bitmask: one bit per kind of declaration, or one of the five that have none — configured global, `lib` global, implicit global, unresolved, `arguments`.                                                                                                                                                                           | none                                         |
| **handle**            | A node as the buffer stores it: a byte offset into the parse buffer on the binary path, or a position in a tree walk on the tree path. `0` is no node.                                                                                                                                                                                                                                           | none: nodes are objects                      |
| **`NodeRef`**         | A node named by position instead — `{ type, start, end? }` — so a consumer holding only ESTree nodes can ask about one.                                                                                                                                                                                                                                                                          | none                                         |

Scopes, symbols, references, and definitions are each numbered from zero in
their own sequence — the **scope ID**, **symbol ID**, **reference ID**, and
**definition ID** — assigned once, when the buffer is written, and never
renumbered.

## Two ways in

| Entry point     | Reads                                          | Use it when                                                                                                     |
| --------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `analyze()`     | the [parser](../parse/api.md)'s binary buffers | The source is yours to parse. Nothing is ever decoded into ESTree objects, which is where the speed comes from. |
| `analyzeTree()` | An ordinary ESTree tree                        | You already have an AST, from `espree`, `@typescript-eslint/parser`, or anything else ESLint-compatible.        |

A tree `toAST()` decoded does not need `analyzeTree()`: run `analyze()` over
its parse result and pass the consumers the tree, as
[below](#from-source-text-back-to-your-tree). `analyzeTree()` is for a tree this
package did not decode, and it has no native implementation.

Both run the same walk and return the same thing: one `ArrayBuffer` in a
compact binary scope format, where every binding has a stable symbol ID and
every node reference is an integer handle into the program that was analyzed.
Three consumers read that buffer, each shaped for a different job:

| Consumer           | Returns                               | Use it when                                                                               |
| ------------------ | ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `toScopeManager()` | The escope-compatible object graph    | You have code written against `eslint-scope`, including `@eslint-community/eslint-utils`. |
| `new Scopes()`     | Point queries straight off the buffer | You want one answer — _is this the global `Symbol`?_ — without building the graph.        |
| `toScopeTree()`    | A plain JSON-serializable tree        | You are debugging, diffing, or writing golden files.                                      |

## Usage

### From an existing AST

```js
import * as espree from "espree";
import { analyzeTree, toScopeManager } from "@eslint/jskit";

const tree = espree.parse("const answer = 42; answer;", {
	ecmaVersion: "latest",
	sourceType: "module",
	range: true,
});

const scopes = analyzeTree(tree, {
	sourceType: "module",
	dialect: "js",
}); // an ArrayBuffer

const scopeManager = toScopeManager(scopes, tree);
const moduleScope = scopeManager.scopes[1];
const [variable] = moduleScope.variables;

variable.name; // "answer"
variable.references.length; // 2 — the initializer's write and the later read
variable.identifiers[0]; // the very Identifier node espree produced
```

Every consumer takes the buffer _and the program it was produced from_ — the
same `tree` here — and hands back the tree's own node objects, so they compare
by identity with the nodes you already hold.

### From source text

```js
import { parse, analyze, toScopeManager } from "@eslint/jskit";

const result = parse("const answer = 42; answer;");
const scopes = analyze(result, {
	sourceType: "module",
	dialect: "ts",
}); // an ArrayBuffer

const scopeManager = toScopeManager(scopes, result);
```

This is the fast path. Here a node is an **index into the binary buffer** — an
integer — because no tree is ever built. `null` means there is no node.

```js
const scope = scopeManager.scopes[1];

scopeManager.nodeType(scope.block); // "Program"
scopeManager.nodeRange(scope.block); // [0, 26]

// The reader the analysis used, for anything else you need.
scopeManager.reader.text(scope.variables[0].identifiers[0]); // "answer"
```

`nodeType()` and `nodeRange()` work on either representation, so code written
against them runs unchanged on both.

### From source text, back to your tree

The two paths above meet here: parse the text, decode the tree you will work
with, analyze the _parse result_, and hand the consumers the _tree_.

```js
import { analyze, parse, toAST, toScopeManager, validate } from "@eslint/jskit";

const result = parse("const answer = 42; answer;");
const problems = validate(result, { sourceType: "module" });
const program = toAST(result);
const scopes = analyze(result, { sourceType: "module" });
const scopeManager = toScopeManager(scopes, program);

scopeManager.scopes[1].variables[0].identifiers[0]; // the Identifier in program
```

`parse()` and `analyze()` both run in Rust when `@eslint/jskit-native` is
installed, and nothing walks the tree to number it: `toAST()` records every
object it creates under its node index, against the `Program` it returns, and
the consumers resolve the scope buffer's handles through that record. It is
the pipeline the [ESLint parser object](../parse/api.md#using-it-with-eslint)
runs. `Scopes` and `toScopeTree()` accept the `Program` the same way.

The tree has to come from the same parse result the analysis read. One
decoded from another is refused — at the first handle that names no node in
it, since neither buffer names the other.

### Querying the buffer directly

`Scopes` answers the questions lint rules most often ask without building the
object graph at all. It is an exploratory API — a way to find out what the
binary format can answer well — so expect it to move.

```js
import { parse, analyze, Scopes } from "@eslint/jskit";

const result = parse("console.log(missing);");
const scopes = new Scopes(analyze(result, { globals: ["console"] }), result);

// The single most common question rules ask, one call:
scopes.isGlobalReference(node); // SourceCode#isGlobalReference() semantics

// Every use of a global name, resolved and unresolved:
scopes.getGlobalReferences("console"); // reference IDs

// no-undef is one loop:
for (const ref of scopes.getUnresolvedReferences(scopes.globalScope)) {
	scopes.referenceName(ref); // "missing"
	scopes.referenceIdentifier(ref); // the node
}

// Declaration node → bindings, with read/write flags on each reference:
for (const symbol of scopes.getDeclaredSymbols(declarationNode)) {
	for (const ref of scopes.getReferences(symbol)) {
		scopes.referenceIsWrite(ref);
	}
}

// How often a binding is read and written, without walking that list:
scopes.getSymbolReadCount(symbol); // 0 means nothing ever reads it
scopes.getSymbolWriteCount(symbol); // assignments only; initializers excluded
scopes.isSymbolInitialized(symbol); // a declarator or for-in/of head set it

// getVariableByName(): a name as the scope it is written in resolves it:
scopes.getSymbolByName(scope, "Symbol"); // symbol ID, or null
scopes.getOwnSymbolByName(scope, "Symbol"); // that scope's own binding only

// The eslintUsed protocol lives beside the immutable buffer:
scopes.markSymbolAsUsed(symbol);
scopes.isSymbolUsed(symbol); // true
```

A query that takes a node takes it either as the representation the buffer
was analyzed over — an index on the binary path, the tree's own object on the
tree path — or as a **`NodeRef`**, a `{ type, start, end? }` position. The
latter is what lets a consumer holding only decoded ESTree nodes ask about a
node it has no buffer index for: an ESLint rule receives nodes, not buffers,
and every ESTree node already answers to that shape.

```js
const result = parse("console.log(missing);", { tokens: true });
const scopes = new Scopes(analyze(result, { globals: ["console"] }), result);
const ast = toAST(result);
const node = ast.body[0].expression.callee.object; // the `console` Identifier

scopes.isGlobalReference(node); // true — matched by node.type and node.start
scopes.isGlobalReference({ type: "Identifier", start: 0 }); // the same match
```

Resolution indexes only the nodes the buffer stores something about — the
nodes that opened scopes, the declaring nodes, and the referenced
identifiers — so a position naming any other node answers the way a node with
nothing recorded does: `getScope()` is `null`, `getDeclaredSymbols()` is
empty, `isGlobalReference()` is `false`. `type` is what tells apart the nodes
that share a start, the way `function f() {}` and the `Program` both begin at
offset zero; `end` narrows the match further when it is given.

A read-write such as `x += 1` counts as both a read and a write, so the two
counts do not sum to `getReferences(symbol).length`.

#### Where a binding comes from

`getBindingOrigins(node)` says where the binding an identifier refers to was
introduced, as a bitmask of `BINDING_ORIGIN_*` constants. It costs the
identifier lookup plus one word read: the analysis records each symbol's
kinds of declaration as it writes the buffer.

```js
import {
	BINDING_ORIGIN_CONFIGURED_GLOBAL,
	BINDING_ORIGIN_IMPORT_BINDING,
} from "@eslint/jskit";

const origins = scopes.getBindingOrigins(node);

origins === BINDING_ORIGIN_CONFIGURED_GLOBAL; // configured, and so a global reference
(origins & BINDING_ORIGIN_IMPORT_BINDING) !== 0; // imported, perhaps among others
```

| Origin                                                     | When                                                                                                                    |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `CONFIGURED_GLOBAL`                                        | a configured global, nothing in the file declares                                                                       |
| `LIB_GLOBAL`                                               | a `lib` global, nothing in the file declares or configures                                                              |
| `IMPLICIT_GLOBAL`                                          | unresolved, but a sloppy-mode assignment in the file creates the name — every reference to it, not only that assignment |
| `UNRESOLVED`                                               | nothing declares or configures the name, and no `lib` global can stand for the reference                                |
| `ARGUMENTS`                                                | a function's implicit `arguments`                                                                                       |
| `VARIABLE`                                                 | `var`, `let`, `const`, `using`, `await using`                                                                           |
| `FUNCTION_NAME`, `CLASS_NAME`                              | a function or class declaration, or the inner name of the expression form                                               |
| `PARAMETER`, `CATCH_CLAUSE`, `IMPORT_BINDING`              | as named                                                                                                                |
| `TYPE`, `TS_ENUM_NAME`, `TS_ENUM_MEMBER`, `TS_MODULE_NAME` | the TypeScript declarations                                                                                             |

The first five are each the whole answer when set. The rest come from
declarations, and a name declared more than once sets one bit per kind:
`var f; function f() {}` is `VARIABLE | FUNCTION_NAME`, because a scope holds
one binding per name, and which declaration supplies the value at run time
depends on execution order, not declaration order. A configured global the
file declares itself — `var Array` in a script — answers with that
declaration, never `CONFIGURED_GLOBAL` or `LIB_GLOBAL`. An identifier that is not a reference
answers `0`.

`symbolOrigins(symbol)` and `referenceOrigins(reference)` answer the same
question for a symbol or reference ID already in hand.

#### Captured references

`isCapturedReference(node)` says whether an identifier refers to a binding
declared outside the function it is written in — what a closure captures, and
what `react-hooks/exhaustive-deps` collects as a callback's dependencies. It
costs the identifier lookup plus one word read: the analysis sets the bit as
it resolves each reference.

```js
const result = parse(
	"let count = 0; function f(step) { let n = step; { n; } return () => count + n; }",
);
const scopes = new Scopes(analyze(result), result);

scopes.isCapturedReference(node); // true for count and the n in the arrow
```

"Outside the function" means outside the reference's **variable scope** — the
scope `var` declarations would land in — so blocks never count, and the
other scopes that are their own variable scope do:

| Reference                                                      | Captured |
| -------------------------------------------------------------- | -------- |
| to a `let` in an enclosing block of the same function          | no       |
| to the function's own parameter, or its own `arguments`        | no       |
| from a nested function or arrow to anything of the outer one   | yes      |
| to a class's name from its methods, field initializers, blocks | yes      |
| to a named function expression's name from its body            | yes      |
| from the program's top level to a binding declared there       | no       |
| to a configured global from inside a function                  | yes      |
| to a configured global from a module's top level               | yes      |
| unresolved, including every reference out of a dynamic scope   | no       |

The last row is the one to keep in mind: a scope with a direct `eval` leaves
every reference in it unresolved, so nothing there is captured either.
`referenceIsCaptured(reference)` answers the same for a reference ID already
in hand.

Scopes, symbols, and references are all stable integer IDs, assigned when the
buffer is written and never renumbered. A `Variable` rehydrated by
`toScopeManager()` carries its ID as `variable.symbolId`, and passing the
`Scopes` view to `toScopeManager(scopes, result, { scopes })` makes
`variable.eslintUsed` read and write that view's usage marks.

### A JSON view for debugging

```js
import { toScopeTree } from "@eslint/jskit";

const tree = toScopeTree(scopes, result);

JSON.stringify(tree, null, 2); // fully self-contained; nodes are {type, start, end}
```

Scopes nest the way they nest in the program, with each scope's variables
and references inside it. Nothing in the tree points elsewhere by a bare ID:
every cross-link is rendered where it is used, so each one carries a node
that a viewer such as `jskit-inspect` can highlight in the source.

| Field                 | Holds                                                                                                                       |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `variable.references` | the variable's references, in full                                                                                          |
| `scope.through`       | the scope's unresolved references, in full                                                                                  |
| `reference.resolved`  | the variable it resolved to, in full except for that variable's own `references`, which would lead straight back; or `null` |
| `scope.variableScope` | `{ scopeId, type, block }` for the scope `var` declarations land in                                                         |
| `variable.origins`    | `symbolOrigins()`, spelled as names: `["Variable", "FunctionName"]`, `["ConfiguredGlobal"]`                                 |
| `reference.origins`   | `referenceOrigins()`, spelled the same way: `["Parameter"]`, `["Unresolved"]`, `["ImplicitGlobal"]`                         |
| `reference.captured`  | `referenceIsCaptured()`: whether it resolved to a binding declared outside its own variable scope                           |

So one reference can appear in several places — its scope's `references`,
some scope's `through`, its variable's `references` — rendered identically
each time and numbered with the same `referenceId`. `bindingOriginNames()`
is the function that spells the origins out, for any other bitmask that
needs reading.

### Options

Both entry points take the same options. Every one has a default.

| Option            | Default      | Meaning                                                                                                 |
| ----------------- | ------------ | ------------------------------------------------------------------------------------------------------- |
| `sourceType`      | `"module"`   | `"script"`, `"module"`, or `"commonjs"`.                                                                |
| `dialect`         | `"ts"`       | `"js"` or `"ts"`. See [the disagreements](#where-the-two-reference-implementations-disagree).           |
| `jsx`             | `true`       | Whether a JSX identifier counts as a reference.                                                         |
| `impliedStrict`   | `false`      | Apply strict mode without a directive.                                                                  |
| `globalReturn`    | `false`      | Wrap the program in a function scope. Implied by `"commonjs"`.                                          |
| `ignoreEval`      | `false`      | Do not let a direct `eval` make scopes dynamic.                                                         |
| `globals`         | `null`       | Names to declare in the global scope.                                                                   |
| `lib`             | `["esnext"]` | TypeScript standard libraries whose globals to declare. See [below](#the-standard-library).             |
| `libReferences`   | `"all"`      | `"types"` to let a `lib` global resolve type references only. See [below](#leaving-values-to-the-host). |
| `jsxPragma`       | `null`       | Name a JSX element compiles a call to, referenced once per file.                                        |
| `jsxFragmentName` | `null`       | Name a JSX fragment compiles a call to.                                                                 |
| `text`            | none         | The program text, for a parse buffer that cannot otherwise reach it. `analyze()` only.                  |

`text` is the fallback for a buffer parsed without `{ source: true }` and then
read outside the process that parsed it; the buffer consumers — `Scopes`,
`toScopeManager()`, `toScopeTree()` — take the same option for the same
reason. It never overrides text the buffer can already reach, a text of the
wrong length throws, and `analyzeTree()` has no use for it: tree nodes carry
their own strings. See
[`embedded-source.md`](../parse/embedded-source.md#the-text-option-the-fallback-for-a-buffer-already-shipped).

### Supplying globals

A host's built-ins are not in the source, so nothing declares them. Pass them
in and the references that were waiting for them resolve:

```js
const result = parse("console.log(x);");
const scopeManager = toScopeManager(
	analyze(result, { globals: ["console"] }),
	result,
);

scopeManager.globalScope.set.get("console").references.length; // 1
scopeManager.globalScope.through.map(reference => reference.name); // ["x"]
```

`scopeManager.addGlobals(names)` does the same thing after the fact, on the
object graph only — the buffer it was rehydrated from does not change.

A configured global is a value and a type at once: it resolves every
reference to its name. One the file declares itself is not a configured
global; the declaration wins.

### The standard library

`lib` names TypeScript's standard libraries the way `tsconfig.json`'s
`compilerOptions.lib` does — `"esnext"`, `"es2015.promise"`, `"dom"`, in any
case — and the globals they declare become symbols in the global scope. It
defaults to `["esnext"]`, which is also what `@typescript-eslint/parser` falls
back to without a project. An empty list declares no library, which is what
`eslint-scope` does; a name TypeScript does not define throws a `TypeError`.

Unlike a configured global, each `lib` global is a value, a type, or both,
and resolves only the references it can stand for. A library is hundreds of
names and a file uses a handful, so **the buffer holds only the globals some
reference resolves to**, in library order, whatever order the file uses them
in. The buffer records which `lib` it ran with, and `toScopeManager()` gives
the global scope a `set` that looks every other `lib` global up on demand:
`globalScope.set.get("Map")` returns a variable with no references even when
nothing uses `Map`, which is what a rule asking whether a built-in exists —
`no-shadow` with `builtinGlobals` — needs. A global looked up that way is
appended to `globalScope.variables` the first time, so `variables` lists the
globals the file used plus the ones asked for so far, never the whole library.
`Scopes` answers from the buffer alone, so `globalSymbol("Map")` is `null`
there unless a reference used it.

```ts
const result = parse(
	"let k: PropertyKey = 1; new Promise(f => f()); PropertyKey;",
);
const { globalScope } = toScopeManager(analyze(result), toAST(result));

globalScope.set.get("Promise").references.length; // 1: a value and a type
globalScope.set.get("PropertyKey").references.length; // 1: the annotation
globalScope.set.get("Map").references.length; // 0: looked up on demand
globalScope.through.map(reference => reference.identifier.name); // ["PropertyKey"]
```

One name comes from no library. `x as const` and `<const>x` write `const` where
a type goes, which makes it a type reference, so a file that uses either gets a
`const` global that is only a type, whatever `lib` says. It counts as a `lib`
global everywhere else: `getBindingOrigins()` answers
`BINDING_ORIGIN_LIB_GLOBAL` for it.

What a global is comes from TypeScript's own `lib.*.d.ts` files, through the
tables `scripts/scope/generate-lib.mjs` writes (`npm run build:lib`):

| Declared as                                              | Value | Type | Writable |
| -------------------------------------------------------- | :---: | :--: | :------: |
| `declare var`, `declare let`                             |  yes  |      |   yes    |
| `declare const`, `declare function`                      |  yes  |      |          |
| `interface`, `type`                                      |       | yes  |          |
| `declare class`, `declare enum`, a namespace with values |  yes  | yes  |          |
| a namespace with only types                              |       | yes  |          |

Writable is the type checker's answer: TypeScript lets a program assign a
`var` and rejects assigning a function, a class, or a `const`. A name
declared more than once — `interface Promise<T>` in `es5`, `declare var
Promise` in `es2015.promise` — has the union of what each declaration gives
it. In the buffer the three bits sit in the symbol's flags at
`VF_GLOBAL_SHIFT`, as `GLOBAL_VALUE`, `GLOBAL_TYPE`, and `GLOBAL_WRITABLE`,
with `VF_LIB_GLOBAL` set beside them. On the object graph they are
`Variable#globalCharacteristics`, and a `lib` global's `writeable` says
whether a program may assign it, which is the field `no-global-assign` reads.

A name the file declares in the global scope wins over the library's, as it
does over a configured global's, and a name in both `lib` and `globals` is a
configured global. `resolveLib(names)` returns every global a list declares,
in library order, without analyzing anything.

### Leaving values to the host

A host with its own idea of which built-ins exist — ESLint, whose
`languageOptions.globals` can switch `Promise` off — should have the last word
on value names, and the library on type names, which no host configures.
`libReferences: "types"` splits the work that way: a `lib` global resolves
only type references, and every value reference to a library name stays in
the global scope's `through` list for the host to resolve, as
`scopeManager.addGlobals()` does for the globals ESLint turns on. The buffer
records the mode (`OPT_LIB_TYPES_ONLY`), and the global scope's `set` then
looks up only the globals that are types and nothing else: `set.get("Map")` is
the host's to answer, `set.get("PropertyKey")` the library's.

```ts
const result = parse("let p: Promise<1> = new Promise(f => f(1));");
const { globalScope } = toScopeManager(
	analyze(result, { libReferences: "types" }),
	toAST(result),
);

globalScope.set.get("Promise").references.length; // 1: the annotation
globalScope.through.map(reference => reference.identifier.name); // ["Promise"]
```

A configured global still resolves both kinds, so `globals: ["Promise"]` with
`libReferences: "types"` leaves nothing in `through`.

The ESLint parser object declares `["esnext"]` for a TypeScript file and
nothing for a JavaScript one, where ESLint supplies the built-ins itself;
`parserOptions.lib` overrides both. It always analyzes with
`libReferences: "types"`, so a TypeScript file's value names mean what
ESLint's configuration says — `Promise: "off"` included — and its type names
what the library says.

## The scope graph

What `toScopeManager()` returns, shaped exactly the way `eslint-scope` shapes
it.

### `ScopeManager`

| Member                              | Description                                                   |
| ----------------------------------- | ------------------------------------------------------------- |
| `scopes`                            | Every scope, in the order they were created.                  |
| `globalScope`                       | The outermost scope.                                          |
| `ast`                               | How the analysis read the program.                            |
| `reader`                            | The `AstReader` over a parse result; `null` over a `Program`. |
| `acquire(node, inner?)`             | The scope a node opened.                                      |
| `acquireAll(node)`                  | Every scope a node opened.                                    |
| `release(node, inner?)`             | The scope enclosing the one a node opened.                    |
| `getDeclaredVariables(node)`        | The variables a node declares.                                |
| `addGlobals(names)`                 | Declare globals and resolve what waited for them.             |
| `nodeType(node)`, `nodeRange(node)` | Read a node without caring which representation it is.        |

### `Scope`

`type` is one of `global`, `module`, `function`, `function-expression-name`,
`block`, `switch`, `catch`, `with`, `for`, `class`, `class-field-initializer`,
`class-static-block`, and — in TypeScript — `type`, `functionType`,
`conditionalType`, `mappedType`, `tsEnum`, and `tsModule`. These are the names
the two reference implementations use, inconsistent casing included, because
rules match on them.

Alongside the tree (`upper`, `childScopes`, `variableScope`, `block`) a scope
carries `variables`, `set` (the same variables by name), `references` (every
identifier written directly in it), and `through` (the ones it could not
resolve). `isStrict` says whether strict mode applies. The global scope also
has `implicit`, which holds the names that assignment created without any
declaration.

### `Variable`

`name`, `scope`, `identifiers` (the nodes that declare it), `defs` (how), and
`references` (every occurrence that resolved to it). `readCount` and
`writeCount` summarize that list, so a rule that only needs to know whether a
binding is ever read, or ever reassigned, does not scan it; a read-write
counts in both. `writeCount` counts assignments only: an initializer — a
declarator's `= value`, or the binding a `for-in`/`for-of` head declares —
sets `initialized` instead, so `let a = 1;` has a `writeCount` of 0 and
`let a; a = 1;` one of 1. `isTypeVariable` and
`isValueVariable` report whether the name can be used where a type or a value
is expected, which is how `interface A {}` fails to satisfy `A;`. A global the
analysis declared without code carries `globalCharacteristics`, and a `lib`
global `writeable`; see [the standard library](#the-standard-library).

### `Reference`

`identifier` (the node), `name`, `from` (the scope), and `resolved` (the
variable, or `null`). `isRead()`, `isWrite()`, `isReadOnly()`, `isWriteOnly()`,
and `isReadWrite()` classify it; `writeExpr`, `init`, and `partial` describe a
write. `isTypeReference` and `isValueReference` say what kind of name it is, and
`isTypeQualifiedNameReference` is `true` for the `A` of a qualified type name
`A.B`, which resolves only to an import, an enum, a namespace, or a variable with
no declaration, such as a `lib` global or a function's `arguments`. It is `false`
in `typeof A.B`, where `A` names a value.

### `Definition`

`type` is one of `Variable`, `Parameter`, `FunctionName`, `ClassName`,
`CatchClause`, `ImportBinding`, `ImplicitGlobalVariable`, and — in TypeScript —
`Type`, `TSEnumName`, `TSEnumMemberName`, and `TSModuleName`. `name`, `node`,
and `parent` are nodes; `index` and `kind` place a `Variable` definition within
its declaration; `rest` marks a rest parameter.

## Where the two reference implementations disagree

`eslint-scope` wins. There are three places it comes up:

- **A JSX factory reference.** `@typescript-eslint/scope-manager` references
  `React` once per file, by default, on the theory that JSX compiles to a call.
  `eslint-scope` does not, so neither does this by default. Set `jsxPragma` and
  `jsxFragmentName` to get the other behavior.
- **The standard library.** The TypeScript analyzer seeds the global scope with
  every name in whichever `lib` is configured, plus `const` so that `x as const`
  resolves; `eslint-scope` seeds nothing. The `lib` option here does what the
  TypeScript analyzer's does, `const` included, and defaults to `["esnext"]`,
  which makes this the one disagreement whose default is not
  `eslint-scope`'s; pass `lib: []` for that. It also differs from the TypeScript analyzer's in what the globals are
  and how references reach them;
  [`docs/deviations.md`](../../../../docs/deviations.md#the-typescript-standard-library)
  has the list.
- **`export { a }`.** Under `dialect: "ts"` this names both a value and a type,
  which is what TypeScript needs. Under `"js"` it is an ordinary read, which is
  what `eslint-scope` reports.

Beyond those three, the output is identical to whichever implementation covers
the syntax — see below.

## Verified against the reference analyzers

`npm test` is the fast check. What actually proves correctness is the
differential corpus: every `.js`/`.jsx` and `.ts`/`.tsx` file in `node_modules`
is analyzed by **both entry points** and compared in full against the reference
— every scope, its type, strictness and extent; every variable, its definitions
and its resolved references; every reference, its mode and what it resolved to;
and every unresolved reference passing through.

The tree path is compared especially directly: `analyzeTree()` is handed the
very same tree object the reference analyzer was given, so any difference is a
difference between the analyzers and nothing else.

```bash
npm run test:conformance
```

```
binary files=… ok=… mismatch=0 threw=0   # vs eslint-scope
tree   files=… ok=… mismatch=0 threw=0
binary files=… ok=… mismatch=0 threw=0   # vs @typescript-eslint/scope-manager
tree   files=… ok=… mismatch=0 threw=0
```

Both entry points are compared _through the buffer_: the corpus serializes,
rehydrates with `toScopeManager()`, and diffs the result against the
reference, so a field the format dropped or reordered cannot pass.

`node_modules` contains no `.jsx` or `.tsx` files, so JSX is covered by
`tests/scope/fixtures/jsx.json` and `tsx.json` instead, which are checked
against both reference analyzers the same way. Pointing a conformance script at
a React codebase closes that gap:

```bash
node scripts/scope/conformance-js.mjs ../some-react-app/src 500
node scripts/scope/conformance-ts.mjs ../some-react-app/src 500
```

## Bundle size

Importing one entry point does not ship the other, and neither ships the rest
of the toolkit. Minified, bundled with `esbuild`:

| Imports       | Size     |
| ------------- | -------- |
| `analyze`     | 51.2 KiB |
| `analyzeTree` | 52.3 KiB |
| both          | 57.0 KiB |

A tree-only bundle contains neither the binary reader nor the parser; a
binary-only bundle contains neither the tree adapter nor the slot-name table it
needs; neither contains the control flow analysis.
`tests/scope/tree-shaking.test.ts` bundles each entry point and checks exactly
that, so the property cannot quietly break.

## Where the analysis is specified

[`architecture.md`](./architecture.md) documents the walk, resolution, and the
rule for reconciling the two analyzers this one reproduces.
