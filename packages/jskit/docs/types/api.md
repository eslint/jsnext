# Type analysis

What a program states about its types, readable at any node.

See the [README](../../README.md) for the short version.

`inferTypes()` reads the parser's binary parse buffer and the scope
analyzer's binary scope buffer and returns one `ArrayBuffer` in the binary
type format. It is not a type checker: it reports nothing, rejects nothing,
and records only what the file states outright — annotations, literals,
initializers, signatures, declarations — combined by simple syntax-directed
rules, read against the standard library's types, which come from a buffer
built ahead of time. Where a real answer would need checking or inference across files, it
records nothing, and every query answers `false` or "unknown" rather than
guessing. A read of a name is narrowed only inside the code a plain test of
that name guards: `x !== null`, `typeof x === "string"`, `if (x)`.

The result is built for the question type-aware lint rules ask most:
classification — "what kind of value is this, in one word?" A type is first
a flags word aligned with `ts.TypeFlags`, and a name carries its **origin** —
declared locally, known from the TypeScript standard library, imported from a
package, or imported from a file — the same three-way provenance
`typescript-eslint`'s `TypeOrValueSpecifier` matches types by.

## Options

`inferTypes(parsed, scope, options)` takes five:

- **`text`** — the program text, for a parse buffer that cannot otherwise
  reach it.
- **`lib`** — whether to read the standard library's types, which is what
  types `map.get(key)` and `Math.max(a, b)`. `true` by default; `false`
  reads the program alone.
- **`declaration`** — whether the program is a declaration file, a
  `.d.ts`. Every namespace of one is ambient whether or not it says
  `declare`, and an ambient namespace exports what it declares: `A` of
  `export namespace N { interface A {} }` is `N.A` there, and a name
  of the block's own in any other file. A file is a declaration file by
  its name, which the text does not say, so the caller does. `false` by
  default. The buffer records the answer (`TYPES_F_DECLARATION` in
  the header's flags word), so `new Types(types, parsed)` reads the
  file as `inferTypes()` did, for the questions below that turn on
  it, and nothing has to be said twice. `Types` takes a `declaration`
  option of its own all the same, which comes first where it is given.
- **`imports`** — the type buffers of the files the program imports, keyed
  by module specifier exactly as the program writes it. A name imported
  from one of them is typed by what that file exports under it:

    ```js
    const util = inferTypes(utilParsed, analyze(utilParsed));
    const types = inferTypes(parsed, analyze(parsed), {
    	imports: { "./util.js": util },
    });
    ```

    Resolving a specifier to a file, and inferring that file first, are the
    caller's job. A specifier with no buffer leaves its names as names.
    A value may be `null`: a file the specifier does resolve to, whose
    buffer is not to hand. Its names stay names as well, and no pattern
    of an ambient module, `declare module "*.css"`, stands in for it.

    The same option says what a file exports from another file. Given the
    buffer of `./shapes.js`, a file that writes
    `export * from "./shapes.js"` lists those names among its own exports,
    so a third file that imports them from it finds them. It also copies
    in each class and interface the file names from those buffers, so a
    type that reaches a reader through two files or more is still
    followed. Infer files in dependency order and each buffer carries
    what the next one needs.

- **`sameFiles`** — which specifiers of two files mean one file.
  `inferProgramTypes()` also hands a file the buffer of each file it
  reaches only through what another exports again, under a specifier
  no file can write, so a symbol is followed back to the file that
  made it. Each
  file names another by a specifier of its own, so nothing in the buffers
  says that `"./keys.js"` here and `"../keys.js"` in an imported file
  are the same file. Keyed by a specifier of `imports`, each value maps a
  specifier that file writes to the specifier of `imports` that means the
  same file:

    ```js
    inferTypes(parsed, scope, {
    	imports: { "./keys.js": keys, "./between.js": between },
    	sameFiles: { "./between.js": { "../keys.js": "./keys.js" } },
    });
    ```

    It is what makes a symbol one symbol however it is reached. With it,
    `theirs` imported from a file that writes
    `export { key as theirs } from "../keys.js"` is the `key` of an
    interface imported from `./keys.js`, and `i[theirs]` reads the member
    `[key]`. Without it the two are read as two symbols and the member is
    not found — never the wrong one. `inferProgramTypes()` fills it in.

- **`globals`** — the type buffers of the files whose globals the program
  can name: a project's ambient declarations, a package's
  `declare const $`. A name that no scope of the program declares, and
  that the standard library does not declare either, is typed by what the
  buffer that declares it says:

    ```js
    const ambient = inferTypes(ambientParsed, analyze(ambientParsed));
    const types = inferTypes(parsed, analyze(parsed), {
    	globals: [ambient],
    });
    ```

    A **script** declares globals this way — a file with no `import`
    and no `export` at its top level, which is most `.d.ts` files that
    are not a module's own. Every type buffer says which kind of file it
    was written for (`TYPES_F_MODULE` in the header's flags word), so a
    module's buffer in the list is passed over and a host can hand over
    every buffer it has without sorting them. Which files are in reach —
    a `tsconfig.json`'s `include`, its `types`, a
    `/// <reference>` — is the caller's to decide.

    Declarations of one global merge across files, and two of those
    merges are read. A name one buffer makes a value and another a type —
    `interface Store` here, `declare const Store: …` there — is each of
    them. And a class or an interface that **several** buffers declare has
    the members of every declaration, provided each of the declarations
    writes the same type parameters, which is what the checker asks of
    them — `Box<T>` in two files is one `Box`, and a member of either
    is read for the type arguments the name is written with:

    ```ts
    // a.d.ts
    interface Settings {
    	theme: string;
    }
    // b.d.ts
    interface Settings {
    	locale: string;
    }
    // with both buffers in `globals`, a `Settings` has `theme` and `locale`
    ```

    The members under a symbol and the index signatures each buffer
    declares are the type's too, `[Symbol.iterator]` from one and
    `[key: symbol]` from another, where no two declare one under the
    same symbol or for the same key.

    A **function** several buffers declare is one function with the
    signatures of each, and so is a method two declarations of an
    interface have. A call tries a later buffer's signatures before an
    earlier one's, as the checker does, so the buffers are to be given
    in the order the program has their files in:

    ```ts
    // a.d.ts
    declare function parse(text: string): Tree;
    // b.d.ts
    declare function parse(bytes: Uint8Array): Tree;
    // with both buffers in `globals`, `parse("x")` is a `Tree`
    ```

    The checker tries a signature with a parameter written as a literal
    — `on(event: "close")` — before every other, and only the
    declaration's own text says which those are, so each buffer says
    it of its own signatures and the function is typed with them in
    that order. A function the file itself declares in
    `declare global` under the name adds its signatures after the
    buffers'. Not typed is a method
    a class declares in one buffer and an interface in another, a
    property two of the declarations write, or a member two of them
    inherit with different types. Every other merge is typed by none of
    its parts: a function beside a constant, a namespace, an enum, and
    declarations whose type parameters differ in count or in name.

    A buffer may **add to an interface of the standard library**,
    `interface Array<T> { last(): T | undefined }`, and a member it adds
    is read wherever a member of that interface is: `[1].last()` is
    `number | undefined`, and `"x".shout()` is whatever a script's
    `interface String` says. The declaration has to write the library's
    own type parameters, as the checker requires. A method the library's
    declaration has as well — an overload added to `concat` — has the
    library's signatures and the buffer's, the buffer's tried first, on
    the terms a function several buffers declare has its own. A member that is added
    and marked `@deprecated` is reported as any other is.

    `Types` reads a library type from the library's buffer, so it lists
    what is added only where it is told of the same buffers:
    `new Types(types, parsed, { globals })`. `getPropertyNames()` then
    lists each member a script adds after the library's own and before
    those of the interface's bases, as the checker does, and answers
    `null` where what is added is more than names — an index signature,
    a base, other type parameters — and for a primitive whose boxing
    interface a script adds to. A member that is added has a name only:
    its type is read where the program reads the member. A module
    that adds to the library in its own `declare global` reads a member
    it adds; a script that does, at its top level, does not.

    What a script adds at its own top level is listed with no buffer
    given: `interface Date { stamp: number }` makes
    `getPropertyNames()` answer the library's names for a `Date`,
    then `stamp`, then the members under a symbol, and
    `interface Number { extra(): void }` does the same for a
    `number`. The terms are those above — names only, and `null`
    for an index signature, a call signature, a base, other type
    parameters, a class, or a second declaration of the name anywhere
    else in the file — and `null` too where both the script and a
    buffer in `globals` add to one type, since which comes first is
    the order of the program's files.

    A **module** declares globals too, in `declare global { }`, and its
    buffer says what they are apart from what it exports. Pass it in
    `globals` as a script's is passed, and those names — and only those,
    never the module's own top-level names — are read from it, merging
    with what the other buffers declare by the same rules. The
    `declare global` blocks of one module are the blocks of one
    namespace: an interface two of them declare is one interface, a
    class beside it one type with it, and a namespace one namespace.
    A function two of them declare is one function to the module that
    writes them, with the signatures of each block in the order
    written. Any other name two of them declare is not typed. So are the
    declarations of one ambient module, `declare module "pkg"` written
    twice in one script: an `A` both declare is read through an import
    of `"pkg"` with the members of each.

    The module reads those names itself, too, with no buffer given: a
    use of `config` beside its own `declare global { const config }` is
    typed as any other file given the module's buffer types it. Three
    things bound that. A name the standard library declares, or a buffer
    in `globals`, is theirs to describe, and the module's own part of it
    is read one way only: a member the module's block adds to an
    interface of theirs — `interface Settings { mine: 1 }` beside a
    script's `Settings`, or `interface Array<T> { last(): T }` — is
    read through a reference to that interface, for its type arguments,
    where no other declaration has a member of the name and the block
    writes the same type parameters. A member the script's declaration
    only inherits is read as the block writes it, since what a type
    declares comes before what a base of it has. A name the block
    writes as a method and then a property adds its methods to a
    method of the script's, `{ (): 1; (string): 2; }` for
    `n(a: string): 2; n: number` beside a script's `n(): 1`, and one
    it writes as a property first adds none. Nothing the block writes
    is read where a script declares the name as a class and an
    interface both. `Types` lists what the block adds
    to a class or an interface of a buffer's where it is given the same
    buffers, `new Types(types, parsed, { globals })`: the members the
    scripts declare and then the block's, `theirs` before `mine`, as
    the checker merges them. It answers `null` for the list where it
    is not given them, where another module's block adds to the name
    too — which module comes first is the order of the program's files
    — and where the block's part may say again what another says: a
    member the others have, under a name or a symbol, an index
    signature for a key the others index by, one by a symbol or a
    pattern, type parameters written under other names than the
    scripts write, or a declaration of the name elsewhere in the file.
    A method both sides write is not said again: it is one method,
    listed where the scripts write it, and `getPropertyTypeId()`
    answers it as the overloads of both, the scripts' signatures
    first — `{ (number): number; (string): string; }` for
    `m(a: string): string` in the block beside a script's
    `m(a: number): number`. It is `TYPE_NONE` where the overloads are
    not all known: an optional method, a method before a property, a
    parameter typed as a literal, a name with type parameters, and a
    global two scripts declare, whose copy holds what the first of
    them writes. A property both sides write, neither optional, is
    not said again either: it is listed where the scripts write it,
    and is the scripts', the first declaration, which is the one the
    checker reads — `string` for `p: number` in the block beside a
    script's `p: string`.
    What the block's interface extends is listed after what the
    scripts' does, and `getPropertyTypeId()` reads a member of it:
    `interface Settings<T> { mine: T }` beside a script's
    `Settings<T>` is listed. A script's own class or interface under a name a buffer
    in `globals` declares is `null` for the same reason of order. A
    primitive does not read what the block adds to its boxing interface.
    A value is read as it is declared, with no narrowing.
    And a name inside a namespace, or a class after `extends`, written
    before the block is read as one before any later declaration of the
    file is: not at all.

    A global keeps its name in the buffer that names it: `origin` is
    `"global"`, as it is for a name nothing declares. A class or an
    interface the file names is copied into the file's own buffer, so
    `Types` answers for it with that buffer alone:
    `getPropertyNames()` of a value typed by a global interface lists
    its members, without the script's buffer in hand. A file that
    imports from one that uses globals should be given the same list.

    A script declares **modules** too, and those are read from the same
    buffers: a package with no types of its own that a project describes
    in a `.d.ts`.

    ```ts
    // shims.d.ts, a script
    declare module "legacy" {
    	export function open(path: string): Handle;
    	interface Handle {
    		close(): void;
    	}
    }

    // with that buffer in `globals`
    import { open } from "legacy";
    open("x"); // Handle
    ```

    A specifier that is no path is looked up among those declarations
    first, and in `imports` only when none of the buffers declares it,
    which is the order the checker looks in. The body exports what a
    module's would, and every declaration besides where it has no
    `export { }`, `export * from`, `export =`, or `export default` of an
    expression. A script that declares one module twice declares it once,
    from both bodies; a name both bodies declare is not typed.

    What else such declarations say is read too:
    - **`export = name`** is what `import x = require("legacy")` binds:
      the value, the type, and the namespace of that name, whichever it
      has. The same holds for a file that ends in `export =`, given in
      `imports`. A module with no `export =` is bound whole, as
      `import * as x` binds it. A type read this way is named
      `export=`, as a default export's is named `default`.
      A **default import** of such a module, `import x from "legacy"`,
      binds the same thing — which is what a program that compiles
      means by it, under `esModuleInterop` or without — unless what is
      assigned has a member named `default`, or is a value typed by a
      name, whose members are not looked through: then the binding is
      not read. `import * as x` binds it too where what is assigned is
      a namespace or an object; a function or a class imported whole is
      a type the checker makes up under `esModuleInterop`, and is not
      read. `getImportSource()` names such a binding `export=`.
    - **A pattern**, `declare module "*.css"`, stands for every specifier
      it fits that is no key of `imports` and no module declared by
      name. Of several that fit, the one with the longest text before
      the `*` is the module; two that tie leave it unknown.
    - **A module several buffers declare** is read name by name: a name
      one of them alone exports is typed by that one. A name two of them
      export, and the module as a whole — `import * as ns` — are not.
    - **`declare module "name"` inside a module** adds to that module's
      exports, and a buffer in `globals` that does is read the same way:
      beside the module's own buffer, name by name. An **interface**
      the module exports and such a body declares too has the members
      of both: `interface Request { user: string }` in a
      `declare module "pkg"` gives `pkg`'s own `Request` a `user`,
      read for the type arguments the name is written with, and a
      method both declare has the signatures of both, on the terms a
      function several buffers declare has its own. The declarations
      have to write the same type parameters. `Types` does not list
      the members of such an interface: `getPropertyNames()` is
      `null` for it.

    Not read: a named import of a module with `export =`, and a type
    named through an `import *` of one; an `export =` of anything but
    a name; an interface two scripts' declarations of one module both
    declare; a module added to under a relative
    specifier; and what a module adds to another in the file doing the
    adding.

## Several files

`inferTypes()` reads one file. A name it imports is typed only when the
buffer of the file it comes from is in `imports`, so a program of several
files is inferred in an order: each file after the files it imports.
`inferProgramTypes(entries, host)` is that loop.

```js
import { parse, analyze, inferProgramTypes, Types } from "@eslint/jskit";

const files = inferProgramTypes(["/src/main.ts"], {
	// Which file a specifier means. `null` leaves the module alone.
	resolve(specifier, importer) {
		return specifier.startsWith(".")
			? resolveRelative(specifier, importer)
			: null;
	},

	// A file's buffers. `null` for a file that cannot be read.
	read(id) {
		const parsed = parse(readFileSync(id, "utf8"));

		return { parsed, scope: analyze(parsed) };
	},
});

const main = files.get("/src/main.ts");
const queries = new Types(main.types, main.parsed);
```

It reads no file system and parses nothing. Everything it knows about the
outside it asks the host, which is what keeps module resolution, parse
options, and where a file lives out of the toolkit:

- **`resolve(specifier, importer)`** — the file a specifier means, as any
  value the host identifies files by, or `null`. Returning `null` is how
  a host bounds the work: for a package, past a depth, outside a
  directory. The importing file is still inferred, and the name stays a
  name.
- **`read(id)`** — `{ parsed, scope }` for a file, `text` for a parse
  buffer that cannot reach its source, and `declaration` for a
  declaration file, or `null`. The host parses, since
  `jsx`, `dialect`, and `sourceType` are read off a file's name and only
  the host knows it.
- **`globals`** — the files whose globals every file can name, for
  `inferTypes()`'s option of the same name. Each is inferred before any
  other file, with the globals of every other, one listed after it
  too. Several take two rounds for that: the first, with those before
  each, says what each declares, and the second infers each with what
  the first made of the rest. Only a file that could name what a later
  one declares is inferred again: one whose text, or the text of a
  file it read, holds a global's name as a word or a module's name
  that a file listed after it declares. A word of a comment is not
  one: a file that only mentions a later file's global in a comment
  is inferred once. The name an interface is
  declared with does not count, so two files that add to one
  interface are each inferred once. `read()` is called once for
  each file all the same, and `resolve()` once for each specifier of
  each: what the host answers is kept until every file of `globals`
  is inferred. Where no file of `globals` writes a module
  specifier, which of them names which is settled before any is
  inferred, and only a file that
  both names a later one and is named by another is inferred twice.
  What is written is what inferring each twice would write. So it is
  where one file of `globals` imports another, in whatever order the
  two are listed: the imported one is inferred first,
  as long as the imported one names nothing a file inferred after
  it declares. Those that import each other in a ring, two or more,
  are inferred once each too, in one turn, the one listed first after
  the rest, as long as none names what a file inferred after them
  declares, no other file of `globals` listed before them imports
  any of them, and one turn is known to
  write what two rounds would, however many of the ring each imports
  and whether or not two rings share a file, which makes them one: none of them but the one listed first
  reads a global it declares itself, and a file names a global
  another of them declares only where that one was inferred before it,
  and before any file that names such a global. So of three in a ring,
  the second inferred may read what the first declares, and the one
  listed first what the first declares too, but not what the second
  does. The buffers
  every file is
  given stay in the order listed, which is the order declarations of
  one name merge in.
  A specifier that names an ambient module one of them declares is
  never handed to `resolve()`, and is in no file's `imports`: it means
  the declaration, whatever file there may be.
- **`lib`** — `inferTypes()`'s option, for every file.
- **`cache`** — a `Map` of the files inferred so far. A file found there
  is not read again and every file inferred is added, so a map kept
  between calls makes each file's work happen once per process. It holds
  for one `lib` and one list of `globals`.

The result is a `Map` from each file to `{ parsed, scope, types,
imports }`, entries and everything they reach, each after the files it
imports. `imports` maps each specifier the file needs to the file the
host resolved it to, which is the lookup `resolveTypeExport()` follows a
name by.

What to know before reaching for it:

- **It follows an import only when a name needs it.** The walk takes its
  buffers up front and cannot ask for one halfway, so the loop decides
  beforehand: every `export … from` is followed, and an `import` is
  followed when the file uses a name it binds, as a value or as a type.
  `import "./setup"` and an import nothing uses are neither resolved nor
  read, and the binding of an unused import has no type. A file with
  fifty imports and one use reads one file.
- **A file that is needed is read whole.** One name used from a package's
  declaration file still reads that file and everything it needs in
  turn. Start with relative imports only, and add packages where a rule
  needs them.
- **Two files that import each other are each inferred with the
  other's buffer.** One has to go first, without it, so once the last
  file of a ring is made, each one that went short is inferred again
  with what the first pass made of the rest, and so is each file of the
  ring after one whose buffer that changed. Which file is the entry no
  longer decides which names stay names, and a `cache` holds the same
  buffers whatever was asked for first. A file of a ring may be inferred
  twice; a file outside one is inferred once. The second pass is the
  last: a name that reaches its type only through a third file of the
  ring, itself short in the first pass, can stay a name. A file that
  imports itself is a ring of one.
- **A function several scripts declare in one module**, each in a
  `declare module "name"` of its own, is read through an import as
  one function with the signatures of each, in the scripts' order. So
  is one that two blocks of one script both declare, in the blocks'
  order, unless a block lists what it exports, `export { f }`. A
  variable or a class two declare is not joined, and neither is a
  deprecated function, or one a block also declares a namespace or a
  type under. A signature with a parameter typed as a literal is
  tried first, as the checker tries it, whichever script writes it.
- **A package that declares itself with `declare module "name"`** has no
  file a specifier resolves to, and is not read. `@types/node` is the
  common case.

`moduleSpecifiersOf(parsed)` lists the specifiers of a file's `import`
declarations, its `import x = require()`, and its `export … from` —
those inside a `declare module "name" { }` body included — each once
and with escapes resolved: the keys `imports` is read by, for a host
that would write the loop itself. The loop hands a file `null` for a
specifier that resolves to a file still being inferred, so that no
pattern is taken for it. `neededModuleSpecifiersOf(parsed, scope)` lists those of
them the walk would read a name from, which is what the loop follows.

## Usage

```js
import { parse, analyze, inferTypes, Types, toTypeTree } from "@eslint/jskit";

const code = `
	import { SafePromise } from "@tanstack/query-core";
	let delay: number | null = null;
	async function fetchName(id: number): Promise<string> { /* ... */ }
	const name = await fetchName(1);
`;

const parsed = parse(code);
const scope = analyze(parsed);
const types = inferTypes(parsed, scope);

// Point queries, keyed by a node index or any ESTree node (a `NodeRef`).
const queries = new Types(types, parsed);

queries.isTypeOf(
	{ type: "Identifier", start: code.indexOf("name =") },
	"string",
); // true
queries.mayBeNullish({ type: "Identifier", start: code.lastIndexOf("delay") }); // true
queries.isAwaitable({
	type: "CallExpression",
	start: code.indexOf("fetchName(1"),
}); // true
queries.getTypeOrigin({
	type: "Identifier",
	start: code.indexOf("SafePromise;"),
});
// { kind: "package", specifier: "@tanstack/query-core" }

// A JSON view for debugging and golden files.
console.log(JSON.stringify(toTypeTree(types, parsed, scope), null, 2));
```

The scope buffer must come from `analyze()` over the same parse result. A
buffer from `analyzeTree()` names nodes another way and is refused — the same
requirement `createGraph()` has, for the same reason: the type buffer stores
byte offsets into the parse buffer.

The analysis reads the source text throughout — names, literal values, and
member keys are slices of it — so a parse buffer that cannot reach its text
(one parsed without `{ source: true }` and read outside the process that
parsed it) needs `inferTypes(parsed, scope, { text })`. See
[embedded-source.md](../parse/embedded-source.md).

## API

- **`inferTypes(parsed, scope, options?)`** — produces the type buffer.
  `options.text` supplies the source for a transferred buffer. Throws a
  `TypeError` for a buffer that is not what its parameter claims, a scope
  buffer from `analyzeTree()`, or unreachable source text.

- **`Types`** — the classification queries. The constructor takes the type
  buffer and the parse buffer it was built from. Node-keyed methods accept a
  node index or a `NodeRef` — `{ type, start, end? }`, which every ESTree
  node structurally satisfies, so an ESLint rule can pass its nodes straight
  in. Every predicate is conservative: a node the analysis recorded nothing
  for answers `false`, and `getTypeId()` returning `TYPE_NONE` is how a
  caller tells "no" from "no idea".
    - `getTypeId(node)`, `getSymbolTypeId(symbol)`, `getDeclaredTypeId(symbol)`
    - `getResolvedTypeId(node)` / `resolveTypeId(typeId)` — a value typed
      `Foo` records a _reference_ to `Foo`, not the interface; this follows
      a reference to the record its local declaration wrote, and an alias to
      its target. A name declared in another file or the standard library
      stays a reference, and written type arguments are not applied to the
      record this returns: it is the declaration's own, with its type
      parameters in it. The type recorded for a member _read_ through such
      a reference, `box.value`, does have them applied.
    - `getConstrainedTypeId(node)` / `constrainedTypeIdById(typeId)` — a
      value typed `T` records the type parameter; this follows the
      parameter to its constraint, so `T extends string` answers with
      `string`, and through a constraint that is a parameter itself. A
      parameter with no constraint, and any type that is no type
      parameter, comes back as it is — which makes it
      `getConstrainedTypeAtLocation()` for a rule ported from
      `typescript-eslint`. The predicates below ask the constraint of
      their own accord: what holds for every value the constraint admits
      holds for a `T`, so `isTypeOf()` answers `"string"` for a
      `T extends string`, and a parameter with no constraint answers
      `false` to all of them. The expression `this` in a class's own
      methods and field initializers is such a parameter — the `this`
      type, constrained to the class's instance type, and rendered
      `this` — so it answers as the object it is, and a method that
      returns it returns the type of whatever it is called on.
    - `isNullish(node)` / `mayBeNullish(node)` — definitely nullish versus
      cannot-rule-it-out (`any` and `unknown` count as "may").
    - `isNonNullish(node)` — definitely neither `null` nor `undefined`:
      every constituent of the type is read to its end and none is
      nullish. It is not `!mayBeNullish(node)`, which is as true of a
      type the analysis could not read — `ReturnType<typeof f>`, a name
      another file declares, a conditional type — as of a `string`; a
      rule that reports a needless `?.` or `??` asks this one. `any`,
      `unknown`, `never`, and a type parameter with no constraint claim
      nothing. What `import * as ns` binds is not nullish, where the
      file's buffer is among the `imports` `Types` was given and shows
      a module that does not assign its exports with `export =`.
    - `isDeprecated(node)` — whether an identifier names something every
      declaration of which carries a `@deprecated` JSDoc tag. The node is
      the identifier itself: a reference to a variable, a function, a
      class, or a type, or the name a member is read by — in
      `object.old()`, the `old`. It answers for names this file declares,
      names it imports from a file whose buffer was given, and the
      standard library's. It answers for a declaration's uses and not for
      the declaration, and it says nothing of the reason the tag gives.
      The name a call or a `new` is made through is deprecated too where
      the one signature it goes through is marked — a function only some
      overloads of which are deprecated, called through one that is, and
      a class whose constructor is — wherever `getResolvedSignature()`
      names a signature this file declares.
    - `isTypeOf(node, name)` — whether `typeof` definitely produces `name`;
      unions must agree on every constituent, and an intersection answers by
      the constituent that pins the runtime value — a primitive first
      (`string & Brand` is a string), then a callable one, then a plain
      object, and nothing at all when a constituent commits to nothing.
      An array or a tuple is an `"object"`, and so is a class or an
      interface of the standard library with nothing to call in it or in
      what it extends — `Map`, `Date`, `Int32Array`, `Promise` — while
      one with a call or a construct signature, `DateConstructor`, is a
      `"function"`. An interface that extends one answers as it does,
      and one that extends anything else — an alias of `Plain & Fn` — as
      that type does. An interface another file declares, whose copy
      here left a base out, commits to neither: the base may be what
      makes it a function.
      Nine names commit to neither: `Function`, `CallableFunction`, and
      `NewableFunction`, which are called with no signature written, and
      `Object`, `String`, `Number`, `Boolean`, `Symbol`, and `BigInt`,
      which a primitive is a value of. A name of the library's that the
      file or a file of `globals` declares more of commits to neither as
      well, and so does an alias of the library's, `Record` or `Partial`.
      What `import * as ns` binds is an `"object"`, on the terms
      `isNonNullish()` reads it by.
    - `isAwaitable(node)` — a `Promise` or `PromiseLike` from the standard
      library, or a type carrying a `then` member.
    - `isArray(node)`, `isTuple(node)`, `isEnumLike(node)`
    - `getTypeFlags(node)` — the `TYF_*` word of the recorded type, which
      for a named type is the reference's own: `TYF_OBJECT`, whatever it
      names. `getResolvedTypeFlags(node)` follows a reference to a local
      declaration first, so an enum-typed binding answers with the enum's
      flags and one typed by an alias of `string | null` with the union's;
      a reference it cannot follow answers `0`. `getTypeName(node)` and
      `getTypeOrigin(node)` — the written name and where it was declared;
      `getPropertyTypeId(node, name)` — the type a member is declared
      with, read through `extends` bases. Where that mentions a type
      parameter of the class or interface, the answer has the type
      argument written for it in its place: `value` on a `Box<string>`
      is `string`, and `list: T[]` is `string[]`, through a base
      whose own arguments mention the parameter too. A parameter given
      no argument answers with its default, or with nothing. A method
      with overloads has the argument written into each signature,
      `{ (a: string): 1; (a: number): 2 }` for the `m` of an
      `S<string>` declared `m(a: A): 1; m(a: number): 2`, and
      `{ (a: "a"): 1; (a: number): 2 }` for that of an `S<"a">`:
      the signatures keep the order they are declared in whatever
      the argument makes of a parameter. A signature with type
      parameters of its own keeps them,
      `{ <U>(a: string, u: U): U; (a: string): 1 }`, and one of
      them that extends or defaults to a parameter that is replaced
      has the argument written there too,
      `<U extends string>(u: U, a: string) => U` for the `con` of an
      `S<string>` declared `con<U extends A>(u: U, a: A): U`. A
      parameter under `keyof` or in an indexed access is replaced
      where the argument is a type literal written in place:
      `keyof A` is `"x"` for a `K<{ x: 1 }>`, each key in the order
      it is written and `string | number` for a string index
      signature, `A["x"]` and `A[keyof A]` are `1`, and `A[U]`, for
      a method's own `U extends keyof A`, is `{ x: 1 }[U]` with `U`
      extending `"x"`. The keys of a name, an interface, or a
      primitive, a key that is no plain name, and an access by more
      than one key or of an optional member are left as declared. A
      type the queries do not write out with the argument — such a
      signature, an intersection, a conditional type — is answered
      as declared.
      A primitive has the members of the
      interface the standard library boxes it as: `toUpperCase` on a
      `string`, a string literal, or a template literal type answers
      `() => string`, and `number`, `boolean`, `bigint`, and `symbol`
      are read as `Number`, `Boolean`, `BigInt`, and `Symbol`. That
      answer is no type of the buffer — the program may never have read
      the member — so its ID is one the `Types` object keeps beside the
      buffer, as it keeps a union it makes: every query of that object
      reads it, and nothing else knows it. An enum's member is read as
      the number or the string it is, and an enum as its members are
      where they are all one kind. Nothing for an enum of both, a
      union, or an intersection, and nothing in a file that adds to the
      boxing interface: one that declares an interface or a class under
      its name at the top of a script or in `declare global`. Such a
      script's primitive still lists its members, the library's and
      then the script's, on the terms below. A
      module's own `interface String` is another type, and changes
      nothing. A class or an interface of the standard library has
      the members the library declares, with the reference's type
      arguments in them: `get` on a `Map<string, number>` answers
      `(key: string) => number | undefined`, and an array is read as
      `Array` or `ReadonlyArray`, `push` on a `string[]`. Those too
      are types the `Types` object keeps beside the buffer. A type
      several blocks of a namespace of the library's add to,
      `Intl.NumberFormat`, is one type with every block's members.
      A tuple is read as an `Array`, or a `ReadonlyArray`, of the
      union of its elements: `push` on a `[1, 2]` answers
      `(...items: (1 | 2)[]) => number`. Its own members are read off its
      elements: the member at a position before any rest element,
      `1` for `0` on a `[1, 2]`, and `length`: a `number` where a
      rest element makes it one, and otherwise a number literal for
      each size the tuple can have, `2` for a `[1, 2]` and `1 | 2`
      for a `[1, 2?]`. Those literals are types the `Types` object
      keeps beside the buffer too. `getPropertyNames()` lists a
      tuple as the checker does: a name for each element before a
      rest element, `length`, and then the array's other members.
      A tuple written into another, `[1, ...[2, 3]]`, is the three
      elements the checker flattens it into, with a `length` of `3`.
      So is a tuple spread by its name, `[1, ...Rest]` for a
      `type Rest = [2, 3]`, wherever in the file the alias is
      written. A tuple that spreads a union of tuples,
      `[1, ...U]` for a `type U = [2] | [3, 4]`, is a tuple for
      each of them, `[1, 2] | [1, 3, 4]`, with a `length` of
      `2 | 3`, listed in the order they are written in. An array
      in the union is a rest of it:
      `[1, ...([2] | string[])]` is `[1, 2] | [1, ...string[]]`.
      A tuple
      that spreads `typeof` a constant written as a tuple of
      literals, `[0, ...typeof t]` for a
      `const t = [1, 2] as const`, is `[0, 1, 2]`, where the
      constant is read nowhere it could be narrowed.
      An interface or a class that extends an array spreads as the
      array, `[0, ...Strs]` for an
      `interface Strs extends Array<string> {}` being
      `[0, ...string[]]`, and a tuple that spreads the parameter of
      a generic alias is laid out with its arguments:
      `Wrap<[1, 2]>`, for a
      `type Wrap<T extends unknown[]> = [0, ...T]`, has a `length`
      of `3`, and `Wrap<[1] | [2, 3]>` one of `2 | 3`. The array
      may be extended through other interfaces,
      `interface Sub extends Strs {}`, and an interface may name
      other bases after it.
      Nothing is answered for a tuple whose rest element spreads
      anything else but an array — a union that holds anything but
      tuples and arrays, an interface that extends an array through
      a class or a generic interface, with type parameters, or beside an index
      signature or a second declaration or after another base, an alias that spreads
      itself, or `[...T, 1]` inside the function `T` belongs to,
      which is whatever `T` stands for — nor for one
      whose elements the checker has to lay out again,
      `[...[1?], 2]`, nor the names of a
      literal under `as const` that is not all a variable is
      initialized with: `as const` passes on the type its place
      expects, and the checker's tuple is read-only only where that
      type is.
      Nothing for a type the file or a
      buffer given as a global adds to. A member under a well-known
      symbol is asked for by the name it is listed under,
      `[Symbol.iterator]`, and answers for a class, an interface, or a
      type literal the program declares or imports from a file whose
      buffer was given, for a type of the library, and for a
      primitive;
      `getPropertyDeclaration(node, name)` — the node that declares the
      member, as a node index: a property or method signature, a class
      member, a parameter property, an object literal's property, an
      enum's member. `null` for an unknown member and for one declared in
      another file or the standard library, a primitive's among them;
      `getPropertyId(node, name)` — what the member is known by, where
      a checker hands back a symbol: a number that is the same for every
      read of the one member and different for any other, so that
      `point.x` and `other.x` share it where both are a `Point`, and
      so does a read through a class that inherits `x`. It means
      something to the one `Types` object that answered, and `-1` is
      an unknown member;
      `getPropertyFlags(node, name)` — the member's `TMF_*` flags:
      optional, readonly, method, getter, setter, and for a class member
      `TMF_PRIVATE` or `TMF_PROTECTED` and `TMF_STATIC`,
      `TMF_ACCESSOR` for a field written `accessor`, and
      `TMF_DEPRECATED` for a member marked `@deprecated`. A static member
      is a property of the class's own name, never of an instance, and
      `#x` is not `private`: it is told by its name. A primitive's
      member answers as the library declares it: `TMF_METHOD` for
      `toUpperCase`, `TMF_READONLY` for `length`. A member under a
      well-known symbol carries `TMF_SYMBOL` beside the rest;
      `getElementTypeId(node)`;
      `getTypePredicate(node)` — for a function whose signature is
      written `x is T`, `this is T`, or `asserts x`: the position of the
      parameter it is about (`-1` for `this`), the asserted type's ID, and
      whether it is an assertion; `null` for any other type;
      `getCallSignatures(node)` — the signatures the value is called
      through, each the ID of a function type: one for a function, every
      overload of an overloaded one in the order written, and the call
      signatures an interface or a type literal declares or inherits.
      `getConstructSignatures(node)` lists what `new` goes through the
      same way, for an interface, a type literal, and a constructor type
      written out; a class's own constructor is not listed.
      `getResolvedSignature(call)` — the one signature a
      `CallExpression` or a `NewExpression` goes through: the
      function's own, or the overload the arguments select, read off
      what the walk settled while typing the call. For a `new` it is
      the construct signature an interface, a type literal, or a
      constructor type declares, and for a class of the file the one
      constructor it declares, as a signature that returns the class's
      instance type. A generic signature answers with what the call
      made of its type parameters in their place: `(string) => string`
      for `id(s)` through `function id<T>(x: T): T`, and
      `new (number) => Box<number>` for `new Box(1)`. That
      signature is no type of the buffer, so its ID is one the `Types`
      object keeps beside it, as it keeps a union it makes; it returns
      the type recorded for the call, and is as exact as that type is.
      What a type parameter stands for is read off the type arguments
      the call writes, `log<string>(s)`; off the call's type and the
      return type declared, `T` beside `string`, `T[]` beside
      `string[]`, `Box<T>` beside `Box<string>`; and, for one the
      return type does not give up, off the argument handed to a
      parameter that mentions it, so `log(s)` through
      `function log<T>(x: T): void` answers `(string) => void`. An
      argument is read only where it is a name, a member, a call, or
      an assertion and its type has no literal in it, since the checker
      widens a literal that is the argument's own and nothing here
      says which is; and only for a type parameter with no constraint.
      One literal is the argument's own for certain, the one written
      there, and it widens as the checker has it: `log("a")` answers
      `(string) => void`, and so do a number, a bigint, and a boolean
      by their own types. That is read for a parameter typed as the
      type parameter and nothing more, declared in this file without
      `const`, which the return type does not mention, and where
      every other argument for the same type parameter is another
      such literal or a value of the widened type. A type parameter
      constrained to the literal's own primitive keeps it instead:
      `bound("a")` through `function bound<T extends string>(x: T)`
      answers `("a") => void`, where that literal is the one
      argument for the type parameter.
      A call a `?.` may stop short answers the same way, returning
      the call's type with the `undefined` the `?.` adds. Where a
      type parameter a parameter mentions is still not known — one
      behind a union, a rest parameter, or a callback, or handed a
      name whose type is a literal — and where a parameter's type mentions one inside an
      intersection, a conditional or mapped type,
      or an object type that is called, the answer is the signature as declared, which
      still mentions its type parameters. So is the answer for a
      signature that returns a type predicate about a type parameter,
      and for a `new` through a generic
      construct signature. A call through a union of functions,
      `f("a")` for `f` typed
      `((x: string) => void) | ((x: string) => number)`, goes through
      one signature made of theirs, `(string) => void | number`: the
      parameters they all take, returning the union of what each
      returns. Where two take different types at a position the
      parameter is their intersection, `(never) => 1 | 2` for
      `((x: string) => 1) | ((x: number) => 2)`, and the return
      types are reduced by subtype as the checker reduces them:
      `() => Animal` for `(() => Animal) | (() => Dog)` where
      `Dog` is a class that extends `Animal`, and `() => void` for
      `void` beside `undefined`. A `new` through a union of
      construct signatures answers the same way. It is made where
      each constituent has one signature, none generic, all taking
      as many parameters; where the parameter types that differ are
      primitives and literals; and where the return types that
      differ are primitives and literals, or classes of this file.
      `TYPE_NONE` where the
      walk did not settle on one — arguments that leave a doubt between
      overloads, a spread argument, a callee that is `any` or a union
      whose signatures do not line up that way
      — and for a `new` of a class with no constructor of its own,
      with an overloaded one, or declared further down than the `new`
      is reached.
      `parameterTypeIdsById(signature)` and `returnTypeIdById(signature)`
      read one signature, and `thisParameterTypeIdById(signature)` the
      type of its `this` parameter, which is not among the parameters.
      None of them applies type arguments, a union
      has no signatures of its own, and a type declared in another file
      lists none;
      `typeToString(node)` — a readable rendering for messages. A type
      the analysis defers on is rendered as the source text it was written
      with — `keyof T`, not a guess at its structure. That is the one
      place `Types` reads program text, so a parse buffer that cannot
      reach its text — parsed without `{ source: true }` and read in
      another process — needs it handed over:
      `new Types(types, parsed, { text })`, the same fallback every other
      source-reading entry point takes. Without it such a type is rendered
      `?`. A union is printed in the checker's order as far as that
      can be told without it: `string`, `number`, `bigint`,
      `boolean`, `symbol`, `void`, and `object` first, in that
      order, then every other member in the order it was written or
      met, then `null` and `undefined`, with `true` and `false`
      together printed as `boolean`. So `c ? list : text`, a
      `string[] | null` and a `string`, is `string | string[] | null`.
      The checker orders the other members by when it made their types,
      which nothing here records, so two object types, or a literal
      beside one, may be printed the other way around. An object
      type's members carry the `readonly` and `?` they
      were written with, and an optional member's type is the one written
      for it — `{ a?: number; readonly b: string }` — where the checker
      under `strictNullChecks` adds `| undefined` to it; reading the
      member, `o.a`, does answer `number | undefined`. A getter and a
      setter of one name are one property, written once with the getter's
      type, and a getter with no setter is `readonly`. A parameter
      that states no type is rendered `?`, and so is a return type that is
      neither stated nor worked out from the body: `function f(a) {}` is
      `(?) => void`, and `unknown` in either place would claim a type. A
      parameter with a default and no annotation has the type of its
      default, as its name has inside the function: `function f(x = 1) {}`
      is `(number) => void`, with `x` marked optional.
    - The listing queries say what a type holds, and each answers `null`
      — "no idea", which is not an empty list — unless the whole of
      what it lists is in the buffer. A list is a claim to be complete,
      and a rule that reports "this type has no such member" acts on
      that.
        - `getPropertyNames(node)` — the names of the type's properties:
          what it declares, then what each type it extends declares, a
          name once, in the order written. Read each with
          `getPropertyTypeId()`, `getPropertyFlags()`, and
          `getPropertyDeclaration()`. It answers for a class, an
          interface, a type literal, and an object literal, through an
          alias and through a type parameter's constraint. An index
          signature and a static member are not listed. A namespace
          import, `import * as ns from "./other"`, lists every value
          the file exports — its functions, then the rest as written,
          then what each `export *` brings — where `Types` is given
          that file's buffer: `new Types(types, parsed, { imports })`,
          with the `imports` that `inferTypes()` was given. It is
          `null` without the buffer, for a file that exports a name
          whose meaning is not known, and where any file given declares
          a module by name, which may add to it. A name the file
          exports as a type alone, `export type { C }` or
          `export { type C }`, is left out, through any number of
          files that export it again, and so is a name the file
          imported with `import type`, `import type x = N` among
          them, or gave another name with `import two = r`, and
          lists among its exports or exports as its default; the
          list is `null` where the file exports such a name another
          way: one it imported by `import =` that is not known to be a
          whole module or a namespace of the file itself,
          `import al = N`, which is listed as `N` would be, or one
          inside such a namespace, `import al = N.M`, either of
          which may be a class, a function, or an enum too, or a
          class, a function, an enum, or a variable such a namespace
          exports, `import only = N.Only`, which is listed as a
          value, or an interface or a type alias it exports,
          `import i = N.I`, which is left out as a type is, or
          `export type * as`. What
          `export type * from` exports is listed, as the checker
          lists it, unless the file exports all of a second file too.
          A base may be
          a class or an interface of the standard library — `code`,
          `name`, `message`, `stack`, `cause` for
          `class MyError extends Error { code = 1 }` — and what the
          expression after `extends` constructs, `extends mixin(Base)`,
          where the walk typed it as a class. Declarations that are
          one type are listed as it: a class and an interface of one
          name in one scope, and what a namespace written twice
          exports under one name. A class in a function and another
          of its name outside are two types, each listed on its own.
          A class another file declares beside an interface of its
          name is not listed: `null`.
          An object literal lists what it spreads in,
          `{ ...o, a: 1 }`, where that is an object type whose own
          structure is known: every member but the methods, accessors,
          and private members of a class, so `{ ...new Point() }`
          lists the fields of `Point`, one under a symbol among them
          and one written `accessor` not. A spread of a union lists what
          every constituent's spread has, and one of an object or
          `undefined` lists the object's. It lists a member under a
          computed key whose type is one string literal, or a number
          written as its own name; a key whose type is `string`,
          `number`, or `symbol` names no member and makes an index
          signature. A union lists the names the
          checker finds in every constituent, by any route it has:
          `toString` and `valueOf` for `A | string`, the members of
          `A` for `A | { [key: string]: string }`, and none for
          `A | undefined`; a private or protected one only where each
          has it from the one declaration, as a class and its subclass
          do. A member declared under a
          well-known symbol is listed as it is written,
          `[Symbol.iterator]`, for a type of this file, for one read
          from another file's buffer, and for one of the library's,
          `Map` among them. `getPropertyTypeId()` answers for it on a
          class, an interface, a type literal, an object literal, a
          type of the library, and a primitive. A member under a symbol the file made,
          `{ [key]: 1 }` for a `key` declared `unique symbol` or
          initialized with `Symbol()`, is listed as `[key]` for an
          object literal, a class, an interface, and a type literal,
          and `getPropertyTypeId()` answers for it as for a member
          under a well-known symbol. A namespace read as a value,
          `N` for
          `namespace N { export const a = 1; export function f() {} }`,
          lists the values its blocks export — `f`, then `a`: block
          by block as written, the function declarations of each
          before its variables, classes, enums, and the namespaces in
          it that are values themselves, and everything an ambient
          block declares. It is `null` for a namespace that is one
          with a function, a class, or an enum; for a block that
          imports, or exports by a list; for a variable bound by a
          pattern; and for a script's namespace under a name the
          standard library or a global declares. The names come in the order the checker
          lists them. A class, an interface, or a type literal lists
          what its declarations write, in the order written, the
          members under a name before those under a symbol, and then
          what each base adds, a class's base before the bases of an
          interface of its name. An object literal lists its members in
          the order written, those under a computed key where they
          stand, and a name written twice where it is first written;
          where it spreads, what is written or spread in last comes
          first, and each part before it adds the names not yet
          listed, so `{ a: 1, ...o, b: 2 }` lists `b`, then what `o`
          has, then `a`. The order of a union's names, and of what a
          module exports, is not the checker's.
          A symbol another file made is named the same way where
          this file imports it, `import { key } from "./keys"`, from
          the file that made it, whose buffer was given: a member this
          file declares under it is listed as `[key]`, and so is one
          of a class or an interface read from that file's buffer. It
          is the name that file exports, whatever the import calls
          it: `[key]` for `import { key as k }` too. One that
          file exports under another name, `export { key as pub }`
          or `export default key`, is named for its constant there,
          so `i[pub]` reads the member `[key]`. A file that
          exports the symbol again under that name,
          `export { key } from "./keys"`, `export *`, or an import
          it lists, passes it on, so a file that imports both the
          symbol and a type from it reads the member. So does a file
          that imports the symbol and exports it under another name,
          `import { key } from "./keys"` with
          `export { key as again }`: `i[again]` reads the member
          `[key]` of a type from that file or from the one that made
          the symbol, whether or not the program imports that one
          itself. And so does a file that passes both on without
          binding either, `export { key as again, I } from "./keys"`,
          where that is the one symbol named `key` it has to do
          with, under one name or several:
          `export { key as again, key as more, I } from "./keys"`
          passes on one symbol, and `i[again]` and `i[more]` both
          read the member, as they do where the file passes it on
          under its own name as well,
          `export { key, key as again } from "./keys"`. A file that
          passes a symbol on and has another of the name it does not
          export, made in a namespace or a function, names neither.
          A symbol read off a namespace import, `ns.key` for
          `import * as ns from "./keys"`, is the one that module
          exports by the name, so `i[ns.key]` reads the member
          `[key]` and a member this file declares under `[ns.key]`
          is listed as `[key]`, where the file makes, imports from
          elsewhere, and passes on no other symbol of the name and
          no second namespace import reaches one.
          A symbol a namespace of the file makes and exports,
          `N.key` for `namespace N { export const key = Symbol(); }`,
          is named the same way, `[key]`, in whichever of the
          namespace's blocks it is declared; a namespace another file
          declares is not followed.
          And a member
          is read off a type alias of the file the symbol came from
          as off an interface.
          A type is `null` where two
          symbols share the name, or the key is a symbol declared by a
          class, or one imported through a file that imports it and
          exports it under a name not its own, and a type
          read from another
          file's buffer is `null` where it has a member under any
          symbol this file does not name so, since that file's
          `[key]` is no symbol of this one. `null` for
          a type that extends one declared in a file no buffer was
          given for; for a class whose `extends` the walk has no
          class for; for a name with a declaration whose scope is not
          known beside another: one a namespace that is not ambient
          does not export, where `Types` was not told whether the file
          is a declaration file, and one in
          `declare module "name"`; for a
          key computed from anything but a literal or a well-known
          symbol, and from that too in a file that writes `Symbol` as
          anything but the global; for a spread of a class's instance, of a union, or
          of a type with an index signature; for a type with a call
          signature; for a union whose list turns on which
          constituent the checker reads first, as `A | Named` does
          where `Named` declares `toString`, and for one with a
          constituent that is an intersection, a type parameter, an
          enum, or a tuple; and for an
          intersection and a function. An array answers with the
          members of the library's `Array`, or of `ReadonlyArray`, an
          array literal only where nothing around it gives it a type; a
          tuple, which has a member for each element as well, answers
          `null`. A primitive
          answers with the members of the interface the library boxes
          it as: `String` for a `string`, with `[Symbol.iterator]`
          among them, and `Number`, `Boolean`, `BigInt`, and `Symbol`
          for theirs.
        - `getBaseTypeIds(node)` — the types a class or an interface
          extends: the one class a class extends, each interface an
          interface extends, in the order written, and not what a
          class `implements`. Each is the record of a class of this
          file or a reference — `Base<string>`, the library's `Error`,
          an imported name — to read with `typeNameById()` and
          `typeOriginById()`, so "is this an `Error`" is a walk up the
          chain: ask again of each base. The chain ends at a type of
          the standard library that extends nothing, as `Error` does,
          which answers with an empty list. An interface follows a
          base named through a namespace, `extends NS.Base`, and a
          class whose `extends` is an expression, `extends
mixin(Base)`, answers with the instance type of the class
          the walk typed the expression as. A base written as an
          alias of a name with no type arguments is what that names,
          `Worker` for `extends _Worker` after
          `type _Worker = Worker`, and an alias of a name with type
          arguments, `Box<string>`, stays the alias, as the checker
          names it. A class and an interface
          of one name in one scope answer together, the class's base
          first, and so do a class one block of a namespace exports
          and the interfaces its other blocks do: a member either
          declares is read off a value of the type, `2` for `x.b`
          with `class A { a = 1 }` beside `interface A { b: 2 }`.
          Read from another file, by an import or as a global, a
          member one of the two declares is read the same way where
          neither has type parameters, and a member both declare has
          no type.
          A method both declare is its overloads, each declaration's
          signatures in the order written and a later declaration's
          tried first, and a member of a name with type parameters is
          read for the arguments given, `string[]` for `x.b` with
          `class A<T> {}` beside `interface A<T> { b: T[] }` and
          an `A<string>`. A property both declare is an error the checker
          reads as the first declaration's, and so is it read:
          `1` for `x.a` with `class A { a: 1 = 1 }` before
          `interface A { a: number }`. The first declaration's property
          is the one read whatever the others write under the name,
          a property or a method, optional or not, and it may be
          absent where it is optional itself: `number | undefined`
          for `x.a` with `class X { a?: number }` before
          `interface X { a: number }`. `getPropertyTypeId()` answers the same
          for each: a method both declare under a name with type
          parameters is each signature for the arguments given,
          `{ (a: string): 1; (): string }` for `m` with
          `class X<T> { m(a: T): 1 }` beside
          `interface X<T> { m(): T }` and an `X<string>`. A later
          declaration's type parameters stand for the first's of the
          same name, as the checker reads them, so the `U` of an
          `interface M<U, T>` beside a `class M<T, U>` is the second
          argument, in a method and in a property alike. A method both declare
          ends at the first property of the name, which the checker
          reports and reads no method after: `() => 1` for `x.m` with
          `class X { m(): 1 }` before `interface X { m: string }`. It
          may be absent where one of those methods, or any property of
          the name, is optional: `{ (): 1; (): 3; } | undefined` with
          `class X { m?(): 1 }` before `interface X { m(): 3 }`. One
          declaration's own methods end at a property the same way.
          `getPropertyTypeId()` answers the same for an optional
          method both declare, and is `TYPE_NONE` for a method both
          declare where a property follows. Neither
          answers for an accessor beside another, one a declaration writes and another
          inherits, overloads with a parameter typed as a literal, or
          anything across declarations whose type parameters differ.
          A method both declare is not answered, and the names are
          `null`, where a class is
          written between two declarations of the interface, whose
          members the checker lists in the order of the declarations. An empty list is "extends nothing". `null` for a
          type that is neither, for a class whose `extends` the walk
          has no class for (a call it could not type, a name it
          cannot resolve), for an interface that extends an alias of
          something that is no object type, and for a name with a
          declaration whose scope is not known beside another. A type
          of the standard library answers with a reference to each
          type it extends there — `Error` for `TypeError` — which is
          made beside the buffer and read as any reference is. One it
          extends with type arguments has them as the declaration
          writes them, in the library's own type parameters, as a
          generic class of the file does: `IteratorObject<T, TReturn,
TNext>` for a `Generator<number>`. A base that is an array is
          one, `string[]` for a `RegExpMatchArray`. A class another file declares
          answers with what it extends, where that file's buffer was
          given: a class of that file, or a type of the library's.
        - `getIndexSignatures(node)` — the type's index signatures,
          each `{ keyTypeId, typeId, readonly }` with a key of
          `TYPE_STRING`, `TYPE_NUMBER`, `TYPE_SYMBOL`, or the
          template literal type of a pattern such as
          `data-${string}`: those the type declares and
          those of each type it extends, a nearer one hiding a farther
          one for the same key. A key written as a union has one
          signature for each constituent, `[key: string | number]`,
          and one written as a name has those of what the name stands
          for, the library's `PropertyKey` among them. A type read
          from another file's buffer lists them as the file that
          declares it does. A signature's type has the reference's type
          arguments in it, `[symbol]: string` for a `Gen<string>`
          declared `[key: symbol]: T`, and `TYPE_NONE` where the
          queries cannot write that type out. An array is read by number, so
          `readonly string[]` answers with one readonly signature from
          `number` to `string`; an array literal typed by what is
          around it has `TYPE_NONE` for the `typeId`, since its
          elements are of the type it is given there. An object literal has one for a key
          computed from no literal, `{ [text]: 1 }`. The checker makes
          its type of the properties', each one widened, and a
          string's is made of them all: `string | number` for
          `{ [text]: 1, a: "s" }`, a union made here. That is answered
          where every property is a string, a number, a bigint, or a
          boolean — a literal written as the value, or a name, a
          member, a call, or a template of one of those types — or
          `null` or `undefined`, which are themselves:
          `number | null` for `{ [text]: 1, a: null }`. A property
          typed by a class or an interface of the file is answered
          where every other property is that one type, `null`,
          `undefined`, or one of those primitives, since the checker
          reduces the union by comparing structures and the queries
          do not: `number | C` for `{ [text]: 1, a: new C() }`.
          Beside a primitive it has to declare a member of its
          instances itself, since every primitive is a subtype of one
          with none and the union drops it. What `new` makes of a
          class with a name and no type parameters is read as its
          instance. Beside an array of one primitive it is listed
          where neither can be a subtype of the other,
          `number[] | C` for `{ [text]: [1], a: new C() }`: it
          extends nothing, declares no `length`, and declares a
          member an array lacks. A function that returns a built-in
          type is listed beside the primitives and such an array,
          `number | (() => number)` for `{ [text]: 1, a: () => 1 }`,
          with parameters or without, and two with the same
          parameters that return the same are listed once. It is
          listed beside a class or an interface as well,
          `number | C | (() => number)`, where that declares a
          member a function lacks. A property
          that is the empty object literal needs no comparing: every
          type but `null` and `undefined` is a subtype of `{}`, so
          `{ [count]: 1, 5: {} }` answers `{}`, beside functions and
          methods too. An array of one of those four primitives that
          can be written to is a subtype of none of them and of no
          other such array, so it stands beside them:
          `number | number[]` for `{ [text]: 1, a: [1] }`. It is read
          off a name, a member, or a call typed as one, and off an
          array literal whose every element is a value of that
          primitive as a property's is. Two such arrays of different
          primitives are not answered, since the checker lists them
          in the order it made them in, nor one beside a class or an
          interface. It is listed before the object literals beside
          it, which the checker makes anew as it widens them:
          `string | number[] | { length: number }` for
          `{ [text]: "s", c: { length: 1 }, d: [1] }`. An object literal whose properties are all
          plain values — a primitive, `null`, `undefined`, or
          another such literal — stands beside the primitives too,
          `number | { b: number }` for `{ [text]: 1, a: { b: 1 } }`,
          even where the primitive has every property it has: the
          checker's reduction never drops a primitive, so
          `{ [text]: "s", a: { length: 1 } }` answers
          `string | { length: number }`. Two written alike are
          listed once. Two that differ are each listed, with the
          properties the others have and it lacks after its own, in
          the order the literals first write them, optional and
          `undefined`, as the checker reads them together:
          `number | { b: number; d?: undefined } | { d: number; b?: undefined }`
          for `{ [text]: 1, a: { b: 1 }, c: { d: 2 } }`. Two with
          the same properties of the same types in another order are
          the first. That is answered where every property of each
          is a string, a number, a bigint, a boolean, `null`, or
          an object literal of those, which is listed as it is
          written: `{ b: { n: number }; d?: undefined } |
{ d: number; b?: undefined }` for
          `{ [text]: { b: { n: 1 } }, c: { d: 2 } }`. Where two of
          the literals hold object literals under one name, those
          are read together the same way, at any depth:
          `{ a: { x: number; y?: undefined } } |
{ a: { y: number; x?: undefined } }` for
          `{ [text]: { a: { x: 1 } }, c: { a: { y: 2 } } }`. A
          `{}` inside a literal is one of the object literals under
          its name, with every member to lack:
          `{ a: { x: number } } | { a: { x?: undefined } }` for
          `{ [text]: { a: { x: 1 } }, c: { a: {} } }`, and `{ a: {} }`
          where nothing under the name is read beside it. So is a
          `{}` that is a property itself beside object literals:
          `{ a?: undefined } | { a: number }` for
          `{ [text]: {}, c: { a: 1 } }`, where nothing stands with
          them but `null`, `undefined`, primitives, and an array of
          one, which are
          listed first: `number | { a?: undefined } | { a: number }`
          with a `d: 1` beside those. A member that is
          `undefined` is told from a missing one by not being
          optional: `{ a: undefined } | { a: number }`. An object
          literal is not answered beside a
          class or an interface. The `typeId` is `TYPE_NONE` for a
          literal with any other property — any other array, a tuple,
          any other object literal, an accessor, a function with no
          `{}` beside it — or a name whose type is a literal. A number's is made of the properties under a
          number alone — a key computed from a number, and a name a
          number reads back as, `5`, `"5"`, `0x10`, `Infinity`, and
          not `"5.0"` or `5n` — so `{ [count]: 1, a: "s", 5: true }`
          answers `number | boolean`; and a symbol's of those under a
          symbol. Each is answered where every such property is one of
          those types, and a name written with an escape leaves a
          number's `TYPE_NONE`. A string's is made of every property
          under no symbol, so one beside a symbol's is typed without
          the members under a symbol. The signature is
          listed for a literal that initializes a
          variable with no annotation, which is known not to be read
          as constant. A literal that is one spread and nothing else,
          `{ ...indexed }`, has the signatures of what it spreads,
          none of them readonly, and one with anything beside the
          spread has none. One with a computed key beside a spread,
          `{ [text]: 1, ...other }`, is `null`. A type with a call or a construct
          signature lists its own, `[symbol]: 1` for
          `{ (): void; [key: symbol]: 1 }`, though its members are not
          listed: a function's members add no index signature. An
          empty list is "declares none". `null` on
          the terms `getPropertyNames()` keeps, a call signature
          aside; for a type that
          declares a signature keyed by anything else, an enum or a
          name nothing declares; for a
          type of the library that has one, `string` among them, whose
          type has no ID here; and for a tuple.
        - `getTypeArgumentIds(node)` — the type arguments of a
          reference: the `string` and `number` of a
          `Map<string, number>`, the element of an array, the elements
          of a tuple, through an alias. They are what the program
          wrote or what the walk worked out for a `new`, with
          `TYPE_NONE` in the place of one it could not, and then the
          default of each type parameter the reference leaves out, so
          that there is one for each: `string` for a `Box` declared
          `interface Box<T = string>`, and `number`, `any`, `any`
          for a `Generator<number>`. The type parameters are counted
          off the declaration: a class or an interface of this file,
          of a file whose buffer `inferTypes()` was given, or of the
          standard library, inside a namespace of it too: an empty
          list for an `Intl.NumberFormat`. One declared inside a generic function or
          class takes that one's type parameters before its own, as
          it does to the checker: `T`, `string` for the
          `Box<string>` of a `class Box<U>` in `function f<T>()`.
          A tuple answers one argument for each element — an optional
          element's type with `undefined` added, and for a rest
          element the type of each element it stands for, so
          `string`, `number` for `[string, ...number[]]`. An array
          or a tuple the walk made of an array literal answers where
          nothing around the literal gives it a type: the initializer
          of a variable declared with no annotation, the operand of
          `as const`, or an element of either. A type that takes none
          answers with an empty list. `null` for a type parameter
          left out that has no default, or whose default is, in the
          standard library, neither an intrinsic type nor a name the
          library declares — `Uint8Array` answers `ArrayBufferLike`,
          and `Shaped<number>` for `interface Shaped<A, B = { a: A }>`
          answers `number`, `{ a: number }`; for a name from a file no
          buffer was given for, which may be an alias of anything; for
          a name of the standard library its buffer does not hold; for
          a declaration inside a function expression, an arrow
          function, or an object's method, which may take type
          parameters from the type the function is given; for an array
          literal typed by what is around it — an argument, a value
          returned, a property — or of elements nothing is known of;
          for a rest element that is no array; and for a type that is
          no reference.
    - The deriving queries answer with a type made from another. A query
      reads the buffer and cannot add a type to it, so each answers with
      a type the buffer already holds where it can, and with
      `TYPE_NONE` — "no idea" — where the answer cannot be known from
      one file.

        Where the answer is a union the buffer has no record of — the
        `string | number` of a `string | number | null` — the query
        makes it. A made union belongs to the `Types` object that made
        it: its ID is past the last the buffer holds, every query of
        that object reads it as it reads any other type, and the same
        constituents in the same order are the same ID however often
        they are asked for. Nothing is written to the buffer, so the ID
        means nothing to another `Types`, to `TypesBufferReader`, or to
        `toTypeTree()`, and a made union is never the same ID as a union
        the buffer holds, even one that lists the same types.

        A made union is reduced as the checker reduces one it maps:
        `true` and `false` together are `boolean`, a literal is dropped
        beside the primitive it belongs to, `any` and `unknown` absorb
        the rest, and `never` adds nothing. Its constituents are in the
        order they were met, where the checker sorts them;
        `typeToString()` prints the primitives among them first, as it
        does for any union. Where the checker may reduce further
        in a way that takes reading the program — an enum beside its own
        members or beside `string` or `number`, a string literal beside
        a template literal type, two numbers spelled differently — the
        answer is `TYPE_NONE`.
        - `getAwaitedTypeId(node)` — what `await` makes of the type:
          the `string` of a `Promise<string>` or a
          `PromiseLike<string>`, through as many promises as are
          nested and through an alias, and the type itself when no
          value of it is a thenable — a primitive, an array, a tuple,
          a function, one of the standard library's collections, an
          object type whose whole structure is known and has no
          `then`. A union is awaited one constituent at a time:
          `string | Promise<string>` is `string`, and
          `Promise<string> | Promise<number>` is `string | number`,
          made where the buffer does not hold it. An object
          with a `then` of its own is awaited through it — `string`
          for `{ then(done: (value: string) => void): void }` — and a
          class or an interface that extends `Promise` or
          `PromiseLike` as its base is, with the type arguments
          written for it applied: `Task<string>`, for
          `class Task<T> extends Promise<T>`, is `string`. A type
          parameter whose constraint admits no thenable,
          `T extends string`, awaits to itself, and a name from
          another file is answered where that file's buffer was
          given. `TYPE_NONE` for any other type parameter — the
          checker answers `Awaited<T>` — for a `Promise<T>` of one,
          for a `then` that is overloaded or takes no one callback,
          for a class whose base holds a type parameter any deeper,
          `extends Promise<T[]>`, and for a class read from another
          file, which is copied without what it extends.
        - `getNonNullableTypeId(node)` — the type without `null` and
          `undefined`: the `string` of a `string | null`, `never` for
          `null` alone, and the type itself when it admits neither. A
          union with several constituents left is the union of those:
          `string | number` for a `string | number | null`, through a
          name for a union too. `TYPE_NONE` for a type parameter,
          `unknown`, a name that may be an alias of a nullable type,
          and a union with `void` in it.
        - `getBaseTypeOfLiteralId(node)` — the type a literal type
          belongs to: `string` for `"a"` and for a template literal
          type, `number` for `1`, `bigint` for `1n`, `boolean` for
          `true`, the enum for one of its members, and the type itself
          when it is no literal. A union is answered one constituent
          at a time: `"a" | "b"` is `string`, and `"a" | 1` is
          `string | number`. `TYPE_NONE` for a name that may be an
          alias of a literal type, and for an enum's member beside a
          string or a number, since a numeric enum is dropped beside
          `number`.

        There is no counterpart to `getWidenedType()`. That method does
        not widen a literal type: it answers `"a"` for `"a"`, and what it
        changes is `null` and `undefined`, which become `any` where
        `strictNullChecks` is off. The widening of `let x = "a"` to
        `string` is the checker's own, done as it infers the binding's
        type, and the walk has already done the same, so the type
        recorded for a `let` binding is the widened one.
        `getBaseTypeOfLiteralId()` is the query that turns `"a"` into
        `string`.

    - Every predicate and reader also has a `…ById` form taking a type ID, plus
      `constituentTypeIds(typeId)` for union decomposition. It lists what a
      `ts.TypeChecker` would: `boolean` is expanded to `false` and `true`,
      alone or inside a union, so `boolean | string` has three
      constituents, and an enum type is expanded to its members' types,
      whether a member's value is stated or computed, and every
      declaration's members for an enum declared more than once. A type that is neither a union nor an
      intersection comes back alone.

- **`typeExportsOf(types, module?)`** — what a file exports, from its
  type buffer alone, or with a name, what the `declare module "name"`
  of that file exports — none for a module it does not declare: for each name, `{ name, valueTypeId, typeId, isValue, isType,
isNamespace, isDeprecated, isTypeOnly, source }`. A module lists
  what its `export` declarations name, a default export under
  `default` and each name a destructuring pattern declares, in the
  order the checker binds them: the function declarations it exports
  where they are declared first, then everything else as written. A
  script lists the names it declares at its top level, as written.
  `Types` has the same list for its own file as `getExports()`.

    It is how a name is followed from one file into another. A rule
    holding `import { a } from "./a.js"` looks `a` up in the list of that
    file's buffer and reads whether it is a value, a type, or both, and
    whether it is deprecated. The type IDs are the listed buffer's own,
    to be asked of a `Types` over that file; the type the importing file
    recorded for its binding is its own `Types`' to answer.

    `isValue` and `isType` both `false` is "not known", never
    "neither" — unless `isNamespace` is `true`. A name one declaration
    makes a value and another a type means what its exported
    declarations make it: `export const X = 1` beside `type X = string`
    exports the value alone, and `export { X }` exports both. A namespace
    is a value exactly when something in it is, so
    `export namespace N { export const a = 1 }` reads as a value and a
    namespace, and one that holds only types as a namespace and neither
    of the other two. `export default Shape` for a name no scope of the
    file declares is read off the standard library, a type for
    `PromiseLike` and both for `Promise`. What is left "not known": a
    name that comes from a file no buffer was given for, a default
    export of a name nothing declares, and a namespace declared with no
    block. A namespace that exports names by a list, `export { a }`, is
    a value where a name in the list is.

    `source` is where a name comes from, for one the file exports from
    another — `export { a } from "./a.js"`, or an import exported
    again: `{ specifier, name }`, the specifier as written and the name
    that module exports it under, `default` for a default import and
    `*` for a module taken whole. It is `null` for a name the file
    declares. It is listed whether or not `inferTypes()` was given the
    other file's buffer; with it, the record holds what that buffer
    says of the name as well.

    A rule that holds an import asks `Types.getImportSource(node)` for
    the two things `resolveTypeExport()` takes: the module specifier as
    written and the name that module exports the binding under,
    `{ specifier, name }`, with `default` for a default import and `*`
    for `import * as ns`. The node is the import's specifier or the name
    it declares, `{ b as c }` or its `c`. A use of the name further down
    is a reference, which the scope analysis resolves to that
    declaration: `Scopes` or the `ScopeManager` gives the definition,
    and its node is the one to ask about. `null` for any other node.
    That is the pair of calls a `ts.TypeChecker`'s
    `getSymbolAtLocation()` and `getAliasedSymbol()` are: the first is
    read off this file alone, and the second follows the name through
    the buffers the host supplies.

- **`typeStarExportsOf(types, module?)`** — the modules a file, or a
  module it declares, exports everything of, `export * from "./a.js"`, whose names the buffer does not list:
  those `inferTypes()` was given no buffer for, and those whose own
  buffer has such modules in turn. `typeExportsOf()` lists only names
  the buffer knows, so a file with one of these may export more.

- **`resolveTypeExport(load, specifier, name, importer?)`** — follows a
  name a module exports to the file that declares it, through every
  `export { a } from`, import exported again, and `export * from`
  between. It is what a `ts.TypeChecker`'s `getAliasedSymbol()` is
  asked for, answered from type buffers alone. Each buffer knows one
  file, and which file a specifier means is the host's to say, so the
  host supplies `load(specifier, importer)`: it answers
  `{ id, types }` — the file's buffer, and whatever the host knows the
  file by — or `null` for a file it has no buffer for, and is handed
  that `id` back as the importer of whatever the file writes. For a
  specifier that names a module a script declares, it answers
  `{ id, types, module }`: the script, and the module's name in it.

    The answer is `{ id, name, export }`: the file the chain ended in,
    the name it exports there, and that buffer's `TypeExport` for it.
    No buffer needs to have been built with any other in hand: the
    chain is followed at the time of asking. It ends at the declaring
    file, where `export.source` is `null`. It ends short of that at a
    name that stands for a module as a whole, and at a file whose next
    file has no buffer, and `export.source` then says where it would
    have gone. `null` when the first file has no buffer or nothing on
    the way exports the name.

- **`TypesBufferReader`** — direct queries against the words: counts,
  `(id, field)` record reads, pooled lists, the sorted node-type index, the
  file's exports (`exportCount`, `exportField()`), a generic type's
  parameters (`typeParameters()`), the deprecated uses (`deprecatedCount`,
  `deprecatedAt()`, `isDeprecated()`), the resolved calls
  (`resolvedCallCount`, `resolvedCallField()`, `resolvedSignature()`),
  and the string table. This and the builder are the only two modules that know
  the layout.

- **`toTypeTree(types, parsed, scope)`** — a plain JSON tree: every type
  with its flags spelled out, every exported name, every ambient module
  with what it exports, every typed symbol by name, every typed node by position, every identifier that names
  something deprecated, every call with a resolved signature. For debugging and golden files, not for consumption.

- The layout constants (`TYPES_H_*`, `TY_*`, `TM_*`, `SY_*`, `NT_*`), the
  flag words (`TYF_*`, `TYS_*`, `TMF_*`), the origin codes (`TYO_*`), and the
  pinned intrinsic IDs (`TYPE_*`) are all exported for tools that read the
  buffer another way. The header block carries the `TYPES_` prefix for the
  same reason the scope and flow headers carry theirs: the three formats
  share field names, and `export *` would silently drop a collision.

## Verified by its tests and by the checker

There is no reference implementation for this analysis — that is the point:
it answers without a compiler — so its integration tests in `tests/types/`
are the contract, and the differential tool that holds the TypeScript and
Rust implementations byte-identical
([`packages/jskit-native/tools/diff-types.mjs`](../../../jskit-native/tools/diff-types.mjs))
is what keeps the two producers one format.

Its _claims_ do have a referee:
[`scripts/types/conformance-ts.mjs`](../../scripts/types/conformance-ts.mjs)
runs a corpus through the analysis and holds every positive answer —
`isTypeOf()`, `isNullish()`, `isNonNullish()`, `isArray()`, `isTuple()`, `isAwaitable()`,
`isDeprecated()` — up against `ts.TypeChecker` on the same span. Silence is always allowed;
`disagree=0` is the standard. `npm run test:conformance:types` runs it.

## Where the format is specified

[`architecture.md`](./architecture.md) documents the walk, the buffer field
by field, what the analysis deliberately does not claim, and the invariants
that break subtly when violated.
