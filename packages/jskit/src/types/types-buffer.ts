/**
 * @fileoverview The binary type format, field by field.
 *
 * `inferTypes()` returns one `ArrayBuffer` in this format. Everything in it
 * is a little-endian 32-bit word, the same convention the parse, scope, and
 * flow buffers use, and every consumer — `Types`, `TypesBufferReader`,
 * `toTypeTree()` — reads it through the constants below rather than through
 * magic numbers of its own.
 *
 * The format is shaped by how type-aware ESLint rules actually consume a type
 * checker, which starts with classification: "what kind of thing is this, in
 * one word?" So a type is first a **flags bitfield** whose values match
 * `ts.TypeFlags` where the two overlap, answered off one word, with composed
 * masks (`TYF_STRING_LIKE`, `TYF_NULLISH`) for the tests rules write. The
 * rest of a record carries what the deeper questions need: a shape word for
 * the object kinds, pooled union constituents and type arguments, member runs
 * for object properties, and a symbol naming the type and its **origin** —
 * local, the TypeScript standard library, a package, or a file — the same
 * three-way provenance `typescript-eslint`'s `TypeOrValueSpecifier` matches
 * types by.
 *
 * Node references are **handles**: the byte offset of the node's record in
 * the parse buffer the analysis ran over, exactly as the scope and flow
 * buffers store them. Handle `0` means "no node". Scope symbols are
 * referenced by their scope-buffer IDs; the two dense arrays indexed by them
 * are sized by the scope buffer's symbol count.
 *
 * IDs are stable and immutable: a type, member, or symbol is its zero-based
 * index into its own record section. Type ID `0` is the "no type recorded"
 * sentinel — record 0 is written but never meaningful — and the first
 * `TYPE_INTRINSIC_COUNT` records are the pinned intrinsic types listed at the
 * bottom, in that order, so `any` is type `1` in every buffer ever written.
 * Where a record field holds an optional ID, it is stored as `id + 1` so that
 * `0` can mean "none".
 *
 * The flag values, shape bits, origin codes, and intrinsic order are part of
 * the format and are **append-only**: repositioning an entry changes what
 * every previously written buffer means.
 */

//-----------------------------------------------------------------------------
// Header
//-----------------------------------------------------------------------------

/** The first word of every type buffer: "JSTY" read as little-endian bytes. */
export const TYPES_BUFFER_MAGIC = 0x5954534a;

/** The format version this module writes and reads. */
export const TYPES_BUFFER_VERSION = 1;

export const TYPES_H_MAGIC = 0;
export const TYPES_H_VERSION = 1;
export const TYPES_H_FLAGS = 2;
export const TYPES_H_TYPE_COUNT = 3;
export const TYPES_H_MEMBER_COUNT = 4;
export const TYPES_H_SYMBOL_COUNT = 5;
export const TYPES_H_TYPES_BASE = 6;
export const TYPES_H_MEMBERS_BASE = 7;
export const TYPES_H_POOL_BASE = 8;
export const TYPES_H_SYMBOLS_BASE = 9;
export const TYPES_H_SYMBOL_TYPES_BASE = 10;
export const TYPES_H_SYMBOL_TYPES_COUNT = 11;
export const TYPES_H_DECLARED_TYPES_BASE = 12;
export const TYPES_H_NODE_TYPE_BASE = 13;
export const TYPES_H_NODE_TYPE_COUNT = 14;
export const TYPES_H_STRINGS_BASE = 15;
export const TYPES_H_STRING_COUNT = 16;
export const TYPES_H_STRING_BYTES = 17;

/*
 * Reserved for a future imports section: a table linking symbols whose
 * origin is another file to the type buffer of that file, so a multi-file
 * store can resolve a foreign type without a format break. Both words are
 * written `0` today.
 */
export const TYPES_H_IMPORTS_BASE = 18;
export const TYPES_H_IMPORT_COUNT = 19;

/*
 * The exports section: what the file makes visible to other files, so that
 * a name another file imports can be followed here without this file's
 * syntax tree.
 */
export const TYPES_H_EXPORTS_BASE = 20;
export const TYPES_H_EXPORT_COUNT = 21;

/*
 * The type index: what is known of a type that its record has no word
 * for, such as the type parameters of a generic function, class, or
 * interface, and which of a function's parameters are optional.
 */
export const TYPES_H_PARAMETERS_BASE = 22;
export const TYPES_H_PARAMETER_COUNT = 23;

/*
 * The deprecated uses: the handle of every identifier the walk found to
 * name something its declaration marks `@deprecated`, sorted, one word
 * each.
 */
export const TYPES_H_DEPRECATED_BASE = 24;
export const TYPES_H_DEPRECATED_COUNT = 25;

/*
 * The resolved calls: for every call the walk knows the one signature
 * of, the call's handle and that signature's type ID, sorted by handle.
 */
export const TYPES_H_CALLS_BASE = 26;
export const TYPES_H_CALL_COUNT = 27;

/*
 * How many records follow the file's own exports in the exports section:
 * what it declares for other modules, which is no export of its own. A
 * record with `EXF_MODULE` names an ambient module, and the records
 * after it, up to the next such record, are what that module exports;
 * one with `EXF_GLOBAL` starts the globals a module declares.
 * `TYPES_H_EXPORT_COUNT` counts none of them, so a reader that lists a
 * file's exports never sees one.
 */
export const TYPES_H_AMBIENT_COUNT = 28;

/** How many words the header occupies. */
export const TYPES_HEADER_WORDS = 29;

/**
 * A bit of the header's flags word: the file is a module, one with an
 * `import` or an `export` at its top level. What a module's exports
 * section lists is what it exports; what a script's lists is the globals
 * it declares, which is why only a script's buffer is read for globals.
 */
export const TYPES_F_MODULE = 1;

/**
 * A bit of the header's flags word: the file was read as a declaration
 * file, a `.d.ts`, because `inferTypes()` was told it is one. The
 * buffer's claims hold for the file read that way, so whatever asks it
 * a question reads the file the same way.
 */
export const TYPES_F_DECLARATION = 2;

/**
 * A bit of the header's flags word: the module may export a name as a
 * type alone that its export record calls a value. An export record
 * says what the name means where it is declared, and `export type { C }`
 * of a class exports no value all the same. Set for a module that
 * writes `export type *`, that exports a name it imported by
 * `import =`, that exports as its default a name it imported with
 * `import type`, or that exports again from a file whose buffer has
 * the bit. Without it, a record that says value exports one.
 */
export const TYPES_F_TYPE_EXPORTS = 4;

/**
 * A bit of the header's flags word, beside `TYPES_F_TYPE_EXPORTS`: the
 * module may export a name as a type alone for a reason other than
 * `export type * from`. A name that statement exports is a type alone
 * to whoever imports it, and a member all the same of the object a
 * namespace import binds, so a module with the first bit and not this
 * one has the members its records say.
 */
export const TYPES_F_TYPE_NAMES = 8;

//-----------------------------------------------------------------------------
// Records
//-----------------------------------------------------------------------------

/*
 * Every list-valued field holds a **pool handle**: a word offset into the
 * pool section where `[count, item0, item1, ...]` sits. Handle `0` is the
 * empty list.
 */

/** Words per type record. */
export const TYPE_WORDS = 8;
export const TY_FLAGS = 0; // TYF_* bitfield
export const TY_SHAPE = 1; // TYS_* bitfield
export const TY_SYMBOL = 2; // symbol ID + 1, 0 for none
export const TY_DATA0 = 3; // meaning depends on flags and shape; see below
export const TY_DATA1 = 4;
export const TY_MEMBER_FIRST = 5; // first member ID; members are contiguous
export const TY_MEMBER_COUNT = 6;
export const TY_NODE = 7; // node handle the type was read from, 0 for none

/*
 * What the two data words hold, by kind:
 *
 * - union, intersection: `TY_DATA0` is the pool handle of the constituent
 *   type IDs, in source order, flattened and deduplicated. A union is also
 *   reduced: it never holds a plain literal beside the primitive that
 *   covers it, so `string | "a"` is recorded as `string`.
 * - reference (`TYS_REFERENCE`): `TY_DATA0` is the pool handle of the type
 *   argument IDs, `0` for none. An argument is `TYPE_NONE` where `new`
 *   of a generic class could not infer it. `TY_DATA1` is the type ID those arguments
 *   make of a generic alias this file declares — its target with each type
 *   parameter replaced — and `TYPE_NONE` for a reference to anything
 *   else, for one with no arguments, and for an alias that is not settled.
 * - tuple: `TY_DATA0` is the pool handle of the element type IDs.
 *   `TY_DATA1` is `0` for a tuple whose every element is at a fixed
 *   position, and otherwise the pool handle of one `TUPLE_ELEMENT_*`
 *   marker per element.
 * - function, constructor: `TY_DATA0` is the pool handle of the parameter
 *   type IDs (`0` in a slot for an unannotated parameter is impossible — the
 *   pool stores type IDs, and an unannotated parameter stores `TYPE_NONE`),
 *   and `TY_DATA1` is the return type ID, `TYPE_NONE` for unannotated. A
 *   constructor's `TY_DATA1` is the instance type it constructs, and a
 *   class's constructor has a member run: the class's static members.
 * - overloaded function (`TYS_OVERLOADED`): `TY_DATA0` is the pool handle of
 *   the signatures' function type IDs, and `TY_DATA1` is the return type ID
 *   they all share — the first signature's, when the others write the same
 *   type again — and `TYPE_NONE` when they differ.
 * - class, interface: `TY_DATA0` is the pool handle of the base type IDs —
 *   `extends` heritage — and member lookup recurses through them.
 * - string, number, and bigint literals: `TY_DATA0` is the string ID of the
 *   value — the cooked text for strings, the raw source text for numbers and
 *   bigints, so no numeric formatting is baked into the buffer. Two
 *   spellings of one number are therefore two records; a union holds only
 *   the first of them.
 * - boolean literals: `TY_DATA0` is `1` for `true`, `0` for `false`.
 * - enum literals: `TY_DATA0` is the string ID of the member name and
 *   `TY_DATA1` is the enum type's ID.
 * - type parameters: `TY_DATA0` is the constraint type ID and `TY_DATA1` the
 *   default type ID, `TYPE_NONE` for absent.
 * - template literal types: `TY_DATA0` is the pool handle of the string IDs
 *   of the text parts around the placeholders, escapes resolved, and
 *   `TY_DATA1` the pool handle of the placeholders' type IDs — one fewer.
 *   One pattern written twice is one record.
 * - a unique symbol an import binds: `TY_DATA0` is the string ID, plus one,
 *   of the name the symbol has in the file that made it, and `TY_DATA1` a
 *   number for that file's buffer, from `1`, so two bindings that agree on
 *   both bind one symbol. Both are `0` for a symbol the file made.
 * - type predicates (`TYS_PREDICATE`): `TY_DATA0` is the one-based position
 *   of the parameter tested, `0` for `this`, and `TY_DATA1` the asserted
 *   type ID, `TYPE_NONE` for a bare `asserts x`.
 */

/*
 * A member also says where it was declared: `TM_NODE` is the handle of
 * the node that wrote it — the property or method signature of an
 * interface or a type literal, the field, method, or accessor of a class,
 * the parameter property of a constructor, the property of an object
 * literal, the member of an enum, the name a namespace exports. A method
 * with overloads names its first. It is `0` for a member read from
 * another file's buffer or the standard library's, whose node is in a
 * parse buffer this one does not travel with.
 */

/** Words per member record. Members are grouped by type, in source order. */
export const MEMBER_WORDS = 4;
export const TM_NAME = 0; // string ID, 0 for an index signature
export const TM_TYPE = 1; // type ID
export const TM_FLAGS = 2;
export const TM_NODE = 3; // node handle of the declaration, 0 for none

export const TMF_OPTIONAL = 1;
export const TMF_READONLY = 2;
export const TMF_METHOD = 4;
export const TMF_GETTER = 8;
export const TMF_SETTER = 16;

/** The member is a string index signature; `TM_NAME` is `0`. */
export const TMF_INDEX_STRING = 32;

/** The member is a number index signature; `TM_NAME` is `0`. */
export const TMF_INDEX_NUMBER = 64;

/**
 * An enum member whose value the declaration computes rather than states:
 * `C = A + 1` is stated, `D = "x".length` is computed.
 */
export const TMF_ENUM_COMPUTED = 128;

/**
 * An enum member whose initializer names a value the file does not settle,
 * so that it is not even known for a number. Set with
 * `TMF_ENUM_COMPUTED`.
 */
export const TMF_ENUM_UNSETTLED = 256;

/** A class member written `private`: `private x = 1`, never `#x`. */
export const TMF_PRIVATE = 512;

/** A class member written `protected`. */
export const TMF_PROTECTED = 1024;

/**
 * A class member written `static`. Such a member is in the member run of
 * the class's constructor type, never in the instance type's.
 */
export const TMF_STATIC = 2048;

/**
 * A member every declaration of which is marked `@deprecated`: the one
 * that writes it, or each signature of an overloaded method.
 */
export const TMF_DEPRECATED = 4096;

/**
 * A member named by a well-known symbol, `[Symbol.iterator]`. No member
 * of a member run has it: it marks a group of a type's `TP_EXTRA` list,
 * whose `TM_NAME` is the string ID of the name as it is written, brackets
 * and all.
 */
export const TMF_SYMBOL = 8192;

/**
 * An index signature keyed by anything but a lone `string` or
 * `number`: a symbol, a template pattern, a union, a named type. Like
 * `TMF_SYMBOL`, it marks a group of a type's `TP_EXTRA` list, and there
 * `TM_NAME` is the type ID of the key as it is written.
 */
export const TMF_INDEX_KEYED = 16384;

/**
 * A class field written `accessor`, which is a getter and a setter over
 * a private field: a property as any other to read and to write, and
 * one a spread leaves behind, as it does every accessor of a class.
 */
export const TMF_ACCESSOR = 32768;

/*
 * An export is a name and the two things a name can mean. A module exports
 * what its `export` declarations name, a default export under `default`;
 * a script — a file with no `import` or `export` — makes every name it
 * declares at its top level global, and lists those. Either way a name is
 * listed once, in source order. A name exported from another file is
 * listed either way, with the type words the walk was given that file's
 * buffer for, and without them otherwise: what it names is that file's to
 * say. The type a namespace's name declares is the record of the types
 * the namespace exports.
 *
 * A name that comes from another file says which: `EX_SOURCE` is the
 * module specifier as the program writes it, and `EX_SOURCE_NAME` the
 * name that module exports it under — `default` for a default import,
 * and `*` for the module as a whole, `export * as ns`. Both are `0` for
 * a name the file declares itself. That is what lets a reader with every
 * file's buffer follow a name to the file that declares it.
 *
 * `export * from "./a"` exports names this file does not write. Where the
 * walk has that file's buffer it lists each of them. Where it has not, or
 * where that buffer in turn has names it could not list, it adds one
 * record named `*`, which no export is, with the specifier as its source.
 */

/** Words per export record. */
export const EXPORT_WORDS = 7;
export const EX_NAME = 0; // string ID of the name exported under
export const EX_VALUE = 1; // type ID of the value, TYPE_NONE for none
export const EX_TYPE = 2; // type ID the name declares, TYPE_NONE for none
export const EX_PARAMETERS = 3; // pool handle: a generic alias's type parameters
export const EX_FLAGS = 4; // EXF_* bitfield
export const EX_SOURCE = 5; // string ID + 1 of the module it comes from, 0 for none
export const EX_SOURCE_NAME = 6; // string ID + 1 of its name there, 0 for none; alone, the constant of a made symbol exported under another name

/** The name of the record that stands for an `export * from`. */
export const EXPORT_STAR = "*";

/**
 * The name of the record that says what `export = name` exports: the
 * module as `import x = require()` binds it.
 */
export const EXPORT_ASSIGN = "export=";

/** Every declaration of the exported name is marked `@deprecated`. */
export const EXF_DEPRECATED = 1;

/*
 * What the exported name means, which its two type words cannot say: a
 * value whose type the walk does not know has no value type, as a name
 * that is no value has none. A name the file declares carries one bit or
 * both. One it imported from a file no buffer was given for, and exports
 * again, carries neither — "not known". A name one declaration makes a
 * value and another a type carries what its exported declarations make
 * it: `export const X = 1` beside `type X = string` exports the value
 * alone.
 */

/** The name can stand where a value is expected. */
export const EXF_VALUE = 2;

/** The name can stand where a type is expected. */
export const EXF_TYPE = 4;

/**
 * The name is a namespace, `N.a`, and the two bits beside this one are
 * both settled: a namespace is a value exactly when something in it is,
 * so one that holds only types carries this bit and neither of those,
 * which says "neither" where no bit at all says "not known".
 */
export const EXF_NAMESPACE = 8;

/**
 * The record exports nothing itself. It names an ambient module a script
 * declares, `declare module "name"`, by the module's name, and the
 * records after it are what that module exports. It is found only among
 * the records past the file's own exports. A module the script declares
 * more than once is named once, and what its declarations disagree
 * about carries no meaning bit: "not known".
 */
export const EXF_MODULE = 16;

/**
 * The record exports nothing itself. The records after it are the
 * globals a module declares, `declare global { }`, listed as a script's
 * exports list its globals. Like `EXF_MODULE` it is found only among the
 * records past the file's own exports, and at most once: every
 * `declare global` of the file is listed behind the one record.
 */
export const EXF_GLOBAL = 32;

/**
 * The exported name is a symbol the file made, a `const` that is a
 * `unique symbol`, and the one the file's types list a member under as
 * `[name]`. A file that imports the name from this one, under the name,
 * names the same symbol by it. Only the file that makes the symbol says
 * so: a record that exports it again, or under another name, does not.
 */
export const EXF_SYMBOL = 64;

/**
 * The name is exported as a type alone, `export type { C }`,
 * `export { type C }`, or `export { C }` of a binding imported with
 * `import type`, whatever the bits beside this one say the name
 * is: a class exported so is still a value and a type, and can be
 * named in a type query, but is no value an importing file can use and
 * no member of the module as an object.
 */
export const EXF_TYPE_ONLY = 128;

/*
 * A generic type's parameters are type records of their own, and nothing
 * in the generic type's record names them: a function's two data words
 * hold its parameters and its return type, a class's hold its bases. The
 * type-parameter index is where they are named, one entry for each generic
 * function, class, and interface, sorted by type ID.
 *
 * The pool run an entry names starts with how many type parameters one
 * declaration has, and then lists them. A function's run holds one group.
 * A class or an interface declared more than once has a group for each
 * declaration, in source order, since each declaration writes type
 * parameters of its own and its members mention those.
 */

/*
 * The same index says how a function takes its arguments, which the pool
 * of its parameters' types cannot: `(a?: string, ...r: number[])` has the
 * parameter types `string | undefined` and `number[]`, as
 * `(a: string | undefined, r: number[])` has. `TP_MARKERS` is the pool
 * handle of one `PARAMETER_*` marker for each parameter, in order, and
 * `0` for a function whose every parameter is required — which is most
 * of them, and why the markers are here and not in every record.
 *
 * An entry exists for a type with any of its fields set, and a field that
 * does not apply to the type is `0`.
 */

/*
 * And it says in what order a call tries an overloaded function's
 * signatures, where that is not the order the record lists them in. The
 * checker tries a later declaration's signatures before an earlier one's,
 * and before either, every signature with a parameter whose type is
 * written as a literal. `TP_ORDER` is the pool handle of the signatures in
 * that order, and `0` when it is the order written.
 *
 * Which signatures have such a parameter only their text says: the record
 * of `(a: L)` with `type L = "x"` is that of `(a: "x")`. So a single
 * signature written with one has itself as its `TP_ORDER`, a list of one,
 * which is what a file that joins it to another file's goes by.
 */

/*
 * Last, it holds what an object type is when it is called or constructed.
 * An interface or a type literal may declare call signatures,
 * `(value: string): number`, and construct signatures,
 * `new (value: string): Widget`, beside its members. Neither is a member:
 * it has no name to read it by. `TP_CALL` and `TP_CONSTRUCT` are the type
 * ID of the function the type is called or constructed through — an
 * overloaded one where it declares several signatures, with a construct
 * signature's return type being what `new` makes — and `TYPE_NONE` for a
 * type that declares none.
 *
 * And it holds the members a member run has no place for. `TP_EXTRA` is
 * the pool handle of a list: one word that is `1` where the list is
 * everything the type's declarations write besides its member run and
 * its call and construct signatures, and `0` where they write more than
 * it says — a member under a key computed from anything but a well-known
 * symbol, for one. Groups of `MEMBER_WORDS` words follow, each laid out
 * as a member is: a member under a well-known symbol, flagged
 * `TMF_SYMBOL`, or an index signature keyed by anything but `string` or
 * `number`, flagged `TMF_INDEX_KEYED`. A type with such a list is still
 * marked `TYS_INEXACT`: its member run alone is not all of it.
 */

/** Words per type index entry. */
export const TYPE_PARAMETERS_WORDS = 7;
export const TP_TYPE = 0; // type ID of the function, class, or interface
export const TP_PARAMETERS = 1; // pool handle: the count, then the parameters
export const TP_MARKERS = 2; // pool handle: a marker for each parameter
export const TP_ORDER = 3; // pool handle: overloads in the order tried
export const TP_CALL = 4; // type ID: the function the type is called through
export const TP_CONSTRUCT = 5; // type ID: the function `new` goes through
export const TP_EXTRA = 6; // pool handle: what the member run leaves out

/** A parameter that takes an argument at every call. */
export const PARAMETER_REQUIRED = 0;

/** A parameter written `a?` or given a default: its argument may be left out. */
export const PARAMETER_OPTIONAL = 1;

/** A rest parameter, which takes every argument from its position on. */
export const PARAMETER_REST = 2;

/** A `this` parameter, which takes no argument at all. */
export const PARAMETER_THIS = 3;

/** Words per symbol record. */
export const TYPE_SYMBOL_WORDS = 5;
export const SY_NAME = 0; // string ID
export const SY_ORIGIN = 1; // origin code
export const SY_SPECIFIER = 2; // string ID + 1: package name or file path
export const SY_DECL = 3; // node handle of the declaration, 0 for none
export const SY_TARGET = 4; // scope symbol ID + 1, 0 for none

//-----------------------------------------------------------------------------
// Type flags
//-----------------------------------------------------------------------------

/*
 * The values match `ts.TypeFlags` bit for bit on every flag both define, so
 * a rule ported from a `ts.TypeChecker` keeps its constants. What a word
 * holds differs in one case: a union's or intersection's flags are its own
 * bit ORed with every constituent's, where TypeScript sets that bit alone —
 * except that an intersection never carries `TYF_UNION`, so that bit always
 * means the pool holds alternatives. Flags TypeScript
 * defines that this analysis never produces are not defined here, but their
 * bit positions are considered taken.
 */

export const TYF_ANY = 1 << 0;
export const TYF_UNKNOWN = 1 << 1;
export const TYF_STRING = 1 << 2;
export const TYF_NUMBER = 1 << 3;
export const TYF_BOOLEAN = 1 << 4;
export const TYF_ENUM = 1 << 5;
export const TYF_BIGINT = 1 << 6;
export const TYF_STRING_LITERAL = 1 << 7;
export const TYF_NUMBER_LITERAL = 1 << 8;
export const TYF_BOOLEAN_LITERAL = 1 << 9;
export const TYF_ENUM_LITERAL = 1 << 10;
export const TYF_BIGINT_LITERAL = 1 << 11;
export const TYF_SYMBOL = 1 << 12;
export const TYF_UNIQUE_SYMBOL = 1 << 13;
export const TYF_VOID = 1 << 14;
export const TYF_UNDEFINED = 1 << 15;
export const TYF_NULL = 1 << 16;
export const TYF_NEVER = 1 << 17;
export const TYF_TYPE_PARAMETER = 1 << 18;
export const TYF_OBJECT = 1 << 19;
export const TYF_UNION = 1 << 20;
export const TYF_INTERSECTION = 1 << 21;

/** The `object` keyword: anything that is not a primitive. */
export const TYF_NON_PRIMITIVE = 1 << 26;

export const TYF_TEMPLATE_LITERAL = 1 << 27;

/*
 * The composed masks rules actually test. `TYF_STRING_LIKE` differs from
 * `ts.TypeFlags.StringLike` only by the `StringMapping` bit, which this
 * analysis never produces.
 */
export const TYF_STRING_LIKE =
	TYF_STRING | TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL;
export const TYF_NUMBER_LIKE = TYF_NUMBER | TYF_NUMBER_LITERAL | TYF_ENUM;
export const TYF_BIGINT_LIKE = TYF_BIGINT | TYF_BIGINT_LITERAL;
export const TYF_BOOLEAN_LIKE = TYF_BOOLEAN | TYF_BOOLEAN_LITERAL;
export const TYF_ENUM_LIKE = TYF_ENUM | TYF_ENUM_LITERAL;
export const TYF_SYMBOL_LIKE = TYF_SYMBOL | TYF_UNIQUE_SYMBOL;
export const TYF_VOID_LIKE = TYF_VOID | TYF_UNDEFINED;
export const TYF_NULLISH = TYF_NULL | TYF_UNDEFINED | TYF_VOID;
export const TYF_LITERAL =
	TYF_STRING_LITERAL |
	TYF_NUMBER_LITERAL |
	TYF_BOOLEAN_LITERAL |
	TYF_BIGINT_LITERAL;

//-----------------------------------------------------------------------------
// Shapes
//-----------------------------------------------------------------------------

/*
 * The shape word plays the role `ts.ObjectFlags` plays: it distinguishes the
 * object kinds one flags word cannot. The values are this format's own.
 */

/** A named reference to another type: `Foo`, `Promise<T>`, `Array<T>`. */
export const TYS_REFERENCE = 1 << 0;

/** An anonymous object type: an object literal or a type literal. */
export const TYS_ANONYMOUS = 1 << 1;

/** A class's instance type. */
export const TYS_CLASS = 1 << 2;

/** An interface's declared type. */
export const TYS_INTERFACE = 1 << 3;

/**
 * An array: `T[]`, `readonly T[]`, `Array<T>`, `ReadonlyArray<T>`, an
 * array literal.
 */
export const TYS_ARRAY = 1 << 4;

/** A tuple element at a fixed position. */
export const TUPLE_ELEMENT_FIXED = 0;

/** A tuple's rest element; its entry is the array it spreads. */
export const TUPLE_ELEMENT_REST = 1;

/** A tuple element that may be absent; its entry is its type when present. */
export const TUPLE_ELEMENT_OPTIONAL = 2;

/** A tuple: `[A, B]`, `readonly [A, B]`. */
export const TYS_TUPLE = 1 << 5;

/** A function. */
export const TYS_FUNCTION = 1 << 6;

/** A constructor; `TY_DATA1` is the instance type. */
export const TYS_CONSTRUCTOR = 1 << 7;

/** A TypeScript namespace or module declaration. */
export const TYS_NAMESPACE = 1 << 8;

/**
 * A construct this analysis reads past rather than models — a conditional,
 * mapped, indexed-access, `keyof`, or `typeof` type. The record says where it
 * came from; it claims nothing about what it is.
 */
export const TYS_DEFERRED = 1 << 9;

/** A reference whose name resolved to nothing known. */
export const TYS_UNRESOLVED = 1 << 10;

/**
 * A name whose structure lives in another file — an imported binding. The
 * symbol's origin says where; the reserved imports section is where a future
 * multi-file store would resolve it.
 */
export const TYS_FOREIGN = 1 << 11;

/**
 * An object type whose member list is incomplete: a spread, a computed key,
 * or a call signature kept it from being fully recorded, or it is a class
 * that extends something its record lists no base for. Absence of a member
 * proves nothing on an inexact type.
 */
export const TYS_INEXACT = 1 << 12;

/**
 * An object type with a call or construct signature among its members — a
 * callable interface or type literal. The signature itself is not recorded
 * (such a type is also inexact), but callability decides `typeof`: values
 * of the type answer `"function"`, never `"object"`.
 */
export const TYS_CALLABLE = 1 << 13;

/**
 * A function with more than one signature — overloads of a function
 * declaration, an interface method, or a class method. Always set with
 * `TYS_FUNCTION`. `TY_DATA0` is the pool handle of the signatures' own
 * function type IDs, in source order, and `TY_DATA1` is the return type
 * every signature shares, `TYPE_NONE` when they differ: which signature a
 * call selects depends on its arguments, and this analysis resolves none.
 */
export const TYS_OVERLOADED = 1 << 14;

/**
 * An array or tuple whose elements cannot be written through this type:
 * `readonly T[]`, `ReadonlyArray<T>`, `readonly [A, B]`. Always set with
 * `TYS_ARRAY` or `TYS_TUPLE`.
 */
export const TYS_READONLY = 1 << 15;

/**
 * What a signature with a type predicate returns: `x is T`, `this is T`,
 * `asserts x is T`, `asserts x`. The record stands in a signature's return
 * slot. Its flags are those of the value a call produces — `TYF_BOOLEAN`,
 * or `TYF_VOID` for an assertion — so every query reads it as that value.
 * `TY_DATA0` is the one-based position of the parameter the predicate is
 * about, `0` for `this`, and `TY_DATA1` the type it asserts, `TYPE_NONE`
 * for a bare `asserts x`.
 */
export const TYS_PREDICATE = 1 << 16;

/**
 * A deferred record that stands for a mapped type, `{ [K in T]: V }`. It
 * still claims nothing about what the type is, but one thing about what
 * it is not: a mapped type has no call and no construct signature,
 * whatever it maps over.
 */
export const TYS_MAPPED = 1 << 17;

/**
 * A deferred record that stands for an indexed access type the walk
 * could not read, `T[K]`: `TY_DATA0` is the object type's ID and
 * `TY_DATA1` the key type's. It claims nothing about what the type is;
 * it is what lets the read be made once a type parameter in either is
 * replaced.
 */
export const TYS_INDEXED = 1 << 18;

//-----------------------------------------------------------------------------
// Origins
//-----------------------------------------------------------------------------

/*
 * Where a symbol's declaration lives, the split `TypeOrValueSpecifier`
 * matches on. Append-only.
 */

/** Declared in the file that was analyzed. */
export const TYO_LOCAL = 0;

/** A global this analysis knows the TypeScript standard library declares. */
export const TYO_LIB = 1;

/** Imported from a package; the specifier is the package name. */
export const TYO_PACKAGE = 2;

/** Imported from a file; the specifier is the path as written. */
export const TYO_FILE = 3;

/** An unresolved global this analysis cannot attribute. */
export const TYO_GLOBAL = 4;

/** Names of the origins, indexed by origin code. Append-only. */
export const TYPE_ORIGIN_NAMES: readonly string[] = [
	"local",
	"lib",
	"package",
	"file",
	"global",
];

//-----------------------------------------------------------------------------
// Intrinsic types
//-----------------------------------------------------------------------------

/*
 * The first records of every type buffer, written in this order before
 * anything else, so that the common types have the same ID in every buffer.
 * `TYPE_NONE` is the sentinel: record 0 exists but means "no type recorded".
 * Append-only.
 */

export const TYPE_NONE = 0;
export const TYPE_ANY = 1;
export const TYPE_UNKNOWN = 2;
export const TYPE_NEVER = 3;
export const TYPE_VOID = 4;
export const TYPE_UNDEFINED = 5;
export const TYPE_NULL = 6;
export const TYPE_STRING = 7;
export const TYPE_NUMBER = 8;
export const TYPE_BIGINT = 9;
export const TYPE_BOOLEAN = 10;
export const TYPE_SYMBOL = 11;
export const TYPE_OBJECT = 12;
export const TYPE_TRUE = 13;
export const TYPE_FALSE = 14;

/** How many intrinsic records every buffer starts with, sentinel included. */
export const TYPE_INTRINSIC_COUNT = 15;

/** Names of the intrinsic types, indexed by type ID. Append-only. */
export const TYPE_INTRINSIC_NAMES: readonly string[] = [
	"none",
	"any",
	"unknown",
	"never",
	"void",
	"undefined",
	"null",
	"string",
	"number",
	"bigint",
	"boolean",
	"symbol",
	"object",
	"true",
	"false",
];

//-----------------------------------------------------------------------------
// Indexes
//-----------------------------------------------------------------------------

/*
 * Three lookup sections turn "at this point in the AST" into a type ID:
 *
 * - The **node-type index** is `(node handle, type ID)` word pairs sorted by
 *   handle, one per node the walk typed, answered by binary search. Nodes the
 *   analysis could say nothing about have no entry.
 * - The **symbol-types array** is one word per scope-buffer symbol: the type
 *   of the symbol's *value* — what `x` holds. `TYPE_NONE` when unknown.
 * - The **declared-types array** is one word per scope-buffer symbol: the
 *   type the symbol *declares* — an interface's structure, a class's
 *   instance type, an alias's target, an enum's type. `TYPE_NONE` for
 *   symbols that declare no type.
 */

/*
 * A fourth says which signature a call goes through. A function has one
 * and an overloaded one several, and where the walk can tell which of
 * them takes a call — the only one there is, or the one the arguments
 * select beyond doubt — the **resolved calls** hold the pair, sorted by
 * the call's handle. The signature is the ID of a function type, as it
 * is declared: its own type parameters are not replaced by what the
 * call infers for them. A call the walk could not settle has no entry,
 * and neither has a `new`.
 */

/** Words per resolved call. Entries are sorted by node handle. */
export const RESOLVED_CALL_WORDS = 2;
export const RC_NODE = 0; // node handle of the call
export const RC_SIGNATURE = 1; // type ID of the signature

/** Words per node-type index entry. Entries are sorted by node handle. */
export const NODE_TYPE_WORDS = 2;
export const NT_NODE = 0; // node handle
export const NT_TYPE = 1; // type ID
