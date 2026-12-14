# Type Analysis Technical Specification

The syntax-directed type reader: two passes over the binary buffers,
producing the binary type format.

This is a reference for people changing the analyzer. For the API a consumer
sees, read [api.md](./api.md); for what the analysis was built to do, read
[requirements.md](./requirements.md).

## Contents

- [What the analysis is](#what-the-analysis-is)
- [What shaped the format](#what-shaped-the-format)
- [Source layout](#source-layout)
- [The walk](#the-walk)
    - [Two passes, both in source order](#two-passes-both-in-source-order)
    - [Symbols carry the meaning](#symbols-carry-the-meaning)
    - [References do not copy their targets](#references-do-not-copy-their-targets)
    - [Origins](#origins)
    - [Expressions](#expressions)
    - [Deprecation](#deprecation)
    - [Determinism](#determinism)
- [The binary type format](#the-binary-type-format)
    - [Handles](#handles)
    - [Layout](#layout)
    - [The three lookups](#the-three-lookups)
    - [The consumers](#the-consumers)
- [Types from another buffer](#types-from-another-buffer)
- [Deliberate silence](#deliberate-silence)
- [Conformance](#conformance)
- [Future affordances](#future-affordances)
- [Invariants](#invariants)

## What the analysis is

A **type** here is a record built from TypeScript's own vocabulary: a flags
bitfield whose values match `ts.TypeFlags` on every bit both define, a
**shape** word playing the role of `ts.ObjectFlags`, optional pooled data —
union constituents, type arguments, tuple elements, parameter types — a
contiguous run of **members** for the object kinds, and an optional
**symbol** carrying the type's name and provenance.

The analysis is a **reader, not a checker**. It computes no assignability, it
loads no declaration files as it runs — what it knows of the standard library
it reads from [a buffer built ahead of time](#the-standard-library) — and the
only flow it follows is a
[test of a name](#expressions) over the code that test guards. It records what one file
states — annotations, literals, initializers, signatures, declarations —
combined by rules simple enough to hold in your head, and it stays silent
everywhere else. Silence is a first-class answer: type ID `0` (`TYPE_NONE`)
means "nothing recorded", which every query surfaces as `false` or "unknown"
rather than as a guess. The one thing the analysis must never do is claim
something false; the corpus of things it declines to claim is listed under
[Deliberate silence](#deliberate-silence).

## What shaped the format

The design target is the cheapest and most common use type-aware lint rules
make of a type checker, read off the sixty-one type-aware rules in
`typescript-eslint`:

| What rules actually do                          | How often            | What the format provides                                                                                |
| ----------------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------------- |
| Test a `TypeFlags` bit                          | nearly every rule    | `TY_FLAGS`, `ts.TypeFlags`-aligned, one word read                                                       |
| Ask `isArrayType`/`isTupleType`                 | classification rules | `TY_SHAPE` bits                                                                                         |
| Decompose a union                               | several rules        | pooled constituents; the union's flags OR [its constituents'](#a-unions-flags-are-its-constituents-too) |
| Match a type by name **and where it came from** | seven rules          | symbols with `TYO_*` origins and specifiers                                                             |
| Ask "is this a `Promise`?" two different ways   | six rules            | nominal-with-provenance (`lib` + name) and structural (`then`)                                          |
| Read a property's type                          | member rules         | member runs plus heritage pools                                                                         |

One `ts.TypeChecker` capability was deliberately **not** kept: computed
relations (`isTypeAssignableTo`), which need a checker. Contextual types
are kept in one form only: the parameters of a function written as an
argument.
Narrowing is kept in its syntactic form only. The node-type index is
per-node, so a read of a name inside the code a test guards has an entry of
its own, and the format stores nothing that presumes more than that.

## Source layout

```text
types-buffer.ts        the format: every constant, and nothing else
types-builder.ts       the writer: records, interning, pools, emission
types-walker.ts        the two passes over the parse and scope buffers
well-known.ts          the standard-library global names, shared with Rust
foreign-types.ts       another buffer, indexed by export and member name
lib-types.ts           the standard library's buffer, decoded on first use
lib-buffer.ts          that buffer, base64-encoded; generated
boxed-types.ts         the primitives' members, as a buffer the queries read
boxed-buffer.ts        that buffer, base64-encoded; generated
types-buffer-reader.ts word-level reads: records, lists, the node index
types-overlay.ts       that reader, plus the types a query keeps beside it
types.ts               the classification queries, keyed by node or NodeRef
to-type-tree.ts        the JSON debugging view
handles.ts             the handle arithmetic, in both directions
program.ts             a program's files, followed in dependency order
globals-plan.ts        which files of `globals` could name which
index.ts               inferTypes(), inferProgramTypes(), the re-exports
```

The Rust implementation
(`packages/jskit-native/crates/jskit-core/src/types/`) mirrors the producer
half file by file — `buffer.rs`, `builder.rs`, `walker.rs`, `well_known.rs`,
and `foreign.rs` with `lib_types.b64` for the library's buffer —
and must write byte-identical buffers;
`packages/jskit-native/tools/diff-types.mjs` is the check. The reading half
(`Types`, `TypesBufferReader`, `toTypeTree()`) stays TypeScript only, the
same split every other analysis uses. So does `inferProgramTypes()`, which
produces no buffer of its own: it calls `inferTypes()` once per file, and
that call is native wherever the binding is built.

## The walk

### Two passes, both in source order

The **declaration pass** reads what the program states and binds it to the
scope buffer's symbols: function and method signatures, class instance and
constructor types, interfaces, type aliases, enums, namespaces, imports,
annotated variables and parameters. Reading declarations first is what makes
hoisting free — a call above the function it calls still types, because the
signature was bound before any expression was looked at.

The **expression pass** then types expressions bottom-up: literals, operators
with fixed result types, array and object literals, initializers (widened
for mutable bindings, kept narrow for `const`), member lookups, calls through
typed callees, `new` through constructor types, `await` through `Promise`
references. Every answer is recorded as a `(node handle, type ID)` pair.

Both passes descend by the slot table, the same generic walk the scope
analyzer uses, so a node kind neither pass handles is still descended
through — a new expression kind cannot hide declarations from the walk.

### Symbols carry the meaning

Two dense arrays, indexed by the scope buffer's symbol IDs, carry what the
walk learned about names:

- the **value type** — what `x` holds: its annotation, else its initializer;
- the **declared type** — what the name means in type position: an
  interface's structure, a class's instance type, an alias's target, an
  enum's type, a type parameter's record.

A class populates both — constructor type as value, instance type as
declared — which is exactly the two-sided nature `class` has in the
language. A class declaration's name has two scope symbols, the one it
declares and a second inside its own body; a reference that resolves to
the inner one is read as the outer one, so the class means the same
thing, under the same symbol, inside its body as outside. An enum does the same: its value is the object the declaration
creates (`typeof E` answers `"object"`), its declared type the enum type a
value of `E` inhabits, and both share one member run. Only the object is
flagged `TYF_OBJECT`; the enum type is `TYF_ENUM` and nothing else, since
a value of it is a number or a string. The first binding wins
everywhere (`setSymbolType` and `setDeclaredType` keep the first answer),
which is what makes redeclaration and merging deterministic without modeling
them — with two namespace carve-outs: a namespace never binds a declared
type at all, because a bare namespace name is not a type and the interface,
alias, or enum it merges with is what a type reference means; and a
namespace whose symbol also has a function, class, enum, or variable
definition binds no value type either, whichever side of it the merge
partner sits on, because the merged value is that declaration's. The one
later declaration that does change a value type is a second overload
signature, which turns the symbol's function record into an
[overloaded one](#deliberate-silence).

### Namespaces

A namespace is two things, and a name inside it can be reached two ways:
`N.x` reads a value it exports, and `N.I` in a type position names a type
it exports. What a namespace exports is what its declarations write
`export` before; in an ambient one — `declare namespace`, or any namespace
inside one — every declaration is an export. A namespace declared more
than once exports from every declaration.

While the walk runs, both are read from the syntax: a member of a
namespace object, and a qualified type name whose first name is a
namespace of this file, find the declaration that exports the name and
answer with its symbol. `N.x` is then the type the symbol holds, and
`N.I` is the reference a plain `I` would be inside the namespace. A
value that is typed by its initializer has a type only once the walk
reaches the initializer, so a read written above it finds nothing.

When the walk is done, what each namespace exports is written down, so
that a reader with only the buffer can do the same:

- the **values** become the member run of the namespace's
  `TYS_NAMESPACE` object, the type the namespace's name holds as a value;
- the **types** become a second `TYS_NAMESPACE` record with one member
  for each exported name that declares a type — an interface, a class, an
  alias, an enum — whose "type" is the type declared. A namespace inside
  is a member too, and its type is its own record of types. This record
  is what the file's [exports](#exports) list as the type the namespace's
  name declares, since a bare namespace name declares no type of its own.

That is how the standard library's namespaces are read.
`Intl.NumberFormat`, the value, is a member of the object the library's
buffer exports as the value `Intl`. `Intl.DateTimeFormat`, the type, is
found by looking `DateTimeFormat` up in the record the buffer exports as
the type `Intl`, and is brought in as a
[name that remembers what it declares](#imported-files), because the
buffer does not export it under its own name.

A qualified name that starts at an **import binding** is read the same
way, from the buffer given for that file. After `import * as ns`, the
second name of `ns.Point` is looked up among the file's exports, and the
type it declares is the answer; after `import { merged }`, the names of
`merged.I` are looked up in the record the file exports as the type
`merged`. A class may name its base either way, `extends ns.Point` or
`extends N.C` for a namespace of this file, and inherits instance and
static members as from any other base. An interface names its bases the
same two ways, `extends N.Base`, with the first name read as a type. A generic alias the file exports,
written with type arguments, is applied to them, the export listing its
type parameters: `ns.Pair<number>` is `[number, number]`. A last name
that is a member of an enum is that member, `ns.E.A`. An alias inside
an imported namespace has no listed parameters, and written with type
arguments it stays the text it was written as.

A namespace that **merges** with a function, a class, or an enum exports
its types the same way. Its values are not read off its own object,
since that object is not what the name holds: `merged.extra`, for
`function merged()` beside `namespace merged { export const extra = 1 }`,
is asked of the function's type. While the walk runs, a member that a
type does not have is looked for among the exports of a namespace whose
merge partner holds that very type, and a class that extends the partner
inherits them with its static members. When the walk is done, the values
are appended to the partner's own member run — a function's record, a
class's constructor, an enum's object — so a file that imports the name
reads them as it reads any member.

### References do not copy their targets

A written type name — `Foo`, `Promise<T>` — becomes a **reference** record:
shape `TYS_REFERENCE`, a symbol, optionally pooled type arguments. It does
not copy the target's structure. Consumers chase the symbol's `SY_TARGET` to
the declared-types array when they need the structure. Three things fall out:

- forward references cost nothing — the declared type is bound by the time
  any consumer reads the buffer;
- one interface is one record no matter how many times it is named;
- an alias chain is resolved by the reader (depth-capped), not baked in.

An interface's `extends` bases are pooled references too, each with the
type arguments its clause writes. A class's `TY_DATA0` pools its one base:
the instance type of a class this file declares — a reference to it when
the clause writes type arguments, `extends Base<string>` — or a reference,
with its type arguments, to one the standard library declares or the file
imports, by a plain name or [through a namespace](#namespaces). An imported base is always a reference, since the class is the
other file's: its instance members are read
[where it is declared](#imported-files), and its static members are read
off the constructor that file exports. A base whose names lead
nowhere — `extends React.FC<P>` — becomes a deferred record rather than
being dropped, so an inherited member or call signature the analysis cannot
see reads as _unknown_ rather than _absent_. That is what lets `Types`
refuse to call such an interface an object: a base out of reach might make
its values functions.

### Origins

Every symbol records where its name came from, the split
`TypeOrValueSpecifier` matches on:

- **`local`** — declared in this file; `SY_DECL` is the declaring node and
  `SY_TARGET` the scope symbol.
- **`package`** / **`file`** — an import binding; the specifier string is
  the module specifier as written, split on whether it starts with `.` or
  `/`. The symbol's name is the name the binding was _exported_ under —
  `import { SafePromise as SP }` records `SafePromise`; a default import
  records `default` — because that is the name an allowlist names.
  `import source x` is the exception: its binding is the module's source
  object, not anything the module exports, so it is `local` and has no
  recorded type.
- **`lib`** — a reference that resolved to nothing in the program but whose
  name the TypeScript standard library is known to declare: one of the
  names `well-known.ts` lists, mirrored in Rust, or any type
  [the library's buffer](#the-standard-library) exports. A program that
  declares its own
  `Promise` resolves locally and never reaches this table — which is
  precisely what makes `isAwaitable()`'s nominal check provenance-safe.
- **`global`** — unresolved, and either unknown — the reference is then
  also marked `TYS_UNRESOLVED` and claims nothing — or a class or an
  interface that [a script whose buffer was given](#globals-from-other-files)
  declares, which is the name with no such mark.

### Expressions

The rules are fixed and conservative. The ones worth knowing:

- **Widening**: a `let`/`var` initializer widens literal types to their
  bases; `const` keeps them, and so does an initializer that is a type
  assertion — `let x = "a" as const` and `let x = "a" as "a"` are both
  `"a"`, since an asserted type is one the program stated rather than a
  literal's own. The same holds for an object literal's property,
  `{ a: "x" as const }`, and for an array literal's element — there only
  when widening changes none of the other elements, because one bare
  literal makes the checker widen the whole union: `["x" as const, "y"]`
  is `string[]`. A union widens constituent by constituent —
  the union branch runs _first_, because a union's flags word carries the OR
  of its constituents and would otherwise satisfy a literal test. A mutable
  binding whose widened initializer is purely nullish — `let x = null` — is
  an _evolving_ binding the checker types by its later assignments, which
  one pass cannot see, so it stays untyped.
- **`as const`** names no type: the assertion takes the type of the
  expression it wraps, and puts the object and array literals written
  directly under it — at any depth — in a const context. There an object
  literal's properties are `TMF_READONLY` and keep their values' types
  unwidened, and an array literal is a `TYS_TUPLE | TYS_READONLY` record of
  its elements whose `TY_NODE` is the literal itself. A hole is an element
  of type `undefined`. A spread of an array is the tuple's rest element —
  its entry is the array, made mutable if it was readonly — and a spread
  of a tuple is that tuple's elements in place, so `[1, ...t] as const`
  with `t: [1, 2]` is `readonly [1, 1, 2]`. A tuple has one rest element,
  so two or more are merged the way the checker merges them: from the
  first to the last, the rests' element types and whatever is written
  between them become one rest element's union, and
  `[1, ...xs, 2, ...ys, 3]` is `readonly [1, ...(number | string)[], 3]`.
  A literal that comes to nothing but a rest element is that array made
  readonly. A literal with a spread no longer has one element per written
  position, so its record carries one `TUPLE_ELEMENT_*` marker per
  element in `TY_DATA1`, and the readers of tuple positions take those
  over the syntax. An optional element of a spread tuple
  stays optional — its marker is `TUPLE_ELEMENT_OPTIONAL` — unless a
  required element follows it, when it becomes required and admits
  `undefined`, or a rest element precedes it, when it is merged into the
  rest. An array literal with a spread of anything else, or with an
  untyped element, is left untyped rather than recorded as an array, which
  the checker would contradict.
- **Unions are reduced the way the checker reduces them**: flattened,
  deduplicated, absorbed by `any` — and, short of `any`, by `unknown` —
  relieved of `never`, and stripped of any plain literal the union's own
  `string`, `number`, `bigint`, or `boolean` already covers — so
  `string | "a"` is `string`, with no `TYF_UNION` and no
  `TYF_STRING_LITERAL`. A template literal type counts as a string
  literal. A bare name for a local alias is read as what it names, the
  way the checker reads one: with `type L = "a"`, `L | string` is
  `string`, `L | "a"` is `"a"`, and `L | "b"` is `"a" | "b"`, and an
  alias declared further down the file is declared on the spot. A name
  for a union is reduced as its constituents and written back as the
  name when every one of them is left, so with `type U = "a" | "b"`,
  `U | string` is `string` and `U | "a"` is `U`. A name for anything
  else — an object type, a generic alias — stays the name. An enum member is a literal of its base too: `E.A | number` is
  `number` and `S.X | string` is `string`, and an enum, read through the
  reference that names it, gives way to the members the primitive does
  not cover — `E | number` is `number`, and with
  `enum M { A, B = "b" }`, `M | number` is `M.B | number`. What a member's value is comes off its initializer the
  way the checker folds a constant enum expression: literals, the
  operators over them, earlier members named bare or as `E.A`, another
  local enum's members, and a `const` variable declared before the enum
  with an initializer that folds and no annotation. A member whose value
  is computed — `A = f()` — is kept beside `number`, as the checker
  keeps it, and so is one whose initializer names a value this file does
  not settle: an import, an undeclared global, a namespace's member. The
  value itself is folded as well, wherever that takes only arithmetic,
  because a member's type is its enum and its value: with
  `enum D { A = 1, B = 1 }`, `D.B` is the type `D.A` under another name,
  one record that two member entries point at, and `D` has one
  constituent. A number joined into a string is spelled as the language spells it, and
  a template is read with its escapes resolved and each substitution
  folded in turn. A
  value that is not folded — a power that multiplying whole numbers does
  not reach exactly, whose last digit is the engine's own, or a template
  with a substitution that does not fold — still tells a string from a
  number, and its
  member keeps a type of its own. An enum is
  complete from its own syntax, so one used ahead of its declaration is
  declared on the spot; one declared more than once is a single record,
  whose `TY_NODE` is its first declaration, over one member run holding
  every declaration's members; and `E.A` in type position is the member's own
  type rather than a deferred qualified name. Number and bigint literals are
  deduplicated by value, not by spelling — `0x10 | 16` is the one literal
  `0x10` and `0x10n | 16n` the one literal `0x10n`, each kept as first
  written — though each spelling is still its own record outside a union.
- **An intersection is distributed over a union the way the checker
  distributes it**: `(A | B) & C` is recorded as the union of `A & C` and
  `B & C`, the first union's constituents varying fastest. Each
  alternative is then reduced by what its constituents settle on their
  own: two different primitives, or two different literals of one, have no
  value in common, so the alternative is `never` and is dropped; a literal
  narrows the primitive it belongs to; `null` and `undefined` are no
  object, not even `{}`; and `{}` adds nothing to a primitive or an
  object. So `(string | null) & {}` is `string`, with no `TYF_NULL`, and
  `("a" | 1) & string` is `"a"`. A reference to a local name is reduced by
  what the name declares: an interface or a class is an object, an alias
  is whatever it is an alias of, and an enum is narrower than the base its
  members share — so with `type B = { b: 1 }`, `(A | null) & B` is
  `A & B`, with no `TYF_NULL`. The reference stays the constituent; its
  target is not written in its place, though a name for one value,
  `type L = "a"`, is compared by that value, so `(L | 1) & "b"` is
  `never`. Where the name is written does not matter: an
  alias the declaration pass has not reached is declared on the spot, as
  an enum is, and an interface or a class is known for an object from the
  scope analysis alone. A name that is an alias of a union is
  distributed over like a union written in place, so with
  `type UN = string | null`, `UN & {}` is `string`. An enum that mixes strings and numbers is taken
  member by member the same way — with `enum M { A, B = "b" }`,
  `M & number` is `M.A` — where one whose members share a base is reduced
  whole. A member whose value is stated is a unit type, so it has no value
  in common with any other: a literal (`E.X & 0` is `never`, whatever
  `E.X` is worth), a member of another enum, or another member of its own
  whose value is also known. It narrows its own enum — `E & E.X` is
  `E.X` — and where a distribution leaves every member of an enum, the
  enum is named again. A computed member is a number the checker cannot name, so it has
  no value in common with a string and keeps `number` beside it: with
  `enum N { A = f(), B = 1 }`, `N & string` is `never` and `N & number`
  is `(N.A & number) | N.B`. An enum with a member that a name from
  another file initializes is not read at all. A generic alias of a union is read with each type argument, or
  the parameter's default, where the union names the parameter as a
  constituent of its own: with `type G<T> = T | null`, `G<string> & {}`
  is `string`. That is the one place a type argument is put in a
  parameter's place — nothing is substituted _into_ a type, so an alias
  whose union holds a parameter any deeper, `T[] | null`, is left
  standing beside whatever it is intersected with, as an import is: a
  wider type, never a wrong one. The alternatives
  multiply, so past sixteen the intersection is left as written, and so is
  one holding a type that is not evaluated. Before any of that an
  intersection written inside another is flattened into it, `never` makes
  the whole `never`, `any` makes it `any`, and `unknown` is dropped. An
  intersection with no union constituent is its own one alternative and
  is reduced the same way, so `"a" & {}` is `"a"` and `string & number`
  is `never` — with the one exception the checker makes: the `{}` stays
  in a type written as exactly `string & {}`, `number & {}`,
  `bigint & {}`, or a template literal type and `{}`.
- **Loop variables** bind from what the loop iterates, which is typed
  first. A `for…of` declaration binds an array's element type, the union of
  what a tuple's positions hold (below), `string` for a string, `any` for
  `any`, what a standard-library iterable yields, and each
  constituent's answer for a union. The library's iterables are read by
  name, with the provenance check "is a promise" has: the first type
  argument of a `Set`, `ReadonlySet`, `Iterable`, `IterableIterator`,
  `Generator`, or iterator object (`MapIterator` and its kin); the pair
  `[K, V]` of a `Map` or `ReadonlyMap`, a tuple record with markers of
  its own whose `TY_NODE` is the reference it was read from; and `number`
  or `bigint` for a typed array. `for await` awaits what it binds, and
  alone draws from an `AsyncIterable`, `AsyncIterableIterator`, or
  `AsyncGenerator`. A name is iterated as what it declares: an alias
  as its target, and a class or an interface by the iterator it states —
  the first type argument of what its `[Symbol.iterator]()` method is
  annotated to return, kept beside the walk since a computed key has no
  member record — or failing that by its first iterable base. Read through a
  reference, that element takes the reference's type arguments as a
  member does, so `Pairs<string, number>` over `Iterator<[K, V]>` yields
  `[string, number]`; a generic class's own instance type, read through
  no reference, answers only when the element is free of type parameters. A spread in an
  array literal reads the same answer: for the rest element of a const
  one, and for what an ordinary one adds to its element type, unwidened.
  A `for…in` declaration binds `string`. Neither widens, since the checker
  widens initializers and never iterated values. Each declines where the
  checker's answer is out of reach: an iterable it does not model (an
  iterator method with no return annotation, an element that mentions a
  type parameter no argument is written for, or a library type not listed
  above),
  and a `for…in` over a value whose type is unknown or
  might be generic, which the checker types as `Extract<keyof T, string>`.
- **Tuple positions** are read from the tuple's own syntax beside its
  record, which keeps one type per element with the rest and optional
  markers unwrapped — a rest element's entry is the array it spreads, a
  labeled one's included. A const array literal with a spread is the
  exception: its record carries its own markers, as above. Indexing a position before any rest reads that
  element; from a rest on, any position could hold any of the rest's
  elements or any element after it, so it reads their union. A spread tuple
  in a tuple type — `...[A, B]` — the checker flattens into fixed
  positions, and so does the walk where the tuple is written there:
  `[1, ...[2, 3]]` is recorded as `[1, 2, 3]`, with its own markers
  since its positions are no longer its syntax's, read-only where the
  outer tuple is and not where the one spread is. So it is where the
  tuple is spread by a name for one,
  `[1, ...Rest]` for `type Rest = [2, 3]`, through a name for the
  name and through a generic alias with its arguments: `#spreadTuple()`
  follows the name as `#aliasedType()` does, and where it comes to an
  alias the declaration pass has not reached it declares it first with
  `#declaredAhead()`, since an alias is settled by its own syntax
  wherever in the file it is written. An alias that spreads itself,
  `type Loop = [1, ...Loop]`, finds itself being declared: it stays a
  name there and is remembered in `#spreadUndeclared`, so no tuple
  that spreads it afterwards takes its elements, which are not what it
  writes — the checker reads the spread as `any`. A union of tuples
  spread in, written there or behind a name, makes a tuple for each
  tuple it holds: `[1, ...U]`, for `type U = [2] | [3, 4]`, is the
  union `[1, 2] | [1, 3, 4]`, each a record of its own on the
  tuple's node, and two unions make a tuple for each pair, the first
  union's turning slowest, with a tuple two pairs make held once.
  An array in the union counts as the tuple that is a rest of it and
  nothing else, `[...string[]]`, a record `#spreadTuples()` makes for
  it on the rest element's node — of the array a read-only one is
  read-only of, as the checker spreads it — so
  `[1, ...([2] | string[])]` is `[1, 2] | [1, ...string[]]`. An
  array behind a name is spread as the array, alone or in a union:
  `[1, ...A]`, for `type A = string[]`, is `[1, ...string[]]`, which
  `#spreadArray()` reads through the names `#spreadTuple()` does.
  An interface or a class that extends an array spreads as that
  array too: `[0, ...Strs]`, for an
  `interface Strs extends Array<string> {}`, is `[0, ...string[]]`,
  and one that extends `ReadonlyArray` spreads the same. `#arrayBase()`
  answers only where the name has one declaration, which is declared
  before the tuple, extends the library's array first, and writes
  no index signature of its own — the checker reads the elements
  from that signature where there is one. An interface may name more
  bases after the array, `extends Array<string>, Iterable<string>`:
  the checker takes the index, and every member the array has, from
  the first base that has it, so what follows the array changes
  nothing, where an array that follows another base has no answer.
  The array may be
  the base of its base, `interface Sub extends Strs {}`, where each
  interface on the way is such a declaration. One on the way may
  take type parameters where the one below it gives an argument for
  each: `[0, ...Over]`, for an `interface Over extends G<number> {}`
  over an `interface G<T> extends Array<T> {}`, is
  `[0, ...number[]]`, the elements being what `#instantiate()` makes
  of them with the arguments in place. The name spread may be given
  the arguments itself: `[0, ...G<number>]` is `[0, ...number[]]`,
  `#spreadArray()` handing `#arrayBase()` the declaration and what
  the reference gives it. A type parameter left without an argument
  takes its default, which may name one before it: `[0, ...D]`, for
  an `interface D<T = string> extends Array<T> {}`, is
  `[0, ...string[]]`. One with neither has no answer.
  A tuple whose rest element spreads a type parameter is laid
  out when the parameter is replaced: `Wrap<[1, 2]>`, for a
  `type Wrap<T extends unknown[]> = [0, ...T]`, is `[0, 1, 2]`, and so
  is the member of a class or an interface read through its
  arguments. `#instantiate()` hands such a tuple to `#respread()`,
  which writes the argument's elements in the rest's place with
  markers of their own, and a member of the alias — its `length`, a
  position — is read on the tuple its arguments make rather than on
  the one it declares. An argument that is a union of tuples makes
  a tuple of each, as a union written into the spread does:
  `Wrap<[1] | [2, 3]>` is `[0, 1] | [0, 2, 3]`, and two such
  spreads make a tuple for each pair. `#respread()` lays out one
  constituent at a time and hands the tuples to `#union()`, and
  `#isTupleUnion()` is what sends a member read to that union. An
  element the argument may leave out stays one that may be left out:
  `Wrap<[1, 2?]>` is `[0, 1, 2?]`, with a `length` of `2 | 3`. An
  array in the union is spread as it is, beside the tuples:
  `Wrap<[1] | string[]>` is `[0, 1] | [0, ...string[]]`. An
  argument that is an interface or a class that extends an array is
  spread as that array, on the terms a rest element that names one
  is: `Wrap<Strs>`, for an `interface Strs extends Array<string> {}`,
  is `[0, ...string[]]`, which `#extendedElement()` reads for both. It
  is left with the spread in place where a union holds anything but
  tuples and arrays, a read-only array among them, or where the
  elements make an order the checker lays out
  again, as an element that has to be there does after one that may
  be left out.
  Fixed elements may follow the rest in each tuple, so
  `[...([2] | string[]), 1]` is `[2, 1] | [...string[], 1]`.
  `#spreadTuples()` reads the union's constituents as `#union()`
  does and each through `#spreadTuple()`, and `#spreadRows()` lays
  the tuples out, up to `TUPLE_SPREAD_ROWS` of them. The union lists
  them in the order they are written in, where the checker lists them
  in the order it first made each, so a tuple the program writes
  earlier on its own comes first there. It is left as written,
  and indexing from the spread on claims nothing, where the name
  stands for anything but a tuple or a union of them, where there
  would be more tuples than that,
  and where the elements come in an order no tuple is written in — a
  required element after an optional one, a second rest element, an
  optional one after a rest — which the checker lays out again. Such
  a tuple has no `length` either: `#tupleLength()` answers `number`
  only for a rest element that is an array, since a rest of a tuple
  left as written, or of a type parameter, is as many elements as
  what it stands for has. A
  position past the end of a tuple is not read at all, on the tuple
  or in a union with a longer one, where the checker has
  `undefined`. A rest element that spreads a type query is read
  where the query names a constant the file writes as a tuple of
  literals, `[0, ...typeof t]` for a `const t = [1, 2] as const`:
  `#constTuple()` makes the read-only tuple from the declaration's
  own syntax, since a tuple type is converted before the expression
  pass has typed any initializer, and `#restType()` hands it to the
  spread in place of the deferred query. The elements have to be
  strings, whole numbers written in decimal digits, `true`, `false`,
  or `null`, with no annotation on the constant. A query has the
  type its name is narrowed to where the query stands, so the
  constant has to be one nothing narrows: `#isPlainRead()` scans the
  node records once for the identifiers that are the name of a type
  query, the object of a member read, or what a spread spreads, and
  a constant read anywhere else, as an argument or an operand, is
  left as written. No other query is read as its type this way, in
  a spread or out of one.
- **Optionality admits `undefined`**: `x?: T` on a parameter binds
  `T | undefined` — the argument may simply be absent — and reading an
  optional member or an optional tuple element produces `T | undefined`
  the same way. These are the checker's answers under `strict`; without it
  the checker leaves `undefined` out, so this errs toward possibly
  nullish.
- **Names are not expressions**: a non-computed member key, a module
  declaration's name literal, and the identifiers of a type-only export
  record nothing, and the expression pass never descends into type-context
  subtrees — annotations, generic parameter lists, type arguments, heritage
  clauses — where an identifier names a type, not a value.
- **Operators**: comparisons, `in`, `instanceof`, `!`, `delete` are
  `boolean`; `typeof` is `string`; `void` is `undefined`; unary `+` is
  `number` always (a bigint operand throws at runtime). A sign written
  directly on a numeric literal makes a literal, as it does for the
  checker: `-1` is the literal `-1`, `+1` the literal `1`, and `-1n` the
  literal `-1n`. White space may stand between the two and nothing else,
  so `-(1)` is a `number`. `+` concatenates when
  either side is string-like, and claims nothing when either side is unknown
  and neither is string-like. Other arithmetic claims nothing when **both**
  operands are unknown — they could both be bigints. `&&`, `||`, and `??`
  are the union of the right operand and what the left one can pass on:
  `??` passes on no `null`, `undefined`, or `void`, `||` no constituent
  that is never true, and `&&` none that is never false. A constituent
  whose values go either way stays whole, so a `string` under `&&` is a
  `string` where the checker has `""`.
- **`await`** unwraps a library `Promise`/`PromiseLike` reference to its
  first type argument, distributes over unions, passes `any`/`unknown` and
  non-thenables through. An object type on which a `then` is found — its
  own, or one inherited, as by a class that extends `Promise` — is given
  no type: what it awaits to is read off that `then`, and
  `getAwaitedTypeId()` answers it where it can.
- **Optional chaining** is followed along the chain. A link written `?.`
  whose object may be `null` or `undefined` — or is of unknown type —
  marks the chain as one that may stop short, and from there every link
  to the chain's end produces `undefined` beside its own type, written
  `?.` or not: `a?.b.c` ends in `undefined` as surely as `a?.b` does.
  A `?.` on an object that can be neither adds nothing. An argument, a
  computed key and a chain in parentheses are not links of the chain
  around them.
- **A read or a call on a value that may be `null` or `undefined`** acts
  on the rest of its type, so `o.a?.b` reads `b` off what `a` is when it
  is there. Without a `?.` the checker rejects such a read unless the
  value was narrowed first, and answers with this same type when it does
  reject it, so the plain form is read the same way.
- **Destructuring** binds each name a pattern declares to the type the
  pattern reads it from. The type destructured is the pattern's own
  annotation, else the initializer's, else what a `for…of` head iterates;
  a destructured parameter's is its annotation, bound in the expression
  pass so the annotation may name a type declared further down. An object
  pattern's property reads the member of its name, exactly as `p.a`
  does — an optional member comes with `undefined` — and a nested
  pattern destructures what its position reads. Nothing is widened: a
  member's type is one the program stated, which the checker keeps on a
  `let` too. An array pattern reads a tuple position by position and
  gives every position of anything else the one type iterating it yields
  — an array's element, a `Map`'s `[K, V]`, a string's characters —
  which is the checker's answer without `noUncheckedIndexedAccess`. What
  a rest element collects from a mutable array is that array's type. A
  default takes the place of `undefined`: a name whose position can
  never be `undefined` keeps the position's type, and one whose position
  can be loses `undefined` and gains the default's type — as written for
  a `const`, widened for a binding that can be assigned — when the
  default is a primitive.

    A rest element binds what is left. In an object pattern that is an
    object type holding the members no property took, none of them
    `readonly` any more, when the type destructured is an exact type
    literal with no accessor — the one object type whose members are stated
    in full and for good; an interface or a class instance leaves it
    untyped. In an array pattern it is the array's own type, a mutable array
    made for a readonly one, or for a tuple the tuple of the positions from
    the rest element on. A computed key reads a member when it is a literal
    written in the brackets or a name bound to one literal; any other
    computed key binds nothing, and leaves a rest element after it untyped.

    An array literal under an array pattern is a tuple to the checker,
    wherever in the initializer the literal sits. One destructured
    directly — by a declaration's pattern, or by the pattern an `=`
    assigns to — is recorded as that tuple: each element widened on its
    own unless an assertion produced it, a hole `undefined`, a spread of a
    tuple its elements and a spread of an array a rest element, and a
    literal inside it a tuple too where the pattern has a pattern at its
    position. A pattern with no position to read, `[]` or `[...rest]`,
    asks for an array and gets one, and so does a literal with an element
    of unknown type. The names are bound from the positions as the
    literal is typed, and a rest element from the tuple.

    The pattern's context is handed on as the checker hands it: to both
    branches of `?:`, the right operand of `&&`, the last of a comma's,
    what `!` asserts, and under an object pattern the value an object
    literal writes for each property a pattern reads. The right operand
    of `||` and `??` is read by the type of the left one instead, so a
    literal there is a tuple only where that type has a tuple in it —
    decided once the left operand is typed. `satisfies` hands nothing
    on. An array pattern binds from a tuple the context made behind one
    of those expressions, and from a union of tuples position by
    position, `undefined` standing in for a tuple that ends before the
    position; over an array behind one of them it still binds nothing.

- **A member read through a union** is the union of what each
  constituent declares for the name — an optional member with
  `undefined` — and nothing as soon as one constituent declares nothing
  for it.
- **A member read through an intersection** is the intersection of what
  its constituents declare for the name, reduced as a written one is, from
  as many of them as declare anything: `({ k: string } & { j: number }).k`
  is `string`. A constituent that says nothing — a primitive behind a
  brand, an imported type — only fails to narrow the answer.
- **An index signature** answers for a name no member has: `rec.foo` on
  `{ [k: string]: number }` is `number`, with no `undefined` added —
  the checker's answer without `noUncheckedIndexedAccess`. Named members
  come first, the type's own and its bases', and the seven names every
  object has from `Object.prototype` are never read this way. A name that
  spells an index is covered by a number signature before a string one. A
  signature is recorded only when its key is written `string` or
  `number`; one in a class body counts as one in an interface does, and
  a `static` one answers for a name read off the class itself — any name
  but the handful a function has of its own, `name` and `prototype`
  among them. A signature written `readonly` carries `TMF_READONLY`
  beside its key's flag, as a named member does. A signature of a type
  another buffer declares is read where it is declared, in the type's
  own record or a base's, and rewritten for the reference's type
  arguments as a member is: `words[i]` on an `Int32Array` is `number`,
  `found[0]` on a `RegExpMatchArray` is `string` through the `Array` it
  extends, and `list[i]` on an `ArrayLike<Date>` is `Date`. A type
  declared in parts — a class beside an interface, a global of two
  scripts — is not read this way, and neither is a key no signature
  covers: `words[s]` for a `string`, `words[-1]`.
- **A computed read** is typed from its key. A key of one string or number
  literal type names a member, so `o["a"]` is `o.a` and `tuple["0"]` is
  its first element; a key of type `string` or `number` is read through
  an index signature; a tuple is read by position through a number
  literal, and an array by element through anything that is neither a
  string nor a symbol. A key written as a well-known symbol,
  `made[Symbol.iterator]`, names the member declared under it: it is
  looked up on the list a type keeps of what its member run leaves out,
  through a reference's target with the reference's type arguments, a
  type parameter's constraint, and the bases of a class or an interface.
  A primitive is read from the library's record of its boxed interface,
  and a reference to a type another buffer declares — an array is one,
  to the library's `Array` — from that buffer's list, with the
  reference's type arguments standing in and through the bases written
  there. A union is the union of what every constituent has, and
  nothing where one has none. A read from another buffer is declined
  where that record is not all there is: a type merged from several
  declarations, a library interface a globals buffer adds to, and a
  global the file itself declares again, at its top level or in
  `declare global`. A tuple is read as the `Array`, or the
  `ReadonlyArray`, of the union of its elements, as a member under a
  name is. An intersection has what any constituent has, and the
  intersection of them where several do; a constituent with no answer
  has to be one `#lacksSymbolMembers()` knows to declare none — a
  class, an interface, or a type literal of this file with no list of
  its own, no index signature, and bases that are the same — since
  "not known" is not "not there". An object literal's member is read
  off the list its record keeps. A symbol the file made is a key the
  same way, `o[key]`, for a member this file declares. A type of
  the library has none under it, and a type of another file has one
  only under [a symbol that file made and this one
  imports](#a-symbol-another-file-made); a read that finds no member
  goes on to be read as any other computed key is. A
  static member is read off the class itself, `Made[Symbol.hasInstance]`,
  from the list its constructor keeps and from those of the classes of
  this file it extends. A class that extends one of the standard
  library's, `class Arr extends Array<number>`, has for a base
  constructor the interface that types the library's value of that
  name, `ArrayConstructor`, so `Arr[Symbol.species]` is read from
  that interface in the library's buffer by
  `#libraryStaticSymbol()` — and where the interface is known to
  declare no such member, `ErrorConstructor` for
  `Sub[Symbol.hasInstance]`, from `Function`. Known means
  `#foreignLacksSymbols()`: nothing adds to the interface, it has no
  index signature, and its record leaves out its call and construct
  signatures alone. A class is a function too, so one with no such
  member has `Function`'s, `Plain[Symbol.hasInstance]`, read from the
  library's buffer once the class and every class it extends are known
  to declare none: `#openStatics` holds the classes that are not, one
  with a static member under a key the walk has no name for and one
  that extends something its record does not list. A function is not
  read so, since an assignment, `f[Symbol.hasInstance] = 1`, may give
  it a member of its own. Where no member is under
  the symbol, `#symbolIndex()` reads it by an index signature, one
  keyed by `symbol` and a string's where there is none, as the checker
  does. A member comes before a signature, so that answers only for a
  class, an interface, or a type literal of this file whose list holds
  every member under a symbol, bases and all: a base of another file, a
  key that is a union or a pattern, a call signature, or a member with
  no type each leave it unanswered. An enum, an import binding, and a
  mapped type have no type for such a read, and the checker has none
  for the first two either.
- **An arrow function with an expression body** returns that expression,
  so one with no return annotation takes the body's type as its return
  type once the expression pass has typed the body: one literal widened as
  an initializer's is, a union of literals as it stands, and the whole
  wrapped in a `Promise` of what awaiting it gives when the function is
  `async`. The signature record is patched in place, so a call typed
  earlier in the pass — from a function declared above the arrow — has
  already seen it without a return type. Such a call is typed once the
  pass is done, as the next entry says.
- **A call to a function declared further down** types the function
  first. A top-level function declaration, and a top-level `const`
  whose every initializer is a function, are noted when the pass
  starts; a call to one the pass has not reached types its statement
  there and then, as it would be typed in its place — no narrowing, no
  `this`, no class, no chain around it — so the call has the function's
  return type and so has everything worked out from it. What is typed
  ahead may read what the pass has not reached, a variable or a class
  declared between the call and the function, and then it was typed
  with something missing: such a statement is typed again in its place,
  the later records taking the earlier ones' place, and so is one left
  with no return type. Only a statement that read nothing of the kind
  stands as typed and is skipped in its place. A statement already
  being typed is not started again, and one more than eight calls deep
  is not started at all; those calls are typed late.
- **A call written before its function is typed**, where the function
  could not be typed first, is typed after the
  pass. A function's return type is worked out from its body, which the
  pass reaches in source order, so `function early() { return late(); }`
  above `const late = () => 1` types `late()` while `late` has no type
  at all, and a call to a declaration further down finds a signature
  with no return type yet. Either call is kept — with its callee's
  record, or the scope symbol of the name called — and recorded once
  every body has been typed, as what the callee turned out to return. A
  function whose one returned value is such a call was left with no
  return type for the same reason, and takes its callee's first, one
  after another until none settles. Three things are left alone: a
  callee with type parameters of its own, whose return type its
  arguments decide; a return type that holds a type parameter; and
  everything the pass derived from the call as it went by — the variable
  it initializes, a member read off it — which was derived without it.
- **A type predicate** is kept on the signature. A signature written
  `x is T` returns a `TYS_PREDICATE` record: its flags are those of the
  value a call produces — `boolean`, or `void` for `asserts` — so every
  query reads it as that value, and its data words hold the one-based
  position of the parameter it is about (`0` for `this`) and the type it
  asserts. A call through the signature records the plain `boolean` or
  `void`, and [narrows the argument](#expressions) the predicate is
  about. A predicate about a name that is no parameter of its signature
  is left as the bare value.

    A function that writes none may still be one, since the checker
    **infers** a predicate from a body that tests a parameter. The rule is
    the checker's: the function states no return type, is neither `async`
    nor a generator, and returns one value — an arrow function's body, or
    the only statement of a block — of type `boolean`; the value being
    true leaves the parameter as some `T`; and its being false leaves the
    parameter as nothing that is a `T`. That value is typed as a test, the
    way an `if` reads one, and the two sets of guards it leaves are
    compared with the parameter's type. The function is `x is T` when
    they split the type's constituents between them, each on one side
    only: `x => x !== null` over `string | null` keeps `string` and drops
    `null`, and is `x is string`. `x => !!x` is none, because `""` is
    false too and `string` is on both sides. The guards only ever move
    whole constituents, and move none they are not sure of, so a clean
    split is the checker's split. The record has no node, since nothing
    is written, and a parameter the function assigns to is passed over.

- **A template literal expression** is the string it spells when every
  substitution folds by the rules an enum member's initializer is folded
  by — literals, the operators over them, an enum's members, a `const`
  declared above it with an initializer that folds and no annotation —
  so `const t = \`a${1}\``makes`t`the type`"a1"`, and a `let`widens
it to`string`as it widens any string literal. Any other is`string`: a substitution of a boolean, a bigint, `null`, or a name
with an annotation folds nowhere in the checker either. Two cases
follow the checker's own exceptions — a template with a substitution
that spells the empty string is `string`, and so is the template a
tag is applied to. A `const`declared below the template is not read,
which the checker does read; that one is`string` here.
- **A template literal type** keeps its pattern: the text parts around
  its placeholders, escapes resolved, and the placeholders' types. One
  with no placeholder is the string literal it spells, and one pattern
  written twice is one record. A string literal is matched against a
  pattern whose placeholders are all `string` the way the checker matches
  one — it has to begin with the first part, end with the last, and hold
  the parts between in order — so `\`a${string}\` & "ab"` is `"ab"`,
  `\`a${string}\` & "xy"`is`never`, and a union drops a literal its
template already covers. A placeholder of any other type leaves the
pattern undecided, and the intersection as written — except that a
template whose every placeholder is a literal type, `boolean`, or a
  union of literals is no pattern at all: it is the union of the strings
  it spells, up to sixteen of them, with a number spelled only from plain
  digits.
- **Type operators** are evaluated where one file settles them, and
  deferred everywhere else. `keyof T` is the union of the names `T`
  declares, each a literal type — a name that spells an index is a number
  — with `string | number` for a string index signature and `number` for
  a number one, when `T` is an exact type literal, reached directly or
  through a name with no type arguments. A type literal is closed; an
  interface is not — any other declaration of it, in this file or in
  another, adds to its keys — so `keyof` an interface stays deferred, and
  so does `keyof` a class, since no record says which of its members are
  private. `T[K]` reads the key off the object
  type exactly as a computed read does, for a key that is one literal
  type, a union of them, `string`, or `number`. With any other key — a type parameter, above all — or an object type that is itself a type parameter, which is not read as its constraint, it is a `TYS_INDEXED` record of the
  two types, which claims nothing and is read again whenever a type
  parameter in either is replaced: `Nodes[N]` is a member of `Nodes`
  once `N` is a literal. The key is replaced first and read off the
  object as written, so an object with a thousand members is not
  rewritten to read one. An alias that is such a read, or is one of
  its own parameters, declares no member of its own, and a member is
  read off what its arguments make it. `unique symbol` is a symbol type
  of its declaration's own. So is a `const` initialized with a call of the global
  `Symbol` or `Symbol.for`, as the checker reads one. Either is a plain
  `symbol` wherever else it is kept: in another name, `const` or not,
  and in an array literal.
- **A member read through a reference with type arguments** takes them.
  The type the declaration states for the member is rewritten with each
  of the declaration's type parameters replaced by the argument written
  for it, or by the parameter's default — which may name an earlier
  parameter — where none is written: with `interface Box<T> { value: T;
list: T[] }`, `Box<string>`'s `value` is `string` and its `list` is
  `string[]`. The rewrite reaches into unions, intersections, the
  arguments of a reference, a tuple's elements, the members of an object
  type, and a function's parameters and return type — every signature of
  an overloaded one, and what a type predicate asserts — and writes a new
  record only for what it changed. So a method called through the
  reference returns what its arguments make of its return type:
  `Box<string>`'s `get(): T` returns `string`, and an overload is chosen
  among the rewritten signatures. A function's own type parameters are
  not the declaration's and stay as written, unless a constraint or a
  default of one names a parameter being replaced: `then<R = T>()` read
  through `P<string>` gets a new `R` whose default is `string`, and the
  signature is rewritten to name it, so `p.then()` is a `P<string>`. The
  new parameters are named in the type index, since the function's node
  still declares the old ones. A parameter with neither an argument
  nor a default leaves a member that mentions it untyped. The same holds
  for a generic alias of an object type, for an index signature, for a
  base a class or an interface extends with arguments — `class D extends
C<string>` — and for `new C<string>()`, which is recorded as the
  reference `C<string>` rather than as the class's instance type.
  `new` of a generic class that writes no type arguments is a reference
  too, with the arguments its constructor's arguments say: `new G(1)` is
  `G<number>` for `constructor(x?: T)`, and `new G()` is `G<unknown>`.
  They are inferred as a call's are, with a literal always widened or
  left unknown, since the class's type parameter is never the whole of
  what `new` produces. An argument that could not be inferred is
  `TYPE_NONE` in the reference's argument pool, and a member that
  mentions it is untyped. A class with several constructor signatures,
  or with none of its own and a base whose constructor would have to be
  read, has every argument unknown. An
  interface declared twice declares its parameters twice, and each list
  takes the same arguments.
- **`await`, `?.` and `!` read through an alias.** With
  `type PN = Promise<number>`, `await pn` is `number`; with
  `type MO = O | null`, `mo!` is `O` and `mo?.a` is the member's type
  beside `undefined`. An alias of a union that has nothing to await, or
  nothing to lose, stays the name.
- **A reference to a generic alias carries what its arguments make of
  the alias.** A reference with type arguments to an alias this file
  declares has, in `TY_DATA1`, the alias's target with each type parameter
  replaced by the argument written for it, or by the parameter's default:
  `Maybe<string>`, with `type Maybe<T> = T | undefined`, carries
  `string | undefined`. It is worked out once for each list of arguments.
  Everything that reads through a plain alias reads through it: a call
  through `Fn<string>`, a `for…of` over `L<string>`, a union or an
  intersection that names it, and `Types`' `resolveTypeId()`, so every
  predicate answers for the value. An alias that names itself —
  `type Tree<T> = { kids: Tree<T>[] }` — is not applied inside its own
  declaration, and is applied afresh wherever a rewrite gives such a
  reference new arguments. A reference to a class or an interface carries
  nothing there: its members are rewritten as they are read.
- **A generic alias named alone carries what its defaults make of it.**
  With `type Fn<E = object> = (name: string) => E`, the reference `Fn`
  has no arguments in `TY_DATA0` and the alias's target with `E` an
  `object` in `TY_DATA1`, and is read through as a reference with
  arguments is — in the walk, by `resolveTypeId()`, and when another
  file brings the reference in, which is what keeps a type parameter of
  one file out of the next. An alias with a parameter that has no
  default carries nothing, and neither does a reference to a class or an
  interface: a call through `Simple`, for
  `interface Simple<E = object> { (name: string): Coll<E> }`, has the
  signature rewritten as it is read, and returns a `Coll<object>`.
- **A type rewritten for a name's own arguments keeps what it can.**
  Where the rewrite is for the arguments and defaults of the name the
  type is read through — a generic alias applied, a member or a
  signature read through a reference — an object type keeps a member
  whose type cannot be rewritten, as a member of no known type, where
  it would otherwise make the whole type unknown: one conditional type
  among an interface's members does not cost the rest. A rewrite that
  infers — a call settling its own type parameters — still gives up,
  since a parameter not yet settled is not a member of no type.
- **Type arguments written on a call** stand in for the signature's own
  type parameters in what the call returns: with `function id<T>(x: T):
T`, `id<string>("a")` is `string`. A parameter the call writes no
  argument for takes its default. This holds for a call through one
  signature; an overloaded callee is still left to the checker when the
  call writes type arguments.
- **A call's type arguments are inferred from its arguments** when it
  writes none and the signature it goes through — the one signature, or
  the overload chosen — has type parameters of its own that its return
  type mentions. Each parameter's type is matched against its argument's
  part for part: a type parameter on its own takes the whole argument;
  beside `undefined` or `null` it takes what is left of the argument
  without them; and inside an array, a tuple of fixed length, a reference
  of the same name, a function's return type, or an object type's member,
  it is read from the same place in the argument. A rest parameter's
  element is matched against each argument it collects. So with
  `function id<T>(x: T): T` and `declare function first<T>(xs: T[]): T`,
  `id(s)` and `first([s])` are `string` for a `string` `s`.

    The inference is deliberately narrow. Every argument that bears on a
    type parameter has to say the same type, or nothing is inferred — the
    checker would look for a common supertype. Nothing is read from a
    parameter of a function argument that states its type, from an
    intersection, from a spread argument, or through a subclass. A type
    parameter no argument bears on takes its default, then its constraint,
    then `unknown`. A literal type follows the checker's rule: it is kept
    when the return type is the type parameter itself or a union holding
    it, when it was read from inside a type, or when the constraint is a
    primitive, and is otherwise widened — which the checker does only to a
    literal type that came from a literal expression, so here it is done
    only when the argument _is_ a literal expression, and any other leaves
    the type parameter unknown. Whenever a type parameter the return type
    mentions is left unknown, the call records nothing: it never returns
    the callee's own type parameter. A return type that is an indexed
    access, `T[K]`, is read once both are known.

    A signature read from another buffer has no parameter list to read,
    and is matched by its [parameter markers](#what-the-record-does-not-hold)
    instead, which say which parameter is a rest and whether the first is
    `this`. Two shapes a library callback returns are matched beyond the
    rules above. A type parameter beside its own promise,
    `T | PromiseLike<T>`, takes a promise's argument, one level of it,
    and anything certain not to be a promise — a primitive, an array, a
    tuple — as itself. A type parameter beside an array of itself,
    `U | readonly U[]`, takes an array's element and a primitive as
    itself. A default or a constraint that still names a type parameter
    of another declaration — `then<R = T>()` called inside the class of
    `T`, or read through a reference whose argument is not known — is not
    a fallback: the `T` there names nothing at the call, and the call
    records nothing.

- **A function written as an argument takes its parameters' types from
  the signature it is passed to.** In `names.map(x => x.length)`, `map`
  passes its callback a `string`, so `x` is one, the body is a `number`,
  and the call is a `number[]`. The function is typed after every other
  argument of the call. The signature's own type parameters stand as what
  those arguments say they are, so with
  `declare function pick<T>(v: T, f: (x: T) => void): T`, `x` in
  `pick(1, x => {})` is a `number`; a type parameter a callback's
  parameter is typed by is settled then, and a literal it settled on is
  widened even when the return type is the type parameter itself, as the
  checker widens it.

    A parameter is given a type only where the answer is certain. It has
    to state no type. The parameter the function is passed to has to be
    one function type, once `null` and `undefined` are set aside, or a
    union of function types that take the same parameters the same way,
    whatever they return: not an overloaded one, not one with type
    parameters of its own. Its type there must mention no type parameter
    that is still unknown.

    Each way of writing a parameter takes what the signature passes at
    its position:

    - a **plain name** takes the type as it is, and a name past a rest
      parameter of the signature takes the rest's element;
    - a name with a **default**, `(x = 1) => …`, takes it with
      `undefined` removed, which the default stands in for;
    - a **destructuring pattern** binds its names from it as it would
      from an annotation, when the function is typed;
    - a **rest** of the function's own takes a tuple of everything from
      its position on, when each of those is a parameter the signature
      always passes, or the array a rest parameter of the signature
      collects;
    - **`this`**, inside a function expression that declares none, is
      what the signature writes as its `this` parameter. An arrow
      function has the `this` around it and takes nothing.

    A function waits to be typed this way when one of its parameters
    states no type, or when it is a function expression whose body reads
    a `this` it does not declare.

    A function that must be passed more than the function type passes is
    typed by none of it, as the checker leaves it: every parameter of
    `(a, b, c) => {}` is unknown where two are passed, unless the type
    collects the rest. A parameter that may be left out — one with a
    `?`, a default, a rest — does not count.

    **A function written where a function type is stated is typed the
    same way,** with no signature around it and so no type parameters to
    settle. Four places state one: the annotation of a variable the
    function is the value of, `const on: Handler = e => {}`; the
    annotation of a class field; the target of a plain `=`, by what a
    name or a property is declared to hold, `inst.check = payload => {}`;
    and the type of an `as` or a `satisfies` the function is the operand
    of. The stated type has to be one function type in the same sense,
    or an object type with one call signature, which states the
    signature: `interface Listener { (event: Event): void }`. A
    signature that still names a type parameter of the type it was read
    off — `Listener` written bare for an
    `interface Listener<T = Event>` — gives nothing.

    **What a function returns is a fifth place.** A function written as
    the value of a `return`, or as the expression body of an arrow
    function, is typed by what the function around it is to return: the
    return type that function states, `function make(): Handler`, or
    the return type of the function type stated for it, as in
    `const make: () => Handler = () => e => {}`. Each function given a
    type this way says what the next one in is to return, so every
    parameter of `a => b => c => {}` is typed by a curried type. An
    `async` function and a generator give nothing: what either returns
    is not what its return type says.

    **A function written in an object literal is typed by the type
    stated for the literal,** at each of those places: the member the
    type declares under the property's name says what the function is
    passed, for a property whose value is a function and for a method
    alike, and a literal written as a member is read the same way. So
    `e` in `const o: Options = { on(e) {} }` is what `Options` says
    `on` is passed. A computed key, a getter, a setter, and a spread
    are not read.

    A literal written as an argument is read by the parameter it is
    passed to, where the call goes through one signature. That
    signature's own type parameters are what the call writes them as,
    and otherwise are not settled when the literal is read, so a
    parameter whose type mentions one is given no type. Through
    overloads, and past a rest parameter, the literal is read as it was
    before.

    **The literal's own members settle a type parameter first,** as the
    checker's do before it types the functions beside them:
    `define({ type: "a", build(group) {} })`, where
    `define<N extends string>` takes a `{ type: N }`, makes `N` an
    `"a"`, and `group` what `build` takes of one. Only a string or a
    number written for a member declared as the parameter itself says
    so, and only when nothing else bears on the parameter: no other
    parameter of the signature may hold it, and neither may any other
    member the literal writes — but a function whose own parameters
    state no type and no default says something only through what it
    returns, and an indexed access type read by the parameter,
    `Nodes[N]`, is nothing an argument is matched against. A spread, a
    computed key, and a member the type does not declare leave the
    parameter unsaid. The literal stays one where the parameter's
    constraint is its primitive or holds it, is widened where there is
    no constraint, and says nothing under any other constraint.

    A default of a parameter and an element of an array literal are not
    read this way.

    Through overloads, the arguments typed first rule signatures out. When
    one is left standing, the call goes through it or is an error, and the
    function is typed from it as from any one signature. When several are
    left, the function's parameters are given types only if every one of
    those signatures passes it the same: `find` and `filter` each have
    two signatures that differ in what the callback returns and not in
    what it is passed.

    When they pass it different things, the checker's own order decides.
    It tries signatures in turn, and a function with untyped parameters
    takes their types from the first signature the other arguments fit —
    and keeps them, whichever signature the call ends up going through.
    So when the first signature left standing certainly takes every
    argument that is no such function, the function is typed from it.
    The call then goes through that signature if what the function
    returns certainly fits what the signature asks it to return: the same
    type, a literal of the primitive asked for, or anything where `void`,
    `any`, or `unknown` is asked. `n.reduce((acc, x) => acc + x, 0)` is
    a `number` this way: `0` fits the signature that takes an initial
    value of the element type, the function is passed two numbers, and
    it returns one. When the return is not certain to fit, a later
    signature might be the one, and the call records nothing; the
    parameters keep the types they were given, as they do for the
    checker.

    Two more things rule a signature out for certain, and `reduce`
    leans on both: an object — an array, a function, an object type
    written out — is never taken by a parameter made only of primitives,
    and a value is never taken by an object type that lists a member its
    library interface has none of: `{ id: number }` takes no number,
    since `Number` has no `id`, and no `Map` either. The interface is
    the one a primitive is boxed as, or the one a library object is
    named by when it extends nothing.

    Type arguments written on the call rule signatures out by how many
    there are: a signature has to declare at least that many type
    parameters, with a default for each one past them. Its arguments are
    then not weighed, since its type parameters are no longer its to
    infer, so the call is answered when one signature is left.

    Two arguments that say different things of one type parameter are
    reconciled in three cases: one type written twice is one type; a
    literal and the primitive it is one of are the primitive; and two
    literals of one primitive are the primitive, unless the return type
    hands the parameter straight back, where the checker keeps a union
    of the literals and nothing is recorded.

- **A mutable binding keeps a literal type it takes from an annotated
  name.** A `let` or a `var` widens the literal type of its initializer,
  as the checker widens one that came from a literal expression. One
  that came from a declaration does not widen, so with
  `declare const lit: "a"`, `let y = lit` makes `y` the type `"a"`. Only
  the certain case is read this way: an initializer that is a name with
  one declaration, written with a type annotation. A literal type that
  reaches a `let` any other way — through a member, a call, a `const`
  initialized with `as const` — is still widened, which is wider than
  the checker and never wrong.
- **A tagged template** is what its tag returns, when the tag is one
  function, or an overloaded one whose signatures all return the same
  type. Type arguments written after the tag stand in for the tag's own
  type parameters. None are inferred from the template, so a tag whose
  return type mentions a type parameter the template does not write
  leaves the template untyped.
- **A member read through a type parameter** is read through its
  constraint: in `function f<T extends Box<string>>(t: T)`, `t.value` is
  `string`, and an index signature the constraint declares answers a
  computed key. A parameter with no constraint has no member.
- **The `this` type** is a type parameter of the class or interface that
  writes it: a record with `TYF_TYPE_PARAMETER`, a symbol named `this`,
  and the declaration's own type as its constraint, one record for every
  `this` the declaration writes. A member read through a value has each
  `this` type in it replaced by the type of that value, by the same
  rewrite a type argument goes through: with `class A { self(): this }`
  and `class B extends A`, `new B().self()` is `B`. Read through the
  `this` of the code being typed, it stays `this`. A `this` type written
  outside a class or an interface, in a type literal nested in one, or in
  an annotation inside a method's body is deferred. A function that
  declares a `this` parameter, `function f(this: Window)`, has the
  type written for it as its `this`, whatever is around the function, and
  an arrow function inside it has the same. The _expression_
  `this` is the same type: in a class's own methods and field
  initializers it is recorded as the class's `this` type, the record its
  members wrote or one made for a class that wrote none, constrained to
  the instance type. So `m() { return this; }` returns `this`, and a
  call through a `B` that extends the class is a `B`. A member is read
  off it, it is iterated, and its nullability is judged through the
  constraint, as for any type parameter. In a static member `this` is
  still the constructor type, and in a function of its own it is whatever
  that function was given.
- **Whatever is read off an `any` is `any`.** A member of a value typed
  `any`, by a name or by any key, is `any`; so is a call of one, `new`
  of one, and a template it tags, whatever the arguments are, and they
  are typed all the same. It holds through a name for `any` and for a
  name bound by destructuring one. That is the checker's rule, and it is
  safe for the same reason an `any` already is: no predicate answers
  `true` for it, so the record says only that the program gave up its
  types here. A value nothing is known of is a different thing: a read
  off an undeclared name records nothing.
- **A call through a union of functions** returns the union of what each
  constituent returns, when every one of them is a single signature with a
  return type; an overloaded constituent, or one with none, leaves the
  call untyped.
- **A call through a named function type** is typed as a call through
  the type the name stands for: with `type Fn = () => string`, a callee
  typed `Fn` returns `string`. `new` follows a name for a constructor
  type the same way. A name with type arguments is not followed.
- **A parameter with a default and no annotation** takes the default's
  type, widened as an initializer's is: in `function f(x = 1)`, `x` is
  `number`. The parameters are typed in order before the body, so a
  default may read the parameters before it. The type is written into
  the signature's record as well, in the place the declaration pass left
  empty for the parameter, so the function renders `(number) => void`
  and a call weighs the parameter as an optional `number`; a call typed
  before the function is still sees the place empty. This holds
  only for a function nothing around it gives a type to: a declaration,
  a class's method, the initializer of a declaration or a field with no
  annotation, a method of an object literal that is one. Any other
  function expression — a callback, a property of an annotated object —
  takes its parameters' types from where it is written, and its defaults
  bind nothing.
- **A class field with no annotation** has its initializer's type:
  widened, unless the field is `readonly` or an assertion stated the
  type. The member is declared with no type, and the expression pass
  writes the type into its record when it types the initializer; a class
  body's fields are typed ahead of its methods for that reason, so a
  method written above a field still reads it. A parameter property with
  a default and no annotation is filled in the same way when its
  constructor is typed. Code typed before the class is — a function
  declared above it — reads the member while it still has no type.
- **Parameter properties** are instance members: `constructor(readonly
x: string)` adds `x` to the class's member run where the constructor
  stands, typed by the parameter's annotation, optional when the parameter
  is and readonly when it says so.
- **Static members** are the member run of the class's constructor type,
  read exactly as an instance member is: `A.make()` is the return type
  `make` is annotated with. A static member is inherited through the base
  class's _constructor_, which the walk finds from the base instance type
  heritage records. A class that extends one of the standard library's,
  `class Arr extends Array<number>`, has for a base constructor the
  value the library declares under that name, so a static member no
  class of the file declares is read off that value as it is read off
  the library's class itself: `Arr.from` is `Array.from`, with
  whatever a script given adds to `ArrayConstructor`. A computed
  static key has no record. A class is a function too, and what
  that gives it is read: `Sub.prototype` is the class's
  instances, the extending class's own and never a base's, with
  `any` for each type parameter the class has, `Box<any>` for a
  `class Box<T>` — a reference made for the read, and only for a
  class declared at the top level of the file, since a class inside a
  generic function or class is named with that one's parameters too
  and a class expression by what it is assigned to — and `Sub.name`
  and `Sub.length` are `Function`'s, a `string` and a `number` read
  from the library's buffer, where the class extends nothing. A class
  that extends asks its bases in turn, so a base's `static length` is
  found first and a chain of the file's classes ends at `Function`;
  one that extends a class of the library, of another file, or a call
  is not answered, since what that base's constructor declares under
  the name is not compared. None of the three is answered where a
  static member may be under the name unseen: a class in
  `#openStatics`, and one a namespace merges with, which may export
  it. Any other name `Function` declares — `toString`, `caller`,
  `arguments` — is read from the library's buffer too, where the
  class and every class it extends is the file's own with every
  static member named, so that no class on the way can have the name.
  A name `Function` does not declare is asked of `Object` next, as
  the checker asks it: `Plain.hasOwnProperty`, `Plain.valueOf()`,
  `Plain.constructor`. `#functionMember()` reads both, and reads
  neither where a script given declares `Function` or `Object`.
  Not `bind`, `call`, or `apply`, which the checker types by
  whether it was asked to be strict about them: a read of one has no
  type. A call of one has, off a function the file writes, as the
  checker types it under `strictBindCallApply`, the way an optional
  member is typed as it is under `strictNullChecks`.
  `#throughFunction()` answers what the function returns for
  `f.call()` and `f.apply()`, whatever they are passed, and a copy of
  the function for `f.bind(thisArg)`, which has no name and no
  declaration to read members off. `f.bind(thisArg, a, b)` is a
  function of the parameters left, one fewer for each argument and
  whatever the arguments are, since the checker reports an argument
  that does not fit and drops its parameter all the same, and drops
  no more than there are. A rest parameter is left as it is however
  many arguments it takes up, where it is an array written in place.
  One that is a tuple is written out as the checker writes it once an
  argument is bound, a parameter for each element and an optional one
  for an element that may be left out, and each argument takes one: an
  optional parameter left before one that is not has to be given, and
  an argument too many has no type. A read-only array written in
  place is written as one that is not, as the checker writes it. A
  last element that spreads an array, `[number, ...string[]]`, is a
  rest parameter after the others, so `e.bind(null, "a")` is
  `(args_0: number, ...args: string[]) => 5` and an argument past the
  elements is one more the rest takes. A rest element with
  elements after it, `[number, ...string[], boolean]`, leaves one
  rest parameter, a tuple of what the arguments do not take:
  `m.bind(null, 1)` is `(...args: [...string[], boolean]) => 7`. An
  argument past the elements before it takes from the rest, and the
  checker then has an array of everything left, what the rest holds
  and each element after it: `m.bind(null, 1, "x")` is
  `(...args: (string | boolean)[]) => 7`. A read-only tuple is
  written out as one that is not, as the checker writes it, so
  `c.bind(null, 1)` is `(args_0: string) => 3` for a rest
  parameter typed `readonly [number, string]`, and what is left of
  one with elements after its rest is a tuple without the modifier.
  An array or a tuple behind a name, `...rest: Nums` for a
  `type Nums = number[]`, is read as what the name stands for,
  through any number of such names, where none takes type arguments
  and the last is an alias: `z.bind(null, "a")` is a function of
  `number[]`, as the checker writes it. Nor has a call a type where
  an argument is a spread. A `this`
  parameter is the first argument's to fill: it is none of the
  parameters `bind` leaves and none `call` passes, whatever the
  argument is. Of an
  overloaded function, `call` and `apply` are what the last signature
  returns, whatever is passed: the checker infers from a function
  with several signatures by its last, and selects among them only
  for a call written as one. `bind` with arguments is the last
  signature's parameters left, for the same reason, and with the
  `this` alone it is the function again with every signature it has,
  `#boundOverloads()`, where none of them has type parameters, a
  `this` parameter, or a type predicate. A function with type
  parameters is answered for the one use that gives it back as it
  is, `bind` with the `this` alone where it declares no `this`
  parameter: the copy lists the function's own type parameters, so a
  call of it infers them as a call of the function does. A type
  predicate is given back as it is there too. Any other use of one
  produces the plain value, since the checker infers what the
  function returns and what it asserts is no part of that:
  `pred.call(null, v)` is `boolean`, `pred.bind(null, v)` is
  `() => boolean`, and one that asserts produces `void`. With a
  `this` parameter every use is such a one, `bind` of the `this`
  alone too: it drops the parameter, so what comes back is no longer
  the function as it was, and `pt.bind(null)` is
  `(x: unknown) => boolean`. It is declined where the predicate is
  one signature of several. It answers
  for a function whose return type is in hand, under the conditions a
  function's other members are read by, and not where a script or the
  file adds to `CallableFunction`. A function is read
  the same way, `f.name`, `f.length`, `f.toString()`,
  `f.hasOwnProperty("a")`: a function type with a node in this file,
  which is a declaration, an expression, an arrow, a method, or a
  function type written out, so one read from another file, whose
  additions are not known here, is not answered. Nor is a function a
  namespace merges with, nor any function for a name the file assigns
  to as a member anywhere, `f.extra = 1`, since an assignment declares
  a property of a function: `#assignsMember()` scans the node records
  once for the names so assigned, and answers for every name where one
  is assigned under a computed key. An object type with a call
  signature and a constructor type are not read. No member of a library
  interface is read this way in a file that itself declares the
  interface's name, at its top level or in a `declare global` block:
  what it adds there is overloads the read would have to order.
- **`this`** is the instance type of the class around it — the record
  itself, where the checker has a `this` type constrained to it — inside
  the value of an instance member: a method, an accessor, the constructor,
  a field's initializer, and any arrow function within them. Inside the
  value of a static member, and inside a static block, it is the class's
  constructor type, whose members are the static ones. Everywhere a
  function of its own rebinds it, it is nothing: a function declaration or
  expression, a namespace body. Inside a method, an accessor, or a
  function-expression property of an object literal it is the literal's
  own type — but only for a literal with nothing around it to say what
  type it is to be, since that type is what `this` would be instead: the
  initializer of a declaration with no annotation, and a literal that is
  a property's value in one. Such a literal's members are collected
  first, its functions by their signatures, and the functions' bodies are
  typed once its record exists.
  A computed key and a decorator are evaluated outside the member, so
  `this` there is whatever it was around the class.
- **`x!`** removes the all-nullish constituents of a union; an entirely
  nullish type becomes `never`.
- **`new`** on an unresolved well-known global (`new Map()`) produces a
  library reference carrying any written type arguments.
- **`undefined`** is a global name and not a literal, so it resolves to
  nothing; it is typed `undefined` all the same, unless the program
  declares a name of its own that shadows it.
- **A block body's return type**: a function with no return annotation
  returns the union of what its `return` statements return, each typed
  where it stands, so under whatever was narrowed there. `undefined` joins
  the union when the function can also end without returning a value: it
  has a bare `return`, or its body can run off its end. One literal is
  widened as an initializer's is and a union is returned as it stands —
  `1 | "a"`, `1 | undefined` — which is where the checker stops widening
  too. A function with no `return` of a value returns `void`, or `never`
  when it is a function expression, an arrow function, or an object
  literal's method whose body certainly never ends; a declaration and a
  class's method return `void` even then, as the checker has it. An
  `async` function wraps the result in a `Promise`. Whether a body can run
  off its end is read from its shape, and only a body that certainly
  cannot — it ends in `return` or `throw`, in an `if` or a `try` whose
  every way through does, or in a loop with no test and no `break` in it —
  is taken not to, so the `undefined` is at worst one constituent too
  many: an exhaustive `switch` and a call to a function that never
  returns are not seen. A `return` whose value has no type leaves the
  whole function without one, and a generator records nothing.
- **Narrowing**: a test of a name narrows the reads of that name in the
  code that runs only when the test went one way: the branches of an `if`
  and of `?:`, the right operand of `&&` and `||`, and — when one branch
  of an `if` ends in `return`, `throw`, `break`, or `continue` — the
  statements after the `if`, to the end of their list.
  The tests read are a name on its own, a name compared with `null` or
  `undefined` by any of the four equality operators, `typeof` of a name
  compared with a string, and a name compared by `===` or `!==` with one
  value, each as written or under `!`, `&&`, and `||`. Where `a || b`
  held, a name both speak of is the union of what each leaves it, `b`
  having been read where `a` failed; the same goes for where `a && b`
  failed. What `a` says of a name or a property `b` writes ends there:
  after `typeof x === "string" && (x = 5)`, only what `b` says of `x`
  is left.

    **An assignment tested** — `name = value` wherever a name is read
    as tested — is a test of the name as the assignment leaves it: the
    type it is declared with, less what the value is certainly none of.
    That much holds whichever way the test goes, so it is said both
    where the test held and where it did not, under whatever the test
    adds. What stood before an `if` is read where its test ends, since
    the test may be what wrote the name. A compound assignment, an
    assignment to a property, and one to a name a closure writes are
    not read as tests.

    **One value** is a literal, a name declared `const` with a literal
    type, or a member of an enum. Where the name equals it, a constituent
    that is the value stays, the primitive or the enum the value is one of
    becomes the value — `s === "a"` makes a `string` `"a"` — and a
    constituent that is another value of that primitive, or a value of
    another kind altogether, goes. Where it does not, only a constituent
    that is exactly the value goes, and `boolean` loses the half compared
    with. Numbers and bigints are compared by value, however spelled.

    **`name instanceof Class`** is read for a class this file declares
    and for one the standard library does, by its global name. The
    checker sorts constituents by whether they are assignable to the
    class's instances, which is a question of members and not of names,
    so only what is certain is taken out. Where the test held, a
    primitive, `null`, and `undefined` go. An object type that certainly
    lacks a member the class requires is no instance as it stands, and
    the checker then asks the question the other way round: where the
    class is a kind of that type — one that extends it, or has every
    member it asks for — the constituent becomes the class. So it goes
    only where the class certainly lacks a member _it_ requires, and
    becomes the class otherwise: an `A | Date` tested against a `C`
    that extends `A` is a `C`. Where the test did not hold,
    the class itself and a class that extends it go. A value of type
    `unknown` is an instance where the test held.

    **An `any`** is no union and loses nothing to a test, with the two
    exceptions the checker makes. Where `typeof` held and names a
    primitive — `"string"`, `"number"`, `"bigint"`, `"boolean"`,
    `"symbol"`, `"undefined"` — it is that primitive, and where
    `instanceof` held it is the instance, unless the class is the
    library's `Object` or `Function`. Everywhere else it stays `any`.

    Where a test that held leaves no constituent at all, the checker
    does not answer `never`: it makes a type of both, `A & B` or
    `(A | B) & Record<"name", unknown>`. The walk writes no such type,
    so there the name stays what it was. That goes for `instanceof`,
    for `in`, and for a type predicate.

    **`"name" in value`** takes out, where it held, a constituent that
    certainly has no such member, and where it did not, one that has it
    and not as an optional member.

    Whether a type _certainly_ has or lacks a member is answered for an
    object type written out, a class or an interface of this file whose
    every base is one too, an array, and a library type that extends
    nothing. An
    index signature, a spread, a base out of reach, and the members every
    object has leave it open.

    **A member that tells constituents apart** narrows the name it is
    read off: `s.kind === "a"`, `r.ok`, `o.v === undefined`. Any of the
    tests above may be made of the member. The checker's rule is
    followed step for step. The member has to be a discriminant: not the
    same type in every constituent, and one value, `null`, or
    `undefined` in at least one. Its types across the constituents are
    joined, a value absorbed by the wider type beside it, and the join
    is put through the test. A constituent then stays where its own
    member may still share a value with what the test left. So with
    `{ kind: "a" } | { kind: string }`, `n.kind !== "a"` takes nothing
    out, since the join is `string` and stays `string`.

    **A call through a type predicate** is a test of the argument the
    predicate is about, when that argument is a name: `isString(x)`. The
    predicate is the one the call went through, with the signature's type
    parameters as the call settled them, and one the walk
    [inferred](#expressions) counts as much as one written. Where it
    held, a constituent that is the type asserted, or one value of it,
    stays; a wider one becomes the type asserted, where that is one value
    of it; and one that certainly shares no value with it goes. Where it
    did not, a constituent that certainly is the type asserted goes. A
    class or an interface asserted is weighed as `instanceof` weighs
    one, `any[]` takes every array, and `unknown` and `any` become the
    type asserted. An `asserts` predicate is read when the call is a
    statement of its own, and narrows the statements after it to the end
    of their list: `asserts x is T` as the predicate holding, and
    `asserts x` as `x` being true. A predicate written `this is T` is
    about what the method is called on, so a call through one is a test
    of its receiver, where that is a name or a property read:
    `box.isFull()` narrows `box`.

    **A property read** is narrowed as a name is, by every test a name
    is narrowed by, wherever it is written the same way: `o.v` inside
    `if (o.v !== null)`, `o.p` inside `if (o.p instanceof A)` or
    `if (isA(o.p))`, `this.v`, `o.n.d`, `arr[0]`. A read is such a path when it is names and literal keys off
    a name or `this`, up to six deep, and a link written `?.` is a link
    of the same path: `o.q?.r` and `o.q.r` are narrowed together. A guard's key is a
    scope symbol for a name and, above `PATH_BASE`, the index of a path,
    so everything a guard does for a name it does for a path. A path's
    narrowing ends at the first write to it, to a property it goes
    through, or to the name it starts at. Those writes are found once for
    the file, when the first property is tested: assignments, `++` and
    `--`, `delete`, and the targets of `for…in` and `for…of`. A call
    between the test and the read ends nothing, as it ends nothing for
    the checker. A function inside the guarded code does not keep a
    path's narrowing, since the property may be written before it runs.
    The type tested is the one the read was just typed as, kept for the
    last sixteen property reads: the property's own type, without the
    `undefined` a chain that may stop short adds to the read.

    **`this`** is narrowed as a name is, by every test a name is
    narrowed by. Its guard is kept with the paths, as one that starts at
    `this` and goes nowhere, so nothing writes it; there is one for each
    type `this` has, since `this` in a function of its own is another
    value, and an arrow function keeps what is said of the `this` around
    it. A class's own `this` type is weighed as the instance type it is
    constrained to, so inside `if (this instanceof B)` it is a `B`,
    where the checker has `this & B`.

    **An optional chain** that stops short is `undefined`, so a test
    that went a way `undefined` does not go proves the chain ran to its
    end, and there everything a `?.` follows is neither `null` nor
    `undefined`: `o.q` inside `if (o.q?.r !== undefined)`, inside
    `if (o.q?.r)`, and in the `else` of `if (o.q?.r == null)`; `u` inside
    `if (u?.a === "z")`. On the other side nothing is said of them. That
    is read for a property read at the end of a chain, for a call there
    — `if (o.m?.())` — and for `instanceof`. A member that tells an
    object's constituents apart is read through `?.` among the
    constituents that are not `null` or `undefined`: on the side the
    chain ran the object is whichever of them the test leaves, and on
    the other it is those and the ones the chain stops short on.

    A narrowing only takes constituents out of a union, and only ones the
    checker takes out too: a constituent goes when every value of it is of a
    kind the test rules out, and one whose kind the file does not settle — a
    type parameter, an imported type, an enum, `{}` — stays whichever way the
    test went. So a narrowed type is never narrower than the checker's, and
    is wider wherever the checker knows more. A test of truth
    also splits `boolean` into the half that passed.

    Beyond the branches of a test, a narrowing is carried four ways, each
    read from the syntax, with no flow graph:

    - **An assignment** to a name declared with a union type leaves it as
      the constituents the value assigned may be one of, from the
      statement after it to the end of its list: after `x = ""` a
      `string | null` is a `string`. So does the initializer of a name
      that states a type, `let a: string | null = "a"`. An assignment to
      a property written as a path does the same for the path, against
      the type the property is declared to hold — what its object's type
      says of it, whatever a test had narrowed the read to — so after
      `o.q = undefined` an optional `q` is `undefined`. A compound
      assignment leaves its target the type of the assignment: `??=`,
      `||=`, and `&&=` the union their operators make of the target and
      the value, the value read against the declared type the way the
      checker reads it, and `+=` and the other arithmetic ones the type
      their operators make of the target as it stands. A `boolean`
      assigned `true` or `false` is the one assigned. An assignment is
      read where its statement certainly makes it whenever it runs to its
      end — as the statement, in an operand, an argument, the object of
      a property read, or a declaration's initializer, and not in the
      right operand of `&&`, `||`, or `??`, a branch of `?:`, what
      follows a `?.`, or a function — and where the statement writes the
      target nowhere after it. It narrows the statements after its own.
    - **A loop's test** narrows its body each time round, and where no
      `break` is anywhere in the body, what follows the loop is where the
      test failed. A `do…while` narrows only what follows it.
    - **A `switch`** types a clause entered only by its own `case` where
      what is switched on equals that case's value and none before it,
      and the `default` clause where it equals none. A clause the one
      before runs on into is reached two ways, so a name there is the
      union of what its own case says and what the clause before was
      entered with — clauses with nothing between them share the union of
      theirs — and nothing is carried of a name the clause before writes. What is switched on may be
      a name, a property read, or a member that tells constituents apart,
      and `typeof` of a name or a property read, where each case is the
      string `typeof` is compared with. Under `switch (true)` each case
      is a condition instead, read as an `if`'s test is: true in its own
      clause and false for every clause after it.
    - **A join.** After an `if`, a name is what either branch left it as:
      the union of the two where both say something, and what one says
      where the other never gets there. Where one branch left it the
      type it was declared with, that is what it is, since nothing a
      name holds is outside it. What a branch leaves is the last
      thing said of the name in it that no write has ended since — an
      assignment's, a test's that left, an inner `if`'s own join — or,
      where the branch says nothing and writes nothing, what its test
      said. A branch that wrote the name and said nothing after leaves it
      open, and so does one that may stop part of the way through.

    Four things end a
    narrowing, each the way the checker ends it or sooner:
    - **A write.** The name is read as declared from the first write inside
      the guarded code on, and throughout any loop in that code that writes
      it, since the loop runs the write before the next read.
    - **A closure that writes the name**, anywhere. Such a name is never
      narrowed: the closure may run between the test and the read.
    - **A function.** A function expression or an arrow function keeps the
      narrowing of a `const` and of a parameter nothing assigns, as the
      checker does, and no other. A function declaration, which is hoisted
      above the test, keeps none, and neither does a class body or a
      namespace.
    - **Code that may never run.** The checker types unreachable code with
      nothing narrowed, so nothing is narrowed after a statement that may
      not run to its end — a jump, an `if` whose branches both leave, a
      loop with no test to fail and no `break` out of it, a `try` or a
      `switch` that ends in one of those, a call to a function declared to
      return `never` — or in the branch a test written as `true` or
      `false` rules out. Whether a statement can end is judged from its
      shape alone and errs toward "may not".

### Deprecation

A `@deprecated` JSDoc tag is the one thing the walk reads out of a comment,
in TypeScript and JavaScript files alike. Comments are not in the tree, and
the parse buffer holds them only as tokens, when tokens were asked for. So
the walk starts from the text: it searches the source for the tag, which few
files hold at all, and asks the tree what a tag is about only where it finds
one. A file without the tag pays for one search.

**Which declaration a tag marks.** For each tag the walk descends to the
innermost node whose own text holds it. That node must be a list of
statements or of members — a program, a block, a namespace's body, a class
body, an interface body, a type literal, an enum body, an object literal —
and the declaration is the next child after the tag. What lies between the
child before it, or the list's opening, and the declaration is read forward
the way the checker reads it:

- a doc comment counts from the first line break after the token before
  it, since a comment on that token's own line belongs to that token;
- of several doc comments, the last is the one whose tags are read;
- `/* */` and `//` comments in between change nothing.

The tag must be a word of its own — `@deprecatedly` is another tag — and
outside backticks. An `export` passes the mark to what it declares, and a
variable statement to its declarator when it has exactly one. Among
statements only a function, a class, a variable, an interface, a type
alias, an enum, and a namespace take the mark.

**What is deprecated.** A scope symbol is deprecated when every declaration
of it is marked and names it directly, so a parameter of a deprecated
function is not, and neither is a name a pattern binds. An overloaded
function is its signatures; the implementation is none of them. A member is
deprecated when its declaration is marked, which is `TMF_DEPRECATED`, and a
method with several signatures only when each is. An import binding is what
the other file's export record says, `EXF_DEPRECATED`, and a global the
standard library declares is what the library's buffer says.

"Every" is the rule because the checker has two answers and a lint rule
reads both: a symbol's tags are those of any of its declarations, and a
call's are those of the one signature it resolves to. With every
declaration marked, both hold.

**What is recorded.** The **deprecated uses**: the handle of every
identifier that names something deprecated, sorted. References are found
through the scope buffer once the walk is done — every reference whose
symbol is deprecated, except the name a declaration writes. The name in
`object.name` is found as the read is typed: the member lookup notes
whether each member it found was marked, and the name is recorded when all
of them were. Once the walk is done, each resolved call whose signature
was read from a declaration marked `@deprecated` adds the name the call
is made through: the callee's own, or the property it is read by.
`Types.isDeprecated()` is a binary search over the handles.

**What it leaves unsaid**, each of which the checker does say:

- a call of an overloaded function or method only some signatures of which
  are deprecated, where the walk did not settle on the signature the call
  goes through, or the signature is declared in another file or the
  standard library;
- a member a subclass declares again without a comment, which inherits the
  base's tags;
- the first variable of a statement that declares several, a parameter, a
  name bound by destructuring, and the property a pattern reads, as in
  `const { old } = object`;
- a member read by a computed key, a call or construct signature, and a
  `constructor`;
- a declaration that is not a direct child of a list, such as one under a
  `case`;
- the text after the tag. Only the fact is recorded.

### Determinism

The Rust walk must write the same bytes, so every ordering is pinned:

- record creation order is source order of the two passes;
- types with no members and no node are interned by their five meaningful
  words; symbols by all five fields; strings by **UTF-16 content** (two
  distinct lone-surrogate strings stay distinct even though both encode to
  the same replacement-character bytes);
- literal values are stored as text — the cooked text for strings, the raw
  source slice for numbers and bigints — so no numeric formatting exists to
  diverge between languages;
- a member written with a numeric key is named by the number's own
  spelling, as the language names it: `0x10` is the member `16` and
  `1e3` the member `1000`. A key of plain decimal digits spells itself,
  and any other is read to a number and written back by the one routine
  each implementation has for it, the same that folds a number into a
  template literal;
- the node-type index is sorted by `(handle, type ID)` with exact duplicates
  dropped, a total order, so the sort algorithm cannot matter;
- the deprecated uses are sorted by handle, each once;
- the resolved calls are sorted by the call's handle, each call once, with
  the signature its last typing found.

## The binary type format

### Handles

Node references are the byte offset of the node's record in the parse buffer
the analysis ran over, exactly as the scope and flow buffers store them, and
`0` means "no node". This is why `inferTypes()` refuses a scope buffer from
`analyzeTree()`: its handles name nodes another way. IDs are zero-based
indexes into their own record sections; optional ID fields store `id + 1` so
`0` can mean "none".

### Layout

Little-endian 32-bit words throughout. The header is 29 words
(`TYPES_H_*`); two words are reserved for a future imports section (see
[Future affordances](#future-affordances)). The flags word has three bits.
`TYPES_F_MODULE`: the file has an `import` or an `export` at its top
level, so its exports section lists what it exports and not
[globals](#globals-from-other-files). `TYPES_F_DECLARATION`: the walk
was told the file is a declaration file, whose namespaces are all
ambient; `Types` reads the file the same way unless it is told
otherwise, since the buffer's claims hold for the file read that way.
`TYPES_F_TYPE_EXPORTS`: the module may export a name as a type alone
that its export record calls a value and does not mark
`EXF_TYPE_ONLY`, which is said under [Exports](#exports).

```text
header          29 words                  TYPES_H_*
types           TYPE_WORDS (8) each       flags, shape, symbol+1, data0,
                                          data1, memberFirst, memberCount,
                                          node handle
members         MEMBER_WORDS (4) each     name string ID, type ID, TMF_*,
                                          node handle of the declaration
pool            [count, items...] runs    handle 0 = empty list
symbols         TYPE_SYMBOL_WORDS (5)     name, origin, specifier+1,
                                          decl handle, scope symbol+1
symbol types    1 word per scope symbol   value types
declared types  1 word per scope symbol   declared types
node-type index NODE_TYPE_WORDS (2) each  sorted (handle, type ID) pairs
exports         EXPORT_WORDS (7) each     name, value type, declared type,
                                          a generic alias's type parameters,
                                          EXF_* flags, the module it comes
                                          from, its name there; then
                                          TYPES_H_AMBIENT_COUNT more, for
                                          the ambient modules it declares
type index      TYPE_PARAMETERS_WORDS (6) sorted by type ID: the type's
                each                      type parameters, a function's
                                          parameter markers, the order its
                                          overloads are tried in, and an
                                          object type's call and construct
                                          signatures
deprecated uses 1 word each               sorted handles of the identifiers
                                          that name something deprecated
resolved calls  RESOLVED_CALL_WORDS (2)   sorted (call handle, signature
                each                      type ID) pairs
strings         offsets, then UTF-8 bytes padded to a word
```

What the two data words hold, by kind, is documented in `types-buffer.ts`
and is part of the format. The first `TYPE_INTRINSIC_COUNT` records are the
pinned intrinsics, in `TYPE_*` order, so `any` is type `1` in every buffer
ever written. Record `0` is the sentinel: it exists, and it means "no type
recorded".

A member's node handle names what declared it: the property or method
signature of an interface or a type literal, the field, method, or accessor
of a class, a constructor's parameter property, the property of an object
literal, the member of an enum, the name a namespace exports. A method with
overloads names the first of them. A copy the walk makes of a member — for
type arguments, for an object rest — keeps the handle, and a member read
from another file's buffer or the standard library's has `0`: its node is in
a parse buffer this one does not travel with.

A class member carries the access it is written with, `TMF_PRIVATE` or
`TMF_PROTECTED`, and `TMF_STATIC` when it is static — on a field, a method,
an accessor, an index signature, and a constructor's parameter property.
A field written `accessor` carries `TMF_ACCESSOR`, under a name or a
symbol: it is typed and read as any field, and it is a getter and a
setter to a spread, which leaves it behind.
`public` is no flag, since it is what a member with neither is. A member
named `#x` is private by its name and carries no flag for it. No answer
the walk gives turns on these: a read of a private member from outside its
class is an error to the checker and is typed all the same, here as there.

A member whose declaration is marked `@deprecated` carries
`TMF_DEPRECATED`, and a method with several signatures only when each one
is marked. [Deprecation](#deprecation) says which comment marks what.

Every flag table — `TYF_*`, `TYS_*`, `TMF_*`, `TYO_*` — and the intrinsic
order are **append-only**.

### A union's flags are its constituents' too

`ts.TypeChecker` gives `string | null` the flags `Union` and nothing else,
and a rule asks about the parts by walking `type.types`. Here the same type
is `TYF_UNION | TYF_STRING | TYF_NULL`: a union's flags word — and an
intersection's — is its own bit ORed with every constituent's. That is a
deliberate difference, not an oversight, and it is the one place a flags
word does not mean what the same bits mean in TypeScript.

It stays because the questions this format exists to answer are asked of the
whole type in one read. `mayBeNullish()` is `flags & TYF_NULLISH`,
`isNullish()` is "nothing but nullish bits besides `TYF_UNION`", and neither
touches the pool; `Union`-only flags would turn each into a loop over the
constituents, on the path a lint rule runs for every node. The walk leans on
the same word for widening, overload resolution, and `x!`.

What it costs is that a test for one flag cannot tell `string` from
`string | null`. So:

- An intersection's word never carries `TYF_UNION`, whatever its
  constituents are: `(A | B) & C` is `TYF_INTERSECTION` with the bits of
  `A`, `B`, and `C`. So `TYF_UNION` always means "walk the pool as
  alternatives". The reverse does not hold — a union of intersections
  carries `TYF_INTERSECTION` like any other constituent bit — which is
  the other reason `TYF_UNION` is the bit to test first.
- Test `TYF_UNION` (or `TYF_INTERSECTION`) **first** when the question is
  "is this type exactly a …". The walker and `Types` both do, and each
  place that would otherwise misread a union says so in a comment.
- A flag test on a union answers "does **some** constituent have it", never
  "do all". For "all", mask `TYF_UNION` off and check that nothing outside
  the family is left, or walk `constituentTypeIds()`.
- Code ported from a `ts.TypeChecker` rule that tests `type.flags` after
  ruling out a union ports unchanged; code that tests `type.flags` on a
  type that may be a union needs the mask.

### Exports

The **exports section** is what the file makes visible to other files: one
record for each name, holding the type of its value, the type it declares,
and — for a generic alias, whose target record is not its own — the pool
handle of its type parameters. Its flags word holds `EXF_DEPRECATED` when
every declaration of the name is marked `@deprecated`, which is how an
import of the name is known to be deprecated in the file that imports it.
The section is what lets a name another file imports
be followed into this buffer without this file's syntax tree, and it is
written from what the two passes already bound to the scope symbols, so it
costs one pass over the program's top-level statements.

A record's meaning bits say what the name is where it is declared, and
that is not always what the file exports of it: `export type { C }` of
a class exports the type and no value, and the record of `C` says both.
Nothing that imports the name by name is misled, since a value read of
it is an error the checker reports. The list of a namespace import's
names is the reader that has to know, with the object `export * as ns`
makes of a module. A name written so in a list, `export type { C }` or
`export { type C }`, with a source or without, says it on its own
record: `EXF_TYPE_ONLY`, beside the bits that say what the name is. A
record copied from another file's buffer keeps the bit, so it passes
through `export { C } from`, `export *`, and an import exported again.
A binding the file imported as a type alone, `import type { K }`,
`import type D`, `import type * as N`, `import { type K }`, or
`import type x = N` whatever `N` names, is
exported as one however the list is written, so `export { K }` of it
sets the bit on that record too: `#isTypeImport()` reads the binding's
definition. A file's default is the same, so `export default D` of
such a binding sets the bit on the `default` record. Another name
for such a binding is one too, `import two = r` over an
`import type r = N`, through any number of such names, which
`#isTypeAlias()` follows; a name for something inside one,
`import c = r.C`, is not. Both readers
leave such a name out. Where no record can
say, the header says it for the whole file, `TYPES_F_TYPE_EXPORTS`:
the module writes `export type *`; it exports, in a list or by
default, a name it imported by `import =` without `type` or from a file whose
buffer has the bit, but for an `import x = require("m")` that binds a
module whole, which is a value whatever the module holds: the buffer
given for `m` is a module's and assigns nothing with `export =`, and
the import is not `import type`, and but for an `import al = N` in a
list, where `N` is one name, a namespace of the file,
or names one inside another, `N.M`, each a namespace, whatever else
it is, that exports the next,
whose declarations say whether it holds a value, or which is a class,
a function, or an enum besides and so a value whatever the namespace
holds, or where the last name is a value the namespace before it
exports with no namespace of its name, `import only = N.Only` for a
class, a function, an enum, or a variable, or a type it exports so,
an interface or a type alias, which the list then exports as the type
it is and a namespace import leaves out: `#aliasedNamespace()`
finds it, and the list exports the namespace's symbol under the name,
so the record is the one `export { N as al }` writes; it exports again, by name or with `export *`, from
such a file; or it writes `export type` of a name already listed, which
has no record of its own. With the bit the object is inexact. The list
of names is `null` only where `TYPES_F_TYPE_NAMES` is set beside it,
which every one of those sets but `export type * from` and exporting
again, with `export *`, all of a file that has the first bit alone. A
name `export type *` exports is a type alone to whoever imports it and
a member all the same of the object a namespace import binds, so
there the records say every member. Two statements that export all of
a file set the second bit where either is `export type *`: a name both
export is then exported, where two plain ones export neither, and no
record says which names those were. `#exportsTypes()` is asked twice,
with and without what `export type *` counts for. The names are matched as written,
which is exact at the top level of a module, where nothing shadows an
import. `export * as ns` passes nothing on: the namespace is a value
whatever is in it. Without the bit, a record that says value exports
one.

A **module** lists what its `export` declarations name: a declaration
exported where it is written, a name exported after it under whatever name
the specifier gives it, and a default export under `default`. A **script**
— a file with no `import` and no `export`, the same test the language
applies — makes every name it declares at its top level a global, and
lists those instead; that is how a declaration file for a global library
reads. Either way a name is listed once, by its first export, and a name
a destructuring pattern declares is listed like any other. A script's
names are in source order. A module's are in the order the checker binds
them, which is what the order of a namespace object's properties is: the
function declarations it exports where they are declared first, then
everything else in source order. The body of an ambient module and of a
`declare global` block is ordered the same way.

Two exports are listed without a meaning, because the file alone does not
say what they are: `export import A = B`, under `A`, and an
`export =` of anything but a name the file declares, under `export=`.
`import A = B.C` itself names an entity rather than an expression, so
nothing in it is given a type.

A name the file exports **from another file** — `export { x } from "y"`,
a name imported and then exported — is listed with where it comes from:
`EX_SOURCE` is the module specifier as the program writes it and
`EX_SOURCE_NAME` the name that module exports it under, each a string ID
plus one, `default` for a default import and `*` for the module taken
whole. Both are `0` for a name the file declares, but for
[a symbol it made](#a-symbol-another-file-made) and exports under
another name, which has `EX_SOURCE_NAME` alone. When the walk was given
that file's buffer the name is also described in full
[in this one](#imported-files); without it the type words are
`TYPE_NONE` and the flags say nothing, since what it names is the other
file's to say.

`export * from "y"` exports names this file does not write. With the
buffer of `y` in hand each of them is listed, with its source. Without
it, the section gets one record named `*` — which no export can be named
— with `y` as its source and nothing else. The same record is added when
the buffer of `y` itself holds one: that file has names it could not
list, and so, through it, has this one.

That is what makes a name followable **after** the walk, with every
file's buffer in hand and none of them built with any other.
`resolveTypeExport()` reads a file's record for the name, and where the
record has a source asks the host for that module's buffer and looks
there, and where the file has no record for the name tries each `*`
record in turn. Which file a specifier means is the host's to say, at
each step, relative to the file that wrote it. The walk never needed to
be handed the other buffers for this, which matters to a host that walks
files in whatever order it finds them.

A **namespace**'s name declares no type of its own, so the type its
record lists is [the record of the types the namespace
exports](#namespaces), which is how a name inside it is found from
another buffer.

**What a name means.** The two type words cannot say whether a name is a
value, a type, or both: a value whose type the walk does not know has no
value type, exactly as a name that is no value has none. A rule that asks
"is this export only a type" needs the second of those ruled out, so the
flags word carries `EXF_VALUE` and `EXF_TYPE`, read off the kinds of the
name's declarations in the scope buffer: a variable or a function is a
value, an interface or a type alias a type, a class or an enum both. A
name exported from another file's buffer carries what that buffer says.

**A value by one declaration and a type by another.** `type Shape = …`
beside `export const Shape = …` exports the value alone, where
`export { Shape }` exports both: which it is turns on how each
declaration is exported. So an export of one declaration adds what that
declaration makes the name, and an export of the name — a specifier,
`export default Shape` — adds everything. The record is written by the
first export and patched by a later one of the same symbol, and its two
type words are filled the same way: a name exported as a value alone
lists no declared type.

**A namespace** is a value exactly when something in it is, which is the
checker's rule for whether a namespace exists at run time. The walk reads
it off the namespace's declarations as the checker does: an interface, a
type alias, an import, an `import =` that is not exported, and a
namespace of only those add nothing, and any other statement makes it a
value. A list of exported names, `export { a }`, makes it one where a name
in the list is: each is looked up among the statements around the list,
in the nearest block that declares it, out through every namespace the
list is inside to the top of the file. A name only types declare there
adds nothing, and a name nothing declares is taken for a value, as the
checker takes it. A name that is a namespace carries `EXF_NAMESPACE`, and that bit
says the other two are settled — so a namespace of types alone carries it
and neither of them, "neither", which no bit at all could not say. An
interface and a namespace of one name is a type, and a value too when the
namespace is.

<a id="a-symbol-another-file-made"></a>

**A symbol the file made carries `EXF_SYMBOL`** where it is exported
under its own name: `export const key: unique symbol`, or
`const key = Symbol(); export { key }`. A file lists a member under a
symbol it made as `[key]`, the name of the one constant that holds it,
and that name means a symbol in that file alone. The flag is what lets
another file use it: a binding `import { key } from "./keys"`, with
that file's buffer given, is the same symbol, so the walk types the
binding as a `unique symbol` of its own (its record's node is the
specifier's local name), names it `[key]` — the name the file exports,
whatever the binding is called, so `import { key as k }` is `[key]`
too — as it names a constant of its own, and keeps a member `[key]` on a
type it reads from that same buffer — `#sharesSymbol()` — where it
drops every other member under a made symbol and marks the list short.
One name still tells one symbol apart: a constant of this file with
the exported name leaves both unnamed, and so do imports of two
symbols with it. A record that exports it under another name,
`export { key as other }` or `export default key`, does not set the
flag, since `[other]` names nothing in its lists. It says the name
that does instead: `EX_SOURCE_NAME` is `key`, with no `EX_SOURCE`
beside it, which no record of a name from another file has. A binding
that imports it, `import { other }` or a default import, is then the
symbol `[key]` of that buffer, as one imported under its own name is.
A file that exports the symbol again
under the name it has there does: an import it lists, which is a
symbol it names already, and `export { key } from "./keys"` or
`export * from "./keys"`, which bind nothing — `#carriesSymbol()`
reads those statements, and counts the name where one statement alone
exports it and the file makes or imports no symbol of the name, in any
scope: one made in a namespace or a function and never exported is
still what `[key]` means in a type the file writes there, and a reader
that found the name by the export would take it for the other, so
`#madeSymbolNames()` counts the symbol passed on as one more of the
name where the file has another. Its
`[key]` is then that one symbol, in the types it copies from that
buffer and in its own, and a file that imports the symbol from it
shares it with what it reads from the same buffer. A symbol exported
again under another name, `export { key as again } from "./keys"`,
is counted too where it is the one symbol named `key` the file has to
do with — it makes none, imports none, and passes no other on, nor
this one by that name — and that buffer lists a member under it as
`[key]`: `#passedSymbols`. The one symbol passed on under two names,
`export { key as again, key as more } from "./keys"`, is still one:
a second record that leads back to the record the first did, from the
same buffer, is not counted again. Nor is one the file passes on
as it is too, `export { key, key as again } from "./keys"`:
`#passesAsIs()` finds the statement, and the name is then counted
as it is for a file that passes the symbol on by its name alone. The types the file copies from that buffer keep
the member, and a reader finds the symbol `[key]` means there as it
does for a file that imports and exports it, by the one export record
that leads back to a symbol of the name.

A symbol read off a namespace import, `ns.key` for an
`import * as ns from "./keys"`, binds nothing either, and is named
the same way: `#symbolName()` finds the symbol the module exports by
the property's name, and `#namespaceKey()` says whether the name it
has in the file that made it is that one symbol's here — every
namespace import that reaches a symbol of the name reaches this one,
and the file makes, imports, and passes on no symbol of the name. One
the file imports by name as well is the same symbol, and is named for
that. `i[ns.key]` then reads the member a type from that file lists
as `[key]`, and a member this file writes under `[ns.key]` is listed
so too. A reader of this buffer finds no export that leads to the
symbol, so it takes no member of this file's types for one under it.

**A symbol is told apart by the record that made it**, a buffer and a
name there, which `#exportedSymbol()` finds from an export record. The
record of a name exported again says where it comes from, `EX_SOURCE`
and `EX_SOURCE_NAME`, in the specifier that file wrote, and nothing in
a buffer says which file a specifier means. The `sameFiles` option
does: for a specifier of the program's, each specifier that file writes
for a file the program names too, and the program's specifier for it.
Where it has an entry the record is followed to that buffer, flagged
or not, since `export { key as other } from "./keys"` sets no flag and
is the symbol all the same; where it has none, the record is the
symbol if it carries `EXF_SYMBOL`, the symbol its `EX_SOURCE_NAME`
names if it has that alone, and nothing otherwise. `inferProgramTypes()` fills the option in for every file a file can
reach by export records, not only those it imports: where an imported
file exports a name again from a file this one does not name, that
file's buffer is added to `imports` under a specifier no file can
write, `"\0"` and a number, and joined to it here. A buffer that
lists a member under a symbol by a name it does not export it by —
its file imports the symbol and exports it under another —
is matched by `#renamedSymbol()`, which looks for the one symbol of
that name its export records lead back to; and so that this cannot
mistake a symbol the file only passes on, `export { key as again }
from`, for one it names, `#madeSymbolNames()` counts such a symbol
as one more of its name, which leaves the name telling nothing apart
where another symbol in the file has it. A binding is
named for the symbol it comes to — `#symbolOrigins` — and its type
record says which that is, for the queries that name a member from the
syntax: `TY_DATA0` is the name there, a string ID plus one, and
`TY_DATA1` a number for the buffer, so
`import { other } from "./between"` is `[key]`, and two bindings that
come to one record are one symbol under one name. `#sharesSymbol()`
follows the type's own buffer the same way, from the record under the
member's name, which has to carry the flag there, and keeps the member
where both come to one record. So a symbol reached two ways, from the
file that made it and through a file between, is one symbol where the
program imports every file on the way, and two names with nothing read
where it does not. `inferProgramTypes()` fills the option in from the
files each file's specifiers resolved to.

The name of a member under a symbol is never string `0`, which is what
`#symbolName()` answers for a key that is no symbol: where it would
be the first string a file interns, the empty string is interned ahead
of it.

**A default export of a name no scope declares**, `export default Shape`,
names a global. Where the standard library declares it, the record
carries what the library's buffer lists: a type for `PromiseLike`, both
for `Promise`.

Neither bit set, with no `EXF_NAMESPACE`, is "not known", and three
cases are left there on purpose:

- a name that comes from a file no buffer was given for, which is listed
  with its source and nothing known of it;
- a namespace declared with no block;
- a default export of a name nothing the walk can see declares.

`typeExportsOf()` reads the section from a type buffer alone, which is
what lets a host keep one buffer for each file and still answer for a name
followed across an import.

### What the record does not hold

A type's record has two data words, and for a generic type they are taken:
a function's by its parameters and its return type, a class's and an
interface's by its bases. The **type index** holds what is left over, one
entry for each type with something to say, sorted by type ID and found by
binary search. A field that does not apply to a type is `0`.

`TP_PARAMETERS` names the type parameters of a generic function, class, or
interface. Its pool run starts with how many type parameters one declaration
has and then lists them; a class or an interface declared more than once
has a group for each declaration, in source order, because each
declaration writes type parameters of its own and its members mention
those. A function the walk rewrites for a class's type arguments keeps its
own parameters named. A generic alias has no record of its own to key an
entry by, so its parameters are in its [export](#exports).

`TP_MARKERS` says how a function takes its arguments, which the pool of
its parameters' types cannot: `(a?: string, ...r: number[])` records the
parameter types `string | undefined` and `number[]`, exactly as
`(a: string | undefined, r: number[])` does. It is the pool handle of one
marker for each parameter — `PARAMETER_REQUIRED`, `PARAMETER_OPTIONAL` for
`a?` and for a parameter with a default, `PARAMETER_REST`, and
`PARAMETER_THIS` for a `this` parameter, which takes no argument — and `0`
for a function whose every parameter is required. That is most functions,
which is why the markers are indexed and not a word in every record.
`TypesBufferReader.parameterMarkers()` reads them.

`TP_ORDER` is the order a call tries an overloaded function's signatures
in, as the pool handle of the signatures in that order. The record lists
them in source order; the checker tries a later declaration's before an
earlier one's and, before either, any signature with a parameter written
as a literal type. The field is `0` when the two orders are the same.
`TypesBufferReader.callOrder()` reads it.

Which signatures have such a parameter is a fact about the text and not
about the types: `(a: "x")` has one, and `(a: L)` with
`type L = "x"`, `(a: typeof c)`, and `(a: Box<"x">["value"])` have
none, though the record of each parameter may be the same literal. A
file that joins a signature to another file's has only the record to go
by, so a single signature says it there: one written with such a
parameter — a function declaration, a method, a call signature, a
function type — has itself as its `TP_ORDER`, a list of one, and no
other signature has a `TP_ORDER` at all. A copy made for type arguments
or brought in from another buffer lists itself where the one it copies
does.

`TP_CALL` and `TP_CONSTRUCT` are what an object type is when it is called
and when it is constructed: the type ID of a function, for an interface or
a type literal that declares a call signature, `(value: string): number`,
or a construct signature, `new (value: string): Widget`. A signature is
not a member — there is no name to read it by — so it is here and not in
the member run. Several signatures of one kind are one overloaded
function, folded and ordered exactly as the methods of one name are,
across every declaration of a merged interface. A construct signature is
recorded as a plain function whose return type is what `new` makes, so
that everything a call does with a signature — choosing among overloads,
inferring type arguments — is done for `new` by the same code.
`callSignature()` and `constructSignature()` read them.

`TP_EXTRA` is what a member run has no place for, as the pool handle of a
list. A member run names each member by a string and tells an index
signature by one of two flags, `string` or `number`, so two things a
class, an interface, or a type literal may declare do not fit it: a member
under a well-known symbol, `[Symbol.iterator]`, and an index signature
keyed by anything else — a symbol, a template pattern, a union, a named
type. The list holds both. Its first word is `1` where the list, the
member run, and the call and construct signatures are together all the
type's declarations write, and `0` where they write more than that: a
member under a key computed from anything but a well-known symbol, a
constructor's parameter property that is a pattern, a class whose
`extends` the record lists no base for. Groups of `MEMBER_WORDS` words
follow, each laid out as a member is:

| Flag              | `TM_NAME`                                  | The rest                          |
| ----------------- | ------------------------------------------ | --------------------------------- |
| `TMF_SYMBOL`      | string ID of the name, `[Symbol.iterator]` | type, flags, and node as a member |
| `TMF_INDEX_KEYED` | type ID of the key as it is written        | type, `TMF_READONLY`, and node    |

A member under a symbol is read exactly as one under a name is: a method's
signatures are folded into overloads across every declaration of a merged
interface, a class's implementation stays behind its overload signatures,
and the member carries the access and the `readonly` it is written with.
`Symbol` has to be the global, which the walk asks its scopes: a name the
program declares is a key that names nothing, and leaves the list short.
A static member of a class is no member of an instance, and is on a list
of the same layout that the class's constructor keeps. A field that
states no type, `[key] = 1`, and a getter that states none are given the
type of the initializer or of what the body returns once the expression
pass has typed it, as a field under a name is: `#patchSymbolMember()`
writes it into the list in place. An index signature's key is the type the annotation was read as, so a
union is one group and the queries make a signature of each constituent.

An object literal keeps the same list for the properties it writes under
a well-known symbol or one the file made, typed as its other properties
are: widened unless the literal is `as const`, a getter by what it
returns. A property written twice is the later one, as it is to the
checker, and a spread or a key computed from anything else leaves the
list short, since what either adds is not in it. A spread also takes
off the list everything written before it, which it may write over.

A type with a list is still marked `TYS_INEXACT`: its member run alone is
not all of it, and everything that reads a run goes on reading the bit. A
type made from another carries the list — with type arguments standing
in, and brought in from another file's buffer, where a key or a type that
buffer could not bring in leaves the copy's list short.
`TypesBufferReader.extraMembers()` reads the handle, and `toTypeTree()`
spells the list out as `extra` and `extraComplete`.

A call whose callee is an object type goes through its call signature,
and `new` of a value whose type is no class goes through its construct
signature. The signature is found through a reference, with the
reference's type arguments applied, and through the interfaces an
interface extends. This is what types `String(x)`, `Symbol()`, and
`Date()`, and what makes `new Map()` a `Map<any, any>`: the library
declares `Map` the value as a `MapConstructor`, and that interface's
construct signatures say what `new` makes.

An intersection has the signatures of every type in it, so a call
through one — `test("x")`, where `test` is a
`Callable & { each: Each } & More` — goes through the one type that
has a signature, where every other is known to have none: a function
type of the other kind, a type literal with neither kind, an interface
with neither that extends nothing, or a mapped type. Two types with
signatures of the one kind leave the call unknown, since the checker
resolves it across both lists, and so does a type that only may have
one: a class, an interface that extends, a conditional type.

`Map`, `Set`, and their like each have a signature that takes an array
and one that takes an `Iterable`, so an argument has to be seen to fit
one of them for certain. Two judgements do that. An array fits
`readonly T[]`, and anything known to be iterable fits `Iterable<T>`,
where `T` is the signature's own type parameter with no constraint. And
what holds tuples of the right length fits the same of a tuple of them,
`readonly (readonly [K, V])[]` and `Iterable<readonly [K, V]>`. An array
literal whose every element is an array literal of one length counts as
holding such tuples, which is how the checker reads it there, and the
walk keeps each row's position types for that purpose: `K` and `V` are
then inferred row by row, so `new Map([["a", 1]])` is a
`Map<string, number>`. What an `Iterable` parameter yields is inferred
from what iterating the argument yields, the same answer a `for…of`
over it gets, so `new Set(otherSet)` and `new Map(otherMap)` follow.

A type parameter with a constraint takes an object where the constraint
is `object` or the library's `WeakKey`, which is what `WeakMap` and
`WeakSet` ask of a key. `null`, passed where a parameter takes it, says
nothing of any type parameter. And when several signatures may still take
the arguments, `new` is what they make when every one of them makes the
same thing: `new Map(null)` is a `Map<unknown, unknown>` whichever the
checker picks. A call is read the same way when it settles on no one
signature: `describe("x", () => {})`, through three signatures that
each return a `SuiteCollector<O>` with `O` its default, is a
`SuiteCollector<object>`.

The signatures that may take the arguments end at the first one that
certainly does, since the checker never passes that one over. That is
what settles a typed array: `new Uint8Array(4)` may be the
`Iterable<number>` signature as far as the walk can tell and certainly
is the `length: number` one, and both make a `Uint8Array<ArrayBuffer>`.
Two more arguments certainly fit: an array or an iterable of the very
keyword an `Iterable` or array parameter asks for, `[1, 2]` passed as
`Iterable<number>`, and `null` or `undefined` passed to a union that
names it, which is why `new Set(null)` is the first signature's
`Set<unknown>`.

Where the signatures still do not settle it — `new Uint8Array(names)`
with an array of strings, which no signature takes, or `new WeakSet(null)`,
whose type parameter has a constraint to fall back on — `new` of a
library name is the bare
reference it always was, when the library declares a type of that name. `Proxy` is a value with no type of its name, and `new Proxy`
is what its construct signature returns or nothing: an object written
`{}` says nothing of the type parameters of the parameter it is passed
to, so `new Proxy(target, {})` is the type of `target`.

A tuple's rest and optional elements are in the record too: `TY_DATA1` is
the pool handle of one `TUPLE_ELEMENT_*` marker per element whenever an
element is not at a fixed position, and `0` only for a tuple that is fixed
throughout.

Together with the exports section these are what make a buffer readable
on its own. The walk still reads its own file's syntax tree where that is
at hand; nothing that reads another file's buffer has one.

### The three lookups

- The **node-type index** answers "what is the type at this node" by binary
  search over sorted pairs. Only nodes the walk could say something about
  have entries — absence is the "no idea" answer.
- The **symbol-types array** and **declared-types array** answer by scope
  symbol ID in one indexed read, and are what reference-chasing consumers
  resolve through.

Beside them, the **deprecated uses** answer "does this identifier name
something deprecated" by binary search over sorted handles.

The **resolved calls** answer "which signature does this call go through"
the same way, over `(call handle, signature type ID)` pairs. Typing a call
means finding its signature first — the one a function has, or the one of
an overloaded function's that the arguments select — and the walk used to
keep only what that signature returns. It now keeps the signature too,
wherever it settled on one: `Types.getResolvedSignature()` reads it, and
a call with no entry is one the walk could not settle, which is the "no
idea" answer. The signature is the function type as declared. Where the
call infers type arguments, they are in the type recorded for the call
and not in the signature, whose parameters still mention its type
parameters; the query writes them in, as
[The signature a query makes](#the-signature-a-query-makes) describes.
A `new` has an entry too. Through an interface, a type
literal, or a constructor type it is the construct signature declared.
A class's constructor type is recorded as what it constructs and not as
a signature with parameters, so the first `new` of a class that declares
one constructor writes that signature — the constructor's parameters,
returning the instance type — and every `new` of the class names it. A
class with no constructor of its own, or an overloaded one, has no
entry.

### The consumers

- `Types` — resolution (`NodeRef` by position, references by symbol —
  `resolveTypeId()` is that second hop, public because a consumer walking
  members or constituents needs it as much as the predicates do),
  classification predicates, rendering. All conservatism lives here and in
  the walker; `TypesBufferReader` below it is mechanical.
- `toTypeTree()` — the JSON view, self-contained and serializable.
- The flag constants are exported so a tool can read the buffer without
  either.

## Types from another buffer

The walk reads one file, through that file's parse and scope buffers. A
type that is declared somewhere else has neither: all there is of it is the
type buffer of the file that declares it. That buffer is
[readable on its own](#what-the-record-does-not-hold), and the walk reads
types out of it by three steps, the same whichever buffer it is.

**Finding.** A name is looked up among the buffer's
[exports](#exports), which answers with the type of its value and the type
it declares. A member is looked up by name in the member run of the class
or interface it is read through, and failing that in each base the
declaration extends, which the buffer names by reference; a base found
that way has its type parameters replaced by the arguments the declaration
wrote for it. `ForeignTypes` indexes both lookups once for a buffer, since
one buffer serves every file that reads it.

**Bringing in.** The type found is copied into the buffer being written,
record by record, so that everything the walk does with a type of its own
it can do with this one. What a record holds is copied; what it only names
stays a name:

- a union, an intersection, a tuple, a function, an overloaded function's
  signatures, a type predicate, and an object type are rebuilt from their
  parts, each part brought in the same way;
- a reference to a class or an interface the buffer declares becomes a
  reference here, stamped with where the buffer is from, and is followed
  back into the buffer only when a member of it is read — so a type costs
  what is read of it and no more;
- a reference to an alias is read through to what the alias names, with its
  type arguments applied where the buffer applied them;
- a type parameter becomes a type parameter here, and a function's own are
  named in the [type index](#what-the-record-does-not-hold) of
  this buffer as they were in that one. One named `this` is the `this` type
  of its class or interface, and is replaced by the type a member was read
  through, as a `this` type the file declares is;
- an indexed access type left unread becomes one here, of the same two
  types brought in;
- anything else — a conditional or a mapped type — becomes a record that
  claims nothing, and a mapped type's stays marked `TYS_MAPPED`.

A record is brought in once, and nothing brought in has a node: every
question the walk would put to the syntax tree is answered from the record
or not at all. So an overloaded function from another buffer answers a call
only with the return type its signatures share, since there are no
parameter lists to weigh the arguments against, and a generic function
answers one only when its return type mentions none of its own type
parameters or the call writes them out.

**Applying.** A member read through `Map<string, number>` is rewritten for
those arguments: the declaration's type parameters, read from the buffer's
type index, give way to the arguments at their positions, or to
their defaults. This is the rewriting a member of one of the file's own
generic types gets.

### Imported files

`inferTypes()` takes the type buffers of the files a program imports, keyed
by module specifier exactly as the program writes it. Which file a
specifier means is the caller's to resolve; the walk only matches strings.
A specifier with no buffer leaves its names what they always were: a name
and an origin.

With a buffer in hand, an import binding is what the file exports under
the imported name:

- its **value** is the type of the exported value, brought in — so a call
  to an imported function is typed by its signature, and a member of an
  imported object by its members;
- an **alias** it names is brought in as the type the alias stands for,
  with the alias's type parameters, which the export lists, so
  `Maybe<string>` is applied as an alias of the file's own is;
- a **class** or an **interface** stays a name, and a member read through
  it — `shape.area()`, `box.value` on a `Box<string>` — is found in the
  buffer when it is read, as a library type's is. `new` of an imported
  class is an instance of it;
- a class's **value** is what the class is as a value in the buffer, its
  constructor, and that is the type of the binding wherever it is read as
  one: `Point` on its own is `typeof Point`, and `Point.origin()` is a
  `Point`. The name alone would be read as the type the class declares,
  an instance, which is what an annotation means by it and no value is.
  The constructor is brought in with the static members of every class the buffer says
  it extends, nearest first, since a static member is inherited and none
  can mention a type parameter of its class. A constructor met any other
  way — `export const ctor = Point`, `ns.Point`, a type written
  `new () => T` — is brought in as the value it is, and `new` of it
  constructs what it says;
- an **enum** is brought in whole: the enum type with a type for each
  member, and the object its name is as a value, the two sharing one
  member run as they do where the enum is declared. `Mode.On` is then
  the member, and a `mode: Mode` is an enum, classified by what its
  members are;
- a **namespace import** is read member by member: `ns.name` is the value
  the file exports as `name`.

A buffer says of an enum member its name and whether it is a string or a
number, and not its value. Two members that share a value share a type, in
the buffer as in the walk, and that survives. What the walk also knows of
its own enums — that a member's value was computed rather than stated, or
names something the file does not settle — is said in the member record's
flags, `TMF_ENUM_COMPUTED` and `TMF_ENUM_UNSETTLED`, so that an imported
enum is reduced against `number` and `string` exactly as a local one is.
The one thing lost is that two members with different types are known to
differ in value, which only the declaring file can say.

A name is followed back into a buffer through its exports, so a class or
an interface the file declares but **does not export** — the `Hidden` that
an exported `hidden(): Hidden` returns — cannot be found that way. It is
given a symbol of its own instead, one no other name shares, and the walk
remembers which type that symbol declares in the buffer; a member read
through it is found there as an exported type's is. The same is done for a
name the exports list as something else, such as an interface declared
inside a function beside an exported interface of the same name.

A type the imported file itself got from **a third file** cannot be
followed by its specifier: `"./c"` was written for the imported file and
says nothing from this one, where the same string may name another file.
It is followed into the imported file's own buffer instead, which holds
[a copy of every class and interface it names](#copies-of-foreign-types)
when the walk that wrote it was given `./c`. An import binding there
declares its copy, and what an alias or an enum it imports stands for, so
a reference to the binding is read through what it declares; any other
name is found by the record that carries its symbol. A name the buffer
holds no copy for keeps the origin recorded for it, loses the specifier,
and is not followed, even when this file imports a `"./c"` of its own.

A file's buffer also lists what the file **exports from another file**,
when the walk that wrote it was given that file's buffer: the names of
`export { parse } from "./c"`, every name but `default` of
`export * from "./c"`, the one name of `export * as all from "./c"`, and a
name imported and then exported. The export is described in full in the
buffer that lists it, because a reader of that buffer was given no `./c`.
The value's type is brought in, and a class or an interface is
[copied](#copies-of-foreign-types), with every class or interface the
export mentions.

The type of `all` in `export * as all from "./c"` is an anonymous
object with a member for every **value** `./c` lists, in the order it
lists them — a value whose type is not known is a member all the same,
and a name that is only a type or a namespace is none. The object is
marked inexact, so that its members are not a list, where `./c` lists
something this walk cannot see through: an `export =`, an
`export *` of a file it was not given, or a name with no meaning
recorded.

#### Copies of foreign types

A reader of a buffer is given that buffer and no other, so whatever the
buffer names of another file's classes and interfaces has to be in it.
When the walk is done, every class and interface of a file whose buffer
was given, that some type of this file names, is **copied**: a record of
this buffer's own, with its members, its type parameters, and its bases —
and so is every class or interface the copy mentions, to any depth a
member read can reach. A base named bare is the copy of the record it
names. A base named with type arguments, `Matchers<void, T>`, is kept as
that name beside a copy of the record, so a member the base declares is
read through it with the arguments applied. Any other base — an alias of
an intersection, a name the other file could not follow — is left out
and the copy marked inexact, and so is a base past the depth copies are
made to. A class's constructor
is copied beside it, with the static members it has and inherits, so a
class of this file that extends the copy still has them for a reader.

The copy carries the symbol this file names the type by: the name with
the origin and specifier of the file it is from, or the symbol of its own
given to a type that file does not export under its name. That symbol has
no scope symbol behind it, which is how a reader tells the copy from the
file's own types, and a reference to it is resolved by finding the record
that carries the symbol. An import binding has a scope symbol, and names
its copy the other way: the copy replaces the name as the type the
binding declares.

The cost is size. A file's buffer grows by what it names of other files,
and that is the price of each buffer being readable on its own, to any
number of files away, with no specifier resolved twice.

Explicit exports win over `export *`, whatever the order, and a name two
`export *` declarations would both export is exported by neither. That is
the module semantics; the checker reports the conflict and then reads the
first. A file handed no buffer for the module it exports from is written
exactly as before: the names are absent from its exports.

What is not read: the parameters of a class's own constructor, which no
buffer holds, so `new Box(1)` of an imported generic class infers no type
argument; and a default export of an expression the file's walk could not
type. Two files
that import each other cannot both have the other's buffer first, so
`inferProgramTypes()` infers the one that went without a second time.

### A program's files in order

`inferProgramTypes()` in `program.ts` is the loop a host would otherwise
write around `imports`: a depth-first walk of the import graph, post-order,
so that a file is inferred after everything it imports. It is not a second
analysis and adds nothing to the format — `inferTypes()` is called once
per file with the buffers already made, twice for a file of an import
ring, and writes what it would have written given those buffers by hand,
which a test holds it to.

Three decisions keep it that small:

- **The host resolves and reads.** Which file a specifier means is module
  resolution, and what a file's buffers are depends on parse options read
  off its name. Both stay outside: `resolve()` and `read()` are the only
  two questions asked, and the loop never sees a path or a file system.
- **Buffers are built up front, but only those a name needs.** The walk
  cannot stop halfway to ask for a buffer — in the native implementation
  that would be a call back across the Node-API boundary mid-walk — so
  what a file needs is settled before it is inferred, from its parse and
  scope buffers alone. `neededModuleSpecifiersOf()` lists every
  `export … from`, whose names are the file's own exports, and each
  `import` one of whose bindings some reference resolves to. An import
  that binds nothing, or nothing the file uses, is never handed to
  `resolve()`. The walk would have read nothing of it but the type of
  the unused binding itself, which is now not known. Laziness stops at
  the file: one that is needed is read whole. `resolve()` answering
  `null` is the bound on that, and a `cache` map is the memo.
- **A cycle is broken where it is found, and mended once it is whole.**
  A file still open when it is imported again is skipped, and the
  importing file is inferred without that buffer, exactly as a host with
  no buffer for it would have it. That file is _short_. The walk keeps,
  for each file, the earliest still-open file it or anything it imports
  leads back to — Tarjan's low link, where a file already made but
  waiting on a ring counts as leading back too — so when a file closes
  that leads back no further than itself, every file made since it was
  begun and still waiting is its ring. Those are gone over once more in
  the order they were made: a short file is inferred again with the
  buffers the first pass made, and a file that had every buffer is
  inferred again only after an earlier one's bytes changed, since it
  read nothing made after it. A buffer that comes out the same bytes is
  not replaced, so a ring nothing reads across costs one inference more
  per short file and changes nothing. There is no third pass: what a
  file copies in from a first-pass buffer that was itself short stays
  as that buffer had it. The graph is walked with an explicit stack, so
  a chain of imports thousands of files long does not exhaust the call
  stack.

Several `globals` files are inferred in two rounds, since each is given
the globals of every other, one listed after it too. The first round
gives each those before it; the second would infer every one again with
what the first made of the rest. A first-round buffer is kept instead
where the second could not differ, which is decided from text alone: a
later file's globals and ambient modules are names, and a file that
never writes one cannot read it. A turn stands where no global a later
file declares is a word in the text of its files, of the files earlier
turns read, or of a cached file it was given, and no later module's
name is in that text or among its own specifiers. It does not stand
where a later name is one the library declares, since the library's
type would be read differently beside it, where a module's name is a
pattern, or where a text cannot be reached or holds a `\u` escape that
could spell a name the search would miss. The rule is conservative on
purpose, and a test holds the kept buffers byte for byte to the ones a
second inference writes.

That rule is applied after the first round, to what each turn turned out
to read. Where the files of every turn are known ahead, `planGlobals()`
in `globals-plan.ts` settles the same question before anything is
inferred. A turn is a file of `globals` and every file its imports
lead to, found as `inferFile()` finds them: the specifiers a name
needs, each resolved by the host, and so on through the files those
mean. A script of declarations writes no specifier and is the whole of
its turn. `declaredNamesOf()` lists what a file could declare off its
syntax: the name of every declaration at any depth, which holds its
globals and is more than them on purpose, and every `declare module`
by name. `declare global` is a block and names nothing, or every two
modules that add globals would each name the other. A file names another where a word in the text of its turn is
one of those names, and names whatever that file names in turn, since a
buffer brings in what its own declarations refer to. The words are
those of the code and not of its comments, which the walk reads for
`@deprecated` and nothing else: `wordsOf()` takes them from the
parse buffer's identifiers, `this`, and the text of its strings and
templates, a word of which may be a key. The name an
interface is declared with is not such a word: `writtenIn()` leaves
out one occurrence of a name for each `interface` the file declares
under it. Declaring an interface reads nothing, since its record is the
same whatever another file's declaration of the name holds, and the two
are joined by whoever reads the name. So two files that add to one
interface name nothing of each other's unless one writes the name
again, or writes `this`, which inside an interface means all of it
and so counts every word. Three cases follow from
what the two rounds would do. A file that names nothing listed after it
is inferred once, in its place, with the buffers before it. A file that
names a later one, and that no file names, is inferred once after the
rest: its first-round buffer would have been read by nothing. Only a
file that both names a later one and is named has a first-round buffer
that something reads and a last one that differs, and is inferred
twice. The host is asked for each file once, since what it hands over
is kept from the planning to the inference, and so is what it resolves
each specifier to. That holds where there is no plan too: the two
rounds infer a file more than once, and read what the planning read. A file an earlier turn inferred is not inferred
again by a later one that imports it too: every word of it was counted
in the earlier turn, so it names nothing declared after that.

An import may lead to another file of `globals`. That file's turn is
taken first, wherever the two are listed: the plan's `order` walks the
imports between the files of `globals` depth first and puts each after
what it imports, and the rest stay in the order listed. "Later" in the
three cases above is by that order, not the list's. Inferred once, the
imported file has the buffer it keeps by the time it is read, so the
importing turn reads it as any file an earlier turn inferred, and counts
the words of that file's turn with its own. Where the importing file is
inferred twice, its first inference is handed the buffers of the files
of `globals` inferred before it, which it would otherwise infer again
for itself. Only the turns move: the buffers a file is given are in the
order the files are listed, since that is the order the declarations of
one name merge in. For a chain of imports listed out of order the plan
writes what the same files listed in the order of their imports write,
which is more than the two rounds make of them as listed: there the
first round has not made a buffer by the time a later-listed file's
draft is read, and a name two files away is left unfollowed.

Files of `globals` that import each other in a ring, two or more,
cannot each go before the rest, and take one turn between them: the
turn of the one listed first, which is one `inferFile()` call. That
call infers the others first, the one that imports the first listed
before any and without its buffer, as it does for any files that
import each other, and as each is made the files of the turn that
follow are given its buffer among their globals, in its listed place.
The plan names the ring each file is in by its first listed file, in
`ring`, and lists only that file in `order`. The ring counts as one
file for what the turn could name and for what could name it. A ring
is every file that leads back to another of it, found as the strongly
connected files of the imports are: one of them may import two of the
others, and two rings that share a file are one ring. The order the
turn makes them in is the order `inferFile()` follows the imports in,
which is a round's order too, so the shape changes nothing
`ringStands()` has to know.

A round gives the files of that turn other globals: the first round's
buffer of every file of the ring but the first listed, each made
without any of the others', and given to all of them, the file it was
made from among them. So the turn is taken only where that is known to
make no difference, which `ringStands()` says by following the files
in the order `inferFile()` makes them. A file of the ring made before
any file could name what one of them gives as globals is made as the
first round made it, so the buffer the turn gives a later file is the
one a round would, and a later file may name what it gives. A file made
from there on is not known to be: one that names another's globals is
given the turn's buffer where the first round had none, and makes
another buffer than the first round's, which is the one a round would
give the files after it. So no file may name what such a file gives,
the first listed and whatever it imports after the ring included. And
none of them writes a name it gives itself but to declare it, counted
against the declarations `globalNamesOf()` finds in its
`declare global` blocks. What a file of the ring gives is what its `declare global`
blocks declare and not every name in it, since the file that imports
it writes the names it exports.

That holds the last buffer of each equal. The first buffer a round
makes of a file is read too, by the files inferred in the second
round, and the turn makes only one. So two more things leave no plan.
A file of the ring that reads another's globals in the turn is made
without them by a first round, so no file outside the ring may name
what it declares: `ringStands()` answers with those files. And a file
listed between the files of a ring is given, after the ring's turn, the
globals of one listed after it, which a first round does not give it,
so where it could name those, no file may name what it declares and no
file of `globals` may import it. Where it is listed is where a round
would make it, which for a file another imports is that file's place.

A file of `globals` outside a ring may import one of it where it is
listed after the ring's first listed file. The ring's turn is then
taken before its own and it reads the buffers that turn made, as it
reads those of any file of `globals` it imports, and it counts as
naming whatever any file of the ring names. Listed before, its own
turn would be the one to make the ring in a round, starting at another
file than the first listed, and there is no plan.

There is no plan, and the two rounds run as described above, where a
turn is not known ahead: an import leads to a file of `globals` that
is itself inferred again, since it could name what a file inferred after
it declares, the importing file among them, or files of `globals`
import each other in a ring and one could name what a file inferred
after them declares, or a file of `globals` listed before the ring's
first imports one of them, or one of them imports a file of another
ring, or a file reads a first buffer the turn makes
otherwise, or the ring's one turn is not known to write what two rounds
would, or an import leads to a cached file, whose
buffer was made with globals nothing here knows; or one file of
`globals` declares a module while any of them imports, since a
declared module stands in for the file a specifier means once its
buffer is made. A cached file of `globals` and one that cannot be read
leave no plan either.

### Globals from other files

`inferTypes()`'s `globals` option is a list of type buffers, and a name
that resolves to nothing in the program is looked up in them after the
standard library. A buffer already lists what its file declares at the top
level: a script's exports section _is_ its globals, which is how the
library's own buffer is written. So nothing new is stored for this, and a
globals buffer is read by the same code that reads the library's and an
imported file's — a `ForeignSource` whose origin is `global` and whose
specifier is none.

What had to be added is the one bit that tells the two kinds of file
apart, since a module's exports section looks the same and means something
else. The walk sets `TYPES_F_MODULE` in the header's flags word for a file
with an `import` or an `export` at its top level, and a buffer that
carries it contributes no globals but those it declares in
`declare global`, below. A host can therefore pass every buffer in reach.

A name is read from the **one** buffer that declares it:

- A value, `config`, `load()`, is the type the buffer exports for it,
  brought in as an imported value is.
- A class or an interface in a type position, an `extends` clause, or
  after `new` is a reference to a symbol of origin `global` with the
  name and nothing else — the symbol an unresolved name has always had,
  now without `TYS_UNRESOLVED`. The walk follows it by looking the name
  up again, so a member read through it is typed.
- An alias or an enum in a type position is what its name names, brought
  in whole: `Id` is `string | number`. An alias that takes type
  arguments is applied to them as one named through an imported
  namespace is, by `#foreignQualified()`: `Many<string>` is `string[]`.
- A namespace's types are reached by qualified name, `NS.Inner`, the way
  the library's `Intl.DateTimeFormat` is.

Declarations of one global merge across scripts, so what a single buffer
says of a name another buffer declares too is true of a part of it only.
`#globalNamed()` collects every buffer that exports the name and decides
what, if anything, they make between them:

- **One buffer** is the whole of it, as above.
- **A value in one and a type in another** — the usual
  `interface Store` beside `declare const Store` — are read apart: the
  value from the one buffer that makes the name a value, the type from
  the one that makes it a type.
- **Several classes and interfaces** merge into one type where each
  writes the same type parameters, by name: the checker reports any
  others and what it makes of them is not reproduced. Each part's `T`
  is still a record of its own buffer, so a type read from one part is
  rewritten by position for the part it is wanted in terms of —
  `#reparametered()` — before the reference's arguments are applied to
  it; a default is the first part's. There is no one record to follow, so
  the name has no source: `#sourceOf()` answers nothing, which keeps
  every reader of a single record quiet — index signatures, call
  signatures, heritage — and the two that matter ask for the parts
  themselves. A member read goes to `#mergedGlobalMember()`: a member one
  declaration has is that declaration's, one that two have is a method
  with the signatures of both where `#joinedOverloads()` can make
  one, and one that none has is read
  through the bases of each, where all that inherit it agree. And
  `#copyDeclared()` makes one record for all the parts, whichever part
  it is asked for, with the first part's type parameters, so a base
  `interface Wide extends Merged` names inside one script is the whole
  type too.
- **Several functions** — each buffer making the name a function and
  nothing else — are one overloaded function, made by
  `#joinedOverloads()` from the type each buffer exports. The record
  lists the signatures in the buffers' order, and its call order
  (`TP_ORDER`) is the checker's: each later declaration's signatures
  before those of the ones before it, every declaration's in the order
  it tries its own. The checker also moves every signature with a
  parameter written as a literal to the front, which it reads off the
  declaration's syntax. Where every signature is a function declaration
  the file being walked writes, as with two blocks of one ambient
  module in one script, `#writtenOrder()` reads each parameter's
  syntax and gives the checker's order outright. Another file's
  signature says it in its record, by listing itself as its own
  `TP_ORDER`, and `#triedOrder()` puts those first, in the
  declarations' order, and the rest behind them, a later declaration's
  before an earlier one's. A parameter whose type is a literal by
  another route — a name for one, a type argument — is not listed so,
  and its signature is ordered as any other. One record is made for
  each list of signatures, however often the name is read.
- **A function the scripts or the standard library declare and the
  file's own `declare global` blocks declare too** is one function
  again: `#globalValue()` hands what the others make of the name and
  what the blocks do to `#joinedOverloads()`, theirs first, since the
  library and every script are bound before any block. It is not read
  where the blocks declare more than a function under the name, or
  one of them lists what it exports.
- **Anything else** — a function beside a constant, a namespace, an
  enum, declarations whose type parameters differ — is read from none
  of them.

The copy lists every member where the parts add up: no member name
twice, under a name or under a symbol, no two index signatures for one
key, and no part after the first that is called, constructed, or itself
short of a member. A key is `string`, `number`, or `symbol`; one
that is a pattern is compared with no other, so two parts with a pattern
each do not add up. Where they do not, the copy is the first part alone,
marked `TYS_INEXACT`, so the queries answer for a member it has and
decline to list them all.

What each part keeps beside its member run — its members under a symbol
and the index signatures keyed by anything but `string` or `number`
— is one list on the copy too, made by `#importMergedExtra()` in the
order the member run is in. A part with such a list is marked
`TYS_INEXACT` itself and is short of nothing where its list says it is
whole, which is the test for a part after the first; the copy's list is
whole where every part's is. A member under a well-known symbol is read
by `#mergedSymbolMember()`: the member's type where one part alone
writes it, once, and every part lists all it has. Two that write it
write overloads or one property twice, and a base's is not looked for. The class comes first among the parts, since it is the
declaration with a constructor to copy beside it.

The members are listed in the order the checker merges declarations:
every script's in the order `globals` gives the scripts, then each
module's `declare global` block in the order it gives the modules. The
walk and `Types` both put the scripts' buffers before the modules' for
that, and the copy writes its member run by that order even though the
class is the first part.

The standard library is asked first for a **name**, so a script's
`interface Array<T> { }` never replaces the library's. What it adds is
read where a member of the library's interface is looked up:
`#foreignMember()`, asked of the library's buffer, first asks
`#addedMember()` whether a globals buffer declares an interface of that
name with that member. One buffer alone doing so, with the library's own
declaration having no member of the name and the two writing the same
type parameters, makes the member that buffer's — rewritten for the
library's parameters by `#reparametered()`, so that the caller applies
the reference's type arguments as it does to any member of the library.
Asking first is what lets an addition come before a member a base has,
as `name` on `TypeError` comes before `Error`'s. A member two buffers
add, or one the library declares too, is an overload where every
declaration makes it a function — the library's signatures first in the
record and last in the order tried — and is not read otherwise. `#libraryAdded` keeps the buffers that add to each
interface, so a walk given no globals pays one comparison a lookup.

The queries read a library type's property list, call and index
signatures, and flags from the library's buffer, which no script's
additions are in. `Types` takes the same buffers as its own `globals`
option for that reason, and `#libMembersOf()` adds to each record's
names those of the interfaces the buffers declare under the record's
name — after the record's own, before its bases', where the checker
lists them. `#addedNames()` answers `null`, and so the whole list does,
for an addition with an index signature, a base, or type parameters
named otherwise; a primitive whose boxing interface is added to, and a
union read through what `Object` and `Function` have where either is
added to, are not listed at all.

A module declares globals in `declare global { }`, which are none of its
exports. `#writeGlobal()` lists them the way an
[ambient module](#ambient-modules)'s exports are listed — after the file's
own, behind one record flagged `EXF_GLOBAL`, counted by
`TYPES_H_AMBIENT_COUNT` — and `ForeignTypes.globals` is the index of
them: the file's own index for a script, an index over those records for
a module, `null` for a module with no such block. The walk makes its
global sources from that and nothing else changes: a module's globals
merge with a script's by the rules above. Every block of one module is
listed behind the one record. Each block has a scope of its own, and
`#shareBlocks()` reads them as the blocks of one namespace: an
interface two of them declare is one interface, a class beside it one
type with it, and a namespace one namespace, each with one symbol. Any
other name two of them declare is listed once with no meaning bit, and
`#globalNamed()` reads such a name from nowhere, alone or as a part.

The module that declares them uses them as well, and there the scope
analysis is no help: a block's names are declared in the block's own
scope, so a use anywhere else in the file resolves to nothing.
`#ownGlobal()` is the lookup that stands in. It maps each name the
file's blocks declare to its scope symbol, `-1` for one two blocks
declare that are not one — `#shareBlocks()` reads the file's blocks
as the blocks of one namespace, so an interface two of them declare
has one symbol and one record — and answers only for a name neither the library nor a buffer of
`globals` declares, so the order a global is asked for stays the
library, the buffers given, the file. A function two blocks declare
is two symbols and one function: `#globalValue()` asks
`#ownGlobalFunction()` for it, which joins the signatures of each
block in the order written as `#blockFunction()` joins those of an
ambient module's declarations, and not where a block lists its
exports. `#ownGlobal()` is asked in four places and no
others: `#resolvedSymbol()` when a type's name resolved to nothing,
`#classType()` for an `extends`, `#globalValue()` for a value, and
`#noteDeprecated()` for a reference. A type read this way is the local
symbol's, exactly as if the scope had resolved it. A value is the
symbol's declared type and never goes through `#narrowedType()`: the
scope buffer holds no reference to it, so nothing here could say which
assignments reach a use, and reading it as declared is what a file
given this one's buffer does.

A name the library or a buffer declares keeps its foreign symbol, so the
block's own interface of that name is one more part of it that no source
holds. `#namedMember()` asks `#ownAddedMember()` before it asks the
foreign buffers: a member the block's interface has itself, which no
other declaration has or inherits, is the block's, read with
`#applied()` for the reference's type arguments as a local interface's
is. The block has to write the type parameters the others write. A
member another declaration has too is a repeat or an overload. It is
read where one script alone declares the global. A method of both is an overload: `#joinedOverloads()` makes
one method of the two, the script's signatures first, since every
script is bound before any block, and a call selects among them as it
does among a function's overloads. Written as optional by either side,
the method may be absent, and the two are joined without the
`undefined` an optional one carries, which the whole is then given.
A property of both is a repeat, and
is the script's, since the checker reads the first declaration of a
property and reports the others; `readonly` on either side changes
nothing of the type, and neither does `?` in the block: the property
is optional exactly where the script writes it so. A property of the
script's beside a method here is the script's in the same way. A method
of the script's beside a property here is the script's method, to
which the property adds no signature; but written as optional the
property makes the method one that may be absent, since the name is
optional where any declaration of it says so. An accessor counts as a
property on the script's side, and is the one read whatever the block
writes, unless it only sets, which gives nothing to read; on the
block's side it adds nothing to a method of the script's, where it is
all the block writes under the name. Both are read for the reference's type arguments,
each side's member rewritten before the two are joined. A parameter
a type argument makes a literal is not one written as a literal, and
its signature is tried in its declaration's turn; one that is written
as a literal is tried first, whichever side writes it.

A name the block writes as both a method and a property is one member
of the block's before it is the script's, and `#keptKinds()` says
what the checker keeps of it. The first written says which the name
is. A property after a method is kept beside it and adds no signature,
and a method after a property is an error that is left out, so the
methods that count are those written before the first property: led by
a method they overload the script's method, and led by a property they
add nothing to it. The name is optional where one that is kept says so.

A member the script's declaration does not write but inherits is the
block's alone, since what a type declares comes before what a base of
it has.

A file that declares a name as a class and an interface both has a
record for each, and exports the first. Neither holds the other's
members. `ForeignTypes.isSplit()` finds such a record, by a second
class or interface that carries its symbol from another declaration,
and `halvesOf()` lists the others. A member is read from the one
record that writes its name, which `#memberHolder()` finds, for a
name a file imports as for a global: `b.n` is the interface's `n`
where the class is the record exported. A name two of them write is an
overload or a repeat and is read from neither, so it has no type
rather than the type one record gives it — but for a method the class
and the interface each write once, neither optional:
`#sharedMethods()` reads the two and joins them as
`#joinedOverloads()` joins the local ones, in the order the two are
written in. The order is known by the node each record carries, which
is the first declaration's, so a class whose node comes before the
interface's comes before every declaration of the interface. An
interface that comes first may be written again after the class, and
its one record does not say, but each signature carries its own node:
the method is read where every signature the interface gives it is
written before the class, and has no type where one is written after.
A member of another record
than the first is read only where none of them has type parameters, a
call or a construct signature, or a member its run leaves out, which
`#joinsHalves()` says, and a name none writes is the first's to
inherit only where no other has a base. What the block writes is then
read against the record that holds the name, as against a script's one
declaration. `#copyDeclared()` copies the records as pieces of one
type on the same terms and leaves out the names two share. Where
they share none, the copy lists every member the type has, in the
order the declarations write them, which each member's own node
says: `a`, `n`, `p` for a `class Box { a = 1 }` beside an
`interface Box { n(): 1; p: 1 }`. A name two of them write is listed
too where it is a method `#sharedMethods()` reads, once, where it is
first written and as the overloads the declarations make together:
`m`, `x`, `y` for a `class Sh { m(): 1; x = 1 }` beside an
`interface Sh { m(a: string): 2; y: 2 }`. Where a shared name is not
read, a property or an optional method, the copy leaves it out and
is still marked as not listing every member.

Any other member the two sides both have is not read from
either, here or in the buffers: a name the block writes as a
method and an accessor, an accessor of the script's that only sets, a member of
the library's interface, and a global that two scripts or another
module's block declare as well.

`Types` lists the two parts as one type. The pass that finds which
declarations of the file make one type, `#declarationsIn()`, notes each
class and interface written straight into a `declare global` block,
and `#joinGlobals()` then looks for the copy the walk made of a global
of that name — a record with no node whose symbol's origin is
`TYO_GLOBAL` — and makes the copy and the block's interfaces the
records of one type, the copy first: every script's declarations merge
before any module's block. That holds where the queries were given the
buffers the walk was and no module among them adds to the name, since
which of two modules comes first is the order of the program's files,
which nothing here knows; and where the block's interfaces are all the
file says of the name, with the copy's type parameters under the same
names — every declaration of one interface has to write them alike, and
a member is read through whichever record declares it — and with no
member the copy has too, under a name or a symbol, no index signature
for a key another record indexes by, and none by a symbol or a pattern,
which is not compared. A method is the exception: where every record
that writes a name writes a method that is neither optional nor an
accessor, the name is one method, listed where it is first written,
and `#declaredTogether()` answers it as it answers a method a class
and an interface both declare, with the copy placed before every
declaration of the file, since it has no node to place it by. The
signatures are listed in that order and a call tries the last
declaration's first, which is what the checker does with the
declarations of one interface. A block's interface may extend: the structure
lists each record and then its bases, so the copy's bases come before
the block's, as the checker has them, and `#propertyType()` looks in
the bases of every record of a type that has no type parameters.
Anywhere else both the copy and the block's interfaces are marked as
not the whole type, and no list is given. `#propertyType()` does not
answer a method off a record marked so, nor off a copy that is
inexact — the copy of a global several scripts declare holds what the
first of them writes — since one record's signatures are not the
method where another declaration may add overloads to it. A property
is still read: every declaration has to write it alike. A script's own class or
interface at its top level is marked the same way where a buffer given
declares the name: the two are one type to the checker, in an order
that is the program's.

#### Ambient modules

A script declares modules as well as globals: `declare module "name" { }`
at its top level. What such a module exports is no export of the script's,
so it is written **after** them, in the same section and the same record:
`#writeAmbient()` writes one record flagged `EXF_MODULE` whose name is the
module's, then the module's exports, then the next module.
`TYPES_H_EXPORT_COUNT` goes on counting the script's own exports and
`TYPES_H_AMBIENT_COUNT` counts the rest, so everything that lists a
file's exports — `typeExportsOf()`, the globals lookup, `export *` — reads
exactly what it read before, and a buffer with no ambient module differs
from one written without the feature by a header word.

The exports of a body are listed by the code that lists a module's,
`#exportStatement()`, with one rule on top: in an ambient module every
declaration is exported unless the body has an `export { }`, an
`export * from`, an `export =`, or an `export default` of an expression,
and that is decided per body, as the checker decides it. The names listed
so far are kept per module, so two modules can export one name.

A script that declares a module twice has two bodies and two scopes, and
the module is listed once from both. The bodies are the blocks of one
module as the blocks of a namespace are, so `#shareBlocks()` is handed
the declarations of each name together, as it is the `declare global`
blocks: an interface two of them declare is given one scope symbol and
is one record with every body's members, a class one declares beside
it is one type with it, and a namespace is one namespace. Each body
decides by itself what it exports, so a body with a list of exports
keeps what the list leaves out to itself. Any other name both bodies
declare — a function, a variable, a class in each — is still two scope
symbols whose declarations the checker merges; no record here
describes the result, so the name is listed with no meaning bit and no
type: "not known". The one result that is described is a function:
where every symbol of the name is declared by function declarations
alone, `#blockFunction()` hands their types to `#joinedOverloads()` in
the order they are written and `#exportSection()` lists that as the
name's value — unless one is deprecated, which the others may not be,
or a block of the module lists its exports, `export { f }`, whose
names are aliases the checker does not merge.

A function that several **buffers** declare in one module is joined
where it is imported: two scripts that each write
`declare module "pkg" { function f(…): … }`, or a module that adds a
signature to one a script or a file declares. `#declareBinding()` asks
`#moduleFunction()`, which reads the name's value from every buffer
`#partsOf()` lists for the specifier and hands them to
`#joinedOverloads()` in that order — the scripts' and then what adds
to them, which is the order the checker lists the signatures in. It is
not joined where a buffer declares a type or a namespace under the
name too, and a read through a namespace import does not ask.

An interface several blocks share has a list of type parameters for
each declaration, in blocks whose scope symbols differ, so
`#nameDeclaredParameters()` names them from `#sharedInterfaces` and
not from the first symbol's definitions: a file that imports the
interface replaces every declaration's `T`, where it once left the
later blocks' standing.

The reading side is `ForeignTypes.modules`: for each `EXF_MODULE` record,
an index of its own over the same buffer, whose `entries` are the
positions of that module's records where the file's own index has
`0…exportCount`. Everything that reads an imported file reads through
such an index unchanged. `#moduleTypes()` chooses it: a specifier that is
no path is an ambient module where **one** of the globals buffers declares
it, is read name by name where several do — below — and only otherwise
the buffer `imports` gives. That order is
the checker's, which looks for an ambient module before it resolves a
file. `inferProgramTypes()` keeps to it by never asking its host to
resolve such a specifier.

`export = name` is listed as an export named `export=`
(`EXPORT_ASSIGN`), a name no module can export, with the meanings and
types of the name it assigns. `import x = require("m")` is an import of
that name: `#importedName()` answers `export=` for it, and where the
module's buffer has no such export the binding is the module as a whole,
which `#namespaceImports` records so that `x.member` reads as
`ns.member` does. `export *` and a namespace's members skip the name.

An `import` declaration reaches the same export. `#assignedExport()`
says how, for a specifier: a default import is an import of `export=`
where one buffer of the module has that export, none has a `default`,
and what is assigned is no reference and has no member named `default`
— the one case where the checker's default is something else. An
`import *` is too, where what is assigned is in addition nothing called
or constructed: under `esModuleInterop` the checker wraps one of those
in a type with a `default` of its own, and without it the import does
not compile. `#importedName()` answers `export=` for either, so the
binding's symbol is the one `import x = require()` makes and nothing
after it tells them apart.

**Which buffers a specifier means** is `#partsOf()`, and it answers with
a whole and a list of parts. The whole is the one buffer that says
everything of the module: the ambient module of that name where one
script declares it, else the buffer in `imports`, else — for a specifier
`imports` has no key for — the pattern that fits best, by the length of
the text before its `*`, with a tie fitting none. `imports` holding
`null` is a key: the host resolved the specifier to a file, and a file
comes before a pattern whether or not its buffer is to hand, which is why
the native binding is handed those specifiers as a third list. The parts
are every buffer that declares the module without being the whole of it:
each script where several declare it, and each module file in `globals`
with a `declare module` of that name. A module file writes those bodies
exactly as a script does, under `EXF_MODULE`; that they add to a module
rather than declare one is the reader's knowledge, from the file's being
a module.

With parts, a name is read from one buffer: `#sourceOf()` answers the
whole where it exports the name, else the one part that does, else
nothing. A part is a `ForeignSource` of its own flagged `part`, so that
a class it declares without exporting is found in it again
(`#partHidden`). `import * as ns` of a module with parts and no whole
is not known.

One thing merges: the members of a class or an interface. A member
lookup in a buffer of a module — `#foreignMember()`, so a base's
members too — first asks `#moduleAddedMember()` whether another buffer
of the same module declares an interface under the record's exported
name with that member. Where one does, the member is that buffer's,
rewritten for the first buffer's type parameters by `#reparametered()`;
where the first has it as well, or two others do, they are overloads
for `#joinedOverloads()` to join, the module's own first in the record.
`#otherParts()` keeps each source's other buffers, so a module one
buffer describes pays one lookup. The copy `#copyDeclared()` makes of
such a record is marked `TYS_INEXACT`, since it lists the first
buffer's members alone, and the queries decline to list them.

What is not read: the names `export * from` and an `import` bring into
an ambient body from a module the script was not given; a named
import of a module with `export =`; an augmentation
under a relative specifier, which would need the host's resolution to
match; and an augmentation in the file that writes it.

As with an imported file, every class and interface the file names from a
globals buffer is copied into the file's own buffer by `#copyForeign()`,
which is what lets a file that imports `class Mine extends Point` read
`Point`'s members with no globals of its own. The `Types` queries follow
a `global` name into that copy too. A name a scope of the file declares
is followed through its scope symbol; a global has none, and neither has
a class another file declares without exporting it, so for a symbol of
origin `global`, `file`, or `package` with no scope symbol the queries
find the record that carries the symbol — indexed once, on the first such
question. A name nothing was copied for is still "not known".

### The standard library

The other buffer read this way is the standard library's.
`scripts/types/generate-lib.mjs` builds it by running TypeScript's own
`lib.*.d.ts` files — `lib.esnext.d.ts` and every file it references, 80 of
them, with no DOM — through `parse()`, `analyze()`, and `inferTypes()` as
one script, where every top-level declaration is a global and so an export.
The result is committed twice, base64-encoded: as `src/types/lib-buffer.ts`
for this walk and as `lib_types.b64` beside the Rust one, which has to read
the same bytes to write the same buffers. It is decoded on first use and
kept for the life of the process.

The committed buffer is what `inferTypes()` wrote with one section emptied:
the node-type index, which says what type each node has. The library is
reached by the names it exports and its syntax tree is not kept, so nothing
could look a node up, and the index was a quarter of the buffer.

Three things read it:

- **a member of a library type** — `map.get(key)`, `array.includes(x)`,
  `date.getTime()` — read through a reference whose symbol's origin is
  `lib`;
- **a member of a primitive** — `"abc".toUpperCase()`, `count.toFixed(2)`
  — which is read through the interface the primitive is boxed as:
  `String` for a string, a string literal, and a template literal type,
  `Number`, `BigInt`, `Boolean`, and `Symbol` for the others. A tuple is
  read the same way for every member but `length` and its indexes: as an
  `Array`, or a `ReadonlyArray`, of the union of its elements. An
  enum and a member of one are read as the primitive their values are:
  `Number` when every member is a number, `String` when every member is
  a string, and for an enum with some of each, the union of what both
  interfaces say, when both say something. A member whose value the file
  does not settle may be either, so an enum with one is not read at all;
- **a global value** — `Math`, `JSON`, `parseInt`, `NaN` — which is a name
  that resolves to nothing in the file and that the library exports a value
  for.

The buffer is a product of the walk, so it is stale as soon as the walk
writes something different for a declaration file, or the TypeScript
dependency moves. `src/types/lib-types.spec.ts` builds it again on every
test run and fails when the committed copy differs; `npm run
build:lib-types` regenerates it. `inferTypes()`'s `lib: false` reads a
program without it, which is how the library itself has to be read.

What the library's buffer does not give is listed under
[Deliberate silence](#deliberate-silence).

### The primitives' members, for the queries

The walk brings a member of `String` into a file's buffer when the program
reads it. A query asked what `toUpperCase` is on a `string` may be asked
of a program that never read it, and has no walk to bring it in: `Types`
reads a finished buffer, and the bringing-in — a reference to `RegExp`
kept as a name, an optional parameter's markers, an overload's call order —
is a thousand lines of the walk that write through its builder.

So the walk is run for it, ahead of time. `scripts/types/boxed-source.mjs`
writes a program that reads every member of the five boxing interfaces,

```ts
declare const value0: string;
export const string = {
	toString: value0.toString,
	charAt: value0.charAt /* … */,
};
```

and `scripts/types/generate-boxed.mjs` commits what `inferTypes()` writes
for it as `src/types/boxed-buffer.ts`: under an export named for each
primitive, an object type whose members are the interface's, each typed
exactly as the walk types it in any file. Two words of each are written
over afterwards, because an object literal cannot say them: a member's
flags are the ones the library declares it with — a method, readonly,
deprecated — and the object is marked `TYS_INEXACT` where the library's
interface is, which it is for a member under a computed key. `String`,
`BigInt`, and `Symbol` each have one, `[Symbol.iterator]` and its kin,
which a list of their members names from
[the list made beside the library's buffer](#members-under-a-symbol).

Only the queries read this buffer, and they are TypeScript alone, so it has
no copy beside the Rust walk. `TypesOverlay.mount()` copies its records in
beside the file's the first time a primitive is asked about, every ID in
them moved past the file's own: a type by the file's type count, a member,
a symbol, and a string likewise, and each list copied into the made pool.
A mounted record has no node, and a mounted symbol names its type and
nothing in the program's scopes — which is what the walk writes for a type
it brought in from the library, so every query reads one as it reads the
other.
`src/types/boxed-types.spec.ts` fails when a member is typed any other
way, as it fails when the committed buffer is not the one the walk writes
today. `npm run build:lib-types` regenerates it after the library's.

#### A library type's members

A member of a class or an interface of the library is read by type from
the library's own buffer, which `mount()` copies in the same way the
first time one is asked about — every record of it, since a member's type
may name any other: a type parameter with its constraint and default, a
template literal type's texts, a tuple's markers, a predicate, and each
type's type parameters, signatures, and `TP_EXTRA` list. Every symbol of
that buffer is the library's here, `TYO_LIB`, so a reference inside it
reads as a reference to the library does in any file: by name, and
followed by no query but this one. Several buffers are mounted side by
side, each with its strings past the one before.

`propertyTypeIdById()`, `propertyFlagsById()`, and `propertyIdById()`
find the record by the name a reference carries — `Array` or
`ReadonlyArray` for an array — and read the member as they read one of
the file's: through the bases the library writes, and with the
reference's type arguments in place of the record's type parameters,
which a record declared more than once has a set of for each
declaration. A method with type parameters of its own keeps them, with
the arguments written in beside them:
`<U>(callbackfn: (value: string, index: number, array: string[]) => U, thisArg?: any) => U[]`
for the `map` of a `string[]`. A member whose type cannot be written
out with the arguments, an intersection, is answered as the library
declares it. A member under a well-known symbol is on the
record's list, and a primitive's is read from the library's record of
its boxing interface, since the buffer made ahead of time for the
primitives is an object literal's and has no such list.

A tuple is found the same way, as the `Array` or `ReadonlyArray` the
checker has it extend, and its one type argument is made here: the union
of its elements, an optional one with `undefined` beside it and a rest
element by the element of its array. A tuple with an element that is no
such type, `[...T, 1]`, or whose union this cannot reduce, is not read.
What a tuple declares itself is the tuple's and not the array's, and is
read off its elements: the member at each position before a rest element
is that element, with `undefined` beside an optional one, and `length`
is a `number` where there is a rest element. For a tuple of fixed size
`length` is a number literal, one for each size it can have, which the
queries have no way to make, and it is not answered.

A type declared inside a namespace of the library's, `Intl.Collator`,
is found by its own name. The library adds to `Intl.NumberFormat` in a
`namespace Intl` block for each version of the language, and the walk
makes one record of them all, as it does of
[an interface several blocks of any namespace declare](#a-namespace-written-in-several-blocks).
A name more than one class or interface of the buffer still carries is
no type any one record is, and every query that reads the record answers
"no idea" for it: the members, the bases, the index signatures. Only its
type arguments are read, since every declaration writes the same type
parameters. A record found this way has its
members under a symbol on its own `TP_EXTRA` list, where a record at the
library's top is looked up in the list made beside the buffer.

Not read this way: a tuple, which has members by position; and a
type the file declares more of or a buffer given as a global adds to,
where the library's signature of a member may be one of several. The
lists of names — `propertyNamesById()` and the rest — still come from
the library's names alone, as [described below](#members-under-a-symbol).

Which interface a type is boxed as is read off its flags. An enum's
member is a number literal or a string literal as well as an enum
literal, and is boxed as that; an enum is boxed as its members are where
every one is the same kind, and is left alone where it has both, since
its members then share only what `Number` and `String` both declare.

A file may add to a boxing interface, and what it adds is not in the
buffer the walk wrote ahead of time, so a primitive of such a file is
left alone. That is a file that declares an interface or a class of the
interface's name where the name is the global: at the top of a script —
a file with no `import` or `export` — or in a scope the queries cannot
place, as `declare global` is. A module's own `interface String`, and a
class of that name inside a function, are other types that share a name,
and the primitive is read as the library's `String` all the same.

### The structure a query puts together

`getPropertyNames()`, `getBaseTypeIds()`, and `getIndexSignatures()` each
list something whole, so each answers only where the whole structure of the
type is known. The walk records less than that for several types, by
design: a member list it could not finish is marked `TYS_INEXACT`, a class
and the interface that adds to it stay two records, and a base in the
standard library is a reference to a name. The queries make up the
difference from the syntax tree and the library's buffer, and answer
`null` wherever they cannot.

- **An inexact record.** The declaration says why the record is inexact,
  and the query reads it: every declaration of an interface, the one type
  literal, or the object literal the record was made of. A record of
  another file's has no declaration here, and is read by its
  [`TP_EXTRA` list](#what-the-record-does-not-hold) instead, where that list says it is
  all the record leaves out; one with no list, or a list that is short,
  is `null`. The record holds
  an index signature only where its key is written `string` or `number`.
  For any other the walk reads the key's type all the same and records it
  against the key's node, and the query makes of it one signature for
  each key type it stands for: `TYPE_SYMBOL` for `symbol`, the pattern's
  type for a template pattern, two signatures for `string | number`, and
  those of what a name stands for, `type Key = string` and the library's
  `PropertyKey` among them. A key that is anything else — an enum, a
  name nothing declares — is `null`. A class's body is
  read the same way. Anything else that made the record inexact — a call
  signature, a key computed from a name that is no literal's — is `null`,
  as it was.
- **An object literal.** Its record holds the members written under a
  plain key, and the rest is read off the literal as the checker makes
  it.
    - _A computed key._ Where its type is one string literal, or a number
      literal whose text is the name it is read by — `7`, and not `0x7` —
      or the key is a well-known symbol, it names a member. Where its
      type is `string`, `number`, `symbol`, or a union of literals of one
      of those, it names none and the literal has an index signature for
      that key instead. The signature's type is a union the checker
      makes of the properties': every one not under a symbol for a
      string's, those under a number — by a computed key or by a name
      a number reads back as — for a number's, and those under a symbol
      for a symbol's. The queries make that union where each such
      property is a string, a number, a bigint, or a boolean once
      widened, or is `null` or `undefined`, and list the signature
      with `TYPE_NONE` for its type otherwise. The checker reduces the
      union by subtype, which for an object type means comparing
      structures: a number is a subtype of an interface with no
      member, and of no other. Nothing here compares them, so a
      property typed by a reference to a class or an interface of the
      file is answered only where every property is that one type,
      `null` and `undefined` aside. The empty object literal is the
      one case that needs no comparing — every type but `null` and
      `undefined` is a subtype of `{}` — so a literal with a `{}`
      among such properties, or among functions and methods, answers
      `{}`. Another object literal beside it does not: the checker
      reads fresh object literals together, each given the other's
      members as optional. Two more comparisons are settled without
      reading structures. A function with no type parameter that
      returns a built-in type, `() => number` or
      `(a: string) => string`, is a subtype of no primitive and no
      array, so it is listed beside them, `number | (() => number)`:
      two with the same parameters that return the same are one type,
      and one whose parameters are the first of another's
      that returns the same is a subtype of it, so the
      other alone is listed, which `#isShorterFunction()` says:
      `number | ((a: string) => string)` beside a `() => string`.
      A parameter may be optional: one the first may leave out is a
      subtype's where the second's has to be there, since its type
      has `undefined` in it, so `(a: number) => number` alone is
      listed beside an `(a?: number) => number`, and that only for a
      primitive's parameter. The wider of the two may end in a rest
      parameter of one primitive, which stands for every parameter the
      other has from there on, so `(...a: number[]) => number` alone
      is listed beside a `() => number` and an
      `(a: number) => number`; one with a rest parameter is a
      subtype of none without, and two that both have one are left to
      the checker unless they are written alike.
      Two that differ otherwise are left to the checker. A function
      stands beside a class or an interface too,
      `C | (() => number)`, where that has one declaration, extends
      nothing, has no signature to be called by, and declares a
      member that is not optional and that neither `Function` nor
      `Object` has: a function is then no subtype of it. And a
      class or an interface is listed beside an array of one
      primitive, `number[] | C`, where it has one declaration,
      extends nothing, declares no `length`, and declares a member
      an array lacks that is not optional, which `#isApartFromArrays()`
      says: neither is then a subtype of the other. It is readonly in a literal
      read as constant — `as const`, an argument for a `const` type
      parameter — and only a literal that initializes a variable with no
      annotation is known not to be, so only that one answers. A key
      that is `any`, an enum, or a unique symbol is `null`.
    - _A spread_ copies an object's own enumerable properties. That is
      every member of an object type but those a class declares as
      methods and accessors, which live on its prototype, and those it
      declares private or protected. A method an interface declares is
      copied: nothing says where it lives. The nearest declaration of a
      name decides, so a field a subclass turns into an accessor is left
      behind. A private member the spread leaves behind takes the
      literal's own member of that name with it, as the checker has it,
      and that literal is `null`.
    - _A spread of a union_ makes the literal a union: one object type
      for each constituent's spread. Its properties are then a union's,
      as "A union" below has it, with every other member of the
      literal in each constituent. Beside `undefined` or `null`, a
      single object's members are copied and made optional, which
      changes no name. Two such spreads in one literal multiply, and are
      `null`.
    - _An index signature_ survives a spread only where both sides have
      one for the key, and never readonly. A literal that is one spread
      and nothing else has the signatures of what it spreads;
      `{ ...indexed, a: 1 }` has none, since `{ a: 1 }` has none. Two
      indexed spreads, or one beside a computed key that makes a
      signature, would have to be compared, and are `null`.
- **Declarations that are one type.** Two declarations of a class or an
  interface are one type where they are in one scope — a class and the
  interface that adds to it — and where each is exported from a namespace
  of one name, since a namespace written twice is one namespace. The walk
  merges the interfaces of one scope into one record and leaves the rest
  as it found them, so the queries read the records together: the
  class's first. Two declarations in different blocks or functions are
  two types that share a name, and each is read on its own.

    The queries have no scopes to ask, so a declaration's scope is read off
    the syntax tree: the block, the `switch`, or the namespace body it is
    written in, or none at the top of the file. A namespace's is named by
    the path of namespaces to it, so that two bodies of one namespace are
    one scope for what they export. An ambient namespace exports every
    declaration in its body unasked, so one written `declare`, or inside
    one that is, is read that way — unless its body has an export that
    is no declaration, `export {}` or `export =`, after which only what
    says `export` is exported. What such a body does not export is
    local to that body, and its scope is the body itself. So is what a
    namespace that is not ambient does not export — in a file that is no
    declaration file, which the text does not say: every namespace of a
    declaration file is ambient. The `declaration` option of `Types`
    says which, `true` making every namespace ambient and `false` every
    unexported declaration its body's own. A namespace written with a
    dotted name, `namespace N.M`, is `M` exported from `N`, and is named
    by that path. Two places leave the scope unknown: a declaration a
    namespace that is not ambient does not export, where the option was
    left out; and one in `declare global` or `declare module "name"`. A
    name with a declaration in such a place and any other declaration is
    `null`.

- **A base that is an expression.** The walk leaves `extends mixin(Base)`
  out of the class's bases, and types the expression. Where that type is a
  class's constructor, the base is its instance type.
- **A base in the standard library.** The names of its members are read
  from the library's buffer, its own and those of what it extends there.
  Only the names: an ID of that buffer means nothing in this one, so the
  types of those members are read as before, through
  `getPropertyTypeId()`. A library type with a call signature is
  `null`. One this file declares more of is `null` too, unless every
  declaration is an `interface` at the top of a script, which is the
  global's: `#ownAddedNames()` reads the names off those records, and
  they follow the library's own and come before its members under a
  symbol, which the checker lists last. The record such a declaration
  makes is read the same way — `#globalInterface()` says it is the
  library's type and not the file's alone — and so is a primitive
  whose boxing interface the script adds to. One with an index
  signature lists its names and answers `null` for its index signatures,
  whose types have no ID here.

    What a library type itself extends is asked of the library's buffer
    too: `TypeError` extends `Error`. That base is a type of the other
    buffer, so `getBaseTypeIds()` answers with a reference made for it
    beside this one — `TypesOverlay.libReference()`, a record shaped as
    the walk shapes a reference to a library name, with a symbol of its
    own whose origin is the library. Every query reads it as it reads the
    `Error` a program writes, and asking for its bases walks on up. A
    base written with type arguments, `IteratorObject<T, TReturn,
TNext>`, has them in the library's own type parameters, and is
    written out as it is declared, the way a generic class of the file
    answers `Base<T>`: `TypesOverlay.libReferenceTo()` makes the
    reference, and `libTypeParameter()` a type parameter that carries
    the name and nothing else. An argument that is neither that, an
    intrinsic type, nor a bare name of the library's is the library's
    own record of the base, [mounted](#a-library-types-members). An
    array is a shape no name makes, so `RegExpMatchArray`'s base is
    made of an array the library's buffer holds, with the element the
    base is written with: `string[]`.

- **A class of another file.** A class the walk copied from another
  file's buffer has no declaration here to read. Its record lists the
  bases the copy kept: a class or an interface of that file, copied in
  turn, and a base of the standard library's, which is a name any file
  reads. Whether that list is all of them is what `TYS_INEXACT` says.
  The walk sets the bit on a class whose `extends` it recorded no base
  for, `extends mixin(Base)`, when it walks the file that declares the
  class, and the copy carries it. So a copied class with the bit clear
  lists every base it has, and its members are those of its record and
  its bases'. One with the bit set is `null`, unless its `TP_EXTRA` list
  says the list is all the record leaves out: the walk leaves that list
  short for a class whose base it did not record.
- <a id="members-under-a-symbol"></a>**A member under a symbol.** No
  record holds a member whose key is computed, and a type that declares
  one is marked `TYS_INEXACT`. Where the key is a well-known symbol,
  `[Symbol.iterator]`, the queries name the member as it is written and
  list it. For a class, an interface, a type literal, or an object
  literal of this file they read the key off the declaration. `Symbol`
  has to be the global there, and the queries have no scopes to ask, so
  it is taken to be only in a file where every `Symbol` is written
  before a `.` or as what is called — where it declares nothing. For a
  type of the library, `scripts/types/generate-lib.mjs` writes
  `src/types/lib-symbols.ts` beside the buffer: the symbol members of
  each class and interface, read off the library's syntax tree, for
  those whose record leaves out nothing else. `lib-types.spec.ts` holds
  it to the library as it holds the buffer. For a class, an interface,
  or a type literal the member is also on the record's `TP_EXTRA` list,
  with a type, flags, and a declaration, which is where
  `propertyTypeIdById()`, `propertyFlagsById()`, and
  `propertyDeclarationById()` read it, through bases as they read a
  member under a name — and where a type of another file's buffer is
  listed from. A member of a library type or of a primitive is read off
  the same list of [the library's own record](#a-library-types-members),
  and one of an object literal off the list its own record keeps. A key
  that is a
  symbol the file made is named too, `[key]`: the key's recorded type
  has to be a `unique symbol`, and the
  name is the one variable declared with that type — found by the
  handle the type carries, which is the declarator's name for
  `const key = Symbol()`, its annotation for `unique symbol`, and
  the local name of an import specifier for a symbol another file
  made. A key written `N.key`, for a namespace `N` of the file that
  exports the constant, is named by what `#namespaceExport()` finds
  under the name in any of the namespace's blocks. A name
  two such symbols share tells neither apart, and a name written with
  an escape is not the text the checker prints, so either leaves the
  type `null`. The walk types no expression inside a type, so a key
  written in an interface or a type literal is recorded on its own, by
  `#recordMadeKeys()`, once every constant has its type. A symbol that
  is imported or a class's static member has no declarator here, so
  those stay `null`. The walk names the same members itself, by
  `#madeSymbolNames()` — every `const` annotated `unique symbol`, or
  with no annotation and `Symbol()` or `Symbol.for()` for a value,
  whose name no other such constant in the file has — and puts each on
  the `TP_EXTRA` list as it does a member under a well-known symbol,
  which is where its type, flags, and declaration are read. The name
  tells a symbol apart in one file only, so a list copied from another
  file's buffer drops such a member and is marked short.
- **A namespace.** A namespace read as a value has the properties its
  blocks export that are values, and the walk's record of it is no list
  of them in the checker's order: one record a block, each with the
  members of them all. So `#namespaceNames()` reads the blocks
  themselves. The checker binds a block's function declarations before
  its other statements, and a namespace's blocks in the order they are
  written, so the names are each block's functions and then its
  variables, classes, enums, and those of its namespaces that are
  values — `#isInstantiated()`, anything but interfaces and type
  aliases at any depth — a name where it is first bound. A block that
  is not ambient lists what is written `export`; an ambient one lists
  everything, and which a block of a file that may be a declaration
  file is, `#namespaceAmbience()` does not say, so a declaration
  without `export` there leaves the list `null`. So does everything
  that binds a name some other way: an import, `export import`, a list
  `export { a }`, which also ends an ambient block's exporting of
  everything, a pattern, and a name written with an escape. A record
  under the namespace's symbol that is no block of it — a function, a
  class, or an enum it is one with — leaves it `null` too; an
  interface of the name adds no value and is passed over. At the top
  of a script the namespace is one with any other the program declares
  under its name, so one named as the standard library or a global
  names anything has no list. What another file adds by
  `declare module` or `declare global` the queries of this file are
  not told.
- **A union.** The names the checker finds in every constituent, and it
  finds a name in more ways than a constituent's list of members: through
  an index signature, by `string` for any name and by `number` for a
  name that is a number; among the members of `Object`, which every
  object has, and of `Function`, which every function has; and, in an
  object literal, as a member it lacks and is given as `undefined`. A
  primitive is read as the interface that boxes it. Nothing is a member
  of `undefined`, `null`, or `void`, so a union with one of them has no
  properties.

    Which names it then lists turns on order. The checker walks the
    constituents in the order it made their types, collecting the names
    each declares, and stops after the first that has no index signature.
    The built-in primitives it made before any program was read, always in
    one order — `string`, `number`, `bigint`, the booleans, `symbol` — so
    a union with `number` in it lists what `Number` declares and no more.
    Past those the order is the checker's own affair, and the queries
    answer only where it cannot matter: where every name found in all
    constituents is one that each constituent with no index signature
    declares itself. `A | Named`, with `toString()` declared by `Named`
    and found in `A` as `Object`'s, lists `toString` or not by which
    comes first, and is `null`. So is a union with a constituent that is
    no such type: an intersection, a type parameter, an enum, a tuple, a
    type indexed by a pattern, a function that is a value, which may have
    had properties assigned to it, and an object literal that spreads. A
    private or protected member is the union's only where every
    constituent has it from one declaration — a class and its subclass —
    which is asked of the member's ID.

A **namespace import**, `import * as ns from "./other"`, is a
reference to a file and no record of this buffer says what it has. Its
names are every value the file exports, and the exports section of that
file's buffer lists them in the order the checker binds them: the
function declarations, then the rest as written, then what each
`export *` brings that is not yet named, `default` never among those.
So the list is read straight from the buffer `Types` is given under
the specifier in its `imports` option, each record with `EXF_VALUE`
by its name. It is `null` wherever the buffer may not be the whole
answer: none was given; the file is no module, or declares one by name;
its header has `TYPES_F_TYPE_NAMES`; a record has no meaning bit
and no `EXF_TYPE_ONLY`, which is skipped whatever else it says,
which says "not known" — a name exported again from a file no buffer
was given for, or `export import`; an `export *` leads to a file it
was not given; or this file, or one of the `globals`, declares a
module by name, which may add to what the file exports. A file that
ends in `export =` is not asked this way at all: the walk types the
import as the value assigned.

### The type arguments a query fills in

A reference records the type arguments the program wrote, and the checker's
`getTypeArguments()` lists more: the default of each type parameter left
out, and before them the type parameters of whatever generic function or
class the declaration sits inside. `Types.typeArgumentIdsById()` adds both
from what the buffers already hold.

A default is the second data word of the type parameter's record. One that
mentions an earlier type parameter is written out with the arguments so far
in place, by the same substitution a made signature uses, and where that
cannot write it the answer is `null`. The type parameters are read off the
record the reference names: a declaration of this file, a record the walk
copied from an imported file's buffer, or — for a name of the standard
library, which the walk copies nothing of until a member is read — the
library's own buffer, looked up by name. An ID of that buffer means nothing
in this one, so a library default is used where it is an intrinsic type,
whose ID is the same everywhere, and where it is a name the library
declares, written with no type arguments: `ArrayBufferLike` for a
`Uint8Array`. That one is a reference made beside this buffer,
`TypesOverlay.libReference()`, as a base of the library's is. A default
that is an object type of this file is written out with the arguments
before it in place, `{ a: number }` for the `B = { a: A }` of a
`Shaped<number>`.

What a declaration is inside is read off the syntax tree: every class and
function around it adds its type parameters, outermost first. A function
expression, an arrow function, and an object literal's method can be typed
by where they are written, and the checker then adds the type parameters of
that type; nothing here reads it, so a declaration inside one of those is
left unanswered.

An array literal has the type arguments of an array or a tuple only as far
as the walk's reading of it is the checker's. The checker reads a literal by
what is around it, so the query answers for a literal with nothing around
it — a variable's initializer where no annotation is written, the operand of
`as const`, and the elements of either — and for no other.

### The signature a query makes

The checker's `getResolvedSignature()` answers a generic call with the
signature instantiated: `(x: string) => string` for `id(s)`. The buffer
records the signature as declared, `(x: T) => T`, and beside it the type
of the call, `string` — which is the declared return type with every type
parameter replaced, because that is how the walk computed it. What the walk
inferred for `T` is not recorded anywhere else, and inferring it again
would be the walk's seven hundred lines of inference run a second time.

`Types.getResolvedSignature()` reads it back instead. It holds the
declared return type against the call's type, one beside the other: a type
parameter on the declared side stands for whatever is across from it, and
a reference, an array, or a tuple is entered argument by argument, so
`T[]` beside `string[]` and `Map<K, V>` beside `Map<string, number>`
each give up their parameters. A `new` of a generic class reads them off
the instance made, `Box<number>`, against the class's own type parameters
in the type index. An object type written out is entered member by
member, where the two list the same members. Then each parameter's type
is written out with those replaced: a type parameter itself, and one
inside a reference, an array, a tuple, a union, a callback, or an
object type's member. A callback with type parameters of its own keeps
them, `derived()` being asked to give the copy the record's, where
what each extends and defaults to mentions nothing that is replaced:
a type parameter's record is not written anew.
`TypesOverlay.derived()` makes each such type as a copy of the record it
came from — the same flags, shape, symbol, node, and parameter markers —
with other types in its list, and the signature the same way, returning
the call's type. An object type is copied by `TypesOverlay.derivedObject()`,
which gives the copy members of its own: the same names and flags, with
the replaced types. That copy holds members and nothing else, so an
object type with a call signature, or one whose record leaves a member
out, is not written out. A copy has no entry in the type index, so the made
signature has no type parameters, which is what it should have.

The return type does not always say. `log<T>(x: T): void` returns
nothing of `T`, and a call a `?.` may stop short has `undefined` added to
its type, which is then no longer the return type with the parameters
replaced. So a type parameter is read from two more places, in this
order:

1. **The type arguments the call writes.** `log<string>(s)` says what
   `T` is, and where the call writes one for every type parameter nothing
   else is read.
2. **The return type**, as above, for a call no `?.` may stop short.
3. **The arguments**, for a type parameter still unknown that a
   parameter's type mentions. The parameter's declared type is held
   against the type of the argument handed to it, exactly as the return
   type is held against the call's.

The third is inference, and the checker's is more than this: it gathers a
candidate from every argument, picks one, widens a literal that is the
argument's own — `log("a")` makes `T` a `string`, where
`declare const k: "a"; log(k)` makes it `"a"` — and holds the result to the
type parameter's constraint. The buffer does not say which literal is an
argument's own, and nothing here tests a constraint. So an argument is
read only where none of that can matter: it is a name, a member, a call,
a `new`, or an assertion, whose type is what it is and not what a
context makes of a literal; what it gives for the type parameter has no
literal, enum member, or unique symbol in it; the type parameter has no
constraint; and no argument is a spread. Two arguments for one type
parameter are the first one's, as the checker has it, which is all the
second parameter is then written with.

One constraint is tested, because it needs no relation: a type parameter
constrained to `string`, `number`, `bigint`, or `boolean` keeps a
literal of that primitive written as its argument, where the checker
widens one for a type parameter with no constraint. So `bound("a")`
through `<T extends string>(x: T)` makes `T` `"a"`. A second argument
for the same type parameter would make a union of the two, and is
answered as declared, as is a constraint that is a union or a set of
literals.

What the made signature returns is the type the walk recorded for the
call, which for a call a `?.` may stop short has the `undefined` the
checker's signature has too. A type predicate is no type a call has, so a
signature that returns one is made only where the predicate mentions no
type parameter, and keeps it.

Everything else is answered as declared, and each case is a place the
reading cannot be trusted or cannot be written:

- a type parameter neither the return type nor an argument gives up as
  above: one behind a union, `opt<T>(x?: T): T | undefined`, a rest
  parameter, a callback's parameter, or an argument that is a literal;
- a parameter whose type mentions a type parameter inside an
  intersection, a template literal type, an object type that is called, an overloaded or generic
  callback, or a type the walk reads past — a conditional, mapped, or
  indexed type, `keyof`, `typeof` — which may mention one unseen;
- a `new` through a generic construct signature, which the walk types as
  the signature declares it, `Box<T>`, with nothing replaced.

A call through a union of functions has no entry among the resolved
calls: no one declaration is its signature. The checker makes one of the
constituents' signatures where they line up, and the query does the same
where that is certain. It reads the callee's type, and asks of each
constituent its one signature — none where it has several, is generic, or
declares a `this` parameter. A `new` through a union is read the same
way through each constituent's one construct signature. All have to take
as many parameters, each optional or rest alike.

**The parameters** are what every constituent takes. Where two take one
type at a position, that is the type. Where they take different types the
checker's parameter is the intersection of them, and the query makes that
for primitives and literals, where it is one of two things: the narrower
of the two, `"a"` for `"a"` beside `string`, or `never`, since nothing is
a `string` and a `number`. Two number literals are compared by the number
each spells, so `16` beside `0x10` is `16`. An intersection of object
types is a type nothing here makes, and is `TYPE_NONE`.

**What it returns** is the union of what each returns, reduced by
subtype. Which type is a subtype of which is the checker's to say, so the
query answers for three cases where it is plain:

- return types that are one type are that type, and the signature is the
  first constituent's own where the parameters are the same too;
- primitives and literals reduce as a union of them reduces anyway, a
  literal giving way to its primitive, with `undefined` giving way to
  `void`;
- classes of this file reduce by what they extend. The checker never
  drops one of two classes for being structurally a subtype of the
  other: it drops a class only where it is _derived_ from the other. So
  two classes neither of which extends the other are both kept, however
  alike. A derived class is dropped where it is plainly a subtype: every
  class on the way up to the other declares only members the other does
  not have, so each inherited member is exactly as the base declares it.
  A member declared again may have another type, and that union is
  `TYPE_NONE`.

Anything else is `TYPE_NONE`: an interface or an object type beside
another, which reduce by their structure; a class beside a primitive,
since a `string` is a subtype of a class with no members; a type
parameter, an intersection, a name from another file; and two different
type predicates. The signature made is a copy of the first with the
parameters and the return type in place.

The made signature is as exact as the type the walk recorded for the
call, and no more: where the walk has a wider type than the checker,
the signature says the wider one. The conformance run grades every signature made against the checker's, the
parameters the query wrote and the return type, wherever the two agree on
the type of the call itself.

## Deliberate silence

Everything here is a _refusal to claim_, not an approximation. Anything the
analysis records that is actually wrong is a bug; anything on this list is
working as designed.

1. **Unmodeled type syntax defers.** Conditional and mapped types,
   `typeof` of anything but a class, `infer`, `import()` types,
   `this` types, and `intrinsic`
   become `TYS_DEFERRED` records with `unknown` flags, and so do the
   `keyof` and indexed-access types [one file does not
   settle](#expressions): they say where they came from and claim nothing. A mapped type's
   record is marked `TYS_MAPPED` as well, which says one thing about
   what it is not: it has no call and no construct signature, so a call
   through an intersection can read past it. An indexed access type's
   is marked `TYS_INDEXED` and holds the object type in `TY_DATA0` and
   the key type in `TY_DATA1`, so the read can be made when a type
   parameter is replaced. `typeToString()`
   renders one as the text at `TY_NODE`, which is the only thing known
   about it. `readonly` is
   the one type operator that is modeled, because it computes nothing:
   `readonly T[]` is recorded as the `ReadonlyArray<T>` reference it
   abbreviates, with `TYS_READONLY` set beside `TYS_ARRAY`, and
   `readonly [A, B]` as the tuple with the same bit set.
   `typeof Name` is modeled where the name's type is a class's
   constructor when the query is converted — the class's own name, or a
   name that holds one — and is that constructor's record, the one a read
   of the name has: `#typeQuery()` makes no type. A class is never
   narrowed and a name typed as one constructor is never read as another,
   so the record is the same wherever the query stands, which is not true
   of a variable's type in general: `typeof x` is the type `x` has
   _there_, after whatever narrowed it. A function may be given members
   by assignment, and an enum or an object is a type the queries do not
   list from a query. So those defer, as does a class declared after the
   query, a qualified name, and `typeof Name<string>`.
2. **No inference beyond a function's own body.** A function's return type
   comes from its annotation, or from [its body](#expressions): an arrow
   function's expression, or a block's `return` statements. A call typed
   before the body was — written above the function it calls — is typed
   after the pass, but only the call itself: what was worked out from
   its value in passing stays untyped, and so does a call a function
   makes to itself. A getter that states no type is what its body
   returns, in a class and in an object literal, and is read as that
   once the body has been typed. Generator types and assignments to
   unannotated uninitialized variables record nothing.
3. **Generics are instantiated only where a member is read.**
   `Foo<string>` keeps its written arguments and stays a reference to the
   one declaration; nothing is instantiated ahead of a read. A type
   argument is inferred for a call, and for `new`, from its arguments, by
   matching types part for part and no further. Where nothing says what
   a type parameter is — a call through a union that holds a generic
   function, `new` of a generic class expression — a type that mentions
   it is not recorded: a type parameter is answered with only inside the
   declaration that owns it. Its constraint is stored on the record, not put in its
   place: `Types`' `constrainedTypeIdById()` is the query that follows
   it, and the predicates ask it themselves, since what is true of
   every value a constraint admits is true of the parameter.
4. **Member lists can be inexact.** Spreads, computed keys, call
   signatures, and index signatures keyed by anything but `string` or
   `number` mark a type `TYS_INEXACT` or are skipped; a missing member on an inexact type proves nothing, and lookups
   return `TYPE_NONE` rather than "not present". A call or construct
   signature additionally marks the type `TYS_CALLABLE`, because
   callability decides `typeof`. The signature itself is no member and is
   [in the type index](#what-the-record-does-not-hold).
5. **Narrowing follows tests of names only.** Outside the code
   [a test guards](#expressions), the recorded type of a reference is the
   symbol's declared or initialized type. Nothing is narrowed
   by an assignment, by `instanceof`,
   `in`, a comparison with a literal, a discriminant property, a `switch`,
   or a type predicate. Nothing but a plain name is narrowed — not
   `this.x`, not `a.b` — a loop's test narrows nothing, and what two
   branches narrow is not joined after them. One difference from the
   checker remains, in code that cannot run: after a call to a function
   that another file declares to return `never`, the checker stops
   narrowing, and this analysis, which cannot see that declaration, does
   not.
6. **The standard library is read as far as its buffer goes.** A member of
   a library type and a library global are typed from
   [the library's buffer](#the-standard-library), and these are not:
    - a call to an overloaded library function that
      [the arguments do not settle](#deliberate-silence) —
      `Array.from(list)`, `list.filter(x => x instanceof Date)`,
      `list.reduce(fn, new Map())`;
    - `new` of a library class whose construct signatures the arguments
      do not settle — `new Uint8Array(names)`, `new WeakSet(null)` —
      which is the bare reference, `Uint8Array`, with no type arguments;
    - `bind`, `call`, and `apply` of a function with type parameters
      or a `this` parameter, `bind` of a function with overloads or,
      with arguments to bind, a rest parameter, any member a
      function read from another file has from `Function`, a member
      an object type has from `Function` or `Object` and not from its
      own declaration, and a character read from a string by index;
    - anything the DOM library declares, which is not part of the
      buffer;
    - a member the program itself adds to a library interface, which the
      buffer cannot know about.

    The library is the `esnext` one whatever the program targets, so a
    member a project's own `lib` setting leaves out is typed all the same.
    Tuples keep their own answers for `length` — `2` for `[A, B]`, `1 | 2`
    when the last element is optional, `number` with a rest element — and
    for an index written as a name, which reads an element.

7. **Merging and redeclaration keep the first answer.** A second interface
   declaration of the same name does not extend the first record, and
   merging across files is invisible by construction — a file is read on
   its own, and [an imported file's buffer](#imported-files) is read for
   the names imported from it and nothing else. The namespace merges the walk does understand are the two the
   [symbol rules](#symbols-carry-the-meaning) carve out: a namespace never
   claims the type meaning of a merged name, or the value meaning of one a
   function, class, enum, or variable also declares.
8. **Overloads are resolved only when the call leaves no doubt.** Which
   signature a call selects depends on its arguments, and weighing them is a
   checker's job. A function declaration, interface method, or class method
   with more than one signature becomes one `TYS_FUNCTION | TYS_OVERLOADED`
   record that lists the signatures in source order and keeps a return type
   only when every signature has the same one, so a call through it is typed
   whenever the choice could not matter. "The same" is one record, or one
   type written more than once: two references to one name with the same
   arguments, or two unions, intersections, or tuples of the same parts in
   the same order, so that `string[]` in every signature is one return
   type. When it could, the walk goes
   through the signatures in the order the checker tries them — a later
   declaration's before an earlier one's, and ahead of both, any signature
   with a parameter written as a literal type — and sorts each into three:
   it cannot take the call, it certainly does, or it might. The call is
   typed by the first signature that certainly takes it when none before it
   might, or by the only one left when every other cannot; anything else
   records nothing. Two things decide. The number of arguments: too many
   for the parameters, or too few when a parameter left without an
   argument could never be `void`, rules a signature out. And the
   arguments that are plain primitives — a string, number, bigint, or
   boolean, literal or not: one certainly fits a parameter of its own
   keyword type, `any`, or `unknown`, alone or inside a union, and
   certainly does not fit a parameter made only of other primitives.
   A literal is weighed against a parameter typed as a literal of its
   kind, which the checker tries first: the same one certainly fits,
   and another certainly does not, so `f("b")` passes a
   `f(a: "a"): 1` for the `f(a: string): 2` after it. A string is
   told from another by what it says, and a number or a bigint by how
   it is written, where both are plain digits — `1` may be `1.0` or
   `0x1`. A union of literals takes what any of them takes, with
   `null`, `undefined`, and the keywords of other kinds beside them,
   and so does a name for one. An argument typed by a keyword is not
   weighed against a literal where it is a member, or a name the file
   may narrow: the walk may have `string` for what the checker has
   narrowed to `"a"`. A name nothing in the file narrows is weighed,
   so `f(s)` passes the `f(a: "a"): 1` for a
   `declare const s: string`. The checker narrows a `string` to a
   literal by a comparison, a `switch`, or a call that is a type
   predicate or asserts, and by nothing an assignment does, so
   `#isUntested()` answers for a name declared once with a type
   written for it that is an operand of no `===`, `==`, `!==`, or
   `!=` and the subject of no `switch` anywhere in the file, and is
   passed to no function but the one being called, none of whose
   signatures is a predicate. One pass over the file's nodes says
   which names those are, the first time one is asked about. One
   comparison narrows nothing past itself: an `===` or `==` that is
   the whole test of an `if` with no `else`. What does not equal is
   still all the name was declared as, so after the statement the
   name is that again whatever the block does, and such a test
   counts against a call inside the statement alone: `f(s)` after
   an `if (s === "a") {}` passes the `f(a: "a"): 1`. An `else`
   changes nothing where it runs to its end, since what follows is
   then reached from both branches: that is said where the `else`
   holds no `return`, `throw`, `break`, or `continue`, no `while`,
   `do`, or `for (;;)` loop, which may not end, and no call, which
   may return `never`. A test by `!==` or `!=` is the same the
   other way about: its block is where the name is all it was
   declared as, so `f(s)` after an `if (s !== "a") {}` passes the
   literal's signature too where that block runs to its end,
   whatever an `else` does.
   One written as what no narrowing reaches is weighed too: the result of an
   operator, `s + "!"` or `i++`, and an assertion, `x as string`,
   are the keyword and nothing less, so a `string`, a `number`, or
   a `bigint` written that way certainly does not fit a parameter
   made of literals alone, and `f(s + "!")` passes the
   `f(a: "a"): 1`. `#isWideArgument()` says which arguments those
   are. A call is not one of them, since what it returns may be
   inferred from the parameter it is passed for, nor is a template.
   Three more things are certain. A parameter that is the signature's own
   type parameter, with no constraint, takes any argument. An object type
   written out member by member fits a parameter that is a string index
   signature of such a type parameter, `{ [key: string]: T }`, which is
   what `Object.entries(o)` turns on; the type parameter is then the union
   of the members' types. And a function is weighed against a parameter that has to be a
   type predicate, which is what `find` and `filter` turn on. One that is
   a predicate about the same parameter, written or
   [inferred](#expressions), certainly fits, and what it asserts is
   what the signature's type parameter is: `list.filter(x => x !== null)`
   is a `string[]`. One that certainly is none does not fit. A library
   value passed by name, `filter(Boolean)`, is none when it is called
   through one signature that returns no predicate. For a function with
   a body, "certainly" is narrow, since the walk infers fewer predicates
   than the checker does: the function states a return type that is not one, or is
   `async` or a generator, or never reads the parameter the predicate would
   be about — or it is an arrow function with an expression for a body
   whose parameter is a string, a number, a bigint, or one object type,
   and every read of that parameter is the object of a member access, as in
   `u => u.id === id`. A bare read — `x !== null`, `typeof x`, `check(x)`,
   `x.isReady()` — may be what tells the type apart, and leaves the call
   unanswered.

    Everything else is a "might": an argument of any other type or of none,
    a parameter that is an object, a constrained type parameter, an enum,
    or a literal of the argument's own kind, and whatever a rest parameter
    collects. Assignability between those is the checker's to judge, which
    is why `o(1)` against `o(x: {})` records nothing.

    A signature read from another buffer has no parameter list to count
    arguments by, and is weighed by its
    [parameter markers](#what-the-record-does-not-hold). The order the
    checker tries an overloaded function's signatures in is written in the
    type index too, as `TP_ORDER`, wherever it is not the order the record
    lists them in, so that a function brought in from another file is
    resolved as it is where it is declared. A spread argument, explicit
    type arguments, or a `this` parameter leaves the call to the checker
    too. An implementation that follows its overload
    signatures is not one of them: callers never see it. This is the one
    place a later declaration changes a symbol's value type instead of losing
    to the first. An interface declared more than once counts the same way:
    it is one type, the first declaration's record, holding the members,
    `extends` bases, and call signatures of every declaration in source
    order, so a method the second declaration repeats is an overload of the
    first's. The record's member run is rewritten once the declaration pass
    has seen them all, and every declaration's node answers with that one
    type. A class that already owns the name keeps it: an interface that
    follows a class adds nothing to the class's instance type.

### A namespace written in several blocks

`namespace N { … }` written twice is one namespace, and the scope
analysis gives each block a scope of its own: an interface both blocks
declare has two scope symbols, and a name one block reads and the other
declares resolves to whatever is around the namespace, or to nothing.
The walk joins them before its declaration pass, in `#shareBlocks()`,
which reads the program's statements and each namespace's blocks
together, outermost first.

- **An interface each block exports is one interface.** The identifier
  that declares a later one is made to declare the first's scope symbol,
  and a reference to a later one resolves to the first, so everything
  above — one record, every declaration's members in source order,
  overloads joined — applies as it does to two declarations in one
  scope. Each declaration's type parameters take the reference's
  arguments. A namespace each block exports is joined the same way, so
  `N.M.A` is one interface however `N` and `M` are split. A block
  exports what it writes `export` before, and an ambient block
  everything it declares unless it holds an export that is no
  declaration, `export {}` — the checker's rule. Such a block exports
  what says `export` and what a list of its own names,
  `export { a, b }`, under the name it is declared with. Every block of
  a declaration file is ambient, which is what `inferTypes()`'s
  `declaration` option says. A name is joined only
  where every declaration of it in its block is an interface, with or
  without a variable of the name beside it
  (`var NumberFormat: NumberFormatConstructor`), or is a namespace. The
  blocks of a namespace with a dotted name, `namespace N.M`, or of one
  written inside a function, are not joined.
- **A class one block exports and the interfaces the others do are one
  type.** They are given one scope symbol the same way, where no
  declaration of the name has type parameters and one block alone
  declares a class. A class and an interface keep a record each, in one
  scope as across blocks: the name stands for the first declared, and
  `#memberType()` reads a member the record lacks off the others'
  records, `#companions`, for the record itself and for one a class or
  an interface extends. A member two of them declare is an error for a
  property, which the checker reads as the first declaration's — so
  `#withCompanions()` answers the one whose declaration,
  `#companionNodes`, starts first, where that one writes a property,
  whatever the others write and whether or not any is optional — and
  a set of overloads for a method:
  `#joinedOverloads()` makes one function of each record's signatures
  in the declarations' order, a later declaration's tried first, and
  one with a parameter written as a literal before any. Only what the
  records themselves list counts — a member one writes and another
  inherits is not answered. The methods end at the first property of
  the name, in the declarations' order, as the checker's do: it reports
  the property and reads no method after it, so `#mergeOverloads()`
  folds one declaration's methods no further than that, and
  `#withCompanions()` joins the records' no further — `#declaredKinds()`
  says whether a record lists a property after its method. The member
  is that function or `undefined` where one of those methods, or any
  property of the name, is optional. Not answered is an accessor beside
  another, nor any member of
  an interface declared on both sides of the class, whose one record
  does not keep the order the checker lists the signatures in. The
  queries make the same function for `getPropertyTypeId()`, beside
  the buffer, in `#declaredTogether()`. Type parameters
  are each declaration's own, so what is read off another's record is
  rewritten by `#recast()` for the first's, each parameter for the one
  of its name. The checker asks that every declaration write the same
  list and reads one that does not by its names, which share one list
  in the order first written: after `class M<T, U>`, the `U` of an
  `interface M<U, T>` takes the second argument. `#applied()` gives
  each declaration's parameters their arguments the same way, so a
  member of either is read with the right ones, between two
  interfaces as between a class and one. Where the lists differ and
  the names do not add up to as many as the reference has arguments —
  `N<1>` for a `class N<T>` beside an `interface N<T, U>` — the
  checker has no type for the reference and nothing is answered. A
  class's
  `m?()` is listed optional as an interface's is.
- **A name read in one block may be what another exports.** Where a
  reference sits inside a block of a namespace with several, and what it
  resolves to is not declared inside that block, the walk looks the name
  up among what the namespace's blocks export between them — as a type,
  as a value, or as a namespace, whichever the reference asks for — and
  then in each namespace further out, before taking what the scope
  analysis found. That is the order the checker resolves in, and it is
  what makes `interface Date` in one block of a namespace the `Date`
  another block of it means, rather than the library's.
- **A joined name is deprecated where every block says so.** The
  checker reports a use of an interface some declaration of which is
  marked `@deprecated`; the walk claims it only where each block's
  declaration is, which is never more than the checker does. A name
  another block exports is deprecated or not by that export, not by a
  name of the library's that is spelled the same.

Both are what the library's own `namespace Intl` needs: it is written
once for each version of the language, each block adding members to
`NumberFormat` and naming types an earlier block declared.

## Conformance

The analysis replaces no existing implementation, so there is no output to
diff — but the conservatism above turns out to be checkable. Every positive
claim `Types` makes is a statement about runtime behavior that
`ts.TypeChecker` can confirm or contradict, and
[`scripts/types/conformance-ts.mjs`](../../scripts/types/conformance-ts.mjs)
does exactly that: it runs a corpus through `inferTypes()`, asks about every
node the walk recorded a type for, and grades each positive answer against
the checker's type at the same span. The comparison is one-directional —
silence is always allowed, so a node the checker can type and this analysis
cannot is correct behavior — and a claim the checker cannot judge (`any`, a
type parameter, a symbol with a declaration in another file, whose merged
structure one file cannot see) is skipped rather than graded. Each file gets
a checker program of its own, because the analysis is per-file by contract
and one shared program would let cross-file declaration merging inform the
reference.

A deprecation is graded the same way, against the checker's JSDoc tags
rather than its types: a call of a function or a method by the tags of the
signature it resolves to, and every other name by the tags of its symbol,
an import followed to what it names. That is how
`@typescript-eslint/no-deprecated` decides what to report.

A list is graded as one claim. `Types` lists what a type holds only where
it holds all of it, so each list it gives is compared whole with the
checker's:

- the property names with `getPropertiesOfType()`: the same names in
  the same order. The order is the one the checker binds members in,
  which `Types` works out when it is asked rather than reading it from
  the buffer: what a type's declarations write, in the order written,
  the members under a name before the members under a symbol, and then
  what each base has that is not yet listed, a class's base before an
  interface's; for an object literal its properties as written, the
  part written or spread in last listed first where it spreads; and for
  a module its exports as the walk listed them, functions first. Two
  kinds of list are compared as sets instead. A union's order turns on
  which constituent the checker made first. An intersection is no type
  the analysis lists, so a list graded against one — `this` narrowed to
  a subclass is `this & Sub` to the checker — is the list of another
  type. A type of the library's that a file adds
  to is compared by the names added alone, in no order. Where the
  analysis holds a union and the checker has fewer constituents at the
  node — it narrowed the union, or reduced it to the one type the others
  are subtypes of — the two lists are of different types and are not
  compared. The constituents are counted flat, a union named by an alias
  by its own; nor is a union with a constituent declared in part in
  another file;
- the base types with `getBaseTypes()`: as many, under the same names.
  With nothing resolved, a base imported from another file is an error
  to the checker and missing from its list, so a list that differs only
  by what the declaration does write after `extends` is skipped;
- the index signatures with `getIndexInfosOfType()`: the same key types,
  each readonly or not as the checker has it;
- the type arguments with `getTypeArguments()`: as many, and the same
  type wherever the analysis names an intrinsic one or a type parameter.
  A reference that writes no type arguments is exactly as long as its
  name, and the checker types the name alone as the declaration — `Box<T>`
  where the reference is `Box<string>` by a default — so the claim is
  compared with the reference's type. The walk reads `[...U]` as `U`,
  which the checker keeps a tuple, and that one difference is let pass.

A resolved call is graded against `getResolvedSignature()`: the
declaration the checker resolved to has to hold the node the analysis
recorded for the signature, and a signature read from the standard
library, which has no node in the file, has to take as many parameters.

A signature the queries make for a call — a generic one with the call's
type arguments in place, or one for a call through a union — is graded
against the same signature's own
types: as many parameters, each one the query wrote spelled as the
checker spells it, and the same return type. The two printers differ in
ways that are not differences — parameter names, the order of a union's
members, the `;` that ends an object type — and those are taken out
first. The signature is made from the type the analysis holds for the
call, so one is compared only where the checker has that same type for
the call: `id(-1)` is `number` to the analysis and `-1` to the checker,
and its signature is skipped. So is one whose callback takes an element
the analysis has as `unknown` and the checker as `any`, a difference in
what is known of the receiver and not in what the call made of it.

A type the analysis derives from another is graded where it names one:

- the awaited type with `getAwaitedType()`: the type itself where the
  analysis says awaiting changes nothing, and otherwise another type,
  the same one wherever the analysis names an intrinsic type;
- the type without `null` and `undefined` with `getNonNullableType()`,
  and the type a literal belongs to with `getBaseTypeOfLiteralType()`,
  on the same terms.

These two are derived from the type the analysis holds for a node, which
may be wider than the checker's — the declared type where the checker
narrowed, `number` where the checker kept `-1` — or narrower, where the
analysis narrowed further. So the answers are compared outright only
where both hold the same type for the node. Elsewhere an intrinsic answer
has to cover the checker's, which must be assignable to it, and an
answer the checker's merely includes is skipped.

What an exported name means is graded against the flags of the checker's
symbol for it, an alias followed to what it names: a value, a type, or
both, exactly. A namespace of types alone is graded as the claim it is:
neither.

A type whose declarations are spread over several files is skipped, since
the standard library's files add to each other's interfaces and one file
sees its own part.

The corpus is mostly declaration files, which hold almost no calls, so the
programs in
[`tests/types/fixtures/conformance.json`](../../tests/types/fixtures/conformance.json)
are graded ahead of it on every run. They reach what the corpus does not —
a call through an overloaded function, a member read off an interface
declared twice — and a claim about a construct the corpus never uses is not
checked until a program there uses it.

`npm run test:conformance:types` runs it; `disagree=0` and `threw=0` are the
standard, the first because a disagreement is an unsound claim and the
second because `threw` counts files the checker parses cleanly and the
parser rejects. The differential in
`packages/jskit-native/tools/diff-types.mjs` is the unrelated other half of
the story: it holds the TypeScript and Rust producers byte-identical, while
this one holds what those bytes _claim_ to the checker's truth.

Neither says how much the analysis speaks for, and
[`scripts/types/coverage-ts.mjs`](../../scripts/types/coverage-ts.mjs) is
the measure of that: at every expression the checker types, whether
anything was recorded on the same span and how specific it is. It fails
nothing — silence is a correct answer — and exists so that a change meant to
type more can show that it does.

## Future affordances

The format reserves room for the growth the requirements name, without a
version break:

- **An imports section.** `TYPES_H_IMPORTS_BASE`/`TYPES_H_IMPORT_COUNT`
  are written `0`. [Imported files](#imported-files) are read while the
  walk runs, from buffers the caller hands over, and what is read is
  copied in; a section recording which buffer each `TYS_FOREIGN` symbol
  was resolved against would let a store tell when a buffer is stale.
- **Narrowing by the flow graph.** Narrowing reads the syntax around a
  test. It carries what a test says through an `if`'s join, a loop, and a
  `switch` by their shapes, which covers the code people write and not
  every path: a `try`, a labeled jump, a `break` inside a loop, and a
  loop's body that assigns before it reads are where it stops short. A
  pass reading the flow buffer could carry it along every edge without
  touching the format; `EK_TRUE`/`EK_FALSE`/`EK_NULLISH` edges already
  carry the conditions it would need.
- **Deeper structure.** `TY_NODE` points every deferred record back at its
  source, so a version that models more syntax converts in place; the shape
  word and the flag tables grow by appending.

## Invariants

Things that will break subtly if violated:

1. **Every produced buffer must be byte-identical between the TypeScript and
   Rust implementations.** Any change to the walk, the builder, or the
   well-known list is a change to both; `diff-types.mjs` over a corpus is
   the check, and `mismatch=0` is the standard.
2. **The intrinsic internments in the builder's constructor pin the
   `TYPE_*` IDs.** Reordering them, or interning anything before them,
   renumbers every buffer.
3. **A member run is contiguous.** Collect entries first, then write them;
   converting a member's type while writing the run would interleave a
   nested type's members into it.
4. **The union branch in widening runs before the literal tests.** A union's
   flags word carries the OR of its constituents, so the literal bits are
   set on records that are not literals.
5. **References always carry a symbol.** `#memberType` and the promise check
   read `TY_SYMBOL - 1` without a guard on the walker's own records; a
   reference written without a symbol would read the wrong record.
6. **`convert()` never returns `TYPE_NONE`**, so annotation-driven code can
   distinguish "no annotation" from every converted answer.
7. **The two dense arrays are sized by the scope buffer's symbol count**,
   and every symbol-keyed read is bounds-checked against it in the reader —
   a truncated buffer must fail loudly, not read past a section.
8. **The library's buffer is written by the walk it is read by.** A change
   to what the walk writes for a declaration file makes the committed
   buffer stale; `npm run build:lib-types` regenerates both copies, and
   they must be the same bytes. The buffer of the primitives' members is
   written by the walk reading the library's, so it is stale whenever
   that one is, and the same command regenerates it.
9. **Only `types-builder.ts` and `types-buffer-reader.ts` know the layout**
   (`builder.rs` in Rust). Everything else reads through the constants, so
   a section can move by editing two files and the format module.
   `types-overlay.ts` lays its made records and lists out as the buffer's
   are, by the same constants, and tells its own from the buffer's by
   position alone: a type ID at or past the type count, a list handle at
   or past the length of the buffer, and for what it mounts, a member, a
   symbol, or a string at or past the count of the buffer's own.
