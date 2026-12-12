/**
 * @fileoverview `Types`: the classification queries, keyed by node.
 *
 * `TypesBufferReader` reads words; this class answers questions. It resolves
 * a node — an index, or a `NodeRef` any ESTree node satisfies — to its
 * recorded type, chases references to the types their symbols declare, and
 * answers the classification family: `isNullish()`, `isTypeOf()`,
 * `isAwaitable()`, and the rest.
 *
 * Every predicate is conservative. A node the analysis recorded nothing for,
 * a type it deferred on, a name it could not resolve — all answer `false`,
 * never a guess. `getTypeId()` returning `TYPE_NONE` is how a caller tells
 * "no" from "no idea".
 */

import {
	AstReader,
	MKIND_CONSTRUCTOR,
	MKIND_GET,
	MKIND_MASK,
	MKIND_SET,
	MKIND_SHIFT,
	MODULE_GLOBAL,
	MODULE_KIND_MASK,
	MODULE_KIND_SHIFT,
	NF_CONST,
	NF_DECLARE,
	NF_OPTIONAL,
	NF_STATIC,
	NODE_C,
	N_AccessorProperty,
	N_AssignmentPattern,
	N_BlockStatement,
	N_ExportAllDeclaration,
	N_ExportDefaultDeclaration,
	N_ExportNamedDeclaration,
	N_ImportDeclaration,
	N_ImportNamespaceSpecifier,
	N_ImportSpecifier,
	N_StaticBlock,
	N_SwitchStatement,
	N_TSModuleBlock,
	N_TSModuleDeclaration,
	N_TSDeclareFunction,
	N_TSEnumDeclaration,
	N_VariableDeclaration,
	N_TSQualifiedName,
	N_PropertyDefinition,
	N_TSAbstractAccessorProperty,
	N_TSAbstractMethodDefinition,
	N_TSAbstractPropertyDefinition,
	N_TSExportAssignment,
	N_TSFunctionType,
	N_TSImportEqualsDeclaration,
	N_TSParameterProperty,
	NODE_A,
	NODE_B,
	NODE_D,
	NODE_KIND_NAMES,
	N_ArrayExpression,
	N_ArrowFunctionExpression,
	N_CallExpression,
	N_ClassDeclaration,
	N_ClassExpression,
	N_FunctionDeclaration,
	N_FunctionExpression,
	N_Identifier,
	N_Literal,
	N_TemplateLiteral,
	N_MemberExpression,
	N_MethodDefinition,
	N_NewExpression,
	N_TSAsExpression,
	N_TSInterfaceDeclaration,
	N_TSNamedTupleMember,
	N_TSNonNullExpression,
	N_TSOptionalType,
	N_TSRestType,
	N_TSTypeAssertion,
	N_TSNamespaceExportDeclaration,
	N_TSTypeAliasDeclaration,
	N_EmptyStatement,
	N_TSTypeReference,
	N_VariableDeclarator,
	NF_COMPUTED,
	NF_READONLY,
	N_ObjectExpression,
	N_SpreadElement,
	N_TSIndexSignature,
	N_TSCallSignatureDeclaration,
	N_TSConstructSignatureDeclaration,
	N_TSMethodSignature,
	N_TSNumberKeyword,
	N_TSPropertySignature,
	N_TSStringKeyword,
	N_TSIndexedAccessType,
	N_TSTypeLiteral,
	N_TSTypeOperator,
	T_keyof,
	supplySource,
} from "../parse/index.js";
import { type NodeRef } from "../scope/index.js";
import { typeNodeAtHandle, typeNodeHandle } from "./handles.js";
import { ForeignTypes } from "./foreign-types.js";
import { TypesBufferReader } from "./types-buffer-reader.js";
import { boxedTypes } from "./boxed-types.js";
import { libSymbolMembers, libTypes } from "./lib-types.js";
import { TypesOverlay } from "./types-overlay.js";
import {
	EXF_DEPRECATED,
	EXF_GLOBAL,
	EXF_MODULE,
	EXF_TYPE,
	EXF_TYPE_ONLY,
	EXF_VALUE,
	EX_FLAGS,
	EX_NAME,
	EX_TYPE,
	EX_VALUE,
	NT_NODE,
	PARAMETER_OPTIONAL,
	PARAMETER_REQUIRED,
	PARAMETER_REST,
	PARAMETER_THIS,
	RC_NODE,
	RC_SIGNATURE,
	SY_DECL,
	SY_NAME,
	SY_ORIGIN,
	SY_SPECIFIER,
	SY_TARGET,
	MEMBER_WORDS,
	TM_FLAGS,
	TM_NAME,
	TM_NODE,
	TM_TYPE,
	TUPLE_ELEMENT_OPTIONAL,
	TUPLE_ELEMENT_REST,
	TMF_ACCESSOR,
	TMF_GETTER,
	TMF_INDEX_NUMBER,
	TMF_INDEX_STRING,
	TMF_METHOD,
	TMF_OPTIONAL,
	TMF_READONLY,
	TMF_SETTER,
	TMF_STATIC,
	TMF_SYMBOL,
	TMF_INDEX_KEYED,
	TYF_ANY,
	TYF_BIGINT_LIKE,
	TYF_BIGINT_LITERAL,
	TYF_BIGINT,
	TYF_BOOLEAN,
	TYF_BOOLEAN_LIKE,
	TYF_BOOLEAN_LITERAL,
	TYF_ENUM,
	TYF_ENUM_LIKE,
	TYF_ENUM_LITERAL,
	TYF_LITERAL,
	TYF_INTERSECTION,
	TYF_NON_PRIMITIVE,
	TYF_NULL,
	TYF_NEVER,
	TYF_NULLISH,
	TYF_NUMBER,
	TYF_NUMBER_LIKE,
	TYF_NUMBER_LITERAL,
	TYF_OBJECT,
	TYF_STRING,
	TYF_SYMBOL,
	TYF_STRING_LIKE,
	TYF_STRING_LITERAL,
	TYF_SYMBOL_LIKE,
	TYF_TEMPLATE_LITERAL,
	TYF_TYPE_PARAMETER,
	TYF_UNDEFINED,
	TYF_UNION,
	TYF_UNIQUE_SYMBOL,
	TYF_UNKNOWN,
	TYF_VOID,
	TYO_FILE,
	TYO_GLOBAL,
	TYO_LIB,
	TYO_PACKAGE,
	TYPE_ANY,
	TYPE_BIGINT,
	TYPE_BOOLEAN,
	TYPE_FALSE,
	TYPE_INTRINSIC_COUNT,
	TYPE_INTRINSIC_NAMES,
	TYPE_NEVER,
	TYPE_NONE,
	TYPE_NULL,
	TYPE_NUMBER,
	TYPE_OBJECT,
	TYPE_ORIGIN_NAMES,
	TYPE_STRING,
	TYPE_SYMBOL,
	TYPE_TRUE,
	TYPE_UNDEFINED,
	TYPE_UNKNOWN,
	TYPE_VOID,
	TY_DATA0,
	TY_DATA1,
	TY_FLAGS,
	TY_MEMBER_COUNT,
	TY_MEMBER_FIRST,
	TY_NODE,
	TY_SHAPE,
	TY_SYMBOL,
	TYS_ANONYMOUS,
	TYS_ARRAY,
	TYS_CALLABLE,
	TYS_CLASS,
	TYS_CONSTRUCTOR,
	TYS_DEFERRED,
	TYS_FOREIGN,
	TYS_FUNCTION,
	TYS_INEXACT,
	TYS_INTERFACE,
	TYS_NAMESPACE,
	TYS_OVERLOADED,
	TYS_PREDICATE,
	TYS_READONLY,
	TYS_REFERENCE,
	TYS_TUPLE,
	TYS_UNRESOLVED,
	TMF_PRIVATE,
	TMF_PROTECTED,
	EXF_NAMESPACE,
	EXPORT_ASSIGN,
	EXPORT_STAR,
	EX_SOURCE,
	EX_SOURCE_NAME,
	TYPES_F_DECLARATION,
	TYPES_H_FLAGS,
} from "./types-buffer.js";

/** How deep queries follow references and heritage before giving up. */
const LOOKUP_DEPTH = 8;

/** The scope every `declare global` block at the top of a file writes into. */
const GLOBAL_BLOCK = "@global";

/** What replacing type parameters answers for a type it cannot write out. */
const UNSUBSTITUTED = -1;

/** How deep `typeToString()` renders nested structure before eliding. */
const RENDER_DEPTH = 3;

/**
 * Where an intrinsic type stands in a union as the checker prints it,
 * by type ID: the checker orders a union's members by when their types
 * were made, and these are made before any a program writes, in this
 * order. `0` for a type that is none of them; `null` and `undefined`
 * are printed after everything else.
 */
const PRINT_RANKS = /* @__PURE__ */ (() => {
	const ranks = new Array<number>(TYPE_INTRINSIC_COUNT).fill(0);
	const last = TYPE_INTRINSIC_COUNT + 1;

	ranks[TYPE_STRING] = -9;
	ranks[TYPE_NUMBER] = -8;
	ranks[TYPE_BIGINT] = -7;
	ranks[TYPE_FALSE] = -6;
	ranks[TYPE_TRUE] = -5;
	ranks[TYPE_BOOLEAN] = -4;
	ranks[TYPE_SYMBOL] = -3;
	ranks[TYPE_VOID] = -2;
	ranks[TYPE_OBJECT] = -1;
	ranks[TYPE_NULL] = last;
	ranks[TYPE_UNDEFINED] = last + 1;

	return ranks;
})();

/**
 * A union's members in the order the checker prints them, as far as
 * that can be told: the primitives first, in the checker's order, then
 * everything else as it is recorded, then `null` and `undefined`.
 * `false` and `true` together are `boolean`.
 * @param parts The members' type IDs, as recorded.
 * @returns The same members in that order, or `parts` itself where it
 *      already is.
 */
function unionOrder(parts: number[]): number[] {
	let sorted = true;
	let both = 0;
	let rank = -Infinity;

	for (let i = 0; i < parts.length; i++) {
		const next =
			parts[i] < TYPE_INTRINSIC_COUNT ? PRINT_RANKS[parts[i]] : 0;

		if (next < rank) {
			sorted = false;
		}

		if (parts[i] === TYPE_FALSE || parts[i] === TYPE_TRUE) {
			both++;
		}

		rank = next;
	}

	if (sorted && both < 2) {
		return parts;
	}

	const ordered: number[] = [];

	// A handful of ranks, each kept in the order it is recorded in.
	for (let at = -9; at <= TYPE_INTRINSIC_COUNT + 2; at++) {
		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];

			if ((part < TYPE_INTRINSIC_COUNT ? PRINT_RANKS[part] : 0) !== at) {
				continue;
			}

			if (both > 1 && part === TYPE_TRUE) {
				continue;
			}

			ordered.push(both > 1 && part === TYPE_FALSE ? TYPE_BOOLEAN : part);
		}
	}

	return ordered;
}

/**
 * How many unions and intersections a `typeof` question enters, one inside
 * another. Deeper than a type is written by hand, and shallow enough that an
 * alias naming itself costs little before the question gives up.
 */
const TYPE_OF_DEPTH = 6;

/**
 * Builds the table of how many type parameters the standard library's
 * generic classes and interfaces take, for those whose count has not
 * changed between the TypeScript versions in use. The iteration
 * interfaces and the typed arrays gained parameters with defaults, so a
 * reference to one may write fewer arguments than it has, and they are
 * left out.
 * @returns The counts by name.
 */
function buildLibTypeParameters(): Map<string, number> {
	return new Map([
		["Array", 1],
		["ReadonlyArray", 1],
		["Promise", 1],
		["PromiseLike", 1],
		["Map", 2],
		["ReadonlyMap", 2],
		["WeakMap", 2],
		["Set", 1],
		["ReadonlySet", 1],
		["WeakSet", 1],
		["WeakRef", 1],
	]);
}

/**
 * The interface the standard library boxes each primitive as, in the order
 * the buffer of their members exports them.
 */
const BOX_INTERFACES: readonly string[] = [
	"String",
	"Number",
	"Boolean",
	"BigInt",
	"Symbol",
];

/** The flags of every type that has the members of a boxing interface. */
const TYF_BOXED =
	TYF_STRING |
	TYF_STRING_LITERAL |
	TYF_TEMPLATE_LITERAL |
	TYF_NUMBER |
	TYF_NUMBER_LITERAL |
	TYF_BOOLEAN_LIKE |
	TYF_BIGINT_LIKE |
	TYF_SYMBOL_LIKE;

/**
 * Builds the set of the names every object has a member under, which the
 * standard library's `Object` declares.
 * @returns The names.
 */
function buildObjectMemberNames(): Set<string> {
	return new Set([
		"constructor",
		"toString",
		"toLocaleString",
		"valueOf",
		"hasOwnProperty",
		"isPrototypeOf",
		"propertyIsEnumerable",
	]);
}

/** The names every object has a member under. */
const OBJECT_MEMBER_NAMES = /* @__PURE__ */ buildObjectMemberNames();

/**
 * The number a number literal type's text spells, where it is written
 * plainly: decimal digits, with a fraction or an exponent, or digits in
 * another radix, with a sign before either.
 * @param text The literal's text.
 * @returns The number, or `null` for a bigint, a legacy octal, a
 *      separator, or anything else `Number()` may read another way.
 */
function numberWritten(text: string): number | null {
	const negative = text.startsWith("-");
	const digits = negative ? text.slice(1) : text;

	if (
		!/^(?:0[xX][\da-fA-F]+|0[oO][0-7]+|0[bB][01]+|(?:0|[1-9]\d*)(?:\.\d*)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)$/u.test(
			digits,
		)
	) {
		return null;
	}

	return negative ? -Number(digits) : Number(digits);
}

/** What `Types` finds of a type's structure. */
interface Structure {
	/** The records that hold members: the type's own, then each base's. */
	records: number[];

	/**
	 * What the type parameters of each record stand for, where the record
	 * was reached through a reference that gives them type arguments;
	 * `null` for a record read as it is declared.
	 */
	maps: (Substitution | null)[];

	/** The names of the members no record of the buffer holds. */
	names: string[];

	/** The index signatures no record of the buffer holds. */
	indexes: IndexSignature[];

	/**
	 * The `TMF_INDEX_*` flags of the index signatures a type of the
	 * standard library declares, whose types have no ID in the buffer.
	 */
	libIndexes: number;

	/**
	 * Whether a record has a call or a construct signature. A value of
	 * such a type is a function, with a function's members besides.
	 */
	callable: boolean;
}

/** What some type parameters stand for, as `#substituted()` takes it. */
interface Substitution {
	/** The type parameters nothing is known to stand for. */
	own: number[];

	/** The type parameters known. */
	from: number[];

	/** What each of `from` stands for. */
	to: number[];
}

/** What is known of a class or an interface of the standard library. */
interface LibMembers {
	/** The names of its members, its own and those it inherits. */
	names: string[];

	/** The `TMF_INDEX_*` flags of the index signatures it declares. */
	indexes: number;
}

/** What a constituent of a union brings to the union's properties. */
interface UnionPart {
	/** The names of the members it declares or inherits. */
	names: string[];

	/** The `TMF_INDEX_*` flags of its index signatures. */
	indexes: number;

	/** The names it has besides from the library's `Function`. */
	inherited: string[];

	/** Whether it is an object literal, given any member it lacks. */
	open: boolean;

	/**
	 * Where the checker reads it among the union's constituents, for a
	 * built-in primitive, which it reads first; `-1` for any other.
	 */
	rank: number;
}

/**
 * The flags of the built-in primitives, in the order a `ts.TypeChecker`
 * makes them, which is the order it reads them in as a union's
 * constituents: before any type a program declares.
 */
const UNION_RANKS: readonly number[] = [
	TYF_STRING,
	TYF_NUMBER,
	TYF_BIGINT,
	TYF_BOOLEAN_LITERAL,
	TYF_BOOLEAN,
	TYF_SYMBOL,
];

/** The index signatures a computed key makes, by flag. */
const COMPUTED_INDEXES: readonly number[] = [
	TMF_INDEX_STRING,
	TMF_INDEX_NUMBER,
	1 << 30,
];

/** The key type of each of `COMPUTED_INDEXES`. */
const COMPUTED_INDEX_KEYS: readonly number[] = [
	TYPE_STRING,
	TYPE_NUMBER,
	TYPE_SYMBOL,
];

/**
 * A symbol-keyed index signature among a union part's: no `TMF_*` flag
 * of the buffer's, and no bit either of them uses.
 */
const TMF_INDEX_SYMBOL = 1 << 30;

/** What a declaration writes that its record leaves out. */
interface Unrecorded {
	/** The names of the members written under a computed key. */
	names: string[];

	/**
	 * The offset of the property each of `names` is under, for an
	 * object literal; `null` for anything else.
	 */
	positions: number[] | null;

	/** The index signatures keyed by a symbol or a pattern. */
	indexes: IndexSignature[];

	/** The types of the objects an object literal spreads in. */
	spreads: number[];

	/**
	 * The `TMF_INDEX_*` flags of the index signatures an object literal
	 * has from keys computed from no literal, `[text]: 1`.
	 */
	computed: number;

	/** How many properties an object literal writes, spreads among them. */
	size: number;

	/**
	 * The type each property of an object literal has once the checker
	 * widens it, where every one is a string, a number, a bigint, or a
	 * boolean: what an index signature of the literal's is typed by.
	 * `null` for a literal with any other property, a spread, or a
	 * member under a symbol.
	 */
	values: number[] | null;

	/**
	 * The same of the properties a number's index signature is typed
	 * by: those under a name that is a number's, and under a key
	 * computed from a number. `null` where one of them is anything but
	 * the four, or its name cannot be told from its text.
	 */
	numeric: number[] | null;

	/** The same of the properties under a symbol, a symbol's index. */
	symbolic: number[] | null;
}

/** What a record that leaves nothing out leaves out. */
/**
 * The flags of the members of a class that a spread leaves behind: a
 * method, a getter, a setter, and a field written `accessor`.
 */
const CLASS_ACCESSORS = TMF_METHOD | TMF_GETTER | TMF_SETTER | TMF_ACCESSOR;

const NOTHING_UNRECORDED: Unrecorded = {
	names: [],
	positions: null,
	indexes: [],
	spreads: [],
	computed: 0,
	size: 0,
	values: null,
	numeric: null,
	symbolic: null,
};

/** The types `Unrecorded.values` holds, in the order a union lists them. */
const WIDENED_VALUES: readonly number[] = [
	TYPE_STRING,
	TYPE_NUMBER,
	TYPE_BIGINT,
	TYPE_BOOLEAN,
];

/**
 * What `#widenedValue()` answers for a function: an object type that is
 * not compared with any other, and is no type ID.
 */
const VALUE_FUNCTION = -1;

/**
 * Whether a name is one a number is written as, `5` and `Infinity`: the
 * checker's `isNumericLiteralName()`.
 * @param name The name.
 * @returns `true` when it is.
 */
function isNumericName(name: string): boolean {
	return String(Number(name)) === name;
}

/** What an object brings to the object literal it is spread into. */
interface Spread {
	/** The names of the properties it copies. */
	names: string[];

	/** Its index signatures, none of them readonly once copied. */
	indexes: IndexSignature[];
}

/** Type parameter counts of the standard library's generic types. */
const LIB_TYPE_PARAMETERS = /* @__PURE__ */ buildLibTypeParameters();

/**
 * The interfaces of the standard library whose name says nothing of what
 * `typeof` a value answers: `Function` and its kin, which a value is
 * called through with no signature written, and the ones a primitive is
 * given as, `Object` among them, since a string is an `Object`.
 */
const UNCOMMITTED_LIB_NAMES: ReadonlySet<string> = /* @__PURE__ */ new Set([
	"Function",
	"CallableFunction",
	"NewableFunction",
	"Object",
	"String",
	"Number",
	"Boolean",
	"Symbol",
	"BigInt",
]);

/** The answers `typeof` can produce, as `isTypeOf()` accepts them. */
export type TypeOfName =
	| "string"
	| "number"
	| "bigint"
	| "boolean"
	| "symbol"
	| "undefined"
	| "object"
	| "function";

/**
 * Where a type's name was declared.
 */
/** What a signature's type predicate says. */
export interface TypePredicate {
	/**
	 * The zero-based position of the parameter the predicate is about,
	 * `-1` for `this`.
	 */
	parameterIndex: number;

	/** The type the predicate asserts, `TYPE_NONE` for a bare `asserts x`. */
	typeId: number;

	/** Whether the predicate is an assertion: `asserts x is T`, `asserts x`. */
	asserts: boolean;
}

/** One name a file exports, as its type buffer lists it. */
export interface TypeExport {
	/** The name it is exported under, `default` for a default export. */
	name: string;

	/**
	 * The type of its value, `TYPE_NONE` for a name that is no value or
	 * whose value's type is not known. An ID into the buffer that lists
	 * the export.
	 */
	valueTypeId: number;

	/** The type the name declares, `TYPE_NONE` for a name that declares none. */
	typeId: number;

	/**
	 * Whether the name can stand where a value is expected. With
	 * `isType` it says what the name means: both `false` is "not
	 * known", never "neither", unless `isNamespace` is `true`.
	 */
	isValue: boolean;

	/** Whether the name can stand where a type is expected. */
	isType: boolean;

	/**
	 * Whether the name is a namespace, whose members are reached through
	 * it: `N.a`. It also says that `isValue` and `isType` are both
	 * settled, so a namespace of types alone, which is neither a value
	 * nor a type, reads `false`, `false`, `true`.
	 */
	isNamespace: boolean;

	/** Whether every declaration of the name is marked `@deprecated`. */
	isDeprecated: boolean;

	/**
	 * Whether the name is exported as a type alone, `export type { C }`
	 * or `export { type C }`. `isValue` still says what the name is: a
	 * class exported so is a value a type query can name, and is no
	 * value an importing file can use.
	 */
	isTypeOnly: boolean;

	/**
	 * Where the name comes from, for one the file exports from another:
	 * `export { a } from "./a.js"`, or an import exported again. `null`
	 * for a name the file declares. It is there whether or not the walk
	 * was given the other file's buffer; without it, the two type IDs
	 * are `TYPE_NONE` and nothing is known of the name's meaning, and
	 * `resolveTypeExport()` follows the name to the file that says.
	 */
	source: TypeExportSource | null;
}

/** Where a name a file exports comes from. */
export interface TypeExportSource {
	/** The module specifier, exactly as the program writes it. */
	specifier: string;

	/**
	 * The name that module exports it under: `default` for a default
	 * import, and `*` for the module as a whole, `export * as ns`.
	 */
	name: string;
}

/** One file's type buffer, as a host hands it to `resolveTypeExport()`. */
export interface TypeExportFile<Id> {
	/**
	 * What the host knows the file by: a path, a URL, any value that is
	 * the same for the same file. It is handed back as the importer when
	 * a specifier that file writes is to be resolved.
	 */
	id: Id;

	/** The file's type buffer, as `inferTypes()` returned it. */
	types: ArrayBufferLike;

	/**
	 * The module of that file the specifier means, for a specifier that
	 * names one the file declares: `"fs"`, for `declare module "fs"`.
	 * Left out for the file itself.
	 */
	module?: string;
}

/** Where `resolveTypeExport()` followed a name to. */
export interface ResolvedTypeExport<Id> {
	/** The file the name was followed to, as the host identifies it. */
	id: Id;

	/** The name that file exports it under. */
	name: string;

	/**
	 * What that file's buffer lists for the name. Its `source` is `null`
	 * when the file declares the name. Otherwise the chain stopped short
	 * of the declaration: the next file has no buffer, or the name is a
	 * module as a whole.
	 */
	export: TypeExport;
}

/** How many files `resolveTypeExport()` follows a name through. */
const RESOLVE_DEPTH = 32;

/**
 * Lists what a file exports, from its type buffer alone: the names a
 * module's `export` declarations give, or the names a script declares at
 * its top level, in source order.
 *
 * It is how a name is followed from one file into another. A rule that
 * holds `import { a } from "./a.js"` finds `a` in the list of that
 * file's buffer — the buffer a host hands `inferTypes()` as
 * `imports["./a.js"]` — and reads whether it is a value, a type, or
 * both, and whether it is deprecated. No parse buffer is needed, so a
 * host can keep a file's type buffer and nothing else of it.
 *
 * The type IDs are the listed buffer's own. To ask about one of them,
 * build a `Types` over that file's buffers; the type the importing file
 * recorded for its binding is the one to ask of its own `Types`.
 *
 * A script also says what each module it declares exports,
 * `declare module "name" { }`, and a module what it adds to one. Pass
 * the module's name to list those.
 * @param types A type buffer returned by `inferTypes()`.
 * @param module The name of a module the file declares, to list what
 *      that declaration exports; left out for the file's own exports.
 * @returns The exports, in the order the buffer lists them; none for a
 *      module the file does not declare.
 * @throws {TypeError} When the buffer is not a type buffer.
 */
export function typeExportsOf(
	types: ArrayBufferLike,
	module?: string,
): TypeExport[] {
	return listExports(new TypesBufferReader(types), module);
}

/**
 * Lists the modules a file exports everything of, `export * from`,
 * whose names its type buffer does not list: those the walk was given no
 * buffer for, and those whose own buffer has such modules in turn. The
 * names they add are not in `typeExportsOf()`, which lists only what the
 * buffer knows.
 * @param types A type buffer returned by `inferTypes()`.
 * @param module The name of a module the file declares, to list those
 *      of that declaration; left out for the file's own.
 * @returns The module specifiers, as the program writes them: those
 *      the walk had no buffer for, in source order, then the others.
 * @throws {TypeError} When the buffer is not a type buffer.
 */
export function typeStarExportsOf(
	types: ArrayBufferLike,
	module?: string,
): string[] {
	const buffer = new TypesBufferReader(types);
	const specifiers: string[] = [];
	const [from, to] = exportRange(buffer, module);

	for (let i = from; i < to; i++) {
		if (buffer.string(buffer.exportField(i, EX_NAME)) === EXPORT_STAR) {
			specifiers.push(
				buffer.string(buffer.exportField(i, EX_SOURCE) - 1),
			);
		}
	}

	return specifiers;
}

/**
 * Follows a name a module exports to the file that declares it, through
 * every `export { a } from`, import exported again, and `export * from`
 * between: what a `ts.TypeChecker`'s `getAliasedSymbol()` is asked for.
 *
 * One type buffer knows one file. Which file a specifier means is the
 * host's to say, so the host supplies `load`, which is called with a
 * specifier and the `id` of the file that writes it — `importer` for the
 * first — and answers with that file's buffer and its own `id`, or
 * `null` for a file it has no buffer for. A rule that holds
 * `import { a } from "./a.js"` asks for `"./a.js"` and `"a"`.
 *
 * The answer names the file the chain ended in and what that file's
 * buffer lists for the name: whether it is a value, a type, or both,
 * whether it is deprecated, and its type IDs, which are that buffer's
 * own. The chain ends at the file that declares the name. It also ends,
 * short of that, at a file whose next file has no buffer, and at a name
 * that stands for a module as a whole; the export's `source` then says
 * where it would have gone.
 * @param load Hands back a file's buffer for a specifier and the file
 *      that wrote it.
 * @param specifier The module specifier to start from.
 * @param name The name that module exports.
 * @param importer The `id` of the file that writes the specifier,
 *      handed to `load` as it is.
 * @returns The file and its export, or `null` when the first file has
 *      no buffer or no file on the way exports the name.
 * @throws {TypeError} When a buffer `load` hands back is not a type
 *      buffer.
 */
export function resolveTypeExport<Id>(
	load: (specifier: string, importer: Id | null) => TypeExportFile<Id> | null,
	specifier: string,
	name: string,
	importer: Id | null = null,
): ResolvedTypeExport<Id> | null {
	const seen = new Map<Id, Set<string>>();

	/**
	 * Looks for a name among what one file exports.
	 * @param file The file.
	 * @param wanted The name.
	 * @param depth How many files remain to follow it through.
	 * @returns Where it led, or `null` when the file does not export it.
	 */
	const find = (
		file: TypeExportFile<Id>,
		wanted: string,
		depth: number,
	): ResolvedTypeExport<Id> | null => {
		const visited = seen.get(file.id) ?? new Set<string>();

		// A file's own names and those of each module it declares, apart.
		const key =
			file.module === undefined ? wanted : `${file.module}\n${wanted}`;

		// A cycle of re-exports names nothing.
		if (depth === 0 || visited.has(key)) {
			return null;
		}

		visited.add(key);
		seen.set(file.id, visited);

		const buffer = new TypesBufferReader(file.types);
		const listed = listExports(buffer, file.module);

		for (let i = 0; i < listed.length; i++) {
			if (listed[i].name !== wanted) {
				continue;
			}

			const here = { id: file.id, name: wanted, export: listed[i] };
			const source = listed[i].source;

			if (source === null || source.name === EXPORT_STAR) {
				return here;
			}

			const next = load(source.specifier, file.id);

			return (
				(next === null ? null : find(next, source.name, depth - 1)) ??
				here
			);
		}

		// No name of its own: one of the modules it exports everything of.
		const stars =
			wanted === "default"
				? []
				: typeStarExportsOf(file.types, file.module);

		for (let i = 0; i < stars.length; i++) {
			const next = load(stars[i], file.id);
			const found = next === null ? null : find(next, wanted, depth - 1);

			if (found !== null) {
				return found;
			}
		}

		return null;
	};

	const first = load(specifier, importer);

	return first === null ? null : find(first, name, RESOLVE_DEPTH);
}

/**
 * Where the export records of a file, or of a module it declares, sit.
 * @param buffer The reader over the file's type buffer.
 * @param module The module's name, `undefined` for the file's own.
 * @returns The first record's position and the position after the
 *      last; an empty range for a module the file does not declare.
 */
function exportRange(
	buffer: TypesBufferReader,
	module: string | undefined,
): [number, number] {
	if (module === undefined) {
		return [0, buffer.exportCount];
	}

	const end = buffer.exportCount + buffer.ambientCount;

	for (let at = buffer.exportCount; at < end; at++) {
		if (
			(buffer.exportField(at, EX_FLAGS) & EXF_MODULE) === 0 ||
			buffer.string(buffer.exportField(at, EX_NAME)) !== module
		) {
			continue;
		}

		let next = at + 1;

		while (
			next < end &&
			(buffer.exportField(next, EX_FLAGS) & (EXF_MODULE | EXF_GLOBAL)) ===
				0
		) {
			next++;
		}

		return [at + 1, next];
	}

	return [0, 0];
}

/**
 * Lists the exports of a file, or of a module it declares.
 * @param buffer The reader over the file's type buffer.
 * @param module The module's name, `undefined` for the file's own.
 * @returns The exports, in the order the buffer lists them.
 */
function listExports(buffer: TypesBufferReader, module?: string): TypeExport[] {
	const exported: TypeExport[] = [];
	const [from, to] = exportRange(buffer, module);

	for (let i = from; i < to; i++) {
		const flags = buffer.exportField(i, EX_FLAGS);
		const name = buffer.string(buffer.exportField(i, EX_NAME));
		const source = buffer.exportField(i, EX_SOURCE);

		// The record of an `export * from` is no name.
		if (name === EXPORT_STAR) {
			continue;
		}

		exported.push({
			name,
			valueTypeId: buffer.exportField(i, EX_VALUE),
			typeId: buffer.exportField(i, EX_TYPE),
			isValue: (flags & EXF_VALUE) !== 0,
			isType: (flags & EXF_TYPE) !== 0,
			isNamespace: (flags & EXF_NAMESPACE) !== 0,
			isDeprecated: (flags & EXF_DEPRECATED) !== 0,
			isTypeOnly: (flags & EXF_TYPE_ONLY) !== 0,
			source:
				source === 0
					? null
					: {
							specifier: buffer.string(source - 1),
							name: buffer.string(
								buffer.exportField(i, EX_SOURCE_NAME) - 1,
							),
						},
		});
	}

	return exported;
}

/** One index signature of a type: `[key: string]: T`. */
export interface IndexSignature {
	/**
	 * The key's type: `TYPE_STRING`, `TYPE_NUMBER`, `TYPE_SYMBOL`, or
	 * the template literal type of a pattern, `data-${string}`.
	 */
	keyTypeId: number;

	/**
	 * The type a read through the signature has. `TYPE_NONE` where that
	 * is not known: for the signature an object literal has from a key
	 * computed from no literal, `{ [text]: 1 }`, whose type the checker
	 * makes of every property's.
	 */
	typeId: number;

	/** Whether the signature is written `readonly`. */
	readonly: boolean;
}

export interface TypeOrigin {
	/** The origin kind: `local`, `lib`, `package`, `file`, or `global`. */
	kind: string;

	/** The package name or file path, `null` for the other kinds. */
	specifier: string | null;
}

/**
 * Options for `Types`.
 */
export interface TypesOptions {
	/**
	 * The program text the parse buffer was parsed from, for a buffer that
	 * cannot otherwise reach it — one parsed without `{ source: true }` and
	 * then read outside the process that parsed it. A fallback, never an
	 * override. Only rendering reads text, and only for a type the analysis
	 * defers on, which `typeToString()` spells as the program wrote it.
	 */
	text?: string;

	/**
	 * The type buffers `inferTypes()` was given as `globals` when it made
	 * the buffer asked about. A script among them may add to an interface
	 * of the standard library, `interface Array<T> { last(): T }`, and
	 * the list of such a type's properties has what it adds only where
	 * the buffers are given here too.
	 */
	globals?: ArrayBufferLike[];

	/**
	 * The type buffers `inferTypes()` was given as `imports` when it
	 * made the buffer asked about, by the specifier each is imported
	 * under. The buffer asked about says only which file a namespace
	 * import names, `import * as ns from "./other"`, so the list of what
	 * `ns` has is known only where that file's buffer is given here.
	 */
	imports?: Readonly<Record<string, ArrayBufferLike | null>>;

	/**
	 * Whether the program is a declaration file. A namespace of one
	 * exports what it declares whether or not it says `declare`, which
	 * decides whether two declarations of a name in two blocks of a
	 * namespace are one type. Left out, it is what `inferTypes()` was
	 * told, which the buffer records, so there is no need to say it
	 * twice.
	 */
	declaration?: boolean;
}

/**
 * Whether a rendered element type has to be bracketed before `[]` is
 * written after it: a union, an intersection, a function, or a `readonly`
 * type — anything with a space outside its own brackets. A tuple, an
 * object, and a reference with type arguments close over theirs.
 * @param text The rendered element type.
 * @returns `true` when `[]` would bind to only part of it.
 */
function needsBrackets(text: string): boolean {
	let depth = 0;

	for (let i = 0; i < text.length; i++) {
		const unit = text.charCodeAt(i);

		if (unit === 0x20) {
			if (depth === 0) {
				return true;
			}
		} else if (
			unit === 0x5b ||
			unit === 0x7b ||
			unit === 0x3c ||
			unit === 0x28
		) {
			depth++;
		} else if (
			unit === 0x5d ||
			unit === 0x7d ||
			unit === 0x29 ||
			// The `>` of `=>` closes nothing.
			(unit === 0x3e && text.charCodeAt(i - 1) !== 0x3d)
		) {
			depth--;
		}
	}

	return false;
}

/** What `nestedLibTypes()` found, once it has looked. */
let nestedLib: Map<string, number> | undefined;

/** What `wholeNestedLibTypes()` found, once it has looked. */
let wholeNestedLib: Map<string, number> | undefined;

/**
 * The classes and interfaces the standard library declares inside its
 * namespaces whose one record is all of them. The library declares
 * `Intl.NumberFormat` in several `namespace Intl` blocks, one for each
 * version of the language that added to it, and the walk makes a record
 * of each block's: a namespace names the first, and the members the
 * others add are in records nothing leads to. So a name is whole only
 * where no other class or interface of the buffer carries it.
 * @returns Each such name's record in the library's buffer.
 */
function wholeNestedLibTypes(): Map<string, number> {
	if (wholeNestedLib !== undefined) {
		return wholeNestedLib;
	}

	const reader = libTypes().reader;
	const counts = new Map<string, number>();

	for (let type = TYPE_INTRINSIC_COUNT; type < reader.typeCount; type++) {
		const symbol = reader.typeField(type, TY_SYMBOL);
		const shape = reader.typeField(type, TY_SHAPE);

		if (
			symbol !== 0 &&
			(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
			(shape & TYS_REFERENCE) === 0
		) {
			const name = reader.string(reader.symbolField(symbol - 1, SY_NAME));

			counts.set(name, (counts.get(name) ?? 0) + 1);
		}
	}

	wholeNestedLib = new Map();

	for (const [name, type] of nestedLibTypes()) {
		if (type !== TYPE_NONE && counts.get(name) === 1) {
			wholeNestedLib.set(name, type);
		}
	}

	return wholeNestedLib;
}

/**
 * The classes and interfaces the standard library declares inside its
 * namespaces, `Intl.NumberFormat` and the like, by their own names. A
 * reference names a type of the library's by that name alone, so one
 * that two namespaces declare is left out: which it is cannot be told.
 * @returns Each name's record in the library's buffer.
 */
function nestedLibTypes(): Map<string, number> {
	if (nestedLib !== undefined) {
		return nestedLib;
	}

	const library = libTypes();
	const reader = library.reader;
	const found = new Map<string, number>();
	const seen = new Set<number>();

	/**
	 * Adds what a namespace declares, and what its namespaces do.
	 * @param record The namespace's type ID.
	 */
	const add = (record: number): void => {
		if (seen.has(record)) {
			return;
		}

		seen.add(record);

		const first = reader.typeField(record, TY_MEMBER_FIRST);
		const count = reader.typeField(record, TY_MEMBER_COUNT);

		for (let member = first; member < first + count; member++) {
			const type = reader.memberField(member, TM_TYPE);

			if (
				type === TYPE_NONE ||
				reader.typeField(type, TY_FLAGS) !== TYF_OBJECT
			) {
				continue;
			}

			const shape = reader.typeField(type, TY_SHAPE);

			if ((shape & TYS_NAMESPACE) !== 0) {
				add(type);
			} else if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
				const name = reader.string(reader.memberField(member, TM_NAME));

				found.set(name, found.has(name) ? TYPE_NONE : type);
			}
		}
	};

	for (let i = 0; i < library.entries.length; i++) {
		const type = reader.exportField(library.entries[i], EX_TYPE);

		if (
			type !== TYPE_NONE &&
			reader.typeField(type, TY_FLAGS) === TYF_OBJECT &&
			(reader.typeField(type, TY_SHAPE) & TYS_NAMESPACE) !== 0
		) {
			add(type);
		}
	}

	nestedLib = found;

	return found;
}

/**
 * The names of the type parameters a class or an interface is declared
 * with.
 * @param reader The reader over the buffer that holds it.
 * @param declared The record's type ID.
 * @returns The names, `null` where two declarations write different
 *      ones.
 */
function parameterNamesOf(
	reader: TypesBufferReader,
	declared: number,
): string[] | null {
	const run = reader.listItems(reader.typeParameters(declared));
	const names: string[] = [];

	for (let i = 1; i < run.length; i++) {
		const text = reader.string(
			reader.symbolField(
				reader.typeField(run[i], TY_SYMBOL) - 1,
				SY_NAME,
			),
		);

		if (i <= run[0]) {
			names.push(text);
		} else if (names[(i - 1) % run[0]] !== text) {
			return null;
		}
	}

	return names;
}

/**
 * Classification queries over one program's type buffer.
 *
 * The parse buffer must be the one `inferTypes()` ran over: node references
 * in the type buffer are byte offsets into it, and `NodeRef` resolution
 * reads node kinds and extents from it.
 */
export class Types<TNode extends number = number> {
	/**
	 * The reader over the type buffer, and over the types a query has
	 * made beside it.
	 */
	readonly #buffer: TypesOverlay;

	/** The reader over the parse buffer. */
	readonly #reader: AstReader;

	/** The globals each buffer given as one declares, indexed. */
	readonly #globals: ForeignTypes[] = [];

	/**
	 * How many of `#globals` are scripts, which come first: the rest
	 * are the `declare global` blocks of modules.
	 */
	#scriptGlobals = 0;

	/** The buffers given as `imports`, by specifier. */
	readonly #importBuffers: Readonly<Record<string, ArrayBufferLike | null>>;

	/**
	 * Whether a buffer given as one of the globals declares a module by
	 * name, which may add to what a file exports.
	 */
	#globalsDeclareModules = false;

	/**
	 * Symbol ID of a namespace import to the names it has, `null` where
	 * they are not known.
	 */
	readonly #importedLists = new Map<number, string[] | null>();

	/** Typed nodes by start offset, built on the first `NodeRef` query. */
	#handlesByStart: Map<number, number[]> | null = null;

	/** Whether reading the source text has already failed once. */
	#sourceMissing = false;

	/**
	 * The record of each class and interface the file declares to the
	 * records of every declaration that makes the one type with it, the
	 * class's first — `null` where which those are is not known. Built
	 * on the first question about a type's structure.
	 */
	#declarations: Map<number, number[] | null> | null = null;

	/** What each tuple asked about is an array of, by the tuple's type ID. */
	readonly #tupleElements = new Map<number, number>();

	/** The `declaration` option: `true`, `false`, or not said. */
	readonly #declarationFile: boolean;

	/** Each namespace's node to whether it is ambient, once asked for. */
	#ambience: Map<number, boolean> | null = null;

	/**
	 * The names of each namespace read as a value, by the symbol its
	 * records carry: `null` for one whose names are not known.
	 */
	readonly #namespaceLists = new Map<number, string[] | null>();

	/** Every name the file declares a class or an interface under. */
	readonly #declaredNames = new Set<string>();

	/**
	 * The names among them that may be the global's: declared at the top
	 * of a file that is a script, or in a scope that is not known, as
	 * `declare global` is.
	 */
	readonly #augmentedNames = new Set<string>();

	/**
	 * The interfaces a script declares at its top, by name: each is the
	 * global of that name, and adds to the library's where it has one.
	 */
	readonly #scriptInterfaces = new Map<string, number[]>();

	/**
	 * The names the file declares a class or an interface under anywhere
	 * but as an interface at the top of a script.
	 */
	readonly #declaredDeeper = new Set<string>();

	/** The record of each interface to the nodes that declare it. */
	readonly #interfaceNodes = new Map<number, number[]>();

	/**
	 * The copy the walk made of each global that a `declare global`
	 * block of this file adds to, where the two are known to be the
	 * whole type: its declarations are the scripts', written before
	 * any of the file's own.
	 */
	readonly #joinedCopies = new Set<number>();

	/** What each record leaves out, `null` where that is not known. */
	readonly #unrecorded = new Map<number, Unrecorded | null>();

	/**
	 * The member names of each class and interface of the standard
	 * library asked about, `null` where they are not all known.
	 */
	readonly #libNames = new Map<string, LibMembers | null>();

	/**
	 * Whether every `Symbol` the file writes is the global: `null` until
	 * it is asked.
	 */
	#symbolIsGlobal: boolean | null = null;

	/**
	 * The name a member has under each symbol the file makes, by the
	 * symbol's type ID: `null` until it is asked.
	 */
	#madeSymbols: Map<number, string> | null = null;

	/**
	 * What to add to a type's ID in the buffer of the primitives' members
	 * for its ID here, `-1` until that buffer is mounted.
	 */
	#boxOffset = -1;

	/**
	 * What to add to a type's ID in the standard library's buffer for its
	 * ID here, `-1` until the library's buffer is mounted.
	 */
	#libOffset = -1;

	/**
	 * The handle of each class and interface declared inside a function
	 * or a class, to the type parameters of what it is declared inside,
	 * outermost first — `null` where those are not known. Built on the
	 * first question that needs it.
	 */
	#outerParameters: Map<number, number[] | null> | null = null;

	/**
	 * Each import specifier of the file, and each name one declares, to
	 * where it comes from. Built on the first question about one.
	 */
	#imports: Map<number, TypeExportSource> | null = null;

	/**
	 * Every call and `new` of the file by where it starts, built on the
	 * first question about one the buffer has no signature for.
	 */
	#callsByStart: Map<number, number[]> | null = null;

	/**
	 * The handles of the array literals nothing around gives a type to,
	 * built on the first question that needs them.
	 */
	#freeLiterals: Set<number> | null = null;

	/**
	 * The handles of the array literals under an `as const` that is
	 * itself all a variable with no annotation is initialized with,
	 * built along with `#freeLiterals`.
	 */
	#heldConstants: Set<number> = new Set();

	/**
	 * Symbol ID of a name another file declares to the record the walk
	 * copied from that file's buffer for it. Built on the first question
	 * about a name no scope of this file declares.
	 */
	#copies: Map<number, number> | null = null;

	/**
	 * Creates the query interface over a program's buffers.
	 * @param types The type buffer returned by `inferTypes()`.
	 * @param parsed The parse buffer the analysis ran over.
	 * @param options How the program should be read.
	 * @throws {TypeError} When either buffer is not what its parameter
	 *      claims, or `options.text` is not the text the buffer was parsed
	 *      from.
	 */
	constructor(
		types: ArrayBufferLike,
		parsed: ArrayBufferLike,
		options: TypesOptions = {},
	) {
		if (options.text !== undefined) {
			supplySource(parsed, options.text);
		}

		this.#buffer = new TypesOverlay(types);
		this.#reader = new AstReader(parsed);
		this.#declarationFile =
			options.declaration ??
			(this.#buffer.words[TYPES_H_FLAGS] & TYPES_F_DECLARATION) !== 0;

		this.#importBuffers = options.imports ?? {};

		const globals = options.globals ?? [];
		const blocks: ForeignTypes[] = [];

		// The scripts' first, then each module's `declare global` block.
		for (let i = 0; i < globals.length; i++) {
			const foreign = new ForeignTypes(globals[i]);
			const declared = foreign.globals;

			if (declared !== null) {
				(foreign.isModule ? blocks : this.#globals).push(declared);
			}

			if (foreign.modules.size !== 0) {
				this.#globalsDeclareModules = true;
			}
		}

		this.#scriptGlobals = this.#globals.length;

		for (let i = 0; i < blocks.length; i++) {
			this.#globals.push(blocks[i]);
		}
	}

	/**
	 * The interfaces the buffers given as globals declare under a name
	 * of the standard library's, each of which adds to the library's.
	 * @param name The name.
	 * @returns Each buffer's index with the record's type ID in it.
	 */
	#addedTo(name: string): [ForeignTypes, number][] {
		const found: [ForeignTypes, number][] = [];

		for (let i = 0; i < this.#globals.length; i++) {
			const entry = this.#globals[i].exportOf(name);
			const declared =
				entry === -1
					? TYPE_NONE
					: this.#globals[i].reader.exportField(entry, EX_TYPE);

			if (
				declared !== TYPE_NONE &&
				(this.#globals[i].reader.typeField(declared, TY_SHAPE) &
					(TYS_INTERFACE | TYS_CLASS | TYS_REFERENCE)) ===
					TYS_INTERFACE
			) {
				found.push([this.#globals[i], declared]);
			}
		}

		return found;
	}

	/**
	 * The names of the members the file itself adds to an interface of
	 * the standard library: those of each `interface` it declares under
	 * the name at the top of a script, where the name is the global's.
	 * @param name The interface's name.
	 * @param record Its record's type ID in the library's buffer.
	 * @returns The names, none for a name the file does not declare, or
	 *      `null` where the file declares it any other way, and where
	 *      what is added is not all named: an index signature, a call
	 *      signature, a computed key, a base, or a declaration with other
	 *      type parameters than the library's.
	 */
	#ownAddedNames(name: string, record: number): string[] | null {
		// Filled by the pass over the program that finds what is apart.
		this.#isDeclaredApart(TYPE_NONE);

		const names: string[] = [];

		if (!this.#declaredNames.has(name)) {
			return names;
		}

		const library = libTypes();
		const entry = library.exportOf(name);
		const nodes = this.#scriptInterfaces.get(name);

		if (
			nodes === undefined ||
			this.#declaredDeeper.has(name) ||
			entry === -1 ||
			library.reader.exportField(entry, EX_TYPE) !== record
		) {
			return null;
		}

		const buffer = this.#buffer;
		const ours = parameterNamesOf(library.reader, record);

		for (let i = 0; i < nodes.length; i++) {
			const declared = buffer.typeOfNode(
				typeNodeHandle(this.#reader, nodes[i]),
			);

			if (declared === TYPE_NONE) {
				return null;
			}

			const theirs = parameterNamesOf(buffer, declared);
			const first = buffer.typeField(declared, TY_MEMBER_FIRST);
			const count = buffer.typeField(declared, TY_MEMBER_COUNT);

			if (
				buffer.typeField(declared, TY_SHAPE) !== TYS_INTERFACE ||
				buffer.listCount(buffer.typeField(declared, TY_DATA0)) !== 0 ||
				ours === null ||
				theirs === null ||
				ours.join() !== theirs.join()
			) {
				return null;
			}

			for (let member = first; member < first + count; member++) {
				if (
					(buffer.memberField(member, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
					0
				) {
					return null;
				}

				const added = buffer.string(
					buffer.memberField(member, TM_NAME),
				);

				if (names.indexOf(added) === -1) {
					names.push(added);
				}
			}
		}

		return names;
	}

	/**
	 * The names of the members the buffers given as globals add to an
	 * interface of the standard library.
	 * @param name The interface's name.
	 * @param record Its record's type ID in the library's buffer.
	 * @returns The names, or `null` where what is added is not all
	 *      named: an index signature, a call signature, a base, or a
	 *      declaration with other type parameters than the library's.
	 */
	#addedNames(name: string, record: number): string[] | null {
		const added = this.#addedTo(name);
		const names: string[] = [];

		if (added.length === 0) {
			return names;
		}

		const library = libTypes();
		const entry = library.exportOf(name);

		// A type inside a namespace is no global of that name.
		if (
			entry === -1 ||
			library.reader.exportField(entry, EX_TYPE) !== record
		) {
			return names;
		}

		const ours = parameterNamesOf(library.reader, record);

		for (let i = 0; i < added.length; i++) {
			const [source, declared] = added[i];
			const reader = source.reader;
			const theirs = parameterNamesOf(reader, declared);
			const first = reader.typeField(declared, TY_MEMBER_FIRST);
			const count = reader.typeField(declared, TY_MEMBER_COUNT);

			if (
				reader.typeField(declared, TY_SHAPE) !== TYS_INTERFACE ||
				reader.listCount(reader.typeField(declared, TY_DATA0)) !== 0 ||
				ours === null ||
				theirs === null ||
				ours.join() !== theirs.join()
			) {
				return null;
			}

			for (let member = first; member < first + count; member++) {
				if (
					(reader.memberField(member, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
					0
				) {
					return null;
				}

				names.push(reader.string(reader.memberField(member, TM_NAME)));
			}
		}

		return names;
	}

	//-------------------------------------------------------------------------
	// Resolution
	//-------------------------------------------------------------------------

	/**
	 * The handle a node or reference resolves to.
	 * @param node The node index or reference.
	 * @returns The handle, `0` when nothing matches.
	 */
	#resolveHandle(node: TNode | NodeRef): number {
		if (typeof node === "number") {
			return typeNodeHandle(this.#reader, node);
		}

		return this.#handleAt(node);
	}

	/**
	 * The handle of the recorded node a reference names.
	 * @param ref The positional reference.
	 * @returns The handle, `0` when nothing recorded matches.
	 */
	#handleAt(ref: NodeRef): number {
		let map = this.#handlesByStart;

		if (map === null) {
			map = new Map();

			for (let i = 0; i < this.#buffer.nodeTypeCount; i++) {
				const handle = this.#buffer.nodeTypeField(i, NT_NODE);
				const node = typeNodeAtHandle(this.#reader, handle);
				const start = this.#reader.start(node);
				const handles = map.get(start);

				if (handles === undefined) {
					map.set(start, [handle]);
				} else if (handles.indexOf(handle) === -1) {
					handles.push(handle);
				}
			}

			this.#handlesByStart = map;
		}

		const candidates = map.get(ref.start);

		if (candidates === undefined) {
			return 0;
		}

		for (let i = 0; i < candidates.length; i++) {
			const node = typeNodeAtHandle(this.#reader, candidates[i]);

			if (NODE_KIND_NAMES[this.#reader.kind(node)] !== ref.type) {
				continue;
			}

			if (ref.end !== undefined && this.#reader.end(node) !== ref.end) {
				continue;
			}

			return candidates[i];
		}

		return 0;
	}

	/**
	 * What the file exports, as `typeExportsOf()` lists it for any
	 * file's buffer: each name, the type of its value and the type it
	 * declares, whether it is a value, a type, or both, and whether it
	 * is deprecated.
	 * @returns The exports, in source order.
	 */
	getExports(): TypeExport[] {
		return listExports(this.#buffer);
	}

	/**
	 * Where the name an import declares comes from: the module and the
	 * name that module exports it under, which is what
	 * `resolveTypeExport()` takes to follow it to the file that declares
	 * it. It is what a `ts.TypeChecker`'s `getSymbolAtLocation()` says of
	 * an import binding, read off the import and nothing else: no other
	 * file's buffer is needed to ask.
	 *
	 * The node is the import's specifier or the name it declares:
	 * `{ b as c }` or its `c`. A use of the name elsewhere is a
	 * reference, which the scope analysis resolves to that declaration.
	 * @param node The node index or reference of an `ImportSpecifier`,
	 *      an `ImportDefaultSpecifier`, an `ImportNamespaceSpecifier`,
	 *      or the `Identifier` one of them declares.
	 * @returns The module specifier as written and the name there,
	 *      `default` for a default import and `*` for a module taken
	 *      whole; `null` for any other node.
	 */
	getImportSource(node: TNode | NodeRef): TypeExportSource | null {
		const reader = this.#reader;
		let imports = this.#imports;

		if (imports === null) {
			const statements = reader.field(reader.root, NODE_A);

			imports = new Map();

			for (let i = 0; i < reader.listSize(statements); i++) {
				const statement = reader.listItem(statements, i);
				const specifier =
					reader.kind(statement) === N_ImportDeclaration
						? this.#stringWritten(reader.field(statement, NODE_B))
						: null;

				if (specifier === null) {
					continue;
				}

				const specifiers = reader.field(statement, NODE_A);

				for (let j = 0; j < reader.listSize(specifiers); j++) {
					const written = reader.listItem(specifiers, j);
					const kind = reader.kind(written);
					const first = reader.field(written, NODE_A);
					let name: string | null = "default";
					let local = first;

					if (kind === N_ImportNamespaceSpecifier) {
						name = "*";
					} else if (kind === N_ImportSpecifier) {
						name =
							reader.kind(first) === N_Identifier
								? reader.text(first)
								: this.#stringWritten(first);
						local = reader.field(written, NODE_B);
					}

					if (name !== null) {
						const source = { specifier, name };

						imports.set(written, source);
						imports.set(local, source);
					}
				}
			}

			this.#imports = imports;
		}

		if (typeof node === "number") {
			const found = imports.get(node);

			return found === undefined ? null : { ...found };
		}

		for (const [declared, source] of imports) {
			if (
				reader.start(declared) === node.start &&
				NODE_KIND_NAMES[reader.kind(declared)] === node.type &&
				(node.end === undefined || reader.end(declared) === node.end)
			) {
				return { ...source };
			}
		}

		return null;
	}

	/**
	 * The string a string literal spells, where it is written with no
	 * escape in it.
	 * @param node The literal's node index.
	 * @returns The string, or `null` for a literal with a `\\` in it,
	 *      which only the parser decodes.
	 */
	#stringWritten(node: number): string | null {
		const text = node === 0 ? "" : this.#reader.text(node);
		const quote = text.charCodeAt(0);

		return text.length >= 2 &&
			(quote === 34 || quote === 39) &&
			text.charCodeAt(text.length - 1) === quote &&
			text.indexOf("\\") === -1
			? text.slice(1, -1)
			: null;
	}

	/**
	 * The type recorded for a node.
	 * @param node The node index or reference.
	 * @returns The type ID, `TYPE_NONE` when the analysis recorded nothing.
	 */
	getTypeId(node: TNode | NodeRef): number {
		const handle = this.#resolveHandle(node);

		return handle === 0 ? TYPE_NONE : this.#buffer.typeOfNode(handle);
	}

	/**
	 * The value type recorded for a scope symbol.
	 * @param symbol The scope buffer's symbol ID.
	 * @returns The type ID, `TYPE_NONE` when nothing was recorded.
	 */
	getSymbolTypeId(symbol: number): number {
		return this.#buffer.symbolType(symbol);
	}

	/**
	 * The type a scope symbol declares — an interface's structure, a class's
	 * instance type, an alias's target, an enum's type.
	 * @param symbol The scope buffer's symbol ID.
	 * @returns The type ID, `TYPE_NONE` for a symbol that declares none.
	 */
	getDeclaredTypeId(symbol: number): number {
		return this.#buffer.declaredType(symbol);
	}

	/**
	 * The type a node's type resolves to: `getTypeId()`, then
	 * `resolveTypeId()`.
	 * @param node The node index or reference.
	 * @returns The resolved type ID, `TYPE_NONE` when the analysis recorded
	 *      nothing.
	 */
	getResolvedTypeId(node: TNode | NodeRef): number {
		return this.resolveTypeId(this.getTypeId(node));
	}

	/**
	 * A reference chased to the type its symbol declares, to a fixed depth.
	 *
	 * The buffer keeps a named type as a reference record and the
	 * declaration's structure as another, so `getTypeId()` on a value typed
	 * `Foo` answers with the reference — where a `ts.TypeChecker` has no
	 * such layer and hands back the interface. This is the hop between the
	 * two: a reference to a local interface, class, or enum reaches that
	 * declaration's record, and one to an alias reaches the alias's target,
	 * through further aliases. A name declared elsewhere — imported,
	 * unresolved, or the standard library's — stays a reference, and any
	 * type that is no reference at all is returned as it is.
	 *
	 * Written type arguments are applied to a generic alias, whose
	 * reference carries what they make of it: with
	 * `type Maybe<T> = T | undefined`, `Maybe<string>` resolves to
	 * `string | undefined`. They are not applied to an interface or a
	 * class: `Box<string>` resolves to the record of `Box`, whose members
	 * still mention `T`.
	 * @param type The type ID.
	 * @returns The resolved type ID.
	 */
	resolveTypeId(type: number): number {
		for (let hop = 0; hop < LOOKUP_DEPTH; hop++) {
			if (
				type === TYPE_NONE ||
				(this.#buffer.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0
			) {
				return type;
			}

			/*
			 * What its arguments make of a generic alias, or its
			 * defaults where the alias is named alone.
			 */
			if (
				this.#buffer.typeField(type, TY_DATA0) !== 0 ||
				this.#buffer.typeField(type, TY_SHAPE) === TYS_REFERENCE
			) {
				const applied = this.#buffer.typeField(type, TY_DATA1);

				if (applied !== TYPE_NONE) {
					type = applied;
					continue;
				}
			}

			const declared = this.#declaredBy(
				this.#buffer.typeField(type, TY_SYMBOL),
			);

			if (declared === TYPE_NONE || declared === type) {
				return type;
			}

			type = declared;
		}

		return type;
	}

	/**
	 * The type a symbol's name declares in this buffer. A name a scope of
	 * the file declares is followed by its scope symbol. A class or an
	 * interface another file declares has none unless the file imports
	 * it by that name — a global, or a type the other file does not
	 * export — and is followed to the record the walk copied for it,
	 * which carries the symbol.
	 * @param symbol The symbol's ID plus one, `0` for none.
	 * @returns The declared type's ID, `TYPE_NONE` when the buffer holds
	 *      no declaration of the name.
	 */
	#declaredBy(symbol: number): number {
		if (symbol === 0) {
			return TYPE_NONE;
		}

		const buffer = this.#buffer;
		const target = buffer.symbolField(symbol - 1, SY_TARGET);

		if (target !== 0) {
			return buffer.declaredType(target - 1);
		}

		const origin = buffer.symbolField(symbol - 1, SY_ORIGIN);

		if (
			origin !== TYO_GLOBAL &&
			origin !== TYO_FILE &&
			origin !== TYO_PACKAGE
		) {
			return TYPE_NONE;
		}

		let copies = this.#copies;

		if (copies === null) {
			copies = new Map();

			for (let type = 0; type < buffer.typeCount; type++) {
				const shape = buffer.typeField(type, TY_SHAPE);
				const named = buffer.typeField(type, TY_SYMBOL);

				if (
					named !== 0 &&
					(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
					(shape & TYS_REFERENCE) === 0 &&
					buffer.symbolField(named - 1, SY_TARGET) === 0 &&
					!copies.has(named)
				) {
					copies.set(named, type);
				}
			}

			this.#copies = copies;
		}

		return copies.get(symbol) ?? TYPE_NONE;
	}

	/**
	 * The type a node's value is known to be assignable to:
	 * `getTypeId()`, then `constrainedTypeIdById()`.
	 * @param node The node index or reference.
	 * @returns The constrained type ID, `TYPE_NONE` when the analysis
	 *      recorded nothing.
	 */
	getConstrainedTypeId(node: TNode | NodeRef): number {
		return this.constrainedTypeIdById(this.getTypeId(node));
	}

	/**
	 * A type parameter followed to its constraint, to a fixed depth.
	 *
	 * A value typed `T` records the type parameter, not what a value of
	 * it is. Where the parameter is declared
	 * `T extends string`, this is the `string` — the type every argument
	 * for `T` has to fit — and a constraint that is a type parameter
	 * itself is followed in turn: with `U extends T`, `U` is constrained
	 * to `string` too. It is what a `ts.TypeChecker`'s
	 * `getBaseConstraintOfType()` answers, falling back to the type
	 * itself: a parameter with no constraint is returned as it is, and so
	 * is any type that is no type parameter.
	 *
	 * Only a type parameter on its own is followed. `T | null` and `T[]`
	 * are returned as they are, as the checker returns them.
	 * @param type The type ID.
	 * @returns The constrained type ID.
	 */
	constrainedTypeIdById(type: number): number {
		for (let hop = 0; hop < LOOKUP_DEPTH; hop++) {
			if (
				type === TYPE_NONE ||
				this.#buffer.typeField(type, TY_FLAGS) !== TYF_TYPE_PARAMETER
			) {
				return type;
			}

			const constraint = this.#buffer.typeField(type, TY_DATA0);

			if (constraint === TYPE_NONE) {
				return type;
			}

			type = constraint;
		}

		return type;
	}

	/**
	 * The type a question about a value's kind is asked of. A value typed
	 * by a type parameter is, whatever the parameter is given, something
	 * its constraint admits, so what holds for every value of the
	 * constraint holds for it: with `T extends string`, `typeof` of a
	 * `T` is `"string"`. The `this` type of a class is such a parameter,
	 * constrained to the class's instance type, which is what keeps
	 * `this` answering as the object it is.
	 * @param type The type ID.
	 * @returns The constraint of a type parameter that has one, followed
	 *      to its end; the type itself otherwise.
	 */
	#apparent(type: number): number {
		return type !== TYPE_NONE &&
			this.#buffer.typeField(type, TY_FLAGS) === TYF_TYPE_PARAMETER
			? this.constrainedTypeIdById(type)
			: type;
	}

	/**
	 * A type resolved for a question about its values: `resolveTypeId()`,
	 * and for a type parameter, its constraint resolved the same way.
	 * @param type The type ID.
	 * @returns The resolved type ID.
	 */
	#resolved(type: number): number {
		const resolved = this.resolveTypeId(type);
		const apparent = this.#apparent(resolved);

		return apparent === resolved ? resolved : this.resolveTypeId(apparent);
	}

	//-------------------------------------------------------------------------
	// Flags
	//-------------------------------------------------------------------------

	/**
	 * The `TYF_*` flags of a node's type.
	 * @param node The node index or reference.
	 * @returns The flags, `0` when nothing was recorded.
	 */
	getTypeFlags(node: TNode | NodeRef): number {
		return this.typeFlagsById(this.getTypeId(node));
	}

	/**
	 * The `TYF_*` flags of a type.
	 *
	 * A union's flags are `TYF_UNION` together with every constituent's, and
	 * an intersection's likewise — unlike `ts.TypeFlags`, where a union is
	 * `Union` alone. A single-flag test on a type that may be a union
	 * therefore answers "some constituent", so test `TYF_UNION` first.
	 * @param type The type ID.
	 * @returns The flags, `0` for `TYPE_NONE`.
	 */
	typeFlagsById(type: number): number {
		return type === TYPE_NONE ? 0 : this.#buffer.typeField(type, TY_FLAGS);
	}

	/**
	 * The `TYF_*` flags of the type a node's type resolves to: a reference
	 * to a local alias, interface, class, or enum answers with the flags of
	 * what it names, where `getTypeFlags()` answers with the reference's
	 * own.
	 * @param node The node index or reference.
	 * @returns The flags, `0` when nothing was recorded or the type is a
	 *      reference that resolves to nothing known.
	 */
	getResolvedTypeFlags(node: TNode | NodeRef): number {
		return this.resolvedTypeFlagsById(this.getTypeId(node));
	}

	/**
	 * The `TYF_*` flags of the type a type resolves to.
	 *
	 * A reference record is flagged `TYF_OBJECT` whatever it names, because
	 * the record is written before its target is known — so the flags of an
	 * enum-typed binding read through `typeFlagsById()` say "object" for a
	 * value that is a number. This follows the reference first. One it
	 * cannot follow — an imported name, an unresolved one, a library type
	 * such as `Partial<T>` — answers `0`: its record's `TYF_OBJECT` says
	 * only that it is a reference, and claims nothing about the value. An
	 * array reference is the exception, since an array is an object whatever
	 * its element.
	 * @param type The type ID.
	 * @returns The flags, `0` for `TYPE_NONE` or an unresolvable reference.
	 */
	resolvedTypeFlagsById(type: number): number {
		if (type === TYPE_NONE) {
			return 0;
		}

		const resolved = this.resolveTypeId(type);
		const shape = this.#buffer.typeField(resolved, TY_SHAPE);

		if ((shape & TYS_REFERENCE) !== 0 && (shape & TYS_ARRAY) === 0) {
			return 0;
		}

		return this.#buffer.typeField(resolved, TY_FLAGS);
	}

	/**
	 * The constituents of a union or intersection type, as a
	 * `ts.TypeChecker` would list a union's.
	 *
	 * The buffer records `boolean` as one type; the checker has no such
	 * type, only the union `false | true`. So `boolean` is expanded to those
	 * two here — on its own, and as a constituent of a union, where
	 * `boolean | string` answers with three IDs. An enum is the same story:
	 * the checker's `E` is the union of its members, so an enum type — or a
	 * reference to one — is expanded to its members' types, whether a
	 * member's value is stated or computed. An intersection's constituents
	 * are returned as recorded.
	 * @param type The type ID.
	 * @returns The constituent type IDs, or the type itself alone.
	 */
	constituentTypeIds(type: number): number[] {
		if (type === TYPE_NONE) {
			return [];
		}

		const flags = this.#buffer.typeField(type, TY_FLAGS);

		if ((flags & (TYF_UNION | TYF_INTERSECTION)) === 0) {
			return this.#expansion(type) ?? [type];
		}

		const recorded = this.#recordedParts(type);

		if ((flags & TYF_UNION) === 0) {
			return recorded;
		}

		const parts: number[] = [];

		for (let i = 0; i < recorded.length; i++) {
			const expanded = this.#expansion(recorded[i]);

			if (expanded === null) {
				if (parts.indexOf(recorded[i]) === -1) {
					parts.push(recorded[i]);
				}

				continue;
			}

			for (let j = 0; j < expanded.length; j++) {
				if (parts.indexOf(expanded[j]) === -1) {
					parts.push(expanded[j]);
				}
			}
		}

		return parts;
	}

	/**
	 * The constituents of a union or intersection exactly as the buffer
	 * holds them, which is what classification and rendering read: a
	 * `boolean` is one question to answer and one word to print.
	 * @param type The type ID.
	 * @returns The constituent type IDs, or the type itself alone.
	 */
	#recordedParts(type: number): number[] {
		const flags = this.#buffer.typeField(type, TY_FLAGS);

		if ((flags & (TYF_UNION | TYF_INTERSECTION)) === 0) {
			return [type];
		}

		return this.#buffer.listItems(this.#buffer.typeField(type, TY_DATA0));
	}

	/**
	 * The union the checker has in place of a type this buffer records
	 * whole.
	 * @param type The type ID.
	 * @returns The union's constituents, or `null` for a type that is not
	 *      one of those.
	 */
	#expansion(type: number): number[] | null {
		// The checker's order: `false` is created before `true`.
		if (type === TYPE_BOOLEAN) {
			return [TYPE_FALSE, TYPE_TRUE];
		}

		const resolved = this.resolveTypeId(type);

		return (this.#buffer.typeField(resolved, TY_FLAGS) & TYF_ENUM) !== 0
			? this.#enumMembers(resolved)
			: null;
	}

	/**
	 * The member types of an enum, which to the checker is the union of
	 * them — every enum, since a member whose value is computed is a type of
	 * its own there too.
	 * @param type The enum type's ID.
	 * @returns The members' type IDs in declaration order — every
	 *      declaration's, for an enum declared more than once — or `null`
	 *      for an enum with no members.
	 */
	#enumMembers(type: number): number[] | null {
		const buffer = this.#buffer;
		const count = buffer.typeField(type, TY_MEMBER_COUNT);

		if (count === 0) {
			return null;
		}

		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const members: number[] = [];

		for (let i = 0; i < count; i++) {
			const member = buffer.memberField(first + i, TM_TYPE);

			// Two members that state one value are one type.
			if (members.indexOf(member) === -1) {
				members.push(member);
			}
		}

		return members;
	}

	//-------------------------------------------------------------------------
	// Classification
	//-------------------------------------------------------------------------

	/**
	 * Whether an identifier names something every declaration of which is
	 * marked `@deprecated`: a variable, function, class, or type where it
	 * is referred to, or a member where it is read as `object.name`. The
	 * node asked about is the identifier itself — in `object.old()`, the
	 * `old`.
	 *
	 * The name a call or a `new` is made through is deprecated too where
	 * the one signature it goes through is marked, as
	 * `getResolvedSignature()` answers it: a call of a function only some
	 * overloads of which are deprecated, through one that is.
	 * @param node The identifier's node index or reference.
	 * @returns `true` when the walk found the name deprecated. Any other
	 *      node, and a name the walk could not follow to its declaration,
	 *      answers `false`.
	 */
	isDeprecated(node: TNode | NodeRef): boolean {
		const buffer = this.#buffer;

		if (typeof node === "number") {
			return buffer.isDeprecated(typeNodeHandle(this.#reader, node));
		}

		// Few enough to look through: an identifier may have no type recorded.
		for (let i = 0; i < buffer.deprecatedCount; i++) {
			const at = typeNodeAtHandle(this.#reader, buffer.deprecatedAt(i));

			if (
				this.#reader.start(at) === node.start &&
				NODE_KIND_NAMES[this.#reader.kind(at)] === node.type &&
				(node.end === undefined || this.#reader.end(at) === node.end)
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether a node's value is definitely `null` or `undefined`.
	 * @param node The node index or reference.
	 * @returns `true` when every constituent of the type is nullish.
	 */
	isNullish(node: TNode | NodeRef): boolean {
		return this.isNullishById(this.getTypeId(node));
	}

	/**
	 * Whether a type is definitely nullish.
	 * @param type The type ID.
	 * @returns `true` when every constituent is nullish.
	 */
	isNullishById(type: number): boolean {
		if (type === TYPE_NONE) {
			return false;
		}

		const value =
			this.typeFlagsById(this.#resolved(type)) &
			~(TYF_UNION | TYF_INTERSECTION);

		return value !== 0 && (value & ~TYF_NULLISH) === 0;
	}

	/**
	 * Whether a node's value can be `null` or `undefined` — because the type
	 * admits it, or because the type is `any` or `unknown` and cannot rule
	 * it out.
	 * @param node The node index or reference.
	 * @returns `true` when nullishness cannot be excluded. A node with no
	 *      recorded type answers `false`: no claim either way.
	 */
	mayBeNullish(node: TNode | NodeRef): boolean {
		return this.mayBeNullishById(this.getTypeId(node));
	}

	/**
	 * Whether a type admits a nullish value.
	 * @param type The type ID.
	 * @returns `true` when nullishness cannot be excluded.
	 */
	mayBeNullishById(type: number): boolean {
		if (type === TYPE_NONE) {
			return false;
		}

		const flags = this.typeFlagsById(this.resolveTypeId(type));

		return (flags & (TYF_NULLISH | TYF_ANY | TYF_UNKNOWN)) !== 0;
	}

	/**
	 * Whether a node's value is definitely neither `null` nor `undefined`.
	 *
	 * This is the claim `mayBeNullish()` answering `false` is not: that
	 * one says only that no nullish constituent was recorded, which is as
	 * true of a type the analysis could not read — `ReturnType<typeof f>`
	 * — as of a `string`.
	 * @param node The node index or reference.
	 * @returns `true` when every constituent of the type is known and none
	 *      is nullish. A node with no recorded type answers `false`.
	 */
	isNonNullish(node: TNode | NodeRef): boolean {
		return this.isNonNullishById(this.getTypeId(node));
	}

	/**
	 * Whether a type is definitely not nullish.
	 * @param type The type ID.
	 * @returns `true` when every constituent is known and none is nullish.
	 */
	isNonNullishById(type: number): boolean {
		return this.#nonNullish(type, TYPE_OF_DEPTH);
	}

	/**
	 * The recursive core of `isNonNullishById()`.
	 *
	 * A type is not nullish where it is read to its end and holds no
	 * `null`, `undefined`, or `void`. `any`, `unknown`, a type
	 * parameter with no constraint, and every name or construct the
	 * analysis left unread — an alias of another file, a conditional type,
	 * an indexed access — may be nullish, so each claims nothing, and so
	 * does `never`, which has no value to be either.
	 * @param type The type ID.
	 * @param depth How many unions and intersections remain to enter.
	 * @returns `true` when the type is known not to be nullish.
	 */
	#nonNullish(type: number, depth: number): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		type = this.#resolved(type);

		const flags = this.#buffer.typeField(type, TY_FLAGS);

		if ((flags & TYF_UNION) !== 0) {
			const parts = this.#recordedParts(type);

			for (let i = 0; i < parts.length; i++) {
				if (!this.#nonNullish(parts[i], depth - 1)) {
					return false;
				}
			}

			return parts.length > 0;
		}

		/*
		 * Every constituent of an intersection describes the one value, so
		 * one that is not nullish settles it, as long as none is nullish:
		 * `null & Brand` is `never` to the checker.
		 */
		if ((flags & TYF_INTERSECTION) !== 0) {
			if (
				(flags & (TYF_NULLISH | TYF_ANY | TYF_UNKNOWN | TYF_NEVER)) !==
				0
			) {
				return false;
			}

			const parts = this.#recordedParts(type);

			for (let i = 0; i < parts.length; i++) {
				if (this.#nonNullish(parts[i], depth - 1)) {
					return true;
				}
			}

			return false;
		}

		if (
			(flags &
				(TYF_NULLISH |
					TYF_ANY |
					TYF_UNKNOWN |
					TYF_NEVER |
					TYF_TYPE_PARAMETER)) !==
			0
		) {
			return false;
		}

		/*
		 * What `import * as ns` binds is a module's object, though the
		 * name another file's record goes by has no flags.
		 */
		if ((flags & TYF_OBJECT) === 0) {
			return flags !== 0 || this.#moduleNamespace(type);
		}

		const shape = this.#buffer.typeField(type, TY_SHAPE);

		if (
			shape === 0 ||
			(shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0
		) {
			return false;
		}

		/*
		 * A name the walk left as a name is an object where it is an
		 * array, and where it is a class or an interface of the standard
		 * library's: an alias of the library's — `ReturnType`,
		 * `NonNullable` — is whatever it evaluates to.
		 */
		if ((shape & TYS_REFERENCE) !== 0) {
			return (
				(shape & (TYS_ARRAY | TYS_TUPLE)) !== 0 ||
				this.#libCallability(type, LOOKUP_DEPTH) !== "unknown"
			);
		}

		return true;
	}

	/**
	 * Whether `typeof` on a node's value definitely produces a name.
	 * @param node The node index or reference.
	 * @param name The `typeof` answer to test.
	 * @returns `true` when every constituent produces that answer.
	 */
	isTypeOf(node: TNode | NodeRef, name: TypeOfName): boolean {
		return this.isTypeOfById(this.getTypeId(node), name);
	}

	/**
	 * Whether `typeof` on a value of a type definitely produces a name.
	 * @param type The type ID.
	 * @param name The `typeof` answer to test.
	 * @returns `true` when every constituent produces that answer.
	 */
	isTypeOfById(type: number, name: TypeOfName): boolean {
		return this.#typeOf(type, name, TYPE_OF_DEPTH);
	}

	/**
	 * The recursive core of `isTypeOfById()`.
	 *
	 * A union or an intersection is answered through its constituents, and
	 * an alias may name itself among them — `type R = R & {}` is an error
	 * to the checker, and still a program this is handed — so the descent
	 * is bounded, and running out claims nothing.
	 * @param type The type ID.
	 * @param name The `typeof` answer to test.
	 * @param depth How many unions and intersections remain to enter.
	 * @returns `true` when every constituent produces that answer.
	 */
	#typeOf(type: number, name: TypeOfName, depth: number): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		type = this.#resolved(type);

		const flags = this.#buffer.typeField(type, TY_FLAGS);

		if ((flags & TYF_UNION) !== 0) {
			const parts = this.#recordedParts(type);

			for (let i = 0; i < parts.length; i++) {
				if (!this.#typeOf(parts[i], name, depth - 1)) {
					return false;
				}
			}

			return parts.length > 0;
		}

		if ((flags & TYF_INTERSECTION) !== 0) {
			return this.#intersectionTypeOf(type, depth - 1) === name;
		}

		switch (name) {
			case "string":
				if ((flags & TYF_ENUM) !== 0) {
					return this.#enumBase(type) === "string";
				}

				return (flags & TYF_STRING_LIKE) !== 0;
			case "number":
				if ((flags & TYF_ENUM) !== 0) {
					return this.#enumBase(type) === "number";
				}

				return (flags & TYF_NUMBER_LIKE) !== 0;
			case "bigint":
				return (flags & TYF_BIGINT_LIKE) !== 0;
			case "boolean":
				return (flags & TYF_BOOLEAN_LIKE) !== 0;
			case "symbol":
				return (flags & TYF_SYMBOL_LIKE) !== 0;
			case "undefined":
				return (flags & (TYF_UNDEFINED | TYF_VOID)) !== 0;
			case "object": {
				if ((flags & TYF_NULL) !== 0) {
					return true;
				}

				/*
				 * An enum type is not an object: a value of it is a member.
				 * What `import * as ns` binds is one, a module's, though
				 * the name another file's record goes by has no flags.
				 */
				if ((flags & TYF_OBJECT) === 0) {
					return (
						(flags & TYF_NON_PRIMITIVE) !== 0 ||
						this.#moduleNamespace(type)
					);
				}

				const shape = this.#buffer.typeField(type, TY_SHAPE);

				if (
					shape === 0 ||
					(shape &
						(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_CALLABLE)) !==
						0
				) {
					return false;
				}

				/*
				 * A name the walk left as a name is an object where it is
				 * an array, and where it is a class or an interface of the
				 * standard library's that nothing can call.
				 */
				if ((shape & TYS_REFERENCE) !== 0) {
					return (
						(shape & (TYS_ARRAY | TYS_TUPLE)) !== 0 ||
						this.#libCallability(type, LOOKUP_DEPTH) === "plain"
					);
				}

				return (
					(shape & TYS_INTERFACE) === 0 ||
					this.#heritageCallability(type, LOOKUP_DEPTH) === "plain"
				);
			}
			case "function": {
				const shape = this.#buffer.typeField(type, TY_SHAPE);

				if (
					(shape &
						(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_CALLABLE)) !==
					0
				) {
					return true;
				}

				if ((shape & TYS_REFERENCE) !== 0) {
					return (
						(shape & (TYS_ARRAY | TYS_TUPLE)) === 0 &&
						this.#libCallability(type, LOOKUP_DEPTH) === "callable"
					);
				}

				return (
					(shape & TYS_INTERFACE) !== 0 &&
					this.#heritageCallability(type, LOOKUP_DEPTH) === "callable"
				);
			}
			default:
				return false;
		}
	}

	/**
	 * Whether an interface describes callable values, judged through its
	 * `extends` bases: an interface inheriting a call signature describes
	 * functions, and one with a base whose structure is out of reach —
	 * foreign, unresolved, deferred — might, so it earns no `typeof` claim
	 * in either direction.
	 * @param type The interface or class type's ID.
	 * @param depth How many hops remain.
	 * @returns `"callable"`, `"plain"`, or `"unknown"`.
	 */
	#heritageCallability(
		type: number,
		depth: number,
	): "callable" | "plain" | "unknown" {
		if ((this.#buffer.typeField(type, TY_SHAPE) & TYS_CALLABLE) !== 0) {
			return "callable";
		}

		/*
		 * A copy of another file's record leaves out a base named with
		 * type arguments and is marked inexact for it, so what its bases
		 * make of it is not known: vitest's `Assertion<T>` extends an
		 * intersection with a function, which the copy does not list.
		 */
		if (
			depth === 0 ||
			((this.#buffer.typeField(type, TY_SHAPE) & TYS_INEXACT) !== 0 &&
				this.#buffer.typeField(type, TY_NODE) === 0)
		) {
			return "unknown";
		}

		const pool = this.#buffer.typeField(type, TY_DATA0);
		const count = this.#buffer.listCount(pool);

		for (let i = 0; i < count; i++) {
			const base = this.resolveTypeId(this.#buffer.listItem(pool, i));
			const shape = this.#buffer.typeField(base, TY_SHAPE);

			if (
				(shape & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_CALLABLE)) !==
				0
			) {
				return "callable";
			}

			if ((shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0) {
				return "unknown";
			}

			// A base left as a name: an array, or one the library declares.
			if ((shape & TYS_REFERENCE) !== 0) {
				const inherited =
					(shape & (TYS_ARRAY | TYS_TUPLE)) !== 0
						? "plain"
						: this.#libCallability(base, depth - 1);

				if (inherited !== "plain") {
					return inherited;
				}

				continue;
			}

			if ((shape & (TYS_INTERFACE | TYS_CLASS)) !== 0) {
				const inherited = this.#heritageCallability(base, depth - 1);

				if (inherited !== "plain") {
					return inherited;
				}

				continue;
			}

			/*
			 * Any other base — an intersection an alias names, an object
			 * type — is asked as a type of its own: `Plain & Fn` makes
			 * what extends it a function, and one that answers neither
			 * way leaves the interface without an answer.
			 */
			if (this.#typeOf(base, "function", depth - 1)) {
				return "callable";
			}

			if (!this.#typeOf(base, "object", depth - 1)) {
				return "unknown";
			}
		}

		return "plain";
	}

	/**
	 * Whether a class or an interface of the standard library describes
	 * callable values: one with a call or a construct signature of its
	 * own, or that extends one that has. The library's record is the
	 * whole type only where no file adds to it, so a name this file or a
	 * file of globals declares more of earns no claim, and neither does a
	 * name of `UNCOMMITTED_LIB_NAMES`.
	 * @param type The ID of a reference to the class or interface.
	 * @param depth How many bases remain to follow.
	 * @returns `"callable"`, `"plain"`, or `"unknown"`.
	 */
	#libCallability(
		type: number,
		depth: number,
	): "callable" | "plain" | "unknown" {
		const record = this.#libRecord(type);

		if (record === TYPE_NONE || depth === 0) {
			return "unknown";
		}

		const buffer = this.#buffer;
		const name = buffer.string(
			buffer.symbolField(buffer.typeField(type, TY_SYMBOL) - 1, SY_NAME),
		);

		if (
			UNCOMMITTED_LIB_NAMES.has(name) ||
			this.#addedTo(name).length !== 0
		) {
			return "unknown";
		}

		const mounted = this.#libMounted(record);

		if (
			(buffer.typeField(mounted, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_CALLABLE)) !==
				0 ||
			buffer.callSignature(mounted) !== TYPE_NONE ||
			buffer.constructSignature(mounted) !== TYPE_NONE
		) {
			return "callable";
		}

		const bases = this.#libBases(type);

		if (bases === null) {
			return "unknown";
		}

		for (let i = 0; i < bases.length; i++) {
			if ((buffer.typeField(bases[i], TY_SHAPE) & TYS_ARRAY) !== 0) {
				continue;
			}

			const inherited = this.#libCallability(bases[i], depth - 1);

			if (inherited !== "plain") {
				return inherited;
			}
		}

		return "plain";
	}

	/**
	 * The one `typeof` answer an intersection commits to. All constituents
	 * describe one value, so a primitive constituent decides — `string &
	 * Brand` is a string at runtime — then a callable one, then a plain
	 * object one.
	 * @param type The intersection type's ID.
	 * @param depth How many unions and intersections remain to enter.
	 * @returns The answer, or `null` when no constituent commits to one.
	 */
	#intersectionTypeOf(type: number, depth: number): TypeOfName | null {
		const parts = this.#recordedParts(type);
		const primitives: TypeOfName[] = [
			"string",
			"number",
			"bigint",
			"boolean",
			"symbol",
			"undefined",
		];

		for (const name of primitives) {
			for (let i = 0; i < parts.length; i++) {
				if (this.#typeOf(parts[i], name, depth)) {
					return name;
				}
			}
		}

		/*
		 * No primitive constituent pins the answer, so it is a choice
		 * between `"object"` and `"function"` — and a constituent that
		 * commits to neither, an unresolved reference say, could carry
		 * the call signature that flips the answer. Every constituent
		 * has to commit before the intersection can.
		 */
		let sawFunction = false;
		let sawObject = false;

		for (let i = 0; i < parts.length; i++) {
			if (this.#typeOf(parts[i], "function", depth)) {
				sawFunction = true;
			} else if (this.#typeOf(parts[i], "object", depth)) {
				sawObject = true;
			} else {
				return null;
			}
		}

		if (sawFunction) {
			return "function";
		}

		return sawObject ? "object" : null;
	}

	/**
	 * Whether every member of an enum shares one runtime base.
	 * @param type The enum type's ID.
	 * @returns `"string"`, `"number"`, or `null` for a mixed enum.
	 */
	#enumBase(type: number): string | null {
		const first = this.#buffer.typeField(type, TY_MEMBER_FIRST);
		const count = this.#buffer.typeField(type, TY_MEMBER_COUNT);
		let strings = 0;
		let numbers = 0;

		for (let i = 0; i < count; i++) {
			const memberType = this.#buffer.memberField(first + i, TM_TYPE);
			const flags = this.typeFlagsById(memberType);

			if ((flags & TYF_STRING_LITERAL) !== 0) {
				strings++;
			} else if ((flags & TYF_NUMBER_LITERAL) !== 0) {
				numbers++;
			}
		}

		if (count > 0 && strings === count) {
			return "string";
		}

		if (count > 0 && numbers === count) {
			return "number";
		}

		return null;
	}

	/**
	 * Whether a node's value is definitely a thenable — a `Promise` or
	 * `PromiseLike` from the standard library, or a type carrying a `then`
	 * member.
	 * @param node The node index or reference.
	 * @returns `true` when every constituent is awaitable.
	 */
	isAwaitable(node: TNode | NodeRef): boolean {
		return this.isAwaitableById(this.getTypeId(node));
	}

	/**
	 * Whether a type is definitely a thenable.
	 * @param type The type ID.
	 * @returns `true` when every constituent is awaitable.
	 */
	isAwaitableById(type: number): boolean {
		return this.#awaitable(type, LOOKUP_DEPTH);
	}

	/**
	 * The recursive core of `isAwaitableById()`.
	 * @param type The type ID.
	 * @param depth How many hops remain.
	 * @returns `true` for a definite thenable.
	 */
	#awaitable(type: number, depth: number): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		type = this.#apparent(type);

		const flags = this.#buffer.typeField(type, TY_FLAGS);

		if ((flags & TYF_UNION) !== 0) {
			const parts = this.#recordedParts(type);

			for (let i = 0; i < parts.length; i++) {
				if (!this.#awaitable(parts[i], depth - 1)) {
					return false;
				}
			}

			return parts.length > 0;
		}

		if (this.#isLibReference(type, "Promise", "PromiseLike")) {
			return true;
		}

		return this.#findMember(this.resolveTypeId(type), "then", depth) !== -1;
	}

	/**
	 * The type `await` makes of a node's value.
	 * @param node The node index or reference.
	 * @returns The awaited type's ID, `TYPE_NONE` when it is not known.
	 */
	getAwaitedTypeId(node: TNode | NodeRef): number {
		return this.awaitedTypeIdById(this.getTypeId(node));
	}

	/**
	 * The type `await` makes of a value of a type, as a
	 * `ts.TypeChecker`'s `getAwaitedType()` answers: the `string` of a
	 * `Promise<string>` or a `PromiseLike<string>`, through as many
	 * promises as are nested and through an alias, and the type itself
	 * when a value of it is not a thenable.
	 *
	 * A union is awaited one constituent at a time:
	 * `string | Promise<string>` is `string`, and
	 * `Promise<string> | Promise<number>` is `string | number` — a
	 * union made here where the buffer holds none, reduced as the
	 * checker reduces one it maps. `TYPE_NONE` where the checker may
	 * reduce it further: an enum beside its own members.
	 *
	 * An object with a `then` of its own is awaited through it: what
	 * the callback `then` takes is handed, `string` for
	 * `{ then(done: (value: string) => void): void }`. A class or an
	 * interface that extends `Promise` is awaited as its base is, with
	 * the type arguments written for it applied, and a type parameter
	 * whose constraint admits no thenable, `T extends string`, awaits to
	 * itself.
	 *
	 * `TYPE_NONE` is "no idea": any other type parameter, for which the
	 * checker answers `Awaited<T>`, a name declared in another file
	 * whose buffer was not given, a `then` that is overloaded or takes
	 * no one callback, and a type whose structure is not all known, any
	 * of which may be a thenable.
	 * @param type The type ID.
	 * @returns The awaited type's ID, `TYPE_NONE` when it is not known.
	 */
	awaitedTypeIdById(type: number): number {
		return this.#awaited(type, LOOKUP_DEPTH);
	}

	/**
	 * The recursive core of `awaitedTypeIdById()`.
	 * @param type The type ID.
	 * @param depth How many promises and unions remain to enter.
	 * @returns The awaited type's ID, `TYPE_NONE` when it is not known.
	 */
	#awaited(type: number, depth: number): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		const buffer = this.#buffer;
		const resolved = this.resolveTypeId(type);
		const flags = buffer.typeField(resolved, TY_FLAGS);

		if ((flags & TYF_INTERSECTION) !== 0) {
			return TYPE_NONE;
		}

		/*
		 * A type parameter awaits to itself where its constraint admits no
		 * thenable, `T extends string`. Any other may be given a promise,
		 * and the checker answers `Awaited<T>`, which no record holds.
		 */
		if ((flags & TYF_TYPE_PARAMETER) !== 0) {
			const constraint = this.constrainedTypeIdById(resolved);

			return constraint !== resolved &&
				this.#admitsNoThenable(constraint, depth - 1)
				? type
				: TYPE_NONE;
		}

		if ((flags & TYF_UNION) !== 0) {
			const parts = this.#recordedParts(resolved);
			const results: number[] = [];
			let changed = false;

			for (let i = 0; i < parts.length; i++) {
				const awaited = this.#awaited(parts[i], depth - 1);

				if (awaited === TYPE_NONE) {
					return TYPE_NONE;
				}

				changed ||= awaited !== parts[i];
				results.push(awaited);
			}

			return changed ? this.#unionOf(results, false) : type;
		}

		const shape = buffer.typeField(resolved, TY_SHAPE);

		/*
		 * A primitive, a literal, an enum: no value of it has a `then`.
		 * A record with no flags, or one the walk read past, says nothing
		 * of its values.
		 */
		if ((flags & TYF_OBJECT) === 0) {
			return flags !== 0 &&
				(shape &
					(TYS_REFERENCE |
						TYS_DEFERRED |
						TYS_UNRESOLVED |
						TYS_FOREIGN)) ===
					0
				? type
				: TYPE_NONE;
		}

		if (this.#isLibReference(resolved, "Promise", "PromiseLike")) {
			const args = buffer.typeField(resolved, TY_DATA0);

			return buffer.listCount(args) === 1
				? this.#awaited(buffer.listItem(args, 0), depth - 1)
				: TYPE_NONE;
		}

		if ((shape & (TYS_ARRAY | TYS_TUPLE)) !== 0) {
			return type;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			// One of the standard library's collections has no `then`.
			const symbol = buffer.typeField(resolved, TY_SYMBOL);

			return symbol !== 0 &&
				buffer.symbolField(symbol - 1, SY_ORIGIN) === TYO_LIB &&
				LIB_TYPE_PARAMETERS.has(
					buffer.string(buffer.symbolField(symbol - 1, SY_NAME)),
				)
				? type
				: TYPE_NONE;
		}

		// A function written out is called, and has no members to await.
		if (this.#isSignature(resolved)) {
			return type;
		}

		// A class that extends `Promise` is awaited as its base is.
		const promised = this.#promisedThroughBase(type, depth - 1);

		if (promised !== TYPE_NONE) {
			return this.#awaited(promised, depth - 1);
		}

		const structure = this.#structure(resolved);

		// A `then` no record holds is one nothing here can read.
		if (structure === null || structure.names.indexOf("then") !== -1) {
			return TYPE_NONE;
		}

		const records = structure.records;

		for (let i = 0; i < records.length; i++) {
			const then = this.#findMember(records[i], "then", 1);

			if (then !== -1) {
				// Its own `then`: what the callback it takes is handed.
				return this.#awaited(
					this.#fulfilledWith(type, then),
					depth - 1,
				);
			}
		}

		return type;
	}

	/**
	 * Whether no value of a type parameter's constraint can be a
	 * thenable: a primitive, a literal, an enum, or a union of those.
	 * An object type is left out, the empty `{}` among them, which the
	 * checker treats as admitting anything.
	 * @param type The constraint's type ID.
	 * @param depth How many unions remain to enter.
	 * @returns `true` when awaiting a value of it changes nothing.
	 */
	#admitsNoThenable(type: number, depth: number): boolean {
		if (type === TYPE_NONE || depth <= 0) {
			return false;
		}

		const buffer = this.#buffer;
		const resolved = this.resolveTypeId(type);
		const flags = buffer.typeField(resolved, TY_FLAGS);

		if ((flags & TYF_UNION) !== 0) {
			const parts = this.#recordedParts(resolved);

			for (let i = 0; i < parts.length; i++) {
				if (!this.#admitsNoThenable(parts[i], depth - 1)) {
					return false;
				}
			}

			return parts.length > 0;
		}

		return (
			flags !== 0 &&
			(flags &
				(TYF_OBJECT |
					TYF_ANY |
					TYF_UNKNOWN |
					TYF_TYPE_PARAMETER |
					TYF_INTERSECTION)) ===
				0 &&
			(buffer.typeField(resolved, TY_SHAPE) &
				(TYS_REFERENCE |
					TYS_DEFERRED |
					TYS_UNRESOLVED |
					TYS_FOREIGN)) ===
				0
		);
	}

	/**
	 * A reference followed to the class or interface it names, keeping
	 * the type arguments written on the reference that names it.
	 * @param type The type ID.
	 * @returns The declaration's type ID, and the pool handle of the
	 *      arguments, `0` for none.
	 */
	#declarationOf(type: number): [declaration: number, args: number] {
		const buffer = this.#buffer;
		let args = 0;

		for (let hop = 0; hop < LOOKUP_DEPTH; hop++) {
			const next = this.#hop(type);

			if (next === type) {
				break;
			}

			args =
				buffer.typeField(type, TY_DATA1) === TYPE_NONE
					? buffer.typeField(type, TY_DATA0)
					: 0;
			type = next;
		}

		return [type, args];
	}

	/**
	 * What a class or an interface that extends `Promise` or
	 * `PromiseLike` is a promise of: the base's type argument, with the
	 * arguments a reference wrote standing for the declaration's own
	 * type parameters. `Task<string>`, for
	 * `class Task<T> extends Promise<T>`, is a promise of `string`.
	 *
	 * Answered only where the base's argument is plainly known: a type
	 * parameter of the declaration, anything at all when the declaration
	 * has no type parameters, and otherwise a type that can hold none.
	 * @param type The type ID, as written.
	 * @param depth How many bases remain to follow.
	 * @returns The promised type's ID, not yet awaited; `TYPE_NONE` when
	 *      the type is no such class or the answer is not known.
	 */
	#promisedThroughBase(type: number, depth: number): number {
		if (type === TYPE_NONE || depth <= 0) {
			return TYPE_NONE;
		}

		const buffer = this.#buffer;
		const [declaration, args] = this.#declarationOf(type);
		const shape = buffer.typeField(declaration, TY_SHAPE);

		if (
			buffer.typeField(declaration, TY_FLAGS) !== TYF_OBJECT ||
			(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
			(shape & (TYS_REFERENCE | TYS_INEXACT)) !== 0 ||
			this.#isDeclaredApart(declaration)
		) {
			return TYPE_NONE;
		}

		const bases = buffer.typeField(declaration, TY_DATA0);

		// One base, and a `then` of its own would be the one awaited.
		if (
			buffer.listCount(bases) !== 1 ||
			this.#ownMember(declaration, "then") !== -1
		) {
			return TYPE_NONE;
		}

		const base = buffer.listItem(bases, 0);
		let promised: number;

		if (this.#isLibReference(base, "Promise", "PromiseLike")) {
			const baseArgs = buffer.typeField(base, TY_DATA0);

			if (buffer.listCount(baseArgs) !== 1) {
				return TYPE_NONE;
			}

			promised = buffer.listItem(baseArgs, 0);
		} else {
			promised = this.#promisedThroughBase(base, depth - 1);
		}

		if (promised === TYPE_NONE) {
			return TYPE_NONE;
		}

		const flags = buffer.typeField(promised, TY_FLAGS);

		if (flags === TYF_TYPE_PARAMETER) {
			return args === 0
				? promised
				: this.#argumentFor(declaration, args, promised);
		}

		// Anything deeper may mention a parameter the arguments stand for.
		return buffer.typeParameters(declaration) === 0 ||
			(flags !== 0 &&
				(flags & (TYF_OBJECT | TYF_UNION | TYF_INTERSECTION)) === 0)
			? promised
			: TYPE_NONE;
	}

	/**
	 * Whether every declaration of a type names type parameters the
	 * first declares, as many as it does. The checker gives the type the
	 * first declaration's parameters and reads the others' by name, so
	 * `interface M<U, T>` beside `class M<T, U>` has its `U` stand
	 * for the second argument, which is how `#argumentMap()` reads
	 * them. One with a parameter the first lacks is an error, and what
	 * that parameter stands for is not known.
	 * @param type The record of one of the type's declarations.
	 * @returns `true` when they do.
	 */
	#namesKnownParameters(type: number): boolean {
		const buffer = this.#buffer;
		const run = buffer.typeParameters(type);
		const size = buffer.listCount(run);
		const group = size === 0 ? 0 : buffer.listItem(run, 0);

		if (group === 0 || (size - 1) % group !== 0) {
			return false;
		}

		for (let at = 1 + group; at < size; at++) {
			if (
				this.typeNameById(buffer.listItem(run, at)) === null ||
				this.#namedSlot(run, at) === -1
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * What a member is that several declarations of one type each
	 * declare: a class and an interface of one name. Methods are
	 * overloads of one method, the signatures of each in the order the
	 * declarations are written, and a call tries a later declaration's
	 * first. A member the first declaration writes as a property is
	 * that property, as the checker reads it, which reports the others.
	 * A method any of them writes as optional may be absent, whatever
	 * the others write: the overloads, or `undefined`.
	 *
	 * Under a name with type parameters each signature is written out
	 * for the arguments given, which stand for the parameters of every
	 * declaration: `{ (a: string): 1; (): string }` for an `X<string>`.
	 * @param parts The records of the type's declarations.
	 * @param name The member's name.
	 * @param map What the type parameters of the declarations stand for,
	 *      `null` for a name with none.
	 * @returns The member's type ID, or `TYPE_NONE`: for a method before
	 *      a property, in another declaration or its own, an
	 *      accessor, a signature with a parameter typed as a literal,
	 *      which a call tries before the others, declarations whose
	 *      order is not the records', and a signature the arguments are
	 *      not written out for.
	 */
	#declaredTogether(
		parts: number[],
		name: string,
		map: Substitution | null,
	): number {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const found: { start: number; member: number; part: number }[] = [];

		if (this.#isInterleaved(parts)) {
			return TYPE_NONE;
		}

		for (let i = 0; i < parts.length; i++) {
			const member = this.#ownMember(parts[i], name);
			const handle = buffer.typeField(parts[i], TY_NODE);

			if (member === -1) {
				continue;
			}

			/*
			 * A record of another file's has no place in this one, but
			 * for the copy of a global the file's blocks add to: the
			 * scripts that declare it come before every block.
			 */
			if (handle === 0 && !this.#joinedCopies.has(parts[i])) {
				return TYPE_NONE;
			}

			found.push({
				start:
					handle === 0
						? -1
						: reader.start(typeNodeAtHandle(reader, handle)),
				member,
				part: parts[i],
			});
		}

		if (found.length < 2) {
			return TYPE_NONE;
		}

		found.sort((a, b) => a.start - b.start);

		const special = TMF_METHOD | TMF_OPTIONAL | TMF_GETTER | TMF_SETTER;
		let every = TMF_METHOD;
		let any = 0;

		for (let i = 0; i < found.length; i++) {
			const flags = buffer.memberField(found[i].member, TM_FLAGS);

			every &= flags;
			any |= flags & special;
		}

		// The first is the one read, where it is a property.
		if (
			(any & (TMF_GETTER | TMF_SETTER)) === 0 &&
			(buffer.memberField(found[0].member, TM_FLAGS) & TMF_METHOD) === 0
		) {
			return buffer.memberField(found[0].member, TM_TYPE);
		}

		if (every !== TMF_METHOD || (any & ~TMF_OPTIONAL) !== TMF_METHOD) {
			return TYPE_NONE;
		}

		// A property of the name after a method ends the signatures there.
		for (let i = 0; i < found.length; i++) {
			if (this.#isNamedAgain(found[i].part, found[i].member)) {
				return TYPE_NONE;
			}
		}

		const literal =
			TYF_STRING_LITERAL |
			TYF_NUMBER_LITERAL |
			TYF_BOOLEAN_LITERAL |
			TYF_BIGINT_LITERAL |
			TYF_NULL;
		const signatures: number[] = [];
		let ordered: number[] = [];

		for (let i = 0; i < found.length; i++) {
			const part = buffer.memberField(found[i].member, TM_TYPE);
			const shape =
				part === TYPE_NONE ? 0 : buffer.typeField(part, TY_SHAPE);
			let tried: number[];

			if (shape === TYS_FUNCTION) {
				tried = [part];
			} else if (shape === (TYS_FUNCTION | TYS_OVERLOADED)) {
				tried = buffer.listItems(buffer.typeField(part, TY_DATA0));
			} else {
				return TYPE_NONE;
			}

			let order =
				shape === TYS_FUNCTION
					? tried
					: buffer.listItems(buffer.callOrder(part));

			// Each signature, for what the type parameters stand for.
			if (map !== null) {
				const written = tried;

				tried = written.map(signature =>
					this.#substituted(
						signature,
						map.own,
						map.from,
						map.to,
						LOOKUP_DEPTH,
					),
				);

				if (tried.indexOf(UNSUBSTITUTED) !== -1) {
					return TYPE_NONE;
				}

				order = order.map(
					signature => tried[written.indexOf(signature)],
				);
			}

			for (let j = 0; j < tried.length; j++) {
				const parameters = buffer.listItems(
					buffer.typeField(tried[j], TY_DATA0),
				);

				for (let k = 0; k < parameters.length; k++) {
					const flags = buffer.typeField(parameters[k], TY_FLAGS);
					const inside =
						(flags & TYF_UNION) === 0
							? []
							: buffer.listItems(
									buffer.typeField(parameters[k], TY_DATA0),
								);

					if (
						(flags & literal) !== 0 ||
						inside.some(
							item =>
								(buffer.typeField(item, TY_FLAGS) & literal) !==
								0,
						)
					) {
						return TYPE_NONE;
					}
				}

				signatures.push(tried[j]);
			}

			ordered = (order.length === 0 ? tried : order).concat(ordered);
		}

		let returns = buffer.typeField(signatures[0], TY_DATA1);

		for (let i = 1; i < signatures.length; i++) {
			if (
				!this.#isSameType(
					buffer.typeField(signatures[i], TY_DATA1),
					returns,
					LOOKUP_DEPTH,
				)
			) {
				returns = TYPE_NONE;
				break;
			}
		}

		const overloads = buffer.overloaded(signatures, ordered, returns);

		return (any & TMF_OPTIONAL) === 0
			? overloads
			: buffer.union([overloads, TYPE_UNDEFINED]);
	}

	/**
	 * Finds a named member a record declares itself, heritage aside.
	 * @param type The record's type ID.
	 * @param name The member's name.
	 * @returns The member's ID, or `-1`.
	 */
	#isNamedAgain(type: number, member: number): boolean {
		const buffer = this.#buffer;
		const end =
			buffer.typeField(type, TY_MEMBER_FIRST) +
			buffer.typeField(type, TY_MEMBER_COUNT);
		const name = buffer.memberField(member, TM_NAME);

		for (let i = member + 1; i < end; i++) {
			if (
				buffer.memberField(i, TM_NAME) === name &&
				(buffer.memberField(i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
					0
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The member of a name among a record's own, the first where it
	 * lists more than one.
	 * @param type The record's type ID.
	 * @param name The member's name.
	 * @returns The member's ID, `-1` when the record lists none.
	 */
	#ownMember(type: number, name: string): number {
		const buffer = this.#buffer;
		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				(buffer.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
					0 &&
				buffer.string(buffer.memberField(first + i, TM_NAME)) === name
			) {
				return first + i;
			}
		}

		return -1;
	}

	/**
	 * What an object's own `then` fulfills with, as the checker reads
	 * it: the type of the first parameter of the callback `then` takes
	 * first. For `{ then(done: (value: string) => void): void }` that is
	 * `string`.
	 *
	 * Answered for a `then` that is one signature taking one callback
	 * type, `null` and `undefined` aside, whose first parameter is
	 * required. An overloaded `then`, one with a `this` parameter, and a
	 * callback that is a union of functions are left alone.
	 * @param type The object's type ID, as written.
	 * @param then The member's ID.
	 * @returns The type ID, not yet awaited; `TYPE_NONE` when not known.
	 */
	#fulfilledWith(type: number, then: number): number {
		const buffer = this.#buffer;
		const method = this.resolveTypeId(buffer.memberField(then, TM_TYPE));

		if (!this.#isSignature(method) || this.#hasThisParameter(method)) {
			return TYPE_NONE;
		}

		const parameters = buffer.typeField(method, TY_DATA0);

		if (
			buffer.listCount(parameters) === 0 ||
			this.#parameterMarker(method, 0) === PARAMETER_REST
		) {
			return TYPE_NONE;
		}

		const callback = this.resolveTypeId(
			this.nonNullableTypeIdById(buffer.listItem(parameters, 0)),
		);

		if (!this.#isSignature(callback) || this.#hasThisParameter(callback)) {
			return TYPE_NONE;
		}

		const taken = buffer.typeField(callback, TY_DATA0);

		if (
			buffer.listCount(taken) === 0 ||
			this.#parameterMarker(callback, 0) !== PARAMETER_REQUIRED
		) {
			return TYPE_NONE;
		}

		const [declaration, args] = this.#declarationOf(type);
		const value = buffer.listItem(taken, 0);

		return args === 0 ? value : this.#argumentFor(declaration, args, value);
	}

	/**
	 * How a signature's parameter is marked.
	 * @param signature The signature's type ID.
	 * @param index The parameter's position.
	 * @returns One of `PARAMETER_*`: required where nothing is recorded.
	 */
	#parameterMarker(signature: number, index: number): number {
		const markers = this.#buffer.parameterMarkers(signature);

		return markers !== 0 && index < this.#buffer.listCount(markers)
			? this.#buffer.listItem(markers, index)
			: PARAMETER_REQUIRED;
	}

	/**
	 * A node's type without `null` and `undefined`.
	 * @param node The node index or reference.
	 * @returns The type's ID, `TYPE_NONE` when it is not known.
	 */
	getNonNullableTypeId(node: TNode | NodeRef): number {
		return this.nonNullableTypeIdById(this.getTypeId(node));
	}

	/**
	 * A type without `null` and `undefined`, as a `ts.TypeChecker`'s
	 * `getNonNullableType()` answers: the `string` of a
	 * `string | null`, `never` for `null` alone, and the type itself
	 * when it admits neither.
	 *
	 * A union with one constituent left answers with that one, and one
	 * with none left with `never`. With several left it answers with
	 * the union of those — the `string | number` of a
	 * `string | number | null` — made here where the buffer holds none,
	 * and a name for a union gives up its constituents.
	 *
	 * `TYPE_NONE` is "no idea": a type parameter, a name
	 * that may be an alias of a nullable type, `unknown`, and a union
	 * with `void` in it, which the checker keeps.
	 * @param type The type ID.
	 * @returns The type's ID, `TYPE_NONE` when it is not known.
	 */
	nonNullableTypeIdById(type: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const buffer = this.#buffer;
		const resolved = this.resolveTypeId(type);
		const flags = buffer.typeField(resolved, TY_FLAGS);

		if ((flags & TYF_UNION) === 0) {
			if (resolved === TYPE_NULL || resolved === TYPE_UNDEFINED) {
				return TYPE_NEVER;
			}

			return (flags & (TYF_VOID | TYF_UNKNOWN)) === 0 &&
				this.#isSettled(resolved)
				? type
				: TYPE_NONE;
		}

		const parts: number[] = [];

		if (!this.#flatten(resolved, parts, LOOKUP_DEPTH)) {
			return TYPE_NONE;
		}

		const kept: number[] = [];

		for (let i = 0; i < parts.length; i++) {
			const part = this.resolveTypeId(parts[i]);

			if (part === TYPE_NULL || part === TYPE_UNDEFINED) {
				continue;
			}

			if (
				(buffer.typeField(part, TY_FLAGS) &
					(TYF_VOID | TYF_UNKNOWN)) !==
					0 ||
				!this.#isSettled(part)
			) {
				return TYPE_NONE;
			}

			kept.push(parts[i]);
		}

		if (kept.length === parts.length) {
			return type;
		}

		/*
		 * What is left of one union was reduced when the walk wrote it.
		 * Where a name stood for a union of its own, the constituents of
		 * the two have not been held against each other.
		 */
		return this.#unionOf(
			kept,
			parts.length ===
				buffer.listCount(buffer.typeField(resolved, TY_DATA0)),
		);
	}

	/**
	 * Lists the constituents of a type with every union among them, one
	 * behind a name too, in its place.
	 * @param type The type ID.
	 * @param parts The list, added to: the type itself for no union.
	 * @param depth How many unions remain to enter.
	 * @returns `false` when the unions nest deeper than that.
	 */
	#flatten(type: number, parts: number[], depth: number): boolean {
		const resolved = this.resolveTypeId(type);

		if ((this.#buffer.typeField(resolved, TY_FLAGS) & TYF_UNION) === 0) {
			parts.push(type);

			return true;
		}

		if (depth === 0) {
			return false;
		}

		const recorded = this.#recordedParts(resolved);

		for (let i = 0; i < recorded.length; i++) {
			if (!this.#flatten(recorded[i], parts, depth - 1)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * The union of some types, as a `ts.TypeChecker` reduces one: the
	 * one type left where there is one, `never` where there is none, a
	 * union the buffer holds no record of otherwise. That last is made
	 * here, and lives as long as this object does.
	 * @param types The types, in the order the union lists them.
	 * @param reduced Whether the types are what is left of one union
	 *      the walk wrote, which leaves nothing to reduce.
	 * @returns The union's type ID, `TYPE_NONE` where the checker might
	 *      reduce it in a way this does not follow.
	 */
	#unionOf(types: readonly number[], reduced: boolean): number {
		const flat: number[] = [];

		for (let i = 0; i < types.length; i++) {
			if (!this.#flatten(types[i], flat, LOOKUP_DEPTH)) {
				return TYPE_NONE;
			}
		}

		// Each type as it was given, and what it resolves to.
		const kept: number[] = [];
		const resolved: number[] = [];
		const stated: number[] = [];

		list: for (let i = 0; i < flat.length; i++) {
			const id = this.resolveTypeId(flat[i]);

			if (id === TYPE_NONE) {
				return TYPE_NONE;
			}

			// `any` absorbs every other constituent.
			if (id === TYPE_ANY) {
				return TYPE_ANY;
			}

			// `never` has no value to add.
			if (id === TYPE_NEVER) {
				continue;
			}

			const type = this.#statedType(flat[i]);

			// One type is listed once, however often it was written.
			for (let j = 0; j < stated.length; j++) {
				if (this.#isSameType(stated[j], type, LOOKUP_DEPTH)) {
					continue list;
				}
			}

			kept.push(flat[i]);
			resolved.push(id);
			stated.push(type);
		}

		// `unknown` absorbs everything but `any`.
		if (resolved.indexOf(TYPE_UNKNOWN) !== -1) {
			return TYPE_UNKNOWN;
		}

		if (!reduced && !this.#reduce(kept, resolved)) {
			return TYPE_NONE;
		}

		if (kept.length === 0) {
			return TYPE_NEVER;
		}

		return kept.length === 1 ? kept[0] : this.#buffer.union(kept);
	}

	/**
	 * The type a name stands for, as far as following it loses nothing:
	 * through an alias, and no further than a reference written with
	 * type arguments, which `resolveTypeId()` reads past to the record
	 * of the interface — one record for `Box<string>` and `Box<number>`.
	 * @param type The type ID.
	 * @returns The ID of the type that tells it from any other.
	 */
	#statedType(type: number): number {
		const buffer = this.#buffer;

		for (let hop = 0; hop < LOOKUP_DEPTH; hop++) {
			if ((buffer.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0) {
				return type;
			}

			// What its arguments make of a generic alias, or nothing.
			const next =
				buffer.typeField(type, TY_DATA0) !== 0
					? buffer.typeField(type, TY_DATA1)
					: this.#declaredBy(buffer.typeField(type, TY_SYMBOL));

			if (next === TYPE_NONE || next === type) {
				return type;
			}

			type = next;
		}

		return type;
	}

	/**
	 * Whether two records are one type to the checker: one record, or
	 * the same name with the same type arguments, an array of the same
	 * element among them, an intersection of the same types, or the
	 * empty `{}`. Any other two object types written out are two
	 * types, however alike.
	 * @param first One type, as `#statedType()` answers.
	 * @param second The other.
	 * @param depth How many type arguments deep to compare.
	 * @returns `true` when a union lists the two once.
	 */
	#isSameType(first: number, second: number, depth: number): boolean {
		if (first === second) {
			return true;
		}

		const buffer = this.#buffer;
		const flags = buffer.typeField(first, TY_FLAGS);
		const shape = buffer.typeField(first, TY_SHAPE);

		if (
			depth === 0 ||
			first < TYPE_INTRINSIC_COUNT ||
			second < TYPE_INTRINSIC_COUNT ||
			((shape & TYS_REFERENCE) === 0 &&
				(flags & TYF_INTERSECTION) === 0 &&
				// The empty `{}` is one type wherever it is written.
				(flags !== TYF_OBJECT || shape !== TYS_ANONYMOUS)) ||
			flags !== buffer.typeField(second, TY_FLAGS) ||
			shape !== buffer.typeField(second, TY_SHAPE) ||
			buffer.typeField(first, TY_SYMBOL) !==
				buffer.typeField(second, TY_SYMBOL) ||
			buffer.typeField(first, TY_MEMBER_COUNT) !== 0 ||
			buffer.typeField(second, TY_MEMBER_COUNT) !== 0
		) {
			return false;
		}

		const ours = buffer.typeField(first, TY_DATA0);
		const theirs = buffer.typeField(second, TY_DATA0);
		const count = buffer.listCount(ours);

		if (count !== buffer.listCount(theirs)) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			const ourItem = buffer.listItem(ours, i);

			// An argument nothing is known of is the same as no other.
			if (
				ourItem === TYPE_NONE ||
				!this.#isSameType(
					this.#statedType(ourItem),
					this.#statedType(buffer.listItem(theirs, i)),
					depth - 1,
				)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Reduces the constituents of a union as the checker does where it
	 * maps one: `true` and `false` together are `boolean`, and a literal
	 * is dropped beside the primitive it belongs to.
	 *
	 * The walk reduces further, and what it has to read the program to
	 * do is not repeated here: an enum beside its own members or beside
	 * `string` or `number`, a string literal beside a template literal
	 * type that may match it, and two numbers written differently that
	 * may be one value.
	 * @param kept The constituents as given, reduced in place.
	 * @param resolved What each resolves to, reduced in step.
	 * @returns `false` for a union that may reduce in one of those ways.
	 */
	#reduce(kept: number[], resolved: number[]): boolean {
		const buffer = this.#buffer;
		const isTrue = resolved.indexOf(TYPE_TRUE);
		const isFalse = resolved.indexOf(TYPE_FALSE);

		if (
			isTrue !== -1 &&
			isFalse !== -1 &&
			resolved.indexOf(TYPE_BOOLEAN) === -1
		) {
			const first = Math.min(isTrue, isFalse);
			const second = Math.max(isTrue, isFalse);

			kept[first] = TYPE_BOOLEAN;
			resolved[first] = TYPE_BOOLEAN;
			kept.splice(second, 1);
			resolved.splice(second, 1);
		}

		let covered = 0;

		for (let i = 0; i < resolved.length; i++) {
			switch (resolved[i]) {
				case TYPE_STRING:
					covered |= TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL;
					break;
				case TYPE_NUMBER:
					covered |= TYF_NUMBER_LITERAL;
					break;
				case TYPE_BIGINT:
					covered |= TYF_BIGINT_LITERAL;
					break;
				case TYPE_BOOLEAN:
					covered |= TYF_BOOLEAN_LITERAL;
					break;
				default:
					break;
			}
		}

		let count = 0;
		let enums = 0;
		let enumMembers = 0;
		let strings = 0;
		let templates = 0;
		let numbers = 0;
		let bigints = 0;
		let uniqueSymbols = 0;
		let plainNumbers = true;

		for (let i = 0; i < resolved.length; i++) {
			const flags = buffer.typeField(resolved[i], TY_FLAGS);

			/*
			 * One covered literal bit and nothing else: an intersection
			 * carrying its constituents' bits is no plain literal.
			 */
			if ((flags & covered) !== 0 && (flags & ~covered) === 0) {
				continue;
			}

			if ((flags & TYF_ENUM_LIKE) !== 0) {
				enums++;

				if ((flags & TYF_ENUM_LITERAL) !== 0) {
					enumMembers++;
				}
			}

			if ((flags & TYF_UNIQUE_SYMBOL) !== 0) {
				uniqueSymbols++;
			}

			switch (flags) {
				case TYF_STRING_LITERAL:
					strings++;
					break;
				case TYF_TEMPLATE_LITERAL:
					templates++;
					break;
				case TYF_BIGINT_LITERAL:
					bigints++;
					break;
				case TYF_NUMBER_LITERAL: {
					const text = buffer.string(
						buffer.typeField(resolved[i], TY_DATA0),
					);

					numbers++;

					// `1` and `1.0` are one value; `1` and `2` are not.
					plainNumbers &&= String(Number(text)) === text;
					break;
				}
				default:
					break;
			}

			kept[count] = kept[i];
			resolved[count++] = resolved[i];
		}

		kept.length = count;
		resolved.length = count;

		if (count < 2) {
			return true;
		}

		return !(
			(enums > 0 &&
				(covered & (TYF_STRING_LITERAL | TYF_NUMBER_LITERAL)) !== 0) ||
			(enumMembers > 0 && enums > 1) ||
			(templates > 0 && strings + templates > 1) ||
			(numbers > 1 && !plainNumbers) ||
			bigints > 1 ||
			(uniqueSymbols > 0 && resolved.indexOf(TYPE_SYMBOL) !== -1)
		);
	}

	/**
	 * The type a literal type widens to.
	 * @param node The node index or reference.
	 * @returns The type's ID, `TYPE_NONE` when it is not known.
	 */
	getBaseTypeOfLiteralId(node: TNode | NodeRef): number {
		return this.baseTypeOfLiteralIdById(this.getTypeId(node));
	}

	/**
	 * The type a literal type belongs to, as a `ts.TypeChecker`'s
	 * `getBaseTypeOfLiteralType()` answers: `string` for `"a"` and for a
	 * template literal type, `number` for `1`, `bigint` for `1n`,
	 * `boolean` for `true`, the enum for one of its members, and the
	 * type itself when it is no literal.
	 *
	 * A union is answered one constituent at a time: `"a" | "b"` is
	 * `string`, and `"a" | 1` is `string | number`, a union made here
	 * where the buffer holds none. `TYPE_NONE` for an enum's member
	 * beside a string or a number, since a numeric enum is dropped
	 * beside `number`, and for a name that may be an alias of a literal
	 * type: one declared in another file, or one the walk could not
	 * resolve.
	 * @param type The type ID.
	 * @returns The type's ID, `TYPE_NONE` when it is not known.
	 */
	baseTypeOfLiteralIdById(type: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const resolved = this.resolveTypeId(type);

		if ((this.#buffer.typeField(resolved, TY_FLAGS) & TYF_UNION) === 0) {
			const base = this.#literalBase(resolved);

			return base === resolved ? type : base;
		}

		const parts: number[] = [];

		if (!this.#flatten(resolved, parts, LOOKUP_DEPTH)) {
			return TYPE_NONE;
		}

		const bases: number[] = [];
		let changed = false;

		for (let i = 0; i < parts.length; i++) {
			const part = this.resolveTypeId(parts[i]);
			const base = this.#literalBase(part);

			if (base === TYPE_NONE) {
				return TYPE_NONE;
			}

			changed ||= base !== part;
			bases.push(base === part ? parts[i] : base);
		}

		return changed ? this.#unionOf(bases, false) : type;
	}

	/**
	 * The type one literal type belongs to.
	 * @param type The resolved type ID, no union.
	 * @returns The widened type's ID, the type itself when it is no
	 *      literal, and `TYPE_NONE` when it may be one unseen.
	 */
	#literalBase(type: number): number {
		const buffer = this.#buffer;
		const flags = buffer.typeField(type, TY_FLAGS);

		// An enum member first: its flags say number or string as well.
		if ((flags & TYF_ENUM_LITERAL) !== 0) {
			return buffer.typeField(type, TY_DATA1);
		}

		if ((flags & TYF_INTERSECTION) !== 0) {
			return type;
		}

		if ((flags & (TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL)) !== 0) {
			return TYPE_STRING;
		}

		if ((flags & TYF_NUMBER_LITERAL) !== 0) {
			return TYPE_NUMBER;
		}

		if ((flags & TYF_BIGINT_LITERAL) !== 0) {
			return TYPE_BIGINT;
		}

		if ((flags & TYF_BOOLEAN_LITERAL) !== 0) {
			return TYPE_BOOLEAN;
		}

		return (flags & TYF_TYPE_PARAMETER) !== 0 || this.#isSettled(type)
			? type
			: TYPE_NONE;
	}

	/**
	 * Whether a resolved type is the whole of what it stands for: not a
	 * name the walk could not follow — which may be an alias of a
	 * nullable type, or of a literal one — and not a type it read past.
	 * A reference to an array or to one of the standard library's
	 * generic classes is to an object, whatever its arguments.
	 * @param type The resolved type ID.
	 * @returns `true` when nothing about the type is out of sight.
	 */
	#isSettled(type: number): boolean {
		const buffer = this.#buffer;
		const flags = buffer.typeField(type, TY_FLAGS);
		const shape = buffer.typeField(type, TY_SHAPE);

		if (
			flags === 0 ||
			(flags & (TYF_TYPE_PARAMETER | TYF_INTERSECTION)) !== 0 ||
			(shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0
		) {
			return false;
		}

		if ((shape & TYS_REFERENCE) === 0 || (shape & TYS_ARRAY) !== 0) {
			return true;
		}

		const symbol = buffer.typeField(type, TY_SYMBOL);

		return (
			symbol !== 0 &&
			buffer.symbolField(symbol - 1, SY_ORIGIN) === TYO_LIB &&
			LIB_TYPE_PARAMETERS.has(
				buffer.string(buffer.symbolField(symbol - 1, SY_NAME)),
			)
		);
	}

	/**
	 * Whether a type is a reference to one of two standard-library names.
	 * @param type The type ID.
	 * @param first One name.
	 * @param second The other.
	 * @returns `true` for a library reference to either.
	 */
	#isLibReference(type: number, first: string, second: string): boolean {
		if ((this.#buffer.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0) {
			return false;
		}

		const symbol = this.#buffer.typeField(type, TY_SYMBOL);

		if (
			symbol === 0 ||
			this.#buffer.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB
		) {
			return false;
		}

		const name = this.#buffer.string(
			this.#buffer.symbolField(symbol - 1, SY_NAME),
		);

		return name === first || name === second;
	}

	/**
	 * Whether a node's value is an array.
	 * @param node The node index or reference.
	 * @returns `true` for an array type.
	 */
	isArray(node: TNode | NodeRef): boolean {
		return this.isArrayById(this.getTypeId(node));
	}

	/**
	 * Whether a type is an array.
	 * @param type The type ID.
	 * @returns `true` for an array type.
	 */
	isArrayById(type: number): boolean {
		type = this.#apparent(type);

		return (
			type !== TYPE_NONE &&
			(this.#buffer.typeField(type, TY_SHAPE) & TYS_ARRAY) !== 0
		);
	}

	/**
	 * Whether a node's value is a tuple.
	 * @param node The node index or reference.
	 * @returns `true` for a tuple type.
	 */
	isTuple(node: TNode | NodeRef): boolean {
		return this.isTupleById(this.getTypeId(node));
	}

	/**
	 * Whether a type is a tuple.
	 * @param type The type ID.
	 * @returns `true` for a tuple type.
	 */
	isTupleById(type: number): boolean {
		type = this.#apparent(type);

		return (
			type !== TYPE_NONE &&
			(this.#buffer.typeField(type, TY_SHAPE) & TYS_TUPLE) !== 0
		);
	}

	/**
	 * Whether a node's value belongs to an enum.
	 * @param node The node index or reference.
	 * @returns `true` for an enum or enum member type.
	 */
	isEnumLike(node: TNode | NodeRef): boolean {
		const type = this.getTypeId(node);

		return (
			type !== TYPE_NONE &&
			(this.typeFlagsById(this.resolveTypeId(type)) & TYF_ENUM_LIKE) !== 0
		);
	}

	//-------------------------------------------------------------------------
	// Names, origins, and properties
	//-------------------------------------------------------------------------

	/**
	 * The name a node's type was written with, unresolved names included.
	 * @param node The node index or reference.
	 * @returns The name, or `null` for an unnamed type.
	 */
	getTypeName(node: TNode | NodeRef): string | null {
		return this.typeNameById(this.getTypeId(node));
	}

	/**
	 * The name of a type.
	 * @param type The type ID.
	 * @returns The name, or `null` for an unnamed type.
	 */
	typeNameById(type: number): string | null {
		if (type === TYPE_NONE) {
			return null;
		}

		const symbol = this.#buffer.typeField(type, TY_SYMBOL);

		if (symbol === 0) {
			return null;
		}

		return this.#buffer.string(
			this.#buffer.symbolField(symbol - 1, SY_NAME),
		);
	}

	/**
	 * Where a node's type's name was declared — the split a
	 * `TypeOrValueSpecifier` matches on.
	 * @param node The node index or reference.
	 * @returns The origin, or `null` for an unnamed type.
	 */
	getTypeOrigin(node: TNode | NodeRef): TypeOrigin | null {
		return this.typeOriginById(this.getTypeId(node));
	}

	/**
	 * Where a type's name was declared.
	 * @param type The type ID.
	 * @returns The origin, or `null` for an unnamed type.
	 */
	typeOriginById(type: number): TypeOrigin | null {
		if (type === TYPE_NONE) {
			return null;
		}

		const symbol = this.#buffer.typeField(type, TY_SYMBOL);

		if (symbol === 0) {
			return null;
		}

		const specifier = this.#buffer.symbolField(symbol - 1, SY_SPECIFIER);

		return {
			kind: TYPE_ORIGIN_NAMES[
				this.#buffer.symbolField(symbol - 1, SY_ORIGIN)
			],
			specifier:
				specifier === 0 ? null : this.#buffer.string(specifier - 1),
		};
	}

	/**
	 * The type of a property on a node's value.
	 * @param node The node index or reference.
	 * @param name The property's name.
	 * @returns The property's type ID, `TYPE_NONE` when unknown.
	 */
	getPropertyTypeId(node: TNode | NodeRef, name: string): number {
		return this.propertyTypeIdById(this.getTypeId(node), name);
	}

	/**
	 * The type of a property on a type.
	 *
	 * Type arguments are applied where the answer is one of them: with
	 * `class Box<T> { value!: T }`, `value` on a `Box<string>` is
	 * `string`, through a base class written with arguments too. A type
	 * parameter with no argument answers with its default, and with
	 * `TYPE_NONE` when it has none. A member whose type holds a type
	 * parameter any deeper, `T[]`, is answered as the declaration
	 * writes it: a query reads the buffer and cannot write the type the
	 * arguments would make of it.
	 *
	 * A primitive has the members of the interface the standard library
	 * boxes it as: `toUpperCase` on a `string`, a string literal, or a
	 * template literal type is `String`'s, and `number`, `boolean`,
	 * `bigint`, and `symbol` are read as `Number`, `Boolean`,
	 * `BigInt`, and `Symbol`. The answer is the type the walk records
	 * for a program that reads the member, whether or not this one does.
	 * It is no type of the buffer: its ID is one this object keeps, as it
	 * keeps a union it makes, and every query of this object reads it.
	 * An enum's member is read as the number or the string it is, and
	 * an enum as its members are where they are all one kind.
	 * `TYPE_NONE` for an enum of both, for a union or an intersection,
	 * and for every primitive of a file that adds to the boxing
	 * interface, as `#memberHolder()` has it.
	 * @param type The type ID.
	 * @param name The property's name.
	 * @returns The property's type ID, `TYPE_NONE` when unknown.
	 */
	propertyTypeIdById(type: number, name: string): number {
		return this.#propertyType(type, name, LOOKUP_DEPTH, null);
	}

	/**
	 * What a property of a node's value is known by: a number two reads
	 * of one property share.
	 * @param node The node index or reference.
	 * @param name The property's name.
	 * @returns The property's ID, `-1` when the property is unknown.
	 */
	getPropertyId(node: TNode | NodeRef, name: string): number {
		return this.propertyIdById(this.getTypeId(node), name);
	}

	/**
	 * What a property of a type is known by, where a `ts.TypeChecker`
	 * hands back a symbol: a number that is the same for every read of
	 * the one property, and different for any other. `point.x` and
	 * `other.x` share it where both are a `Point`, and so does a read
	 * through a class that inherits `x` from it, since the property is
	 * the one `Point` declares.
	 *
	 * The ID means something to this `Types` object and to nothing
	 * else. It is the property's position among the buffer's members —
	 * or past them, for a member of a primitive, which the buffer does
	 * not hold — and says nothing beyond "the same one".
	 * @param type The type ID.
	 * @param name The property's name.
	 * @returns The property's ID, `-1` on the terms
	 *      `propertyTypeIdById()` answers `TYPE_NONE` on.
	 */
	propertyIdById(type: number, name: string): number {
		return this.#findMember(this.resolveTypeId(type), name, LOOKUP_DEPTH);
	}

	/**
	 * The node that declares a property of a node's value.
	 * @param node The node index or reference.
	 * @param name The property's name.
	 * @returns The declaring node's index, or `null` when the property is
	 *      unknown or was declared in another file.
	 */
	getPropertyDeclaration(node: TNode | NodeRef, name: string): TNode | null {
		return this.propertyDeclarationById(this.getTypeId(node), name);
	}

	/**
	 * The node that declares a property of a type: the property or method
	 * signature of an interface or a type literal, the field, method, or
	 * accessor of a class, the parameter property of a constructor, the
	 * property of an object literal, the member of an enum. A method with
	 * overloads answers with the first of them, and a property with a
	 * getter and a setter with whichever is written first.
	 *
	 * The member is looked up as `propertyTypeIdById()` looks it up,
	 * through `extends` bases. One read from another file's buffer or
	 * the standard library's has no node in this program, and neither
	 * has a member of a primitive.
	 * @param type The type ID.
	 * @param name The property's name.
	 * @returns The declaring node's index, or `null` when the property is
	 *      unknown or was declared in another file.
	 */
	propertyDeclarationById(type: number, name: string): TNode | null {
		const resolved = this.resolveTypeId(type);
		const member = this.#findMember(resolved, name, LOOKUP_DEPTH);
		const extra =
			member === -1 ? this.#findExtra(resolved, name, LOOKUP_DEPTH) : 0;
		const handle =
			member !== -1
				? this.#buffer.memberField(member, TM_NODE)
				: extra === 0
					? 0
					: this.#buffer.listItem(extra, TM_NODE);

		return handle === 0
			? null
			: (typeNodeAtHandle(this.#reader, handle) as TNode);
	}

	/**
	 * How a property of a node's value was declared.
	 * @param node The node index or reference.
	 * @param name The property's name.
	 * @returns The member's `TMF_*` flags, `0` when the property is
	 *      unknown.
	 */
	getPropertyFlags(node: TNode | NodeRef, name: string): number {
		return this.propertyFlagsById(this.getTypeId(node), name);
	}

	/**
	 * How a property of a type was declared: the `TMF_*` flags of its
	 * member record — optional, readonly, a method, a getter or a setter,
	 * and for a class member, `TMF_PRIVATE` or `TMF_PROTECTED` and
	 * `TMF_STATIC`. A static member is a property of the class's
	 * constructor type, the type of the class's own name, and never of an
	 * instance. A member of a primitive answers as the standard library
	 * declares it: `TMF_METHOD` for `toUpperCase`, `TMF_READONLY` for
	 * `length`, `TMF_DEPRECATED` for `substr`.
	 *
	 * A member that declares nothing special answers `0`, as an unknown
	 * one does; `propertyTypeIdById()` tells the two apart.
	 * @param type The type ID.
	 * @param name The property's name.
	 * @returns The member's `TMF_*` flags, `0` when the property is
	 *      unknown.
	 */
	propertyFlagsById(type: number, name: string): number {
		const resolved = this.resolveTypeId(type);
		const member = this.#findMember(resolved, name, LOOKUP_DEPTH);

		if (member !== -1) {
			return this.#buffer.memberField(member, TM_FLAGS);
		}

		const extra = this.#findExtra(resolved, name, LOOKUP_DEPTH);

		return extra === 0 ? 0 : this.#buffer.listItem(extra, TM_FLAGS);
	}

	/**
	 * The recursive core of `propertyTypeIdById()`.
	 * @param type The type ID.
	 * @param name The property's name.
	 * @param depth How many hops remain.
	 * @param outer What the type parameters around the type stand for:
	 *      those of the type that lists it as a base.
	 * @returns The property's type ID, `TYPE_NONE` when unknown.
	 */
	#propertyType(
		type: number,
		name: string,
		depth: number,
		outer: Substitution | null,
	): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		const buffer = this.#buffer;

		// What the reference's type arguments stand in for.
		const map = this.#argumentMap(type, outer);

		type = this.#apparent(type);

		for (let hop = 0; hop < LOOKUP_DEPTH; hop++) {
			const next = this.#hop(type);

			if (next === type) {
				break;
			}

			type = next;
		}

		// What a tuple declares itself is read off its elements.
		if (
			(buffer.typeField(type, TY_SHAPE) & TYS_TUPLE) !== 0 &&
			(name === "length" || isNumericName(name))
		) {
			return this.#tupleOwn(type, name);
		}

		type = this.#holder(type, name);

		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);
		let found = TYPE_NONE;
		let declared = false;
		let method = false;

		for (let i = 0; i < count && !declared; i++) {
			if (
				(buffer.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
					0 &&
				buffer.string(buffer.memberField(first + i, TM_NAME)) === name
			) {
				found = buffer.memberField(first + i, TM_TYPE);
				method =
					(buffer.memberField(first + i, TM_FLAGS) & TMF_METHOD) !==
					0;
				declared = true;
			}
		}

		const shape = buffer.typeField(type, TY_SHAPE);

		/*
		 * A method is the overloads of every declaration of the type,
		 * so where another may add to it from elsewhere, one record's
		 * signatures are not the method. Nor are those of the copy of
		 * a global several scripts declare, which holds what the first
		 * of them writes.
		 */
		if (
			method &&
			(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
			(((shape & TYS_INEXACT) !== 0 && this.#isGlobalCopy(type)) ||
				this.#declarationsOf(type) === null)
		) {
			return TYPE_NONE;
		}

		// A member under a well-known symbol is on the record's own list.
		if (!declared && name.startsWith("[")) {
			const extra = buffer.extraMembers(type);

			for (
				let at = 1;
				at < buffer.listCount(extra) && !declared;
				at += MEMBER_WORDS
			) {
				if (
					(buffer.listItem(extra, at + TM_FLAGS) & TMF_SYMBOL) !==
						0 &&
					buffer.string(buffer.listItem(extra, at + TM_NAME)) === name
				) {
					found = buffer.listItem(extra, at + TM_TYPE);
					declared = true;
				}
			}
		}

		/*
		 * A class and an interface of one name are one type with a record
		 * each. A member one of them declares is that one's, read through
		 * the reference's type arguments, which stand for the type
		 * parameters of each declaration. A member two of them declare is
		 * what `#declaredTogether()` makes of them.
		 */
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const parts = this.#declarationsOf(type);
			let others = 0;

			for (let i = 0; parts !== null && i < parts.length; i++) {
				if (parts[i] === type) {
					continue;
				}

				const other = this.#ownMember(parts[i], name);

				if (other === -1) {
					continue;
				}

				// Type parameters with nothing given for them.
				if (
					map === null &&
					(buffer.typeParameters(type) !== 0 ||
						buffer.typeParameters(parts[i]) !== 0)
				) {
					return TYPE_NONE;
				}

				others++;
				found = buffer.memberField(other, TM_TYPE);
			}

			if (parts !== null && others !== 0) {
				if (declared || others > 1) {
					if (
						name.startsWith("[") ||
						(map !== null && !this.#namesKnownParameters(type))
					) {
						return TYPE_NONE;
					}

					found = this.#declaredTogether(parts, name, map);
				}

				declared = true;
			}
		}

		if (!declared && (shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const bases = buffer.typeField(type, TY_DATA0);

			// A base's member is its own reference's arguments' to settle.
			for (let i = 0; i < buffer.listCount(bases); i++) {
				found = this.#propertyType(
					buffer.listItem(bases, i),
					name,
					depth - 1,
					map,
				);

				if (found !== TYPE_NONE) {
					return found;
				}
			}

			/*
			 * And so is what each other declaration of the type extends:
			 * two bases that both declare a member have to declare it
			 * alike. Not for a name with type parameters, as above.
			 */
			const parts =
				map === null && buffer.typeParameters(type) === 0
					? this.#declarationsOf(type)
					: null;

			for (let i = 0; parts !== null && i < parts.length; i++) {
				if (
					parts[i] === type ||
					buffer.typeParameters(parts[i]) !== 0
				) {
					continue;
				}

				const others = buffer.typeField(parts[i], TY_DATA0);

				for (let j = 0; j < buffer.listCount(others); j++) {
					found = this.#propertyType(
						buffer.listItem(others, j),
						name,
						depth - 1,
						null,
					);

					if (found !== TYPE_NONE) {
						return found;
					}
				}
			}
		}

		if (map === null || found === TYPE_NONE) {
			return found;
		}

		const made = this.#substituted(
			found,
			map.own,
			map.from,
			map.to,
			LOOKUP_DEPTH,
		);

		if (made !== UNSUBSTITUTED) {
			return made;
		}

		/*
		 * A type parameter nothing stands for is not known; any other
		 * type that is not written out is answered as declared.
		 */
		return buffer.typeField(found, TY_FLAGS) === TYF_TYPE_PARAMETER
			? TYPE_NONE
			: found;
	}

	/**
	 * The record that holds a type's members: the type's own, or for a
	 * primitive, the members of the interface the standard library boxes
	 * it as — `String` for a `string`, a string literal, and a template
	 * literal type, `Number`, `Boolean`, `BigInt`, and `Symbol` for
	 * theirs. Those are read from a buffer built ahead of time, mounted
	 * beside this one the first time a primitive is asked about.
	 *
	 * An enum's member is boxed as the string or the number it is, and
	 * an enum as its members are where they are all one kind. A primitive
	 * is left as it is in a file that adds to the boxing interface: one
	 * that declares an interface or a class under its name where that
	 * names the global, at the top of a script or in `declare global`.
	 * A module's own `interface String` is another type, and adds
	 * nothing.
	 * @param type The type ID, resolved.
	 * @returns The ID of the record to read members from: the type itself
	 *      when it is no primitive that is read this way.
	 */
	#memberHolder(type: number): number {
		const box = this.#boxOf(type);

		if (box === -1) {
			return type;
		}

		// Filled by the same pass over the program that finds what is apart.
		this.#isDeclaredApart(type);

		if (
			this.#augmentedNames.has(BOX_INTERFACES[box]) ||
			this.#addedTo(BOX_INTERFACES[box]).length !== 0
		) {
			return type;
		}

		const boxed = boxedTypes();

		if (this.#boxOffset === -1) {
			this.#boxOffset = this.#buffer.mount(boxed);
		}

		return boxed.exportField(box, EX_VALUE) + this.#boxOffset;
	}

	/**
	 * Which interface of the standard library a primitive has the
	 * members of.
	 * @param type The type ID, resolved.
	 * @returns Its place in `BOX_INTERFACES`, or `-1` for a type that
	 *      is no primitive, and for a union or an intersection.
	 */
	#boxOf(type: number): number {
		const buffer = this.#buffer;
		let flags = buffer.typeField(type, TY_FLAGS);

		// An enum is boxed as its members are, where they are all one kind.
		if (flags === TYF_ENUM) {
			const members = this.#enumMembers(type) ?? [];
			let every = TYF_STRING_LITERAL | TYF_NUMBER_LITERAL;

			for (let i = 0; i < members.length; i++) {
				every &= buffer.typeField(members[i], TY_FLAGS);
			}

			flags = members.length === 0 ? 0 : every;
		}

		if (
			(flags & (TYF_UNION | TYF_INTERSECTION)) !== 0 ||
			(flags & TYF_BOXED) === 0
		) {
			return -1;
		}

		if (
			(flags &
				(TYF_STRING | TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL)) !==
			0
		) {
			return 0;
		}

		if ((flags & (TYF_NUMBER | TYF_NUMBER_LITERAL)) !== 0) {
			return 1;
		}

		if ((flags & TYF_BOOLEAN_LIKE) !== 0) {
			return 2;
		}

		return (flags & TYF_BIGINT_LIKE) !== 0 ? 3 : 4;
	}

	/**
	 * One step of `resolveTypeId()`: where a reference leads.
	 * @param type The type ID.
	 * @returns The type the reference names, or the type itself when it
	 *      is no reference or names nothing this buffer declares.
	 */
	#hop(type: number): number {
		const buffer = this.#buffer;

		if ((buffer.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0) {
			return type;
		}

		const applied = buffer.typeField(type, TY_DATA1);

		if (buffer.typeField(type, TY_DATA0) !== 0 && applied !== TYPE_NONE) {
			return applied;
		}

		const declared = this.#declaredBy(buffer.typeField(type, TY_SYMBOL));

		return declared === TYPE_NONE ? type : declared;
	}

	/**
	 * What a member's type is once the type arguments a reference wrote
	 * stand for the declaration's type parameters, where the member's
	 * type is one of those parameters.
	 * @param declaration The generic class's or interface's type ID.
	 * @param args The pool handle of the reference's type arguments.
	 * @param type The member's type ID as declared.
	 * @returns The argument, the parameter's default, or `TYPE_NONE` for
	 *      a parameter given neither; the type itself when it is no type
	 *      parameter of the declaration.
	 */
	#argumentFor(declaration: number, args: number, type: number): number {
		const buffer = this.#buffer;

		if (
			type === TYPE_NONE ||
			buffer.typeField(type, TY_FLAGS) !== TYF_TYPE_PARAMETER
		) {
			return type;
		}

		// How many one declaration has, then each declaration's.
		const run = buffer.typeParameters(declaration);
		const size = buffer.listCount(run);
		const group = size === 0 ? 0 : buffer.listItem(run, 0);

		for (let at = 1; group !== 0 && at + group <= size; at += group) {
			for (let i = 0; i < group; i++) {
				if (buffer.listItem(run, at + i) !== type) {
					continue;
				}

				return i < buffer.listCount(args)
					? buffer.listItem(args, i)
					: buffer.typeField(type, TY_DATA1);
			}
		}

		return type;
	}

	/**
	 * Finds a named member on a type, following heritage.
	 * @param type The type ID.
	 * @param name The member's name.
	 * @param depth How many hops remain.
	 * @returns The member's ID, or `-1`.
	 */
	#findMember(type: number, name: string, depth: number): number {
		if (type === TYPE_NONE || depth === 0) {
			return -1;
		}

		type = this.#holder(this.#resolved(type), name);

		const first = this.#buffer.typeField(type, TY_MEMBER_FIRST);
		const count = this.#buffer.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				(this.#buffer.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
				0
			) {
				continue;
			}

			if (
				this.#buffer.string(
					this.#buffer.memberField(first + i, TM_NAME),
				) === name
			) {
				return first + i;
			}
		}

		const shape = this.#buffer.typeField(type, TY_SHAPE);

		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const pool = this.#buffer.typeField(type, TY_DATA0);
			const bases = this.#buffer.listItems(pool);

			for (let i = 0; i < bases.length; i++) {
				const found = this.#findMember(bases[i], name, depth - 1);

				if (found !== -1) {
					return found;
				}
			}
		}

		return -1;
	}

	/**
	 * The element type of an array-typed node.
	 * @param node The node index or reference.
	 * @returns The element's type ID, `TYPE_NONE` when unknown.
	 */
	getElementTypeId(node: TNode | NodeRef): number {
		const type = this.#apparent(this.getTypeId(node));

		if (!this.isArrayById(type)) {
			return TYPE_NONE;
		}

		const pool = this.#buffer.typeField(type, TY_DATA0);

		return this.#buffer.listCount(pool) > 0
			? this.#buffer.listItem(pool, 0)
			: TYPE_NONE;
	}

	/**
	 * The type predicate of a function-typed node's signature: what
	 * `(x: unknown): x is string` says beyond the `boolean` it returns.
	 * @param node The node index or reference.
	 * @returns The predicate, or `null` when the node's type is not one
	 *      signature with a predicate.
	 */
	getTypePredicate(node: TNode | NodeRef): TypePredicate | null {
		return this.typePredicateById(this.getTypeId(node));
	}

	/**
	 * The type predicate of a function type's signature.
	 * @param type The type ID.
	 * @returns The predicate, or `null` when the type is not one signature
	 *      with a predicate.
	 */
	typePredicateById(type: number): TypePredicate | null {
		if (type === TYPE_NONE) {
			return null;
		}

		const buffer = this.#buffer;
		const resolved = this.resolveTypeId(type);

		if (
			(buffer.typeField(resolved, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
			TYS_FUNCTION
		) {
			return null;
		}

		const returns = buffer.typeField(resolved, TY_DATA1);

		if (
			returns === TYPE_NONE ||
			(buffer.typeField(returns, TY_SHAPE) & TYS_PREDICATE) === 0
		) {
			return null;
		}

		return {
			parameterIndex: buffer.typeField(returns, TY_DATA0) - 1,
			typeId: buffer.typeField(returns, TY_DATA1),
			asserts: (buffer.typeField(returns, TY_FLAGS) & TYF_VOID) !== 0,
		};
	}

	//-------------------------------------------------------------------------
	// Structure
	//-------------------------------------------------------------------------

	/**
	 * The names of the properties of a node's value.
	 * @param node The node index or reference.
	 * @returns The names, or `null` when the type's members are not all
	 *      known.
	 */
	getPropertyNames(node: TNode | NodeRef): string[] | null {
		return this.propertyNamesById(this.getTypeId(node));
	}

	/**
	 * The names of a type's properties, as a `ts.TypeChecker`'s
	 * `getPropertiesOfType()` lists them: the members the type declares,
	 * then those of each type it extends, a name once. Each is read by
	 * name with `propertyTypeIdById()`, `propertyFlagsById()`, and
	 * `propertyDeclarationById()`. An index signature is not a property,
	 * and neither is a static member, which belongs to the class's
	 * constructor.
	 *
	 * A list is a claim to be complete, so it is given only for a type
	 * whose whole structure is known: a class, an interface, a type
	 * literal, or an object literal, with every base it extends. A base
	 * may be a class or an interface of the standard library, whose
	 * members are read from the library's buffer, and what the expression
	 * after `extends` constructs, where the walk typed it. Declarations
	 * that are one type are listed together: a class and an interface of
	 * one name in one scope, and what a namespace written twice exports
	 * under one name.
	 *
	 * An object literal lists what it spreads in, `{ ...o, a: 1 }`, where
	 * that is an object whose own structure is known, and a member under
	 * a computed key whose type is one string or number literal. A union
	 * lists the names the checker finds in every constituent, by any
	 * route it has: `toString` and `valueOf` for `A | string`, and
	 * nothing for `A | undefined`. It answers `null` where that list
	 * turns on which constituent the checker reads first.
	 *
	 * A member declared under a well-known symbol is listed under the
	 * name it is written by, `[Symbol.iterator]`. No record holds one,
	 * so it is a name only: `propertyTypeIdById()` answers `TYPE_NONE`
	 * for it. It is read off the declaration for a type of this file,
	 * where every `Symbol` the file writes is the global, and off a list
	 * made beside the library's buffer for a type of the library's.
	 *
	 * An array's members are those of the library's `Array`, or of
	 * `ReadonlyArray`. An array literal answers only where nothing
	 * around it gives it a type, as `typeArgumentIdsById()` has it.
	 *
	 * `null` for an intersection, a function, a tuple, a type that
	 * extends one declared in a file no buffer was given for, and
	 * anything that has a member this cannot name: a key computed from
	 * anything but a literal or a well-known symbol, a call signature, a
	 * spread of a class's instance or of a union.
	 *
	 * A primitive's members are those of the interface the standard
	 * library boxes it as, on the terms `propertyTypeIdById()` keeps: a
	 * `string` answers with the members of `String`, and
	 * `[Symbol.iterator]` among them.
	 * @param type The type ID.
	 * @returns The names, in the order declared, or `null` when the
	 *      type's members are not all known.
	 */
	propertyNamesById(type: number): string[] | null {
		const imported = this.#importedNames(type);

		if (imported !== undefined) {
			return imported;
		}

		const resolved = this.#resolved(type);

		if ((this.#buffer.typeField(resolved, TY_FLAGS) & TYF_UNION) !== 0) {
			return this.#unionNames(resolved);
		}

		const structure = this.#structure(type);

		if (structure === null) {
			return null;
		}

		const names = this.#namesOf(structure, 0);
		const ordered = this.#orderedNames(type, LOOKUP_DEPTH);

		if (ordered === null) {
			return names;
		}

		// The same names, or the order is of some other list.
		const placed: string[] = [];

		for (let i = 0; i < ordered.length; i++) {
			if (
				names.indexOf(ordered[i]) !== -1 &&
				placed.indexOf(ordered[i]) === -1
			) {
				placed.push(ordered[i]);
			}
		}

		return placed.length === names.length ? placed : names;
	}

	/**
	 * The names a namespace import has, `import * as ns from "./other"`:
	 * every value the file exports, in the order its buffer lists them,
	 * which is the order the checker binds them in — the functions it
	 * declares, then the rest as written, then what each `export *`
	 * brings.
	 * @param type The type ID.
	 * @returns The names; `null` where they are not all known, which is
	 *      where the file's buffer was not given as one of the
	 *      `imports`, where it is no module or assigns its exports with
	 *      `export =`, where an `export *` of its leads to a file it
	 *      was not given, and where this file or one of the globals
	 *      declares a module by name, which may add to it; `undefined`
	 *      for a type that is no namespace import.
	 */
	#importedNames(type: number): string[] | null | undefined {
		const buffer = this.#buffer;

		if (
			type === TYPE_NONE ||
			(buffer.typeField(type, TY_SHAPE) &
				(TYS_REFERENCE | TYS_FOREIGN)) !==
				(TYS_REFERENCE | TYS_FOREIGN)
		) {
			return undefined;
		}

		const symbol = buffer.typeField(type, TY_SYMBOL);

		if (symbol === 0) {
			return undefined;
		}

		const known = this.#importedLists.get(symbol);

		if (known !== undefined) {
			return known;
		}

		const handle = buffer.symbolField(symbol - 1, SY_DECL);
		const specifier = buffer.symbolField(symbol - 1, SY_SPECIFIER);

		if (
			handle === 0 ||
			specifier === 0 ||
			this.#reader.kind(typeNodeAtHandle(this.#reader, handle)) !==
				N_ImportNamespaceSpecifier
		) {
			return undefined;
		}

		const answer = this.#exportedValueNames(buffer.string(specifier - 1));

		this.#importedLists.set(symbol, answer);

		return answer;
	}

	/**
	 * Whether a type is the object a namespace import binds, `import * as
	 * ns from "./other"`: what the file's buffer shows to be a module that
	 * does not assign its exports with `export =`, which would make the
	 * import whatever was assigned. Which names it has need not be known.
	 * @param type The type ID.
	 * @returns `true` when it is a module's namespace object.
	 */
	#moduleNamespace(type: number): boolean {
		const buffer = this.#buffer;

		if (
			type === TYPE_NONE ||
			(buffer.typeField(type, TY_SHAPE) &
				(TYS_REFERENCE | TYS_FOREIGN)) !==
				(TYS_REFERENCE | TYS_FOREIGN)
		) {
			return false;
		}

		const symbol = buffer.typeField(type, TY_SYMBOL);

		if (symbol === 0) {
			return false;
		}

		const handle = buffer.symbolField(symbol - 1, SY_DECL);
		const specifier = buffer.symbolField(symbol - 1, SY_SPECIFIER);

		if (
			handle === 0 ||
			specifier === 0 ||
			this.#reader.kind(typeNodeAtHandle(this.#reader, handle)) !==
				N_ImportNamespaceSpecifier
		) {
			return false;
		}

		const name = buffer.string(specifier - 1);
		const given = Object.hasOwn(this.#importBuffers, name)
			? this.#importBuffers[name]
			: null;

		if (given === null || given === undefined) {
			return false;
		}

		const foreign = new ForeignTypes(given);

		if (!foreign.isModule) {
			return false;
		}

		for (let i = 0; i < foreign.entries.length; i++) {
			if (
				foreign.reader.string(
					foreign.reader.exportField(foreign.entries[i], EX_NAME),
				) === EXPORT_ASSIGN
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether this file declares a module by name, which may add to
	 * what another file exports.
	 * @returns `true` when it does.
	 */
	#declaresModule(): boolean {
		const buffer = this.#buffer;
		const end = buffer.exportCount + buffer.ambientCount;

		for (let at = buffer.exportCount; at < end; at++) {
			if ((buffer.exportField(at, EX_FLAGS) & EXF_MODULE) !== 0) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The names of the values a file exports, for `#importedNames()`.
	 * @param specifier The specifier the file is imported under.
	 * @returns The names in the order the file's buffer lists them, or
	 *      `null` where they are not all known.
	 */
	#exportedValueNames(specifier: string): string[] | null {
		const given = Object.hasOwn(this.#importBuffers, specifier)
			? this.#importBuffers[specifier]
			: null;

		if (
			given === null ||
			given === undefined ||
			this.#globalsDeclareModules ||
			this.#declaresModule()
		) {
			return null;
		}

		const foreign = new ForeignTypes(given);

		if (
			!foreign.isModule ||
			foreign.exportsTypeNames ||
			foreign.modules.size !== 0
		) {
			return null;
		}

		const names: string[] = [];

		for (let i = 0; i < foreign.entries.length; i++) {
			const entry = foreign.entries[i];
			const name = foreign.reader.string(
				foreign.reader.exportField(entry, EX_NAME),
			);

			const flags = foreign.reader.exportField(entry, EX_FLAGS);

			// Exported as a type alone, it is no member, whatever it is.
			if ((flags & EXF_TYPE_ONLY) !== 0 && name !== EXPORT_STAR) {
				continue;
			}

			// No bit at all says "not known": it may be a value.
			if (
				name === EXPORT_STAR ||
				name === EXPORT_ASSIGN ||
				(flags & (EXF_VALUE | EXF_TYPE | EXF_NAMESPACE)) === 0
			) {
				return null;
			}

			if ((flags & EXF_VALUE) !== 0) {
				names.push(name);
			}
		}

		return names;
	}

	/**
	 * The names of a type's members in the order the checker lists
	 * them, which is the order it binds them in.
	 *
	 * A class, an interface, or a type literal lists what its own
	 * declarations write, in the order they are written — every member
	 * under a name first, then every member under a symbol, which the
	 * checker binds late — and then what each base has that is not yet
	 * listed, a class's base before an interface's.
	 *
	 * An object literal lists its properties in the order written, one
	 * under a computed key where it stands. A spread splits it: what is
	 * written or spread in last is listed first, and each part before it
	 * adds only the names not yet listed, which is how the checker folds
	 * the parts together from the left.
	 *
	 * The list may hold a name the type does not list, one a spread
	 * leaves behind say, so it orders `#namesOf()` and does not stand in
	 * for it.
	 * @param type The type ID.
	 * @param depth How many bases and spreads remain to follow.
	 * @returns The names, or `null` for a type whose order is not known.
	 */
	#orderedNames(type: number, depth: number): string[] | null {
		if (type === TYPE_NONE || depth === 0) {
			return null;
		}

		const buffer = this.#buffer;
		const reader = this.#reader;

		type = this.#memberHolder(this.#resolved(type));

		const shape = buffer.typeField(type, TY_SHAPE);

		// A type of the library's is listed as its table has it.
		if (
			this.#globalInterface(type) !== null ||
			(this.#boxOffset !== -1 &&
				type >= this.#boxOffset + TYPE_INTRINSIC_COUNT)
		) {
			return null;
		}

		if ((shape & (TYS_ARRAY | TYS_TUPLE)) === TYS_ARRAY) {
			const members = this.#libArrayMembers(
				(shape & TYS_READONLY) !== 0 ? "ReadonlyArray" : "Array",
			);

			return members === null ? null : members.names;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			const members = this.#libMemberNames(type);

			return members === null ? null : members.names;
		}

		if (
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			(shape & (TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS)) === 0
		) {
			return null;
		}

		const handle = buffer.typeField(type, TY_NODE);
		const node = handle === 0 ? 0 : typeNodeAtHandle(reader, handle);

		if (handle !== 0 && reader.kind(node) === N_ObjectExpression) {
			return this.#orderedLiteral(type, node, depth);
		}

		const parts =
			(shape & TYS_ANONYMOUS) === 0 ? this.#declarationsOf(type) : [type];

		if (parts === null) {
			return null;
		}

		// The declarations in the order written, where each has a place.
		const written = parts.slice();

		if (written.every(part => buffer.typeField(part, TY_NODE) !== 0)) {
			const startOf = (part: number): number =>
				reader.start(
					typeNodeAtHandle(reader, buffer.typeField(part, TY_NODE)),
				);

			written.sort((a, b) => startOf(a) - startOf(b));
		}

		const names: string[] = [];

		for (let i = 0; i < written.length; i++) {
			const first = buffer.typeField(written[i], TY_MEMBER_FIRST);
			const count = buffer.typeField(written[i], TY_MEMBER_COUNT);

			for (let member = first; member < first + count; member++) {
				if (
					(buffer.memberField(member, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
					0
				) {
					continue;
				}

				const name = buffer.string(buffer.memberField(member, TM_NAME));

				if (names.indexOf(name) === -1) {
					names.push(name);
				}
			}
		}

		for (let i = 0; i < written.length; i++) {
			const unrecorded = this.#unrecordedOf(written[i]);

			if (unrecorded === null) {
				return null;
			}

			for (let j = 0; j < unrecorded.names.length; j++) {
				if (names.indexOf(unrecorded.names[j]) === -1) {
					names.push(unrecorded.names[j]);
				}
			}
		}

		// A class's base comes before what an interface of its name extends.
		const heritage = written
			.filter(
				part => (buffer.typeField(part, TY_SHAPE) & TYS_CLASS) !== 0,
			)
			.concat(
				written.filter(
					part =>
						(buffer.typeField(part, TY_SHAPE) & TYS_CLASS) === 0,
				),
			);

		for (let i = 0; i < heritage.length; i++) {
			const bases = this.#basesOf(heritage[i]);

			if (bases === null) {
				return null;
			}

			for (let j = 0; j < bases.length; j++) {
				const inherited = this.#orderedNames(bases[j], depth - 1);

				if (inherited === null) {
					return null;
				}

				for (let k = 0; k < inherited.length; k++) {
					if (names.indexOf(inherited[k]) === -1) {
						names.push(inherited[k]);
					}
				}
			}
		}

		return names;
	}

	/**
	 * What a record's declaration writes that the record leaves out, read
	 * once: nothing for a record that leaves nothing out.
	 * @param type The record's type ID.
	 * @returns What it leaves out, or `null` where that is not known.
	 */
	#unrecordedOf(type: number): Unrecorded | null {
		if ((this.#buffer.typeField(type, TY_SHAPE) & TYS_INEXACT) === 0) {
			return NOTHING_UNRECORDED;
		}

		let unrecorded = this.#unrecorded.get(type);

		if (unrecorded === undefined) {
			unrecorded = this.#readUnrecorded(type);
			this.#unrecorded.set(type, unrecorded);
		}

		return unrecorded;
	}

	/**
	 * `#orderedNames()`, for an object literal.
	 * @param type The literal's type ID.
	 * @param node The `ObjectExpression` node's index.
	 * @param depth How many bases and spreads remain to follow.
	 * @returns The names, or `null` where a spread's order is not known.
	 */
	#orderedLiteral(
		type: number,
		node: number,
		depth: number,
	): string[] | null {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const unrecorded = this.#unrecordedOf(type);

		if (unrecorded === null) {
			return null;
		}

		// The name each property is listed by, by where it is written.
		const at = new Map<number, string>();
		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);

		for (let member = first; member < first + count; member++) {
			const handle = buffer.memberField(member, TM_NODE);

			if (
				(buffer.memberField(member, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
				0
			) {
				continue;
			}

			if (handle === 0) {
				return null;
			}

			at.set(
				reader.start(typeNodeAtHandle(reader, handle)),
				buffer.string(buffer.memberField(member, TM_NAME)),
			);
		}

		if (unrecorded.positions !== null) {
			for (let i = 0; i < unrecorded.names.length; i++) {
				at.set(unrecorded.positions[i], unrecorded.names[i]);
			}
		} else if (unrecorded.names.length !== 0) {
			return null;
		}

		const properties = reader.field(node, NODE_A);
		const size = reader.listSize(properties);
		const segments: string[][] = [[]];
		let spreads = 0;

		for (let i = 0; i < size; i++) {
			const property = reader.listItem(properties, i);

			if (reader.kind(property) !== N_SpreadElement) {
				const name = at.get(reader.start(property));

				if (name !== undefined) {
					segments[segments.length - 1].push(name);
				}

				continue;
			}

			const parts: number[] = [];
			const objects: number[] = [];

			if (
				spreads >= unrecorded.spreads.length ||
				!this.#flatten(
					unrecorded.spreads[spreads++],
					parts,
					LOOKUP_DEPTH,
				)
			) {
				return null;
			}

			for (let j = 0; j < parts.length; j++) {
				const flags = buffer.typeField(
					this.#resolved(parts[j]),
					TY_FLAGS,
				);

				if (flags !== TYF_UNDEFINED && flags !== TYF_NULL) {
					objects.push(parts[j]);
				}
			}

			// A spread of a union of objects makes the literal a union.
			if (objects.length > 1) {
				return null;
			}

			if (objects.length === 1) {
				const copied = this.#spreadOf(objects[0], depth, []);
				const ordered = this.#orderedNames(objects[0], depth - 1);

				if (copied === null || ordered === null) {
					return null;
				}

				segments.push(
					ordered.filter(name => copied.names.indexOf(name) !== -1),
				);
			}

			segments.push([]);
		}

		const names: string[] = [];

		for (let i = segments.length - 1; i >= 0; i--) {
			for (let j = 0; j < segments[i].length; j++) {
				if (names.indexOf(segments[i][j]) === -1) {
					names.push(segments[i][j]);
				}
			}
		}

		return names;
	}

	/**
	 * The names of the members a structure holds, a name once.
	 * @param structure The structure.
	 * @param hidden The `TMF_*` flags of the members to leave out.
	 * @returns The names, in the order declared.
	 */
	#namesOf(structure: Structure, hidden: number): string[] {
		const buffer = this.#buffer;
		const records = structure.records;
		const names: string[] = [];

		for (let i = 0; i < records.length; i++) {
			const first = buffer.typeField(records[i], TY_MEMBER_FIRST);
			const count = buffer.typeField(records[i], TY_MEMBER_COUNT);

			for (let member = first; member < first + count; member++) {
				if (
					(buffer.memberField(member, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER | hidden)) !==
					0
				) {
					continue;
				}

				const name = buffer.string(buffer.memberField(member, TM_NAME));

				// A getter and its setter, or a member a base declares too.
				if (names.indexOf(name) === -1) {
					names.push(name);
				}
			}
		}

		for (let i = 0; i < structure.names.length; i++) {
			if (names.indexOf(structure.names[i]) === -1) {
				names.push(structure.names[i]);
			}
		}

		return names;
	}

	/**
	 * The names of a union's properties: those every constituent has.
	 *
	 * The checker finds a name in a constituent in more ways than its
	 * list of members: through an index signature, among the members
	 * every object has and every function has, and, for an object
	 * literal, as a member it lacks and is given. Each is followed here.
	 * A union with `undefined`, `null`, or `void` in it has no
	 * properties at all.
	 *
	 * The checker lists the names of its first constituent that has no
	 * index signature. It reads the built-in primitives first, `string`
	 * before `number`, and after them which is first is its own affair.
	 * So where no primitive settles it, a list is given only if it comes
	 * out the same whichever is first: where every name the constituents
	 * share is one each such constituent declares.
	 *
	 * A private or protected member is the union's only where every
	 * constituent has it from the one declaration, as a class and its
	 * subclass do.
	 * @param union The union's type ID, resolved.
	 * @returns The names, or `null` when a constituent is nothing this
	 *      reads, and when the list turns on the constituents' order.
	 */
	#unionNames(union: number): string[] | null {
		const buffer = this.#buffer;
		const parts: number[] = [];
		const found: UnionPart[] = [];

		if (!this.#flatten(union, parts, LOOKUP_DEPTH)) {
			return null;
		}

		for (let i = 0; i < parts.length; i++) {
			const flags = buffer.typeField(this.#resolved(parts[i]), TY_FLAGS);

			// Nothing is a property of `undefined`, so of the union.
			if (
				flags !== 0 &&
				(flags & ~(TYF_UNDEFINED | TYF_NULL | TYF_VOID)) === 0
			) {
				return [];
			}
		}

		// Filled by the same pass over the program that finds what is apart.
		this.#isDeclaredApart(TYPE_NONE);

		// What every object has, and every function, is the library's.
		if (
			this.#declaredNames.has("Object") ||
			this.#declaredNames.has("Function") ||
			this.#addedTo("Object").length !== 0 ||
			this.#addedTo("Function").length !== 0
		) {
			return null;
		}

		for (let i = 0; i < parts.length; i++) {
			const part = this.#unionPart(parts[i]);

			if (part === null) {
				return null;
			}

			found.push(part);
		}

		const shared = this.#sharedNames(found);

		if (shared === null) {
			return null;
		}

		return shared.filter(name => {
			const first = this.#findMember(parts[0], name, LOOKUP_DEPTH);
			let hidden = false;
			let one = true;

			for (let i = 0; i < parts.length; i++) {
				const member = this.#findMember(parts[i], name, LOOKUP_DEPTH);

				// A member of the library's is no class's private one.
				hidden ||=
					member !== -1 &&
					(buffer.memberField(member, TM_FLAGS) &
						(TMF_PRIVATE | TMF_PROTECTED)) !==
						0;
				one &&= member === first;
			}

			return one || !hidden;
		});
	}

	/**
	 * The names the checker lists for a union of constituents.
	 * @param found What each constituent brings.
	 * @returns The names, or `null` when the list turns on the
	 *      constituents' order.
	 */
	#sharedNames(found: UnionPart[]): string[] | null {
		/*
		 * The checker reads its constituents in the order it made them,
		 * up to the first with no index signature. The built-in
		 * primitives it made first of all, in one order always.
		 */
		const first = found
			.filter(part => part.rank !== -1)
			.sort((a, b) => a.rank - b.rank);
		const rest = found.filter(part => part.rank === -1);
		const candidates: string[] = [];
		let settled = false;

		for (let i = 0; i < first.length && !settled; i++) {
			for (let j = 0; j < first[i].names.length; j++) {
				candidates.push(first[i].names[j]);
			}

			settled = first[i].indexes === 0;
		}

		const known = candidates.length;

		for (let i = 0; i < rest.length && !settled; i++) {
			for (let j = 0; j < rest[i].names.length; j++) {
				candidates.push(rest[i].names[j]);
			}
		}

		const shared: string[] = [];
		const early: string[] = [];

		for (let i = 0; i < candidates.length; i++) {
			const name = candidates[i];
			let every = shared.indexOf(name) === -1;

			for (let k = 0; k < found.length && every; k++) {
				every = this.#unionPartHas(found[k], name);
			}

			if (every) {
				shared.push(name);

				if (i < known) {
					early.push(name);
				}
			}
		}

		/*
		 * Past the primitives, any constituent with no index signature
		 * may be where the checker stops. The list is the same wherever
		 * that is only when each such constituent declares every name.
		 */
		for (let i = 0; i < rest.length && !settled; i++) {
			if (rest[i].indexes !== 0) {
				continue;
			}

			for (let j = 0; j < shared.length; j++) {
				if (
					early.indexOf(shared[j]) === -1 &&
					rest[i].names.indexOf(shared[j]) === -1
				) {
					return null;
				}
			}
		}

		return shared;
	}

	/**
	 * What a constituent of a union brings to the union's properties.
	 * @param type The constituent's type ID.
	 * @returns What it declares and what else a name is found by, or
	 *      `null` for a type this cannot say that of: an intersection, a
	 *      type parameter, an enum, a tuple, a function that is not
	 *      written as a function type, an object literal that spreads,
	 *      and any type whose structure is not all known.
	 */
	#unionPart(type: number): UnionPart | null {
		const buffer = this.#buffer;
		const resolved = this.#resolved(type);
		const handle = buffer.typeField(resolved, TY_NODE);
		const kind =
			handle === 0
				? 0
				: this.#reader.kind(typeNodeAtHandle(this.#reader, handle));

		/*
		 * A function written as a type declares nothing, and has what
		 * the library's `Function` has. One written as a value may have
		 * had properties assigned to it.
		 */
		if (this.#isSignature(resolved)) {
			const callable = this.#libArrayMembers("Function");

			return kind === N_TSFunctionType && callable !== null
				? {
						names: [],
						indexes: 0,
						inherited: callable.names,
						open: false,
						rank: -1,
					}
				: null;
		}

		const structure = this.#structure(type);

		if (structure === null) {
			return null;
		}

		const signatures = this.#indexesOf(structure);
		let indexes = structure.libIndexes;
		let open = false;

		for (let i = 0; i < signatures.length; i++) {
			const key = signatures[i].keyTypeId;

			if (key === TYPE_STRING) {
				indexes |= TMF_INDEX_STRING;
			} else if (key === TYPE_NUMBER) {
				indexes |= TMF_INDEX_NUMBER;
			} else if (key === TYPE_SYMBOL) {
				// A symbol is no name, but the type has an index signature.
				indexes |= TMF_INDEX_SYMBOL;
			} else {
				// A pattern, which a name would have to be matched against.
				return null;
			}
		}

		// An object literal is given, as `undefined`, any member it lacks.
		if (kind === N_ObjectExpression) {
			const unrecorded = this.#unrecorded.get(resolved);

			if (unrecorded !== undefined && unrecorded !== null) {
				if (unrecorded.spreads.length !== 0) {
					return null;
				}
			}

			open = true;
		}

		return {
			names: this.#namesOf(structure, 0),
			indexes,
			inherited: [],
			open,
			rank: UNION_RANKS.indexOf(buffer.typeField(resolved, TY_FLAGS)),
		};
	}

	/**
	 * Whether the checker finds a name in a constituent of a union.
	 * @param part The constituent.
	 * @param name The name.
	 * @returns `true` when it is declared there or found another way.
	 */
	#unionPartHas(part: UnionPart, name: string): boolean {
		if (
			part.open ||
			part.names.indexOf(name) !== -1 ||
			part.inherited.indexOf(name) !== -1 ||
			OBJECT_MEMBER_NAMES.has(name)
		) {
			return true;
		}

		// A member under a symbol is read through no index signature.
		if (name.startsWith("[Symbol.")) {
			return false;
		}

		return (
			(part.indexes & TMF_INDEX_STRING) !== 0 ||
			((part.indexes & TMF_INDEX_NUMBER) !== 0 &&
				String(Number(name)) === name)
		);
	}

	/**
	 * The types a node's type extends.
	 * @param node The node index or reference.
	 * @returns The base types' IDs, or `null` when the type is no class
	 *      or interface whose heritage is known.
	 */
	getBaseTypeIds(node: TNode | NodeRef): number[] | null {
		return this.baseTypeIdsById(this.getTypeId(node));
	}

	/**
	 * The types a class or an interface extends, as a `ts.TypeChecker`'s
	 * `getBaseTypes()` lists them: the class a class extends, and each
	 * interface an interface extends, in the order written. What a class
	 * `implements` is not among them.
	 *
	 * Each is as the walk recorded it: the record of a class of this
	 * file, or a reference — `Base<string>`, the standard library's
	 * `Error`, a name imported from another file — which
	 * `typeNameById()`, `typeOriginById()`, and `typeArgumentIdsById()`
	 * read. Asking again of a base walks up the chain, and ends at a
	 * class or an interface of the standard library that extends nothing,
	 * as `Error` does.
	 *
	 * A class whose `extends` is an expression, `extends mixin(Base)`,
	 * answers with the instance type of the class the walk typed the
	 * expression as. A class and an interface of one name in one scope
	 * are one type: the class's base comes first, then the interface's.
	 *
	 * A class or an interface that extends nothing answers with an empty
	 * list. A type of the standard library answers with a reference to
	 * each type it extends there, `Error` for `TypeError`, made beside
	 * the buffer. `null` is "no idea": a type that is neither, a class
	 * whose `extends` is an expression the walk has no class for, a name
	 * with a declaration whose scope is not known beside another, and a
	 * type of the standard library that extends one with type arguments.
	 * @param type The type ID.
	 * @returns The base types' IDs, or `null` when the type is no class
	 *      or interface whose heritage is known.
	 */
	baseTypeIdsById(type: number): number[] | null {
		if (type === TYPE_NONE) {
			return null;
		}

		const buffer = this.#buffer;

		type = this.resolveTypeId(type);

		const shape = buffer.typeField(type, TY_SHAPE);

		if ((shape & TYS_REFERENCE) !== 0) {
			return this.#libBases(type);
		}

		if (
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			(shape & (TYS_CLASS | TYS_INTERFACE)) === 0
		) {
			return null;
		}

		const parts = this.#declarationsOf(type);

		if (parts === null) {
			return null;
		}

		const bases: number[] = [];

		for (let i = 0; i < parts.length; i++) {
			const own = this.#basesOf(parts[i]);

			if (own === null) {
				return null;
			}

			for (let j = 0; j < own.length; j++) {
				bases.push(own[j]);
			}
		}

		/*
		 * A base written as an alias of a named type is that type:
		 * `_Worker` of `type _Worker = Worker` is `Worker`. One with
		 * type arguments would have them stand in the alias's own. An
		 * alias of a name with type arguments, `Box<string>`, is the
		 * name the checker keeps for what that makes.
		 */
		for (let i = 0; i < bases.length; i++) {
			for (let hops = 0; hops < LOOKUP_DEPTH; hops++) {
				const next = this.#hop(bases[i]);

				if (
					next === bases[i] ||
					(buffer.typeField(next, TY_SHAPE) & TYS_REFERENCE) === 0
				) {
					break;
				}

				if (buffer.typeField(next, TY_DATA0) !== 0) {
					break;
				}

				if (buffer.typeField(bases[i], TY_DATA0) !== 0) {
					return null;
				}

				bases[i] = next;
			}
		}

		/*
		 * A base written as a name the walk followed to something that is
		 * no object type — an alias of a conditional type, a qualified
		 * name it read past — may be no base at all to the checker.
		 */
		for (let i = 0; i < bases.length; i++) {
			const base = this.resolveTypeId(bases[i]);
			const baseShape = buffer.typeField(base, TY_SHAPE);

			if (
				(baseShape & TYS_REFERENCE) === 0 &&
				(buffer.typeField(base, TY_FLAGS) !== TYF_OBJECT ||
					(baseShape &
						(TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS)) ===
						0)
			) {
				return null;
			}
		}

		return bases;
	}

	/**
	 * A type the standard library writes as a type argument, as a type
	 * of this buffer: an intrinsic type, which has one ID everywhere; a
	 * type parameter, by its name; and a name the library declares, with
	 * no type arguments of its own.
	 * @param type The type's ID in the library's buffer.
	 * @returns The type's ID here, or `TYPE_NONE` for any other.
	 */
	#libWritten(type: number): number {
		if (type < TYPE_INTRINSIC_COUNT) {
			return type;
		}

		const library = libTypes();
		const reader = library.reader;
		const symbol = reader.typeField(type, TY_SYMBOL);
		const name =
			symbol === 0
				? ""
				: reader.string(reader.symbolField(symbol - 1, SY_NAME));

		if (name === "") {
			return TYPE_NONE;
		}

		if (reader.typeField(type, TY_FLAGS) === TYF_TYPE_PARAMETER) {
			return this.#buffer.libTypeParameter(name);
		}

		return (reader.typeField(type, TY_SHAPE) & TYS_REFERENCE) !== 0 &&
			reader.typeField(type, TY_DATA0) === 0 &&
			library.exportOf(name) !== -1
			? this.#buffer.libReference(name)
			: TYPE_NONE;
	}

	/**
	 * The types a class or an interface of the standard library extends.
	 * A base of the library's own has no ID in the file's buffer, so each
	 * is a reference made beside it, which names the base and is read as
	 * any reference to a type of the library's is.
	 * @param type The ID of a reference to the class or interface.
	 * @returns The bases' type IDs, or `null` for a name that is not the
	 *      library's, and for a type that extends one with a type
	 *      argument `#libWritten()` does not write out.
	 */
	#libBases(type: number): number[] | null {
		const declared = this.#libRecord(type);

		if (declared === TYPE_NONE) {
			return null;
		}

		const library = libTypes();
		const reader = library.reader;
		const written = reader.listItems(reader.typeField(declared, TY_DATA0));
		const bases: number[] = [];

		for (let i = 0; i < written.length; i++) {
			const symbol = reader.typeField(written[i], TY_SYMBOL);
			const name =
				symbol === 0
					? ""
					: reader.string(reader.symbolField(symbol - 1, SY_NAME));
			const entry = library.exportOf(name);

			// The base has to be the one the library declares by that name.
			if (
				entry === -1 ||
				reader.exportField(entry, EX_TYPE) !==
					library.recordOf(symbol - 1)
			) {
				return null;
			}

			const args = reader.listItems(
				reader.typeField(written[i], TY_DATA0),
			);

			if (args.length === 0) {
				bases.push(this.#buffer.libReference(name));
				continue;
			}

			/*
			 * An array is a type of its own shape, which no name makes
			 * here: it is made of an array the library's buffer holds.
			 */
			if (name === "Array" || name === "ReadonlyArray") {
				const array = this.#libArray(
					this.#libMounted(args[0]),
					name === "ReadonlyArray",
				);

				if (array === TYPE_NONE) {
					return null;
				}

				bases.push(array);
				continue;
			}

			/*
			 * Type arguments are written as the declaration has them, in
			 * its own type parameters: `IteratorObject<T, TReturn, TNext>`
			 * for a `Generator`, whatever it is a generator of.
			 */
			let named = true;

			for (let j = 0; j < args.length && named; j++) {
				args[j] = this.#libWritten(args[j]);
				named = args[j] !== TYPE_NONE;
			}

			// An argument that is more than a name is the library's as well.
			bases.push(
				named
					? this.#buffer.libReferenceTo(name, args)
					: this.#libMounted(written[i]),
			);
		}

		return bases;
	}

	/**
	 * An array of some type, made from one the library's buffer holds.
	 * @param element The element's type ID here.
	 * @param fixed Whether it is a `readonly` array.
	 * @returns The array's type ID, `TYPE_NONE` where the library's
	 *      buffer holds no array to make it from.
	 */
	#libArray(element: number, fixed: boolean): number {
		const buffer = this.#buffer;
		const reader = libTypes().reader;
		const shape = TYS_REFERENCE | TYS_ARRAY | (fixed ? TYS_READONLY : 0);

		for (let type = TYPE_INTRINSIC_COUNT; type < reader.typeCount; type++) {
			if (reader.typeField(type, TY_SHAPE) === shape) {
				return buffer.derived(this.#libMounted(type), [element], 0);
			}
		}

		return TYPE_NONE;
	}

	/**
	 * The ID here of a type of the standard library's buffer, which is
	 * mounted beside this one the first time one is asked for.
	 * @param type The type's ID in the library's buffer.
	 * @returns Its ID here.
	 */
	#libMounted(type: number): number {
		if (this.#libOffset === -1) {
			this.#libOffset = this.#buffer.mount(libTypes().reader, true);
		}

		return type < TYPE_INTRINSIC_COUNT ? type : type + this.#libOffset;
	}

	/**
	 * Whether one of the records that make a type is written between two
	 * declarations of another: a class between two declarations of an
	 * interface, which are one record. The checker lists the members in
	 * the order of the declarations, and a record's are together.
	 * @param parts The records' type IDs.
	 * @returns `true` when the records' order is not the declarations'.
	 */
	#isInterleaved(parts: number[]): boolean {
		if (parts.length < 2) {
			return false;
		}

		const reader = this.#reader;
		const buffer = this.#buffer;
		const starts: number[] = [];
		const ends: number[] = [];

		for (let i = 0; i < parts.length; i++) {
			const handle = buffer.typeField(parts[i], TY_NODE);
			const nodes =
				this.#interfaceNodes.get(parts[i]) ??
				(handle === 0 ? [] : [typeNodeAtHandle(reader, handle)]);
			let start = -1;
			let end = -1;

			for (let j = 0; j < nodes.length; j++) {
				const at = reader.start(nodes[j]);

				start = start === -1 || at < start ? at : start;
				end = at > end ? at : end;
			}

			starts.push(start);
			ends.push(end);
		}

		for (let i = 0; i < parts.length; i++) {
			for (let j = 0; j < parts.length; j++) {
				if (
					i !== j &&
					starts[j] !== -1 &&
					starts[j] > starts[i] &&
					starts[j] < ends[i]
				) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * The records of a class's or an interface's declarations: its one
	 * record, or those of every declaration that makes one type with it.
	 * @param type The class's or interface's type ID.
	 * @returns The records, the class's first, or `null` when another
	 *      declaration of the name may add to the type from elsewhere.
	 */
	#declarationsOf(type: number): number[] | null {
		const records = this.#declarationsIn().get(type);

		return records === undefined ? [type] : records;
	}

	/**
	 * The bases one record of a class or an interface extends: those it
	 * lists, and for a class whose `extends` the walk could not name,
	 * the instance type of the class it typed the expression as.
	 * @param type The record's type ID.
	 * @returns The bases' type IDs, or `null` when the class extends
	 *      something the walk has no class for.
	 */
	#basesOf(type: number): number[] | null {
		const buffer = this.#buffer;
		const bases = buffer.listItems(buffer.typeField(type, TY_DATA0));

		if (
			(buffer.typeField(type, TY_SHAPE) & TYS_CLASS) === 0 ||
			this.#hasEveryBase(type, bases.length)
		) {
			return bases;
		}

		const handle = buffer.typeField(type, TY_NODE);

		// A class read from another file's buffer has no node to ask.
		if (handle === 0) {
			return null;
		}

		const reader = this.#reader;
		const constructed = this.resolveTypeId(
			buffer.typeOfNode(
				typeNodeHandle(
					reader,
					reader.field(typeNodeAtHandle(reader, handle), NODE_B),
				),
			),
		);
		const instance = buffer.typeField(constructed, TY_DATA1);

		if (
			(buffer.typeField(constructed, TY_SHAPE) & TYS_CONSTRUCTOR) === 0 ||
			(buffer.typeField(instance, TY_SHAPE) & TYS_CLASS) === 0
		) {
			return null;
		}

		bases.push(instance);

		return bases;
	}

	/**
	 * The record the standard library's buffer holds for a class or an
	 * interface a reference names.
	 * @param type The reference's type ID.
	 * @returns The record's type ID in the library's buffer, or
	 *      `TYPE_NONE` for a name that is not the library's, one the
	 *      library's buffer has no class or interface for, and one this
	 *      file declares more of.
	 */
	#libRecord(type: number): number {
		const buffer = this.#buffer;
		const symbol = buffer.typeField(type, TY_SYMBOL);

		if (
			symbol === 0 ||
			buffer.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB ||
			(buffer.typeField(type, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE)) !== 0
		) {
			return TYPE_NONE;
		}

		const name = buffer.string(buffer.symbolField(symbol - 1, SY_NAME));

		// Filled by the same pass over the program that finds what is apart.
		this.#isDeclaredApart(type);

		if (this.#declaredNames.has(name)) {
			return TYPE_NONE;
		}

		const library = libTypes();
		const entry = library.exportOf(name);

		// A name the library does not declare at its top may be inside.
		const declared =
			entry === -1
				? (wholeNestedLibTypes().get(name) ?? TYPE_NONE)
				: library.reader.exportField(entry, EX_TYPE);

		return declared !== TYPE_NONE &&
			(library.reader.typeField(declared, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) !==
				0
			? declared
			: TYPE_NONE;
	}

	/**
	 * The names of the members a record of the library's declares under
	 * a well-known symbol. The list beside the buffer has them by the
	 * record's name, for a name the library declares at its top; a
	 * record inside a namespace is read off its own `TP_EXTRA` list,
	 * since two namespaces may declare one name.
	 * @param record The record's type ID in the library's buffer.
	 * @returns The names, or `null` for a record that leaves out
	 *      something else as well.
	 */
	#libSymbolNames(record: number): readonly string[] | null {
		const library = libTypes();
		const reader = library.reader;
		const symbol = reader.typeField(record, TY_SYMBOL);

		if (symbol === 0) {
			return null;
		}

		const name = reader.string(reader.symbolField(symbol - 1, SY_NAME));
		const entry = library.exportOf(name);

		if (entry !== -1 && reader.exportField(entry, EX_TYPE) === record) {
			return libSymbolMembers(name);
		}

		const extra = reader.extraMembers(record);
		const size = reader.listCount(extra);
		const names: string[] = [];

		if (size === 0 || reader.listItem(extra, 0) !== 1) {
			return null;
		}

		for (let at = 1; at < size; at += MEMBER_WORDS) {
			if ((reader.listItem(extra, at + TM_FLAGS) & TMF_SYMBOL) === 0) {
				return null;
			}

			names.push(reader.string(reader.listItem(extra, at + TM_NAME)));
		}

		return names;
	}

	/**
	 * The index signatures of a node's type.
	 * @param node The node index or reference.
	 * @returns The signatures, or `null` when the type's structure is not
	 *      all known.
	 */
	getIndexSignatures(node: TNode | NodeRef): IndexSignature[] | null {
		return this.indexSignaturesById(this.getTypeId(node));
	}

	/**
	 * The index signatures of a type, as a `ts.TypeChecker`'s
	 * `getIndexInfosOfType()` lists them: `[key: string]: T` and
	 * `[index: number]: T`, those the type declares and those of each
	 * type it extends. A signature a type declares hides one for the
	 * same key further up.
	 *
	 * An array is read by number: `string[]` answers with one signature
	 * from `number` to `string`, marked readonly for a `readonly
	 * string[]`.
	 *
	 * An object type with none answers with an empty list. `null` is "no
	 * idea", on the terms `propertyNamesById()` keeps: the whole
	 * structure has to be in the buffer. A signature keyed by anything
	 * but `string` or `number` — a symbol, a template pattern — is not
	 * recorded, and a type that declares one answers `null`, as a tuple
	 * does.
	 * @param type The type ID.
	 * @returns The signatures, or `null` when the type's structure is not
	 *      all known.
	 */
	indexSignaturesById(type: number): IndexSignature[] | null {
		const buffer = this.#buffer;
		const apparent = this.#apparent(type);

		if (this.isArrayById(apparent)) {
			const element = buffer.typeField(apparent, TY_DATA0);

			/*
			 * An array literal typed by what is around it has elements of
			 * the type it is given there, which may be narrower than what
			 * the walk made of them: `"a" | "b"` and not `string`.
			 */
			const given =
				buffer.typeField(apparent, TY_NODE) !== 0 &&
				!this.#isWritten(apparent) &&
				!this.#isFreeLiteral(apparent);

			return [
				{
					keyTypeId: TYPE_NUMBER,
					typeId:
						buffer.listCount(element) > 0 && !given
							? buffer.listItem(element, 0)
							: TYPE_NONE,
					readonly:
						(buffer.typeField(apparent, TY_SHAPE) &
							TYS_READONLY) !==
						0,
				},
			];
		}

		// A function's members are no index signature of the type's.
		const structure = this.#structure(type, true);

		// An index signature of the library's has a type with no ID here.
		return structure === null || structure.libIndexes !== 0
			? null
			: this.#indexesOf(structure);
	}

	/**
	 * The index signatures a structure holds, one for a key.
	 * @param structure The structure.
	 * @returns The signatures, nearest first.
	 */
	#indexesOf(structure: Structure): IndexSignature[] {
		const buffer = this.#buffer;
		const records = structure.records;
		const signatures: IndexSignature[] = [];
		let keys = 0;

		for (let i = 0; i < records.length; i++) {
			const first = buffer.typeField(records[i], TY_MEMBER_FIRST);
			const count = buffer.typeField(records[i], TY_MEMBER_COUNT);
			let declared = 0;

			for (let member = first; member < first + count; member++) {
				const flags = buffer.memberField(member, TM_FLAGS);
				const key = flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER);

				// One a nearer type declares for the same key hides this one.
				if (key === 0 || (keys & key) !== 0) {
					continue;
				}

				declared |= key;
				signatures.push({
					keyTypeId:
						key === TMF_INDEX_STRING ? TYPE_STRING : TYPE_NUMBER,
					typeId: this.#mapped(
						buffer.memberField(member, TM_TYPE),
						structure.maps[i],
					),
					readonly: (flags & TMF_READONLY) !== 0,
				});
			}

			keys |= declared;
		}

		for (let i = 0; i < structure.indexes.length; i++) {
			const extra = structure.indexes[i];
			let hidden = false;

			// One a nearer type declares for the same key hides this one.
			for (let j = 0; j < signatures.length; j++) {
				hidden ||= signatures[j].keyTypeId === extra.keyTypeId;
			}

			if (!hidden) {
				signatures.push(extra);
			}
		}

		return signatures;
	}

	/**
	 * The type arguments of a node's type.
	 * @param node The node index or reference.
	 * @returns The arguments' type IDs, or `null` when the type is not a
	 *      reference whose arguments are known.
	 */
	getTypeArgumentIds(node: TNode | NodeRef): number[] | null {
		return this.typeArgumentIdsById(this.getTypeId(node));
	}

	/**
	 * The type arguments of a type, as a `ts.TypeChecker`'s
	 * `getTypeArguments()` lists them: the `string` and `number` of a
	 * `Map<string, number>`, the element of an array, the elements of a
	 * tuple. An alias is seen through, so a value typed
	 * `type Ids = Set<number>` answers with `number`.
	 *
	 * They are the arguments the program wrote, or the walk worked out
	 * for a call — `TYPE_NONE` in the place of one it could not — with
	 * the default of each type parameter the reference leaves out, so
	 * that there is one for each type parameter of the class or interface
	 * named: `Box` for `interface Box<T = string>` answers `string`.
	 * The type parameters are those of a declaration of this file, of
	 * a file whose buffer `inferTypes()` was given, or of the standard
	 * library. A class or an interface declared inside a generic
	 * function or class takes that one's type parameters first, as it
	 * does to the checker: `[T, string]` for the `Box<string>` of a
	 * `class Box<U>` in `function f<T>()`.
	 *
	 * A tuple answers with one argument for each element: an optional
	 * element's type with `undefined` added, and for a rest element the
	 * type of each of the elements it stands for. An array or a tuple
	 * the walk made of an array literal answers where nothing around the
	 * literal gives it a type — the initializer of a variable declared
	 * with no annotation, or the operand of `as const`.
	 *
	 * A class or an interface that takes no type parameters answers with
	 * an empty list. `null` is "no idea": a type parameter left out that
	 * has no default, or one whose default this cannot write out; a name
	 * declared in a file no buffer was given for, which may be an alias
	 * of anything; a generic alias this file has not settled; a
	 * declaration inside a function expression or an arrow function,
	 * which may take type parameters from what types the function; an
	 * array literal typed by what is around it, or of elements nothing
	 * is known of; and a type that is no reference at all.
	 * @param type The type ID.
	 * @returns The arguments' type IDs, or `null` when the type is not a
	 *      reference whose arguments are known.
	 */
	typeArgumentIdsById(type: number): number[] | null {
		if (type === TYPE_NONE) {
			return null;
		}

		const buffer = this.#buffer;

		// An alias is followed to the reference or the tuple it stands for.
		for (let hop = 0; hop < LOOKUP_DEPTH; hop++) {
			const shape = buffer.typeField(type, TY_SHAPE);

			if ((shape & TYS_TUPLE) !== 0) {
				return this.#isWritten(type) || this.#isFreeLiteral(type)
					? this.#tupleArguments(type)
					: null;
			}

			if ((shape & TYS_REFERENCE) === 0) {
				// A class or an interface named with no reference between.
				return (shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
					buffer.typeParameters(type) === 0 &&
					this.#outerParametersOf(type)?.length === 0
					? this.#declaredArguments(type, [])
					: null;
			}

			const args = buffer.listItems(buffer.typeField(type, TY_DATA0));

			if ((shape & TYS_ARRAY) !== 0) {
				// Elements nothing is known of are no claim about the array.
				return args.length === 1 &&
					(this.#isWritten(type) ||
						(args[0] !== TYPE_NONE &&
							args[0] !== TYPE_UNKNOWN &&
							this.#isFreeLiteral(type)))
					? args
					: null;
			}

			const next = this.#hop(type);

			if (next === type) {
				// Nothing this file declares: the standard library's, or unknown.
				return this.#libArguments(type, args);
			}

			const nextShape = buffer.typeField(next, TY_SHAPE);

			if (
				(nextShape & (TYS_REFERENCE | TYS_TUPLE)) === 0 &&
				(nextShape & (TYS_CLASS | TYS_INTERFACE)) !== 0
			) {
				return this.#declaredArguments(next, args);
			}

			/*
			 * An alias. What its arguments make of it is the next type
			 * when the walk worked that out, and otherwise it is the
			 * alias's own target, which still mentions its parameters.
			 */
			if (
				args.length !== 0 &&
				buffer.typeField(type, TY_DATA1) === TYPE_NONE
			) {
				return null;
			}

			type = next;
		}

		return null;
	}

	/**
	 * Whether an array or a tuple type is one the program wrote as a
	 * type, and not one the walk made of an array literal. A literal is
	 * typed by what is around it as much as by what is in it — the
	 * checker reads `["a", 1]` as an array or as a tuple, of literal
	 * types or of widened ones, depending on where it is written — so
	 * what the walk made of one is a claim about its arguments only
	 * where `#isFreeLiteral()` says nothing is around it.
	 * @param type The array's or tuple's type ID.
	 * @returns `true` for a type read from a type annotation.
	 */
	#isWritten(type: number): boolean {
		const handle = this.#buffer.typeField(type, TY_NODE);

		return (
			handle !== 0 &&
			this.#reader.kind(typeNodeAtHandle(this.#reader, handle)) !==
				N_ArrayExpression
		);
	}

	/**
	 * Whether an array or a tuple type was made of an array literal that
	 * nothing around gives a type to, so that the checker reads it by
	 * what is in it too: the initializer of a variable declared with no
	 * annotation, the operand of `as const`, or an element of either.
	 * @param type The array's or tuple's type ID.
	 * @returns `true` for a type made of such a literal.
	 */
	#isFreeLiteral(type: number): boolean {
		let free = this.#freeLiterals;

		if (free === null) {
			const reader = this.#reader;
			const found = new Set<number>();
			const held = this.#heldConstants;

			/**
			 * Adds a literal a variable holds under `as const`, and every
			 * literal that is an element of it.
			 * @param node The node index, `0` for a hole.
			 */
			const hold = (node: number): void => {
				if (node === 0 || reader.kind(node) !== N_ArrayExpression) {
					return;
				}

				const elements = reader.field(node, NODE_A);
				const size = reader.listSize(elements);

				held.add(typeNodeHandle(reader, node));

				for (let i = 0; i < size; i++) {
					hold(reader.listItem(elements, i));
				}
			};

			/**
			 * Adds a literal, and every literal that is an element of it.
			 * @param node The node index, `0` for a hole.
			 */
			const add = (node: number): void => {
				if (node === 0 || reader.kind(node) !== N_ArrayExpression) {
					return;
				}

				const elements = reader.field(node, NODE_A);
				const size = reader.listSize(elements);

				found.add(typeNodeHandle(reader, node));

				for (let i = 0; i < size; i++) {
					add(reader.listItem(elements, i));
				}
			};

			for (let node = 1; node < reader.nodeCount; node++) {
				const kind = reader.kind(node);

				if (kind === N_VariableDeclarator) {
					const id = reader.field(node, NODE_A);

					if (
						reader.kind(id) === N_Identifier &&
						reader.field(id, NODE_B) === 0
					) {
						const value = reader.field(node, NODE_B);

						add(value);

						if (
							value !== 0 &&
							reader.kind(value) === N_TSAsExpression
						) {
							const written = reader.field(value, NODE_B);

							if (
								reader.kind(written) === N_TSTypeReference &&
								reader.text(reader.field(written, NODE_A)) ===
									"const"
							) {
								hold(reader.field(value, NODE_A));
							}
						}

						// An object literal too, itself and no deeper.
						if (
							value !== 0 &&
							reader.kind(value) === N_ObjectExpression
						) {
							found.add(typeNodeHandle(reader, value));
						}
					}
				} else if (
					kind === N_TSAsExpression ||
					kind === N_TSTypeAssertion
				) {
					const asserted = kind === N_TSAsExpression;
					const written = reader.field(
						node,
						asserted ? NODE_B : NODE_A,
					);

					if (
						reader.kind(written) === N_TSTypeReference &&
						reader.text(reader.field(written, NODE_A)) === "const"
					) {
						add(reader.field(node, asserted ? NODE_A : NODE_B));
					}
				}
			}

			free = found;
			this.#freeLiterals = found;
		}

		return free.has(this.#buffer.typeField(type, TY_NODE));
	}

	/**
	 * The type of a member a tuple declares itself: the element at a
	 * position before any rest element, with `undefined` beside an
	 * optional one, and `length`: a `number` where a rest element
	 * makes it one, and otherwise a number literal for each size the
	 * tuple can have, `2` for `[a, b]` and `1 | 2` for `[a, b?]`.
	 * @param type The tuple's type ID.
	 * @param name `length`, or a name a number is written as.
	 * @returns The member's type ID, or `TYPE_NONE` for a position the
	 *      tuple has no member at and for a type this cannot write.
	 */
	#tupleOwn(type: number, name: string): number {
		const buffer = this.#buffer;
		const size = buffer.listCount(buffer.typeField(type, TY_DATA0));
		const markers = buffer.typeField(type, TY_DATA1);
		let rest = size;

		for (let i = 0; markers !== 0 && i < size && rest === size; i++) {
			if (buffer.listItem(markers, i) === TUPLE_ELEMENT_REST) {
				rest = i;
			}
		}

		if (name === "length") {
			if (rest !== size) {
				return this.#tupleSpreads(type) ? TYPE_NONE : TYPE_NUMBER;
			}

			// The elements before the first optional one are always there.
			let least = size;

			for (let i = 0; markers !== 0 && i < size && least === size; i++) {
				if (buffer.listItem(markers, i) === TUPLE_ELEMENT_OPTIONAL) {
					least = i;
				}
			}

			const sizes: number[] = [];

			for (let length = least; length <= size; length++) {
				sizes.push(buffer.numberLiteral(String(length)));
			}

			return sizes.length === 1 ? sizes[0] : buffer.union(sizes);
		}

		const at = Number(name);

		if (!Number.isInteger(at) || at < 0 || at >= rest) {
			return TYPE_NONE;
		}

		const items = this.#tupleArguments(type);

		return items === null ? TYPE_NONE : items[at];
	}

	/**
	 * Whether a read-only tuple was made of an array literal that
	 * something around may give a type to. `as const` passes on the
	 * type its place expects, and where that is an array that can be
	 * written to the checker makes a tuple that can be too: the
	 * literal of `const [a, b] = [1, 2] as const` is `[1, 2]`, with a
	 * `push`.
	 * @param type The tuple's type ID.
	 * @returns `true` if the tuple may not be read-only to the checker.
	 */
	#isTypedConstant(type: number): boolean {
		const buffer = this.#buffer;
		const handle = buffer.typeField(type, TY_NODE);

		if (
			(buffer.typeField(type, TY_SHAPE) & TYS_READONLY) === 0 ||
			handle === 0 ||
			this.#reader.kind(typeNodeAtHandle(this.#reader, handle)) !==
				N_ArrayExpression
		) {
			return false;
		}

		// Builds the set.
		this.#isFreeLiteral(type);

		return !this.#heldConstants.has(handle);
	}

	/**
	 * Whether a rest element of a tuple spreads something other than an
	 * array. The checker flattens a tuple spread into one, so
	 * `[1, ...[2, 3]]` has three elements and a `length` of `3`, and
	 * what a type parameter stands for is not known here.
	 * @param type The tuple's type ID.
	 * @returns `true` if the tuple's own members are not the written ones.
	 */
	#tupleSpreads(type: number): boolean {
		const buffer = this.#buffer;
		const items = buffer.typeField(type, TY_DATA0);
		const markers = buffer.typeField(type, TY_DATA1);
		const size = buffer.listCount(items);

		for (let i = 0; markers !== 0 && i < size; i++) {
			if (
				buffer.listItem(markers, i) === TUPLE_ELEMENT_REST &&
				(buffer.typeField(buffer.listItem(items, i), TY_SHAPE) &
					(TYS_ARRAY | TYS_TUPLE)) !==
					TYS_ARRAY
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The one type a tuple is an array of: the union of its elements',
	 * which is the argument the checker gives the `Array` a tuple
	 * extends.
	 * @param type The tuple's type ID.
	 * @returns The type's ID, or `TYPE_NONE` where an element's is not
	 *      one this can write or the union is not one this can reduce.
	 */
	#tupleElement(type: number): number {
		let element = this.#tupleElements.get(type);

		if (element === undefined) {
			const items = this.#tupleArguments(type);

			element = items === null ? TYPE_NONE : this.#unionOf(items, false);
			this.#tupleElements.set(type, element);
		}

		return element;
	}

	/**
	 * The type arguments of a tuple: one for each element.
	 * @param type The tuple's type ID.
	 * @returns The arguments' type IDs, or `null` where an element's is
	 *      not one this can write: an optional element whose type does
	 *      not take `undefined` beside it, or a rest element that is no
	 *      array.
	 */
	#tupleArguments(type: number): number[] | null {
		const buffer = this.#buffer;
		const items = buffer.listItems(buffer.typeField(type, TY_DATA0));
		const markers = buffer.typeField(type, TY_DATA1);

		if (markers === 0) {
			return items;
		}

		for (let i = 0; i < items.length; i++) {
			const marker = buffer.listItem(markers, i);

			if (marker === TUPLE_ELEMENT_OPTIONAL) {
				items[i] = this.#unionOf([items[i], TYPE_UNDEFINED], false);
			} else if (marker === TUPLE_ELEMENT_REST) {
				// The elements a rest element stands for, one type for all.
				const rest = this.resolveTypeId(items[i]);
				const elements = buffer.typeField(rest, TY_DATA0);

				items[i] =
					(buffer.typeField(rest, TY_SHAPE) & TYS_ARRAY) !== 0 &&
					buffer.listCount(elements) === 1
						? buffer.listItem(elements, 0)
						: TYPE_NONE;
			}

			if (items[i] === TYPE_NONE) {
				return null;
			}
		}

		return items;
	}

	/**
	 * The type arguments of a reference to a class or an interface of the
	 * standard library: those written, then the default of each type
	 * parameter left out.
	 * @param type The reference's type ID.
	 * @param args The arguments the reference wrote.
	 * @returns The arguments' type IDs, or `null` for a name that is not
	 *      a class or an interface the library's buffer holds, at its top
	 *      or inside one namespace, and for a type parameter left out
	 *      whose default is no intrinsic type.
	 */
	#libArguments(type: number, args: number[]): number[] | null {
		const buffer = this.#buffer;
		const symbol = buffer.typeField(type, TY_SYMBOL);

		if (
			symbol === 0 ||
			buffer.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB
		) {
			return null;
		}

		const library = libTypes();
		const reader = library.reader;
		const name = buffer.string(buffer.symbolField(symbol - 1, SY_NAME));
		const entry = library.exportOf(name);

		// A name the library does not declare at its top may be inside.
		const declared =
			entry === -1
				? (nestedLibTypes().get(name) ?? TYPE_NONE)
				: reader.exportField(entry, EX_TYPE);

		if (
			declared === TYPE_NONE ||
			(reader.typeField(declared, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) ===
				0
		) {
			return null;
		}

		// How many one declaration has, then each declaration's.
		const run = reader.typeParameters(declared);
		const size = reader.listCount(run);
		const count = size === 0 ? 0 : reader.listItem(run, 0);

		if (args.length > count) {
			return null;
		}

		for (let i = args.length; i < count; i++) {
			let fallback = TYPE_NONE;

			// Any one declaration may be the one that writes the default.
			for (
				let at = 1 + i;
				at < size && fallback === TYPE_NONE;
				at += count
			) {
				fallback = reader.typeField(reader.listItem(run, at), TY_DATA1);
			}

			if (fallback === TYPE_NONE) {
				return null;
			}

			// An intrinsic type's ID is the same in every buffer.
			if (fallback < TYPE_INTRINSIC_COUNT) {
				args.push(fallback);
				continue;
			}

			/*
			 * A default that is a name the library declares, with no
			 * type arguments, is a reference to that name here:
			 * `ArrayBufferLike` for a `Uint8Array`.
			 */
			const named = reader.typeField(fallback, TY_SYMBOL);
			const name =
				named === 0
					? ""
					: reader.string(reader.symbolField(named - 1, SY_NAME));

			if (
				(reader.typeField(fallback, TY_SHAPE) & TYS_REFERENCE) === 0 ||
				reader.typeField(fallback, TY_DATA0) !== 0 ||
				library.exportOf(name) === -1
			) {
				return null;
			}

			args.push(buffer.libReference(name));
		}

		return args;
	}

	/**
	 * The type arguments of a reference to a class or an interface whose
	 * record this buffer holds: the type parameters of what it is
	 * declared inside, those written, then the default of each type
	 * parameter left out, with the arguments before it in place.
	 * @param declaration The class's or interface's type ID.
	 * @param args The arguments the reference wrote.
	 * @returns The arguments' type IDs, or `null` where they are not
	 *      known.
	 */
	#declaredArguments(declaration: number, args: number[]): number[] | null {
		const own = this.#declaredParameters(declaration);
		const outer = this.#outerParametersOf(declaration);

		if (own === null || outer === null || args.length > own.length) {
			return null;
		}

		for (let i = args.length; i < own.length; i++) {
			const fallback = this.#buffer.typeField(own[i], TY_DATA1);
			const made =
				fallback === TYPE_NONE
					? UNSUBSTITUTED
					: this.#substituted(
							fallback,
							own,
							own.slice(0, i),
							args,
							LOOKUP_DEPTH,
						);

			if (made === UNSUBSTITUTED) {
				return null;
			}

			args.push(made);
		}

		return outer.length === 0 ? args : outer.concat(args);
	}

	/**
	 * The type parameters a class or an interface declares, where its
	 * record is the one its name stands for: a declaration of this file
	 * that no other declaration adds to, or one copied from the buffer
	 * of the file that declares it.
	 * @param type The class's or interface's type ID.
	 * @returns The type parameters' type IDs, or `null` when the record
	 *      is not the one its name declares — such as what `new` makes
	 *      of a generic class expression — or its declarations disagree.
	 */
	#declaredParameters(type: number): number[] | null {
		const buffer = this.#buffer;
		const symbol = buffer.typeField(type, TY_SYMBOL);

		if (symbol === 0) {
			return null;
		}

		const origin = buffer.symbolField(symbol - 1, SY_ORIGIN);

		if (
			origin !== TYO_FILE &&
			origin !== TYO_PACKAGE &&
			origin !== TYO_GLOBAL
		) {
			const target = buffer.symbolField(symbol - 1, SY_TARGET);

			if (
				target === 0 ||
				buffer.typeField(type, TY_NODE) === 0 ||
				buffer.declaredType(target - 1) !== type ||
				this.#isDeclaredApart(type)
			) {
				return null;
			}
		}

		// How many one declaration has, then each declaration's.
		const run = buffer.typeParameters(type);
		const size = buffer.listCount(run);
		const own: number[] = [];

		if (size === 0) {
			return own;
		}

		const count = buffer.listItem(run, 0);

		for (let i = 0; i < count; i++) {
			own.push(buffer.listItem(run, 1 + i));
		}

		return (size - 1) % count === 0 ? own : null;
	}

	/**
	 * The type parameters a class or an interface takes before its own:
	 * those of every generic function and class it is declared inside,
	 * outermost first. To the checker, the `K<string>` of a `class K<U>`
	 * in `function f<T>()` has the arguments `T` and `string`.
	 *
	 * A function expression or an arrow function may take type
	 * parameters from the type it is given, which nothing here reads, so
	 * a declaration inside one is not answered.
	 * @param type The class's or interface's type ID.
	 * @returns The type parameters' type IDs, none for a declaration
	 *      inside nothing generic, or `null` when they are not known.
	 */
	#outerParametersOf(type: number): number[] | null {
		let outer = this.#outerParameters;

		if (outer === null) {
			const reader = this.#reader;
			const buffer = this.#buffer;
			const nodes: number[] = [];

			outer = new Map();

			for (let node = 1; node < reader.nodeCount; node++) {
				const kind = reader.kind(node);

				if (
					kind === N_ClassDeclaration ||
					kind === N_ClassExpression ||
					kind === N_TSInterfaceDeclaration ||
					kind === N_FunctionDeclaration ||
					kind === N_FunctionExpression ||
					kind === N_ArrowFunctionExpression ||
					kind === N_MethodDefinition
				) {
					nodes.push(node);
				}
			}

			// Outer before inner: by where each starts, the longer first.
			nodes.sort(
				(a, b) =>
					reader.start(a) - reader.start(b) ||
					reader.end(b) - reader.end(a),
			);

			// What is open around the node: where each ends, and its own.
			const ends: number[] = [];
			const owned: (number[] | null)[] = [];
			const kinds: number[] = [];

			for (let i = 0; i < nodes.length; i++) {
				const node = nodes[i];
				const kind = reader.kind(node);

				while (
					ends.length > 0 &&
					ends[ends.length - 1] <= reader.start(node)
				) {
					ends.pop();
					owned.pop();
					kinds.pop();
				}

				if (
					ends.length > 0 &&
					kind !== N_FunctionDeclaration &&
					kind !== N_FunctionExpression &&
					kind !== N_ArrowFunctionExpression &&
					kind !== N_MethodDefinition
				) {
					let around: number[] | null = [];

					for (let j = 0; j < owned.length && around !== null; j++) {
						const part: number[] | null = owned[j];

						around = part === null ? null : around.concat(part);
					}

					outer.set(typeNodeHandle(reader, node), around);
				}

				// An interface holds no declarations.
				if (kind === N_TSInterfaceDeclaration) {
					continue;
				}

				let own: number[] | null = [];

				if (
					kind === N_ArrowFunctionExpression ||
					(kind === N_FunctionExpression &&
						(kinds[kinds.length - 1] !== N_MethodDefinition ||
							ends[ends.length - 1] !== reader.end(node)))
				) {
					// Not a class's method: what types it may add its own.
					own = null;
				} else if (kind !== N_MethodDefinition) {
					const declared = reader.field(node, NODE_D);
					const list =
						declared === 0 ? 0 : reader.field(declared, NODE_A);
					const size = reader.listSize(list);

					for (let j = 0; j < size; j++) {
						own.push(
							buffer.typeOfNode(
								typeNodeHandle(
									reader,
									reader.listItem(list, j),
								),
							),
						);
					}
				}

				ends.push(reader.end(node));
				owned.push(own);
				kinds.push(kind);
			}

			this.#outerParameters = outer;
		}

		const around = outer.get(this.#buffer.typeField(type, TY_NODE));

		return around === undefined ? [] : around;
	}

	/**
	 * The interface of the standard library a type is, with more
	 * declared in the file: a primitive in a script that declares its
	 * boxing interface, `interface Number { extra(): void }`, and the
	 * record of an interface a script declares at its top under a name
	 * the library declares.
	 * @param type The type ID, as `#memberHolder()` left it.
	 * @returns The interface's name, or `null` for any other type.
	 */
	#globalInterface(type: number): string | null {
		const buffer = this.#buffer;
		const box = this.#boxOf(type);

		// Filled by the pass over the program that finds what is apart.
		this.#isDeclaredApart(TYPE_NONE);

		if (this.#scriptInterfaces.size === 0) {
			return null;
		}

		if (box !== -1) {
			return this.#scriptInterfaces.has(BOX_INTERFACES[box])
				? BOX_INTERFACES[box]
				: null;
		}

		const symbol = buffer.typeField(type, TY_SYMBOL);

		if (
			symbol === 0 ||
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			(buffer.typeField(type, TY_SHAPE) & TYS_INTERFACE) === 0
		) {
			return null;
		}

		const name = buffer.string(buffer.symbolField(symbol - 1, SY_NAME));
		const nodes = this.#scriptInterfaces.get(name);
		const entry = nodes === undefined ? -1 : libTypes().exportOf(name);

		if (
			nodes === undefined ||
			entry === -1 ||
			libTypes().reader.exportField(entry, EX_TYPE) === TYPE_NONE
		) {
			return null;
		}

		// The record has to be one of those declarations, not a namesake.
		for (let i = 0; i < nodes.length; i++) {
			if (
				buffer.typeOfNode(typeNodeHandle(this.#reader, nodes[i])) ===
				type
			) {
				return name;
			}
		}

		return null;
	}

	/**
	 * The structure of a type: the records that hold its members, its
	 * own and then that of every type it extends, nearest first, and
	 * what its declarations write that no record holds.
	 * @param type The type ID.
	 * @param callable Whether a type with a call or a construct signature
	 *      will do: what is asked is not about its members.
	 * @returns The structure, or `null` when the type is not an object
	 *      type whose whole structure is known.
	 */
	#structure(type: number, callable = false): Structure | null {
		const structure: Structure = {
			records: [],
			maps: [],
			names: [],
			indexes: [],
			libIndexes: 0,
			callable: false,
		};

		return this.#collectStructure(type, structure, LOOKUP_DEPTH, null) &&
			(callable || !structure.callable)
			? structure
			: null;
	}

	/**
	 * The record a member of a type is read from: the library's own for
	 * a type of the library's, and for a primitive what
	 * `#memberHolder()` answers — or, for a member under a well-known
	 * symbol, which that record leaves out, the library's record of the
	 * interface the primitive is boxed as.
	 * @param type The type ID, with every reference this buffer can
	 *      follow followed.
	 * @param name The member's name.
	 * @returns The ID of the record to read the member from.
	 */
	#holder(type: number, name: string): number {
		const library = this.#libHolder(type);

		/*
		 * A tuple declares its own `length` and a member for each
		 * position, which the array it extends says nothing of.
		 */
		if (
			library !== TYPE_NONE &&
			((this.#buffer.typeField(type, TY_SHAPE) & TYS_TUPLE) === 0 ||
				(name !== "length" && !isNumericName(name)))
		) {
			return library;
		}

		const held = this.#memberHolder(type);

		if (held === type || !name.startsWith("[")) {
			return held;
		}

		const entry = libTypes().exportOf(BOX_INTERFACES[this.#boxOf(type)]);

		if (entry === -1) {
			return held;
		}

		return this.#libMounted(libTypes().reader.exportField(entry, EX_TYPE));
	}

	/**
	 * The record of the standard library's that holds a type's members,
	 * with an ID here: the class or interface a reference names, and
	 * `Array` or `ReadonlyArray` for an array. The library's buffer is
	 * mounted beside this one the first time one is asked for.
	 * @param type The type ID, with every reference this buffer can
	 *      follow followed.
	 * @returns The record's type ID here, or `TYPE_NONE` for a type that
	 *      is not the library's, a tuple whose elements make no one
	 *      type, and a type the program adds to.
	 */
	#libHolder(type: number): number {
		const buffer = this.#buffer;
		const shape = buffer.typeField(type, TY_SHAPE);
		let declared: number;
		let name: string;

		if ((shape & (TYS_ARRAY | TYS_TUPLE)) !== 0) {
			// A tuple is an array of whatever its elements are, between them.
			if (
				(shape & TYS_TUPLE) !== 0 &&
				this.#tupleElement(type) === TYPE_NONE
			) {
				return TYPE_NONE;
			}

			name = (shape & TYS_READONLY) !== 0 ? "ReadonlyArray" : "Array";

			// Filled by the pass over the program that finds what is apart.
			this.#isDeclaredApart(TYPE_NONE);

			const library = libTypes();
			const entry = library.exportOf(name);

			declared =
				entry === -1 || this.#declaredNames.has(name)
					? TYPE_NONE
					: library.reader.exportField(entry, EX_TYPE);
		} else if ((shape & TYS_REFERENCE) !== 0) {
			declared = this.#libRecord(type);
			name =
				declared === TYPE_NONE
					? ""
					: buffer.string(
							buffer.symbolField(
								buffer.typeField(type, TY_SYMBOL) - 1,
								SY_NAME,
							),
						);
		} else {
			return TYPE_NONE;
		}

		// What a script adds may be another signature of the same member.
		if (declared === TYPE_NONE || this.#addedTo(name).length !== 0) {
			return TYPE_NONE;
		}

		return this.#libMounted(declared);
	}

	/**
	 * What the type parameters of the declaration a type names stand for:
	 * the type arguments the reference writes, and the default of each
	 * parameter it leaves out.
	 * @param type The type ID, as it was found: a reference, where it
	 *      gives type arguments.
	 * @param outer What the type parameters the arguments may mention
	 *      stand for, `null` where they are read as written.
	 * @returns The substitution, or `null` for a type that is no
	 *      reference to a declaration with type parameters.
	 */
	#argumentMap(
		type: number,
		outer: Substitution | null,
	): Substitution | null {
		const buffer = this.#buffer;
		let args = 0;
		let hops = 0;

		type = this.#apparent(type);

		for (; hops < LOOKUP_DEPTH; hops++) {
			const next = this.#hop(type);

			if (next === type) {
				break;
			}

			args =
				buffer.typeField(type, TY_DATA1) === TYPE_NONE
					? buffer.typeField(type, TY_DATA0)
					: 0;
			type = next;
		}

		/*
		 * A type of the library's: the reference's arguments, or the
		 * element of an array, which is what its list holds.
		 */
		const library = this.#libHolder(type);
		let element = TYPE_NONE;

		if (library !== TYPE_NONE) {
			// A tuple's one argument is made here, of its elements.
			if ((buffer.typeField(type, TY_SHAPE) & TYS_TUPLE) !== 0) {
				element = this.#tupleElement(type);
				args = 0;
			} else {
				args = buffer.typeField(type, TY_DATA0);
			}

			type = library;
			hops++;
		}

		const run = buffer.typeParameters(type);
		const size = buffer.listCount(run);

		if (hops === 0 || size === 0) {
			return null;
		}

		const map: Substitution = { own: [], from: [], to: [] };
		const group = buffer.listItem(run, 0);

		/*
		 * How many one declaration has, then each declaration's. The
		 * type has the first declaration's, and a later declaration's
		 * stand for those by name: the `U` of an `interface M<U, T>`
		 * beside a `class M<T, U>` is the second argument.
		 */
		for (let at = 1; at + group <= size; at += group) {
			for (let slot = 0; slot < group; slot++) {
				const parameter = buffer.listItem(run, at + slot);
				const i = at === 1 ? slot : this.#namedSlot(run, at + slot);

				if (i === -1) {
					map.own.push(parameter);
					continue;
				}

				let argument =
					i < buffer.listCount(args)
						? buffer.listItem(args, i)
						: buffer.typeField(
								i === slot
									? parameter
									: buffer.listItem(run, 1 + i),
								TY_DATA1,
							);

				if (element !== TYPE_NONE && i === 0) {
					argument = element;
				}

				if (argument !== TYPE_NONE && outer !== null) {
					argument = this.#substituted(
						argument,
						outer.own,
						outer.from,
						outer.to,
						LOOKUP_DEPTH,
					);
				}

				if (argument === TYPE_NONE || argument === UNSUBSTITUTED) {
					map.own.push(parameter);
				} else {
					map.from.push(parameter);
					map.to.push(argument);
				}
			}
		}

		return map;
	}

	/**
	 * Which of the first declaration's type parameters one of a later
	 * declaration's is, by its name.
	 * @param run The type parameters of every declaration, behind how
	 *      many one declaration has.
	 * @param at Where in the run the later declaration's is.
	 * @returns The index among the first declaration's, its own where it
	 *      is named as the one there is, or `-1` for a name the first
	 *      declaration lacks.
	 */
	#namedSlot(run: number, at: number): number {
		const buffer = this.#buffer;
		const group = buffer.listItem(run, 0);
		const slot = (at - 1) % group;
		const name = this.typeNameById(buffer.listItem(run, at));

		if (
			name === null ||
			name === this.typeNameById(buffer.listItem(run, 1 + slot))
		) {
			return slot;
		}

		for (let i = 0; i < group; i++) {
			if (name === this.typeNameById(buffer.listItem(run, 1 + i))) {
				return i;
			}
		}

		return -1;
	}

	/**
	 * A type a record states, with what the record's type parameters
	 * stand for in their place.
	 * @param type The type ID as declared.
	 * @param map What the type parameters stand for, or `null`.
	 * @returns The type's ID, `TYPE_NONE` where it mentions a type
	 *      parameter in a way that is not written out.
	 */
	#mapped(type: number, map: Substitution | null): number {
		if (map === null || type === TYPE_NONE) {
			return type;
		}

		const made = this.#substituted(
			type,
			map.own,
			map.from,
			map.to,
			LOOKUP_DEPTH,
		);

		return made === UNSUBSTITUTED ? TYPE_NONE : made;
	}

	/**
	 * Every namespace the file declares under a plain name, at its top
	 * or inside another, to whether it is ambient: written `declare`,
	 * inside one that is, or in a declaration file. An ambient namespace
	 * exports what its body declares unasked.
	 * @returns Each `TSModuleDeclaration` node's index to `true` or
	 *      `false`. A namespace inside `declare global` or
	 *      `declare module "name"`, or written `namespace A.B`, is not
	 *      among them, and neither is one at the top of a script under
	 *      a name the standard library or a global declares, nor any
	 *      inside it: that is one namespace with theirs.
	 */
	#namespaceAmbience(): Map<number, boolean> {
		let found = this.#ambience;

		if (found !== null) {
			return found;
		}

		const reader = this.#reader;
		const all = new Map<number, boolean>();
		const lists = [reader.field(reader.root, NODE_A)];
		const ambient = [this.#declarationFile];
		let isScript = true;

		found = all;
		this.#ambience = all;

		// A file with an import or an export is a module, with its own scope.
		for (let i = 0; i < reader.listSize(lists[0]) && isScript; i++) {
			const kind = reader.kind(reader.listItem(lists[0], i));

			isScript =
				kind !== N_ImportDeclaration &&
				kind !== N_ExportNamedDeclaration &&
				kind !== N_ExportDefaultDeclaration &&
				kind !== N_ExportAllDeclaration &&
				kind !== N_TSExportAssignment &&
				kind !== N_TSImportEqualsDeclaration;
		}

		for (let at = 0; at < lists.length; at++) {
			for (let i = 0; i < reader.listSize(lists[at]); i++) {
				let node = reader.listItem(lists[at], i);

				if (reader.kind(node) === N_ExportNamedDeclaration) {
					node = reader.field(node, NODE_A);
				}

				if (
					node === 0 ||
					reader.kind(node) !== N_TSModuleDeclaration ||
					reader.kind(reader.field(node, NODE_A)) !== N_Identifier
				) {
					continue;
				}

				if (at === 0 && isScript) {
					const id = reader.field(node, NODE_A);
					const name = reader.source.slice(
						reader.start(id),
						reader.end(id),
					);
					let shared = libTypes().exportOf(name) !== -1;

					for (let g = 0; g < this.#globals.length && !shared; g++) {
						shared = this.#globals[g].exportOf(name) !== -1;
					}

					if (shared) {
						continue;
					}
				}

				const own =
					(reader.flags(node) & NF_DECLARE) !== 0
						? true
						: ambient[at];
				const body = reader.field(node, NODE_B);

				all.set(node, own);

				if (body !== 0 && reader.kind(body) === N_TSModuleBlock) {
					lists.push(reader.field(body, NODE_A));
					ambient.push(own);
				}
			}
		}

		return found;
	}

	/**
	 * Whether a namespace is a value: one whose body, or the body of a
	 * namespace inside it, holds anything but interfaces and type
	 * aliases.
	 * @param node The `TSModuleDeclaration` node's index.
	 * @returns `true` or `false`, or `null` where the body imports or
	 *      exports by a list, which this does not follow.
	 */
	#isInstantiated(node: number): boolean | null {
		const reader = this.#reader;
		const body = reader.field(node, NODE_B);

		if (body === 0 || reader.kind(body) !== N_TSModuleBlock) {
			return null;
		}

		const list = reader.field(body, NODE_A);
		let instantiated = false;

		for (let i = 0; i < reader.listSize(list); i++) {
			const statement = this.#namespaceStatement(
				reader.listItem(list, i),
			);

			if (statement === -1) {
				return null;
			}

			const kind = reader.kind(statement);

			if (kind === N_TSModuleDeclaration) {
				const inner = this.#isInstantiated(statement);

				if (inner === null) {
					return null;
				}

				instantiated ||= inner;
			} else if (
				kind !== N_TSInterfaceDeclaration &&
				kind !== N_TSTypeAliasDeclaration &&
				kind !== N_EmptyStatement
			) {
				instantiated = true;
			}
		}

		return instantiated;
	}

	/**
	 * What a statement of a namespace's body declares, past the `export`
	 * it may be written with.
	 * @param statement The statement's node index.
	 * @returns The declaration's or the statement's own node index, or
	 *      `-1` for an import, and for an export of a list, of another
	 *      module, or by assignment.
	 */
	#namespaceStatement(statement: number): number {
		const reader = this.#reader;
		const kind = reader.kind(statement);

		if (kind === N_ExportNamedDeclaration) {
			const declaration = reader.field(statement, NODE_A);

			return declaration === 0 ||
				reader.kind(declaration) === N_TSImportEqualsDeclaration ||
				reader.listSize(reader.field(statement, NODE_B)) !== 0 ||
				reader.field(statement, NODE_C) !== 0
				? -1
				: declaration;
		}

		return kind === N_ExportAllDeclaration ||
			kind === N_ExportDefaultDeclaration ||
			kind === N_TSExportAssignment ||
			kind === N_TSImportEqualsDeclaration ||
			kind === N_ImportDeclaration ||
			kind === N_TSNamespaceExportDeclaration
			? -1
			: statement;
	}

	/**
	 * The names of a namespace read as a value, `N` for
	 * `namespace N { export const a = 1; export function f() {} }`: what
	 * its blocks export that is a value, in the order the checker binds
	 * them. That is block by block as they are written, and in each the
	 * function declarations first, then every other declaration: a
	 * variable, a class, an enum, and a namespace that is a value itself.
	 * A name is listed where it is first bound. An ambient block exports
	 * everything it declares.
	 * @param type The type ID of the namespace's record.
	 * @returns The names, or `null` where they are not known: for a
	 *      block that imports, or exports by a list or an assignment;
	 *      for a variable bound by a pattern; for a name written with an
	 *      escape; for a block that declares something it does not
	 *      export where the file may be a declaration file; and for a
	 *      namespace of `declare global` or `declare module "name"`.
	 */
	#namespaceNames(type: number): string[] | null {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const symbol = buffer.typeField(type, TY_SYMBOL);
		const known = this.#namespaceLists.get(symbol);

		if (known !== undefined) {
			return known;
		}

		const ambience = this.#namespaceAmbience();
		const blocks: number[] = [];
		const names: string[] = [];
		const listed = new Set<string>();
		let whole = symbol !== 0;

		// Every block of the namespace is a record under its symbol.
		for (
			let id = TYPE_INTRINSIC_COUNT;
			id < buffer.typeCount && whole;
			id++
		) {
			if (
				buffer.typeField(id, TY_SYMBOL) !== symbol ||
				buffer.typeField(id, TY_FLAGS) !== TYF_OBJECT ||
				(buffer.typeField(id, TY_SHAPE) & TYS_REFERENCE) !== 0
			) {
				continue;
			}

			const handle = buffer.typeField(id, TY_NODE);
			const node = handle === 0 ? 0 : typeNodeAtHandle(reader, handle);

			// An interface of the name adds no value, and neither does the
			// record of the types the namespace holds, which has no node.
			// Anything else may.
			if (
				node === 0
					? buffer.typeField(id, TY_SHAPE) === TYS_NAMESPACE
					: reader.kind(node) === N_TSInterfaceDeclaration &&
						buffer.typeField(id, TY_SHAPE) !== TYS_NAMESPACE
			) {
				continue;
			}

			whole =
				node !== 0 &&
				buffer.typeField(id, TY_SHAPE) === TYS_NAMESPACE &&
				reader.kind(node) === N_TSModuleDeclaration &&
				ambience.has(node);
			blocks.push(node);
		}

		blocks.sort((a, b) => reader.start(a) - reader.start(b));

		for (let b = 0; b < blocks.length && whole; b++) {
			const ambient = ambience.get(blocks[b]);
			const body = reader.field(blocks[b], NODE_B);

			if (body === 0 || reader.kind(body) !== N_TSModuleBlock) {
				whole = false;
				break;
			}

			const list = reader.field(body, NODE_A);

			// The function declarations are bound before the rest.
			for (let pass = 0; pass < 2 && whole; pass++) {
				for (let i = 0; i < reader.listSize(list) && whole; i++) {
					const statement = reader.listItem(list, i);
					const declaration = this.#namespaceStatement(statement);

					if (declaration === -1) {
						whole = false;
						break;
					}

					const kind = reader.kind(declaration);
					const first =
						kind === N_FunctionDeclaration ||
						kind === N_TSDeclareFunction;

					if (
						first !== (pass === 0) ||
						(!first &&
							kind !== N_VariableDeclaration &&
							kind !== N_ClassDeclaration &&
							kind !== N_TSEnumDeclaration &&
							kind !== N_TSModuleDeclaration)
					) {
						continue;
					}

					// What a block does not export is its own.
					if (declaration === statement && ambient !== true) {
						continue;
					}

					const ids: number[] = [];

					if (kind === N_VariableDeclaration) {
						const declarators = reader.field(declaration, NODE_A);

						for (let d = 0; d < reader.listSize(declarators); d++) {
							ids.push(
								reader.field(
									reader.listItem(declarators, d),
									NODE_A,
								),
							);
						}
					} else {
						ids.push(reader.field(declaration, NODE_A));
					}

					if (kind === N_TSModuleDeclaration) {
						const instantiated = this.#isInstantiated(declaration);

						if (instantiated === null) {
							whole = false;
						}

						if (instantiated !== true) {
							continue;
						}
					}

					for (let d = 0; d < ids.length; d++) {
						if (
							ids[d] === 0 ||
							reader.kind(ids[d]) !== N_Identifier
						) {
							whole = false;
							break;
						}

						// The name ends where its annotation begins.
						const end = reader.field(ids[d], NODE_A);
						const name = reader.source.slice(
							reader.start(ids[d]),
							end === 0 ? reader.end(ids[d]) : end,
						);

						if (name.includes("\\")) {
							whole = false;
						} else if (!listed.has(name)) {
							listed.add(name);
							names.push(name);
						}
					}
				}
			}
		}

		const answer = whole && blocks.length !== 0 ? names : null;

		this.#namespaceLists.set(symbol, answer);

		return answer;
	}

	/**
	 * The recursive core of `#structure()`.
	 * @param type The type ID.
	 * @param structure What is found so far, added to.
	 * @param depth How many bases remain to follow.
	 * @param outer What the type parameters around the type stand for:
	 *      those of the type that lists it as a base.
	 * @returns `false` when part of the structure is out of reach.
	 */
	#collectStructure(
		type: number,
		structure: Structure,
		depth: number,
		outer: Substitution | null,
	): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		const buffer = this.#buffer;
		const map = this.#argumentMap(type, outer);

		type = this.#memberHolder(this.#resolved(type));

		const shape = buffer.typeField(type, TY_SHAPE);
		const global = this.#globalInterface(type);

		/*
		 * A type that is the library's with what a script adds to it in
		 * its own text: the library's names, then the script's.
		 */
		if (global !== null) {
			const members =
				this.#addedTo(global).length === 0
					? this.#libArrayMembers(global)
					: null;

			if (members === null) {
				return false;
			}

			for (let i = 0; i < members.names.length; i++) {
				structure.names.push(members.names[i]);
			}

			structure.libIndexes |= members.indexes;

			return true;
		}

		// An array, by the names of the library's interface for one.
		if ((shape & (TYS_ARRAY | TYS_TUPLE)) === TYS_ARRAY) {
			const members = this.#libArrayMembers(
				(shape & TYS_READONLY) !== 0 ? "ReadonlyArray" : "Array",
			);

			/*
			 * An array literal may be a tuple by where it is written,
			 * which has a member for each element besides.
			 */
			if (
				members === null ||
				(buffer.typeField(type, TY_NODE) !== 0 &&
					!this.#isWritten(type) &&
					!this.#isFreeLiteral(type))
			) {
				return false;
			}

			for (let i = 0; i < members.names.length; i++) {
				structure.names.push(members.names[i]);
			}

			structure.libIndexes |= members.indexes;

			return true;
		}

		/*
		 * A tuple declares a member for each element before a rest
		 * element and a `length` of its own, and then has what the
		 * array it extends has.
		 */
		if ((shape & TYS_TUPLE) !== 0) {
			const members = this.#libArrayMembers(
				(shape & TYS_READONLY) !== 0 ? "ReadonlyArray" : "Array",
			);

			if (
				members === null ||
				this.#tupleSpreads(type) ||
				this.#isTypedConstant(type)
			) {
				return false;
			}

			const size = buffer.listCount(buffer.typeField(type, TY_DATA0));
			const markers = buffer.typeField(type, TY_DATA1);
			let fixed = size;

			for (let i = 0; markers !== 0 && i < size && fixed === size; i++) {
				if (buffer.listItem(markers, i) === TUPLE_ELEMENT_REST) {
					fixed = i;
				}
			}

			for (let i = 0; i < fixed; i++) {
				structure.names.push(String(i));
			}

			structure.names.push("length");

			for (let i = 0; i < members.names.length; i++) {
				if (members.names[i] !== "length") {
					structure.names.push(members.names[i]);
				}
			}

			structure.libIndexes |= members.indexes;

			return true;
		}

		// A class or an interface of the standard library, by its names.
		if ((shape & TYS_REFERENCE) !== 0) {
			const members = this.#libMemberNames(type);

			if (members === null) {
				return false;
			}

			for (let i = 0; i < members.names.length; i++) {
				structure.names.push(members.names[i]);
			}

			structure.libIndexes |= members.indexes;

			return true;
		}

		// A namespace of this file, by what its blocks export.
		if (
			buffer.typeField(type, TY_FLAGS) === TYF_OBJECT &&
			shape === TYS_NAMESPACE
		) {
			const names = this.#namespaceNames(type);

			if (names === null) {
				return false;
			}

			for (let i = 0; i < names.length; i++) {
				structure.names.push(names[i]);
			}

			return true;
		}

		if (
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			(shape & (TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS)) === 0 ||
			(shape &
				~(
					TYS_CLASS |
					TYS_INTERFACE |
					TYS_ANONYMOUS |
					TYS_INEXACT |
					TYS_CALLABLE
				)) !==
				0
		) {
			return false;
		}

		structure.callable ||= (shape & TYS_CALLABLE) !== 0;

		// A base reached along two paths is listed once.
		if (structure.records.indexOf(type) !== -1) {
			return true;
		}

		const parts =
			(shape & TYS_ANONYMOUS) === 0 ? this.#declarationsOf(type) : [type];

		if (parts === null || this.#isInterleaved(parts)) {
			return false;
		}

		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			const bases = this.#basesOf(part);

			structure.records.push(part);
			structure.maps.push(map);

			if (
				bases === null ||
				!this.#collectUnrecorded(part, structure, depth, map)
			) {
				return false;
			}

			for (let j = 0; j < bases.length; j++) {
				if (
					!this.#collectStructure(bases[j], structure, depth - 1, map)
				) {
					return false;
				}
			}
		}

		return true;
	}

	/**
	 * Adds to a structure what a record leaves out, where its
	 * declaration says what that is.
	 * @param type The record's type ID.
	 * @param structure What is found so far, added to.
	 * @param depth How many bases remain to follow.
	 * @param map What the record's type parameters stand for, or `null`.
	 * @returns `false` when the record leaves out something unknown.
	 */
	#collectUnrecorded(
		type: number,
		structure: Structure,
		depth: number,
		map: Substitution | null,
	): boolean {
		const buffer = this.#buffer;

		if ((buffer.typeField(type, TY_SHAPE) & TYS_INEXACT) === 0) {
			return true;
		}

		// The interface a primitive is boxed as: the library's list says.
		if (this.#boxOffset !== -1 && type >= this.#boxOffset) {
			const boxed = boxedTypes();

			for (let box = 0; box < BOX_INTERFACES.length; box++) {
				if (
					boxed.exportField(box, EX_VALUE) + this.#boxOffset !==
					type
				) {
					continue;
				}

				const symbols = libSymbolMembers(BOX_INTERFACES[box]);

				if (symbols === null) {
					return false;
				}

				for (let i = 0; i < symbols.length; i++) {
					structure.names.push(symbols[i]);
				}

				// `String` is the one that is indexed, by number.
				structure.libIndexes |= box === 0 ? TMF_INDEX_NUMBER : 0;

				return true;
			}
		}

		let unrecorded = this.#unrecorded.get(type);

		if (unrecorded === undefined) {
			unrecorded = this.#readUnrecorded(type);
			this.#unrecorded.set(type, unrecorded);
		}

		if (unrecorded === null) {
			return false;
		}

		for (let i = 0; i < unrecorded.names.length; i++) {
			structure.names.push(unrecorded.names[i]);
		}

		for (let i = 0; i < unrecorded.indexes.length; i++) {
			const index = unrecorded.indexes[i];

			structure.indexes.push(
				map === null
					? index
					: {
							keyTypeId: index.keyTypeId,
							typeId: this.#mapped(index.typeId, map),
							readonly: index.readonly,
						},
			);
		}

		return unrecorded.spreads.length === 0 && unrecorded.computed === 0
			? true
			: this.#collectSpreads(unrecorded, structure, depth);
	}

	/**
	 * Adds to an object literal's structure what it spreads in and the
	 * index signatures it ends up with, as the checker makes them.
	 *
	 * A spread copies an object's own enumerable properties: every member
	 * of an object type but those a class declares as methods and
	 * accessors, and those it declares private or protected. A spread of
	 * a union of objects makes the literal a union, whose properties are
	 * those of each constituent's spread; one of an object or
	 * `undefined` copies the object's, each made optional. An index
	 * signature is carried over, never readonly, only by a literal that
	 * is one spread and nothing else.
	 * @param unrecorded What the literal's declaration writes.
	 * @param structure What is found so far, added to.
	 * @param depth How many bases remain to follow.
	 * @returns `false` when a spread is of something this cannot read.
	 */
	#collectSpreads(
		unrecorded: Unrecorded,
		structure: Structure,
		depth: number,
	): boolean {
		const buffer = this.#buffer;
		const hidden: string[] = [];
		let carried: IndexSignature[] = [];
		let indexed = 0;
		let either: Spread[] | null = null;

		for (let i = 0; i < unrecorded.spreads.length; i++) {
			const parts: number[] = [];
			const found: Spread[] = [];
			let nullish = false;

			if (
				!this.#flatten(unrecorded.spreads[i], parts, LOOKUP_DEPTH) ||
				parts.length === 0
			) {
				return false;
			}

			for (let j = 0; j < parts.length; j++) {
				const flags = buffer.typeField(
					this.#resolved(parts[j]),
					TY_FLAGS,
				);

				// A spread of `undefined` or `null` copies nothing.
				if (flags === TYF_UNDEFINED || flags === TYF_NULL) {
					nullish = true;
					continue;
				}

				const spread = this.#spreadOf(parts[j], depth, hidden);

				if (spread === null) {
					return false;
				}

				found.push(spread);
			}

			if (found.length === 0) {
				continue;
			}

			if (found.length === 1) {
				for (let j = 0; j < found[0].names.length; j++) {
					structure.names.push(found[0].names[j]);
				}

				// Made optional beside `undefined`, its index signatures go.
				if (!nullish && found[0].indexes.length !== 0) {
					indexed++;
					carried = found[0].indexes;
				}

				continue;
			}

			// The literal is a union: one such spread is followed.
			if (either !== null) {
				return false;
			}

			/*
			 * An object with no property of its own, `{}`, is no
			 * constituent to the checker: it gives the rest of them to
			 * the literal as optional members.
			 */
			for (let j = 0; j < found.length; j++) {
				if (
					found[j].indexes.length !== 0 ||
					found[j].names.length === 0
				) {
					return false;
				}
			}

			if (nullish) {
				found.push({ names: [], indexes: [] });
			}

			either = found;
		}

		/*
		 * An index signature survives a spread only where both sides of
		 * it have one for the key, which a literal with a property of its
		 * own does not: `{ ...indexed, a: 1 }` has none.
		 */
		if (indexed > 1 || (indexed !== 0 && unrecorded.computed !== 0)) {
			return false;
		}

		/*
		 * Nor does the one a computed key makes: the checker lists none
		 * for `{ [text]: 1, ...other }`, and what it makes of the key
		 * then is not read here.
		 */
		if (unrecorded.computed !== 0 && unrecorded.spreads.length !== 0) {
			return false;
		}

		if (indexed === 1 && unrecorded.size === 1) {
			for (let i = 0; i < carried.length; i++) {
				structure.indexes.push(carried[i]);
			}
		}

		for (let key = 0; key < COMPUTED_INDEXES.length; key++) {
			if ((unrecorded.computed & COMPUTED_INDEXES[key]) !== 0) {
				/*
				 * A string's index is typed by every property the literal
				 * writes, widened: `string | number` for
				 * `{ [text]: 1, a: "s" }`. A number's is typed by those
				 * under a number, by name or by key, and a symbol's by
				 * those under a symbol.
				 */
				const typed =
					key === 0
						? unrecorded.values
						: key === 1
							? unrecorded.numeric
							: unrecorded.symbolic;

				structure.indexes.push({
					keyTypeId: COMPUTED_INDEX_KEYS[key],
					typeId:
						typed !== null && typed.length > 0
							? this.#unionOf(typed, false)
							: TYPE_NONE,
					readonly: false,
				});
			}
		}

		const names = this.#namesOf(structure, 0);

		// A private member takes the literal's own of its name with it.
		for (let i = 0; i < hidden.length; i++) {
			if (names.indexOf(hidden[i]) !== -1) {
				return false;
			}
		}

		if (either === null) {
			return true;
		}

		const constituents: UnionPart[] = [];

		for (let i = 0; i < either.length; i++) {
			constituents.push({
				names: names.concat(either[i].names),
				indexes: unrecorded.computed,
				inherited: [],
				open: false,
				rank: -1,
			});
		}

		const shared = this.#sharedNames(constituents);

		if (shared === null) {
			return false;
		}

		for (let i = 0; i < shared.length; i++) {
			structure.names.push(shared[i]);
		}

		return true;
	}

	/**
	 * What an object brings to the object literal it is spread into.
	 * @param type The object's type ID.
	 * @param depth How many bases remain to follow.
	 * @param hidden The names of the private and protected members the
	 *      spread leaves behind, added to.
	 * @returns What it copies, or `null` for anything but an object type
	 *      whose whole structure is known.
	 */
	#spreadOf(type: number, depth: number, hidden: string[]): Spread | null {
		const buffer = this.#buffer;
		const resolved = this.#resolved(type);
		const spread: Structure = {
			records: [],
			maps: [],
			names: [],
			indexes: [],
			libIndexes: 0,
			callable: false,
		};

		if (
			buffer.typeField(resolved, TY_FLAGS) !== TYF_OBJECT ||
			(buffer.typeField(resolved, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS)) ===
				0 ||
			!this.#collectStructure(resolved, spread, depth - 1, null) ||
			spread.libIndexes !== 0 ||
			spread.callable
		) {
			return null;
		}

		const names: string[] = [];
		const decided: string[] = [];

		for (let i = 0; i < spread.records.length; i++) {
			const record = spread.records[i];
			const shape = buffer.typeField(record, TY_SHAPE);
			const first = buffer.typeField(record, TY_MEMBER_FIRST);
			const count = buffer.typeField(record, TY_MEMBER_COUNT);
			const isClass = (shape & TYS_CLASS) !== 0;

			/*
			 * A class's member under a symbol may be a method or a field,
			 * which the list the record keeps of them says where it holds
			 * every one.
			 */
			if (isClass && (shape & TYS_INEXACT) !== 0) {
				const extra = buffer.extraMembers(record);
				const size = buffer.listCount(extra);

				if (size === 0 || buffer.listItem(extra, 0) !== 1) {
					return null;
				}

				for (let at = 1; at < size; at += MEMBER_WORDS) {
					const flags = buffer.listItem(extra, at + TM_FLAGS);

					if ((flags & TMF_SYMBOL) === 0) {
						continue;
					}

					const name = buffer.string(
						buffer.listItem(extra, at + TM_NAME),
					);

					if (decided.indexOf(name) !== -1) {
						continue;
					}

					decided.push(name);

					if ((flags & (TMF_PRIVATE | TMF_PROTECTED)) !== 0) {
						hidden.push(name);
					} else if ((flags & CLASS_ACCESSORS) === 0) {
						names.push(name);
					}
				}
			}

			for (let member = first; member < first + count; member++) {
				const flags = buffer.memberField(member, TM_FLAGS);
				const name = buffer.string(buffer.memberField(member, TM_NAME));

				// The nearest declaration of a name is the member.
				if (
					(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0 ||
					decided.indexOf(name) !== -1
				) {
					continue;
				}

				decided.push(name);

				if ((flags & (TMF_PRIVATE | TMF_PROTECTED)) !== 0) {
					hidden.push(name);
				} else if (
					!isClass ||
					((flags & CLASS_ACCESSORS) === 0 && !name.startsWith("#"))
				) {
					names.push(name);
				}
			}
		}

		for (let i = 0; i < spread.names.length; i++) {
			if (decided.indexOf(spread.names[i]) === -1) {
				names.push(spread.names[i]);
			}
		}

		return {
			names,
			indexes: this.#indexesOf(spread).map(index => ({
				keyTypeId: index.keyTypeId,
				typeId: index.typeId,
				readonly: false,
			})),
		};
	}

	/**
	 * Which index signature a key computed from no one literal makes:
	 * `[text]: 1` for a `text` that is a `string`.
	 * @param type The type ID of the key's expression.
	 * @returns One `TMF_INDEX_*` flag, or `0` for a key whose type does
	 *      not say: one that is `any`, an enum, a unique symbol, a type
	 *      parameter, or a mix of strings and numbers.
	 */
	#computedIndex(type: number): number {
		const buffer = this.#buffer;
		const parts: number[] = [];
		let index = -1;

		if (
			type === TYPE_NONE ||
			!this.#flatten(this.#resolved(type), parts, LOOKUP_DEPTH)
		) {
			return 0;
		}

		for (let i = 0; i < parts.length; i++) {
			const flags = buffer.typeField(this.#resolved(parts[i]), TY_FLAGS);
			let part = 0;

			if (
				flags === TYF_STRING ||
				flags === TYF_TEMPLATE_LITERAL ||
				(flags === TYF_STRING_LITERAL && parts.length > 1)
			) {
				part = TMF_INDEX_STRING;
			} else if (
				flags === TYF_NUMBER ||
				(flags === TYF_NUMBER_LITERAL && parts.length > 1)
			) {
				part = TMF_INDEX_NUMBER;
			} else if (flags === TYF_SYMBOL) {
				part = TMF_INDEX_SYMBOL;
			}

			if (part === 0 || (index !== -1 && index !== part)) {
				return 0;
			}

			index = part;
		}

		return index === -1 ? 0 : index;
	}

	/**
	 * The type a property of an object literal has once the checker
	 * widens it, where that is a string, a number, a bigint, or a boolean:
	 * a literal written as the value, by the type it widens to, and a
	 * name, a member, a call, or a template whose type is one of those
	 * already. A name whose type is a literal may be widened or kept,
	 * which nothing here says. `null` and `undefined` are themselves,
	 * and so is a name, a member, or a call typed by a reference to a
	 * class or an interface of the file, which is answered as the
	 * reference, and what `new` makes of a class with a name and no
	 * type parameters. An object literal with no property, `{}`, is its own
	 * type, and so is one `#isPlainRecord()` reads whole,
	 * `{ b: 1 }`, where each property written in it is read here as
	 * the type its record has. A function or a method is
	 * `VALUE_FUNCTION`.
	 * @param value The node index of the property's value.
	 * @param property The node index of the property.
	 * @returns The type's ID, or `TYPE_NONE` for any other value.
	 */
	#widenedValue(value: number, property: number): number {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const kind = value === 0 ? 0 : reader.kind(value);

		if (kind === N_ObjectExpression) {
			const stated = buffer.typeOfNode(typeNodeHandle(reader, value));

			if (reader.listSize(reader.field(value, NODE_A)) === 0) {
				return this.#isEmptyObject(stated) ? stated : TYPE_NONE;
			}

			const properties = reader.field(value, NODE_A);
			const size = reader.listSize(properties);

			if (
				!this.#isPlainRecord(stated, LOOKUP_DEPTH) ||
				buffer.typeField(stated, TY_MEMBER_COUNT) !== size
			) {
				return TYPE_NONE;
			}

			const members = buffer.typeField(stated, TY_MEMBER_FIRST);

			// What the record says of each is what the checker widens to.
			for (let i = 0; i < size; i++) {
				const inner = reader.listItem(properties, i);

				if (
					reader.kind(inner) === N_SpreadElement ||
					(reader.flags(inner) & NF_COMPUTED) !== 0
				) {
					return TYPE_NONE;
				}

				const held = this.#widenedValue(
					reader.field(inner, NODE_B),
					inner,
				);

				if (
					held === TYPE_NONE ||
					held === VALUE_FUNCTION ||
					held !== buffer.memberField(members + i, TM_TYPE)
				) {
					return TYPE_NONE;
				}
			}

			return stated;
		}

		// An accessor's value is what it returns, and not the function.
		if (
			kind === N_FunctionExpression ||
			kind === N_ArrowFunctionExpression
		) {
			const method =
				(reader.flags(property) & MKIND_MASK) >>> MKIND_SHIFT;

			return method === MKIND_GET || method === MKIND_SET
				? TYPE_NONE
				: VALUE_FUNCTION;
		}

		if (kind === N_Literal) {
			return buffer.typeOfNode(typeNodeHandle(reader, value)) ===
				TYPE_NULL
				? TYPE_NULL
				: this.#candidate(value, kind);
		}

		if (
			kind !== N_Identifier &&
			kind !== N_MemberExpression &&
			kind !== N_CallExpression &&
			kind !== N_NewExpression &&
			kind !== N_TemplateLiteral
		) {
			return TYPE_NONE;
		}

		const stated = buffer.typeOfNode(typeNodeHandle(reader, value));
		const type = this.#resolved(stated);

		if (type === TYPE_NULL || type === TYPE_UNDEFINED) {
			return type;
		}

		// A class's instances or an interface's, by the reference to it.
		if (
			kind !== N_TemplateLiteral &&
			stated >= TYPE_INTRINSIC_COUNT &&
			type >= TYPE_INTRINSIC_COUNT &&
			(buffer.typeField(stated, TY_SHAPE) & TYS_REFERENCE) !== 0 &&
			buffer.typeField(type, TY_FLAGS) === TYF_OBJECT &&
			(buffer.typeField(type, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) !==
				0
		) {
			return stated;
		}

		// What `new` makes of a named class with no type parameters.
		if (
			kind === N_NewExpression &&
			stated >= TYPE_INTRINSIC_COUNT &&
			buffer.typeField(stated, TY_FLAGS) === TYF_OBJECT &&
			(buffer.typeField(stated, TY_SHAPE) & TYS_CLASS) !== 0 &&
			this.typeToStringById(stated) !== "" &&
			buffer.typeParameters(stated) === 0
		) {
			return stated;
		}

		return WIDENED_VALUES.indexOf(type) === -1 ? TYPE_NONE : type;
	}

	/**
	 * The type of a property of an object literal that is a function
	 * the checker and the record are known to write alike: one with no
	 * type parameter that returns a built-in type, `() => number`,
	 * each parameter of a type the record holds. Such a function is a
	 * subtype of no primitive and of no array, and none is one of it.
	 * @param value The node index of the property's value.
	 * @returns The function's type ID, or `VALUE_FUNCTION` for any
	 *      other function.
	 */
	#functionValue(value: number): number {
		const buffer = this.#buffer;
		const type = buffer.typeOfNode(typeNodeHandle(this.#reader, value));

		return this.#isBareFunction(type) ? type : VALUE_FUNCTION;
	}

	/**
	 * Whether a type is a function `#functionValue()` answers with.
	 * @param type The type ID.
	 * @returns `true` when it is.
	 */
	#isBareFunction(type: number): boolean {
		const buffer = this.#buffer;

		if (
			type < TYPE_INTRINSIC_COUNT ||
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			buffer.typeField(type, TY_SHAPE) !== TYS_FUNCTION ||
			buffer.typeParameters(type) !== 0
		) {
			return false;
		}

		const parameters = buffer.typeField(type, TY_DATA0);

		for (let i = 0; i < buffer.listCount(parameters); i++) {
			if (buffer.listItem(parameters, i) === TYPE_NONE) {
				return false;
			}
		}

		const returned = buffer.typeField(type, TY_DATA1);

		return returned !== TYPE_NONE && returned < TYPE_INTRINSIC_COUNT;
	}

	/**
	 * Whether two functions `#functionValue()` answers with are one
	 * type: the same parameters, each required, optional, or a rest as
	 * the other's is, and the same type returned. Two that differ may
	 * be a subtype one of the other, as one with fewer parameters is.
	 * Two arrays of one primitive are the same type wherever each is
	 * written, which is what two rest parameters alike are.
	 * @param first The type ID of one.
	 * @param second The type ID of the other.
	 * @returns `true` when they are.
	 */
	#isSameFunction(first: number, second: number): boolean {
		const buffer = this.#buffer;
		const ours = buffer.typeField(first, TY_DATA0);
		const theirs = buffer.typeField(second, TY_DATA0);
		const count = buffer.listCount(ours);

		if (
			count !== buffer.listCount(theirs) ||
			buffer.typeField(first, TY_DATA1) !==
				buffer.typeField(second, TY_DATA1)
		) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			const mine = buffer.listItem(ours, i);
			const other = buffer.listItem(theirs, i);

			if (
				this.#parameterMarker(first, i) !==
					this.#parameterMarker(second, i) ||
				(mine !== other &&
					(this.#optionalPrimitive(mine) === TYPE_NONE ||
						this.#optionalPrimitive(mine) !==
							this.#optionalPrimitive(other)) &&
					(this.#primitiveArray(mine) === TYPE_NONE ||
						this.#primitiveArray(mine) !==
							this.#primitiveArray(other)))
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * The primitive an optional parameter's type is a union of with
	 * `undefined`: the `number` of an `(a?: number) => 1`, whose
	 * parameter is recorded as `number | undefined`.
	 * @param type The parameter's type ID.
	 * @returns The primitive's type ID, or `TYPE_NONE` for any other
	 *      type.
	 */
	#optionalPrimitive(type: number): number {
		if (
			type < TYPE_INTRINSIC_COUNT ||
			(this.#buffer.typeField(type, TY_FLAGS) & TYF_UNION) === 0
		) {
			return TYPE_NONE;
		}

		const parts = this.#recordedParts(type);

		if (parts.length !== 2) {
			return TYPE_NONE;
		}

		const primitive =
			parts[0] === TYPE_UNDEFINED
				? parts[1]
				: parts[1] === TYPE_UNDEFINED
					? parts[0]
					: TYPE_NONE;

		return WIDENED_VALUES.indexOf(primitive) === -1 ? TYPE_NONE : primitive;
	}

	/**
	 * Whether one function `#functionValue()` answers with is a
	 * subtype of another by taking no more parameters: the first's are
	 * the second's first ones, and the two return the same type.
	 * `() => string` is one of `(a: string) => string`, and a union of
	 * the two is the second.
	 *
	 * A parameter may be optional, and then its type has `undefined`
	 * in it: one the first may leave out is one of the second's that
	 * has to be there, `(a?: number) => 1` of `(a: number) => 1`, and
	 * not the other way. That is said only of a primitive's parameter,
	 * which `undefined` is no part of, as `#optionalPrimitive()` reads
	 * it.
	 *
	 * The second may end in a rest parameter of one primitive, which
	 * stands for every parameter the first has from there on: each is
	 * that primitive's, optional or not, so `(a: number) => 1` and
	 * `() => 1` are subtypes of `(...a: number[]) => 1`. The first
	 * has none, since the checker counts one that has as taking more
	 * than any that has not, and two that both have one another way.
	 * @param first The type ID of the one with no more.
	 * @param second The type ID of the other.
	 * @returns `true` when it is, and `false` where it is not or that
	 *      is not known.
	 */
	#isShorterFunction(first: number, second: number): boolean {
		const buffer = this.#buffer;
		const ours = buffer.typeField(first, TY_DATA0);
		const theirs = buffer.typeField(second, TY_DATA0);
		const count = buffer.listCount(ours);
		const written = buffer.listCount(theirs);

		// What the second's rest parameter is an array of, where it has one.
		const rest =
			written !== 0 &&
			this.#parameterMarker(second, written - 1) === PARAMETER_REST
				? this.#primitiveArray(buffer.listItem(theirs, written - 1))
				: TYPE_NONE;
		const longer = rest === TYPE_NONE ? written : written - 1;

		if (
			(rest === TYPE_NONE && count > longer) ||
			buffer.typeField(first, TY_DATA1) !==
				buffer.typeField(second, TY_DATA1)
		) {
			return false;
		}

		let differs = count < longer || rest !== TYPE_NONE;

		// Each the rest parameter stands for is one of its elements.
		for (let i = longer; i < count; i++) {
			const marker = this.#parameterMarker(first, i);
			const mine = buffer.listItem(ours, i);

			if (
				(marker !== PARAMETER_REQUIRED &&
					marker !== PARAMETER_OPTIONAL) ||
				(mine !== rest && this.#optionalPrimitive(mine) !== rest)
			) {
				return false;
			}
		}

		for (let i = 0; i < longer; i++) {
			const theirMarker = this.#parameterMarker(second, i);

			if (
				theirMarker !== PARAMETER_REQUIRED &&
				theirMarker !== PARAMETER_OPTIONAL
			) {
				return false;
			}

			if (i >= count) {
				continue;
			}

			const ourMarker = this.#parameterMarker(first, i);
			const mine = buffer.listItem(ours, i);
			const other = buffer.listItem(theirs, i);

			if (
				ourMarker !== PARAMETER_REQUIRED &&
				ourMarker !== PARAMETER_OPTIONAL
			) {
				return false;
			}

			if (ourMarker === theirMarker) {
				if (
					mine !== other &&
					(this.#optionalPrimitive(mine) === TYPE_NONE ||
						this.#optionalPrimitive(mine) !==
							this.#optionalPrimitive(other))
				) {
					return false;
				}

				continue;
			}

			// One that has to be there is no subtype of one that may not be.
			if (
				ourMarker === PARAMETER_REQUIRED ||
				WIDENED_VALUES.indexOf(other) === -1 ||
				this.#optionalPrimitive(mine) !== other
			) {
				return false;
			}

			differs = true;
		}

		return differs;
	}

	/**
	 * Whether a class or an interface and an array are subtypes neither
	 * of the other, so that a union keeps both: `number[] | C`. An
	 * array is no subtype of one that declares a member an array lacks
	 * and has to have, and one that extends nothing and declares no
	 * `length` is no subtype of an array.
	 *
	 * The same is asked of a function: `C | (() => number)`. A function
	 * is no subtype of one that declares a member a function lacks and
	 * has to have, and one whose record is whole has no signature to
	 * be called by, so it is no subtype of a function.
	 * @param type The type ID, of the declaration or a reference to it.
	 * @param callable Whether it is a function it stands beside.
	 * @returns `true` when neither is; `false` where that is not known.
	 */
	#isApartFromArrays(type: number, callable = false): boolean {
		const buffer = this.#buffer;
		const record = this.#resolved(type);

		if (
			record < TYPE_INTRINSIC_COUNT ||
			(buffer.typeField(record, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) ===
				0 ||
			(callable &&
				(buffer.typeField(record, TY_SHAPE) & TYS_INEXACT) !== 0) ||
			this.#isDeclaredApart(record)
		) {
			return false;
		}

		const records = this.#declarationsOf(record);
		const bases = this.#basesOf(record);
		const array = this.#libArrayMembers(callable ? "Function" : "Array");
		const every = callable ? this.#libArrayMembers("Object") : array;

		if (
			records === null ||
			records.length !== 1 ||
			bases === null ||
			bases.length !== 0 ||
			array === null ||
			every === null
		) {
			return false;
		}

		const first = buffer.typeField(record, TY_MEMBER_FIRST);
		const count = buffer.typeField(record, TY_MEMBER_COUNT);
		let own = false;

		for (let member = first; member < first + count; member++) {
			const flags = buffer.memberField(member, TM_FLAGS);

			if ((flags & TMF_STATIC) !== 0) {
				continue;
			}

			const name = buffer.string(buffer.memberField(member, TM_NAME));

			if (name === "length" && !callable) {
				return false;
			}

			own ||=
				(flags & TMF_OPTIONAL) === 0 &&
				array.names.indexOf(name) === -1 &&
				every.names.indexOf(name) === -1;
		}

		return own;
	}

	/**
	 * The primitive an array that can be written to is an array of:
	 * `number` for a `number[]`. Such an array is a subtype of no
	 * primitive and of no other such array, and none is one of it, so
	 * a union keeps it as it is.
	 * @param type The type ID.
	 * @returns The element's type ID, or `TYPE_NONE` for any other type:
	 *      a tuple, a read-only array, which a `number[]` is a subtype
	 *      of, and an array of anything but one primitive.
	 */
	#primitiveArray(type: number): number {
		const buffer = this.#buffer;

		if (
			type < TYPE_INTRINSIC_COUNT ||
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			(buffer.typeField(type, TY_SHAPE) &
				(TYS_ARRAY | TYS_TUPLE | TYS_READONLY)) !==
				TYS_ARRAY
		) {
			return TYPE_NONE;
		}

		const items = buffer.typeField(type, TY_DATA0);
		const element =
			buffer.listCount(items) === 1
				? buffer.listItem(items, 0)
				: TYPE_NONE;

		return WIDENED_VALUES.indexOf(element) === -1 ? TYPE_NONE : element;
	}

	/**
	 * The type of a property of an object literal that is an array of
	 * one primitive: a name, a member, or a call typed as one, and an
	 * array literal where nothing around the object literal gives it a
	 * type, which the checker then reads by its elements alone. Each
	 * element of the literal has to be one `#widenedValue()` reads as
	 * the array's primitive: a hole adds `undefined`, and a name whose
	 * type is a literal may keep it, `1[]`.
	 * @param value The node index of the property's value.
	 * @param literal The object literal's type ID.
	 * @param property The node index of the property.
	 * @returns The array's type ID, or `TYPE_NONE` for any other value.
	 */
	#arrayValue(value: number, literal: number, property: number): number {
		const reader = this.#reader;
		const kind = value === 0 ? 0 : reader.kind(value);

		if (
			kind === N_ArrayExpression
				? !this.#isFreeLiteral(literal)
				: kind !== N_Identifier &&
					kind !== N_MemberExpression &&
					kind !== N_CallExpression
		) {
			return TYPE_NONE;
		}

		const type = this.#resolved(
			this.#buffer.typeOfNode(typeNodeHandle(reader, value)),
		);

		const element = this.#primitiveArray(type);

		if (element === TYPE_NONE) {
			return TYPE_NONE;
		}

		if (kind === N_ArrayExpression) {
			const elements = reader.field(value, NODE_A);
			const size = reader.listSize(elements);

			for (let i = 0; i < size; i++) {
				const item = reader.listItem(elements, i);

				if (
					item === 0 ||
					this.#widenedValue(item, property) !== element
				) {
					return TYPE_NONE;
				}
			}
		}

		return type;
	}

	/**
	 * Whether a type is an object literal's whose record is all of it
	 * and holds nothing but plain values: every member a property, not
	 * a method or an accessor, whose type is a primitive, a literal,
	 * `null`, `undefined`, another such object's, or `{}`, an object
	 * literal with no property.
	 * @param type The type ID.
	 * @param depth How many objects deep to look.
	 * @returns `true` when it is.
	 */
	#isPlainRecord(type: number, depth: number): boolean {
		const buffer = this.#buffer;

		if (
			depth === 0 ||
			type < TYPE_INTRINSIC_COUNT ||
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			buffer.typeField(type, TY_SHAPE) !== TYS_ANONYMOUS ||
			buffer.typeField(type, TY_MEMBER_COUNT) === 0
		) {
			return false;
		}

		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);

		for (let member = first; member < first + count; member++) {
			const held = buffer.memberField(member, TM_TYPE);

			// A name written twice is one member, and an error.
			for (let before = first; before < member; before++) {
				if (
					buffer.memberField(before, TM_NAME) ===
					buffer.memberField(member, TM_NAME)
				) {
					return false;
				}
			}

			if (buffer.memberField(member, TM_FLAGS) !== 0) {
				return false;
			}

			if (
				WIDENED_VALUES.indexOf(held) !== -1 ||
				held === TYPE_NULL ||
				held === TYPE_UNDEFINED ||
				held === TYPE_TRUE ||
				held === TYPE_FALSE
			) {
				continue;
			}

			if (
				held < TYPE_INTRINSIC_COUNT ||
				((buffer.typeField(held, TY_FLAGS) &
					(TYF_STRING_LITERAL |
						TYF_NUMBER_LITERAL |
						TYF_BIGINT_LITERAL)) ===
					0 &&
					!this.#isPlainRecord(held, depth - 1) &&
					!this.#isEmptyObject(held))
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether a type is an object literal's whose every member is a
	 * property typed as a string, a number, a bigint, a boolean,
	 * `null`, `undefined`, another such object, or `{}`: what
	 * `#widenedRecords()` lists as it is written.
	 * @param type The type ID.
	 * @param depth How many objects deep to look.
	 * @returns `true` when it is.
	 */
	#isWidenedRecord(type: number, depth: number): boolean {
		const buffer = this.#buffer;

		if (!this.#isPlainRecord(type, depth)) {
			return false;
		}

		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);

		for (let member = first; member < first + count; member++) {
			const held = buffer.memberField(member, TM_TYPE);

			if (
				held !== TYPE_NULL &&
				held !== TYPE_UNDEFINED &&
				WIDENED_VALUES.indexOf(held) === -1 &&
				!this.#isEmptyObject(held) &&
				!this.#isWidenedRecord(held, depth - 1)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether two objects `#isPlainRecord()` reads are written alike:
	 * the same names in the same order, each with the same type. A
	 * union lists two such once.
	 * @param first One type ID.
	 * @param second The other.
	 * @param depth How many objects deep to compare.
	 * @returns `true` when they are.
	 */
	#isSameRecord(first: number, second: number, depth: number): boolean {
		const buffer = this.#buffer;
		const count = buffer.typeField(first, TY_MEMBER_COUNT);

		if (
			depth === 0 ||
			count !== buffer.typeField(second, TY_MEMBER_COUNT)
		) {
			return false;
		}

		const ours = buffer.typeField(first, TY_MEMBER_FIRST);
		const theirs = buffer.typeField(second, TY_MEMBER_FIRST);

		for (let i = 0; i < count; i++) {
			const mine = buffer.memberField(ours + i, TM_TYPE);
			const other = buffer.memberField(theirs + i, TM_TYPE);

			if (
				buffer.string(buffer.memberField(ours + i, TM_NAME)) !==
					buffer.string(buffer.memberField(theirs + i, TM_NAME)) ||
				(mine !== other &&
					!(
						this.#isEmptyObject(mine) && this.#isEmptyObject(other)
					) &&
					(!this.#isPlainRecord(mine, depth) ||
						!this.#isPlainRecord(other, depth) ||
						!this.#isSameRecord(mine, other, depth - 1)))
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether a type is the empty object type, `{}`: an object type with
	 * no member, no signature, and nothing its record leaves out.
	 * @param type The type ID.
	 * @returns `true` when it is.
	 */
	#isEmptyObject(type: number): boolean {
		const buffer = this.#buffer;

		return (
			type >= TYPE_INTRINSIC_COUNT &&
			buffer.typeField(type, TY_FLAGS) === TYF_OBJECT &&
			buffer.typeField(type, TY_SHAPE) === TYS_ANONYMOUS &&
			buffer.typeField(type, TY_MEMBER_COUNT) === 0
		);
	}

	/**
	 * Whether a property of an object literal is under a symbol: a key
	 * computed from a well-known symbol, or from a value typed `symbol`.
	 * @param property The property's node index.
	 * @returns `true` when it is.
	 */
	#isUnderSymbol(property: number): boolean {
		const reader = this.#reader;

		if ((reader.flags(property) & NF_COMPUTED) === 0) {
			return false;
		}

		const first = reader.field(property, NODE_A);
		const key = this.#buffer.typeOfNode(typeNodeHandle(reader, first));

		return (
			this.#symbolKey(first) !== null ||
			(this.#literalKey(key) === null &&
				this.#computedIndex(key) === TMF_INDEX_SYMBOL)
		);
	}

	/**
	 * Adds a property's type to those an index signature is typed by.
	 * @param types The types so far, `null` once one was not known.
	 * @param type The type to add.
	 * @returns The types, `null` as it was given.
	 */
	#gathered(types: number[] | null, type: number): number[] | null {
		if (types !== null && types.indexOf(type) === -1) {
			types.push(type);
		}

		return types;
	}

	/**
	 * The types an index signature is typed by, in the order a union
	 * lists them: the primitives, then a class or an interface, then
	 * `null` and `undefined`.
	 *
	 * The checker reduces the union by subtype, and one object type
	 * may be a subtype of another. That is not compared here, so an
	 * object type is listed only where it is the one type there is
	 * besides `null`, `undefined`, and the primitives, which are
	 * subtypes of none that declares a member — but for an object
	 * literal of plain values, `{ b: 1 }`, which stands beside a
	 * primitive and an array of one, listed after them, and
	 * beside another written alike, which is the same type. A
	 * primitive is never what the reduction drops, though it has every
	 * member the literal has: `string | { length: number }` for a
	 * `"x"` beside `{ length: 1 }`. Two literals written unlike are
	 * each listed, as `#widenedRecords()` has them.
	 *
	 * The one comparison that needs no structure is with `{}`: every
	 * type here but `null` and `undefined` is a subtype of it, so where
	 * a property is `{}` that is all the union keeps of them. Beside
	 * object literals of plain values, though, the checker reads a `{}`
	 * as one of them, with every member to lack: `{ a?: undefined }`
	 * beside an `{ a: 1 }`. That is answered where nothing else stands
	 * with them but `null`, `undefined`, and primitives, which are
	 * listed first:
	 * `number | { a?: undefined } | { a: number }`.
	 * @param types The types, `null` when not known.
	 * @returns The same types in order, `null` as it was given and where
	 *      the union is not one this can reduce.
	 */
	#ordered(types: number[] | null): number[] | null {
		if (types === null) {
			return null;
		}

		let ordered = WIDENED_VALUES.filter(type => types.indexOf(type) !== -1);
		const records: number[] = [];

		// The object literals and the first `{}`, in the order written.
		const literals: number[] = [];
		let object = TYPE_NONE;
		let array = TYPE_NONE;
		let empty = TYPE_NONE;
		let callable = TYPE_NONE;
		let reduced = true;
		let plain = false;

		for (let i = 0; i < types.length; i++) {
			if (types[i] === VALUE_FUNCTION) {
				reduced = false;
				continue;
			}

			if (types[i] < TYPE_INTRINSIC_COUNT) {
				continue;
			}

			/*
			 * A function stands beside the primitives and an array.
			 * Two written alike are one type. One whose parameters
			 * are the first of another's is a subtype of it, and the
			 * union keeps the other. Two that differ otherwise may be
			 * a subtype one of the other, as any is of one that
			 * returns nothing.
			 */
			if (this.#isBareFunction(types[i])) {
				if (callable === TYPE_NONE) {
					callable = types[i];
				} else if (this.#isShorterFunction(callable, types[i])) {
					callable = types[i];
				} else {
					reduced &&=
						this.#isSameFunction(callable, types[i]) ||
						this.#isShorterFunction(types[i], callable);
				}

				continue;
			}

			/*
			 * An array of one primitive stands beside the primitives.
			 * Two of different primitives are listed in the order the
			 * checker made them in, which nothing here says.
			 */
			const element = this.#primitiveArray(types[i]);

			if (element !== TYPE_NONE) {
				reduced &&=
					array === TYPE_NONE ||
					this.#primitiveArray(array) === element;
				array = types[i];
				continue;
			}

			if (this.#isEmptyObject(types[i])) {
				if (empty === TYPE_NONE) {
					literals.push(types[i]);
				}

				empty = types[i];
				continue;
			}

			const record = types[i];

			if (this.#isPlainRecord(record, LOOKUP_DEPTH)) {
				reduced &&=
					object === TYPE_NONE ||
					this.#isPlainRecord(object, LOOKUP_DEPTH);

				plain = true;

				if (
					!records.some(known =>
						this.#isSameRecord(known, record, LOOKUP_DEPTH),
					)
				) {
					records.push(record);
					literals.push(record);
				}

				// The first of two written alike is the one listed.
				if (object === TYPE_NONE) {
					object = record;
				}

				continue;
			}

			reduced &&=
				(ordered.length === 0 || this.#hasOwnMember(record)) &&
				(object === TYPE_NONE ||
					this.#isSameType(object, record, LOOKUP_DEPTH));
			object = record;
		}

		// A function is a subtype of an object type with no member of
		// its own that a function lacks.
		reduced &&=
			callable === TYPE_NONE ||
			object === TYPE_NONE ||
			(!plain && this.#isApartFromArrays(object, true));

		// Object literals written unlike are read together.
		const widened =
			reduced && records.length > 1
				? this.#widenedRecords(records)
				: null;

		if (records.length > 1 && widened === null) {
			return null;
		}

		// An object literal beside `{}` is read with it, member by member.
		if (empty !== TYPE_NONE && plain) {
			const together = reduced ? this.#widenedRecords(literals) : null;

			if (together === null) {
				return null;
			}

			if (array !== TYPE_NONE) {
				ordered.push(array);
			}

			ordered = ordered.concat(together);
		} else if (empty !== TYPE_NONE) {
			ordered = [empty];
		} else if (
			!reduced ||
			(array !== TYPE_NONE &&
				object !== TYPE_NONE &&
				!plain &&
				!this.#isApartFromArrays(object))
		) {
			return null;
		} else {
			// An array is made before the literals are widened.
			if (array !== TYPE_NONE) {
				ordered.push(array);
			}

			if (widened !== null) {
				for (let i = 0; i < widened.length; i++) {
					ordered.push(widened[i]);
				}
			} else if (object !== TYPE_NONE) {
				ordered.push(object);
			}

			if (callable !== TYPE_NONE) {
				ordered.push(callable);
			}
		}

		if (types.indexOf(TYPE_NULL) !== -1) {
			ordered.push(TYPE_NULL);
		}

		if (types.indexOf(TYPE_UNDEFINED) !== -1) {
			ordered.push(TYPE_UNDEFINED);
		}

		return ordered;
	}

	/**
	 * Whether a class or an interface declares a member of its instances
	 * itself. One with none is the empty object type to the checker's
	 * reduction, which every primitive is a subtype of, so a union
	 * drops a primitive beside it: `C`, and not `string | C`, for a
	 * `class C {}`.
	 * @param type The type ID, of the declaration or a reference to it.
	 * @returns `true` when it declares one.
	 */
	#hasOwnMember(type: number): boolean {
		const buffer = this.#buffer;
		const record = this.#resolved(type);
		const first = buffer.typeField(record, TY_MEMBER_FIRST);
		const count = buffer.typeField(record, TY_MEMBER_COUNT);

		for (let member = first; member < first + count; member++) {
			if ((buffer.memberField(member, TM_FLAGS) & TMF_STATIC) === 0) {
				return true;
			}
		}

		return false;
	}

	/**
	 * What the checker makes of object literals of plain values that an
	 * index signature is typed by together, where they are written
	 * unlike: each gets the members the others have and it lacks, after
	 * its own and in the order the literals first write them, optional
	 * and `undefined` — `{ b: number; d?: undefined }` and
	 * `{ d: number; b?: undefined }` for `{ b: 1 }` and `{ d: 2 }`.
	 * Two with the same members of the same types in another order are
	 * one type, the first's.
	 *
	 * A member may be an object literal of such values itself, and the
	 * checker reads it together with the object literals under its name
	 * in the others, the same way and at any depth:
	 * `{ a: { x: number; y?: undefined } }` for the `{ a: { x: 1 } }`
	 * beside `{ a: { y: 2 } }`. A `{}` under the name is one of them,
	 * with every member to lack: `{ a: { x?: undefined } }` for an
	 * `{ a: {} }` beside the same.
	 * @param records The type ID of each, in the order written, no two
	 *      written alike.
	 * @returns The type ID of each as it is listed, or `null` where a
	 *      member is anything but a string, a number, a bigint, a
	 *      boolean, `null`, `undefined`, or an object of those. A member
	 *      that is `undefined` is told from a missing one by not being
	 *      optional.
	 */
	#widenedRecords(records: number[]): number[] | null {
		const together = this.#readTogether(records, LOOKUP_DEPTH);

		if (together === null) {
			return null;
		}

		const kept: number[] = [];

		// The same members in another order: the first is listed.
		for (let i = 0; i < together.length; i++) {
			if (
				!kept.some(known =>
					this.#isSameShape(known, together[i], LOOKUP_DEPTH),
				)
			) {
				kept.push(together[i]);
			}
		}

		return kept;
	}

	/**
	 * Each of several object literals of plain values as the checker
	 * reads it beside the others: with the members it lacks, and with
	 * each member that is such an object read beside those under its
	 * name in the others.
	 * @param records The type ID of each, in the order written.
	 * @param depth How many objects deep to read.
	 * @returns The type ID of each, in the same order, or `null` where
	 *      a member is not one `#widenedRecords()` reads.
	 */
	#readTogether(records: number[], depth: number): number[] | null {
		const buffer = this.#buffer;
		const names: number[] = [];
		const texts: string[] = [];
		const members: Map<string, number>[] = [];

		if (depth === 0) {
			return null;
		}

		for (let i = 0; i < records.length; i++) {
			const first = buffer.typeField(records[i], TY_MEMBER_FIRST);
			const count = buffer.typeField(records[i], TY_MEMBER_COUNT);
			const own = new Map<string, number>();

			for (let member = first; member < first + count; member++) {
				const type = buffer.memberField(member, TM_TYPE);
				const name = buffer.memberField(member, TM_NAME);
				const text = buffer.string(name);

				if (
					buffer.memberField(member, TM_FLAGS) !== 0 ||
					(type !== TYPE_NULL &&
						type !== TYPE_UNDEFINED &&
						WIDENED_VALUES.indexOf(type) === -1 &&
						!this.#isEmptyObject(type) &&
						!this.#isWidenedRecord(type, depth))
				) {
					return null;
				}

				own.set(text, type);

				if (texts.indexOf(text) === -1) {
					texts.push(text);
					names.push(name);
				}
			}

			members.push(own);
		}

		// The objects under one name are read together in turn.
		for (let i = 0; i < texts.length; i++) {
			const held: number[] = [];
			const owners: number[] = [];

			for (let at = 0; at < members.length; at++) {
				const type = members[at].get(texts[i]);

				if (
					type !== undefined &&
					type !== TYPE_NULL &&
					type !== TYPE_UNDEFINED &&
					WIDENED_VALUES.indexOf(type) === -1
				) {
					held.push(type);
					owners.push(at);
				}
			}

			if (held.length < 2) {
				continue;
			}

			const together = this.#readTogether(held, depth - 1);

			if (together === null) {
				return null;
			}

			for (let at = 0; at < owners.length; at++) {
				members[owners[at]].set(texts[i], together[at]);
			}
		}

		return records.map((record, at) => {
			const first = buffer.typeField(record, TY_MEMBER_FIRST);
			const count = buffer.typeField(record, TY_MEMBER_COUNT);
			const types: number[] = [];
			const missing: number[] = [];
			let changed = false;

			for (let member = first; member < first + count; member++) {
				const type = members[at].get(
					buffer.string(buffer.memberField(member, TM_NAME)),
				)!;

				changed ||= type !== buffer.memberField(member, TM_TYPE);
				types.push(type);
			}

			for (let i = 0; i < names.length; i++) {
				if (!members[at].has(texts[i])) {
					missing.push(names[i]);
				}
			}

			const own = changed ? buffer.derivedObject(record, types) : record;

			return missing.length === 0
				? own
				: buffer.widenedObject(own, missing);
		});
	}

	/**
	 * Whether two objects `#readTogether()` made are one type: the
	 * same names, in any order, each with the same flags and the same
	 * type.
	 * @param first One type ID.
	 * @param second The other.
	 * @param depth How many objects deep to compare.
	 * @returns `true` when they are.
	 */
	#isSameShape(first: number, second: number, depth: number): boolean {
		const buffer = this.#buffer;

		if (first === second) {
			return true;
		}

		if (
			depth === 0 ||
			first < TYPE_INTRINSIC_COUNT ||
			second < TYPE_INTRINSIC_COUNT
		) {
			return false;
		}

		const count = buffer.typeField(first, TY_MEMBER_COUNT);
		const ours = buffer.typeField(first, TY_MEMBER_FIRST);
		const theirs = buffer.typeField(second, TY_MEMBER_FIRST);

		if (count !== buffer.typeField(second, TY_MEMBER_COUNT)) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			const name = buffer.string(buffer.memberField(ours + i, TM_NAME));
			let found = false;

			for (let other = theirs; other < theirs + count; other++) {
				if (
					buffer.string(buffer.memberField(other, TM_NAME)) === name
				) {
					found =
						buffer.memberField(other, TM_FLAGS) ===
							buffer.memberField(ours + i, TM_FLAGS) &&
						this.#isSameShape(
							buffer.memberField(ours + i, TM_TYPE),
							buffer.memberField(other, TM_TYPE),
							depth - 1,
						);
					break;
				}
			}

			if (!found) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Reads off a declaration what its record leaves out: a member
	 * under a well-known symbol, an index signature keyed by a symbol or
	 * a template pattern, and for an object literal a member under a
	 * computed key and what it spreads in.
	 * @param type The ID of a record marked inexact.
	 * @returns What it leaves out, or `null` where that is more than
	 *      this can say: a call signature, a key computed from anything
	 *      but a well-known symbol or, in an object literal, one string
	 *      or number literal, an index signature keyed by a named type,
	 *      and any record of another file.
	 */
	#readUnrecorded(type: number): Unrecorded | null {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const handle = buffer.typeField(type, TY_NODE);
		const unrecorded: Unrecorded = {
			names: [],
			positions: null,
			indexes: [],
			spreads: [],
			computed: 0,
			size: 0,
			values: null,
			numeric: null,
			symbolic: null,
		};

		// A record of another file's: the list its buffer wrote says.
		if (handle === 0) {
			return this.#readExtra(type, unrecorded) ? unrecorded : null;
		}

		const node = typeNodeAtHandle(reader, handle);
		const kind = reader.kind(node);

		if (kind === N_ObjectExpression) {
			const properties = reader.field(node, NODE_A);
			const size = reader.listSize(properties);
			let values: number[] | null = [];
			let numeric: number[] | null = [];
			let symbolic: number[] | null = [];
			const positions: number[] = [];

			for (let i = 0; i < size; i++) {
				const property = reader.listItem(properties, i);
				const first = reader.field(property, NODE_A);

				if (reader.kind(property) === N_SpreadElement) {
					values = null;
					numeric = null;
					symbolic = null;
					unrecorded.spreads.push(
						this.#resolved(
							buffer.typeOfNode(typeNodeHandle(reader, first)),
						),
					);

					continue;
				}

				let value = this.#widenedValue(
					reader.field(property, NODE_B),
					property,
				);

				if (value === VALUE_FUNCTION) {
					value = this.#functionValue(reader.field(property, NODE_B));
				}

				if (
					value === TYPE_NONE &&
					(reader.flags(property) & MKIND_MASK) >>> MKIND_SHIFT === 0
				) {
					value = this.#arrayValue(
						reader.field(property, NODE_B),
						type,
						property,
					);
				}

				// A member under a symbol is no part of a string's index.
				if (!this.#isUnderSymbol(property)) {
					values =
						value === TYPE_NONE
							? null
							: this.#gathered(values, value);
				}

				if ((reader.flags(property) & NF_COMPUTED) === 0) {
					/*
					 * A name written as it is: a number's where a number
					 * is written — and not a bigint, `5n` — or a string
					 * or a name that reads as one. An escape leaves the
					 * name untold.
					 */
					const text = reader.text(first);
					const quoted = text.startsWith('"') || text.startsWith("'");
					const plain = quoted ? text.slice(1, -1) : text;

					if (
						text.includes("\\") ||
						(quoted || reader.kind(first) !== N_Literal
							? isNumericName(plain)
							: !text.endsWith("n"))
					) {
						numeric =
							value === TYPE_NONE || text.includes("\\")
								? null
								: this.#gathered(numeric, value);
					}
				}

				if ((reader.flags(property) & NF_COMPUTED) !== 0) {
					const key = buffer.typeOfNode(
						typeNodeHandle(reader, first),
					);
					const symbol = this.#symbolKey(first);
					const name = symbol ?? this.#literalKey(key);

					if (symbol !== null) {
						symbolic =
							value === TYPE_NONE
								? null
								: this.#gathered(symbolic, value);
					}

					if (name !== null) {
						if (symbol === null && isNumericName(name)) {
							numeric =
								value === TYPE_NONE
									? null
									: this.#gathered(numeric, value);
						}

						unrecorded.names.push(name);

						positions.push(reader.start(property));

						continue;
					}

					/*
					 * A key that is no one name makes an index signature.
					 * It is readonly in a literal read as constant, which
					 * only a literal nothing around gives a type to is
					 * known not to be.
					 */
					const index = this.#computedIndex(key);

					/*
					 * A symbol read off anything but a name may be one of
					 * its own, as a class's `static readonly` one is,
					 * which names a member the walk has no name for.
					 */
					if (
						index === 0 ||
						!this.#isFreeLiteral(type) ||
						(index === TMF_INDEX_SYMBOL &&
							reader.kind(first) !== N_Identifier)
					) {
						return null;
					}

					unrecorded.computed |= index;

					if (index === TMF_INDEX_NUMBER) {
						numeric =
							value === TYPE_NONE
								? null
								: this.#gathered(numeric, value);
					} else if (index !== TMF_INDEX_STRING) {
						symbolic =
							value === TYPE_NONE
								? null
								: this.#gathered(symbolic, value);
					}
				}
			}

			unrecorded.size = size;
			unrecorded.positions = positions;
			unrecorded.values = this.#ordered(values);
			unrecorded.numeric = this.#ordered(numeric);
			unrecorded.symbolic = this.#ordered(symbolic);

			return unrecorded;
		}

		if (kind === N_ClassDeclaration || kind === N_ClassExpression) {
			return this.#readUnrecordedClass(node, unrecorded)
				? unrecorded
				: null;
		}

		// Every declaration of an interface, or the one type literal.
		const nodes =
			kind === N_TSTypeLiteral ? [node] : this.#interfaceNodes.get(type);

		if (nodes === undefined) {
			return null;
		}

		for (let i = 0; i < nodes.length; i++) {
			const members =
				kind === N_TSTypeLiteral
					? reader.field(node, NODE_A)
					: reader.field(reader.field(nodes[i], NODE_B), NODE_A);
			const size = reader.listSize(members);

			for (let j = 0; j < size; j++) {
				const member = reader.listItem(members, j);
				const memberKind = reader.kind(member);

				if (
					memberKind === N_TSPropertySignature ||
					memberKind === N_TSMethodSignature
				) {
					if ((reader.flags(member) & NF_COMPUTED) !== 0) {
						const name = this.#symbolKey(
							reader.field(member, NODE_A),
						);

						if (name === null) {
							return null;
						}

						unrecorded.names.push(name);
					}

					continue;
				}

				// The record's shape says it has one, and no list does.
				if (
					memberKind === N_TSCallSignatureDeclaration ||
					memberKind === N_TSConstructSignatureDeclaration
				) {
					continue;
				}

				const indexes =
					memberKind === N_TSIndexSignature
						? this.#indexSignaturesAt(member)
						: null;

				// A key that is no key type this reads.
				if (indexes === null) {
					return null;
				}

				for (let k = 0; k < indexes.length; k++) {
					unrecorded.indexes.push(indexes[k]);
				}
			}
		}

		return unrecorded;
	}

	/**
	 * Reads off a record's own list what its member run leaves out: the
	 * members under a well-known symbol and the index signatures keyed
	 * by anything but `string` or `number`, which the walk lists for a
	 * class, an interface, and a type literal.
	 * @param type The record's type ID.
	 * @param unrecorded What is left out, added to.
	 * @returns `false` where that is more than the list says: a record
	 *      with no list or one that is not all of it, a call or construct
	 *      signature, and an index signature whose key is no key type
	 *      this reads.
	 */
	#readExtra(type: number, unrecorded: Unrecorded): boolean {
		const buffer = this.#buffer;
		const extra = buffer.extraMembers(type);
		const size = buffer.listCount(extra);

		if (
			size === 0 ||
			buffer.listItem(extra, 0) !== 1 ||
			buffer.callSignature(type) !== TYPE_NONE ||
			buffer.constructSignature(type) !== TYPE_NONE
		) {
			return false;
		}

		for (let at = 1; at < size; at += MEMBER_WORDS) {
			const flags = buffer.listItem(extra, at + TM_FLAGS);

			if ((flags & TMF_SYMBOL) !== 0) {
				unrecorded.names.push(
					buffer.string(buffer.listItem(extra, at + TM_NAME)),
				);
				continue;
			}

			const indexes =
				(flags & TMF_INDEX_KEYED) === 0
					? null
					: this.#keyedSignatures(
							this.#resolved(
								buffer.listItem(extra, at + TM_NAME),
							),
							buffer.listItem(extra, at + TM_TYPE),
							(flags & TMF_READONLY) !== 0,
						);

			if (indexes === null) {
				return false;
			}

			for (let i = 0; i < indexes.length; i++) {
				unrecorded.indexes.push(indexes[i]);
			}
		}

		return true;
	}

	/**
	 * A member under a well-known symbol among what a record's member
	 * run leaves out, following heritage.
	 * @param type The type ID, resolved.
	 * @param name The member's name as it is listed, `[Symbol.iterator]`.
	 * @param depth How many hops remain.
	 * @returns A pool handle the member's group is read through, field
	 *      by field, or `0` for a type with no such member on its list.
	 */
	#findExtra(type: number, name: string, depth: number): number {
		if (type === TYPE_NONE || depth === 0 || !name.startsWith("[")) {
			return 0;
		}

		const buffer = this.#buffer;

		type = this.#holder(this.#resolved(type), name);

		const extra = buffer.extraMembers(type);
		const size = buffer.listCount(extra);

		for (let at = 1; at < size; at += MEMBER_WORDS) {
			if (
				(buffer.listItem(extra, at + TM_FLAGS) & TMF_SYMBOL) !== 0 &&
				buffer.string(buffer.listItem(extra, at + TM_NAME)) === name
			) {
				// Read as a list of its own: `listItem(found, TM_TYPE)`.
				return extra + at;
			}
		}

		if (
			(buffer.typeField(type, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) !==
			0
		) {
			const bases = buffer.typeField(type, TY_DATA0);

			for (let i = 0; i < buffer.listCount(bases); i++) {
				const found = this.#findExtra(
					buffer.listItem(bases, i),
					name,
					depth - 1,
				);

				if (found !== 0) {
					return found;
				}
			}
		}

		return 0;
	}

	/**
	 * Reads off a class's body what its instances' record leaves out.
	 * @param node The class's node index.
	 * @param unrecorded What is left out, added to.
	 * @returns `false` where that is more than this can say: a key
	 *      computed from anything but a well-known symbol, an index
	 *      signature keyed by anything but a symbol, and a parameter
	 *      property that is a pattern.
	 */
	#readUnrecordedClass(node: number, unrecorded: Unrecorded): boolean {
		const reader = this.#reader;
		const members = reader.field(reader.field(node, NODE_C), NODE_A);
		const size = reader.listSize(members);

		for (let i = 0; i < size; i++) {
			const member = reader.listItem(members, i);
			const kind = reader.kind(member);
			const flags = reader.flags(member);

			if (
				(kind === N_MethodDefinition ||
					kind === N_TSAbstractMethodDefinition) &&
				(flags & MKIND_MASK) >>> MKIND_SHIFT === MKIND_CONSTRUCTOR
			) {
				const parameters = reader.field(
					reader.field(member, NODE_B),
					NODE_B,
				);

				for (let j = 0; j < reader.listSize(parameters); j++) {
					const parameter = reader.listItem(parameters, j);
					let binding = reader.field(parameter, NODE_A);

					if (reader.kind(parameter) !== N_TSParameterProperty) {
						continue;
					}

					if (reader.kind(binding) === N_AssignmentPattern) {
						binding = reader.field(binding, NODE_A);
					}

					if (reader.kind(binding) !== N_Identifier) {
						return false;
					}
				}

				continue;
			}

			// A static member is the constructor's, not an instance's.
			if ((flags & NF_STATIC) !== 0) {
				continue;
			}

			if (kind === N_TSIndexSignature) {
				const indexes = this.#indexSignaturesAt(member);

				if (indexes === null) {
					return false;
				}

				for (let j = 0; j < indexes.length; j++) {
					unrecorded.indexes.push(indexes[j]);
				}

				continue;
			}

			if (
				(flags & NF_COMPUTED) === 0 ||
				(kind !== N_MethodDefinition &&
					kind !== N_TSAbstractMethodDefinition &&
					kind !== N_PropertyDefinition &&
					kind !== N_TSAbstractPropertyDefinition &&
					kind !== N_AccessorProperty &&
					kind !== N_TSAbstractAccessorProperty)
			) {
				continue;
			}

			const name = this.#symbolKey(reader.field(member, NODE_A));

			if (name === null) {
				return false;
			}

			unrecorded.names.push(name);
		}

		return true;
	}

	/**
	 * The name a member has under a key that is a symbol the file made:
	 * `[key]`, for a `key` declared `const key: unique symbol` or
	 * `const key = Symbol()`. The checker names the member for the
	 * symbol's declaration, so the name is the declaration's and the key
	 * has to be typed as that symbol: a copy of it kept in another name
	 * is a plain `symbol`, and names nothing.
	 * @param key The key's node index, an identifier.
	 * @returns The name, or `null` for a key that is no such symbol: one
	 *      a class declares, one of two the file declares under the same
	 *      name, which one name cannot tell apart, and one another file
	 *      declares, unless it is imported from the file that made it,
	 *      whose buffer was given: that one is named as that file
	 *      exports it, whatever the import calls it here.
	 */
	#madeSymbolKey(key: number): string | null {
		const reader = this.#reader;
		const buffer = this.#buffer;
		const type = buffer.typeOfNode(typeNodeHandle(reader, key));

		if (
			type < TYPE_INTRINSIC_COUNT ||
			buffer.typeField(type, TY_FLAGS) !== TYF_UNIQUE_SYMBOL
		) {
			return null;
		}

		let names = this.#madeSymbols;

		if (names === null) {
			const times = new Map<string, number>();
			const declared: [number, string][] = [];

			names = new Map();

			/*
			 * The handle a symbol's type carries, to the name declared
			 * with it: the name itself for `const key = Symbol()`, and
			 * the type its annotation writes for `unique symbol`. Only a
			 * variable's own name is one, and nothing a pattern binds.
			 */
			const named = new Map<number, string>();

			for (let node = 1; node < reader.nodeCount; node++) {
				if (reader.kind(node) !== N_VariableDeclarator) {
					continue;
				}

				const id = reader.field(node, NODE_A);

				if (reader.kind(id) !== N_Identifier) {
					continue;
				}

				// The name ends where its annotation begins.
				const nameEnd = reader.field(id, NODE_A);
				const name = reader.source.slice(
					reader.start(id),
					nameEnd === 0 ? reader.end(id) : nameEnd,
				);
				const annotation = reader.field(id, NODE_B);

				named.set(typeNodeHandle(reader, id), name);

				if (annotation !== 0) {
					named.set(
						typeNodeHandle(
							reader,
							reader.field(annotation, NODE_A),
						),
						name,
					);
				}
			}

			// The buffer of the first symbol imported under each name.
			const origins = new Map<string, number>();

			for (let id = TYPE_INTRINSIC_COUNT; id < buffer.typeCount; id++) {
				if (buffer.typeField(id, TY_FLAGS) !== TYF_UNIQUE_SYMBOL) {
					continue;
				}

				const made = buffer.typeField(id, TY_DATA0);

				/*
				 * A symbol another file made is named as it is there,
				 * whatever the import calls it, and two bindings of the
				 * one symbol count once.
				 */
				if (made !== 0) {
					const theirs = buffer.string(made - 1);
					const from = buffer.typeField(id, TY_DATA1);

					if (origins.get(theirs) !== from) {
						times.set(theirs, (times.get(theirs) ?? 0) + 1);
						origins.set(theirs, from);
					}

					declared.push([id, theirs]);
					continue;
				}

				const name = named.get(buffer.typeField(id, TY_NODE));

				if (name === undefined) {
					continue;
				}

				// Two of one name are told apart by neither: both count.
				times.set(name, (times.get(name) ?? 0) + 1);

				// An escape leaves the name untold.
				if (!name.includes("\\")) {
					declared.push([id, name]);
				}
			}

			for (let i = 0; i < declared.length; i++) {
				if (times.get(declared[i][1]) === 1) {
					names.set(declared[i][0], `[${declared[i][1]}]`);
				}
			}

			this.#madeSymbols = names;
		}

		return names.get(type) ?? null;
	}

	/**
	 * The name a member has under a key written as a well-known symbol,
	 * `Symbol.iterator`: `[Symbol.iterator]`. `Symbol` has to be the
	 * global, which it is taken to be only in a file that writes the name
	 * nowhere but before a `.` and as what is called, where it can
	 * declare nothing.
	 * @param key The key expression's node index.
	 * @returns The name, or `null` for any other key.
	 */
	#symbolKey(key: number): string | null {
		const reader = this.#reader;

		if (reader.kind(key) === N_Identifier) {
			return this.#madeSymbolKey(key);
		}

		if (
			reader.kind(key) !== N_MemberExpression ||
			(reader.flags(key) & NF_COMPUTED) !== 0
		) {
			return null;
		}

		const object = reader.field(key, NODE_A);
		const property = reader.field(key, NODE_B);

		if (
			reader.kind(object) !== N_Identifier ||
			reader.kind(property) !== N_Identifier ||
			reader.text(object) !== "Symbol"
		) {
			return null;
		}

		if (this.#symbolIsGlobal === null) {
			let written = 0;
			let read = 0;

			for (let node = 1; node < reader.nodeCount; node++) {
				const kind = reader.kind(node);

				if (kind === N_Identifier) {
					if (
						reader.end(node) - reader.start(node) === 6 &&
						reader.text(node) === "Symbol"
					) {
						written++;
					}

					continue;
				}

				if (
					(kind !== N_MemberExpression ||
						(reader.flags(node) & NF_COMPUTED) !== 0) &&
					kind !== N_CallExpression
				) {
					continue;
				}

				const used = reader.field(node, NODE_A);

				if (
					reader.kind(used) === N_Identifier &&
					reader.text(used) === "Symbol"
				) {
					read++;
				}
			}

			this.#symbolIsGlobal = written === read;
		}

		return this.#symbolIsGlobal
			? `[Symbol.${reader.text(property)}]`
			: null;
	}

	/**
	 * The index signatures a `TSIndexSignature` node writes that the
	 * record does not hold: one for each key type but a lone `string` or
	 * `number`. A key written as a union makes one for each constituent,
	 * and one written as a name makes those of what the name stands for,
	 * which the walk read and recorded against the key's node.
	 * @param member The node index.
	 * @returns The signatures, none for a key written `string` or
	 *      `number`, which the record holds; `null` for a key that is
	 *      no `string`, `number`, `symbol`, or template pattern, nor a
	 *      union of those.
	 */
	#indexSignaturesAt(member: number): IndexSignature[] | null {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const parameters = reader.field(member, NODE_A);
		const parameter =
			reader.listSize(parameters) === 0
				? 0
				: reader.listItem(parameters, 0);
		const annotation =
			parameter === 0 ? 0 : reader.field(parameter, NODE_B);
		const key = annotation === 0 ? 0 : reader.field(annotation, NODE_A);
		const kind = key === 0 ? 0 : reader.kind(key);
		const written = reader.field(member, NODE_B);

		if (kind === N_TSStringKeyword || kind === N_TSNumberKeyword) {
			return [];
		}

		return this.#keyedSignatures(
			key === 0
				? TYPE_NONE
				: this.#resolved(
						buffer.typeOfNode(typeNodeHandle(reader, key)),
					),
			written === 0
				? TYPE_NONE
				: buffer.typeOfNode(
						typeNodeHandle(reader, reader.field(written, NODE_A)),
					),
			(reader.flags(member) & NF_READONLY) !== 0,
		);
	}

	/**
	 * The index signatures one written under a key type makes: one for
	 * each constituent of a union, and those of what a name stands for.
	 * @param named The key's type ID, resolved.
	 * @param typeId The type ID the signature is written with.
	 * @param readonly Whether it is written `readonly`.
	 * @returns The signatures, or `null` for a key that is no `string`,
	 *      `number`, `symbol`, or template pattern, nor a union of
	 *      those.
	 */
	#keyedSignatures(
		named: number,
		typeId: number,
		readonly: boolean,
	): IndexSignature[] | null {
		const buffer = this.#buffer;
		const signatures: IndexSignature[] = [];
		const parts: number[] = [];
		const aliased = this.#libAliasParts(named);

		if (aliased !== null) {
			for (let i = 0; i < aliased.length; i++) {
				parts.push(aliased[i]);
			}
		} else if (
			named === TYPE_NONE ||
			!this.#flatten(named, parts, LOOKUP_DEPTH) ||
			parts.length === 0
		) {
			return null;
		}

		for (let i = 0; i < parts.length; i++) {
			const part = this.#resolved(parts[i]);
			const flags = buffer.typeField(part, TY_FLAGS);
			let keyTypeId: number;

			if (flags === TYF_STRING) {
				keyTypeId = TYPE_STRING;
			} else if (flags === TYF_NUMBER) {
				keyTypeId = TYPE_NUMBER;
			} else if (flags === TYF_SYMBOL) {
				keyTypeId = TYPE_SYMBOL;
			} else if (flags === TYF_TEMPLATE_LITERAL) {
				keyTypeId = part;
			} else {
				return null;
			}

			signatures.push({ keyTypeId, typeId, readonly });
		}

		return signatures;
	}

	/**
	 * What an alias of the standard library's stands for, where that is
	 * built-in types alone: `string`, `number`, and `symbol` for
	 * `PropertyKey`. A built-in type has one ID in every buffer, so the
	 * library's list is read as it is.
	 * @param type The ID of a reference to the alias, resolved.
	 * @returns The types, or `null` for anything else.
	 */
	#libAliasParts(type: number): number[] | null {
		const buffer = this.#buffer;
		const symbol =
			type === TYPE_NONE ? 0 : buffer.typeField(type, TY_SYMBOL);

		if (
			symbol === 0 ||
			(buffer.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0 ||
			buffer.typeField(type, TY_DATA0) !== 0 ||
			buffer.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB
		) {
			return null;
		}

		const library = libTypes();
		const reader = library.reader;
		const entry = library.exportOf(
			buffer.string(buffer.symbolField(symbol - 1, SY_NAME)),
		);
		const declared =
			entry === -1 ? TYPE_NONE : reader.exportField(entry, EX_TYPE);

		if (
			declared === TYPE_NONE ||
			(reader.typeField(declared, TY_FLAGS) & TYF_UNION) === 0
		) {
			return null;
		}

		const parts = reader.listItems(reader.typeField(declared, TY_DATA0));

		for (let i = 0; i < parts.length; i++) {
			if (parts[i] >= TYPE_INTRINSIC_COUNT) {
				return null;
			}
		}

		return parts;
	}

	/**
	 * The name a member has under a computed key, where the key's type
	 * is one literal.
	 * @param type The type ID of the key's expression.
	 * @returns The name, or `null` for a key that is no string literal
	 *      and no number written as the name it is read by.
	 */
	#literalKey(type: number): string | null {
		const buffer = this.#buffer;
		const resolved = this.resolveTypeId(type);
		const flags = buffer.typeField(resolved, TY_FLAGS);

		if (flags !== TYF_STRING_LITERAL && flags !== TYF_NUMBER_LITERAL) {
			return null;
		}

		const text = buffer.string(buffer.typeField(resolved, TY_DATA0));

		// `1.0` and `0x1` are the member `1`, which their text is not.
		return flags === TYF_STRING_LITERAL || /^(?:0|[1-9]\d*)$/u.test(text)
			? text
			: null;
	}

	/**
	 * The names of the members of a class or an interface of the
	 * standard library, its own and those of each type it extends, read
	 * from the library's buffer.
	 * @param type The ID of a reference to it.
	 * @returns The names and which keys it is indexed by, or `null` for
	 *      a name that is not the library's, and for a type with a member
	 *      nothing here names: a call signature, a key computed from
	 *      anything but a well-known symbol.
	 */
	#libMemberNames(type: number): LibMembers | null {
		const declared = this.#libRecord(type);

		if (declared === TYPE_NONE) {
			return null;
		}

		const buffer = this.#buffer;

		return this.#libMembersOf(
			buffer.string(
				buffer.symbolField(
					buffer.typeField(type, TY_SYMBOL) - 1,
					SY_NAME,
				),
			),
			declared,
		);
	}

	/**
	 * The names of the members of an interface of the standard library
	 * asked for by name: `Array` or `ReadonlyArray` for an array,
	 * `Function` for a function.
	 * @param name The interface's name.
	 * @returns The names, or `null` in a file that declares more of the
	 *      interface.
	 */
	#libArrayMembers(name: string): LibMembers | null {
		// Filled by the same pass over the program that finds what is apart.
		this.#isDeclaredApart(TYPE_NONE);

		const library = libTypes();
		const entry = library.exportOf(name);

		// What the file declares of it is added in, where that is told.
		return entry === -1
			? null
			: this.#libMembersOf(
					name,
					library.reader.exportField(entry, EX_TYPE),
				);
	}

	/**
	 * The core of `#libMemberNames()`.
	 * @param name The class's or interface's name.
	 * @param declared Its record's type ID in the library's buffer.
	 * @returns The names and which keys it is indexed by, or `null`.
	 */
	#libMembersOf(name: string, declared: number): LibMembers | null {
		const known = this.#libNames.get(name);

		if (known !== undefined) {
			return known;
		}

		const library = libTypes();
		const reader = library.reader;
		const names: string[] = [];
		let indexes = 0;

		/**
		 * Adds the names of a record of the library's and of its bases.
		 * @param record The record's type ID in the library's buffer.
		 * @param depth How many bases remain to follow.
		 * @returns `false` when a member has no name here.
		 */
		const collect = (record: number, depth: number): boolean => {
			const shape = reader.typeField(record, TY_SHAPE);
			const first = reader.typeField(record, TY_MEMBER_FIRST);
			const count = reader.typeField(record, TY_MEMBER_COUNT);
			const bases = reader.typeField(record, TY_DATA0);
			const symbol = reader.typeField(record, TY_SYMBOL);

			// What the record leaves out: members under a symbol, or more.
			const symbols =
				(shape & TYS_INEXACT) === 0 ? [] : this.#libSymbolNames(record);

			if (
				depth === 0 ||
				symbols === null ||
				(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
				(shape & ~(TYS_CLASS | TYS_INTERFACE | TYS_INEXACT)) !== 0
			) {
				return false;
			}

			for (let member = first; member < first + count; member++) {
				const index =
					reader.memberField(member, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER);

				if (index !== 0) {
					indexes |= index;
				} else {
					names.push(
						reader.string(reader.memberField(member, TM_NAME)),
					);
				}
			}

			// What a script adds comes before what a base has.
			const added =
				symbol === 0 || this.#globals.length === 0
					? []
					: this.#addedNames(
							reader.string(
								reader.symbolField(symbol - 1, SY_NAME),
							),
							record,
						);

			// And what the file itself adds, which is the last declared.
			const own =
				symbol === 0
					? []
					: this.#ownAddedNames(
							reader.string(
								reader.symbolField(symbol - 1, SY_NAME),
							),
							record,
						);

			/*
			 * Which of a script given and the file itself comes first is
			 * the order the program lists its files in.
			 */
			if (
				added === null ||
				own === null ||
				(added.length !== 0 && own.length !== 0)
			) {
				return false;
			}

			for (let i = 0; i < added.length; i++) {
				if (names.indexOf(added[i]) === -1) {
					names.push(added[i]);
				}
			}

			for (let i = 0; i < own.length; i++) {
				if (names.indexOf(own[i]) === -1) {
					names.push(own[i]);
				}
			}

			// A member under a symbol comes after every one under a name.
			for (let i = 0; i < symbols.length; i++) {
				names.push(symbols[i]);
			}

			for (let i = 0; i < reader.listCount(bases); i++) {
				const base = reader.listItem(bases, i);
				const symbol = reader.typeField(base, TY_SYMBOL);
				const next = symbol === 0 ? -1 : library.recordOf(symbol - 1);

				if (next === -1 || !collect(next, depth - 1)) {
					return false;
				}
			}

			return true;
		};

		const found = collect(declared, LOOKUP_DEPTH)
			? { names, indexes }
			: null;

		this.#libNames.set(name, found);

		return found;
	}

	/**
	 * Whether a class or an interface may have members its record lacks
	 * because another declaration of its name adds them.
	 * @param type The class's or interface's type ID.
	 * @returns `true` when the record may not be the whole type.
	 */
	#isDeclaredApart(type: number): boolean {
		const records = this.#declarationsIn().get(type);

		return records !== undefined && records?.length !== 1;
	}

	/**
	 * Which declarations of the file make one type. Two declarations of
	 * a class or an interface do where they are in one scope, and where
	 * each is exported from a namespace of one name: a namespace written
	 * twice is one namespace. Two in different blocks or functions are
	 * two types that share a name.
	 *
	 * The queries have no scopes to ask, so the scope is read off the
	 * syntax tree: the block, the `switch`, or the namespace body a
	 * declaration is written in, or none for the top of the file. A
	 * namespace written `declare`, or inside one that is, exports what
	 * its body declares unasked, and so does every namespace of a
	 * declaration file, which the file is where `inferTypes()` was
	 * told so. The `declare global` blocks at the top of a file are
	 * the blocks of one namespace. The scope is not known in
	 * `declare module "name"`, and a name with such a declaration and
	 * any other is `null`.
	 * @returns The record of each declaration to its type's records.
	 */
	#declarationsIn(): Map<number, number[] | null> {
		if (this.#declarations !== null) {
			return this.#declarations;
		}

		const reader = this.#reader;
		const buffer = this.#buffer;
		const nodes: number[] = [];
		const found = new Map<number, number[] | null>();
		const statements = reader.field(reader.root, NODE_A);
		let isScript = true;

		this.#declarations = found;

		// A file with an import or an export is a module, with its own scope.
		for (let i = 0; i < reader.listSize(statements) && isScript; i++) {
			const kind = reader.kind(reader.listItem(statements, i));

			isScript =
				kind !== N_ImportDeclaration &&
				kind !== N_ExportNamedDeclaration &&
				kind !== N_ExportDefaultDeclaration &&
				kind !== N_ExportAllDeclaration &&
				kind !== N_TSExportAssignment &&
				kind !== N_TSImportEqualsDeclaration;
		}

		const declarationFile = this.#declarationFile;

		for (let node = 1; node < reader.nodeCount; node++) {
			const kind = reader.kind(node);

			if (
				kind === N_ClassDeclaration ||
				kind === N_TSInterfaceDeclaration ||
				kind === N_BlockStatement ||
				kind === N_StaticBlock ||
				kind === N_SwitchStatement ||
				kind === N_TSModuleDeclaration ||
				kind === N_TSModuleBlock ||
				kind === N_ExportNamedDeclaration
			) {
				nodes.push(node);
			}
		}

		// Outer before inner: by where each starts, the longer first.
		nodes.sort(
			(a, b) =>
				reader.start(a) - reader.start(b) ||
				reader.end(b) - reader.end(a),
		);

		// What is open around the node: where each ends, and its scope.
		const ends: number[] = [];
		const kinds: number[] = [];
		const keys: (string | null)[] = [];
		const opened: number[] = [];

		// Whether each is ambient, and exports what it declares unasked.
		const ambient: boolean[] = [];
		const implicit: boolean[] = [];

		// Whether each is the file's `declare global`, or the body of it.
		const worldwide: boolean[] = [];

		// The declarations of each name written straight into such a body.
		const blocked = new Map<string, number[]>();

		// The declarations of each name in each scope, and the names in doubt.
		const scoped = new Map<string, Map<string, number[]>>();
		const doubted = new Set<string>();

		for (let i = 0; i < nodes.length; i++) {
			const node = nodes[i];
			const kind = reader.kind(node);

			while (
				ends.length > 0 &&
				ends[ends.length - 1] <= reader.start(node)
			) {
				ends.pop();
				kinds.pop();
				keys.pop();
				opened.pop();
				ambient.pop();
				implicit.pop();
				worldwide.pop();
			}

			const top = ends.length - 1;
			const exported =
				top >= 0 && kinds[top] === N_ExportNamedDeclaration;
			const around = exported ? top - 1 : top;

			/*
			 * The scope the node is declared in: none at the top of the
			 * file, a namespace's by its name where the node is exported
			 * from it, and any other block's by the block. A namespace's
			 * block is one too for what it does not export: in an ambient
			 * one with an export of its own that is no declaration, and in
			 * one that is not ambient.
			 */
			let scope: string | null = "";

			if (around >= 0) {
				if (kinds[around] !== N_TSModuleBlock) {
					scope = keys[around];
				} else if (exported || implicit[around]) {
					scope = keys[around] === null ? null : `${keys[around]}|`;
				} else {
					scope = `#${opened[around]}`;
				}
			}

			let key: string | null = `#${node}`;

			if (kind === N_ExportNamedDeclaration) {
				key = null;
			} else if (kind === N_TSModuleBlock) {
				// The body of the namespace whose declaration is around it.
				key = top >= 0 ? keys[top] : null;
			} else if (kind === N_TSModuleDeclaration) {
				const id = reader.field(node, NODE_A);

				key = null;

				if (
					top < 0 &&
					reader.kind(id) === N_Identifier &&
					(reader.flags(node) & MODULE_KIND_MASK) >>>
						MODULE_KIND_SHIFT ===
						MODULE_GLOBAL
				) {
					// The file's `declare global` blocks are one namespace.
					key = GLOBAL_BLOCK;
				} else if (
					scope !== null &&
					(reader.flags(node) & MODULE_KIND_MASK) >>>
						MODULE_KIND_SHIFT !==
						MODULE_GLOBAL
				) {
					// `N.M` is `M` exported from `N`, as if written inside it.
					const names: string[] = [];
					let name = id;

					while (reader.kind(name) === N_TSQualifiedName) {
						names.unshift(reader.text(reader.field(name, NODE_B)));
						name = reader.field(name, NODE_A);
					}

					if (reader.kind(name) === N_Identifier) {
						names.unshift(reader.text(name));
						key = `${scope}/${names.join("|/")}`;
					}
				}
			} else if (
				kind === N_ClassDeclaration ||
				kind === N_TSInterfaceDeclaration
			) {
				const id = reader.field(node, NODE_A);

				if (id !== 0) {
					const name = reader.text(id);
					const scopes =
						scoped.get(name) ?? new Map<string, number[]>();
					const declared = scopes.get(scope ?? "?") ?? [];

					this.#declaredNames.add(name);

					const global =
						around >= 0 &&
						kinds[around] === N_TSModuleBlock &&
						worldwide[around];

					if (global) {
						const inside = blocked.get(name) ?? [];

						inside.push(node);
						blocked.set(name, inside);
					}
					declared.push(node);
					scopes.set(scope ?? "?", declared);
					scoped.set(name, scopes);

					if (scope === null) {
						doubted.add(name);
					}

					if (
						scope === null ||
						global ||
						(scope === "" && isScript)
					) {
						this.#augmentedNames.add(name);
					}

					if (
						scope === "" &&
						isScript &&
						kind === N_TSInterfaceDeclaration
					) {
						const written = this.#scriptInterfaces.get(name) ?? [];

						written.push(node);
						this.#scriptInterfaces.set(name, written);
					} else {
						this.#declaredDeeper.add(name);
					}
				}

				// A class's body holds no declaration; its methods' do.
				continue;
			}

			/*
			 * A namespace written `declare`, or inside one that is, is
			 * ambient, and an ambient one exports every declaration in its
			 * body unless the body has an export of its own that is no
			 * declaration: `export {}`, `export =`.
			 */
			let isAmbient = declarationFile || (top >= 0 && ambient[top]);
			let isImplicit = top >= 0 && implicit[top];

			if (kind === N_TSModuleDeclaration) {
				const body = reader.field(node, NODE_B);

				isAmbient ||= (reader.flags(node) & NF_DECLARE) !== 0;
				isImplicit =
					isAmbient &&
					body !== 0 &&
					reader.kind(body) === N_TSModuleBlock &&
					!this.#hasExportList(body);
			} else if (kind !== N_TSModuleBlock) {
				isImplicit = false;
			}

			ends.push(reader.end(node));
			kinds.push(kind);
			keys.push(key);
			opened.push(node);
			ambient.push(isAmbient);
			implicit.push(isImplicit);
			worldwide.push(
				kind === N_TSModuleDeclaration
					? top < 0 &&
							(reader.flags(node) & MODULE_KIND_MASK) >>>
								MODULE_KIND_SHIFT ===
								MODULE_GLOBAL
					: kind === N_TSModuleBlock &&
							top >= 0 &&
							kinds[top] === N_TSModuleDeclaration &&
							worldwide[top],
			);
		}

		for (const [name, scopes] of scoped) {
			// A declaration in doubt may be one type with any other.
			let count = 0;

			for (const declared of scopes.values()) {
				count += declared.length;
			}

			const doubt = doubted.has(name) && count > 1;

			for (const declared of scopes.values()) {
				const records: number[] = [];
				let known = !doubt;

				for (let i = 0; i < declared.length; i++) {
					const node = declared[i];
					const isClass = reader.kind(node) === N_ClassDeclaration;
					const typed = buffer.typeOfNode(
						typeNodeHandle(reader, node),
					);

					// A class is typed by its constructor, its values by instance.
					const record =
						isClass && typed !== TYPE_NONE
							? buffer.typeField(typed, TY_DATA1)
							: typed;

					if (record === TYPE_NONE) {
						known = false;
						continue;
					}

					if (!isClass) {
						const written = this.#interfaceNodes.get(record) ?? [];

						written.push(node);
						this.#interfaceNodes.set(record, written);
					}

					if (records.indexOf(record) !== -1) {
						continue;
					}

					if (isClass) {
						records.unshift(record);
					} else {
						records.push(record);
					}
				}

				for (let i = 0; i < records.length; i++) {
					// A record two scopes share is one nothing here explains.
					found.set(
						records[i],
						known && !found.has(records[i]) ? records : null,
					);
				}
			}
		}

		this.#joinGlobals(found, scoped, isScript ? null : blocked);

		return found;
	}

	/**
	 * Whether a buffer given as a global declares a class or an
	 * interface under a name.
	 * @param name The name.
	 * @param from The first of `#globals` to ask.
	 * @returns `true` when one does.
	 */
	#globalDeclares(name: string, from: number): boolean {
		for (let i = from; i < this.#globals.length; i++) {
			const entry = this.#globals[i].exportOf(name);
			const declared =
				entry === -1
					? TYPE_NONE
					: this.#globals[i].reader.exportField(entry, EX_TYPE);

			if (
				declared !== TYPE_NONE &&
				(this.#globals[i].reader.typeField(declared, TY_SHAPE) &
					(TYS_CLASS | TYS_INTERFACE)) !==
					0
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The record a class's or an interface's declaration made.
	 * @param node The declaration's node index.
	 * @returns The record's type ID, a class's instance type, or
	 *      `TYPE_NONE`.
	 */
	#recordOfDeclaration(node: number): number {
		const buffer = this.#buffer;
		const typed = buffer.typeOfNode(typeNodeHandle(this.#reader, node));

		return this.#reader.kind(node) === N_ClassDeclaration &&
			typed !== TYPE_NONE
			? buffer.typeField(typed, TY_DATA1)
			: typed;
	}

	/**
	 * Places what the file says of a global other files declare too,
	 * which is one type with what they say.
	 *
	 * A script's own class or interface at its top level is one with a
	 * global of its name, and which declaration comes first is the order
	 * the program lists its files in, so its records are not the whole
	 * type and no list of them is.
	 *
	 * A module's `declare global` block adds to the global after every
	 * script, so the copy the walk made from the scripts and then the
	 * block's interfaces are the type, in that order — where the block's
	 * are all the file says of the name, each writes the type
	 * parameters the copy has under the same names, no member and no
	 * index signature is written by two of them, and no other module's
	 * block adds to the name, since which module comes first is again
	 * the program's order. What a block's interface extends is listed
	 * after what the copy does, as the structure of any type of
	 * several declarations is. The queries have to be given the globals the
	 * walk was to know that.
	 * @param found The record of each declaration to its type's records,
	 *      added to.
	 * @param scoped The declarations of each name, by scope.
	 * @param blocked The declarations of each name written straight
	 *      into a `declare global` block, `null` for a script.
	 * @returns Nothing.
	 */
	#joinGlobals(
		found: Map<number, number[] | null>,
		scoped: Map<string, Map<string, number[]>>,
		blocked: Map<string, number[]> | null,
	): void {
		const buffer = this.#buffer;

		if (blocked === null) {
			if (this.#globals.length === 0) {
				return;
			}

			for (const [name, scopes] of scoped) {
				const declared = scopes.get("");

				if (declared === undefined || !this.#globalDeclares(name, 0)) {
					continue;
				}

				for (let i = 0; i < declared.length; i++) {
					const record = this.#recordOfDeclaration(declared[i]);

					if (record !== TYPE_NONE) {
						found.set(record, null);
					}
				}
			}

			return;
		}

		if (blocked.size === 0) {
			return;
		}

		// The copy the walk made of each global it read from a buffer.
		const copies = new Map<string, number>();

		for (let type = TYPE_INTRINSIC_COUNT; type < buffer.typeCount; type++) {
			if (this.#isGlobalCopy(type)) {
				const name = buffer.string(
					buffer.symbolField(
						buffer.typeField(type, TY_SYMBOL) - 1,
						SY_NAME,
					),
				);

				if (!copies.has(name)) {
					copies.set(name, type);
				}
			}
		}

		for (const [name, nodes] of blocked) {
			const copy = copies.get(name);

			if (copy === undefined) {
				continue;
			}

			const scopes = scoped.get(name);
			const records: number[] = [copy];

			// Each name written, to what kind of member it is; -1 for none.
			const taken = new Map<string, number>();
			const plain = TMF_METHOD | TMF_OPTIONAL | TMF_GETTER | TMF_SETTER;
			let known =
				this.#globals.length !== 0 &&
				!this.#globalDeclares(name, this.#scriptGlobals) &&
				scopes !== undefined &&
				scopes.size === 1 &&
				scopes.get(`${GLOBAL_BLOCK}|`)?.length === nodes.length;
			const parameters = this.#parameterNames(copy);
			let indexed = 0;

			for (let i = 0; i < records.length && known; i++) {
				// The copy's members, then those of each block's interface.
				if (i === 0) {
					for (let n = 0; n < nodes.length; n++) {
						const record = this.#recordOfDeclaration(nodes[n]);

						if (
							record === TYPE_NONE ||
							(buffer.typeField(record, TY_SHAPE) &
								~TYS_INEXACT) !==
								TYS_INTERFACE ||
							this.#parameterNames(record) !== parameters
						) {
							known = false;
						} else if (records.indexOf(record) === -1) {
							records.push(record);
						}
					}
				}

				const first = buffer.typeField(records[i], TY_MEMBER_FIRST);
				const count = buffer.typeField(records[i], TY_MEMBER_COUNT);

				let keys = 0;

				for (let member = first; member < first + count; member++) {
					const key =
						buffer.memberField(member, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER);

					if (key !== 0) {
						// Two index signatures may be for one key.
						known &&= (indexed & key) === 0;
						keys |= key;
						continue;
					}

					const written = buffer.string(
						buffer.memberField(member, TM_NAME),
					);
					const kind = buffer.memberField(member, TM_FLAGS) & plain;
					const before = taken.get(written);

					/*
					 * A member two write is an overload or written twice.
					 * A method of both is one method, and a property of
					 * both is the first of them, as the checker reads it:
					 * either is listed where it is first written.
					 */
					known &&=
						before === undefined ||
						(before === kind &&
							(kind === TMF_METHOD || kind === 0));
					taken.set(written, kind);
				}

				indexed |= keys;

				// And so may a member under a symbol be, beside the run.
				const extra = buffer.extraMembers(records[i]);

				for (
					let at = 1;
					at < buffer.listCount(extra);
					at += MEMBER_WORDS
				) {
					// An index signature by a symbol or a pattern is no name.
					if (
						(buffer.listItem(extra, at + TM_FLAGS) & TMF_SYMBOL) ===
						0
					) {
						known &&= i === 0;
						continue;
					}

					const written = buffer.string(
						buffer.listItem(extra, at + TM_NAME),
					);

					known &&= !taken.has(written);
					taken.set(written, -1);
				}
			}

			for (let i = 0; i < nodes.length; i++) {
				const record = this.#recordOfDeclaration(nodes[i]);

				if (record !== TYPE_NONE) {
					found.set(record, known ? records : null);
				}
			}

			found.set(copy, known ? records : null);

			if (known) {
				this.#joinedCopies.add(copy);
			}
		}
	}

	/**
	 * Whether a record is the copy the walk made of a class or an
	 * interface it read from a buffer of globals.
	 * @param type The type ID.
	 * @returns `true` when it is.
	 */
	#isGlobalCopy(type: number): boolean {
		const buffer = this.#buffer;

		if (type < TYPE_INTRINSIC_COUNT || type >= buffer.typeCount) {
			return false;
		}

		const shape = buffer.typeField(type, TY_SHAPE);
		const named = buffer.typeField(type, TY_SYMBOL);

		return (
			named !== 0 &&
			buffer.typeField(type, TY_FLAGS) === TYF_OBJECT &&
			(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
			(shape & TYS_REFERENCE) === 0 &&
			buffer.typeField(type, TY_NODE) === 0 &&
			buffer.symbolField(named - 1, SY_TARGET) === 0 &&
			buffer.symbolField(named - 1, SY_ORIGIN) === TYO_GLOBAL
		);
	}

	/**
	 * The names of a type's type parameters, which every declaration
	 * of one interface has to write alike.
	 * @param type The type ID.
	 * @returns The names in order, each followed by a comma.
	 */
	#parameterNames(type: number): string {
		const buffer = this.#buffer;
		const list = buffer.listItems(buffer.typeParameters(type));
		let names = "";

		for (let i = 0; i < list.length; i++) {
			const symbol = buffer.typeField(list[i], TY_SYMBOL);

			names +=
				symbol === 0
					? "?,"
					: `${buffer.string(buffer.symbolField(symbol - 1, SY_NAME))},`;
		}

		return names;
	}

	/**
	 * Whether a namespace's body has an export that is no declaration,
	 * after which an ambient namespace exports only what says `export`.
	 * @param body The node index of the namespace's body.
	 * @returns `true` for a body with `export {}`, `export { a }`,
	 *      `export * from`, `export default`, or `export =`.
	 */
	#hasExportList(body: number): boolean {
		const reader = this.#reader;
		const statements = reader.field(body, NODE_A);

		for (let i = 0; i < reader.listSize(statements); i++) {
			const statement = reader.listItem(statements, i);
			const kind = reader.kind(statement);

			if (
				kind === N_ExportAllDeclaration ||
				kind === N_ExportDefaultDeclaration ||
				kind === N_TSExportAssignment ||
				(kind === N_ExportNamedDeclaration &&
					reader.field(statement, NODE_A) === 0)
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether a class's record lists the class it extends. The walk
	 * records a base it can name — a class of this file, or one of the
	 * standard library's — and leaves out one it cannot, such as
	 * `extends mixin(Base)`, so an empty list is "no base" only when the
	 * declaration writes no `extends`.
	 * @param type The class's instance type ID.
	 * @param count How many bases its record lists.
	 * @returns `true` when the list is the whole of its heritage.
	 */
	#hasEveryBase(type: number, count: number): boolean {
		const handle = this.#buffer.typeField(type, TY_NODE);

		/*
		 * A class read from another file's buffer has no node to ask.
		 * The walk marked it inexact where its record leaves a base out,
		 * unless its list of what the record leaves out is all of it.
		 */
		if (handle === 0) {
			const buffer = this.#buffer;
			const extra = buffer.extraMembers(type);

			return (
				(buffer.typeField(type, TY_SHAPE) & TYS_INEXACT) === 0 ||
				(extra !== 0 && buffer.listItem(extra, 0) === 1)
			);
		}

		return (
			count !== 0 ||
			this.#reader.field(
				typeNodeAtHandle(this.#reader, handle),
				NODE_B,
			) === 0
		);
	}

	//-------------------------------------------------------------------------
	// Signatures
	//-------------------------------------------------------------------------

	/**
	 * The signatures a node's value is called through.
	 * @param node The node index or reference.
	 * @returns The signatures' type IDs, in the order they are written;
	 *      empty when the value is not known to be callable.
	 */
	getCallSignatures(node: TNode | NodeRef): number[] {
		return this.callSignaturesById(this.getTypeId(node));
	}

	/**
	 * The signatures a type is called through, as a `ts.TypeChecker`'s
	 * `getSignaturesOfType()` lists them: one for a function, each
	 * overload of an overloaded one, and the call signatures an interface
	 * or a type literal declares or inherits. Each is the ID of a function
	 * type, read with `parameterTypeIdsById()` and `returnTypeIdById()`.
	 *
	 * A reference is followed as `resolveTypeId()` follows one, so type
	 * arguments written for an interface are not applied: the signatures
	 * of `Fn<string>` still mention `T`. A union has no signatures of its
	 * own, and a type declared in another file answers with none.
	 * @param type The type ID.
	 * @returns The signatures' type IDs, in the order they are written;
	 *      empty for a type not known to be callable.
	 */
	callSignaturesById(type: number): number[] {
		return this.#signatures(type, false, LOOKUP_DEPTH);
	}

	/**
	 * The signatures `new` of a node's value goes through.
	 * @param node The node index or reference.
	 * @returns The signatures' type IDs, in the order they are written;
	 *      empty when none is recorded.
	 */
	getConstructSignatures(node: TNode | NodeRef): number[] {
		return this.constructSignaturesById(this.getTypeId(node));
	}

	/**
	 * The construct signatures an interface or a type literal declares or
	 * inherits, `new (x: string): Widget`. Each is the ID of a function
	 * type whose return type is what `new` makes.
	 *
	 * A constructor type written out, `new (x: string) => Widget`, is its
	 * own one signature. A class's own constructor is not listed: the
	 * buffer records what a class constructs, in the constructor type's
	 * own record, and not the parameters it takes.
	 * @param type The type ID.
	 * @returns The signatures' type IDs, in the order they are written;
	 *      empty when none is recorded.
	 */
	constructSignaturesById(type: number): number[] {
		return this.#signatures(type, true, LOOKUP_DEPTH);
	}

	/**
	 * The recursive core of the two signature queries.
	 * @param type The type ID.
	 * @param construct Whether construct signatures are wanted.
	 * @param depth How many bases remain to follow.
	 * @returns The signatures' type IDs.
	 */
	#signatures(type: number, construct: boolean, depth: number): number[] {
		if (type === TYPE_NONE || depth === 0) {
			return [];
		}

		const buffer = this.#buffer;

		type = this.#resolved(type);

		const shape = buffer.typeField(type, TY_SHAPE);

		if (
			(shape & TYS_REFERENCE) !== 0 ||
			(buffer.typeField(type, TY_FLAGS) &
				(TYF_UNION | TYF_INTERSECTION | TYF_OBJECT)) !==
				TYF_OBJECT
		) {
			return [];
		}

		// A function is called, and a constructor type written out is not.
		if ((shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) !== 0) {
			return this.#isSignature(type) || (shape & TYS_OVERLOADED) !== 0
				? construct === ((shape & TYS_CONSTRUCTOR) !== 0)
					? this.#overloads(type)
					: []
				: [];
		}

		const own = construct
			? buffer.constructSignature(type)
			: buffer.callSignature(type);

		if (own !== TYPE_NONE) {
			return this.#overloads(own);
		}

		// An interface is called as the interfaces it extends are.
		if ((shape & TYS_INTERFACE) !== 0) {
			const bases = buffer.typeField(type, TY_DATA0);

			for (let i = 0; i < buffer.listCount(bases); i++) {
				const found = this.#signatures(
					buffer.listItem(bases, i),
					construct,
					depth - 1,
				);

				if (found.length > 0) {
					return found;
				}
			}
		}

		return [];
	}

	/**
	 * The signature a call or a `new` goes through. For a `new` of a
	 * class of this file it is the one constructor the class declares,
	 * as a signature that returns the class's instance type.
	 *
	 * A generic signature answers with what the call made of its type
	 * parameters in their place, `(x: string) => string` for `id(s)`
	 * through `function id<T>(x: T): T`, as a `ts.TypeChecker`'s
	 * `getResolvedSignature()` does. That signature is no type of the
	 * buffer: its ID is one this object keeps, as it keeps a union it
	 * makes, and it returns the type recorded for the call. A type
	 * parameter is read off the type arguments the call writes, off the
	 * return type, and off an argument that is no literal. Where one a
	 * parameter mentions is still not known, the answer is the signature
	 * as declared, which still mentions it.
	 *
	 * A call through a union of functions, `f("a")` for `f` typed
	 * `((x: string) => void) | ((x: string) => number)`, goes through
	 * one signature made of theirs, as the checker makes one: the
	 * parameters every one takes, returning the union of what each
	 * returns, reduced by subtype. A `new` through a union of construct
	 * signatures does too. It is made where each constituent has one
	 * signature, none of them generic, all taking as many parameters, and
	 * where `#unionSignature()` can say what the parameters and the
	 * return type come to; `TYPE_NONE` otherwise.
	 * @param node The node index or reference of a `CallExpression` or
	 *      a `NewExpression`.
	 * @returns The signature's type ID, `TYPE_NONE` when it is not known.
	 */
	getResolvedSignature(node: TNode | NodeRef): number {
		if (typeof node === "number") {
			const recorded = this.#buffer.resolvedSignature(
				typeNodeHandle(this.#reader, node),
			);

			return recorded === TYPE_NONE
				? this.#unionSignature(node)
				: this.#appliedSignature(recorded, node);
		}

		// A call may have no type recorded and still have a signature.
		const buffer = this.#buffer;

		for (let i = 0; i < buffer.resolvedCallCount; i++) {
			const at = typeNodeAtHandle(
				this.#reader,
				buffer.resolvedCallField(i, RC_NODE),
			);
			const start = this.#reader.start(at);

			if (start > node.start) {
				break;
			}

			if (
				start === node.start &&
				NODE_KIND_NAMES[this.#reader.kind(at)] === node.type &&
				(node.end === undefined || this.#reader.end(at) === node.end)
			) {
				return this.#appliedSignature(
					buffer.resolvedCallField(i, RC_SIGNATURE),
					at,
				);
			}
		}

		/*
		 * A call through a union has no entry, and a `new` through one
		 * may have no type either, so the node is found by where it is.
		 */
		let calls = this.#callsByStart;

		if (calls === null) {
			const reader = this.#reader;

			calls = new Map();

			for (let at = 1; at < reader.nodeCount; at++) {
				const kind = reader.kind(at);

				if (kind === N_CallExpression || kind === N_NewExpression) {
					const found = calls.get(reader.start(at)) ?? [];

					found.push(at);
					calls.set(reader.start(at), found);
				}
			}

			this.#callsByStart = calls;
		}

		const found = calls.get(node.start) ?? [];

		for (let i = 0; i < found.length; i++) {
			if (
				NODE_KIND_NAMES[this.#reader.kind(found[i])] === node.type &&
				(node.end === undefined ||
					this.#reader.end(found[i]) === node.end)
			) {
				return this.#unionSignature(found[i]);
			}
		}

		return TYPE_NONE;
	}

	/**
	 * The one signature a call or a `new` through a union goes through:
	 * the parameters every constituent's signature takes, returning the
	 * union of what each returns.
	 *
	 * The checker makes one such signature wherever the constituents'
	 * signatures line up. Where they take different types at a position
	 * the parameter is the intersection of them, and the union of the
	 * return types is reduced by subtype. This makes one only where both
	 * are certain. Each constituent has to have exactly one signature,
	 * with no type parameters and no `this` parameter, and every one has
	 * to take as many parameters in the same way, optional or rest alike.
	 * Two types at one position have to be one type, or primitives and
	 * literals, whose intersection is the narrower of the two or `never`.
	 * What `#joinedReturns()` makes of the return types says the rest.
	 * @param call The node index of the call or the `new`.
	 * @returns The signature's type ID: the first constituent's where
	 *      all are alike, one made here where they are not, and
	 *      `TYPE_NONE` where the callee is no such union.
	 */
	#unionSignature(call: number): number {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const kind = reader.kind(call);

		if (
			(kind !== N_CallExpression && kind !== N_NewExpression) ||
			this.#mayStopShort(call)
		) {
			return TYPE_NONE;
		}

		const parts: number[] = [];

		if (
			!this.#flatten(
				buffer.typeOfNode(
					typeNodeHandle(reader, reader.field(call, NODE_A)),
				),
				parts,
				LOOKUP_DEPTH,
			) ||
			parts.length < 2
		) {
			return TYPE_NONE;
		}

		const first = this.#joinableSignature(parts[0], kind);

		if (first === TYPE_NONE) {
			return TYPE_NONE;
		}

		const parameters = buffer.listItems(buffer.typeField(first, TY_DATA0));
		const returns = [buffer.typeField(first, TY_DATA1)];
		let same = true;

		for (let i = 1; i < parts.length; i++) {
			const signature = this.#joinableSignature(parts[i], kind);
			const taken = buffer.typeField(signature, TY_DATA0);

			if (
				signature === TYPE_NONE ||
				buffer.listCount(taken) !== parameters.length
			) {
				return TYPE_NONE;
			}

			for (let j = 0; j < parameters.length; j++) {
				const both =
					this.#parameterMarker(signature, j) ===
					this.#parameterMarker(first, j)
						? this.#intersected(
								parameters[j],
								buffer.listItem(taken, j),
							)
						: UNSUBSTITUTED;

				if (both === UNSUBSTITUTED) {
					return TYPE_NONE;
				}

				same &&= both === parameters[j];
				parameters[j] = both;
			}

			const returned = buffer.typeField(signature, TY_DATA1);

			same &&= this.#isSameStated(returns[0], returned);
			returns.push(returned);
		}

		if (same) {
			return first;
		}

		const joined = this.#joinedReturns(returns);

		return joined === TYPE_NONE
			? TYPE_NONE
			: buffer.derived(first, parameters, joined);
	}

	/**
	 * What a call through a union of functions returns: the union of
	 * what each constituent returns, reduced by subtype as the checker
	 * reduces it.
	 *
	 * Which type is a subtype of which is the checker's to say, so this
	 * answers for the three cases where it is plain. Return types that
	 * are all one type are that type. Primitives and literals reduce as
	 * a union of them reduces anyway, with `undefined` giving way to
	 * `void`. Classes of this file reduce by what they extend: the
	 * checker keeps two classes apart unless one is derived from the
	 * other, however alike they are, and `#isPlainlyDerived()` says when
	 * a derived class is certain to be a subtype.
	 * @param returns Each constituent's return type ID.
	 * @returns The type ID, or `TYPE_NONE` for return types that are
	 *      anything else: an interface or an object type beside another,
	 *      a type parameter, an intersection, a type predicate, a name
	 *      from another file, or a class beside a primitive.
	 */
	#joinedReturns(returns: readonly number[]): number {
		const buffer = this.#buffer;
		const flat: number[] = [];
		const kept: number[] = [];
		let mixed = 0;
		let classes = 0;
		let known = true;

		for (let i = 0; i < returns.length; i++) {
			const returned = returns[i];

			// A predicate is no type, and each says its own thing.
			known &&=
				returned !== TYPE_NONE &&
				(buffer.typeField(returned, TY_SHAPE) & TYS_PREDICATE) === 0 &&
				this.#flatten(returned, flat, LOOKUP_DEPTH);
		}

		for (let i = 0; i < flat.length && known; i++) {
			const resolved = this.resolveTypeId(flat[i]);
			const shape = buffer.typeField(resolved, TY_SHAPE);
			const flags = buffer.typeField(resolved, TY_FLAGS);

			// A name declared in another file may stand for anything.
			known = (shape & TYS_REFERENCE) === 0;

			if (
				flags === TYF_OBJECT &&
				(shape & ~TYS_INEXACT) === TYS_CLASS &&
				buffer.typeParameters(resolved) === 0 &&
				!this.#isDeclaredApart(resolved)
			) {
				classes++;

				// Written once, however many constituents return it.
				if (kept.indexOf(resolved) === -1) {
					kept.push(resolved);
				}
			} else {
				mixed |= flags;
			}
		}

		if (!known) {
			return TYPE_NONE;
		}

		if (classes === 0) {
			if (
				(mixed &
					(TYF_OBJECT | TYF_TYPE_PARAMETER | TYF_INTERSECTION)) !==
				0
			) {
				return TYPE_NONE;
			}

			// `undefined` is a subtype of `void`, and gives way to it.
			return this.#unionOf(
				(mixed & TYF_VOID) !== 0
					? flat.filter(
							type => this.resolveTypeId(type) !== TYPE_UNDEFINED,
						)
					: flat,
				false,
			);
		}

		if (mixed !== 0) {
			return TYPE_NONE;
		}

		const left: number[] = [];

		for (let i = 0; i < kept.length; i++) {
			let derived = false;

			for (let j = 0; j < kept.length && !derived; j++) {
				const relation =
					i === j ? 0 : this.#derivation(kept[i], kept[j]);

				// Derived, and no one can say whether it is a subtype.
				if (relation === -1) {
					return TYPE_NONE;
				}

				derived = relation === 1;
			}

			if (!derived) {
				left.push(kept[i]);
			}
		}

		return left.length === 1 ? left[0] : buffer.union(left);
	}

	/**
	 * Whether one class of this file is derived from another, and is
	 * plainly a subtype of it for that: every class on the way from one
	 * to the other declares only members the other does not have, so the
	 * derived class has each of the other's members exactly as it is
	 * declared there.
	 * @param derived The class's instance type ID.
	 * @param base The other's.
	 * @returns `1` when it is so derived; `0` when it is not derived
	 *      from the other at all; `-1` when it is or may be derived and
	 *      a member is declared again on the way, or what a class on the
	 *      way extends is not known.
	 */
	#derivation(derived: number, base: number): number {
		const buffer = this.#buffer;
		const structure = this.#structure(base);
		const inherited =
			structure === null ? null : this.#namesOf(structure, 0);
		let at = derived;
		let plain = inherited !== null;

		for (let depth = 0; depth < LOOKUP_DEPTH; depth++) {
			const bases = this.#basesOf(at);
			const first = buffer.typeField(at, TY_MEMBER_FIRST);
			const count = buffer.typeField(at, TY_MEMBER_COUNT);

			// A base that is an expression may be anything, the other too.
			if (bases === null || this.#isDeclaredApart(at)) {
				return -1;
			}

			for (let member = first; member < first + count; member++) {
				plain &&=
					(inherited as string[]).indexOf(
						buffer.string(buffer.memberField(member, TM_NAME)),
					) === -1;
			}

			plain &&= (buffer.typeField(at, TY_SHAPE) & TYS_INEXACT) === 0;

			if (bases.length === 0) {
				return 0;
			}

			at = this.resolveTypeId(bases[0]);

			if (at === base) {
				return plain ? 1 : -1;
			}

			// A base of the library's, or of another file: not the other.
			if ((buffer.typeField(at, TY_SHAPE) & TYS_CLASS) === 0) {
				return 0;
			}
		}

		return -1;
	}

	/**
	 * The intersection of two parameter types, which is what a call
	 * through a union of functions has to hand over where two of them
	 * take different types.
	 * @param first One type's ID.
	 * @param second The other's.
	 * @returns The one type they both are, `TYPE_NONE` where neither
	 *      states one; for two primitives or literals, the narrower of
	 *      the two, or `never` where no value is both; `UNSUBSTITUTED`
	 *      for anything else, which is an intersection nothing here
	 *      makes.
	 */
	#intersected(first: number, second: number): number {
		if (this.#isSameStated(first, second)) {
			return first;
		}

		if (first === TYPE_NONE || second === TYPE_NONE) {
			return UNSUBSTITUTED;
		}

		const buffer = this.#buffer;
		const ours = this.resolveTypeId(first);
		const theirs = this.resolveTypeId(second);
		const plain =
			TYF_STRING |
			TYF_NUMBER |
			TYF_BIGINT |
			TYF_BOOLEAN |
			TYF_SYMBOL |
			TYF_NULL |
			TYF_UNDEFINED |
			TYF_LITERAL;
		const flags = buffer.typeField(ours, TY_FLAGS);
		const other = buffer.typeField(theirs, TY_FLAGS);

		// One flag each, of a primitive or of a literal of one.
		if (
			flags === 0 ||
			other === 0 ||
			(flags & ~plain) !== 0 ||
			(other & ~plain) !== 0 ||
			(flags & (flags - 1)) !== 0 ||
			(other & (other - 1)) !== 0
		) {
			return UNSUBSTITUTED;
		}

		// A literal beside its own primitive is the literal.
		if ((flags & TYF_LITERAL) !== 0 && this.#literalBase(ours) === theirs) {
			return first;
		}

		if ((other & TYF_LITERAL) !== 0 && this.#literalBase(theirs) === ours) {
			return second;
		}

		if ((flags & other & (TYF_NUMBER_LITERAL | TYF_BIGINT_LITERAL)) === 0) {
			return TYPE_NEVER;
		}

		/*
		 * Two numbers written differently may be one number, `16` and
		 * `0x10`. Each is read where it is written plainly enough to be.
		 */
		const one = numberWritten(
			buffer.string(buffer.typeField(ours, TY_DATA0)),
		);
		const two = numberWritten(
			buffer.string(buffer.typeField(theirs, TY_DATA0)),
		);

		if (one === null || two === null) {
			return UNSUBSTITUTED;
		}

		return one === two ? first : TYPE_NEVER;
	}

	/**
	 * The one signature of a type that a union's signature can be made
	 * from.
	 * @param type The ID of one constituent of the callee's type.
	 * @param kind The kind of the node it is asked for: a call's, or a
	 *      `new`'s, which goes through a construct signature.
	 * @returns The signature's type ID; `TYPE_NONE` for a type with no
	 *      signature or several, and for a signature that is generic,
	 *      declares a `this` parameter, or states no return type.
	 */
	#joinableSignature(type: number, kind: number): number {
		const buffer = this.#buffer;
		const signatures =
			kind === N_NewExpression
				? this.constructSignaturesById(type)
				: this.callSignaturesById(type);

		if (signatures.length !== 1) {
			return TYPE_NONE;
		}

		const signature = signatures[0];

		return buffer.typeField(signature, TY_DATA1) === TYPE_NONE ||
			buffer.typeParameters(signature) !== 0 ||
			this.#hasThisParameter(signature)
			? TYPE_NONE
			: signature;
	}

	/**
	 * Whether two types written in two places are one type, as far as
	 * `#isSameType()` tells: one record, or the same name with the same
	 * type arguments. A union is one where it lists the same types in
	 * the same order, which is how `y?: number` written twice comes out.
	 * @param first One type's ID, `TYPE_NONE` for a part that states none.
	 * @param second The other's.
	 * @returns `true` when they are one type, or both state none.
	 */
	#isSameStated(first: number, second: number): boolean {
		if (first === second) {
			return true;
		}

		if (first === TYPE_NONE || second === TYPE_NONE) {
			return false;
		}

		const buffer = this.#buffer;
		const ours = this.#statedType(first);
		const theirs = this.#statedType(second);

		if (this.#isSameType(ours, theirs, LOOKUP_DEPTH)) {
			return true;
		}

		const list = buffer.typeField(ours, TY_DATA0);
		const other = buffer.typeField(theirs, TY_DATA0);
		const count = buffer.listCount(list);

		if (
			(buffer.typeField(ours, TY_FLAGS) & TYF_UNION) === 0 ||
			(buffer.typeField(theirs, TY_FLAGS) & TYF_UNION) === 0 ||
			count !== buffer.listCount(other)
		) {
			return false;
		}

		// No union holds a union, so this goes one level down and no further.
		for (let i = 0; i < count; i++) {
			if (
				!this.#isSameStated(
					buffer.listItem(list, i),
					buffer.listItem(other, i),
				)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * A call's signature with what the call made of its type parameters
	 * in their place: `(x: string) => string` for `id(s)` through
	 * `function id<T>(x: T): T`.
	 *
	 * What a type parameter stands for is read off the type arguments
	 * the call writes, where it writes them all. Otherwise it is read off
	 * the type the walk recorded for the call, which is the signature's
	 * return type with the parameters replaced: `T` beside `string`,
	 * `T[]` beside `string[]`. For a `new` of a generic class it is the
	 * type arguments of the instance made. A type parameter the return
	 * type does not give up is read off the argument handed to a
	 * parameter that mentions it, as `#inferredArguments()` has it. A
	 * signature with a parameter still unknown in a parameter's type is
	 * answered as it is declared.
	 * @param signature The signature's type ID as the walk recorded it.
	 * @param call The node index of the call or the `new`.
	 * @returns The ID of a signature made here, or `signature` itself
	 *      where there is nothing to replace or not all of it is known.
	 */
	#appliedSignature(signature: number, call: number): number {
		const buffer = this.#buffer;

		if (!this.#isSignature(signature)) {
			return signature;
		}

		// The signature's own type parameters: how many, then each.
		const own = buffer.listItems(buffer.typeParameters(signature)).slice(1);
		const returns = buffer.typeField(signature, TY_DATA1);
		const type = buffer.typeOfNode(typeNodeHandle(this.#reader, call));
		const short = this.#mayStopShort(call);
		const from: number[] = [];
		const to: number[] = [];

		if (!this.#writtenArguments(call, own, from, to)) {
			// What the call's type says of them, where it is the return type.
			if (!short && returns !== TYPE_NONE && type !== TYPE_NONE) {
				const constructs =
					(buffer.typeField(signature, TY_SHAPE) &
						TYS_CONSTRUCTOR) !==
					0;

				if (!(
					constructs && this.#unifyInstance(returns, type, from, to)
				)) {
					// A construct signature returns what it writes, as a call does.
					from.length = 0;
					to.length = 0;

					if (!this.#unify(returns, type, from, to, LOOKUP_DEPTH)) {
						from.length = 0;
						to.length = 0;
					}
				}
			}

			if (!this.#inferredArguments(signature, call, own, from, to)) {
				return signature;
			}
		}

		if (from.length === 0) {
			return signature;
		}

		const declared = buffer.listItems(
			buffer.typeField(signature, TY_DATA0),
		);
		const parameters: number[] = [];

		for (let i = 0; i < declared.length; i++) {
			const next = this.#substituted(
				declared[i],
				own,
				from,
				to,
				LOOKUP_DEPTH,
			);

			if (next === UNSUBSTITUTED) {
				return signature;
			}

			parameters.push(next);
		}

		/*
		 * What the signature returns is the type recorded for the call,
		 * with the `undefined` a `?.` adds to it, as the checker has it. A
		 * type predicate is no type of a call, and is kept as it is declared,
		 * and a call the walk recorded no type for returns what it declares.
		 */
		const returned =
			type === TYPE_NONE ||
			(returns !== TYPE_NONE &&
				(buffer.typeField(returns, TY_SHAPE) & TYS_PREDICATE) !== 0)
				? this.#substituted(returns, own, from, to, LOOKUP_DEPTH)
				: type;

		return returned === UNSUBSTITUTED
			? signature
			: buffer.derived(signature, parameters, returned);
	}

	/**
	 * Reads what a signature's type parameters stand for off the type
	 * arguments a call writes: `string` for the `T` of `log<string>(s)`.
	 * @param call The node index of the call or the `new`.
	 * @param own The signature's type parameters.
	 * @param from The type parameters found, added to.
	 * @param to What each stands for, added to in step.
	 * @returns `true` when the call writes one for every type parameter
	 *      and the walk has a type for each.
	 */
	#writtenArguments(
		call: number,
		own: readonly number[],
		from: number[],
		to: number[],
	): boolean {
		const reader = this.#reader;
		const written = reader.field(call, NODE_C);
		const list = written === 0 ? 0 : reader.field(written, NODE_A);

		if (
			list === 0 ||
			own.length === 0 ||
			reader.listSize(list) !== own.length
		) {
			return false;
		}

		const types: number[] = [];

		for (let i = 0; i < own.length; i++) {
			const type = this.#buffer.typeOfNode(
				typeNodeHandle(reader, reader.listItem(list, i)),
			);

			if (type === TYPE_NONE) {
				return false;
			}

			types.push(type);
		}

		for (let i = 0; i < own.length; i++) {
			from.push(own[i]);
			to.push(types[i]);
		}

		return true;
	}

	/**
	 * Reads what the type parameters a signature's parameters mention
	 * stand for off the arguments a call hands it, for those not known
	 * yet: `string` for the `T` of `log(s)` through
	 * `function log<T>(x: T): void`.
	 *
	 * The checker infers a type parameter from every argument, picks one
	 * candidate, widens a literal that is the argument's own, and holds
	 * the result to the parameter's constraint. This reads only what
	 * needs none of that: an argument that is a name, a member, a call,
	 * or an assertion, whose type is what it is; a candidate with no
	 * literal in it, which there is nothing to widen in; and a type
	 * parameter with no constraint. Two candidates for one type parameter
	 * have to be one type. One literal it does widen: a string, a number,
	 * a bigint, or a boolean written as the argument, where
	 * `#widensLiterals()` says the checker would.
	 * @param signature The signature's type ID.
	 * @param call The node index of the call or the `new`.
	 * @param own The signature's type parameters.
	 * @param from The type parameters known, added to.
	 * @param to What each stands for, added to in step.
	 * @returns `false` when a parameter mentions a type parameter that
	 *      is not known and this cannot read.
	 */
	#inferredArguments(
		signature: number,
		call: number,
		own: readonly number[],
		from: number[],
		to: number[],
	): boolean {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const declared = buffer.listItems(
			buffer.typeField(signature, TY_DATA0),
		);
		const args = reader.field(call, NODE_B);
		const size = reader.listSize(args);
		const known = from.length;

		// The type parameters read off a literal, and what each widened to.
		const widened: number[] = [];
		const bases: number[] = [];

		// Those of them a constraint kept the literal for.
		const kept: number[] = [];

		for (let i = 0; i < declared.length; i++) {
			const argument = i < size ? reader.listItem(args, i) : 0;
			const kind = argument === 0 ? 0 : reader.kind(argument);
			const again = widened.indexOf(declared[i]);

			/*
			 * Another candidate for a type parameter a literal gave has to
			 * be the type the literal widened to: `string | number` beside
			 * `"a"` would make it something else.
			 */
			if (again !== -1) {
				if (
					argument !== 0 &&
					this.#candidate(argument, kind) !== bases[again]
				) {
					return false;
				}

				continue;
			}

			if (
				widened.length !== 0 &&
				this.#substituted(
					declared[i],
					widened,
					[],
					[],
					LOOKUP_DEPTH,
				) === UNSUBSTITUTED
			) {
				return false;
			}

			// A parameter that mentions nothing unknown says nothing new.
			if (
				this.#substituted(declared[i], own, from, to, LOOKUP_DEPTH) !==
				UNSUBSTITUTED
			) {
				continue;
			}

			// A literal that is the argument's own widens: `string` for `"a"`.
			if (
				kind === N_Literal &&
				this.#parameterMarker(signature, i) !== PARAMETER_REST &&
				this.#widensLiterals(signature, declared[i], own)
			) {
				const base = this.#candidate(argument, kind);

				if (
					base === TYPE_NONE ||
					!this.#unify(declared[i], base, from, to, LOOKUP_DEPTH)
				) {
					return false;
				}

				widened.push(declared[i]);
				bases.push(base);

				continue;
			}

			/*
			 * And one that stays as it is: a type parameter constrained to
			 * a primitive keeps a literal of it, `"a"` for `T extends
			 * string`.
			 */
			if (
				kind === N_Literal &&
				this.#parameterMarker(signature, i) !== PARAMETER_REST &&
				own.indexOf(declared[i]) !== -1 &&
				buffer.typeField(declared[i], TY_FLAGS) === TYF_TYPE_PARAMETER
			) {
				const literal = this.#resolved(
					buffer.typeOfNode(typeNodeHandle(reader, argument)),
				);
				const base = this.#candidate(argument, kind);

				if (
					base === TYPE_NONE ||
					WIDENED_VALUES.indexOf(base) === -1 ||
					this.#resolved(buffer.typeField(declared[i], TY_DATA0)) !==
						base ||
					!this.#unify(declared[i], literal, from, to, LOOKUP_DEPTH)
				) {
					return false;
				}

				widened.push(declared[i]);
				bases.push(literal);
				kept.push(declared[i]);

				continue;
			}

			if (
				this.#parameterMarker(signature, i) === PARAMETER_REST ||
				(kind !== N_Identifier &&
					kind !== N_MemberExpression &&
					kind !== N_CallExpression &&
					kind !== N_NewExpression &&
					kind !== N_TSAsExpression &&
					kind !== N_TSNonNullExpression) ||
				!this.#unify(
					declared[i],
					buffer.typeOfNode(typeNodeHandle(reader, argument)),
					from,
					to,
					LOOKUP_DEPTH,
				)
			) {
				return false;
			}
		}

		// No argument before a spread is where its parameter is.
		for (let i = 0; i < size && from.length !== known; i++) {
			if (reader.kind(reader.listItem(args, i)) === N_SpreadElement) {
				return false;
			}
		}

		for (let i = known; i < from.length; i++) {
			const parts: number[] = [];

			if (kept.indexOf(from[i]) !== -1) {
				continue;
			}

			if (
				own.indexOf(from[i]) === -1 ||
				buffer.typeField(from[i], TY_DATA0) !== TYPE_NONE ||
				!this.#flatten(to[i], parts, LOOKUP_DEPTH)
			) {
				return false;
			}

			for (let j = 0; j < parts.length; j++) {
				const flags = buffer.typeField(
					this.#resolved(parts[j]),
					TY_FLAGS,
				);

				if (
					flags === 0 ||
					(flags &
						(TYF_LITERAL |
							TYF_ENUM_LITERAL |
							TYF_UNIQUE_SYMBOL)) !==
						0
				) {
					return false;
				}
			}
		}

		return true;
	}

	/**
	 * What an argument offers a type parameter that widens literals: the
	 * type a literal written there widens to, and the type of a name, a
	 * member, a call, or an assertion as it is.
	 * @param argument The argument's node index.
	 * @param kind Its kind.
	 * @returns The resolved type's ID, or `TYPE_NONE` for any other
	 *      argument, a literal that is no string, number, bigint, or
	 *      boolean, and a type nothing is known of.
	 */
	#candidate(argument: number, kind: number): number {
		const buffer = this.#buffer;
		const written = this.#resolved(
			buffer.typeOfNode(typeNodeHandle(this.#reader, argument)),
		);

		if (kind !== N_Literal) {
			return kind === N_Identifier ||
				kind === N_MemberExpression ||
				kind === N_CallExpression ||
				kind === N_NewExpression ||
				kind === N_TSAsExpression ||
				kind === N_TSNonNullExpression
				? written
				: TYPE_NONE;
		}

		const flags =
			written === TYPE_NONE ? 0 : buffer.typeField(written, TY_FLAGS);
		const base =
			(flags & TYF_LITERAL) === 0 ||
			(flags & (TYF_ENUM_LITERAL | TYF_UNIQUE_SYMBOL)) !== 0
				? TYPE_NONE
				: this.#literalBase(written);

		return base === written ? TYPE_NONE : base;
	}

	/**
	 * Whether the checker widens a literal handed to a parameter: one
	 * typed as a type parameter of the signature and nothing more, which
	 * has no constraint, is not declared `const`, and is no part of what
	 * the signature returns. A type parameter the return type mentions
	 * keeps the literal where it stands there alone, and is read off the
	 * call's type or not at all.
	 * @param signature The signature's type ID.
	 * @param parameter The parameter's declared type.
	 * @param own The signature's type parameters.
	 * @returns `true` when `"a"` there makes the type parameter `string`.
	 */
	#widensLiterals(
		signature: number,
		parameter: number,
		own: readonly number[],
	): boolean {
		const buffer = this.#buffer;
		const handle = buffer.typeField(parameter, TY_NODE);
		const returns = buffer.typeField(signature, TY_DATA1);

		return (
			buffer.typeField(parameter, TY_FLAGS) === TYF_TYPE_PARAMETER &&
			own.indexOf(parameter) !== -1 &&
			buffer.typeField(parameter, TY_DATA0) === TYPE_NONE &&
			handle !== 0 &&
			(this.#reader.flags(typeNodeAtHandle(this.#reader, handle)) &
				NF_CONST) ===
				0 &&
			returns !== TYPE_NONE &&
			this.#substituted(returns, own, [], [], LOOKUP_DEPTH) !==
				UNSUBSTITUTED
		);
	}

	/**
	 * Whether a `?.` at a call, or before it in its chain, may leave the
	 * call unevaluated.
	 * @param node The node index of the call.
	 * @returns `true` when the call's type has `undefined` added for it.
	 */
	#mayStopShort(node: number): boolean {
		const reader = this.#reader;
		let at = node;

		for (;;) {
			const kind = reader.kind(at);

			if (kind === N_MemberExpression || kind === N_CallExpression) {
				if ((reader.flags(at) & NF_OPTIONAL) !== 0) {
					return true;
				}
			} else if (kind !== N_TSNonNullExpression) {
				return false;
			}

			at = reader.field(at, NODE_A);
		}
	}

	/**
	 * Reads what type parameters stand for off a declared type and the
	 * type a use of it made: `T` is `string` where `T[]` became
	 * `string[]`.
	 * @param declared The type as declared, which may mention type
	 *      parameters.
	 * @param actual The type it became.
	 * @param from The type parameters found so far, added to.
	 * @param to What each stands for, added to in step.
	 * @param depth How many type arguments deep to read.
	 * @returns `false` when the two are not one type written twice, as
	 *      far as this reads: any difference that is not a type parameter
	 *      on the declared side, directly or as a type argument, an
	 *      array's element, a tuple's element, or the member of an object
	 *      type written out.
	 */
	#unify(
		declared: number,
		actual: number,
		from: number[],
		to: number[],
		depth: number,
	): boolean {
		if (declared === actual) {
			return true;
		}

		const buffer = this.#buffer;
		const flags = buffer.typeField(declared, TY_FLAGS);

		if (flags === TYF_TYPE_PARAMETER) {
			const known = from.indexOf(declared);

			if (known === -1) {
				from.push(declared);
				to.push(actual);

				// A parameter the walk left unknown stands for nothing.
				return actual !== TYPE_NONE;
			}

			// One parameter replaced twice is one type twice.
			return to[known] === actual;
		}

		const shape = buffer.typeField(declared, TY_SHAPE);

		// An object type written out, member beside member.
		if (
			depth !== 0 &&
			flags === TYF_OBJECT &&
			shape === TYS_ANONYMOUS &&
			buffer.typeField(actual, TY_FLAGS) === TYF_OBJECT &&
			buffer.typeField(actual, TY_SHAPE) === TYS_ANONYMOUS
		) {
			const first = buffer.typeField(declared, TY_MEMBER_FIRST);
			const other = buffer.typeField(actual, TY_MEMBER_FIRST);
			const count = buffer.typeField(declared, TY_MEMBER_COUNT);

			if (
				count !== buffer.typeField(actual, TY_MEMBER_COUNT) ||
				buffer.callSignature(declared) !== TYPE_NONE ||
				buffer.constructSignature(declared) !== TYPE_NONE
			) {
				return false;
			}

			for (let i = 0; i < count; i++) {
				if (
					buffer.string(buffer.memberField(first + i, TM_NAME)) !==
						buffer.string(buffer.memberField(other + i, TM_NAME)) ||
					buffer.memberField(first + i, TM_FLAGS) !==
						buffer.memberField(other + i, TM_FLAGS) ||
					!this.#unify(
						buffer.memberField(first + i, TM_TYPE),
						buffer.memberField(other + i, TM_TYPE),
						from,
						to,
						depth - 1,
					)
				) {
					return false;
				}
			}

			return true;
		}

		if (
			depth === 0 ||
			(shape & (TYS_REFERENCE | TYS_ARRAY | TYS_TUPLE)) === 0 ||
			shape !== buffer.typeField(actual, TY_SHAPE) ||
			flags !== buffer.typeField(actual, TY_FLAGS) ||
			buffer.typeField(declared, TY_SYMBOL) !==
				buffer.typeField(actual, TY_SYMBOL) ||
			// A tuple's markers say which element is which.
			((shape & TYS_TUPLE) !== 0 &&
				(buffer.typeField(declared, TY_DATA1) !== 0 ||
					buffer.typeField(actual, TY_DATA1) !== 0)) ||
			buffer.listCount(buffer.typeField(declared, TY_DATA0)) !==
				buffer.listCount(buffer.typeField(actual, TY_DATA0))
		) {
			return false;
		}

		const ours = buffer.typeField(declared, TY_DATA0);
		const theirs = buffer.typeField(actual, TY_DATA0);
		const count = buffer.listCount(ours);

		for (let i = 0; i < count; i++) {
			if (
				!this.#unify(
					buffer.listItem(ours, i),
					buffer.listItem(theirs, i),
					from,
					to,
					depth - 1,
				)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Reads what a generic class's type parameters stand for off the
	 * instance a `new` made: `T` is `number` where `new Box(1)` made a
	 * `Box<number>`.
	 * @param declared The instance type the constructor's signature
	 *      returns.
	 * @param actual The type recorded for the `new`.
	 * @param from The type parameters found, added to.
	 * @param to What each stands for, added to in step.
	 * @returns `false` when `actual` is not the class with a type argument
	 *      known for each parameter of its one declaration.
	 */
	#unifyInstance(
		declared: number,
		actual: number,
		from: number[],
		to: number[],
	): boolean {
		const buffer = this.#buffer;
		const args = buffer.typeField(actual, TY_DATA0);

		if (
			(buffer.typeField(actual, TY_SHAPE) & TYS_REFERENCE) === 0 ||
			buffer.typeField(actual, TY_DATA1) !== TYPE_NONE
		) {
			return false;
		}

		const made = this.#hop(actual);

		if (made === actual || made !== this.resolveTypeId(declared)) {
			return false;
		}

		const run = buffer.typeParameters(made);
		const count = buffer.listCount(args);

		// One declaration's parameters, and an argument for each.
		if (
			count === 0 ||
			buffer.listCount(run) !== count + 1 ||
			buffer.listItem(run, 0) !== count
		) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			from.push(buffer.listItem(run, 1 + i));
			to.push(buffer.listItem(args, i));
		}

		// An argument the walk could not infer stands for nothing.
		return to.indexOf(TYPE_NONE) === -1;
	}

	/**
	 * A type with what some type parameters stand for in their place.
	 * A type that mentions none of them is answered as it is; one that
	 * does is made here, where it is a reference, an array, a tuple, a
	 * union, an object type written out, or a function that mentions them
	 * in those ways, each signature of an overloaded one included.
	 * @param type The type ID, `TYPE_NONE` for a part that states none.
	 * @param own The type parameters that must be replaced: those of the
	 *      signature being applied.
	 * @param from The type parameters known.
	 * @param to What each stands for.
	 * @param depth How deep to read.
	 * @returns The type's ID; `UNSUBSTITUTED` where the type mentions one
	 *      of `own` that is not known, mentions a parameter in a way this
	 *      does not write out — in an intersection, a template literal
	 *      type, a predicate, an overload a parameter becomes a literal
	 *      or a union in, an object type that is called or is not all in
	 *      its record — or is one the walk read past, which may.
	 */
	#substituted(
		type: number,
		own: readonly number[],
		from: readonly number[],
		to: readonly number[],
		depth: number,
	): number {
		if (type < TYPE_INTRINSIC_COUNT) {
			return type;
		}

		if (depth === 0) {
			return UNSUBSTITUTED;
		}

		const buffer = this.#buffer;
		const flags = buffer.typeField(type, TY_FLAGS);
		const shape = buffer.typeField(type, TY_SHAPE);

		if (flags === TYF_TYPE_PARAMETER) {
			const known = from.indexOf(type);

			if (known !== -1) {
				return to[known];
			}

			return own.indexOf(type) === -1 ? type : UNSUBSTITUTED;
		}

		if ((shape & TYS_DEFERRED) !== 0) {
			return this.#reread(type, own, from, to, depth);
		}

		/**
		 * Replaces through a list of types.
		 * @param handle The list's pool handle.
		 * @returns The list replaced, `null` where an item could not be,
		 *      and the handle itself where nothing in it changed.
		 */
		const through = (handle: number): number[] | number | null => {
			const items = buffer.listItems(handle);
			let changed = false;

			for (let i = 0; i < items.length; i++) {
				const next = this.#substituted(
					items[i],
					own,
					from,
					to,
					depth - 1,
				);

				if (next === UNSUBSTITUTED) {
					return null;
				}

				changed ||= next !== items[i];
				items[i] = next;
			}

			return changed ? items : handle;
		};

		/**
		 * Whether one type is left as it is.
		 * @param part The type ID.
		 * @returns `true` when it mentions nothing that is replaced.
		 */
		const kept = (part: number): boolean =>
			this.#substituted(part, own, from, to, depth - 1) === part;

		if ((flags & (TYF_UNION | TYF_INTERSECTION)) !== 0) {
			const parts = through(buffer.typeField(type, TY_DATA0));

			if (typeof parts === "number") {
				return type;
			}

			if (parts === null || (flags & TYF_INTERSECTION) !== 0) {
				return UNSUBSTITUTED;
			}

			const union = this.#unionOf(parts, false);

			return union === TYPE_NONE ? UNSUBSTITUTED : union;
		}

		if ((shape & TYS_PREDICATE) !== 0) {
			return kept(buffer.typeField(type, TY_DATA1))
				? type
				: UNSUBSTITUTED;
		}

		if ((flags & TYF_TEMPLATE_LITERAL) !== 0) {
			return typeof through(buffer.typeField(type, TY_DATA1)) === "number"
				? type
				: UNSUBSTITUTED;
		}

		if ((flags & TYF_OBJECT) === 0) {
			return type;
		}

		if ((shape & (TYS_REFERENCE | TYS_ARRAY | TYS_TUPLE)) !== 0) {
			const items = through(buffer.typeField(type, TY_DATA0));

			if (typeof items === "number") {
				return type;
			}

			if (items === null) {
				return UNSUBSTITUTED;
			}

			let second = buffer.typeField(type, TY_DATA1);

			// What the arguments make of a generic alias follows them.
			if ((shape & TYS_REFERENCE) !== 0 && second !== TYPE_NONE) {
				second = this.#substituted(second, own, from, to, depth - 1);

				if (second === UNSUBSTITUTED) {
					return UNSUBSTITUTED;
				}
			}

			return buffer.derived(type, items, second);
		}

		if ((shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) !== 0) {
			if ((shape & TYS_OVERLOADED) !== 0) {
				const listed = buffer.listItems(
					buffer.typeField(type, TY_DATA0),
				);
				const signatures = through(buffer.typeField(type, TY_DATA0));

				if (typeof signatures === "number") {
					return type;
				}

				const together = buffer.typeField(type, TY_DATA1);
				const returned = this.#substituted(
					together,
					own,
					from,
					to,
					depth - 1,
				);

				if (
					signatures === null ||
					returned === UNSUBSTITUTED ||
					(shape & TYS_CONSTRUCTOR) !== 0
				) {
					return UNSUBSTITUTED;
				}

				/*
				 * The same signatures, in the order a call tries them.
				 * That is the order of the declaration: the checker puts
				 * a signature first for a parameter written as a
				 * literal, and one an argument makes a literal of keeps
				 * its place.
				 */
				const order = buffer
					.listItems(buffer.callOrder(type))
					.map(signature => signatures[listed.indexOf(signature)]);

				return order.indexOf(undefined as unknown as number) === -1
					? buffer.overloaded(signatures, order, returned)
					: UNSUBSTITUTED;
			}

			const parameters = through(buffer.typeField(type, TY_DATA0));
			const declared = buffer.typeField(type, TY_DATA1);
			const returns = this.#substituted(
				declared,
				own,
				from,
				to,
				depth - 1,
			);

			if (parameters === null || returns === UNSUBSTITUTED) {
				return UNSUBSTITUTED;
			}

			/*
			 * One with type parameters of its own keeps them, where
			 * what each extends and defaults to mentions nothing that
			 * is replaced. Where one does, the signature is written
			 * with type parameters made for it, whatever else it
			 * mentions.
			 */
			const generic = buffer.listItems(buffer.typeParameters(type));
			const unchanged =
				typeof parameters === "number" && returns === declared;

			for (let i = 1; i < generic.length; i++) {
				if (
					buffer.typeField(generic[i], TY_FLAGS) !==
					TYF_TYPE_PARAMETER
				) {
					if (unchanged) {
						break;
					}

					return UNSUBSTITUTED;
				}

				if (
					!kept(buffer.typeField(generic[i], TY_DATA0)) ||
					!kept(buffer.typeField(generic[i], TY_DATA1))
				) {
					return this.#constrained(type, own, from, to, depth);
				}
			}

			if (unchanged) {
				return type;
			}

			return buffer.derived(
				type,
				typeof parameters === "number"
					? buffer.listItems(parameters)
					: parameters,
				returns,
				generic.length !== 0,
			);
		}

		// A class or an interface mentions its own parameters and no other.
		if ((shape & TYS_ANONYMOUS) === 0) {
			return type;
		}

		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);
		const members: number[] = [];
		let changed = false;

		for (let i = 0; i < count; i++) {
			const member = buffer.memberField(first + i, TM_TYPE);
			const next = this.#substituted(member, own, from, to, depth - 1);

			if (next === UNSUBSTITUTED) {
				return UNSUBSTITUTED;
			}

			changed ||= next !== member;
			members.push(next);
		}

		const called = buffer.callSignature(type);
		const constructed = buffer.constructSignature(type);

		if (!kept(called) || !kept(constructed)) {
			return UNSUBSTITUTED;
		}

		if (!changed) {
			return type;
		}

		/*
		 * The copy holds the members and nothing else, so an object type
		 * that is called, or that its record does not hold all of, is
		 * not written out.
		 */
		return called !== TYPE_NONE ||
			constructed !== TYPE_NONE ||
			(shape & TYS_INEXACT) !== 0
			? UNSUBSTITUTED
			: buffer.derivedObject(type, members);
	}

	/**
	 * A `keyof` type or an indexed access type the walk read past,
	 * read again with what some type parameters stand for in their
	 * place: `keyof A` is `"x"` once `A` is `{ x: 1 }`, `A["x"]` is
	 * `1`, and `A[U]`, for a type parameter `U` that stays one, is
	 * `{ x: 1 }[U]`. The keys and the member are read only from a type
	 * literal whose members are all in its record, written in place or
	 * behind a name with no type arguments, as the walk reads a
	 * `keyof` it settles itself.
	 * @param type The ID of the type the walk read past.
	 * @param own The type parameters that must be replaced.
	 * @param from The type parameters known.
	 * @param to What each stands for.
	 * @param depth How deep to read.
	 * @returns The type's ID, or `UNSUBSTITUTED` for any other type the
	 *      walk read past, one whose node is another program's, one
	 *      that mentions nothing replaced, and one read by more than a
	 *      key.
	 */
	#reread(
		type: number,
		own: readonly number[],
		from: readonly number[],
		to: readonly number[],
		depth: number,
	): number {
		const buffer = this.#buffer;
		const reader = this.#reader;
		const handle = buffer.typeField(type, TY_NODE);

		if (handle === 0 || type >= buffer.typeCount) {
			return UNSUBSTITUTED;
		}

		const node = typeNodeAtHandle(reader, handle);
		const kind = reader.kind(node);

		if (
			kind !== N_TSIndexedAccessType &&
			(kind !== N_TSTypeOperator ||
				reader.field(node, NODE_B) !== T_keyof)
		) {
			return UNSUBSTITUTED;
		}

		const stated = buffer.typeOfNode(
			typeNodeHandle(reader, reader.field(node, NODE_A)),
		);
		const object =
			stated === TYPE_NONE
				? UNSUBSTITUTED
				: this.#substituted(stated, own, from, to, depth - 1);

		if (object === UNSUBSTITUTED) {
			return UNSUBSTITUTED;
		}

		if (kind === N_TSTypeOperator) {
			const keys = object === stated ? null : this.#keysOf(object);
			const union =
				keys === null ? TYPE_NONE : this.#unionOf(keys, false);

			return union === TYPE_NONE ? UNSUBSTITUTED : union;
		}

		const written = buffer.typeOfNode(
			typeNodeHandle(reader, reader.field(node, NODE_B)),
		);
		const index =
			written === TYPE_NONE
				? UNSUBSTITUTED
				: this.#substituted(written, own, from, to, depth - 1);
		const literal = this.#closedLiteral(object);

		if (
			index === UNSUBSTITUTED ||
			literal === TYPE_NONE ||
			(object === stated && index === written)
		) {
			return UNSUBSTITUTED;
		}

		const flags = buffer.typeField(index, TY_FLAGS);

		// A type parameter that stays one reads whatever it comes to be.
		if (flags === TYF_TYPE_PARAMETER) {
			return buffer.indexed(object, index);
		}

		if (flags !== TYF_STRING_LITERAL) {
			return UNSUBSTITUTED;
		}

		const name = buffer.string(buffer.typeField(index, TY_DATA0));
		const first = buffer.typeField(literal, TY_MEMBER_FIRST);
		const count = buffer.typeField(literal, TY_MEMBER_COUNT);
		let found = TYPE_NONE;

		for (let i = 0; i < count; i++) {
			const marks = buffer.memberField(first + i, TM_FLAGS);

			// An index signature may be what the key reads.
			if ((marks & ~(TMF_READONLY | TMF_METHOD)) !== 0) {
				return UNSUBSTITUTED;
			}

			if (
				buffer.string(buffer.memberField(first + i, TM_NAME)) === name
			) {
				// One name written twice is read by more than this.
				if (found !== TYPE_NONE) {
					return UNSUBSTITUTED;
				}

				found = buffer.memberField(first + i, TM_TYPE);

				if (found === TYPE_NONE) {
					return UNSUBSTITUTED;
				}
			}
		}

		return found === TYPE_NONE ? UNSUBSTITUTED : found;
	}

	/**
	 * A type literal whose members are all in its record, written in
	 * place or behind a name with no type arguments. An interface is
	 * none, since another declaration may add to it, nor a class, whose
	 * private members are no keys.
	 * @param type The type ID.
	 * @returns The literal's type ID, or `TYPE_NONE` for any other type.
	 */
	#closedLiteral(type: number): number {
		const buffer = this.#buffer;

		if (
			type < TYPE_INTRINSIC_COUNT ||
			buffer.typeField(type, TY_FLAGS) !== TYF_OBJECT
		) {
			return TYPE_NONE;
		}

		let literal = type;

		if (buffer.typeField(type, TY_SHAPE) === TYS_REFERENCE) {
			if (buffer.listCount(buffer.typeField(type, TY_DATA0)) !== 0) {
				return TYPE_NONE;
			}

			literal = this.resolveTypeId(type);
		}

		return literal >= TYPE_INTRINSIC_COUNT &&
			buffer.typeField(literal, TY_FLAGS) === TYF_OBJECT &&
			buffer.typeField(literal, TY_SHAPE) === TYS_ANONYMOUS &&
			buffer.callSignature(literal) === TYPE_NONE &&
			buffer.constructSignature(literal) === TYPE_NONE &&
			buffer.extraMembers(literal) === 0
			? literal
			: TYPE_NONE;
	}

	/**
	 * The keys of a type literal, as `keyof` lists them: a literal type
	 * for each name, `string | number` for a string index signature and
	 * `number` for a number one. Only of one written in place: the
	 * checker leaves the keys of a name as they are written, `keyof O`.
	 * @param type The type ID.
	 * @returns The key types in the order the members are written in,
	 *      or `null` where the type is no literal `#closedLiteral()`
	 *      reads, is one behind a name, or a member has no name to make
	 *      a literal of.
	 */
	#keysOf(type: number): number[] | null {
		const buffer = this.#buffer;
		const literal = this.#closedLiteral(type);

		if (literal !== type || literal === TYPE_NONE) {
			return null;
		}

		const first = buffer.typeField(literal, TY_MEMBER_FIRST);
		const count = buffer.typeField(literal, TY_MEMBER_COUNT);
		const keys: number[] = [];

		for (let i = 0; i < count; i++) {
			const marks = buffer.memberField(first + i, TM_FLAGS);

			if ((marks & TMF_INDEX_STRING) !== 0) {
				keys.push(TYPE_STRING, TYPE_NUMBER);
				continue;
			}

			if ((marks & TMF_INDEX_NUMBER) !== 0) {
				keys.push(TYPE_NUMBER);
				continue;
			}

			const name = buffer.string(buffer.memberField(first + i, TM_NAME));

			// A name under a symbol, or one that spells a number.
			if (
				(marks &
					~(
						TMF_OPTIONAL |
						TMF_READONLY |
						TMF_METHOD |
						TMF_GETTER |
						TMF_SETTER
					)) !==
					0 ||
				!/^[A-Za-z_$][\w$]*$/u.test(name)
			) {
				return null;
			}

			keys.push(buffer.stringLiteral(name));
		}

		return keys;
	}

	/**
	 * A signature whose own type parameters extend or default to what
	 * is replaced, written with type parameters made for it:
	 * `<U extends string>(u: U, a: string) => U` for a
	 * `con<U extends A>(u: U, a: A): U` once `A` is `string`. Each of
	 * its type parameters is read in order, so one may extend one
	 * before it, and the signature is then written with the new ones
	 * in the place of its own.
	 * @param type The signature's type ID, which has one group of type
	 *      parameters.
	 * @param own The type parameters that must be replaced.
	 * @param from The type parameters known.
	 * @param to What each stands for.
	 * @param depth How deep to read.
	 * @returns The signature's ID, or `UNSUBSTITUTED`.
	 */
	#constrained(
		type: number,
		own: readonly number[],
		from: readonly number[],
		to: readonly number[],
		depth: number,
	): number {
		const buffer = this.#buffer;
		const generic = buffer.listItems(buffer.typeParameters(type));

		if (generic[0] !== generic.length - 1) {
			return UNSUBSTITUTED;
		}

		const known = from.slice();
		const values = to.slice();
		const made: number[] = [];

		for (let i = 1; i < generic.length; i++) {
			const extended = buffer.typeField(generic[i], TY_DATA0);
			const fallback = buffer.typeField(generic[i], TY_DATA1);
			const constraint = this.#substituted(
				extended,
				own,
				known,
				values,
				depth - 1,
			);
			const instead = this.#substituted(
				fallback,
				own,
				known,
				values,
				depth - 1,
			);

			if (
				constraint === UNSUBSTITUTED ||
				instead === UNSUBSTITUTED ||
				known.indexOf(generic[i]) !== -1
			) {
				return UNSUBSTITUTED;
			}

			if (constraint === extended && instead === fallback) {
				made.push(generic[i]);
				continue;
			}

			made.push(buffer.derivedParameter(generic[i], constraint, instead));
			known.push(generic[i]);
			values.push(made[made.length - 1]);
		}

		const parameters = buffer.listItems(buffer.typeField(type, TY_DATA0));

		for (let i = 0; i < parameters.length; i++) {
			parameters[i] = this.#substituted(
				parameters[i],
				own,
				known,
				values,
				depth - 1,
			);

			if (parameters[i] === UNSUBSTITUTED) {
				return UNSUBSTITUTED;
			}
		}

		const returns = this.#substituted(
			buffer.typeField(type, TY_DATA1),
			own,
			known,
			values,
			depth - 1,
		);

		return returns === UNSUBSTITUTED
			? UNSUBSTITUTED
			: buffer.derived(type, parameters, returns, made);
	}

	/**
	 * A function type as the list of its signatures.
	 * @param type The function type's ID.
	 * @returns Each overload of an overloaded function, or the function
	 *      alone.
	 */
	#overloads(type: number): number[] {
		const buffer = this.#buffer;

		return (buffer.typeField(type, TY_SHAPE) & TYS_OVERLOADED) !== 0
			? buffer.listItems(buffer.typeField(type, TY_DATA0))
			: [type];
	}

	/**
	 * The types of a signature's parameters, in order. A `this`
	 * parameter takes no argument and is not one of them, as it is not
	 * one of a `ts.Signature`'s `parameters`: `thisParameterTypeIdById()`
	 * reads it.
	 * @param signature The signature's type ID, as `callSignaturesById()`
	 *      lists it.
	 * @returns One type ID for each parameter, `TYPE_NONE` for a parameter
	 *      that states no type; empty for a type that is not one
	 *      signature.
	 */
	parameterTypeIdsById(signature: number): number[] {
		if (!this.#isSignature(signature)) {
			return [];
		}

		const types = this.#buffer.listItems(
			this.#buffer.typeField(signature, TY_DATA0),
		);

		return this.#hasThisParameter(signature) ? types.slice(1) : types;
	}

	/**
	 * The type a signature states for `this`: the annotation of its
	 * `this` parameter, `function f(this: Window)`.
	 * @param signature The signature's type ID, as `callSignaturesById()`
	 *      lists it.
	 * @returns The type ID, `TYPE_NONE` for a signature that declares no
	 *      `this` parameter and for a type that is not one signature.
	 */
	thisParameterTypeIdById(signature: number): number {
		return this.#isSignature(signature) && this.#hasThisParameter(signature)
			? this.#buffer.listItem(
					this.#buffer.typeField(signature, TY_DATA0),
					0,
				)
			: TYPE_NONE;
	}

	/**
	 * Whether a signature's first parameter is a `this` parameter.
	 * @param signature The signature's type ID.
	 * @returns `true` when it declares one.
	 */
	#hasThisParameter(signature: number): boolean {
		const buffer = this.#buffer;
		const markers = buffer.parameterMarkers(signature);

		return (
			markers !== 0 &&
			buffer.listCount(markers) !== 0 &&
			buffer.listItem(markers, 0) === PARAMETER_THIS
		);
	}

	/**
	 * The type a signature returns. A signature with a type predicate
	 * returns the predicate's record, which reads as the `boolean` or
	 * `void` a call produces.
	 * @param signature The signature's type ID, as `callSignaturesById()`
	 *      lists it.
	 * @returns The type ID, `TYPE_NONE` for a signature that states no
	 *      return type and for a type that is not one signature.
	 */
	returnTypeIdById(signature: number): number {
		return this.#isSignature(signature)
			? this.#buffer.typeField(signature, TY_DATA1)
			: TYPE_NONE;
	}

	/**
	 * Whether a type is one signature: a function that is not overloaded,
	 * or a constructor type written out. A class's constructor is named
	 * by its class, and is not one.
	 * @param type The type ID.
	 * @returns `true` for one signature.
	 */
	#isSignature(type: number): boolean {
		if (type === TYPE_NONE) {
			return false;
		}

		const shape = this.#buffer.typeField(type, TY_SHAPE);

		if (
			(shape & (TYS_FUNCTION | TYS_OVERLOADED | TYS_REFERENCE)) !==
			TYS_FUNCTION
		) {
			return false;
		}

		return (
			(shape & TYS_CONSTRUCTOR) === 0 ||
			this.#buffer.typeField(type, TY_SYMBOL) === 0
		);
	}

	//-------------------------------------------------------------------------
	// Rendering
	//-------------------------------------------------------------------------

	/**
	 * A readable spelling of a node's type, for messages and debugging.
	 * @param node The node index or reference.
	 * @returns The rendered type; `"unknown"` when nothing was recorded.
	 */
	typeToString(node: TNode | NodeRef): string {
		return this.typeToStringById(this.getTypeId(node));
	}

	/**
	 * A readable spelling of a type.
	 *
	 * A type the analysis defers on — `keyof T`, a conditional or mapped
	 * type, `typeof x` — is rendered as the source text it was written
	 * with, whitespace collapsed. That needs the program text; a parse
	 * buffer that cannot reach it, read by a `Types` not handed the text
	 * either, renders such a type as `?` — "not known here" — never
	 * `unknown`, which would be a type the program wrote.
	 *
	 * A function is rendered by what its signature states, as
	 * `(string) => number`. A parameter or a return with no annotation is
	 * rendered `?` — "not stated" — never `unknown`, which would be a type.
	 * @param type The type ID.
	 * @returns The rendered type.
	 */
	typeToStringById(type: number): string {
		return this.#render(type, RENDER_DEPTH);
	}

	/**
	 * The recursive core of `typeToStringById()`.
	 * @param type The type ID.
	 * @param depth How much nesting remains before eliding.
	 * @returns The rendered type.
	 */
	#render(type: number, depth: number): string {
		if (type === TYPE_NONE) {
			return "unknown";
		}

		if (type < TYPE_INTRINSIC_COUNT) {
			return TYPE_INTRINSIC_NAMES[type];
		}

		const buffer = this.#buffer;
		const flags = buffer.typeField(type, TY_FLAGS);
		const shape = buffer.typeField(type, TY_SHAPE);

		/*
		 * A union or intersection first: its flags word carries the OR of
		 * its constituents', so a literal test would otherwise read a
		 * `1 | 2` as one number literal.
		 */
		if ((flags & TYF_UNION) !== 0) {
			return this.#renderList(type, " | ", depth);
		}

		if ((flags & TYF_INTERSECTION) !== 0) {
			return this.#renderList(type, " & ", depth);
		}

		/*
		 * A type predicate is spelled as it was written, the one rendering
		 * that names its parameter, and as the value a call returns when
		 * the text is out of reach.
		 */
		if ((shape & TYS_PREDICATE) !== 0) {
			const written = this.#renderSource(type);

			if (written !== "?") {
				return written;
			}

			return (flags & TYF_VOID) !== 0 ? "void" : "boolean";
		}

		if ((flags & TYF_STRING_LITERAL) !== 0) {
			const text = buffer.string(buffer.typeField(type, TY_DATA0));

			return (flags & TYF_ENUM_LITERAL) !== 0
				? this.#renderEnumMember(type, text)
				: `"${text}"`;
		}

		if ((flags & TYF_NUMBER_LITERAL) !== 0) {
			const text = buffer.string(buffer.typeField(type, TY_DATA0));

			return (flags & TYF_ENUM_LITERAL) !== 0
				? this.#renderEnumMember(type, text)
				: text;
		}

		if ((flags & TYF_BIGINT_LITERAL) !== 0) {
			// The stored text is the source spelling, `n` suffix included.
			return buffer.string(buffer.typeField(type, TY_DATA0));
		}

		if ((flags & TYF_TEMPLATE_LITERAL) !== 0) {
			const parts = buffer.typeField(type, TY_DATA0);
			const types = buffer.typeField(type, TY_DATA1);

			// A template whose pattern was not recorded is some string.
			if (parts === 0) {
				return "string";
			}

			let text = "`";

			for (let i = 0; i < buffer.listCount(parts); i++) {
				if (i > 0) {
					text += `\${${this.#render(buffer.listItem(types, i - 1), depth - 1)}}`;
				}

				text += buffer
					.string(buffer.listItem(parts, i))
					.replace(/[\\`]|\$(?=\{)/gu, "\\$&");
			}

			return `${text}\``;
		}

		if ((flags & TYF_TYPE_PARAMETER) !== 0) {
			return this.typeNameById(type) ?? "T";
		}

		if ((flags & TYF_UNIQUE_SYMBOL) !== 0) {
			return "unique symbol";
		}

		if ((flags & TYF_ENUM) !== 0) {
			return this.typeNameById(type) ?? "enum";
		}

		if ((shape & TYS_ARRAY) !== 0) {
			const pool = buffer.typeField(type, TY_DATA0);
			const element =
				buffer.listCount(pool) > 0
					? this.#render(buffer.listItem(pool, 0), depth - 1)
					: "unknown";

			const prefix = (shape & TYS_READONLY) !== 0 ? "readonly " : "";

			return needsBrackets(element)
				? `${prefix}(${element})[]`
				: `${prefix}${element}[]`;
		}

		if ((shape & TYS_TUPLE) !== 0) {
			const pool = buffer.typeField(type, TY_DATA0);
			const parts: string[] = [];

			/*
			 * The record keeps the element types with the rest and optional
			 * markers unwrapped; a tuple type's own syntax still has them. A
			 * const array literal with a spread carries its rest markers in
			 * the record, since its elements no longer line up with what
			 * was written.
			 */
			const markers = buffer.typeField(type, TY_DATA1);
			const reader = this.#reader;
			const list = reader.field(
				typeNodeAtHandle(reader, buffer.typeField(type, TY_NODE)),
				NODE_A,
			);

			for (let i = 0; i < buffer.listCount(pool); i++) {
				const text = this.#render(buffer.listItem(pool, i), depth - 1);

				if (markers !== 0) {
					const marker = buffer.listItem(markers, i);

					if (marker === TUPLE_ELEMENT_REST) {
						parts.push(`...${text}`);
					} else if (marker === TUPLE_ELEMENT_OPTIONAL) {
						parts.push(`${text}?`);
					} else {
						parts.push(text);
					}

					continue;
				}

				const element = reader.listItem(list, i);

				// A hole in a const array literal is no node, and no marker.
				const kind = element === 0 ? 0 : reader.kind(element);

				if (kind === N_TSRestType) {
					parts.push(`...${text}`);
				} else if (
					kind === N_TSOptionalType ||
					(kind === N_TSNamedTupleMember &&
						(reader.flags(element) & NF_OPTIONAL) !== 0)
				) {
					parts.push(`${text}?`);
				} else {
					parts.push(text);
				}
			}

			return `${
				(shape & TYS_READONLY) !== 0 ? "readonly " : ""
			}[${parts.join(", ")}]`;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			const name = this.typeNameById(type) ?? "unknown";
			const pool = buffer.typeField(type, TY_DATA0);
			const count = buffer.listCount(pool);

			if (count === 0) {
				return name;
			}

			const args: string[] = [];

			for (let i = 0; i < count; i++) {
				args.push(this.#render(buffer.listItem(pool, i), depth - 1));
			}

			return `${name}<${args.join(", ")}>`;
		}

		/*
		 * A deferred record is a type the analysis read past, so there is
		 * no structure to spell — but the program spelled it, and that text
		 * is the one honest rendering. A qualified name is deferred too, and
		 * was rendered by its name above.
		 */
		if ((shape & TYS_DEFERRED) !== 0) {
			// One made here holds the two types an indexed access is of.
			return buffer.typeField(type, TY_NODE) === 0 &&
				buffer.typeField(type, TY_DATA0) !== TYPE_NONE
				? `${this.#render(buffer.typeField(type, TY_DATA0), depth - 1)}[${this.#render(
						buffer.typeField(type, TY_DATA1),
						depth - 1,
					)}]`
				: this.#renderSource(type);
		}

		/*
		 * A function can be its own return type — `function f() { return
		 * f; }` — and then has no finite spelling. Nothing a program
		 * writes by hand nests this deep.
		 */
		if (
			(shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) !== 0 &&
			depth <= -LOOKUP_DEPTH
		) {
			return "Function";
		}

		if ((shape & TYS_CONSTRUCTOR) !== 0) {
			/*
			 * A class's constructor is named by its class, as the checker
			 * names it; only a constructor type written out has a
			 * signature to spell.
			 */
			if (buffer.typeField(type, TY_SYMBOL) !== 0) {
				return `typeof ${this.typeNameById(type) || "(Anonymous class)"}`;
			}

			const taken = buffer.typeField(type, TY_DATA0);
			const parameters: string[] = [];

			for (let i = 0; i < buffer.listCount(taken); i++) {
				parameters.push(
					this.#renderStated(buffer.listItem(taken, i), depth - 1),
				);
			}

			return `new (${parameters.join(", ")}) => ${this.#renderStated(
				buffer.typeField(type, TY_DATA1),
				depth - 1,
			)}`;
		}

		/*
		 * An overloaded function is its signatures, written the way an
		 * object type with call signatures is.
		 */
		if ((shape & TYS_OVERLOADED) !== 0) {
			const pool = buffer.typeField(type, TY_DATA0);
			const parts: string[] = [];

			for (let i = 0; i < buffer.listCount(pool); i++) {
				const signature = buffer.listItem(pool, i);
				const params = buffer.typeField(signature, TY_DATA0);
				const types: string[] = [];

				for (let j = 0; j < buffer.listCount(params); j++) {
					types.push(
						this.#renderStated(
							buffer.listItem(params, j),
							depth - 1,
						),
					);
				}

				parts.push(
					`(${types.join(", ")}): ${this.#renderStated(
						buffer.typeField(signature, TY_DATA1),
						depth - 1,
					)};`,
				);
			}

			return `{ ${parts.join(" ")} }`;
		}

		if ((shape & TYS_FUNCTION) !== 0) {
			const pool = buffer.typeField(type, TY_DATA0);
			const parts: string[] = [];

			for (let i = 0; i < buffer.listCount(pool); i++) {
				parts.push(
					this.#renderStated(buffer.listItem(pool, i), depth - 1),
				);
			}

			return `(${parts.join(", ")}) => ${this.#renderStated(
				buffer.typeField(type, TY_DATA1),
				depth - 1,
			)}`;
		}

		const named = this.typeNameById(type);

		if (named !== null) {
			return named;
		}

		if (depth <= 0) {
			return "object";
		}

		const first = buffer.typeField(type, TY_MEMBER_FIRST);
		const count = buffer.typeField(type, TY_MEMBER_COUNT);
		const parts: string[] = [];

		for (let i = 0; i < count; i++) {
			const nameId = buffer.memberField(first + i, TM_NAME);
			const flags = buffer.memberField(first + i, TM_FLAGS);
			const name =
				(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0
					? (flags & TMF_INDEX_STRING) !== 0
						? "[key: string]"
						: "[key: number]"
					: buffer.string(nameId);

			let shown = first + i;
			let isReadonly = (flags & TMF_READONLY) !== 0;

			/*
			 * A getter and a setter of one name are two members and one
			 * property: it is written once, where the first of them is,
			 * with the getter's type, and is readonly with no setter.
			 */
			if ((flags & (TMF_GETTER | TMF_SETTER)) !== 0) {
				let earliest = -1;
				let getter = -1;
				let hasSetter = false;

				for (let j = 0; j < count; j++) {
					const other = buffer.memberField(first + j, TM_FLAGS);

					if (
						(other & (TMF_GETTER | TMF_SETTER)) === 0 ||
						buffer.memberField(first + j, TM_NAME) !== nameId
					) {
						continue;
					}

					if (earliest === -1) {
						earliest = j;
					}

					if ((other & TMF_GETTER) !== 0 && getter === -1) {
						getter = j;
					}

					hasSetter = hasSetter || (other & TMF_SETTER) !== 0;
				}

				if (earliest !== i) {
					continue;
				}

				shown = first + (getter === -1 ? i : getter);
				isReadonly = !hasSetter;
			}

			// The modifiers the member was written with, where it was written.
			const readonly = isReadonly ? "readonly " : "";
			const optional = (flags & TMF_OPTIONAL) !== 0 ? "?" : "";

			parts.push(
				`${readonly}${name}${optional}: ${this.#render(
					buffer.memberField(shown, TM_TYPE),
					depth - 1,
				)}`,
			);
		}

		return parts.length === 0 ? "{}" : `{ ${parts.join("; ")} }`;
	}

	/**
	 * Renders one part of a signature — a parameter or the result — that
	 * the program may not have stated. An unannotated parameter and an
	 * unannotated return record no type, and printing `unknown` for them
	 * would be a claim: a function that returns nothing is not one that
	 * returns `unknown`. `?` marks the gap instead.
	 * @param type The type ID, `TYPE_NONE` for a part with no annotation.
	 * @param depth How much nesting remains before eliding.
	 * @returns The rendered type, or `"?"`.
	 */
	#renderStated(type: number, depth: number): string {
		return type === TYPE_NONE ? "?" : this.#render(type, depth);
	}

	/**
	 * Renders a type as the source text it was read from, on one line.
	 * @param type The type ID.
	 * @returns The text, or `"?"` when the record names no node or the
	 *      program text is out of reach.
	 */
	#renderSource(type: number): string {
		const handle = this.#buffer.typeField(type, TY_NODE);

		if (handle === 0 || this.#sourceMissing) {
			return "?";
		}

		let text: string;

		try {
			text = this.#reader.text(typeNodeAtHandle(this.#reader, handle));
		} catch {
			/*
			 * A buffer parsed without `{ source: true }` and read in
			 * another process has no text unless the `text` option
			 * supplied it. Rendering is for messages, so it degrades rather
			 * than throws, and does not ask again.
			 */
			this.#sourceMissing = true;

			return "?";
		}

		return text.replace(/\s+/gu, " ");
	}

	/**
	 * Renders `Enum.Member` for an enum literal type.
	 * @param type The enum literal type's ID.
	 * @param member The member's name.
	 * @returns The rendered name.
	 */
	#renderEnumMember(type: number, member: string): string {
		const owner = this.typeNameById(type);

		return owner === null ? member : `${owner}.${member}`;
	}

	/**
	 * Joins a union or intersection's constituents.
	 * @param type The type ID.
	 * @param separator The separator between parts.
	 * @param depth How much nesting remains.
	 * @returns The rendered list.
	 */
	/**
	 * Whether a type was rendered with an arrow at its top level: one
	 * signature, or a constructor type written out.
	 * @param type The type ID.
	 * @param text Its rendering.
	 * @returns `true` for a rendering that ends in a return type.
	 */
	#isArrowRendered(type: number, text: string): boolean {
		const shape = this.#buffer.typeField(type, TY_SHAPE);

		return (
			(shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) !== 0 &&
			(shape & (TYS_OVERLOADED | TYS_REFERENCE)) === 0 &&
			text.includes(" => ")
		);
	}

	#renderList(type: number, separator: string, depth: number): string {
		const intersection = separator === " & ";
		const parts = intersection
			? this.#recordedParts(type)
			: unionOrder(this.#recordedParts(type));
		const rendered: string[] = [];

		for (let i = 0; i < parts.length; i++) {
			const text = this.#render(parts[i], depth - 1);
			const flags = this.#buffer.typeField(parts[i], TY_FLAGS);

			/*
			 * A union inside an intersection needs its brackets, since `&`
			 * binds tighter than `|`. An intersection inside a union does
			 * not, and gets them anyway, as the checker prints it. A union's
			 * constituents are never unions. A function type needs them in
			 * either: what follows its arrow would read as its return type.
			 */
			rendered.push(
				(flags & (intersection ? TYF_UNION : TYF_INTERSECTION)) !== 0 ||
					this.#isArrowRendered(parts[i], text)
					? `(${text})`
					: text,
			);
		}

		return rendered.join(separator);
	}
}
