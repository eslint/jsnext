/**
 * @fileoverview The binary scope format, field by field.
 *
 * `analyze()` and `analyzeTree()` both return one `ArrayBuffer` in this
 * format. Everything in it is a little-endian 32-bit word, the same
 * convention the parser's parse buffer uses, and every consumer — `Scopes`,
 * `toScopeManager()`, `toScopeTree()` — reads it through the constants below
 * rather than through magic numbers of its own.
 *
 * Node references are **handles**. On the binary path a handle is the byte
 * offset of the node's record inside the parse buffer the analysis ran over. On
 * the tree path it is the node's one-based position in a deterministic
 * enumeration of the tree (see `tree-nodes.ts`). Handle `0` means "no node"
 * on both paths, which is what lets one format serve two representations.
 *
 * IDs are stable and immutable: a scope, symbol, reference, or definition is
 * its zero-based index into its own record section, assigned once when the
 * buffer is written and never renumbered. Where a record field holds an
 * optional ID, it is stored as `id + 1` so that `0` can mean "none".
 *
 * The enum code tables at the bottom are part of the format. **Their order is
 * append-only**: changing the position of an existing entry changes what
 * every previously written buffer means.
 */

import {
	DEF_CATCH_CLAUSE,
	DEF_CLASS_NAME,
	DEF_FUNCTION_NAME,
	DEF_IMPLICIT_GLOBAL_VARIABLE,
	DEF_IMPORT_BINDING,
	DEF_PARAMETER,
	DEF_TS_ENUM_MEMBER,
	DEF_TS_ENUM_NAME,
	DEF_TS_MODULE_NAME,
	DEF_TYPE,
	DEF_VARIABLE,
	SCOPE_BLOCK,
	SCOPE_CATCH,
	SCOPE_CLASS,
	SCOPE_CLASS_FIELD_INITIALIZER,
	SCOPE_CLASS_STATIC_BLOCK,
	SCOPE_CONDITIONAL_TYPE,
	SCOPE_FOR,
	SCOPE_FUNCTION,
	SCOPE_FUNCTION_EXPRESSION_NAME,
	SCOPE_FUNCTION_TYPE,
	SCOPE_GLOBAL,
	SCOPE_MAPPED_TYPE,
	SCOPE_MODULE,
	SCOPE_SWITCH,
	SCOPE_TS_ENUM,
	SCOPE_TS_MODULE,
	SCOPE_TYPE,
	SCOPE_WITH,
	type DefinitionType,
	type ScopeType,
} from "./kinds.js";

//-----------------------------------------------------------------------------
// Header
//-----------------------------------------------------------------------------

/** The first word of every scope buffer: "JSSC" read as little-endian bytes. */
export const SCOPE_BUFFER_MAGIC = 0x4353534a;

/** The format version this module writes and reads. */
export const SCOPE_BUFFER_VERSION = 2;

export const SCOPE_H_MAGIC = 0;
export const SCOPE_H_VERSION = 1;
export const SCOPE_H_FLAGS = 2;
export const SCOPE_H_SCOPE_COUNT = 3;
export const SCOPE_H_SYMBOL_COUNT = 4;
export const SCOPE_H_REFERENCE_COUNT = 5;
export const SCOPE_H_DEFINITION_COUNT = 6;
export const SCOPE_H_SCOPES_BASE = 7;
export const SCOPE_H_SYMBOLS_BASE = 8;
export const SCOPE_H_REFERENCES_BASE = 9;
export const SCOPE_H_DEFINITIONS_BASE = 10;
export const SCOPE_H_POOL_BASE = 11;
export const SCOPE_H_NODE_SCOPE_BASE = 12;
export const SCOPE_H_NODE_SCOPE_COUNT = 13;
export const SCOPE_H_DECLARED_BASE = 14;
export const SCOPE_H_DECLARED_COUNT = 15;
export const SCOPE_H_IDENT_REF_BASE = 16;
export const SCOPE_H_IDENT_REF_COUNT = 17;
export const SCOPE_H_STRINGS_BASE = 18;
export const SCOPE_H_STRING_COUNT = 19;
export const SCOPE_H_STRING_BYTES = 20;
export const SCOPE_H_OPTIONS = 21;
export const SCOPE_H_JSX_PRAGMA = 22;
export const SCOPE_H_JSX_FRAGMENT = 23;

/**
 * The `lib` the analysis ran with: the string ID plus one of its names,
 * lowercased and comma-joined, or `0` for none. Only the `lib` globals a
 * reference resolved to are symbols in the buffer; this is what lets a
 * consumer find the rest — `toScopeManager()` looks a name up in it when
 * the global scope's `set` has no symbol for it.
 */
export const SCOPE_H_LIB = 24;

/** How many words the header occupies. */
export const SCOPE_HEADER_WORDS = 25;

/** `SCOPE_H_FLAGS` bit: handles are tree enumeration indexes, not byte offsets. */
export const BUFFER_TREE_HANDLES = 1;

/*
 * `SCOPE_H_OPTIONS` records the options the analysis ran with, so that a
 * consumer of the buffer does not have to be told them again. `globals` is not
 * among them: supplied globals are already materialized as symbols by the time
 * the buffer is written.
 */
export const OPT_SOURCE_TYPE_MASK = 0b11;
export const OPT_SOURCE_TYPE_SCRIPT = 0;
export const OPT_SOURCE_TYPE_MODULE = 1;
export const OPT_SOURCE_TYPE_COMMONJS = 2;
export const OPT_DIALECT_TS = 1 << 2;
export const OPT_JSX = 1 << 3;
export const OPT_IMPLIED_STRICT = 1 << 4;
export const OPT_GLOBAL_RETURN = 1 << 5;
export const OPT_IGNORE_EVAL = 1 << 6;
/** `libReferences: "types"`: `lib` globals stand for types only. */
export const OPT_LIB_TYPES_ONLY = 1 << 7;

//-----------------------------------------------------------------------------
// Records
//-----------------------------------------------------------------------------

/*
 * Every list-valued field holds a **pool handle**: a word offset into the
 * pool section where `[count, item0, item1, ...]` sits. Handle `0` is the
 * empty list.
 */

/** Words per scope record. */
export const SCOPE_WORDS = 9;
export const S_TYPE = 0; // scope type code
export const S_FLAGS = 1;
export const S_BLOCK = 2; // node handle
export const S_UPPER = 3; // scope ID + 1, 0 for the global scope
export const S_VARIABLE_SCOPE = 4; // scope ID
export const S_VARIABLES = 5; // pool handle: symbol IDs
export const S_REFERENCES = 6; // pool handle: reference IDs
export const S_THROUGH = 7; // pool handle: reference IDs
export const S_IMPLICIT = 8; // pool handle: symbol IDs, global scope only

export const SF_STRICT = 1;
export const SF_DYNAMIC = 2;
export const SF_FUNCTION_EXPRESSION_SCOPE = 4;
export const SF_DIRECT_EVAL = 8;
export const SF_THIS_FOUND = 16;

/** Words per symbol record. */
export const SYMBOL_WORDS = 8;
export const V_NAME = 0; // string ID
export const V_SCOPE = 1; // scope ID
export const V_FLAGS = 2;
export const V_IDENTIFIERS = 3; // pool handle: node handles
export const V_DEFINITIONS = 4; // pool handle: definition IDs
export const V_REFERENCES = 5; // pool handle: reference IDs
export const V_READ_COUNT = 6; // references that read the symbol
export const V_WRITE_COUNT = 7; // references that assign it, initializers excluded

/*
 * The two counts summarize `V_REFERENCES` so that the questions rules ask
 * most of a binding — is it read at all, is it ever reassigned — cost a word
 * read rather than a walk of the list. A read-write reference such as
 * `x += 1` counts in **both**, so the two do not sum to the reference count.
 * An initializing write (`RF_INIT`) counts in neither: it sets
 * `VF_INITIALIZED` instead, so `let a = 1;` has a write count of 0 and
 * `let a; a = 1;` a write count of 1.
 */

export const VF_TAINTED = 1;
export const VF_STACK = 2;

/**
 * The symbol lives in the global scope's implicit list — an undeclared
 * assignment created it — rather than in the scope's own variables.
 */
export const VF_IMPLICIT_GLOBAL = 4;

/*
 * Bits 3 and 4 are left clear: the builder uses them for its own bookkeeping
 * while the graph is built, and they are never serialized.
 */

/**
 * At least one reference initializes the symbol — a declarator's `= value`,
 * or the binding a `for-in`/`for-of` head declares — rather than assigning
 * it. Those references are left out of `V_WRITE_COUNT`.
 */
export const VF_INITIALIZED = 32;

/**
 * The symbol's definition types, one bit each: bit `VF_DEFINITION_SHIFT +
 * code` is set when at least one definition has the type whose code in
 * `DEFINITION_TYPE_CODES` is `code`. A name declared twice — `var f;
 * function f() {}` — is one symbol with both bits set, since which value is
 * live depends on execution order rather than declaration order. No bits
 * set means no definitions in code: a configured global in the global scope,
 * `arguments` anywhere else. Like the code table, the bits are append-only.
 */
export const VF_DEFINITION_SHIFT = 8;

/** Every definition-type bit; one per entry in `DEFINITION_TYPE_CODES`. */
export const VF_DEFINITION_MASK = 0x7ff << VF_DEFINITION_SHIFT;

/*
 * A global's characteristics: what a symbol the analysis declared without
 * any code — from the `lib` or the `globals` option — can stand for. The
 * same three bits the generated `lib` tables use, so a table entry is stored
 * unchanged at `VF_GLOBAL_SHIFT`. A configured global is a value and a type
 * and is not writable as far as the analysis knows, since only the host can
 * say. A symbol the file declares itself never carries them.
 */

/** The global can stand where a value is expected. */
export const GLOBAL_VALUE = 1;

/** The global can stand where a type is expected. */
export const GLOBAL_TYPE = 2;

/** The type checker lets a program assign the global: a `var` or `let`. */
export const GLOBAL_WRITABLE = 4;

/** Where a symbol's `GLOBAL_*` characteristics sit in its flags. */
export const VF_GLOBAL_SHIFT = 19;

/** Every characteristic bit. */
export const VF_GLOBAL_MASK = 0b111 << VF_GLOBAL_SHIFT;

/**
 * The global comes from the TypeScript standard library, the `lib` option, or
 * is the `const` of `x as const`, which TypeScript itself supplies.
 */
export const VF_LIB_GLOBAL = 1 << 22;

/*
 * Binding origins: what `Scopes#getBindingOrigins()` answers, as a bitmask.
 * The definition-type origins are the symbol's `VF_*` definition bits
 * unchanged, so a symbol's origins cost one masked word read; the five below
 * them describe references with no definition in code to point at, and each
 * of those is the whole answer when it is set.
 */

/** Resolves to a configured global that no code in the file declares. */
export const BINDING_ORIGIN_CONFIGURED_GLOBAL = 1;

/**
 * Unresolved, but a sloppy-mode assignment somewhere in the file creates the
 * name as a global — every reference to it, not only that assignment.
 */
export const BINDING_ORIGIN_IMPLICIT_GLOBAL = 2;

/** Resolves to nothing at all: no binding, no configured global. */
export const BINDING_ORIGIN_UNRESOLVED = 4;

/** Resolves to a function's implicit `arguments` binding. */
export const BINDING_ORIGIN_ARGUMENTS = 8;

/** Resolves to a global the `lib` option declared and no code declares. */
export const BINDING_ORIGIN_LIB_GLOBAL = 16;

/* One per definition type, at `1 << (VF_DEFINITION_SHIFT + code)`. */
export const BINDING_ORIGIN_CATCH_CLAUSE = 1 << 8;
export const BINDING_ORIGIN_PARAMETER = 1 << 9;
export const BINDING_ORIGIN_FUNCTION_NAME = 1 << 10;
export const BINDING_ORIGIN_CLASS_NAME = 1 << 11;
export const BINDING_ORIGIN_VARIABLE = 1 << 12;
export const BINDING_ORIGIN_IMPORT_BINDING = 1 << 13;
// Code 6, `ImplicitGlobalVariable`, is BINDING_ORIGIN_IMPLICIT_GLOBAL above:
// no reference resolves to an implicit global's symbol.
export const BINDING_ORIGIN_TYPE = 1 << 15;
export const BINDING_ORIGIN_TS_ENUM_NAME = 1 << 16;
export const BINDING_ORIGIN_TS_MODULE_NAME = 1 << 17;
export const BINDING_ORIGIN_TS_ENUM_MEMBER = 1 << 18;

/** Words per reference record. */
export const REFERENCE_WORDS = 8;
export const R_IDENTIFIER = 0; // node handle
export const R_NAME = 1; // string ID
export const R_FROM = 2; // scope ID
export const R_RESOLVED = 3; // symbol ID + 1, 0 for unresolved
export const R_FLAGS = 4;
export const R_WRITE_EXPR = 5; // node handle
export const R_IG_PATTERN = 6; // node handle: maybe-implicit-global pattern
export const R_IG_NODE = 7; // node handle: maybe-implicit-global assignment

export const RF_READ = 1;
export const RF_WRITE = 2;
export const RF_INIT = 4;
export const RF_PARTIAL = 8;
export const RF_TAINTED = 16;
export const RF_VALUE = 32;
export const RF_TYPE = 64;

/**
 * The reference is captured: it resolved to a symbol declared outside its
 * own variable scope, so reaching it crosses a function boundary — or a
 * class field initializer, a class static block, a module, or a TypeScript
 * namespace, the other scopes that are their own variable scope. A reference
 * resolved within its own function, however many blocks lie between, is not
 * captured, and neither is an unresolved one. The builder decides it as it
 * resolves the reference, by the same comparison that clears `VF_STACK`.
 */
export const RF_CAPTURED = 128;

/**
 * The reference is the leftmost name of a qualified type name, the `A` of
 * `A.B` in type position. What it names has to be able to hold types, so it
 * resolves only to an import, an enum, a namespace, or a symbol with no
 * declaration in the file. Set only together with `RF_TYPE`.
 */
export const RF_TYPE_QUALIFIED_NAME = 256;

/** Words per definition record. */
export const DEFINITION_WORDS = 7;
export const D_TYPE = 0; // definition type code
export const D_NAME = 1; // node handle
export const D_NODE = 2; // node handle
export const D_PARENT = 3; // node handle, 0 for none
export const D_INDEX = 4; // index + 1, 0 for none
export const D_KIND = 5; // string ID + 1, 0 for none
export const D_FLAGS = 6;

export const DF_REST = 1;
export const DF_TYPE_DEFINITION = 2;
export const DF_VARIABLE_DEFINITION = 4;

//-----------------------------------------------------------------------------
// Indexes
//-----------------------------------------------------------------------------

/*
 * Three sorted pair sections answer the point queries rules ask most, each a
 * run of `(key, value)` word pairs sorted by key and, within a key, by value:
 *
 * - node-scope: block node handle → scope ID, for `acquire()`/`getScope()`.
 * - declared: declaring node handle → pool handle of the symbol IDs it
 *   declares, in declaration order, for `getDeclaredVariables()`.
 * - ident-ref: identifier node handle → reference ID, for resolving a single
 *   identifier without touching anything else.
 */

//-----------------------------------------------------------------------------
// Enum codes
//-----------------------------------------------------------------------------

/** Scope type codes, in format order. Append-only. */
export const SCOPE_TYPE_CODES: readonly ScopeType[] = [
	SCOPE_GLOBAL,
	SCOPE_MODULE,
	SCOPE_FUNCTION,
	SCOPE_FUNCTION_EXPRESSION_NAME,
	SCOPE_BLOCK,
	SCOPE_SWITCH,
	SCOPE_CATCH,
	SCOPE_WITH,
	SCOPE_FOR,
	SCOPE_CLASS,
	SCOPE_CLASS_FIELD_INITIALIZER,
	SCOPE_CLASS_STATIC_BLOCK,
	SCOPE_CONDITIONAL_TYPE,
	SCOPE_FUNCTION_TYPE,
	SCOPE_MAPPED_TYPE,
	SCOPE_TS_ENUM,
	SCOPE_TS_MODULE,
	SCOPE_TYPE,
];

/** Definition type codes, in format order. Append-only. */
export const DEFINITION_TYPE_CODES: readonly DefinitionType[] = [
	DEF_CATCH_CLAUSE,
	DEF_PARAMETER,
	DEF_FUNCTION_NAME,
	DEF_CLASS_NAME,
	DEF_VARIABLE,
	DEF_IMPORT_BINDING,
	DEF_IMPLICIT_GLOBAL_VARIABLE,
	DEF_TYPE,
	DEF_TS_ENUM_NAME,
	DEF_TS_MODULE_NAME,
	DEF_TS_ENUM_MEMBER,
];

/**
 * Builds the reverse lookup from an enum's string to its code.
 * @param codes The code table to invert.
 * @returns The string-to-code map.
 */
function invert(codes: readonly string[]): Map<string, number> {
	const map = new Map<string, number>();

	for (let i = 0; i < codes.length; i++) {
		map.set(codes[i], i);
	}

	return map;
}

/** Scope type string to code. */
const SCOPE_TYPE_OF = /* @__PURE__ */ invert(SCOPE_TYPE_CODES);

/** Definition type string to code. */
const DEFINITION_TYPE_OF = /* @__PURE__ */ invert(DEFINITION_TYPE_CODES);

/**
 * The format code for a scope type.
 * @param type The scope type.
 * @returns Its code.
 */
export function codeOfScopeType(type: ScopeType): number {
	return SCOPE_TYPE_OF.get(type)!;
}

/**
 * The format code for a definition type.
 * @param type The definition type.
 * @returns Its code.
 */
export function codeOfDefinitionType(type: DefinitionType): number {
	return DEFINITION_TYPE_OF.get(type)!;
}

/**
 * The name of a binding origin: one of the five without a declaration, or
 * the definition type of a declaration.
 */
export type BindingOriginName =
	| "ConfiguredGlobal"
	| "ImplicitGlobal"
	| "Unresolved"
	| "Arguments"
	| "LibGlobal"
	| DefinitionType;

/** The five origins without a declaration, by bit, lowest first. */
const UNDECLARED_ORIGIN_NAMES: readonly BindingOriginName[] = [
	"ConfiguredGlobal",
	"ImplicitGlobal",
	"Unresolved",
	"Arguments",
	"LibGlobal",
];

/**
 * Spells a `BINDING_ORIGIN_*` bitmask out as names, for debugging output and
 * error messages: the declaration-less origins first, then the definition
 * types in code order.
 * @param origins The bitmask.
 * @returns One name per set bit; empty for `0`.
 */
export function bindingOriginNames(origins: number): BindingOriginName[] {
	const names: BindingOriginName[] = [];

	for (let bit = 0; bit < UNDECLARED_ORIGIN_NAMES.length; bit++) {
		if ((origins & (1 << bit)) !== 0) {
			names.push(UNDECLARED_ORIGIN_NAMES[bit]);
		}
	}

	for (let code = 0; code < DEFINITION_TYPE_CODES.length; code++) {
		if ((origins & (1 << (VF_DEFINITION_SHIFT + code))) !== 0) {
			names.push(DEFINITION_TYPE_CODES[code]);
		}
	}

	return names;
}
