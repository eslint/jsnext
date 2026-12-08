/**
 * @fileoverview The walk that reads types out of a parsed program.
 *
 * Two passes over the tree, both in source order, both driven by the binary
 * buffers and materializing no ESTree objects.
 *
 * The **declaration pass** reads what the program states: annotations,
 * function signatures, classes, interfaces, type aliases, enums, and imports.
 * It binds what it learns to the scope buffer's symbols — a symbol's *value*
 * type and, separately, the type it *declares* — so that the expression pass
 * and every later consumer can follow a name to its meaning. Hoisting is why
 * this pass exists: a call above the function it calls still types, because
 * the signature was read before any expression.
 *
 * The **expression pass** types what expressions it can by simple
 * syntax-directed rules — literals, operators with fixed result types,
 * initializers, member lookups, calls through typed callees, `await` through
 * `Promise` — and records a `(node, type)` pair for every node it can speak
 * for, and gives a function with no return annotation the type its body
 * returns. Where the answer would need real checking, it records nothing:
 * silence, never a guess. A read of a name is narrowed only by a plain
 * test of that name, over the code the test guards.
 *
 * A type reference does not copy its target's structure; it stores the
 * symbol it resolved to, and consumers chase the symbol's declared type.
 * That is what makes forward references free and keeps one interface one
 * record no matter how many times it is named.
 *
 * Everything here must stay byte-for-byte reproducible by the Rust
 * implementation: creation order is source order, internments are by exact
 * key, and no output depends on hash iteration or float formatting.
 */

import {
	ACCESS_MASK,
	ACCESS_PRIVATE,
	ACCESS_PROTECTED,
	ACCESS_SHIFT,
	AstReader,
	DECL_AWAIT_USING,
	DECL_CONST,
	DECL_MASK,
	DECL_SHIFT,
	DECL_USING,
	IMPORT_PHASE_MASK,
	IMPORT_PHASE_SHIFT,
	IMPORT_PHASE_SOURCE,
	LIT_BIGINT,
	LIT_BOOLEAN,
	LIT_NULL,
	LIT_NUMBER,
	LIT_REGEXP,
	LIT_STRING,
	MKIND_CONSTRUCTOR,
	MKIND_GET,
	MKIND_MASK,
	MKIND_SET,
	MKIND_SHIFT,
	NF_COMPUTED,
	NF_DECLARE,
	NF_TYPE_ONLY,
	NF_ASYNC,
	NF_GENERATOR,
	NF_METHOD,
	NF_OPTIONAL,
	NF_READONLY,
	NF_STATIC,
	NODE_A,
	NODE_B,
	NODE_C,
	NODE_D,
	NODE_E,
	N_AccessorProperty,
	N_ArrayExpression,
	N_ArrayPattern,
	N_ArrowFunctionExpression,
	N_AssignmentExpression,
	N_AssignmentPattern,
	N_AwaitExpression,
	N_BinaryExpression,
	N_BlockStatement,
	N_BreakStatement,
	N_CallExpression,
	N_CatchClause,
	N_ClassBody,
	N_ChainExpression,
	N_ClassDeclaration,
	N_ClassExpression,
	N_ConditionalExpression,
	N_ContinueStatement,
	N_DoWhileStatement,
	N_ExportAllDeclaration,
	N_ExportDefaultDeclaration,
	N_ExportNamedDeclaration,
	N_ExportSpecifier,
	N_ExpressionStatement,
	N_ForInStatement,
	N_ForOfStatement,
	N_ForStatement,
	N_FunctionDeclaration,
	N_FunctionExpression,
	N_Identifier,
	N_IfStatement,
	N_LabeledStatement,
	N_ImportDeclaration,
	N_ImportDefaultSpecifier,
	N_ImportExpression,
	N_ImportNamespaceSpecifier,
	N_ImportSpecifier,
	N_Literal,
	N_LogicalExpression,
	N_MemberExpression,
	N_MethodDefinition,
	N_NewExpression,
	N_ObjectExpression,
	N_ObjectPattern,
	N_Property,
	N_Program,
	N_PropertyDefinition,
	N_RestElement,
	N_ReturnStatement,
	N_SequenceExpression,
	N_SpreadElement,
	N_StaticBlock,
	N_SwitchCase,
	N_SwitchStatement,
	N_ThisExpression,
	N_ThrowStatement,
	N_TryStatement,
	N_TSAbstractAccessorProperty,
	N_TSAbstractMethodDefinition,
	N_TSAbstractPropertyDefinition,
	N_TSAnyKeyword,
	N_TSArrayType,
	N_TSAsExpression,
	N_TSBigIntKeyword,
	N_TSBooleanKeyword,
	N_TSCallSignatureDeclaration,
	N_TSClassImplements,
	N_TSConstructSignatureDeclaration,
	N_TSConstructorType,
	N_TSDeclareFunction,
	N_TSEmptyBodyFunctionExpression,
	N_TSEnumBody,
	N_TSEnumDeclaration,
	N_TSEnumMember,
	N_TSExportAssignment,
	N_TSFunctionType,
	N_TSExternalModuleReference,
	N_TSImportEqualsDeclaration,
	N_TSIndexedAccessType,
	N_TSIndexSignature,
	N_TSInstantiationExpression,
	N_TSInterfaceBody,
	N_TSInterfaceDeclaration,
	N_TSInterfaceHeritage,
	N_TSIntersectionType,
	N_TSLiteralType,
	N_TSMethodSignature,
	N_TSModuleBlock,
	N_TSModuleDeclaration,
	N_TSNamedTupleMember,
	N_TSNamespaceExportDeclaration,
	N_TSNeverKeyword,
	N_TSNonNullExpression,
	N_TSNullKeyword,
	N_TSNumberKeyword,
	N_TSObjectKeyword,
	N_TSOptionalType,
	N_TSParameterProperty,
	N_TSPropertySignature,
	N_TSQualifiedName,
	N_TSRestType,
	N_TSSatisfiesExpression,
	N_TSStringKeyword,
	N_TSSymbolKeyword,
	N_TSTemplateLiteralType,
	N_TSThisType,
	N_TSTupleType,
	N_TSTypeLiteral,
	N_TSTypeOperator,
	N_TSTypeAliasDeclaration,
	N_TSTypeAnnotation,
	N_TSTypeAssertion,
	N_TSTypeParameter,
	N_TSTypeParameterDeclaration,
	N_TSTypeParameterInstantiation,
	N_TSTypePredicate,
	N_TSTypeQuery,
	N_TSTypeReference,
	N_TSUndefinedKeyword,
	N_TSUnionType,
	N_TSUnknownKeyword,
	N_TSVoidKeyword,
	N_TaggedTemplateExpression,
	N_TemplateLiteral,
	N_UnaryExpression,
	N_UpdateExpression,
	N_VariableDeclaration,
	N_VariableDeclarator,
	N_WhileStatement,
	N_WithStatement,
	SLOT_COUNT,
	SLOT_LIST,
	SLOT_NODE,
	SLOT_TABLE,
	T_delete,
	T_in,
	T_instanceof,
	T_AMP,
	T_ASSIGN,
	T_AMPAMP,
	T_ASSIGN_AMPAMP,
	T_ASSIGN_PLUS,
	T_ASSIGN_QQ,
	T_CARET,
	T_EQ_EQ,
	T_EQ_EQ_EQ,
	T_GT_EQ,
	T_MINUS,
	T_NOT,
	T_NOT_EQ,
	T_NOT_EQ_EQ,
	T_PERCENT,
	T_PIPE,
	T_PIPEPIPE,
	T_PLUS,
	T_SAR,
	T_SHL,
	T_SHR,
	T_SLASH,
	T_STAR,
	T_STARSTAR,
	T_TILDE,
	T_keyof,
	T_readonly,
	T_typeof,
	T_unique,
	T_void,
	decodeEscapes,
} from "../parse/index.js";
import {
	BinaryAst,
	DEF_IMPORT_BINDING,
	DEF_PARAMETER,
	RF_CAPTURED,
	RF_INIT,
	RF_TYPE,
	RF_VALUE,
	RF_WRITE,
	R_FLAGS,
	R_IDENTIFIER,
	R_NAME,
	R_RESOLVED,
	ScopeBufferReader,
	DEF_CLASS_NAME,
	DEF_TYPE,
	DEF_FUNCTION_NAME,
	DEF_TS_ENUM_MEMBER,
	DEF_TS_ENUM_NAME,
	DEF_TS_MODULE_NAME,
	DEF_VARIABLE,
	D_NAME,
	D_NODE,
	D_PARENT,
	D_TYPE,
	V_DEFINITIONS,
	V_FLAGS,
	VF_DEFINITION_SHIFT,
	V_IDENTIFIERS,
	V_NAME,
	V_REFERENCES,
	V_WRITE_COUNT,
	VF_LIB_GLOBAL,
	codeOfDefinitionType,
} from "../scope/index.js";
import type { ForeignTypes } from "./foreign-types.js";
import { typeNodeAtHandle, typeNodeHandle } from "./handles.js";
import { TypesBuilder } from "./types-builder.js";
import {
	EX_NAME,
	EXF_NAMESPACE,
	EXPORT_STAR,
	EX_PARAMETERS,
	EXF_DEPRECATED,
	EXPORT_ASSIGN,
	EXF_GLOBAL,
	EXF_SYMBOL,
	EXF_TYPE_ONLY,
	EXF_MODULE,
	EXF_TYPE,
	EXF_VALUE,
	EX_FLAGS,
	EX_SOURCE,
	EX_SOURCE_NAME,
	EX_TYPE,
	EX_VALUE,
	PARAMETER_OPTIONAL,
	PARAMETER_REQUIRED,
	PARAMETER_REST,
	PARAMETER_THIS,
	SY_DECL,
	TP_CALL,
	TP_CONSTRUCT,
	SY_NAME,
	SY_ORIGIN,
	SY_SPECIFIER,
	SY_TARGET,
	MEMBER_WORDS,
	TM_FLAGS,
	TM_NAME,
	TM_NODE,
	TM_TYPE,
	TMF_ENUM_COMPUTED,
	TMF_ENUM_UNSETTLED,
	TMF_ACCESSOR,
	TMF_GETTER,
	TMF_INDEX_NUMBER,
	TMF_INDEX_STRING,
	TMF_METHOD,
	TMF_OPTIONAL,
	TMF_DEPRECATED,
	TMF_PRIVATE,
	TMF_PROTECTED,
	TMF_READONLY,
	TUPLE_ELEMENT_FIXED,
	TUPLE_ELEMENT_OPTIONAL,
	TUPLE_ELEMENT_REST,
	TMF_SETTER,
	TMF_STATIC,
	TMF_SYMBOL,
	TMF_INDEX_KEYED,
	TYF_ANY,
	TYF_BIGINT,
	TYF_BIGINT_LIKE,
	TYF_BIGINT_LITERAL,
	TYF_BOOLEAN,
	TYF_BOOLEAN_LIKE,
	TYF_BOOLEAN_LITERAL,
	TYF_ENUM,
	TYF_ENUM_LIKE,
	TYF_ENUM_LITERAL,
	TYF_INTERSECTION,
	TYF_LITERAL,
	TYF_NEVER,
	TYF_NON_PRIMITIVE,
	TYF_NULL,
	TYF_NULLISH,
	TYF_NUMBER,
	TYF_NUMBER_LIKE,
	TYF_NUMBER_LITERAL,
	TYF_OBJECT,
	TYF_STRING,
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
	TYO_LOCAL,
	TYO_PACKAGE,
	TYPE_ANY,
	TYPE_BIGINT,
	TYPE_BOOLEAN,
	TYPE_FALSE,
	TYPE_INTRINSIC_COUNT,
	TYPE_NEVER,
	TYPE_NONE,
	TYPE_NULL,
	TYPE_NUMBER,
	TYPE_OBJECT,
	TYPE_STRING,
	TYPE_SYMBOL,
	TYPE_TRUE,
	TYPE_UNDEFINED,
	TYPE_UNKNOWN,
	TYPE_VOID,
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
	TY_DATA0,
	TY_DATA1,
	TY_FLAGS,
	TY_MEMBER_COUNT,
	TY_MEMBER_FIRST,
	TY_NODE,
	TY_SHAPE,
	TY_SYMBOL,
} from "./types-buffer.js";
import { isWellKnownLibType } from "./well-known.js";

/**
 * What the arguments of one call say about the signature's own type
 * parameters, each list indexed as the parameters are.
 */
interface Inference {
	/** The type parameters' type IDs. */
	from: number[];

	/** One `TYPE_NONE` for each, to ask whether a type mentions any. */
	none: number[];

	/** What each was inferred to be, `TYPE_NONE` when no argument says. */
	found: number[];

	/** Whether any argument settled it from inside a type. */
	nested: boolean[];

	/** Whether every argument that settled it was a literal expression. */
	fresh: boolean[];

	/** Whether two different literals settled it as their primitive. */
	mixed: boolean[];
}

/**
 * A type buffer the walk reads types out of, and what it has read so far.
 */
interface ForeignSource {
	/** The buffer, indexed by export and by member name. */
	types: ForeignTypes;

	/** The origin a name the buffer declares has in this file. */
	origin: number;

	/** The specifier that goes with the origin, as a string ID plus one. */
	specifier: number;

	/** Type ID in the buffer to the type it was brought in as. */
	known: Map<number, number>;

	/**
	 * Type ID of a class, an interface, or an enum the buffer declares and
	 * does not export under its name, to the symbol it is named by here.
	 */
	hidden: Map<number, number>;

	/**
	 * Symbol ID of a name the buffer itself read from somewhere else, to
	 * the symbol it is named by here.
	 */
	others: Map<number, number>;

	/**
	 * Type ID of a class or an interface the buffer declares, to the copy
	 * of it this file re-exports.
	 */
	copied: Map<number, number>;

	/**
	 * What `known` is while a re-export is being written: there a class
	 * or an interface is its copy, not its name, so nothing brought in for
	 * the file's own use can be reused.
	 */
	rewritten: Map<number, number>;

	/**
	 * Whether the buffer is one of several that say what a module
	 * exports, read for the names it alone declares.
	 */
	part: boolean;
}

/**
 * What a module specifier means.
 */
interface ModuleParts {
	/**
	 * The one buffer that says what the module exports, `undefined`
	 * when none does or more than one does.
	 */
	whole: ForeignTypes | undefined;

	/**
	 * Every buffer that says something of it: that one, or the several,
	 * and then each that adds to the module.
	 */
	parts: ForeignTypes[];
}

/**
 * What the scripts given make of one global name.
 */
interface GlobalName {
	/** The one buffer that declares the name, `null` when several do. */
	only: ForeignSource | null;

	/**
	 * The buffer whose declaration makes the name a value, `null` when
	 * none does or more than one does.
	 */
	value: ForeignSource | null;

	/**
	 * The buffers whose declarations make the name a type: one, or
	 * several that each declare a class or an interface without type
	 * parameters, which merge — the class's first. Empty when none does,
	 * or when those that do make no one type this reads.
	 */
	types: ForeignSource[];

	/**
	 * The buffers that each declare the name a function and nothing
	 * else, when more than one does: its signatures are theirs, in the
	 * buffers' order. Empty otherwise.
	 */
	functions: ForeignSource[];
}

/** A default import binds what the module's `export =` assigns. */
const ASSIGNED_DEFAULT = 1;

/** An `import *` binds it too. */
const ASSIGNED_WHOLE = 2;

/** The other buffers of a module one buffer describes alone. */
const NO_PARTS: readonly ForeignTypes[] = [];

/** The buffers of a name that is no merged global. */
const NO_SOURCES: ForeignSource[] = [];

/**
 * How many types inside one another are brought in from another buffer.
 * A name is not followed until a member of it is read, so only a type
 * written out in full — a function returning a function, an object in an
 * object — goes this deep.
 */
const FOREIGN_DEPTH = 12;

/**
 * How many generic aliases are applied one inside another. An alias that
 * names itself with arguments of its own making —
 * `type R<T> = { next: R<T[]> }` — never stops otherwise.
 */
const APPLIED_ALIAS_DEPTH = 4;

/** How deep a member lookup follows references and heritage before giving up. */
const MEMBER_LOOKUP_DEPTH = 8;

/**
 * What `#symbolIndex()` answers for a type that surely has no member
 * under a symbol and no index signature to read one by: no type ID.
 */
const SYMBOL_INDEX_ABSENT = 0xffff_ffff;

/**
 * How many namespaces inside one another are read to say whether one holds
 * a value.
 */
const MODULE_STATE_DEPTH = 16;

/** A read found a member marked `@deprecated`. */
const MARK_DEPRECATED = 1;

/** A read found a member that is not marked. */
const MARK_PLAIN = 2;

/*
 * The kinds of declaration a scope symbol has, as its flags hold them
 * once shifted down by `VF_DEFINITION_SHIFT`: bit `code` for the
 * definition type whose code in the scope format's
 * `DEFINITION_TYPE_CODES` is `code`.
 */

/**
 * The declarations that make a name a value: a catch clause's binding, a
 * parameter, a function, a class, a variable, an implicit global, an
 * enum, and an enum member.
 */
const DEFINES_VALUE =
	(1 << 0) |
	(1 << 1) |
	(1 << 2) |
	(1 << 3) |
	(1 << 4) |
	(1 << 6) |
	(1 << 8) |
	(1 << 10);

/** The declarations that make a name a type: a class, a type, an enum. */
const DEFINES_TYPE = (1 << 3) | (1 << 7) | (1 << 8);

/** The declarations that make a name both at once: a class, an enum. */
const DEFINES_BOTH = (1 << 3) | (1 << 8);

/** The declaration of a namespace. */
const DEFINES_NAMESPACE = 1 << 9;

/**
 * What an export exports of its name, where it is not one declaration:
 * everything the name means, as `export { name }` does.
 */
const PART_WHOLE = -1;

/** The tag that marks a declaration deprecated. */
const DEPRECATED_TAG = "@deprecated";

/**
 * Whether a character ends a line.
 * @param code The character's code unit.
 * @returns `true` for a line terminator.
 */
function isLineBreak(code: number): boolean {
	return code === 0x0a || code === 0x0d || code === 0x2028 || code === 0x2029;
}

/**
 * The members every object has from `Object.prototype`. A read of one is
 * that member, never what an index signature says of the name.
 */
const OBJECT_MEMBER_NAMES: readonly string[] = [
	"constructor",
	"toString",
	"toLocaleString",
	"valueOf",
	"hasOwnProperty",
	"isPrototypeOf",
	"propertyIsEnumerable",
];

/**
 * The members every function has from `Function.prototype`, and the ones a
 * class's constructor has of its own. A read of one off a class is that
 * member, never what a static index signature says of the name.
 */
const FUNCTION_MEMBER_NAMES: readonly string[] = [
	"name",
	"length",
	"prototype",
	"apply",
	"call",
	"bind",
	"arguments",
	"caller",
];

/**
 * The array index a member name spells: decimal digits with no leading
 * zero, which is how an index is written as a property name.
 * @param name The member's name.
 * @returns The index, or `-1` when the name is not a small one.
 */
function indexOfName(name: string): number {
	let value = 0;

	if (name.length === 0 || (name.length > 1 && name.charCodeAt(0) === 48)) {
		return -1;
	}

	for (let i = 0; i < name.length; i++) {
		const code = name.charCodeAt(i);

		if (code < 48 || code > 57) {
			return -1;
		}

		value = value * 10 + (code - 48);

		if (value > 0xffff) {
			return -1;
		}
	}

	return value;
}

/** An enum whose values, some or all, are numbers: see `#enumBoxes()`. */
const ENUM_BOX_NUMBER = 1;

/** An enum whose values, some or all, are strings. */
const ENUM_BOX_STRING = 2;

/** A member entry collected before its run is written contiguously. */
interface MemberEntry {
	/** The name's string ID, `0` for an index signature. */
	name: number;

	/** The member's type ID. */
	type: number;

	/**
	 * The `TMF_*` flags, and for an entry that is no member but a call or
	 * construct signature, `ENTRY_CALL` or `ENTRY_CONSTRUCT`.
	 */
	flags: number;

	/** The handle of the node that declares the member, `0` for none. */
	node: number;
}

/** How many words `#lateCalls` holds for each call. */
const LATE_CALL_WORDS = 4;

/**
 * The name a call signature is collected under, and a construct signature:
 * neither is any string's ID, so that signatures of one kind are folded
 * into overloads as the methods of one name are, and no member is.
 */
const ENTRY_NAME_CALL = 0xffff_fff0;
const ENTRY_NAME_CONSTRUCT = 0xffff_fff1;

/** An entry that is a call signature, not a member. */
const ENTRY_CALL = 1 << 16;

/** An entry that is a construct signature, not a member. */
const ENTRY_CONSTRUCT = 1 << 17;

/**
 * An entry for the list of what a member run leaves out: a member under a
 * well-known symbol, or an index signature keyed by anything but
 * `string` or `number`, whose `name` is its key's type ID.
 */
const ENTRY_EXTRA = 1 << 19;

/**
 * Beside the `TMF_*` flags `#declaredKinds()` answers with: some
 * member of the name is no method.
 */
const DECLARED_PROPERTY = 1 << 30;

/**
 * An entry that is nothing but word that the declaration writes more
 * than its entries hold: a member under a key nothing here names.
 */
const ENTRY_OPEN = 1 << 20;

/** The name an `ENTRY_OPEN` entry is collected under. */
const ENTRY_NAME_OPEN = 0xffff_fff2;

/**
 * An entry whose `TMF_DEPRECATED` is settled: several signatures folded
 * into one member are deprecated only when each is, whatever the first
 * one's declaration says.
 */
const ENTRY_SETTLED = 1 << 18;

/** A signature cannot take the call. */
const FIT_NO = 0;

/** Nothing here rules the signature out, and nothing settles it. */
const FIT_MAYBE = 1;

/** The signature takes the call, whatever follows it. */
const FIT_YES = 2;

/**
 * The flags of a parameter type that can never be `void`, which is what
 * lets a call leave an argument out.
 */
const TYF_NEVER_VOID =
	TYF_ANY |
	TYF_UNKNOWN |
	TYF_STRING_LIKE |
	TYF_NUMBER |
	TYF_NUMBER_LITERAL |
	TYF_BIGINT_LIKE |
	TYF_BOOLEAN_LIKE |
	TYF_SYMBOL_LIKE |
	TYF_UNDEFINED |
	TYF_NULL;

/**
 * The flags of the types whose values are primitives and nothing else. A
 * type made only of these never takes a primitive of another kind.
 */
const TYF_PRIMITIVE =
	TYF_STRING_LIKE |
	TYF_NUMBER |
	TYF_NUMBER_LITERAL |
	TYF_BIGINT_LIKE |
	TYF_BOOLEAN_LIKE |
	TYF_SYMBOL_LIKE |
	TYF_VOID |
	TYF_UNDEFINED |
	TYF_NULL |
	TYF_NEVER;

/**
 * The four kinds of primitive an argument is compared by, as pairs: the
 * flags a type of the kind may carry, then the flags of the kind's own
 * keyword.
 */
const PRIMITIVE_KINDS = [
	TYF_STRING_LIKE,
	TYF_STRING,
	TYF_NUMBER | TYF_NUMBER_LITERAL,
	TYF_NUMBER,
	TYF_BIGINT_LIKE,
	TYF_BIGINT,
	TYF_BOOLEAN_LIKE,
	TYF_BOOLEAN,
];

/**
 * The kinds of literal a parameter may be typed as, three entries each:
 * the flags of a literal of the kind, of the kind's keyword, and of
 * every type a value of the kind may be of. The keyword's are there to
 * keep the entries of a kind together.
 */
const LITERAL_KINDS = [
	TYF_STRING_LITERAL,
	TYF_STRING,
	TYF_STRING_LIKE,
	TYF_NUMBER_LITERAL,
	TYF_NUMBER,
	TYF_NUMBER | TYF_NUMBER_LITERAL,
	TYF_BIGINT_LITERAL,
	TYF_BIGINT,
	TYF_BIGINT_LIKE,
	TYF_BOOLEAN_LITERAL,
	TYF_BOOLEAN,
	TYF_BOOLEAN_LIKE,
];

/**
 * The flags of the types that are told from a literal by their kind
 * alone: the literals and keywords, `null`, and `undefined`.
 */
const LITERAL_OTHERS =
	TYF_STRING_LITERAL |
	TYF_STRING |
	TYF_NUMBER_LITERAL |
	TYF_NUMBER |
	TYF_BIGINT_LITERAL |
	TYF_BIGINT |
	TYF_BOOLEAN_LITERAL |
	TYF_BOOLEAN |
	TYF_NULL |
	TYF_UNDEFINED;

/**
 * One block of a namespace that several blocks declare, and what all of
 * them export between them: a name read inside any one of them may be
 * what another exports.
 */
interface SharedBlock {
	/** Where the block's `TSModuleDeclaration` starts. */
	start: number;

	/** Where it ends. */
	end: number;

	/** Scope symbol ID of what the namespace exports as a type, by name. */
	types: Map<string, number>;

	/** The same, of what it exports as a value. */
	values: Map<string, number>;

	/** The same, of the namespaces it exports. */
	spaces: Map<string, number>;
}

/** An interface's declarations so far, for merging the ones that follow. */
interface InterfaceMerge {
	/** The interface's type ID. */
	type: number;

	/** Every declaration's members, in source order, overloads unfolded. */
	entries: MemberEntry[];

	/** Where each later declaration's members start in `entries`. */
	bounds: number[];

	/** Every declaration's `extends` bases, in source order. */
	bases: number[];

	/** The `TYS_*` shape bits the later declarations earned. */
	shape: number;

	/** Whether there is a later declaration at all. */
	merged: boolean;

	/** Whether a later declaration has added to `bases`. */
	extended: boolean;
}

/**
 * The value a number literal type's text spells, for telling two spellings
 * of one number apart from two numbers. The text is a numeric literal token
 * as written — separators, radix prefix, legacy octal and all — or one
 * behind a `-`.
 *
 * The radix forms are accumulated digit by digit rather than handed to
 * `Number()`, so that the Rust implementation, which has no `Number()`,
 * rounds a literal too long for a double exactly the same way.
 * @param text The literal's source text.
 * @returns The value, or `NaN` — equal to nothing — for text that is not
 *      one literal, such as a `-` with a comment after it.
 */
function numericLiteralValue(text: string): number {
	let at = 0;
	let negative = false;

	if (text.charCodeAt(0) === 45) {
		negative = true;
		at = 1;

		while (at < text.length && text.charCodeAt(at) <= 32) {
			at++;
		}
	}

	let digits = "";

	for (; at < text.length; at++) {
		const unit = text.charCodeAt(at);

		// `_` separates digits and means nothing.
		if (unit !== 95) {
			digits += String.fromCharCode(unit);
		}
	}

	const first = digits.charCodeAt(0);

	// A literal starts with a digit or a `.`; anything else is not one.
	if (!((first >= 48 && first <= 57) || first === 46)) {
		return NaN;
	}

	let radix = 0;
	let from = 0;

	if (first === 48 && digits.length > 1) {
		const second = digits.charCodeAt(1) | 32;

		if (second === 120) {
			radix = 16;
			from = 2;
		} else if (second === 111) {
			radix = 8;
			from = 2;
		} else if (second === 98) {
			radix = 2;
			from = 2;
		} else {
			/*
			 * A leading zero makes a legacy octal literal when every digit
			 * after it is one — `010` is eight — and an ordinary decimal
			 * otherwise: `08`, `0.5`, `0e1`.
			 */
			radix = 8;
			from = 1;

			for (let i = 1; i < digits.length; i++) {
				const unit = digits.charCodeAt(i);

				if (unit < 48 || unit > 55) {
					radix = 0;
					break;
				}
			}
		}
	}

	let value: number;

	if (radix === 0) {
		value = Number(digits);
	} else {
		value = 0;

		for (let i = from; i < digits.length; i++) {
			const unit = digits.charCodeAt(i);
			let digit: number;

			if (unit >= 48 && unit <= 57) {
				digit = unit - 48;
			} else if ((unit | 32) >= 97 && (unit | 32) <= 102) {
				digit = (unit | 32) - 87;
			} else {
				return NaN;
			}

			if (digit >= radix) {
				return NaN;
			}

			value = value * radix + digit;
		}
	}

	return negative ? -value : value;
}

/**
 * The value a bigint literal type's text spells: a bigint literal token as
 * written — separators, radix prefix, and the `n` — or one behind a `-`.
 * @param text The literal's source text.
 * @returns The value, or `null` — equal to nothing — for text that is not
 *      one literal, such as a `-` with a comment after it.
 */
function bigintLiteralValue(text: string): bigint | null {
	let at = 0;
	let negative = false;

	if (text.charCodeAt(0) === 45) {
		negative = true;
		at = 1;

		while (at < text.length && text.charCodeAt(at) <= 32) {
			at++;
		}
	}

	let digits = "";

	for (; at < text.length - 1; at++) {
		const unit = text.charCodeAt(at);

		// `_` separates digits and means nothing.
		if (unit !== 95) {
			digits += String.fromCharCode(unit);
		}
	}

	// `BigInt("")` is zero, and what is left of a lone `n` is no literal.
	if (digits === "" || text.charCodeAt(text.length - 1) !== 110) {
		return null;
	}

	try {
		const value = BigInt(digits);

		return negative ? -value : value;
	} catch {
		return null;
	}
}

/**
 * The standard-library types whose first type argument is what iterating
 * them yields.
 */
const LIB_ITERABLES: readonly string[] = [
	"Array",
	"ReadonlyArray",
	"Set",
	"ReadonlySet",
	"Iterable",
	"IterableIterator",
	"Generator",
	"IteratorObject",
	"ArrayIterator",
	"MapIterator",
	"SetIterator",
	"StringIterator",
	"RegExpStringIterator",
];

/** No iterator method. */
const ITERATOR_NONE = 0;

/** A `[Symbol.iterator]()` method. */
const ITERATOR_SYNC = 1;

/** A `[Symbol.asyncIterator]()` method. */
const ITERATOR_ASYNC = 2;

/** The standard-library types that yield a pair of their two type arguments. */
const LIB_PAIR_ITERABLES: readonly string[] = ["Map", "ReadonlyMap"];

/** The typed arrays whose elements are numbers. */
const LIB_NUMBER_ARRAYS: readonly string[] = [
	"Int8Array",
	"Uint8Array",
	"Uint8ClampedArray",
	"Int16Array",
	"Uint16Array",
	"Int32Array",
	"Uint32Array",
	"Float16Array",
	"Float32Array",
	"Float64Array",
];

/** The typed arrays whose elements are bigints. */
const LIB_BIGINT_ARRAYS: readonly string[] = [
	"BigInt64Array",
	"BigUint64Array",
];

/**
 * The standard-library types only `for await` iterates, whose first type
 * argument is what they yield.
 */
const LIB_ASYNC_ITERABLES: readonly string[] = [
	"AsyncIterable",
	"AsyncIterableIterator",
	"AsyncGenerator",
];

/**
 * The most alternatives an intersection is distributed into. Past it the
 * intersection is recorded as written.
 */
const INTERSECTION_ALTERNATIVES = 16;

/** How many names an intersection's constituent is followed through. */
const INTERSECTION_NAME_DEPTH = 8;

/** The most tuples a tuple that spreads unions of tuples is read as. */
const TUPLE_SPREAD_ROWS = 16;

/** An intersection constituent nothing is reduced against. */
const IK_OPAQUE = 0;

/** A primitive's keyword: `string`. */
const IK_KEYWORD = 1;

/** One value of a primitive: `"a"`, `1`, `true`, `null`. */
const IK_UNIT = 2;

/** A type narrower than its primitive, of values not known here. */
const IK_NARROW = 3;

/** The empty object type, `{}`. */
const IK_EMPTY = 4;

/** The `object` keyword. */
const IK_NON_PRIMITIVE = 5;

/** A type whose values are objects: a literal, array, tuple, or function. */
const IK_OBJECT = 6;

/** An enum member whose value is stated: a unit type of its own. */
const IK_MEMBER = 7;

/** An enum whose members are all stated and share a base. */
const IK_ENUM = 8;

/** A constituent another one made redundant after it was kept. */
const IK_DROPPED = 9;

/** The bits of an intersection kind that hold the `IK_*` value. */
const IK_MASK = 15;

/** How far above the kind its `IB_*` base sits. */
const IK_BASE_SHIFT = 4;

const IB_STRING = 1;
const IB_NUMBER = 2;
const IB_BIGINT = 3;
const IB_BOOLEAN = 4;
const IB_SYMBOL = 5;
const IB_NULL = 6;
const IB_UNDEFINED = 7;

/** A type one value of which is the type it is weighed against. */
const FIT_NARROWER = 3;

/** A way out of a test that never reaches the code after it. */
const END_NEVER = -1;

/** A way out of a test that leaves a name as nothing in particular. */
const END_OPEN = -2;

/** A way out of a test that leaves a name as it was before the test. */
const END_SAME = -3;

/**
 * Where the keys of narrowed property reads start: a guard's key is a
 * scope symbol below this, and a path's index above it.
 */
const PATH_BASE = 0x40000000;

/** How many property reads back a test can find the type of one. */
const RECENT_MEMBERS = 16;

/**
 * How many statements may be typed ahead of their place, one from inside
 * another: a call to a function declared further down, which calls one
 * declared further down still. Deeper than this the calls are typed late.
 */
const EARLY_DEPTH = 8;

/** A test of a value's truth. */
const TEST_TRUTH = 0;

/** A test of what kind of value it is: `null`, `undefined`, `typeof`. */
const TEST_KINDS = 1;

/** A comparison with one value. */
const TEST_UNIT = 2;

/** A type not known to have a member of a name, or to lack it. */
const MEMBER_UNKNOWN = 0;

/** A type that certainly has no member of a name. */
const MEMBER_ABSENT = 1;

/** A type that has the member, and always. */
const MEMBER_REQUIRED = 2;

/** A type that may have the member. */
const MEMBER_OPTIONAL = 3;

/** Two literal types that are one value. */
const UNIT_SAME = 0;

/** Two literal types that are different values. */
const UNIT_DIFFERENT = 1;

/** Two literal types whose values could not both be read. */
const UNIT_UNKNOWN = 2;

/** An enum member whose value only running the program produces. */
const ENUM_VALUE_COMPUTED = 0;

/** An enum member whose initializer states a number. */
const ENUM_VALUE_NUMBER = 1;

/** An enum member whose initializer states a string. */
const ENUM_VALUE_STRING = 2;

/**
 * An enum member whose initializer names something this file does not
 * settle — an import, a global, a namespace's member — so it may be any of
 * the other three.
 */
const ENUM_VALUE_UNKNOWN = 3;

/** How many constants and enums an enum member's initializer is read through. */
const ENUM_VALUE_DEPTH = 8;

/** The largest whole number below which every whole number is exact. */
const MAX_EXACT_INTEGER = 9007199254740992;

/** The largest exponent `**` is folded for. */
const MAX_FOLDED_EXPONENT = 1023;

/** What an enum member's initializer folds to. */
interface EnumFold {
	/** One of the `ENUM_VALUE_*` kinds. */
	readonly kind: number;

	/** The value, when it is stated and folding it takes only arithmetic. */
	readonly value: number | string | null;
}

/** A value only running the program produces. */
const FOLD_COMPUTED: EnumFold = { kind: ENUM_VALUE_COMPUTED, value: null };

/** A value that lies outside this file. */
const FOLD_UNKNOWN: EnumFold = { kind: ENUM_VALUE_UNKNOWN, value: null };

/** A number stated in a way this does not fold. */
const FOLD_NUMBER: EnumFold = { kind: ENUM_VALUE_NUMBER, value: null };

/** A string stated in a way this does not fold. */
const FOLD_STRING: EnumFold = { kind: ENUM_VALUE_STRING, value: null };

/** The members in scope where no enum's body is: none. */
const NO_ENUM_VALUES = new Map<number, EnumFold>();

/**
 * What a condition that tests no name says in either branch: nothing. One
 * shared list, never written to.
 */
const NO_GUARDS: readonly number[] = [];

/** Where a narrowing that nothing writes to ends: never. */
const NO_LIMIT = 0x7fffffff;

/**
 * What stands for the writes to a name a closure writes. Such a name is
 * never narrowed, so where its writes are is never asked.
 */
const CLOSURE_WRITES: number[] = [];

/** A test that is not written as `true` or `false`. */
const TEST_OPEN = 0;

/** A test written as `true`. */
const TEST_TRUE = 1;

/** A test written as `false`. */
const TEST_FALSE = 2;

/*
 * What `typeof` answers for every value of a type, one bit each so that a
 * guard is a mask. `null` has a bit of its own — `typeof` calls it an
 * object, and a test for truth does not — and so do the two boolean
 * literals. Zero is a type whose values are not all of one kind, or not
 * known to be.
 */
const TK_STRING = 1;
const TK_NUMBER = 2;
const TK_BIGINT = 4;
const TK_BOOLEAN = 8;
const TK_SYMBOL = 16;
const TK_UNDEFINED = 32;
const TK_OBJECT = 64;
const TK_FUNCTION = 128;
const TK_NULL = 256;
const TK_TRUE = 512;
const TK_FALSE = 1024;

/** The kinds a value that passes for false cannot be. */
const TK_TRUTHY = TK_OBJECT | TK_FUNCTION | TK_SYMBOL | TK_TRUE;

/** The kinds a value that passes for true cannot be. */
const TK_FALSY = TK_NULL | TK_UNDEFINED | TK_FALSE;

/**
 * Set in a mask that a `typeof` comparison made. It is no kind: it says
 * the test names its kinds outright, which is what narrows an `any`.
 */
const TK_TYPEOF = 2048;

/**
 * The kinds a `typeof` result names.
 * @param tag The string compared against.
 * @returns The `TK_*` mask, marked `TK_TYPEOF`; `0` for a string
 *      `typeof` never answers.
 */
function typeofMask(tag: string): number {
	switch (tag) {
		case "string":
			return TK_TYPEOF | TK_STRING;
		case "number":
			return TK_TYPEOF | TK_NUMBER;
		case "bigint":
			return TK_TYPEOF | TK_BIGINT;
		case "boolean":
			return TK_TYPEOF | TK_BOOLEAN | TK_TRUE | TK_FALSE;
		case "symbol":
			return TK_TYPEOF | TK_SYMBOL;
		case "undefined":
			return TK_TYPEOF | TK_UNDEFINED;
		case "object":
			return TK_TYPEOF | TK_OBJECT | TK_NULL;
		case "function":
			return TK_TYPEOF | TK_FUNCTION;
		default:
			return 0;
	}
}

/**
 * The primitive a `typeof` comparison names, which is what an `any`
 * becomes where the comparison held.
 * @param mask The mask `typeofMask()` made.
 * @returns The intrinsic type ID, `TYPE_NONE` for `"object"` and
 *      `"function"`, which name no one type.
 */
function typeofPrimitive(mask: number): number {
	switch (mask & ~TK_TYPEOF) {
		case TK_STRING:
			return TYPE_STRING;
		case TK_NUMBER:
			return TYPE_NUMBER;
		case TK_BIGINT:
			return TYPE_BIGINT;
		case TK_BOOLEAN | TK_TRUE | TK_FALSE:
			return TYPE_BOOLEAN;
		case TK_SYMBOL:
			return TYPE_SYMBOL;
		case TK_UNDEFINED:
			return TYPE_UNDEFINED;
		default:
			return TYPE_NONE;
	}
}

/**
 * Two lists of guards as one, without copying when either is empty.
 * @param first The guards tested first.
 * @param second The guards tested after them.
 * @returns Both, in that order.
 */
function joinGuards(
	first: readonly number[],
	second: readonly number[],
): readonly number[] {
	if (first.length === 0) {
		return second;
	}

	return second.length === 0 ? first : [...first, ...second];
}

/**
 * A folded number. `NaN` is known for a number and not by value: it is
 * what an unreadable literal reads as, too.
 * @param value The number.
 * @returns What it folds to.
 */
function numberFold(value: number): EnumFold {
	return Number.isNaN(value)
		? FOLD_NUMBER
		: { kind: ENUM_VALUE_NUMBER, value };
}

/**
 * The name a member written with a numeric key goes by: the number's own
 * spelling, so that `0x10` and `16` are one member and `1e3` is `1000`.
 * @param text The key's source text, a numeric literal token.
 * @returns The name.
 */
function numericKeyName(text: string): string {
	let plain =
		text.length < 16 && (text.length === 1 || text.charCodeAt(0) !== 48);

	for (let i = 0; plain && i < text.length; i++) {
		const unit = text.charCodeAt(i);

		plain = unit >= 48 && unit <= 57;
	}

	// Plain decimal digits, few enough to be exact, spell themselves.
	if (plain) {
		return text;
	}

	const value = numericLiteralValue(text);

	return Number.isNaN(value) ? text : String(value);
}

/**
 * The text a folded value adds to a string it is joined into: a number is
 * spelled the way the language spells one.
 * @param value The folded value.
 * @returns The text, `null` when the value is not known.
 */
function foldText(value: number | string | null): string | null {
	return typeof value === "number" ? String(value) : value;
}

/**
 * Folds `**` over two whole numbers by multiplying, which is exact while
 * the product is: any other power's last digit is the engine's own.
 * @param base The base.
 * @param exponent The exponent.
 * @returns What the expression folds to.
 */
function powerFold(base: number, exponent: number): EnumFold {
	if (
		!Number.isInteger(base) ||
		!Number.isInteger(exponent) ||
		exponent < 0 ||
		exponent > MAX_FOLDED_EXPONENT
	) {
		return FOLD_NUMBER;
	}

	let result = 1;

	for (let i = 0; i < exponent; i++) {
		result *= base;

		if (Math.abs(result) > MAX_EXACT_INTEGER) {
			return FOLD_NUMBER;
		}
	}

	return numberFold(result);
}

/**
 * Folds a binary operator over two numbers, the way the engine computes
 * it.
 * @param operator The operator's token kind.
 * @param left The left operand.
 * @param right The right operand.
 * @returns What the expression folds to.
 */
function arithmeticFold(
	operator: number,
	left: number,
	right: number,
): EnumFold {
	switch (operator) {
		case T_PLUS:
			return numberFold(left + right);
		case T_MINUS:
			return numberFold(left - right);
		case T_STAR:
			return numberFold(left * right);
		case T_SLASH:
			return numberFold(left / right);
		case T_PERCENT:
			return numberFold(left % right);
		case T_PIPE:
			return numberFold(left | right);
		case T_AMP:
			return numberFold(left & right);
		case T_CARET:
			return numberFold(left ^ right);
		case T_SHL:
			return numberFold(left << right);
		case T_SAR:
			return numberFold(left >> right);
		case T_SHR:
			return numberFold(left >>> right);
		case T_STARSTAR:
			return powerFold(left, right);
		default:
			return FOLD_NUMBER;
	}
}

/**
 * Reads types out of the parse and scope buffers and records them into a
 * `TypesBuilder`.
 */
export class TypesWalker {
	/** The reader over the parse buffer. */
	readonly #reader: AstReader;

	/** The accessor that slices names and literal text out of the source. */
	readonly #ast: BinaryAst;

	/** The reader over the scope buffer. */
	readonly #scope: ScopeBufferReader;

	/** The builder collecting the output. */
	readonly #builder: TypesBuilder;

	/** The standard library's types, `null` when the walk reads without. */
	readonly #library: ForeignSource | null;

	/**
	 * The type buffers of the files the program imports, by module
	 * specifier as the program writes it; `null` when none were given.
	 */
	readonly #imports: ReadonlyMap<string, ForeignTypes | null> | null;

	/**
	 * A specifier's string ID plus one to the buffer it names, `null` for
	 * a specifier no buffer was given for.
	 */
	readonly #importSources = new Map<number, ForeignSource | null>();

	/**
	 * The type buffers of the scripts whose globals the program can name,
	 * in the order given; empty when none were given.
	 */
	readonly #globals: ForeignSource[] = [];

	/**
	 * The type buffers of the scripts given that declare an ambient
	 * module, `declare module "name"`, in the order given.
	 */
	readonly #ambients: ForeignTypes[] = [];

	/**
	 * The buffers of `globals` that are modules and declare a module
	 * all the same, `declare module "name" { }`: each adds to what the
	 * module of that name exports.
	 */
	readonly #augments: ForeignTypes[] = [];

	/** What each module specifier means, once asked. */
	readonly #moduleParts = new Map<string, ModuleParts>();

	/** The source made for each part of a module read name by name. */
	readonly #partSources = new Map<ForeignTypes, ForeignSource>();

	/**
	 * Symbol ID of a name one part of a module declares without
	 * exporting it, to that part: such a name is found nowhere else.
	 */
	readonly #partHidden = new Map<number, ForeignSource>();

	/**
	 * Type ID, in the library's buffer, of an interface to the buffers of
	 * `#globals` that declare an interface of its name, and so add to it.
	 */
	readonly #libraryAdded = new Map<number, ForeignSource[]>();

	/** The other buffers of the module each source describes. */
	readonly #otherPartsOf = new Map<ForeignSource, readonly ForeignTypes[]>();

	/**
	 * The name of each symbol the file makes, by the scope symbol of the
	 * constant that holds it: `undefined` until one is asked for.
	 */
	#madeSymbols: Map<number, string> | undefined = undefined;

	/** A made symbol's name to its scope symbol ID, with `#madeSymbols`. */
	readonly #madeByName = new Map<string, number>();

	/**
	 * Every name a made symbol of the file has, with `#madeSymbols`:
	 * those two symbols share too, which name nothing.
	 */
	readonly #madeNames = new Set<string>();

	/**
	 * The name of each symbol the file exports again without binding
	 * it, `export { key } from "./keys"`, to the buffer of the file it
	 * is exported from: `undefined` until one is asked for.
	 */
	#carried: Map<string, ForeignSource> | undefined = undefined;

	/**
	 * Name of a made symbol the file exports again from a buffer under
	 * another name and names in no other way, to that buffer:
	 * `export { key as again } from "./keys"`. Less each name
	 * `#carriesSymbol()` finds exported again as it is.
	 */
	readonly #passedSymbols = new Map<string, ForeignSource>();

	/**
	 * The name of each made symbol a namespace import reaches,
	 * `ns.key` for an `import * as ns from "./keys"`, to the symbol:
	 * the buffer that made it and its name there. `null` for a name
	 * two such imports reach two symbols by, or one the file names a
	 * symbol by in another way. `undefined` until one is asked for.
	 */
	#namespaceKeys: Map<string, [ForeignTypes, string] | null> | undefined =
		undefined;

	/**
	 * Scope symbol ID of an import binding, to the buffer of the file
	 * that made the symbol it binds, `null` for any other binding.
	 */
	readonly #symbolSources = new Map<number, ForeignSource | null>();

	/**
	 * Scope symbol ID of an import binding `#symbolSources` has a
	 * buffer for, to the symbol itself: the buffer that says it is one,
	 * as far back as the files given lead, and its name there.
	 */
	readonly #symbolOrigins = new Map<number, [ForeignTypes, string]>();

	/**
	 * Each buffer a symbol an import binds was made in, to a number of
	 * its own, from `1` in the order they are first met: what tells two
	 * symbols of one name apart in the bindings' type records.
	 */
	readonly #originIds = new Map<ForeignTypes, number>();

	/**
	 * For a specifier of the program's, what the specifiers that file
	 * writes mean here: each one that names a file the program names
	 * too, to the specifier the program writes for it. `null` for none.
	 */
	readonly #sameFiles: ReadonlyMap<
		string,
		ReadonlyMap<string, string>
	> | null;

	/**
	 * Each identifier that names a made symbol as the key of a member an
	 * interface or a type literal declares, in the order met. The walk
	 * types no expression there, so each is typed once all are.
	 */
	readonly #madeKeys = new Set<number>();

	/** Whether the file may itself declare more of each global asked about. */
	readonly #addedGlobals = new Map<string, boolean>();

	/** The type of each function several buffers of `#globals` declare. */
	readonly #globalFunctions = new Map<string, number>();

	/**
	 * The overloaded function made of each list of signatures several
	 * declarations hold between them, by the list and the order tried.
	 */
	readonly #joined = new Map<string, number>();

	/**
	 * A name to what the buffers of `#globals` make of it, `null` for a
	 * name none declares.
	 */
	readonly #globalNames = new Map<string, GlobalName | null>();

	/**
	 * The scope symbol of each name the file's own `declare global`
	 * blocks declare, `-1` for a name two blocks do; `null` for a file
	 * with no such block, and `undefined` until asked.
	 */
	#ownGlobals: Map<string, number> | null | undefined = undefined;

	/**
	 * Every scope symbol each of those names has, one for each block
	 * that declares it, in the blocks' order.
	 */
	readonly #ownGlobalParts = new Map<string, number[]>();

	/**
	 * The function two or more of those blocks declare under a name
	 * between them, once it has been joined: `TYPE_NONE` where it is
	 * not one function.
	 */
	readonly #ownGlobalFunctions = new Map<string, number>();

	/**
	 * Symbol ID of a name a buffer of `#globals` declares without making
	 * it a global, to that buffer. A global is found by its name; one of
	 * these can only be found here.
	 */
	readonly #globalHidden = new Map<number, ForeignSource>();

	/**
	 * Symbol ID of a name another buffer declares without exporting it, to
	 * the type ID it declares there. An exported name is found among the
	 * buffer's exports; one of these can only be found here.
	 */
	readonly #hiddenDeclared = new Map<number, number>();

	/**
	 * Scope symbol ID of an imported generic alias to its type parameters,
	 * which the file that declares it lists with its export.
	 */
	readonly #importedAliases = new Map<number, number[]>();

	/**
	 * Scope symbol ID of an import binding to the position of the export
	 * record it names, in the buffer of the file it is imported from.
	 */
	readonly #importedEntries = new Map<number, number>();

	/** Whether a re-export is being written. */
	#copying = false;

	/**
	 * Which of a signature's own type parameters typed the parameter of a
	 * function written as an argument of the call being typed, `null`
	 * when none did. The checker settles such a parameter before it reads
	 * the function, and widens a literal it settled on.
	 */
	#fixed: boolean[] | null = null;

	/**
	 * Every namespace declaration with a name, in source order: the scope
	 * symbol it declares, the object made for it, its node, and whether
	 * it is ambient, which makes every declaration in it an export.
	 */
	readonly #namespaces: {
		symbol: number;
		type: number;
		node: number;
		ambient: boolean;
	}[] = [];

	/**
	 * Scope symbols of the namespaces that merge with a function, a class,
	 * or an enum, whose type is what the name holds as a value.
	 */
	readonly #mergedNamespaces: number[] = [];

	/**
	 * Function type ID to its own type parameters, for a function that
	 * was rewritten together with them: its node still declares the ones
	 * it had before.
	 */
	readonly #rewrittenOwn = new Map<number, number[]>();

	/**
	 * Function expression node to what `this` is inside it, for one
	 * written as an argument where a signature says: `(this: Date) => void`.
	 */
	readonly #contextualThis = new Map<number, number>();

	/**
	 * Identifier nodes of the parameters with a default, of functions
	 * written as arguments, that are passed one type where a read of the
	 * name has another: `undefined` is in the first only.
	 */
	readonly #contextualPassed = new Set<number>();

	/**
	 * Destructuring pattern node to the type it destructures, for a
	 * parameter of a function written as an argument.
	 */
	readonly #contextualPatterns = new Map<number, number>();

	/**
	 * Type ID of an array literal whose every element is an array literal
	 * of one length, to the types at each position of each: the rows of
	 * `[["a", 1], ["b", 2]]`, which the checker reads as tuples where a
	 * signature asks for them.
	 */
	readonly #rowLiterals = new Map<number, number[][]>();

	/**
	 * Array literal node to the array pattern whose context reaches it:
	 * the pattern that destructures it, directly or through what hands a
	 * pattern's context on. `#expressArray()` takes its entry.
	 */
	readonly #contextPatterns = new Map<number, number>();

	/**
	 * `||` or `??` node to the pattern whose context reaches it. Its
	 * right operand is read by the type of its left one, which is known
	 * only once that is typed, so the pattern waits here until then.
	 */
	readonly #logicalPatterns = new Map<number, number>();

	/**
	 * Scope symbol to the top-level statement that declares it a
	 * function: a function declaration, or a `const` whose every
	 * initializer is a function. A call to one written before the walk
	 * reaches it types the statement first, so the call is typed by what
	 * the function returns. Filled when the expression pass starts.
	 */
	readonly #hoistable = new Map<number, number>();

	/** Those statements. */
	readonly #hoistableNodes = new Set<number>();

	/** The ones the walk has begun to type, whichever way it got there. */
	readonly #begun = new Set<number>();

	/**
	 * The ones typed ahead of their place with nothing missing, which the
	 * walk then skips. One typed ahead that read something the walk had
	 * not reached is typed again in its place.
	 */
	readonly #typedEarly = new Set<number>();

	/**
	 * Scope symbol to the top-level statement that declares it a value
	 * other than a function declaration: a variable, a class, an enum.
	 * Read from a statement typed ahead of its place, one the walk has
	 * not reached has no type yet.
	 */
	readonly #topValues = new Map<number, number>();

	/** Where the top-level statement the walk has reached starts. */
	#topStart = 0;

	/** Where the last top-level class declaration starts, `-1` for none. */
	#lastTopClass = -1;

	/**
	 * Whether the statement being typed ahead of its place has read
	 * something the walk has not reached.
	 */
	#previewIncomplete = false;

	/** How many statements are being typed ahead of their place, nested. */
	#earlyDepth = 0;

	/**
	 * Type ID to what iterating it yields, for the arguments of the `new`
	 * being typed that are neither arrays nor tuples.
	 */
	readonly #yielded = new Map<number, number>();

	/** The namespace declarations that sit inside an ambient one. */
	readonly #ambientNamespaces = new Set<number>();

	/**
	 * Scope symbol of a namespace to the record of the types it exports,
	 * once the walk is done and there are any.
	 */
	readonly #namespaceTypes = new Map<number, number>();

	/** The call signature the member run last written set apart. */
	#writtenCall = TYPE_NONE;

	/** The construct signature the member run last written set apart. */
	#writtenConstruct = TYPE_NONE;

	/**
	 * What the member run last written set apart for the type's list of
	 * what the run leaves out: a group of `MEMBER_WORDS` words for each.
	 */
	#writtenExtra: number[] = [];

	/** Whether the entries last written leave out more than that. */
	#writtenOpen = false;

	/**
	 * The pool handle of the markers of the parameter list last read by
	 * `#parameterPool()`, `0` when every parameter in it is required.
	 */
	#poolMarkers = 0;

	/** Identifier node handle to the scope symbol it declares. */
	readonly #symbolOfIdent = new Map<number, number>();

	/** Our symbol ID for a scope symbol, `-1` until created. */
	readonly #typeSymbolOf: Int32Array;

	/**
	 * Scope symbol ID to the symbol that stands for it. A class declaration
	 * binds its name twice — once where it is declared and once inside its
	 * own body — and the inner binding stands for the outer one, so that a
	 * mention of the class inside the class means the same class.
	 */
	readonly #canonical: Int32Array;

	/** Node index to the type already computed for it. */
	readonly #nodeTypeMemo = new Map<number, number>();

	/**
	 * Scope symbol ID to the signatures of the overloaded function it names,
	 * in source order. Only a symbol with two or more has an entry.
	 */
	readonly #overloads = new Map<number, number[]>();

	/**
	 * Scope symbol ID to the interface it declares. A second declaration of
	 * the name adds to the entry, and the member run is rewritten once the
	 * declaration pass has seen them all.
	 */
	readonly #interfaces = new Map<number, InterfaceMerge>();

	/**
	 * Type ID of a class's instances, or of an interface, to the records
	 * of the other declarations of its name: a class and an interface of
	 * one name in one scope are one type, and each has a record of its
	 * own.
	 */
	readonly #companions = new Map<number, number[]>();

	/**
	 * The type IDs among `#companions` whose name some declaration gives
	 * type parameters. Each declaration's are its own, so a member read
	 * off another's record is rewritten for the first's.
	 */
	readonly #genericCompanions = new Set<number>();

	/**
	 * The type IDs `#companions` is keyed by that are an interface's
	 * with a declaration written after the class: the record has the
	 * members of the declarations on both sides of the class together,
	 * which is not the order the checker lists them in.
	 */
	readonly #interleavedCompanions = new Set<number>();

	/**
	 * Type ID of a record `#companions` holds or is keyed by, to the
	 * declaration it was made for: the node whose type parameters its
	 * members mention.
	 */
	readonly #companionNodes = new Map<number, number>();

	/**
	 * Scope symbol ID to every declaration of an interface that several
	 * blocks of one namespace export: the `TSInterfaceDeclaration` nodes, in
	 * source order. The scope analysis gives each block's a symbol of its
	 * own, and the walk reads them all as the first's.
	 */
	readonly #sharedInterfaces = new Map<number, number[]>();

	/**
	 * Scope symbol ID to the scope symbols it stands for: those of the
	 * later blocks' declarations of a name several blocks export.
	 */
	readonly #sharedSymbols = new Map<number, number[]>();

	/**
	 * Every block of a namespace that several blocks declare, an outer one
	 * before those inside it. Empty for most files.
	 */
	readonly #sharedBlocks: SharedBlock[] = [];

	/** Whether the program is a declaration file: its namespaces are ambient. */
	readonly #declarationFile: boolean;

	/**
	 * Overloaded type ID to its signatures in the order a call tries them.
	 * Only a record whose order differs from the one it lists has an entry.
	 */
	readonly #candidates = new Map<number, number[]>();

	/** The `TSEnumDeclaration` nodes already declared. */
	readonly #declaredEnums = new Set<number>();

	/**
	 * The enum member types whose value the declaration computes rather than
	 * states. The checker does not reduce such a member against `number`.
	 */
	readonly #computedEnumMembers = new Set<number>();

	/**
	 * The enum member types whose initializer names a value this file does
	 * not settle. Such a member is among the computed ones too, and unlike
	 * the rest of them is not even known for a number.
	 */
	readonly #unknownEnumMembers = new Set<number>();

	/**
	 * Enum member type ID to the value it folds to, for the members whose
	 * value is known. Two members of one enum with one value share a type,
	 * so two valued members with different IDs differ in value.
	 */
	readonly #enumMemberValues = new Map<number, EnumFold>();

	/**
	 * Class instance or interface type ID to what iterating it yields: the
	 * first type argument of the iterator its `[Symbol.iterator]()` method
	 * is annotated to return. A computed key has no member record, so the
	 * answer is kept here.
	 */
	readonly #iterators = new Map<number, number>();

	/** The same for `[Symbol.asyncIterator]()`, which `for await` reads. */
	readonly #asyncIterators = new Map<number, number>();

	/**
	 * Class instance type ID to the constructor type that makes it, which is
	 * where the class's static members are. A static member is inherited
	 * through the base *constructor*, and heritage names the base instance.
	 */
	readonly #constructors = new Map<number, number>();

	/**
	 * The instance type IDs of the classes whose static members are not
	 * all known: one with a static member under a key the walk has no
	 * name for, or one that extends something its record does not list.
	 */
	readonly #openStatics = new Set<number>();

	/**
	 * Every name the file assigns to as a member, `f.extra = 1`, which
	 * on a function declares a property of it. `null` where one is
	 * assigned under a key that is not a plain name, which may be any.
	 */
	#assignedMembers: Set<string> | null | undefined = undefined;

	/**
	 * The identifier nodes read where nothing narrows the name they
	 * read: the name of a type query, the object of a member read, and
	 * what a spread spreads. `undefined` until first asked.
	 */
	#plainReads: Set<number> | undefined = undefined;

	/** The tuple each constant queried by a spread was written as. */
	readonly #constTuples = new Map<number, number>();

	/**
	 * The parameters written with a default and no annotation — each
	 * `AssignmentPattern` node — whose default has yet to be typed, and
	 * whether the parameter is a parameter property.
	 */
	readonly #defaulted = new Map<number, boolean>();

	/**
	 * The function about to be typed that nothing around it gives a type
	 * to: a class's method, the initializer of a declaration or a field
	 * with no annotation, a method of an object literal that is one. Any
	 * other function expression may take its parameters' types from where
	 * it is written — a callback's from the function it is passed to — and
	 * a default says nothing certain about those.
	 */
	#freeFunction = 0;

	/**
	 * The narrowings in force where the walk stands, three words each: the
	 * scope symbol, the type a read of it has, and the source position the
	 * narrowing ends at — the first write to the symbol inside the code the
	 * narrowing covers. A type of `TYPE_NONE` withholds every narrowing of
	 * the symbol beneath it. The last entry for a symbol is the one read.
	 */
	#narrowed: number[] = [];

	/** What the condition last typed says of names when it holds. */
	#whenTrue: readonly number[] = NO_GUARDS;

	/** What the condition last typed says of names when it does not. */
	#whenFalse: readonly number[] = NO_GUARDS;

	/**
	 * What the `if` statement last typed says of names in the statements
	 * that follow it: the guards of the branch that did not leave.
	 */
	#afterIf: readonly number[] = NO_GUARDS;

	/**
	 * Every property read a test has narrowed, by how it is written from
	 * a name or `this`: its text to its index, which with `PATH_BASE` is
	 * its key among the guards.
	 */
	readonly #pathIds = new Map<string, number>();

	/**
	 * The guard keys made for `this`: one for each type `this` has been
	 * tested as, since `this` in a function of its own is another value.
	 */
	readonly #thisKeys = new Set<number>();

	/**
	 * The `case` tests of a `switch (true)` typed as its guards were
	 * read, each to be skipped once when its clause is typed.
	 */
	readonly #testedCases = new Set<number>();

	/** For each such path, the scope symbol it starts at, `-1` for `this`. */
	readonly #pathRoots: number[] = [];

	/** For each, the text of every path it goes through, itself last. */
	readonly #pathPrefixes: string[][] = [];

	/** For each, where it or something it goes through is written. */
	readonly #pathWrites: (number[] | undefined)[] = [];

	/**
	 * Where every property is written in the file, by the path's text;
	 * `null` until a test of a property asks.
	 */
	#memberWrites: Map<string, number[]> | null = null;

	/** The property reads last typed, each node and then its type. */
	readonly #recentMembers: number[] = [];

	/** Where in `#recentMembers` the next one goes. */
	#recentAt = 0;

	/**
	 * What holds of names at the end of the list of statements last
	 * typed, in pairs of a key and a type; `null` when part of the list
	 * may never run to its end.
	 */
	#blockEnd: number[] | null = null;

	/**
	 * The assignments typed since the statement being typed began, three
	 * words each: the `AssignmentExpression` node, the type the target
	 * holds after it, and — for a property — the type the property is
	 * declared to hold, else `TYPE_NONE`.
	 */
	readonly #assignments: number[] = [];

	/**
	 * The names the declaration last typed gave both a type and a value:
	 * each scope symbol, then the value's type.
	 */
	#initialized: number[] = [];

	/** The call last typed. */
	#calledNode = 0;

	/**
	 * The type predicate the call last typed went through, with the
	 * signature's type parameters as the call settled them, or
	 * `TYPE_NONE`.
	 */
	#calledPredicate = TYPE_NONE;

	/** Whether the signature that call went through declares `this`. */
	#calledThis = false;

	/** The type of what `#testedKey()` last found a key for. */
	#testedType = TYPE_NONE;

	/**
	 * What the assignment `#testedKey()` last read as the thing tested
	 * leaves its target as, whichever way the test goes.
	 */
	#testedAssigned: readonly number[] = NO_GUARDS;

	/**
	 * The declarations a `@deprecated` doc comment stands before, by node
	 * index: a function, a class, the one declarator of a variable
	 * statement, a member.
	 */
	readonly #deprecatedNodes = new Set<number>();

	/**
	 * Whether each scope symbol is deprecated, once asked: `0` for not
	 * asked yet, `1` for no, `2` for yes.
	 */
	readonly #deprecatedSymbols: Uint8Array;

	/** The name of the member being read, `null` when none is. */
	#markedName: string | null = null;

	/**
	 * What the read of `#markedName` found: `MARK_DEPRECATED` for a
	 * deprecated member, `MARK_PLAIN` for any other, both for some of each.
	 */
	#memberMarks = 0;

	/** The property read last typed. */
	#memberNode = 0;

	/** The type of the object that read is off, `TYPE_NONE` when unknown. */
	#memberObject = TYPE_NONE;

	/** Function type ID to the copy of it that `bind()` of it returns. */
	readonly #boundCopies = new Map<number, number>();

	/** Every such copy: a signature no declaration writes. */
	readonly #boundTypes = new Set<number>();

	/**
	 * The type that read has by its object's type alone, before any test
	 * of the read narrowed it: what the property is declared to hold.
	 */
	#memberDeclared = TYPE_NONE;

	/** The type of the expression the file exports as its default. */
	#defaultExport = TYPE_NONE;

	/** The names already listed as exports. */
	#exported = new Set<string>();

	/**
	 * `EXF_TYPE_ONLY` while the export being listed is written
	 * `export type`, on its statement or its name, and `0` otherwise.
	 */
	#typeOnly = 0;

	/**
	 * Each name the file exports from a symbol of its own, to where its
	 * export is listed and to that symbol.
	 */
	#exportedAt = new Map<string, [number, number]>();

	/**
	 * The names two declarations of the ambient module being listed
	 * declare apart, each to the scope symbols that declare it after
	 * the first; `null` while the file's own exports are listed.
	 */
	#conflicts: Map<string, number[]> | null = null;

	/**
	 * Whether a declaration of the ambient module being listed says
	 * what it exports, `export { }`, in place of exporting everything
	 * it declares: a name it lists is an alias of its own.
	 */
	#listedBlock = false;

	/** The scope symbols `import * as name` declares. */
	readonly #namespaceImports = new Set<number>();

	/**
	 * The types of the values the function being typed returns, one for
	 * each `return` with a value in its own body, or `null` for a function
	 * whose return type is not being worked out.
	 */
	#returns: number[] | null = null;

	/** Whether the function being typed has a `return` with no value. */
	#returnsBare = false;

	/** The value of the `return` last typed. */
	#returnValue = 0;

	/**
	 * The one `return` statement of the function being typed, when what
	 * it returns may make the function a type predicate; `0` otherwise.
	 */
	#predicateReturn = 0;

	/** What the value a function returns says of names where it is true. */
	#returnTrue: readonly number[] = NO_GUARDS;

	/** The same, where it is false. */
	#returnFalse: readonly number[] = NO_GUARDS;

	/**
	 * Type ID of a standard-library value passed by name, `Boolean`, to
	 * whether it is called through one signature that is no type
	 * predicate.
	 */
	readonly #plainCallable = new Map<number, boolean>();

	/**
	 * The function about to be typed that is a class's method, which the
	 * checker gives `void` rather than `never` when it returns nothing.
	 */
	#methodFunction = 0;

	/**
	 * Whether the code being typed may never run: it follows a statement
	 * that does not run to its end, or is the branch a test written as
	 * `true` or `false` rules out. The checker types such code without
	 * narrowing anything, so nothing is narrowed in it here.
	 */
	#dead = false;

	/**
	 * The expression statements that call a function declared to return
	 * `never`: nothing after one runs.
	 */
	readonly #neverCalls = new Set<number>();

	/**
	 * Scope symbol ID to the positions of the references that write it, in
	 * source order, and `CLOSURE_WRITES` for a symbol a closure writes: it
	 * is never narrowed, since the closure may run between a test and a
	 * read.
	 */
	readonly #writes = new Map<number, number[]>();

	/**
	 * The template a tag is applied to, about to be typed. Its text is
	 * handed to the tag in pieces, and the checker gives it no literal
	 * type.
	 */
	#taggedQuasi = 0;

	/**
	 * `AssignmentPattern` node to the type of its default, for the ones a
	 * destructuring pattern holds: the pattern is bound after its defaults
	 * are typed, and a name that may be missing takes its default's type
	 * beside its own.
	 */
	readonly #defaultTypes = new Map<number, number>();

	/**
	 * Whether the pattern being bound declares mutable bindings — `let`,
	 * `var`, a parameter — whose literal defaults are widened.
	 */
	#bindWidens = false;

	/**
	 * What `this` is where the expression pass stands: the instance inside
	 * a class's own methods and field initializers, the constructor inside
	 * its static ones, and nothing anywhere a function of its own rebinds
	 * it.
	 */
	#thisType = TYPE_NONE;

	/**
	 * Whether the optional chain being expressed may stop short: a link
	 * written `?.` has been passed whose object may be `null` or
	 * `undefined`. Every link after it produces `undefined` as readily as
	 * its own type, whether or not it is written `?.` itself.
	 */
	#chainShort = false;

	/** The last link of the optional chain being expressed, `0` for none. */
	#chainEnd = 0;

	/** The instance type of the class whose body is being expressed. */
	#classInstance = TYPE_NONE;

	/** The constructor type of the class whose body is being expressed. */
	#classConstructor = TYPE_NONE;

	/**
	 * The template literal types written so far, each keyed by its text
	 * parts' string IDs and its placeholders' type IDs, so that one pattern
	 * written twice is one type.
	 */
	readonly #templates = new Map<string, number>();

	/**
	 * What each type read through a reference to a generic declaration
	 * became, keyed by the reference and then by the type, so that one
	 * member read twice is one type.
	 */
	readonly #appliedMemo = new Map<number, Map<number, number>>();

	/**
	 * What the arguments of each reference to a generic alias made of the
	 * alias, keyed by the alias's scope symbol and the arguments' type IDs,
	 * so that one application written twice is one type. An application
	 * still being worked out reads as `TYPE_NONE`, which is what stops an
	 * alias that names itself.
	 */
	readonly #appliedAliases = new Map<string, number>();

	/**
	 * The signature of each class's constructor, keyed by the class's
	 * instance type: `TYPE_NONE` for a class that declares more than one.
	 */
	readonly #constructSignatures = new Map<number, number>();

	/**
	 * The signature `new` of a class goes through, by the class's
	 * instance type: written the first time a `new` needs it.
	 */
	readonly #newSignatures = new Map<number, number>();

	/** How many generic aliases are being applied, one inside another. */
	#applying = 0;

	/**
	 * The calls typed before their callee's return type was worked out,
	 * `LATE_CALL_WORDS` words each: the call's node; the callee's type
	 * ID, or `TYPE_NONE` when the name called had no type yet; `1` when
	 * the call's optional chain may stop short; and the scope symbol of
	 * the name called, for a callee with no type yet.
	 */
	readonly #lateCalls: number[] = [];

	/** Where each of those calls is in the list, by the call's node. */
	readonly #lateCallees = new Map<number, number>();

	/**
	 * The functions whose return type waits on such a call, being the one
	 * value they return, two words each: the function's type ID and the
	 * call's node.
	 */
	readonly #lateReturns: number[] = [];

	/** Every polymorphic `this` type written so far, one a declaration. */
	readonly #thisTypes: number[] = [];

	/**
	 * The `this` type of each class that has one, by the class's instance
	 * type: the one its members wrote, or the one made for the expression
	 * `this` in its body.
	 */
	readonly #selves = new Map<number, number>();

	/**
	 * What each type read through a value became once `this` in it was
	 * that value's type, keyed by the value's type and then by the type.
	 */
	readonly #receivedMemo = new Map<number, Map<number, number>>();

	/**
	 * The `this` type of the class or interface whose members are being
	 * converted, `TYPE_NONE` until one of them writes it.
	 */
	#thisRecord = TYPE_NONE;

	/** Whether the members of a class or an interface are being converted. */
	#thisOpen = false;

	/** The definition type code of an import binding. */
	readonly #importCode = codeOfDefinitionType(DEF_IMPORT_BINDING);

	/** The definition type code of an enum's name. */
	readonly #enumCode = codeOfDefinitionType(DEF_TS_ENUM_NAME);

	/** The definition type code of an interface, alias, or type parameter. */
	readonly #typeCode = codeOfDefinitionType(DEF_TYPE);

	/** The definition type code of a class's name. */
	readonly #classCode = codeOfDefinitionType(DEF_CLASS_NAME);

	/** The definition type code of a variable. */
	readonly #variableCode = codeOfDefinitionType(DEF_VARIABLE);

	/** The definition type code of a function's name. */
	readonly #functionCode = codeOfDefinitionType(DEF_FUNCTION_NAME);

	/** The definition type code of a parameter. */
	readonly #parameterCode = codeOfDefinitionType(DEF_PARAMETER);

	/** The definition type code of a namespace's name. */
	readonly #moduleCode = codeOfDefinitionType(DEF_TS_MODULE_NAME);

	/** The definition type code of an enum member. */
	readonly #enumMemberCode = codeOfDefinitionType(DEF_TS_ENUM_MEMBER);

	/** The `TSTypeAliasDeclaration` nodes already declared. */
	readonly #declaredAliases = new Set<number>();

	/**
	 * The symbols a tuple spread while they had no declared type: an
	 * alias that spreads itself, which the checker reads as `any`.
	 */
	readonly #spreadUndeclared = new Set<number>();

	/** The definition type codes of value declarations a namespace merges with. */
	readonly #valueMergeCodes = [
		codeOfDefinitionType(DEF_CLASS_NAME),
		codeOfDefinitionType(DEF_FUNCTION_NAME),
		codeOfDefinitionType(DEF_TS_ENUM_NAME),
		codeOfDefinitionType(DEF_VARIABLE),
	];

	/**
	 * Creates a walker over one program.
	 * @param reader The reader over the parse buffer.
	 * @param scope The reader over the scope buffer built from it.
	 * @param builder The builder that collects the result.
	 * @param library The standard library's types, `null` to read without.
	 * @param imports The type buffers of the files the program imports, by
	 *      module specifier, `null` for none.
	 * @param globals The type buffers of the files whose globals the
	 *      program can name. A module's declares none and is passed over.
	 * @param declaration Whether the program is a declaration file.
	 * @param sameFiles For a specifier of `imports`, the specifiers
	 *      that file writes for files the program names too, each to
	 *      the program's specifier for it; `null` for none.
	 */
	constructor(
		reader: AstReader,
		scope: ScopeBufferReader,
		builder: TypesBuilder,
		library: ForeignTypes | null,
		imports: ReadonlyMap<string, ForeignTypes | null> | null,
		globals: readonly ForeignTypes[] = [],
		declaration = false,
		sameFiles: ReadonlyMap<
			string,
			ReadonlyMap<string, string>
		> | null = null,
	) {
		this.#imports = imports;
		this.#declarationFile = declaration;
		this.#sameFiles = sameFiles;

		for (let i = 0; i < globals.length; i++) {
			if (globals[i].modules.size !== 0) {
				// A script declares a module; a module adds to one.
				(globals[i].isModule ? this.#augments : this.#ambients).push(
					globals[i],
				);
			}
		}

		/*
		 * A script's exports, then what each module's `declare global`
		 * lists: the order the checker merges them in, so the order a
		 * merged interface's members are in.
		 */
		for (let pass = 0; pass < 2; pass++) {
			for (let i = 0; i < globals.length; i++) {
				const declared = globals[i].globals;

				if (declared !== null && globals[i].isModule === (pass === 1)) {
					this.#globals.push({
						types: declared,
						origin: TYO_GLOBAL,
						specifier: 0,
						known: new Map(),
						hidden: new Map(),
						others: new Map(),
						copied: new Map(),
						rewritten: new Map(),
						part: false,
					});
				}
			}
		}
		this.#reader = reader;
		this.#ast = new BinaryAst(reader);
		this.#scope = scope;
		this.#builder = builder;
		this.#library =
			library === null
				? null
				: {
						types: library,
						origin: TYO_LIB,
						specifier: 0,
						known: new Map(),
						hidden: new Map(),
						others: new Map(),
						copied: new Map(),
						rewritten: new Map(),
						part: false,
					};
		this.#typeSymbolOf = new Int32Array(scope.symbolCount).fill(-1);
		this.#deprecatedSymbols = new Uint8Array(scope.symbolCount);
		this.#canonical = new Int32Array(scope.symbolCount);

		/*
		 * Every declared name, keyed by the identifier that declares it. The
		 * scope buffer already knows both halves; one pass over its symbols
		 * turns "which symbol does this identifier declare" into a map hit.
		 */
		for (let symbol = 0; symbol < scope.symbolCount; symbol++) {
			const idents = scope.listItems(
				scope.symbolField(symbol, V_IDENTIFIERS),
			);

			this.#canonical[symbol] = symbol;

			for (let i = 0; i < idents.length; i++) {
				const first = this.#symbolOfIdent.get(idents[i]);

				if (first === undefined) {
					this.#symbolOfIdent.set(idents[i], symbol);
				} else if (idents.length === 1 && this.#isClassName(symbol)) {
					this.#canonical[symbol] = first;
				}
			}
		}
	}

	/**
	 * Runs both passes over the whole program.
	 * @returns Nothing.
	 */
	build(): void {
		this.#shareBlocks([0], this.#declarationFile ? 1 : 0);
		this.#sharedBlocks.sort((a, b) => a.start - b.start);
		this.#findDeprecated();
		this.#declare(this.#reader.root);

		/*
		 * An overloaded function's record was written at its second
		 * signature, before the rest were known; the list goes in now.
		 */
		for (const [symbol, signatures] of this.#overloads) {
			const type = this.#builder.symbolType(symbol);

			this.#builder.patchType(
				type,
				TY_DATA0,
				this.#builder.poolList(signatures),
			);
			this.#rememberCandidates(type, signatures, null);
		}

		/*
		 * An interface declared more than once is one type with every
		 * declaration's members, so its member run is written again now
		 * that all of them are known.
		 */
		for (const merge of this.#interfaces.values()) {
			if (merge.merged) {
				this.#mergeOverloads(merge.entries, merge.bounds);

				const [first, count] = this.#writeMembers(merge.entries);

				this.#noteSignatures(merge.type);

				const builder = this.#builder;

				builder.patchType(merge.type, TY_MEMBER_FIRST, first);
				builder.patchType(merge.type, TY_MEMBER_COUNT, count);
				builder.patchType(
					merge.type,
					TY_SHAPE,
					builder.typeField(merge.type, TY_SHAPE) | merge.shape,
				);

				if (merge.extended) {
					builder.patchType(
						merge.type,
						TY_DATA0,
						builder.poolList(merge.bases),
					);
				}
			}
		}

		this.#interfaces.clear();
		this.#noteHoistable();
		this.#express(this.#reader.root);
		this.#settleLateCalls();
		this.#recordMadeKeys();
		this.#nameDeclaredParameters();
		this.#writeNamespaces();
		this.#noteDeprecated();
		this.#writeExports();
		this.#copyForeign();
	}

	/**
	 * Copies every class and interface of another file that a type of
	 * this file names, when that file's buffer was given. A reader of
	 * this buffer is not given the buffers this file read, so a name it
	 * cannot follow into them is followed into the copy: an import
	 * binding declares its copy, and any other name is the symbol the
	 * copy carries.
	 * @returns Nothing.
	 */
	#copyForeign(): void {
		if (this.#imports === null && this.#globals.length === 0) {
			return;
		}

		const builder = this.#builder;
		const count = builder.typeCount;
		const named = new Set<number>();

		for (let type = TYPE_INTRINSIC_COUNT; type < count; type++) {
			const symbol = builder.typeField(type, TY_SYMBOL);

			if (
				symbol !== 0 &&
				(builder.typeField(type, TY_SHAPE) & TYS_REFERENCE) !== 0
			) {
				named.add(symbol - 1);
			}
		}

		const symbols = Array.from(named).sort((a, b) => a - b);

		for (let i = 0; i < symbols.length; i++) {
			const symbol = symbols[i];
			const origin = builder.symbolField(symbol, SY_ORIGIN);
			const target = builder.symbolField(symbol, SY_TARGET);
			let source =
				origin === TYO_FILE ||
				origin === TYO_PACKAGE ||
				origin === TYO_GLOBAL
					? this.#sourceOf(symbol)
					: null;

			// A global several scripts declare, by the first of them.
			if (source === null && origin === TYO_GLOBAL && target === 0) {
				const merged = this.#mergedGlobal(symbol);

				if (merged.length !== 0) {
					source = merged[0];
				}
			}

			if (source === null) {
				continue;
			}

			const reader = source.types.reader;
			let declared: number;

			if (target === 0) {
				declared =
					this.#hiddenDeclared.get(symbol) ??
					this.#foreignDeclared(
						source,
						builder.stringAt(builder.symbolField(symbol, SY_NAME)),
					);
			} else {
				const entry = this.#importedEntries.get(target - 1);

				declared =
					entry === undefined
						? TYPE_NONE
						: reader.exportField(entry, EX_TYPE);
			}

			const shape =
				declared === TYPE_NONE
					? 0
					: reader.typeField(declared, TY_SHAPE);

			if (
				(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
				(shape & TYS_REFERENCE) !== 0
			) {
				continue;
			}

			const known = source.known;

			source.known = source.rewritten;
			this.#copying = true;

			const copy = this.#copyDeclared(
				source,
				declared,
				MEMBER_LOOKUP_DEPTH,
			);

			source.known = known;
			this.#copying = false;

			if (target !== 0) {
				builder.replaceDeclaredType(target - 1, copy);
			}
		}
	}

	/**
	 * Lists what the file makes visible to other files. A module exports
	 * the names its `export` declarations give; a script, which is a file
	 * with no `import` and no `export`, makes every name it declares at its
	 * top level a global, and those are listed instead.
	 * @returns Nothing.
	 */
	#writeExports(): void {
		const reader = this.#reader;
		const list = reader.field(reader.root, NODE_A);
		const size = reader.listSize(list);
		let isModule = false;

		for (let i = 0; i < size && !isModule; i++) {
			switch (reader.kind(reader.listItem(list, i))) {
				case N_ImportDeclaration:
				case N_ExportNamedDeclaration:
				case N_ExportDefaultDeclaration:
				case N_ExportAllDeclaration:
				case N_TSExportAssignment:
				case N_TSImportEqualsDeclaration:
					isModule = true;
					break;
				default:
					break;
			}
		}

		if (isModule) {
			this.#builder.markModule();
		}

		if (this.#declarationFile) {
			this.#builder.markDeclaration();
		}

		if (isModule && this.#exportsTypes(list, size, true)) {
			this.#builder.markTypeExports();

			// By something other than `export type * from`.
			if (this.#exportsTypes(list, size, false)) {
				this.#builder.markTypeNames();
			}
		}

		// Each `export * from` with a buffer, to list after the named exports.
		const stars: ForeignSource[] = [];

		// The specifier each of them names, as a string ID plus one.
		const starSpecifiers: number[] = [];

		/*
		 * A module's function declarations are bound before anything
		 * else in it, so the names they export come first, as the
		 * checker lists them. A script's globals are listed as written.
		 */
		for (let pass = isModule ? 0 : 1; pass < 2; pass++) {
			for (let i = 0; i < size; i++) {
				const statement = reader.listItem(list, i);

				if (!isModule) {
					this.#exportDeclared(statement);
				} else if (this.#isBoundFirst(statement) === (pass === 0)) {
					this.#exportStatement(statement, stars, starSpecifiers);
				}
			}
		}

		this.#exportStars(stars, starSpecifiers);

		if (isModule) {
			this.#writeGlobal();
		}

		// A script declares these modules; a module adds to them.
		this.#writeAmbient();
	}

	/**
	 * Whether a statement is a function declaration, exported or not:
	 * what a module or a block binds before its other statements.
	 * @param statement The statement's node index.
	 * @returns `true` for `function f() {}`, `declare function f(): void`,
	 *      and either after `export` or `export default`.
	 */
	#isBoundFirst(statement: number): boolean {
		const reader = this.#reader;
		let kind = reader.kind(statement);

		if (
			kind === N_ExportNamedDeclaration ||
			kind === N_ExportDefaultDeclaration
		) {
			const declaration = reader.field(statement, NODE_A);

			kind = declaration === 0 ? 0 : reader.kind(declaration);
		}

		return kind === N_FunctionDeclaration || kind === N_TSDeclareFunction;
	}

	/**
	 * The `declare global { }` blocks at the top level of a module.
	 * @returns The `TSModuleDeclaration` nodes, none for a script.
	 */
	#globalBlocks(): number[] {
		const reader = this.#reader;
		const list = reader.field(reader.root, NODE_A);
		const size = reader.listSize(list);
		const nodes: number[] = [];
		let isModule = false;

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);

			switch (reader.kind(statement)) {
				case N_ImportDeclaration:
				case N_ExportNamedDeclaration:
				case N_ExportDefaultDeclaration:
				case N_ExportAllDeclaration:
				case N_TSExportAssignment:
				case N_TSImportEqualsDeclaration:
					isModule = true;
					break;

				case N_TSModuleDeclaration:
					if (
						reader.kind(reader.field(statement, NODE_A)) !==
							N_Literal &&
						this.#ast.isGlobalModule(statement)
					) {
						nodes.push(statement);
					}

					break;

				default:
					break;
			}
		}

		return isModule ? nodes : [];
	}

	/**
	 * The scope symbol a name has as a global this file itself declares,
	 * in `declare global { }`. Such a name is declared in the block's own
	 * scope, so a use of it anywhere else in the file resolves to nothing,
	 * and is read as any other file given this one's buffer reads it. The
	 * standard library is asked first, and then the buffers given: a name
	 * either declares is theirs to describe.
	 * @param name The name.
	 * @returns The scope symbol ID, `-1` for a name the file's blocks do
	 *      not declare, or two of them do.
	 */
	#ownGlobal(name: string): number {
		const own = this.#ownGlobalNames();

		if (own === null) {
			return -1;
		}

		const symbol = own.get(name);

		return symbol === undefined ||
			symbol === -1 ||
			isWellKnownLibType(name) ||
			(this.#library !== null &&
				this.#library.types.exportOf(name) !== -1) ||
			this.#globalNamed(name) !== null
			? -1
			: symbol;
	}

	/**
	 * The function a name is as a global two or more of the file's own
	 * `declare global` blocks declare: one function, with the
	 * signatures of each block in the order they are written, as
	 * `#blockFunction()` joins what the blocks of an ambient module
	 * declare. It is asked on the terms `#ownGlobal()` is.
	 * @param name The name.
	 * @returns The type ID, `TYPE_NONE` for a name fewer than two blocks
	 *      declare, and where the blocks do not declare one function.
	 */
	#ownGlobalFunction(name: string): number {
		const own = this.#ownGlobalNames();

		if (
			own === null ||
			own.get(name) !== -1 ||
			isWellKnownLibType(name) ||
			(this.#library !== null &&
				this.#library.types.exportOf(name) !== -1) ||
			this.#globalNamed(name) !== null
		) {
			return TYPE_NONE;
		}

		let joined = this.#ownGlobalFunctions.get(name);

		if (joined === undefined) {
			const parts = this.#ownGlobalParts.get(name)!;

			joined =
				parts.indexOf(-1) === -1 && !this.#globalBlockLists()
					? this.#blockFunction(parts)
					: TYPE_NONE;
			this.#ownGlobalFunctions.set(name, joined);
		}

		return joined;
	}

	/**
	 * The function the file's own `declare global` blocks declare under
	 * a name the standard library or a script given declares too. The
	 * declarations merge, so the name is neither's alone.
	 * @param name The name.
	 * @returns The type ID; `TYPE_NONE` where the blocks declare a
	 *      function that is not read, or more than a function; and
	 *      `undefined` where they declare no function under the name.
	 */
	#ownFunctionBeside(name: string): number | undefined {
		const own = this.#ownGlobalNames();

		if (own === null || own.get(name) === undefined) {
			return undefined;
		}

		const scope = this.#scope;
		const parts = this.#ownGlobalParts.get(name)!;
		let some = false;
		let every = true;

		for (let i = 0; i < parts.length; i++) {
			if (parts[i] === -1) {
				every = false;
				continue;
			}

			const defs = scope.listItems(
				scope.symbolField(parts[i], V_DEFINITIONS),
			);
			let functions = 0;

			for (let j = 0; j < defs.length; j++) {
				if (
					scope.definitionField(defs[j], D_TYPE) ===
					this.#functionCode
				) {
					functions++;
				}
			}

			some ||= functions !== 0;
			every &&= functions !== 0 && functions === defs.length;
		}

		if (!some) {
			return undefined;
		}

		if (!every || this.#globalBlockLists()) {
			return TYPE_NONE;
		}

		if (parts.length !== 1) {
			return this.#blockFunction(parts);
		}

		return this.#isDeprecatedSymbol(parts[0])
			? TYPE_NONE
			: this.#builder.symbolType(parts[0]);
	}

	/**
	 * A global the standard library or the scripts given declare, beside
	 * what the file's own `declare global` blocks declare under its
	 * name. A function there and a function here are one function with
	 * the signatures of both, theirs first, since the library and every
	 * script are bound before any block.
	 * @param name The global's name.
	 * @param theirs The type ID of what the others declare.
	 * @returns The type ID: `theirs` where the blocks declare no
	 *      function under the name, and `TYPE_NONE` where the two are
	 *      not joined.
	 */
	#besideOwn(name: string, theirs: number): number {
		const ours = this.#ownFunctionBeside(name);

		if (ours === undefined) {
			return theirs;
		}

		return ours === TYPE_NONE || theirs === TYPE_NONE
			? TYPE_NONE
			: this.#joinedOverloads([theirs, ours]);
	}

	/**
	 * Whether one of the file's `declare global` blocks lists its
	 * exports, with `export { }`, `export * from`, `export =`, or
	 * `export default`: what such a block declares without `export` is
	 * not a global, as the checker reads it.
	 * @returns `true` when one does.
	 */
	#globalBlockLists(): boolean {
		const reader = this.#reader;
		const blocks = this.#globalBlocks();

		for (let i = 0; i < blocks.length; i++) {
			const body = reader.field(blocks[i], NODE_B);

			if (body === 0 || reader.kind(body) !== N_TSModuleBlock) {
				continue;
			}

			const list = reader.field(body, NODE_A);
			const size = reader.listSize(list);

			for (let j = 0; j < size; j++) {
				const statement = reader.listItem(list, j);

				switch (reader.kind(statement)) {
					case N_ExportAllDeclaration:
					case N_TSExportAssignment:
					case N_ExportDefaultDeclaration:
						return true;

					case N_ExportNamedDeclaration:
						if (reader.field(statement, NODE_A) === 0) {
							return true;
						}

						break;

					default:
						break;
				}
			}
		}

		return false;
	}

	/**
	 * Every name the file's `declare global` blocks declare, whoever
	 * else declares it.
	 * @returns Each name's scope symbol ID, `-1` for one two blocks
	 *      declare; `null` for a file with no such block.
	 */
	#ownGlobalNames(): Map<string, number> | null {
		let own = this.#ownGlobals;

		if (own === undefined) {
			const blocks = this.#globalBlocks();

			own = blocks.length === 0 ? null : new Map<string, number>();

			for (let i = 0; i < blocks.length; i++) {
				this.#eachNamespaceStatement(blocks[i], statement => {
					this.#eachDeclaredName(statement, id => {
						const symbol = this.#declaredSymbol(id);
						const text = this.#ast.name(id);
						const known = own!.get(text);

						// Each block has a scope, so two make two symbols.
						own!.set(
							text,
							known === undefined || known === symbol
								? symbol
								: -1,
						);

						const parts = this.#ownGlobalParts.get(text);

						if (parts === undefined) {
							this.#ownGlobalParts.set(text, [symbol]);
						} else if (parts.indexOf(symbol) === -1) {
							parts.push(symbol);
						}
					});
				});
			}

			this.#ownGlobals = own;
		}

		return own;
	}

	/**
	 * The type of a member the file's own `declare global` block adds to
	 * an interface the standard library or a script given declares. The
	 * declarations merge, so a member the block alone declares is the
	 * block's. One the others have too is a repeat or an overload. A
	 * method one script and the block both write is one method with the
	 * signatures of both, the script's first, since every script is
	 * bound before any block, and may be absent where either writes it
	 * as optional. A property both write is the script's for the same
	 * reason, optional or not as the script writes it: the checker
	 * reads the first declaration of a property and reports the others.
	 * A member the script's declaration only inherits is the block's
	 * alone, since what a type declares comes before what a base has.
	 * Nothing is read where a script declares the name as a class and
	 * an interface both, whose records each hold half of its members.
	 * @param reference The type ID of the reference the member is read
	 *      through.
	 * @param symbol Our symbol ID for the name it references.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID, for the reference's type arguments;
	 *      `TYPE_NONE` for a member that is added and not read, and
	 *      `undefined` for one the file does not add.
	 */
	#ownAddedMember(
		reference: number,
		symbol: number,
		name: string,
		depth: number,
	): number | undefined {
		const builder = this.#builder;
		const origin = builder.symbolField(symbol, SY_ORIGIN);
		const own = this.#ownGlobalNames();

		if (own === null || (origin !== TYO_LIB && origin !== TYO_GLOBAL)) {
			return undefined;
		}

		const global = builder.stringAt(builder.symbolField(symbol, SY_NAME));
		const part = own.get(global);

		if (part === undefined || part === -1) {
			return undefined;
		}

		const declared = builder.declaredType(part);
		const nameId = builder.stringId(name);

		if (
			declared === TYPE_NONE ||
			nameId === -1 ||
			(builder.typeField(declared, TY_SHAPE) &
				(TYS_INTERFACE | TYS_CLASS | TYS_REFERENCE)) !==
				TYS_INTERFACE
		) {
			return undefined;
		}

		const first = builder.typeField(declared, TY_MEMBER_FIRST);
		const count = builder.typeField(declared, TY_MEMBER_COUNT);
		let has = false;

		for (let i = 0; i < count && !has; i++) {
			has =
				builder.memberField(first + i, TM_NAME) === nameId &&
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
					0;
		}

		if (!has) {
			return undefined;
		}

		// The declaration the block adds to, or the first of them.
		const source =
			this.#sourceOf(symbol) ?? this.#globalNamed(global)?.types[0];
		const theirs =
			source === undefined
				? TYPE_NONE
				: this.#foreignDeclared(source, global);

		if (source === undefined || theirs === TYPE_NONE) {
			return TYPE_NONE;
		}

		// The one of a class and an interface there that writes the name.
		const holder = this.#memberHolder(source, theirs, name);

		if (holder === TYPE_NONE) {
			return TYPE_NONE;
		}

		const parameters = this.#parameterTypes(
			this.#typeParameters(
				this.#nodeAt(builder.typeField(declared, TY_NODE)),
			),
		);
		const names = this.#parameterNames(source, theirs);

		// The checker merges only declarations that write one list.
		if (names === null || names.length !== parameters.length) {
			return TYPE_NONE;
		}

		for (let i = 0; i < parameters.length; i++) {
			if (
				builder.stringAt(
					builder.symbolField(
						builder.typeField(parameters[i], TY_SYMBOL) - 1,
						SY_NAME,
					),
				) !== names[i]
			) {
				return TYPE_NONE;
			}
		}

		const others = this.#foreignReferenceMember(
			reference,
			symbol,
			name,
			depth,
		);
		const mine = this.#applied(
			reference,
			part,
			this.#memberType(declared, name, depth - 1),
		);

		if (others === TYPE_NONE) {
			/*
			 * No answer is no member only where no script writes one:
			 * a property two scripts write is the first's, and is not
			 * read from them.
			 */
			const globals = this.#globals;

			for (let i = 0; i < globals.length; i++) {
				const written = this.#foreignDeclared(globals[i], global);

				if (written === TYPE_NONE) {
					continue;
				}

				const writer = this.#memberHolder(globals[i], written, name);

				if (
					writer === TYPE_NONE ||
					globals[i].types.memberOf(writer, name) !== -1
				) {
					return TYPE_NONE;
				}
			}

			return mine;
		}

		/*
		 * One the others have as well is not this declaration's alone.
		 * A method of the one script that declares the name, written
		 * there and not inherited, is overloaded by a method here, and
		 * a property written there is the one a property here repeats.
		 */
		const member = source.types.memberOf(holder, name);
		const methods = TMF_METHOD | TMF_OPTIONAL | TMF_GETTER | TMF_SETTER;

		if (
			origin !== TYO_GLOBAL ||
			this.#globalNamed(global)?.types.length !== 1
		) {
			return TYPE_NONE;
		}

		// One the script only inherits: what is written here comes first.
		if (member === -1) {
			return mine;
		}

		const flags =
			source.types.reader.memberField(member, TM_FLAGS) & methods;
		const kinds = this.#declaredKinds(declared, name);

		let written = kinds & (TMF_METHOD | DECLARED_PROPERTY);

		const accessors = TMF_GETTER | TMF_SETTER;

		/*
		 * A property there is the one read, whatever is written here:
		 * the checker reads the first declaration and reports the rest.
		 * So is an accessor, but for one that only sets.
		 */
		if ((flags & TMF_METHOD) === 0) {
			return (flags & accessors) === TMF_SETTER ? TYPE_NONE : others;
		}

		/*
		 * An accessor here adds nothing to the method there, where it is
		 * all the block writes under the name.
		 */
		if ((kinds & accessors) !== 0) {
			return (kinds & TMF_METHOD) === 0 ? others : TYPE_NONE;
		}

		/*
		 * A method and a property here are one member of the block's
		 * before they are the script's: what `#keptKinds()` keeps of
		 * them. Led by a property they add no signature.
		 */
		const kept =
			written === TMF_METHOD || written === DECLARED_PROPERTY
				? -1
				: this.#keptKinds(declared, name);
		const here =
			(kept === -1 ? this.#declaredFlags(declared, name) : kept) &
			TMF_OPTIONAL;

		if (kept !== -1 && (kept & TMF_METHOD) === 0) {
			written = DECLARED_PROPERTY;
		}

		/*
		 * A property here adds no signature to the method there, but
		 * written as optional it makes the method one that may be
		 * absent: the name is optional where any declaration says so.
		 */
		if (written === DECLARED_PROPERTY) {
			return (flags & TMF_OPTIONAL) !== 0 || here === 0
				? others
				: this.#union([others, TYPE_UNDEFINED], 0);
		}
		const joined = this.#joinedOverloads([
			(flags & TMF_OPTIONAL) === 0
				? others
				: this.#withoutUndefined(others),
			here === 0 ? mine : this.#withoutUndefined(mine),
		]);

		// Written as optional by either, the method may be absent.
		return joined === TYPE_NONE || ((flags | here) & TMF_OPTIONAL) === 0
			? joined
			: this.#union([joined, TYPE_UNDEFINED], 0);
	}

	/**
	 * Visits each name a statement declares at its own level: a
	 * variable's, where it is a plain identifier, a function's, a
	 * class's, a type's, a namespace's.
	 * @param statement The statement's node index.
	 * @param visit What to do with each declaring identifier node.
	 * @returns Nothing.
	 */
	#eachDeclaredName(statement: number, visit: (id: number) => void): void {
		const reader = this.#reader;

		switch (reader.kind(statement)) {
			case N_VariableDeclaration: {
				const list = reader.field(statement, NODE_A);
				const size = reader.listSize(list);

				for (let j = 0; j < size; j++) {
					const id = reader.field(reader.listItem(list, j), NODE_A);

					if (reader.kind(id) === N_Identifier) {
						visit(id);
					}
				}

				break;
			}

			case N_FunctionDeclaration:
			case N_TSDeclareFunction:
			case N_ClassDeclaration:
			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
			case N_TSEnumDeclaration:
			case N_TSModuleDeclaration: {
				const id = reader.field(statement, NODE_A);

				if (id !== 0 && reader.kind(id) === N_Identifier) {
					visit(id);
				}

				break;
			}

			default:
				break;
		}
	}

	/**
	 * Lists the globals a module declares, `declare global { }`, after
	 * the module's own exports: one record that says globals follow, then
	 * what every such block declares, as a script's globals are listed.
	 * @returns Nothing.
	 */
	#writeGlobal(): void {
		const builder = this.#builder;
		const nodes = this.#globalBlocks();

		if (nodes.length !== 0) {
			builder.markAmbient(builder.intern("global"), EXF_GLOBAL);
			this.#exportSection(nodes);
		}
	}

	/**
	 * Lists what one statement of a module exports, where it is an
	 * `export` of some kind.
	 * @param statement The statement's node index.
	 * @param stars Each `export * from` with a buffer so far, added to.
	 * @param starSpecifiers The specifier each of them names, as a string
	 *      ID plus one, added to.
	 * @returns Nothing.
	 */
	#exportStatement(
		statement: number,
		stars: ForeignSource[],
		starSpecifiers: number[],
	): void {
		const reader = this.#reader;
		const declaration = reader.field(statement, NODE_A);

		if (reader.kind(statement) === N_TSExportAssignment) {
			// `export = name` is the module, whole: all the name is.
			if (reader.kind(declaration) === N_Identifier) {
				let symbol = this.#resolvedSymbol(declaration, RF_VALUE);

				if (symbol === -1) {
					symbol = this.#resolvedSymbol(declaration, RF_TYPE);
				}

				if (symbol !== -1) {
					this.#export(EXPORT_ASSIGN, symbol, PART_WHOLE);

					return;
				}
			}

			// Something is assigned, and what it is is not known.
			this.#exportForeign(EXPORT_ASSIGN, 0, 0, 0);

			return;
		}

		if (reader.kind(statement) === N_ExportAllDeclaration) {
			const from = reader.field(statement, NODE_B);
			const source = this.#sourceNamed(from);
			const specifier =
				this.#builder.intern(this.#ast.literalString(from)) + 1;

			if (declaration === 0) {
				if (source === null) {
					// Names only the other file's buffer could list.
					this.#exportStar(specifier);
				} else {
					stars.push(source);
					starSpecifiers.push(specifier);
				}

				return;
			}

			// `export * as ns` exports one name: the other file, whole.
			const name =
				reader.kind(declaration) === N_Identifier
					? this.#ast.name(declaration)
					: this.#ast.literalString(declaration);

			if (source === null) {
				this.#exportForeign(
					name,
					specifier,
					this.#builder.intern(EXPORT_STAR) + 1,
					EXF_VALUE | EXF_NAMESPACE,
				);
			} else {
				this.#exportNamespace(name, source, specifier);
			}

			return;
		}

		if (reader.kind(statement) === N_ExportDefaultDeclaration) {
			const kind = reader.kind(declaration);
			let symbol = -1;

			let part = PART_WHOLE;

			if (kind === N_Identifier) {
				symbol = this.#resolvedSymbol(declaration, RF_VALUE);

				// A name that is no value may be a type's.
				if (symbol === -1) {
					symbol = this.#resolvedSymbol(declaration, RF_TYPE);
				}
			} else if (
				(kind === N_FunctionDeclaration ||
					kind === N_TSDeclareFunction ||
					kind === N_ClassDeclaration) &&
				reader.field(declaration, NODE_A) !== 0
			) {
				symbol = this.#declaredSymbol(
					reader.field(declaration, NODE_A),
				);
				part =
					kind === N_ClassDeclaration
						? EXF_VALUE | EXF_TYPE
						: EXF_VALUE;
			}

			if (symbol !== -1) {
				this.#export("default", symbol, part);
			} else if (!this.#exported.has("default")) {
				this.#exported.add("default");

				let meaning = EXF_VALUE;

				if (kind === N_ClassDeclaration) {
					meaning = EXF_VALUE | EXF_TYPE;
				} else if (kind === N_TSInterfaceDeclaration) {
					meaning = EXF_TYPE;
				} else if (kind === N_Identifier) {
					// A name no scope declares is a global, or nothing.
					meaning = this.#libMeaning(this.#ast.name(declaration));
				}

				this.#builder.addExport(
					this.#builder.intern("default"),
					// What a file exports by default is not a module's it declares.
					this.#conflicts === null ? this.#defaultExport : TYPE_NONE,
					TYPE_NONE,
					0,
					meaning,
					0,
					0,
				);
			}
		} else if (reader.kind(statement) !== N_ExportNamedDeclaration) {
			return;
		} else if (
			declaration !== 0 &&
			reader.kind(declaration) === N_TSImportEqualsDeclaration
		) {
			// `export import A = B`: a name, and what it is is not known.
			const id = reader.field(declaration, NODE_A);

			if (id !== 0 && reader.kind(id) === N_Identifier) {
				this.#exportForeign(this.#ast.name(id), 0, 0, 0);
			}
		} else if (declaration !== 0) {
			this.#exportDeclared(declaration);
		} else if (reader.field(statement, NODE_C) === 0) {
			// With a source, the names are another file's to describe.
			const specifiers = reader.field(statement, NODE_B);
			const count = reader.listSize(specifiers);

			for (let j = 0; j < count; j++) {
				const specifier = reader.listItem(specifiers, j);
				const local = reader.field(specifier, NODE_A);
				const exported = reader.field(specifier, NODE_B);

				if (reader.kind(local) !== N_Identifier) {
					continue;
				}

				const symbol = this.#resolvedSymbol(local, RF_VALUE);

				if (symbol !== -1) {
					const name =
						reader.kind(exported) === N_Identifier
							? this.#ast.name(exported)
							: this.#ast.literalString(exported);

					this.#markTypeOnly(statement, specifier, name, symbol);
					this.#export(
						name,
						this.#aliasedNamespace(symbol),
						PART_WHOLE,
					);
					this.#typeOnly = 0;
				}
			}
		} else {
			const from = reader.field(statement, NODE_C);
			const source = this.#sourceNamed(from);
			const module =
				this.#builder.intern(this.#ast.literalString(from)) + 1;
			const specifiers = reader.field(statement, NODE_B);
			const count = reader.listSize(specifiers);

			for (let j = 0; j < count; j++) {
				const specifier = reader.listItem(specifiers, j);
				const local = reader.field(specifier, NODE_A);
				const exported = reader.field(specifier, NODE_B);
				const there =
					reader.kind(local) === N_Identifier
						? this.#ast.name(local)
						: this.#ast.literalString(local);
				const here =
					reader.kind(exported) === N_Identifier
						? this.#ast.name(exported)
						: this.#ast.literalString(exported);
				const entry =
					source === null ? -1 : source.types.exportOf(there);
				const name = this.#builder.intern(there) + 1;

				this.#markTypeOnly(statement, specifier, here, -1);

				if (source !== null && entry !== -1) {
					this.#reexport(here, source, entry, module, name);
				} else {
					// The other file's to describe, and not described.
					this.#exportForeign(here, module, name, 0);
				}

				this.#typeOnly = 0;
			}
		}
	}

	/**
	 * Notes, for the export about to be listed, whether it is written
	 * `export type`: on the statement, or on the one name. A binding
	 * the file imported with `import type` is exported so however the
	 * export is written. A name already listed gets no record to say so
	 * on, and the file as a whole says it instead.
	 * @param statement The `ExportNamedDeclaration` node.
	 * @param specifier The `ExportSpecifier` node.
	 * @param name The name it is exported under.
	 * @param symbol The scope symbol ID of the binding exported, or
	 *      `-1` for a name of another file's.
	 * @returns Nothing.
	 */
	#markTypeOnly(
		statement: number,
		specifier: number,
		name: string,
		symbol: number,
	): void {
		const reader = this.#reader;

		if (
			((reader.flags(statement) | reader.flags(specifier)) &
				NF_TYPE_ONLY) ===
				0 &&
			(symbol === -1 || !this.#isTypeImport(symbol))
		) {
			return;
		}

		if (this.#exported.has(name)) {
			this.#builder.markTypeNames();
		} else {
			this.#typeOnly = EXF_TYPE_ONLY;
		}
	}

	/**
	 * Whether a binding is one the file imported as a type alone:
	 * `import type { T }`, `import type D`, `import type * as N`, or
	 * `import { type T }`.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for such an import.
	 */
	#isTypeImport(symbol: number): boolean {
		const scope = this.#scope;
		const reader = this.#reader;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		if (
			defs.length === 0 ||
			scope.definitionField(defs[0], D_TYPE) !== this.#importCode
		) {
			return false;
		}

		const parent = scope.definitionField(defs[0], D_PARENT);

		return (
			((reader.flags(
				this.#nodeAt(scope.definitionField(defs[0], D_NODE)),
			) |
				(parent === 0 ? 0 : reader.flags(this.#nodeAt(parent)))) &
				NF_TYPE_ONLY) !==
			0
		);
	}

	/**
	 * Lists what each ambient module a script declares exports,
	 * `declare module "name"`, after the script's own exports: a record
	 * that names the module, then its exports as a module's are listed.
	 * A module declared more than once is listed once, from every
	 * declaration.
	 * @returns Nothing.
	 */
	#writeAmbient(): void {
		const reader = this.#reader;
		const builder = this.#builder;
		const list = reader.field(reader.root, NODE_A);
		const size = reader.listSize(list);

		// Each module's declarations by its name, in the order first written.
		const declared = new Map<string, number[]>();

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);

			if (
				reader.kind(statement) !== N_TSModuleDeclaration ||
				reader.kind(reader.field(statement, NODE_A)) !== N_Literal ||
				(reader.flags(statement) & NF_DECLARE) === 0
			) {
				continue;
			}

			const name = this.#ast.literalString(
				reader.field(statement, NODE_A),
			);
			const nodes = declared.get(name);

			if (nodes === undefined) {
				declared.set(name, [statement]);
			} else {
				nodes.push(statement);
			}
		}

		for (const [name, nodes] of declared) {
			builder.markAmbient(builder.intern(name), EXF_MODULE);
			this.#exportSection(nodes);
		}
	}

	/**
	 * Lists what the bodies of one ambient module's declarations export,
	 * with a list of names of their own. Each declaration has its own
	 * scope, so a name two of them declare is two symbols whose
	 * declarations merge: it is listed once, as one function with the
	 * signatures of each where every one declares a function and no
	 * declaration lists its exports, and otherwise says nothing, "not
	 * known".
	 * @param nodes The `TSModuleDeclaration` nodes.
	 * @returns Nothing.
	 */
	#exportSection(nodes: number[]): void {
		const builder = this.#builder;
		const exported = this.#exported;
		const exportedAt = this.#exportedAt;
		const conflicts = new Map<string, number[]>();

		this.#exported = new Set();
		this.#exportedAt = new Map();
		this.#conflicts = conflicts;
		this.#listedBlock = false;

		for (let i = 0; i < nodes.length; i++) {
			this.#exportBody(nodes[i]);
		}

		for (const [name, others] of conflicts) {
			const listed = this.#exportedAt.get(name);

			if (listed === undefined) {
				continue;
			}

			const joined =
				!this.#listedBlock &&
				builder.exportField(listed[0], EX_FLAGS) === EXF_VALUE &&
				builder.exportField(listed[0], EX_TYPE) === TYPE_NONE
					? this.#blockFunction([listed[1]].concat(others))
					: TYPE_NONE;

			if (joined !== TYPE_NONE) {
				builder.patchExport(listed[0], EX_VALUE, joined);
			} else {
				builder.patchExport(listed[0], EX_VALUE, TYPE_NONE);
				builder.patchExport(listed[0], EX_TYPE, TYPE_NONE);
				builder.patchExport(listed[0], EX_PARAMETERS, 0);
				builder.patchExport(listed[0], EX_FLAGS, 0);
			}
		}

		this.#exported = exported;
		this.#exportedAt = exportedAt;
		this.#conflicts = null;
	}

	/**
	 * The function that the declarations of one ambient module declare
	 * under a name between them, each in a scope of its own: one
	 * function, with the signatures of each in the order they are
	 * written.
	 * @param symbols The scope symbols that declare the name.
	 * @returns The type ID, `TYPE_NONE` where one declares anything but
	 *      a function, where one is deprecated, which the others may
	 *      not be, and where a signature is not read.
	 */
	#blockFunction(symbols: number[]): number {
		const scope = this.#scope;
		const declared: number[] = [];

		for (let i = 0; i < symbols.length; i++) {
			const defs = scope.listItems(
				scope.symbolField(symbols[i], V_DEFINITIONS),
			);

			if (defs.length === 0 || this.#isDeprecatedSymbol(symbols[i])) {
				return TYPE_NONE;
			}

			for (let j = 0; j < defs.length; j++) {
				if (
					scope.definitionField(defs[j], D_TYPE) !==
					this.#functionCode
				) {
					return TYPE_NONE;
				}
			}

			declared.push(this.#builder.symbolType(symbols[i]));
		}

		return this.#joinedOverloads(declared);
	}

	/**
	 * Lists what the body of an ambient module's declaration exports. It
	 * exports as a module does, and one thing more: where it has no
	 * `export { }`, `export * from`, `export =`, or `export default` of
	 * an expression, every declaration in it is exported, with `export`
	 * or without.
	 * @param node The `TSModuleDeclaration` node's index.
	 * @returns Nothing.
	 */
	#exportBody(node: number): void {
		const reader = this.#reader;
		const body = reader.field(node, NODE_B);

		// `declare module "name";` says only that the module exists.
		if (body === 0 || reader.kind(body) !== N_TSModuleBlock) {
			return;
		}

		const list = reader.field(body, NODE_A);
		const size = reader.listSize(list);
		let every = true;

		for (let i = 0; i < size && every; i++) {
			const statement = reader.listItem(list, i);
			const declaration = reader.field(statement, NODE_A);

			switch (reader.kind(statement)) {
				case N_ExportAllDeclaration:
				case N_TSExportAssignment:
					every = false;
					break;

				case N_ExportNamedDeclaration:
					every = declaration !== 0;
					break;

				case N_ExportDefaultDeclaration: {
					const kind = reader.kind(declaration);

					every =
						kind === N_FunctionDeclaration ||
						kind === N_TSDeclareFunction ||
						kind === N_ClassDeclaration ||
						kind === N_TSInterfaceDeclaration;
					break;
				}

				default:
					break;
			}
		}

		if (!every) {
			this.#listedBlock = true;
		}

		const stars: ForeignSource[] = [];
		const starSpecifiers: number[] = [];

		// The function declarations first, as in a file that is a module.
		for (let pass = 0; pass < 2; pass++) {
			for (let i = 0; i < size; i++) {
				const statement = reader.listItem(list, i);

				if (this.#isBoundFirst(statement) !== (pass === 0)) {
					continue;
				}

				switch (reader.kind(statement)) {
					case N_ExportAllDeclaration:
					case N_ExportNamedDeclaration:
					case N_ExportDefaultDeclaration:
					case N_TSExportAssignment:
						this.#exportStatement(statement, stars, starSpecifiers);
						break;

					default:
						if (every) {
							this.#exportDeclared(statement);
						}

						break;
				}
			}
		}

		this.#exportStars(stars, starSpecifiers);
	}

	/**
	 * Whether the module may export a name as a type alone that its
	 * record does not say so of: it writes `export type *`; it exports
	 * a name it imported by `import =` or from a file that may do the
	 * same; it exports as its default a name it imported with
	 * `import type`; or it exports again from such a file.
	 * A name written `export type` in a list, on the statement or on
	 * the one name, has `EXF_TYPE_ONLY` on its record instead, and so
	 * has one in a list that was imported with `import type`. The
	 * names are matched as written, which is exact at the top level of
	 * a module: nothing there shadows an import.
	 * @param list The program's statement list.
	 * @param size How many statements it has.
	 * @param stars Whether `export type * from` counts, and exporting
	 *      again all of a file that only does that. Its names are
	 *      members of a namespace import all the same, so the file
	 *      says apart whether anything else makes a name a type alone.
	 * @returns `true` when it may.
	 */
	#exportsTypes(list: number, size: number, stars: boolean): boolean {
		const reader = this.#reader;
		const typed = new Set<string>();

		// Imported as a type alone: a list says so on the name's record.
		const only = new Set<string>();

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);

			if (reader.kind(statement) === N_TSImportEqualsDeclaration) {
				const id = reader.field(statement, NODE_A);

				if (
					id !== 0 &&
					reader.kind(id) === N_Identifier &&
					!this.#importsWholeModule(statement)
				) {
					typed.add(this.#ast.name(id));
				}

				continue;
			}

			if (reader.kind(statement) !== N_ImportDeclaration) {
				continue;
			}

			const every = this.#sourceExportsTypes(
				reader.field(statement, NODE_B),
				true,
			);
			const all = (reader.flags(statement) & NF_TYPE_ONLY) !== 0;
			const specifiers = reader.field(statement, NODE_A);
			const count = reader.listSize(specifiers);

			for (let j = 0; j < count; j++) {
				const specifier = reader.listItem(specifiers, j);

				if (
					every ||
					all ||
					(reader.flags(specifier) & NF_TYPE_ONLY) !== 0
				) {
					(every ? typed : only).add(
						this.#ast.name(
							reader.field(
								specifier,
								reader.kind(specifier) === N_ImportSpecifier
									? NODE_B
									: NODE_A,
							),
						),
					);
				}
			}
		}

		/*
		 * A name two `export * from` both export is exported by
		 * neither, but where one of them is `export type *` it is,
		 * and the records here do not say which names those were.
		 */
		let starCount = 0;
		let asTypes = 0;

		for (let i = 0; !stars && i < size; i++) {
			const statement = reader.listItem(list, i);

			if (
				reader.kind(statement) === N_ExportAllDeclaration &&
				reader.field(statement, NODE_A) === 0
			) {
				starCount++;

				if ((reader.flags(statement) & NF_TYPE_ONLY) !== 0) {
					asTypes++;
				}
			}
		}

		if (asTypes !== 0 && starCount > 1) {
			return true;
		}

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);
			const declaration = reader.field(statement, NODE_A);

			switch (reader.kind(statement)) {
				case N_ExportAllDeclaration:
					if (
						((reader.flags(statement) & NF_TYPE_ONLY) !== 0 &&
							(stars || declaration !== 0)) ||
						(declaration === 0 &&
							this.#sourceExportsTypes(
								reader.field(statement, NODE_B),
								stars,
							))
					) {
						return true;
					}

					break;

				case N_ExportDefaultDeclaration:
					if (
						reader.kind(declaration) === N_Identifier &&
						(typed.has(this.#ast.name(declaration)) ||
							only.has(this.#ast.name(declaration)))
					) {
						return true;
					}

					break;

				case N_ExportNamedDeclaration: {
					if (declaration !== 0) {
						break;
					}

					const from = reader.field(statement, NODE_C);

					if (from !== 0 && this.#sourceExportsTypes(from, true)) {
						return true;
					}

					const specifiers = reader.field(statement, NODE_B);
					const count = reader.listSize(specifiers);

					for (let j = 0; j < count; j++) {
						const specifier = reader.listItem(specifiers, j);
						const local = reader.field(specifier, NODE_A);

						if (
							from === 0 &&
							reader.kind(local) === N_Identifier &&
							typed.has(this.#ast.name(local))
						) {
							const symbol = this.#resolvedSymbol(
								local,
								RF_VALUE,
							);

							// A namespace of this file by another name says so.
							if (
								symbol === -1 ||
								this.#aliasedNamespace(symbol) === symbol
							) {
								return true;
							}
						}
					}

					break;
				}

				default:
					break;
			}
		}

		return false;
	}

	/**
	 * Whether an `import x = require("m")` binds a module as a whole,
	 * which is a value whatever the module holds: the buffer given for
	 * it is a module's and assigns nothing with `export =`, and the
	 * import is not written `import type`.
	 * @param statement The `TSImportEqualsDeclaration` node.
	 * @returns `true` where it is known to.
	 */
	#importsWholeModule(statement: number): boolean {
		const reader = this.#reader;
		const reference = reader.field(statement, NODE_B);

		if (
			reader.kind(reference) !== N_TSExternalModuleReference ||
			(reader.flags(statement) & NF_TYPE_ONLY) !== 0
		) {
			return false;
		}

		const module = this.#partsOf(
			this.#ast.literalString(reader.field(reference, NODE_A)),
		);

		if (module.whole === undefined || !module.whole.isModule) {
			return false;
		}

		for (let i = 0; i < module.parts.length; i++) {
			if (module.parts[i].exportOf(EXPORT_ASSIGN) !== -1) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether the buffer given for a module says it may export a name
	 * as a type alone.
	 * @param node The specifier's `Literal` node.
	 * @param stars Whether by `export type * from` counts.
	 * @returns `true` when a buffer was given and says so.
	 */
	#sourceExportsTypes(node: number, stars: boolean): boolean {
		const types = this.#moduleTypes(this.#ast.literalString(node));

		return (stars ? types?.exportsTypes : types?.exportsTypeNames) === true;
	}

	/**
	 * Lists a name another file exports and no buffer here describes:
	 * the name, where it comes from, and what is certain of it all the
	 * same.
	 * @param name The name it is exported under here.
	 * @param source The string ID, plus one, of the module's specifier.
	 * @param sourceName The string ID, plus one, of its name there.
	 * @param flags The `EXF_*` bits that hold whatever the module is.
	 * @returns Nothing.
	 */
	#exportForeign(
		name: string,
		source: number,
		sourceName: number,
		flags: number,
	): void {
		if (this.#exported.has(name)) {
			return;
		}

		this.#exported.add(name);
		this.#builder.addExport(
			this.#builder.intern(name),
			TYPE_NONE,
			TYPE_NONE,
			0,
			flags | this.#typeOnly,
			source,
			sourceName,
		);
	}

	/**
	 * Lists an `export * from` whose names this buffer does not hold:
	 * a record no export is named as, with the module as its source.
	 * @param source The string ID, plus one, of the module's specifier.
	 * @returns Nothing.
	 */
	#exportStar(source: number): void {
		this.#builder.addExport(
			this.#builder.intern(EXPORT_STAR),
			TYPE_NONE,
			TYPE_NONE,
			0,
			0,
			source,
			0,
		);
	}

	/**
	 * What a name no scope of the file declares means, where the
	 * standard library declares it: `Promise` is a value and a type,
	 * `PromiseLike` a type.
	 * @param name The name.
	 * @returns The `EXF_*` bits the library's buffer lists for it, or
	 *      those of the one script given that declares it; `0` for a name
	 *      neither declares.
	 */
	#libMeaning(name: string): number {
		const source = this.#ambientSource(name);

		if (source === null) {
			// What the scripts that declare it between them make it.
			const named = this.#globalNamed(name);

			return named === null
				? 0
				: (named.value === null && named.functions.length === 0
						? 0
						: EXF_VALUE) |
						(named.types.length === 0 ? 0 : EXF_TYPE);
		}

		return (
			source.types.reader.exportField(
				source.types.exportOf(name),
				EX_FLAGS,
			) &
			(EXF_VALUE | EXF_TYPE | EXF_NAMESPACE)
		);
	}

	/**
	 * The buffer that declares a global: the standard library's for a
	 * name it declares, and failing that the buffer of the one script
	 * given that does.
	 * @param name The global's name.
	 * @returns The source, `null` for a name neither declares.
	 */
	#ambientSource(name: string): ForeignSource | null {
		const library = this.#library;

		return library !== null && library.types.exportOf(name) !== -1
			? library
			: this.#globalSource(name);
	}

	/**
	 * The buffer of the one script given that declares a global.
	 * @param name The global's name.
	 * @returns The source, `null` for a name none declares or more than
	 *      one does.
	 */
	#globalSource(name: string): ForeignSource | null {
		return this.#globalNamed(name)?.only ?? null;
	}

	/**
	 * What the scripts given make of a global. One script's declarations
	 * are what its buffer says. Those of several merge, and this reads
	 * the two merges that leave every part whole: a value one script
	 * declares for a type another does, and classes and interfaces with
	 * the same type parameters each, whose members add up. A namespace, a
	 * function declared twice, and an enum merge into something no one
	 * buffer describes, and are not read.
	 * @param name The global's name.
	 * @returns What it is, `null` for a name no script declares.
	 */
	#globalNamed(name: string): GlobalName | null {
		const globals = this.#globals;

		if (globals.length === 0) {
			return null;
		}

		let named = this.#globalNames.get(name);

		if (named !== undefined) {
			return named;
		}

		const parts: ForeignSource[] = [];

		for (let i = 0; i < globals.length; i++) {
			if (globals[i].types.exportOf(name) !== -1) {
				parts.push(globals[i]);
			}
		}

		if (parts.length === 0) {
			named = null;
		} else if (parts.length === 1) {
			named = {
				only: parts[0],
				value: parts[0],
				types: parts,
				functions: NO_SOURCES,
			};
		} else {
			const types: ForeignSource[] = [];
			let value: ForeignSource | null = null;
			let values = 0;
			let whole = true;
			let functions = true;

			for (let i = 0; i < parts.length; i++) {
				const reader = parts[i].types.reader;
				const entry = parts[i].types.exportOf(name);
				const flags = reader.exportField(entry, EX_FLAGS);
				const made = reader.exportField(entry, EX_VALUE);

				// A function and nothing else: an overload of the others.
				functions &&=
					(flags & (EXF_VALUE | EXF_TYPE | EXF_NAMESPACE)) ===
						EXF_VALUE &&
					made !== TYPE_NONE &&
					(reader.typeField(made, TY_SHAPE) & ~TYS_OVERLOADED) ===
						TYS_FUNCTION;

				// A part that says nothing of the name leaves it unknown.
				whole &&=
					(flags & EXF_NAMESPACE) === 0 &&
					(flags & (EXF_VALUE | EXF_TYPE)) !== 0;

				if ((flags & EXF_VALUE) !== 0) {
					value = parts[i];
					values++;
				}

				if ((flags & EXF_TYPE) !== 0) {
					types.push(parts[i]);
				}
			}

			let shared: string[] | null = null;

			// Several declarations of a type merge as records do.
			for (let i = 0; i < types.length && types.length > 1; i++) {
				const reader = types[i].types.reader;
				const declared = this.#foreignDeclared(types[i], name);
				const run =
					declared === TYPE_NONE
						? []
						: reader.listItems(reader.typeParameters(declared));
				const names: string[] = [];
				let same = declared !== TYPE_NONE;

				/*
				 * Each writes the type parameters the others write, by
				 * name: the checker merges no others.
				 */
				for (let j = 1; j < run.length; j++) {
					const text = reader.string(
						reader.symbolField(
							reader.typeField(run[j], TY_SYMBOL) - 1,
							SY_NAME,
						),
					);

					if (j <= run[0]) {
						names.push(text);
					} else {
						same &&= names[(j - 1) % run[0]] === text;
					}
				}

				if (shared !== null) {
					same &&= shared.length === names.length;

					for (let j = 0; same && j < names.length; j++) {
						same = shared[j] === names[j];
					}
				}

				whole &&= same;
				shared = names;

				// The class is the declaration the others add to.
				if (
					i !== 0 &&
					declared !== TYPE_NONE &&
					(reader.typeField(declared, TY_SHAPE) & TYS_CLASS) !== 0
				) {
					types.unshift(types.splice(i, 1)[0]);
				}
			}

			named = {
				only: null,
				value: whole && values === 1 ? value : null,
				types: whole ? types : [],
				functions: functions ? parts : NO_SOURCES,
			};
		}

		this.#globalNames.set(name, named);

		return named;
	}

	/**
	 * The buffers that declare a global class or interface between them,
	 * when more than one does.
	 * @param symbol Our symbol ID for the name.
	 * @returns The buffers, the class's first; none for a name that is no
	 *      such global.
	 */
	#mergedGlobal(symbol: number): ForeignSource[] {
		const builder = this.#builder;

		if (
			this.#globals.length < 2 ||
			builder.symbolField(symbol, SY_ORIGIN) !== TYO_GLOBAL ||
			this.#globalHidden.has(symbol)
		) {
			return NO_SOURCES;
		}

		const types = this.#globalNamed(
			builder.stringAt(builder.symbolField(symbol, SY_NAME)),
		)?.types;

		return types === undefined || types.length < 2 ? NO_SOURCES : types;
	}

	/**
	 * The buffers that declare, between them, the global a record of one
	 * of them is a part of.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @returns The buffers, the class's first; none for a record that is
	 *      the whole of its type.
	 */
	#mergedParts(source: ForeignSource, declared: number): ForeignSource[] {
		if (source.origin !== TYO_GLOBAL || this.#globals.length < 2) {
			return NO_SOURCES;
		}

		const reader = source.types.reader;
		const symbol = reader.typeField(declared, TY_SYMBOL);

		if (symbol === 0) {
			return NO_SOURCES;
		}

		const name = reader.string(reader.symbolField(symbol - 1, SY_NAME));
		const entry = source.types.exportOf(name);

		// A record inside a namespace may share a global's name.
		if (entry === -1 || reader.exportField(entry, EX_TYPE) !== declared) {
			return NO_SOURCES;
		}

		const types = this.#globalNamed(name)?.types;

		return types === undefined || types.length < 2 ? NO_SOURCES : types;
	}

	/**
	 * Our symbol for a class or an interface the scripts given declare as
	 * a global.
	 * @param name The name.
	 * @returns The symbol ID, `-1` when the scripts declare no class or
	 *      interface of that name that this reads.
	 */
	#globalRecordSymbol(name: string): number {
		const types = this.#globalNamed(name)?.types;

		return types === undefined ||
			types.length === 0 ||
			this.#foreignDeclared(types[0], name) === TYPE_NONE
			? -1
			: this.#builder.internSymbol(
					this.#builder.intern(name),
					TYO_GLOBAL,
					0,
					0,
					0,
				);
	}

	/**
	 * Lists what `export * from` exports: every name of the other file
	 * but `default`, unless this file exports the name itself. A name two
	 * of them would export is exported by neither. A file that has names
	 * of its own it could not list — an `export * from` with no buffer —
	 * passes that on: this file lists it the same way.
	 * @param stars The buffer of each such declaration, in source order.
	 * @param specifiers The specifier each names, as a string ID plus one.
	 * @returns Nothing.
	 */
	#exportStars(stars: ForeignSource[], specifiers: number[]): void {
		const times = new Map<string, number>();

		for (let i = 0; i < stars.length; i++) {
			const foreign = stars[i].types.reader;
			const entries = stars[i].types.entries;

			for (let j = 0; j < entries.length; j++) {
				const name = foreign.string(
					foreign.exportField(entries[j], EX_NAME),
				);

				// What `export =` exports is no name of the module's.
				if (name !== EXPORT_ASSIGN) {
					times.set(name, (times.get(name) ?? 0) + 1);
				}
			}
		}

		for (let i = 0; i < stars.length; i++) {
			const foreign = stars[i].types.reader;
			const entries = stars[i].types.entries;
			let open = false;

			for (let j = 0; j < entries.length; j++) {
				const name = foreign.string(
					foreign.exportField(entries[j], EX_NAME),
				);

				if (name === EXPORT_STAR) {
					open = true;
				} else if (name !== "default" && times.get(name) === 1) {
					this.#reexport(
						name,
						stars[i],
						entries[j],
						specifiers[i],
						this.#builder.intern(name) + 1,
					);
				}
			}

			if (open) {
				this.#exportStar(specifiers[i]);
			}
		}
	}

	/**
	 * Lists the names a declaration declares, each as what the
	 * declaration makes it: a value, a type, or both.
	 * @param node The declaration's node index.
	 * @returns Nothing.
	 */
	#exportDeclared(node: number): void {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_VariableDeclaration: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					this.#exportName(
						reader.field(reader.listItem(list, i), NODE_A),
						EXF_VALUE,
					);
				}

				break;
			}

			case N_FunctionDeclaration:
			case N_TSDeclareFunction:
				this.#exportName(reader.field(node, NODE_A), EXF_VALUE);
				break;

			case N_ClassDeclaration:
			case N_TSEnumDeclaration:
				this.#exportName(
					reader.field(node, NODE_A),
					EXF_VALUE | EXF_TYPE,
				);
				break;

			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
				this.#exportName(reader.field(node, NODE_A), EXF_TYPE);
				break;

			case N_TSModuleDeclaration:
				this.#exportName(reader.field(node, NODE_A), 0);
				break;

			default:
				break;
		}
	}

	/**
	 * Gives what several blocks of one namespace export under one name one
	 * scope symbol, the first's, where the checker merges them: an
	 * interface each block declares, and a namespace each block declares.
	 * `namespace Intl { interface NumberFormat { … } }` written once for
	 * each version of the language is one `NumberFormat`. The scope
	 * analysis gives each block a scope of its own, so each declaration has
	 * a symbol of its own there; from here on the identifier that declares
	 * a later one declares the first, and a reference to a later one
	 * resolves to the first.
	 *
	 * A block exports what it writes `export` before, and an ambient one
	 * everything, unless it holds a list of exported names. Only a name
	 * whose every declaration in its block is an interface, or is a
	 * namespace, is shared. An interface may have a variable of its name
	 * beside it, `var NumberFormat: NumberFormatConstructor`, which the
	 * name goes on meaning as a value. A class one block declares is
	 * shared with the interfaces the others do, where no declaration of
	 * the name has type parameters and no other block declares a class.
	 * @param blocks The `TSModuleDeclaration` node of each block of one
	 *      namespace, in source order; `0` alone for the program, and an
	 *      ambient module's alone.
	 * @param ambient A bit for each block, from the lowest: whether it is
	 *      ambient.
	 * @returns Nothing.
	 */
	#shareBlocks(blocks: readonly number[], ambient: number): void {
		const reader = this.#reader;
		const interfaces = new Map<string, number[]>();
		const first = new Map<string, number>();
		const namespaces = new Map<number, number[]>();
		const worldwide: number[] = [];
		const modules = new Map<string, number[]>();

		for (let i = 0; i < blocks.length; i++) {
			const list = this.#blockList(blocks[i]);
			const size = reader.listSize(list);
			const declared = (ambient & (1 << i)) !== 0;
			const all = declared && this.#exportsAll(list);

			for (let j = 0; j < size; j++) {
				let statement = reader.listItem(list, j);
				let exported = all;

				if (reader.kind(statement) === N_ExportNamedDeclaration) {
					statement = reader.field(statement, NODE_A);
					exported = true;
				}

				const kind = statement === 0 ? 0 : reader.kind(statement);

				if (
					kind !== N_TSInterfaceDeclaration &&
					kind !== N_ClassDeclaration &&
					kind !== N_TSModuleDeclaration
				) {
					continue;
				}

				const id = reader.field(statement, NODE_A);
				const inside =
					declared || (reader.flags(statement) & NF_DECLARE) !== 0;
				let symbol =
					reader.kind(id) === N_Identifier &&
					!(
						kind === N_TSModuleDeclaration &&
						this.#ast.isGlobalModule(statement)
					)
						? this.#declaredSymbol(id)
						: -1;

				/*
				 * A block of no namespace the walk reads is read by itself,
				 * but for the `declare global` blocks written beside each
				 * other, which are the blocks of one namespace, and the
				 * declarations of one ambient module, `declare module
				 * "name"` written twice, which are the blocks of one
				 * module.
				 */
				if (symbol === -1) {
					if (kind !== N_TSModuleDeclaration) {
						continue;
					}

					const named =
						reader.kind(id) === N_Literal &&
						(reader.flags(statement) & NF_DECLARE) !== 0
							? this.#ast.literalString(id)
							: null;
					const group =
						named === null ? undefined : modules.get(named);

					if (
						reader.kind(id) === N_Identifier &&
						this.#ast.isGlobalModule(statement) &&
						worldwide.length < 31
					) {
						worldwide.push(statement);
					} else if (group !== undefined && group.length < 31) {
						group.push(statement);
					} else if (named !== null && group === undefined) {
						modules.set(named, [statement]);
					} else {
						this.#shareBlocks([statement], inside ? 1 : 0);
					}

					continue;
				}

				if (exported && blocks.length > 1) {
					const name =
						(kind === N_TSModuleDeclaration ? "n:" : "i:") +
						this.#ast.name(id);
					const shared = first.get(name);
					let known = shared === symbol;

					if (shared === undefined) {
						known = this.#sharesWith(symbol, symbol, kind);

						if (known) {
							first.set(name, symbol);
						}
					} else if (
						!known &&
						this.#sharesWith(symbol, shared, kind)
					) {
						this.#shareSymbol(symbol, shared);
						symbol = shared;
						known = true;
					}

					if (known && kind === N_TSInterfaceDeclaration) {
						let nodes = interfaces.get(name);

						if (nodes === undefined) {
							nodes = [];
							interfaces.set(name, nodes);
						}

						nodes.push(statement);

						if (nodes.length > 1) {
							this.#sharedInterfaces.set(symbol, nodes);
						}
					}
				}

				if (kind === N_TSModuleDeclaration) {
					let inner = namespaces.get(symbol);

					if (inner === undefined) {
						inner = [];
						namespaces.set(symbol, inner);
					}

					// The block, then whether it is ambient.
					inner.push(statement, inside ? 1 : 0);
				}
			}
		}

		if (blocks.length > 1) {
			this.#shareExports(blocks, ambient);
		}

		for (const inner of namespaces.values()) {
			const nodes: number[] = [];
			let bits = 0;

			// A bit for each block is all there is room for.
			for (let i = 0; i < inner.length && nodes.length < 31; i += 2) {
				bits |= inner[i + 1] << nodes.length;
				nodes.push(inner[i]);
			}

			this.#shareBlocks(nodes, bits);
		}

		// Every one of them is ambient.
		if (worldwide.length !== 0) {
			this.#shareBlocks(worldwide, 2 ** worldwide.length - 1);
		}

		for (const group of modules.values()) {
			this.#shareBlocks(group, 2 ** group.length - 1);
		}
	}

	/**
	 * Notes what the blocks of one namespace export between them, for a
	 * name read in one block and declared in another: the first
	 * declaration of each name as a type, as a value, and as a namespace.
	 * @param blocks The `TSModuleDeclaration` node of each block.
	 * @param ambient A bit for each block: whether it is ambient.
	 * @returns Nothing.
	 */
	#shareExports(blocks: readonly number[], ambient: number): void {
		const reader = this.#reader;
		const types = new Map<string, number>();
		const values = new Map<string, number>();
		const spaces = new Map<string, number>();

		for (let i = 0; i < blocks.length; i++) {
			const list = this.#blockList(blocks[i]);
			const size = reader.listSize(list);
			const all = (ambient & (1 << i)) !== 0 && this.#exportsAll(list);

			for (let j = 0; j < size; j++) {
				let statement = reader.listItem(list, j);
				let exported = all;

				if (reader.kind(statement) === N_ExportNamedDeclaration) {
					statement = reader.field(statement, NODE_A);
					exported = true;
				}

				if (statement === 0 || !exported) {
					continue;
				}

				const kind = reader.kind(statement);

				this.#eachDeclaredName(statement, id => {
					const symbol = this.#declaredSymbol(id);
					const name = this.#ast.name(id);

					if (symbol === -1) {
						return;
					}

					if (kind === N_TSModuleDeclaration) {
						if (!spaces.has(name)) {
							spaces.set(name, symbol);
						}

						return;
					}

					if (
						kind !== N_TSInterfaceDeclaration &&
						kind !== N_TSTypeAliasDeclaration &&
						!values.has(name)
					) {
						values.set(name, symbol);
					}

					if (
						(kind === N_TSInterfaceDeclaration ||
							kind === N_TSTypeAliasDeclaration ||
							kind === N_ClassDeclaration ||
							kind === N_TSEnumDeclaration) &&
						!types.has(name)
					) {
						types.set(name, symbol);
					}
				});
			}

			this.#sharedBlocks.push({
				start: reader.start(blocks[i]),
				end: reader.end(blocks[i]),
				types,
				values,
				spaces,
			});
		}
	}

	/**
	 * What a name read inside a block of a namespace is where another
	 * block of the namespace exports it: `A` in
	 * `namespace N { const a: A }` beside `namespace N { export interface A
	 * { } }`. The scope analysis reads each block by itself, and resolves
	 * such a name to whatever a scope around the namespace declares, or to
	 * nothing. A name the block itself declares, or something inside it
	 * does, is nearer and is left as it is.
	 * @param ident The identifier node index.
	 * @param namespaceFlag `RF_VALUE` or `RF_TYPE`: which meaning of the
	 *      name to find, `0` for any.
	 * @returns The scope symbol ID, `-1` when no block around the name
	 *      has such an export nearer than what the name resolves to.
	 */
	#sharedExport(ident: number, namespaceFlag: number): number {
		const reader = this.#reader;
		const scope = this.#scope;
		const shared = this.#sharedBlocks;

		if (reader.kind(ident) !== N_Identifier) {
			return -1;
		}

		const refs = scope.referencesAtIdentifier(this.#handle(ident));
		const at = reader.start(ident);
		let name: string | null = null;

		// Innermost first: the one that starts last.
		for (let i = shared.length - 1; i >= 0; i--) {
			const block = shared[i];

			if (block.start > at || block.end <= at) {
				continue;
			}

			// What the name resolves to inside the block is nearer.
			for (let j = 0; j < refs.length; j++) {
				const resolved = scope.referenceField(refs[j], R_RESOLVED);

				if (resolved === 0 || this.#isLibGlobal(resolved - 1)) {
					continue;
				}

				const defs = scope.listItems(
					scope.symbolField(resolved - 1, V_DEFINITIONS),
				);
				const start =
					defs.length === 0
						? -1
						: reader.start(
								this.#nodeAt(
									scope.definitionField(defs[0], D_NODE),
								),
							);

				if (start >= block.start && start < block.end) {
					return -1;
				}
			}

			name ??= this.#ast.name(ident);

			let found =
				namespaceFlag === RF_VALUE ? undefined : block.types.get(name);

			if (found === undefined && namespaceFlag !== RF_TYPE) {
				found = block.values.get(name);
			}

			found ??= block.spaces.get(name);

			if (found !== undefined) {
				return found;
			}
		}

		return -1;
	}

	/**
	 * Whether an ambient block exports everything it declares: one with
	 * no export of its own that is no declaration, `export {}` or
	 * `export =`.
	 * @param list The block's statement list handle.
	 * @returns `true` when it has none.
	 */
	#exportsAll(list: number): boolean {
		const reader = this.#reader;
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);
			const kind = reader.kind(statement);

			if (
				kind === N_ExportAllDeclaration ||
				kind === N_ExportDefaultDeclaration ||
				kind === N_TSExportAssignment ||
				(kind === N_ExportNamedDeclaration &&
					reader.field(statement, NODE_A) === 0)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * The statement list of a namespace declaration's block.
	 * @param node The `TSModuleDeclaration` node's index, `0` for the
	 *      program.
	 * @returns The list handle, `0` for a declaration with no block.
	 */
	#blockList(node: number): number {
		const reader = this.#reader;

		if (node === 0) {
			return reader.field(reader.root, NODE_A);
		}

		const body = reader.field(node, NODE_B);

		return body === 0 || reader.kind(body) !== N_TSModuleBlock
			? 0
			: reader.field(body, NODE_A);
	}

	/**
	 * Whether every declaration of a scope symbol is of one kind.
	 * @param symbol The scope symbol ID.
	 * @param kind The node kind.
	 * @param variables Whether a variable's declaration may be among them.
	 * @returns `true` when each definition's node is of that kind.
	 */
	#declaresOnly(symbol: number, kind: number, variables: boolean): boolean {
		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		for (let i = 0; i < defs.length; i++) {
			const declared = this.#reader.kind(
				this.#nodeAt(scope.definitionField(defs[i], D_NODE)),
			);

			if (
				declared !== kind &&
				!(variables && declared === N_VariableDeclarator)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether every declaration of a scope symbol is a class's or an
	 * interface's with no type parameters.
	 * @param symbol The scope symbol ID.
	 * @returns `0` when one is not, `2` when a class is among them, and
	 *      `1` when they are all interfaces.
	 */
	#declaresPlain(symbol: number): number {
		const scope = this.#scope;
		const reader = this.#reader;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		let plain = 1;

		for (let i = 0; i < defs.length; i++) {
			const node = this.#nodeAt(scope.definitionField(defs[i], D_NODE));
			const kind = reader.kind(node);

			if (kind === N_ClassDeclaration) {
				if (reader.field(node, NODE_D) !== 0) {
					return 0;
				}

				plain = 2;
			} else if (
				kind !== N_TSInterfaceDeclaration ||
				reader.field(node, NODE_C) !== 0
			) {
				return 0;
			}
		}

		return plain;
	}

	/**
	 * Whether what one block of a namespace declares under a name is
	 * merged with what an earlier block declares under it: a namespace
	 * with a namespace, an interface with an interface, and a class with
	 * interfaces where nothing has type parameters and there is one class.
	 * @param symbol The scope symbol ID of the block's declaration.
	 * @param shared The scope symbol ID of the earlier block's, or the
	 *      same one to ask whether the name is shared at all.
	 * @param kind The node kind of the block's declaration.
	 * @returns `true` when the two are one.
	 */
	#sharesWith(symbol: number, shared: number, kind: number): boolean {
		if (kind === N_TSModuleDeclaration) {
			return this.#declaresOnly(symbol, kind, false);
		}

		if (
			this.#declaresOnly(symbol, N_TSInterfaceDeclaration, true) &&
			(symbol === shared ||
				this.#declaresOnly(shared, N_TSInterfaceDeclaration, true))
		) {
			return true;
		}

		const plain = this.#declaresPlain(symbol);

		if (plain === 0 || symbol === shared) {
			return plain !== 0;
		}

		const other = this.#declaresPlain(shared);

		return other !== 0 && plain + other < 4;
	}

	/**
	 * Makes one scope symbol stand for another: what declares the one
	 * declares the other, and a reference to it resolves to the other.
	 * @param symbol The scope symbol ID to replace.
	 * @param shared The scope symbol ID that stands for it.
	 * @returns Nothing.
	 */
	#shareSymbol(symbol: number, shared: number): void {
		const scope = this.#scope;
		const idents = scope.listItems(
			scope.symbolField(symbol, V_IDENTIFIERS),
		);

		const others = this.#sharedSymbols.get(shared);

		if (others === undefined) {
			this.#sharedSymbols.set(shared, [symbol]);
		} else {
			others.push(symbol);
		}

		this.#canonical[symbol] = shared;

		for (let i = 0; i < idents.length; i++) {
			this.#symbolOfIdent.set(idents[i], shared);
		}
	}

	/**
	 * Visits each statement of a namespace declaration's body, with an
	 * `export` in front of a declaration taken off.
	 * @param node The `TSModuleDeclaration` node's index.
	 * @param visit What to do with each statement or exported declaration.
	 * @returns Nothing.
	 */
	#eachNamespaceStatement(
		node: number,
		visit: (statement: number, exported: boolean) => void,
	): void {
		const reader = this.#reader;
		const body = reader.field(node, NODE_B);

		if (body === 0 || reader.kind(body) !== N_TSModuleBlock) {
			return;
		}

		const list = reader.field(body, NODE_A);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);

			if (reader.kind(statement) !== N_ExportNamedDeclaration) {
				visit(statement, false);
			} else if (reader.field(statement, NODE_A) !== 0) {
				visit(reader.field(statement, NODE_A), true);
			}
		}
	}

	/**
	 * Visits each name a namespace exports: what its declarations write
	 * `export` before, or every declaration in an ambient one. A
	 * namespace declared more than once exports from each declaration.
	 * @param symbol The namespace's scope symbol ID.
	 * @param visit What to do with each exported name's identifier node.
	 * @returns Nothing.
	 */
	#eachNamespaceExport(symbol: number, visit: (id: number) => void): void {
		const namespaces = this.#namespaces;

		for (let i = 0; i < namespaces.length; i++) {
			if (namespaces[i].symbol !== symbol) {
				continue;
			}

			/*
			 * An ambient block with an export of its own that is no
			 * declaration exports what says `export` and what such a
			 * list names, and nothing else.
			 */
			const list = this.#blockList(namespaces[i].node);
			const all = namespaces[i].ambient && this.#exportsAll(list);
			const listed =
				namespaces[i].ambient && !all ? this.#listedNames(list) : [];

			this.#eachNamespaceStatement(
				namespaces[i].node,
				(statement, exported) => {
					if (exported || all) {
						this.#eachDeclaredName(statement, visit);
					} else if (listed.length !== 0) {
						this.#eachDeclaredName(statement, id => {
							if (listed.includes(this.#ast.name(id))) {
								visit(id);
							}
						});
					}
				},
			);
		}
	}

	/**
	 * The names a block exports by a list, `export { a, b }`, under the
	 * names they are declared with.
	 * @param list The block's statement list handle.
	 * @returns The names; none for a block with no such list.
	 */
	#listedNames(list: number): string[] {
		const reader = this.#reader;
		const size = reader.listSize(list);
		const names: string[] = [];

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);

			// `export { a } from "b"` exports nothing the block declares.
			if (
				reader.kind(statement) !== N_ExportNamedDeclaration ||
				reader.field(statement, NODE_A) !== 0 ||
				reader.field(statement, NODE_C) !== 0
			) {
				continue;
			}

			const specifiers = reader.field(statement, NODE_B);

			for (let j = 0; j < reader.listSize(specifiers); j++) {
				const specifier = reader.listItem(specifiers, j);
				const local = reader.field(specifier, NODE_A);
				const exported = reader.field(specifier, NODE_B);

				if (
					reader.kind(local) === N_Identifier &&
					(exported === 0 ||
						exported === local ||
						(reader.kind(exported) === N_Identifier &&
							this.#ast.name(exported) === this.#ast.name(local)))
				) {
					names.push(this.#ast.name(local));
				}
			}
		}

		return names;
	}

	/**
	 * The scope symbol a namespace exports under a name.
	 * @param symbol The namespace's scope symbol ID.
	 * @param name The exported name.
	 * @returns The scope symbol ID, `-1` when the namespace exports no
	 *      such name.
	 */
	#namespaceExport(symbol: number, name: string): number {
		let found = -1;

		this.#eachNamespaceExport(symbol, id => {
			if (found === -1 && this.#ast.name(id) === name) {
				found = this.#declaredSymbol(id);
			}
		});

		return found;
	}

	/**
	 * Writes what every namespace exports, now that the walk has typed
	 * it: the values as the member run of the namespace's object, and the
	 * types as a record of their own, one member for each name that
	 * declares a type, a namespace inside counting as the record of its
	 * own types. The record is what the file's exports list for the
	 * namespace's name as a type, which is how `Intl.DateTimeFormat` is
	 * found by a file that reads this one's buffer.
	 * @returns Nothing.
	 */
	#writeNamespaces(): void {
		const builder = this.#builder;
		const namespaces = this.#namespaces;
		const done = new Set<number>();

		// Last first: a namespace inside another is declared after it.
		for (let i = namespaces.length - 1; i >= 0; i--) {
			const symbol = namespaces[i].symbol;

			if (done.has(symbol)) {
				continue;
			}

			done.add(symbol);

			const values: MemberEntry[] = [];
			const types: MemberEntry[] = [];
			const seen = new Set<number>();

			this.#eachNamespaceExport(symbol, id => {
				const exported = this.#declaredSymbol(id);
				const name = builder.intern(this.#ast.name(id));

				if (exported === -1 || seen.has(name)) {
					return;
				}

				seen.add(name);

				const value = builder.symbolType(exported);
				const declared =
					builder.declaredType(exported) !== TYPE_NONE
						? builder.declaredType(exported)
						: (this.#namespaceTypes.get(exported) ?? TYPE_NONE);

				const node = this.#handle(id);
				const flags =
					TMF_READONLY |
					(this.#isDeprecatedSymbol(exported) ? TMF_DEPRECATED : 0);

				if (value !== TYPE_NONE) {
					values.push({ name, type: value, flags, node });
				}

				if (declared !== TYPE_NONE) {
					types.push({ name, type: declared, flags, node });
				}
			});

			if (values.length > 0) {
				const [first, count] = this.#writeMembers(values);

				for (let j = 0; j < namespaces.length; j++) {
					if (namespaces[j].symbol === symbol) {
						builder.patchType(
							namespaces[j].type,
							TY_MEMBER_FIRST,
							first,
						);
						builder.patchType(
							namespaces[j].type,
							TY_MEMBER_COUNT,
							count,
						);
					}
				}
			}

			/*
			 * A namespace that merges with a function, a class, or an enum
			 * adds its values to what that declaration's name holds, which
			 * is where a reader of this buffer looks for them.
			 */
			const partner = this.#mergedNamespaces.includes(symbol)
				? builder.symbolType(symbol)
				: TYPE_NONE;

			if (
				values.length > 0 &&
				partner !== TYPE_NONE &&
				builder.typeField(partner, TY_FLAGS) === TYF_OBJECT &&
				(builder.typeField(partner, TY_SHAPE) & TYS_REFERENCE) === 0
			) {
				const first = builder.typeField(partner, TY_MEMBER_FIRST);
				const count = builder.typeField(partner, TY_MEMBER_COUNT);
				const all: MemberEntry[] = [];

				for (let j = 0; j < count; j++) {
					all.push({
						name: builder.memberField(first + j, TM_NAME),
						type: builder.memberField(first + j, TM_TYPE),
						flags: builder.memberField(first + j, TM_FLAGS),
						node: builder.memberField(first + j, TM_NODE),
					});
				}

				for (let j = 0; j < values.length; j++) {
					all.push(values[j]);
				}

				const [mergedFirst, mergedCount] = this.#writeMembers(all);

				builder.patchType(partner, TY_MEMBER_FIRST, mergedFirst);
				builder.patchType(partner, TY_MEMBER_COUNT, mergedCount);
			}

			if (types.length > 0) {
				const [first, count] = this.#writeMembers(types);

				this.#namespaceTypes.set(
					symbol,
					builder.addType(
						TYF_OBJECT,
						TYS_NAMESPACE,
						this.#symbolFor(symbol) + 1,
						0,
						0,
						first,
						count,
						0,
					),
				);
			}
		}
	}

	/**
	 * Lists the name an identifier declares, and each name a pattern
	 * does. A module named by a string is passed over.
	 * @param id The declaring node's index, `0` for none.
	 * @param part What its declaration makes the name: `EXF_VALUE`,
	 *      `EXF_TYPE`, both, or `0` for a namespace.
	 * @returns Nothing.
	 */
	#exportName(id: number, part: number): void {
		const reader = this.#reader;

		if (id === 0) {
			return;
		}

		switch (reader.kind(id)) {
			case N_ObjectPattern:
			case N_ArrayPattern: {
				const list = reader.field(id, NODE_A);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					const item = reader.listItem(list, i);

					// A property binds what its value does.
					this.#exportName(
						item !== 0 && reader.kind(item) === N_Property
							? reader.field(item, NODE_B)
							: item,
						part,
					);
				}

				return;
			}

			case N_AssignmentPattern:
			case N_RestElement:
				this.#exportName(reader.field(id, NODE_A), part);
				return;

			case N_Identifier:
				break;

			default:
				return;
		}

		const symbol = this.#declaredSymbol(id);

		if (symbol !== -1) {
			this.#export(this.#ast.name(id), symbol, part);
		}
	}

	/**
	 * Lists one export: a name, and what the symbol behind it holds and
	 * declares. A name is listed once, by its first export; a later one
	 * of the same symbol adds what its declaration makes the name.
	 * @param name The name it is exported under.
	 * @param symbol The scope symbol ID.
	 * @param part What this export exports of the name: `PART_WHOLE`, or
	 *      what one declaration makes it.
	 * @returns Nothing.
	 */
	#export(name: string, symbol: number, part: number): void {
		const builder = this.#builder;

		if (this.#exported.has(name)) {
			const listed = this.#exportedAt.get(name);

			if (listed !== undefined && listed[1] === symbol) {
				this.#exportMore(listed[0], symbol, part);
			} else if (this.#conflicts !== null) {
				const others = this.#conflicts.get(name);

				if (others === undefined) {
					this.#conflicts.set(name, [symbol]);
				} else if (others.indexOf(symbol) === -1) {
					others.push(symbol);
				}
			}

			return;
		}

		let source = 0;
		let sourceName = 0;
		let meaning: number;

		// A name imported and exported again is the other file's to describe.
		if (this.#isImported(symbol)) {
			const named = this.#symbolFor(symbol);
			const entry = this.#importedEntries.get(symbol);
			const from = this.#sourceOf(named);
			const whole = this.#namespaceImports.has(symbol);

			source = builder.symbolField(named, SY_SPECIFIER);

			if (source !== 0) {
				sourceName =
					(whole
						? builder.intern(EXPORT_STAR)
						: builder.symbolField(named, SY_NAME)) + 1;
			}

			if (entry !== undefined && from !== null) {
				this.#reexport(name, from, entry, source, sourceName);

				return;
			}

			// The module as a whole is an object, whatever is in it.
			meaning = whole ? EXF_VALUE | EXF_NAMESPACE : 0;
		} else {
			meaning = this.#meaningOf(symbol, part);
		}

		this.#exported.add(name);

		/*
		 * A symbol of the file's own is listed by the name of its
		 * constant, which an export under another name says: no file
		 * is named, and the name is the constant's.
		 */
		const own = this.#isImported(symbol)
			? undefined
			: this.#madeSymbolNames().get(symbol);

		if (own !== undefined && own !== name) {
			sourceName = builder.intern(own) + 1;
		}

		const apart = this.#isDeclaredApart(symbol);
		const typed = !apart || (meaning & EXF_TYPE) !== 0;
		const parameters = typed ? this.#aliasParameters(symbol) : [];
		let declared = TYPE_NONE;

		// A namespace's name declares the types the namespace exports.
		if (typed) {
			declared =
				builder.declaredType(symbol) !== TYPE_NONE
					? builder.declaredType(symbol)
					: (this.#namespaceTypes.get(symbol) ?? TYPE_NONE);
		}

		this.#exportedAt.set(name, [
			builder.addExport(
				builder.intern(name),
				// A namespace of types alone holds nothing.
				(apart || (meaning & EXF_NAMESPACE) !== 0) &&
					(meaning & EXF_VALUE) === 0
					? TYPE_NONE
					: builder.symbolType(symbol),
				declared,
				parameters.length === 0 ? 0 : builder.poolList(parameters),
				(this.#isDeprecatedSymbol(symbol) ? EXF_DEPRECATED : 0) |
					// A symbol of the file's own, under the name it is listed by.
					(own === name ? EXF_SYMBOL : 0) |
					this.#typeOnly |
					meaning,
				source,
				sourceName,
			),
			symbol,
		]);
	}

	/**
	 * Adds to an export what another declaration of its name makes the
	 * name, where the name's declarations are a value's and a type's.
	 * @param index The export's position.
	 * @param symbol The scope symbol ID.
	 * @param part What this export exports of the name.
	 * @returns Nothing.
	 */
	#exportMore(index: number, symbol: number, part: number): void {
		const builder = this.#builder;
		const flags = builder.exportField(index, EX_FLAGS);
		const more =
			(part === PART_WHOLE ? EXF_VALUE | EXF_TYPE : part) & ~flags;

		if (more === 0 || !this.#isDeclaredApart(symbol)) {
			return;
		}

		builder.patchExport(index, EX_FLAGS, flags | more);

		if ((more & EXF_VALUE) !== 0) {
			builder.patchExport(index, EX_VALUE, builder.symbolType(symbol));
		}

		if ((more & EXF_TYPE) !== 0) {
			const parameters = this.#aliasParameters(symbol);

			builder.patchExport(index, EX_TYPE, builder.declaredType(symbol));
			builder.patchExport(
				index,
				EX_PARAMETERS,
				parameters.length === 0 ? 0 : builder.poolList(parameters),
			);
		}
	}

	/**
	 * The namespace a name stands for: `import al = N` makes `al`
	 * another name for `N`, so a list that exports `al` exports the
	 * namespace. It is followed where `N` is a namespace of this file
	 * and what it holds is known, a value or types alone, and where it
	 * is a class, a function, or an enum besides, which is a value
	 * whatever the namespace holds. The last name of `import al = N.M`
	 * may be no namespace at all: a value the namespace before it
	 * exports, or a type, an interface or a type alias.
	 * @param symbol The scope symbol ID.
	 * @returns The scope symbol ID of what the name stands for, or the
	 *      symbol given.
	 */
	#aliasedNamespace(symbol: number): number {
		const scope = this.#scope;
		const reader = this.#reader;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		if (defs.length !== 1) {
			return symbol;
		}

		const handle = scope.definitionField(defs[0], D_NODE);
		const node = handle === 0 ? 0 : this.#nodeAt(handle);

		if (
			node === 0 ||
			reader.kind(node) !== N_TSImportEqualsDeclaration ||
			(reader.flags(node) & NF_TYPE_ONLY) !== 0
		) {
			return symbol;
		}

		const reference = reader.field(node, NODE_B);
		let first = reference;

		while (reader.kind(first) === N_TSQualifiedName) {
			first = reader.field(first, NODE_A);
		}

		if (reader.kind(first) !== N_Identifier) {
			return symbol;
		}

		/*
		 * `import al = N.M` names a namespace inside another: each name
		 * on the way is a namespace, whatever else it is, which exports
		 * the next.
		 */
		const names =
			first === reference ? [] : this.#qualifiedNames(reference);
		let target = this.#resolvedSymbol(first, RF_VALUE);

		for (let i = 0; ; i++) {
			if (target === -1 || target === symbol) {
				return symbol;
			}

			const kinds =
				scope.symbolField(target, V_FLAGS) >>> VF_DEFINITION_SHIFT;

			if ((kinds & DEFINES_NAMESPACE) === 0) {
				// The last may be a value or a type with no namespace of its name.
				return names.length !== 0 &&
					i + 1 >= names.length &&
					(kinds & (DEFINES_VALUE | DEFINES_BOTH | DEFINES_TYPE)) !==
						0 &&
					!this.#isImported(target)
					? target
					: symbol;
			}

			if (i + 1 >= names.length) {
				// A class, a function, or an enum too is a value at that.
				if ((kinds & (DEFINES_VALUE | DEFINES_BOTH)) !== 0) {
					return target;
				}

				break;
			}

			target = this.#namespaceExport(target, names[i + 1]);
		}

		return this.#namespaceState(target) !== -1 ? target : symbol;
	}

	/**
	 * Whether a scope symbol is an import's binding.
	 * @param symbol The scope symbol ID.
	 * @returns `true` when its first declaration is an import specifier.
	 */
	#isImported(symbol: number): boolean {
		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		return (
			defs.length > 0 &&
			scope.definitionField(defs[0], D_TYPE) === this.#importCode
		);
	}

	/**
	 * Whether a name is a value by one declaration and a type by
	 * another, so that what is exported turns on which of them is.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for such a name; `false` for a class or an enum,
	 *      which is both by itself, and for a namespace.
	 */
	#isDeclaredApart(symbol: number): boolean {
		const kinds =
			this.#scope.symbolField(symbol, V_FLAGS) >>> VF_DEFINITION_SHIFT;

		return (
			(kinds & DEFINES_VALUE) !== 0 &&
			(kinds & DEFINES_TYPE) !== 0 &&
			(kinds & (DEFINES_BOTH | DEFINES_NAMESPACE)) === 0
		);
	}

	/**
	 * What a name the file declares means: a value, a type, or both, read
	 * off the kinds of its declarations. An import binding says nothing,
	 * being whatever the other file exports. A class or an enum is both
	 * by itself.
	 *
	 * A name one declaration makes a value and another a type means what
	 * its exported declarations make it: `type Shape = …` beside
	 * `export const Shape = …` exports the value alone, and
	 * `export { Shape }` exports both.
	 *
	 * A namespace is a value exactly when something in it is, which its
	 * declarations say. Where they do, the name is marked a namespace
	 * and the other two bits are settled — neither, for a namespace of
	 * types alone. Where they do not, nothing is claimed at all. Nor is
	 * anything where the name is a value by one declaration and a type
	 * by another besides, and one declaration exports it: the export is
	 * what its exported declarations make it, as above, and which of the
	 * three those are is not read.
	 * @param symbol The scope symbol ID.
	 * @param part What the export exports of the name: `PART_WHOLE`, or
	 *      what one declaration makes it.
	 * @returns The `EXF_*` bits, `0` for "not known".
	 */
	#meaningOf(symbol: number, part: number): number {
		const kinds =
			this.#scope.symbolField(symbol, V_FLAGS) >>> VF_DEFINITION_SHIFT;
		const type = (kinds & DEFINES_TYPE) !== 0;
		let value = (kinds & DEFINES_VALUE) !== 0;

		if ((kinds & DEFINES_NAMESPACE) !== 0) {
			const state = value ? 1 : this.#namespaceState(symbol);

			if (
				state === -1 ||
				(value &&
					type &&
					(kinds & DEFINES_BOTH) === 0 &&
					part !== PART_WHOLE)
			) {
				return 0;
			}

			value = state === 1;

			return (
				(value ? EXF_VALUE : 0) | (type ? EXF_TYPE : 0) | EXF_NAMESPACE
			);
		}

		if ((kinds & DEFINES_BOTH) !== 0) {
			return EXF_VALUE | EXF_TYPE;
		}

		if (value && type) {
			return part === PART_WHOLE ? EXF_VALUE | EXF_TYPE : part;
		}

		if (!value && !type) {
			return 0;
		}

		return value ? EXF_VALUE : EXF_TYPE;
	}

	/**
	 * Whether anything in a namespace is a value, over every declaration
	 * of it.
	 * @param symbol The namespace's scope symbol ID.
	 * @returns `1` when something is, `0` when nothing is, and `-1` when
	 *      its declarations do not say.
	 */
	#namespaceState(symbol: number): number {
		const namespaces = this.#namespaces;
		let state = 0;

		for (let i = 0; i < namespaces.length && state !== 1; i++) {
			if (namespaces[i].symbol === symbol) {
				const next = this.#moduleState(
					namespaces[i].node,
					this.#scopesAround(namespaces[i].node),
					MODULE_STATE_DEPTH,
				);

				state = next === 0 ? state : next;
			}
		}

		return state;
	}

	/**
	 * The statement lists a namespace declaration is written inside:
	 * the body of each namespace around it, innermost first, and then the
	 * program's.
	 * @param node The `TSModuleDeclaration` node's index.
	 * @returns The list handles.
	 */
	#scopesAround(node: number): number[] {
		const reader = this.#reader;
		const namespaces = this.#namespaces;
		const around: number[] = [];

		for (let i = 0; i < namespaces.length; i++) {
			const other = namespaces[i].node;
			const body = reader.field(other, NODE_B);

			if (
				other !== node &&
				reader.start(other) <= reader.start(node) &&
				reader.end(other) >= reader.end(node) &&
				body !== 0 &&
				reader.kind(body) === N_TSModuleBlock
			) {
				around.push(other);
			}
		}

		// Innermost first: the one that starts last.
		around.sort((a, b) => reader.start(b) - reader.start(a));

		const lists = around.map(other =>
			reader.field(reader.field(other, NODE_B), NODE_A),
		);

		lists.push(reader.field(reader.root, NODE_A));

		return lists;
	}

	/**
	 * Whether anything one declaration of a namespace holds is a value,
	 * as the checker decides whether a namespace exists at run time: an
	 * interface, a type alias, an import, and a namespace of only those
	 * are not, and every other statement is. A list of exported names,
	 * `export { a }`, is one where a name in it is.
	 * @param node The `TSModuleDeclaration` node's index.
	 * @param around The statement lists the declaration is inside,
	 *      innermost first.
	 * @param depth How many namespaces deep to read.
	 * @returns `1`, `0`, or `-1` for a declaration that does not say:
	 *      one with no block.
	 */
	#moduleState(
		node: number,
		around: readonly number[],
		depth: number,
	): number {
		const reader = this.#reader;
		const body = reader.field(node, NODE_B);

		if (
			body === 0 ||
			reader.kind(body) !== N_TSModuleBlock ||
			depth === 0
		) {
			return -1;
		}

		const list = reader.field(body, NODE_A);
		const size = reader.listSize(list);
		const scopes = [list].concat(around);
		let state = 0;

		for (let i = 0; i < size && state !== 1; i++) {
			const written = reader.listItem(list, i);
			let statement = written;
			let exported = false;

			if (reader.kind(statement) === N_ExportNamedDeclaration) {
				statement = reader.field(statement, NODE_A);
				exported = true;
			}

			const next =
				statement === 0
					? this.#exportListState(written, scopes, depth)
					: this.#statementState(statement, exported, scopes, depth);

			state = next === 0 ? state : next;
		}

		return state;
	}

	/**
	 * Whether one statement of a namespace is a value.
	 * @param statement The statement's node index, with any `export`
	 *      taken off.
	 * @param exported Whether it had one.
	 * @param scopes The statement lists it is inside, innermost first.
	 * @param depth How many namespaces deep to read.
	 * @returns `1`, `0`, or `-1`.
	 */
	#statementState(
		statement: number,
		exported: boolean,
		scopes: readonly number[],
		depth: number,
	): number {
		switch (this.#reader.kind(statement)) {
			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
			case N_ImportDeclaration:
				return 0;
			case N_TSImportEqualsDeclaration:
				return exported ? 1 : 0;
			case N_TSModuleDeclaration:
				return this.#moduleState(statement, scopes, depth - 1);
			default:
				return 1;
		}
	}

	/**
	 * Whether a list of exported names in a namespace, `export { a }`,
	 * names a value. The checker looks each name up among the statements
	 * around the list, in the nearest block that declares it: a name
	 * that only types declare there is no value, and a name nothing
	 * declares may be one.
	 * @param node The `ExportNamedDeclaration` node's index.
	 * @param scopes The statement lists it is inside, innermost first.
	 * @param depth How many namespaces deep to read.
	 * @returns `1`, `0`, or `-1`.
	 */
	#exportListState(
		node: number,
		scopes: readonly number[],
		depth: number,
	): number {
		const reader = this.#reader;
		const specifiers = reader.field(node, NODE_B);
		const size = reader.listSize(specifiers);
		let state = 0;

		// `export { a } from "b"` is no declaration of a namespace's.
		if (reader.field(node, NODE_C) !== 0) {
			return -1;
		}

		for (let i = 0; i < size; i++) {
			const local = reader.field(reader.listItem(specifiers, i), NODE_A);
			const next =
				reader.kind(local) === N_Identifier
					? this.#namedState(this.#ast.name(local), scopes, depth)
					: 1;

			if (next === 1) {
				return 1;
			}

			state = next === 0 ? state : next;
		}

		return state;
	}

	/**
	 * Whether a name a namespace exports by a list is a value, by what
	 * declares it in the nearest block that does.
	 * @param name The name.
	 * @param scopes The statement lists to look in, innermost first.
	 * @param depth How many namespaces deep to read.
	 * @returns `1`, `0`, or `-1`; `1` for a name nothing declares.
	 */
	#namedState(
		name: string,
		scopes: readonly number[],
		depth: number,
	): number {
		const reader = this.#reader;

		for (let i = 0; i < scopes.length; i++) {
			const size = reader.listSize(scopes[i]);
			let found = false;
			let state = 0;

			for (let j = 0; j < size; j++) {
				let statement = reader.listItem(scopes[i], j);
				let exported = false;

				if (reader.kind(statement) === N_ExportNamedDeclaration) {
					statement = reader.field(statement, NODE_A);
					exported = true;
				}

				if (statement === 0 || !this.#declaresName(statement, name)) {
					continue;
				}

				// An `import =` that is named again is a value.
				const next =
					reader.kind(statement) === N_TSImportEqualsDeclaration
						? 1
						: this.#statementState(
								statement,
								exported,
								scopes.slice(i),
								depth,
							);

				if (next === 1) {
					return 1;
				}

				found = true;
				state = next === 0 ? state : next;
			}

			if (found) {
				return state;
			}
		}

		return 1;
	}

	/**
	 * Whether a statement declares a name: a variable, a function, a
	 * class, an interface, a type alias, an enum, a namespace, or an
	 * `import =` of that name.
	 * @param statement The statement's node index.
	 * @param name The name.
	 * @returns `true` when it does.
	 */
	#declaresName(statement: number, name: string): boolean {
		const reader = this.#reader;
		const first = reader.field(statement, NODE_A);

		switch (reader.kind(statement)) {
			case N_VariableDeclaration: {
				const size = reader.listSize(first);

				for (let i = 0; i < size; i++) {
					const id = reader.field(reader.listItem(first, i), NODE_A);

					if (
						reader.kind(id) === N_Identifier &&
						this.#ast.name(id) === name
					) {
						return true;
					}
				}

				return false;
			}

			case N_FunctionDeclaration:
			case N_TSDeclareFunction:
			case N_ClassDeclaration:
			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
			case N_TSEnumDeclaration:
			case N_TSModuleDeclaration:
			case N_TSImportEqualsDeclaration:
				return (
					first !== 0 &&
					reader.kind(first) === N_Identifier &&
					this.#ast.name(first) === name
				);

			default:
				return false;
		}
	}

	//-------------------------------------------------------------------------
	// Deprecation
	//-------------------------------------------------------------------------

	/**
	 * Finds every declaration a `@deprecated` tag marks. Few files hold
	 * the tag at all, so the text is searched for it first and the tree
	 * is consulted only where it is found: the tag marks the declaration
	 * its doc comment stands before.
	 * @returns Nothing.
	 */
	#findDeprecated(): void {
		const source = this.#reader.source;
		let at = source.indexOf(DEPRECATED_TAG);

		while (at !== -1) {
			const before = at === 0 ? 0x20 : source.charCodeAt(at - 1);
			const after = source.charCodeAt(at + DEPRECATED_TAG.length);

			/*
			 * A tag starts a word and ends one: `@deprecatedly` is another
			 * tag, and `a@deprecated` may be none.
			 */
			if (
				(before === 0x20 ||
					before === 0x09 ||
					before === 0x0a ||
					before === 0x0d ||
					before === 0x2a) &&
				!(
					(after >= 0x30 && after <= 0x39) ||
					(after >= 0x41 && after <= 0x5a) ||
					(after >= 0x61 && after <= 0x7a) ||
					after === 0x5f ||
					after === 0x24 ||
					after >= 0x80
				)
			) {
				this.#markDeprecated(at);
			}

			at = source.indexOf(DEPRECATED_TAG, at + DEPRECATED_TAG.length);
		}
	}

	/**
	 * Marks the declaration a `@deprecated` tag belongs to, when the tag
	 * is in the last doc comment before one.
	 * @param position The offset of the tag's `@`.
	 * @returns Nothing.
	 */
	#markDeprecated(position: number): void {
		const reader = this.#reader;
		let node = reader.root;

		// Down to the innermost node whose own text the tag is in.
		for (;;) {
			let inner = 0;

			this.#eachChild(node, child => {
				if (
					inner === 0 &&
					reader.start(child) <= position &&
					position < reader.end(child)
				) {
					inner = child;
				}
			});

			if (inner === 0) {
				break;
			}

			node = inner;
		}

		// Only a list of statements or of members holds declarations.
		switch (reader.kind(node)) {
			case N_Program:
			case N_BlockStatement:
			case N_TSModuleBlock:
			case N_ClassBody:
			case N_TSInterfaceBody:
			case N_TSTypeLiteral:
			case N_TSEnumBody:
			case N_ObjectExpression:
				break;
			default:
				return;
		}

		let unit = 0;
		let from = node === reader.root ? 0 : reader.start(node);

		this.#eachChild(node, child => {
			if (reader.end(child) <= position) {
				from = Math.max(from, reader.end(child));
			} else if (unit === 0 || reader.start(child) < reader.start(unit)) {
				unit = child;
			}
		});

		if (
			unit === 0 ||
			!this.#isLastDoc(from, reader.start(unit), position)
		) {
			return;
		}

		// What an `export` declares is what the comment is about.
		if (
			reader.kind(unit) === N_ExportNamedDeclaration ||
			reader.kind(unit) === N_ExportDefaultDeclaration
		) {
			unit = reader.field(unit, NODE_A);
		}

		/*
		 * A statement that declares several variables is passed over: the
		 * checker reads the comment as the first one's alone.
		 */
		if (unit !== 0 && reader.kind(unit) === N_VariableDeclaration) {
			const list = reader.field(unit, NODE_A);

			unit = reader.listSize(list) === 1 ? reader.listItem(list, 0) : 0;
		}

		if (unit === 0) {
			return;
		}

		/*
		 * Among statements, only these declare a name the comment is
		 * about. An `import x = require()` is left out: the checker
		 * answers for what it names, not for the alias.
		 */
		switch (reader.kind(node)) {
			case N_Program:
			case N_BlockStatement:
			case N_TSModuleBlock:
				switch (reader.kind(unit)) {
					case N_FunctionDeclaration:
					case N_TSDeclareFunction:
					case N_ClassDeclaration:
					case N_VariableDeclarator:
					case N_TSInterfaceDeclaration:
					case N_TSTypeAliasDeclaration:
					case N_TSEnumDeclaration:
					case N_TSModuleDeclaration:
						break;
					default:
						return;
				}

				break;
			default:
				break;
		}

		this.#deprecatedNodes.add(unit);
	}

	/**
	 * Whether an offset is inside the last doc comment of the trivia
	 * before a declaration. The checker reads a declaration's doc
	 * comments from the first line break after the token before it —
	 * a comment on that token's own line belongs to the token — and its
	 * tags from the last of them.
	 * @param from Where the trivia starts: the end of the token before.
	 * @param to Where the declaration starts.
	 * @param position The offset asked about.
	 * @returns `true` when the last doc comment holds the offset, outside
	 *      any backticks.
	 */
	#isLastDoc(from: number, to: number, position: number): boolean {
		const source = this.#reader.source;
		let at = from;
		let doc = -1;
		let docEnd = -1;

		// Nothing comes before the start of a file, hashbang or no.
		let fresh = from === 0;

		if (from === 0 && source.startsWith("#!")) {
			while (at < to && !isLineBreak(source.charCodeAt(at))) {
				at++;
			}
		}

		while (at < to) {
			const code = source.charCodeAt(at);
			const next = source.charCodeAt(at + 1);

			if (isLineBreak(code)) {
				fresh = true;
				at++;
			} else if (code === 0x2f && next === 0x2f) {
				while (at < to && !isLineBreak(source.charCodeAt(at))) {
					at++;
				}
			} else if (code === 0x2f && next === 0x2a) {
				const end = source.indexOf("*/", at + 2);

				if (end === -1 || end + 2 > to) {
					return false;
				}

				// `/**/` is no doc comment; `/***/` is one.
				if (
					fresh &&
					source.charCodeAt(at + 2) === 0x2a &&
					source.charCodeAt(at + 3) !== 0x2f
				) {
					doc = at;
					docEnd = end + 2;
				}

				at = end + 2;
			} else if (
				code === 0x20 ||
				code === 0x09 ||
				code === 0x0b ||
				code === 0x0c ||
				code === 0xa0 ||
				code === 0xfeff
			) {
				at++;
			} else {
				// A token: whatever came before it is not this declaration's.
				doc = -1;
				fresh = false;
				at++;
			}
		}

		if (doc === -1 || position < doc || position >= docEnd) {
			return false;
		}

		let ticks = 0;

		for (let i = doc; i < position; i++) {
			if (source.charCodeAt(i) === 0x60) {
				ticks++;
			}
		}

		return ticks % 2 === 0;
	}

	/**
	 * Whether every declaration of a scope symbol is marked `@deprecated`.
	 * A function with overloads is its signatures: the implementation is
	 * none of them. An import binding is what the file it names says of
	 * the name, and a global the standard library declares is what the
	 * library says.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for a deprecated symbol.
	 */
	#isDeprecatedSymbol(symbol: number): boolean {
		let state = this.#deprecatedSymbols[symbol];

		if (state === 0) {
			state = this.#findsDeprecated(symbol) ? 2 : 1;
			this.#deprecatedSymbols[symbol] = state;
		}

		return state === 2;
	}

	/**
	 * Works out what `#isDeprecatedSymbol()` keeps.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for a deprecated symbol.
	 */
	#findsDeprecated(symbol: number): boolean {
		const scope = this.#scope;
		const reader = this.#reader;

		if (this.#isLibGlobal(symbol)) {
			return (
				this.#library !== null &&
				this.#library.types.isDeprecatedExport(
					scope.string(scope.symbolField(symbol, V_NAME)),
				)
			);
		}

		const entry = this.#importedEntries.get(symbol);

		if (entry !== undefined) {
			const source = this.#sourceOf(this.#symbolFor(symbol));

			return (
				source !== null &&
				(source.types.reader.exportField(entry, EX_FLAGS) &
					EXF_DEPRECATED) !==
					0
			);
		}

		if (this.#deprecatedNodes.size === 0) {
			return false;
		}

		// Every block's declarations, for a name several blocks share.
		const others = this.#sharedSymbols.get(symbol);

		for (let i = 0; others !== undefined && i < others.length; i++) {
			if (!this.#findsDeprecated(others[i])) {
				return false;
			}
		}

		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		let overloaded = false;

		for (let i = 0; i < defs.length; i++) {
			overloaded ||=
				reader.kind(
					this.#nodeAt(scope.definitionField(defs[i], D_NODE)),
				) === N_TSDeclareFunction;
		}

		for (let i = 0; i < defs.length; i++) {
			const node = this.#nodeAt(scope.definitionField(defs[i], D_NODE));

			if (overloaded && reader.kind(node) === N_FunctionDeclaration) {
				continue;
			}

			/*
			 * The name must be the declaration's own: a parameter's
			 * declaration is the function it belongs to, and a name bound
			 * by a pattern is not what the comment is about.
			 */
			if (
				!this.#deprecatedNodes.has(node) ||
				reader.field(node, NODE_A) !==
					this.#nodeAt(scope.definitionField(defs[i], D_NAME))
			) {
				return false;
			}
		}

		return defs.length > 0;
	}

	/**
	 * Notes the name each call is made through, where the one signature
	 * the call goes through is marked `@deprecated`. A function some of
	 * whose overloads are deprecated is not deprecated as a name, and a
	 * call of it is a use of something deprecated only through one of
	 * those overloads.
	 * @returns Nothing.
	 */
	#noteDeprecatedCalls(): void {
		if (this.#deprecatedNodes.size === 0) {
			return;
		}

		const reader = this.#reader;
		const builder = this.#builder;
		const calls = builder.resolvedCalls();

		for (let i = 0; i < calls.length; i++) {
			const declared = builder.typeField(calls[i][1], TY_NODE);

			if (
				declared === 0 ||
				!this.#isDeprecatedSignature(this.#nodeAt(declared))
			) {
				continue;
			}

			// The name: the callee's own, or the property it is read by.
			let name = reader.field(this.#nodeAt(calls[i][0]), NODE_A);

			if (reader.kind(name) === N_MemberExpression) {
				if ((reader.flags(name) & NF_COMPUTED) !== 0) {
					continue;
				}

				name = reader.field(name, NODE_B);
			}

			if (reader.kind(name) === N_Identifier) {
				builder.addDeprecated(this.#handle(name));
			}
		}
	}

	/**
	 * Whether the declaration a signature was read from is marked
	 * `@deprecated`: the declaration itself, or the method whose function
	 * it is.
	 * @param node The node index the signature's record names.
	 * @returns `true` for a deprecated signature.
	 */
	#isDeprecatedSignature(node: number): boolean {
		if (this.#deprecatedNodes.has(node)) {
			return true;
		}

		const reader = this.#reader;

		for (const unit of this.#deprecatedNodes) {
			const kind = reader.kind(unit);

			if (
				(kind === N_MethodDefinition ||
					kind === N_TSAbstractMethodDefinition) &&
				reader.field(unit, NODE_B) === node
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Notes every reference to a deprecated symbol. The name a declaration
	 * writes is no use of it, initializer or not.
	 * @returns Nothing.
	 */
	#noteDeprecated(): void {
		const scope = this.#scope;
		const library = this.#library?.types ?? null;

		this.#noteDeprecatedCalls();

		if (
			this.#deprecatedNodes.size === 0 &&
			this.#importedEntries.size === 0 &&
			(library === null || !library.hasDeprecatedExports)
		) {
			return;
		}

		for (let i = 0; i < scope.referenceCount; i++) {
			const resolved = scope.referenceField(i, R_RESOLVED);
			const ident = scope.referenceField(i, R_IDENTIFIER);

			// What another block of the namespace around it exports.
			const shared =
				this.#sharedBlocks.length === 0
					? -1
					: this.#sharedExport(this.#nodeAt(ident), 0);

			if (shared !== -1) {
				if (this.#isDeprecatedSymbol(shared)) {
					this.#builder.addDeprecated(ident);
				}
			} else if (resolved === 0) {
				const name = scope.string(scope.referenceField(i, R_NAME));

				// A name nothing declares is the library's, if anything's.
				if (library !== null && library.isDeprecatedExport(name)) {
					this.#builder.addDeprecated(ident);
				} else if (this.#deprecatedNodes.size !== 0) {
					// Or a global of the file's own.
					const own = this.#ownGlobal(name);

					if (own !== -1 && this.#isDeprecatedSymbol(own)) {
						this.#builder.addDeprecated(ident);
					}
				}
			} else if (
				this.#isDeprecatedSymbol(this.#canonical[resolved - 1]) &&
				this.#symbolOfIdent.get(ident) !== this.#canonical[resolved - 1]
			) {
				this.#builder.addDeprecated(ident);
			}
		}
	}

	/**
	 * Marks the read under way with what a namespace's export is.
	 * @param exported The scope symbol ID the namespace exports, `-1` for
	 *      none.
	 * @param name The name it was read by.
	 * @returns Nothing.
	 */
	#markExport(exported: number, name: string): void {
		if (exported !== -1 && name === this.#markedName) {
			this.#memberMarks |= this.#isDeprecatedSymbol(exported)
				? MARK_DEPRECATED
				: MARK_PLAIN;
		}
	}

	/**
	 * A member entry's flags as they are written: with `TMF_DEPRECATED`
	 * where its declaration is deprecated, unless that was settled when
	 * its signatures were folded together.
	 * @param entry The entry.
	 * @returns The `TMF_*` flags.
	 */
	#settledFlags(entry: MemberEntry): number {
		if ((entry.flags & ENTRY_SETTLED) !== 0) {
			return entry.flags & ~ENTRY_SETTLED;
		}

		return entry.node !== 0 &&
			this.#deprecatedNodes.size > 0 &&
			this.#deprecatedNodes.has(this.#nodeAt(entry.node))
			? entry.flags | TMF_DEPRECATED
			: entry.flags;
	}

	//-------------------------------------------------------------------------
	// Shared plumbing
	//-------------------------------------------------------------------------

	/**
	 * The handle of a node.
	 * @param node The node index.
	 * @returns Its byte offset in the parse buffer.
	 */
	#handle(node: number): number {
		return typeNodeHandle(this.#reader, node);
	}

	/**
	 * Records a node's type when there is one to record.
	 * @param node The node index.
	 * @param type The type ID, `TYPE_NONE` to record nothing.
	 * @returns Nothing.
	 */
	#record(node: number, type: number): void {
		if (type !== TYPE_NONE) {
			this.#builder.addNodeType(this.#handle(node), type);
		}
	}

	/**
	 * Descends into every child of a node, in slot order.
	 * @param node The node index.
	 * @param visit The per-node visit to apply.
	 * @returns Nothing.
	 */
	#eachChild(node: number, visit: (child: number) => void): void {
		const reader = this.#reader;
		const kind = reader.kind(node);
		const base = kind * SLOT_COUNT;

		for (let slot = 0; slot < SLOT_COUNT; slot++) {
			const shape = SLOT_TABLE[base + slot];

			if (shape === SLOT_NODE) {
				const child = reader.field(node, NODE_A + slot);

				if (child !== 0) {
					visit(child);
				}
			} else if (shape === SLOT_LIST) {
				const list = reader.field(node, NODE_A + slot);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					const child = reader.listItem(list, i);

					if (child !== 0) {
						visit(child);
					}
				}
			}
		}
	}

	/**
	 * The scope symbol an identifier declares, or `-1`.
	 * @param ident The identifier node index.
	 * @returns The scope symbol ID, or `-1`.
	 */
	#declaredSymbol(ident: number): number {
		const symbol = this.#symbolOfIdent.get(this.#handle(ident));

		return symbol === undefined ? -1 : symbol;
	}

	/**
	 * Whether a symbol's first definition is a class's name.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for a class name.
	 */
	#isClassName(symbol: number): boolean {
		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		return (
			defs.length > 0 &&
			scope.definitionField(defs[0], D_TYPE) === this.#classCode
		);
	}

	/**
	 * Whether a symbol also has a value declaration — a function, class,
	 * enum, or variable a namespace of the same name merges with.
	 * @param symbol The scope symbol ID.
	 * @returns `true` when a value declaration shares the symbol.
	 */
	#mergesWithValue(symbol: number): boolean {
		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		for (let i = 0; i < defs.length; i++) {
			if (
				this.#valueMergeCodes.includes(
					scope.definitionField(defs[i], D_TYPE),
				)
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The scope symbol an identifier reference resolves to, or `-1`.
	 * @param ident The identifier node index.
	 * @param namespaceFlag `RF_VALUE` or `RF_TYPE`: which namespace to prefer.
	 * @returns The scope symbol ID, or `-1`.
	 */
	#resolvedSymbol(ident: number, namespaceFlag: number): number {
		const refs = this.#scope.referencesAtIdentifier(this.#handle(ident));
		let fallback = -1;

		// Another block of the namespace around it may export the name.
		if (this.#sharedBlocks.length !== 0 && refs.length !== 0) {
			const shared = this.#sharedExport(ident, namespaceFlag);

			if (shared !== -1) {
				return shared;
			}
		}

		for (let i = 0; i < refs.length; i++) {
			const resolved = this.#scope.referenceField(refs[i], R_RESOLVED);

			if (resolved === 0 || this.#isLibGlobal(resolved - 1)) {
				continue;
			}

			const flags = this.#scope.referenceField(refs[i], R_FLAGS);

			if ((flags & namespaceFlag) !== 0) {
				return this.#canonical[resolved - 1];
			}

			if (fallback === -1) {
				fallback = this.#canonical[resolved - 1];
			}
		}

		// A type the file's own `declare global` declares has no flow to it.
		return fallback === -1 &&
			namespaceFlag === RF_TYPE &&
			refs.length !== 0 &&
			this.#reader.kind(ident) === N_Identifier
			? this.#ownGlobal(this.#ast.name(ident))
			: fallback;
	}

	/**
	 * Whether an identifier reference resolves to nothing — a global.
	 * @param ident The identifier node index.
	 * @returns `true` when a reference exists and none of its records resolve.
	 */
	#isUnresolved(ident: number): boolean {
		const refs = this.#scope.referencesAtIdentifier(this.#handle(ident));

		if (
			refs.length === 0 ||
			(this.#sharedBlocks.length !== 0 &&
				this.#sharedExport(ident, 0) !== -1)
		) {
			return false;
		}

		for (let i = 0; i < refs.length; i++) {
			const resolved = this.#scope.referenceField(refs[i], R_RESOLVED);

			if (resolved !== 0 && !this.#isLibGlobal(resolved - 1)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether a scope symbol is a global the `lib` option declared. A
	 * reference to one is the standard library's, exactly as an unresolved
	 * reference to a well-known name is, so both read it as unresolved.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for a `lib` global.
	 */
	#isLibGlobal(symbol: number): boolean {
		return (this.#scope.symbolField(symbol, V_FLAGS) & VF_LIB_GLOBAL) !== 0;
	}

	/**
	 * Our symbol for a name the standard library declares.
	 * @param name The global's name.
	 * @returns The symbol ID.
	 */
	#libSymbol(name: string): number {
		return this.#builder.internSymbol(
			this.#builder.intern(name),
			TYO_LIB,
			0,
			0,
			0,
		);
	}

	/**
	 * Our symbol for a scope symbol, created on first use.
	 *
	 * A local declaration gets a `local` origin and its declaring node; an
	 * import binding gets the origin its module specifier implies — a
	 * `package` or a `file` — the imported name rather than the local alias,
	 * and the specifier itself, which is what lets a consumer match the
	 * symbol the way `TypeOrValueSpecifier` does.
	 * @param symbol The scope symbol ID.
	 * @returns Our symbol ID.
	 */
	#symbolFor(symbol: number): number {
		let id = this.#typeSymbolOf[symbol];

		if (id !== -1) {
			return id;
		}

		const scope = this.#scope;
		const builder = this.#builder;
		let name = builder.intern(
			scope.string(scope.symbolField(symbol, V_NAME)),
		);
		let origin = TYO_LOCAL;
		let specifier = 0;
		let decl = 0;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		if (defs.length > 0) {
			const def = defs[0];

			decl = scope.definitionField(def, D_NAME);

			if (
				scope.definitionField(def, D_TYPE) === this.#importCode &&
				!this.#isSourcePhase(scope.definitionField(def, D_PARENT))
			) {
				const from = this.#importSource(
					scope.definitionField(def, D_PARENT),
				);

				if (from !== null) {
					origin =
						from.startsWith(".") || from.startsWith("/")
							? TYO_FILE
							: TYO_PACKAGE;
					specifier = builder.intern(from) + 1;
				}

				name = this.#importedName(
					scope.definitionField(def, D_NODE),
					name,
					from,
				);
				decl = scope.definitionField(def, D_NODE);
			}
		}

		id = builder.internSymbol(name, origin, specifier, decl, symbol + 1);
		this.#typeSymbolOf[symbol] = id;

		return id;
	}

	/**
	 * Whether an import declaration is a source phase import.
	 *
	 * `import source x from "m"` binds the module's source object, not any
	 * of its exports, so its binding is neither the module's `default` nor
	 * anything else the module states a type for. The analysis knows nothing
	 * about it and treats it as the local it is.
	 * @param handle The handle of the `ImportDeclaration` node.
	 * @returns `true` when the handle names a source phase import.
	 */
	#isSourcePhase(handle: number): boolean {
		if (handle === 0) {
			return false;
		}

		const node = this.#nodeAt(handle);

		return (
			this.#reader.kind(node) === N_ImportDeclaration &&
			(this.#reader.flags(node) & IMPORT_PHASE_MASK) >>>
				IMPORT_PHASE_SHIFT ===
				IMPORT_PHASE_SOURCE
		);
	}

	/**
	 * The module specifier of an import declaration.
	 * @param handle The handle of the `ImportDeclaration` node.
	 * @returns The specifier text, or `null` when the handle is not one.
	 */
	#importSource(handle: number): string | null {
		if (handle === 0) {
			return null;
		}

		const node = this.#nodeAt(handle);

		if (this.#reader.kind(node) === N_TSImportEqualsDeclaration) {
			// `import x = require("m")`; `import x = A.B` names no module.
			const reference = this.#reader.field(node, NODE_B);

			return this.#reader.kind(reference) === N_TSExternalModuleReference
				? this.#ast.literalString(this.#reader.field(reference, NODE_A))
				: null;
		}

		if (this.#reader.kind(node) !== N_ImportDeclaration) {
			return null;
		}

		return this.#ast.literalString(this.#reader.field(node, NODE_B));
	}

	/**
	 * The name an import binding was exported under.
	 * @param handle The handle of the specifier node.
	 * @param fallback The local name's string ID.
	 * @param from The module's specifier, `null` when there is none.
	 * @returns The string ID of the imported name.
	 */
	#importedName(
		handle: number,
		fallback: number,
		from: string | null,
	): number {
		if (handle === 0) {
			return fallback;
		}

		const node = this.#nodeAt(handle);
		const kind = this.#reader.kind(node);

		if (kind === N_ImportSpecifier) {
			const imported = this.#reader.field(node, NODE_A);

			return this.#builder.intern(
				this.#reader.kind(imported) === N_Literal
					? this.#ast.literalString(imported)
					: this.#ast.name(imported),
			);
		}

		// A module that ends in `export =` has that for its default.
		if (kind === N_ImportDefaultSpecifier) {
			return this.#builder.intern(
				from !== null &&
					(this.#assignedExport(from) & ASSIGNED_DEFAULT) !== 0
					? EXPORT_ASSIGN
					: "default",
			);
		}

		// And is that, imported whole, where it is nothing to call.
		if (
			kind === N_ImportNamespaceSpecifier &&
			from !== null &&
			(this.#assignedExport(from) & ASSIGNED_WHOLE) !== 0
		) {
			return this.#builder.intern(EXPORT_ASSIGN);
		}

		// `import x = require("m")` binds what `export =` exports.
		if (
			kind === N_TSImportEqualsDeclaration &&
			this.#reader.kind(this.#reader.field(node, NODE_B)) ===
				N_TSExternalModuleReference
		) {
			return this.#builder.intern(EXPORT_ASSIGN);
		}

		return fallback;
	}

	/**
	 * How a module that ends in `export =` is imported by an `import`
	 * declaration. Its default import is what it assigns, with the
	 * checker's synthetic default or without: a program that compiles
	 * reads one thing either way, unless what is assigned has a member
	 * named `default`, which is then the default. An `import *` is what
	 * it assigns too, where that is nothing called or constructed — the
	 * checker gives one of those a type of its own under
	 * `esModuleInterop`.
	 * @param from The module's specifier.
	 * @returns `ASSIGNED_*` bits; `0` for a module with no `export =`,
	 *      one with a `default` of its own, and one whose assigned value
	 *      is a name whose members are not in hand.
	 */
	#assignedExport(from: string): number {
		const parts = this.#partsOf(from).parts;
		let found = 0;

		for (let i = 0; i < parts.length; i++) {
			if (parts[i].exportOf("default") !== -1) {
				return 0;
			}

			const entry = parts[i].exportOf(EXPORT_ASSIGN);

			if (entry === -1) {
				continue;
			}

			const reader = parts[i].reader;
			const value = reader.exportField(entry, EX_VALUE);
			const shape =
				value < TYPE_INTRINSIC_COUNT
					? 0
					: reader.typeField(value, TY_SHAPE);

			if (
				found !== 0 ||
				(shape & TYS_REFERENCE) !== 0 ||
				(value >= TYPE_INTRINSIC_COUNT &&
					parts[i].memberOf(value, "default") !== -1)
			) {
				return 0;
			}

			found =
				value >= TYPE_INTRINSIC_COUNT &&
				(shape &
					(TYS_FUNCTION |
						TYS_CONSTRUCTOR |
						TYS_OVERLOADED |
						TYS_CALLABLE)) ===
					0
					? ASSIGNED_DEFAULT | ASSIGNED_WHOLE
					: ASSIGNED_DEFAULT;
		}

		return found;
	}

	/**
	 * The node a handle names.
	 * @param handle The node's handle.
	 * @returns The node's index.
	 */
	#nodeAt(handle: number): number {
		const reader = this.#reader;

		return (handle / 4 - reader.nodesBase) / reader.nodeWords;
	}

	//-------------------------------------------------------------------------
	// Type construction helpers
	//-------------------------------------------------------------------------

	/**
	 * A record for a construct this analysis does not model.
	 * @param node The node index it came from.
	 * @returns The type ID.
	 */
	#deferred(node: number): number {
		return this.#builder.addType(
			TYF_UNKNOWN,
			TYS_DEFERRED,
			0,
			0,
			0,
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * An `Array<element>` reference, or a `ReadonlyArray<element>` one.
	 * @param element The element type ID.
	 * @param node The node index it came from.
	 * @param readonly Whether the array is a readonly one.
	 * @returns The type ID.
	 */
	#arrayType(element: number, node: number, readonly = false): number {
		return this.#builder.addType(
			TYF_OBJECT,
			readonly
				? TYS_REFERENCE | TYS_ARRAY | TYS_READONLY
				: TYS_REFERENCE | TYS_ARRAY,
			this.#libSymbol(readonly ? "ReadonlyArray" : "Array") + 1,
			this.#builder.poolList([element]),
			0,
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * A `Promise<value>` reference.
	 * @param value The resolved value's type ID.
	 * @param node The node index it came from.
	 * @returns The type ID.
	 */
	#promiseType(value: number, node: number): number {
		return this.#builder.addType(
			TYF_OBJECT,
			TYS_REFERENCE,
			this.#libSymbol("Promise") + 1,
			this.#builder.poolList([value]),
			0,
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * A union of already-built types: flattened one level, deduplicated,
	 * reduced, and collapsed when fewer than two constituents remain.
	 * `any` absorbs the whole union, `unknown` all of it but `any`, and
	 * `never` adds nothing to it — the keywords themselves, not a record
	 * that merely carries their flag, as a deferred type does. The
	 * union record's flags carry the OR of its constituents' flags, so
	 * classification stays a single word read.
	 *
	 * The reduction is the checker's literal reduction: a literal type is
	 * dropped when the union also holds the primitive it belongs to, so
	 * `string | "a"` is `string` and `boolean | true` is `boolean`. An enum
	 * member is a literal of its base too, so `E.A | number` is `number` —
	 * unless its value is computed, which the checker keeps — and an enum
	 * is the union of its members, so it gives way to the ones the primitive
	 * does not cover: all of it goes when none is left.
	 *
	 * A name for a local alias is read as what it names, as the checker
	 * reads one: with `type L = "a"`, `L | string` is `string` and
	 * `L | "b"` is `"a" | "b"`. A name for a union is reduced as its
	 * constituents, and written back as the name when all of them are
	 * left. Any other reference stays whatever it names.
	 * @param ids The constituent type IDs, in source order.
	 * @param node The node index the union came from, or `0`.
	 * @returns The type ID.
	 */
	#union(ids: number[], node: number): number {
		const builder = this.#builder;
		const flat: number[] = [];

		// Three words for each named union: the name, and its run in `flat`.
		const groups: number[] = [];

		for (let i = 0; i < ids.length; i++) {
			this.#spread(ids[i], flat, groups, INTERSECTION_NAME_DEPTH);
		}

		const distinct: number[] = [];

		// Which literal flags a primitive keyword in the union makes redundant.
		let covered = 0;
		let unknown = false;

		for (let i = 0; i < flat.length; i++) {
			const id = flat[i];

			// `any` absorbs every other constituent, `unknown` included.
			if (id === TYPE_ANY) {
				return TYPE_ANY;
			}

			// `never` has no value to add.
			if (id === TYPE_NEVER || distinct.indexOf(id) !== -1) {
				continue;
			}

			distinct.push(id);

			switch (id) {
				case TYPE_UNKNOWN:
					unknown = true;
					break;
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

		// `unknown` absorbs everything but `any`.
		if (unknown) {
			return TYPE_UNKNOWN;
		}

		if (this.#templates.size > 0) {
			this.#dropMatched(distinct);
		}

		let unique = distinct;

		if (covered !== 0) {
			unique = [];

			for (let i = 0; i < distinct.length; i++) {
				const flags = builder.typeField(distinct[i], TY_FLAGS);

				/*
				 * The flags word has to be one covered literal bit and
				 * nothing else: an intersection carrying its constituents'
				 * bits is not a plain literal.
				 */
				if ((flags & covered) !== 0 && (flags & ~covered) === 0) {
					continue;
				}

				const left = this.#enumRemainder(distinct[i], covered);

				if (left === null) {
					if (unique.indexOf(distinct[i]) === -1) {
						unique.push(distinct[i]);
					}

					continue;
				}

				for (let j = 0; j < left.length; j++) {
					if (unique.indexOf(left[j]) === -1) {
						unique.push(left[j]);
					}
				}
			}
		}

		this.#dropEqualNumbers(unique);

		if (groups.length > 0) {
			unique = this.#regroup(unique, flat, groups);
		}

		if (unique.length === 0) {
			return TYPE_NEVER;
		}

		if (unique.length === 1) {
			return unique[0];
		}

		let flags = TYF_UNION;

		for (let i = 0; i < unique.length; i++) {
			flags |= builder.typeField(unique[i], TY_FLAGS);
		}

		return builder.addType(
			flags,
			0,
			0,
			builder.poolList(unique),
			0,
			0,
			0,
			node === 0 ? 0 : this.#handle(node),
		);
	}

	/**
	 * Adds a union's constituent to the list it is reduced over: the
	 * constituents of a union in its place, and what a name for a local
	 * alias names in its place.
	 * @param id The constituent's type ID.
	 * @param flat The list, added to.
	 * @param groups The named unions spread so far, added to.
	 * @param depth How many more names to read through.
	 * @returns Nothing.
	 */
	#spread(id: number, flat: number[], groups: number[], depth: number): void {
		const builder = this.#builder;
		const behind = depth === 0 ? TYPE_NONE : this.#behindName(id);
		const type = behind === TYPE_NONE ? id : behind;

		if ((builder.typeField(type, TY_FLAGS) & TYF_UNION) === 0) {
			flat.push(type);

			return;
		}

		const pool = builder.typeField(type, TY_DATA0);
		const count = builder.poolCount(pool);
		const start = flat.length;

		for (let i = 0; i < count; i++) {
			this.#spread(
				builder.poolItem(pool, i),
				flat,
				groups,
				depth === 0 ? 0 : depth - 1,
			);
		}

		if (type !== id) {
			groups.push(id, start, flat.length);
		}
	}

	/**
	 * What a union reads a bare name for a local alias as: the literal, the
	 * keyword, the template literal type, or the union the alias is
	 * declared as, through any further such name.
	 * @param id The type ID.
	 * @returns The type ID behind the name; `TYPE_NONE` for a type that is
	 *      no such name, and for a name for anything else.
	 */
	#behindName(id: number): number {
		const builder = this.#builder;
		let type = id;

		for (let hop = 0; hop < INTERSECTION_NAME_DEPTH; hop++) {
			if (
				type < TYPE_INTRINSIC_COUNT ||
				builder.typeField(type, TY_SHAPE) !== TYS_REFERENCE ||
				builder.typeField(type, TY_DATA0) !== 0
			) {
				break;
			}

			// Every reference this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(type, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			if (target === 0) {
				return TYPE_NONE;
			}

			const declared = this.#declaredAhead(target - 1);

			// A generic alias's type may hold its parameters.
			if (
				declared === TYPE_NONE ||
				this.#aliasParameters(target - 1).length > 0
			) {
				return TYPE_NONE;
			}

			type = declared;
		}

		if (type === id) {
			return TYPE_NONE;
		}

		if (type < TYPE_INTRINSIC_COUNT) {
			return type;
		}

		const flags = builder.typeField(type, TY_FLAGS);

		if (builder.typeField(type, TY_SHAPE) !== 0) {
			return TYPE_NONE;
		}

		return (flags & TYF_UNION) !== 0 ||
			flags === TYF_STRING_LITERAL ||
			flags === TYF_NUMBER_LITERAL ||
			flags === TYF_BIGINT_LITERAL ||
			flags === TYF_TEMPLATE_LITERAL
			? type
			: TYPE_NONE;
	}

	/**
	 * Writes a reduced union's constituents back as the names they were
	 * spread from: a named union every constituent of which is left takes
	 * their place, the widest such name first.
	 * @param unique The reduced constituents.
	 * @param flat The list the union was reduced over.
	 * @param groups The named unions spread into it.
	 * @returns The constituents, names in place.
	 */
	#regroup(unique: number[], flat: number[], groups: number[]): number[] {
		const whole: number[] = [];

		for (let g = 0; g < groups.length; g += 3) {
			let kept = groups[g + 2] > groups[g + 1];

			for (let k = groups[g + 1]; k < groups[g + 2] && kept; k++) {
				kept = unique.indexOf(flat[k]) !== -1;
			}

			if (kept) {
				whole.push(g);
			}
		}

		if (whole.length === 0) {
			return unique;
		}

		const result: number[] = [];

		for (let i = 0; i < unique.length; i++) {
			let put = unique[i];
			let span = 0;

			for (let w = 0; w < whole.length; w++) {
				const start = groups[whole[w] + 1];
				const end = groups[whole[w] + 2];
				const at = flat.indexOf(unique[i], start);

				if (end - start > span && at !== -1 && at < end) {
					put = groups[whole[w]];
					span = end - start;
				}
			}

			if (result.indexOf(put) === -1) {
				result.push(put);
			}
		}

		return result;
	}

	/**
	 * An intersection of already-built types, reduced the way the checker
	 * reduces one. An intersection nested in it is flattened into it;
	 * `never` makes the whole `never` and `any` makes it `any`; `unknown`
	 * adds nothing and is dropped; and what is left is distributed over its
	 * unions and reduced (`#distribute()`).
	 *
	 * The flags of a record left an intersection are the OR of its
	 * constituents', as a union's are — but never `TYF_UNION`, which a
	 * union constituent carries: `(A | B) & C` left as written is an
	 * intersection, and a reader that tests the union bit first would walk
	 * its two parts as alternatives.
	 * @param written The constituent type IDs, in source order.
	 * @param node The `TSIntersectionType` node's index, `0` for an
	 *      intersection no node wrote.
	 * @param keepEmpty Whether `{}` stays beside a primitive, as it does
	 *      in the type written `string & {}`.
	 * @returns The type ID.
	 */
	#intersection(written: number[], node: number, keepEmpty: boolean): number {
		const builder = this.#builder;
		const parts: number[] = [];
		let any = false;

		for (let i = 0; i < written.length; i++) {
			const id = written[i];
			const flags = builder.typeField(id, TY_FLAGS);

			if ((flags & TYF_INTERSECTION) === 0 || (flags & TYF_UNION) !== 0) {
				parts.push(id);
				continue;
			}

			const pool = builder.typeField(id, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let j = 0; j < count; j++) {
				parts.push(builder.poolItem(pool, j));
			}
		}

		const known: number[] = [];

		for (let i = 0; i < parts.length; i++) {
			switch (parts[i]) {
				case TYPE_NEVER:
					return TYPE_NEVER;
				case TYPE_ANY:
					any = true;
					break;
				case TYPE_UNKNOWN:
					break;
				default:
					known.push(parts[i]);
					break;
			}
		}

		if (any) {
			return TYPE_ANY;
		}

		if (known.length === 0) {
			return TYPE_UNKNOWN;
		}

		if (known.length === 1) {
			return known[0];
		}

		const distributed = this.#distribute(known, node, keepEmpty);

		if (distributed !== TYPE_NONE) {
			return distributed;
		}

		let flags = TYF_INTERSECTION;

		for (let i = 0; i < known.length; i++) {
			flags |= builder.typeField(known[i], TY_FLAGS) & ~TYF_UNION;
		}

		return builder.addType(
			flags,
			0,
			0,
			builder.poolList(known),
			0,
			0,
			0,
			node === 0 ? 0 : this.#handle(node),
		);
	}

	/**
	 * Whether an intersection is one of the forms the checker leaves its
	 * `{}` in: exactly two types written, one of them the literal `{}`
	 * and the other `string`, `number`, `bigint`, or a template literal
	 * type — `string & {}`, the idiom for a string that is not widened
	 * away. The other type may be named through an alias; the `{}` may not.
	 * @param list The intersection's list of type nodes.
	 * @param parts The types those nodes convert to, in order.
	 * @returns `true` when `{}` is to stay beside the primitive.
	 */
	#keepsEmptyObject(list: number, parts: number[]): boolean {
		if (parts.length !== 2) {
			return false;
		}

		const reader = this.#reader;
		let other = TYPE_NONE;

		for (let i = 0; i < 2; i++) {
			const item = reader.listItem(list, i);

			if (
				reader.kind(item) === N_TSTypeLiteral &&
				reader.listSize(reader.field(item, NODE_A)) === 0
			) {
				other = parts[1 - i];
				break;
			}
		}

		if (other === TYPE_NONE) {
			return false;
		}

		other = this.#aliasedType(other);

		return (
			other === TYPE_STRING ||
			other === TYPE_NUMBER ||
			other === TYPE_BIGINT ||
			this.#builder.typeField(other, TY_FLAGS) === TYF_TEMPLATE_LITERAL
		);
	}

	/**
	 * An intersection distributed the way the checker distributes it over
	 * the unions among its constituents: `(A | B) & C` is the union of
	 * `A & C` and `B & C`. Each alternative is then reduced, so
	 * `(string | null) & {}` is `string` and `("a" | 1) & string` is `"a"`.
	 * With no union among them there is one alternative, the intersection
	 * itself, reduced the same way: `"a" & {}` is `"a"`.
	 *
	 * The alternatives multiply — two unions of four make sixteen — so past
	 * `INTERSECTION_ALTERNATIVES` the intersection is left as written,
	 * which claims less and is never wrong. So is one holding a type that
	 * is not evaluated, whose record carries the unknown flag.
	 * @param parts The intersection's constituent type IDs, in source order.
	 * @param node The `TSIntersectionType` node's index.
	 * @param keepEmpty Whether `{}` stays beside a primitive.
	 * @returns The type ID, `TYPE_NONE` to leave the intersection whole.
	 */
	#distribute(parts: number[], node: number, keepEmpty: boolean): number {
		const builder = this.#builder;
		const choices: number[][] = [];
		let total = 1;

		for (let i = 0; i < parts.length; i++) {
			const choice: number[] = [];

			if (
				!this.#alternativesOf(parts[i], INTERSECTION_NAME_DEPTH, choice)
			) {
				return TYPE_NONE;
			}

			total *= choice.length;

			if (total > INTERSECTION_ALTERNATIVES) {
				return TYPE_NONE;
			}

			choices.push(choice);
		}

		const alternatives: number[] = [];

		// The one alternative of an intersection with no union is its record.
		const handle = total === 1 && node !== 0 ? this.#handle(node) : 0;

		// The constituent sets already written, each sorted, as a key.
		const written: string[] = [];

		// The checker's order: the first union's constituents vary fastest.
		for (let n = 0; n < total; n++) {
			const picked: number[] = [];
			let rest = n;

			for (let i = 0; i < choices.length; i++) {
				picked.push(choices[i][rest % choices[i].length]);
				rest = Math.floor(rest / choices[i].length);
			}

			const reduced = this.#reduceIntersection(picked, keepEmpty);

			if (reduced === null) {
				continue;
			}

			if (reduced.length === 1) {
				alternatives.push(reduced[0]);
				continue;
			}

			// `A & B` and `B & A` are one type, written once.
			const key = reduced
				.slice()
				.sort((a, b) => a - b)
				.join(",");

			if (written.indexOf(key) !== -1) {
				continue;
			}

			written.push(key);

			let flags = TYF_INTERSECTION;

			for (let i = 0; i < reduced.length; i++) {
				flags |= builder.typeField(reduced[i], TY_FLAGS) & ~TYF_UNION;
			}

			alternatives.push(
				builder.addType(
					flags,
					0,
					0,
					builder.poolList(reduced),
					0,
					0,
					0,
					handle,
				),
			);
		}

		this.#collapseEnums(alternatives);

		return this.#union(alternatives, node);
	}

	/**
	 * Puts an enum back where a distributed intersection left every one of
	 * its members: all of an enum's members are the enum, and the checker
	 * names it so.
	 * @param ids The alternatives' type IDs, rewritten in place.
	 * @returns Nothing.
	 */
	#collapseEnums(ids: number[]): void {
		const builder = this.#builder;

		for (let i = 0; i < ids.length; i++) {
			const flags = builder.typeField(ids[i], TY_FLAGS);

			if (
				(flags & TYF_ENUM_LITERAL) === 0 ||
				(flags & (TYF_UNION | TYF_INTERSECTION)) !== 0
			) {
				continue;
			}

			const symbol = builder.typeField(ids[i], TY_SYMBOL);

			// Only an enum a reference can name is put back.
			if (builder.symbolField(symbol - 1, SY_TARGET) === 0) {
				continue;
			}

			const owner = builder.typeField(ids[i], TY_DATA1);
			const first = builder.typeField(owner, TY_MEMBER_FIRST);
			const count = builder.typeField(owner, TY_MEMBER_COUNT);
			let complete = true;

			for (let m = 0; m < count && complete; m++) {
				complete =
					ids.indexOf(builder.memberField(first + m, TM_TYPE)) !== -1;
			}

			if (!complete) {
				continue;
			}

			for (let j = ids.length - 1; j > i; j--) {
				const other = builder.typeField(ids[j], TY_FLAGS);

				if (
					(other & TYF_ENUM_LITERAL) !== 0 &&
					(other & (TYF_UNION | TYF_INTERSECTION)) === 0 &&
					builder.typeField(ids[j], TY_DATA1) === owner
				) {
					ids.splice(j, 1);
				}
			}

			ids[i] = builder.internType(
				TYF_OBJECT,
				TYS_REFERENCE,
				symbol,
				0,
				0,
			);
		}
	}

	/**
	 * The enum a type is: an enum type itself, or a bare reference to one.
	 * @param id The type ID.
	 * @returns The enum type's ID, `TYPE_NONE` for anything else.
	 */
	#enumBehind(id: number): number {
		const builder = this.#builder;

		if ((builder.typeField(id, TY_FLAGS) & TYF_ENUM) !== 0) {
			return id;
		}

		if (
			builder.typeField(id, TY_SHAPE) !== TYS_REFERENCE ||
			builder.typeField(id, TY_DATA0) !== 0
		) {
			return TYPE_NONE;
		}

		// A bare reference: every one this walk writes carries a symbol.
		const target = builder.symbolField(
			builder.typeField(id, TY_SYMBOL) - 1,
			SY_TARGET,
		);

		return target === 0 ? TYPE_NONE : this.#enumOf(target - 1);
	}

	/**
	 * The alternatives one constituent of an intersection stands for: a
	 * union's constituents, whether the union is written in place or behind
	 * a name that is an alias of one; the members of an enum that mixes
	 * strings and numbers; and otherwise the constituent alone. A generic
	 * alias of a union is read with its type arguments in its parameters'
	 * places, where the union holds them as constituents of their own.
	 * @param id The constituent's type ID.
	 * @param depth How many names remain to follow.
	 * @param into The alternatives, added to in order.
	 * @returns `false` when the constituent holds `any` or `unknown`.
	 */
	#alternativesOf(id: number, depth: number, into: number[]): boolean {
		const builder = this.#builder;
		const flags = builder.typeField(id, TY_FLAGS);

		if ((flags & (TYF_ANY | TYF_UNKNOWN)) !== 0) {
			return false;
		}

		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(id, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (
					!this.#alternativesOf(
						builder.poolItem(pool, i),
						depth,
						into,
					)
				) {
					return false;
				}
			}

			return true;
		}

		const behind = depth === 0 ? TYPE_NONE : this.#unionBehind(id);

		if (behind !== TYPE_NONE) {
			return this.#alternativesOf(behind, depth - 1, into);
		}

		const applied = depth === 0 ? null : this.#appliedAlias(id);

		if (applied !== null) {
			for (let i = 0; i < applied.length; i++) {
				if (!this.#alternativesOf(applied[i], depth - 1, into)) {
					return false;
				}
			}

			return true;
		}

		const members = this.#mixedEnumMembers(id);

		if (members !== null) {
			for (let i = 0; i < members.length; i++) {
				if (into.indexOf(members[i]) === -1) {
					into.push(members[i]);
				}
			}

			return true;
		}

		if (into.indexOf(id) === -1) {
			into.push(id);
		}

		return true;
	}

	/**
	 * The members of an enum that mixes strings and numbers, or stated
	 * values and computed ones, which an intersection has to take one by
	 * one: `M & number` is the numeric members and none of the others, and
	 * a computed member keeps `number` beside it where a stated one does
	 * not. An enum whose members share a base and are all stated is reduced
	 * whole, and one with a member a name from elsewhere initializes is not
	 * read at all.
	 * @param id The type ID: an enum type, or a bare reference to one.
	 * @returns The members' type IDs, or `null` for anything else.
	 */
	#mixedEnumMembers(id: number): number[] | null {
		const builder = this.#builder;
		let enumType = TYPE_NONE;

		if ((builder.typeField(id, TY_FLAGS) & TYF_ENUM) !== 0) {
			enumType = id;
		} else if (
			builder.typeField(id, TY_SHAPE) === TYS_REFERENCE &&
			builder.typeField(id, TY_DATA0) === 0
		) {
			// A bare reference: every one this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(id, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			if (target !== 0) {
				enumType = this.#enumOf(target - 1);
			}
		}

		if (enumType === TYPE_NONE) {
			return null;
		}

		const first = builder.typeField(enumType, TY_MEMBER_FIRST);
		const count = builder.typeField(enumType, TY_MEMBER_COUNT);
		const members: number[] = [];
		let mixed = false;

		for (let i = 0; i < count; i++) {
			const member = builder.memberField(first + i, TM_TYPE);

			if (this.#unknownEnumMembers.has(member)) {
				return null;
			}

			if (
				this.#computedEnumMembers.has(member) ||
				(i > 0 &&
					builder.typeField(member, TY_FLAGS) !==
						builder.typeField(members[0], TY_FLAGS))
			) {
				mixed = true;
			}

			members.push(member);
		}

		return mixed ? members : null;
	}

	/**
	 * The union, or the further name, that a bare reference to a local type
	 * alias stands for.
	 * @param id The type ID.
	 * @returns The declared type's ID when it is a union or another bare
	 *      reference; `TYPE_NONE` for anything else.
	 */
	#unionBehind(id: number): number {
		const builder = this.#builder;

		if (
			builder.typeField(id, TY_SHAPE) !== TYS_REFERENCE ||
			builder.typeField(id, TY_DATA0) !== 0
		) {
			return TYPE_NONE;
		}

		// Every reference this walk writes carries a symbol.
		const target = builder.symbolField(
			builder.typeField(id, TY_SYMBOL) - 1,
			SY_TARGET,
		);

		if (target === 0) {
			return TYPE_NONE;
		}

		const declared = this.#declaredAhead(target - 1);

		// A generic alias's union may hold its parameters.
		if (
			declared === TYPE_NONE ||
			this.#aliasParameters(target - 1).length > 0
		) {
			return TYPE_NONE;
		}

		return (builder.typeField(declared, TY_FLAGS) & TYF_UNION) !== 0 ||
			(builder.typeField(declared, TY_SHAPE) === TYS_REFERENCE &&
				builder.typeField(declared, TY_DATA0) === 0)
			? declared
			: TYPE_NONE;
	}

	/**
	 * The constituents a reference to a generic alias stands for, each type
	 * argument written where the alias's union names the parameter:
	 * `G<string>` with `type G<T> = T | null` is `string` and `null`. A
	 * parameter left without an argument takes its default.
	 *
	 * Only a parameter that is a constituent of its own is replaced. Type
	 * arguments are not substituted into a type, so a union that holds a
	 * parameter any deeper — `T[] | null` — is not read this way, and
	 * neither is one holding anything not plainly free of them.
	 * @param id The type ID.
	 * @returns The constituents' type IDs; `null` when the type is no such
	 *      reference, or the alias cannot be read this way.
	 */
	#appliedAlias(id: number): number[] | null {
		const builder = this.#builder;
		const args = builder.typeField(id, TY_DATA0);

		if (builder.typeField(id, TY_SHAPE) !== TYS_REFERENCE) {
			return null;
		}

		// Every reference this walk writes carries a symbol.
		const target = builder.symbolField(
			builder.typeField(id, TY_SYMBOL) - 1,
			SY_TARGET,
		);

		if (target === 0) {
			return null;
		}

		const declared = this.#declaredAhead(target - 1);

		if (declared === TYPE_NONE) {
			return null;
		}

		const parameters = this.#aliasParameters(target - 1);

		if (parameters.length === 0) {
			return null;
		}

		const flags = builder.typeField(declared, TY_FLAGS);
		let parts: number[];

		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(declared, TY_DATA0);
			const count = builder.poolCount(pool);

			parts = [];

			for (let i = 0; i < count; i++) {
				parts.push(builder.poolItem(pool, i));
			}
		} else if (parameters.indexOf(declared) !== -1) {
			// `type Id<T> = T`.
			parts = [declared];
		} else {
			return null;
		}

		// Written bare, every parameter takes its default.
		const given = args === 0 ? 0 : builder.poolCount(args);

		// What stands in each parameter's place: its argument or default.
		const values: number[] = [];

		for (let i = 0; i < parameters.length; i++) {
			let value =
				i < given
					? builder.poolItem(args, i)
					: builder.typeField(parameters[i], TY_DATA1);

			if (i >= given) {
				// A default may name a parameter before it: `U = T`.
				const earlier = parameters.indexOf(value);

				if (earlier !== -1) {
					value = earlier < i ? values[earlier] : TYPE_NONE;
				} else if (value !== TYPE_NONE && !this.#isClosedType(value)) {
					value = TYPE_NONE;
				}
			}

			values.push(value);
		}

		for (let i = 0; i < parts.length; i++) {
			const at = parameters.indexOf(parts[i]);

			if (at !== -1) {
				if (values[at] === TYPE_NONE) {
					return null;
				}

				parts[i] = values[at];
			} else if (!this.#isClosedType(parts[i])) {
				return null;
			}
		}

		return parts;
	}

	/**
	 * The type parameters a local type alias declares, in order.
	 * @param symbol The alias's scope symbol ID.
	 * @returns The parameters' type IDs; empty when the symbol is no generic
	 *      alias.
	 */
	#aliasParameters(symbol: number): number[] {
		const imported = this.#importedAliases.get(symbol);

		if (imported !== undefined) {
			return imported;
		}

		const scope = this.#scope;
		const reader = this.#reader;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		for (let i = 0; i < defs.length; i++) {
			if (scope.definitionField(defs[i], D_TYPE) !== this.#typeCode) {
				continue;
			}

			const node = this.#nodeAt(scope.definitionField(defs[i], D_NODE));

			if (reader.kind(node) !== N_TSTypeAliasDeclaration) {
				continue;
			}

			return this.#parameterTypes(reader.field(node, NODE_C));
		}

		return [];
	}

	/**
	 * Whether a type plainly mentions no type parameter: a keyword, a
	 * literal, an enum or one of its members, or a name with no type
	 * arguments. Anything with a structure of its own — an object, an
	 * array, a function, a reference with arguments — could hold one.
	 * @param id The type ID.
	 * @returns `true` for a type known to be free of type parameters.
	 */
	#isClosedType(id: number): boolean {
		if (id < TYPE_INTRINSIC_COUNT) {
			return true;
		}

		const builder = this.#builder;
		const flags = builder.typeField(id, TY_FLAGS);

		if (
			flags === TYF_STRING_LITERAL ||
			flags === TYF_NUMBER_LITERAL ||
			flags === TYF_BIGINT_LITERAL ||
			(flags & (TYF_ENUM | TYF_ENUM_LITERAL)) !== 0
		) {
			return true;
		}

		return (
			flags === TYF_OBJECT &&
			builder.typeField(id, TY_SHAPE) === TYS_REFERENCE &&
			builder.typeField(id, TY_DATA0) === 0
		);
	}

	/**
	 * One alternative of a distributed intersection, reduced the way the
	 * checker reduces it. Only what the constituents themselves settle is
	 * reduced: two different primitives, or two different literals of one,
	 * have no value in common; a literal narrows the primitive it belongs
	 * to; `null` and `undefined` are no object; and `{}` adds nothing to
	 * a primitive or an object. The `object` keyword is kept beside an
	 * object, as the checker keeps it. A name is reduced by what it
	 * declares, where that is already known, and otherwise left standing
	 * beside whatever it is intersected with.
	 * @param ids The alternative's constituent type IDs, none of them unions.
	 * @param keepEmpty Whether `{}` stays beside a primitive.
	 * @returns The constituents that remain, in order; `null` when the
	 *      alternative is `never`.
	 */
	#reduceIntersection(ids: number[], keepEmpty: boolean): number[] | null {
		const builder = this.#builder;
		const kept: number[] = [];
		const kinds: number[] = [];
		let base = 0;
		let narrowed = false;
		let hasKeyword = false;
		let hasEmpty = false;
		let hasObject = false;
		let hasNonPrimitive = false;

		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];

			if (id === TYPE_NEVER) {
				return null;
			}

			if (kept.indexOf(id) !== -1) {
				continue;
			}

			const kind = this.#intersectionKind(id, INTERSECTION_NAME_DEPTH);
			const itsBase = kind >>> IK_BASE_SHIFT;

			if (itsBase !== 0) {
				// Two different primitives share no value.
				if (base !== 0 && base !== itsBase) {
					return null;
				}

				base = itsBase;
			}

			switch (kind & IK_MASK) {
				case IK_UNIT:
					for (let j = 0; j < kept.length; j++) {
						// No literal is an enum member, whatever its value.
						if (
							(kinds[j] & IK_MASK) === IK_MEMBER ||
							(kinds[j] & IK_MASK) === IK_ENUM
						) {
							return null;
						}

						if ((kinds[j] & IK_MASK) === IK_UNIT) {
							const same = this.#sameUnit(kept[j], id);

							if (same === UNIT_DIFFERENT) {
								return null;
							}

							if (same === UNIT_SAME) {
								// A second spelling of a value already kept.
								kinds.push(-1);
								break;
							}
						}
					}

					narrowed = true;
					break;
				case IK_MEMBER: {
					const owner = builder.typeField(id, TY_DATA1);

					for (let j = 0; j < kept.length; j++) {
						const other = kinds[j] & IK_MASK;

						if (other === IK_UNIT) {
							return null;
						}

						if (other === IK_MEMBER) {
							/*
							 * Members of two enums share no value, and neither
							 * do two of one enum whose values are both known:
							 * with one value they would be one type.
							 */
							if (
								builder.typeField(kept[j], TY_DATA1) !==
									owner ||
								(this.#enumMemberValues.has(kept[j]) &&
									this.#enumMemberValues.has(id))
							) {
								return null;
							}
						} else if (other === IK_ENUM) {
							if (this.#enumBehind(kept[j]) !== owner) {
								return null;
							}

							// The member narrows its own enum.
							kinds[j] = IK_DROPPED;
						}
					}

					narrowed = true;
					break;
				}

				case IK_ENUM: {
					const owner = this.#enumBehind(id);

					for (let j = 0; j < kept.length; j++) {
						const other = kinds[j] & IK_MASK;

						if (other === IK_UNIT) {
							return null;
						}

						if (other !== IK_MEMBER && other !== IK_ENUM) {
							continue;
						}

						if (
							(other === IK_MEMBER
								? builder.typeField(kept[j], TY_DATA1)
								: this.#enumBehind(kept[j])) !== owner
						) {
							return null;
						}

						// One of its members, or the enum under another name.
						kinds.push(-1);
						break;
					}

					narrowed = true;
					break;
				}

				case IK_KEYWORD:
					// A second name for a primitive already kept.
					if (hasKeyword) {
						kinds.push(-1);
					}

					hasKeyword = true;
					break;
				case IK_NARROW:
					narrowed = true;
					break;
				case IK_EMPTY:
					// A second `{}` beside one already kept.
					if (hasEmpty) {
						kinds.push(-1);
					}

					hasEmpty = true;
					break;
				case IK_OBJECT:
					hasObject = true;
					break;
				case IK_NON_PRIMITIVE:
					hasNonPrimitive = true;
					break;
				default:
					break;
			}

			if (kinds.length > kept.length) {
				kinds.pop();
				continue;
			}

			kept.push(id);
			kinds.push(kind);
		}

		/*
		 * A string literal beside a template literal type is the literal
		 * when the template matches it, and nothing when it does not.
		 */
		if (base === IB_STRING && this.#templates.size > 0) {
			for (let i = 0; i < kept.length; i++) {
				const literal = this.#aliasedType(kept[i]);

				if (
					(kinds[i] & IK_MASK) !== IK_UNIT ||
					builder.typeField(literal, TY_FLAGS) !== TYF_STRING_LITERAL
				) {
					continue;
				}

				const text = builder.stringAt(
					builder.typeField(literal, TY_DATA0),
				);

				for (let j = 0; j < kept.length; j++) {
					const template = this.#aliasedType(kept[j]);

					if (
						(kinds[j] & IK_MASK) !== IK_NARROW ||
						builder.typeField(template, TY_FLAGS) !==
							TYF_TEMPLATE_LITERAL
					) {
						continue;
					}

					const match = this.#templateMatch(template, text);

					if (match === UNIT_DIFFERENT) {
						return null;
					}

					if (match === UNIT_SAME) {
						kinds[j] = IK_DROPPED;
					}
				}
			}
		}

		if (base !== 0) {
			const nullish = base === IB_NULL || base === IB_UNDEFINED;

			// A primitive is no object, and a nullish one not even `{}`.
			if (hasNonPrimitive || (nullish && (hasEmpty || hasObject))) {
				return null;
			}
		}

		const reduced: number[] = [];

		for (let i = 0; i < kept.length; i++) {
			const kind = kinds[i] & IK_MASK;

			if (
				kind === IK_DROPPED ||
				// `string & "a"` is `"a"`.
				(kind === IK_KEYWORD && narrowed) ||
				// `{}` adds nothing to a primitive or to an object.
				(kind === IK_EMPTY &&
					!keepEmpty &&
					(base !== 0 || hasObject || hasNonPrimitive))
			) {
				continue;
			}

			reduced.push(kept[i]);
		}

		return reduced;
	}

	/**
	 * What a constituent of an intersection is, for reducing it: which
	 * primitive it belongs to, and whether it is the primitive itself, one
	 * value of it, or a narrower type whose values are not known here.
	 * @param id The constituent's type ID.
	 * @param depth How many names remain to follow.
	 * @returns One of the `IK_*` kinds, with an `IB_*` base above
	 *      `IK_BASE_SHIFT` for a primitive.
	 */
	#intersectionKind(id: number, depth: number): number {
		switch (id) {
			case TYPE_STRING:
				return IK_KEYWORD | (IB_STRING << IK_BASE_SHIFT);
			case TYPE_NUMBER:
				return IK_KEYWORD | (IB_NUMBER << IK_BASE_SHIFT);
			case TYPE_BIGINT:
				return IK_KEYWORD | (IB_BIGINT << IK_BASE_SHIFT);
			case TYPE_BOOLEAN:
				return IK_KEYWORD | (IB_BOOLEAN << IK_BASE_SHIFT);
			case TYPE_SYMBOL:
				return IK_KEYWORD | (IB_SYMBOL << IK_BASE_SHIFT);
			case TYPE_TRUE:
			case TYPE_FALSE:
				return IK_UNIT | (IB_BOOLEAN << IK_BASE_SHIFT);
			case TYPE_NULL:
				return IK_UNIT | (IB_NULL << IK_BASE_SHIFT);
			case TYPE_UNDEFINED:
				return IK_UNIT | (IB_UNDEFINED << IK_BASE_SHIFT);
			case TYPE_OBJECT:
				return IK_NON_PRIMITIVE;
			default:
				break;
		}

		// `void` and the rest: nothing is reduced against them.
		if (id < TYPE_INTRINSIC_COUNT) {
			return IK_OPAQUE;
		}

		const builder = this.#builder;
		const flags = builder.typeField(id, TY_FLAGS);

		switch (flags) {
			case TYF_STRING_LITERAL:
				return IK_UNIT | (IB_STRING << IK_BASE_SHIFT);
			case TYF_NUMBER_LITERAL:
				return IK_UNIT | (IB_NUMBER << IK_BASE_SHIFT);
			case TYF_BIGINT_LITERAL:
				return IK_UNIT | (IB_BIGINT << IK_BASE_SHIFT);
			case TYF_TEMPLATE_LITERAL:
				return IK_NARROW | (IB_STRING << IK_BASE_SHIFT);
			case TYF_STRING_LITERAL | TYF_ENUM_LITERAL:
				return IK_MEMBER | (IB_STRING << IK_BASE_SHIFT);
			case TYF_NUMBER_LITERAL | TYF_ENUM_LITERAL:
				// A member a name from elsewhere initializes may be a string.
				if (this.#unknownEnumMembers.has(id)) {
					return IK_OPAQUE;
				}

				/*
				 * A computed member is a number the checker cannot name: it
				 * shares no value with a string, and `number` stays beside
				 * it rather than giving way to it.
				 */
				return this.#computedEnumMembers.has(id)
					? IK_OPAQUE | (IB_NUMBER << IK_BASE_SHIFT)
					: IK_MEMBER | (IB_NUMBER << IK_BASE_SHIFT);
			case TYF_OBJECT:
				break;
			default:
				return IK_OPAQUE;
		}

		const shape = builder.typeField(id, TY_SHAPE);

		if ((shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0) {
			return IK_OPAQUE;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			return (shape & TYS_ARRAY) !== 0
				? IK_OBJECT
				: this.#namedKind(id, depth);
		}

		if (
			(shape &
				(TYS_CLASS |
					TYS_INTERFACE |
					TYS_TUPLE |
					TYS_FUNCTION |
					TYS_CONSTRUCTOR |
					TYS_OVERLOADED |
					TYS_CALLABLE)) !==
			0
		) {
			return IK_OBJECT;
		}

		if ((shape & TYS_ANONYMOUS) === 0) {
			return IK_OPAQUE;
		}

		return shape === TYS_ANONYMOUS &&
			builder.typeField(id, TY_MEMBER_COUNT) === 0
			? IK_EMPTY
			: IK_OBJECT;
	}

	/**
	 * What a reference to a local name is, for reducing an intersection: an
	 * interface or a class is an object, an enum is narrower than the base
	 * its members share, and an alias is whatever it is an alias of.
	 *
	 * The reference stays the constituent — its target is not written in
	 * its place — and a name for one value, `type L = "a"`, is compared by
	 * that value all the same. A name
	 * declared further down the file than the intersection is read all the
	 * same: an alias and an enum are declared on the spot, and an interface
	 * or a class is known for an object from the scope analysis.
	 * @param id The reference's type ID.
	 * @param depth How many names remain to follow.
	 * @returns One of the `IK_*` kinds.
	 */
	#namedKind(id: number, depth: number): number {
		const builder = this.#builder;

		// Every reference this walk writes carries a symbol.
		const target = builder.symbolField(
			builder.typeField(id, TY_SYMBOL) - 1,
			SY_TARGET,
		);

		if (target === 0 || depth === 0) {
			return IK_OPAQUE;
		}

		const enumType = this.#enumOf(target - 1);

		if (enumType !== TYPE_NONE) {
			const first = builder.typeField(enumType, TY_MEMBER_FIRST);
			const count = builder.typeField(enumType, TY_MEMBER_COUNT);
			let kind = IK_OPAQUE;

			for (let i = 0; i < count; i++) {
				const member = this.#intersectionKind(
					builder.memberField(first + i, TM_TYPE),
					depth - 1,
				);

				// A computed member, or one of another base than the rest.
				if (
					(member & IK_MASK) !== IK_MEMBER ||
					(i > 0 && member !== kind)
				) {
					return IK_OPAQUE;
				}

				kind = member;
			}

			return kind === IK_OPAQUE
				? IK_OPAQUE
				: IK_ENUM | ((kind >>> IK_BASE_SHIFT) << IK_BASE_SHIFT);
		}

		const declared = this.#declaredAhead(target - 1);

		if (declared === TYPE_NONE) {
			return this.#declaresObject(target - 1) ? IK_OBJECT : IK_OPAQUE;
		}

		return this.#intersectionKind(declared, depth - 1);
	}

	/**
	 * The type a chain of bare references to local aliases ends at, for
	 * comparing a name for one literal — `type L = "a"` — by its value.
	 * @param id The type ID.
	 * @returns The first type that is not such a reference.
	 */
	#aliasedType(id: number): number {
		const builder = this.#builder;

		for (let hop = 0; hop < INTERSECTION_NAME_DEPTH; hop++) {
			if (
				id < TYPE_INTRINSIC_COUNT ||
				builder.typeField(id, TY_SHAPE) !== TYS_REFERENCE
			) {
				break;
			}

			// With arguments, only a generic alias is read through.
			if (builder.typeField(id, TY_DATA0) !== 0) {
				const applied = builder.typeField(id, TY_DATA1);

				if (applied === TYPE_NONE) {
					break;
				}

				id = applied;
				continue;
			}

			// Every reference this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(id, TY_SYMBOL) - 1,
				SY_TARGET,
			);
			const declared =
				target === 0 ? TYPE_NONE : builder.declaredType(target - 1);

			if (declared === TYPE_NONE) {
				break;
			}

			id = declared;
		}

		return id;
	}

	/**
	 * Whether two literal types of one primitive are one value, each read
	 * through any name it is written as. Two IDs that differ settle it for a
	 * string or a boolean; a number or a bigint may be one value spelled
	 * twice.
	 * @param a One literal's type ID.
	 * @param b The other's.
	 * @returns `UNIT_SAME`, `UNIT_DIFFERENT`, or `UNIT_UNKNOWN` for a
	 *      spelling that is not one literal.
	 */
	#sameUnit(a: number, b: number): number {
		const builder = this.#builder;

		a = this.#aliasedType(a);
		b = this.#aliasedType(b);

		if (a === b) {
			return UNIT_SAME;
		}

		const flags = builder.typeField(a, TY_FLAGS);

		if (flags === TYF_NUMBER_LITERAL) {
			const left = numericLiteralValue(
				builder.stringAt(builder.typeField(a, TY_DATA0)),
			);
			const right = numericLiteralValue(
				builder.stringAt(builder.typeField(b, TY_DATA0)),
			);

			if (Number.isNaN(left) || Number.isNaN(right)) {
				return UNIT_UNKNOWN;
			}

			return left === right ? UNIT_SAME : UNIT_DIFFERENT;
		}

		if (flags === TYF_BIGINT_LITERAL) {
			const left = bigintLiteralValue(
				builder.stringAt(builder.typeField(a, TY_DATA0)),
			);
			const right = bigintLiteralValue(
				builder.stringAt(builder.typeField(b, TY_DATA0)),
			);

			if (left === null || right === null) {
				return UNIT_UNKNOWN;
			}

			return left === right ? UNIT_SAME : UNIT_DIFFERENT;
		}

		return UNIT_DIFFERENT;
	}

	/**
	 * What is left of a union constituent that is an enum member, or a whole
	 * enum, once the union's own `number` or `string` has covered what it
	 * can: nothing of a covered member, and of an enum the members that are
	 * not covered.
	 * @param id The constituent's type ID.
	 * @param covered The literal flags the union's primitives cover.
	 * @returns The type IDs that take the constituent's place, or `null`
	 *      when it stays as it is.
	 */
	#enumRemainder(id: number, covered: number): number[] | null {
		const builder = this.#builder;
		const flags = builder.typeField(id, TY_FLAGS);

		if ((flags & TYF_ENUM_LITERAL) !== 0) {
			return this.#isCoveredMember(id, covered) ? [] : null;
		}

		let enumType = TYPE_NONE;

		if ((flags & TYF_ENUM) !== 0) {
			enumType = id;
		} else if (
			builder.typeField(id, TY_SHAPE) === TYS_REFERENCE &&
			builder.typeField(id, TY_DATA0) === 0
		) {
			// A bare reference: every one this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(id, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			if (target !== 0) {
				enumType = this.#enumOf(target - 1);
			}
		}

		if (enumType === TYPE_NONE) {
			return null;
		}

		const first = builder.typeField(enumType, TY_MEMBER_FIRST);
		const count = builder.typeField(enumType, TY_MEMBER_COUNT);
		const left: number[] = [];

		for (let i = 0; i < count; i++) {
			const member = builder.memberField(first + i, TM_TYPE);

			if (!this.#isCoveredMember(member, covered)) {
				left.push(member);
			}
		}

		// With no member covered the enum stays one constituent.
		return left.length === count ? null : left;
	}

	/**
	 * Whether an enum member type is a literal of a primitive a union holds.
	 * @param id The enum member's type ID.
	 * @param covered The literal flags the union's primitives cover.
	 * @returns `true` for a member whose stated value the primitive covers.
	 */
	#isCoveredMember(id: number, covered: number): boolean {
		return (
			(this.#builder.typeField(id, TY_FLAGS) &
				~TYF_ENUM_LITERAL &
				covered) !==
				0 && !this.#computedEnumMembers.has(id)
		);
	}

	/**
	 * The enum type a scope symbol declares, declaring it first when the
	 * declaration pass has not reached it yet: an enum is complete from its
	 * own syntax, so a use ahead of the declaration can still read it.
	 * @param symbol The scope symbol ID.
	 * @returns The enum type's ID, `TYPE_NONE` when the symbol is no enum.
	 */
	#enumOf(symbol: number): number {
		const builder = this.#builder;

		if (builder.declaredType(symbol) === TYPE_NONE) {
			const scope = this.#scope;
			const defs = scope.listItems(
				scope.symbolField(symbol, V_DEFINITIONS),
			);

			for (let i = 0; i < defs.length; i++) {
				if (scope.definitionField(defs[i], D_TYPE) === this.#enumCode) {
					this.#enumType(
						this.#nodeAt(scope.definitionField(defs[i], D_NODE)),
					);
				}
			}
		}

		const declared = builder.declaredType(symbol);

		return declared !== TYPE_NONE &&
			(builder.typeField(declared, TY_FLAGS) & TYF_ENUM) !== 0
			? declared
			: TYPE_NONE;
	}

	/**
	 * Drops, in place, every number or bigint literal that spells the value
	 * of one before it: `0x10 | 16` is one type to the checker, which keeps
	 * numbers by value, and two records here, which keep them by source
	 * text. `0x10n | 16n` is the same story.
	 * @param ids The constituent type IDs, deduplicated by ID.
	 * @returns Nothing.
	 */
	#dropEqualNumbers(ids: number[]): void {
		const builder = this.#builder;
		let values: number[] | null = null;
		let bigints: bigint[] | null = null;
		let kept = 0;

		for (let i = 0; i < ids.length; i++) {
			const id = ids[i];
			const flags = builder.typeField(id, TY_FLAGS);

			if (flags === TYF_BIGINT_LITERAL) {
				const value = bigintLiteralValue(
					builder.stringAt(builder.typeField(id, TY_DATA0)),
				);

				if (value !== null) {
					if (bigints === null) {
						bigints = [value];
					} else if (bigints.indexOf(value) !== -1) {
						continue;
					} else {
						bigints.push(value);
					}
				}
			}

			// An enum member carries the bit too, and its text is its name.
			if (flags === TYF_NUMBER_LITERAL) {
				const value = numericLiteralValue(
					builder.stringAt(builder.typeField(id, TY_DATA0)),
				);

				if (values === null) {
					values = [value];
				} else if (values.indexOf(value) !== -1) {
					continue;
				} else {
					values.push(value);
				}
			}

			ids[kept++] = id;
		}

		ids.length = kept;
	}

	/**
	 * A literal type widened to its base, for a mutable binding.
	 * @param type The type ID.
	 * @returns The widened type ID.
	 */
	#widen(type: number): number {
		const flags = this.#builder.typeField(type, TY_FLAGS);

		/*
		 * A union first: its flags word carries the OR of its constituents,
		 * so testing the literal bits before decomposing would widen a mixed
		 * `1 | "x"` to whichever base happened to be checked first.
		 */
		if ((flags & TYF_UNION) !== 0) {
			const pool = this.#builder.typeField(type, TY_DATA0);
			const count = this.#builder.poolCount(pool);
			const widened: number[] = [];

			for (let i = 0; i < count; i++) {
				widened.push(this.#widen(this.#builder.poolItem(pool, i)));
			}

			return this.#union(widened, 0);
		}

		/*
		 * An intersection carries its constituents' literal bits as well,
		 * and is no literal: `"a" & Brand` is what the program wrote.
		 */
		if ((flags & TYF_INTERSECTION) !== 0) {
			return type;
		}

		if ((flags & TYF_ENUM_LITERAL) !== 0) {
			return this.#builder.typeField(type, TY_DATA1);
		}

		// One symbol of its own is a `symbol` wherever else it is kept.
		if (flags === TYF_UNIQUE_SYMBOL) {
			return TYPE_SYMBOL;
		}

		if ((flags & (TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL)) !== 0) {
			return TYPE_STRING;
		}

		if ((flags & TYF_NUMBER_LITERAL) !== 0) {
			return TYPE_NUMBER;
		}

		if (type === TYPE_TRUE || type === TYPE_FALSE) {
			return TYPE_BOOLEAN;
		}

		if ((flags & TYF_BIGINT_LITERAL) !== 0) {
			return TYPE_BIGINT;
		}

		return type;
	}

	/**
	 * Whether a type is a `Promise` or `PromiseLike` reference from the
	 * standard library — the provenance-checked reading of "is a promise".
	 * @param type The type ID.
	 * @returns `true` for a library promise reference.
	 */
	#isPromiseReference(type: number): boolean {
		const builder = this.#builder;

		if ((builder.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0) {
			return false;
		}

		// Every reference this walk writes carries a symbol.
		const symbol = builder.typeField(type, TY_SYMBOL);

		if (builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB) {
			return false;
		}

		const name = builder.symbolField(symbol - 1, SY_NAME);

		return (
			name === builder.stringId("Promise") ||
			name === builder.stringId("PromiseLike")
		);
	}

	/**
	 * The type `await` produces from an operand's type.
	 * @param type The operand's type ID.
	 * @param node The `AwaitExpression` node index.
	 * @returns The awaited type ID.
	 */
	#awaited(type: number, node: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const builder = this.#builder;

		// An alias is awaited as the type it names.
		const named = this.#aliasedType(type);
		const flags = builder.typeField(named, TY_FLAGS);

		if ((flags & (TYF_ANY | TYF_UNKNOWN)) !== 0) {
			return type;
		}

		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(named, TY_DATA0);
			const count = builder.poolCount(pool);
			const parts: number[] = [];
			let changed = false;

			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);
				const awaited = this.#awaited(part, node);

				// One constituent awaited through a `then` leaves no answer.
				if (awaited === TYPE_NONE) {
					return TYPE_NONE;
				}

				changed ||= awaited !== part;
				parts.push(awaited);
			}

			// A name for a union with nothing to await stays the name.
			return named !== type && !changed ? type : this.#union(parts, node);
		}

		if (this.#isPromiseReference(named)) {
			const pool = builder.typeField(named, TY_DATA0);

			return builder.poolCount(pool) > 0
				? builder.poolItem(pool, 0)
				: TYPE_UNKNOWN;
		}

		/*
		 * An object with a `then`, its own or one it inherits — a class
		 * that extends `Promise` — is awaited through it, which is the
		 * checker's to read.
		 */
		if (
			(flags & TYF_OBJECT) !== 0 &&
			this.#memberType(type, "then", MEMBER_LOOKUP_DEPTH) !== TYPE_NONE
		) {
			return TYPE_NONE;
		}

		return type;
	}

	/**
	 * Whether a type is the standard library's `Awaited` applied to a
	 * type: the name a library signature writes for what a value resolves
	 * to, left unevaluated until its argument is known.
	 * @param type The type ID, a reference.
	 * @returns `true` for a reference to the library's `Awaited`.
	 */
	#isAwaitedReference(type: number): boolean {
		const builder = this.#builder;
		const symbol = builder.typeField(type, TY_SYMBOL);

		return (
			symbol !== 0 &&
			builder.symbolField(symbol - 1, SY_ORIGIN) === TYO_LIB &&
			builder.symbolField(symbol - 1, SY_NAME) ===
				builder.stringId("Awaited")
		);
	}

	/**
	 * Whether a type is a promise of exactly one type: `Promise<T>` or
	 * `PromiseLike<T>` for the `T` given.
	 * @param type The type ID.
	 * @param of The type the promise must be of.
	 * @returns `true` when it is.
	 */
	#isPromiseOf(type: number, of: number): boolean {
		const builder = this.#builder;
		const pool = builder.typeField(type, TY_DATA0);

		return (
			this.#isPromiseReference(type) &&
			pool !== 0 &&
			builder.poolCount(pool) === 1 &&
			builder.poolItem(pool, 0) === of
		);
	}

	/**
	 * What a value of a type resolves to when awaited, for the types it is
	 * certain of: a primitive, a literal, an enum, an array, or a tuple is
	 * itself; a promise is what its argument resolves to; a union is the
	 * union of what its constituents resolve to. An object type may have a
	 * `then` of its own, which is the checker's to read.
	 * @param type The type ID.
	 * @param depth How many types inside one another remain to follow.
	 * @param deep Whether a promise of a promise is resolved all the way,
	 *      as `Awaited` resolves it, or one level, as a callback's
	 *      `T | PromiseLike<T>` is matched.
	 * @returns The type ID, `TYPE_NONE` when it is not certain.
	 */
	#awaitedClosed(type: number, depth: number, deep: boolean): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		if (type < TYPE_INTRINSIC_COUNT) {
			return type;
		}

		const builder = this.#builder;
		const named = this.#aliasedType(type);
		const flags = builder.typeField(named, TY_FLAGS);
		const pool = builder.typeField(named, TY_DATA0);

		if ((flags & TYF_UNION) !== 0) {
			const count = builder.poolCount(pool);
			const parts: number[] = [];
			let changed = false;

			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);
				const awaited = this.#awaitedClosed(part, depth - 1, deep);

				if (awaited === TYPE_NONE) {
					return TYPE_NONE;
				}

				changed ||= awaited !== part;
				parts.push(awaited);
			}

			return changed ? this.#union(parts, 0) : type;
		}

		if (this.#isPromiseReference(named)) {
			if (pool === 0 || builder.poolCount(pool) !== 1) {
				return TYPE_NONE;
			}

			return deep
				? this.#awaitedClosed(
						builder.poolItem(pool, 0),
						depth - 1,
						true,
					)
				: builder.poolItem(pool, 0);
		}

		return (flags &
			(TYF_STRING_LIKE |
				TYF_NUMBER_LIKE |
				TYF_BIGINT_LIKE |
				TYF_BOOLEAN_LIKE |
				TYF_ENUM_LIKE)) !==
			0 ||
			(builder.typeField(named, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE)) !== 0
			? type
			: TYPE_NONE;
	}

	/**
	 * A type with `null` and `undefined` removed, as `!` asserts.
	 * @param type The type ID.
	 * @returns The non-nullable type ID.
	 */
	#nonNullable(type: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const builder = this.#builder;

		// An alias loses what the type it names loses.
		const named = this.#aliasedType(type);
		const flags = builder.typeField(named, TY_FLAGS);

		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(named, TY_DATA0);
			const count = builder.poolCount(pool);
			const kept: number[] = [];

			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);
				const partFlags = builder.typeField(part, TY_FLAGS);

				if (partFlags !== 0 && (partFlags & ~TYF_NULLISH) === 0) {
					continue;
				}

				kept.push(part);
			}

			// A name for a union that loses nothing stays the name.
			return named !== type && kept.length === count
				? type
				: this.#union(kept, 0);
		}

		if (flags !== 0 && (flags & ~TYF_NULLISH) === 0) {
			return TYPE_NEVER;
		}

		return type;
	}

	/**
	 * The type a `for…of` loop binds from an iterated type, and a spread
	 * spreads: an array's element, the union of a tuple's elements,
	 * `string` for a string, `any` for `any`, and what a standard-library
	 * iterable yields (`#libElementType()`). A name is iterated as what it
	 * declares (`#declaredElementType()`): an alias as its target, and a
	 * class or an interface by the iterator it declares or inherits.
	 * @param type The iterated expression's type ID.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#elementType(type: number): number {
		return this.#elementTypeAt(type, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * `#elementType()`, to a fixed depth of names followed.
	 * @param type The iterated type's ID.
	 * @param depth How many names remain to follow.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#elementTypeAt(type: number, depth: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);

		// A type parameter is iterated as its constraint is.
		if (flags === TYF_TYPE_PARAMETER) {
			return depth === 0
				? TYPE_NONE
				: this.#elementTypeAt(
						builder.typeField(type, TY_DATA0),
						depth - 1,
					);
		}

		// A union first, for the reason `#widen()` gives.
		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);
			const parts: number[] = [];

			for (let i = 0; i < count; i++) {
				const part = this.#elementTypeAt(
					builder.poolItem(pool, i),
					depth,
				);

				if (part === TYPE_NONE) {
					return TYPE_NONE;
				}

				parts.push(part);
			}

			return this.#union(parts, 0);
		}

		if ((flags & TYF_INTERSECTION) !== 0) {
			return TYPE_NONE;
		}

		if (flags === TYF_ANY) {
			return type;
		}

		if ((flags & TYF_STRING_LIKE) !== 0) {
			return TYPE_STRING;
		}

		const shape = builder.typeField(type, TY_SHAPE);
		const pool = builder.typeField(type, TY_DATA0);

		if ((shape & TYS_ARRAY) !== 0) {
			return builder.poolCount(pool) > 0
				? builder.poolItem(pool, 0)
				: TYPE_NONE;
		}

		if ((shape & TYS_TUPLE) !== 0) {
			return this.#tupleElementType(type);
		}

		const element = this.#libElementType(type);

		return element !== TYPE_NONE || depth === 0
			? element
			: this.#declaredElementType(type, depth, ITERATOR_SYNC);
	}

	/**
	 * What iterating a value of a declared type yields. A reference to a
	 * local alias is iterated as the alias's target. A class or an
	 * interface yields what its own `[Symbol.iterator]()` method is
	 * annotated to produce, or failing that what its first iterable base
	 * yields.
	 *
	 * Read through a reference, the element takes the reference's type
	 * arguments, as a member does: `Pairs<string, number>` over
	 * `Iterator<[K, V]>` yields `[string, number]`. A generic class's own
	 * instance type, read through no reference, answers only when the
	 * element is free of type parameters.
	 * @param type The type ID: a reference, a class instance, an interface.
	 * @param depth How many names remain to follow, at least one.
	 * @param iterator `ITERATOR_SYNC`, or `ITERATOR_ASYNC` for what
	 *      `for await` draws.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#declaredElementType(
		type: number,
		depth: number,
		iterator: number,
	): number {
		const builder = this.#builder;
		let declared = type;
		let args = 0;

		// The scope symbol a reference names.
		let named = -1;

		if ((builder.typeField(type, TY_SHAPE) & TYS_REFERENCE) !== 0) {
			// Every reference this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(type, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			if (target === 0) {
				return TYPE_NONE;
			}

			declared = builder.declaredType(target - 1);
			args = builder.typeField(type, TY_DATA0);
			named = target - 1;

			if (declared === TYPE_NONE) {
				return TYPE_NONE;
			}

			if (
				(builder.typeField(declared, TY_SHAPE) &
					(TYS_CLASS | TYS_INTERFACE)) ===
				0
			) {
				// A generic alias is iterated as what its arguments make it.
				if (this.#aliasParameters(target - 1).length > 0) {
					return this.#iteratedType(
						builder.typeField(type, TY_DATA1),
						depth - 1,
						iterator,
					);
				}

				// An alias, or a type parameter's own reference.
				return (builder.typeField(declared, TY_FLAGS) &
					TYF_TYPE_PARAMETER) !==
					0
					? TYPE_NONE
					: this.#iteratedType(declared, depth - 1, iterator);
			}
		} else if (
			(builder.typeField(type, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) ===
			0
		) {
			return TYPE_NONE;
		}

		let element =
			(iterator === ITERATOR_ASYNC
				? this.#asyncIterators
				: this.#iterators
			).get(declared) ?? TYPE_NONE;

		if (element === TYPE_NONE) {
			const bases = builder.typeField(declared, TY_DATA0);
			const count = builder.poolCount(bases);

			for (let i = 0; i < count && element === TYPE_NONE; i++) {
				element = this.#iteratedType(
					builder.poolItem(bases, i),
					depth - 1,
					iterator,
				);
			}
		}

		if (element === TYPE_NONE) {
			return TYPE_NONE;
		}

		// Read through a reference, the element takes its arguments.
		if (named !== -1) {
			return this.#applied(type, named, element);
		}

		const parameters = this.#parameterTypes(
			this.#typeParameters(
				this.#nodeAt(builder.typeField(declared, TY_NODE)),
			),
		);

		if (parameters.length === 0) {
			return element;
		}

		const at = parameters.indexOf(element);

		if (at !== -1) {
			return args !== 0 && at < builder.poolCount(args)
				? builder.poolItem(args, at)
				: TYPE_NONE;
		}

		return this.#isClosedType(element) ? element : TYPE_NONE;
	}

	/**
	 * What a loop of one kind draws from a type: `#elementTypeAt()` for
	 * `for…of`, `#asyncElementType()` for what only `for await` reads.
	 * @param type The type ID.
	 * @param depth How many names remain to follow.
	 * @param iterator `ITERATOR_SYNC` or `ITERATOR_ASYNC`.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#iteratedType(type: number, depth: number, iterator: number): number {
		return iterator === ITERATOR_ASYNC
			? this.#asyncElementType(type, depth)
			: this.#elementTypeAt(type, depth);
	}

	/**
	 * The type parameter list a declaration carries.
	 * @param node The declaration's node index.
	 * @returns The `TSTypeParameterDeclaration` node, `0` for none or for
	 *      a node that is no class, interface, or alias.
	 */
	#typeParameters(node: number): number {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_ClassDeclaration:
			case N_ClassExpression:
				return reader.field(node, NODE_D);
			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
				return reader.field(node, NODE_C);
			default:
				return 0;
		}
	}

	/**
	 * The types a type parameter list declared, in order.
	 * @param declaration The `TSTypeParameterDeclaration` node, or `0`.
	 * @returns The parameters' type IDs.
	 */
	#parameterTypes(declaration: number): number[] {
		const parameters: number[] = [];

		if (declaration === 0) {
			return parameters;
		}

		const reader = this.#reader;
		const list = reader.field(declaration, NODE_A);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			const parameter = reader.listItem(list, i);

			if (reader.kind(parameter) !== N_TSTypeParameter) {
				continue;
			}

			const name = this.#declaredSymbol(reader.field(parameter, NODE_A));

			// A parameter with no symbol matches no type.
			parameters.push(
				name === -1 ? TYPE_NONE : this.#builder.declaredType(name),
			);
		}

		return parameters;
	}

	/**
	 * Which iterator method a member's computed key names:
	 * `[Symbol.iterator]` or `[Symbol.asyncIterator]`, with `Symbol` the
	 * global and not a name the program declares.
	 * @param key The key expression's node index.
	 * @returns One of the `ITERATOR_*` kinds.
	 */
	#iteratorKey(key: number): number {
		const reader = this.#reader;

		if (
			reader.kind(key) !== N_MemberExpression ||
			(reader.flags(key) & NF_COMPUTED) !== 0
		) {
			return ITERATOR_NONE;
		}

		const object = reader.field(key, NODE_A);
		const property = reader.field(key, NODE_B);

		if (
			reader.kind(object) !== N_Identifier ||
			reader.kind(property) !== N_Identifier ||
			this.#ast.name(object) !== "Symbol" ||
			this.#resolvedSymbol(object, RF_VALUE) !== -1
		) {
			return ITERATOR_NONE;
		}

		const name = this.#ast.name(property);

		if (name === "iterator") {
			return ITERATOR_SYNC;
		}

		return name === "asyncIterator" ? ITERATOR_ASYNC : ITERATOR_NONE;
	}

	/**
	 * What an iterator method yields, read off the type it is annotated to
	 * return: the first type argument of the library's `Iterator`, or of
	 * an iterable that is its own iterator — `IterableIterator`,
	 * `Generator` — and their async counterparts.
	 * @param iterator `ITERATOR_SYNC` or `ITERATOR_ASYNC`.
	 * @param returns The method's return type ID.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#iteratorElement(iterator: number, returns: number): number {
		if (returns === TYPE_NONE) {
			return TYPE_NONE;
		}

		const name = this.#libTypeName(returns);
		const known =
			iterator === ITERATOR_ASYNC
				? name === "AsyncIterator" || LIB_ASYNC_ITERABLES.includes(name)
				: name === "Iterator" || LIB_ITERABLES.includes(name);

		if (!known) {
			return TYPE_NONE;
		}

		const pool = this.#builder.typeField(returns, TY_DATA0);

		return this.#builder.poolCount(pool) > 0
			? this.#builder.poolItem(pool, 0)
			: TYPE_NONE;
	}

	/**
	 * What iterating one of the standard library's iterables yields: the
	 * first type argument of a `Set`, an `Iterable`, a `Generator`, or an
	 * iterator object; a pair of the two type arguments of a `Map`; and a
	 * number or a bigint for a typed array.
	 * @param type The type ID.
	 * @returns The element type ID, `TYPE_NONE` for anything else.
	 */
	#libElementType(type: number): number {
		const builder = this.#builder;
		const name = this.#libTypeName(type);

		if (name === "") {
			return TYPE_NONE;
		}

		const pool = builder.typeField(type, TY_DATA0);
		const count = builder.poolCount(pool);

		if (LIB_ITERABLES.includes(name)) {
			return count > 0 ? builder.poolItem(pool, 0) : TYPE_NONE;
		}

		if (LIB_PAIR_ITERABLES.includes(name)) {
			const node = builder.typeField(type, TY_NODE);

			if (count < 2 || node === 0) {
				return TYPE_NONE;
			}

			/*
			 * `[K, V]`, a tuple no syntax spells, so it carries its own
			 * markers and names the reference it was read from.
			 */
			return builder.addType(
				TYF_OBJECT,
				TYS_TUPLE,
				0,
				builder.poolList([
					builder.poolItem(pool, 0),
					builder.poolItem(pool, 1),
				]),
				builder.poolList([TUPLE_ELEMENT_FIXED, TUPLE_ELEMENT_FIXED]),
				0,
				0,
				node,
			);
		}

		if (LIB_NUMBER_ARRAYS.includes(name)) {
			return TYPE_NUMBER;
		}

		return LIB_BIGINT_ARRAYS.includes(name) ? TYPE_BIGINT : TYPE_NONE;
	}

	/**
	 * What a `for await` loop draws from an async iterable, before it is
	 * awaited: the first type argument of an `AsyncIterable` or an
	 * `AsyncGenerator`, and what a name that declares an async iterator
	 * yields.
	 * @param type The iterated expression's type ID.
	 * @param depth How many names remain to follow.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#asyncElementType(type: number, depth: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		if (!LIB_ASYNC_ITERABLES.includes(this.#libTypeName(type))) {
			return depth === 0
				? TYPE_NONE
				: this.#declaredElementType(type, depth, ITERATOR_ASYNC);
		}

		const pool = this.#builder.typeField(type, TY_DATA0);

		return this.#builder.poolCount(pool) > 0
			? this.#builder.poolItem(pool, 0)
			: TYPE_NONE;
	}

	/**
	 * The name of the standard-library type a reference names.
	 * Provenance-checked, as "is a promise" is: a program's own `Set`
	 * resolves locally and is not the library's.
	 * @param type The type ID.
	 * @returns The name, `""` for anything but a library reference.
	 */
	#libTypeName(type: number): string {
		const builder = this.#builder;

		if ((builder.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0) {
			return "";
		}

		// Every reference this walk writes carries a symbol.
		const symbol = builder.typeField(type, TY_SYMBOL);

		return builder.symbolField(symbol - 1, SY_ORIGIN) === TYO_LIB
			? builder.stringAt(builder.symbolField(symbol - 1, SY_NAME))
			: "";
	}

	/**
	 * The union of what iterating a tuple produces: every element, a rest
	 * element contributing its array's element type.
	 * @param type The tuple's type ID.
	 * @returns The element type ID, `TYPE_NONE` when unknown.
	 */
	#tupleElementType(type: number): number {
		const list = this.#tupleList(type);
		const size = this.#tupleSize(type);
		const parts: number[] = [];

		for (let i = 0; i < size; i++) {
			let part: number;

			if (this.#tupleRest(type, list, i)) {
				part = this.#elementType(
					this.#builder.poolItem(
						this.#builder.typeField(type, TY_DATA0),
						i,
					),
				);

				if (part === TYPE_NONE) {
					return TYPE_NONE;
				}
			} else {
				part = this.#tupleSlot(type, list, i);
			}

			parts.push(part);
		}

		return this.#union(parts, 0);
	}

	/**
	 * What reading one position of a tuple produces. Up to a rest element
	 * that is the element at that position; from the rest on it could be
	 * any of the rest's elements or any element after it, since the rest
	 * has no fixed length.
	 * @param type The tuple's type ID.
	 * @param at The position read.
	 * @returns The type ID, `TYPE_NONE` when unknown.
	 */
	#tupleIndexType(type: number, at: number): number {
		const builder = this.#builder;
		const list = this.#tupleList(type);
		const size = this.#tupleSize(type);
		let rest = -1;

		for (let i = 0; i < size; i++) {
			if (this.#tupleRest(type, list, i)) {
				rest = i;
				break;
			}
		}

		if (rest === -1 || at < rest) {
			return at < size ? this.#tupleSlot(type, list, at) : TYPE_NONE;
		}

		/*
		 * Only an array rest is read this way: a spread tuple in a tuple
		 * type — `...[A, B]` — is flattened into fixed positions by the
		 * checker, which that record does not do.
		 */
		const spread = builder.poolItem(
			builder.typeField(type, TY_DATA0),
			rest,
		);

		if ((builder.typeField(spread, TY_SHAPE) & TYS_ARRAY) === 0) {
			return TYPE_NONE;
		}

		const element = this.#elementType(spread);

		if (element === TYPE_NONE) {
			return TYPE_NONE;
		}

		const parts = [element];

		for (let i = rest + 1; i < size; i++) {
			parts.push(this.#tupleSlot(type, list, i));
		}

		return this.#union(parts, 0);
	}

	/**
	 * The type of a tuple's `length`: the one number of elements it has,
	 * each number it can have when its last elements are optional, and
	 * `number` when it has a rest element that is an array. A rest of
	 * anything else — a type parameter, a tuple left as it was written —
	 * is as many elements as what it stands for has, which is not read.
	 * @param type The tuple's type ID.
	 * @returns The type ID, `TYPE_NONE` when unknown.
	 */
	#tupleLength(type: number): number {
		const builder = this.#builder;
		const list = this.#tupleList(type);
		const size = this.#tupleSize(type);
		let required = size;

		for (let i = 0; i < size; i++) {
			if (this.#tupleRest(type, list, i)) {
				const rest = builder.poolItem(
					builder.typeField(type, TY_DATA0),
					i,
				);

				return rest >= TYPE_INTRINSIC_COUNT &&
					builder.typeField(rest, TY_FLAGS) === TYF_OBJECT &&
					(builder.typeField(rest, TY_SHAPE) & TYS_ARRAY) !== 0
					? TYPE_NUMBER
					: TYPE_NONE;
			}

			if (required === size && this.#tupleOptional(type, list, i)) {
				required = i;
			}
		}

		const lengths: number[] = [];

		for (let length = required; length <= size; length++) {
			lengths.push(
				builder.internType(
					TYF_NUMBER_LITERAL,
					0,
					0,
					builder.intern(String(length)),
					0,
				),
			);
		}

		return this.#union(lengths, 0);
	}

	/**
	 * How many elements a tuple's record holds.
	 * @param type The tuple's type ID.
	 * @returns The element count.
	 */
	#tupleSize(type: number): number {
		return this.#builder.poolCount(this.#builder.typeField(type, TY_DATA0));
	}

	/**
	 * Whether a tuple's element is its rest element. A tuple type spells
	 * that `...T[]` in its own syntax; a tuple built from an array literal's
	 * spreads has no syntax its positions line up with, and says it in the
	 * markers its record carries instead.
	 * @param type The tuple's type ID.
	 * @param list The tuple's element list.
	 * @param at The position.
	 * @returns `true` for a rest element.
	 */
	#tupleRest(type: number, list: number, at: number): boolean {
		const markers = this.#builder.typeField(type, TY_DATA1);

		if (markers !== 0) {
			return this.#builder.poolItem(markers, at) === TUPLE_ELEMENT_REST;
		}

		const element = this.#reader.listItem(list, at);

		// A hole in a const array literal is no node at all.
		return element !== 0 && this.#reader.kind(element) === N_TSRestType;
	}

	/**
	 * Whether a tuple's element is optional: `T?`, or a label with `?`, in
	 * a tuple type, and the marker of one spread into an array literal.
	 * @param type The tuple's type ID.
	 * @param list The tuple's element list.
	 * @param at The position.
	 * @returns `true` for an optional element.
	 */
	#tupleOptional(type: number, list: number, at: number): boolean {
		const markers = this.#builder.typeField(type, TY_DATA1);

		if (markers !== 0) {
			return (
				this.#builder.poolItem(markers, at) === TUPLE_ELEMENT_OPTIONAL
			);
		}

		const reader = this.#reader;
		const element = reader.listItem(list, at);

		if (element === 0) {
			return false;
		}

		const kind = reader.kind(element);

		return (
			kind === N_TSOptionalType ||
			(kind === N_TSNamedTupleMember &&
				(reader.flags(element) & NF_OPTIONAL) !== 0)
		);
	}

	/**
	 * The element list of a tuple's own syntax — a tuple type's, or that of
	 * the array literal a const assertion made a tuple of. The record keeps
	 * one type per element with the optional and rest markers unwrapped, so
	 * `#tupleRest()` and `#tupleOptional()` read them here, unless the
	 * record carries markers of its own.
	 * @param type The tuple's type ID.
	 * @returns The list handle.
	 */
	#tupleList(type: number): number {
		const handle = this.#builder.typeField(type, TY_NODE);

		// A tuple with no node carries every marker itself.
		return handle === 0
			? 0
			: this.#reader.field(this.#nodeAt(handle), NODE_A);
	}

	/**
	 * What a tuple's element at a fixed position holds. An optional element
	 * may be absent, so it holds `undefined` as readily as its type — the
	 * checker's answer under `strict`, as for an optional parameter.
	 * @param type The tuple's type ID.
	 * @param list The tuple's element list.
	 * @param at The position, before any rest element.
	 * @returns The type ID.
	 */
	#tupleSlot(type: number, list: number, at: number): number {
		const part = this.#builder.poolItem(
			this.#builder.typeField(type, TY_DATA0),
			at,
		);

		if (part !== TYPE_NONE && this.#tupleOptional(type, list, at)) {
			return this.#union([part, TYPE_UNDEFINED], 0);
		}

		return part;
	}

	/**
	 * Whether a type might be generic in the sense `keyof` cares about: a
	 * type parameter, a type-level operator the analysis defers, or a
	 * reference whose arguments or alias target contains either. The
	 * checker types a `for…in` key over such a value as
	 * `Extract<keyof T, string>` rather than `string`.
	 * @param type The type ID.
	 * @param depth How many hops remain; running out answers `true`.
	 * @returns `true` unless the type is known not to be generic.
	 */
	#mayBeGeneric(type: number, depth: number): boolean {
		if (depth === 0) {
			return true;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);

		if ((flags & (TYF_TYPE_PARAMETER | TYF_UNKNOWN)) !== 0) {
			return true;
		}

		const shape = builder.typeField(type, TY_SHAPE);

		if (
			(flags & (TYF_UNION | TYF_INTERSECTION)) !== 0 ||
			(shape & (TYS_REFERENCE | TYS_TUPLE)) !== 0
		) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (this.#mayBeGeneric(builder.poolItem(pool, i), depth - 1)) {
					return true;
				}
			}
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			// Every reference this walk writes carries a symbol.
			const symbol = builder.typeField(type, TY_SYMBOL);
			const target = builder.symbolField(symbol - 1, SY_TARGET);

			if (target !== 0) {
				const declared = builder.declaredType(target - 1);

				return (
					declared !== TYPE_NONE &&
					this.#mayBeGeneric(declared, depth - 1)
				);
			}
		}

		return false;
	}

	/**
	 * What a type read out of a generic declaration is when it is read
	 * through a reference to it: each of the declaration's type parameters
	 * replaced by the argument the reference writes for it, or by the
	 * parameter's default where it writes none. `Box<string>`'s `value: T`
	 * is a `string`.
	 *
	 * An interface declared twice declares its parameters twice, and each
	 * list takes the same arguments.
	 * @param reference The reference's type ID.
	 * @param symbol The scope symbol ID the reference names.
	 * @param found The type read from the declaration, or `TYPE_NONE`.
	 * @returns The type ID; `TYPE_NONE` when the type mentions a parameter
	 *      that has neither an argument nor a default, or cannot be
	 *      rewritten.
	 */
	#applied(reference: number, symbol: number, found: number): number {
		if (found < TYPE_INTRINSIC_COUNT) {
			return found;
		}

		let memo = this.#appliedMemo.get(reference);
		const known = memo?.get(found);

		if (known !== undefined) {
			return known;
		}

		const builder = this.#builder;
		const scope = this.#scope;
		const reader = this.#reader;
		const args = builder.typeField(reference, TY_DATA0);
		const given = args === 0 ? 0 : builder.poolCount(args);
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		const imported = this.#importedAliases.get(symbol);
		const shared = this.#sharedInterfaces.get(symbol);
		const from: number[] = [];
		const to: number[] = [];
		let lists = shared === undefined ? defs.length : shared.length;

		/*
		 * The declarations of one name share one list of type parameters,
		 * each name where the first declaration to write it has it, and
		 * an argument is for the name at its place in that list:
		 * `interface M<U, T>` after `class M<T, U>` takes the second
		 * argument for its `U`.
		 */
		const names: number[] = [];
		let moved = false;
		let later = false;

		// An imported alias has one list, and no declaration here to read.
		if (imported !== undefined) {
			lists = 1;
		}

		for (let i = 0; i < lists; i++) {
			let parameters = imported;

			if (parameters === undefined) {
				// Every block's declaration, for an interface several share.
				const node =
					shared === undefined
						? this.#nodeAt(scope.definitionField(defs[i], D_NODE))
						: shared[i];
				const kind = reader.kind(node);

				if (
					kind !== N_ClassDeclaration &&
					kind !== N_TSInterfaceDeclaration &&
					kind !== N_TSTypeAliasDeclaration
				) {
					continue;
				}

				parameters = this.#parameterTypes(this.#typeParameters(node));
			}

			for (let j = 0; j < parameters.length; j++) {
				let value = TYPE_NONE;
				let at = j;

				if (parameters[j] !== TYPE_NONE) {
					const name = builder.symbolField(
						builder.typeField(parameters[j], TY_SYMBOL) - 1,
						SY_NAME,
					);

					at = names.indexOf(name);

					if (at === -1) {
						at = names.length;
						names.push(name);

						// A name only a later declaration writes.
						moved ||= later;
					}

					moved ||= at !== j;
				}

				if (at < given) {
					value = builder.poolItem(args, at);
				} else if (parameters[j] !== TYPE_NONE) {
					// A default may name a parameter before it: `U = T`.
					value = this.#instantiate(
						builder.typeField(parameters[j], TY_DATA1),
						from,
						to,
						MEMBER_LOOKUP_DEPTH,
					);
				}

				from.push(parameters[j]);
				to.push(value);
			}

			later = true;
		}

		/*
		 * Lists that differ take exactly the arguments their names add up
		 * to, and the checker has no type for the reference otherwise.
		 */
		let type = TYPE_NONE;

		if (from.length === 0) {
			type = found;
		} else if (!moved || names.length === given) {
			type = this.#instantiate(found, from, to, MEMBER_LOOKUP_DEPTH);
		}

		if (memo === undefined) {
			memo = new Map();
			this.#appliedMemo.set(reference, memo);
		}

		memo.set(found, type);

		return type;
	}

	/**
	 * A type with some type parameters replaced, wherever it holds them: in
	 * a union or an intersection, in the arguments of a reference — an
	 * array's element among them — in a tuple's elements, in the members
	 * of an object type, and in a function's parameters and return type,
	 * each signature of an overloaded one and what a type predicate
	 * asserts included. A type that holds none of them is returned as it
	 * is, and so is one that is not read into: a class, an interface, a
	 * constructor, a type left unevaluated.
	 * @param type The type ID, or `TYPE_NONE`.
	 * @param from The type parameters' type IDs.
	 * @param to What stands in each one's place, `TYPE_NONE` when unknown.
	 * @param depth How many levels remain.
	 * @returns The type ID; `TYPE_NONE` when the type holds a parameter
	 *      nothing stands in for, or is nested too deep to read.
	 */
	#instantiate(
		type: number,
		from: number[],
		to: number[],
		depth: number,
	): number {
		if (type < TYPE_INTRINSIC_COUNT) {
			return type;
		}

		const at = from.indexOf(type);

		if (at !== -1) {
			return to[at];
		}

		if (depth === 0) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);
		const shape = builder.typeField(type, TY_SHAPE);
		const pool = builder.typeField(type, TY_DATA0);

		if ((shape & TYS_PREDICATE) !== 0) {
			const asserted = builder.typeField(type, TY_DATA1);
			const next = this.#instantiate(asserted, from, to, depth - 1);

			if (next === asserted) {
				return type;
			}

			// No node: the text written there names the parameter.
			return next === TYPE_NONE
				? TYPE_NONE
				: builder.addType(
						flags,
						shape,
						builder.typeField(type, TY_SYMBOL),
						pool,
						next,
						0,
						0,
						0,
					);
		}

		// A function's pool is its parameters, or its signatures.
		const callable =
			(shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) === TYS_FUNCTION;

		if (
			callable ||
			(flags & (TYF_UNION | TYF_INTERSECTION)) !== 0 ||
			(shape & (TYS_REFERENCE | TYS_TUPLE)) !== 0
		) {
			const count = pool === 0 ? 0 : builder.poolCount(pool);
			const parts: number[] = [];
			let changed = false;

			/*
			 * A function's own type parameters are rewritten with it, where
			 * a constraint or a default names a parameter being replaced:
			 * `then<R = T>()`, read through a `P<string>`, defaults to
			 * `string`. The signature is then rewritten to name the new
			 * ones. A parameter that cannot be rewritten is left as it was.
			 */
			const own =
				callable && (shape & TYS_OVERLOADED) === 0
					? this.#ownParameters(type)
					: [];
			let rewritten: number[] | null = null;

			for (let i = 0; i < own.length; i++) {
				const parameter = own[i];

				if (
					parameter < TYPE_INTRINSIC_COUNT ||
					builder.typeField(parameter, TY_FLAGS) !==
						TYF_TYPE_PARAMETER
				) {
					continue;
				}

				const constraint = builder.typeField(parameter, TY_DATA0);
				const fallback = builder.typeField(parameter, TY_DATA1);
				const nextConstraint = this.#instantiate(
					constraint,
					from,
					to,
					depth - 1,
				);
				const nextFallback = this.#instantiate(
					fallback,
					from,
					to,
					depth - 1,
				);

				if (
					(nextConstraint === constraint &&
						nextFallback === fallback) ||
					(nextConstraint === TYPE_NONE &&
						constraint !== TYPE_NONE) ||
					(nextFallback === TYPE_NONE && fallback !== TYPE_NONE)
				) {
					continue;
				}

				if (rewritten === null) {
					rewritten = own.slice();
					from = from.slice();
					to = to.slice();
				}

				// No node: the text written there names what was replaced.
				rewritten[i] = builder.addType(
					TYF_TYPE_PARAMETER,
					builder.typeField(parameter, TY_SHAPE),
					builder.typeField(parameter, TY_SYMBOL),
					nextConstraint,
					nextFallback,
					0,
					0,
					0,
				);
				from.push(parameter);
				to.push(rewritten[i]);
				changed = true;
			}

			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);
				const next = this.#instantiate(part, from, to, depth - 1);

				if (next === TYPE_NONE && part !== TYPE_NONE) {
					return TYPE_NONE;
				}

				changed ||= next !== part;
				parts.push(next);
			}

			let second = builder.typeField(type, TY_DATA1);

			// A rewritten reference to a generic alias is applied afresh.
			if (changed && (shape & TYS_REFERENCE) !== 0) {
				const target = builder.symbolField(
					builder.typeField(type, TY_SYMBOL) - 1,
					SY_TARGET,
				);

				second =
					target === 0
						? TYPE_NONE
						: this.#appliedTarget(target - 1, parts);
			}

			// `Awaited<T>`, once `T` is a type whose awaiting is certain.
			if (
				changed &&
				(shape & TYS_REFERENCE) !== 0 &&
				parts.length === 1 &&
				this.#isAwaitedReference(type)
			) {
				const awaited = this.#awaitedClosed(
					parts[0],
					MEMBER_LOOKUP_DEPTH,
					true,
				);

				if (awaited !== TYPE_NONE) {
					return awaited;
				}
			}

			if (callable) {
				const returns = this.#instantiate(second, from, to, depth - 1);

				if (returns === TYPE_NONE && second !== TYPE_NONE) {
					return TYPE_NONE;
				}

				changed ||= returns !== second;
				second = returns;
			}

			if (!changed) {
				return type;
			}

			if ((flags & TYF_UNION) !== 0) {
				return this.#union(parts, 0);
			}

			if ((flags & TYF_INTERSECTION) !== 0) {
				return this.#intersection(parts, 0, false);
			}

			// A tuple spread into a tuple is its elements, as when written.
			if (this.#isWrittenTuple(type)) {
				const flat = this.#respread(type, parts);

				if (flat !== TYPE_NONE) {
					return flat;
				}
			}

			const made = builder.addType(
				flags,
				shape,
				builder.typeField(type, TY_SYMBOL),
				builder.poolList(parts),
				second,
				0,
				0,
				builder.typeField(type, TY_NODE),
			);

			/*
			 * A function rewritten for its class keeps its own parameters,
			 * or names the ones rewritten with it.
			 */
			const named = builder.typeParameters(type);

			if (rewritten !== null) {
				this.#rewrittenOwn.set(made, rewritten);
				builder.setTypeParameters(
					made,
					builder.poolList([rewritten.length, ...rewritten]),
				);
			} else if (named !== 0) {
				builder.setTypeParameters(made, named);
			}

			// And says how it takes its arguments as it did.
			const markers = builder.parameterMarkers(type);

			if (markers !== 0) {
				builder.setParameterMarkers(made, markers);
			}

			// The order overloads are tried in follows their signatures.
			const ordered = this.#candidates.get(type);

			if (ordered !== undefined) {
				const moved: number[] = [];

				// A signature that lists itself does so again.
				if (ordered.length === 1 && ordered[0] === type) {
					moved.push(made);
				}

				for (let i = 0; i < ordered.length; i++) {
					for (let j = 0; j < count; j++) {
						if (builder.poolItem(pool, j) === ordered[i]) {
							moved.push(parts[j]);
							break;
						}
					}
				}

				this.#candidates.set(made, moved);
				builder.setCallOrder(made, builder.poolList(moved));
			}

			return made;
		}

		if ((shape & TYS_ANONYMOUS) === 0 || (flags & TYF_OBJECT) === 0) {
			return type;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);
		const types: number[] = [];
		let changed = false;

		for (let i = 0; i < count; i++) {
			const member = builder.memberField(first + i, TM_TYPE);
			const next = this.#instantiate(member, from, to, depth - 1);

			if (next === TYPE_NONE && member !== TYPE_NONE) {
				return TYPE_NONE;
			}

			changed ||= next !== member;
			types.push(next);
		}

		// What it is called and constructed through is rewritten with it.
		const call = builder.callSignature(type);
		const construct = builder.constructSignature(type);
		const nextCall = this.#instantiate(call, from, to, depth - 1);
		const nextConstruct = this.#instantiate(construct, from, to, depth - 1);

		if (
			(nextCall === TYPE_NONE && call !== TYPE_NONE) ||
			(nextConstruct === TYPE_NONE && construct !== TYPE_NONE)
		) {
			return TYPE_NONE;
		}

		changed ||= nextCall !== call || nextConstruct !== construct;

		// And so is what the member run leaves out, group by group.
		const extraPool = builder.extraMembers(type);
		const extra: number[] = [];

		for (let i = 0; i < builder.poolCount(extraPool); i++) {
			extra.push(builder.poolItem(extraPool, i));
		}

		for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
			for (
				let field =
					(extra[i + TM_FLAGS] & TMF_INDEX_KEYED) !== 0
						? TM_NAME
						: TM_TYPE;
				field <= TM_TYPE;
				field++
			) {
				const next = this.#instantiate(
					extra[i + field],
					from,
					to,
					depth - 1,
				);

				if (next === TYPE_NONE && extra[i + field] !== TYPE_NONE) {
					return TYPE_NONE;
				}

				changed ||= next !== extra[i + field];
				extra[i + field] = next;
			}
		}

		if (!changed) {
			return type;
		}

		// Written after every member's own type, so the run is contiguous.
		let run = 0;

		for (let i = 0; i < count; i++) {
			const member = builder.addMember(
				builder.memberField(first + i, TM_NAME),
				types[i],
				builder.memberField(first + i, TM_FLAGS),
				builder.memberField(first + i, TM_NODE),
			);

			if (i === 0) {
				run = member;
			}
		}

		const made = builder.addType(
			flags,
			shape,
			builder.typeField(type, TY_SYMBOL),
			pool,
			builder.typeField(type, TY_DATA1),
			run,
			count,
			builder.typeField(type, TY_NODE),
		);

		if (nextCall !== TYPE_NONE) {
			builder.setCallSignature(made, nextCall);
		}

		if (nextConstruct !== TYPE_NONE) {
			builder.setConstructSignature(made, nextConstruct);
		}

		if (extra.length !== 0) {
			builder.setExtraMembers(made, builder.poolList(extra));
		}

		return made;
	}

	/**
	 * The type of a member on a type, following references to their declared
	 * targets and `extends` heritage, to a fixed depth. A member read
	 * through a union is the union of what each constituent declares for
	 * it, and nothing when any of them declares nothing. One read through
	 * an intersection is the intersection of what its constituents declare
	 * for it, from as many of them as declare anything. A name no member
	 * has is read through an index signature, when the type declares one
	 * that covers it.
	 * @param type The object's type ID.
	 * @param name The member's name.
	 * @param depth How many hops remain.
	 * @returns The member's type ID, `TYPE_NONE` when unknown.
	 */
	#memberType(type: number, name: string, depth: number): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		// Whatever is read off an `any` is `any`.
		if (type === TYPE_ANY) {
			return TYPE_ANY;
		}

		const builder = this.#builder;

		// A type parameter has the members its constraint has.
		if (builder.typeField(type, TY_FLAGS) === TYF_TYPE_PARAMETER) {
			return this.#memberType(
				builder.typeField(type, TY_DATA0),
				name,
				depth - 1,
			);
		}

		// A union first, for the reason `#widen()` gives.
		if ((builder.typeField(type, TY_FLAGS) & TYF_UNION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);
			const parts: number[] = [];

			for (let i = 0; i < count; i++) {
				const found = this.#memberType(
					builder.poolItem(pool, i),
					name,
					depth - 1,
				);

				if (found === TYPE_NONE) {
					return TYPE_NONE;
				}

				parts.push(found);
			}

			return this.#union(parts, 0);
		}

		if ((builder.typeField(type, TY_FLAGS) & TYF_INTERSECTION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);
			const parts: number[] = [];

			for (let i = 0; i < count; i++) {
				const found = this.#memberType(
					builder.poolItem(pool, i),
					name,
					depth - 1,
				);

				if (found !== TYPE_NONE && parts.indexOf(found) === -1) {
					parts.push(found);
				}
			}

			if (parts.length < 2) {
				return parts.length === 0 ? TYPE_NONE : parts[0];
			}

			return this.#intersection(parts, 0, false);
		}

		let found = this.#withCompanions(
			type,
			this.#namedMember(type, name, depth),
			name,
			depth,
		);

		if (found === TYPE_NONE && this.#mergedNamespaces.length > 0) {
			found = this.#mergedMember(type, name);
		}

		const shape = builder.typeField(type, TY_SHAPE);

		/*
		 * A reference was asked through its target, index signatures and
		 * all; a callable has `Function`'s members, which no record holds
		 * — but they are few, so a class's constructor still answers for
		 * every other name through a static index signature. A position
		 * of a tuple is read as a position or not at all: one past its
		 * end is no element of it.
		 */
		if (
			found !== TYPE_NONE ||
			(shape & (TYS_REFERENCE | TYS_CALLABLE)) !== 0 ||
			((shape & TYS_TUPLE) !== 0 && indexOfName(name) !== -1) ||
			OBJECT_MEMBER_NAMES.includes(name) ||
			((shape & TYS_FUNCTION) !== 0 &&
				(FUNCTION_MEMBER_NAMES.includes(name) ||
					this.#constructors.get(
						builder.typeField(type, TY_DATA1),
					) !== type))
		) {
			return found;
		}

		return this.#indexType(type, indexOfName(name) !== -1, depth);
	}

	/**
	 * A value a namespace exports, read off the function, class, or enum
	 * the namespace merges with: `merged.extra`, for `function merged()`
	 * beside `namespace merged { export const extra = 1 }`.
	 * @param type The type ID of what the member is read off.
	 * @param name The member's name.
	 * @returns The type ID, `TYPE_NONE` when the type is not what a merged
	 *      namespace's name holds or the namespace exports no such value.
	 */
	#mergedMember(type: number, name: string): number {
		const builder = this.#builder;
		const merged = this.#mergedNamespaces;

		for (let i = 0; i < merged.length; i++) {
			if (builder.symbolType(merged[i]) === type) {
				const exported = this.#namespaceExport(merged[i], name);

				this.#markExport(exported, name);

				return exported === -1
					? TYPE_NONE
					: builder.symbolType(exported);
			}
		}

		return TYPE_NONE;
	}

	/**
	 * Whether a namespace merges with what a type is the value of, and
	 * so may export a member of any name.
	 * @param type The type ID of a function, a class, or an enum.
	 * @returns `true` when one does.
	 */
	#mergesNamespace(type: number): boolean {
		const merged = this.#mergedNamespaces;

		for (let i = 0; i < merged.length; i++) {
			if (this.#builder.symbolType(merged[i]) === type) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The type of a member a type declares by name, itself or through its
	 * heritage.
	 * @param type The object's type ID, no union and no intersection.
	 * @param name The member's name.
	 * @param depth How many hops remain.
	 * @returns The member's type ID, `TYPE_NONE` when unknown.
	 */
	#namedMember(type: number, name: string, depth: number): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);

		// A primitive has the members of the interface it is boxed as.
		const boxed = this.#boxedName(type);

		if (boxed !== null) {
			return this.#libraryMember(boxed, name, depth);
		}

		/*
		 * An enum, or a member of one, is read as the primitive its
		 * members are: a member of both kinds is what both interfaces
		 * say of it.
		 */
		const boxes = this.#enumBoxes(type);

		if (boxes !== 0) {
			const asNumber =
				(boxes & ENUM_BOX_NUMBER) !== 0
					? this.#libraryMember("Number", name, depth)
					: TYPE_NONE;
			const asString =
				(boxes & ENUM_BOX_STRING) !== 0
					? this.#libraryMember("String", name, depth)
					: TYPE_NONE;

			if (boxes !== (ENUM_BOX_NUMBER | ENUM_BOX_STRING)) {
				return boxes === ENUM_BOX_NUMBER ? asNumber : asString;
			}

			return asNumber === TYPE_NONE || asString === TYPE_NONE
				? TYPE_NONE
				: this.#union([asString, asNumber], 0);
		}

		/*
		 * A namespace this file declares has no member run until the walk
		 * is done, and is read by what its declarations export.
		 */
		if (
			(shape & TYS_NAMESPACE) !== 0 &&
			builder.typeField(type, TY_MEMBER_COUNT) === 0
		) {
			const symbol = builder.typeField(type, TY_SYMBOL);
			const target =
				symbol === 0 ? 0 : builder.symbolField(symbol - 1, SY_TARGET);
			const exported =
				target === 0 ? -1 : this.#namespaceExport(target - 1, name);

			this.#markExport(exported, name);

			return exported === -1 ? TYPE_NONE : builder.symbolType(exported);
		}

		// A reference is asked through the symbol it names.
		if ((shape & TYS_REFERENCE) !== 0) {
			if ((shape & TYS_ARRAY) !== 0) {
				if (name === "length") {
					return TYPE_NUMBER;
				}

				// An index written as a name reads an element.
				if (indexOfName(name) !== -1) {
					return this.#elementType(type);
				}
			}

			// Every reference this walk writes carries a symbol.
			const symbol = builder.typeField(type, TY_SYMBOL);
			const target = builder.symbolField(symbol - 1, SY_TARGET);

			/*
			 * A name this file does not declare is read where it is
			 * declared. An import binding standing where a value does is the
			 * value: a namespace's member is the export of that name, and
			 * what a class has as a value — its static members — is not
			 * what its instances have.
			 */
			if ((shape & TYS_FOREIGN) !== 0) {
				const exported = this.#namespaceMember(symbol - 1, name);

				return exported === TYPE_NONE
					? this.#importedStatic(symbol - 1, name, depth - 1)
					: exported;
			}

			// An imported enum was brought in whole, and is read here.
			if (
				target !== 0 &&
				builder.declaredType(target - 1) !== TYPE_NONE &&
				builder.typeField(
					builder.declaredType(target - 1),
					TY_FLAGS,
				) === TYF_ENUM
			) {
				return this.#namedMember(
					builder.declaredType(target - 1),
					name,
					depth - 1,
				);
			}

			if (
				target === 0 ||
				(builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL &&
					!this.#importedAliases.has(target - 1))
			) {
				// What the file's own `declare global` adds comes first.
				const added = this.#ownAddedMember(
					type,
					symbol - 1,
					name,
					depth,
				);

				if (added !== undefined) {
					return added;
				}

				return this.#foreignReferenceMember(
					type,
					symbol - 1,
					name,
					depth,
				);
			}

			/*
			 * A generic alias for a tuple is read as the tuple its arguments
			 * make, whose length and positions are not the ones written.
			 */
			if (
				shape === TYS_REFERENCE &&
				builder.typeField(type, TY_DATA0) !== 0
			) {
				const whole = builder.typeField(type, TY_DATA1);

				if (this.#isWrittenTuple(whole)) {
					return this.#namedMember(whole, name, depth - 1);
				}

				// Or of the tuples they make, where a union is spread.
				if (this.#isTupleUnion(whole)) {
					return this.#memberType(whole, name, depth - 1);
				}
			}

			return this.#applied(
				type,
				target - 1,
				this.#memberType(
					builder.declaredType(target - 1),
					name,
					depth - 1,
				),
			);
		}

		if ((shape & TYS_TUPLE) !== 0) {
			if (name === "length") {
				return this.#tupleLength(type);
			}

			const at = indexOfName(name);

			if (at !== -1) {
				return this.#tupleIndexType(type, at);
			}

			// Every other member is the one an array of its elements has.
			const element = this.#tupleElementType(type);

			return element === TYPE_NONE
				? TYPE_NONE
				: this.#namedMember(
						builder.internType(
							TYF_OBJECT,
							TYS_REFERENCE | TYS_ARRAY | (shape & TYS_READONLY),
							this.#libSymbol(
								(shape & TYS_READONLY) !== 0
									? "ReadonlyArray"
									: "Array",
							) + 1,
							builder.poolList([element]),
							0,
						),
						name,
						depth - 1,
					);
		}

		const nameId = builder.stringId(name);

		if (nameId !== -1) {
			const first = builder.typeField(type, TY_MEMBER_FIRST);
			const count = builder.typeField(type, TY_MEMBER_COUNT);

			for (let i = 0; i < count; i++) {
				if (
					builder.memberField(first + i, TM_NAME) === nameId &&
					(builder.memberField(first + i, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
						0
				) {
					const found = builder.memberField(first + i, TM_TYPE);

					if (name === this.#markedName) {
						this.#memberMarks |=
							(builder.memberField(first + i, TM_FLAGS) &
								TMF_DEPRECATED) !==
							0
								? MARK_DEPRECATED
								: MARK_PLAIN;
					}

					/*
					 * An optional member may simply be absent, so reading
					 * it produces `undefined` as readily as its type —
					 * which is the checker's answer for `a.b` too.
					 */
					return found !== TYPE_NONE &&
						(builder.memberField(first + i, TM_FLAGS) &
							TMF_OPTIONAL) !==
							0
						? this.#union([found, TYPE_UNDEFINED], 0)
						: found;
				}
			}
		}

		/*
		 * A class's constructor inherits the static members of the classes
		 * its instance extends.
		 */
		if ((shape & TYS_CONSTRUCTOR) !== 0) {
			const instance = builder.typeField(type, TY_DATA1);

			if (this.#constructors.get(instance) === type) {
				const pool = builder.typeField(instance, TY_DATA0);
				const count = builder.poolCount(pool);

				/*
				 * And it is a function, with a `prototype` of its own:
				 * the class's instances, with `any` for each type
				 * parameter the class has. Its `name` and
				 * `length` are `Function`'s where it extends nothing,
				 * and a base's answer where it extends. Not where a
				 * static member under a key with no name, or a namespace
				 * of the class's name, may be the one read.
				 */
				if (
					name === "prototype" ||
					name === "name" ||
					name === "length"
				) {
					if (
						this.#openStatics.has(instance) ||
						this.#mergesNamespace(type)
					) {
						return TYPE_NONE;
					}

					if (name === "prototype") {
						const handle = builder.typeField(instance, TY_NODE);
						const named = builder.typeField(instance, TY_SYMBOL);
						const list =
							handle === 0
								? 0
								: this.#typeParameters(
										typeNodeAtHandle(this.#reader, handle),
									);

						if (handle === 0 || list === 0) {
							return handle === 0 ? TYPE_NONE : instance;
						}

						/*
						 * `Box<any>`, for a `class Box<T>`. A class
						 * declared inside another declaration is named
						 * with that one's type parameters, and a class
						 * expression by what it is assigned to.
						 */
						return named === 0 ||
							!this.#isTopClass(
								typeNodeAtHandle(this.#reader, handle),
							)
							? TYPE_NONE
							: builder.internType(
									TYF_OBJECT,
									TYS_REFERENCE,
									named,
									builder.poolList(
										this.#parameterTypes(list).map(
											() => TYPE_ANY,
										),
									),
									TYPE_NONE,
								);
					}

					if (count === 0) {
						return this.#libraryMember("Function", name, depth);
					}
				}

				for (let i = 0; i < count; i++) {
					let extended = builder.poolItem(pool, i);

					// A base written with type arguments is a reference.
					if (
						(builder.typeField(extended, TY_SHAPE) &
							TYS_REFERENCE) !==
						0
					) {
						const named =
							builder.typeField(extended, TY_SYMBOL) - 1;
						const target = builder.symbolField(named, SY_TARGET);

						// An imported base's static members are in its file.
						if (
							builder.symbolField(named, SY_ORIGIN) !== TYO_LOCAL
						) {
							const found = this.#baseStatic(
								named,
								name,
								depth - 1,
							);

							if (found !== TYPE_NONE) {
								return found;
							}
						}

						/*
						 * A class of the standard library is a value typed
						 * by the interface of its constructor, and what
						 * extends it has that interface's members:
						 * `Arr.from`, for `class Arr extends Array<number>`,
						 * is what `Array.from` is. Its `prototype` is the
						 * extending class's own.
						 */
						if (
							builder.symbolField(named, SY_ORIGIN) === TYO_LIB &&
							name !== "prototype"
						) {
							const found = this.#namedMember(
								this.#globalValue(
									builder.stringAt(
										builder.symbolField(named, SY_NAME),
									),
								),
								name,
								depth - 1,
							);

							if (found !== TYPE_NONE) {
								return found;
							}
						}

						extended =
							target === 0
								? TYPE_NONE
								: builder.declaredType(target - 1);
					}

					const base = this.#constructors.get(extended);

					if (base !== undefined) {
						let found = this.#namedMember(base, name, depth - 1);

						if (found === TYPE_NONE) {
							found = this.#mergedMember(base, name);
						}

						if (found !== TYPE_NONE) {
							return found;
						}
					}
				}

				/*
				 * What no class on the way declares is the function's:
				 * `toString`, and what every object has. Not `call`,
				 * `bind`, or `apply`, which are typed by whether the
				 * checker is asked to be strict about them.
				 */
				if (this.#closedStatics(type, depth)) {
					return this.#functionMember(name, depth);
				}
			}

			return TYPE_NONE;
		}

		/*
		 * A function the file writes has what `Function` declares and
		 * no more: not one a namespace merges with, nor where the file
		 * assigns to a member of the name, which declares a property of
		 * a function. One read from another file has no node here, and
		 * what that file adds to it is not known.
		 */
		if (
			(shape & ~TYS_OVERLOADED) === TYS_FUNCTION &&
			builder.typeField(type, TY_NODE) !== 0 &&
			!this.#mergesNamespace(type) &&
			!this.#assignsMember(name)
		) {
			return this.#functionMember(name, depth);
		}

		// Heritage: `extends` bases of classes and interfaces.
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				const base = builder.poolItem(pool, i);
				const found = this.#withCompanions(
					base,
					this.#namedMember(base, name, depth - 1),
					name,
					depth - 1,
				);

				if (found !== TYPE_NONE) {
					return found;
				}
			}
		}

		return TYPE_NONE;
	}

	/**
	 * A member every function has: what the library's `Function`
	 * declares, and for a name it does not, what `Object` does, which
	 * is where the checker looks next. Not `call`, `bind`, or `apply`,
	 * which are typed by whether the checker is asked to be strict
	 * about them, and nothing where a script or the file itself adds
	 * to either interface.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The member's type ID, `TYPE_NONE` when unknown.
	 */
	#functionMember(name: string, depth: number): number {
		const library = this.#library;

		if (
			library === null ||
			name === "call" ||
			name === "bind" ||
			name === "apply" ||
			this.#globalNamed("Function") !== null ||
			this.#globalNamed("Object") !== null ||
			this.#addsToGlobal("Function")
		) {
			return TYPE_NONE;
		}

		const declared = this.#foreignDeclared(library, "Function");

		if (declared === TYPE_NONE) {
			return TYPE_NONE;
		}

		// A name `Function` writes is its own, read or not.
		if (library.types.memberOf(declared, name) !== -1) {
			return this.#libraryMember("Function", name, depth);
		}

		return OBJECT_MEMBER_NAMES.includes(name)
			? this.#libraryMember("Object", name, depth)
			: TYPE_NONE;
	}

	/**
	 * Whether the file assigns to a member of a name anywhere:
	 * `f.extra = 1`, which declares `extra` on a function `f`.
	 * @param name The member's name.
	 * @returns `true` when it does, or assigns under a computed key.
	 */
	#assignsMember(name: string): boolean {
		let names = this.#assignedMembers;

		if (names === undefined) {
			const reader = this.#reader;

			names = new Set<string>();

			for (let node = 1; node < reader.nodeCount; node++) {
				if (reader.kind(node) !== N_AssignmentExpression) {
					continue;
				}

				const target = reader.field(node, NODE_A);

				if (reader.kind(target) !== N_MemberExpression) {
					continue;
				}

				const property = reader.field(target, NODE_B);

				if (
					(reader.flags(target) & NF_COMPUTED) !== 0 ||
					reader.kind(property) !== N_Identifier
				) {
					names = null;
					break;
				}

				names.add(this.#ast.name(property));
			}

			this.#assignedMembers = names;
		}

		return names === null || names.has(name);
	}

	/**
	 * Whether a node is a class declaration at the top level of the
	 * file, exported or not.
	 * @param node The node index.
	 * @returns `true` when it is one.
	 */
	#isTopClass(node: number): boolean {
		const reader = this.#reader;
		const body = reader.field(reader.root, NODE_A);
		const size = reader.listSize(body);

		if (reader.kind(node) !== N_ClassDeclaration) {
			return false;
		}

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(body, i);
			const kind = reader.kind(statement);

			if (
				statement === node ||
				((kind === N_ExportNamedDeclaration ||
					kind === N_ExportDefaultDeclaration) &&
					reader.field(statement, NODE_A) === node)
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether every static member a class's constructor has is one the
	 * walk can name: the class and each class it extends is declared in
	 * this file, with no static member under a key the walk cannot
	 * name and no namespace of its name.
	 * @param type The constructor's type ID.
	 * @param depth How many bases remain to follow.
	 * @returns `true` when a name none of them declares is no static
	 *      member.
	 */
	#closedStatics(type: number, depth: number): boolean {
		const builder = this.#builder;
		const instance = builder.typeField(type, TY_DATA1);

		if (
			depth === 0 ||
			this.#constructors.get(instance) !== type ||
			this.#openStatics.has(instance) ||
			this.#mergesNamespace(type)
		) {
			return false;
		}

		const pool = builder.typeField(instance, TY_DATA0);
		const count = builder.poolCount(pool);

		for (let i = 0; i < count; i++) {
			let extended = builder.poolItem(pool, i);

			// A base written with type arguments is a reference.
			if ((builder.typeField(extended, TY_SHAPE) & TYS_REFERENCE) !== 0) {
				const named = builder.typeField(extended, TY_SYMBOL) - 1;
				const target = builder.symbolField(named, SY_TARGET);

				if (
					builder.symbolField(named, SY_ORIGIN) !== TYO_LOCAL ||
					target === 0
				) {
					return false;
				}

				extended = builder.declaredType(target - 1);
			}

			const base = this.#constructors.get(extended);

			if (base === undefined || !this.#closedStatics(base, depth - 1)) {
				return false;
			}
		}

		return true;
	}

	/**
	 * A member read off a class's or an interface's record, with what
	 * another declaration of the name adds: a class and an interface of
	 * one name are one type. A member two of them declare is the first
	 * declaration's where that one writes a property, optional or not,
	 * as the checker reads it, which reports the others, and a set of
	 * overloads for a method, the signatures of each in the
	 * declarations' order as far as the first property of the name,
	 * which ends them — or `undefined`, where one of those methods or
	 * any property of the name is optional. It is not read beside an
	 * accessor, or for an
	 * interface declared on both sides of the class, whose record does
	 * not keep that order. One that a declaration writes and another
	 * inherits is not read.
	 * @param type The record's type ID.
	 * @param found What the record itself answered.
	 * @param name The member's name.
	 * @param depth How many hops remain.
	 * @returns The member's type ID, `TYPE_NONE` when unknown.
	 */
	#withCompanions(
		type: number,
		found: number,
		name: string,
		depth: number,
	): number {
		const companions = this.#companions.get(type);

		if (companions === undefined || depth <= 1) {
			return found;
		}

		const generic = this.#genericCompanions.has(type);
		const flags = this.#declaredFlags(type, name);
		const own = flags !== -1;
		const parts = own ? [found] : [];
		const writers = own ? [type] : [];
		const kinds = own ? [flags] : [];

		for (let i = 0; i < companions.length; i++) {
			const other = this.#namedMember(companions[i], name, depth - 1);
			const theirs = this.#declaredFlags(companions[i], name);

			if (theirs !== -1) {
				writers.push(companions[i]);
				kinds.push(theirs);
				parts.push(
					generic ? this.#recast(companions[i], type, other) : other,
				);
			} else if (other !== TYPE_NONE && !generic) {
				if (found !== TYPE_NONE) {
					return TYPE_NONE;
				}

				found = other;
			}
		}

		if (parts.length === 0) {
			return found;
		}

		// One a declaration writes, beside one another inherits.
		if (!own && found !== TYPE_NONE) {
			return TYPE_NONE;
		}

		if (parts.length === 1) {
			return parts[0];
		}

		if (this.#interleavedCompanions.has(type)) {
			return TYPE_NONE;
		}

		// The declarations, in the order they are written.
		const order: number[] = [];
		const starts: number[] = [];
		let all = 0;

		for (let i = 0; i < parts.length; i++) {
			const node = this.#companionNodes.get(writers[i]);

			if (node === undefined) {
				return TYPE_NONE;
			}

			const at = this.#reader.start(node);
			let slot = order.length;

			while (slot > 0 && starts[slot - 1] > at) {
				slot--;
			}

			order.splice(slot, 0, i);
			starts.splice(slot, 0, at);
			all |= this.#declaredKinds(writers[i], name);
		}

		if ((all & (TMF_GETTER | TMF_SETTER)) !== 0) {
			return TYPE_NONE;
		}

		// The first written is the one read, where it is a property.
		if ((kinds[order[0]] & TMF_METHOD) === 0) {
			return parts[order[0]];
		}

		// The methods, as far as the first property of the name.
		const methods: number[] = [];
		let optional = all & TMF_OPTIONAL;

		for (let i = 0; i < order.length; i++) {
			const at = order[i];

			if ((kinds[at] & TMF_METHOD) === 0) {
				break;
			}

			optional |= kinds[at] & TMF_OPTIONAL;
			methods.push(
				(kinds[at] & TMF_OPTIONAL) !== 0
					? this.#withoutUndefined(parts[at])
					: parts[at],
			);

			if (
				(this.#declaredKinds(writers[at], name) & DECLARED_PROPERTY) !==
				0
			) {
				break;
			}
		}

		const joined =
			methods.length === 1 ? methods[0] : this.#joinedOverloads(methods);

		// One of them optional, or a property, and it may be absent.
		return joined === TYPE_NONE || optional === 0
			? joined
			: this.#union([joined, TYPE_UNDEFINED], 0);
	}

	/**
	 * What a record's own members of a name are between them: every
	 * one's kind, not the first's alone.
	 * @param type The record's type ID.
	 * @param name The members' name.
	 * @returns `TMF_METHOD` where one is a method; where one is not,
	 *      `DECLARED_PROPERTY`, with whether it is an accessor and
	 *      whether it is optional, as `TMF_*` flags; `0` when the
	 *      declaration writes no such member.
	 */
	#declaredKinds(type: number, name: string): number {
		const builder = this.#builder;
		const nameId = builder.stringId(name);
		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);
		let kinds = 0;

		for (let i = 0; i < count; i++) {
			const flags = builder.memberField(first + i, TM_FLAGS);

			if (
				builder.memberField(first + i, TM_NAME) === nameId &&
				(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) === 0
			) {
				kinds |=
					(flags & TMF_METHOD) === 0
						? (flags & (TMF_OPTIONAL | TMF_GETTER | TMF_SETTER)) |
							DECLARED_PROPERTY
						: TMF_METHOD;
			}
		}

		return kinds;
	}

	/**
	 * What a record's own members of a name come to where one is a
	 * method and another a property. The first written says which the
	 * name is. A property after a method is kept beside it and adds no
	 * signature, and a method after a property is an error the checker
	 * leaves out, so the methods that count are those written before
	 * the first property.
	 * @param type The record's type ID.
	 * @param name The members' name.
	 * @returns `TMF_METHOD` where the first is a method, and
	 *      `TMF_OPTIONAL` where one that is kept is optional.
	 */
	#keptKinds(type: number, name: string): number {
		const builder = this.#builder;
		const nameId = builder.stringId(name);
		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);
		let kept = 0;
		let seen = false;
		let property = false;

		for (let i = 0; i < count; i++) {
			const flags = builder.memberField(first + i, TM_FLAGS);

			if (
				builder.memberField(first + i, TM_NAME) !== nameId ||
				(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0
			) {
				continue;
			}

			if ((flags & TMF_METHOD) === 0) {
				property = true;
			} else if (property) {
				continue;
			} else if (!seen) {
				kept |= TMF_METHOD;
			}

			seen = true;
			kept |= flags & TMF_OPTIONAL;
		}

		return kept;
	}

	/**
	 * The flags of the member of a name among a record's own: what the
	 * declaration writes, and nothing a base adds.
	 * @param type The record's type ID.
	 * @param name The member's name.
	 * @returns Whether it is a method, optional, or an accessor, as
	 *      `TMF_*` flags; `-1` when the declaration writes no such member.
	 */
	#declaredFlags(type: number, name: string): number {
		const builder = this.#builder;
		const nameId = builder.stringId(name);

		if (nameId === -1) {
			return -1;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				builder.memberField(first + i, TM_NAME) === nameId &&
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
					0
			) {
				return (
					builder.memberField(first + i, TM_FLAGS) &
					(TMF_METHOD | TMF_OPTIONAL | TMF_GETTER | TMF_SETTER)
				);
			}
		}

		return -1;
	}

	/**
	 * Rewrites a member's type read off one declaration of a generic
	 * name for another's type parameters: the `T` of `class Box<T>` and
	 * of `interface Box<T>` are two records and one parameter. The
	 * checker asks that every declaration write the same list, and
	 * reads one that does not by its names: the `U` of
	 * `interface M<U, T>` is the `U` of `class M<T, U>`.
	 * @param companion The record the type was read off.
	 * @param type The record whose type parameters it is to mention.
	 * @param found The member's type ID, or `TYPE_NONE`.
	 * @returns The type ID, `TYPE_NONE` where the first list has a name
	 *      the second has not.
	 */
	#recast(companion: number, type: number, found: number): number {
		if (found < TYPE_INTRINSIC_COUNT) {
			return found;
		}

		const builder = this.#builder;
		const from = this.#companionParameters(companion);
		const to = this.#companionParameters(type);
		const named: number[] = [];

		for (let i = 0; i < from.length; i++) {
			if (from[i] === TYPE_NONE) {
				return TYPE_NONE;
			}

			const name = builder.symbolField(
				builder.typeField(from[i], TY_SYMBOL) - 1,
				SY_NAME,
			);
			let same = TYPE_NONE;

			for (let j = 0; j < to.length && same === TYPE_NONE; j++) {
				if (
					to[j] !== TYPE_NONE &&
					builder.symbolField(
						builder.typeField(to[j], TY_SYMBOL) - 1,
						SY_NAME,
					) === name
				) {
					same = to[j];
				}
			}

			if (same === TYPE_NONE) {
				return TYPE_NONE;
			}

			named.push(same);
		}

		return this.#instantiate(found, from, named, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * The type parameters of the declaration a companion record was made
	 * for.
	 * @param type The record's type ID.
	 * @returns The parameters' type IDs, none for a record of no note.
	 */
	#companionParameters(type: number): number[] {
		const node = this.#companionNodes.get(type);

		return node === undefined
			? []
			: this.#parameterTypes(this.#typeParameters(node));
	}

	/**
	 * What a type's index signature says a key holds: the signature's own
	 * type, with no `undefined` added, which is the checker's answer
	 * without `noUncheckedIndexedAccess`. A number key is covered by a
	 * number signature first and a string one after; any other key by a
	 * string signature alone. An array and a tuple answer a number key with
	 * what iterating them yields.
	 * @param type The object's type ID.
	 * @param numeric Whether the key is a number.
	 * @param depth How many hops remain.
	 * @returns The type ID, `TYPE_NONE` when no signature covers the key.
	 */
	#indexType(type: number, numeric: boolean, depth: number): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);
		const shape = builder.typeField(type, TY_SHAPE);
		const pool = builder.typeField(type, TY_DATA0);

		// A type parameter is indexed as its constraint is.
		if (flags === TYF_TYPE_PARAMETER) {
			return this.#indexType(pool, numeric, depth - 1);
		}

		// A union first, for the reason `#widen()` gives.
		if ((flags & (TYF_UNION | TYF_INTERSECTION)) !== 0) {
			const every = (flags & TYF_UNION) !== 0;
			const count = builder.poolCount(pool);
			const parts: number[] = [];

			for (let i = 0; i < count; i++) {
				const found = this.#indexType(
					builder.poolItem(pool, i),
					numeric,
					depth - 1,
				);

				if (found === TYPE_NONE) {
					if (every) {
						return TYPE_NONE;
					}
				} else if (parts.indexOf(found) === -1) {
					parts.push(found);
				}
			}

			if (parts.length < 2) {
				return parts.length === 0 ? TYPE_NONE : parts[0];
			}

			return every
				? this.#union(parts, 0)
				: this.#intersection(parts, 0, false);
		}

		if ((shape & (TYS_ARRAY | TYS_TUPLE)) !== 0) {
			return numeric ? this.#elementType(type) : TYPE_NONE;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			// Every reference this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(type, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			return target === 0
				? TYPE_NONE
				: this.#applied(
						type,
						target - 1,
						this.#indexType(
							builder.declaredType(target - 1),
							numeric,
							depth - 1,
						),
					);
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);
		let string = TYPE_NONE;

		for (let i = 0; i < count; i++) {
			const memberFlags = builder.memberField(first + i, TM_FLAGS);

			if (numeric && (memberFlags & TMF_INDEX_NUMBER) !== 0) {
				return builder.memberField(first + i, TM_TYPE);
			}

			if (
				string === TYPE_NONE &&
				(memberFlags & TMF_INDEX_STRING) !== 0
			) {
				string = builder.memberField(first + i, TM_TYPE);
			}
		}

		if (string !== TYPE_NONE) {
			return string;
		}

		// Heritage: `extends` bases of classes and interfaces.
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const bases = builder.poolCount(pool);

			for (let i = 0; i < bases; i++) {
				const found = this.#indexType(
					builder.poolItem(pool, i),
					numeric,
					depth - 1,
				);

				if (found !== TYPE_NONE) {
					return found;
				}
			}
		}

		return TYPE_NONE;
	}

	/**
	 * The type of a member under a well-known symbol, `x[Symbol.iterator]`,
	 * read off the list a type keeps of what its member run leaves out:
	 * this file's own record, or the record of the buffer that declares
	 * the type — the standard library's for an array and for the
	 * interface a primitive is boxed as. A union has the member every
	 * constituent has. A tuple, an intersection, an enum, an import
	 * binding, and an object literal do not answer.
	 * @param type The object's type ID.
	 * @param name The string ID of the member's name, `[Symbol.iterator]`.
	 * @param depth How many more types the lookup may go through.
	 * @returns The type ID, `TYPE_NONE` when unknown.
	 */
	#symbolMember(type: number, name: number, depth: number): number {
		if (type === TYPE_NONE || depth === 0) {
			return TYPE_NONE;
		}

		// Whatever is read off an `any` is `any`, by any key.
		if (type === TYPE_ANY) {
			return TYPE_ANY;
		}

		const builder = this.#builder;

		// A primitive has the members of the interface it is boxed as.
		const boxed = this.#boxedName(type);

		if (boxed !== null) {
			// No other file's member is under a symbol this one made.
			if (this.#isMadeName(name)) {
				return TYPE_NONE;
			}

			const library = this.#library;
			const declared =
				library === null
					? TYPE_NONE
					: this.#foreignDeclared(library, boxed);

			return library === null || declared === TYPE_NONE
				? TYPE_NONE
				: this.#foreignSymbolMember(
						library,
						declared,
						builder.stringAt(name),
						depth,
					);
		}

		if (type < TYPE_INTRINSIC_COUNT) {
			return TYPE_NONE;
		}

		const flags = builder.typeField(type, TY_FLAGS);
		const shape = builder.typeField(type, TY_SHAPE);

		// A type parameter has the members its constraint has.
		if (flags === TYF_TYPE_PARAMETER) {
			return this.#symbolMember(
				builder.typeField(type, TY_DATA0),
				name,
				depth - 1,
			);
		}

		// A union has what every constituent has.
		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);
			const parts: number[] = [];

			for (let i = 0; i < count; i++) {
				const found = this.#symbolMember(
					builder.poolItem(pool, i),
					name,
					depth - 1,
				);

				if (found === TYPE_NONE) {
					return TYPE_NONE;
				}

				parts.push(found);
			}

			return this.#union(parts, 0);
		}

		/*
		 * An intersection has what any constituent has, and where several
		 * do, all of them at once. A constituent with no answer has to be
		 * one that is known to declare no such member.
		 */
		if ((flags & TYF_INTERSECTION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);
			const parts: number[] = [];

			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);
				const found = this.#symbolMember(part, name, depth - 1);

				if (found === TYPE_NONE) {
					if (!this.#lacksSymbolMembers(part, depth - 1)) {
						return TYPE_NONE;
					}
				} else if (parts.indexOf(found) === -1) {
					parts.push(found);
				}
			}

			if (parts.length < 2) {
				return parts.length === 0 ? TYPE_NONE : parts[0];
			}

			return this.#intersection(parts, 0, false);
		}

		if (flags !== TYF_OBJECT) {
			return TYPE_NONE;
		}

		// A tuple has the members an array of its elements has.
		if ((shape & TYS_TUPLE) !== 0) {
			const element = this.#tupleElementType(type);

			return element === TYPE_NONE
				? TYPE_NONE
				: this.#symbolMember(
						builder.internType(
							TYF_OBJECT,
							TYS_REFERENCE | TYS_ARRAY | (shape & TYS_READONLY),
							this.#libSymbol(
								(shape & TYS_READONLY) !== 0
									? "ReadonlyArray"
									: "Array",
							) + 1,
							builder.poolList([element]),
							0,
						),
						name,
						depth - 1,
					);
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			// An import binding standing where a value does is no instance.
			if ((shape & TYS_FOREIGN) !== 0) {
				return TYPE_NONE;
			}

			const symbol = builder.typeField(type, TY_SYMBOL);
			const target = builder.symbolField(symbol - 1, SY_TARGET);

			// A name this file does not declare is read where it is declared.
			if (
				target === 0 ||
				(builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL &&
					!this.#importedAliases.has(target - 1))
			) {
				// A symbol of another file than the type's is no key to it.
				if (this.#isMadeName(name)) {
					const from = this.#sourceOf(symbol - 1);

					if (from === null || !this.#sharesSymbol(from, name)) {
						return TYPE_NONE;
					}
				}

				return this.#foreignReferenceSymbolMember(
					type,
					symbol - 1,
					builder.stringAt(name),
					depth,
				);
			}

			/*
			 * A type alias of another file is copied here with what it
			 * lists under a symbol this file shares, and nothing under
			 * any other.
			 */
			if (builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL) {
				const from = this.#sourceOf(symbol - 1);

				if (
					!this.#isMadeName(name) ||
					from === null ||
					!this.#sharesSymbol(from, name)
				) {
					return TYPE_NONE;
				}
			}

			return this.#applied(
				type,
				target - 1,
				this.#symbolMember(
					builder.declaredType(target - 1),
					name,
					depth - 1,
				),
			);
		}

		const extra = builder.extraMembers(type);
		const length = extra === 0 ? 0 : builder.poolCount(extra);

		for (let i = 1; i < length; i += MEMBER_WORDS) {
			const found = builder.poolItem(extra, i + TM_FLAGS);

			if (
				(found & TMF_SYMBOL) !== 0 &&
				builder.poolItem(extra, i + TM_NAME) === name
			) {
				const stated = builder.poolItem(extra, i + TM_TYPE);

				// An optional member may be absent, as one under a name.
				return stated !== TYPE_NONE && (found & TMF_OPTIONAL) !== 0
					? this.#union([stated, TYPE_UNDEFINED], 0)
					: stated;
			}
		}

		/*
		 * A class's constructor inherits the static members of the classes
		 * its instance extends: those of this file, and what the
		 * standard library's constructor of a class of its own declares,
		 * since a base of another file has its statics there. One that
		 * extends nothing is a
		 * function like any other, and has what `Function` declares,
		 * `[Symbol.hasInstance]` say, where every static member it has
		 * is known.
		 */
		if ((shape & TYS_CONSTRUCTOR) !== 0) {
			const instance = builder.typeField(type, TY_DATA1);

			if (this.#constructors.get(instance) !== type) {
				return TYPE_NONE;
			}

			const pool = builder.typeField(instance, TY_DATA0);
			const count = builder.poolCount(pool);
			let alone = !this.#openStatics.has(instance);

			for (let i = 0; i < count; i++) {
				let extended = builder.poolItem(pool, i);
				let library = TYPE_NONE;

				// A base written with type arguments is a reference.
				if (
					(builder.typeField(extended, TY_SHAPE) & TYS_REFERENCE) !==
					0
				) {
					const named = builder.typeField(extended, TY_SYMBOL) - 1;
					const target = builder.symbolField(named, SY_TARGET);

					// A static member under an unnamed key may be this one.
					library = !this.#openStatics.has(instance)
						? this.#libraryStaticSymbol(named, name, depth - 1)
						: TYPE_NONE;
					extended =
						target === 0 ||
						builder.symbolField(named, SY_ORIGIN) !== TYO_LOCAL
							? TYPE_NONE
							: builder.declaredType(target - 1);
				}

				const base = this.#constructors.get(extended);
				const found =
					base === undefined
						? library
						: this.#symbolMember(base, name, depth - 1);

				// A base answers for itself, `Function` and all.
				alone = false;

				if (found !== TYPE_NONE) {
					return found;
				}
			}

			if (!alone || this.#isMadeName(name)) {
				return TYPE_NONE;
			}

			const library = this.#library;
			const declared =
				library === null
					? TYPE_NONE
					: this.#foreignDeclared(library, "Function");

			return library === null || declared === TYPE_NONE
				? TYPE_NONE
				: this.#foreignSymbolMember(
						library,
						declared,
						builder.stringAt(name),
						depth,
					);
		}

		// Heritage: `extends` bases of classes and interfaces.
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				const found = this.#symbolMember(
					builder.poolItem(pool, i),
					name,
					depth - 1,
				);

				if (found !== TYPE_NONE) {
					return found;
				}
			}
		}

		return TYPE_NONE;
	}

	/**
	 * A member under a well-known symbol of the constructor of a class
	 * the standard library declares, `Array[Symbol.species]`: what the
	 * interface that types the value of that name declares,
	 * `ArrayConstructor`, and where it surely declares none, what
	 * `Function` does, as for any function.
	 * @param named The symbol ID of the class's name.
	 * @param name The string ID of the symbol's name, `[Symbol.species]`.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID, or `TYPE_NONE` where the name is not the
	 *      library's or the member is not in reach.
	 */
	#libraryStaticSymbol(named: number, name: number, depth: number): number {
		const builder = this.#builder;
		const library = this.#library;

		if (
			library === null ||
			depth === 0 ||
			builder.symbolField(named, SY_ORIGIN) !== TYO_LIB ||
			this.#isMadeName(name)
		) {
			return TYPE_NONE;
		}

		const reader = library.types.reader;
		const entry = library.types.exportOf(
			builder.stringAt(builder.symbolField(named, SY_NAME)),
		);
		let value =
			entry === -1 ? TYPE_NONE : reader.exportField(entry, EX_VALUE);

		// The value is typed by a name: the interface of its constructor.
		if (
			value >= TYPE_INTRINSIC_COUNT &&
			(reader.typeField(value, TY_SHAPE) & TYS_REFERENCE) !== 0
		) {
			const target = reader.symbolField(
				reader.typeField(value, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			value = target === 0 ? TYPE_NONE : reader.declaredType(target - 1);
		}

		if (
			value < TYPE_INTRINSIC_COUNT ||
			reader.typeField(value, TY_FLAGS) !== TYF_OBJECT ||
			(reader.typeField(value, TY_SHAPE) &
				~(TYS_INEXACT | TYS_CALLABLE)) !==
				TYS_INTERFACE ||
			reader.typeParameters(value) !== 0
		) {
			return TYPE_NONE;
		}

		const member = builder.stringAt(name);
		const found = this.#foreignSymbolMember(library, value, member, depth);

		if (
			found !== TYPE_NONE ||
			!this.#foreignLacksSymbols(library, value, depth)
		) {
			return found;
		}

		const declared = this.#foreignDeclared(library, "Function");

		return declared === TYPE_NONE
			? TYPE_NONE
			: this.#foreignSymbolMember(library, declared, member, depth);
	}

	/**
	 * Whether an interface of the standard library is known to have
	 * nothing a symbol is read by but the members
	 * `#foreignSymbolMember()` reads: a record that leaves out no more
	 * than its call and construct signatures, that nothing adds to,
	 * with no index signature, and whose bases are all the same. A
	 * record marked inexact with no list of what it leaves out is one
	 * with signatures alone, since the library computes no key but
	 * from a well-known symbol, which makes a list.
	 * @param source The library's buffer.
	 * @param declared The interface's type ID in that buffer.
	 * @param depth How many bases remain to follow.
	 * @returns `true` only where no other such member can be there.
	 */
	#foreignLacksSymbols(
		source: ForeignSource,
		declared: number,
		depth: number,
	): boolean {
		const reader = source.types.reader;
		const shape = reader.typeField(declared, TY_SHAPE);
		const extra = reader.listItems(reader.extraMembers(declared));

		if (
			depth === 0 ||
			(shape & ~(TYS_INEXACT | TYS_CALLABLE)) !== TYS_INTERFACE ||
			// What an inexact record leaves out is listed, or not known.
			((shape & TYS_INEXACT) !== 0 &&
				(extra.length === 0
					? (shape & TYS_CALLABLE) === 0
					: extra[0] !== 1)) ||
			(source === this.#library &&
				this.#globals.length !== 0 &&
				this.#addedTo(source, declared).length !== 0) ||
			this.#isAddedTo(source, declared) ||
			this.#mergedParts(source, declared).length !== 0
		) {
			return false;
		}

		const named = reader.typeField(declared, TY_SYMBOL);

		if (
			named === 0 ||
			this.#addsToGlobal(
				reader.string(reader.symbolField(named - 1, SY_NAME)),
			)
		) {
			return false;
		}

		const first = reader.typeField(declared, TY_MEMBER_FIRST);
		const count = reader.typeField(declared, TY_MEMBER_COUNT);

		for (let member = first; member < first + count; member++) {
			if (
				(reader.memberField(member, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
				0
			) {
				return false;
			}
		}

		// A signature keyed by a symbol is kept beside the run.
		for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
			if ((extra[i + TM_FLAGS] & TMF_SYMBOL) === 0) {
				return false;
			}
		}

		const bases = reader.listItems(reader.typeField(declared, TY_DATA0));

		for (let i = 0; i < bases.length; i++) {
			let base = bases[i];

			// A base named with type arguments is a reference to follow.
			if ((reader.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0) {
				const target = reader.symbolField(
					reader.typeField(base, TY_SYMBOL) - 1,
					SY_TARGET,
				);

				base =
					target === 0 ? TYPE_NONE : reader.declaredType(target - 1);
			}

			if (
				base === TYPE_NONE ||
				!this.#foreignLacksSymbols(source, base, depth - 1)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * What a type's index signature says a symbol holds, `only[key]` for
	 * an `interface Only { [k: symbol]: number }`: a signature keyed by
	 * `symbol`, and a string signature where there is none, which is
	 * what the checker reads a symbol by too. A member under the symbol
	 * comes before either, so the answer is given only for a class, an
	 * interface, or a type literal of this file whose record is known to
	 * hold every such member, bases and all, and to hold none under this
	 * symbol.
	 * @param type The object's type ID.
	 * @param name The string ID of the symbol's name, `[Symbol.iterator]`.
	 * @param depth How many references and bases remain to follow.
	 * @returns The type ID; `SYMBOL_INDEX_ABSENT` where the type surely
	 *      has neither a member nor a signature, and `TYPE_NONE` where
	 *      that is not known.
	 */
	#symbolIndex(type: number, name: number, depth: number): number {
		if (type < TYPE_INTRINSIC_COUNT || depth === 0) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);

		if (builder.typeField(type, TY_FLAGS) !== TYF_OBJECT) {
			return TYPE_NONE;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			if ((shape & (TYS_FOREIGN | TYS_ARRAY)) !== 0) {
				return TYPE_NONE;
			}

			const symbol = builder.typeField(type, TY_SYMBOL);
			const target = builder.symbolField(symbol - 1, SY_TARGET);

			if (
				target === 0 ||
				builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL
			) {
				return TYPE_NONE;
			}

			const found = this.#symbolIndex(
				builder.declaredType(target - 1),
				name,
				depth - 1,
			);

			return found === TYPE_NONE || found === SYMBOL_INDEX_ABSENT
				? found
				: this.#applied(type, target - 1, found);
		}

		const extra = builder.extraMembers(type);
		const length = extra === 0 ? 0 : builder.poolCount(extra);

		/*
		 * A record marked inexact for anything but its list leaves out
		 * members no list says, and a list that is short leaves out more.
		 */
		if (
			(shape &
				~(TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS | TYS_INEXACT)) !==
				0 ||
			(extra === 0
				? (shape & TYS_INEXACT) !== 0
				: builder.poolItem(extra, 0) === 0)
		) {
			return TYPE_NONE;
		}

		let found = SYMBOL_INDEX_ABSENT;

		for (let i = 1; i < length; i += MEMBER_WORDS) {
			const flags = builder.poolItem(extra, i + TM_FLAGS);

			if ((flags & TMF_INDEX_KEYED) !== 0) {
				// A key that is a union or a pattern may cover the symbol.
				if (builder.poolItem(extra, i + TM_NAME) !== TYPE_SYMBOL) {
					return TYPE_NONE;
				}

				if (found === SYMBOL_INDEX_ABSENT) {
					found = builder.poolItem(extra, i + TM_TYPE);
				}
			} else if (
				(flags & TMF_SYMBOL) === 0 ||
				builder.poolItem(extra, i + TM_NAME) === name
			) {
				// The member itself, which had no type to read.
				return TYPE_NONE;
			}
		}

		if (found === TYPE_NONE) {
			return TYPE_NONE;
		}

		if (found === SYMBOL_INDEX_ABSENT) {
			const first = builder.typeField(type, TY_MEMBER_FIRST);
			const count = builder.typeField(type, TY_MEMBER_COUNT);

			for (let i = 0; i < count; i++) {
				if (
					(builder.memberField(first + i, TM_FLAGS) &
						TMF_INDEX_STRING) !==
					0
				) {
					found = builder.memberField(first + i, TM_TYPE);

					if (found === TYPE_NONE) {
						return TYPE_NONE;
					}

					break;
				}
			}
		}

		// A base's member comes before this type's signature.
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const bases = builder.poolCount(pool);

			for (let i = 0; i < bases; i++) {
				const inherited = this.#symbolIndex(
					builder.poolItem(pool, i),
					name,
					depth - 1,
				);

				if (inherited === TYPE_NONE) {
					return TYPE_NONE;
				}

				if (found === SYMBOL_INDEX_ABSENT) {
					found = inherited;
				}
			}
		}

		return found;
	}

	/**
	 * Whether a type is known to declare no member under any symbol: a
	 * class, an interface, or a type literal of this file whose record
	 * leaves nothing out, with no index signature a symbol could be read
	 * through and no base that might have one. Anything else is not
	 * known, which is not the same as having none.
	 * @param type The type's ID.
	 * @param depth How many references and bases remain to follow.
	 * @returns `true` only where no such member can be there.
	 */
	#lacksSymbolMembers(type: number, depth: number): boolean {
		if (type < TYPE_INTRINSIC_COUNT || depth === 0) {
			return false;
		}

		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);

		if (builder.typeField(type, TY_FLAGS) !== TYF_OBJECT) {
			return false;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			if ((shape & (TYS_FOREIGN | TYS_ARRAY)) !== 0) {
				return false;
			}

			const symbol = builder.typeField(type, TY_SYMBOL);
			const target = builder.symbolField(symbol - 1, SY_TARGET);

			return (
				target !== 0 &&
				builder.symbolField(symbol - 1, SY_ORIGIN) === TYO_LOCAL &&
				this.#lacksSymbolMembers(
					builder.declaredType(target - 1),
					depth - 1,
				)
			);
		}

		// A function has `Function`'s, and the rest are no plain object.
		if (
			(shape & ~(TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS)) !== 0 ||
			builder.extraMembers(type) !== 0
		) {
			return false;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
				0
			) {
				return false;
			}
		}

		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const bases = builder.poolCount(pool);

			for (let i = 0; i < bases; i++) {
				if (
					!this.#lacksSymbolMembers(
						builder.poolItem(pool, i),
						depth - 1,
					)
				) {
					return false;
				}
			}
		}

		return true;
	}

	/**
	 * A member under a well-known symbol read through a reference to a
	 * type another buffer declares: `[Symbol.iterator]` on a
	 * `Map<string, number>`, and on a `string[]`, which is the
	 * library's `Array`. `#foreignReferenceMember()`, for a symbol.
	 * @param reference The reference's type ID.
	 * @param symbol Our symbol ID for the name it references.
	 * @param name The member's name, `[Symbol.iterator]`.
	 * @param depth How many bases remain to follow.
	 * @returns The member's type ID, `TYPE_NONE` when the buffer is out of
	 *      reach, says nothing of such a member, or is not the whole of
	 *      the type.
	 */
	#foreignReferenceSymbolMember(
		reference: number,
		symbol: number,
		name: string,
		depth: number,
	): number {
		// A global several scripts declare is asked of the first.
		const source =
			this.#sourceOf(symbol) ?? this.#mergedGlobal(symbol)[0] ?? null;
		const builder = this.#builder;

		if (source === null) {
			return TYPE_NONE;
		}

		const declared =
			this.#hiddenDeclared.get(symbol) ??
			this.#foreignDeclared(
				source,
				builder.stringAt(builder.symbolField(symbol, SY_NAME)),
			);

		if (declared === TYPE_NONE) {
			return TYPE_NONE;
		}

		const found = this.#foreignSymbolMember(source, declared, name, depth);

		if (found < TYPE_INTRINSIC_COUNT) {
			return found;
		}

		let memo = this.#appliedMemo.get(reference);
		const known = memo?.get(found);

		if (known !== undefined) {
			return known;
		}

		const type = this.#applyForeign(
			source,
			declared,
			builder.typeField(reference, TY_DATA0),
			found,
		);

		if (memo === undefined) {
			memo = new Map();
			this.#appliedMemo.set(reference, memo);
		}

		memo.set(found, type);

		return type;
	}

	/**
	 * Whether the file may itself declare more of a global: a name one of
	 * its `declare global` blocks declares, or one a statement at its
	 * top level does, which in a script is the global.
	 * @param name The global's name.
	 * @returns `true` when it does.
	 */
	#addsToGlobal(name: string): boolean {
		let adds = this.#addedGlobals.get(name);

		if (adds === undefined) {
			const reader = this.#reader;
			const body = reader.field(reader.root, NODE_A);
			const size = reader.listSize(body);

			adds = this.#ownGlobalNames()?.has(name) === true;

			for (let i = 0; i < size && !adds; i++) {
				adds = this.#declaresName(reader.listItem(body, i), name);
			}

			this.#addedGlobals.set(name, adds);
		}

		return adds;
	}

	/**
	 * The type of a member under a well-known symbol of a global class
	 * or interface several scripts declare: the member's, where one
	 * declaration alone writes it once and every declaration lists all
	 * it has. Two that write it write overloads, or one property twice,
	 * and a base's is not looked for.
	 * @param parts The buffers that declare the global between them.
	 * @param toward The one of them whose type parameters the type is to
	 *      mention.
	 * @param declared The record's type ID in that buffer.
	 * @param name The member's name, `[Symbol.iterator]`.
	 * @returns The type ID in this buffer, `TYPE_NONE` when it is not
	 *      known.
	 */
	#mergedSymbolMember(
		parts: ForeignSource[],
		toward: ForeignSource,
		declared: number,
		name: string,
	): number {
		const reader = toward.types.reader;
		const global = reader.string(
			reader.symbolField(
				reader.typeField(declared, TY_SYMBOL) - 1,
				SY_NAME,
			),
		);
		let owner = -1;
		let found = TYPE_NONE;
		let optional = false;

		for (let p = 0; p < parts.length; p++) {
			const part = parts[p].types.reader;
			const record = this.#foreignDeclared(parts[p], global);
			const extra = part.listItems(part.extraMembers(record));

			if (
				(part.typeField(record, TY_SHAPE) & TYS_INEXACT) !== 0 &&
				(extra.length === 0 || extra[0] === 0)
			) {
				return TYPE_NONE;
			}

			for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
				const flags = extra[i + TM_FLAGS];

				if (
					(flags & TMF_SYMBOL) !== 0 &&
					part.string(extra[i + TM_NAME]) === name
				) {
					if (owner !== -1) {
						return TYPE_NONE;
					}

					owner = p;
					found = extra[i + TM_TYPE];
					optional = (flags & TMF_OPTIONAL) !== 0;
				}
			}
		}

		if (owner === -1) {
			return TYPE_NONE;
		}

		const type = this.#importType(parts[owner], found, FOREIGN_DEPTH);

		return this.#reparametered(
			parts[owner],
			toward,
			global,
			type !== TYPE_NONE && optional
				? this.#union([type, TYPE_UNDEFINED], 0)
				: type,
		);
	}

	/**
	 * The type of a member under a well-known symbol of a class or
	 * interface another buffer holds, brought into this one:
	 * `#foreignMember()`, read off the list beside the member run. A
	 * type another buffer or the file itself adds to is not read, since
	 * what is added may be an overload of the member; a global several
	 * scripts declare is read where one of them alone has the member.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @param name The member's name, `[Symbol.iterator]`.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID in this buffer, in terms of the declaration's
	 *      own type parameters; `TYPE_NONE` when no such member is in
	 *      reach.
	 */
	#foreignSymbolMember(
		source: ForeignSource,
		declared: number,
		name: string,
		depth: number,
	): number {
		if (
			depth === 0 ||
			(source === this.#library &&
				this.#globals.length !== 0 &&
				this.#addedTo(source, declared).length !== 0) ||
			this.#isAddedTo(source, declared)
		) {
			return TYPE_NONE;
		}

		const parts = this.#mergedParts(source, declared);

		const reader = source.types.reader;

		if (source.origin === TYO_LIB || source.origin === TYO_GLOBAL) {
			const named = reader.typeField(declared, TY_SYMBOL);

			if (
				named !== 0 &&
				this.#addsToGlobal(
					reader.string(reader.symbolField(named - 1, SY_NAME)),
				)
			) {
				return TYPE_NONE;
			}
		}

		if (parts.length !== 0) {
			// A made symbol is one buffer's, and these are several.
			return name.startsWith("[Symbol.")
				? this.#mergedSymbolMember(parts, source, declared, name)
				: TYPE_NONE;
		}

		const extra = reader.listItems(reader.extraMembers(declared));

		for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
			const flags = extra[i + TM_FLAGS];

			if (
				(flags & TMF_SYMBOL) !== 0 &&
				reader.string(extra[i + TM_NAME]) === name
			) {
				const type = this.#importType(
					source,
					extra[i + TM_TYPE],
					FOREIGN_DEPTH,
				);

				// An optional member may be absent, as one under a name.
				return type !== TYPE_NONE && (flags & TMF_OPTIONAL) !== 0
					? this.#union([type, TYPE_UNDEFINED], 0)
					: type;
			}
		}

		const bases = reader.listItems(reader.typeField(declared, TY_DATA0));

		for (let i = 0; i < bases.length; i++) {
			let base = bases[i];
			let args = 0;

			// A base named with type arguments is a reference to follow.
			if ((reader.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0) {
				const symbol = reader.typeField(base, TY_SYMBOL) - 1;
				const target = reader.symbolField(symbol, SY_TARGET);

				args = reader.typeField(base, TY_DATA0);
				base =
					target === 0
						? Math.max(source.types.recordOf(symbol), TYPE_NONE)
						: reader.declaredType(target - 1);
			}

			if (
				base === TYPE_NONE ||
				(reader.typeField(base, TY_SHAPE) &
					(TYS_CLASS | TYS_INTERFACE)) ===
					0 ||
				(reader.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0
			) {
				continue;
			}

			const found = this.#foreignSymbolMember(
				source,
				base,
				name,
				depth - 1,
			);

			if (found === TYPE_NONE) {
				continue;
			}

			if (found < TYPE_INTRINSIC_COUNT) {
				return found;
			}

			const written = reader.listItems(args);
			const local: number[] = [];

			for (let j = 0; j < written.length; j++) {
				local.push(this.#importType(source, written[j], FOREIGN_DEPTH));
			}

			return this.#applyForeign(
				source,
				base,
				local.length === 0 ? 0 : this.#builder.poolList(local),
				found,
			);
		}

		return TYPE_NONE;
	}

	/**
	 * The type a computed read produces, from the object's type and the
	 * key's. A key of one literal type names a member; a `string` or a
	 * `number` key is read through an index signature; a tuple is read by
	 * position and an array by element.
	 * @param object The object's type ID.
	 * @param index The key's type ID, `TYPE_NONE` when unknown.
	 * @returns The type ID, `TYPE_NONE` when unknown.
	 */
	#keyedMember(object: number, index: number): number {
		const builder = this.#builder;
		const target = this.#aliasedType(object);

		// Whatever is read off an `any` is `any`, by any key.
		if (target === TYPE_ANY) {
			return TYPE_ANY;
		}

		const shape = builder.typeField(target, TY_SHAPE);
		const flags =
			index === TYPE_NONE ? 0 : builder.typeField(index, TY_FLAGS);

		if ((shape & TYS_TUPLE) !== 0 && (flags & TYF_NUMBER_LITERAL) !== 0) {
			const at = this.#numericLiteralValue(index);

			return at >= 0 ? this.#tupleIndexType(target, at) : TYPE_NONE;
		}

		/*
		 * A string key names a member — `arr["length"]` is a number — and
		 * only an index reads an element. A symbol is no index either.
		 */
		if (
			(shape & TYS_ARRAY) !== 0 &&
			(flags & (TYF_STRING_LIKE | TYF_SYMBOL_LIKE)) === 0
		) {
			const pool = builder.typeField(target, TY_DATA0);

			return builder.poolCount(pool) > 0
				? builder.poolItem(pool, 0)
				: TYPE_NONE;
		}

		if (flags === TYF_STRING_LITERAL) {
			return this.#memberType(
				object,
				builder.stringAt(builder.typeField(index, TY_DATA0)),
				MEMBER_LOOKUP_DEPTH,
			);
		}

		if (flags === TYF_NUMBER_LITERAL) {
			const at = this.#numericLiteralValue(index);

			return at >= 0
				? this.#memberType(object, String(at), MEMBER_LOOKUP_DEPTH)
				: TYPE_NONE;
		}

		if (index === TYPE_STRING || index === TYPE_NUMBER) {
			return this.#indexType(
				object,
				index === TYPE_NUMBER,
				MEMBER_LOOKUP_DEPTH,
			);
		}

		return TYPE_NONE;
	}

	//-------------------------------------------------------------------------
	// Annotation conversion
	//-------------------------------------------------------------------------

	/**
	 * The type a `TSTypeAnnotation` wrapper denotes.
	 * @param annotation The wrapper's node index, or `0` for none.
	 * @returns The type ID, `TYPE_NONE` for an absent annotation.
	 */
	#annotated(annotation: number): number {
		if (annotation === 0) {
			return TYPE_NONE;
		}

		return this.#convert(this.#reader.field(annotation, NODE_A));
	}

	/**
	 * Converts a written type to a type record, memoized per node.
	 * @param node The type node's index.
	 * @returns The type ID, never `TYPE_NONE`.
	 */
	#convert(node: number): number {
		let type = this.#nodeTypeMemo.get(node);

		if (type !== undefined) {
			return type;
		}

		type = this.#convertUncached(node);
		this.#nodeTypeMemo.set(node, type);
		this.#record(node, type);

		return type;
	}

	/**
	 * The conversion behind `#convert()`.
	 * @param node The type node's index.
	 * @returns The type ID.
	 */
	#convertUncached(node: number): number {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_TSAnyKeyword:
				return TYPE_ANY;
			case N_TSUnknownKeyword:
				return TYPE_UNKNOWN;
			case N_TSNeverKeyword:
				return TYPE_NEVER;
			case N_TSVoidKeyword:
				return TYPE_VOID;
			case N_TSUndefinedKeyword:
				return TYPE_UNDEFINED;
			case N_TSNullKeyword:
				return TYPE_NULL;
			case N_TSStringKeyword:
				return TYPE_STRING;
			case N_TSNumberKeyword:
				return TYPE_NUMBER;
			case N_TSBigIntKeyword:
				return TYPE_BIGINT;
			case N_TSBooleanKeyword:
				return TYPE_BOOLEAN;
			case N_TSSymbolKeyword:
				return TYPE_SYMBOL;
			case N_TSObjectKeyword:
				return TYPE_OBJECT;

			case N_TSLiteralType:
				return this.#literalType(reader.field(node, NODE_A));

			case N_TSTemplateLiteralType:
				return this.#templateType(node);

			case N_TSUnionType: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);
				const parts: number[] = [];

				for (let i = 0; i < size; i++) {
					parts.push(this.#convert(reader.listItem(list, i)));
				}

				return this.#union(parts, node);
			}

			case N_TSIntersectionType: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);
				const parts: number[] = [];

				for (let i = 0; i < size; i++) {
					parts.push(this.#convert(reader.listItem(list, i)));
				}

				return this.#intersection(
					parts,
					node,
					this.#keepsEmptyObject(list, parts),
				);
			}

			case N_TSArrayType:
				return this.#arrayType(
					this.#convert(reader.field(node, NODE_A)),
					node,
				);

			case N_TSTupleType:
				return this.#tupleType(node, false);

			case N_TSFunctionType:
				return this.#signatureType(
					reader.field(node, NODE_A),
					reader.field(node, NODE_B),
					reader.field(node, NODE_C),
					false,
					false,
					node,
				);

			case N_TSConstructorType: {
				const instance = this.#annotated(reader.field(node, NODE_B));

				const made = this.#builder.addType(
					TYF_OBJECT,
					TYS_FUNCTION | TYS_CONSTRUCTOR,
					0,
					this.#parameterPool(reader.field(node, NODE_A)),
					instance,
					0,
					0,
					this.#handle(node),
				);

				if (this.#poolMarkers !== 0) {
					this.#builder.setParameterMarkers(made, this.#poolMarkers);
				}

				return made;
			}

			case N_TSTypeLiteral: {
				const [first, count, extra] = this.#signatureMembers(
					reader.field(node, NODE_A),
				);
				const made = this.#builder.addType(
					TYF_OBJECT,
					TYS_ANONYMOUS | extra,
					0,
					0,
					0,
					first,
					count,
					this.#handle(node),
				);

				this.#noteSignatures(made);

				return made;
			}

			case N_TSTypeReference:
				return this.#typeReference(node);

			case N_TSTypeQuery:
				return this.#typeQuery(node);

			case N_TSThisType:
				return this.#polymorphicThis(node);

			/*
			 * `readonly` only marks a type. `keyof` computes one, which is
			 * done where the operand's members are all in this file, and
			 * `unique symbol` is a symbol type of the declaration's own.
			 */
			case N_TSTypeOperator: {
				const operator = reader.field(node, NODE_B);

				if (operator === T_readonly) {
					return this.#readonlyType(node);
				}

				if (operator === T_unique) {
					return this.#builder.addType(
						TYF_UNIQUE_SYMBOL,
						0,
						0,
						0,
						0,
						0,
						0,
						this.#handle(node),
					);
				}

				const keys =
					operator === T_keyof ? this.#keyofType(node) : TYPE_NONE;

				return keys === TYPE_NONE ? this.#deferred(node) : keys;
			}

			case N_TSIndexedAccessType: {
				const found = this.#indexedAccessType(node);

				return found === TYPE_NONE ? this.#deferred(node) : found;
			}

			/*
			 * A predicate signature returns a boolean — unless it asserts,
			 * in which case it returns nothing at all.
			 */
			case N_TSTypePredicate:
				return reader.field(node, NODE_C) === 1
					? TYPE_VOID
					: TYPE_BOOLEAN;

			/*
			 * Named, optional, and rest elements exist only inside tuples,
			 * and `#tupleElement()` unwraps them there; everything else
			 * unmodeled defers.
			 */
			default:
				return this.#deferred(node);
		}
	}

	/**
	 * The type `keyof T` denotes: the union of the names `T` declares, each
	 * as a literal type.
	 * @param node The `TSTypeOperator` node's index.
	 * @returns The type ID, `TYPE_NONE` when the names are not all known.
	 */
	#keyofType(node: number): number {
		const keys: number[] = [];

		if (
			!this.#keysOf(
				this.#convert(this.#reader.field(node, NODE_A)),
				MEMBER_LOOKUP_DEPTH,
				keys,
			)
		) {
			return TYPE_NONE;
		}

		return keys.length === 0 ? TYPE_NEVER : this.#union(keys, node);
	}

	/**
	 * Collects the keys of an object type: a literal type for each named
	 * member, `string | number` for a string index signature and `number`
	 * for a number one. Only a type whose members are stated in full and
	 * for good answers: an exact type literal, by itself or behind a name
	 * with no type arguments. An interface does not, since any other
	 * declaration of it — in another file, too — adds to its keys; nor
	 * does a class, whose private members are no keys.
	 * @param type The type ID.
	 * @param depth How many names remain to follow.
	 * @param keys Where to add the key types.
	 * @returns `false` when the keys are not all known.
	 */
	#keysOf(type: number, depth: number, keys: number[]): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);

		if (builder.typeField(type, TY_FLAGS) !== TYF_OBJECT) {
			return false;
		}

		if (shape === TYS_REFERENCE) {
			if (builder.typeField(type, TY_DATA0) !== 0) {
				return false;
			}

			// Every reference this walk writes carries a symbol.
			const target = builder.symbolField(
				builder.typeField(type, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			return (
				target !== 0 &&
				this.#keysOf(this.#declaredAhead(target - 1), depth - 1, keys)
			);
		}

		/*
		 * Only a type literal is closed. An interface can be added to by
		 * another declaration of it, in this file or in any other, and a
		 * class's private members are no keys.
		 */
		if (shape !== TYS_ANONYMOUS) {
			return false;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			const flags = builder.memberField(first + i, TM_FLAGS);

			if ((flags & TMF_INDEX_STRING) !== 0) {
				keys.push(TYPE_STRING, TYPE_NUMBER);
				continue;
			}

			if ((flags & TMF_INDEX_NUMBER) !== 0) {
				keys.push(TYPE_NUMBER);
				continue;
			}

			const nameId = builder.memberField(first + i, TM_NAME);
			const name = builder.stringAt(nameId);
			const code = name.length === 0 ? 0 : name.charCodeAt(0);

			/*
			 * A key written as a number is the number it spells, which is
			 * read here only from an index's plain digits.
			 */
			if (indexOfName(name) !== -1) {
				keys.push(
					builder.internType(TYF_NUMBER_LITERAL, 0, 0, nameId, 0),
				);
			} else if ((code >= 48 && code <= 57) || code === 46) {
				return false;
			} else {
				keys.push(
					builder.internType(TYF_STRING_LITERAL, 0, 0, nameId, 0),
				);
			}
		}

		return true;
	}

	/**
	 * The type an indexed access type denotes, `T[K]`: what reading the
	 * key off the object type gives, for a key that is one literal type, a
	 * union of them, `string`, or `number`.
	 * @param node The `TSIndexedAccessType` node's index.
	 * @returns The type ID, `TYPE_NONE` when the read is not settled here.
	 */
	#indexedAccessType(node: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const object = this.#convert(reader.field(node, NODE_A));
		const index = this.#convert(reader.field(node, NODE_B));
		const key = this.#aliasedType(index);
		const flags = builder.typeField(key, TY_FLAGS);

		if ((flags & TYF_UNION) === 0) {
			return this.#accessedType(object, key);
		}

		const pool = builder.typeField(key, TY_DATA0);
		const count = builder.poolCount(pool);
		const parts: number[] = [];

		for (let i = 0; i < count; i++) {
			const found = this.#accessedType(
				object,
				this.#aliasedType(builder.poolItem(pool, i)),
			);

			if (found === TYPE_NONE) {
				return TYPE_NONE;
			}

			parts.push(found);
		}

		return this.#union(parts, node);
	}

	/**
	 * What one key of an indexed access type reads.
	 * @param object The object type's ID.
	 * @param key The key's type ID, no union and no alias.
	 * @returns The type ID, `TYPE_NONE` for a key that settles nothing.
	 */
	#accessedType(object: number, key: number): number {
		const flags = this.#builder.typeField(key, TY_FLAGS);

		return flags === TYF_STRING_LITERAL ||
			flags === TYF_NUMBER_LITERAL ||
			key === TYPE_STRING ||
			key === TYPE_NUMBER
			? this.#keyedMember(object, key)
			: TYPE_NONE;
	}

	/**
	 * The type a template literal type denotes. One with no placeholder is
	 * the string literal it spells. Any other is a record of its pattern:
	 * the text parts around the placeholders, escapes resolved, and the
	 * placeholders' types.
	 * @param node The `TSTemplateLiteralType` or `TemplateLiteral` node.
	 * @returns The type ID.
	 */
	#templateType(node: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const quasis = reader.field(node, NODE_A);
		const types = reader.field(node, NODE_B);
		const holes = reader.listSize(types);
		const typeIds: number[] = [];
		const textIds: number[] = [];

		for (let i = 0; i < holes; i++) {
			typeIds.push(this.#convert(reader.listItem(types, i)));
		}

		for (let i = 0; i < reader.listSize(quasis); i++) {
			const quasi = reader.listItem(quasis, i);

			textIds.push(
				builder.intern(
					decodeEscapes(
						reader.source.slice(
							reader.field(quasi, NODE_A),
							reader.field(quasi, NODE_B),
						),
						true,
					),
				),
			);
		}

		if (holes === 0 && textIds.length === 1) {
			return builder.internType(TYF_STRING_LITERAL, 0, 0, textIds[0], 0);
		}

		// A pattern always has one more text part than it has placeholders.
		if (textIds.length !== holes + 1) {
			return builder.internType(TYF_TEMPLATE_LITERAL, 0, 0, 0, 0);
		}

		const spelled = this.#spellTemplate(textIds, typeIds, node);

		if (spelled !== TYPE_NONE) {
			return spelled;
		}

		const key = `${textIds.join(",")};${typeIds.join(",")}`;
		let type = this.#templates.get(key);

		if (type === undefined) {
			type = builder.addType(
				TYF_TEMPLATE_LITERAL,
				0,
				0,
				builder.poolList(textIds),
				builder.poolList(typeIds),
				0,
				0,
				this.#handle(node),
			);
			this.#templates.set(key, type);
		}

		return type;
	}

	/**
	 * The union of string literals a template literal type spells out when
	 * every placeholder is a literal type or a union of them:
	 * `\`x${"a" | "b"}\`` is `"xa" | "xb"`.
	 * @param textIds The string IDs of the text parts.
	 * @param typeIds The placeholders' type IDs, one fewer.
	 * @param node The node the template was written at.
	 * @returns The type ID, `TYPE_NONE` when a placeholder is anything
	 *      else or the strings are too many to list.
	 */
	#spellTemplate(textIds: number[], typeIds: number[], node: number): number {
		const builder = this.#builder;
		let texts = [builder.stringAt(textIds[0])];

		for (let i = 0; i < typeIds.length; i++) {
			const type = this.#aliasedType(typeIds[i]);
			const spellings: string[] = [];

			if ((builder.typeField(type, TY_FLAGS) & TYF_UNION) !== 0) {
				const pool = builder.typeField(type, TY_DATA0);
				const count = builder.poolCount(pool);

				for (let j = 0; j < count; j++) {
					const spelling = this.#spelling(
						this.#aliasedType(builder.poolItem(pool, j)),
					);

					if (spelling === null) {
						return TYPE_NONE;
					}

					spellings.push(spelling);
				}
			} else if (type === TYPE_BOOLEAN) {
				// `boolean` is `false | true`, in the checker's order.
				spellings.push("false", "true");
			} else {
				const spelling = this.#spelling(type);

				if (spelling === null) {
					return TYPE_NONE;
				}

				spellings.push(spelling);
			}

			if (texts.length * spellings.length > INTERSECTION_ALTERNATIVES) {
				return TYPE_NONE;
			}

			const after = builder.stringAt(textIds[i + 1]);
			const next: string[] = [];

			for (let j = 0; j < texts.length; j++) {
				for (let k = 0; k < spellings.length; k++) {
					next.push(texts[j] + spellings[k] + after);
				}
			}

			texts = next;
		}

		const parts: number[] = [];

		for (let i = 0; i < texts.length; i++) {
			parts.push(
				builder.internType(
					TYF_STRING_LITERAL,
					0,
					0,
					builder.intern(texts[i]),
					0,
				),
			);
		}

		return this.#union(parts, node);
	}

	/**
	 * How a literal type is spelled inside a template: a string as itself,
	 * a whole number by its digits, `true` and `false` by name.
	 * @param type The type ID, no alias.
	 * @returns The text, or `null` for a type that spells no one string
	 *      here — a number written any other way among them.
	 */
	#spelling(type: number): string | null {
		const builder = this.#builder;

		if (type === TYPE_TRUE) {
			return "true";
		}

		if (type === TYPE_FALSE) {
			return "false";
		}

		const flags = builder.typeField(type, TY_FLAGS);

		if (flags !== TYF_STRING_LITERAL && flags !== TYF_NUMBER_LITERAL) {
			return null;
		}

		const text = builder.stringAt(builder.typeField(type, TY_DATA0));

		return flags === TYF_STRING_LITERAL || indexOfName(text) !== -1
			? text
			: null;
	}

	/**
	 * Whether a string is one a template literal type matches. Only a
	 * pattern whose placeholders are all `string` is decided: the text has
	 * to begin with the first part, end with the last, and hold the parts
	 * between in order, each found at its first chance — which is how the
	 * checker matches one.
	 * @param template The template literal type's ID.
	 * @param text The string.
	 * @returns `UNIT_SAME` for a match, `UNIT_DIFFERENT` for none, and
	 *      `UNIT_UNKNOWN` for a pattern this does not decide.
	 */
	#templateMatch(template: number, text: string): number {
		const builder = this.#builder;
		const parts = builder.typeField(template, TY_DATA0);
		const types = builder.typeField(template, TY_DATA1);
		const holes = builder.poolCount(types);

		if (parts === 0) {
			return UNIT_UNKNOWN;
		}

		for (let i = 0; i < holes; i++) {
			if (builder.poolItem(types, i) !== TYPE_STRING) {
				return UNIT_UNKNOWN;
			}
		}

		const first = builder.stringAt(builder.poolItem(parts, 0));
		const last = builder.stringAt(builder.poolItem(parts, holes));
		const end = text.length - last.length;

		if (
			end < first.length ||
			!text.startsWith(first) ||
			!text.endsWith(last)
		) {
			return UNIT_DIFFERENT;
		}

		let at = first.length;

		for (let i = 1; i < holes; i++) {
			const part = builder.stringAt(builder.poolItem(parts, i));
			const found = text.indexOf(part, at);

			if (found === -1 || found + part.length > end) {
				return UNIT_DIFFERENT;
			}

			at = found + part.length;
		}

		return UNIT_SAME;
	}

	/**
	 * Drops from a union's constituents the string literals a template
	 * literal type beside them already matches: `\`a${string}\` | "ab"` is
	 * the template alone.
	 * @param ids The constituent type IDs, changed in place.
	 * @returns Nothing.
	 */
	#dropMatched(ids: number[]): void {
		const builder = this.#builder;
		const templates: number[] = [];

		for (let i = 0; i < ids.length; i++) {
			const type = this.#aliasedType(ids[i]);

			if (builder.typeField(type, TY_FLAGS) === TYF_TEMPLATE_LITERAL) {
				templates.push(type);
			}
		}

		if (templates.length === 0) {
			return;
		}

		for (let i = ids.length - 1; i >= 0; i--) {
			const type = this.#aliasedType(ids[i]);

			if (builder.typeField(type, TY_FLAGS) !== TYF_STRING_LITERAL) {
				continue;
			}

			const text = builder.stringAt(builder.typeField(type, TY_DATA0));

			for (let j = 0; j < templates.length; j++) {
				if (this.#templateMatch(templates[j], text) === UNIT_SAME) {
					ids.splice(i, 1);
					break;
				}
			}
		}
	}

	/**
	 * The literal type a `TSLiteralType` wraps.
	 * @param literal The wrapped node's index.
	 * @returns The type ID.
	 */
	#literalType(literal: number): number {
		const reader = this.#reader;
		const kind = reader.kind(literal);

		if (kind === N_Literal) {
			return this.#literalValueType(literal);
		}

		if (kind === N_TemplateLiteral) {
			return this.#templateType(literal);
		}

		if (kind === N_UnaryExpression) {
			/*
			 * `-1` in type position: the literal is the whole written text,
			 * and is a bigint when what the sign is written on is one.
			 */
			const operand = reader.field(literal, NODE_A);

			return this.#builder.internType(
				reader.kind(operand) === N_Literal &&
					reader.field(operand, NODE_A) === LIT_BIGINT
					? TYF_BIGINT_LITERAL
					: TYF_NUMBER_LITERAL,
				0,
				0,
				this.#builder.intern(reader.text(literal)),
				0,
			);
		}

		return this.#deferred(literal);
	}

	/**
	 * The literal type of a numeric literal with a sign written on it:
	 * `-1` is the literal `-1`, and `+1` the literal `1`. Only a
	 * literal the sign is written on directly is one, so `-(1)` is a
	 * `number`, and so is anything with more than white space between
	 * the two.
	 * @param node The `UnaryExpression` node's index.
	 * @param operator The operator's token.
	 * @param operand The type ID the operand was given.
	 * @returns The literal's type ID, or `TYPE_NONE` for any other
	 *      expression.
	 */
	#signedLiteral(node: number, operator: number, operand: number): number {
		const reader = this.#reader;
		const written = reader.field(node, NODE_A);

		if (
			(operator !== T_MINUS && operator !== T_PLUS) ||
			reader.kind(written) !== N_Literal
		) {
			return TYPE_NONE;
		}

		const subtype = reader.field(written, NODE_A);

		// `+1n` is an error, and no literal.
		if (
			subtype !== LIT_NUMBER &&
			(subtype !== LIT_BIGINT || operator !== T_MINUS)
		) {
			return TYPE_NONE;
		}

		const text = reader.text(node);
		const gap = reader.start(written) - reader.start(node);

		for (let i = 1; i < gap; i++) {
			if (text.charCodeAt(i) > 32) {
				return TYPE_NONE;
			}
		}

		return operator === T_PLUS
			? operand
			: this.#builder.internType(
					subtype === LIT_BIGINT
						? TYF_BIGINT_LITERAL
						: TYF_NUMBER_LITERAL,
					0,
					0,
					this.#builder.intern(`-${reader.text(written)}`),
					0,
				);
	}

	/**
	 * The literal type of a `Literal` node.
	 * @param literal The node index.
	 * @returns The type ID.
	 */
	#literalValueType(literal: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const subtype = reader.field(literal, NODE_A);

		switch (subtype) {
			case LIT_STRING:
				return builder.internType(
					TYF_STRING_LITERAL,
					0,
					0,
					builder.intern(this.#ast.literalString(literal)),
					0,
				);

			case LIT_NUMBER:
				return builder.internType(
					TYF_NUMBER_LITERAL,
					0,
					0,
					builder.intern(reader.text(literal)),
					0,
				);

			case LIT_BOOLEAN:
				// `true` is four characters long; `false` is five.
				return reader.end(literal) - reader.start(literal) === 4
					? TYPE_TRUE
					: TYPE_FALSE;

			case LIT_NULL:
				return TYPE_NULL;

			case LIT_BIGINT:
				return builder.internType(
					TYF_BIGINT_LITERAL,
					0,
					0,
					builder.intern(reader.text(literal)),
					0,
				);

			case LIT_REGEXP:
				return builder.internType(
					TYF_OBJECT,
					TYS_REFERENCE,
					this.#libSymbol("RegExp") + 1,
					0,
					0,
				);

			default:
				return TYPE_STRING;
		}
	}

	/**
	 * The type a `readonly` operator denotes. `readonly T[]` is the type
	 * `ReadonlyArray<T>` spells, and is recorded as the same reference, on
	 * the operator's node: the array type inside it is not a type of its
	 * own, since nothing is ever typed `T[]` here. `readonly [A, B]` is the
	 * tuple with `TYS_READONLY` set, for the same reason. The grammar allows
	 * the operator on nothing else.
	 * @param node The `TSTypeOperator` node's index.
	 * @returns The type ID.
	 */
	#readonlyType(node: number): number {
		const reader = this.#reader;
		const operand = reader.field(node, NODE_A);

		if (reader.kind(operand) === N_TSArrayType) {
			return this.#arrayType(
				this.#convert(reader.field(operand, NODE_A)),
				node,
				true,
			);
		}

		if (reader.kind(operand) === N_TSTupleType) {
			return this.#tupleType(operand, true);
		}

		return this.#deferred(node);
	}

	/**
	 * The type a tuple's syntax denotes. The record's node is always the
	 * `TSTupleType` itself, whether or not a `readonly` operator wraps it:
	 * the readers of a tuple's positions find the optional and rest markers
	 * through it.
	 * @param node The `TSTupleType` node's index.
	 * @param readonly Whether a `readonly` operator applies to it.
	 * @returns The type ID.
	 */
	#tupleType(node: number, readonly: boolean): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const list = reader.field(node, NODE_A);
		const size = reader.listSize(list);

		/*
		 * `[...string[]]` is not a fixed-length tuple — it admits any
		 * length — and the checker normalizes it to the array type it
		 * spreads. So does this, and `readonly [...string[]]` is that
		 * array made readonly. A type parameter's spread stays a tuple
		 * of whatever it stands for, which is not the parameter: its
		 * `length` is a `number` whatever the constraint's is. And a
		 * tuple's spread is that tuple, `[...[1, 2]]`, read-only where
		 * this one is and not where the one spread is.
		 */
		if (
			size === 1 &&
			reader.kind(reader.listItem(list, 0)) === N_TSRestType
		) {
			const spread = this.#spreadTuple(
				this.#spreadArray(
					this.#restType(reader.listItem(list, 0)),
					reader.listItem(list, 0),
				),
			);

			if (builder.typeField(spread, TY_FLAGS) === TYF_TYPE_PARAMETER) {
				return this.#deferred(node);
			}

			if (this.#isWrittenTuple(spread)) {
				if (
					((builder.typeField(spread, TY_SHAPE) & TYS_READONLY) !==
						0) ===
					readonly
				) {
					return spread;
				}

				const inner = builder.typeField(spread, TY_DATA0);
				let marked = builder.typeField(spread, TY_DATA1);

				// This node's elements are not the record's, so it says.
				if (marked === 0) {
					const all: number[] = [];

					for (let i = 0; i < builder.poolCount(inner); i++) {
						all.push(TUPLE_ELEMENT_FIXED);
					}

					marked = builder.poolList(all);
				}

				return builder.addType(
					TYF_OBJECT,
					readonly ? TYS_TUPLE | TYS_READONLY : TYS_TUPLE,
					0,
					inner,
					marked,
					0,
					0,
					this.#handle(node),
				);
			}

			if (!readonly) {
				return spread;
			}

			const pool = builder.typeField(spread, TY_DATA0);

			return (builder.typeField(spread, TY_SHAPE) & TYS_ARRAY) !== 0 &&
				builder.poolCount(pool) > 0
				? this.#arrayType(builder.poolItem(pool, 0), node, true)
				: this.#deferred(node);
		}

		let elements: number[] = [];
		let markers: number[] = [];
		const written: number[] = [];
		const writtenMarkers: number[] = [];
		let spreads = false;

		// Where a union of tuples is spread, and the tuples of each.
		const holes: number[] = [];
		const choices: number[][] = [];

		for (let i = 0; i < size; i++) {
			const element = reader.listItem(list, i);
			const kind = reader.kind(element);
			let marker = TUPLE_ELEMENT_FIXED;

			if (kind === N_TSRestType) {
				marker = TUPLE_ELEMENT_REST;
			} else if (
				kind === N_TSOptionalType ||
				(kind === N_TSNamedTupleMember &&
					(reader.flags(element) & NF_OPTIONAL) !== 0)
			) {
				marker = TUPLE_ELEMENT_OPTIONAL;
			}

			const raw = this.#tupleElement(element);

			// A name for an array is spread as the array.
			const type =
				marker === TUPLE_ELEMENT_REST
					? this.#spreadArray(raw, element)
					: raw;

			writtenMarkers.push(marker);
			written.push(type);

			const spread =
				marker === TUPLE_ELEMENT_REST ? this.#spreadTuple(type) : type;
			const several =
				marker === TUPLE_ELEMENT_REST && !this.#isWrittenTuple(spread)
					? this.#spreadTuples(type, element)
					: null;

			if (several !== null) {
				// A union of tuples spread in is a tuple for each.
				holes.push(elements.length);
				choices.push(several);
				spreads = true;
			} else if (
				marker === TUPLE_ELEMENT_REST &&
				this.#isWrittenTuple(spread)
			) {
				// A tuple spread in is its elements, where it was written.
				const inner = builder.typeField(spread, TY_DATA0);
				const marked = builder.typeField(spread, TY_DATA1);
				const count = builder.poolCount(inner);

				for (let j = 0; j < count; j++) {
					elements.push(builder.poolItem(inner, j));
					markers.push(
						marked === 0
							? TUPLE_ELEMENT_FIXED
							: builder.poolItem(marked, j),
					);
				}

				spreads = true;
			} else {
				markers.push(marker);
				elements.push(type);
			}
		}

		if (holes.length > 0) {
			const rows = this.#spreadRows(elements, markers, holes, choices);

			if (rows === null) {
				elements = written;
				markers = writtenMarkers;
				spreads = false;
			} else if (rows.length === 2) {
				elements = rows[0];
				markers = rows[1];
			} else {
				const tuples: number[] = [];

				// `[1, 2] | [1, 3, 4]`, for a `[1, ...([2] | [3, 4])]`.
				for (let i = 0; i < rows.length; i += 2) {
					tuples.push(
						builder.addType(
							TYF_OBJECT,
							readonly ? TYS_TUPLE | TYS_READONLY : TYS_TUPLE,
							0,
							builder.poolList(rows[i]),
							builder.poolList(rows[i + 1]),
							0,
							0,
							this.#handle(node),
						),
					);
				}

				return this.#union(tuples, node);
			}
		}

		/*
		 * The checker lays the elements out again where they come in an
		 * order no tuple is written in — a required one after an optional
		 * one, a second rest — and that is left as it was written.
		 */
		if (spreads) {
			let optional = false;
			let rest = false;

			for (let i = 0; i < markers.length && spreads; i++) {
				if (markers[i] === TUPLE_ELEMENT_REST) {
					spreads = !rest;
					rest = true;
				} else if (markers[i] === TUPLE_ELEMENT_OPTIONAL) {
					spreads = !rest;
					optional = true;
				} else {
					spreads = !optional;
				}
			}

			if (!spreads) {
				elements = written;
				markers = writtenMarkers;
			}
		}

		const fixed = markers.every(marker => marker === TUPLE_ELEMENT_FIXED);
		const pool = builder.poolList(elements);

		// The markers are in the record, so no reader needs the node.
		return builder.addType(
			TYF_OBJECT,
			readonly ? TYS_TUPLE | TYS_READONLY : TYS_TUPLE,
			0,
			pool,
			fixed && !spreads ? 0 : builder.poolList(markers),
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * What a rest element spreads, read through a name for a tuple:
	 * `...Rest`, for `type Rest = [2, 3]`, spreads that tuple, as the
	 * checker has it. A name the declaration pass has not reached is
	 * declared first where it is a type alias, which its own syntax
	 * settles wherever in the file it is written; any spread that is no
	 * name for a tuple is left as it is written. So is a name that was
	 * spread while it was being declared, `type Loop = [1, ...Loop]`,
	 * whose elements are not what it writes.
	 * @param type The type the rest element spreads.
	 * @returns The tuple the name stands for, or the type as it was.
	 */
	#spreadTuple(type: number): number {
		const named = this.#spreadNamed(type);

		return this.#isWrittenTuple(named) ? named : type;
	}

	/**
	 * The array a rest element spreads where it names one: `...A`, for
	 * `type A = string[]`, is `...string[]`, as the checker has it. A
	 * read-only one spreads as the array it is read-only of, written in
	 * place or behind a name.
	 * @param type The type the rest element spreads.
	 * @param node The rest element's node index.
	 * @returns The array, or the type as it was where it is none.
	 */
	#spreadArray(type: number, node: number): number {
		const builder = this.#builder;
		const named = this.#spreadNamed(type);

		if (
			named < TYPE_INTRINSIC_COUNT ||
			builder.typeField(named, TY_FLAGS) !== TYF_OBJECT
		) {
			return type;
		}

		// An interface or a class that extends an array spreads as one.
		const base = this.#arrayBase(named);

		if (base !== TYPE_NONE) {
			return this.#arrayType(base, node);
		}

		const shape = builder.typeField(named, TY_SHAPE);
		const pool = builder.typeField(named, TY_DATA0);

		if (
			(shape & ~TYS_READONLY) !== (TYS_REFERENCE | TYS_ARRAY) ||
			builder.poolCount(pool) !== 1
		) {
			return type;
		}

		return (shape & TYS_READONLY) === 0
			? named
			: this.#arrayType(builder.poolItem(pool, 0), node);
	}

	/**
	 * The element type of the array an interface or a class extends, for
	 * a rest element that spreads one: `...Strs`, for an
	 * `interface Strs extends Array<string> {}`, is `...string[]`, and a
	 * read-only array's is the same. Only where the one declaration of
	 * the name extends the array and nothing else, and writes no index
	 * signature of its own, which is what the checker would read the
	 * elements from instead. The array may be the base of its base,
	 * `interface Sub extends Strs {}`, where each on the way is such a
	 * declaration. One on the way may take type parameters where the
	 * one below gives an argument for each, `interface Over extends
	 * G<number> {}` over an `interface G<T> extends Array<T> {}`: the
	 * elements are what the arguments make of them. The name spread
	 * takes none itself.
	 * @param type The declared type's ID.
	 * @param depth How many bases remain to follow.
	 * @param given The type arguments the declaration is extended with,
	 *      `null` for none.
	 * @returns The element type ID, or `TYPE_NONE` for any other type.
	 */
	#arrayBase(
		type: number,
		depth = MEMBER_LOOKUP_DEPTH,
		given: number[] | null = null,
	): number {
		const builder = this.#builder;
		const reader = this.#reader;
		const scope = this.#scope;
		const shape = builder.typeField(type, TY_SHAPE);
		const symbol = builder.typeField(type, TY_SYMBOL);

		if (
			(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
			(shape & TYS_REFERENCE) !== 0 ||
			symbol === 0
		) {
			return TYPE_NONE;
		}

		const target = builder.symbolField(symbol - 1, SY_TARGET);

		if (
			target === 0 ||
			builder.declaredType(target - 1) !== type ||
			this.#sharedInterfaces.has(target - 1)
		) {
			return TYPE_NONE;
		}

		const defs = scope.listItems(
			scope.symbolField(target - 1, V_DEFINITIONS),
		);

		if (defs.length !== 1) {
			return TYPE_NONE;
		}

		const node = this.#nodeAt(scope.definitionField(defs[0], D_NODE));
		const kind = reader.kind(node);

		if (kind !== N_TSInterfaceDeclaration && kind !== N_ClassDeclaration) {
			return TYPE_NONE;
		}

		// An argument for each type parameter, and none left to a default.
		const declared = this.#typeParameters(node);
		const own = this.#parameterTypes(declared);

		if (
			given === null
				? declared !== 0
				: own.length !== given.length || own.includes(TYPE_NONE)
		) {
			return TYPE_NONE;
		}

		const list = reader.field(
			reader.field(
				node,
				kind === N_TSInterfaceDeclaration ? NODE_B : NODE_C,
			),
			NODE_A,
		);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			if (reader.kind(reader.listItem(list, i)) === N_TSIndexSignature) {
				return TYPE_NONE;
			}
		}

		const bases = builder.typeField(type, TY_DATA0);

		if (bases === 0 || builder.poolCount(bases) !== 1) {
			return TYPE_NONE;
		}

		const base = builder.poolItem(bases, 0);

		// The base is named, `Array<string>`, and is the library's.
		if (base < TYPE_INTRINSIC_COUNT) {
			return TYPE_NONE;
		}

		const named = this.#libTypeName(base);
		const pool = builder.typeField(base, TY_DATA0);
		const count = pool === 0 ? 0 : builder.poolCount(pool);

		// What it hands its base, with its own arguments in place.
		const passed: number[] = [];

		for (let i = 0; i < count; i++) {
			const argument =
				given === null
					? builder.poolItem(pool, i)
					: this.#instantiate(
							builder.poolItem(pool, i),
							own,
							given,
							MEMBER_LOOKUP_DEPTH,
						);

			if (argument === TYPE_NONE) {
				return TYPE_NONE;
			}

			passed.push(argument);
		}

		if (named !== "Array" && named !== "ReadonlyArray") {
			// An interface or a class of this file's that extends one.
			const above =
				(builder.typeField(base, TY_SHAPE) & TYS_REFERENCE) === 0
					? 0
					: builder.symbolField(
							builder.typeField(base, TY_SYMBOL) - 1,
							SY_TARGET,
						);

			return depth === 0 || above === 0
				? TYPE_NONE
				: this.#arrayBase(
						builder.declaredType(above - 1),
						depth - 1,
						count === 0 ? null : passed,
					);
		}

		return count === 1 ? passed[0] : TYPE_NONE;
	}

	/**
	 * A tuple whose rest element has come to spread a tuple, laid out as
	 * the checker lays it out: `[0, ...T]`, once `T` is `[1, 2]`, is
	 * `[0, 1, 2]`. That is what the arguments of a generic alias make
	 * of the tuple it names, `Wrap<[1, 2]>`. A spread that has come
	 * to a union of tuples makes a tuple of each, so
	 * `Wrap<[1] | [2, 3]>` is the union `[0, 1] | [0, 2, 3]`.
	 * @param type The tuple as it was written.
	 * @param parts What each of its elements has become.
	 * @returns The type ID of the tuple, or of the union of them, or
	 *      `TYPE_NONE` where no element spreads a tuple, a union
	 *      holds anything but tuples, or the elements come in an
	 *      order the checker lays out again, as an element that has
	 *      to be there does after one a spread may leave out.
	 */
	#respread(type: number, parts: number[]): number {
		const builder = this.#builder;
		const list = this.#tupleList(type);
		const elements: number[] = [];
		const markers: number[] = [];
		let spreads = false;

		/*
		 * A spread of a union of tuples is a tuple for each of them, as
		 * the checker spreads a union: `[0, ...T]`, once `T` is
		 * `[1] | [2, 3]`, is `[0, 1] | [0, 2, 3]`.
		 */
		for (let i = 0; i < parts.length; i++) {
			const spread = this.#tupleRest(type, list, i)
				? this.#aliasedType(parts[i])
				: TYPE_NONE;

			if (
				spread < TYPE_INTRINSIC_COUNT ||
				(builder.typeField(spread, TY_FLAGS) & TYF_UNION) === 0
			) {
				continue;
			}

			const members = builder.typeField(spread, TY_DATA0);
			const each: number[] = [];

			for (let j = 0; j < builder.poolCount(members); j++) {
				const one = parts.slice();

				one[i] = builder.poolItem(members, j);

				const made = this.#respread(type, one);

				if (made === TYPE_NONE) {
					return TYPE_NONE;
				}

				each.push(made);
			}

			return each.length === 0 ? TYPE_NONE : this.#union(each, 0);
		}

		for (let i = 0; i < parts.length; i++) {
			if (!this.#tupleRest(type, list, i)) {
				elements.push(parts[i]);
				markers.push(
					this.#tupleOptional(type, list, i)
						? TUPLE_ELEMENT_OPTIONAL
						: TUPLE_ELEMENT_FIXED,
				);
				continue;
			}

			const spread = this.#aliasedType(parts[i]);

			if (!this.#isWrittenTuple(spread)) {
				elements.push(parts[i]);
				markers.push(TUPLE_ELEMENT_REST);
				continue;
			}

			const inner = builder.typeField(spread, TY_DATA0);
			const innerList = this.#tupleList(spread);
			const count = inner === 0 ? 0 : builder.poolCount(inner);

			for (let j = 0; j < count; j++) {
				elements.push(builder.poolItem(inner, j));
				markers.push(
					this.#tupleRest(spread, innerList, j)
						? TUPLE_ELEMENT_REST
						: this.#tupleOptional(spread, innerList, j)
							? TUPLE_ELEMENT_OPTIONAL
							: TUPLE_ELEMENT_FIXED,
				);
			}

			spreads = true;
		}

		if (!spreads) {
			return TYPE_NONE;
		}

		let optional = false;
		let rest = false;

		for (let i = 0; i < markers.length; i++) {
			if (markers[i] === TUPLE_ELEMENT_FIXED) {
				if (optional) {
					return TYPE_NONE;
				}
			} else if (rest) {
				return TYPE_NONE;
			} else if (markers[i] === TUPLE_ELEMENT_REST) {
				rest = true;
			} else {
				optional = true;
			}
		}

		return builder.addType(
			TYF_OBJECT,
			builder.typeField(type, TY_SHAPE),
			0,
			builder.poolList(elements),
			builder.poolList(markers),
			0,
			0,
			builder.typeField(type, TY_NODE),
		);
	}

	/**
	 * What the name a rest element spreads stands for, through every
	 * alias on the way.
	 * @param type The type the rest element spreads.
	 * @returns What the names lead to, or the type as it was for a name
	 *      spread while it was being declared.
	 */
	#spreadNamed(type: number): number {
		const builder = this.#builder;
		let named = type;

		for (let hop = 0; hop < INTERSECTION_NAME_DEPTH; hop++) {
			if (
				named < TYPE_INTRINSIC_COUNT ||
				builder.typeField(named, TY_SHAPE) !== TYS_REFERENCE
			) {
				break;
			}

			// With arguments, only a generic alias is read through.
			if (builder.typeField(named, TY_DATA0) !== 0) {
				const applied = builder.typeField(named, TY_DATA1);

				if (applied === TYPE_NONE) {
					break;
				}

				named = applied;
				continue;
			}

			const target = builder.symbolField(
				builder.typeField(named, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			if (target === 0) {
				break;
			}

			const declared = this.#declaredAhead(target - 1);

			if (declared === TYPE_NONE) {
				this.#spreadUndeclared.add(target - 1);
				break;
			}

			if (this.#spreadUndeclared.has(target - 1)) {
				return type;
			}

			named = declared;
		}

		return named;
	}

	/**
	 * The tuples a rest element spreads where it spreads a union of
	 * them, written in its place or behind a name: `...U`, for
	 * `type U = [2] | [3, 4]`. An array among them is the tuple that
	 * is a rest of it and nothing else, `[...string[]]`, and a
	 * read-only one spreads as the array it is read-only of.
	 * @param type The type the rest element spreads.
	 * @param node The rest element's node index.
	 * @returns Each tuple in the union's order, or `null` where the
	 *      type is no union or a constituent is neither.
	 */
	#spreadTuples(type: number, node: number): number[] | null {
		const builder = this.#builder;
		const flat: number[] = [];

		this.#spread(type, flat, [], INTERSECTION_NAME_DEPTH);

		if (flat.length < 2) {
			return null;
		}

		for (let i = 0; i < flat.length; i++) {
			flat[i] = this.#spreadTuple(flat[i]);

			if (this.#isWrittenTuple(flat[i])) {
				continue;
			}

			flat[i] = this.#spreadArray(flat[i], node);

			const shape =
				flat[i] < TYPE_INTRINSIC_COUNT ||
				builder.typeField(flat[i], TY_FLAGS) !== TYF_OBJECT
					? 0
					: builder.typeField(flat[i], TY_SHAPE);
			const pool =
				(shape & ~TYS_READONLY) === (TYS_REFERENCE | TYS_ARRAY)
					? builder.typeField(flat[i], TY_DATA0)
					: 0;

			if (pool === 0 || builder.poolCount(pool) !== 1) {
				return null;
			}

			flat[i] = builder.addType(
				TYF_OBJECT,
				TYS_TUPLE,
				0,
				builder.poolList([
					(shape & TYS_READONLY) === 0
						? flat[i]
						: this.#arrayType(builder.poolItem(pool, 0), node),
				]),
				builder.poolList([TUPLE_ELEMENT_REST]),
				0,
				0,
				this.#handle(node),
			);
		}

		return flat;
	}

	/**
	 * Every tuple a tuple that spreads unions of tuples stands for: one
	 * for each choice of a tuple from each union, the first union's
	 * turning slowest, as the checker lists them.
	 * @param elements The elements written around the unions.
	 * @param markers Each element's marker.
	 * @param holes Where in the elements each union is spread.
	 * @param choices The tuples of each union.
	 * @returns The elements and then the markers of each tuple, or
	 *      `null` where there are too many, or one comes in an order
	 *      the checker lays out again.
	 */
	#spreadRows(
		elements: number[],
		markers: number[],
		holes: number[],
		choices: number[][],
	): number[][] | null {
		const builder = this.#builder;
		let rows: number[][] = [[], []];
		let from = 0;

		for (let hole = 0; hole <= holes.length; hole++) {
			const to = hole === holes.length ? elements.length : holes[hole];

			for (let row = 0; row < rows.length; row += 2) {
				for (let i = from; i < to; i++) {
					rows[row].push(elements[i]);
					rows[row + 1].push(markers[i]);
				}
			}

			from = to;

			if (hole === holes.length) {
				break;
			}

			const tuples = choices[hole];

			if ((rows.length / 2) * tuples.length > TUPLE_SPREAD_ROWS) {
				return null;
			}

			const next: number[][] = [];

			for (let row = 0; row < rows.length; row += 2) {
				for (let i = 0; i < tuples.length; i++) {
					const inner = builder.typeField(tuples[i], TY_DATA0);
					const marked = builder.typeField(tuples[i], TY_DATA1);
					const count = builder.poolCount(inner);
					const all = rows[row].slice();
					const kinds = rows[row + 1].slice();

					for (let j = 0; j < count; j++) {
						all.push(builder.poolItem(inner, j));
						kinds.push(
							marked === 0
								? TUPLE_ELEMENT_FIXED
								: builder.poolItem(marked, j),
						);
					}

					next.push(all, kinds);
				}
			}

			rows = next;
		}

		const kept: number[][] = [];

		for (let row = 0; row < rows.length; row += 2) {
			const kinds = rows[row + 1];
			let optional = false;
			let rest = false;

			for (let i = 0; i < kinds.length; i++) {
				// A fixed element may follow the rest, and nothing else.
				if (kinds[i] === TUPLE_ELEMENT_FIXED ? optional : rest) {
					return null;
				}

				optional ||= kinds[i] === TUPLE_ELEMENT_OPTIONAL;
				rest ||= kinds[i] === TUPLE_ELEMENT_REST;
			}

			let known = false;

			// Two choices may make one tuple, which is in the union once.
			for (let other = 0; other < kept.length && !known; other += 2) {
				known =
					kept[other].length === kinds.length &&
					kept[other].every((id, i) => id === rows[row][i]) &&
					kept[other + 1].every((kind, i) => kind === kinds[i]);
			}

			if (!known) {
				kept.push(rows[row], kinds);
			}
		}

		return kept;
	}

	/**
	 * Whether a type is a tuple's own record, with its elements and
	 * their markers to read, and no name that stands for one.
	 * @param type The type ID.
	 * @returns `true` for a tuple.
	 */
	#isWrittenTuple(type: number): boolean {
		const builder = this.#builder;

		return (
			type >= TYPE_INTRINSIC_COUNT &&
			builder.typeField(type, TY_FLAGS) === TYF_OBJECT &&
			(builder.typeField(type, TY_SHAPE) &
				(TYS_TUPLE | TYS_REFERENCE | TYS_DEFERRED)) ===
				TYS_TUPLE
		);
	}

	/**
	 * Whether a type is a union of tuples' own records and nothing else:
	 * what a tuple that spreads a union of tuples is laid out as.
	 * @param type The type ID.
	 * @returns `true` for such a union.
	 */
	#isTupleUnion(type: number): boolean {
		const builder = this.#builder;

		if (
			type < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(type, TY_FLAGS) & TYF_UNION) === 0
		) {
			return false;
		}

		const members = builder.typeField(type, TY_DATA0);

		for (let i = 0; i < builder.poolCount(members); i++) {
			if (!this.#isWrittenTuple(builder.poolItem(members, i))) {
				return false;
			}
		}

		return true;
	}

	/**
	 * One tuple element's type, unwrapping labels, optionality, and rest.
	 * @param element The element node's index.
	 * @returns The type ID.
	 */
	#tupleElement(element: number): number {
		const kind = this.#reader.kind(element);

		if (kind === N_TSNamedTupleMember) {
			return this.#convert(this.#reader.field(element, NODE_B));
		}

		if (kind === N_TSRestType) {
			return this.#restType(element);
		}

		if (kind === N_TSOptionalType) {
			return this.#convert(this.#reader.field(element, NODE_A));
		}

		return this.#convert(element);
	}

	/**
	 * The type a rest element spreads. A query of a constant written as
	 * a tuple of literals is that tuple, which no other query is read
	 * as: `...typeof t`, for a `const t = [1, 2] as const`.
	 * @param rest The `TSRestType` node's index.
	 * @returns The type ID.
	 */
	#restType(rest: number): number {
		const spread = this.#restSpread(rest);

		if (this.#reader.kind(spread) === N_TSTypeQuery) {
			const tuple = this.#constTuple(spread);

			if (tuple !== TYPE_NONE) {
				return tuple;
			}
		}

		return this.#convert(spread);
	}

	/**
	 * The tuple `typeof t` denotes for a constant the file writes as a
	 * tuple of literals, `const t = [1, "a"] as const`: what its own
	 * syntax says, with no need of the expression pass. A query has the
	 * type the name is narrowed to where it stands, so this answers
	 * only for a name nothing narrows: one read nowhere but in a type
	 * query, as the object of a member read, or in a spread.
	 * @param query The `TSTypeQuery` node's index.
	 * @returns The read-only tuple's type ID, `TYPE_NONE` for any other
	 *      query.
	 */
	#constTuple(query: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const scope = this.#scope;
		const name = reader.field(query, NODE_A);

		if (
			name === 0 ||
			reader.kind(name) !== N_Identifier ||
			reader.field(query, NODE_B) !== 0
		) {
			return TYPE_NONE;
		}

		const symbol = this.#resolvedSymbol(name, RF_VALUE);

		if (symbol === -1) {
			return TYPE_NONE;
		}

		const known = this.#constTuples.get(symbol);

		if (known !== undefined) {
			return known;
		}

		let type = TYPE_NONE;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		const declarator =
			this.#isConstant(symbol) &&
			scope.definitionField(defs[0], D_TYPE) === this.#variableCode
				? this.#nodeAt(scope.definitionField(defs[0], D_NODE))
				: 0;

		if (
			declarator !== 0 &&
			reader.kind(declarator) === N_VariableDeclarator
		) {
			const id = reader.field(declarator, NODE_A);
			const init = reader.field(declarator, NODE_B);
			const array =
				reader.kind(id) === N_Identifier &&
				reader.field(id, NODE_B) === 0 &&
				init !== 0 &&
				reader.kind(init) === N_TSAsExpression &&
				this.#isConstAssertion(reader.field(init, NODE_B))
					? reader.field(init, NODE_A)
					: 0;

			if (array !== 0 && reader.kind(array) === N_ArrayExpression) {
				const elements = this.#literalElements(array);
				const refs = scope.listItems(
					scope.symbolField(symbol, V_REFERENCES),
				);
				let plain = elements !== null;

				for (let i = 0; i < refs.length && plain; i++) {
					const read = this.#nodeAt(
						scope.referenceField(refs[i], R_IDENTIFIER),
					);

					plain = read === id || this.#isPlainRead(read);
				}

				if (plain && elements !== null) {
					type = builder.addType(
						TYF_OBJECT,
						TYS_TUPLE | TYS_READONLY,
						0,
						builder.poolList(elements),
						0,
						0,
						0,
						this.#handle(array),
					);
				}
			}
		}

		this.#constTuples.set(symbol, type);

		return type;
	}

	/**
	 * The literal type of each element of an array literal that writes
	 * nothing but literals: a string, a whole number written in decimal
	 * digits, `true`, `false`, or `null`.
	 * @param array The `ArrayExpression` node's index.
	 * @returns The type IDs, `null` for an empty literal and for one
	 *      with any other element.
	 */
	#literalElements(array: number): number[] | null {
		const reader = this.#reader;
		const list = reader.field(array, NODE_A);
		const size = reader.listSize(list);
		const elements: number[] = [];

		for (let i = 0; i < size; i++) {
			const element = reader.listItem(list, i);

			if (element === 0 || reader.kind(element) !== N_Literal) {
				return null;
			}

			const subtype = reader.field(element, NODE_A);

			if (
				subtype === LIT_NUMBER
					? !/^(?:0|[1-9][0-9]*)$/u.test(reader.text(element))
					: subtype !== LIT_STRING &&
						subtype !== LIT_BOOLEAN &&
						subtype !== LIT_NULL
			) {
				return null;
			}

			elements.push(this.#literalValueType(element));
		}

		return size === 0 ? null : elements;
	}

	/**
	 * Whether an identifier is read where nothing narrows the name: as
	 * the name of a type query or the first name of one, as the object
	 * of a member read, or as what a spread spreads.
	 * @param ident The identifier node's index.
	 * @returns `true` when it is.
	 */
	#isPlainRead(ident: number): boolean {
		let reads = this.#plainReads;

		if (reads === undefined) {
			const reader = this.#reader;

			reads = new Set<number>();

			for (let node = 1; node < reader.nodeCount; node++) {
				const kind = reader.kind(node);

				if (
					kind === N_TSTypeQuery ||
					kind === N_TSQualifiedName ||
					kind === N_MemberExpression ||
					kind === N_SpreadElement
				) {
					const read = reader.field(node, NODE_A);

					if (read !== 0 && reader.kind(read) === N_Identifier) {
						reads.add(read);
					}
				}
			}

			this.#plainReads = reads;
		}

		return reads.has(ident);
	}

	/**
	 * The type node a rest element spreads: `...T[]`, or the `T[]` of a
	 * labeled `...rest: T[]`, whose label is a name and not a type.
	 * @param rest The `TSRestType` node's index.
	 * @returns The spread type node's index.
	 */
	#restSpread(rest: number): number {
		const reader = this.#reader;
		const inner = reader.field(rest, NODE_A);

		return reader.kind(inner) === N_TSNamedTupleMember
			? reader.field(inner, NODE_B)
			: inner;
	}

	/**
	 * The type a `TSTypeReference` names.
	 * @param node The reference node's index.
	 * @returns The type ID.
	 */
	#typeReference(node: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const typeName = reader.field(node, NODE_A);
		const argsNode = reader.field(node, NODE_B);
		const args: number[] = [];

		if (
			argsNode !== 0 &&
			reader.kind(argsNode) === N_TSTypeParameterInstantiation
		) {
			const list = reader.field(argsNode, NODE_A);
			const size = reader.listSize(list);

			for (let i = 0; i < size; i++) {
				args.push(this.#convert(reader.listItem(list, i)));
			}
		}

		let symbol: number;
		let shape = TYS_REFERENCE;

		// The scope symbol a plain name resolves to in this file.
		let local = -1;

		if (reader.kind(typeName) === N_TSQualifiedName) {
			/*
			 * `A.B.C` names a member of a namespace this analysis does not
			 * model, so the reference keeps the written text and where its
			 * root came from, and claims nothing structural.
			 */
			let root = typeName;

			while (reader.kind(root) === N_TSQualifiedName) {
				root = reader.field(root, NODE_A);
			}

			const rootSymbol = this.#resolvedSymbol(root, RF_TYPE);

			/*
			 * `E.A` on an enum is the one qualified name the program itself
			 * settles: the member's own type, which already is the answer.
			 */
			if (rootSymbol !== -1 && reader.field(typeName, NODE_A) === root) {
				const member = this.#enumMemberType(
					rootSymbol,
					reader.field(typeName, NODE_B),
				);

				if (member !== TYPE_NONE) {
					return member;
				}
			}

			// A name a namespace exports: of this file's, or the library's.
			const exported =
				rootSymbol !== -1
					? this.#qualifiedSymbol(typeName, rootSymbol)
					: -1;

			if (exported !== -1) {
				return this.#namedReference(exported, args, node);
			}

			// One an imported file exports: `ns.Point`, `merged.I`.
			if (rootSymbol !== -1) {
				const named = this.#importQualified(
					this.#qualifiedNames(typeName),
					rootSymbol,
					args,
					node,
				);

				if (named !== TYPE_NONE) {
					return named;
				}
			}

			if (rootSymbol === -1 && this.#isUnresolved(root)) {
				const named = this.#libraryQualified(typeName, args, node);

				if (named !== TYPE_NONE) {
					return named;
				}
			}

			const name = builder.intern(reader.text(typeName));

			if (rootSymbol !== -1) {
				const rootId = this.#symbolFor(rootSymbol);

				symbol = builder.internSymbol(
					name,
					builder.symbolField(rootId, SY_ORIGIN),
					builder.symbolField(rootId, SY_SPECIFIER),
					this.#handle(typeName),
					0,
				);
			} else {
				symbol = builder.internSymbol(name, TYO_GLOBAL, 0, 0, 0);
			}

			shape |= TYS_DEFERRED;
		} else {
			const name = this.#ast.name(typeName);
			const resolved = this.#resolvedSymbol(typeName, RF_TYPE);

			if (resolved !== -1) {
				local = resolved;
				symbol = this.#symbolFor(resolved);

				/*
				 * A type parameter's reference is the parameter itself, not a
				 * reference record: the declared type already is the answer.
				 * The whole word is compared — an alias of a union that holds
				 * a parameter carries the bit too, and is still an alias. So
				 * is an alias of a parameter alone, `type Id<T> = T`, which
				 * the parameter's own symbol tells apart.
				 */
				const declared = builder.declaredType(resolved);

				if (
					declared !== TYPE_NONE &&
					builder.typeField(declared, TY_FLAGS) ===
						TYF_TYPE_PARAMETER &&
					builder.typeField(declared, TY_SYMBOL) === symbol + 1
				) {
					return declared;
				}
			} else if (this.#namesLibType(name)) {
				symbol = this.#libSymbol(name);

				if (name === "Array") {
					shape |= TYS_ARRAY;
				} else if (name === "ReadonlyArray") {
					shape |= TYS_ARRAY | TYS_READONLY;
				}
			} else if ((symbol = this.#globalRecordSymbol(name)) !== -1) {
				// A class or an interface a script given declares.
			} else {
				// An alias or an enum one declares is what its name names.
				const aliased =
					args.length === 0
						? this.#globalAliased(name)
						: this.#globalApplied(name, args, node);

				if (aliased !== TYPE_NONE) {
					return aliased;
				}

				symbol = builder.internSymbol(
					builder.intern(name),
					TYO_GLOBAL,
					0,
					0,
					0,
				);
				shape |= TYS_UNRESOLVED;
			}
		}

		if (args.length === 0) {
			return builder.internType(TYF_OBJECT, shape, symbol + 1, 0, 0);
		}

		const applied =
			local === -1 ? TYPE_NONE : this.#appliedTarget(local, args);

		return builder.addType(
			TYF_OBJECT,
			shape,
			symbol + 1,
			builder.poolList(args),
			applied,
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * The names a qualified type name is made of, outermost first: `A`,
	 * `B`, `C` for `A.B.C`.
	 * @param typeName The `TSQualifiedName` node's index.
	 * @returns The names; empty when the name does not start at a plain
	 *      identifier.
	 */
	#qualifiedNames(typeName: number): string[] {
		const reader = this.#reader;
		const names: string[] = [];
		let at = typeName;

		while (reader.kind(at) === N_TSQualifiedName) {
			names.unshift(this.#ast.name(reader.field(at, NODE_B)));
			at = reader.field(at, NODE_A);
		}

		if (reader.kind(at) !== N_Identifier) {
			return [];
		}

		names.unshift(this.#ast.name(at));

		return names;
	}

	/**
	 * The scope symbol a qualified type name names, when each name before
	 * the last is a namespace this file declares that exports the next.
	 * @param typeName The `TSQualifiedName` node's index.
	 * @param root The scope symbol the first name resolves to.
	 * @returns The scope symbol ID, `-1` when the chain breaks.
	 */
	#qualifiedSymbol(typeName: number, root: number): number {
		const names = this.#qualifiedNames(typeName);
		let symbol = names.length === 0 ? -1 : root;

		for (let i = 1; i < names.length && symbol !== -1; i++) {
			symbol = this.#namespaceExport(symbol, names[i]);
		}

		return symbol;
	}

	/**
	 * A reference to a type this file declares, by its scope symbol: what
	 * a plain name that resolved to the symbol would be.
	 * @param symbol The scope symbol ID.
	 * @param args The type arguments' type IDs.
	 * @param node The `TSTypeReference` node's index.
	 * @returns The reference's type ID.
	 */
	#namedReference(symbol: number, args: number[], node: number): number {
		const builder = this.#builder;
		const named = this.#symbolFor(symbol);

		if (args.length === 0) {
			return builder.internType(
				TYF_OBJECT,
				TYS_REFERENCE,
				named + 1,
				0,
				0,
			);
		}

		return builder.addType(
			TYF_OBJECT,
			TYS_REFERENCE,
			named + 1,
			builder.poolList(args),
			this.#appliedTarget(symbol, args),
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * A qualified type name whose first name is a namespace the standard
	 * library declares: `Intl.DateTimeFormat`. Each name is looked up in
	 * the record of the types the namespace before it exports.
	 * @param typeName The `TSQualifiedName` node's index.
	 * @param args The type arguments' type IDs.
	 * @param node The `TSTypeReference` node's index.
	 * @returns The type ID, `TYPE_NONE` when the library declares no such
	 *      type, or it takes type arguments and is no class or interface.
	 */
	#libraryQualified(typeName: number, args: number[], node: number): number {
		const names = this.#qualifiedNames(typeName);
		const source =
			names.length === 0 ? null : this.#ambientSource(names[0]);

		if (source === null) {
			return TYPE_NONE;
		}

		return this.#foreignQualified(
			source,
			source.types.reader.exportField(
				source.types.exportOf(names[0]),
				EX_TYPE,
			),
			names,
			1,
			args,
			node,
			0,
		);
	}

	/**
	 * A qualified name whose first name is an import binding of a file
	 * whose buffer was given: `ns.Point` for `import * as ns`, where the
	 * second name is one the file exports, and `merged.I` for an imported
	 * namespace, where it is a type the namespace exports.
	 * @param names The names, outermost first.
	 * @param root The scope symbol the first name resolves to.
	 * @param args The type arguments' type IDs.
	 * @param node The node the type is written at.
	 * @returns The type ID, `TYPE_NONE` when the first name is no such
	 *      binding or the file declares no such type.
	 */
	#importQualified(
		names: string[],
		root: number,
		args: number[],
		node: number,
	): number {
		if (names.length < 2) {
			return TYPE_NONE;
		}

		const symbol = this.#symbolFor(root);
		const decl = this.#builder.symbolField(symbol, SY_DECL);
		const source = decl === 0 ? null : this.#sourceOf(symbol);

		if (source === null) {
			return TYPE_NONE;
		}

		// A namespace import, or `import x = require()` of such a module.
		const whole =
			this.#reader.kind(this.#nodeAt(decl)) ===
				N_ImportNamespaceSpecifier || this.#namespaceImports.has(root);
		const entry = whole
			? source.types.exportOf(names[1])
			: (this.#importedEntries.get(root) ?? -1);

		// A generic alias the file exports lists its type parameters.
		return this.#foreignQualified(
			source,
			entry === -1
				? TYPE_NONE
				: source.types.reader.exportField(entry, EX_TYPE),
			names,
			whole ? 2 : 1,
			args,
			node,
			entry !== -1 && whole && names.length === 2
				? source.types.reader.exportField(entry, EX_PARAMETERS)
				: 0,
		);
	}

	/**
	 * The type the rest of a qualified name names in another buffer, each
	 * name looked up in the record of the types the namespace before it
	 * exports.
	 * @param source The buffer.
	 * @param start The type the names before `from` name in that buffer.
	 * @param names The names, outermost first.
	 * @param from The first name still to look up.
	 * @param args The type arguments' type IDs.
	 * @param node The node the type is written at.
	 * @param parameters The pool handle, in that buffer, of the type
	 *      parameters of the alias `start` is, when no name is left to
	 *      look up; `0` for none.
	 * @returns The type ID, `TYPE_NONE` when the buffer declares no such
	 *      type, or it takes type arguments and is neither a class, an
	 *      interface, nor an alias whose parameters are known.
	 */
	#foreignQualified(
		source: ForeignSource,
		start: number,
		names: string[],
		from: number,
		args: number[],
		node: number,
		parameters: number,
	): number {
		const reader = source.types.reader;
		let record = start;

		for (let i = from; i < names.length; i++) {
			// The last name may be a member of an enum: `ns.E.A`.
			if (
				record !== TYPE_NONE &&
				reader.typeField(record, TY_FLAGS) === TYF_ENUM &&
				i === names.length - 1 &&
				args.length === 0
			) {
				const member = source.types.memberOf(record, names[i]);

				return member === -1
					? TYPE_NONE
					: this.#importType(
							source,
							reader.memberField(member, TM_TYPE),
							FOREIGN_DEPTH,
						);
			}

			if (
				record === TYPE_NONE ||
				reader.typeField(record, TY_FLAGS) !== TYF_OBJECT ||
				(reader.typeField(record, TY_SHAPE) & TYS_NAMESPACE) === 0
			) {
				return TYPE_NONE;
			}

			const member = source.types.memberOf(record, names[i]);

			record =
				member === -1 ? TYPE_NONE : reader.memberField(member, TM_TYPE);
		}

		// The last name has to declare a type, not more names.
		if (
			record === TYPE_NONE ||
			(reader.typeField(record, TY_FLAGS) === TYF_OBJECT &&
				(reader.typeField(record, TY_SHAPE) & TYS_NAMESPACE) !== 0)
		) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const named = this.#importType(source, record, FOREIGN_DEPTH);

		if (args.length === 0 || named === TYPE_NONE) {
			return named;
		}

		// Type arguments are written on a name, and a name takes them.
		if (
			builder.typeField(named, TY_SHAPE) === TYS_REFERENCE &&
			builder.typeField(named, TY_DATA0) === 0
		) {
			return builder.addType(
				builder.typeField(named, TY_FLAGS),
				TYS_REFERENCE,
				builder.typeField(named, TY_SYMBOL),
				builder.poolList(args),
				0,
				0,
				0,
				this.#handle(node),
			);
		}

		// Or on a generic alias, which is applied to them.
		const own = this.#importList(source, parameters, FOREIGN_DEPTH);

		if (own.length === 0 || own.includes(TYPE_NONE)) {
			return TYPE_NONE;
		}

		const to: number[] = [];

		for (let i = 0; i < own.length; i++) {
			to.push(
				i < args.length
					? args[i]
					: this.#instantiate(
							builder.typeField(own[i], TY_DATA1),
							own.slice(0, i),
							to,
							MEMBER_LOOKUP_DEPTH,
						),
			);
		}

		return this.#instantiate(named, own, to, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * What type arguments make of a generic alias: the alias's target with
	 * each of its type parameters replaced by the argument written for it,
	 * or by the parameter's default. `Maybe<string>`, with
	 * `type Maybe<T> = T | undefined`, is `string | undefined`.
	 * @param symbol The scope symbol ID the reference names.
	 * @param args The arguments' type IDs, at least one.
	 * @returns The type ID; `TYPE_NONE` when the symbol is no generic
	 *      alias, the alias is the one being declared, or its target
	 *      cannot be rewritten.
	 */
	#appliedTarget(symbol: number, args: number[]): number {
		const declared = this.#declaredAhead(symbol);

		if (declared === TYPE_NONE) {
			return TYPE_NONE;
		}

		const from = this.#aliasParameters(symbol);

		if (from.length === 0) {
			return TYPE_NONE;
		}

		const key = `${symbol}:${args.join(",")}`;
		const known = this.#appliedAliases.get(key);

		if (known !== undefined) {
			return known;
		}

		if (this.#applying === APPLIED_ALIAS_DEPTH) {
			return TYPE_NONE;
		}

		this.#applying++;
		this.#appliedAliases.set(key, TYPE_NONE);

		const to: number[] = [];

		for (let i = 0; i < from.length; i++) {
			if (i < args.length) {
				to.push(args[i]);
			} else if (from[i] === TYPE_NONE) {
				to.push(TYPE_NONE);
			} else {
				to.push(
					this.#instantiate(
						this.#builder.typeField(from[i], TY_DATA1),
						from.slice(0, i),
						to,
						MEMBER_LOOKUP_DEPTH,
					),
				);
			}
		}

		const type = this.#instantiate(declared, from, to, MEMBER_LOOKUP_DEPTH);

		this.#applying--;
		this.#appliedAliases.set(key, type);

		return type;
	}

	/**
	 * The type of a member named on an enum, for `E.A` in type position.
	 * @param symbol The scope symbol the qualified name's root resolves to.
	 * @param property The identifier naming the member.
	 * @returns The member's type ID, `TYPE_NONE` when the symbol is no enum
	 *      or declares no such member.
	 */
	#enumMemberType(symbol: number, property: number): number {
		const builder = this.#builder;
		const enumType = this.#enumOf(symbol);

		if (enumType === TYPE_NONE) {
			return TYPE_NONE;
		}

		const nameId = builder.stringId(this.#ast.name(property));
		const first = builder.typeField(enumType, TY_MEMBER_FIRST);
		const count = builder.typeField(enumType, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (builder.memberField(first + i, TM_NAME) === nameId) {
				return builder.memberField(first + i, TM_TYPE);
			}
		}

		return TYPE_NONE;
	}

	//-------------------------------------------------------------------------
	// Signatures and members
	//-------------------------------------------------------------------------

	/**
	 * Declares a list of type parameters, binding each name to its parameter
	 * type.
	 * @param declaration The `TSTypeParameterDeclaration` node, or `0`.
	 * @returns Nothing.
	 */
	#declareTypeParameters(declaration: number): void {
		if (declaration === 0) {
			return;
		}

		const reader = this.#reader;
		const list = reader.field(declaration, NODE_A);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			const parameter = reader.listItem(list, i);

			if (reader.kind(parameter) !== N_TSTypeParameter) {
				continue;
			}

			const name = reader.field(parameter, NODE_A);
			const constraintNode = reader.field(parameter, NODE_B);
			const defaultNode = reader.field(parameter, NODE_C);
			const constraint =
				constraintNode === 0
					? TYPE_NONE
					: this.#convert(constraintNode);
			const fallback =
				defaultNode === 0 ? TYPE_NONE : this.#convert(defaultNode);
			const symbol = this.#declaredSymbol(name);
			const type = this.#builder.addType(
				TYF_TYPE_PARAMETER,
				0,
				symbol === -1 ? 0 : this.#symbolFor(symbol) + 1,
				constraint,
				fallback,
				0,
				0,
				this.#handle(parameter),
			);

			if (symbol !== -1) {
				this.#builder.setDeclaredType(symbol, type);
			}

			this.#record(parameter, type);
		}
	}

	/**
	 * The pool of a parameter list's types, binding annotated parameter names
	 * along the way.
	 * @param params The parameter list handle.
	 * @returns The pool handle.
	 */
	#parameterPool(params: number): number {
		const reader = this.#reader;
		const size = reader.listSize(params);
		const types: number[] = [];

		for (let i = 0; i < size; i++) {
			types.push(this.#parameterType(reader.listItem(params, i)));
		}

		const pool = this.#builder.poolList(types);

		/*
		 * How each parameter takes its argument, for whoever makes the
		 * record: left where the next thing to read it is the caller, since
		 * a parameter's own type may be a function with a list of its own.
		 */
		const markers: number[] = [];
		let plain = true;

		for (let i = 0; i < size; i++) {
			let parameter = reader.listItem(params, i);

			if (reader.kind(parameter) === N_TSParameterProperty) {
				parameter = reader.field(parameter, NODE_A);
			}

			const kind = reader.kind(parameter);
			let marker = PARAMETER_REQUIRED;

			if (kind === N_RestElement) {
				marker = PARAMETER_REST;
			} else if (
				kind === N_AssignmentPattern ||
				(reader.flags(parameter) & NF_OPTIONAL) !== 0
			) {
				marker = PARAMETER_OPTIONAL;
			} else if (
				i === 0 &&
				kind === N_Identifier &&
				this.#ast.name(parameter) === "this"
			) {
				marker = PARAMETER_THIS;
			}

			plain &&= marker === PARAMETER_REQUIRED;
			markers.push(marker);
		}

		this.#poolMarkers = plain ? 0 : this.#builder.poolList(markers);

		return pool;
	}

	/**
	 * An annotated parameter's type with its optionality applied: `x?: T`
	 * admits `undefined` — the argument may simply be absent — so the
	 * recorded type is `T | undefined`, which is also the checker's answer.
	 * @param parameter The parameter node's index.
	 * @param type The annotation's type ID, `TYPE_NONE` when absent.
	 * @returns The type ID, widened to admit `undefined` when optional.
	 */
	#optionalParameter(parameter: number, type: number): number {
		if (
			type === TYPE_NONE ||
			(this.#reader.flags(parameter) & NF_OPTIONAL) === 0
		) {
			return type;
		}

		return this.#union([type, TYPE_UNDEFINED], parameter);
	}

	/**
	 * One parameter's written type, binding its name when it has one.
	 * @param parameter The parameter node's index.
	 * @returns The type ID, `TYPE_NONE` for an unannotated parameter.
	 */
	#parameterType(parameter: number): number {
		const reader = this.#reader;

		switch (reader.kind(parameter)) {
			case N_Identifier: {
				const type = this.#optionalParameter(
					parameter,
					this.#annotated(reader.field(parameter, NODE_B)),
				);

				if (type !== TYPE_NONE) {
					const symbol = this.#declaredSymbol(parameter);

					if (symbol !== -1) {
						this.#builder.setSymbolType(symbol, type);
					}

					this.#record(parameter, type);
				}

				return type;
			}

			case N_AssignmentPattern:
				return this.#parameterType(reader.field(parameter, NODE_A));

			case N_TSParameterProperty:
				return this.#parameterType(reader.field(parameter, NODE_A));

			case N_ObjectPattern:
			case N_ArrayPattern:
				return this.#optionalParameter(
					parameter,
					this.#annotated(reader.field(parameter, NODE_B)),
				);

			case N_RestElement: {
				const type = this.#annotated(reader.field(parameter, NODE_B));
				const argument = reader.field(parameter, NODE_A);

				if (
					type !== TYPE_NONE &&
					reader.kind(argument) === N_Identifier
				) {
					const symbol = this.#declaredSymbol(argument);

					if (symbol !== -1) {
						this.#builder.setSymbolType(symbol, type);
					}

					this.#record(argument, type);
				}

				return type;
			}

			default:
				return TYPE_NONE;
		}
	}

	/**
	 * A function or method type from its written signature.
	 * @param params The parameter list handle.
	 * @param returnAnnotation The return `TSTypeAnnotation` node, or `0`.
	 * @param typeParameters The `TSTypeParameterDeclaration` node, or `0`.
	 * @param isAsync Whether the function is `async`.
	 * @param isGenerator Whether the function is a generator.
	 * @param node The node the signature belongs to.
	 * @returns The type ID.
	 */
	#signatureType(
		params: number,
		returnAnnotation: number,
		typeParameters: number,
		isAsync: boolean,
		isGenerator: boolean,
		node: number,
	): number {
		this.#declareTypeParameters(typeParameters);

		const pool = this.#parameterPool(params);
		const markers = this.#poolMarkers;
		let returns = this.#annotated(returnAnnotation);

		if (returnAnnotation !== 0) {
			const written = this.#reader.field(returnAnnotation, NODE_A);

			if (this.#reader.kind(written) === N_TSTypePredicate) {
				returns = this.#predicateType(params, written, returns);
			}
		}

		/*
		 * An unannotated `async` function still returns a `Promise`; an
		 * async generator returns an `AsyncGenerator`, which this analysis
		 * leaves unclaimed.
		 */
		if (isAsync && !isGenerator && returns === TYPE_NONE) {
			returns = this.#promiseType(TYPE_UNKNOWN, node);
		}

		const type = this.#builder.addType(
			TYF_OBJECT,
			TYS_FUNCTION,
			0,
			pool,
			returns,
			0,
			0,
			this.#handle(node),
		);

		if (typeParameters !== 0) {
			this.#nameTypeParameters(type, [
				this.#parameterTypes(typeParameters),
			]);
		}

		if (markers !== 0) {
			this.#builder.setParameterMarkers(type, markers);
		}

		/*
		 * A parameter whose type is written as a literal puts a
		 * declaration's signature ahead of every other declaration's, and
		 * only this text says it is written so: the record has the same
		 * type for `typeof c`. So such a signature lists itself as the
		 * order it is tried in, which a file that joins it to another
		 * file's reads.
		 */
		if (this.#hasLiteralParameter(type)) {
			this.#candidates.set(type, [type]);
			this.#builder.setCallOrder(type, this.#builder.poolList([type]));
		}

		return type;
	}

	/**
	 * Whether two types are one type written twice. Two records with one
	 * ID are; so are two references to one name with the same arguments,
	 * and two unions, intersections, or tuples of the same parts in the
	 * same order — `string[]` written in two signatures is two records
	 * and one type. Anything else is told apart by its ID alone, which
	 * errs toward "different".
	 * @param a One type ID.
	 * @param b The other.
	 * @param depth How many types inside one another remain to compare.
	 * @returns `true` only when the two are certainly the same type.
	 */
	#sameType(a: number, b: number, depth: number): boolean {
		if (a === b) {
			return true;
		}

		if (
			a < TYPE_INTRINSIC_COUNT ||
			b < TYPE_INTRINSIC_COUNT ||
			depth === 0
		) {
			return false;
		}

		const builder = this.#builder;
		const flags = builder.typeField(a, TY_FLAGS);
		const shape = builder.typeField(a, TY_SHAPE);

		if (
			flags !== builder.typeField(b, TY_FLAGS) ||
			shape !== builder.typeField(b, TY_SHAPE) ||
			builder.typeField(a, TY_SYMBOL) !==
				builder.typeField(b, TY_SYMBOL) ||
			((shape & (TYS_REFERENCE | TYS_TUPLE)) === 0 &&
				(flags & (TYF_UNION | TYF_INTERSECTION)) === 0)
		) {
			return false;
		}

		const first = builder.typeField(a, TY_DATA0);
		const second = builder.typeField(b, TY_DATA0);
		const count = builder.poolCount(first);

		if (count !== builder.poolCount(second)) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			if (
				!this.#sameType(
					builder.poolItem(first, i),
					builder.poolItem(second, i),
					depth - 1,
				)
			) {
				return false;
			}
		}

		// A tuple is its elements and which of them are optional or rest.
		if ((shape & TYS_TUPLE) !== 0) {
			const marked = builder.typeField(a, TY_DATA1);
			const other = builder.typeField(b, TY_DATA1);

			for (let i = 0; i < count; i++) {
				if (
					(marked === 0
						? TUPLE_ELEMENT_FIXED
						: builder.poolItem(marked, i)) !==
					(other === 0
						? TUPLE_ELEMENT_FIXED
						: builder.poolItem(other, i))
				) {
					return false;
				}
			}
		}

		return true;
	}

	/**
	 * Names a generic type's parameters in the type-parameter index.
	 * @param type The type ID of the function, class, or interface.
	 * @param groups The type parameters of each declaration of it.
	 * @returns Nothing.
	 */
	#nameTypeParameters(type: number, groups: number[][]): void {
		const run: number[] = [];

		for (let i = 0; i < groups.length; i++) {
			if (groups[i].length === 0) {
				continue;
			}

			// Every declaration of one name has as many as the first.
			if (run.length === 0) {
				run.push(groups[i].length);
			}

			for (let j = 0; j < groups[i].length; j++) {
				run.push(groups[i][j]);
			}
		}

		if (run.length !== 0) {
			this.#builder.setTypeParameters(type, this.#builder.poolList(run));
		}
	}

	/**
	 * Names the type parameters of every generic class and interface the
	 * file declares, each declaration's in source order.
	 * @returns Nothing.
	 */
	#nameDeclaredParameters(): void {
		const builder = this.#builder;
		const scope = this.#scope;
		const reader = this.#reader;

		for (let symbol = 0; symbol < scope.symbolCount; symbol++) {
			const declared = builder.declaredType(symbol);

			if (declared < TYPE_INTRINSIC_COUNT) {
				continue;
			}

			const shape = builder.typeField(declared, TY_SHAPE);
			const own = builder.typeField(declared, TY_SYMBOL);

			// Only the name that declares the record, not an alias of it.
			if (
				(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
				(shape & TYS_REFERENCE) !== 0 ||
				own === 0 ||
				builder.symbolField(own - 1, SY_TARGET) !== symbol + 1
			) {
				continue;
			}

			const defs = scope.listItems(
				scope.symbolField(symbol, V_DEFINITIONS),
			);
			const groups: number[][] = [];

			// Every block's declaration, for an interface several share.
			const shared = this.#sharedInterfaces.get(symbol);
			const lists = shared === undefined ? defs.length : shared.length;

			for (let i = 0; i < lists; i++) {
				const node =
					shared === undefined
						? this.#nodeAt(scope.definitionField(defs[i], D_NODE))
						: shared[i];
				const kind = reader.kind(node);

				if (
					kind === N_ClassDeclaration ||
					kind === N_TSInterfaceDeclaration
				) {
					groups.push(
						this.#parameterTypes(this.#typeParameters(node)),
					);
				}
			}

			this.#nameTypeParameters(declared, groups);
		}
	}

	/**
	 * What a signature written with a type predicate returns: a record
	 * that reads as the `boolean` or `void` a call produces and says which
	 * parameter the predicate is about and what it asserts of it.
	 * @param params The signature's parameter list handle.
	 * @param node The `TSTypePredicate` node's index.
	 * @param returns What a call returns: `TYPE_BOOLEAN`, or `TYPE_VOID`
	 *      for an assertion.
	 * @returns The predicate's type ID, or `returns` when the predicate
	 *      names no parameter of the signature.
	 */
	#predicateType(params: number, node: number, returns: number): number {
		const reader = this.#reader;
		const subject = reader.field(node, NODE_A);

		// `this is T` is about no parameter.
		let position = 0;

		if (reader.kind(subject) === N_Identifier) {
			const name = this.#ast.name(subject);
			const size = reader.listSize(params);

			for (let i = 0; i < size && position === 0; i++) {
				let parameter = reader.listItem(params, i);

				if (reader.kind(parameter) === N_TSParameterProperty) {
					parameter = reader.field(parameter, NODE_A);
				}

				if (
					reader.kind(parameter) === N_AssignmentPattern ||
					reader.kind(parameter) === N_RestElement
				) {
					parameter = reader.field(parameter, NODE_A);
				}

				if (
					reader.kind(parameter) === N_Identifier &&
					this.#ast.name(parameter) === name
				) {
					position = i + 1;
				}
			}

			if (position === 0) {
				return returns;
			}
		}

		const asserted = reader.field(node, NODE_B);
		let type = TYPE_NONE;

		if (asserted !== 0) {
			type =
				reader.kind(asserted) === N_TSTypeAnnotation
					? this.#annotated(asserted)
					: this.#convert(asserted);
		}

		return this.#builder.addType(
			returns === TYPE_VOID ? TYF_VOID : TYF_BOOLEAN,
			TYS_PREDICATE,
			0,
			position,
			type,
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * The member run of an interface body or type literal.
	 * @param list The member list handle.
	 * @returns The run's first member ID, its count, and the extra `TYS_*`
	 *      shape bits the list earned — `TYS_INEXACT`, `TYS_CALLABLE`, or
	 *      both.
	 */
	#signatureMembers(list: number): [number, number, number] {
		const entries: MemberEntry[] = [];

		// A type literal's members are not the enclosing declaration's.
		const open = this.#thisOpen;

		this.#thisOpen = false;

		const shape = this.#signatureEntries(list, entries, null);

		this.#thisOpen = open;

		this.#mergeOverloads(entries, null);

		const [first, count] = this.#writeMembers(entries);

		return [first, count, shape];
	}

	/**
	 * Reads the members of an interface body or type literal, overloads
	 * still unfolded.
	 * @param list The member list handle.
	 * @param entries The list to add the members to, in source order.
	 * @param iterators Where to note what the list's own iterator methods
	 *      yield — the sync one first, the async one second — or `null`
	 *      for a list nobody iterates by name.
	 * @returns The extra `TYS_*` shape bits the list earned.
	 */
	#signatureEntries(
		list: number,
		entries: MemberEntry[],
		iterators: number[] | null,
	): number {
		const reader = this.#reader;
		const size = reader.listSize(list);
		let shape = 0;

		for (let i = 0; i < size; i++) {
			const member = reader.listItem(list, i);
			const kind = reader.kind(member);
			const flags = reader.flags(member);

			if (kind === N_TSPropertySignature) {
				if ((flags & NF_COMPUTED) !== 0) {
					const name = this.#signatureSymbolName(
						reader.field(member, NODE_A),
					);

					shape |= TYS_INEXACT;
					entries.push(
						name === 0
							? this.#openEntry()
							: {
									name,
									type: this.#annotated(
										reader.field(member, NODE_B),
									),
									flags:
										((flags & NF_OPTIONAL) !== 0
											? TMF_OPTIONAL
											: 0) |
										((flags & NF_READONLY) !== 0
											? TMF_READONLY
											: 0) |
										TMF_SYMBOL |
										ENTRY_EXTRA,
									node: this.#handle(member),
								},
					);
					continue;
				}

				entries.push({
					name: this.#memberName(reader.field(member, NODE_A)),
					type: this.#annotated(reader.field(member, NODE_B)),
					flags:
						((flags & NF_OPTIONAL) !== 0 ? TMF_OPTIONAL : 0) |
						((flags & NF_READONLY) !== 0 ? TMF_READONLY : 0),
					node: this.#handle(member),
				});
				continue;
			}

			if (kind === N_TSMethodSignature) {
				if ((flags & NF_COMPUTED) !== 0) {
					shape |= TYS_INEXACT;

					const iterator =
						iterators === null
							? ITERATOR_NONE
							: this.#iteratorKey(reader.field(member, NODE_A));
					const name = this.#signatureSymbolName(
						reader.field(member, NODE_A),
					);

					// A member under a well-known symbol is read as any is.
					if (name !== 0) {
						const signature = this.#signatureType(
							reader.field(member, NODE_B),
							reader.field(member, NODE_C),
							reader.field(member, NODE_D),
							false,
							false,
							member,
						);

						entries.push(
							this.#accessorEntry(
								name,
								signature,
								(flags & MKIND_MASK) >>> MKIND_SHIFT,
								((flags & NF_OPTIONAL) !== 0
									? TMF_OPTIONAL
									: 0) |
									TMF_SYMBOL |
									ENTRY_EXTRA,
								member,
							),
						);

						if (
							iterators !== null &&
							iterator !== ITERATOR_NONE &&
							iterators[iterator - 1] === TYPE_NONE
						) {
							iterators[iterator - 1] = this.#iteratorElement(
								iterator,
								this.#builder.typeField(signature, TY_DATA1),
							);
						}

						continue;
					}

					entries.push(this.#openEntry());

					if (
						iterators !== null &&
						iterator !== ITERATOR_NONE &&
						iterators[iterator - 1] === TYPE_NONE
					) {
						iterators[iterator - 1] = this.#iteratorElement(
							iterator,
							this.#annotated(reader.field(member, NODE_C)),
						);
					}

					continue;
				}

				const methodKind = (flags & MKIND_MASK) >>> MKIND_SHIFT;
				const signature = this.#signatureType(
					reader.field(member, NODE_B),
					reader.field(member, NODE_C),
					reader.field(member, NODE_D),
					false,
					false,
					member,
				);

				entries.push(
					this.#accessorEntry(
						this.#memberName(reader.field(member, NODE_A)),
						signature,
						methodKind,
						(flags & NF_OPTIONAL) !== 0 ? TMF_OPTIONAL : 0,
						member,
					),
				);
				continue;
			}

			if (kind === N_TSIndexSignature) {
				const type = this.#annotated(reader.field(member, NODE_B));
				const indexKind = this.#indexKindOf(
					reader.field(member, NODE_A),
				);

				/*
				 * A signature keyed by anything but `string` or `number`
				 * — a symbol, a template pattern, a named type — covers
				 * keys no flag here describes, so it is left out of the
				 * run and the type is inexact for it. It goes on the list
				 * of what the run leaves out, under its key's type.
				 */
				if (indexKind === 0) {
					shape |= TYS_INEXACT;
					entries.push(
						this.#keyedEntry(
							reader.field(member, NODE_A),
							type,
							(flags & NF_READONLY) !== 0 ? TMF_READONLY : 0,
							member,
						),
					);
				} else {
					entries.push({
						name: 0,
						type,
						flags:
							indexKind |
							((flags & NF_READONLY) !== 0 ? TMF_READONLY : 0),
						node: this.#handle(member),
					});
				}

				continue;
			}

			/*
			 * A call or construct signature is no member, which makes the
			 * type inexact — and callable, which is what decides
			 * `typeof`: a value of the type answers `"function"`. It is
			 * collected with the members, under a name no member has, so
			 * that several of one kind are folded into overloads, and is
			 * set apart again when the members are written.
			 */
			if (
				kind === N_TSCallSignatureDeclaration ||
				kind === N_TSConstructSignatureDeclaration
			) {
				const isCall = kind === N_TSCallSignatureDeclaration;

				shape |= TYS_CALLABLE | TYS_INEXACT;
				entries.push({
					name: isCall ? ENTRY_NAME_CALL : ENTRY_NAME_CONSTRUCT,
					type: this.#signatureType(
						reader.field(member, NODE_A),
						reader.field(member, NODE_B),
						reader.field(member, NODE_C),
						false,
						false,
						member,
					),
					flags: TMF_METHOD | (isCall ? ENTRY_CALL : ENTRY_CONSTRUCT),
					node: this.#handle(member),
				});
			}
		}

		return shape;
	}

	/**
	 * The entry for an index signature keyed by anything but `string` or
	 * `number`: a symbol, a template pattern as `data-${string}` is, a
	 * union, a named type.
	 * @param parameters The index parameter list handle.
	 * @param type The signature's type ID.
	 * @param extraFlags Flags to carry through.
	 * @param declaration The index of the node that declares it.
	 * @returns The entry, for the list of what the run leaves out, or
	 *      one that says only that something is left out for a key with
	 *      no type to read.
	 */
	#keyedEntry(
		parameters: number,
		type: number,
		extraFlags: number,
		declaration: number,
	): MemberEntry {
		const reader = this.#reader;
		let key = TYPE_NONE;

		if (reader.listSize(parameters) !== 0) {
			const parameter = reader.listItem(parameters, 0);
			const annotation =
				reader.kind(parameter) === N_Identifier
					? reader.field(parameter, NODE_B)
					: 0;

			if (annotation !== 0) {
				key = this.#annotated(annotation);
			}
		}

		return key === TYPE_NONE
			? this.#openEntry()
			: {
					name: key,
					type,
					flags: TMF_INDEX_KEYED | ENTRY_EXTRA | extraFlags,
					node: this.#handle(declaration),
				};
	}

	/**
	 * An entry that says a declaration writes more than its entries hold.
	 * @returns The entry.
	 */
	#openEntry(): MemberEntry {
		return {
			name: ENTRY_NAME_OPEN,
			type: TYPE_NONE,
			flags: ENTRY_EXTRA | ENTRY_OPEN,
			node: 0,
		};
	}

	/**
	 * The name of a member whose computed key is a well-known symbol,
	 * `[Symbol.iterator]`, with `Symbol` the global and not a name the
	 * program declares.
	 * @param key The key expression's node index.
	 * @returns The string ID of the name as it is written, brackets and
	 *      all, or `0` for any other key.
	 */
	#symbolName(key: number): number {
		const reader = this.#reader;

		// A symbol the file made is named for the constant that holds it.
		if (reader.kind(key) === N_Identifier) {
			const symbol = this.#resolvedSymbol(key, RF_VALUE);
			const made =
				symbol === -1 ? undefined : this.#madeSymbolNames().get(symbol);

			return made === undefined ? 0 : this.#internKey(`[${made}]`);
		}

		if (
			reader.kind(key) !== N_MemberExpression ||
			(reader.flags(key) & NF_COMPUTED) !== 0
		) {
			return 0;
		}

		const object = reader.field(key, NODE_A);
		const property = reader.field(key, NODE_B);

		if (
			reader.kind(object) !== N_Identifier ||
			reader.kind(property) !== N_Identifier
		) {
			return 0;
		}

		const symbol = this.#resolvedSymbol(object, RF_VALUE);

		// A symbol another file made, read off a namespace import.
		if (symbol !== -1 && this.#isNamespaceImport(symbol)) {
			const from = this.#sourceOf(this.#symbolFor(symbol));
			const origin =
				from === null
					? null
					: this.#exportedSymbol(
							from,
							this.#ast.name(property),
							false,
						);

			return origin !== null && this.#namesReached(origin)
				? this.#internKey(`[${origin[1]}]`)
				: 0;
		}

		// A symbol a namespace of the file made and exports, `N.key`.
		const inner =
			symbol === -1
				? -1
				: this.#namespaceExport(symbol, this.#ast.name(property));

		if (inner !== -1) {
			const made = this.#madeSymbolNames().get(inner);

			return made === undefined ? 0 : this.#internKey(`[${made}]`);
		}

		if (this.#ast.name(object) !== "Symbol") {
			return 0;
		}

		return symbol !== -1 && !this.#isSymbolConstructor(symbol)
			? 0
			: this.#internKey(`[Symbol.${this.#ast.name(property)}]`);
	}

	/**
	 * Whether a binding is a namespace import,
	 * `import * as ns from "./keys"`.
	 * @param symbol The binding's scope symbol ID.
	 * @returns `true` when it is.
	 */
	#isNamespaceImport(symbol: number): boolean {
		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		return (
			defs.length === 1 &&
			scope.definitionField(defs[0], D_TYPE) === this.#importCode &&
			this.#reader.kind(
				this.#nodeAt(scope.definitionField(defs[0], D_NODE)),
			) === N_ImportNamespaceSpecifier
		);
	}

	/**
	 * Whether the file names a symbol a namespace import reaches by the
	 * name it has in the file that made it: where `#namespaceKey()`
	 * has it for the name, or the one symbol of the name the file
	 * imports is the same one.
	 * @param origin The symbol: the buffer that made it and its name.
	 * @returns `true` when a member under it is listed by that name.
	 */
	#namesReached(origin: [ForeignTypes, string]): boolean {
		if (this.#namespaceKey(origin[1])?.[0] === origin[0]) {
			return true;
		}

		const named = this.#madeByName.get(origin[1]);
		const ours =
			named === undefined || this.#sharedSymbolSource(named) === null
				? undefined
				: this.#symbolOrigins.get(named);

		return (
			ours !== undefined && ours[0] === origin[0] && ours[1] === origin[1]
		);
	}

	/**
	 * The made symbol a name means where it is read off a namespace
	 * import, `ns.key`: a member under it is listed as `[key]`, the
	 * name it has in the file that made it, as that file lists it. Only
	 * where that is the one symbol of the name the file has to do with:
	 * every namespace import that reaches a symbol of the name reaches
	 * this one, and the file makes, imports, and passes on no symbol of
	 * the name.
	 * @param name The symbol's name in the file that made it.
	 * @returns The buffer that made it and the name, or `null`.
	 */
	#namespaceKey(name: string): [ForeignTypes, string] | null {
		let keys = this.#namespaceKeys;

		if (keys === undefined) {
			const reader = this.#reader;
			const list = reader.field(reader.root, NODE_A);
			const found = new Map<string, [ForeignTypes, string] | null>();
			let any: ForeignSource | null = null;

			keys = found;
			this.#namespaceKeys = found;
			this.#madeSymbolNames();

			for (let i = 0; i < reader.listSize(list); i++) {
				const statement = reader.listItem(list, i);

				if (reader.kind(statement) !== N_ImportDeclaration) {
					continue;
				}

				const specifiers = reader.field(statement, NODE_A);
				let whole = false;

				for (let j = 0; j < reader.listSize(specifiers); j++) {
					whole ||=
						reader.kind(reader.listItem(specifiers, j)) ===
						N_ImportNamespaceSpecifier;
				}

				const from = whole
					? this.#sourceNamed(reader.field(statement, NODE_B))
					: null;

				if (from === null) {
					continue;
				}

				const foreign = from.types.reader;
				const entries = from.types.entries;

				any = from;

				for (let j = 0; j < entries.length; j++) {
					const origin = this.#exportedSymbol(
						from,
						foreign.string(
							foreign.exportField(entries[j], EX_NAME),
						),
						false,
					);

					if (origin === null) {
						continue;
					}

					const before = found.get(origin[1]);

					found.set(
						origin[1],
						before === undefined ||
							(before !== null && before[0] === origin[0])
							? origin
							: null,
					);
				}
			}

			// A name the file means a symbol by in another way is not one.
			if (any !== null) {
				this.#carriesSymbol(any, "");

				for (const key of found.keys()) {
					if (
						this.#madeNames.has(key) ||
						this.#carried!.has(key) ||
						this.#passedSymbols.has(key)
					) {
						found.set(key, null);
					}
				}
			}
		}

		return keys.get(name) ?? null;
	}

	/**
	 * Interns the name of a member under a symbol, which `0` cannot be:
	 * `#symbolName()` answers `0` for a key that is no symbol. The
	 * first string a file interns is given the ID after the empty
	 * string's.
	 * @param name The name, brackets and all.
	 * @returns The string ID, never `0`.
	 */
	#internKey(name: string): number {
		if (this.#builder.stringCount === 0) {
			this.#builder.intern("");
		}

		return this.#builder.intern(name);
	}

	/**
	 * Every symbol the file makes that a member can be named for: a
	 * `const` annotated `unique symbol`, or one with no annotation whose
	 * value is `Symbol()` or `Symbol.for()` called on the spot. A member
	 * under it is listed as `[key]`, the name of the constant, which
	 * tells the symbol apart only where no other made symbol in the file
	 * has the name, in any scope, and where the name is written as it
	 * reads. So two of one name name nothing, and neither does a name
	 * written with an escape.
	 * @returns Each such constant's scope symbol ID, to its name.
	 */
	#madeSymbolNames(): Map<number, string> {
		let made = this.#madeSymbols;

		if (made !== undefined) {
			return made;
		}

		const scope = this.#scope;
		const reader = this.#reader;
		const times = new Map<string, number>();

		// The buffer of the first symbol imported under each name.
		const imported = new Map<string, ForeignTypes>();

		// Each name one export passes on under another, `null` for two.
		const renamed = new Map<
			string,
			[ForeignSource, [ForeignTypes, string]] | null
		>();

		made = new Map<number, string>();
		this.#madeSymbols = made;

		for (let symbol = 0; symbol < scope.symbolCount; symbol++) {
			const defs = scope.listItems(
				scope.symbolField(symbol, V_DEFINITIONS),
			);

			if (this.#canonical[symbol] !== symbol || defs.length !== 1) {
				continue;
			}

			/*
			 * A symbol another file made, under the name that file
			 * exports it by, whatever the import calls it here.
			 */
			if (scope.definitionField(defs[0], D_TYPE) === this.#importCode) {
				const origin =
					this.#sharedSymbolSource(symbol) === null
						? undefined
						: this.#symbolOrigins.get(symbol);

				/*
				 * By the name it has in the file that made it. The one
				 * symbol imported twice, by two routes, is one symbol.
				 */
				if (origin !== undefined) {
					const name = origin[1];

					if (imported.get(name) !== origin[0]) {
						times.set(name, (times.get(name) ?? 0) + 1);
						imported.set(name, origin[0]);
					}

					made.set(symbol, name);
				}

				continue;
			}

			if (scope.definitionField(defs[0], D_TYPE) !== this.#variableCode) {
				continue;
			}

			const declarator = this.#nodeAt(
				scope.definitionField(defs[0], D_NODE),
			);
			const parent = scope.definitionField(defs[0], D_PARENT);

			if (
				parent === 0 ||
				reader.kind(declarator) !== N_VariableDeclarator ||
				(reader.flags(this.#nodeAt(parent)) & DECL_MASK) >>>
					DECL_SHIFT !==
					DECL_CONST
			) {
				continue;
			}

			const id = reader.field(declarator, NODE_A);

			if (reader.kind(id) !== N_Identifier) {
				continue;
			}

			const annotation = reader.field(id, NODE_B);
			const init = reader.field(declarator, NODE_B);
			const stated =
				annotation === 0 ? 0 : reader.field(annotation, NODE_A);

			if (
				stated === 0
					? init === 0 ||
						this.#library === null ||
						!this.#makesSymbol(init)
					: reader.kind(stated) !== N_TSTypeOperator ||
						reader.field(stated, NODE_B) !== T_unique
			) {
				continue;
			}

			const name = this.#ast.name(id);

			times.set(name, (times.get(name) ?? 0) + 1);

			// The text between the name's ends is the name, or an escape.
			if (
				reader.source
					.slice(
						reader.start(id),
						annotation === 0
							? reader.end(id)
							: reader.start(annotation),
					)
					.trim() === name
			) {
				made.set(symbol, name);
			}
		}

		/*
		 * A symbol exported again from another file under another name,
		 * `export { key as again } from "./keys"`, binds nothing here,
		 * and a reader of this buffer cannot tell it from one the file
		 * imports: it is one more symbol of its name, unless it is the
		 * one imported.
		 */
		const list = reader.field(reader.root, NODE_A);

		for (let i = 0; i < reader.listSize(list); i++) {
			const statement = reader.listItem(list, i);

			if (
				reader.kind(statement) !== N_ExportNamedDeclaration ||
				reader.field(statement, NODE_A) !== 0 ||
				reader.field(statement, NODE_C) === 0
			) {
				continue;
			}

			const from = this.#sourceNamed(reader.field(statement, NODE_C));
			const specifiers = reader.field(statement, NODE_B);

			for (
				let j = 0;
				from !== null && j < reader.listSize(specifiers);
				j++
			) {
				const specifier = reader.listItem(specifiers, j);
				const local = reader.field(specifier, NODE_A);
				const exported = reader.field(specifier, NODE_B);

				if (
					reader.kind(local) !== N_Identifier ||
					(reader.kind(exported) === N_Identifier &&
						this.#ast.name(local) === this.#ast.name(exported))
				) {
					continue;
				}

				const origin = this.#exportedSymbol(
					from,
					this.#ast.name(local),
					false,
				);

				if (origin !== null && imported.get(origin[1]) !== origin[0]) {
					const before = renamed.get(origin[1]);

					// The one symbol, passed on under two names.
					if (
						before !== undefined &&
						before !== null &&
						before[1][0] === origin[0] &&
						before[0].types === from.types
					) {
						continue;
					}

					// And the one the file passes on as it is, too.
					if (this.#passesAsIs(from, origin)) {
						continue;
					}

					times.set(origin[1], (times.get(origin[1]) ?? 0) + 1);
					renamed.set(
						origin[1],
						renamed.has(origin[1]) ? null : [from, origin],
					);
				}
			}
		}

		/*
		 * A symbol passed on as it is, `export { key } from "./keys"` or
		 * by `export *`, is one more of its name where the file has
		 * another: a reader of this buffer finds what `[key]` means by
		 * the export, and would take a member under the other for one
		 * under this.
		 */
		for (let i = 0; i < reader.listSize(list); i++) {
			const statement = reader.listItem(list, i);
			const kind = reader.kind(statement);
			const names: string[] = [];
			let from: ForeignSource | null = null;

			if (
				kind === N_ExportNamedDeclaration &&
				reader.field(statement, NODE_A) === 0 &&
				reader.field(statement, NODE_C) !== 0
			) {
				const specifiers = reader.field(statement, NODE_B);

				from = this.#sourceNamed(reader.field(statement, NODE_C));

				for (let j = 0; j < reader.listSize(specifiers); j++) {
					const specifier = reader.listItem(specifiers, j);
					const local = reader.field(specifier, NODE_A);
					const exported = reader.field(specifier, NODE_B);

					if (
						reader.kind(local) === N_Identifier &&
						reader.kind(exported) === N_Identifier &&
						this.#ast.name(local) === this.#ast.name(exported)
					) {
						names.push(this.#ast.name(local));
					}
				}
			} else if (
				kind === N_ExportAllDeclaration &&
				reader.field(statement, NODE_A) === 0
			) {
				from = this.#sourceNamed(reader.field(statement, NODE_B));

				if (from !== null) {
					const foreign = from.types.reader;
					const entries = from.types.entries;

					for (let j = 0; j < entries.length; j++) {
						names.push(
							foreign.string(
								foreign.exportField(entries[j], EX_NAME),
							),
						);
					}
				}
			}

			for (let j = 0; from !== null && j < names.length; j++) {
				const count = times.get(names[j]);

				if (count === undefined) {
					continue;
				}

				const origin = this.#exportedSymbol(from, names[j], false);

				// The one the file imports is this one, and no other.
				if (
					origin !== null &&
					(imported.get(names[j]) !== origin[0] ||
						origin[1] !== names[j])
				) {
					times.set(names[j], count + 1);
				}
			}
		}

		/*
		 * A symbol passed on that is the one symbol of its name here is
		 * what the name means in a type copied from that buffer, where
		 * the buffer lists a member under it by that name.
		 */
		for (const [name, once] of renamed) {
			if (once === null || times.get(name) !== 1) {
				continue;
			}

			const theirs =
				this.#exportedSymbol(once[0], name, true) ??
				this.#renamedSymbol(once[0], name);

			if (
				theirs !== null &&
				theirs[0] === once[1][0] &&
				theirs[1] === once[1][1]
			) {
				this.#passedSymbols.set(name, once[0]);
			}
		}

		for (const [symbol, name] of made) {
			if (times.get(name) !== 1) {
				made.delete(symbol);
			} else {
				this.#madeByName.set(name, symbol);
			}
		}

		for (const name of times.keys()) {
			this.#madeNames.add(name);
		}

		return made;
	}

	/**
	 * Whether the file passes a buffer's symbol on under the name it
	 * has in the file that made it, `export { key } from "./keys"`:
	 * the same symbol passed on under another name as well is then no
	 * second symbol of the name.
	 * @param from The buffer.
	 * @param origin The symbol: the buffer that made it and its name
	 *      there.
	 * @returns `true` when a statement names it so, from that buffer.
	 */
	#passesAsIs(from: ForeignSource, origin: [ForeignTypes, string]): boolean {
		const reader = this.#reader;
		const list = reader.field(reader.root, NODE_A);
		const same = this.#exportedSymbol(from, origin[1], false);

		if (same === null || same[0] !== origin[0] || same[1] !== origin[1]) {
			return false;
		}

		for (let i = 0; i < reader.listSize(list); i++) {
			const statement = reader.listItem(list, i);

			if (
				reader.kind(statement) !== N_ExportNamedDeclaration ||
				reader.field(statement, NODE_A) !== 0 ||
				reader.field(statement, NODE_C) === 0 ||
				this.#sourceNamed(reader.field(statement, NODE_C))?.types !==
					from.types
			) {
				continue;
			}

			const specifiers = reader.field(statement, NODE_B);

			for (let j = 0; j < reader.listSize(specifiers); j++) {
				const specifier = reader.listItem(specifiers, j);
				const local = reader.field(specifier, NODE_A);
				const exported = reader.field(specifier, NODE_B);

				if (
					reader.kind(local) === N_Identifier &&
					reader.kind(exported) === N_Identifier &&
					this.#ast.name(local) === origin[1] &&
					this.#ast.name(exported) === origin[1]
				) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * Whether a name is that of a symbol the file exports again from a
	 * buffer without binding it: `export { key } from "./keys"` and
	 * `export * from "./keys"`, where that file's buffer flags its
	 * export `key` with `EXF_SYMBOL`. The file then lists a member
	 * under the symbol as `[key]`, as that file does, and so does a
	 * file that imports the symbol from this one.
	 *
	 * Only where the name is the same on both sides, where one statement
	 * alone exports it, and where the file makes or imports no symbol of
	 * the name, in any scope: `[key]` is then one symbol here. So it is
	 * for a symbol exported again under another name,
	 * `export { key as again } from "./keys"`, where that is the one
	 * symbol of the name the file has to do with: `#passedSymbols`.
	 * @param source The buffer.
	 * @param key The symbol's name.
	 * @returns `true` when the file exports that buffer's symbol again.
	 */
	#carriesSymbol(source: ForeignSource, key: string): boolean {
		let carried = this.#carried;

		if (carried === undefined) {
			const reader = this.#reader;
			const list = reader.field(reader.root, NODE_A);
			const size = reader.listSize(list);
			const found = new Map<string, ForeignSource>();
			const twice = new Set<string>();

			carried = found;
			this.#carried = found;
			this.#madeSymbolNames();

			for (let i = 0; i < size; i++) {
				const statement = reader.listItem(list, i);
				const kind = reader.kind(statement);
				const names: string[] = [];
				let from: ForeignSource | null = null;

				if (
					kind === N_ExportNamedDeclaration &&
					reader.field(statement, NODE_A) === 0 &&
					reader.field(statement, NODE_C) !== 0
				) {
					const specifiers = reader.field(statement, NODE_B);

					from = this.#sourceNamed(reader.field(statement, NODE_C));

					for (let j = 0; j < reader.listSize(specifiers); j++) {
						const specifier = reader.listItem(specifiers, j);
						const local = reader.field(specifier, NODE_A);
						const exported = reader.field(specifier, NODE_B);

						if (
							reader.kind(local) === N_Identifier &&
							reader.kind(exported) === N_Identifier &&
							this.#ast.name(local) === this.#ast.name(exported)
						) {
							names.push(this.#ast.name(local));
						}
					}
				} else if (
					kind === N_ExportAllDeclaration &&
					reader.field(statement, NODE_A) === 0
				) {
					from = this.#sourceNamed(reader.field(statement, NODE_B));

					if (from !== null) {
						const foreign = from.types.reader;
						const entries = from.types.entries;

						for (let j = 0; j < entries.length; j++) {
							names.push(
								foreign.string(
									foreign.exportField(entries[j], EX_NAME),
								),
							);
						}
					}
				}

				for (let j = 0; from !== null && j < names.length; j++) {
					const entry = from.types.exportOf(names[j]);

					if (
						entry === -1 ||
						names[j] === "default" ||
						(from.types.reader.exportField(entry, EX_FLAGS) &
							EXF_SYMBOL) ===
							0
					) {
						continue;
					}

					// Passed on under another name too: two of the name.
					this.#passedSymbols.delete(names[j]);

					if (found.has(names[j])) {
						twice.add(names[j]);
					} else {
						found.set(names[j], from);
					}
				}
			}

			for (const name of twice) {
				found.delete(name);
			}

			for (const name of this.#madeNames) {
				found.delete(name);
			}
		}

		return (
			carried.get(key)?.types === source.types ||
			this.#passedSymbols.get(key)?.types === source.types
		);
	}

	/**
	 * The buffer of the file that made the symbol an import binds:
	 * `import { key } from "./keys"`, where that file's buffer was given
	 * and flags its export `key` with `EXF_SYMBOL`. That file lists a
	 * member under the symbol as `[key]`, the name it exports, and so
	 * does this one, whatever the import calls the binding here:
	 * `import { key as k }` names the same symbol.
	 * @param symbol The binding's scope symbol ID.
	 * @returns The buffer, or `null` for any other symbol.
	 */
	#sharedSymbolSource(symbol: number): ForeignSource | null {
		const known = this.#symbolSources.get(symbol);

		if (known !== undefined) {
			return known;
		}

		const scope = this.#scope;
		const reader = this.#reader;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		let source: ForeignSource | null = null;

		if (
			defs.length === 1 &&
			scope.definitionField(defs[0], D_TYPE) === this.#importCode
		) {
			const specifier = this.#nodeAt(
				scope.definitionField(defs[0], D_NODE),
			);
			const kind = reader.kind(specifier);
			const imported =
				kind === N_ImportSpecifier
					? reader.field(specifier, NODE_A)
					: 0;
			const builder = this.#builder;
			const named = this.#symbolFor(symbol);
			const exported = builder.stringAt(
				builder.symbolField(named, SY_NAME),
			);

			// The text of the name is the name, or an escape.
			if (
				imported === 0
					? kind === N_ImportDefaultSpecifier &&
						exported === "default"
					: reader.source.slice(
							reader.start(imported),
							reader.end(imported),
						) === exported
			) {
				const from = this.#sourceOf(named);
				const origin =
					from === null
						? null
						: this.#exportedSymbol(from, exported, false);

				if (origin !== null) {
					source = from;
					this.#symbolOrigins.set(symbol, origin);
				}
			}
		}

		this.#symbolSources.set(symbol, source);

		return source;
	}

	/**
	 * Whether a made symbol's name is the name of one symbol here and in
	 * another buffer: the symbol that buffer's file made, imported here
	 * under its own name or exported again from it under that name.
	 * @param source The buffer.
	 * @param name The string ID of the name, `[key]`.
	 * @returns `true` when a member the buffer lists by the name is under
	 *      the symbol this file names by it.
	 */
	#sharesSymbol(source: ForeignSource, name: number): boolean {
		this.#madeSymbolNames();

		const key = this.#builder.stringAt(name).slice(1, -1);
		const symbol = this.#madeByName.get(key);

		// One the file exports again without binding is the same symbol.
		if (symbol === undefined) {
			if (this.#carriesSymbol(source, key)) {
				return true;
			}

			// And so is the one a namespace import reaches by the name.
			const reached = this.#namespaceKey(key);

			if (reached === null) {
				return false;
			}

			const listed =
				reached[0] === source.types
					? reached
					: (this.#exportedSymbol(source, key, true) ??
						this.#renamedSymbol(source, key));

			return (
				listed !== null &&
				listed[0] === reached[0] &&
				listed[1] === reached[1]
			);
		}

		const ours = this.#symbolOrigins.get(symbol);
		const origin = this.#symbolSources.get(symbol);

		if (ours === undefined || origin === null || origin === undefined) {
			return false;
		}

		/*
		 * The buffer lists the member by the name it exports the symbol
		 * under, where its record says so; the symbol is the same one
		 * where both lead back to one record.
		 */
		const theirs =
			ours[0] === source.types && ours[1] === key
				? ours
				: (this.#exportedSymbol(source, key, true) ??
					this.#renamedSymbol(source, key));

		return (
			theirs !== null && theirs[0] === ours[0] && theirs[1] === ours[1]
		);
	}

	/**
	 * The symbol a buffer lists a member under by a name it does not
	 * export the symbol by: one its file imported and exports again
	 * under another name, `import { key } from "./keys"` with
	 * `export { key as again }`. The file names the symbol as the file
	 * that made it does, so it is the one symbol of that name an export
	 * of the buffer leads back to.
	 * @param source The buffer.
	 * @param key The symbol's name in the file that made it.
	 * @returns The buffer that made it and the name, or `null` where no
	 *      export leads to a symbol of the name, or two lead to two.
	 */
	#renamedSymbol(
		source: ForeignSource,
		key: string,
	): [ForeignTypes, string] | null {
		const foreign = source.types.reader;
		const entries = source.types.entries;
		let found: [ForeignTypes, string] | null = null;

		for (let i = 0; i < entries.length; i++) {
			if (foreign.exportField(entries[i], EX_SOURCE) === 0) {
				continue;
			}

			const origin = this.#exportedSymbol(
				source,
				foreign.string(foreign.exportField(entries[i], EX_NAME)),
				false,
			);

			if (origin === null || origin[1] !== key) {
				continue;
			}

			if (found !== null && found[0] !== origin[0]) {
				return null;
			}

			found = origin;
		}

		return found;
	}

	/**
	 * The symbol a buffer exports under a name: the buffer whose record
	 * says the name is a made symbol, and the name there. A record that
	 * exports the name again from a file the program names too,
	 * `#sameFiles`, is followed to that file's buffer, so a symbol is
	 * the one symbol by whichever of the program's imports it is
	 * reached. One that leads to no buffer given is the symbol where its
	 * own record carries `EXF_SYMBOL`.
	 * @param source The buffer.
	 * @param name The name it exports.
	 * @param flagged Whether that record has to carry `EXF_SYMBOL`: the
	 *      buffer then lists a member under the symbol by the name.
	 * @returns The buffer and the name, or `null` for no made symbol.
	 */
	#exportedSymbol(
		source: ForeignSource,
		name: string,
		flagged: boolean,
	): [ForeignTypes, string] | null {
		let types = source.types;
		let specifier =
			source.specifier === 0
				? null
				: this.#builder.stringAt(source.specifier - 1);

		for (let hop = 0; hop < FOREIGN_DEPTH; hop++) {
			const entry = types.exportOf(name);

			if (entry === -1) {
				return null;
			}

			const foreign = types.reader;
			const marked =
				(foreign.exportField(entry, EX_FLAGS) & EXF_SYMBOL) !== 0;

			if (flagged && hop === 0 && !marked) {
				return null;
			}

			const from = foreign.exportField(entry, EX_SOURCE);
			const there = foreign.exportField(entry, EX_SOURCE_NAME);
			const same =
				from === 0 || there === 0 || specifier === null
					? undefined
					: this.#sameFiles
							?.get(specifier)
							?.get(foreign.string(from - 1));
			const next =
				same === undefined ? undefined : this.#moduleTypes(same);

			if (same === undefined || next === undefined) {
				if (marked) {
					return [types, name];
				}

				// One the file made and exports under another name.
				return from === 0 && there !== 0
					? [types, foreign.string(there - 1)]
					: null;
			}

			name = foreign.string(there - 1);
			types = next;
			specifier = same;
		}

		return null;
	}

	/**
	 * The name of a member an interface or a type literal declares under
	 * a symbol, as `#symbolName()` gives it, noting a key that is a made
	 * symbol: the walk types no expression inside a type, and a reader
	 * of the buffer tells such a key by its type.
	 * @param key The key expression's node index.
	 * @returns The string ID of the name, or `0`.
	 */
	#signatureSymbolName(key: number): number {
		const name = this.#symbolName(key);

		if (name !== 0 && this.#reader.kind(key) === N_Identifier) {
			this.#madeKeys.add(key);
		}

		return name;
	}

	/**
	 * Types each made symbol written as a key in a type, as the symbol
	 * its constant holds, once every constant has its type.
	 * @returns Nothing.
	 */
	#recordMadeKeys(): void {
		for (const key of this.#madeKeys) {
			const symbol = this.#resolvedSymbol(key, RF_VALUE);
			const type =
				symbol === -1 ? TYPE_NONE : this.#builder.symbolType(symbol);

			if (
				type >= TYPE_INTRINSIC_COUNT &&
				this.#builder.typeField(type, TY_FLAGS) === TYF_UNIQUE_SYMBOL
			) {
				this.#record(key, type);
			}
		}
	}

	/**
	 * Whether a name is one a member under a made symbol is listed by,
	 * `[key]`, and not a well-known symbol's, `[Symbol.iterator]`. Such
	 * a name tells a symbol apart in one file only: another file's
	 * `[key]` is another symbol.
	 * @param name The name's string ID.
	 * @returns `true` for a made symbol's name.
	 */
	#isMadeName(name: number): boolean {
		return !this.#builder.stringAt(name).startsWith("[Symbol.");
	}

	/**
	 * Whether a name the program declares is the global `Symbol` itself:
	 * the standard library's own `declare var Symbol: SymbolConstructor`,
	 * in a walk with no library beside it.
	 * @param symbol The scope symbol ID.
	 * @returns `true` when it is.
	 */
	#isSymbolConstructor(symbol: number): boolean {
		if (this.#library !== null) {
			return false;
		}

		const reader = this.#reader;
		const idents = this.#scope.listItems(
			this.#scope.symbolField(symbol, V_IDENTIFIERS),
		);

		for (let i = 0; i < idents.length; i++) {
			const node = this.#nodeAt(idents[i]);
			const annotation =
				reader.kind(node) === N_Identifier
					? reader.field(node, NODE_B)
					: 0;

			if (
				annotation !== 0 &&
				reader.text(reader.field(annotation, NODE_A)) ===
					"SymbolConstructor"
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The index-signature flag for a parameter list's key type.
	 * @param parameters The index parameter list handle.
	 * @returns `TMF_INDEX_NUMBER` or `TMF_INDEX_STRING`, and `0` for a
	 *      key that is neither `number` nor `string`.
	 */
	#indexKindOf(parameters: number): number {
		const reader = this.#reader;

		if (reader.listSize(parameters) > 0) {
			const parameter = reader.listItem(parameters, 0);

			if (reader.kind(parameter) === N_Identifier) {
				const annotation = reader.field(parameter, NODE_B);

				const key =
					annotation === 0
						? 0
						: reader.kind(reader.field(annotation, NODE_A));

				if (key === N_TSNumberKeyword) {
					return TMF_INDEX_NUMBER;
				}

				if (key === N_TSStringKeyword) {
					return TMF_INDEX_STRING;
				}
			}
		}

		return 0;
	}

	/**
	 * A member entry for a method, getter, or setter.
	 * @param name The member name's string ID.
	 * @param signature The signature's type ID.
	 * @param methodKind The `MKIND_*` value.
	 * @param extraFlags Flags to carry through.
	 * @param declaration The index of the node that declares it.
	 * @returns The entry.
	 */
	#accessorEntry(
		name: number,
		signature: number,
		methodKind: number,
		extraFlags: number,
		declaration: number,
	): MemberEntry {
		const builder = this.#builder;
		const node = this.#handle(declaration);

		if (methodKind === MKIND_GET) {
			return {
				name,
				type: builder.typeField(signature, TY_DATA1),
				flags: TMF_GETTER | extraFlags,
				node,
			};
		}

		if (methodKind === MKIND_SET) {
			const pool = builder.typeField(signature, TY_DATA0);

			return {
				name,
				type:
					builder.poolCount(pool) > 0
						? builder.poolItem(pool, 0)
						: TYPE_NONE,
				flags: TMF_SETTER | extraFlags,
				node,
			};
		}

		return { name, type: signature, flags: TMF_METHOD | extraFlags, node };
	}

	/**
	 * The string ID of a member key.
	 * @param key The key node's index.
	 * @returns The string ID.
	 */
	#memberName(key: number): number {
		const reader = this.#reader;

		if (reader.kind(key) === N_Literal) {
			const subtype = reader.field(key, NODE_A);

			return this.#builder.intern(
				subtype === LIT_STRING
					? this.#ast.literalString(key)
					: subtype === LIT_NUMBER
						? numericKeyName(reader.text(key))
						: reader.text(key),
			);
		}

		return this.#builder.intern(this.#ast.name(key));
	}

	/**
	 * Writes a collected member run contiguously.
	 * @param entries The entries, in source order.
	 * @returns The run's first member ID and its count.
	 */
	#writeMembers(entries: MemberEntry[]): [number, number] {
		const first = this.#builder.memberCount;
		let count = 0;

		this.#writtenCall = TYPE_NONE;
		this.#writtenConstruct = TYPE_NONE;
		this.#writtenExtra = [];
		this.#writtenOpen = false;

		for (let i = 0; i < entries.length; i++) {
			// A signature is no member: it is kept for `#noteSignatures()`.
			if ((entries[i].flags & ENTRY_CALL) !== 0) {
				this.#writtenCall = entries[i].type;
			} else if ((entries[i].flags & ENTRY_CONSTRUCT) !== 0) {
				this.#writtenConstruct = entries[i].type;
			} else if ((entries[i].flags & ENTRY_OPEN) !== 0) {
				this.#writtenOpen = true;
			} else if ((entries[i].flags & ENTRY_EXTRA) !== 0) {
				// Nor is this one: it is kept for `#noteExtra()`.
				this.#writtenExtra.push(
					entries[i].name,
					entries[i].type,
					this.#settledFlags(entries[i]) & ~ENTRY_EXTRA,
					entries[i].node,
				);
			} else {
				this.#builder.addMember(
					entries[i].name,
					entries[i].type,
					this.#settledFlags(entries[i]),
					entries[i].node,
				);
				count++;
			}
		}

		return [first, count];
	}

	/**
	 * Says what a type is called and constructed through, from the
	 * signatures the member run last written set apart.
	 * @param type The type the run belongs to.
	 * @returns Nothing.
	 */
	#noteSignatures(type: number): void {
		if (this.#writtenCall !== TYPE_NONE) {
			this.#builder.setCallSignature(type, this.#writtenCall);
		}

		if (this.#writtenConstruct !== TYPE_NONE) {
			this.#builder.setConstructSignature(type, this.#writtenConstruct);
		}

		this.#noteExtra(type);
	}

	/**
	 * Says what a type's member run leaves out, from what the member run
	 * last written set apart: nothing, for a run that set nothing apart.
	 * @param type The type the run belongs to.
	 * @returns Nothing.
	 */
	#noteExtra(type: number): void {
		if (this.#writtenExtra.length === 0) {
			return;
		}

		this.#builder.setExtraMembers(
			type,
			this.#builder.poolList([
				this.#writtenOpen ? 0 : 1,
				...this.#writtenExtra,
			]),
		);
	}

	//-------------------------------------------------------------------------
	// Declarations
	//-------------------------------------------------------------------------

	/**
	 * The declaration pass: reads every signature and declared type, binding
	 * symbols along the way.
	 * @param node The node index.
	 * @returns Nothing.
	 */
	#declare(node: number): void {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_FunctionDeclaration:
			case N_TSDeclareFunction: {
				const type = this.#functionType(node);
				const id = reader.field(node, NODE_A);

				if (id !== 0) {
					const symbol = this.#declaredSymbol(id);

					if (symbol !== -1) {
						this.#bindFunction(symbol, node, type);
					}

					this.#record(id, type);
				}

				this.#record(node, type);
				break;
			}

			case N_FunctionExpression:
			case N_ArrowFunctionExpression:
			case N_TSEmptyBodyFunctionExpression:
				this.#record(node, this.#functionType(node));
				break;

			case N_ClassDeclaration:
			case N_ClassExpression:
				this.#classType(node);
				break;

			case N_TSInterfaceDeclaration:
				this.#interfaceType(node);
				return;

			case N_TSTypeAliasDeclaration:
				this.#aliasType(node);
				return;

			case N_TSEnumDeclaration:
				this.#enumType(node);
				return;

			case N_TSModuleDeclaration: {
				const id = reader.field(node, NODE_A);
				const symbol =
					reader.kind(id) === N_Identifier
						? this.#declaredSymbol(id)
						: -1;
				const type = this.#builder.addType(
					TYF_OBJECT,
					TYS_NAMESPACE,
					symbol === -1 ? 0 : this.#symbolFor(symbol) + 1,
					0,
					0,
					0,
					0,
					this.#handle(node),
				);

				/*
				 * A namespace can merge with a function, class, enum, or
				 * variable of the same name, and the merged value is that
				 * declaration's: `typeof getBindingIdentifiers` stays a
				 * function after `declare namespace getBindingIdentifiers`
				 * adds to it, wherever the two sit in the file. When such
				 * a declaration shares the symbol, the namespace types
				 * neither the symbol nor its own node beyond what the
				 * merge partner already recorded. The symbol's *declared
				 * type* is never the namespace object either way: a bare
				 * namespace name is not a type, and the interface, alias,
				 * or enum it merges with is what a type reference means.
				 */
				const merged = symbol !== -1 && this.#mergesWithValue(symbol);

				if (symbol !== -1 && !merged) {
					this.#builder.setSymbolType(symbol, type);
				}

				// A namespace inside an ambient module is ambient too.
				if (
					(reader.kind(id) === N_Literal ||
						this.#ast.isGlobalModule(node)) &&
					(reader.flags(node) & NF_DECLARE) !== 0
				) {
					this.#eachNamespaceStatement(node, statement => {
						if (reader.kind(statement) === N_TSModuleDeclaration) {
							this.#ambientNamespaces.add(statement);
						}
					});
				}

				if (symbol !== -1) {
					const ambient =
						this.#declarationFile ||
						(reader.flags(node) & NF_DECLARE) !== 0 ||
						this.#ambientNamespaces.has(node);

					this.#namespaces.push({ symbol, type, node, ambient });

					if (merged && !this.#mergedNamespaces.includes(symbol)) {
						this.#mergedNamespaces.push(symbol);
					}

					// A namespace inside an ambient one is ambient too.
					if (ambient) {
						this.#eachNamespaceStatement(node, statement => {
							if (
								reader.kind(statement) === N_TSModuleDeclaration
							) {
								this.#ambientNamespaces.add(statement);
							}
						});
					}
				}

				// A name another `declare global` block declares as
				// something else merges with that, which is not read here.
				if (
					reader.kind(id) !== N_Identifier ||
					this.#ownGlobalNames()?.get(this.#ast.name(id)) !== -1
				) {
					this.#record(
						node,
						merged ? this.#builder.symbolType(symbol) : type,
					);
				}

				break;
			}

			case N_VariableDeclarator: {
				const id = reader.field(node, NODE_A);

				if (reader.kind(id) === N_Identifier) {
					const type = this.#annotated(reader.field(id, NODE_B));

					if (type !== TYPE_NONE) {
						const symbol = this.#declaredSymbol(id);

						if (symbol !== -1) {
							this.#builder.setSymbolType(symbol, type);
						}

						this.#record(id, type);
					}
				} else {
					// A destructuring pattern can still carry an annotation.
					const type = this.#annotated(reader.field(id, NODE_B));

					this.#record(id, type);
				}

				break;
			}

			case N_ImportDeclaration:
				this.#declareImports(node);
				return;

			case N_TSImportEqualsDeclaration:
				if (
					reader.kind(reader.field(node, NODE_B)) ===
					N_TSExternalModuleReference
				) {
					const symbol = this.#declaredSymbol(
						reader.field(node, NODE_A),
					);

					if (symbol !== -1) {
						this.#declareBinding(
							reader.field(node, NODE_A),
							symbol,
							EXPORT_ASSIGN,
						);

						// A module with no `export =` is bound whole.
						if (!this.#importedEntries.has(symbol)) {
							this.#namespaceImports.add(symbol);
						}
					}

					return;
				}

				break;

			case N_CatchClause: {
				const parameter = reader.field(node, NODE_A);

				if (
					parameter !== 0 &&
					reader.kind(parameter) === N_Identifier
				) {
					this.#parameterType(parameter);
				}

				break;
			}

			default:
				break;
		}

		this.#eachChild(node, child => this.#declare(child));
	}

	/**
	 * Binds a function declaration's type to its symbol. The first
	 * declaration binds as it stands; a further body-less one is another
	 * overload, and the symbol's type becomes an overloaded record over all
	 * of them. A declaration with a body that follows signatures is their
	 * implementation, which callers never see.
	 * @param symbol The scope symbol's ID.
	 * @param node The declaration node's index.
	 * @param type The declaration's own function type ID.
	 * @returns Nothing.
	 */
	#bindFunction(symbol: number, node: number, type: number): void {
		const builder = this.#builder;
		const current = builder.symbolType(symbol);

		if (current === TYPE_NONE) {
			builder.setSymbolType(symbol, type);
			return;
		}

		if (this.#reader.kind(node) !== N_TSDeclareFunction) {
			return;
		}

		const signatures = this.#overloads.get(symbol);

		if (signatures !== undefined) {
			signatures.push(type);

			if (
				builder.typeField(current, TY_DATA1) !==
				builder.typeField(type, TY_DATA1)
			) {
				builder.patchType(current, TY_DATA1, TYPE_NONE);
			}

			return;
		}

		// Whatever else already holds the name keeps it.
		if (
			(builder.typeField(current, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR)) !==
			TYS_FUNCTION
		) {
			return;
		}

		const pair = [current, type];

		this.#overloads.set(symbol, pair);
		builder.replaceSymbolType(symbol, this.#overloadType(pair, 0));
	}

	/**
	 * The record of a function with several signatures. Its return type is
	 * the one every signature shares, and nothing when they differ.
	 * @param signatures The signatures' function type IDs, in source order.
	 * @param pool The pool handle of that list, `0` to fill in later.
	 * @returns The type ID.
	 */
	#overloadType(signatures: number[], pool: number): number {
		const builder = this.#builder;
		let returns = builder.typeField(signatures[0], TY_DATA1);

		for (let i = 1; i < signatures.length; i++) {
			if (
				!this.#sameType(
					builder.typeField(signatures[i], TY_DATA1),
					returns,
					MEMBER_LOOKUP_DEPTH,
				)
			) {
				returns = TYPE_NONE;
				break;
			}
		}

		return builder.addType(
			TYF_OBJECT,
			TYS_FUNCTION | TYS_OVERLOADED,
			0,
			pool,
			returns,
			0,
			0,
			builder.typeField(signatures[0], TY_NODE),
		);
	}

	/**
	 * Folds the methods of one name in a member list into a single member
	 * whose type is their overloaded record, at the first one's position.
	 * A property of the name ends them, as the checker has it, which
	 * reports the property and reads no method after it; and the member
	 * is optional where one of those methods or any property of the name
	 * is.
	 * @param entries The entries, in source order; edited in place.
	 * @param bounds Where each declaration after the first starts in
	 *      `entries`, or `null` when one declaration wrote them all.
	 * @returns Nothing.
	 */
	#mergeOverloads(entries: MemberEntry[], bounds: number[] | null): void {
		let groups: number[] | null = null;

		// Which declaration each entry came from, kept beside it as it moves.
		if (bounds !== null) {
			groups = [];

			for (let i = 0, group = 0; i < entries.length; i++) {
				while (group < bounds.length && bounds[group] <= i) {
					group++;
				}

				groups.push(group);
			}
		}

		for (let i = 0; i < entries.length; i++) {
			const entry = entries[i];

			if ((entry.flags & TMF_METHOD) === 0) {
				continue;
			}

			let signatures: number[] | null = null;
			let declarations: number[] | null = null;
			let kept = i + 1;

			// A method is deprecated when every signature of it is.
			let flags = this.#settledFlags(entry);
			let open = true;
			let optional = 0;

			for (let j = i + 1; j < entries.length; j++) {
				const other = entries[j];
				const named =
					other.name === entry.name &&
					((other.flags ^ entry.flags) & ENTRY_EXTRA) === 0 &&
					(other.flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) === 0;

				if (named && (open || (other.flags & TMF_METHOD) === 0)) {
					optional |= other.flags & TMF_OPTIONAL;
				}

				if (named && open && (other.flags & TMF_METHOD) !== 0) {
					(signatures ??= [entry.type]).push(other.type);
					flags &= this.#settledFlags(other) | ~TMF_DEPRECATED;

					if (groups !== null) {
						(declarations ??= [groups[i]]).push(groups[j]);
					}
				} else {
					if (named) {
						open = false;
					}

					if (groups !== null) {
						groups[kept] = groups[j];
					}

					entries[kept++] = other;
				}
			}

			flags |= optional;

			if (signatures === null) {
				if ((entry.flags & TMF_OPTIONAL) === 0 && optional !== 0) {
					entries[i] = {
						name: entry.name,
						type: entry.type,
						flags: entry.flags | TMF_OPTIONAL,
						node: entry.node,
					};
				}
			} else {
				entries.length = kept;

				const type = this.#overloadType(
					signatures,
					this.#builder.poolList(signatures),
				);

				this.#rememberCandidates(type, signatures, declarations);

				// A new entry: the list an interface keeps shares this one.
				entries[i] = {
					name: entry.name,
					type,
					flags:
						this.#deprecatedNodes.size > 0
							? flags | ENTRY_SETTLED
							: flags,
					node: entry.node,
				};
			}
		}
	}

	/**
	 * Works out the order a call tries an overloaded record's signatures in,
	 * and keeps it when it is not the order the record lists them in. The
	 * checker tries a later declaration's signatures before an earlier
	 * one's, and before either, every signature with a parameter whose type
	 * is written as a literal; this is its own procedure, step for step.
	 * @param type The overloaded record's type ID.
	 * @param signatures The signatures' function type IDs, in source order.
	 * @param declarations Which declaration each signature came from, or
	 *      `null` when one declaration holds them all.
	 * @returns Nothing.
	 */
	#rememberCandidates(
		type: number,
		signatures: number[],
		declarations: number[] | null,
	): void {
		const ordered = this.#writtenOrder(signatures, declarations);

		if (ordered.some((signature, i) => signature !== signatures[i])) {
			this.#candidates.set(type, ordered);
			this.#builder.setCallOrder(type, this.#builder.poolList(ordered));
		}
	}

	/**
	 * The order a call tries signatures this file writes in.
	 * @param signatures The signatures' function type IDs, in source order.
	 * @param declarations Which declaration each signature came from, or
	 *      `null` when one declaration holds them all.
	 * @returns The signatures, in the order they are tried.
	 */
	#writtenOrder(
		signatures: number[],
		declarations: number[] | null,
	): number[] {
		const ordered: number[] = [];
		let last = -1;
		let cutoff = 0;
		let index = 0;
		let specialized = -1;

		for (let i = 0; i < signatures.length; i++) {
			const declaration = declarations === null ? 0 : declarations[i];
			let at: number;

			if (declaration === last) {
				index++;
			} else {
				last = declaration;
				index = cutoff;
			}

			if (this.#hasLiteralParameter(signatures[i])) {
				specialized++;
				cutoff++;
				at = specialized;
			} else {
				at = index;
			}

			ordered.splice(at, 0, signatures[i]);
		}

		return ordered;
	}

	/**
	 * The parameter list of a signature.
	 * @param signature The signature's function type ID.
	 * @returns The parameter list handle.
	 */
	#signatureParameters(signature: number): number {
		const reader = this.#reader;
		const node = typeNodeAtHandle(
			reader,
			this.#builder.typeField(signature, TY_NODE),
		);

		const kind = reader.kind(node);

		// A call or construct signature has no name before its parameters.
		return reader.field(
			node,
			kind === N_TSCallSignatureDeclaration ||
				kind === N_TSConstructSignatureDeclaration ||
				kind === N_TSFunctionType
				? NODE_A
				: NODE_B,
		);
	}

	/**
	 * Whether any parameter of a signature has a type written as a literal:
	 * `"a"`, `1`, `true`, `null`. A union of literals is not one.
	 * @param signature The signature's function type ID.
	 * @returns `true` when one does.
	 */
	#hasLiteralParameter(signature: number): boolean {
		const reader = this.#reader;
		const params = this.#signatureParameters(signature);
		const size = reader.listSize(params);

		for (let i = 0; i < size; i++) {
			let parameter = reader.listItem(params, i);

			if (reader.kind(parameter) === N_TSParameterProperty) {
				parameter = reader.field(parameter, NODE_A);
			}

			if (reader.kind(parameter) === N_AssignmentPattern) {
				parameter = reader.field(parameter, NODE_A);
			}

			const annotation = reader.field(parameter, NODE_B);

			if (annotation !== 0) {
				const kind = reader.kind(reader.field(annotation, NODE_A));

				if (kind === N_TSLiteralType || kind === N_TSNullKeyword) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * Picks the signature of an overloaded record a call selects, when what
	 * the call states leaves no doubt: the first signature, in the order the
	 * checker tries them, that certainly takes the call, provided none
	 * before it might — or the one signature left when the rest cannot.
	 * @param callee The overloaded record's type ID.
	 * @param call The `CallExpression` node's index.
	 * @param args The type ID of each argument, `TYPE_NONE` where unknown.
	 * @returns The signature's function type ID, `TYPE_NONE` when the choice
	 *      is not certain.
	 */
	#resolveOverload(callee: number, call: number, args: number[]): number {
		if (!this.#weighable(call, args.length)) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const ordered = this.#candidates.get(callee);
		const pool = builder.typeField(callee, TY_DATA0);
		const count =
			ordered === undefined ? builder.poolCount(pool) : ordered.length;
		let pending = TYPE_NONE;

		for (let i = 0; i < count; i++) {
			const signature =
				ordered === undefined ? builder.poolItem(pool, i) : ordered[i];
			const fit = this.#signatureFit(
				signature,
				args,
				null,
				this.#writtenCount(call),
				call,
			);

			if (fit === FIT_NO) {
				continue;
			}

			// Two that might take the call: choosing is the checker's job.
			if (pending !== TYPE_NONE) {
				return TYPE_NONE;
			}

			if (fit === FIT_YES) {
				return signature;
			}

			pending = signature;
		}

		return pending;
	}

	/**
	 * Whether a call's arguments can be weighed against signatures at all:
	 * it spreads no argument, which hides how many there are.
	 * @param call The `CallExpression` node's index.
	 * @param count How many arguments the call has.
	 * @returns `true` when they can.
	 */
	#weighable(call: number, count: number): boolean {
		const reader = this.#reader;
		const list = reader.field(call, NODE_B);

		for (let i = 0; i < count; i++) {
			if (reader.kind(reader.listItem(list, i)) === N_SpreadElement) {
				return false;
			}
		}

		return true;
	}

	/**
	 * How many type arguments a call writes.
	 * @param call The `CallExpression` or `NewExpression` node's index.
	 * @returns The count, `0` for a call that writes none.
	 */
	#writtenCount(call: number): number {
		const reader = this.#reader;
		const written = reader.field(call, NODE_C);

		return written === 0
			? 0
			: reader.listSize(reader.field(written, NODE_A));
	}

	/**
	 * The signatures of an overloaded record that the arguments typed so
	 * far do not rule out, in the order the checker tries them.
	 * @param callee The overloaded record's type ID.
	 * @param call The `CallExpression` node's index.
	 * @param args The type ID of each argument, `TYPE_NONE` where unknown
	 *      or not typed yet.
	 * @returns The signatures' function type IDs; empty when the arguments
	 *      cannot be weighed.
	 */
	#standing(callee: number, call: number, args: number[]): number[] {
		const standing: number[] = [];

		if (!this.#weighable(call, args.length)) {
			return standing;
		}

		const builder = this.#builder;
		const ordered = this.#candidates.get(callee);
		const pool = builder.typeField(callee, TY_DATA0);
		const count =
			ordered === undefined ? builder.poolCount(pool) : ordered.length;

		for (let i = 0; i < count; i++) {
			const signature =
				ordered === undefined ? builder.poolItem(pool, i) : ordered[i];

			const fit = this.#signatureFit(
				signature,
				args,
				null,
				this.#writtenCount(call),
				call,
			);

			if (fit !== FIT_NO) {
				standing.push(signature);
			}

			// One that certainly takes the call is never passed over.
			if (fit === FIT_YES) {
				break;
			}
		}

		return standing;
	}

	/**
	 * Whether a signature can take a call's arguments, by how many there are
	 * and by what each one is. A signature read from another buffer has no
	 * parameter list, and says how it takes its arguments in its markers.
	 * @param signature The signature's function type ID.
	 * @param args The type ID of each argument, `TYPE_NONE` where unknown.
	 * @param waiting Which arguments are functions still to be typed, and
	 *      are left out of the judgement; `null` to judge every one.
	 * @param written How many type arguments the call writes. A signature
	 *      has to take that many, and its arguments are then not weighed,
	 *      since its type parameters are no longer its to infer.
	 * @param call The call's node index, for what its arguments are
	 *      written as, or `0` to judge them by their types alone.
	 * @returns `FIT_NO`, `FIT_MAYBE`, or `FIT_YES`.
	 */
	#signatureFit(
		signature: number,
		args: number[],
		waiting: boolean[] | null = null,
		written = 0,
		call = 0,
	): number {
		const count = args.length;
		const reader = this.#reader;
		const builder = this.#builder;
		const pool = builder.typeField(signature, TY_DATA0);
		let size: number;
		let start = 0;
		let rest = false;
		let required = 0;

		if (builder.typeField(signature, TY_NODE) === 0) {
			size = builder.poolCount(pool);

			// A `this` parameter takes no argument.
			if (this.#parameterMarker(signature, 0) === PARAMETER_THIS) {
				start = 1;
			}

			for (let i = start; i < size; i++) {
				const marker = this.#parameterMarker(signature, i);

				if (marker === PARAMETER_REST) {
					rest = true;
				} else if (marker !== PARAMETER_OPTIONAL) {
					required = i - start + 1;
				}
			}
		} else {
			const params = this.#signatureParameters(signature);

			size = reader.listSize(params);

			// A `this` parameter takes no argument.
			if (size > 0) {
				const first = reader.listItem(params, 0);

				if (
					reader.kind(first) === N_Identifier &&
					this.#ast.name(first) === "this"
				) {
					start = 1;
				}
			}

			for (let i = start; i < size; i++) {
				let parameter = reader.listItem(params, i);

				if (reader.kind(parameter) === N_TSParameterProperty) {
					parameter = reader.field(parameter, NODE_A);
				}

				const kind = reader.kind(parameter);

				if (kind === N_RestElement) {
					rest = true;
				} else if (
					kind !== N_AssignmentPattern &&
					(reader.flags(parameter) & NF_OPTIONAL) === 0
				) {
					required = i - start + 1;
				}
			}
		}

		if (!rest && count > size - start) {
			return FIT_NO;
		}

		/*
		 * An argument can be left out only when its parameter's type admits
		 * `void`, so one that never can rules the signature out.
		 */
		for (let i = count; i < required; i++) {
			if (this.#neverVoid(builder.poolItem(pool, start + i), 4)) {
				return FIT_NO;
			}
		}

		// The receiver a `this` parameter constrains is never looked at.
		let fit = start === 0 && count >= required ? FIT_YES : FIT_MAYBE;
		const plain = size - start - (rest ? 1 : 0);
		const own = this.#ownParameters(signature);

		if (written > 0) {
			if (own.length < written) {
				return FIT_NO;
			}

			// One past those written has to have a default.
			for (let i = written; i < own.length; i++) {
				if (builder.typeField(own[i], TY_DATA1) === TYPE_NONE) {
					return FIT_NO;
				}
			}

			return FIT_MAYBE;
		}

		for (let i = 0; i < count; i++) {
			if (waiting !== null && waiting[i]) {
				continue;
			}

			// What a rest parameter collects is not compared.
			const one =
				i < plain
					? this.#argumentFit(
							args[i],
							builder.poolItem(pool, start + i),
							own,
						)
					: FIT_MAYBE;

			if (
				one === FIT_NO ||
				(one === FIT_MAYBE &&
					call !== 0 &&
					i < plain &&
					this.#isWideArgument(call, i, args[i]) &&
					this.#isLiteralsOnly(builder.poolItem(pool, start + i)))
			) {
				return FIT_NO;
			}

			if (one === FIT_MAYBE) {
				fit = FIT_MAYBE;
			}
		}

		return fit;
	}

	/**
	 * Whether a parameter takes an argument. Five things are judged, and
	 * everything else — an object against an object — is left to the
	 * checker:
	 *
	 * - a parameter typed as a literal takes the same literal and no
	 *   other of its kind, as `#literalFit()` tells them;
	 * - a parameter that is the signature's own type parameter, with no
	 *   constraint, takes anything;
	 * - an argument that is a string, number, bigint, or boolean certainly
	 *   fits a parameter of its own keyword, `any`, or `unknown`, and
	 *   certainly does not fit one made only of other primitives;
	 * - a function that cannot be a type predicate does not fit a
	 *   parameter that has to be one;
	 * - an object type written out member by member fits a parameter that
	 *   is a string index signature of the signature's own type parameter.
	 * @param arg The argument's type ID, `TYPE_NONE` when unknown.
	 * @param parameter The parameter's type ID.
	 * @param own The signature's own type parameters.
	 * @returns `FIT_NO`, `FIT_MAYBE`, or `FIT_YES`.
	 */
	#argumentFit(arg: number, parameter: number, own: number[]): number {
		const builder = this.#builder;

		if (
			parameter !== TYPE_NONE &&
			own.includes(parameter) &&
			builder.typeField(parameter, TY_DATA0) === TYPE_NONE
		) {
			return FIT_YES;
		}

		if (arg === TYPE_NONE) {
			return FIT_MAYBE;
		}

		const flags = builder.typeField(arg, TY_FLAGS);
		const literal =
			parameter === TYPE_NONE
				? FIT_MAYBE
				: this.#literalFit(arg, parameter);

		if (literal !== FIT_MAYBE) {
			return literal;
		}

		// `null` and `undefined` fit a union that names them.
		if (
			(arg === TYPE_NULL || arg === TYPE_UNDEFINED) &&
			parameter !== TYPE_NONE &&
			(builder.typeField(parameter, TY_FLAGS) & TYF_UNION) !== 0
		) {
			const pool = builder.typeField(parameter, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (builder.poolItem(pool, i) === arg) {
					return FIT_YES;
				}
			}
		}

		for (let i = 0; i < PRIMITIVE_KINDS.length; i += 2) {
			if (flags !== 0 && (flags & ~PRIMITIVE_KINDS[i]) === 0) {
				return this.#parameterFit(
					parameter,
					PRIMITIVE_KINDS[i],
					PRIMITIVE_KINDS[i + 1],
				);
			}
		}

		if (parameter === TYPE_NONE) {
			return FIT_MAYBE;
		}

		// An object is never a primitive.
		if (this.#isObjectValue(arg) && this.#onlyPrimitive(parameter)) {
			return FIT_NO;
		}

		// A library object has no member its interface does not declare.
		const named = builder.typeField(arg, TY_SYMBOL);

		if (
			named !== 0 &&
			(builder.typeField(arg, TY_SHAPE) & (TYS_REFERENCE | TYS_ARRAY)) ===
				TYS_REFERENCE &&
			builder.symbolField(named - 1, SY_ORIGIN) === TYO_LIB &&
			this.#lacksMember(
				parameter,
				builder.stringAt(builder.symbolField(named - 1, SY_NAME)),
			)
		) {
			return FIT_NO;
		}

		const position = this.#predicatePosition(parameter);

		// A predicate about that parameter is what is asked for.
		if (position !== -1 && this.#isPredicateAbout(arg, position)) {
			return FIT_YES;
		}

		if (position !== -1 && this.#neverPredicate(arg, position)) {
			return FIT_NO;
		}

		if (this.#collectionFit(arg, parameter, own)) {
			return FIT_YES;
		}

		return this.#indexedBy(parameter, own) !== -1 && this.#isListed(arg)
			? FIT_YES
			: FIT_MAYBE;
	}

	/**
	 * Whether an argument typed `string`, `number`, or `bigint` is
	 * written as something the checker cannot have narrowed to a
	 * literal: an operator's result, `s + "!"` or `i++`, or an
	 * assertion, `x as string`. A name or a member may be narrowed
	 * where the walk has the keyword, and what a call returns may be
	 * inferred from the parameter it is passed to.
	 * @param call The call's node index.
	 * @param index Which argument.
	 * @param type The argument's type ID.
	 * @returns `true` when the keyword is all the argument can be.
	 */
	#isWideArgument(call: number, index: number, type: number): boolean {
		if (
			type !== TYPE_STRING &&
			type !== TYPE_NUMBER &&
			type !== TYPE_BIGINT
		) {
			return false;
		}

		const reader = this.#reader;
		const kind = reader.kind(
			reader.listItem(reader.field(call, NODE_B), index),
		);

		return (
			kind === N_BinaryExpression ||
			kind === N_UpdateExpression ||
			kind === N_TSAsExpression
		);
	}

	/**
	 * Whether a parameter's type is made of literals alone, with
	 * `null` and `undefined` beside them or not: `"a"`, or
	 * `1 | "b" | undefined`. No string, number, or bigint that is not
	 * known to be one of them is passed for it.
	 * @param parameter The parameter's type ID, or `TYPE_NONE`.
	 * @returns `true` when it is.
	 */
	#isLiteralsOnly(parameter: number): boolean {
		if (parameter === TYPE_NONE) {
			return false;
		}

		const builder = this.#builder;
		const named = this.#aliasedType(parameter);
		const parts: number[] = [];

		if ((builder.typeField(named, TY_FLAGS) & TYF_UNION) === 0) {
			parts.push(named);
		} else {
			const pool = builder.typeField(named, TY_DATA0);

			for (let i = 0; i < builder.poolCount(pool); i++) {
				parts.push(builder.poolItem(pool, i));
			}
		}

		let literals = 0;

		for (let i = 0; i < parts.length; i++) {
			if (parts[i] === TYPE_NULL || parts[i] === TYPE_UNDEFINED) {
				continue;
			}

			const flags = builder.typeField(parts[i], TY_FLAGS);

			if (
				(flags !== TYF_STRING_LITERAL &&
					flags !== TYF_NUMBER_LITERAL &&
					flags !== TYF_BIGINT_LITERAL &&
					flags !== TYF_BOOLEAN_LITERAL) ||
				builder.typeField(parts[i], TY_SHAPE) !== 0 ||
				builder.typeField(parts[i], TY_SYMBOL) !== 0
			) {
				return false;
			}

			literals++;
		}

		return literals !== 0;
	}

	/**
	 * Whether a parameter typed as a literal takes an argument that is a
	 * literal: the same one does, and no other of its kind. An argument
	 * typed by a keyword is not judged here, since the walk may have
	 * `string` for what the checker has narrowed to `"a"`:
	 * `#isWideArgument()` tells the ones that cannot be. A string is
	 * told from another by what
	 * it says, and so is `true` from `false`. A number or a bigint is
	 * the same where it is written the same, and another where both are
	 * written in plain digits, which say one value one way.
	 *
	 * The parameter may be a union, which takes what any constituent
	 * takes, or a name for either.
	 * @param arg The argument's type ID.
	 * @param parameter The parameter's type ID.
	 * @returns `FIT_YES` or `FIT_NO`, and `FIT_MAYBE` for an argument
	 *      of no such type, a parameter with anything in it but literals
	 *      and the types no value of the argument's kind is of, or two
	 *      numbers that may be one value written two ways.
	 */
	#literalFit(arg: number, parameter: number): number {
		const builder = this.#builder;
		const flags = builder.typeField(arg, TY_FLAGS);
		let kind = -1;

		for (let i = 0; i < LITERAL_KINDS.length; i += 3) {
			if (flags === LITERAL_KINDS[i]) {
				kind = i;
			}
		}

		if (
			kind === -1 ||
			builder.typeField(arg, TY_SHAPE) !== 0 ||
			builder.typeField(arg, TY_SYMBOL) !== 0
		) {
			return FIT_MAYBE;
		}

		const named = this.#aliasedType(parameter);

		if ((builder.typeField(named, TY_FLAGS) & TYF_UNION) === 0) {
			return this.#literalTakes(arg, named, kind);
		}

		const pool = builder.typeField(named, TY_DATA0);
		const count = builder.poolCount(pool);
		let fit = FIT_NO;

		for (let i = 0; i < count; i++) {
			const part = builder.poolItem(pool, i);
			const one = this.#literalTakes(arg, part, kind);

			if (one === FIT_YES) {
				return FIT_YES;
			}

			// A type of another kind takes no value of this one.
			if (one === FIT_MAYBE) {
				const other = builder.typeField(part, TY_FLAGS);

				if (
					other === 0 ||
					(other & ~LITERAL_OTHERS) !== 0 ||
					(other & LITERAL_KINDS[kind + 2]) !== 0 ||
					builder.typeField(part, TY_SHAPE) !== 0 ||
					builder.typeField(part, TY_SYMBOL) !== 0
				) {
					fit = FIT_MAYBE;
				}
			}
		}

		return fit;
	}

	/**
	 * Whether one literal type takes an argument, as `#literalFit()`
	 * judges it.
	 * @param arg The argument's type ID, a literal's.
	 * @param parameter The type ID of the parameter or one constituent.
	 * @param kind Where in `LITERAL_KINDS` the argument's kind is.
	 * @returns `FIT_YES`, `FIT_NO`, or `FIT_MAYBE` for a parameter
	 *      that is no literal of the argument's kind.
	 */
	#literalTakes(arg: number, parameter: number, kind: number): number {
		const builder = this.#builder;
		const literal = LITERAL_KINDS[kind];

		if (
			builder.typeField(parameter, TY_FLAGS) !== literal ||
			builder.typeField(parameter, TY_SHAPE) !== 0 ||
			builder.typeField(parameter, TY_SYMBOL) !== 0
		) {
			return FIT_MAYBE;
		}

		if (arg === parameter) {
			return FIT_YES;
		}

		if (literal === TYF_STRING_LITERAL || literal === TYF_BOOLEAN_LITERAL) {
			return FIT_NO;
		}

		return this.#isPlainDigits(arg, literal) &&
			this.#isPlainDigits(parameter, literal)
			? FIT_NO
			: FIT_MAYBE;
	}

	/**
	 * Whether a number or a bigint literal type is written in decimal
	 * digits alone, with no leading zero: `10` and `10n`, and not
	 * `1e1`, `0xa`, `1_0`, or `10.0`.
	 * @param type The literal type's ID.
	 * @param flags Its flags.
	 * @returns `true` when it is.
	 */
	#isPlainDigits(type: number, flags: number): boolean {
		const builder = this.#builder;
		const text = builder.stringAt(builder.typeField(type, TY_DATA0));
		const size =
			flags === TYF_BIGINT_LITERAL ? text.length - 1 : text.length;

		if (size < 1 || (size > 1 && text.charCodeAt(0) === 48)) {
			return false;
		}

		for (let i = 0; i < size; i++) {
			const unit = text.charCodeAt(i);

			if (unit < 48 || unit > 57) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether a type is the standard library's `Iterable` of one type.
	 * @param type The type ID.
	 * @returns `true` for a reference to it with one type argument.
	 */
	#isIterableReference(type: number): boolean {
		const builder = this.#builder;
		const symbol = builder.typeField(type, TY_SYMBOL);
		const pool = builder.typeField(type, TY_DATA0);

		return (
			(builder.typeField(type, TY_SHAPE) & TYS_REFERENCE) !== 0 &&
			symbol !== 0 &&
			pool !== 0 &&
			builder.poolCount(pool) === 1 &&
			builder.symbolField(symbol - 1, SY_ORIGIN) === TYO_LIB &&
			builder.symbolField(symbol - 1, SY_NAME) ===
				builder.stringId("Iterable")
		);
	}

	/**
	 * Whether an argument certainly fits a parameter that collects the
	 * signature's own type parameters: `readonly T[]` and `Iterable<T>`,
	 * which take any array and anything known to be iterable, and the
	 * same of a tuple of them, `readonly (readonly [K, V])[]`, which take
	 * what holds tuples of that length — an array literal of array
	 * literals among them, which the checker reads as tuples there. This
	 * is how `new Map(pairs)` and `new Set(values)` are told from the
	 * signatures beside them.
	 * @param arg The argument's type ID.
	 * @param parameter The parameter's type ID.
	 * @param own The signature's own type parameters.
	 * @returns `true` when it certainly fits.
	 */
	#collectionFit(arg: number, parameter: number, own: number[]): boolean {
		const builder = this.#builder;
		const expected = this.#givenPart(parameter);

		if (expected === TYPE_NONE) {
			return false;
		}

		const expectedShape = builder.typeField(expected, TY_SHAPE);
		const listed =
			(expectedShape & (TYS_REFERENCE | TYS_ARRAY)) ===
			(TYS_REFERENCE | TYS_ARRAY);

		if (!listed && !this.#isIterableReference(expected)) {
			return false;
		}

		const element = this.#aliasedType(
			builder.poolItem(builder.typeField(expected, TY_DATA0), 0),
		);
		const actual = this.#aliasedType(arg);
		const actualShape = builder.typeField(actual, TY_SHAPE);
		const isArray = (actualShape & (TYS_ARRAY | TYS_TUPLE)) !== 0;

		// An array that cannot be written is not one that can.
		if (
			listed &&
			(!isArray ||
				((actualShape & TYS_READONLY) !== 0 &&
					(expectedShape & TYS_READONLY) === 0))
		) {
			return false;
		}

		let yielded = TYPE_NONE;

		if ((actualShape & (TYS_ARRAY | TYS_TUPLE)) === TYS_ARRAY) {
			yielded = builder.poolItem(builder.typeField(actual, TY_DATA0), 0);
		} else if (!isArray) {
			yielded = this.#yielded.get(arg) ?? TYPE_NONE;
		}

		if (own.includes(element)) {
			return (
				(isArray || yielded !== TYPE_NONE) &&
				this.#ownTakes(element, yielded)
			);
		}

		// What it holds is the very keyword asked for: `Iterable<number>`.
		if (
			yielded !== TYPE_NONE &&
			yielded === element &&
			(builder.typeField(element, TY_FLAGS) & ~TYF_PRIMITIVE) === 0 &&
			builder.typeField(element, TY_SHAPE) === 0
		) {
			return true;
		}

		if (
			element === TYPE_NONE ||
			(builder.typeField(element, TY_SHAPE) & TYS_TUPLE) === 0 ||
			!this.#tuplePlain(element)
		) {
			return false;
		}

		const items = builder.typeField(element, TY_DATA0);
		const count = builder.poolCount(items);

		for (let i = 0; i < count; i++) {
			if (!own.includes(builder.poolItem(items, i))) {
				return false;
			}
		}

		const rows = this.#rowLiterals.get(arg);

		if (rows !== undefined) {
			if (rows[0].length !== count) {
				return false;
			}

			for (let r = 0; r < rows.length; r++) {
				for (let i = 0; i < count; i++) {
					if (
						!this.#ownTakes(builder.poolItem(items, i), rows[r][i])
					) {
						return false;
					}
				}
			}

			return true;
		}

		const row =
			yielded === TYPE_NONE ? TYPE_NONE : this.#aliasedType(yielded);

		if (
			row === TYPE_NONE ||
			(builder.typeField(row, TY_SHAPE) & TYS_TUPLE) === 0 ||
			!this.#tuplePlain(row) ||
			builder.poolCount(builder.typeField(row, TY_DATA0)) !== count ||
			((builder.typeField(row, TY_SHAPE) & TYS_READONLY) !== 0 &&
				(builder.typeField(element, TY_SHAPE) & TYS_READONLY) === 0)
		) {
			return false;
		}

		for (let i = 0; i < count; i++) {
			if (
				!this.#ownTakes(
					builder.poolItem(items, i),
					builder.poolItem(builder.typeField(row, TY_DATA0), i),
				)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether one of a signature's own type parameters certainly takes a
	 * type: always, with no constraint; and an object, where the
	 * constraint is `object` or the library's `WeakKey`.
	 * @param parameter The type parameter's type ID.
	 * @param value The type ID it would be, `TYPE_NONE` when unknown.
	 * @returns `true` when it certainly does.
	 */
	#ownTakes(parameter: number, value: number): boolean {
		const builder = this.#builder;
		const constraint = builder.typeField(parameter, TY_DATA0);

		if (constraint === TYPE_NONE) {
			return true;
		}

		if (value === TYPE_NONE || !this.#isObjectValue(value)) {
			return false;
		}

		const symbol = builder.typeField(constraint, TY_SYMBOL);

		return (
			(builder.typeField(constraint, TY_FLAGS) & TYF_NON_PRIMITIVE) !==
				0 ||
			(symbol !== 0 &&
				(builder.typeField(constraint, TY_SHAPE) & TYS_REFERENCE) !==
					0 &&
				builder.symbolField(symbol - 1, SY_ORIGIN) === TYO_LIB &&
				builder.symbolField(symbol - 1, SY_NAME) ===
					builder.stringId("WeakKey"))
		);
	}

	/**
	 * The tuple a parameter collects rows of: the element of an array, or
	 * what an `Iterable` yields, when that is a tuple of a given length.
	 * @param parameter The parameter's type ID.
	 * @param length How many positions a row has.
	 * @returns The tuple's type ID, `TYPE_NONE` when the parameter
	 *      collects nothing of that shape.
	 */
	#rowTuple(parameter: number, length: number): number {
		const builder = this.#builder;
		const expected =
			parameter === TYPE_NONE ? TYPE_NONE : this.#givenPart(parameter);

		if (
			expected === TYPE_NONE ||
			((builder.typeField(expected, TY_SHAPE) &
				(TYS_REFERENCE | TYS_ARRAY)) !==
				(TYS_REFERENCE | TYS_ARRAY) &&
				!this.#isIterableReference(expected))
		) {
			return TYPE_NONE;
		}

		const element = this.#aliasedType(
			builder.poolItem(builder.typeField(expected, TY_DATA0), 0),
		);

		return element !== TYPE_NONE &&
			(builder.typeField(element, TY_SHAPE) & TYS_TUPLE) !== 0 &&
			this.#tuplePlain(element) &&
			builder.poolCount(builder.typeField(element, TY_DATA0)) === length
			? element
			: TYPE_NONE;
	}

	/**
	 * The one part of a type that is neither `null` nor `undefined`: what
	 * a parameter that may be left out takes when it is given.
	 * @param type The type ID.
	 * @returns The type the name stands for, or its one such part;
	 *      `TYPE_NONE` when a union has two or more.
	 */
	#givenPart(type: number): number {
		const builder = this.#builder;
		const named = this.#aliasedType(type);

		if ((builder.typeField(named, TY_FLAGS) & TYF_UNION) === 0) {
			return named;
		}

		const pool = builder.typeField(named, TY_DATA0);
		const count = builder.poolCount(pool);
		let found = TYPE_NONE;

		for (let i = 0; i < count; i++) {
			const part = builder.poolItem(pool, i);

			if ((builder.typeField(part, TY_FLAGS) & ~TYF_NULLISH) !== 0) {
				if (found !== TYPE_NONE) {
					return TYPE_NONE;
				}

				found = this.#aliasedType(part);
			}
		}

		return found;
	}

	/**
	 * Which parameter a parameter's type has to be a type predicate
	 * about: `(value: T) => value is S` has to be given a function that
	 * says what its first parameter is.
	 * @param parameter The parameter's type ID.
	 * @returns The one-based position of the parameter the predicate
	 *      tests, `0` for `this`; `-1` when the type is no function that
	 *      returns a predicate.
	 */
	#predicatePosition(parameter: number): number {
		const builder = this.#builder;
		const expected = this.#givenPart(parameter);

		if (
			expected === TYPE_NONE ||
			(builder.typeField(expected, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
				TYS_FUNCTION
		) {
			return -1;
		}

		const returns = builder.typeField(expected, TY_DATA1);

		return returns !== TYPE_NONE &&
			(builder.typeField(returns, TY_SHAPE) & TYS_PREDICATE) !== 0
			? builder.typeField(returns, TY_DATA0)
			: -1;
	}

	/**
	 * Whether a function is a type predicate about one of its parameters:
	 * one declared to be, or one whose returned test this walk found to be
	 * one.
	 * @param arg The argument's type ID.
	 * @param position The one-based position of the parameter.
	 * @returns `true` when it is.
	 */
	#isPredicateAbout(arg: number, position: number): boolean {
		const builder = this.#builder;
		const actual = this.#aliasedType(arg);

		if (
			position === 0 ||
			(builder.typeField(actual, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
				TYS_FUNCTION
		) {
			return false;
		}

		const returns = builder.typeField(actual, TY_DATA1);

		return (
			returns !== TYPE_NONE &&
			(builder.typeField(returns, TY_SHAPE) & TYS_PREDICATE) !== 0 &&
			(builder.typeField(returns, TY_FLAGS) & TYF_VOID) === 0 &&
			builder.typeField(returns, TY_DATA0) === position
		);
	}

	/**
	 * Whether a value the standard library declares is called through one
	 * signature whose return type is no type predicate: `Boolean`, which
	 * `filter(Boolean)` passes where a predicate could go.
	 * @param type The value's type ID.
	 * @returns `true` when it is.
	 */
	#isPlainCallable(type: number): boolean {
		const builder = this.#builder;
		const symbol = builder.typeField(type, TY_SYMBOL);

		if (
			(builder.typeField(type, TY_SHAPE) & TYS_REFERENCE) === 0 ||
			symbol === 0 ||
			builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB
		) {
			return false;
		}

		const signature = this.#signatureOf(type, TP_CALL, MEMBER_LOOKUP_DEPTH);

		if (
			signature === TYPE_NONE ||
			(builder.typeField(signature, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
				TYS_FUNCTION
		) {
			return false;
		}

		const returns = builder.typeField(signature, TY_DATA1);

		return (
			returns !== TYPE_NONE &&
			(builder.typeField(returns, TY_SHAPE) & TYS_PREDICATE) === 0
		);
	}

	/**
	 * Whether a function certainly is no type predicate about one of its
	 * parameters. A function is one when it is declared to be, and since
	 * the checker infers predicates, when its body is one expression that
	 * tells the parameter's type apart. So a function is certainly none
	 * when it states a return type that is no predicate, or is `async` or
	 * a generator, or has no such parameter, or never reads it — and, for
	 * an arrow function with an expression for a body, when the
	 * parameter's type is not one a test could tell apart and every read
	 * of it is the object of a member access: `x => x.id === id`.
	 * @param arg The argument's type ID.
	 * @param position The one-based position of the parameter, `0` for
	 *      `this`.
	 * @returns `true` only when the function is certainly no predicate.
	 */
	#neverPredicate(arg: number, position: number): boolean {
		const reader = this.#reader;
		const builder = this.#builder;
		const actual = this.#aliasedType(arg);
		const handle = builder.typeField(actual, TY_NODE);

		if (position === 0) {
			return false;
		}

		// A library value called through a signature that is none.
		if (this.#plainCallable.get(arg) === true) {
			return true;
		}

		if (
			handle === 0 ||
			(builder.typeField(actual, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
				TYS_FUNCTION
		) {
			return false;
		}

		const returns = builder.typeField(actual, TY_DATA1);

		// A predicate about another parameter is none about this one.
		if (
			returns !== TYPE_NONE &&
			(builder.typeField(returns, TY_SHAPE) & TYS_PREDICATE) !== 0
		) {
			return builder.typeField(returns, TY_DATA0) !== position;
		}

		const node = typeNodeAtHandle(reader, handle);

		switch (reader.kind(node)) {
			// A signature with no body is what it is written as.
			case N_TSFunctionType:
			case N_TSDeclareFunction:
			case N_TSEmptyBodyFunctionExpression:
			case N_TSMethodSignature:
			case N_TSCallSignatureDeclaration:
			case N_TSConstructSignatureDeclaration:
				return true;

			case N_FunctionDeclaration:
			case N_FunctionExpression:
			case N_ArrowFunctionExpression:
				break;

			default:
				return false;
		}

		if (
			reader.field(node, NODE_E) !== 0 ||
			(reader.flags(node) & (NF_ASYNC | NF_GENERATOR)) !== 0
		) {
			return true;
		}

		const params = reader.field(node, NODE_B);

		if (position > reader.listSize(params)) {
			return true;
		}

		const parameter = reader.listItem(params, position - 1);

		// A pattern or a rest is never what a predicate is about.
		if (reader.kind(parameter) !== N_Identifier) {
			return reader.kind(parameter) !== N_AssignmentPattern;
		}

		const symbol = this.#declaredSymbol(parameter);

		if (symbol === -1) {
			return false;
		}

		const scope = this.#scope;

		if (
			scope.listItems(scope.symbolField(symbol, V_REFERENCES)).length ===
			0
		) {
			return true;
		}

		const body = reader.field(node, NODE_C);
		const type = builder.symbolType(symbol);

		if (
			type === TYPE_NONE ||
			reader.kind(node) !== N_ArrowFunctionExpression ||
			reader.kind(body) === N_BlockStatement
		) {
			return false;
		}

		// A type with nothing in it for a test to tell apart.
		const flags = builder.typeField(this.#aliasedType(type), TY_FLAGS);

		return (
			(flags === TYF_OBJECT ||
				flags === TYF_STRING ||
				flags === TYF_NUMBER ||
				flags === TYF_BIGINT) &&
			!this.#readsBare(body, symbol)
		);
	}

	/**
	 * Whether an expression reads a name any other way than as the object
	 * of a member access: `x.a` and `x[0]` are that, and `x`, `f(x)`,
	 * `x instanceof C`, and `x.m()` — which may be a method that says
	 * what `x` is — are not. A function or a class inside the expression
	 * is taken to read it bare.
	 * @param node The expression's node index.
	 * @param symbol The scope symbol the name resolves to.
	 * @returns `true` when the name is read bare.
	 */
	#readsBare(node: number, symbol: number): boolean {
		const reader = this.#reader;
		const kind = reader.kind(node);

		switch (kind) {
			case N_Identifier:
				return this.#resolvedSymbol(node, RF_VALUE) === symbol;

			case N_FunctionExpression:
			case N_ArrowFunctionExpression:
			case N_ClassExpression:
				return true;

			case N_MemberExpression: {
				const object = reader.field(node, NODE_A);

				if (
					reader.kind(object) !== N_Identifier ||
					this.#resolvedSymbol(object, RF_VALUE) !== symbol
				) {
					if (this.#readsBare(object, symbol)) {
						return true;
					}
				}

				return (
					(reader.flags(node) & NF_COMPUTED) !== 0 &&
					this.#readsBare(reader.field(node, NODE_B), symbol)
				);
			}

			case N_CallExpression:
			case N_NewExpression: {
				const callee = reader.field(node, NODE_A);

				if (reader.kind(callee) === N_MemberExpression) {
					const object = reader.field(callee, NODE_A);

					if (
						reader.kind(object) === N_Identifier &&
						this.#resolvedSymbol(object, RF_VALUE) === symbol
					) {
						return true;
					}
				}

				break;
			}

			default:
				break;
		}

		let found = false;

		this.#eachChild(node, child => {
			found ||= this.#readsBare(child, symbol);
		});

		return found;
	}

	/**
	 * Which of a signature's own type parameters a parameter's type is a
	 * string index signature of: `{ [key: string]: T }`, alone or as one
	 * part of a union.
	 * @param parameter The parameter's type ID.
	 * @param own The signature's own type parameters.
	 * @returns The type parameter's position in `own`, `-1` for none.
	 */
	#indexedBy(parameter: number, own: number[]): number {
		const builder = this.#builder;
		const named = this.#aliasedType(parameter);

		if ((builder.typeField(named, TY_FLAGS) & TYF_UNION) !== 0) {
			const pool = builder.typeField(named, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				const at = this.#indexedBy(builder.poolItem(pool, i), own);

				if (at !== -1) {
					return at;
				}
			}

			return -1;
		}

		if (
			builder.typeField(named, TY_FLAGS) !== TYF_OBJECT ||
			builder.typeField(named, TY_SHAPE) !== TYS_ANONYMOUS ||
			builder.typeField(named, TY_MEMBER_COUNT) !== 1
		) {
			return -1;
		}

		const member = builder.typeField(named, TY_MEMBER_FIRST);

		return (builder.memberField(member, TM_FLAGS) & TMF_INDEX_STRING) !== 0
			? own.indexOf(builder.memberField(member, TM_TYPE))
			: -1;
	}

	/**
	 * Whether a type is an object type written out member by member, with
	 * every member's type known and no index signature: the kind the
	 * checker reads as having a string index signature of its members.
	 * @param type The type ID.
	 * @returns `true` for such a type with at least one member.
	 */
	#isListed(type: number): boolean {
		const builder = this.#builder;

		if (
			builder.typeField(type, TY_FLAGS) !== TYF_OBJECT ||
			builder.typeField(type, TY_SHAPE) !== TYS_ANONYMOUS
		) {
			return false;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				builder.memberField(first + i, TM_TYPE) === TYPE_NONE ||
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING |
						TMF_INDEX_NUMBER |
						TMF_GETTER |
						TMF_SETTER)) !==
					0
			) {
				return false;
			}
		}

		return count > 0;
	}

	/**
	 * Whether a parameter type takes a primitive of one kind.
	 * @param parameter The parameter's type ID.
	 * @param kind The flags a type of the argument's kind may carry.
	 * @param keyword The flags of that kind's keyword type.
	 * @returns `FIT_NO`, `FIT_MAYBE`, or `FIT_YES`.
	 */
	#parameterFit(parameter: number, kind: number, keyword: number): number {
		if (parameter === TYPE_NONE) {
			return FIT_MAYBE;
		}

		const builder = this.#builder;
		const flags = builder.typeField(parameter, TY_FLAGS);

		// A union takes what any constituent takes; they are never unions.
		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(parameter, TY_DATA0);
			const count = builder.poolCount(pool);
			let fit = FIT_NO;

			for (let i = 0; i < count; i++) {
				const one = this.#parameterFit(
					builder.poolItem(pool, i),
					kind,
					keyword,
				);

				if (one === FIT_YES) {
					return FIT_YES;
				}

				if (one === FIT_MAYBE) {
					fit = FIT_MAYBE;
				}
			}

			return fit;
		}

		if ((flags & (TYF_ANY | TYF_UNKNOWN)) !== 0 || flags === keyword) {
			return FIT_YES;
		}

		if (
			flags !== 0 &&
			(flags & ~TYF_PRIMITIVE) === 0 &&
			(flags & kind) === 0
		) {
			return FIT_NO;
		}

		let boxed = "Boolean";

		if (keyword === TYF_STRING) {
			boxed = "String";
		} else if (keyword === TYF_NUMBER) {
			boxed = "Number";
		} else if (keyword === TYF_BIGINT) {
			boxed = "BigInt";
		}

		// An object type with a member no value of the kind has takes none.
		return this.#lacksMember(parameter, boxed) ? FIT_NO : FIT_MAYBE;
	}

	/**
	 * Whether a type is one only an object has: an array, a tuple, a
	 * function, an object type written out, a class, or an interface of
	 * this file.
	 * @param type The type ID.
	 * @returns `true` when no primitive is of the type.
	 */
	#isObjectValue(type: number): boolean {
		const builder = this.#builder;
		const actual = this.#aliasedType(type);

		return (
			builder.typeField(actual, TY_FLAGS) === TYF_OBJECT &&
			(builder.typeField(actual, TY_SHAPE) &
				(TYS_ARRAY |
					TYS_TUPLE |
					TYS_FUNCTION |
					TYS_ANONYMOUS |
					TYS_CLASS |
					TYS_INTERFACE)) !==
				0
		);
	}

	/**
	 * Whether a type is made of nothing but primitives: a keyword, a
	 * literal, or a union of them.
	 * @param type The type ID.
	 * @returns `true` when no object is of the type.
	 */
	#onlyPrimitive(type: number): boolean {
		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);

		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (!this.#onlyPrimitive(builder.poolItem(pool, i))) {
					return false;
				}
			}

			return count > 0;
		}

		return flags !== 0 && (flags & ~TYF_PRIMITIVE) === 0;
	}

	/**
	 * Whether an object type has a member that a library interface has
	 * none of: `{ id: number }` takes no number, since the library's
	 * `Number` has no `id`, and no `Map` either. The type is one written
	 * out member by member, or a class or an interface this file
	 * declares, and only the members it lists itself are looked at. The
	 * interface is one that extends nothing.
	 * @param parameter The parameter's type ID.
	 * @param interfaceName The library interface's name.
	 * @returns `true` when it certainly takes no value of that
	 *      interface; `false` when it may, or the library is not read.
	 */
	#lacksMember(parameter: number, interfaceName: string): boolean {
		const library = this.#library;

		if (library === null) {
			return false;
		}

		const builder = this.#builder;
		let record = parameter;

		if ((builder.typeField(record, TY_SHAPE) & TYS_REFERENCE) !== 0) {
			const symbol = builder.typeField(record, TY_SYMBOL);
			const target =
				symbol === 0 ||
				builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL
					? 0
					: builder.symbolField(symbol - 1, SY_TARGET);

			record =
				target === 0 ? TYPE_NONE : builder.declaredType(target - 1);
		}

		if (
			record === TYPE_NONE ||
			builder.typeField(record, TY_FLAGS) !== TYF_OBJECT ||
			(builder.typeField(record, TY_SHAPE) &
				(TYS_ANONYMOUS | TYS_CLASS | TYS_INTERFACE)) ===
				0 ||
			(builder.typeField(record, TY_SHAPE) & TYS_REFERENCE) !== 0
		) {
			return false;
		}

		const declared = this.#foreignDeclared(library, interfaceName);

		if (
			declared === TYPE_NONE ||
			library.types.reader.listItems(
				library.types.reader.typeField(declared, TY_DATA0),
			).length !== 0
		) {
			return false;
		}

		const first = builder.typeField(record, TY_MEMBER_FIRST);
		const count = builder.typeField(record, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_OPTIONAL | TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
				0
			) {
				continue;
			}

			const name = builder.stringAt(
				builder.memberField(first + i, TM_NAME),
			);

			if (
				!OBJECT_MEMBER_NAMES.includes(name) &&
				library.types.memberOf(declared, name) === -1
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether a parameter type certainly does not admit `void`.
	 * @param type The parameter's type ID.
	 * @param depth How many references remain to follow.
	 * @returns `true` when no value of the type can be `void`.
	 */
	#neverVoid(type: number, depth: number): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);

		if (flags !== TYF_OBJECT) {
			return flags !== 0 && (flags & ~TYF_NEVER_VOID) === 0;
		}

		const shape = builder.typeField(type, TY_SHAPE);

		if ((shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0) {
			return false;
		}

		if ((shape & TYS_REFERENCE) === 0) {
			return true;
		}

		// A reference is as its target is: an alias can name `void`.
		const symbol = builder.typeField(type, TY_SYMBOL);
		const target =
			symbol === 0 ? 0 : builder.symbolField(symbol - 1, SY_TARGET);

		return (
			target !== 0 &&
			this.#neverVoid(builder.declaredType(target - 1), depth - 1)
		);
	}

	/**
	 * Whether a member list already holds a method of a name.
	 * @param entries The entries so far.
	 * @param name The member name's string ID.
	 * @param extra `ENTRY_EXTRA` for a method under a well-known symbol,
	 *      `0` for one under a name.
	 * @returns `true` when one does.
	 */
	#hasMethod(entries: MemberEntry[], name: number, extra: number): boolean {
		for (let i = 0; i < entries.length; i++) {
			if (
				entries[i].name === name &&
				(entries[i].flags & TMF_METHOD) !== 0 &&
				(entries[i].flags & ENTRY_EXTRA) === extra
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * A function-like node's type, memoized so both passes agree.
	 * @param node The function node's index.
	 * @returns The type ID.
	 */
	#functionType(node: number): number {
		let type = this.#nodeTypeMemo.get(node);

		if (type !== undefined) {
			return type;
		}

		const reader = this.#reader;
		const flags = reader.flags(node);

		type = this.#signatureType(
			reader.field(node, NODE_B),
			reader.field(node, NODE_E),
			reader.field(node, NODE_D),
			(flags & NF_ASYNC) !== 0,
			(flags & NF_GENERATOR) !== 0,
			node,
		);
		this.#nodeTypeMemo.set(node, type);

		return type;
	}

	/**
	 * Declares a class: its instance type with the instance members, and
	 * its constructor type with the static ones. A constructor's parameter
	 * properties are instance members too.
	 * @param node The class node's index.
	 * @returns The constructor type's ID.
	 */
	#classType(node: number): number {
		const memo = this.#nodeTypeMemo.get(node);

		if (memo !== undefined) {
			return memo;
		}

		const reader = this.#reader;
		const builder = this.#builder;
		const id = reader.field(node, NODE_A);
		const scopeSymbol = id === 0 ? -1 : this.#declaredSymbol(id);
		const symbol =
			scopeSymbol === -1
				? builder.internSymbol(
						builder.intern(id === 0 ? "" : this.#ast.name(id)),
						TYO_LOCAL,
						0,
						this.#handle(node),
						0,
					)
				: this.#symbolFor(scopeSymbol);

		this.#declareTypeParameters(reader.field(node, NODE_D));

		/*
		 * The `extends` base, when it names a class this file declares —
		 * its instance type, or a reference to it when the clause writes
		 * type arguments — or one the standard library does: a reference
		 * with the type arguments written for it.
		 */
		const superClass = reader.field(node, NODE_B);
		let heritage = 0;

		if (superClass !== 0 && reader.kind(superClass) === N_Identifier) {
			let baseSymbol = this.#resolvedSymbol(superClass, RF_VALUE);

			// A class the file's own `declare global` declares.
			if (baseSymbol === -1 && this.#isUnresolved(superClass)) {
				baseSymbol = this.#ownGlobal(this.#ast.name(superClass));
			}

			if (baseSymbol !== -1) {
				const base = builder.declaredType(baseSymbol);

				if (base !== TYPE_NONE) {
					const argsNode = reader.field(node, NODE_E);

					// An imported class is named, and read where it is declared.
					heritage = builder.poolList([
						argsNode === 0 &&
						builder.symbolField(
							this.#symbolFor(baseSymbol),
							SY_ORIGIN,
						) === TYO_LOCAL
							? base
							: this.#heritageReference(superClass, argsNode),
					]);
				}
			} else if (
				this.#namesLibType(this.#ast.name(superClass)) ||
				this.#globalRecordSymbol(this.#ast.name(superClass)) !== -1
			) {
				heritage = builder.poolList([
					this.#heritageReference(
						superClass,
						reader.field(node, NODE_E),
					),
				]);
			}
		} else if (
			superClass !== 0 &&
			reader.kind(superClass) === N_MemberExpression
		) {
			const base = this.#qualifiedBase(
				superClass,
				reader.field(node, NODE_E),
				RF_VALUE,
			);

			if (base !== TYPE_NONE) {
				heritage = builder.poolList([base]);
			}
		}

		const instance = builder.addType(
			TYF_OBJECT,
			TYS_CLASS,
			symbol + 1,
			heritage,
			0,
			0,
			0,
			this.#handle(node),
		);
		const outerThis = this.#thisRecord;
		const outerOpen = this.#thisOpen;

		this.#thisRecord = TYPE_NONE;
		this.#thisOpen = true;

		const [first, count, inexact, staticFirst, staticCount, staticExtra] =
			this.#classMembers(
				reader.field(node, NODE_C),
				instance,
				superClass !== 0 && heritage === 0,
			);

		this.#closeThis(instance, outerThis, outerOpen);

		builder.patchType(instance, TY_MEMBER_FIRST, first);
		builder.patchType(instance, TY_MEMBER_COUNT, count);

		/*
		 * A class that extends something its record does not list has
		 * members the record lacks too. A copy of the record in another
		 * file's buffer has no declaration to say so, and reads the bit.
		 */
		if (inexact || (superClass !== 0 && heritage === 0)) {
			builder.patchType(instance, TY_SHAPE, TYS_CLASS | TYS_INEXACT);
		}

		const constructor = builder.addType(
			TYF_OBJECT,
			TYS_FUNCTION | TYS_CONSTRUCTOR,
			symbol + 1,
			0,
			instance,
			staticCount === 0 ? 0 : staticFirst,
			staticCount,
			this.#handle(node),
		);

		this.#constructors.set(instance, constructor);

		// What the class itself has under a symbol, `static [key] = 1`.
		if (staticExtra !== 0) {
			builder.setExtraMembers(constructor, staticExtra);
		}

		if (scopeSymbol !== -1) {
			builder.setSymbolType(scopeSymbol, constructor);
			builder.setDeclaredType(scopeSymbol, instance);
			this.#accompany(scopeSymbol, instance, node);
		}

		this.#nodeTypeMemo.set(node, constructor);
		this.#record(node, constructor);

		return constructor;
	}

	/**
	 * The two member runs of a class body: the instance members, and the
	 * static ones, which belong to the constructor.
	 * @param body The `ClassBody` node's index.
	 * @param instance The instance type's ID, which the class's own
	 *      iterator methods are noted against.
	 * @param open Whether an instance has members no part of the body
	 *      says, as one that extends something its record does not list.
	 * @returns The instance run's first member ID, its count, and
	 *      inexactness, then the static run's first member ID and count,
	 *      and the pooled list of what the static run leaves out, `0`
	 *      for nothing.
	 */
	#classMembers(
		body: number,
		instance: number,
		open: boolean,
	): [number, number, boolean, number, number, number] {
		const reader = this.#reader;
		const list = reader.field(body, NODE_A);
		const size = reader.listSize(list);
		const instanceEntries: MemberEntry[] = [];
		const staticEntries: MemberEntry[] = [];
		const iterators = [TYPE_NONE, TYPE_NONE];
		let inexact = false;

		if (open) {
			instanceEntries.push(this.#openEntry());
		}

		for (let i = 0; i < size; i++) {
			const member = reader.listItem(list, i);
			const kind = reader.kind(member);
			const flags = reader.flags(member);
			const isStatic = (flags & NF_STATIC) !== 0;
			const entries = isStatic ? staticEntries : instanceEntries;

			const isMethod =
				kind === N_MethodDefinition ||
				kind === N_TSAbstractMethodDefinition;

			/*
			 * What the member is written with: its access, and `static`.
			 * A method written `m?()` may be absent, as a property
			 * written so may; a property says so where it is listed.
			 */
			const modifiers =
				this.#accessFlags(flags) |
				(isStatic ? TMF_STATIC : 0) |
				(isMethod && (flags & NF_OPTIONAL) !== 0 ? TMF_OPTIONAL : 0);

			if (isMethod) {
				const methodKind = (flags & MKIND_MASK) >>> MKIND_SHIFT;
				const value = reader.field(member, NODE_B);

				if (methodKind === MKIND_CONSTRUCTOR) {
					// The signature still binds its annotated parameters.
					const signature = this.#functionType(value);

					this.#constructSignatures.set(
						instance,
						this.#constructSignatures.has(instance)
							? TYPE_NONE
							: signature,
					);

					if (!this.#parameterProperties(value, instanceEntries)) {
						inexact = true;
						instanceEntries.push(this.#openEntry());
					}

					continue;
				}

				if ((flags & NF_COMPUTED) !== 0) {
					const signature = this.#functionType(value);
					const iterator = isStatic
						? ITERATOR_NONE
						: this.#iteratorKey(reader.field(member, NODE_A));

					if (
						iterator !== ITERATOR_NONE &&
						iterators[iterator - 1] === TYPE_NONE
					) {
						iterators[iterator - 1] = this.#iteratorElement(
							iterator,
							this.#builder.typeField(signature, TY_DATA1),
						);
					}

					const name = this.#symbolName(reader.field(member, NODE_A));

					// A static member is no part of what an instance has.
					if (!isStatic) {
						inexact = true;
					}

					if (name === 0) {
						entries.push(this.#openEntry());
						continue;
					}

					const entry = this.#accessorEntry(
						name,
						signature,
						methodKind,
						modifiers | TMF_SYMBOL | ENTRY_EXTRA,
						member,
					);

					// The implementation behind overloads, as below.
					if (
						(entry.flags & TMF_METHOD) === 0 ||
						reader.kind(value) ===
							N_TSEmptyBodyFunctionExpression ||
						!this.#hasMethod(entries, name, ENTRY_EXTRA)
					) {
						entries.push(entry);
					}

					continue;
				}

				const entry = this.#accessorEntry(
					this.#memberName(reader.field(member, NODE_A)),
					this.#functionType(value),
					methodKind,
					modifiers,
					member,
				);

				/*
				 * A method with a body that follows others of its name is
				 * the implementation behind their overload signatures, and
				 * no caller sees its signature.
				 */
				if (
					(entry.flags & TMF_METHOD) !== 0 &&
					reader.kind(value) !== N_TSEmptyBodyFunctionExpression &&
					this.#hasMethod(entries, entry.name, 0)
				) {
					continue;
				}

				entries.push(entry);
				continue;
			}

			if (
				kind === N_PropertyDefinition ||
				kind === N_TSAbstractPropertyDefinition ||
				kind === N_AccessorProperty ||
				kind === N_TSAbstractAccessorProperty
			) {
				// A field written `accessor` is a pair of accessors.
				const accessor =
					kind === N_AccessorProperty ||
					kind === N_TSAbstractAccessorProperty
						? TMF_ACCESSOR
						: 0;

				if ((flags & NF_COMPUTED) !== 0) {
					const name = this.#symbolName(reader.field(member, NODE_A));

					if (!isStatic) {
						inexact = true;
					}

					entries.push(
						name === 0
							? this.#openEntry()
							: {
									name,
									type: this.#annotated(
										reader.field(member, NODE_D),
									),
									flags:
										((flags & NF_OPTIONAL) !== 0
											? TMF_OPTIONAL
											: 0) |
										((flags & NF_READONLY) !== 0
											? TMF_READONLY
											: 0) |
										modifiers |
										accessor |
										TMF_SYMBOL |
										ENTRY_EXTRA,
									node: this.#handle(member),
								},
					);
					continue;
				}

				entries.push({
					name: this.#memberName(reader.field(member, NODE_A)),
					type: this.#annotated(reader.field(member, NODE_D)),
					flags:
						((flags & NF_OPTIONAL) !== 0 ? TMF_OPTIONAL : 0) |
						((flags & NF_READONLY) !== 0 ? TMF_READONLY : 0) |
						modifiers |
						accessor,
					node: this.#handle(member),
				});
				continue;
			}

			// An index signature, as in an interface body.
			if (kind === N_TSIndexSignature) {
				const type = this.#annotated(reader.field(member, NODE_B));
				const indexKind = this.#indexKindOf(
					reader.field(member, NODE_A),
				);

				if (indexKind !== 0) {
					entries.push({
						name: 0,
						type,
						flags:
							indexKind |
							((flags & NF_READONLY) !== 0 ? TMF_READONLY : 0) |
							modifiers,
						node: this.#handle(member),
					});
				} else {
					// Listed as an interface's is, for the queries to read.
					const entry = this.#keyedEntry(
						reader.field(member, NODE_A),
						type,
						((flags & NF_READONLY) !== 0 ? TMF_READONLY : 0) |
							modifiers,
						member,
					);

					if (!isStatic) {
						inexact = true;
						entries.push(entry);
					}
				}
			}
		}

		this.#mergeOverloads(instanceEntries, null);
		this.#mergeOverloads(staticEntries, null);
		this.#noteIterators(instance, iterators);

		const [first, count] = this.#writeMembers(instanceEntries);

		this.#noteExtra(instance);

		const [staticFirst, staticCount] = this.#writeMembers(staticEntries);

		if (open || this.#writtenOpen) {
			this.#openStatics.add(instance);
		}

		return [
			first,
			count,
			inexact,
			staticFirst,
			staticCount,
			this.#writtenExtra.length === 0
				? 0
				: this.#builder.poolList([
						this.#writtenOpen ? 0 : 1,
						...this.#writtenExtra,
					]),
		];
	}

	/**
	 * The member flags for the access a class member is written with.
	 * @param flags The member node's flags.
	 * @returns `TMF_PRIVATE`, `TMF_PROTECTED`, or `0` for a member that
	 *      is public, written so or not.
	 */
	#accessFlags(flags: number): number {
		const access = (flags & ACCESS_MASK) >>> ACCESS_SHIFT;

		if (access === ACCESS_PRIVATE) {
			return TMF_PRIVATE;
		}

		return access === ACCESS_PROTECTED ? TMF_PROTECTED : 0;
	}

	/**
	 * Adds a constructor's parameter properties to the instance members:
	 * `constructor(readonly x: string)` declares `x` as surely as a field
	 * does. The type is the parameter's annotation, read after the
	 * signature converted it.
	 * @param value The constructor's function node index.
	 * @param entries The instance members, to add to.
	 * @returns `false` when a parameter property has no name to record.
	 */
	#parameterProperties(value: number, entries: MemberEntry[]): boolean {
		const reader = this.#reader;
		const params = reader.field(value, NODE_B);
		const size = reader.listSize(params);
		let named = true;

		for (let i = 0; i < size; i++) {
			const parameter = reader.listItem(params, i);

			if (reader.kind(parameter) !== N_TSParameterProperty) {
				continue;
			}

			let binding = reader.field(parameter, NODE_A);

			if (reader.kind(binding) === N_AssignmentPattern) {
				binding = reader.field(binding, NODE_A);
			}

			if (reader.kind(binding) !== N_Identifier) {
				named = false;
				continue;
			}

			entries.push({
				name: this.#memberName(binding),
				type: this.#annotated(reader.field(binding, NODE_B)),
				flags:
					((reader.flags(binding) & NF_OPTIONAL) !== 0
						? TMF_OPTIONAL
						: 0) |
					((reader.flags(parameter) & NF_READONLY) !== 0
						? TMF_READONLY
						: 0) |
					this.#accessFlags(reader.flags(parameter)),
				node: this.#handle(parameter),
			});
		}

		return named;
	}

	/**
	 * Declares an interface: its symbol, heritage, and members. When an
	 * interface is declared twice, the first declaration's record is the
	 * type and the later ones add their members and bases to it.
	 * @param node The `TSInterfaceDeclaration` node's index.
	 * @returns Nothing.
	 */
	#interfaceType(node: number): void {
		const outerThis = this.#thisRecord;
		const outerOpen = this.#thisOpen;

		this.#thisRecord = TYPE_NONE;
		this.#thisOpen = true;
		this.#closeThis(this.#interfaceRecord(node), outerThis, outerOpen);
	}

	/**
	 * The type `typeof Name` denotes where the name is a class of the
	 * file: the constructor's type, which is what a read of the name has.
	 * A class's name is never narrowed and never assigned another type,
	 * so the type is the same wherever the query is written. Any other
	 * query is deferred: a variable's type is the one it has where the
	 * query stands, a function may be given members by assignment, and
	 * `typeof Name<string>` instantiates the constructor.
	 * @param node The `TSTypeQuery` node's index.
	 * @returns The type ID.
	 */
	#typeQuery(node: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const name = reader.field(node, NODE_A);

		if (
			name !== 0 &&
			reader.kind(name) === N_Identifier &&
			reader.field(node, NODE_B) === 0
		) {
			const symbol = this.#resolvedSymbol(name, RF_VALUE);
			const type = symbol === -1 ? TYPE_NONE : builder.symbolType(symbol);

			if (
				type >= TYPE_INTRINSIC_COUNT &&
				(builder.typeField(type, TY_SHAPE) & TYS_CONSTRUCTOR) !== 0 &&
				this.#constructors.get(builder.typeField(type, TY_DATA1)) ===
					type
			) {
				return type;
			}
		}

		return this.#deferred(node);
	}

	/**
	 * The `this` type of the declaration whose members are being
	 * converted: a type parameter of its own, named `this`, that stands for
	 * whatever type a member is read through. One record serves every
	 * `this` the declaration writes.
	 * @param node The `TSThisType` node's index.
	 * @returns The type ID; a deferred type outside a class or an interface.
	 */
	#polymorphicThis(node: number): number {
		if (!this.#thisOpen) {
			return this.#deferred(node);
		}

		if (this.#thisRecord === TYPE_NONE) {
			const builder = this.#builder;

			this.#thisRecord = builder.addType(
				TYF_TYPE_PARAMETER,
				0,
				builder.internSymbol(
					builder.intern("this"),
					TYO_LOCAL,
					0,
					0,
					0,
				) + 1,
				TYPE_NONE,
				TYPE_NONE,
				0,
				0,
				this.#handle(node),
			);
			this.#thisTypes.push(this.#thisRecord);
		}

		return this.#thisRecord;
	}

	/**
	 * What the expression `this` is where the expression pass stands. In
	 * a class's own methods and field initializers it is the class's
	 * `this` type, as it is to the checker: a type parameter constrained
	 * to the instance type, so that a method returning `this` returns the
	 * type of whatever it is called on. The record is the one the class's
	 * members wrote as a type, and is made here for a class that wrote
	 * none. Anywhere else `this` is what the code around it made it.
	 * @returns The type ID, `TYPE_NONE` where `this` is unknown.
	 */
	#selfType(): number {
		const instance = this.#thisType;

		if (instance === TYPE_NONE || instance !== this.#classInstance) {
			return instance;
		}

		let self = this.#selves.get(instance);

		if (self === undefined) {
			const builder = this.#builder;

			self = builder.addType(
				TYF_TYPE_PARAMETER,
				0,
				builder.internSymbol(
					builder.intern("this"),
					TYO_LOCAL,
					0,
					0,
					0,
				) + 1,
				instance,
				TYPE_NONE,
				0,
				0,
				builder.typeField(instance, TY_NODE),
			);
			this.#thisTypes.push(self);
			this.#selves.set(instance, self);
		}

		return self;
	}

	/**
	 * Ends the conversion of a declaration's members: constrains the `this`
	 * type they wrote, if any, to the declaration's own type.
	 * @param type The class's instance type, or the interface's type.
	 * @param outerThis The enclosing declaration's `this` type.
	 * @param outerOpen Whether an enclosing declaration is being converted.
	 * @returns Nothing.
	 */
	#closeThis(type: number, outerThis: number, outerOpen: boolean): void {
		if (this.#thisRecord !== TYPE_NONE) {
			this.#builder.patchType(this.#thisRecord, TY_DATA0, type);
			this.#selves.set(type, this.#thisRecord);
		}

		this.#thisRecord = outerThis;
		this.#thisOpen = outerOpen;
	}

	/**
	 * What a type read through a value is once every `this` type in it is
	 * the type of that value: `self(): this` read through a `B` returns a
	 * `B`. Read through the `this` of the code being typed it stays
	 * `this`, as it is to the checker.
	 * @param object The type ID of the value read through.
	 * @param found The type read, or `TYPE_NONE`.
	 * @returns The type ID, `TYPE_NONE` when the type cannot be rewritten.
	 */
	#received(object: number, found: number): number {
		if (
			found < TYPE_INTRINSIC_COUNT ||
			this.#thisTypes.length === 0 ||
			object === this.#thisType ||
			(this.#thisType === this.#classInstance &&
				object === this.#selves.get(this.#thisType))
		) {
			return found;
		}

		let memo = this.#receivedMemo.get(object);
		const known = memo?.get(found);

		if (known !== undefined) {
			return known;
		}

		const to: number[] = [];

		for (let i = 0; i < this.#thisTypes.length; i++) {
			to.push(object);
		}

		const type = this.#instantiate(
			found,
			this.#thisTypes,
			to,
			MEMBER_LOOKUP_DEPTH,
		);

		if (memo === undefined) {
			memo = new Map();
			this.#receivedMemo.set(object, memo);
		}

		memo.set(found, type);

		return type;
	}

	/**
	 * Notes that a record is of a declaration that makes one type with
	 * the one its name already stands for: a class declared beside an
	 * interface, or an interface beside a class.
	 * @param scopeSymbol The scope symbol the declaration declares.
	 * @param type The record's type ID.
	 * @param node The declaration's node index.
	 * @returns Nothing.
	 */
	#accompany(scopeSymbol: number, type: number, node: number): void {
		const builder = this.#builder;
		const declared = builder.declaredType(scopeSymbol);

		if (this.#typeParameters(node) !== 0) {
			this.#genericCompanions.add(declared);
		}

		this.#companionNodes.set(type, node);

		if (
			declared === type ||
			(builder.typeField(declared, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) ===
				0 ||
			(builder.typeField(declared, TY_SHAPE) & TYS_REFERENCE) !== 0
		) {
			return;
		}

		const others = this.#companions.get(declared);

		if (others === undefined) {
			this.#companions.set(declared, [type]);
		} else {
			others.push(type);
		}
	}

	/**
	 * Declares an interface, or adds a later declaration to the first.
	 * @param node The `TSInterfaceDeclaration` node's index.
	 * @returns The interface's type ID.
	 */
	#interfaceRecord(node: number): number {
		const reader = this.#reader;
		const builder = this.#builder;
		const id = reader.field(node, NODE_A);
		const scopeSymbol = this.#declaredSymbol(id);
		const symbol =
			scopeSymbol === -1
				? builder.internSymbol(
						builder.intern(this.#ast.name(id)),
						TYO_LOCAL,
						0,
						this.#handle(id),
						0,
					)
				: this.#symbolFor(scopeSymbol);

		this.#declareTypeParameters(reader.field(node, NODE_C));

		const merge =
			scopeSymbol === -1 ? undefined : this.#interfaces.get(scopeSymbol);

		if (merge !== undefined) {
			const body = reader.field(node, NODE_B);
			const known = merge.bases.length;

			merge.bounds.push(merge.entries.length);
			const iterators = [TYPE_NONE, TYPE_NONE];

			this.#interfaceBases(node, merge.bases);
			merge.shape |= this.#signatureEntries(
				reader.field(body, NODE_A),
				merge.entries,
				iterators,
			);
			this.#noteIterators(merge.type, iterators);

			// A class of the name stands between this and the first.
			if (this.#companions.has(merge.type)) {
				this.#interleavedCompanions.add(merge.type);
			}

			merge.merged = true;
			merge.extended ||= merge.bases.length !== known;
			this.#record(node, merge.type);
			this.#record(id, merge.type);

			return merge.type;
		}

		const bases: number[] = [];

		this.#interfaceBases(node, bases);

		const heritagePool = builder.poolList(bases);
		const body = reader.field(node, NODE_B);
		const entries: MemberEntry[] = [];
		const iterators = [TYPE_NONE, TYPE_NONE];
		const extra = this.#signatureEntries(
			reader.field(body, NODE_A),
			entries,
			iterators,
		);
		const written = entries.slice();

		this.#mergeOverloads(written, null);

		const [first, count] = this.#writeMembers(written);
		const type = builder.addType(
			TYF_OBJECT,
			TYS_INTERFACE | extra,
			symbol + 1,
			heritagePool,
			0,
			first,
			count,
			this.#handle(node),
		);

		this.#noteSignatures(type);
		this.#noteIterators(type, iterators);

		if (scopeSymbol !== -1) {
			builder.setDeclaredType(scopeSymbol, type);
			this.#accompany(scopeSymbol, type, node);

			// A class of the same name declared first keeps the name.
			if (builder.declaredType(scopeSymbol) === type) {
				this.#interfaces.set(scopeSymbol, {
					type,
					entries,
					bounds: [],
					bases,
					shape: 0,
					merged: false,
					extended: false,
				});
			}
		}

		this.#record(node, type);
		this.#record(id, type);

		return type;
	}

	/**
	 * Reads an interface declaration's `extends` clause.
	 * @param node The `TSInterfaceDeclaration` node's index.
	 * @param bases The list to add each base's type ID to.
	 * @returns Nothing.
	 */
	#interfaceBases(node: number, bases: number[]): void {
		const reader = this.#reader;
		const extendsList = reader.field(node, NODE_D);
		const extendsSize = reader.listSize(extendsList);

		for (let i = 0; i < extendsSize; i++) {
			const heritage = reader.listItem(extendsList, i);

			if (reader.kind(heritage) !== N_TSInterfaceHeritage) {
				continue;
			}

			const expression = reader.field(heritage, NODE_A);

			if (reader.kind(expression) === N_Identifier) {
				bases.push(
					this.#heritageReference(
						expression,
						reader.field(heritage, NODE_B),
					),
				);
				continue;
			}

			/*
			 * A base named through a namespace, `extends N.Base`, is
			 * followed as a class's is. One the names do not lead to —
			 * `extends React.FC<P>` — is a structure this analysis does
			 * not model, and dropping it would make the interface look
			 * self-contained: members it inherits would seem absent, and
			 * callability it inherits would seem ruled out. A deferred
			 * base keeps the unknown on the record.
			 */
			const base =
				reader.kind(expression) === N_MemberExpression
					? this.#qualifiedBase(
							expression,
							reader.field(heritage, NODE_B),
							RF_TYPE,
						)
					: TYPE_NONE;

			bases.push(base === TYPE_NONE ? this.#deferred(expression) : base);
		}
	}

	/**
	 * The base a class or an interface names through a namespace:
	 * `extends N.C`, for a namespace this file declares, and
	 * `extends ns.Point`, for an import.
	 * @param expression The `MemberExpression` node's index.
	 * @param argsNode The clause's `TSTypeParameterInstantiation`, or `0`.
	 * @param use How the clause reads the first name: `RF_VALUE` for a
	 *      class's, which is an expression, and `RF_TYPE` for an
	 *      interface's, which is a type.
	 * @returns The base's type ID, `TYPE_NONE` when the names do not lead
	 *      to a type.
	 */
	#qualifiedBase(expression: number, argsNode: number, use: number): number {
		const reader = this.#reader;
		const names: string[] = [];
		let at = expression;

		while (reader.kind(at) === N_MemberExpression) {
			const property = reader.field(at, NODE_B);

			if (
				(reader.flags(at) & NF_COMPUTED) !== 0 ||
				reader.kind(property) !== N_Identifier
			) {
				return TYPE_NONE;
			}

			names.unshift(this.#ast.name(property));
			at = reader.field(at, NODE_A);
		}

		const root =
			reader.kind(at) === N_Identifier
				? this.#resolvedSymbol(at, use)
				: -1;

		if (root === -1) {
			return TYPE_NONE;
		}

		names.unshift(this.#ast.name(at));

		const args = this.#typeArguments(argsNode);
		let symbol = root;

		for (let i = 1; i < names.length && symbol !== -1; i++) {
			symbol = this.#namespaceExport(symbol, names[i]);
		}

		if (symbol !== -1) {
			return this.#builder.declaredType(symbol) === TYPE_NONE
				? TYPE_NONE
				: this.#namedReference(symbol, args, expression);
		}

		return this.#importQualified(names, root, args, expression);
	}

	/**
	 * A reference type for one `extends` clause name.
	 * @param expression The name's identifier node.
	 * @param argsNode The clause's `TSTypeParameterInstantiation`, or `0`.
	 * @returns The type ID.
	 */
	#heritageReference(expression: number, argsNode: number): number {
		const builder = this.#builder;
		const name = this.#ast.name(expression);
		const resolved = this.#resolvedSymbol(expression, RF_TYPE);
		let symbol: number;
		let shape = TYS_REFERENCE;

		if (resolved !== -1) {
			symbol = this.#symbolFor(resolved);
		} else if (this.#namesLibType(name)) {
			symbol = this.#libSymbol(name);
		} else if ((symbol = this.#globalRecordSymbol(name)) === -1) {
			symbol = builder.internSymbol(
				builder.intern(name),
				TYO_GLOBAL,
				0,
				0,
				0,
			);
			shape |= TYS_UNRESOLVED;
		}

		const args = this.#typeArguments(argsNode);

		if (args.length === 0) {
			return builder.internType(TYF_OBJECT, shape, symbol + 1, 0, 0);
		}

		return builder.addType(
			TYF_OBJECT,
			shape,
			symbol + 1,
			builder.poolList(args),
			0,
			0,
			0,
			this.#handle(expression),
		);
	}

	/**
	 * The types a type argument list writes.
	 * @param argsNode The `TSTypeParameterInstantiation` node, or `0`.
	 * @returns The arguments' type IDs, in order.
	 */
	#typeArguments(argsNode: number): number[] {
		const reader = this.#reader;
		const args: number[] = [];

		if (
			argsNode !== 0 &&
			reader.kind(argsNode) === N_TSTypeParameterInstantiation
		) {
			const list = reader.field(argsNode, NODE_A);
			const size = reader.listSize(list);

			for (let i = 0; i < size; i++) {
				args.push(this.#convert(reader.listItem(list, i)));
			}
		}

		return args;
	}

	/**
	 * Records what a class's or an interface's own iterator methods yield.
	 * The first declaration to state one keeps it.
	 * @param type The class instance or interface type's ID.
	 * @param iterators What the sync and the async method yield.
	 * @returns Nothing.
	 */
	#noteIterators(type: number, iterators: number[]): void {
		if (iterators[0] !== TYPE_NONE && !this.#iterators.has(type)) {
			this.#iterators.set(type, iterators[0]);
		}

		if (iterators[1] !== TYPE_NONE && !this.#asyncIterators.has(type)) {
			this.#asyncIterators.set(type, iterators[1]);
		}
	}

	/**
	 * Declares a type alias: its name's declared type is the type it is an
	 * alias of.
	 * @param node The `TSTypeAliasDeclaration` node's index.
	 * @returns Nothing.
	 */
	#aliasType(node: number): void {
		/*
		 * A use ahead of the declaration may have declared it already — and
		 * may be asking again from inside it, for an alias that names
		 * itself, which then finds no declared type yet.
		 */
		if (this.#declaredAliases.has(node)) {
			return;
		}

		this.#declaredAliases.add(node);

		const reader = this.#reader;

		this.#declareTypeParameters(reader.field(node, NODE_C));

		const type = this.#convert(reader.field(node, NODE_B));
		const symbol = this.#declaredSymbol(reader.field(node, NODE_A));

		if (symbol !== -1) {
			this.#builder.setDeclaredType(symbol, type);
		}

		this.#record(reader.field(node, NODE_A), type);
	}

	/**
	 * The declared type of a name an intersection is being reduced through,
	 * declaring it first when it is a type alias the declaration pass has
	 * not reached: an alias is settled by its own syntax, wherever in the
	 * file it is written.
	 * @param symbol The scope symbol ID.
	 * @returns The declared type's ID, `TYPE_NONE` when there is none yet.
	 */
	#declaredAhead(symbol: number): number {
		const builder = this.#builder;

		if (builder.declaredType(symbol) === TYPE_NONE) {
			const scope = this.#scope;
			const defs = scope.listItems(
				scope.symbolField(symbol, V_DEFINITIONS),
			);

			for (let i = 0; i < defs.length; i++) {
				if (scope.definitionField(defs[i], D_TYPE) !== this.#typeCode) {
					continue;
				}

				const node = this.#nodeAt(
					scope.definitionField(defs[i], D_NODE),
				);

				if (this.#reader.kind(node) === N_TSTypeAliasDeclaration) {
					this.#aliasType(node);
				}
			}
		}

		return builder.declaredType(symbol);
	}

	/**
	 * Whether a name is declared as an interface or a class, whose values
	 * are objects whatever the declaration holds. Answered from the scope
	 * analysis, so it does not wait for the declaration pass.
	 * @param symbol The scope symbol ID.
	 * @returns `true` when the name's type is an interface or a class.
	 */
	#declaresObject(symbol: number): boolean {
		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		for (let i = 0; i < defs.length; i++) {
			const code = scope.definitionField(defs[i], D_TYPE);

			if (code === this.#classCode) {
				return true;
			}

			if (
				code === this.#typeCode &&
				this.#reader.kind(
					this.#nodeAt(scope.definitionField(defs[i], D_NODE)),
				) === N_TSInterfaceDeclaration
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Declares an enum: one type for the enum, one literal type per member.
	 * A member is a string literal when its initializer states a string and
	 * a number literal otherwise, which is what a computed one has to be.
	 *
	 * An enum declared more than once is one enum with every declaration's
	 * members, so the first declaration reached declares them all: one
	 * record, whose node is the first declaration, over one member run.
	 * @param declaration One of the enum's `TSEnumDeclaration` nodes.
	 * @returns Nothing.
	 */
	#enumType(declaration: number): void {
		// A use ahead of the declaration, or a merged one, got here first.
		if (this.#declaredEnums.has(declaration)) {
			return;
		}

		const reader = this.#reader;
		const builder = this.#builder;
		const scopeSymbol = this.#declaredSymbol(
			reader.field(declaration, NODE_A),
		);
		const declarations = this.#enumDeclarations(scopeSymbol, declaration);

		for (let i = 0; i < declarations.length; i++) {
			this.#declaredEnums.add(declarations[i]);
		}

		const node = declarations[0];
		const id = reader.field(node, NODE_A);
		const symbol =
			scopeSymbol === -1
				? builder.internSymbol(
						builder.intern(this.#ast.name(id)),
						TYO_LOCAL,
						0,
						this.#handle(id),
						0,
					)
				: this.#symbolFor(scopeSymbol);
		const enumType = builder.addType(
			TYF_ENUM,
			0,
			symbol + 1,
			0,
			0,
			0,
			0,
			this.#handle(node),
		);
		const entries: MemberEntry[] = [];
		const enumName = this.#ast.name(id);

		// Member name ID to what it folds to, for a later member naming it.
		const values = new Map<number, EnumFold>();

		// The member types whose value is known, in the order declared.
		const valued: number[] = [];

		for (let d = 0; d < declarations.length; d++) {
			const body = reader.field(declarations[d], NODE_B);
			const list = reader.field(body, NODE_A);
			const size = reader.listSize(list);
			// The first member of a declaration counts up from zero.
			let previous: EnumFold = { kind: ENUM_VALUE_NUMBER, value: -1 };

			for (let i = 0; i < size; i++) {
				const member = reader.listItem(list, i);

				if (reader.kind(member) !== N_TSEnumMember) {
					continue;
				}

				const memberId = reader.field(member, NODE_A);
				const nameId = this.#memberName(memberId);
				const initializer = reader.field(member, NODE_B);
				let fold: EnumFold;

				if (initializer !== 0) {
					fold = this.#enumValue(
						initializer,
						values,
						enumName,
						ENUM_VALUE_DEPTH,
					);
				} else if (previous.kind !== ENUM_VALUE_NUMBER) {
					fold = FOLD_COMPUTED;
				} else {
					// One more than the member before, when that is a number.
					fold =
						typeof previous.value === "number"
							? numberFold(previous.value + 1)
							: FOLD_NUMBER;
				}

				previous = fold;
				values.set(nameId, fold);

				const value = fold.kind;

				/*
				 * A member's type is its enum and its value, so a member
				 * that states the value of an earlier one is that member's
				 * type under another name.
				 */
				let memberType = TYPE_NONE;

				if (fold.value !== null) {
					for (let v = 0; v < valued.length; v++) {
						if (
							this.#enumMemberValues.get(valued[v])!.value ===
							fold.value
						) {
							memberType = valued[v];
							break;
						}
					}
				}

				if (memberType === TYPE_NONE) {
					memberType = builder.internType(
						(value === ENUM_VALUE_STRING
							? TYF_STRING_LITERAL
							: TYF_NUMBER_LITERAL) | TYF_ENUM_LITERAL,
						0,
						symbol + 1,
						nameId,
						enumType,
					);

					if (fold.value !== null) {
						valued.push(memberType);
						this.#enumMemberValues.set(memberType, fold);
					}
				}

				if (
					value === ENUM_VALUE_COMPUTED ||
					value === ENUM_VALUE_UNKNOWN
				) {
					this.#computedEnumMembers.add(memberType);
				}

				if (value === ENUM_VALUE_UNKNOWN) {
					this.#unknownEnumMembers.add(memberType);
				}

				// Said in the record too, for a file that imports the enum.
				entries.push({
					name: nameId,
					type: memberType,
					flags:
						(this.#computedEnumMembers.has(memberType)
							? TMF_ENUM_COMPUTED
							: 0) |
						(this.#unknownEnumMembers.has(memberType)
							? TMF_ENUM_UNSETTLED
							: 0),
					node: this.#handle(member),
				});
				this.#record(member, memberType);

				const memberSymbol = this.#declaredSymbol(memberId);

				if (memberSymbol !== -1) {
					builder.setSymbolType(memberSymbol, memberType);
				}
			}
		}

		const [first, count] = this.#writeMembers(entries);

		builder.patchType(enumType, TY_MEMBER_FIRST, first);
		builder.patchType(enumType, TY_MEMBER_COUNT, count);

		/*
		 * The declaration binds two answers, the way a class does. The
		 * *type* `E` is the enum type above — a value of it is a member,
		 * so it classifies by the members' base. The *value* `E` is the
		 * object the declaration creates, whose properties are the members
		 * and whose `typeof` is `"object"`, never `"number"`. Both share
		 * one member run, so `E.A` resolves through either.
		 */
		const enumObject = builder.addType(
			TYF_OBJECT,
			TYS_NAMESPACE,
			symbol + 1,
			0,
			0,
			first,
			count,
			this.#handle(id),
		);

		if (scopeSymbol !== -1) {
			builder.setSymbolType(scopeSymbol, enumObject);
			builder.setDeclaredType(scopeSymbol, enumType);
		}

		for (let d = 0; d < declarations.length; d++) {
			this.#record(declarations[d], enumObject);
			this.#record(reader.field(declarations[d], NODE_A), enumObject);
		}
	}

	/**
	 * Every declaration of the enum a symbol names, in source order.
	 * @param symbol The scope symbol ID, `-1` for a name with none.
	 * @param declaration The declaration that asked.
	 * @returns The `TSEnumDeclaration` node indexes; the asking one alone
	 *      when the symbol does not list it.
	 */
	#enumDeclarations(symbol: number, declaration: number): number[] {
		if (symbol === -1) {
			return [declaration];
		}

		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		const declarations: number[] = [];

		for (let i = 0; i < defs.length; i++) {
			if (scope.definitionField(defs[i], D_TYPE) === this.#enumCode) {
				declarations.push(
					this.#nodeAt(scope.definitionField(defs[i], D_NODE)),
				);
			}
		}

		return declarations.indexOf(declaration) === -1
			? [declaration]
			: declarations;
	}

	/**
	 * What an enum member's initializer evaluates to, read off its syntax
	 * the way the checker folds a constant enum expression: literals, the
	 * operators over them, the members declared before it, named bare or
	 * through the enum, another enum's members, and a `const` variable
	 * whose own initializer folds. A call, or any other value only running
	 * the program produces, is a number the checker cannot name. A name
	 * whose value lies outside this file is not known to be any of those.
	 *
	 * The value itself is folded too where that takes no more than
	 * arithmetic — it is what tells two members of one value apart from two
	 * of different values. A power that multiplying whole numbers does not
	 * reach exactly, and a template with a substitution that does not fold,
	 * are known for a number or a string and no further.
	 *
	 * A template literal expression anywhere is folded by the same rules,
	 * with no enum's members in scope.
	 * @param node The initializer expression's node index.
	 * @param values Member name ID to what each member so far folds to.
	 * @param enumName The enum's own name, `""` outside an enum's body.
	 * @param depth How many constants and enums remain to read through.
	 * @returns The kind and, where known, the value.
	 */
	#enumValue(
		node: number,
		values: Map<number, EnumFold>,
		enumName: string,
		depth: number,
	): EnumFold {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_Literal: {
				const subtype = reader.field(node, NODE_A);

				if (subtype === LIT_STRING) {
					return {
						kind: ENUM_VALUE_STRING,
						value: this.#ast.literalString(node),
					};
				}

				return subtype === LIT_NUMBER
					? numberFold(numericLiteralValue(reader.text(node)))
					: FOLD_COMPUTED;
			}

			/*
			 * A template is a string whatever it holds, and the string it
			 * spells when every substitution folds.
			 */
			case N_TemplateLiteral: {
				const quasis = reader.field(node, NODE_A);
				const holes = reader.field(node, NODE_B);
				const count = reader.listSize(holes);

				if (reader.listSize(quasis) !== count + 1) {
					return FOLD_STRING;
				}

				let text = "";

				for (let i = 0; i <= count; i++) {
					const quasi = reader.listItem(quasis, i);

					text += decodeEscapes(
						reader.source.slice(
							reader.field(quasi, NODE_A),
							reader.field(quasi, NODE_B),
						),
						true,
					);

					if (i === count) {
						break;
					}

					const part = foldText(
						this.#enumValue(
							reader.listItem(holes, i),
							values,
							enumName,
							depth,
						).value,
					);

					if (part === null) {
						return FOLD_STRING;
					}

					text += part;
				}

				return { kind: ENUM_VALUE_STRING, value: text };
			}

			case N_UnaryExpression: {
				const operator = reader.field(node, NODE_B);
				const operand = this.#enumValue(
					reader.field(node, NODE_A),
					values,
					enumName,
					depth,
				);

				if (operand.kind === ENUM_VALUE_UNKNOWN) {
					return FOLD_UNKNOWN;
				}

				if (
					operand.kind !== ENUM_VALUE_NUMBER ||
					(operator !== T_PLUS &&
						operator !== T_MINUS &&
						operator !== T_TILDE)
				) {
					return FOLD_COMPUTED;
				}

				if (typeof operand.value !== "number") {
					return FOLD_NUMBER;
				}

				if (operator === T_PLUS) {
					return operand;
				}

				return numberFold(
					operator === T_MINUS ? -operand.value : ~operand.value,
				);
			}

			case N_BinaryExpression: {
				const left = this.#enumValue(
					reader.field(node, NODE_A),
					values,
					enumName,
					depth,
				);
				const right = this.#enumValue(
					reader.field(node, NODE_B),
					values,
					enumName,
					depth,
				);

				if (
					left.kind === ENUM_VALUE_COMPUTED ||
					right.kind === ENUM_VALUE_COMPUTED
				) {
					return FOLD_COMPUTED;
				}

				if (
					left.kind === ENUM_VALUE_UNKNOWN ||
					right.kind === ENUM_VALUE_UNKNOWN
				) {
					return FOLD_UNKNOWN;
				}

				const operator = reader.field(node, NODE_C);

				if (
					left.kind === ENUM_VALUE_NUMBER &&
					right.kind === ENUM_VALUE_NUMBER
				) {
					return typeof left.value === "number" &&
						typeof right.value === "number"
						? arithmeticFold(operator, left.value, right.value)
						: FOLD_NUMBER;
				}

				// Only concatenation takes a string operand.
				if (operator !== T_PLUS) {
					return FOLD_COMPUTED;
				}

				const before = foldText(left.value);
				const after = foldText(right.value);

				return before !== null && after !== null
					? { kind: ENUM_VALUE_STRING, value: before + after }
					: FOLD_STRING;
			}

			case N_Identifier: {
				const name = this.#ast.name(node);
				const member = values.get(this.#builder.stringId(name));

				if (member !== undefined) {
					return member;
				}

				const symbol = this.#resolvedSymbol(node, RF_VALUE);

				if (symbol !== -1) {
					return this.#constantValue(symbol, node, depth);
				}

				if (name === "Infinity") {
					return numberFold(Infinity);
				}

				if (name === "NaN") {
					return FOLD_NUMBER;
				}

				// The library declares its values with a type, never a value.
				return this.#isLibReference(node)
					? FOLD_COMPUTED
					: FOLD_UNKNOWN;
			}

			case N_MemberExpression: {
				const object = reader.field(node, NODE_A);
				const property = reader.field(node, NODE_B);
				let name: string;

				if ((reader.flags(node) & NF_COMPUTED) === 0) {
					if (reader.kind(property) !== N_Identifier) {
						return FOLD_UNKNOWN;
					}

					name = this.#ast.name(property);
				} else if (
					reader.kind(property) === N_Literal &&
					reader.field(property, NODE_A) === LIT_STRING
				) {
					name = this.#ast.literalString(property);
				} else {
					// `E[k]` is read while the program runs.
					return FOLD_COMPUTED;
				}

				// `A.B.C` may be a namespace's enum, which is not modeled.
				if (reader.kind(object) !== N_Identifier) {
					return FOLD_UNKNOWN;
				}

				const nameId = this.#builder.stringId(name);

				if (this.#ast.name(object) === enumName) {
					// A member named as the enum is hides the enum itself.
					return values.has(this.#builder.stringId(enumName))
						? FOLD_UNKNOWN
						: (values.get(nameId) ?? FOLD_UNKNOWN);
				}

				const symbol = this.#resolvedSymbol(object, RF_VALUE);

				if (symbol === -1) {
					return this.#isLibReference(object)
						? FOLD_COMPUTED
						: FOLD_UNKNOWN;
				}

				return depth === 0
					? FOLD_UNKNOWN
					: this.#enumMemberValue(symbol, nameId);
			}

			default:
				return FOLD_COMPUTED;
		}
	}

	/**
	 * Whether an identifier names a global the `lib` option declared.
	 * @param ident The identifier node index.
	 * @returns `true` when a reference at it resolves to a `lib` global.
	 */
	#isLibReference(ident: number): boolean {
		const refs = this.#scope.referencesAtIdentifier(this.#handle(ident));

		if (
			this.#sharedBlocks.length !== 0 &&
			this.#sharedExport(ident, 0) !== -1
		) {
			return false;
		}

		for (let i = 0; i < refs.length; i++) {
			const resolved = this.#scope.referenceField(refs[i], R_RESOLVED);

			if (resolved !== 0 && this.#isLibGlobal(resolved - 1)) {
				return true;
			}
		}

		return false;
	}

	/**
	 * What a local name is worth in an enum member's initializer. The
	 * checker folds a `const` variable declared before the use, with an
	 * initializer and no type annotation, and nothing else that holds a
	 * value: a function, a class, a `let`.
	 * @param symbol The scope symbol ID the name resolves to.
	 * @param use The identifier node that names it.
	 * @param depth How many constants and enums remain to read through.
	 * @returns The kind and, where known, the value.
	 */
	#constantValue(symbol: number, use: number, depth: number): EnumFold {
		const scope = this.#scope;
		const reader = this.#reader;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		if (defs.length !== 1) {
			// Declarations that merge: a namespace may be among them.
			return defs.length === 0 ? FOLD_COMPUTED : FOLD_UNKNOWN;
		}

		const code = scope.definitionField(defs[0], D_TYPE);

		if (
			code === this.#importCode ||
			code === this.#moduleCode ||
			code === this.#enumMemberCode
		) {
			return FOLD_UNKNOWN;
		}

		if (code !== this.#variableCode) {
			return FOLD_COMPUTED;
		}

		const declarator = this.#nodeAt(scope.definitionField(defs[0], D_NODE));
		const parent = scope.definitionField(defs[0], D_PARENT);

		if (
			parent === 0 ||
			reader.kind(declarator) !== N_VariableDeclarator ||
			(reader.flags(this.#nodeAt(parent)) & DECL_MASK) >>> DECL_SHIFT !==
				DECL_CONST
		) {
			return FOLD_COMPUTED;
		}

		const id = reader.field(declarator, NODE_A);
		const init = reader.field(declarator, NODE_B);

		if (
			reader.kind(id) !== N_Identifier ||
			reader.field(id, NODE_B) !== 0 ||
			init === 0 ||
			reader.start(declarator) >= reader.start(use)
		) {
			return FOLD_COMPUTED;
		}

		return depth === 0
			? FOLD_UNKNOWN
			: this.#enumValue(init, NO_ENUM_VALUES, "", depth - 1);
	}

	/**
	 * What a member named on another local name is worth in an enum member's
	 * initializer: the member's own value when the name is an enum.
	 * @param symbol The scope symbol ID the object resolves to.
	 * @param nameId The member name's string ID, `-1` for a name no type
	 *      mentions.
	 * @returns The kind and, where known, the value.
	 */
	#enumMemberValue(symbol: number, nameId: number): EnumFold {
		const scope = this.#scope;
		const builder = this.#builder;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));
		let isEnum = false;

		for (let i = 0; i < defs.length; i++) {
			const code = scope.definitionField(defs[i], D_TYPE);

			if (code === this.#enumCode) {
				isEnum = true;
			} else if (
				code === this.#importCode ||
				code === this.#moduleCode ||
				// A member that hides an enum of its name, which `E.A` still means.
				code === this.#enumMemberCode
			) {
				return FOLD_UNKNOWN;
			}
		}

		// A property of a variable, a function, a class: read at run time.
		if (!isEnum) {
			return FOLD_COMPUTED;
		}

		// `TYPE_NONE` for an enum that is being declared right now.
		const enumType = this.#enumOf(symbol);

		if (enumType === TYPE_NONE) {
			return FOLD_UNKNOWN;
		}

		const first = builder.typeField(enumType, TY_MEMBER_FIRST);
		const count = builder.typeField(enumType, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (builder.memberField(first + i, TM_NAME) !== nameId) {
				continue;
			}

			const member = builder.memberField(first + i, TM_TYPE);
			const valued = this.#enumMemberValues.get(member);

			if (valued !== undefined) {
				return valued;
			}

			if (this.#unknownEnumMembers.has(member)) {
				return FOLD_UNKNOWN;
			}

			if (this.#computedEnumMembers.has(member)) {
				return FOLD_COMPUTED;
			}

			return (builder.typeField(member, TY_FLAGS) &
				TYF_STRING_LITERAL) !==
				0
				? FOLD_STRING
				: FOLD_NUMBER;
		}

		return FOLD_UNKNOWN;
	}

	/**
	 * Declares every binding of an import declaration as a foreign type.
	 * @param node The `ImportDeclaration` node's index.
	 * @returns Nothing.
	 */
	#declareImports(node: number): void {
		const reader = this.#reader;
		const builder = this.#builder;

		// A source phase binding is not an export; see `#isSourcePhase()`.
		if (
			(reader.flags(node) & IMPORT_PHASE_MASK) >>> IMPORT_PHASE_SHIFT ===
			IMPORT_PHASE_SOURCE
		) {
			return;
		}

		const specifiers = reader.field(node, NODE_A);
		const size = reader.listSize(specifiers);

		for (let i = 0; i < size; i++) {
			const specifier = reader.listItem(specifiers, i);
			const local =
				reader.kind(specifier) === N_ImportSpecifier
					? reader.field(specifier, NODE_B)
					: reader.field(specifier, NODE_A);
			const symbol = this.#declaredSymbol(local);

			if (symbol === -1) {
				continue;
			}

			const exported = builder.stringAt(
				builder.symbolField(this.#symbolFor(symbol), SY_NAME),
			);

			if (reader.kind(specifier) !== N_ImportNamespaceSpecifier) {
				this.#declareBinding(local, symbol, exported);
			} else if (exported === EXPORT_ASSIGN) {
				// What the module assigns, as `import x = require()` has it.
				this.#declareBinding(local, symbol, exported);
			} else {
				this.#namespaceImports.add(symbol);
				this.#declareBinding(local, symbol, null);
			}
		}
	}

	/**
	 * The function that several buffers of one module declare under a
	 * name between them: two scripts that each write
	 * `declare module "pkg" { export function f(a: string): string }`
	 * declare one `f`, with the signatures of each in the buffers'
	 * order.
	 * @param named Our symbol ID for the import binding.
	 * @param exported The name the module exports it under.
	 * @returns The type ID, `TYPE_NONE` where fewer than two of them
	 *      declare the name, where one declares more than a value under
	 *      it, and where a signature is not read.
	 */
	#moduleFunction(named: number, exported: string): number {
		const builder = this.#builder;
		const origin = builder.symbolField(named, SY_ORIGIN);
		const specifier = builder.symbolField(named, SY_SPECIFIER);

		if (
			specifier === 0 ||
			(origin !== TYO_FILE && origin !== TYO_PACKAGE) ||
			(this.#ambients.length === 0 && this.#augments.length === 0)
		) {
			return TYPE_NONE;
		}

		const parts = this.#partsOf(builder.stringAt(specifier - 1)).parts;
		const entries: number[] = [];
		const writers: ForeignTypes[] = [];

		for (let i = 0; i < parts.length; i++) {
			const entry = parts[i].exportOf(exported);

			if (entry === -1) {
				continue;
			}

			if (
				(parts[i].reader.exportField(entry, EX_FLAGS) &
					(EXF_TYPE | EXF_NAMESPACE | EXF_TYPE_ONLY)) !==
				0
			) {
				return TYPE_NONE;
			}

			entries.push(entry);
			writers.push(parts[i]);
		}

		if (entries.length < 2) {
			return TYPE_NONE;
		}

		const declared: number[] = [];

		for (let i = 0; i < entries.length; i++) {
			declared.push(
				this.#importType(
					this.#partSource(writers[i], origin, specifier),
					writers[i].reader.exportField(entries[i], EX_VALUE),
					FOREIGN_DEPTH,
				),
			);
		}

		return this.#joinedOverloads(declared);
	}

	/**
	 * Declares one binding of an import as a foreign type, and as what
	 * the module exports under a name where its buffer was given.
	 * @param local The identifier node that declares the binding.
	 * @param symbol The binding's scope symbol ID.
	 * @param exported The name the module exports it under, `null` for
	 *      the module as a whole.
	 * @returns Nothing.
	 */
	#declareBinding(
		local: number,
		symbol: number,
		exported: string | null,
	): void {
		const builder = this.#builder;
		const named = this.#symbolFor(symbol);
		const type = builder.internType(
			0,
			TYS_REFERENCE | TYS_FOREIGN,
			named + 1,
			0,
			0,
		);
		let value = type;
		let declared = type;

		/*
		 * With the buffer of the file the name comes from in hand, the
		 * binding is what that file exports under the name: the type of
		 * its value, and for an alias the type it names. A class, an
		 * interface, or an enum stays the name it is, to be followed
		 * when a member of it is read.
		 */
		const source = this.#sourceOf(named);
		const entry =
			source === null || exported === null
				? -1
				: source.types.exportOf(exported);

		if (source !== null && entry !== -1) {
			this.#importedEntries.set(symbol, entry);

			const foreign = source.types.reader;
			const exportedType = foreign.exportField(entry, EX_TYPE);
			const shape =
				exportedType === TYPE_NONE
					? 0
					: foreign.typeField(exportedType, TY_SHAPE);
			const imported = this.#importType(
				source,
				foreign.exportField(entry, EX_VALUE),
				FOREIGN_DEPTH,
			);

			/*
			 * A value brought in as nothing known stays the name. A
			 * class is its constructor, as it is in the file that
			 * declares it: the name alone would be read as the type
			 * it declares, an instance.
			 */
			if (
				imported !== TYPE_NONE &&
				(builder.typeField(imported, TY_SHAPE) & TYS_DEFERRED) === 0
			) {
				value = imported;
			}

			if (
				exportedType !== TYPE_NONE &&
				foreign.typeField(exportedType, TY_FLAGS) === TYF_ENUM
			) {
				// An enum is its type, with nothing to apply it to.
				declared = this.#importType(
					source,
					exportedType,
					FOREIGN_DEPTH,
				);
			} else if (
				exportedType !== TYPE_NONE &&
				((shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
					(shape & TYS_REFERENCE) !== 0)
			) {
				const target = this.#importType(
					source,
					exportedType,
					FOREIGN_DEPTH,
				);

				if (target !== TYPE_NONE) {
					declared = target;
					this.#importedAliases.set(
						symbol,
						this.#importList(
							source,
							foreign.exportField(entry, EX_PARAMETERS),
							FOREIGN_DEPTH,
						),
					);
				}
			}
		}

		// A function several buffers of the module declare between them.
		if (exported !== null) {
			const joined = this.#moduleFunction(named, exported);

			if (joined !== TYPE_NONE) {
				value = joined;
			}
		}

		// A symbol the other file made is that one symbol here too.
		const origin =
			exported === null || this.#sharedSymbolSource(symbol) === null
				? undefined
				: this.#symbolOrigins.get(symbol);

		if (origin !== undefined) {
			let from = this.#originIds.get(origin[0]);

			if (from === undefined) {
				from = this.#originIds.size + 1;
				this.#originIds.set(origin[0], from);
			}

			// Its record says the symbol: the name there, and the buffer.
			value = builder.addType(
				TYF_UNIQUE_SYMBOL,
				0,
				0,
				builder.intern(origin[1]) + 1,
				from,
				0,
				0,
				this.#handle(local),
			);
		}

		builder.setSymbolType(symbol, value);
		builder.setDeclaredType(symbol, declared);

		/*
		 * A name imported as a type alone is written as a type there:
		 * the `K` of `import type { K }` means the class's instances,
		 * not its constructor, and the name is given no value's type.
		 */
		if (!this.#isTypeImport(symbol)) {
			this.#record(local, value);
		}
	}

	//-------------------------------------------------------------------------
	// Expressions
	//-------------------------------------------------------------------------

	/**
	 * The expression pass: types what the rules can say something about and
	 * records every answer.
	 * @param node The node index.
	 * @returns The node's type ID, `TYPE_NONE` when nothing can be said.
	 */
	#express(node: number): number {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_Literal: {
				const type = this.#literalValueType(node);

				this.#record(node, type);

				return type;
			}

			/*
			 * `export as namespace Name` names the module, as a global.
			 * The name is no reference to whatever else the file declares
			 * under it, so it is not typed as one.
			 */
			case N_TSNamespaceExportDeclaration:
				return TYPE_NONE;

			case N_TaggedTemplateExpression: {
				const typeArguments = reader.field(node, NODE_C);
				const tag = this.#calleeType(
					this.#express(reader.field(node, NODE_A)),
				);

				this.#taggedQuasi = reader.field(node, NODE_B);
				this.#express(reader.field(node, NODE_B));

				if (typeArguments !== 0) {
					this.#express(typeArguments);
				}

				const type = this.#taggedResult(tag, typeArguments);

				this.#record(node, type);

				return type;
			}

			case N_TemplateLiteral: {
				const isTagged = this.#taggedQuasi === node;

				this.#taggedQuasi = 0;
				this.#eachChild(node, child => this.#express(child));

				/*
				 * A template whose substitutions all fold is the string it
				 * spells, as the checker types one — though the checker
				 * leaves one with a substitution a `string` when what it
				 * spells is empty.
				 */
				const fold = isTagged
					? FOLD_STRING
					: this.#enumValue(
							node,
							NO_ENUM_VALUES,
							"",
							ENUM_VALUE_DEPTH,
						);
				const type =
					typeof fold.value === "string" &&
					(fold.value !== "" ||
						reader.listSize(reader.field(node, NODE_B)) === 0)
						? this.#builder.internType(
								TYF_STRING_LITERAL,
								0,
								0,
								this.#builder.intern(fold.value),
								0,
							)
						: TYPE_STRING;

				this.#record(node, type);

				return type;
			}

			case N_Identifier:
				return this.#expressIdentifier(node);

			case N_ArrayExpression:
				return this.#expressArray(node, null);

			case N_ObjectExpression:
				return this.#expressObject(node);

			// An arrow function keeps the `this` around it; no other does.
			case N_ArrowFunctionExpression:
				return this.#expressFunction(node, this.#thisType);

			// One passed where a signature says what `this` is has that.
			case N_FunctionExpression:
			case N_TSEmptyBodyFunctionExpression:
			case N_FunctionDeclaration:
			case N_TSDeclareFunction:
				return this.#expressFunction(
					node,
					this.#contextualThis.get(node) ?? TYPE_NONE,
				);

			case N_ThisExpression: {
				const self = this.#selfType();
				const held =
					self === TYPE_NONE ? TYPE_NONE : this.#heldThis(node);
				const type = held === TYPE_NONE ? self : held;

				this.#record(node, type);

				return type;
			}

			case N_ClassDeclaration:
			case N_ClassExpression: {
				const type = this.#classType(node);
				const outer = this.#classInstance;
				const outerConstructor = this.#classConstructor;

				this.#classInstance = this.#builder.typeField(type, TY_DATA1);
				this.#classConstructor = type;
				this.#eachChild(node, child => this.#express(child));
				this.#classInstance = outer;
				this.#classConstructor = outerConstructor;
				this.#record(node, type);

				return type;
			}

			// A static block runs with the class itself as `this`.
			case N_StaticBlock:
				this.#expressWithThis(node, false, this.#classConstructor);

				return TYPE_NONE;

			case N_UnaryExpression:
				return this.#expressUnary(node);

			case N_UpdateExpression: {
				const operand = this.#express(reader.field(node, NODE_A));
				const type = this.#numericResult(operand, TYPE_NONE);

				this.#record(node, type);

				return type;
			}

			case N_BinaryExpression:
				return this.#expressBinary(node);

			case N_LogicalExpression:
				return this.#expressLogical(node);

			// Each branch is typed under what the test says of it.
			case N_ConditionalExpression: {
				const consequent = reader.field(node, NODE_B);
				const alternate = reader.field(node, NODE_C);

				const test = reader.field(node, NODE_A);
				const written = this.#writtenTest(test);

				this.#condition(test);

				const whenFalse = this.#whenFalse;
				const left = this.#branch(
					this.#whenTrue,
					consequent,
					written === TEST_FALSE,
				);
				const right = this.#branch(
					whenFalse,
					alternate,
					written === TEST_TRUE,
				);

				if (left === TYPE_NONE || right === TYPE_NONE) {
					return TYPE_NONE;
				}

				const type = this.#union([left, right], node);

				this.#record(node, type);

				return type;
			}

			case N_IfStatement:
				this.#expressIf(node);

				return TYPE_NONE;

			case N_ReturnStatement: {
				const argument = reader.field(node, NODE_A);

				if (argument === 0) {
					this.#returnsBare = true;

					return TYPE_NONE;
				}

				let type: number;

				// Its truth may be what makes the function a predicate.
				if (node === this.#predicateReturn) {
					type = this.#condition(argument);
					this.#returnTrue = this.#whenTrue;
					this.#returnFalse = this.#whenFalse;
				} else {
					type = this.#express(argument);
				}

				if (this.#returns !== null) {
					this.#returns.push(type);
					this.#returnValue = argument;
				}

				return TYPE_NONE;
			}

			case N_Program:
			case N_BlockStatement:
			case N_TSModuleBlock:
				this.#expressStatements(reader.field(node, NODE_A), node);

				return TYPE_NONE;

			/*
			 * `import A = B.C` names an entity, a value, a type, or a
			 * namespace, and is no expression with a type of its own.
			 */
			case N_TSImportEqualsDeclaration:
				return TYPE_NONE;

			case N_SwitchCase: {
				const test = reader.field(node, NODE_A);

				// A test read as a condition was typed then.
				if (test !== 0 && !this.#testedCases.delete(test)) {
					this.#express(test);
				}

				this.#expressStatements(reader.field(node, NODE_B), node);

				return TYPE_NONE;
			}

			// A call that never returns ends the code it stands in.
			case N_ExpressionStatement: {
				const expression = reader.field(node, NODE_A);

				if (
					this.#express(expression) === TYPE_NEVER &&
					reader.kind(expression) === N_CallExpression
				) {
					this.#neverCalls.add(node);
				}

				return TYPE_NONE;
			}

			/*
			 * A loop runs its body again, so a write anywhere in it comes
			 * before every read in it: a name the loop writes is read
			 * without its narrowing for as long as the loop lasts.
			 */
			case N_WhileStatement:
			case N_DoWhileStatement:
			case N_ForStatement: {
				const kind = reader.kind(node);

				// A loop whose test is `false` never runs its body.
				if (
					kind !== N_DoWhileStatement &&
					this.#writtenTest(
						reader.field(
							node,
							kind === N_ForStatement ? NODE_B : NODE_A,
						),
					) === TEST_FALSE
				) {
					this.#expressDead(node, false);

					return TYPE_NONE;
				}

				const mark = this.#withhold(node);
				let after: readonly number[] = NO_GUARDS;
				let body: number;

				/*
				 * The body runs where the test held, each time round, and
				 * the code after the loop where it did not — unless a
				 * `break` is another way out.
				 */
				if (kind === N_WhileStatement) {
					body = reader.field(node, NODE_B);
					this.#condition(reader.field(node, NODE_A));
					after = this.#whenFalse;
					this.#branch(this.#whenTrue, body, false);
				} else if (kind === N_DoWhileStatement) {
					body = reader.field(node, NODE_A);
					this.#express(body);
					this.#condition(reader.field(node, NODE_B));
					after = this.#whenFalse;
				} else {
					const init = reader.field(node, NODE_A);
					const test = reader.field(node, NODE_B);
					const update = reader.field(node, NODE_C);
					let whenTrue: readonly number[] = NO_GUARDS;

					body = reader.field(node, NODE_D);

					if (init !== 0) {
						this.#express(init);
					}

					if (test !== 0) {
						this.#condition(test);
						whenTrue = this.#whenTrue;
						after = this.#whenFalse;
					}

					if (update !== 0) {
						this.#express(update);
					}

					this.#branch(whenTrue, body, false);
				}

				this.#narrowed.length = mark;
				this.#afterIf =
					after.length === 0 || this.#holdsBreak(body)
						? NO_GUARDS
						: after;

				return TYPE_NONE;
			}

			case N_SwitchStatement:
				this.#expressSwitch(node);

				return TYPE_NONE;

			case N_AssignmentExpression: {
				const target = reader.field(node, NODE_A);
				const value = reader.field(node, NODE_B);
				const operator = reader.field(node, NODE_C);

				const left = this.#express(target);

				// What a property assigned to is declared to hold.
				const declared =
					this.#memberNode === target
						? this.#memberDeclared
						: TYPE_NONE;

				// An array literal a pattern is assigned from is a tuple.
				if (
					operator === T_ASSIGN &&
					(reader.kind(target) === N_ArrayPattern ||
						reader.kind(target) === N_ObjectPattern)
				) {
					this.#spreadContext(value, target);
				}

				const right = this.#express(value);
				let type = right;

				if (operator !== T_ASSIGN) {
					// What the target is declared to hold, a name's too.
					let held = declared;

					if (reader.kind(target) === N_Identifier) {
						const symbol = this.#resolvedSymbol(target, RF_VALUE);

						held =
							symbol === -1
								? TYPE_NONE
								: this.#builder.symbolType(symbol);
					}

					// The target is read before it is written.
					const before = this.#heldBefore(target);

					type = this.#compoundResult(
						node,
						before === TYPE_NONE ? left : before,
						right,
						held,
					);
				}

				this.#assignments.push(node, type, declared);
				this.#record(node, type);

				return type;
			}

			case N_SequenceExpression: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);
				let last = TYPE_NONE;

				for (let i = 0; i < size; i++) {
					last = this.#express(reader.listItem(list, i));
				}

				this.#record(node, last);

				return last;
			}

			case N_CallExpression:
				return this.#expressCall(node);

			case N_NewExpression:
				return this.#expressNew(node);

			case N_MemberExpression:
				return this.#expressMember(node);

			// One chain's stopping short is no business of the one around it.
			case N_ChainExpression: {
				const outer = this.#chainEnd;

				this.#chainEnd = reader.field(node, NODE_A);

				const type = this.#expressApart(this.#chainEnd);

				this.#chainEnd = outer;

				this.#record(node, type);

				return type;
			}

			case N_AwaitExpression: {
				const operand = this.#express(reader.field(node, NODE_A));
				const type = this.#awaited(operand, node);

				this.#record(node, type);

				return type;
			}

			case N_ImportExpression: {
				this.#eachChild(node, child => this.#express(child));

				const type = this.#promiseType(TYPE_UNKNOWN, node);

				this.#record(node, type);

				return type;
			}

			case N_TSAsExpression:
			case N_TSSatisfiesExpression: {
				const asserted = reader.field(node, NODE_B);
				const isConst =
					reader.kind(node) === N_TSAsExpression &&
					this.#isConstAssertion(asserted);
				const inner = isConst
					? this.#expressConst(reader.field(node, NODE_A))
					: this.#express(reader.field(node, NODE_A));
				const type =
					reader.kind(node) === N_TSAsExpression && !isConst
						? this.#convert(asserted)
						: inner;

				this.#record(node, type);

				return type;
			}

			case N_TSTypeAssertion: {
				const asserted = reader.field(node, NODE_A);
				let type: number;

				if (this.#isConstAssertion(asserted)) {
					type = this.#expressConst(reader.field(node, NODE_B));
				} else {
					this.#express(reader.field(node, NODE_B));
					type = this.#convert(asserted);
				}

				this.#record(node, type);

				return type;
			}

			/*
			 * Inside a chain that may stop short, `!` asserts what the link
			 * before it holds, not that the chain got that far — unless it
			 * ends the chain, where it asserts the whole of it.
			 */
			case N_TSNonNullExpression: {
				const inner = this.#express(reader.field(node, NODE_A));
				let type = this.#nonNullable(inner);

				if (
					type !== TYPE_NONE &&
					this.#chainShort &&
					node !== this.#chainEnd
				) {
					type = this.#union([type, TYPE_UNDEFINED], node);
				}

				this.#record(node, type);

				return type;
			}

			case N_TSInstantiationExpression: {
				const type = this.#express(reader.field(node, NODE_A));

				this.#record(node, type);

				return type;
			}

			/*
			 * A name with a default. For a parameter that has no annotation
			 * the default is all the program states about it, so the name
			 * takes the default's type, widened as an initializer's is.
			 */
			case N_AssignmentPattern: {
				const name = reader.field(node, NODE_A);
				const value = reader.field(node, NODE_B);
				let type = TYPE_NONE;

				this.#eachChild(node, child => {
					/*
					 * A parameter is what it is passed, whatever a read of
					 * the name is, and that is recorded for it already.
					 */
					if (child === name && this.#contextualPassed.has(name)) {
						return;
					}

					const expressed = this.#express(child);

					if (child === value) {
						type = expressed;
					}
				});

				const isProperty = this.#defaulted.get(node) === true;

				if (type === TYPE_NONE) {
					this.#defaulted.delete(node);
				} else if (!this.#defaulted.delete(node)) {
					// A pattern's default, for when the pattern is bound.
					this.#defaultTypes.set(node, type);
				} else {
					const symbol = this.#declaredSymbol(name);

					if (
						symbol !== -1 &&
						this.#builder.symbolType(symbol) === TYPE_NONE
					) {
						const bound = this.#isAssertion(value)
							? type
							: this.#widen(type);

						this.#builder.setSymbolType(symbol, bound);
						this.#record(name, bound);

						// A parameter property is a member of that type too.
						if (isProperty) {
							this.#patchField(
								this.#classInstance,
								this.#ast.name(name),
								bound,
							);
						}
					}
				}

				return TYPE_NONE;
			}

			/*
			 * A class body's fields are typed ahead of its methods, since a
			 * field with no annotation has its initializer's type and a
			 * method written above the field may read it.
			 */
			case N_ClassBody: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);
				const narrowed = this.#narrowed;

				// A member runs whenever it is called, not where it is written.
				if (narrowed.length !== 0) {
					this.#narrowed = [];
				}

				for (let pass = 0; pass < 2; pass++) {
					for (let i = 0; i < size; i++) {
						const member = reader.listItem(list, i);
						const kind = reader.kind(member);
						const isField =
							kind === N_PropertyDefinition ||
							kind === N_AccessorProperty ||
							kind === N_TSAbstractPropertyDefinition ||
							kind === N_TSAbstractAccessorProperty;

						if (isField === (pass === 0)) {
							this.#express(member);
						}
					}
				}

				this.#narrowed = narrowed;

				return TYPE_NONE;
			}

			case N_VariableDeclaration:
				this.#expressDeclaration(node, false, TYPE_NONE);

				return TYPE_NONE;

			case N_ForInStatement:
			case N_ForOfStatement: {
				const mark = this.#withhold(node);

				this.#expressLoop(node);
				this.#narrowed.length = mark;

				return TYPE_NONE;
			}

			case N_TSInterfaceDeclaration:
			case N_TSTypeAliasDeclaration:
			case N_TSEnumDeclaration:
				return TYPE_NONE;

			/*
			 * Type-context subtrees a generic descent would otherwise walk
			 * into: annotations, generic parameter lists, type arguments,
			 * and heritage clauses. Everything inside them is a type, not a
			 * value — `#convert()` records the type nodes where a
			 * declaration asks for them — and an identifier inside them
			 * names a type, so the value rules must not read it as an
			 * expression: `MapSource` in a return annotation is the
			 * instance, not the function that constructs it.
			 */
			case N_TSTypeAnnotation:
			case N_TSTypeParameterDeclaration:
			case N_TSTypeParameterInstantiation:
			case N_TSClassImplements:
			case N_TSInterfaceHeritage:
				return TYPE_NONE;

			/*
			 * A type-only export names types, not values: the `Stack` in
			 * `export type { Stack }` means the declared type — the class
			 * instance — not the constructor the value rules would read.
			 * The same flag on one specifier is `export { type Stack }`.
			 */
			case N_ExportDefaultDeclaration:
				this.#defaultExport = this.#express(reader.field(node, NODE_A));

				return TYPE_NONE;

			case N_ExportNamedDeclaration:
				if ((reader.flags(node) & NF_TYPE_ONLY) !== 0) {
					return TYPE_NONE;
				}

				this.#eachChild(node, child => this.#express(child));

				return TYPE_NONE;

			case N_ExportSpecifier:
				if ((reader.flags(node) & NF_TYPE_ONLY) === 0) {
					this.#eachChild(node, child => this.#express(child));
				}

				return TYPE_NONE;

			/*
			 * A module's name is a name, not an expression: the `"*.css"`
			 * in `declare module "*.css"` is never a string value at
			 * runtime. The body is ordinary code.
			 */
			case N_TSModuleDeclaration: {
				const body = reader.field(node, NODE_B);
				const narrowed = this.#narrowed;

				if (narrowed.length !== 0) {
					this.#narrowed = [];
				}

				if (body !== 0) {
					this.#expressWithThis(body, true, TYPE_NONE);
				}

				this.#narrowed = narrowed;

				return TYPE_NONE;
			}

			/*
			 * An object or pattern member: a non-computed key is a name,
			 * not an expression — the `"a"` in `{ "a": 1 }` is never a
			 * string value at runtime — so only a computed key is
			 * expressed, along with every other child.
			 */
			case N_Property: {
				const key = reader.field(node, NODE_A);
				const computed = (reader.flags(node) & NF_COMPUTED) !== 0;

				this.#eachChild(node, child => {
					if (computed || child !== key) {
						this.#express(child);
					}
				});

				return TYPE_NONE;
			}

			/*
			 * A class member's key is a name the same way. Its value — the
			 * method, or the field's initializer — is where `this` is the
			 * class's own, the instance or for a static member the
			 * constructor; a computed key and a decorator are evaluated
			 * outside it.
			 */
			case N_MethodDefinition:
			case N_PropertyDefinition:
			case N_AccessorProperty:
			case N_TSAbstractMethodDefinition:
			case N_TSAbstractPropertyDefinition:
			case N_TSAbstractAccessorProperty: {
				const key = reader.field(node, NODE_A);
				const value = reader.field(node, NODE_B);
				const flags = reader.flags(node);
				const computed = (flags & NF_COMPUTED) !== 0;
				const kind = reader.kind(node);
				const isMethod =
					kind === N_MethodDefinition ||
					kind === N_TSAbstractMethodDefinition;
				const own =
					(flags & NF_STATIC) !== 0
						? this.#classConstructor
						: this.#classInstance;

				this.#eachChild(node, child => {
					if (child !== value) {
						if (computed || child !== key) {
							this.#express(child);
						}
					} else if (isMethod) {
						this.#freeFunction = child;
						this.#methodFunction = child;

						const method = this.#expressFunction(child, own);

						// A getter with no annotation is what its body returns.
						if (
							(flags & MKIND_MASK) >>> MKIND_SHIFT ===
							MKIND_GET
						) {
							if (computed) {
								this.#patchSymbolMember(
									own,
									this.#symbolName(key),
									this.#builder.typeField(method, TY_DATA1),
									true,
								);
							} else {
								this.#patchGetter(
									own,
									this.#keyName(key),
									this.#builder.typeField(method, TY_DATA1),
								);
							}
						}
					} else {
						const outer = this.#thisType;

						this.#thisType = own;
						this.#freeFunction =
							reader.field(node, NODE_D) === 0 ? child : 0;

						const type = this.#express(child);

						this.#thisType = outer;

						/*
						 * A field with no annotation has its initializer's
						 * type: widened, unless the field is `readonly` or
						 * an assertion stated the type.
						 */
						if (
							type !== TYPE_NONE &&
							reader.field(node, NODE_D) === 0
						) {
							const stated =
								(flags & NF_READONLY) !== 0 ||
								this.#isAssertion(child)
									? type
									: this.#widen(type);

							if (computed) {
								this.#patchSymbolMember(
									own,
									this.#symbolName(key),
									stated,
									false,
								);
							} else {
								this.#patchField(
									own,
									this.#keyName(key),
									stated,
								);
							}
						}
					}
				});

				return TYPE_NONE;
			}

			default:
				this.#eachChild(node, child => this.#express(child));

				return TYPE_NONE;
		}
	}

	/**
	 * Gives a type to a member that was declared with none: a class field
	 * or a parameter property with no annotation, whose type is only known
	 * once the expression pass has typed its initializer.
	 * @param owner The type ID the member belongs to: a class's instance
	 *      type, or its constructor type for a static member.
	 * @param name The member's name.
	 * @param type The type ID to record.
	 * @returns Nothing.
	 */
	#patchField(owner: number, name: string, type: number): void {
		const builder = this.#builder;
		const nameId = builder.stringId(name);

		if (owner === TYPE_NONE || nameId === -1) {
			return;
		}

		const first = builder.typeField(owner, TY_MEMBER_FIRST);
		const count = builder.typeField(owner, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				builder.memberField(first + i, TM_NAME) === nameId &&
				builder.memberField(first + i, TM_TYPE) === TYPE_NONE &&
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_METHOD |
						TMF_GETTER |
						TMF_SETTER |
						TMF_INDEX_STRING |
						TMF_INDEX_NUMBER)) ===
					0
			) {
				builder.patchMember(first + i, TM_TYPE, type);
				return;
			}
		}
	}

	/**
	 * Gives a type to a member under a symbol that was declared with
	 * none, `[key] = 1` and `get [key]() { return 1; }`, on the list its
	 * owner keeps beside the member run: `#patchField()` and
	 * `#patchGetter()`, for a member that is in no run.
	 * @param owner The type ID the member belongs to.
	 * @param name The string ID of the member's name, `0` for a key that
	 *      names no symbol.
	 * @param type The type ID to record, or `TYPE_NONE`.
	 * @param getter Whether the member is a getter, and not a field.
	 * @returns Nothing.
	 */
	#patchSymbolMember(
		owner: number,
		name: number,
		type: number,
		getter: boolean,
	): void {
		const builder = this.#builder;

		if (owner === TYPE_NONE || type === TYPE_NONE || name === 0) {
			return;
		}

		const extra = builder.extraMembers(owner);
		const length = extra === 0 ? 0 : builder.poolCount(extra);

		for (let i = 1; i < length; i += MEMBER_WORDS) {
			const flags = builder.poolItem(extra, i + TM_FLAGS);

			if (
				(flags & TMF_SYMBOL) !== 0 &&
				builder.poolItem(extra, i + TM_NAME) === name &&
				builder.poolItem(extra, i + TM_TYPE) === TYPE_NONE &&
				(flags & (TMF_METHOD | TMF_GETTER | TMF_SETTER)) ===
					(getter ? TMF_GETTER : 0)
			) {
				builder.patchPool(extra, i + TM_TYPE, type);
				return;
			}
		}
	}

	/**
	 * Gives a getter that states no type the type its body returns, which
	 * is known once the expression pass has typed the body.
	 * @param owner The type ID the getter belongs to.
	 * @param name The getter's name.
	 * @param type The type ID to record, or `TYPE_NONE`.
	 * @returns Nothing.
	 */
	#patchGetter(owner: number, name: string, type: number): void {
		const builder = this.#builder;
		const nameId = builder.stringId(name);

		if (owner === TYPE_NONE || type === TYPE_NONE || nameId === -1) {
			return;
		}

		const first = builder.typeField(owner, TY_MEMBER_FIRST);
		const count = builder.typeField(owner, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				builder.memberField(first + i, TM_NAME) === nameId &&
				builder.memberField(first + i, TM_TYPE) === TYPE_NONE &&
				(builder.memberField(first + i, TM_FLAGS) & TMF_GETTER) !== 0
			) {
				builder.patchMember(first + i, TM_TYPE, type);
				return;
			}
		}
	}

	/**
	 * Types a function and everything in it.
	 * @param node The function node's index.
	 * @param thisType What `this` is inside the function.
	 * @returns The function's type ID.
	 */
	#expressFunction(node: number, thisType: number): number {
		const type = this.#functionType(node);

		// A call written before it may have typed it already.
		if (this.#hoistableNodes.has(node)) {
			if (this.#typedEarly.has(node)) {
				return type;
			}

			this.#begun.add(node);
		}
		const reader = this.#reader;
		const id = reader.field(node, NODE_A);
		const params = reader.field(node, NODE_B);
		const body = reader.field(node, NODE_C);
		const size = reader.listSize(params);
		const outer = this.#thisType;
		const nodeKind = reader.kind(node);
		const narrowed = this.#narrowed;

		/*
		 * A function runs when it is called, which may be after the name a
		 * test narrowed has been written again. A function expression keeps
		 * the narrowings of the names nothing ever writes; a declaration,
		 * which is hoisted above the test, keeps none.
		 */
		if (narrowed.length !== 0) {
			this.#narrowed =
				nodeKind === N_ArrowFunctionExpression ||
				nodeKind === N_FunctionExpression
					? this.#constantNarrowings(
							narrowed,
							nodeKind === N_ArrowFunctionExpression,
						)
					: [];
		}

		// A declaration is typed by nothing but itself.
		const isFree =
			this.#freeFunction === node ||
			nodeKind === N_FunctionDeclaration ||
			nodeKind === N_TSDeclareFunction;

		this.#freeFunction = 0;
		this.#thisType = thisType;

		// A `this` parameter says what `this` is, whatever is around.
		if (size !== 0 && nodeKind !== N_ArrowFunctionExpression) {
			const first = reader.listItem(params, 0);

			if (this.#isThisParameter(first)) {
				this.#thisType = this.#annotated(reader.field(first, NODE_B));
			}
		}

		if (id !== 0) {
			this.#express(id);
		}

		/*
		 * The parameters, defaults and all. A parameter with a default and
		 * no annotation is noted first, so that typing the default binds
		 * the name.
		 */
		for (let i = 0; i < size; i++) {
			const parameter = reader.listItem(params, i);
			const isProperty = reader.kind(parameter) === N_TSParameterProperty;
			const binding = isProperty
				? reader.field(parameter, NODE_A)
				: parameter;

			if (reader.kind(binding) === N_AssignmentPattern) {
				const name = reader.field(binding, NODE_A);

				if (
					isFree &&
					reader.kind(name) === N_Identifier &&
					reader.field(name, NODE_B) === 0
				) {
					this.#defaulted.set(binding, isProperty);
					this.#express(parameter);
					this.#stateDefault(type, i, name);
					continue;
				}
			}

			this.#express(parameter);
		}

		/*
		 * A destructured parameter binds its names from its annotation. It
		 * waits for this pass because the annotation may name a type the
		 * file declares further down.
		 */
		for (let i = 0; i < size; i++) {
			let parameter = reader.listItem(params, i);

			if (reader.kind(parameter) === N_TSParameterProperty) {
				parameter = reader.field(parameter, NODE_A);
			}

			if (reader.kind(parameter) === N_AssignmentPattern) {
				parameter = reader.field(parameter, NODE_A);
			}

			const kind = reader.kind(parameter);

			if (kind === N_ObjectPattern || kind === N_ArrayPattern) {
				const annotation = reader.field(parameter, NODE_B);

				// With no annotation, what the function is passed to gives.
				this.#bindWidens = true;
				this.#bindPattern(
					parameter,
					annotation !== 0
						? this.#annotated(annotation)
						: (this.#contextualPatterns.get(parameter) ??
								TYPE_NONE),
					0,
				);
			}
		}

		const isMethod = this.#methodFunction === node;
		const outerReturns = this.#returns;
		const outerBare = this.#returnsBare;
		const outerValue = this.#returnValue;

		/*
		 * A block body's `return` statements are collected as they are
		 * typed, for a function that states no return type and is no
		 * generator, whose type is its yields'.
		 */
		this.#methodFunction = 0;
		this.#returns =
			body !== 0 &&
			reader.kind(body) === N_BlockStatement &&
			reader.field(node, NODE_E) === 0 &&
			(reader.flags(node) & NF_GENERATOR) === 0 &&
			(this.#builder.typeField(type, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) ===
				TYS_FUNCTION
				? []
				: null;
		this.#returnsBare = false;

		/*
		 * A function that returns one test of a parameter may be a type
		 * predicate about it, so that test is typed as one.
		 */
		const subject = this.#predicateSubject(node, body, size);
		const outerSubject = this.#predicateReturn;
		const outerTrue = this.#returnTrue;
		const outerFalse = this.#returnFalse;

		this.#predicateReturn = subject === body ? 0 : subject;
		this.#returnTrue = NO_GUARDS;
		this.#returnFalse = NO_GUARDS;

		// What follows the body in the node is type syntax, never expressed.
		let returned = TYPE_NONE;

		if (body !== 0 && subject === body) {
			returned = this.#condition(body);
			this.#returnTrue = this.#whenTrue;
			this.#returnFalse = this.#whenFalse;
		} else if (body !== 0) {
			returned = this.#express(body);
		}

		if (this.#returns !== null) {
			const returns = this.#blockReturn(
				node,
				body,
				this.#returns,
				isMethod,
			);

			if (returns !== TYPE_NONE) {
				this.#builder.patchType(type, TY_DATA1, returns);
			} else if (
				this.#returns.length === 1 &&
				!this.#returnsBare &&
				(reader.flags(node) & NF_ASYNC) === 0 &&
				this.#lateCallees.has(this.#returnValue) &&
				this.#neverEnds(body)
			) {
				// Its one value is a call that is typed later.
				this.#lateReturns.push(type, this.#returnValue);
			}
		}

		this.#returns = outerReturns;
		this.#returnsBare = outerBare;
		this.#returnValue = outerValue;
		this.#thisType = outer;
		this.#narrowed = narrowed;

		/*
		 * An arrow function with an expression for a body returns that
		 * expression, so one with no return annotation is given the body's
		 * type as its return type once the body has been typed, wrapped in
		 * a `Promise` when the function is `async`. One literal is widened
		 * as an initializer's is; a union of them is returned as it stands,
		 * which is where the checker stops widening too. A call typed
		 * before this point has already seen the signature without it.
		 */
		if (
			returned !== TYPE_NONE &&
			nodeKind === N_ArrowFunctionExpression &&
			reader.kind(body) !== N_BlockStatement &&
			reader.field(node, NODE_E) === 0
		) {
			let returns =
				this.#isAssertion(body) ||
				(this.#builder.typeField(returned, TY_FLAGS) & TYF_UNION) !== 0
					? returned
					: this.#widen(returned);

			if ((reader.flags(node) & NF_ASYNC) !== 0) {
				returns = this.#promiseType(this.#awaited(returns, node), node);
			}

			this.#builder.patchType(type, TY_DATA1, returns);
		} else if (
			returned === TYPE_NONE &&
			nodeKind === N_ArrowFunctionExpression &&
			body !== 0 &&
			reader.kind(body) !== N_BlockStatement &&
			reader.field(node, NODE_E) === 0 &&
			(reader.flags(node) & NF_ASYNC) === 0 &&
			this.#lateCallees.has(body)
		) {
			// Its body is a call that is typed later.
			this.#lateReturns.push(type, body);
		}

		// A test that sorts a parameter's type cleanly asserts what it keeps.
		if (
			subject !== 0 &&
			this.#builder.typeField(type, TY_DATA1) === TYPE_BOOLEAN
		) {
			const predicate = this.#inferredPredicate(
				params,
				size,
				this.#returnTrue,
				this.#returnFalse,
			);

			if (predicate !== TYPE_NONE) {
				this.#builder.patchType(type, TY_DATA1, predicate);
			}
		}

		this.#predicateReturn = outerSubject;
		this.#returnTrue = outerTrue;
		this.#returnFalse = outerFalse;
		this.#record(node, type);

		return type;
	}

	/**
	 * Writes what a default says a parameter is into the signature of its
	 * function, which was made before any default was typed and left the
	 * parameter's place empty: `function f(x = 1) {}` takes an optional
	 * `number`.
	 * @param type The function's type ID.
	 * @param position The parameter's position.
	 * @param name The parameter's name node, typed by its default.
	 * @returns Nothing.
	 */
	#stateDefault(type: number, position: number, name: number): void {
		const builder = this.#builder;
		const symbol = this.#declaredSymbol(name);
		const bound = symbol === -1 ? TYPE_NONE : builder.symbolType(symbol);

		if (
			bound === TYPE_NONE ||
			(builder.typeField(type, TY_SHAPE) &
				(TYS_FUNCTION | TYS_OVERLOADED | TYS_REFERENCE)) !==
				TYS_FUNCTION
		) {
			return;
		}

		const pool = builder.typeField(type, TY_DATA0);

		if (
			position < builder.poolCount(pool) &&
			builder.poolItem(pool, position) === TYPE_NONE
		) {
			builder.patchPool(pool, position, bound);
		}
	}

	/**
	 * Where a function returns the one value that may make it a type
	 * predicate, as the checker infers one: a function that states no
	 * return type, is neither `async` nor a generator, takes a parameter,
	 * and returns a comparison, a `!`, or an `&&` or `||` — as an arrow
	 * function's body, or from the one statement of a block.
	 * @param node The function node's index.
	 * @param body The body's node index, or `0`.
	 * @param size How many parameters it has.
	 * @returns The body, for an expression; the `return` statement, for
	 *      a block; `0` for a function that can be no predicate.
	 */
	#predicateSubject(node: number, body: number, size: number): number {
		const reader = this.#reader;

		if (
			body === 0 ||
			size === 0 ||
			reader.field(node, NODE_E) !== 0 ||
			(reader.flags(node) & (NF_ASYNC | NF_GENERATOR)) !== 0
		) {
			return 0;
		}

		let subject = body;
		let tested = body;

		if (reader.kind(body) === N_BlockStatement) {
			const list = reader.field(body, NODE_A);

			if (reader.listSize(list) !== 1) {
				return 0;
			}

			subject = reader.listItem(list, 0);

			if (reader.kind(subject) !== N_ReturnStatement) {
				return 0;
			}

			tested = reader.field(subject, NODE_A);
		} else if (reader.kind(node) !== N_ArrowFunctionExpression) {
			return 0;
		}

		if (tested === 0) {
			return 0;
		}

		const kind = reader.kind(tested);

		if (kind === N_LogicalExpression) {
			return subject;
		}

		if (kind === N_UnaryExpression) {
			return reader.field(tested, NODE_B) === T_NOT ? subject : 0;
		}

		if (kind === N_BinaryExpression) {
			const operator = reader.field(tested, NODE_C);

			return operator >= T_EQ_EQ && operator <= T_NOT_EQ_EQ ? subject : 0;
		}

		return 0;
	}

	/**
	 * The type predicate a function is, by what the value it returns says
	 * of its parameters: `x is T` for the first parameter that the value
	 * being true leaves as `T` and being false leaves as everything else
	 * its type holds, each constituent on one side only. That is the
	 * checker's rule — true must mean `T`, and false must mean not `T` —
	 * for the tests this walk narrows by, which only ever move whole
	 * constituents. A parameter the function writes to is passed over.
	 * @param params The parameter list handle.
	 * @param size How many parameters there are.
	 * @param whenTrue The guards that hold where the value is true.
	 * @param whenFalse The guards that hold where it is false.
	 * @returns The predicate's type ID, `TYPE_NONE` for none.
	 */
	#inferredPredicate(
		params: number,
		size: number,
		whenTrue: readonly number[],
		whenFalse: readonly number[],
	): number {
		if (whenTrue.length === 0 || whenFalse.length === 0) {
			return TYPE_NONE;
		}

		const reader = this.#reader;
		const builder = this.#builder;

		for (let i = 0; i < size; i++) {
			const parameter = reader.listItem(params, i);

			if (
				reader.kind(parameter) !== N_Identifier ||
				this.#isThisParameter(parameter)
			) {
				continue;
			}

			const symbol = this.#declaredSymbol(parameter);
			let kept = TYPE_NONE;
			let dropped = TYPE_NONE;

			for (let j = 0; j < whenTrue.length; j += 2) {
				if (whenTrue[j] === symbol) {
					kept = whenTrue[j + 1];
				}
			}

			for (let j = 0; j < whenFalse.length; j += 2) {
				if (whenFalse[j] === symbol) {
					dropped = whenFalse[j + 1];
				}
			}

			if (
				symbol === -1 ||
				kept === TYPE_NONE ||
				dropped === TYPE_NONE ||
				!this.#isConstant(symbol) ||
				!this.#partitions(builder.symbolType(symbol), kept, dropped)
			) {
				continue;
			}

			// No node: nothing is written there.
			return builder.addType(
				TYF_BOOLEAN,
				TYS_PREDICATE,
				0,
				i + 1,
				kept,
				0,
				0,
				0,
			);
		}

		return TYPE_NONE;
	}

	/**
	 * The constituents of a union, or the type itself as the only one.
	 * @param type The type ID.
	 * @returns The constituents' type IDs.
	 */
	#constituents(type: number): number[] {
		const builder = this.#builder;

		if (
			type < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(type, TY_FLAGS) & TYF_UNION) === 0
		) {
			return [type];
		}

		const pool = builder.typeField(type, TY_DATA0);
		const parts: number[] = [];

		for (let i = 0; i < builder.poolCount(pool); i++) {
			parts.push(builder.poolItem(pool, i));
		}

		return parts;
	}

	/**
	 * Whether two types split a third between them: every constituent of
	 * the whole is in exactly one of the two, and neither has any other.
	 * @param whole The type ID that is split, or `TYPE_NONE`.
	 * @param one The first part's type ID.
	 * @param other The second part's type ID.
	 * @returns `true` when they do.
	 */
	#partitions(whole: number, one: number, other: number): boolean {
		if (whole === TYPE_NONE || one === TYPE_NEVER || other === TYPE_NEVER) {
			return false;
		}

		const all = this.#constituents(this.#aliasedType(whole));
		const first = this.#constituents(one);
		const second = this.#constituents(other);

		if (first.length + second.length !== all.length) {
			return false;
		}

		for (let i = 0; i < first.length; i++) {
			if (!all.includes(first[i]) || second.includes(first[i])) {
				return false;
			}
		}

		for (let i = 0; i < second.length; i++) {
			if (!all.includes(second[i])) {
				return false;
			}
		}

		return true;
	}

	/**
	 * The return type of a function with a block for a body and no return
	 * annotation: the union of what its `return` statements return, with
	 * `undefined` beside them when the function can also end without one.
	 *
	 * One literal is widened as an initializer's is, and a union is
	 * returned as it stands, which is where the checker stops widening
	 * too. A function that returns no value returns `void` — or `never`,
	 * for a function expression that certainly never ends. Whether a body
	 * can run off its end is read from its shape: only a body that
	 * certainly cannot is taken not to, so the `undefined` is at worst one
	 * constituent too many.
	 * @param node The function node's index.
	 * @param body The body's node index, a block.
	 * @param returns The types of the values returned.
	 * @param isMethod Whether the function is a class's method.
	 * @returns The type ID, `TYPE_NONE` when a returned value has no type.
	 */
	#blockReturn(
		node: number,
		body: number,
		returns: number[],
		isMethod: boolean,
	): number {
		const reader = this.#reader;

		if (returns.includes(TYPE_NONE)) {
			return TYPE_NONE;
		}

		const falls = this.#returnsBare || !this.#neverEnds(body);
		let type: number;

		if (returns.length === 0) {
			type =
				falls || isMethod || reader.kind(node) === N_FunctionDeclaration
					? TYPE_VOID
					: TYPE_NEVER;
		} else {
			const single = !falls && returns.length === 1;

			if (falls) {
				returns.push(TYPE_UNDEFINED);
			}

			type = this.#union(returns, 0);

			if (
				(this.#builder.typeField(type, TY_FLAGS) & TYF_UNION) === 0 &&
				!(single && this.#isAssertion(this.#returnValue))
			) {
				type = this.#widen(type);
			}
		}

		return (reader.flags(node) & NF_ASYNC) !== 0
			? this.#promiseType(this.#awaited(type, node), node)
			: type;
	}

	/**
	 * Whether a statement certainly never runs to its end: it returns or
	 * throws, or every way through it does, or it is a loop with nothing
	 * to end it.
	 * @param node The statement's node index.
	 * @returns `true` only when that is certain.
	 */
	#neverEnds(node: number): boolean {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_ReturnStatement:
			case N_ThrowStatement:
				return true;

			case N_BlockStatement: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);

				return (
					size !== 0 &&
					this.#neverEnds(reader.listItem(list, size - 1))
				);
			}

			case N_IfStatement: {
				const alternate = reader.field(node, NODE_C);

				return (
					alternate !== 0 &&
					this.#neverEnds(reader.field(node, NODE_B)) &&
					this.#neverEnds(alternate)
				);
			}

			case N_WhileStatement:
				return (
					this.#writtenTest(reader.field(node, NODE_A)) ===
						TEST_TRUE && !this.#hasBreak(reader.field(node, NODE_B))
				);

			case N_ForStatement: {
				const test = reader.field(node, NODE_B);

				return (
					(test === 0 || this.#writtenTest(test) === TEST_TRUE) &&
					!this.#hasBreak(reader.field(node, NODE_D))
				);
			}

			case N_TryStatement: {
				const handler = reader.field(node, NODE_B);
				const finalizer = reader.field(node, NODE_C);

				return (
					(finalizer !== 0 && this.#neverEnds(finalizer)) ||
					(this.#neverEnds(reader.field(node, NODE_A)) &&
						(handler === 0 ||
							this.#neverEnds(reader.field(handler, NODE_B))))
				);
			}

			default:
				return false;
		}
	}

	/**
	 * Whether a statement holds a `break` anywhere in it, whatever it
	 * breaks out of. A loop with no test and none of these never ends.
	 * @param node The statement's node index.
	 * @returns `true` when there is one.
	 */
	#hasBreak(node: number): boolean {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_BreakStatement:
				return true;

			case N_BlockStatement:
			case N_SwitchStatement:
			case N_SwitchCase:
			case N_IfStatement:
			case N_WhileStatement:
			case N_DoWhileStatement:
			case N_ForStatement:
			case N_ForInStatement:
			case N_ForOfStatement:
			case N_LabeledStatement:
			case N_WithStatement:
			case N_TryStatement:
			case N_CatchClause: {
				let found = false;

				this.#eachChild(node, child => {
					found ||= this.#hasBreak(child);
				});

				return found;
			}

			default:
				return false;
		}
	}

	/**
	 * Runs the expression pass with `this` set to a type for as long as it
	 * takes.
	 * @param node The node to descend into.
	 * @param whole Whether to express the node itself rather than only its
	 *      children.
	 * @param thisType What `this` is inside.
	 * @returns Nothing.
	 */
	#expressWithThis(node: number, whole: boolean, thisType: number): void {
		const outer = this.#thisType;

		this.#thisType = thisType;

		if (whole) {
			this.#express(node);
		} else {
			this.#eachChild(node, child => this.#express(child));
		}

		this.#thisType = outer;
	}

	/**
	 * Types an expression that is no link of the optional chain around it —
	 * an argument, a computed key, a chain of its own — so that the chain's
	 * stopping short adds no `undefined` to it.
	 * @param node The expression's node index.
	 * @returns The type ID.
	 */
	#expressApart(node: number): number {
		const outer = this.#chainShort;

		this.#chainShort = false;

		const type = this.#express(node);

		this.#chainShort = outer;

		return type;
	}

	/**
	 * What a member read or a call acts on, from the type of the expression
	 * before it. `null` and `undefined` are taken out: `?.` skips the link
	 * for them, a link after one that was skipped never runs, and a plain
	 * read off a value that may be either is one the checker rejects unless
	 * the value was narrowed first — and answers with the same type when it
	 * does reject it.
	 * @param type The type ID of the object or callee.
	 * @param optional Whether the link is written `?.`.
	 * @returns The type ID to read from.
	 */
	#chainLink(type: number, optional: boolean): number {
		if (
			optional &&
			!this.#neverUndefined(type, MEMBER_LOOKUP_DEPTH, true)
		) {
			this.#chainShort = true;
		}

		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const flags = this.#builder.typeField(
			this.#aliasedType(type),
			TY_FLAGS,
		);

		return (flags & TYF_UNION) !== 0 && (flags & TYF_NULLISH) !== 0
			? this.#nonNullable(type)
			: type;
	}

	/**
	 * The signature behind a callee: a callee typed by a name for a
	 * function type — `type Fn = () => string` — is called through the
	 * type the name stands for.
	 * @param type The callee's type ID, `TYPE_NONE` when unknown.
	 * @returns The type ID to call.
	 */
	#calleeType(type: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const named = this.#aliasedType(type);

		// An object type with a call signature is called through it.
		if (
			(this.#builder.typeField(named, TY_FLAGS) & TYF_UNION) === 0 &&
			(this.#builder.typeField(named, TY_SHAPE) & TYS_FUNCTION) === 0
		) {
			const signature = this.#signatureOf(
				named,
				TP_CALL,
				MEMBER_LOOKUP_DEPTH,
			);

			if (signature !== TYPE_NONE) {
				return signature;
			}
		}

		return named;
	}

	/**
	 * What an object type is called or constructed through: the signature
	 * the type declares, read through a reference to it — with the
	 * reference's type arguments in place of the declaration's type
	 * parameters — and through the interfaces it extends.
	 * @param type The object type's ID.
	 * @param field `TP_CALL` or `TP_CONSTRUCT`.
	 * @param depth How many names and bases remain to follow.
	 * @returns The function's type ID, `TYPE_NONE` when the type declares
	 *      no such signature or it is out of reach.
	 */
	#signatureOf(type: number, field: number, depth: number): number {
		if (type < TYPE_INTRINSIC_COUNT || depth === 0) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);

		if ((shape & TYS_REFERENCE) !== 0) {
			const symbol = builder.typeField(type, TY_SYMBOL);
			const target =
				symbol === 0 ? 0 : builder.symbolField(symbol - 1, SY_TARGET);

			if (symbol === 0 || (shape & TYS_FOREIGN) !== 0) {
				return TYPE_NONE;
			}

			// A name this file does not declare is read where it is.
			if (
				target === 0 ||
				(builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL &&
					!this.#importedAliases.has(target - 1))
			) {
				return this.#foreignSignature(type, symbol - 1, field);
			}

			return this.#applied(
				type,
				target - 1,
				this.#signatureOf(
					builder.declaredType(target - 1),
					field,
					depth - 1,
				),
			);
		}

		if ((builder.typeField(type, TY_FLAGS) & TYF_OBJECT) === 0) {
			return TYPE_NONE;
		}

		const own =
			field === TP_CALL
				? builder.callSignature(type)
				: builder.constructSignature(type);

		if (own !== TYPE_NONE || (shape & TYS_INTERFACE) === 0) {
			return own;
		}

		// An interface is called as the interfaces it extends are.
		const bases = builder.typeField(type, TY_DATA0);
		const count = bases === 0 ? 0 : builder.poolCount(bases);

		for (let i = 0; i < count; i++) {
			const found = this.#signatureOf(
				builder.poolItem(bases, i),
				field,
				depth - 1,
			);

			if (found !== TYPE_NONE) {
				return found;
			}
		}

		return TYPE_NONE;
	}

	/**
	 * What a type another buffer declares is called or constructed
	 * through, read through a reference to it.
	 * @param reference The reference's type ID.
	 * @param symbol Our symbol ID for the name it references.
	 * @param field `TP_CALL` or `TP_CONSTRUCT`.
	 * @returns The function's type ID, `TYPE_NONE` when the buffer is out
	 *      of reach or the type declares no such signature.
	 */
	#foreignSignature(
		reference: number,
		symbol: number,
		field: number,
	): number {
		const source = this.#sourceOf(symbol);

		if (source === null) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const reader = source.types.reader;
		const declared =
			this.#hiddenDeclared.get(symbol) ??
			this.#foreignDeclared(
				source,
				builder.stringAt(builder.symbolField(symbol, SY_NAME)),
			);

		if (declared === TYPE_NONE) {
			return TYPE_NONE;
		}

		const found = this.#importType(
			source,
			field === TP_CALL
				? reader.callSignature(declared)
				: reader.constructSignature(declared),
			FOREIGN_DEPTH,
		);

		if (found < TYPE_INTRINSIC_COUNT) {
			return found;
		}

		let memo = this.#appliedMemo.get(reference);
		const known = memo?.get(found);

		if (known !== undefined) {
			return known;
		}

		const type = this.#applyForeign(
			source,
			declared,
			builder.typeField(reference, TY_DATA0),
			found,
		);

		if (memo === undefined) {
			memo = new Map();
			this.#appliedMemo.set(reference, memo);
		}

		memo.set(found, type);

		return type;
	}

	/**
	 * What `new` makes through a construct signature, or through the
	 * several an object type declares: the signature's return type, with
	 * the signature's own type parameters as the call writes them or as
	 * its arguments say.
	 * @param callee The function, or the overloaded one, to go through.
	 * @param node The `NewExpression` node's index.
	 * @param args The arguments' type IDs, in order.
	 * @returns The type ID, `TYPE_NONE` when the choice of signature is
	 *      not certain or a type parameter is left unknown.
	 */
	#constructedThrough(callee: number, node: number, args: number[]): number {
		const builder = this.#builder;
		let type = builder.typeField(callee, TY_DATA1);
		let signature = callee;
		let chosen = callee;

		if ((builder.typeField(callee, TY_SHAPE) & TYS_OVERLOADED) !== 0) {
			// Named for the record even where every overload makes one thing.
			chosen = this.#resolveOverload(callee, node, args);
			signature = TYPE_NONE;

			if (type === TYPE_NONE) {
				signature = chosen;
				type =
					signature === TYPE_NONE
						? this.#agreed(callee, node, args)
						: builder.typeField(signature, TY_DATA1);
			}
		}

		this.#builder.setResolvedCall(this.#handle(node), chosen);

		if (signature === TYPE_NONE || type === TYPE_NONE) {
			return type;
		}

		const argsNode = this.#reader.field(node, NODE_C);

		return argsNode !== 0
			? this.#writtenArguments(signature, argsNode, type)
			: this.#inferredArguments(signature, node, args, type);
	}

	/**
	 * The signature `new` of a class of this file goes through: the
	 * parameters of the one constructor the class declares, returning
	 * the class's instance type.
	 *
	 * A class with no constructor of its own is constructed through one
	 * the checker makes up, or through the constructor of the class it
	 * extends with another return type, and a class whose constructor is
	 * overloaded through whichever takes the arguments. None of those
	 * is answered.
	 * @param instance The class's instance type ID.
	 * @returns The signature's type ID, `TYPE_NONE` when there is no one
	 *      constructor to name.
	 */
	#newSignature(instance: number): number {
		const made = this.#newSignatures.get(instance);

		if (made !== undefined) {
			return made;
		}

		const builder = this.#builder;
		const declared = this.#constructSignatures.get(instance);
		let signature = TYPE_NONE;

		if (
			declared !== undefined &&
			declared !== TYPE_NONE &&
			(builder.typeField(instance, TY_SHAPE) & TYS_CLASS) !== 0 &&
			(builder.typeField(declared, TY_SHAPE) & TYS_OVERLOADED) === 0
		) {
			const markers = builder.parameterMarkers(declared);

			signature = builder.addType(
				TYF_OBJECT,
				TYS_FUNCTION | TYS_CONSTRUCTOR,
				0,
				builder.typeField(declared, TY_DATA0),
				instance,
				0,
				0,
				builder.typeField(declared, TY_NODE),
			);

			if (markers !== 0) {
				builder.setParameterMarkers(signature, markers);
			}
		}

		this.#newSignatures.set(instance, signature);

		return signature;
	}

	/**
	 * What `new` makes when several signatures may take the arguments and
	 * every one of them makes the same thing of them: whichever the
	 * checker picks, that is the answer.
	 * @param callee The overloaded record's type ID.
	 * @param node The `NewExpression` node's index.
	 * @param args The arguments' type IDs, in order.
	 * @returns The type ID, `TYPE_NONE` when the call writes type
	 *      arguments, one signature's result is unknown, or two differ.
	 */
	#agreed(callee: number, node: number, args: number[]): number {
		const builder = this.#builder;

		if (this.#writtenCount(node) !== 0) {
			return TYPE_NONE;
		}

		const standing = this.#standing(callee, node, args);
		let agreed = TYPE_NONE;

		for (let i = 0; i < standing.length; i++) {
			const returns = builder.typeField(standing[i], TY_DATA1);
			const made =
				returns === TYPE_NONE
					? TYPE_NONE
					: this.#inferredArguments(standing[i], node, args, returns);

			if (
				made === TYPE_NONE ||
				(i > 0 && !this.#sameType(agreed, made, MEMBER_LOOKUP_DEPTH))
			) {
				return TYPE_NONE;
			}

			if (i === 0) {
				agreed = made;
			}
		}

		return standing.length < 2 ? TYPE_NONE : agreed;
	}

	/**
	 * What a call through a union of functions returns: the union of what
	 * each constituent returns, whichever of them the value turns out to be.
	 * @param callee The callee's type ID, a union.
	 * @returns The type ID, `TYPE_NONE` unless every constituent is one
	 *      signature with a return type.
	 */
	#unionReturn(callee: number): number {
		const builder = this.#builder;
		const pool = builder.typeField(callee, TY_DATA0);
		const count = builder.poolCount(pool);
		const parts: number[] = [];

		for (let i = 0; i < count; i++) {
			const part = this.#aliasedType(builder.poolItem(pool, i));

			if (
				(builder.typeField(part, TY_SHAPE) &
					(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
				TYS_FUNCTION
			) {
				return TYPE_NONE;
			}

			let returns = builder.typeField(part, TY_DATA1);

			if (returns === TYPE_NONE) {
				return TYPE_NONE;
			}

			// Its own type parameters would have to be inferred.
			returns = this.#withoutParameters(
				returns,
				this.#ownParameters(part),
			);

			if (returns === TYPE_NONE) {
				return TYPE_NONE;
			}

			// A predicate returns the plain value, as in any call.
			if ((builder.typeField(returns, TY_SHAPE) & TYS_PREDICATE) !== 0) {
				returns =
					(builder.typeField(returns, TY_FLAGS) & TYF_VOID) !== 0
						? TYPE_VOID
						: TYPE_BOOLEAN;
			}

			parts.push(returns);
		}

		return this.#union(parts, 0);
	}

	/**
	 * Types an identifier read through its resolved symbol. The one name
	 * that resolves to nothing and is typed all the same is `undefined`,
	 * which is a global and not a literal.
	 * @param node The identifier node's index.
	 * @returns The type ID.
	 */
	#expressIdentifier(node: number): number {
		const symbol = this.#resolvedSymbol(node, RF_VALUE);

		if (symbol === -1) {
			if (
				this.#isUnresolved(node) &&
				this.#ast.name(node) === "undefined"
			) {
				this.#record(node, TYPE_UNDEFINED);

				return TYPE_UNDEFINED;
			}

			// A global the standard library declares: `Math`, `parseInt`.
			const global = this.#isUnresolved(node)
				? this.#globalValue(this.#ast.name(node))
				: TYPE_NONE;

			this.#record(node, global);

			return global;
		}

		// Read ahead of the statement that gives it its type.
		if (this.#earlyDepth !== 0 && !this.#previewIncomplete) {
			const declared = this.#topValues.get(symbol);

			this.#previewIncomplete =
				declared !== undefined &&
				!this.#typedEarly.has(declared) &&
				this.#reader.start(declared) >= this.#topStart;
		}

		const type = this.#narrowedType(node, symbol);

		this.#record(node, type);

		return type;
	}

	//-------------------------------------------------------------------------
	// Types from another buffer
	//-------------------------------------------------------------------------

	/**
	 * Whether a name that resolves to nothing in the file names a type the
	 * standard library declares: one of the well-known names, or any type
	 * the library's buffer exports.
	 * @param name The name.
	 * @returns `true` for a library type.
	 */
	#namesLibType(name: string): boolean {
		if (isWellKnownLibType(name)) {
			return true;
		}

		const source = this.#library;

		if (source === null) {
			return false;
		}

		const reader = source.types.reader;
		const entry = source.types.exportOf(name);
		const declared =
			entry === -1 ? TYPE_NONE : reader.exportField(entry, EX_TYPE);

		// What a namespace's name declares is its types, not a type.
		return (
			declared !== TYPE_NONE &&
			(reader.typeField(declared, TY_SHAPE) & TYS_NAMESPACE) === 0
		);
	}

	/**
	 * Which primitives the values of an enum are: numbers, strings, or
	 * some of each. A member whose value the file does not settle may be
	 * either, so an enum with one says nothing.
	 * @param type The type ID.
	 * @returns `ENUM_BOX_NUMBER`, `ENUM_BOX_STRING`, both, or `0` for a
	 *      type that is no enum and no member of one, an enum with no
	 *      members, and one with a member that is not settled.
	 */
	#enumBoxes(type: number): number {
		if (type < TYPE_INTRINSIC_COUNT) {
			return 0;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);

		if ((flags & TYF_ENUM_LITERAL) !== 0) {
			if (this.#unknownEnumMembers.has(type)) {
				return 0;
			}

			return (flags & TYF_STRING_LITERAL) !== 0
				? ENUM_BOX_STRING
				: ENUM_BOX_NUMBER;
		}

		if (flags !== TYF_ENUM) {
			return 0;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);
		let boxes = 0;

		for (let i = 0; i < count; i++) {
			const member = builder.memberField(first + i, TM_TYPE);

			if (
				(builder.typeField(member, TY_FLAGS) & TYF_ENUM_LITERAL) ===
					0 ||
				this.#unknownEnumMembers.has(member)
			) {
				return 0;
			}

			boxes |=
				(builder.typeField(member, TY_FLAGS) & TYF_STRING_LITERAL) !== 0
					? ENUM_BOX_STRING
					: ENUM_BOX_NUMBER;
		}

		return boxes;
	}

	/**
	 * The standard-library interface a primitive is read through: a member
	 * of a string is `String`'s, as the checker reads it. A literal is
	 * boxed as its primitive is.
	 * @param type The type ID.
	 * @returns The interface's name, `null` for a type that is no
	 *      primitive.
	 */
	#boxedName(type: number): string | null {
		switch (type) {
			case TYPE_STRING:
				return "String";
			case TYPE_NUMBER:
				return "Number";
			case TYPE_BIGINT:
				return "BigInt";
			case TYPE_BOOLEAN:
			case TYPE_TRUE:
			case TYPE_FALSE:
				return "Boolean";
			case TYPE_SYMBOL:
				return "Symbol";
			default:
				break;
		}

		if (type < TYPE_INTRINSIC_COUNT) {
			return null;
		}

		switch (this.#builder.typeField(type, TY_FLAGS)) {
			case TYF_STRING_LITERAL:
			case TYF_TEMPLATE_LITERAL:
				return "String";
			case TYF_NUMBER_LITERAL:
				return "Number";
			case TYF_BIGINT_LITERAL:
				return "BigInt";
			default:
				return null;
		}
	}

	/**
	 * A member of an interface the standard library declares with no type
	 * parameters, read by the interface's name.
	 * @param name The interface's name.
	 * @param member The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The member's type ID, `TYPE_NONE` when the library is not
	 *      read or says nothing of such a member.
	 */
	#libraryMember(name: string, member: string, depth: number): number {
		const source = this.#library;

		if (source === null) {
			return TYPE_NONE;
		}

		// What the file itself adds to the interface is not read here.
		if (this.#addsToGlobal(name)) {
			return TYPE_NONE;
		}

		const declared = this.#foreignDeclared(source, name);

		return declared === TYPE_NONE
			? TYPE_NONE
			: this.#foreignMember(source, declared, member, depth);
	}

	/**
	 * The buffer a symbol's declaration lives in, when the walk was given
	 * one: the standard library's, for a name the library declares.
	 * @param symbol Our symbol ID.
	 * @returns The source, or `null` when the declaration is out of reach.
	 */
	#sourceOf(symbol: number): ForeignSource | null {
		const builder = this.#builder;
		const origin = builder.symbolField(symbol, SY_ORIGIN);

		if (origin === TYO_LIB) {
			return this.#library;
		}

		if (origin === TYO_GLOBAL) {
			const hidden = this.#globalHidden.get(symbol);

			if (hidden !== undefined) {
				return hidden;
			}

			// The one script that declares the type, whatever the value.
			const types = this.#globalNamed(
				builder.stringAt(builder.symbolField(symbol, SY_NAME)),
			)?.types;

			return types !== undefined && types.length === 1 ? types[0] : null;
		}

		const specifier = builder.symbolField(symbol, SY_SPECIFIER);

		if (
			(this.#imports === null &&
				this.#ambients.length === 0 &&
				this.#augments.length === 0) ||
			specifier === 0 ||
			(origin !== TYO_FILE && origin !== TYO_PACKAGE)
		) {
			return null;
		}

		const hidden = this.#partHidden.get(symbol);

		if (hidden !== undefined) {
			return hidden;
		}

		const whole = this.#sourceAt(specifier, origin);
		const module = this.#partsOf(builder.stringAt(specifier - 1));

		// One buffer describes the module, and nothing adds to it.
		if (module.whole !== undefined && module.parts.length === 1) {
			return whole;
		}

		const decl = builder.symbolField(symbol, SY_DECL);

		// The module as a whole is what the one buffer says, or unknown.
		if (
			decl !== 0 &&
			this.#reader.kind(this.#nodeAt(decl)) === N_ImportNamespaceSpecifier
		) {
			return whole;
		}

		const name = builder.stringAt(builder.symbolField(symbol, SY_NAME));

		if (module.whole !== undefined && module.whole.exportOf(name) !== -1) {
			return whole;
		}

		// A name one part alone declares is that part's.
		let found: ForeignTypes | null = null;

		for (let i = 0; i < module.parts.length; i++) {
			if (module.parts[i].exportOf(name) !== -1) {
				if (found !== null) {
					return whole;
				}

				found = module.parts[i];
			}
		}

		return found === null
			? whole
			: this.#partSource(found, origin, specifier);
	}

	/**
	 * The source that reads one of the buffers that describe a module
	 * between them.
	 * @param found The buffer's index.
	 * @param origin The origin a name it declares has in this file.
	 * @param specifier The module's specifier, as a string ID plus one.
	 * @returns The source.
	 */
	#partSource(
		found: ForeignTypes,
		origin: number,
		specifier: number,
	): ForeignSource {
		let source = this.#partSources.get(found);

		if (source === undefined) {
			source = {
				types: found,
				origin,
				specifier,
				known: new Map(),
				hidden: new Map(),
				others: new Map(),
				copied: new Map(),
				rewritten: new Map(),
				part: true,
			};
			this.#partSources.set(found, source);
		}

		return source;
	}

	/**
	 * The other buffers that say something of the module a buffer
	 * describes, each of which may add to an interface it exports:
	 * `declare module "pkg" { interface Request { user: string } }`.
	 * @param source The buffer.
	 * @returns The others, none for a buffer that is no module's or is
	 *      the only one.
	 */
	#otherParts(source: ForeignSource): readonly ForeignTypes[] {
		let others = this.#otherPartsOf.get(source);

		if (others === undefined) {
			others = NO_PARTS;

			if (
				source.specifier !== 0 &&
				(source.origin === TYO_FILE || source.origin === TYO_PACKAGE)
			) {
				const parts = this.#partsOf(
					this.#builder.stringAt(source.specifier - 1),
				).parts;

				if (parts.length > 1) {
					others = parts.filter(part => part !== source.types);
				}
			}

			this.#otherPartsOf.set(source, others);
		}

		return others;
	}

	/**
	 * Whether another buffer of the module declares more of a class or
	 * an interface a buffer exports.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in it.
	 * @returns `true` when the record is not the whole of its type.
	 */
	#isAddedTo(source: ForeignSource, declared: number): boolean {
		const others = this.#otherParts(source);

		if (others.length === 0) {
			return false;
		}

		const reader = source.types.reader;
		const symbol = reader.typeField(declared, TY_SYMBOL);
		const name =
			symbol === 0
				? null
				: reader.string(reader.symbolField(symbol - 1, SY_NAME));

		if (name === null || this.#foreignDeclared(source, name) !== declared) {
			return false;
		}

		for (let i = 0; i < others.length; i++) {
			const entry = others[i].exportOf(name);

			if (
				entry !== -1 &&
				others[i].reader.exportField(entry, EX_TYPE) !== TYPE_NONE
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The type of a member another buffer of a module adds to an
	 * interface this one exports. The declarations merge, so a member
	 * one of the others alone declares is that one's, and a method two
	 * declare has the signatures of both.
	 * @param source The buffer the interface was found in.
	 * @param declared The interface's type ID in it.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID in this buffer, in terms of `source`'s type
	 *      parameters; `TYPE_NONE` for a member that is added and not
	 *      read, and `undefined` for one no other buffer adds.
	 */
	#moduleAddedMember(
		source: ForeignSource,
		declared: number,
		name: string,
		depth: number,
	): number | undefined {
		const others = this.#otherParts(source);

		if (others.length === 0) {
			return undefined;
		}

		const reader = source.types.reader;
		const symbol = reader.typeField(declared, TY_SYMBOL);

		if (symbol === 0) {
			return undefined;
		}

		const exported = reader.string(reader.symbolField(symbol - 1, SY_NAME));

		// A type inside a namespace is no export of that name.
		if (this.#foreignDeclared(source, exported) !== declared) {
			return undefined;
		}

		const ours = this.#parameterNames(source, declared);
		const found: number[] = [];
		let added = false;

		// The module's own comes first: it is declared first.
		if (source.types.memberOf(declared, name) !== -1) {
			found.push(this.#partMember(source, declared, name, depth));
		}

		for (let i = 0; i < others.length; i++) {
			const other = this.#partSource(
				others[i],
				source.origin,
				source.specifier,
			);
			const theirs = this.#foreignDeclared(other, exported);

			if (
				theirs === TYPE_NONE ||
				others[i].memberOf(theirs, name) === -1
			) {
				continue;
			}

			const names = this.#parameterNames(other, theirs);

			// The checker merges only declarations that write one list.
			if (
				names === null ||
				ours === null ||
				names.length !== ours.length ||
				names.some((text, at) => text !== ours[at])
			) {
				return TYPE_NONE;
			}

			added = true;
			found.push(
				this.#reparametered(
					other,
					source,
					exported,
					this.#partMember(other, theirs, name, depth),
				),
			);
		}

		if (!added) {
			return undefined;
		}

		if (found.length === 1) {
			return found[0];
		}

		// A class's method and an interface's are not read as one.
		return (reader.typeField(declared, TY_SHAPE) & TYS_CLASS) !== 0
			? TYPE_NONE
			: this.#joinedOverloads(found);
	}

	/**
	 * What a module specifier means: the buffers that say what the
	 * module exports.
	 *
	 * A name that is no path is first an ambient module, where a script
	 * given declares one of that name: that is where the checker looks
	 * before it looks for a file. Failing that it is the file whose buffer
	 * was given. Failing that, where no file was found, it is the ambient
	 * module whose pattern fits best, `declare module "*.css"`: the one
	 * with the longest text before its `*`.
	 *
	 * Then what adds to it: `declare module "name"` in a file that is a
	 * module adds to the module of that name, which is found for a name
	 * that is no path, the only kind two files write the same way.
	 * @param text The specifier, as the program writes it.
	 * @returns The buffers.
	 */
	#partsOf(text: string): ModuleParts {
		let module = this.#moduleParts.get(text);

		if (module !== undefined) {
			return module;
		}

		const ambients = this.#ambients;
		const isPath = text.startsWith(".") || text.startsWith("/");
		const parts: ForeignTypes[] = [];

		if (!isPath) {
			for (let i = 0; i < ambients.length; i++) {
				const declared = ambients[i].modules.get(text);

				if (declared !== undefined) {
					parts.push(declared);
				}
			}
		}

		if (parts.length === 0) {
			const given = this.#imports?.get(text);

			if (given !== undefined && given !== null) {
				parts.push(given);
			} else if (given === undefined) {
				// No file: the pattern that fits best, if one does.
				let best: string | null = null;
				let prefix = -1;

				for (let i = 0; i < ambients.length; i++) {
					for (const pattern of ambients[i].modules.keys()) {
						const star = pattern.indexOf("*");

						if (
							star === -1 ||
							star !== pattern.lastIndexOf("*") ||
							text.length < pattern.length - 1 ||
							!text.startsWith(pattern.slice(0, star)) ||
							!text.endsWith(pattern.slice(star + 1))
						) {
							continue;
						}

						if (star > prefix) {
							best = pattern;
							prefix = star;
						} else if (star === prefix && pattern !== best) {
							// Two that fit as well: which one is not settled here.
							best = null;
						}
					}
				}

				if (best !== null) {
					for (let i = 0; i < ambients.length; i++) {
						const declared = ambients[i].modules.get(best);

						if (declared !== undefined) {
							parts.push(declared);
						}
					}
				}
			}
		}

		const whole = parts.length === 1 ? parts[0] : undefined;

		if (!isPath) {
			for (let i = 0; i < this.#augments.length; i++) {
				const added = this.#augments[i].modules.get(text);

				if (added !== undefined) {
					parts.push(added);
				}
			}
		}

		module = { whole, parts };
		this.#moduleParts.set(text, module);

		return module;
	}

	/**
	 * The one type buffer that says what a module exports. Two scripts
	 * that declare it declare one module between them, which neither
	 * describes, so as a whole it is read from nowhere: `#sourceOf()`
	 * reads it name by name.
	 * @param text The specifier, as the program writes it.
	 * @returns The index of what the module exports, `undefined` when
	 *      no one buffer given describes it.
	 */
	#moduleTypes(text: string): ForeignTypes | undefined {
		return this.#partsOf(text).whole;
	}

	/**
	 * The buffer given for a module specifier.
	 * @param specifier The specifier's string ID plus one.
	 * @param origin The origin a name from that module has.
	 * @returns The source, or `null` when no buffer was given for it.
	 */
	#sourceAt(specifier: number, origin: number): ForeignSource | null {
		let source = this.#importSources.get(specifier);

		if (source === undefined) {
			const types = this.#moduleTypes(
				this.#builder.stringAt(specifier - 1),
			);

			source =
				types === undefined
					? null
					: {
							types,
							origin,
							specifier,
							known: new Map(),
							hidden: new Map(),
							others: new Map(),
							copied: new Map(),
							rewritten: new Map(),
							part: false,
						};
			this.#importSources.set(specifier, source);
		}

		return source;
	}

	/**
	 * The buffer given for the module an `export … from` names. The
	 * specifier is noted in this buffer only when a buffer was given for
	 * it, so that a file handed no buffers is written as it always was.
	 * @param node The specifier's `Literal` node.
	 * @returns The source, or `null` when no buffer was given for it.
	 */
	#sourceNamed(node: number): ForeignSource | null {
		const text = this.#ast.literalString(node);

		if (this.#moduleTypes(text) === undefined) {
			return null;
		}

		return this.#sourceAt(
			this.#builder.intern(text) + 1,
			text.startsWith(".") || text.startsWith("/")
				? TYO_FILE
				: TYO_PACKAGE,
		);
	}

	/**
	 * Lists a name this file exports from another file, as that file's
	 * buffer describes it: the value's type is brought in, and a class or
	 * an interface is copied with its members, so that this buffer says
	 * all a reader of it can ask about the name.
	 * @param name The name it is exported under here.
	 * @param source The buffer of the file that exports it.
	 * @param entry The position of its export record in that buffer.
	 * @param module The string ID, plus one, of the specifier the file is
	 *      named by here.
	 * @param sourceName The string ID, plus one, of its name there.
	 * @returns Nothing.
	 */
	#reexport(
		name: string,
		source: ForeignSource,
		entry: number,
		module: number,
		sourceName: number,
	): void {
		if (this.#exported.has(name)) {
			return;
		}

		this.#exported.add(name);

		const builder = this.#builder;
		const foreign = source.types.reader;
		const known = source.known;

		/*
		 * Whatever the export mentions of the other file's classes and
		 * interfaces is copied too: a reader of this buffer cannot follow
		 * a name into a file it was not given.
		 */
		source.known = source.rewritten;
		this.#copying = true;

		const value = this.#importType(
			source,
			foreign.exportField(entry, EX_VALUE),
			FOREIGN_DEPTH,
		);
		const type = this.#copyDeclared(
			source,
			foreign.exportField(entry, EX_TYPE),
			MEMBER_LOOKUP_DEPTH,
		);
		const parameters = this.#importList(
			source,
			foreign.exportField(entry, EX_PARAMETERS),
			FOREIGN_DEPTH,
		);

		source.known = known;
		this.#copying = false;

		/*
		 * A symbol exported again is the same symbol where this file
		 * lists a member under it by the same name: one it imports from
		 * that file, or exports again from it, under the name that file
		 * exports.
		 */
		const flags = foreign.exportField(entry, EX_FLAGS);
		const carries =
			(flags & EXF_SYMBOL) !== 0 &&
			foreign.string(foreign.exportField(entry, EX_NAME)) === name &&
			this.#sharesSymbol(source, this.#internKey(`[${name}]`));

		builder.addExport(
			builder.intern(name),
			value,
			type,
			parameters.length === 0 ? 0 : builder.poolList(parameters),
			(carries ? flags : flags & ~EXF_SYMBOL) | this.#typeOnly,
			module,
			sourceName,
		);
	}

	/**
	 * Lists the name `export * as name from` exports: an object with a
	 * member for every value the other file exports.
	 * @param name The name it is exported under.
	 * @param source The buffer of the other file.
	 * @param module The string ID, plus one, of the specifier the file is
	 *      named by here.
	 * @returns Nothing.
	 */
	#exportNamespace(
		name: string,
		source: ForeignSource,
		module: number,
	): void {
		if (this.#exported.has(name)) {
			return;
		}

		this.#exported.add(name);

		const builder = this.#builder;
		const foreign = source.types.reader;
		const known = source.known;
		const names: number[] = [];
		const types: number[] = [];

		// A name may be exported as a type alone and not say so.
		let inexact = source.types.exportsTypes;

		source.known = source.rewritten;
		this.#copying = true;

		/*
		 * Every member's type first, so that the run is contiguous. A
		 * name that is a value is a member whatever is known of its
		 * type, and one that is a type or a namespace of types is none,
		 * as is one exported as a type alone. The object does not hold
		 * every member where the module assigns what it exports, exports
		 * all of a file no buffer was given for, or exports a name that
		 * is not known to be either.
		 */
		const entries = source.types.entries;

		for (let i = 0; i < entries.length; i++) {
			const exported = foreign.string(
				foreign.exportField(entries[i], EX_NAME),
			);
			const meaning =
				foreign.exportField(entries[i], EX_FLAGS) &
				(EXF_VALUE | EXF_TYPE | EXF_NAMESPACE);

			if (
				(foreign.exportField(entries[i], EX_FLAGS) & EXF_TYPE_ONLY) !==
					0 &&
				exported !== EXPORT_STAR
			) {
				continue;
			}

			if (
				exported === EXPORT_ASSIGN ||
				exported === EXPORT_STAR ||
				meaning === 0
			) {
				inexact = true;
				continue;
			}

			if ((meaning & EXF_VALUE) !== 0) {
				names.push(foreign.exportField(entries[i], EX_NAME));
				types.push(
					this.#importType(
						source,
						foreign.exportField(entries[i], EX_VALUE),
						FOREIGN_DEPTH,
					),
				);
			}
		}

		source.known = known;
		this.#copying = false;

		let run = 0;

		for (let i = 0; i < names.length; i++) {
			const member = builder.addMember(
				builder.intern(foreign.string(names[i])),
				types[i],
				TMF_READONLY,
				0,
			);

			if (i === 0) {
				run = member;
			}
		}

		builder.addExport(
			builder.intern(name),
			builder.addType(
				TYF_OBJECT,
				TYS_ANONYMOUS | (inexact ? TYS_INEXACT : 0),
				0,
				0,
				0,
				run,
				names.length,
				0,
			),
			TYPE_NONE,
			0,
			// The other file, whole: an object, and a value.
			EXF_VALUE | EXF_NAMESPACE,
			module,
			builder.intern(EXPORT_STAR) + 1,
		);
	}

	/**
	 * The symbol this file names a class or an interface of another
	 * buffer by, where no import binding does: the name the buffer exports
	 * it under, or for one it does not export under its name, a symbol of
	 * its own that remembers what it declares.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @returns The symbol ID in this buffer.
	 */
	#foreignSymbol(source: ForeignSource, declared: number): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const text = reader.string(
			reader.symbolField(
				reader.typeField(declared, TY_SYMBOL) - 1,
				SY_NAME,
			),
		);
		const entry = source.types.exportOf(text);

		if (entry !== -1 && reader.exportField(entry, EX_TYPE) === declared) {
			return builder.internSymbol(
				builder.intern(text),
				source.origin,
				source.specifier,
				0,
				0,
			);
		}

		const known = source.hidden.get(declared);

		if (known !== undefined) {
			return known;
		}

		const named = builder.addSymbol(
			builder.intern(text),
			source.origin,
			source.specifier,
		);

		source.hidden.set(declared, named);
		this.#hiddenDeclared.set(named, declared);

		if (source.part) {
			this.#partHidden.set(named, source);
		}

		if (source.origin === TYO_GLOBAL) {
			this.#globalHidden.set(named, source);
		}

		return named;
	}

	/**
	 * The declarations a copy of a class or an interface is made from.
	 * Those of a global several scripts declare add up to one list of
	 * members where no two declare a member of one name or under one
	 * symbol, no two have an index signature for one key, and none but
	 * the first is called, constructed, or itself short of a member.
	 * @param parts The buffers that declare the global between them,
	 *      none for a record that is the whole of its type.
	 * @param source The buffer the copy is asked of, the first of those.
	 * @param id The record's type ID in that buffer.
	 * @returns Each buffer with the record's type ID in it: one for every
	 *      declaration, or the first alone where they do not add up.
	 */
	#mergedPieces(
		parts: ForeignSource[],
		source: ForeignSource,
		id: number,
	): [ForeignSource, number][] {
		const alone: [ForeignSource, number][] = [[source, id]];

		if (parts.length === 0) {
			return alone;
		}

		const name = source.types.reader.string(
			source.types.reader.symbolField(
				source.types.reader.typeField(id, TY_SYMBOL) - 1,
				SY_NAME,
			),
		);
		const pieces: [ForeignSource, number][] = [];
		const seen = new Set<string>();
		const keyed = new Set<number>();
		let patterned = false;

		for (let p = 0; p < parts.length; p++) {
			const reader = parts[p].types.reader;
			const declared = this.#foreignDeclared(parts[p], name);
			const first = reader.typeField(declared, TY_MEMBER_FIRST);
			const count = reader.typeField(declared, TY_MEMBER_COUNT);
			const shape = reader.typeField(declared, TY_SHAPE);
			const extra = reader.listItems(reader.extraMembers(declared));
			const names: string[] = [];
			const keys: number[] = [];
			let patterns = false;

			/*
			 * A record with a list beside its run is marked as short of
			 * a member, and is short of none where the list is whole.
			 */
			if (
				p !== 0 &&
				(reader.callSignature(declared) !== TYPE_NONE ||
					reader.constructSignature(declared) !== TYPE_NONE ||
					(shape & TYS_CALLABLE) !== 0 ||
					((shape & TYS_INEXACT) !== 0 &&
						(extra.length === 0 || extra[0] === 0)))
			) {
				return alone;
			}

			for (let i = 0; i < count; i++) {
				const flags = reader.memberField(first + i, TM_FLAGS);

				if ((flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0) {
					if ((flags & TMF_INDEX_STRING) !== 0) {
						keys.push(TYPE_STRING);
					}

					if ((flags & TMF_INDEX_NUMBER) !== 0) {
						keys.push(TYPE_NUMBER);
					}

					continue;
				}

				const member = reader.string(
					reader.memberField(first + i, TM_NAME),
				);

				if (seen.has(member)) {
					return alone;
				}

				names.push(member);
			}

			for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
				const flags = extra[i + TM_FLAGS];

				if ((flags & TMF_INDEX_KEYED) !== 0) {
					// A key that is a pattern is compared with no other.
					if (extra[i + TM_NAME] < TYPE_INTRINSIC_COUNT) {
						keys.push(extra[i + TM_NAME]);
					} else {
						patterns = true;
					}
				} else if ((flags & TMF_SYMBOL) !== 0) {
					const member = reader.string(extra[i + TM_NAME]);

					if (seen.has(member)) {
						return alone;
					}

					names.push(member);
				}
			}

			if (patterns && patterned) {
				return alone;
			}

			for (let i = 0; i < keys.length; i++) {
				if (keyed.has(keys[i])) {
					return alone;
				}
			}

			patterned ||= patterns;

			for (let i = 0; i < keys.length; i++) {
				keyed.add(keys[i]);
			}

			for (let i = 0; i < names.length; i++) {
				seen.add(names[i]);
			}

			pieces.push([parts[p], declared]);
		}

		return pieces;
	}

	/**
	 * The record a member of a class or interface another buffer holds
	 * is read from. A class and an interface of one name in one file
	 * have a record each: a member one of them declares is that one's,
	 * and one two declare is an overload or a repeat, read from
	 * neither. One none declares is the first's to inherit, where no
	 * other has a base to inherit it from.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @param name The member's name.
	 * @returns The record's type ID, which is the one given for a type
	 *      with one record, or `TYPE_NONE` where the member is not read.
	 */
	#memberHolder(
		source: ForeignSource,
		declared: number,
		name: string,
	): number {
		if (!source.types.isSplit(declared)) {
			return declared;
		}

		const reader = source.types.reader;
		const halves = source.types.halvesOf(declared);
		let holder =
			source.types.memberOf(declared, name) === -1 ? TYPE_NONE : declared;
		let based = false;

		for (let h = 0; h < halves.length; h++) {
			based ||=
				reader.listCount(reader.typeField(halves[h], TY_DATA0)) !== 0;

			if (source.types.memberOf(halves[h], name) !== -1) {
				if (holder !== TYPE_NONE) {
					return TYPE_NONE;
				}

				holder = halves[h];
			}
		}

		if (holder === declared) {
			return declared;
		}

		// Another's member is read where no type parameter stands in it.
		if (!this.#joinsHalves(source, declared)) {
			return TYPE_NONE;
		}

		if (holder !== TYPE_NONE) {
			return holder;
		}

		return based ? TYPE_NONE : declared;
	}

	/**
	 * A method that a class and the interface of its name both write,
	 * in another buffer: a set of overloads, the class's signatures and
	 * then the interface's. It is read where the class is written before
	 * every declaration of the interface, which the record of each says
	 * by the node it carries: an interface written on both sides of the
	 * class has one record, which does not keep that order. Each writes
	 * the name once, as a method that is not optional.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID in this buffer, `TYPE_NONE` where the member
	 *      is not read.
	 */
	#sharedMethods(
		source: ForeignSource,
		declared: number,
		name: string,
		depth: number,
	): number {
		if (depth === 0 || !this.#joinsHalves(source, declared)) {
			return TYPE_NONE;
		}

		const reader = source.types.reader;
		const halves = source.types.halvesOf(declared);

		if (halves.length !== 1) {
			return TYPE_NONE;
		}

		const classFirst =
			(reader.typeField(declared, TY_SHAPE) & TYS_CLASS) !== 0;
		const records = classFirst
			? [declared, halves[0]]
			: [halves[0], declared];

		if (
			(reader.typeField(records[0], TY_SHAPE) & TYS_CLASS) === 0 ||
			(reader.typeField(records[1], TY_SHAPE) & TYS_CLASS) !== 0 ||
			reader.typeField(records[0], TY_NODE) >=
				reader.typeField(records[1], TY_NODE)
		) {
			return TYPE_NONE;
		}

		const parts: number[] = [];

		for (let r = 0; r < records.length; r++) {
			const first = reader.typeField(records[r], TY_MEMBER_FIRST);
			const count = reader.typeField(records[r], TY_MEMBER_COUNT);
			let seen = 0;

			for (let i = 0; i < count; i++) {
				const flags = reader.memberField(first + i, TM_FLAGS);

				if (
					(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0 ||
					reader.string(reader.memberField(first + i, TM_NAME)) !==
						name
				) {
					continue;
				}

				if (
					(flags &
						(TMF_METHOD |
							TMF_OPTIONAL |
							TMF_GETTER |
							TMF_SETTER |
							TMF_STATIC |
							TMF_PRIVATE |
							TMF_PROTECTED)) !==
					TMF_METHOD
				) {
					return TYPE_NONE;
				}

				seen++;
			}

			const part =
				seen === 1
					? this.#partMember(source, records[r], name, depth)
					: TYPE_NONE;

			if (part === TYPE_NONE) {
				return TYPE_NONE;
			}

			parts.push(part);
		}

		return this.#joinedOverloads(parts);
	}

	/**
	 * The names a record's members share with the other declarations
	 * that make one type with it, a class and an interface of one name.
	 * @param source The buffer.
	 * @param id The record's type ID in that buffer.
	 * @returns The names, or `null` for a record that is the whole of
	 *      its type.
	 */
	#sharedNames(source: ForeignSource, id: number): Set<string> | null {
		if (!source.types.isSplit(id)) {
			return null;
		}

		const reader = source.types.reader;
		const halves = source.types.halvesOf(id);
		const names = new Set<string>();
		const first = reader.typeField(id, TY_MEMBER_FIRST);
		const count = reader.typeField(id, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				(reader.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !==
				0
			) {
				continue;
			}

			const name = reader.string(reader.memberField(first + i, TM_NAME));

			for (let h = 0; h < halves.length; h++) {
				if (source.types.memberOf(halves[h], name) !== -1) {
					names.add(name);
				}
			}
		}

		return names;
	}

	/**
	 * Whether the copy of a class or an interface takes the members of
	 * the other declarations of its name in the file as well: where
	 * none of them has type parameters, a call or a construct
	 * signature, or a member its run leaves out.
	 * @param source The buffer.
	 * @param id The record's type ID in that buffer.
	 * @returns `true` when it does.
	 */
	#joinsHalves(source: ForeignSource, id: number): boolean {
		if (!source.types.isSplit(id)) {
			return false;
		}

		const reader = source.types.reader;
		const records = [id, ...source.types.halvesOf(id)];

		for (let r = 0; r < records.length; r++) {
			if (
				reader.typeParameters(records[r]) !== 0 ||
				reader.extraMembers(records[r]) !== 0 ||
				(r !== 0 &&
					(reader.callSignature(records[r]) !== TYPE_NONE ||
						reader.constructSignature(records[r]) !== TYPE_NONE ||
						(reader.typeField(records[r], TY_SHAPE) &
							TYS_CALLABLE) !==
							0))
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * What a name declares in another buffer, as this file re-exports it.
	 * A class or an interface is copied: a record of this buffer's own,
	 * with the members, the type parameters, and the bases it names
	 * without type arguments. Anything else — the type an alias stands
	 * for — is brought in as any type is.
	 *
	 * A base named with type arguments is left out, and the copy is marked
	 * as not listing every member it has.
	 * @param source The buffer.
	 * @param id The type ID in that buffer, or `TYPE_NONE`.
	 * @param depth How many bases remain to copy.
	 * @returns The type ID in this buffer.
	 */
	#copyDeclared(source: ForeignSource, id: number, depth: number): number {
		const reader = source.types.reader;
		const shape = id === TYPE_NONE ? 0 : reader.typeField(id, TY_SHAPE);

		if (
			(shape & (TYS_CLASS | TYS_INTERFACE)) === 0 ||
			(shape & TYS_REFERENCE) !== 0
		) {
			return this.#importType(source, id, FOREIGN_DEPTH);
		}

		const known = source.copied.get(id);

		if (known !== undefined) {
			return known;
		}

		const builder = this.#builder;
		const parts = this.#mergedParts(source, id);

		/*
		 * A global several scripts declare is copied once, from the first
		 * of them, whichever of its declarations is asked for.
		 */
		if (parts.length !== 0 && parts[0] !== source) {
			const first = parts[0];
			const saved = first.known;

			first.known = first.rewritten;

			const whole = this.#copyDeclared(
				first,
				this.#foreignDeclared(
					first,
					reader.string(
						reader.symbolField(
							reader.typeField(id, TY_SYMBOL) - 1,
							SY_NAME,
						),
					),
				),
				depth,
			);

			first.known = saved;
			source.copied.set(id, whole);

			return whole;
		}

		const made = builder.addType(
			TYF_OBJECT,
			shape,
			reader.typeField(id, TY_SYMBOL) === 0
				? 0
				: this.#foreignSymbol(source, id) + 1,
			0,
			0,
			0,
			0,
			0,
		);

		source.copied.set(id, made);

		const own = reader.listItems(reader.typeParameters(id));

		for (let i = 1; i < own.length; i++) {
			own[i] = this.#importType(source, own[i], FOREIGN_DEPTH);
		}

		if (own.length !== 0) {
			builder.setTypeParameters(made, builder.poolList(own));
		}

		/*
		 * The declarations the copy is made of: the one, or every
		 * declaration of a merged global where they add up to a list of
		 * members. Where they do not, the copy is the first alone, marked
		 * as not listing every member.
		 */
		const pieces = this.#mergedPieces(parts, source, id);
		const kept: number[] = [];
		const swaps: number[][] = [];
		let inexact =
			pieces.length < parts.length || this.#isAddedTo(source, id);

		/*
		 * A class and an interface of one name in one file have a record
		 * each. A member both declare is neither's alone, and is left
		 * out. Where the copy is of the one declaration, the other's
		 * record is a piece of it too.
		 */
		const shared: (Set<string> | null)[] = [];

		for (let p = 0; p < pieces.length; p++) {
			shared.push(this.#sharedNames(pieces[p][0], pieces[p][1]));
		}

		if (pieces.length === 1 && this.#joinsHalves(source, id)) {
			const halves = source.types.halvesOf(id);

			for (let h = 0; h < halves.length; h++) {
				pieces.push([source, halves[h]]);
				shared.push(this.#sharedNames(source, halves[h]));
			}
		}

		for (let p = 0; p < pieces.length; p++) {
			const piece = pieces[p][0];
			const part = piece.types.reader;
			const bases = part.listItems(
				part.typeField(pieces[p][1], TY_DATA0),
			);
			const saved = piece.known;

			piece.known = piece.rewritten;

			/*
			 * A class and an interface of one name in one file have a
			 * record each, and this one holds no member of the other's.
			 */
			if (piece.types.isSplit(pieces[p][1])) {
				inexact = true;
			}

			// A later declaration's type parameters are the first's.
			const theirs =
				p === 0 || own.length === 0
					? []
					: this.#importedParameters(piece, pieces[p][1]);
			const ours: number[] = [];

			for (let i = 0; i < theirs.length; i++) {
				ours.push(own[1 + (i % own[0])]);
			}

			swaps.push(theirs, ours);

			for (let i = 0; i < bases.length; i++) {
				let base = bases[i];

				/*
				 * A base the buffer names bare, which is one it imports,
				 * is the record the name declares there: its own copy of
				 * it.
				 */
				if (
					(part.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0 &&
					part.typeField(base, TY_DATA0) === 0 &&
					part.typeField(base, TY_SYMBOL) !== 0
				) {
					const symbol = part.typeField(base, TY_SYMBOL) - 1;
					const target = part.symbolField(symbol, SY_TARGET);
					const named =
						target === 0
							? Math.max(piece.types.recordOf(symbol), TYPE_NONE)
							: part.declaredType(target - 1);

					if (named !== TYPE_NONE) {
						base = named;
					}
				}

				const baseShape = part.typeField(base, TY_SHAPE);
				const baseSymbol = part.typeField(base, TY_SYMBOL);

				if (
					depth > 0 &&
					(baseShape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
					(baseShape & TYS_REFERENCE) === 0
				) {
					kept.push(this.#copyDeclared(piece, base, depth - 1));
				} else if (
					(baseShape & TYS_REFERENCE) !== 0 &&
					baseSymbol !== 0 &&
					part.symbolField(baseSymbol - 1, SY_ORIGIN) === TYO_LIB
				) {
					// A base of the standard library's is a name any file reads.
					kept.push(
						this.#instantiate(
							this.#importType(piece, base, FOREIGN_DEPTH),
							theirs,
							ours,
							MEMBER_LOOKUP_DEPTH,
						),
					);
				} else {
					inexact = true;
				}
			}

			piece.known = saved;
		}

		// Every member's type first, so that the run is contiguous.
		const members: number[] = [];
		const types: number[] = [];

		/*
		 * In the order the declarations are in: a class is the first
		 * piece as the record the others add to, and its members are
		 * listed where it is declared.
		 */
		const order: number[] = [];

		for (let p = 0; p < pieces.length; p++) {
			order.push(p);
		}

		order.sort(
			(a, b) =>
				this.#globals.indexOf(pieces[a][0]) -
				this.#globals.indexOf(pieces[b][0]),
		);

		for (let o = 0; o < order.length; o++) {
			const p = order[o];
			const piece = pieces[p][0];
			const part = piece.types.reader;
			const first = part.typeField(pieces[p][1], TY_MEMBER_FIRST);
			const count = part.typeField(pieces[p][1], TY_MEMBER_COUNT);
			const saved = piece.known;

			piece.known = piece.rewritten;

			for (let i = 0; i < count; i++) {
				const both = shared[p];

				if (
					both !== null &&
					(part.memberField(first + i, TM_FLAGS) &
						(TMF_INDEX_STRING | TMF_INDEX_NUMBER)) ===
						0 &&
					both.has(part.string(part.memberField(first + i, TM_NAME)))
				) {
					continue;
				}

				members.push(p, first + i);
				types.push(
					this.#instantiate(
						this.#importType(
							piece,
							part.memberField(first + i, TM_TYPE),
							FOREIGN_DEPTH,
						),
						swaps[p * 2],
						swaps[p * 2 + 1],
						MEMBER_LOOKUP_DEPTH,
					),
				);
			}

			piece.known = saved;
		}

		let run = 0;

		for (let i = 0; i < types.length; i++) {
			const part = pieces[members[i * 2]][0].types.reader;
			const at = members[i * 2 + 1];
			const flags = part.memberField(at, TM_FLAGS);
			const member = builder.addMember(
				(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0
					? 0
					: builder.intern(
							part.string(part.memberField(at, TM_NAME)),
						),
				types[i],
				flags,
				0,
			);

			if (i === 0) {
				run = member;
			}
		}

		if (kept.length !== 0) {
			builder.patchType(made, TY_DATA0, builder.poolList(kept));
		}

		if (inexact) {
			builder.patchType(made, TY_SHAPE, shape | TYS_INEXACT);
		}

		builder.patchType(made, TY_MEMBER_FIRST, run);
		builder.patchType(made, TY_MEMBER_COUNT, types.length);
		this.#importSignatures(source, id, made, FOREIGN_DEPTH);

		if (pieces.length > 1) {
			this.#importMergedExtra(pieces, order, swaps, made, shape, inexact);
		} else {
			this.#importExtra(source, id, made, FOREIGN_DEPTH, inexact);
		}

		/*
		 * A class's static members are on its constructor, which is copied
		 * beside it, so a reader finds them for a class that extends this
		 * one.
		 */
		if ((shape & TYS_CLASS) !== 0) {
			const constructor = source.types.constructorOf(id);

			if (constructor !== -1 && !source.known.has(constructor)) {
				this.#importConstructor(source, constructor, FOREIGN_DEPTH);
			}
		}

		return made;
	}

	/**
	 * What `new` makes of an imported name: a reference to the class the
	 * name's file exports under it.
	 * @param symbol Our symbol ID for the import binding.
	 * @param argsNode The `TSTypeParameterInstantiation` node, or `0`.
	 * @param node The `NewExpression` node's index.
	 * @returns The reference's type ID, `TYPE_NONE` when the file's buffer
	 *      was not given or the name is not a class there.
	 */
	#importedInstance(symbol: number, argsNode: number, node: number): number {
		const builder = this.#builder;
		const source = this.#sourceOf(symbol);
		const declared =
			source === null
				? TYPE_NONE
				: this.#foreignDeclared(
						source,
						builder.stringAt(builder.symbolField(symbol, SY_NAME)),
					);

		if (
			source === null ||
			declared === TYPE_NONE ||
			(source.types.reader.typeField(declared, TY_SHAPE) & TYS_CLASS) ===
				0
		) {
			return TYPE_NONE;
		}

		const args: number[] = [];

		if (argsNode !== 0) {
			const reader = this.#reader;
			const list = reader.field(argsNode, NODE_A);
			const size = reader.listSize(list);

			for (let i = 0; i < size; i++) {
				args.push(this.#convert(reader.listItem(list, i)));
			}
		}

		return args.length === 0
			? builder.internType(TYF_OBJECT, TYS_REFERENCE, symbol + 1, 0, 0)
			: builder.addType(
					TYF_OBJECT,
					TYS_REFERENCE,
					symbol + 1,
					builder.poolList(args),
					0,
					0,
					0,
					this.#handle(node),
				);
	}

	/**
	 * A member read off a namespace import: `ns.name`, for
	 * `import * as ns from "./file"`, is the value the file exports
	 * under that name.
	 * @param symbol Our symbol ID for the import binding.
	 * @param name The member's name.
	 * @returns The type ID, `TYPE_NONE` when the binding is no namespace
	 *      import, its file's buffer was not given, or the file exports no
	 *      such value.
	 */
	#namespaceMember(symbol: number, name: string): number {
		const decl = this.#builder.symbolField(symbol, SY_DECL);
		const source = decl === 0 ? null : this.#sourceOf(symbol);

		if (
			source === null ||
			(this.#reader.kind(this.#nodeAt(decl)) !==
				N_ImportNamespaceSpecifier &&
				!this.#namespaceImports.has(
					this.#builder.symbolField(symbol, SY_TARGET) - 1,
				))
		) {
			return TYPE_NONE;
		}

		const entry = name === EXPORT_ASSIGN ? -1 : source.types.exportOf(name);

		return entry === -1
			? TYPE_NONE
			: this.#importType(
					source,
					source.types.reader.exportField(entry, EX_VALUE),
					FOREIGN_DEPTH,
				);
	}

	/**
	 * The type of a global value the standard library declares, `Math`,
	 * `JSON`, `parseInt`, or that a script given does, or that the file
	 * itself does in `declare global`: that one as it is declared, the
	 * way any other file reads it. A function the file declares there
	 * under a name the others declare a function under is joined to
	 * theirs.
	 * @param name The global's name.
	 * @returns The type ID, `TYPE_NONE` when none declares such a value.
	 */
	#globalValue(name: string): number {
		const library = this.#library;
		const source =
			library !== null && library.types.exportOf(name) !== -1
				? library
				: (this.#globalNamed(name)?.value ?? null);

		if (source === null) {
			const functions = this.#globalNamed(name)?.functions;

			if (functions !== undefined && functions.length !== 0) {
				return this.#besideOwn(
					name,
					this.#globalFunction(name, functions),
				);
			}

			const own = this.#ownGlobal(name);

			return own === -1
				? this.#ownGlobalFunction(name)
				: this.#builder.symbolType(own);
		}

		return this.#besideOwn(
			name,
			this.#importType(
				source,
				source.types.reader.exportField(
					source.types.exportOf(name),
					EX_VALUE,
				),
				FOREIGN_DEPTH,
			),
		);
	}

	/**
	 * The type of a global function several scripts given declare: one
	 * function with the signatures of each, in the scripts' order, which
	 * is the order the checker tries them in.
	 * @param name The global's name.
	 * @param parts The buffers that declare it.
	 * @returns The type ID, `TYPE_NONE` when a signature is out of reach.
	 */
	#globalFunction(name: string, parts: ForeignSource[]): number {
		const known = this.#globalFunctions.get(name);

		if (known !== undefined) {
			return known;
		}

		const declared: number[] = [];

		for (let i = 0; i < parts.length; i++) {
			declared.push(
				this.#importType(
					parts[i],
					parts[i].types.reader.exportField(
						parts[i].types.exportOf(name),
						EX_VALUE,
					),
					FOREIGN_DEPTH,
				),
			);
		}

		const type = this.#joinedOverloads(declared);

		this.#globalFunctions.set(name, type);

		return type;
	}

	/**
	 * One function for what several declarations of a name each make a
	 * function: its signatures are theirs. The checker tries a later
	 * declaration's before an earlier one's, and before either, every
	 * signature with a parameter whose type is written as a literal —
	 * which the declaration's own text says, and `#writtenOrder()`
	 * reads, where every signature is a function declaration this file
	 * writes. Another file's signature has only its record, and a
	 * function declaration's says as much by listing itself as the order
	 * it is tried in: `#triedOrder()` puts those in order, each
	 * declaration's signatures as that declaration tries them.
	 * @param parts The type each declaration makes, in the declarations'
	 *      order.
	 * @returns The type ID, `TYPE_NONE` where one is no function.
	 */
	#joinedOverloads(parts: number[]): number {
		const builder = this.#builder;
		const reader = this.#reader;
		const signatures: number[] = [];
		const declarations: number[] = [];
		const tries: number[][] = [];
		let ordered: number[] = [];
		let literal = false;
		let written = true;

		for (let i = 0; i < parts.length; i++) {
			const part = parts[i];
			const shape =
				part === TYPE_NONE ? 0 : builder.typeField(part, TY_SHAPE);
			let tried: number[];

			if (shape === TYS_FUNCTION) {
				tried = [part];
			} else if (shape === (TYS_FUNCTION | TYS_OVERLOADED)) {
				const pool = builder.typeField(part, TY_DATA0);

				tried = [];

				for (let j = 0; j < builder.poolCount(pool); j++) {
					tried.push(builder.poolItem(pool, j));
				}
			} else {
				return TYPE_NONE;
			}

			for (let j = 0; j < tried.length; j++) {
				const parameters = builder.typeField(tried[j], TY_DATA0);

				for (let k = 0; k < builder.poolCount(parameters); k++) {
					literal ||= this.#isLiteralTyped(
						builder.poolItem(parameters, k),
					);
				}

				const handle = builder.typeField(tried[j], TY_NODE);
				const kind =
					handle === 0
						? 0
						: reader.kind(typeNodeAtHandle(reader, handle));

				written &&=
					kind === N_FunctionDeclaration ||
					kind === N_TSDeclareFunction;
				signatures.push(tried[j]);
				declarations.push(i);
			}

			tries.push(this.#candidates.get(part) ?? tried);
			ordered = tries[i].concat(ordered);
		}

		if (literal && written) {
			ordered = this.#writtenOrder(signatures, declarations);
		} else if (literal) {
			const tried = this.#triedOrder(tries);

			if (tried === null) {
				return TYPE_NONE;
			}

			ordered = tried;
		}

		const key = `${signatures.join()}|${ordered.join()}`;
		const known = this.#joined.get(key);

		if (known !== undefined) {
			return known;
		}

		const type = this.#overloadType(
			signatures,
			builder.poolList(signatures),
		);

		this.#candidates.set(type, ordered);
		builder.setCallOrder(type, builder.poolList(ordered));
		this.#joined.set(key, type);

		return type;
	}

	/**
	 * The order a call tries the signatures of several declarations in,
	 * from the order each declaration tries its own: every signature
	 * with a parameter whose type is written as a literal first, in the
	 * declarations' order, and then the others, a later declaration's
	 * before an earlier one's.
	 * @param tries Each declaration's signatures, in the order it tries
	 *      them.
	 * @returns The signatures in order, or `null` where a declaration
	 *      does not try its own in that order.
	 */
	#triedOrder(tries: number[][]): number[] | null {
		const front: number[] = [];
		let back: number[] = [];

		for (let i = 0; i < tries.length; i++) {
			const rest: number[] = [];

			for (let j = 0; j < tries[i].length; j++) {
				const signature = tries[i][j];
				// One with such a parameter lists itself, whose ever it is.
				const known = this.#candidates.get(signature);
				const special =
					known !== undefined &&
					known.length === 1 &&
					known[0] === signature;

				// The declaration tried them in another order than this.
				if (special && rest.length > 0) {
					return null;
				}

				(special ? front : rest).push(signature);
			}

			back = rest.concat(back);
		}

		return front.concat(back);
	}

	/**
	 * Whether a parameter's type may be one written as a literal: a
	 * literal, `null`, or a union with either in it, as an optional
	 * parameter's is.
	 * @param type The parameter's type ID.
	 * @returns `true` when it may be.
	 */
	#isLiteralTyped(type: number): boolean {
		const builder = this.#builder;
		const literal =
			TYF_STRING_LITERAL |
			TYF_NUMBER_LITERAL |
			TYF_BOOLEAN_LITERAL |
			TYF_BIGINT_LITERAL |
			TYF_NULL;
		const flags = builder.typeField(type, TY_FLAGS);

		if ((flags & literal) !== 0) {
			return true;
		}

		if ((flags & TYF_UNION) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);

			for (let i = 0; i < builder.poolCount(pool); i++) {
				if (
					(builder.typeField(builder.poolItem(pool, i), TY_FLAGS) &
						literal) !==
					0
				) {
					return true;
				}
			}
		}

		return false;
	}

	/**
	 * What a global names that is no class and no interface, where a
	 * script given declares it: the type an alias stands for, or an enum.
	 * @param name The global's name.
	 * @returns The type ID, `TYPE_NONE` when no one script declares such
	 *      a type, or the alias takes type arguments.
	 */
	#globalAliased(name: string): number {
		const types = this.#globalNamed(name)?.types;

		if (types === undefined || types.length !== 1) {
			return TYPE_NONE;
		}

		const source = types[0];
		const reader = source.types.reader;
		const entry = source.types.exportOf(name);
		const declared = reader.exportField(entry, EX_TYPE);

		return declared === TYPE_NONE ||
			reader.exportField(entry, EX_PARAMETERS) !== 0 ||
			(reader.typeField(declared, TY_SHAPE) & TYS_NAMESPACE) !== 0
			? TYPE_NONE
			: this.#importType(source, declared, FOREIGN_DEPTH);
	}

	/**
	 * What type arguments make of a global alias a script given
	 * declares: `Many<string>`, for `type Many<T> = T[]`, is `string[]`.
	 * @param name The global's name.
	 * @param args The type arguments' type IDs, at least one.
	 * @param node The `TSTypeReference` node's index.
	 * @returns The type ID, `TYPE_NONE` when no one script declares an
	 *      alias of that name that takes type arguments.
	 */
	#globalApplied(name: string, args: number[], node: number): number {
		const types = this.#globalNamed(name)?.types;

		if (types === undefined || types.length !== 1) {
			return TYPE_NONE;
		}

		const source = types[0];
		const reader = source.types.reader;
		const entry = source.types.exportOf(name);
		const parameters = reader.exportField(entry, EX_PARAMETERS);

		return parameters === 0
			? TYPE_NONE
			: this.#foreignQualified(
					source,
					reader.exportField(entry, EX_TYPE),
					[name],
					1,
					args,
					node,
					parameters,
				);
	}

	/**
	 * A member read through a reference to a type another buffer declares:
	 * `get` on a `Map<string, number>`. The member is found in that
	 * buffer, among the type's own members or its bases', brought into
	 * this one, and rewritten for the reference's type arguments.
	 * @param reference The reference's type ID.
	 * @param symbol Our symbol ID for the name it references.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The member's type ID, `TYPE_NONE` when the buffer is out of
	 *      reach or says nothing of such a member.
	 */
	#foreignReferenceMember(
		reference: number,
		symbol: number,
		name: string,
		depth: number,
	): number {
		const source = this.#sourceOf(symbol);
		const builder = this.#builder;

		if (source === null) {
			/*
			 * A global several scripts declare: its member, in terms of
			 * the first declaration's type parameters, for the
			 * reference's type arguments.
			 */
			const parts = this.#mergedGlobal(symbol);

			if (parts.length === 0) {
				return TYPE_NONE;
			}

			const global = builder.stringAt(
				builder.symbolField(symbol, SY_NAME),
			);
			const member = this.#mergedGlobalMember(
				parts,
				global,
				name,
				depth,
				parts[0],
			);

			return member < TYPE_INTRINSIC_COUNT
				? member
				: this.#applyForeign(
						parts[0],
						this.#foreignDeclared(parts[0], global),
						builder.typeField(reference, TY_DATA0),
						member,
					);
		}

		const declared =
			this.#hiddenDeclared.get(symbol) ??
			this.#foreignDeclared(
				source,
				builder.stringAt(builder.symbolField(symbol, SY_NAME)),
			);

		if (declared === TYPE_NONE) {
			return TYPE_NONE;
		}

		const found = this.#foreignMember(source, declared, name, depth);

		if (found < TYPE_INTRINSIC_COUNT) {
			return found;
		}

		let memo = this.#appliedMemo.get(reference);
		const known = memo?.get(found);

		if (known !== undefined) {
			return known;
		}

		const type = this.#applyForeign(
			source,
			declared,
			builder.typeField(reference, TY_DATA0),
			found,
		);

		if (memo === undefined) {
			memo = new Map();
			this.#appliedMemo.set(reference, memo);
		}

		memo.set(found, type);

		return type;
	}

	/**
	 * The class or interface a name declares in another buffer.
	 * @param source The buffer.
	 * @param name The name the buffer exports.
	 * @returns The type ID in that buffer, `TYPE_NONE` when the name is not
	 *      exported or declares something else: an alias, an enum.
	 */
	#foreignDeclared(source: ForeignSource, name: string): number {
		const reader = source.types.reader;
		const entry = source.types.exportOf(name);

		if (entry === -1) {
			return TYPE_NONE;
		}

		const declared = reader.exportField(entry, EX_TYPE);
		const shape =
			declared === TYPE_NONE ? 0 : reader.typeField(declared, TY_SHAPE);

		return (shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
			(shape & TYS_REFERENCE) === 0
			? declared
			: TYPE_NONE;
	}

	/**
	 * The type of a member of a class or interface another buffer holds,
	 * brought into this one. It still mentions the declaration's own type
	 * parameters; a member found in a base has had the base's replaced by
	 * the arguments the declaration extends it with.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID in this buffer, `TYPE_NONE` when no member of
	 *      that name is in reach.
	 */
	#foreignMember(
		source: ForeignSource,
		declared: number,
		name: string,
		depth: number,
	): number {
		const parts = this.#mergedParts(source, declared);

		if (parts.length === 0) {
			// What a script adds to the library's interface comes first.
			if (source === this.#library && this.#globals.length !== 0) {
				const added = this.#addedMember(source, declared, name, depth);

				if (added !== undefined) {
					return added;
				}
			}

			// And what another buffer of a module adds to its interface.
			if (this.#moduleParts.size !== 0) {
				const added = this.#moduleAddedMember(
					source,
					declared,
					name,
					depth,
				);

				if (added !== undefined) {
					return added;
				}
			}

			const holder = this.#memberHolder(source, declared, name);

			return holder === TYPE_NONE
				? this.#sharedMethods(source, declared, name, depth)
				: this.#partMember(source, holder, name, depth);
		}

		const reader = source.types.reader;

		return this.#mergedGlobalMember(
			parts,
			reader.string(
				reader.symbolField(
					reader.typeField(declared, TY_SYMBOL) - 1,
					SY_NAME,
				),
			),
			name,
			depth,
			source,
		);
	}

	/**
	 * The buffers given as globals that add to an interface of the
	 * standard library: `interface Array<T> { last(): T }` in a script.
	 * @param library The library's buffer.
	 * @param declared The interface's type ID in it.
	 * @returns The buffers that declare an interface of that name.
	 */
	#addedTo(library: ForeignSource, declared: number): ForeignSource[] {
		let parts = this.#libraryAdded.get(declared);

		if (parts !== undefined) {
			return parts;
		}

		const reader = library.types.reader;
		const symbol = reader.typeField(declared, TY_SYMBOL);

		parts = NO_SOURCES;

		if (symbol !== 0) {
			const name = reader.string(reader.symbolField(symbol - 1, SY_NAME));

			// A type inside a namespace is no global of that name.
			if (this.#foreignDeclared(library, name) === declared) {
				const found: ForeignSource[] = [];

				for (let i = 0; i < this.#globals.length; i++) {
					const part = this.#globals[i];
					const added = this.#foreignDeclared(part, name);

					if (
						added !== TYPE_NONE &&
						(part.types.reader.typeField(added, TY_SHAPE) &
							TYS_CLASS) ===
							0
					) {
						found.push(part);
					}
				}

				if (found.length !== 0) {
					parts = found;
				}
			}
		}

		this.#libraryAdded.set(declared, parts);

		return parts;
	}

	/**
	 * The names of the type parameters a class or interface another
	 * buffer holds is declared with.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @returns The names, `null` where two declarations in that buffer
	 *      write different ones.
	 */
	#parameterNames(source: ForeignSource, declared: number): string[] | null {
		const reader = source.types.reader;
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
	 * The type of a member a script adds to an interface of the standard
	 * library. The declarations merge, so a member one script alone
	 * declares is that script's, and one that two declare, or one the
	 * library's own declaration has too, is an overload or a repeat and
	 * is not read.
	 * @param library The library's buffer.
	 * @param declared The interface's type ID in it.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID in this buffer, in terms of the library's type
	 *      parameters; `TYPE_NONE` for a member that is added and not
	 *      read, and `undefined` for one no script adds.
	 */
	#addedMember(
		library: ForeignSource,
		declared: number,
		name: string,
		depth: number,
	): number | undefined {
		const parts = this.#addedTo(library, declared);

		if (parts.length === 0) {
			return undefined;
		}

		const reader = library.types.reader;
		const global = reader.string(
			reader.symbolField(
				reader.typeField(declared, TY_SYMBOL) - 1,
				SY_NAME,
			),
		);
		const owners: ForeignSource[] = [];

		for (let i = 0; i < parts.length; i++) {
			if (
				parts[i].types.memberOf(
					this.#foreignDeclared(parts[i], global),
					name,
				) !== -1
			) {
				owners.push(parts[i]);
			}
		}

		if (owners.length === 0) {
			return undefined;
		}

		const ours = this.#parameterNames(library, declared);
		const found: number[] = [];

		// The library's own comes first: it is declared first.
		if (library.types.memberOf(declared, name) !== -1) {
			found.push(this.#partMember(library, declared, name, depth));
		}

		for (let i = 0; i < owners.length; i++) {
			const added = this.#foreignDeclared(owners[i], global);
			const theirs = this.#parameterNames(owners[i], added);

			// The checker merges only declarations that write one list.
			if (
				theirs === null ||
				ours === null ||
				theirs.length !== ours.length ||
				theirs.some((text, at) => text !== ours[at])
			) {
				return TYPE_NONE;
			}

			found.push(
				this.#reparametered(
					owners[i],
					library,
					global,
					this.#partMember(owners[i], added, name, depth),
				),
			);
		}

		// Two that declare it declare overloads of one method, or nothing.
		return found.length === 1 ? found[0] : this.#joinedOverloads(found);
	}

	/**
	 * The type parameters of a class or interface another buffer holds,
	 * brought into this one.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @returns The type IDs in this buffer: those of each declaration in
	 *      turn, each as many as the first.
	 */
	#importedParameters(source: ForeignSource, declared: number): number[] {
		const reader = source.types.reader;
		const run = reader.listItems(reader.typeParameters(declared));
		const parameters: number[] = [];

		for (let i = 1; i < run.length; i++) {
			parameters.push(this.#importType(source, run[i], FOREIGN_DEPTH));
		}

		return parameters;
	}

	/**
	 * Rewrites a type read from one declaration of a generic global for
	 * another's type parameters: each script's `T` of `Box<T>` is a
	 * record of its own buffer, and they are one parameter by position.
	 * @param owner The buffer the type was read from.
	 * @param toward The buffer whose type parameters it is to mention.
	 * @param global The global's name.
	 * @param found The type ID, in this buffer, to rewrite.
	 * @returns The type ID.
	 */
	#reparametered(
		owner: ForeignSource,
		toward: ForeignSource,
		global: string,
		found: number,
	): number {
		if (owner === toward || found < TYPE_INTRINSIC_COUNT) {
			return found;
		}

		const from = this.#importedParameters(
			owner,
			this.#foreignDeclared(owner, global),
		);

		if (from.length === 0) {
			return found;
		}

		const reader = toward.types.reader;
		const declared = this.#foreignDeclared(toward, global);
		const arity = reader.listItems(reader.typeParameters(declared))[0];
		const parameters = this.#importedParameters(toward, declared);
		const to: number[] = [];

		for (let i = 0; i < from.length; i++) {
			to.push(parameters[i % arity]);
		}

		return this.#instantiate(found, from, to, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * The type of a member of a global class or interface several
	 * scripts declare. A member one declaration has is that
	 * declaration's. One that two have is an overload of the other, or
	 * the same property written twice, and is not read. One that none
	 * has is a base's, read where every declaration that inherits it
	 * inherits the same type.
	 * @param parts The buffers that declare the global between them.
	 * @param global The global's name.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @param toward The one of them whose type parameters the type is to
	 *      mention.
	 * @returns The type ID in this buffer, `TYPE_NONE` when no member of
	 *      that name is in reach or its type is not known.
	 */
	#mergedGlobalMember(
		parts: ForeignSource[],
		global: string,
		name: string,
		depth: number,
		toward: ForeignSource,
	): number {
		const owned: number[] = [];

		for (let i = 0; i < parts.length; i++) {
			const declared = this.#foreignDeclared(parts[i], global);

			if (parts[i].types.memberOf(declared, name) !== -1) {
				// A class's method and an interface's are not read as one.
				if (
					owned.length !== 0 &&
					(parts[0].types.reader.typeField(
						this.#foreignDeclared(parts[0], global),
						TY_SHAPE,
					) &
						TYS_CLASS) !==
						0
				) {
					return TYPE_NONE;
				}

				owned.push(
					this.#reparametered(
						parts[i],
						toward,
						global,
						this.#partMember(parts[i], declared, name, depth),
					),
				);
			}
		}

		if (owned.length !== 0) {
			// Two that declare it declare overloads of one method, or nothing.
			return owned.length === 1 ? owned[0] : this.#joinedOverloads(owned);
		}

		let found = TYPE_NONE;

		for (let i = 0; i < parts.length; i++) {
			const inherited = this.#reparametered(
				parts[i],
				toward,
				global,
				this.#partMember(
					parts[i],
					this.#foreignDeclared(parts[i], global),
					name,
					depth,
				),
			);

			if (inherited === TYPE_NONE) {
				continue;
			}

			if (found !== TYPE_NONE && found !== inherited) {
				return TYPE_NONE;
			}

			found = inherited;
		}

		return found;
	}

	/**
	 * The type of a member of one declaration of a class or interface
	 * another buffer holds: `#foreignMember()`, for a record that is the
	 * whole of its type or one part of it.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns The type ID in this buffer, `TYPE_NONE` when no member of
	 *      that name is in reach.
	 */
	#partMember(
		source: ForeignSource,
		declared: number,
		name: string,
		depth: number,
	): number {
		if (depth === 0) {
			return TYPE_NONE;
		}

		const reader = source.types.reader;
		const member = source.types.memberOf(declared, name);

		if (member !== -1) {
			if (name === this.#markedName) {
				this.#memberMarks |=
					(reader.memberField(member, TM_FLAGS) & TMF_DEPRECATED) !==
					0
						? MARK_DEPRECATED
						: MARK_PLAIN;
			}

			const type = this.#importType(
				source,
				reader.memberField(member, TM_TYPE),
				FOREIGN_DEPTH,
			);

			// An optional member may be absent, as one read locally may.
			return type !== TYPE_NONE &&
				(reader.memberField(member, TM_FLAGS) & TMF_OPTIONAL) !== 0
				? this.#union([type, TYPE_UNDEFINED], 0)
				: type;
		}

		const bases = reader.listItems(reader.typeField(declared, TY_DATA0));

		for (let i = 0; i < bases.length; i++) {
			let base = bases[i];
			let args = 0;

			// A base named with type arguments is a reference to follow.
			if ((reader.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0) {
				const symbol = reader.typeField(base, TY_SYMBOL) - 1;
				const target = reader.symbolField(symbol, SY_TARGET);

				// One the buffer copied from a third file is found by its symbol.
				args = reader.typeField(base, TY_DATA0);
				base =
					target === 0
						? Math.max(source.types.recordOf(symbol), TYPE_NONE)
						: reader.declaredType(target - 1);
			}

			if (
				base === TYPE_NONE ||
				(reader.typeField(base, TY_SHAPE) &
					(TYS_CLASS | TYS_INTERFACE)) ===
					0 ||
				(reader.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0
			) {
				continue;
			}

			const found = this.#foreignMember(source, base, name, depth - 1);

			if (found === TYPE_NONE) {
				continue;
			}

			if (found < TYPE_INTRINSIC_COUNT) {
				return found;
			}

			const written = reader.listItems(args);
			const local: number[] = [];

			for (let j = 0; j < written.length; j++) {
				local.push(this.#importType(source, written[j], FOREIGN_DEPTH));
			}

			return this.#applyForeign(
				source,
				base,
				local.length === 0 ? 0 : this.#builder.poolList(local),
				found,
			);
		}

		return TYPE_NONE;
	}

	/**
	 * Rewrites a type read from a generic class or interface in another
	 * buffer for the type arguments it is referenced with: each of the
	 * declaration's type parameters gives way to the argument at its
	 * position, or to its default.
	 * @param source The buffer.
	 * @param declared The class's or interface's type ID in that buffer.
	 * @param args The pool handle, in this buffer, of the arguments.
	 * @param found The type ID, in this buffer, to rewrite.
	 * @returns The type ID, `TYPE_NONE` when the type mentions a parameter
	 *      nothing gives a value.
	 */
	#applyForeign(
		source: ForeignSource,
		declared: number,
		args: number,
		found: number,
	): number {
		const builder = this.#builder;
		const reader = source.types.reader;
		const run = reader.listItems(reader.typeParameters(declared));

		if (run.length === 0) {
			return found;
		}

		const given = args === 0 ? 0 : builder.poolCount(args);
		const from: number[] = [];
		const to: number[] = [];

		// One group for each declaration, each as many as the first.
		for (let i = 1; i < run.length; i++) {
			const at = (i - 1) % run[0];
			const parameter = this.#importType(source, run[i], FOREIGN_DEPTH);
			let value = TYPE_NONE;

			if (at < given) {
				value = builder.poolItem(args, at);
			} else if (parameter !== TYPE_NONE) {
				// A default may name a parameter before it: `U = T`.
				value = this.#instantiate(
					builder.typeField(parameter, TY_DATA1),
					from,
					to,
					MEMBER_LOOKUP_DEPTH,
				);
			}

			from.push(parameter);
			to.push(value);
		}

		return this.#instantiate(found, from, to, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * Brings a type from another buffer into this one. What a record holds
	 * is copied; what it only names stays a name — a reference to a class
	 * or an interface becomes a reference here, to be followed back into
	 * the other buffer when a member of it is read — so a type costs what
	 * is read of it and no more.
	 *
	 * A record is brought in once. Nothing brought in has a node: every
	 * question the walk would put to the syntax tree is answered from the
	 * record itself, or not at all.
	 * @param source The buffer.
	 * @param id The type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer, `TYPE_NONE` for none or for a
	 *      type nested deeper than is followed.
	 */
	#importType(source: ForeignSource, id: number, depth: number): number {
		if (id < TYPE_INTRINSIC_COUNT) {
			return id;
		}

		const known = source.known.get(id);

		if (known !== undefined) {
			return known;
		}

		if (depth === 0) {
			return TYPE_NONE;
		}

		const type = this.#importUnknown(source, id, depth);

		if (!source.known.has(id)) {
			source.known.set(id, type);
		}

		return type;
	}

	/**
	 * Brings in a type that has not been brought in before.
	 * @param source The buffer.
	 * @param id The type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer.
	 */
	#importUnknown(source: ForeignSource, id: number, depth: number): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const flags = reader.typeField(id, TY_FLAGS);
		const shape = reader.typeField(id, TY_SHAPE);

		if (flags === TYF_TYPE_PARAMETER) {
			return this.#importParameter(source, id, depth);
		}

		if ((shape & TYS_PREDICATE) !== 0) {
			const asserted = this.#importType(
				source,
				reader.typeField(id, TY_DATA1),
				depth - 1,
			);

			return builder.addType(
				flags,
				shape,
				0,
				reader.typeField(id, TY_DATA0),
				asserted,
				0,
				0,
				0,
			);
		}

		if (flags === TYF_ENUM) {
			return this.#importEnum(source, id);
		}

		// A member is brought in with its enum, which holds them all.
		if ((flags & TYF_ENUM_LITERAL) !== 0) {
			this.#importType(source, reader.typeField(id, TY_DATA1), depth);

			return source.known.get(id) ?? this.#opaque();
		}

		if ((flags & (TYF_UNION | TYF_INTERSECTION)) !== 0) {
			const parts = this.#importList(
				source,
				reader.typeField(id, TY_DATA0),
				depth,
			);

			if (parts.includes(TYPE_NONE)) {
				return this.#opaque();
			}

			return (flags & TYF_UNION) !== 0
				? this.#union(parts, 0)
				: this.#intersection(parts, 0, false);
		}

		switch (flags) {
			case TYF_STRING_LITERAL:
			case TYF_NUMBER_LITERAL:
			case TYF_BIGINT_LITERAL:
				return builder.internType(
					flags,
					0,
					0,
					builder.intern(
						reader.string(reader.typeField(id, TY_DATA0)),
					),
					0,
				);

			case TYF_TEMPLATE_LITERAL: {
				const texts = reader.listItems(reader.typeField(id, TY_DATA0));
				const spellings: number[] = [];

				for (let i = 0; i < texts.length; i++) {
					spellings.push(builder.intern(reader.string(texts[i])));
				}

				const holes = this.#importList(
					source,
					reader.typeField(id, TY_DATA1),
					depth,
				);

				return builder.internType(
					flags,
					0,
					0,
					builder.poolList(spellings),
					holes.length === 0 ? 0 : builder.poolList(holes),
				);
			}

			case TYF_OBJECT:
				break;

			default:
				return this.#opaque();
		}

		if ((shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0) {
			return (shape & TYS_REFERENCE) !== 0
				? this.#importName(source, id, depth)
				: this.#opaque();
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			return this.#importReference(source, id, depth);
		}

		// A class or an interface met bare is named, as a reference is.
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			return reader.typeField(id, TY_SYMBOL) === 0
				? this.#opaque()
				: this.#importName(source, id, depth, id);
		}

		if ((shape & TYS_TUPLE) !== 0) {
			const elements = this.#importList(
				source,
				reader.typeField(id, TY_DATA0),
				depth,
			);
			const markers = reader.listItems(reader.typeField(id, TY_DATA1));

			// Written out in full, so that no reader looks for a node.
			while (markers.length < elements.length) {
				markers.push(TUPLE_ELEMENT_FIXED);
			}

			return builder.addType(
				TYF_OBJECT,
				shape,
				0,
				builder.poolList(elements),
				builder.poolList(markers),
				0,
				0,
				0,
			);
		}

		if ((shape & TYS_CONSTRUCTOR) !== 0) {
			return this.#importConstructor(source, id, depth);
		}

		if ((shape & TYS_FUNCTION) !== 0) {
			return this.#importFunction(source, id, depth);
		}

		if ((shape & TYS_NAMESPACE) !== 0) {
			return this.#importEnumObject(source, id, depth);
		}

		return (shape & TYS_ANONYMOUS) !== 0
			? this.#importObject(source, id, depth)
			: this.#opaque();
	}

	/**
	 * Brings in an enum: the type, and with it the type of every member.
	 * Two members that share a type in the other buffer, which is how it
	 * says they share a value, share one here.
	 *
	 * What a buffer says of a member is its name, whether it is a string
	 * or a number, and whether its value was computed or left unsettled,
	 * but not the value. So a member is classified here as it was where it
	 * is declared, and no member is known to differ in value from another.
	 * @param source The buffer.
	 * @param id The enum type's ID in that buffer.
	 * @returns The type ID in this buffer.
	 */
	#importEnum(source: ForeignSource, id: number): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const symbol = reader.typeField(id, TY_SYMBOL) - 1;
		const text = reader.string(reader.symbolField(symbol, SY_NAME));
		const name = builder.intern(text);
		const origin = reader.symbolField(symbol, SY_ORIGIN);
		const entry = origin === TYO_LOCAL ? source.types.exportOf(text) : -1;
		let named: number;

		// The name the buffer exports it under, or a symbol of its own.
		if (entry !== -1 && reader.exportField(entry, EX_TYPE) === id) {
			named = builder.internSymbol(
				name,
				source.origin,
				source.specifier,
				0,
				0,
			);
		} else if (origin === TYO_LOCAL) {
			named = builder.addSymbol(name, source.origin, source.specifier);
		} else {
			named = builder.addSymbol(name, origin, 0);
		}

		const made = builder.addType(TYF_ENUM, 0, named + 1, 0, 0, 0, 0, 0);

		source.known.set(id, made);

		const first = reader.typeField(id, TY_MEMBER_FIRST);
		const count = reader.typeField(id, TY_MEMBER_COUNT);
		const types: number[] = [];

		for (let i = 0; i < count; i++) {
			const member = reader.memberField(first + i, TM_TYPE);
			let local = source.known.get(member);

			if (local === undefined) {
				const flags = reader.typeField(member, TY_FLAGS);

				local = builder.internType(
					flags,
					0,
					named + 1,
					builder.intern(
						reader.string(reader.typeField(member, TY_DATA0)),
					),
					made,
				);
				source.known.set(member, local);
			}

			const said = reader.memberField(first + i, TM_FLAGS);

			if ((said & TMF_ENUM_COMPUTED) !== 0) {
				this.#computedEnumMembers.add(local);
			}

			if ((said & TMF_ENUM_UNSETTLED) !== 0) {
				this.#unknownEnumMembers.add(local);
			}

			types.push(local);
		}

		let run = 0;

		for (let i = 0; i < count; i++) {
			const member = builder.addMember(
				builder.intern(
					reader.string(reader.memberField(first + i, TM_NAME)),
				),
				types[i],
				reader.memberField(first + i, TM_FLAGS),
				0,
			);

			if (i === 0) {
				run = member;
			}
		}

		builder.patchType(made, TY_MEMBER_FIRST, run);
		builder.patchType(made, TY_MEMBER_COUNT, count);

		return made;
	}

	/**
	 * Brings in what an enum's name is as a value: the object whose
	 * properties are the members. It shares the enum type's member run, as
	 * the two do where the enum is declared.
	 * @param source The buffer.
	 * @param id The object's type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer; a type that claims nothing for
	 *      an object that is no enum's, or an enum with no members.
	 */
	#importEnumObject(
		source: ForeignSource,
		id: number,
		depth: number,
	): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const member =
			reader.typeField(id, TY_MEMBER_COUNT) === 0
				? TYPE_NONE
				: reader.memberField(
						reader.typeField(id, TY_MEMBER_FIRST),
						TM_TYPE,
					);

		if (member === TYPE_NONE) {
			return this.#opaque();
		}

		// A namespace's: the values it exports, as an object's members.
		if ((reader.typeField(member, TY_FLAGS) & TYF_ENUM_LITERAL) === 0) {
			return this.#importObject(source, id, depth);
		}

		const made = this.#importType(
			source,
			reader.typeField(member, TY_DATA1),
			depth,
		);

		if (made === TYPE_NONE) {
			return this.#opaque();
		}

		const object = builder.addType(
			TYF_OBJECT,
			TYS_NAMESPACE,
			builder.typeField(made, TY_SYMBOL),
			0,
			0,
			builder.typeField(made, TY_MEMBER_FIRST),
			builder.typeField(made, TY_MEMBER_COUNT),
			0,
		);

		// What a namespace merged with the enum adds comes after its members.
		this.#importMerged(
			source,
			id,
			object,
			reader.typeField(
				reader.typeField(member, TY_DATA1),
				TY_MEMBER_COUNT,
			),
			depth,
		);

		return object;
	}

	/**
	 * Brings in the members a merged namespace added to a function or an
	 * enum's object, after the members the type brought in already has.
	 * @param source The buffer.
	 * @param id The type's ID in that buffer.
	 * @param made The type's ID in this buffer.
	 * @param from How many of its members in that buffer are its own.
	 * @param depth How many types inside one another remain to follow.
	 * @returns Nothing.
	 */
	#importMerged(
		source: ForeignSource,
		id: number,
		made: number,
		from: number,
		depth: number,
	): void {
		const reader = source.types.reader;
		const builder = this.#builder;
		const first = reader.typeField(id, TY_MEMBER_FIRST);
		const count = reader.typeField(id, TY_MEMBER_COUNT);

		if (count <= from) {
			return;
		}

		// Every member's type first, so that the run is contiguous.
		const types: number[] = [];

		for (let i = from; i < count; i++) {
			types.push(
				this.#importType(
					source,
					reader.memberField(first + i, TM_TYPE),
					depth - 1,
				),
			);
		}

		const ownFirst = builder.typeField(made, TY_MEMBER_FIRST);
		const ownCount = builder.typeField(made, TY_MEMBER_COUNT);
		const run = builder.memberCount;

		for (let i = 0; i < ownCount; i++) {
			builder.addMember(
				builder.memberField(ownFirst + i, TM_NAME),
				builder.memberField(ownFirst + i, TM_TYPE),
				builder.memberField(ownFirst + i, TM_FLAGS),
				builder.memberField(ownFirst + i, TM_NODE),
			);
		}

		for (let i = from; i < count; i++) {
			builder.addMember(
				builder.intern(
					reader.string(reader.memberField(first + i, TM_NAME)),
				),
				types[i - from],
				reader.memberField(first + i, TM_FLAGS),
				0,
			);
		}

		builder.patchType(made, TY_MEMBER_FIRST, run);
		builder.patchType(made, TY_MEMBER_COUNT, ownCount + count - from);
	}

	/**
	 * A type that claims nothing, standing for one in another buffer that
	 * is not brought in: a conditional type, a constructor.
	 * @returns The type ID.
	 */
	#opaque(): number {
		return this.#builder.internType(TYF_UNKNOWN, TYS_DEFERRED, 0, 0, 0);
	}

	/**
	 * Brings in each type of a pooled list.
	 * @param source The buffer.
	 * @param pool The pool handle in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type IDs in this buffer, in order.
	 */
	#importList(source: ForeignSource, pool: number, depth: number): number[] {
		const items = source.types.reader.listItems(pool);

		for (let i = 0; i < items.length; i++) {
			items[i] = this.#importType(source, items[i], depth - 1);
		}

		return items;
	}

	/**
	 * Brings in a type parameter. The record is made before its constraint
	 * and default are, since either may mention it. A parameter named
	 * `this` is the `this` type of its class or interface, and joins the
	 * ones a member read replaces with the type it was read through.
	 * @param source The buffer.
	 * @param id The type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer.
	 */
	#importParameter(source: ForeignSource, id: number, depth: number): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const name = reader.string(
			reader.symbolField(reader.typeField(id, TY_SYMBOL) - 1, SY_NAME),
		);
		const made = builder.addType(
			TYF_TYPE_PARAMETER,
			0,
			builder.internSymbol(builder.intern(name), TYO_LOCAL, 0, 0, 0) + 1,
			TYPE_NONE,
			TYPE_NONE,
			0,
			0,
			0,
		);

		source.known.set(id, made);

		if (name === "this") {
			this.#thisTypes.push(made);

			return made;
		}

		builder.patchType(
			made,
			TY_DATA0,
			this.#importType(source, reader.typeField(id, TY_DATA0), depth - 1),
		);
		builder.patchType(
			made,
			TY_DATA1,
			this.#importType(source, reader.typeField(id, TY_DATA1), depth - 1),
		);

		return made;
	}

	/**
	 * Brings in a reference. One to a class or an interface the buffer
	 * declares stays a reference; one to an alias is read through to what
	 * the alias names, with its type arguments already applied where the
	 * buffer applied them.
	 * @param source The buffer.
	 * @param id The reference's type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer.
	 */
	#importReference(source: ForeignSource, id: number, depth: number): number {
		const reader = source.types.reader;
		const symbol = reader.typeField(id, TY_SYMBOL) - 1;
		const target = reader.symbolField(symbol, SY_TARGET);

		const origin = reader.symbolField(symbol, SY_ORIGIN);

		/*
		 * A name the buffer read from a third file is followed when the
		 * buffer says what it is: an import binding declares what was
		 * brought in for it. One it declares nothing for stays a name.
		 */
		if (origin !== TYO_LOCAL) {
			const declared =
				(origin === TYO_FILE || origin === TYO_PACKAGE) && target !== 0
					? reader.declaredType(target - 1)
					: TYPE_NONE;

			if (
				(origin !== TYO_FILE && origin !== TYO_PACKAGE) ||
				(target !== 0 &&
					(declared === TYPE_NONE ||
						(reader.typeField(declared, TY_SHAPE) & TYS_FOREIGN) !==
							0))
			) {
				return this.#importName(source, id, depth);
			}
		}

		/*
		 * A name with no scope symbol behind it is one the buffer made for
		 * a class or an interface it copied from another file, and the
		 * record is found by that symbol.
		 */
		if (target === 0) {
			const record = source.types.recordOf(symbol);

			return record === -1
				? this.#importName(source, id, depth)
				: this.#importName(source, id, depth, record);
		}

		const declared = reader.declaredType(target - 1);
		const shape =
			declared === TYPE_NONE ? 0 : reader.typeField(declared, TY_SHAPE);

		if (
			(shape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
			(shape & TYS_REFERENCE) === 0
		) {
			return this.#importName(source, id, depth, declared);
		}

		/*
		 * The library's `Awaited<T>` is kept as its name, to be read
		 * once a call says what `T` is; the conditional type behind it
		 * is not brought in.
		 */
		if (
			source.origin === TYO_LIB &&
			reader.typeField(id, TY_DATA0) !== 0 &&
			reader.string(reader.symbolField(symbol, SY_NAME)) === "Awaited"
		) {
			return this.#importName(source, id, depth, declared);
		}

		// An alias: what it names, or what its arguments make of it. An
		// enum is read the same way, and is what its name names.
		const aliased =
			reader.typeField(id, TY_DATA0) === 0
				? declared
				: reader.typeField(id, TY_DATA1);

		// One that is not read through is still the name the buffer exports.
		return aliased === TYPE_NONE
			? this.#importName(source, id, depth, declared)
			: this.#importType(source, aliased, depth - 1);
	}

	/**
	 * Brings in a named type as a reference to its name: a class, an
	 * interface, or a name the buffer itself could not follow. A name the
	 * buffer declares is stamped with where the buffer is from; any other
	 * keeps the origin the buffer recorded.
	 * @param source The buffer.
	 * @param id The type ID in that buffer: a reference, or the class or
	 *      interface itself.
	 * @param depth How many types inside one another remain to follow.
	 * @param declared The class or interface the name declares in that
	 *      buffer, `TYPE_NONE` for a name that declares neither there.
	 * @returns The reference's type ID in this buffer.
	 */
	#importName(
		source: ForeignSource,
		id: number,
		depth: number,
		declared = TYPE_NONE,
	): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const symbol = reader.typeField(id, TY_SYMBOL) - 1;
		const name = reader.string(reader.symbolField(symbol, SY_NAME));
		const isReference =
			(reader.typeField(id, TY_SHAPE) & TYS_REFERENCE) !== 0;
		const declaredShape =
			declared === TYPE_NONE
				? TYS_REFERENCE
				: reader.typeField(declared, TY_SHAPE);
		const isRecord =
			(declaredShape & (TYS_CLASS | TYS_INTERFACE)) !== 0 &&
			(declaredShape & TYS_REFERENCE) === 0;

		/*
		 * In a re-export, a class or an interface is its copy: the record
		 * itself where it is named bare, and a reference to the copy's own
		 * symbol where it is given type arguments.
		 */
		if (this.#copying && isRecord) {
			const copy = this.#copyDeclared(
				source,
				declared,
				MEMBER_LOOKUP_DEPTH,
			);
			const copied = builder.typeField(copy, TY_SYMBOL);

			if (!isReference || reader.typeField(id, TY_DATA0) === 0) {
				return copy;
			}

			if (copied !== 0) {
				return builder.internType(
					reader.typeField(id, TY_FLAGS),
					TYS_REFERENCE |
						(reader.typeField(id, TY_SHAPE) &
							(TYS_ARRAY | TYS_READONLY)),
					copied,
					builder.poolList(
						this.#importList(
							source,
							reader.typeField(id, TY_DATA0),
							depth,
						),
					),
					0,
				);
			}
		}

		const args = isReference
			? this.#importList(source, reader.typeField(id, TY_DATA0), depth)
			: [];
		const origin = reader.symbolField(symbol, SY_ORIGIN);
		let named: number;
		let shape =
			TYS_REFERENCE |
			(isReference
				? reader.typeField(id, TY_SHAPE) &
					(TYS_ARRAY |
						TYS_READONLY |
						TYS_DEFERRED |
						TYS_UNRESOLVED |
						TYS_FOREIGN)
				: 0);

		if (origin === TYO_LOCAL || isRecord) {
			const entry = source.types.exportOf(name);

			/*
			 * A name is followed back into the buffer by looking it up
			 * among the exports. One that would find something else there,
			 * or nothing, is given a symbol of its own that remembers what
			 * it declares; one that declares nothing to follow is kept as
			 * a name that leads nowhere.
			 */
			if (
				entry !== -1 &&
				reader.exportField(entry, EX_TYPE) === declared
			) {
				named = builder.internSymbol(
					builder.intern(name),
					source.origin,
					source.specifier,
					0,
					0,
				);

				// The library's own arrays are arrays here.
				if (source.origin === TYO_LIB && name === "Array") {
					shape |= TYS_ARRAY;
				} else if (
					source.origin === TYO_LIB &&
					name === "ReadonlyArray"
				) {
					shape |= TYS_ARRAY | TYS_READONLY;
				}
			} else if (isRecord) {
				const known = source.hidden.get(declared);

				named =
					known ??
					builder.addSymbol(
						builder.intern(name),
						source.origin,
						source.specifier,
					);

				if (known === undefined) {
					source.hidden.set(declared, named);
					this.#hiddenDeclared.set(named, declared);

					if (source.part) {
						this.#partHidden.set(named, source);
					}

					if (source.origin === TYO_GLOBAL) {
						this.#globalHidden.set(named, source);
					}
				}
			} else {
				named = builder.internSymbol(
					builder.intern(name),
					TYO_GLOBAL,
					0,
					0,
					0,
				);
				shape |= TYS_UNRESOLVED;
			}
		} else if (origin !== TYO_FILE && origin !== TYO_PACKAGE) {
			named = builder.internSymbol(builder.intern(name), origin, 0, 0, 0);
		} else {
			/*
			 * A name an imported file read from a third: its specifier was
			 * written for that file and says nothing from this one, so the
			 * name keeps its origin and is never followed.
			 */
			const known = source.others.get(symbol);

			named = known ?? builder.addSymbol(builder.intern(name), origin, 0);

			if (known === undefined) {
				source.others.set(symbol, named);
			}
		}

		// A name that is not known for an object keeps the flags it had.
		return builder.internType(
			isReference ? reader.typeField(id, TY_FLAGS) : TYF_OBJECT,
			shape,
			named + 1,
			args.length === 0 ? 0 : builder.poolList(args),
			0,
		);
	}

	/**
	 * Brings in a function, or the signatures of an overloaded one. Its own
	 * type parameters are named in this buffer as they were in the other,
	 * which is where a call looks for them.
	 * @param source The buffer.
	 * @param id The function's type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer.
	 */
	#importFunction(source: ForeignSource, id: number, depth: number): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const parts = this.#importList(
			source,
			reader.typeField(id, TY_DATA0),
			depth,
		);
		const returns = this.#importType(
			source,
			reader.typeField(id, TY_DATA1),
			depth - 1,
		);
		const own = reader.listItems(reader.typeParameters(id));

		for (let i = 1; i < own.length; i++) {
			own[i] = this.#importType(source, own[i], depth - 1);
		}

		const made = builder.addType(
			TYF_OBJECT,
			reader.typeField(id, TY_SHAPE),
			0,
			builder.poolList(parts),
			returns,
			0,
			0,
			0,
		);

		if (own.length !== 0) {
			builder.setTypeParameters(made, builder.poolList(own));
		}

		const markers = reader.listItems(reader.parameterMarkers(id));

		if (markers.length !== 0) {
			builder.setParameterMarkers(made, builder.poolList(markers));
		}

		// The order its signatures are tried in, where the buffer says one.
		const order = reader.listItems(reader.callOrder(id));

		if (order.length !== 0) {
			for (let i = 0; i < order.length; i++) {
				// A signature with a parameter written as a literal: itself.
				order[i] =
					order[i] === id
						? made
						: this.#importType(source, order[i], depth - 1);
			}

			this.#candidates.set(made, order);
			builder.setCallOrder(made, builder.poolList(order));
		}

		this.#importMerged(source, id, made, 0, depth);

		return made;
	}

	/**
	 * Brings in a constructor: what a class is as a value, with its static
	 * members, or a type written `new () => T`. What it constructs is
	 * brought in as any type is, so a class's instances are named and
	 * followed when a member of one is read. The parameters of a class's
	 * own constructor are not in a buffer, and none are brought in.
	 * @param source The buffer.
	 * @param id The constructor's type ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer.
	 */
	#importConstructor(
		source: ForeignSource,
		id: number,
		depth: number,
	): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const made = builder.addType(
			TYF_OBJECT,
			reader.typeField(id, TY_SHAPE),
			0,
			0,
			TYPE_NONE,
			0,
			0,
			0,
		);

		source.known.set(id, made);

		const written = reader.typeField(id, TY_DATA0);
		const parameters = this.#importList(source, written, depth);
		const instance = this.#importType(
			source,
			reader.typeField(id, TY_DATA1),
			depth - 1,
		);

		/*
		 * The members to bring in: the constructor's own, then those of
		 * the constructor of each class the instance extends, nearest
		 * first, where no nearer one has the name. A static member is
		 * inherited, and none mentions a type parameter of its class.
		 */
		const members: number[] = [];
		const names = new Set<number>();
		let from = id;

		for (let i = 0; i < MEMBER_LOOKUP_DEPTH && from !== -1; i++) {
			const start = reader.typeField(from, TY_MEMBER_FIRST);
			const size = reader.typeField(from, TY_MEMBER_COUNT);

			for (let j = 0; j < size; j++) {
				const name = reader.memberField(start + j, TM_NAME);

				if (!names.has(name)) {
					names.add(name);
					members.push(start + j);
				}
			}

			from = this.#foreignBaseConstructor(source, from);
		}

		// Every member's type first, so that the run is contiguous.
		const types: number[] = [];

		for (let i = 0; i < members.length; i++) {
			types.push(
				this.#importType(
					source,
					reader.memberField(members[i], TM_TYPE),
					depth - 1,
				),
			);
		}

		let run = 0;

		for (let i = 0; i < members.length; i++) {
			const member = builder.addMember(
				builder.intern(
					reader.string(reader.memberField(members[i], TM_NAME)),
				),
				types[i],
				reader.memberField(members[i], TM_FLAGS),
				0,
			);

			if (i === 0) {
				run = member;
			}
		}

		// A class's constructor is named as the class is.
		if (reader.typeField(id, TY_SYMBOL) !== 0 && instance !== TYPE_NONE) {
			builder.patchType(
				made,
				TY_SYMBOL,
				builder.typeField(instance, TY_SYMBOL),
			);
		}

		if (written !== 0) {
			builder.patchType(made, TY_DATA0, builder.poolList(parameters));
		}

		builder.patchType(made, TY_DATA1, instance);
		builder.patchType(made, TY_MEMBER_FIRST, run);
		builder.patchType(made, TY_MEMBER_COUNT, members.length);

		return made;
	}

	/**
	 * The constructor of the class a class extends, in another buffer.
	 * @param source The buffer.
	 * @param constructor The extending class's constructor, a type ID in
	 *      that buffer.
	 * @returns The base class's constructor, a type ID in that buffer;
	 *      `-1` when the class extends none the buffer declares.
	 */
	#foreignBaseConstructor(
		source: ForeignSource,
		constructor: number,
	): number {
		const reader = source.types.reader;
		const instance = reader.typeField(constructor, TY_DATA1);

		if (
			instance === TYPE_NONE ||
			(reader.typeField(instance, TY_SHAPE) &
				(TYS_CLASS | TYS_REFERENCE)) !==
				TYS_CLASS
		) {
			return -1;
		}

		const bases = reader.listItems(reader.typeField(instance, TY_DATA0));

		if (bases.length === 0) {
			return -1;
		}

		let base = bases[0];

		// A base named with type arguments is a reference to follow.
		if ((reader.typeField(base, TY_SHAPE) & TYS_REFERENCE) !== 0) {
			const symbol = reader.typeField(base, TY_SYMBOL) - 1;
			const target = reader.symbolField(symbol, SY_TARGET);

			// One the buffer copied from a third file is found by its symbol.
			base =
				target === 0
					? Math.max(source.types.recordOf(symbol), TYPE_NONE)
					: reader.declaredType(target - 1);
		}

		return base === TYPE_NONE ? -1 : source.types.constructorOf(base);
	}

	/**
	 * A static member a class inherits from a base another file declares:
	 * one named by an import binding, or one found through a namespace,
	 * `extends ns.Point`, which is named by the record it declares.
	 * @param symbol Our symbol ID for the base's name.
	 * @param name The member's name.
	 * @param depth How many names remain to follow.
	 * @returns The type ID, `TYPE_NONE` when the base is no class of a
	 *      file whose buffer was given, or the class has no such member.
	 */
	#baseStatic(symbol: number, name: string, depth: number): number {
		const found = this.#importedStatic(symbol, name, depth);
		const source = found !== TYPE_NONE ? null : this.#sourceOf(symbol);

		if (source === null) {
			return found;
		}

		const builder = this.#builder;
		const declared =
			this.#hiddenDeclared.get(symbol) ??
			this.#foreignDeclared(
				source,
				builder.stringAt(builder.symbolField(symbol, SY_NAME)),
			);
		const constructor =
			declared === TYPE_NONE ? -1 : source.types.constructorOf(declared);

		return constructor === -1
			? TYPE_NONE
			: this.#memberType(
					this.#importType(source, constructor, FOREIGN_DEPTH),
					name,
					depth,
				);
	}

	/**
	 * A static member read off an imported class: `Point.origin`, for
	 * `import { Point } from "./file"`. The binding itself stays the
	 * name it is, which is what `new` and an annotation read; what the
	 * class has as a value is looked up when a member of it is asked for.
	 * @param symbol Our symbol ID for the import binding.
	 * @param name The member's name.
	 * @param depth How many names remain to follow.
	 * @returns The type ID, `TYPE_NONE` when the binding is no class of a
	 *      file whose buffer was given, or the class has no such member.
	 */
	#importedStatic(symbol: number, name: string, depth: number): number {
		const target = this.#builder.symbolField(symbol, SY_TARGET);
		const entry =
			target === 0 ? undefined : this.#importedEntries.get(target - 1);
		const source = entry === undefined ? null : this.#sourceOf(symbol);

		if (entry === undefined || source === null) {
			return TYPE_NONE;
		}

		const reader = source.types.reader;
		const value = reader.exportField(entry, EX_VALUE);

		if (
			value === TYPE_NONE ||
			(reader.typeField(value, TY_SHAPE) & TYS_CONSTRUCTOR) === 0
		) {
			return TYPE_NONE;
		}

		return this.#memberType(
			this.#importType(source, value, FOREIGN_DEPTH),
			name,
			depth,
		);
	}

	/**
	 * Brings in an object type with its members. The record is made before
	 * its members are, since a member may name the type it belongs to.
	 * @param source The buffer.
	 * @param id The object type's ID in that buffer.
	 * @param depth How many types inside one another remain to follow.
	 * @returns The type ID in this buffer.
	 */
	#importObject(source: ForeignSource, id: number, depth: number): number {
		const reader = source.types.reader;
		const builder = this.#builder;
		const first = reader.typeField(id, TY_MEMBER_FIRST);
		const count = reader.typeField(id, TY_MEMBER_COUNT);
		const made = builder.addType(
			TYF_OBJECT,
			reader.typeField(id, TY_SHAPE),
			0,
			0,
			0,
			0,
			0,
			0,
		);

		source.known.set(id, made);

		// Every member's type first, so that the run is contiguous.
		const types: number[] = [];

		for (let i = 0; i < count; i++) {
			types.push(
				this.#importType(
					source,
					reader.memberField(first + i, TM_TYPE),
					depth - 1,
				),
			);
		}

		let run = 0;

		for (let i = 0; i < count; i++) {
			const name = reader.memberField(first + i, TM_NAME);
			const flags = reader.memberField(first + i, TM_FLAGS);
			const member = builder.addMember(
				(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0
					? 0
					: builder.intern(reader.string(name)),
				types[i],
				flags,
				0,
			);

			if (i === 0) {
				run = member;
			}
		}

		builder.patchType(made, TY_MEMBER_FIRST, run);
		builder.patchType(made, TY_MEMBER_COUNT, count);
		this.#importSignatures(source, id, made, depth);
		this.#importExtra(source, id, made, depth, false);

		return made;
	}

	/**
	 * Brings in what an object type is called and constructed through.
	 * @param source The buffer.
	 * @param id The object type's ID in that buffer.
	 * @param made The type it was brought in as.
	 * @param depth How many types inside one another remain to follow.
	 * @returns Nothing.
	 */
	#importSignatures(
		source: ForeignSource,
		id: number,
		made: number,
		depth: number,
	): void {
		const reader = source.types.reader;
		const call = this.#importType(
			source,
			reader.callSignature(id),
			depth - 1,
		);
		const construct = this.#importType(
			source,
			reader.constructSignature(id),
			depth - 1,
		);

		if (call !== TYPE_NONE) {
			this.#builder.setCallSignature(made, call);
		}

		if (construct !== TYPE_NONE) {
			this.#builder.setConstructSignature(made, construct);
		}
	}

	/**
	 * Brings in what the member runs of a global's declarations leave
	 * out, as one list: each declaration's in the order the declarations
	 * are in. The list is whole where every declaration's is, and a
	 * declaration short of a member with no list of its own leaves it
	 * short.
	 * @param pieces Each buffer with the record's type ID in it.
	 * @param order The pieces' indexes, in the order they are declared.
	 * @param swaps For each piece, its type parameters and the copy's.
	 * @param made The copy.
	 * @param shape The copy's shape, as the first declaration has it.
	 * @param open Whether the copy leaves out more than the lists say.
	 * @returns Nothing.
	 */
	#importMergedExtra(
		pieces: [ForeignSource, number][],
		order: number[],
		swaps: number[][],
		made: number,
		shape: number,
		open: boolean,
	): void {
		const builder = this.#builder;
		const merged: number[] = [1];
		let whole = !open;

		for (let o = 0; o < order.length; o++) {
			const p = order[o];
			const piece = pieces[p][0];
			const reader = piece.types.reader;
			const extra = reader.listItems(reader.extraMembers(pieces[p][1]));

			if (extra.length === 0) {
				if (
					(reader.typeField(pieces[p][1], TY_SHAPE) & TYS_INEXACT) !==
					0
				) {
					whole = false;
				}

				continue;
			}

			if (extra[0] === 0) {
				whole = false;
			}

			const saved = piece.known;

			piece.known = piece.rewritten;

			for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
				const at = merged.length;
				const keyed = (extra[i + TM_FLAGS] & TMF_INDEX_KEYED) !== 0;

				for (let word = 0; word < MEMBER_WORDS; word++) {
					merged.push(extra[i + word]);
				}

				merged[at + TM_NAME] = keyed
					? this.#importType(
							piece,
							extra[i + TM_NAME],
							FOREIGN_DEPTH - 1,
						)
					: builder.intern(reader.string(extra[i + TM_NAME]));
				merged[at + TM_TYPE] = this.#instantiate(
					this.#importType(
						piece,
						extra[i + TM_TYPE],
						FOREIGN_DEPTH - 1,
					),
					swaps[p * 2],
					swaps[p * 2 + 1],
					MEMBER_LOOKUP_DEPTH,
				);
				merged[at + TM_NODE] = 0;

				// As `#importExtra()` leaves out what it cannot list.
				if (
					((merged[at + TM_FLAGS] & TMF_SYMBOL) !== 0 &&
						this.#isMadeName(merged[at + TM_NAME])) ||
					(keyed && merged[at + TM_NAME] === TYPE_NONE)
				) {
					whole = false;
					merged[at + TM_FLAGS] = 0;
				}
			}

			piece.known = saved;
		}

		if (merged.length === 1) {
			return;
		}

		merged[0] = whole ? 1 : 0;
		builder.setExtraMembers(made, builder.poolList(merged));
		builder.patchType(made, TY_SHAPE, shape | TYS_INEXACT);
	}

	/**
	 * Brings in what an object type's member run leaves out.
	 * @param source The buffer.
	 * @param id The object type's ID in that buffer.
	 * @param made The type it was brought in as.
	 * @param depth How many types inside one another remain to follow.
	 * @param open Whether the copy leaves out more than the list it was
	 *      made from says.
	 * @returns Nothing.
	 */
	#importExtra(
		source: ForeignSource,
		id: number,
		made: number,
		depth: number,
		open: boolean,
	): void {
		const reader = source.types.reader;
		const extra = reader.listItems(reader.extraMembers(id));

		if (extra.length === 0) {
			return;
		}

		const builder = this.#builder;

		if (open) {
			extra[0] = 0;
		}

		for (let i = 1; i < extra.length; i += MEMBER_WORDS) {
			const keyed = (extra[i + TM_FLAGS] & TMF_INDEX_KEYED) !== 0;

			extra[i + TM_NAME] = keyed
				? this.#importType(source, extra[i + TM_NAME], depth - 1)
				: builder.intern(reader.string(extra[i + TM_NAME]));
			extra[i + TM_TYPE] = this.#importType(
				source,
				extra[i + TM_TYPE],
				depth - 1,
			);
			extra[i + TM_NODE] = 0;

			/*
			 * A member under a symbol the other file made is under no
			 * symbol of this one, whatever this file calls its own,
			 * unless this file imports that very symbol under its name.
			 */
			if (
				(extra[i + TM_FLAGS] & TMF_SYMBOL) !== 0 &&
				this.#isMadeName(extra[i + TM_NAME]) &&
				!this.#sharesSymbol(source, extra[i + TM_NAME])
			) {
				extra[0] = 0;
				extra[i + TM_FLAGS] = 0;
			}

			// A key with no type here is a signature this cannot list.
			if (keyed && extra[i + TM_NAME] === TYPE_NONE) {
				extra[0] = 0;
				extra[i + TM_FLAGS] = 0;
			}
		}

		builder.setExtraMembers(made, builder.poolList(extra));
	}

	//-------------------------------------------------------------------------
	// Narrowing
	//-------------------------------------------------------------------------

	/**
	 * The type a read of a name has where the walk stands: the symbol's
	 * own, unless a test narrowed it. A narrowing holds up to the first
	 * write inside the code it covers, and the last one made for the name
	 * is the one in force.
	 * @param node The identifier node's index.
	 * @param symbol The scope symbol it resolves to.
	 * @returns The type ID.
	 */
	#narrowedType(node: number, symbol: number): number {
		const narrowed = this.#narrowed;

		for (let i = narrowed.length - 3; i >= 0; i -= 3) {
			if (narrowed[i] === symbol) {
				if (
					narrowed[i + 1] !== TYPE_NONE &&
					this.#reader.start(node) < narrowed[i + 2]
				) {
					return narrowed[i + 1];
				}

				break;
			}
		}

		return this.#builder.symbolType(symbol);
	}

	/**
	 * Types an expression that is tested, and works out what the test says
	 * of the names in it: `#whenTrue` and `#whenFalse` are left holding the
	 * guards — a scope symbol and the type a read of it has, in pairs — for
	 * where the expression held and where it did not.
	 *
	 * A guard only ever takes constituents out of a union, and only ones
	 * the checker takes out too, so a narrowed type is never narrower than
	 * the checker's. The tests read are a name on its own, `!`, `&&` and
	 * `||`, a name compared with `null` or `undefined`, and `typeof` of a
	 * name compared with a string.
	 * @param node The expression's node index.
	 * @returns The expression's type ID.
	 */
	#condition(node: number): number {
		const reader = this.#reader;
		const kind = reader.kind(node);

		if (kind === N_LogicalExpression) {
			return this.#expressLogical(node);
		}

		if (
			kind === N_UnaryExpression &&
			reader.field(node, NODE_B) === T_NOT
		) {
			this.#condition(reader.field(node, NODE_A));

			const whenTrue = this.#whenTrue;

			this.#whenTrue = this.#whenFalse;
			this.#whenFalse = whenTrue;
			this.#record(node, TYPE_BOOLEAN);

			return TYPE_BOOLEAN;
		}

		const type = this.#express(node);
		const inner = this.#unchained(node);
		const innerKind = reader.kind(inner);

		this.#whenTrue = NO_GUARDS;
		this.#whenFalse = NO_GUARDS;
		this.#testedAssigned = NO_GUARDS;

		if (kind === N_Identifier) {
			const symbol = this.#guarded(node, type);

			if (symbol !== -1) {
				this.#whenTrue = this.#guard(
					symbol,
					type,
					this.#narrowTruth(type, true),
				);
				this.#whenFalse = this.#guard(
					symbol,
					type,
					this.#narrowTruth(type, false),
				);
			}
		} else if (
			kind === N_ThisExpression ||
			kind === N_AssignmentExpression
		) {
			const key = this.#testedKey(node);

			if (key !== -1) {
				const held = this.#testedType;

				this.#whenTrue = this.#guard(
					key,
					held,
					this.#narrowTruth(held, true),
				);
				this.#whenFalse = this.#guard(
					key,
					held,
					this.#narrowTruth(held, false),
				);
			}
		} else if (innerKind === N_MemberExpression) {
			this.#testedMember(inner, TEST_TRUTH, 0, true);
		} else if (innerKind === N_CallExpression) {
			if (!this.#testedCall(inner, false)) {
				this.#testedPresence(inner, TEST_TRUTH, 0, true);
			}
		} else if (kind === N_BinaryExpression) {
			const operator = reader.field(node, NODE_C);

			if (operator >= T_EQ_EQ && operator <= T_NOT_EQ_EQ) {
				const left = reader.field(node, NODE_A);
				const right = reader.field(node, NODE_B);

				if (
					!this.#compared(left, right, operator) &&
					!this.#compared(right, left, operator) &&
					!this.#comparedUnit(left, right, operator)
				) {
					this.#comparedUnit(right, left, operator);
				}
			} else if (operator === T_instanceof) {
				this.#testedInstance(
					reader.field(node, NODE_A),
					reader.field(node, NODE_B),
				);
			} else if (operator === T_in) {
				this.#testedIn(
					reader.field(node, NODE_A),
					reader.field(node, NODE_B),
				);
			}
		}

		// An assignment tested was made whichever way the test went.
		if (this.#testedAssigned.length !== 0) {
			this.#whenTrue = joinGuards(this.#testedAssigned, this.#whenTrue);
			this.#whenFalse = joinGuards(this.#testedAssigned, this.#whenFalse);
			this.#testedAssigned = NO_GUARDS;
		}

		return type;
	}

	/**
	 * What an optional chain wraps: the chain's last link.
	 * @param node The node index.
	 * @returns The wrapped node for a `ChainExpression`, else the node.
	 */
	#unchained(node: number): number {
		return this.#reader.kind(node) === N_ChainExpression
			? this.#reader.field(node, NODE_A)
			: node;
	}

	/**
	 * What a chain's having run to its end says of it: everything a `?.`
	 * in it follows is neither `null` nor `undefined`.
	 * @param node The chain's last link.
	 * @returns The guards: one for each name or property read a `?.`
	 *      follows that loses something by it.
	 */
	#presentGuards(node: number): readonly number[] {
		const reader = this.#reader;
		const guards: number[] = [];
		let at = node;

		for (;;) {
			const kind = reader.kind(at);

			if (kind !== N_MemberExpression && kind !== N_CallExpression) {
				break;
			}

			const object = reader.field(at, NODE_A);

			if ((reader.flags(at) & NF_OPTIONAL) !== 0) {
				const key = this.#testedKey(object);

				if (key !== -1) {
					const type = this.#testedType;
					const present = this.#nonNullable(type);

					if (present !== type) {
						guards.push(key, present);
					}
				}
			}

			at = object;
		}

		return guards.length === 0 ? NO_GUARDS : guards;
	}

	/**
	 * Reads a test of a call at the end of an optional chain, which says
	 * nothing of what the call returned but may say the chain ran: sets
	 * `#whenTrue` and `#whenFalse` to what that says of the chain.
	 * @param call The `CallExpression` tested.
	 * @param test `TEST_TRUTH`, `TEST_KINDS`, or `TEST_UNIT`.
	 * @param operand What the test is about: see `#applyTest()`.
	 * @param positive Whether the test holding means true, of those
	 *      kinds, or equal, rather than the opposite.
	 * @returns `true` when the chain has a `?.` the test says something of.
	 */
	#testedPresence(
		call: number,
		test: number,
		operand: number,
		positive: boolean,
	): boolean {
		const present = this.#presentGuards(call);

		if (present.length === 0) {
			return false;
		}

		this.#whenTrue = this.#undefinedGoes(test, operand, positive)
			? NO_GUARDS
			: present;
		this.#whenFalse = this.#undefinedGoes(test, operand, !positive)
			? NO_GUARDS
			: present;

		return true;
	}

	/**
	 * Whether `undefined` goes a given way through a test: what an
	 * optional chain that stopped short would do, so a chain that went the
	 * other way ran to its end.
	 * @param test `TEST_TRUTH`, `TEST_KINDS`, or `TEST_UNIT`.
	 * @param operand What the test is about: see `#applyTest()`.
	 * @param holds Whether the value was true, of those kinds, or equal.
	 * @returns `true` when `undefined` goes that way.
	 */
	#undefinedGoes(test: number, operand: number, holds: boolean): boolean {
		if (test === TEST_TRUTH) {
			return !holds;
		}

		return test === TEST_KINDS
			? ((operand & TK_UNDEFINED) !== 0) === holds
			: (operand === TYPE_UNDEFINED) === holds;
	}

	/**
	 * The key a tested name or property read is narrowed by, with the type
	 * it has where it is tested left in `#testedType`.
	 * @param tested The node tested.
	 * @returns The guard key — a scope symbol, or a path — or `-1` for
	 *      anything a test cannot narrow.
	 */
	#testedKey(tested: number): number {
		const node = this.#unchained(tested);
		const kind = this.#reader.kind(node);

		if (kind === N_MemberExpression) {
			const recent = this.#recentMembers;
			let type = TYPE_NONE;

			for (let i = 0; i < recent.length; i += 2) {
				if (recent[i] === node) {
					type = recent[i + 1];
				}
			}

			const key = type === TYPE_NONE ? -1 : this.#pathKey(node);

			if (key !== -1) {
				// A test made since the read was typed may have narrowed it.
				const since = this.#narrowedPath(node);

				this.#testedType = since === TYPE_NONE ? type : since;
			}

			return key;
		}

		if (kind === N_ThisExpression) {
			const self = this.#selfType();

			if (self === TYPE_NONE) {
				return -1;
			}

			const held = this.#heldThis(node);

			/*
			 * A class's own `this` type is weighed as the instance type it
			 * is constrained to: what a test leaves of that is no narrower
			 * than what the checker makes of the two together.
			 */
			this.#testedType = held === TYPE_NONE ? this.#thisType : held;

			return this.#thisKey();
		}

		if (kind === N_AssignmentExpression) {
			return this.#testedAssignment(node);
		}

		const symbol =
			kind === N_Identifier ? this.#resolvedSymbol(node, RF_VALUE) : -1;

		if (symbol === -1) {
			return -1;
		}

		const type = this.#narrowedType(node, symbol);

		this.#testedType = type;

		return this.#guarded(node, type);
	}

	/**
	 * `#testedKey()` for `name = value`, which is a test of the name as
	 * the assignment leaves it: the type it is declared with, less what
	 * the value certainly is none of. That much holds whichever way the
	 * test goes, and is left in `#testedAssigned`.
	 * @param node The `AssignmentExpression` node's index.
	 * @returns The name's scope symbol, or `-1` for any other assignment.
	 */
	#testedAssignment(node: number): number {
		const reader = this.#reader;
		const target = reader.field(node, NODE_A);

		if (
			reader.field(node, NODE_C) !== T_ASSIGN ||
			reader.kind(target) !== N_Identifier
		) {
			return -1;
		}

		const symbol = this.#resolvedSymbol(target, RF_VALUE);
		const declared =
			symbol === -1 ? TYPE_NONE : this.#builder.symbolType(symbol);

		if (
			declared === TYPE_NONE ||
			this.#writesOf(symbol) === CLOSURE_WRITES
		) {
			return -1;
		}

		const assignments = this.#assignments;
		let left: readonly number[] = NO_GUARDS;

		for (let i = assignments.length - 3; i >= 0; i -= 3) {
			if (assignments[i] === node) {
				left = this.#assignedGuard(
					symbol,
					declared,
					assignments[i + 1],
				);
				break;
			}
		}

		this.#testedAssigned = left;
		this.#testedType = left.length === 0 ? declared : left[1];

		return symbol;
	}

	/**
	 * The guards among some that a stretch of code does not end: those of
	 * the names and properties nothing in it writes.
	 * @param guards The guards.
	 * @param node The node whose code may write them.
	 * @returns The guards that still hold where it ends.
	 */
	#unwritten(guards: readonly number[], node: number): readonly number[] {
		const start = this.#reader.start(node);
		const end = this.#reader.end(node);
		let kept: number[] | null = null;

		for (let i = 0; i < guards.length; i += 2) {
			if (this.#firstWrite(guards[i], start, end) !== NO_LIMIT) {
				kept ??= guards.slice(0, i);
			} else if (kept !== null) {
				kept.push(guards[i], guards[i + 1]);
			}
		}

		return kept ?? guards;
	}

	/**
	 * Sets `#whenTrue` and `#whenFalse` for a name or a property read,
	 * from the type it has and the two types a test leaves it.
	 * @param name The node tested.
	 * @param narrow What the test leaves of a type where it held, and
	 *      where it did not.
	 * @param defined Whether the test never holds for `undefined`, so
	 *      that an optional chain it held for ran to its end.
	 * @returns Nothing.
	 */
	#guardName(
		name: number,
		narrow: (type: number, holds: boolean) => number,
		defined = false,
	): void {
		const key = this.#testedKey(name);
		const type = this.#testedType;
		const present = defined
			? this.#presentGuards(this.#unchained(name))
			: NO_GUARDS;

		if (key === -1) {
			this.#whenTrue = present;
			return;
		}

		this.#whenTrue = joinGuards(
			present,
			this.#guard(key, type, narrow(type, true)),
		);
		this.#whenFalse = this.#guard(key, type, narrow(type, false));
	}

	/**
	 * Reads `name instanceof Class`. Where it held, a constituent that
	 * certainly is no instance goes: a primitive, `null`, `undefined`, and
	 * an object type that lacks a member the class requires. Where it did
	 * not, a constituent that certainly is one goes: the class itself and
	 * a class that extends it. Anything else stays either way, since an
	 * object type the class's members fit is an instance to the checker.
	 * @param subject The left operand.
	 * @param constructor The right operand.
	 * @returns Nothing.
	 */
	#testedInstance(subject: number, constructor: number): void {
		const instance = this.#instanceOf(constructor);

		if (instance === TYPE_NONE) {
			return;
		}

		this.#guardName(
			subject,
			(type, holds) => {
				const whole = this.#aliasedType(type);

				// Nothing is known of the value but this.
				if (whole === TYPE_UNKNOWN) {
					return holds ? instance : type;
				}

				// An `any` is the instance, but stays `any` for the two
				// classes everything callable or not is an instance of.
				if (whole === TYPE_ANY) {
					const name = this.#libTypeName(instance);

					return holds && name !== "Object" && name !== "Function"
						? instance
						: type;
				}

				const parts = this.#constituents(whole);
				const kept: number[] = [];
				let changed = false;
				let narrowed = false;
				let named = false;

				for (let i = 0; i < parts.length; i++) {
					const relation = this.#instanceRelation(parts[i], instance);

					if (holds && relation === FIT_NARROWER) {
						// The class may be a kind of this: then it is the class.
						changed = true;
						narrowed = true;
					} else if (relation === (holds ? FIT_NO : FIT_YES)) {
						changed = true;
					} else {
						kept.push(parts[i]);
						named ||= this.#recordOf(parts[i]) === instance;
					}
				}

				// Once, and not beside the class named as a constituent.
				if (narrowed && !named) {
					kept.push(instance);
				}

				if (!changed) {
					return type;
				}

				// Where none is left, the checker makes a type of both.
				if (kept.length === 0) {
					return holds ? type : TYPE_NEVER;
				}

				return this.#union(kept, 0);
			},
			true,
		);
	}

	/**
	 * What `new` of an expression makes, for the classes `instanceof` is
	 * read with: a class this file declares, by its name, and a class the
	 * standard library declares, by a global name.
	 * @param node The expression's node index.
	 * @returns The instance type's ID, `TYPE_NONE` for anything else.
	 */
	#instanceOf(node: number): number {
		const builder = this.#builder;

		if (this.#reader.kind(node) !== N_Identifier) {
			return TYPE_NONE;
		}

		const symbol = this.#resolvedSymbol(node, RF_VALUE);

		if (symbol !== -1) {
			const value = builder.symbolType(symbol);
			const instance =
				value !== TYPE_NONE &&
				(builder.typeField(value, TY_SHAPE) & TYS_CONSTRUCTOR) !== 0
					? builder.typeField(value, TY_DATA1)
					: TYPE_NONE;

			return instance !== TYPE_NONE &&
				this.#constructors.get(instance) === value
				? instance
				: TYPE_NONE;
		}

		const name = this.#ast.name(node);

		if (
			!this.#isUnresolved(node) ||
			!this.#namesLibType(name) ||
			this.#library === null ||
			this.#foreignDeclared(this.#library, name) === TYPE_NONE
		) {
			return TYPE_NONE;
		}

		return builder.internType(
			TYF_OBJECT,
			TYS_REFERENCE | (name === "Array" ? TYS_ARRAY : 0),
			this.#libSymbol(name) + 1,
			0,
			0,
		);
	}

	/**
	 * The class or interface record a type is, read through a name of
	 * this file.
	 * @param type The type ID.
	 * @returns The record's type ID, or the type itself.
	 */
	#recordOf(type: number): number {
		const builder = this.#builder;
		const named = this.#aliasedType(type);

		if (
			named < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(named, TY_SHAPE) & TYS_REFERENCE) === 0
		) {
			return named;
		}

		const symbol = builder.typeField(named, TY_SYMBOL);
		const target =
			symbol === 0 ||
			builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL
				? 0
				: builder.symbolField(symbol - 1, SY_TARGET);
		const declared =
			target === 0 ? TYPE_NONE : builder.declaredType(target - 1);

		return declared !== TYPE_NONE &&
			(builder.typeField(declared, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) !==
				0
			? declared
			: named;
	}

	/**
	 * Whether a class is, or extends, another, by the bases this file
	 * names.
	 * @param record The class's instance record.
	 * @param base The record it may extend.
	 * @param depth How many bases remain to follow.
	 * @returns `true` when it certainly does.
	 */
	#extendsRecord(record: number, base: number, depth: number): boolean {
		if (record === base) {
			return true;
		}

		const builder = this.#builder;

		if (
			depth === 0 ||
			record < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(record, TY_SHAPE) & TYS_CLASS) === 0
		) {
			return false;
		}

		const pool = builder.typeField(record, TY_DATA0);

		for (let i = 0; i < builder.poolCount(pool); i++) {
			if (
				this.#extendsRecord(
					this.#recordOf(builder.poolItem(pool, i)),
					base,
					depth - 1,
				)
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether a value of one type is an instance of a class.
	 * @param type The type ID of the value.
	 * @param instance What `new` of the class makes.
	 * @returns `FIT_YES` when it certainly is, `FIT_NO` when it certainly
	 *      is not, `FIT_NARROWER` when it is one only where it is the
	 *      class itself, `FIT_MAYBE` otherwise.
	 */
	#instanceRelation(type: number, instance: number): number {
		const builder = this.#builder;
		const record = this.#recordOf(type);
		const kind = this.#typeofKind(record, MEMBER_LOOKUP_DEPTH);

		if (kind !== 0 && kind !== TK_OBJECT && kind !== TK_FUNCTION) {
			return FIT_NO;
		}

		if (record < TYPE_INTRINSIC_COUNT) {
			return FIT_MAYBE;
		}

		const shape = builder.typeField(record, TY_SHAPE);
		const wanted = builder.typeField(instance, TY_SHAPE);

		// A class of the library: one name, or any array for `Array`.
		if ((wanted & TYS_REFERENCE) !== 0) {
			if (
				(shape & TYS_REFERENCE) !== 0 &&
				builder.typeField(record, TY_SYMBOL) ===
					builder.typeField(instance, TY_SYMBOL)
			) {
				return FIT_YES;
			}

			if (
				(wanted & TYS_ARRAY) !== 0 &&
				(shape & (TYS_ARRAY | TYS_TUPLE)) !== 0
			) {
				return FIT_YES;
			}
		} else if (this.#extendsRecord(record, instance, MEMBER_LOOKUP_DEPTH)) {
			return FIT_YES;
		}

		if (!this.#lacksRequired(record, instance)) {
			return FIT_MAYBE;
		}

		/*
		 * It is no instance as it stands, and the class may still be a
		 * kind of it — one that extends it, or has every member it asks
		 * for — which the checker narrows to the class.
		 */
		return this.#lacksRequired(instance, record) ? FIT_NO : FIT_NARROWER;
	}

	/**
	 * Whether a type certainly lacks a member that a class or an
	 * interface requires, which makes no value of it one of those.
	 * @param type The type ID, a record or a library name.
	 * @param wanted The class or interface: a record of this file, or a
	 *      reference to a library name.
	 * @returns `true` when one required member is certainly missing.
	 */
	#lacksRequired(type: number, wanted: number): boolean {
		const builder = this.#builder;
		const skipped = TMF_OPTIONAL | TMF_INDEX_STRING | TMF_INDEX_NUMBER;

		if ((builder.typeField(wanted, TY_SHAPE) & TYS_REFERENCE) === 0) {
			const first = builder.typeField(wanted, TY_MEMBER_FIRST);
			const count = builder.typeField(wanted, TY_MEMBER_COUNT);

			for (let i = 0; i < count; i++) {
				if (
					(builder.memberField(first + i, TM_FLAGS) & skipped) ===
						0 &&
					this.#presence(
						type,
						builder.stringAt(
							builder.memberField(first + i, TM_NAME),
						),
						MEMBER_LOOKUP_DEPTH,
					) === MEMBER_ABSENT
				) {
					return true;
				}
			}

			return false;
		}

		const library = this.#library;
		const symbol = builder.typeField(wanted, TY_SYMBOL);
		const declared =
			library === null ||
			symbol === 0 ||
			builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB
				? TYPE_NONE
				: this.#foreignDeclared(
						library,
						builder.stringAt(
							builder.symbolField(symbol - 1, SY_NAME),
						),
					);

		if (library === null || declared === TYPE_NONE) {
			return false;
		}

		const reader = library.types.reader;
		const first = reader.typeField(declared, TY_MEMBER_FIRST);
		const count = reader.typeField(declared, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				(reader.memberField(first + i, TM_FLAGS) & skipped) === 0 &&
				this.#presence(
					type,
					reader.string(reader.memberField(first + i, TM_NAME)),
					MEMBER_LOOKUP_DEPTH,
				) === MEMBER_ABSENT
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether a type has a member of a name, where that is certain: an
	 * object type written out, a class or an interface of this file
	 * whose every base is one too, and a library type that extends
	 * nothing.
	 * @param type The type ID.
	 * @param name The member's name.
	 * @param depth How many bases remain to follow.
	 * @returns `MEMBER_REQUIRED`, `MEMBER_OPTIONAL`, `MEMBER_ABSENT`, or
	 *      `MEMBER_UNKNOWN`.
	 */
	#presence(type: number, name: string, depth: number): number {
		const builder = this.#builder;
		const record = this.#recordOf(type);

		if (record < TYPE_INTRINSIC_COUNT || depth === 0) {
			return MEMBER_UNKNOWN;
		}

		if (OBJECT_MEMBER_NAMES.includes(name)) {
			return MEMBER_UNKNOWN;
		}

		const shape = builder.typeField(record, TY_SHAPE);

		if ((shape & TYS_REFERENCE) !== 0) {
			const library = this.#library;
			const symbol = builder.typeField(record, TY_SYMBOL);

			if (
				library === null ||
				symbol === 0 ||
				builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LIB
			) {
				return MEMBER_UNKNOWN;
			}

			const declared = this.#foreignDeclared(
				library,
				builder.stringAt(builder.symbolField(symbol - 1, SY_NAME)),
			);

			if (declared === TYPE_NONE) {
				return MEMBER_UNKNOWN;
			}

			const reader = library.types.reader;
			const member = library.types.memberOf(declared, name);

			if (member !== -1) {
				return (reader.memberField(member, TM_FLAGS) & TMF_OPTIONAL) !==
					0
					? MEMBER_OPTIONAL
					: MEMBER_REQUIRED;
			}

			return reader.listItems(reader.typeField(declared, TY_DATA0))
				.length === 0
				? MEMBER_ABSENT
				: MEMBER_UNKNOWN;
		}

		if (
			builder.typeField(record, TY_FLAGS) !== TYF_OBJECT ||
			(shape & (TYS_ANONYMOUS | TYS_CLASS | TYS_INTERFACE)) === 0
		) {
			return MEMBER_UNKNOWN;
		}

		const nameId = builder.stringId(name);
		const first = builder.typeField(record, TY_MEMBER_FIRST);
		const count = builder.typeField(record, TY_MEMBER_COUNT);
		let indexed = false;

		for (let i = 0; i < count; i++) {
			const flags = builder.memberField(first + i, TM_FLAGS);

			if ((flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0) {
				indexed = true;
			} else if (builder.memberField(first + i, TM_NAME) === nameId) {
				return (flags & TMF_OPTIONAL) !== 0
					? MEMBER_OPTIONAL
					: MEMBER_REQUIRED;
			}
		}

		if (indexed || (shape & TYS_INEXACT) !== 0) {
			return MEMBER_UNKNOWN;
		}

		// A base may have it; all of them have to be known not to.
		const pool =
			(shape & TYS_ANONYMOUS) !== 0
				? 0
				: builder.typeField(record, TY_DATA0);

		for (let i = 0; pool !== 0 && i < builder.poolCount(pool); i++) {
			const inherited = this.#presence(
				builder.poolItem(pool, i),
				name,
				depth - 1,
			);

			if (inherited !== MEMBER_ABSENT) {
				return inherited;
			}
		}

		return MEMBER_ABSENT;
	}

	/**
	 * Reads `"name" in value`. Where it held, a constituent that
	 * certainly has no such member goes; where it did not, one that
	 * certainly has it, and not as an optional member, goes.
	 * @param key The left operand.
	 * @param subject The right operand.
	 * @returns Nothing.
	 */
	#testedIn(key: number, subject: number): void {
		const reader = this.#reader;

		if (
			reader.kind(key) !== N_Literal ||
			reader.field(key, NODE_A) !== LIT_STRING
		) {
			return;
		}

		const name = this.#ast.literalString(key);

		this.#guardName(subject, (type, holds) => {
			const parts = this.#constituents(this.#aliasedType(type));
			const kept: number[] = [];

			for (let i = 0; i < parts.length; i++) {
				const presence = this.#presence(
					parts[i],
					name,
					MEMBER_LOOKUP_DEPTH,
				);

				if (presence !== (holds ? MEMBER_ABSENT : MEMBER_REQUIRED)) {
					kept.push(parts[i]);
				}
			}

			if (kept.length === parts.length) {
				return type;
			}

			// Where none is left, the checker makes a type that has it.
			if (kept.length === 0) {
				return holds ? type : TYPE_NEVER;
			}

			return this.#union(kept, 0);
		});
	}

	/**
	 * Types `&&`, `||`, or `??`. The right operand of the first two runs
	 * only when the left one held, or did not, so it is typed under what
	 * the left one says; the whole says of names what both operands do
	 * where both are known to have gone one way.
	 * @param node The `LogicalExpression` node's index.
	 * @returns The type ID.
	 */
	#expressLogical(node: number): number {
		const reader = this.#reader;
		const leftNode = reader.field(node, NODE_A);
		const rightNode = reader.field(node, NODE_B);
		const operator = reader.field(node, NODE_C);
		const written = this.#writtenTest(leftNode);
		const left = this.#condition(leftNode);
		let whenTrue = this.#whenTrue;
		let whenFalse = this.#whenFalse;
		let right: number;

		// A pattern's context, handed on where the left operand is a tuple.
		const pattern = this.#logicalPatterns.get(node);

		if (pattern !== undefined) {
			this.#logicalPatterns.delete(node);

			if (this.#holdsTuple(left)) {
				this.#spreadContext(rightNode, pattern);
			}
		}

		// The right operand of `false && x` or `true || x` never runs.
		if (
			(operator === T_AMPAMP && written === TEST_FALSE) ||
			(operator === T_PIPEPIPE && written === TEST_TRUE)
		) {
			right = this.#expressDead(rightNode, true);
			whenTrue = NO_GUARDS;
			whenFalse = NO_GUARDS;
		} else if (operator === T_AMPAMP) {
			const mark = this.#narrow(whenTrue, rightNode, rightNode);

			right = this.#condition(rightNode);
			this.#narrowed.length = mark;

			// False when either was: a name is what either leaves it.
			whenFalse = this.#eitherGuards(whenFalse, this.#whenFalse);
			whenTrue = joinGuards(
				this.#unwritten(whenTrue, rightNode),
				this.#whenTrue,
			);
		} else if (operator === T_PIPEPIPE) {
			const mark = this.#narrow(whenFalse, rightNode, rightNode);

			right = this.#condition(rightNode);
			this.#narrowed.length = mark;

			// True when either was.
			whenTrue = this.#eitherGuards(whenTrue, this.#whenTrue);
			whenFalse = joinGuards(
				this.#unwritten(whenFalse, rightNode),
				this.#whenFalse,
			);
		} else {
			right = this.#express(rightNode);
			whenTrue = NO_GUARDS;
			whenFalse = NO_GUARDS;
		}

		this.#whenTrue = whenTrue;
		this.#whenFalse = whenFalse;

		if (left === TYPE_NONE || right === TYPE_NONE) {
			return TYPE_NONE;
		}

		const type = this.#union([this.#passedOn(left, operator), right], node);

		this.#record(node, type);

		return type;
	}

	/**
	 * What the left operand of `&&`, `||`, or `??` gives the whole
	 * expression: its value where the right operand did not run. So `??`
	 * passes on no `null` or `undefined`, `||` nothing that is never
	 * true, and `&&` nothing that is never false. A constituent whose
	 * values may go either way stays whole — the checker keeps only the
	 * false values of a `string` under `&&`, which is narrower.
	 * @param left The left operand's type ID.
	 * @param operator The operator's token kind.
	 * @returns The type ID, `TYPE_NEVER` when nothing is passed on.
	 */
	#passedOn(left: number, operator: number): number {
		if (operator !== T_AMPAMP && operator !== T_PIPEPIPE) {
			return this.#nonNullable(left);
		}

		const holds = operator === T_PIPEPIPE;
		const type = this.#narrowTruth(left, holds);
		const kind = this.#typeofKind(
			this.#aliasedType(type),
			MEMBER_LOOKUP_DEPTH,
		);

		return (kind & (holds ? TK_FALSY : TK_TRUTHY)) !== 0
			? TYPE_NEVER
			: type;
	}

	/**
	 * What holds of names where one of two tests went a given way, the
	 * second having run only where the first went the other: a name both
	 * say something of is the union of what each leaves it, and a name
	 * only one speaks of is left as it was. Where a list speaks of a name
	 * twice, the later is the one in force, as it is wherever guards are
	 * read.
	 * @param first The first test's guards for going that way.
	 * @param second The second test's.
	 * @returns The guards.
	 */
	#eitherGuards(
		first: readonly number[],
		second: readonly number[],
	): readonly number[] {
		if (first.length === 0 || second.length === 0) {
			return NO_GUARDS;
		}

		const either: number[] = [];

		for (let i = first.length - 2; i >= 0; i -= 2) {
			let seen = false;

			for (let k = 0; k < either.length && !seen; k += 2) {
				seen = either[k] === first[i];
			}

			for (let j = second.length - 2; j >= 0 && !seen; j -= 2) {
				if (first[i] === second[j]) {
					either.push(
						first[i],
						this.#union([first[i + 1], second[j + 1]], 0),
					);
					break;
				}
			}
		}

		return either.length === 0 ? NO_GUARDS : either;
	}

	/**
	 * Types an `if` statement, each branch under what the test says of it,
	 * and leaves in `#afterIf` what holds in the statements after it: when
	 * one branch always leaves — it ends in `return`, `throw`, `break`, or
	 * `continue` — what follows runs only by way of the other.
	 * @param node The `IfStatement` node's index.
	 * @returns Nothing.
	 */
	#expressIf(node: number): void {
		const reader = this.#reader;
		const test = reader.field(node, NODE_A);
		const consequent = reader.field(node, NODE_B);
		const alternate = reader.field(node, NODE_C);
		const written = this.#writtenTest(test);

		this.#condition(test);

		const whenTrue = this.#whenTrue;
		const whenFalse = this.#whenFalse;

		this.#blockEnd = [];
		this.#afterIf = NO_GUARDS;
		this.#branch(whenTrue, consequent, written === TEST_FALSE);

		const thenEnd = this.#branchEnd(consequent);
		let elseEnd: readonly number[] | null = [];

		if (alternate !== 0) {
			this.#blockEnd = [];
			this.#afterIf = NO_GUARDS;
			this.#branch(whenFalse, alternate, written === TEST_TRUE);
			elseEnd = this.#branchEnd(alternate);
		}

		const thenLeaves = this.#leaves(consequent);
		const elseLeaves = alternate !== 0 && this.#leaves(alternate);
		const after: number[] = [];

		/*
		 * After the statement, a name is what either branch left it as:
		 * the union of the two, where both say something, and what one
		 * says, where the other never gets there. A branch written so as
		 * never to run counts for nothing, and one that may stop part of
		 * the way through leaves nothing said.
		 */
		if (
			written === TEST_OPEN &&
			!(thenLeaves && elseLeaves) &&
			(thenLeaves || thenEnd !== null) &&
			(elseLeaves || elseEnd !== null)
		) {
			const keys: number[] = [];
			const lists = [whenTrue, whenFalse, thenEnd ?? [], elseEnd ?? []];

			// Where the test ends, since a test may itself write a name.
			const at = reader.end(test);

			for (let i = 0; i < lists.length; i++) {
				for (let j = 0; j < lists[i].length; j += 2) {
					if (!keys.includes(lists[i][j])) {
						keys.push(lists[i][j]);
					}
				}
			}

			for (let i = 0; i < keys.length; i++) {
				const key = keys[i];
				let first = thenLeaves
					? END_NEVER
					: this.#endType(key, consequent, thenEnd, whenTrue);
				let second = END_NEVER;

				if (!elseLeaves && alternate !== 0) {
					second = this.#endType(key, alternate, elseEnd, whenFalse);
				} else if (!elseLeaves) {
					second = END_SAME;

					for (let j = 0; j < whenFalse.length; j += 2) {
						if (whenFalse[j] === key) {
							second = whenFalse[j + 1];
						}
					}
				}

				if (first === END_OPEN || second === END_OPEN) {
					continue;
				}

				const standing = this.#standingType(key, at);

				if (first === END_SAME) {
					first = standing;
				}

				if (second === END_SAME) {
					second = standing;
				}

				if (first === TYPE_NONE || second === TYPE_NONE) {
					continue;
				}

				let joined = first === END_NEVER ? second : first;

				if (first !== END_NEVER && second !== END_NEVER) {
					// Whatever joins the type a name was declared with is it.
					if (
						key < PATH_BASE &&
						(first === this.#builder.symbolType(key) ||
							second === this.#builder.symbolType(key))
					) {
						if (standing !== this.#builder.symbolType(key)) {
							after.push(key, this.#builder.symbolType(key));
						}

						continue;
					}

					joined = this.#union([first, second], 0);
				}

				// Said again in another order, it is nothing new.
				if (!this.#sameParts(joined, standing)) {
					after.push(key, joined);
				}
			}
		}

		this.#afterIf = after;
	}

	/**
	 * Whether one type holds every constituent of another, in any order:
	 * what a join made says nothing new when it leaves out nothing of
	 * what stood before it.
	 * @param a The type that may hold them.
	 * @param b The type whose constituents are looked for.
	 * @returns `true` when it holds them all.
	 */
	#sameParts(a: number, b: number): boolean {
		if (a === b) {
			return true;
		}

		const first = this.#constituents(this.#aliasedType(a));
		const second = this.#constituents(this.#aliasedType(b));

		for (let i = 0; i < second.length; i++) {
			if (!first.includes(second[i])) {
				return false;
			}
		}

		return true;
	}

	/**
	 * What held where a branch of a test ended: what its list of
	 * statements left, for a block; what an `if` it is left after
	 * itself, for an `else if`; nothing, for any other statement that
	 * runs to its end.
	 * @param branch The branch's node index.
	 * @returns The pairs of keys and types, or `null` when the branch may
	 *      stop part of the way through.
	 */
	#branchEnd(branch: number): readonly number[] | null {
		switch (this.#reader.kind(branch)) {
			case N_BlockStatement:
				return this.#blockEnd;

			case N_IfStatement:
				return this.#afterIf;

			default:
				return this.#mayLeave(branch) ? null : [];
		}
	}

	/**
	 * Whether a statement never runs to its end: it is a jump, or a block
	 * whose last statement is one.
	 * @param node The statement's node index.
	 * @returns `true` only when that is certain.
	 */
	#leaves(node: number): boolean {
		const reader = this.#reader;
		let statement = node;

		for (;;) {
			switch (reader.kind(statement)) {
				case N_ReturnStatement:
				case N_ThrowStatement:
				case N_BreakStatement:
				case N_ContinueStatement:
					return true;

				case N_BlockStatement: {
					const list = reader.field(statement, NODE_A);
					const size = reader.listSize(list);

					if (size === 0) {
						return false;
					}

					statement = reader.listItem(list, size - 1);
					break;
				}

				default:
					return false;
			}
		}
	}

	/**
	 * Types one branch of a test under what the test says of it.
	 * @param guards What the test says of names where the branch runs.
	 * @param node The branch's node index.
	 * @param dead Whether the test is written so that the branch never runs.
	 * @returns The branch's type ID.
	 */
	#branch(guards: readonly number[], node: number, dead: boolean): number {
		if (dead) {
			return this.#expressDead(node, true);
		}

		const mark = this.#narrow(guards, node, node);
		const type = this.#express(node);

		this.#narrowed.length = mark;

		return type;
	}

	/**
	 * Types code that may never run, with nothing narrowed in it.
	 * @param node The node's index.
	 * @param whole Whether to type the node itself rather than only its
	 *      children.
	 * @returns The node's type ID, `TYPE_NONE` for its children's.
	 */
	#expressDead(node: number, whole: boolean): number {
		const narrowed = this.#narrowed;
		const dead = this.#dead;
		let type = TYPE_NONE;

		this.#narrowed = [];
		this.#dead = true;

		if (whole) {
			type = this.#express(node);
		} else {
			this.#eachChild(node, child => this.#express(child));
		}

		this.#narrowed = narrowed;
		this.#dead = dead;

		return type;
	}

	/**
	 * Whether a test is written as `true` or `false`. The checker reads
	 * one that is as settled, and the branch it rules out as code that
	 * never runs.
	 * @param node The test's node index, `0` for none.
	 * @returns `TEST_TRUE`, `TEST_FALSE`, or `TEST_OPEN`.
	 */
	#writtenTest(node: number): number {
		const reader = this.#reader;

		if (
			node === 0 ||
			reader.kind(node) !== N_Literal ||
			reader.field(node, NODE_A) !== LIT_BOOLEAN
		) {
			return TEST_OPEN;
		}

		// `true` is four characters long; `false` is five.
		return reader.end(node) - reader.start(node) === 4
			? TEST_TRUE
			: TEST_FALSE;
	}

	/**
	 * Types a list of statements in order. An `if` among them that leaves
	 * narrows the statements after it, to the end of the list, and nothing
	 * is narrowed in the statements after one that may not run to its end.
	 * @param list The list of statements.
	 * @param last The node the list ends with.
	 * @returns Nothing.
	 */
	#expressStatements(list: number, last: number): void {
		const reader = this.#reader;
		const size = reader.listSize(list);
		const narrowed = this.#narrowed;
		const mark = narrowed.length;
		const dead = this.#dead;

		let open = true;

		const top = last === reader.root;

		for (let i = 0; i < size; i++) {
			const statement = reader.listItem(list, i);
			const kind = reader.kind(statement);
			const assignments = this.#assignments;
			const base = assignments.length;

			if (top) {
				this.#topStart = reader.start(statement);
			}

			if (
				kind === N_IfStatement ||
				kind === N_WhileStatement ||
				kind === N_DoWhileStatement ||
				kind === N_ForStatement
			) {
				// A test, and what it leaves of names in what follows it.
				this.#afterIf = NO_GUARDS;
				this.#express(statement);

				if (i + 1 < size) {
					this.#narrow(
						this.#afterIf,
						reader.listItem(list, i + 1),
						last,
					);
				}
			} else {
				this.#initialized.length = 0;
				this.#express(statement);

				// A call that asserts narrows what follows it.
				const written =
					kind === N_ExpressionStatement
						? reader.field(statement, NODE_A)
						: 0;

				/*
				 * What follows the statement, to the end of the list; with
				 * nothing after it, the statement itself, so that what it
				 * says still holds where the list ends.
				 */
				const next = i + 1 < size ? reader.listItem(list, i + 1) : last;

				/*
				 * A name is what it was just assigned, by each assignment
				 * the statement certainly makes, in the order it makes them.
				 */
				if (
					base !== assignments.length &&
					(kind === N_ExpressionStatement ||
						kind === N_VariableDeclaration)
				) {
					const certain: number[] = [];

					this.#certainAssignments(statement, certain);

					for (let j = 0; j < certain.length; j++) {
						for (let k = base; k < assignments.length; k += 3) {
							if (assignments[k] === certain[j]) {
								this.#narrowFrom(
									this.#assigned(
										certain[j],
										assignments[k + 1],
										assignments[k + 2],
										statement,
									),
									statement,
									next,
									last,
								);
								break;
							}
						}
					}
				}

				if (
					written !== 0 &&
					reader.kind(written) === N_CallExpression &&
					this.#testedCall(written, true)
				) {
					this.#narrowFrom(this.#whenTrue, statement, next, last);
				} else if (kind === N_VariableDeclaration) {
					const initialized = this.#initialized.slice();

					for (let j = 0; j < initialized.length; j += 2) {
						this.#narrowFrom(
							this.#assignedTo(
								initialized[j],
								initialized[j + 1],
							),
							statement,
							next,
							last,
						);
					}
				}
			}

			assignments.length = base;

			if (i + 1 < size && !this.#dead && this.#mayLeave(statement)) {
				this.#narrowed = [];
				this.#dead = true;
				open = false;
			}
		}

		/*
		 * What holds where the list ends, for the test it may be a branch
		 * of: the last thing said of each name in it that no write has
		 * ended since.
		 */
		let ended: number[] | null = null;

		if (open && !this.#dead) {
			const end = reader.end(last);

			ended = [];

			for (let i = narrowed.length - 3; i >= mark; i -= 3) {
				let seen = false;

				for (let j = 0; j < ended.length && !seen; j += 2) {
					seen = ended[j] === narrowed[i];
				}

				if (!seen) {
					ended.push(
						narrowed[i],
						narrowed[i + 2] >= end ? narrowed[i + 1] : TYPE_NONE,
					);
				}
			}
		}

		narrowed.length = mark;
		this.#narrowed = narrowed;
		this.#dead = dead;
		this.#blockEnd = ended;
	}

	/**
	 * Puts guards in force from the statement after one to the end of
	 * its list. With no statement after it, they are in force over
	 * nothing, and are there only to be found where the list ends.
	 * @param guards The guards.
	 * @param statement The statement that says them.
	 * @param next The statement after it, or the list's last node.
	 * @param last The node the list ends with.
	 * @returns Nothing.
	 */
	#narrowFrom(
		guards: readonly number[],
		statement: number,
		next: number,
		last: number,
	): void {
		if (
			next !== last ||
			this.#reader.end(statement) < this.#reader.start(next)
		) {
			this.#narrow(guards, next, last);
		} else if (!this.#dead) {
			for (let i = 0; i < guards.length; i += 2) {
				this.#narrowed.push(guards[i], guards[i + 1], NO_LIMIT);
			}
		}
	}

	/**
	 * What an assignment leaves a name or a property as: the type it is
	 * declared with, less the constituents the value assigned certainly
	 * is none of.
	 *
	 * Nothing is said where the statement writes the target again after
	 * the assignment: that write may be one it only sometimes makes.
	 * @param node The `AssignmentExpression` node's index.
	 * @param assigned The type ID the target holds after it, or
	 *      `TYPE_NONE`.
	 * @param declared The type ID a property assigned to is declared to
	 *      hold, or `TYPE_NONE`.
	 * @param statement The statement the assignment is made in.
	 * @returns The guards: one for a plain name or a property read of a
	 *      union type, else none.
	 */
	#assigned(
		node: number,
		assigned: number,
		declared: number,
		statement: number,
	): readonly number[] {
		const reader = this.#reader;
		const target = reader.field(node, NODE_A);
		let guards: readonly number[] = NO_GUARDS;

		if (reader.kind(target) === N_MemberExpression) {
			const key = declared === TYPE_NONE ? -1 : this.#pathKey(target);

			if (key !== -1) {
				guards = this.#assignedGuard(key, declared, assigned);
			}
		} else if (reader.kind(target) === N_Identifier) {
			const symbol = this.#resolvedSymbol(target, RF_VALUE);

			if (symbol !== -1) {
				guards = this.#assignedTo(symbol, assigned);
			}
		}

		if (guards.length === 0) {
			return NO_GUARDS;
		}

		return this.#firstWrite(
			guards[0],
			reader.start(target) + 1,
			reader.end(statement),
		) === NO_LIMIT
			? guards
			: NO_GUARDS;
	}

	/**
	 * Whether a link of a chain may be left unevaluated: it, or a link
	 * before it, is written `?.`.
	 * @param node The `MemberExpression` or `CallExpression` node.
	 * @returns `true` when a `?.` at or before it may stop the chain.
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
	 * Finds the assignments a statement certainly makes whenever it runs
	 * to its end, in the order it makes them: one that is the statement,
	 * and one in a part of it that is always evaluated — an operand, an
	 * argument, the object of a property read, a declaration's
	 * initializer — but not in the right operand of `&&`, `||`, or `??`,
	 * a branch of `?:`, what follows a `?.`, or a function.
	 * @param node The node to look in.
	 * @param found The `AssignmentExpression` nodes found, added to.
	 * @returns Nothing.
	 */
	#certainAssignments(node: number, found: number[]): void {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_AssignmentExpression: {
				const operator = reader.field(node, NODE_C);

				// `&&=`, `||=`, and `??=` may not evaluate their value.
				if (operator < T_ASSIGN_AMPAMP || operator > T_ASSIGN_QQ) {
					this.#certainAssignments(reader.field(node, NODE_B), found);
				}

				found.push(node);
				return;
			}

			case N_LogicalExpression:
			case N_ConditionalExpression:
				this.#certainAssignments(reader.field(node, NODE_A), found);
				return;

			// Past a `?.`, the rest of a chain may not be evaluated.
			case N_MemberExpression:
			case N_CallExpression:
				if (this.#mayStopShort(node)) {
					this.#certainAssignments(reader.field(node, NODE_A), found);
					return;
				}

				break;

			case N_ExpressionStatement:
			case N_VariableDeclaration:
			case N_VariableDeclarator:
			case N_SequenceExpression:
			case N_BinaryExpression:
			case N_UnaryExpression:
			case N_UpdateExpression:
			case N_AwaitExpression:
			case N_SpreadElement:
			case N_ChainExpression:
			case N_NewExpression:
			case N_ArrayExpression:
			case N_ObjectExpression:
			case N_Property:
			case N_TemplateLiteral:
			case N_TaggedTemplateExpression:
			case N_TSAsExpression:
			case N_TSNonNullExpression:
			case N_TSSatisfiesExpression:
			case N_TSTypeAssertion:
				break;

			default:
				return;
		}

		this.#eachChild(node, child => this.#certainAssignments(child, found));
	}

	/**
	 * `#assigned()`, for a name by its scope symbol.
	 * @param symbol The scope symbol ID.
	 * @param assigned The type ID of the value, or `TYPE_NONE`.
	 * @returns The guards.
	 */
	#assignedTo(symbol: number, assigned: number): readonly number[] {
		return this.#writesOf(symbol) === CLOSURE_WRITES
			? NO_GUARDS
			: this.#assignedGuard(
					symbol,
					this.#builder.symbolType(symbol),
					assigned,
				);
	}

	/**
	 * The guard an assignment makes: what is assigned to, as the type it
	 * is declared with less what the value certainly is none of.
	 * @param key The guard key: a scope symbol, or a path.
	 * @param declared The type ID it is declared with, or `TYPE_NONE`.
	 * @param assigned The type ID of the value, or `TYPE_NONE`.
	 * @returns The guards.
	 */
	#assignedGuard(
		key: number,
		declared: number,
		assigned: number,
	): readonly number[] {
		if (
			declared === TYPE_NONE ||
			assigned === TYPE_NONE ||
			assigned === TYPE_ANY ||
			assigned === TYPE_UNKNOWN
		) {
			return NO_GUARDS;
		}

		// A `boolean` is `true | false`, and is the one assigned.
		if (
			this.#aliasedType(declared) === TYPE_BOOLEAN &&
			(assigned === TYPE_TRUE || assigned === TYPE_FALSE)
		) {
			return [key, assigned];
		}

		const parts = this.#constituents(this.#aliasedType(declared));
		const values = this.#constituents(this.#aliasedType(assigned)).map(
			part => this.#aliasedType(part),
		);
		const kept: number[] = [];

		if (parts.length < 2) {
			return NO_GUARDS;
		}

		for (let i = 0; i < parts.length; i++) {
			const part = this.#aliasedType(parts[i]);

			if (
				values.some(value => this.#assertedFit(value, part) !== FIT_NO)
			) {
				kept.push(parts[i]);
			}
		}

		return kept.length === 0 || kept.length === parts.length
			? NO_GUARDS
			: [key, this.#union(kept, 0)];
	}

	/**
	 * Whether a loop's body holds a `break` at all, which may be a way
	 * out of the loop that its test did not fail on.
	 * @param node The node index of the body, or of something in it.
	 * @returns `true` when there is one.
	 */
	#holdsBreak(node: number): boolean {
		if (this.#reader.kind(node) === N_BreakStatement) {
			return true;
		}

		let found = false;

		this.#eachChild(node, child => {
			found ||= this.#holdsBreak(child);
		});

		return found;
	}

	/**
	 * Types a `switch`. A clause entered only by its own `case` runs
	 * where what is switched on equals that case's value, and the
	 * `default` clause where it equals none of them; clauses with nothing
	 * between them share the union of theirs. A clause the one before may
	 * run on into is typed with nothing said.
	 * @param node The `SwitchStatement` node's index.
	 * @returns Nothing.
	 */
	#expressSwitch(node: number): void {
		const reader = this.#reader;
		const subject = reader.field(node, NODE_A);
		const cases = reader.field(node, NODE_B);
		const count = reader.listSize(cases);
		const narrowed = this.#narrowed;
		const mark = narrowed.length;
		const entered: (readonly number[])[] = [];
		let otherwise: readonly number[] = NO_GUARDS;

		const switched = this.#express(subject);

		// `switch (typeof x)`: each case is `typeof x === "…"`.
		const kinds =
			reader.kind(subject) === N_UnaryExpression &&
			reader.field(subject, NODE_B) === T_typeof;

		// `switch (true)`: each case is a condition that held.
		const truths =
			reader.kind(subject) === N_Literal && switched === TYPE_TRUE;

		// Each case's value in turn, where none before it was the one.
		for (let i = 0; i < count; i++) {
			const test = reader.field(reader.listItem(cases, i), NODE_A);
			const unit =
				test === 0 || kinds || truths ? TYPE_NONE : this.#unitOf(test);

			this.#whenTrue = NO_GUARDS;
			this.#whenFalse = NO_GUARDS;

			if (unit !== TYPE_NONE) {
				this.#unitGuards(subject, unit, true);
			} else if (kinds && test !== 0) {
				this.#compared(subject, test, T_EQ_EQ_EQ);
			} else if (truths && test !== 0) {
				// Typed here, where every case before it has failed.
				this.#condition(test);
				this.#testedCases.add(test);
			}

			// None before it was the one, and this one is.
			entered.push(joinGuards(otherwise, this.#whenTrue));

			if (this.#whenFalse.length !== 0) {
				otherwise = joinGuards(otherwise, this.#whenFalse);
				this.#narrow(this.#whenFalse, node, node);
			}
		}

		narrowed.length = mark;

		/*
		 * What holds where the clause before runs on into the next: what
		 * it was entered with, less the names it writes. A clause may say
		 * more of a name by its end, never less, so what it was entered
		 * with still holds there. `null` where the clause before leaves.
		 */
		let flowing: readonly number[] | null = null;

		for (let i = 0; i < count; i++) {
			const clause = reader.listItem(cases, i);
			const list = reader.field(clause, NODE_B);
			const size = reader.listSize(list);
			let guards =
				reader.field(clause, NODE_A) === 0 ? otherwise : entered[i];

			// Reached from the clause before, or by its own case.
			if (flowing !== null) {
				guards = this.#eitherGuards(flowing, guards);
			}

			if (size === 0) {
				flowing = guards;
				this.#express(clause);
				continue;
			}

			this.#branch(guards, clause, false);

			if (this.#leaves(reader.listItem(list, size - 1))) {
				flowing = null;
				continue;
			}

			const start = reader.start(clause);
			const end = reader.end(clause);
			const carried: number[] = [];

			for (let j = 0; j < guards.length; j += 2) {
				if (this.#firstWrite(guards[j], start, end) === NO_LIMIT) {
					carried.push(guards[j], guards[j + 1]);
				}
			}

			flowing = carried.length === 0 ? NO_GUARDS : carried;
		}
	}

	/**
	 * What one way out of a test leaves a name as, where the code after
	 * the test is reached.
	 * @param key The guard key: a scope symbol or a path.
	 * @param branch The branch's node index.
	 * @param ended What held at the end of the branch, or `null`.
	 * @param guards What the test said of names in the branch.
	 * @returns A type ID, `END_OPEN` for a name the branch wrote and
	 *      said nothing of since, or `END_SAME`.
	 */
	#endType(
		key: number,
		branch: number,
		ended: readonly number[] | null,
		guards: readonly number[],
	): number {
		const reader = this.#reader;

		for (let i = 0; ended !== null && i < ended.length; i += 2) {
			if (ended[i] === key && ended[i + 1] !== TYPE_NONE) {
				return ended[i + 1];
			}
		}

		if (
			this.#firstWrite(key, reader.start(branch), reader.end(branch)) !==
			NO_LIMIT
		) {
			return END_OPEN;
		}

		for (let i = 0; i < guards.length; i += 2) {
			if (guards[i] === key) {
				return guards[i + 1];
			}
		}

		return END_SAME;
	}

	/**
	 * What is said of a name where the walk stands, a test's branches
	 * aside: a narrowing in force, or the type the name holds.
	 * @param key The guard key.
	 * @param at The position asked about.
	 * @returns The type ID, `TYPE_NONE` for a path nothing has narrowed.
	 */
	#standingType(key: number, at: number): number {
		const narrowed = this.#narrowed;

		for (let i = narrowed.length - 3; i >= 0; i -= 3) {
			if (narrowed[i] === key) {
				if (narrowed[i + 1] !== TYPE_NONE && at < narrowed[i + 2]) {
					return narrowed[i + 1];
				}

				break;
			}
		}

		return key >= PATH_BASE ? TYPE_NONE : this.#builder.symbolType(key);
	}

	/**
	 * Whether a statement may be one the checker reads as never running to
	 * its end, which makes what follows it code that never runs. The answer
	 * errs toward `true`: it is `false` only where the statement certainly
	 * can end.
	 * @param node The statement's node index.
	 * @returns `true` unless the statement can end.
	 */
	#mayLeave(node: number): boolean {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_ReturnStatement:
			case N_ThrowStatement:
			case N_BreakStatement:
			case N_ContinueStatement:
				return true;

			case N_ExpressionStatement:
				return this.#neverCalls.has(node);

			case N_BlockStatement: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					if (this.#mayLeave(reader.listItem(list, i))) {
						return true;
					}
				}

				return false;
			}

			// Both branches leave, or the one a written test leaves open.
			case N_IfStatement: {
				const alternate = reader.field(node, NODE_C);
				const first = this.#mayLeave(reader.field(node, NODE_B));
				const second = alternate !== 0 && this.#mayLeave(alternate);

				return (
					(first && second) ||
					((first || second) &&
						this.#writtenTest(reader.field(node, NODE_A)) !==
							TEST_OPEN)
				);
			}

			// A loop with no test to fail ends only by a `break`.
			case N_WhileStatement:
				return (
					this.#writtenTest(reader.field(node, NODE_A)) ===
						TEST_TRUE && !this.#breaks(reader.field(node, NODE_B))
				);

			case N_ForStatement: {
				const test = reader.field(node, NODE_B);

				return (
					(test === 0 || this.#writtenTest(test) === TEST_TRUE) &&
					!this.#breaks(reader.field(node, NODE_D))
				);
			}

			case N_DoWhileStatement: {
				const body = reader.field(node, NODE_A);

				return (
					this.#mayLeave(body) ||
					(this.#writtenTest(reader.field(node, NODE_B)) ===
						TEST_TRUE &&
						!this.#breaks(body))
				);
			}

			case N_LabeledStatement:
			case N_WithStatement:
				return this.#mayLeave(reader.field(node, NODE_B));

			case N_TryStatement: {
				const handler = reader.field(node, NODE_B);
				const finalizer = reader.field(node, NODE_C);

				return (
					this.#mayLeave(reader.field(node, NODE_A)) ||
					(handler !== 0 &&
						this.#mayLeave(reader.field(handler, NODE_B))) ||
					(finalizer !== 0 && this.#mayLeave(finalizer))
				);
			}

			// Every way through ends at the last statement of the last case.
			case N_SwitchStatement: {
				const cases = reader.field(node, NODE_B);
				const count = reader.listSize(cases);

				if (count === 0) {
					return false;
				}

				const list = reader.field(
					reader.listItem(cases, count - 1),
					NODE_B,
				);
				const size = reader.listSize(list);

				if (size === 0) {
					return false;
				}

				// A `break` there only ends the `switch`.
				const end = reader.listItem(list, size - 1);

				return (
					(reader.kind(end) !== N_BreakStatement ||
						reader.field(end, NODE_A) !== 0) &&
					this.#mayLeave(end)
				);
			}

			default:
				return false;
		}
	}

	/**
	 * Whether a loop's body certainly holds a `break` that ends the loop
	 * and can be reached: one with no label, outside any loop or `switch`
	 * of its own, and not after a statement that may not run to its end.
	 * @param node The node index of the body, or of a statement in it.
	 * @returns `true` only when that is certain.
	 */
	#breaks(node: number): boolean {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_BreakStatement:
				return reader.field(node, NODE_A) === 0;

			case N_BlockStatement: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					const statement = reader.listItem(list, i);

					if (this.#breaks(statement)) {
						return true;
					}

					if (this.#mayLeave(statement)) {
						return false;
					}
				}

				return false;
			}

			case N_IfStatement: {
				const alternate = reader.field(node, NODE_C);

				return (
					this.#writtenTest(reader.field(node, NODE_A)) ===
						TEST_OPEN &&
					(this.#breaks(reader.field(node, NODE_B)) ||
						(alternate !== 0 && this.#breaks(alternate)))
				);
			}

			default:
				return false;
		}
	}

	/**
	 * Puts guards in force over a stretch of code.
	 * @param guards The guards: scope symbols and types, in pairs.
	 * @param first The node the stretch starts at.
	 * @param last The node it ends with.
	 * @returns The length to cut `#narrowed` back to when the stretch ends.
	 */
	#narrow(guards: readonly number[], first: number, last: number): number {
		const narrowed = this.#narrowed;
		const mark = narrowed.length;

		if (guards.length !== 0 && !this.#dead) {
			const start = this.#reader.start(first);
			const end = this.#reader.end(last);

			for (let i = 0; i < guards.length; i += 2) {
				narrowed.push(
					guards[i],
					guards[i + 1],
					this.#firstWrite(guards[i], start, end),
				);
			}
		}

		return mark;
	}

	/**
	 * Withholds, for the length of a loop, the narrowing of every name the
	 * loop writes.
	 * @param node The loop statement's node index.
	 * @returns The length to cut `#narrowed` back to when the loop ends.
	 */
	#withhold(node: number): number {
		const narrowed = this.#narrowed;
		const mark = narrowed.length;

		if (mark !== 0) {
			const start = this.#reader.start(node);
			const end = this.#reader.end(node);

			for (let i = 0; i < mark; i += 3) {
				if (
					narrowed[i + 1] !== TYPE_NONE &&
					this.#firstWrite(narrowed[i], start, end) !== NO_LIMIT
				) {
					narrowed.push(narrowed[i], TYPE_NONE, 0);
				}
			}
		}

		return mark;
	}

	/**
	 * The narrowings a function expression keeps from the code around it:
	 * those of the names nothing ever writes.
	 * @param narrowed The narrowings in force outside the function.
	 * @param arrow Whether the function is an arrow function, whose
	 *      `this` is the one around it and so keeps what is said of it.
	 * @returns The ones in force inside it.
	 */
	#constantNarrowings(narrowed: number[], arrow: boolean): number[] {
		const kept: number[] = [];

		for (let i = 0; i < narrowed.length; i += 3) {
			if (narrowed[i + 1] === TYPE_NONE) {
				continue;
			}

			// A property may be written by the time the function runs.
			if (
				narrowed[i] < PATH_BASE
					? this.#isConstant(narrowed[i])
					: arrow && this.#thisKeys.has(narrowed[i])
			) {
				kept.push(narrowed[i], narrowed[i + 1], NO_LIMIT);
			}
		}

		return kept;
	}

	/**
	 * The key `this` is narrowed by where the walk stands, made on first
	 * asking. It is kept with the paths, as one that starts at `this` and
	 * goes nowhere, so nothing ever writes it.
	 * @returns The guard key.
	 */
	#thisKey(): number {
		const text = `this:${this.#thisType}`;
		let index = this.#pathIds.get(text);

		if (index === undefined) {
			index = this.#pathRoots.length;
			this.#pathIds.set(text, index);
			this.#pathRoots.push(-1);
			this.#pathPrefixes.push([text]);
			this.#pathWrites.push(undefined);
			this.#thisKeys.add(PATH_BASE + index);
		}

		return PATH_BASE + index;
	}

	/**
	 * The type a test left `this` with, where one in force covers a read.
	 * @param node The `ThisExpression` node's index.
	 * @returns The type ID, `TYPE_NONE` when no narrowing covers it.
	 */
	#heldThis(node: number): number {
		if (this.#thisKeys.size === 0) {
			return TYPE_NONE;
		}

		const index = this.#pathIds.get(`this:${this.#thisType}`);

		if (index === undefined) {
			return TYPE_NONE;
		}

		const narrowed = this.#narrowed;

		for (let i = narrowed.length - 3; i >= 0; i -= 3) {
			if (narrowed[i] === PATH_BASE + index) {
				return narrowed[i + 1] !== TYPE_NONE &&
					this.#reader.start(node) < narrowed[i + 2]
					? narrowed[i + 1]
					: TYPE_NONE;
			}
		}

		return TYPE_NONE;
	}

	/**
	 * Whether a name holds one value for as long as it lives: a `const`,
	 * or a parameter nothing assigns. The checker keeps the narrowing of
	 * such a name inside a function expression.
	 * @param symbol The scope symbol ID.
	 * @returns `true` for a constant name.
	 */
	#isConstant(symbol: number): boolean {
		const scope = this.#scope;

		if (scope.symbolField(symbol, V_WRITE_COUNT) !== 0) {
			return false;
		}

		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		if (defs.length !== 1) {
			return false;
		}

		const code = scope.definitionField(defs[0], D_TYPE);

		if (code === this.#parameterCode) {
			return true;
		}

		const parent = scope.definitionField(defs[0], D_PARENT);

		return (
			code === this.#variableCode &&
			parent !== 0 &&
			(this.#reader.flags(this.#nodeAt(parent)) & DECL_MASK) >>>
				DECL_SHIFT ===
				DECL_CONST
		);
	}

	/**
	 * The positions of the writes to a name, first to last.
	 * @param symbol The scope symbol ID.
	 * @returns The positions, or `CLOSURE_WRITES` for a name a closure
	 *      writes.
	 */
	#writesOf(symbol: number): number[] {
		if (symbol >= PATH_BASE) {
			return this.#pathWritesOf(symbol - PATH_BASE);
		}

		let writes = this.#writes.get(symbol);

		if (writes !== undefined) {
			return writes;
		}

		const scope = this.#scope;
		const refs = scope.listItems(scope.symbolField(symbol, V_REFERENCES));

		writes = [];

		for (let i = 0; i < refs.length; i++) {
			const flags = scope.referenceField(refs[i], R_FLAGS);

			if ((flags & RF_WRITE) === 0) {
				continue;
			}

			// An initializer is in the name's own function, wherever it is.
			if ((flags & (RF_CAPTURED | RF_INIT)) === RF_CAPTURED) {
				writes = CLOSURE_WRITES;
				break;
			}

			writes.push(
				this.#reader.start(
					this.#nodeAt(scope.referenceField(refs[i], R_IDENTIFIER)),
				),
			);
		}

		writes.sort((a, b) => a - b);
		this.#writes.set(symbol, writes);

		return writes;
	}

	/**
	 * Where the first write to a name inside a stretch of code is.
	 * @param symbol The scope symbol ID.
	 * @param start Where the stretch starts.
	 * @param end Where it ends.
	 * @returns The position, `NO_LIMIT` when nothing in it writes the name.
	 */
	#firstWrite(symbol: number, start: number, end: number): number {
		const writes = this.#writesOf(symbol);

		for (let i = 0; i < writes.length; i++) {
			if (writes[i] >= end) {
				break;
			}

			if (writes[i] >= start) {
				return writes[i];
			}
		}

		return NO_LIMIT;
	}

	/**
	 * The symbol a tested name may be narrowed through.
	 * @param node The identifier node's index.
	 * @param type The type the name has where it is tested.
	 * @returns The scope symbol ID, `-1` when the name has no type or a
	 *      closure writes it.
	 */
	#guarded(node: number, type: number): number {
		if (type === TYPE_NONE) {
			return -1;
		}

		const symbol = this.#resolvedSymbol(node, RF_VALUE);

		return symbol !== -1 && this.#writesOf(symbol) !== CLOSURE_WRITES
			? symbol
			: -1;
	}

	/**
	 * One guard as a list, or none when the test took nothing away.
	 * @param symbol The scope symbol ID.
	 * @param type The type the name had.
	 * @param narrowed The type the test leaves it.
	 * @returns The guards.
	 */
	#guard(symbol: number, type: number, narrowed: number): readonly number[] {
		return narrowed === type ? NO_GUARDS : [symbol, narrowed];
	}

	/**
	 * Reads one side of an equality as the thing tested and the other as
	 * what it is tested against: a name against `null` or `undefined`, or
	 * `typeof` of a name against a string. Sets `#whenTrue` and
	 * `#whenFalse` when it is one of those.
	 * @param subject The operand that may be the name, or its `typeof`.
	 * @param other The operand it is compared with.
	 * @param operator The operator's token kind.
	 * @returns `true` when the comparison was read.
	 */
	#compared(subject: number, other: number, operator: number): boolean {
		const reader = this.#reader;
		let name = subject;
		let mask: number;

		if (
			reader.kind(subject) === N_UnaryExpression &&
			reader.field(subject, NODE_B) === T_typeof
		) {
			if (
				reader.kind(other) !== N_Literal ||
				reader.field(other, NODE_A) !== LIT_STRING
			) {
				return false;
			}

			name = reader.field(subject, NODE_A);
			mask = typeofMask(this.#ast.literalString(other));
		} else {
			// `==` and `!=` take `null` and `undefined` for each other.
			const loose = operator === T_EQ_EQ || operator === T_NOT_EQ;

			if (reader.kind(other) === N_Literal) {
				if (reader.field(other, NODE_A) !== LIT_NULL) {
					return false;
				}

				mask = TK_NULL;
			} else if (
				reader.kind(other) === N_Identifier &&
				this.#isUnresolved(other) &&
				this.#ast.name(other) === "undefined"
			) {
				mask = TK_UNDEFINED;
			} else {
				return false;
			}

			if (loose) {
				mask = TK_NULL | TK_UNDEFINED;
			}
		}

		name = this.#unchained(name);

		if (mask !== 0 && reader.kind(name) === N_CallExpression) {
			return this.#testedPresence(
				name,
				TEST_KINDS,
				mask,
				operator === T_EQ_EQ || operator === T_EQ_EQ_EQ,
			);
		}

		if (mask !== 0 && reader.kind(name) === N_MemberExpression) {
			return this.#testedMember(
				name,
				TEST_KINDS,
				mask,
				operator === T_EQ_EQ || operator === T_EQ_EQ_EQ,
			);
		}

		if (
			mask === 0 ||
			(reader.kind(name) !== N_Identifier &&
				reader.kind(name) !== N_ThisExpression &&
				reader.kind(name) !== N_AssignmentExpression)
		) {
			return false;
		}

		const symbol = this.#testedKey(name);

		if (symbol === -1) {
			return false;
		}

		const type = this.#testedType;
		const equal = this.#guard(
			symbol,
			type,
			this.#narrowKinds(type, mask, true),
		);
		const unequal = this.#guard(
			symbol,
			type,
			this.#narrowKinds(type, mask, false),
		);
		const holds = operator === T_EQ_EQ || operator === T_EQ_EQ_EQ;

		this.#whenTrue = holds ? equal : unequal;
		this.#whenFalse = holds ? unequal : equal;

		return true;
	}

	/**
	 * Whether a type is one value: a literal, `true` or `false`, or a
	 * member of an enum.
	 * @param type The type ID, read through any name it is written as.
	 * @returns `true` for a unit type.
	 */
	#isUnit(type: number): boolean {
		if (type === TYPE_TRUE || type === TYPE_FALSE) {
			return true;
		}

		if (type < TYPE_INTRINSIC_COUNT) {
			return false;
		}

		const flags = this.#builder.typeField(type, TY_FLAGS);

		return (
			(flags & (TYF_UNION | TYF_TEMPLATE_LITERAL)) === 0 &&
			(flags & (TYF_LITERAL | TYF_ENUM_LITERAL)) !== 0
		);
	}

	/**
	 * The one value an expression is, where the program says so by how
	 * it is written: a literal, a name declared `const` with a literal
	 * type, or a member of an enum.
	 * @param node The expression's node index.
	 * @returns The unit type's ID, `TYPE_NONE` for any other expression.
	 */
	#unitOf(node: number): number {
		const reader = this.#reader;
		let type = TYPE_NONE;

		switch (reader.kind(node)) {
			case N_Literal: {
				const subtype = reader.field(node, NODE_A);

				if (
					subtype === LIT_STRING ||
					subtype === LIT_NUMBER ||
					subtype === LIT_BIGINT ||
					subtype === LIT_BOOLEAN
				) {
					type = this.#literalValueType(node);
				}

				break;
			}

			case N_Identifier: {
				const symbol = this.#resolvedSymbol(node, RF_VALUE);

				if (symbol !== -1 && this.#isConstant(symbol)) {
					type = this.#builder.symbolType(symbol);
				}

				break;
			}

			case N_MemberExpression: {
				const object = reader.field(node, NODE_A);
				const property = reader.field(node, NODE_B);

				if (
					(reader.flags(node) & NF_COMPUTED) === 0 &&
					reader.kind(object) === N_Identifier &&
					reader.kind(property) === N_Identifier
				) {
					const symbol = this.#resolvedSymbol(object, RF_VALUE);

					if (symbol !== -1) {
						type = this.#enumMemberType(symbol, property);
					}
				}

				break;
			}

			default:
				break;
		}

		return type !== TYPE_NONE && this.#isUnit(this.#aliasedType(type))
			? this.#aliasedType(type)
			: TYPE_NONE;
	}

	/**
	 * Reads one side of `===` or `!==` as a name and the other as one
	 * value it is compared with. Sets `#whenTrue` and `#whenFalse` when
	 * it is that.
	 * @param subject The operand that may be the name.
	 * @param other The operand it is compared with.
	 * @param operator The operator's token kind.
	 * @returns `true` when the comparison was read.
	 */
	#comparedUnit(tested: number, other: number, operator: number): boolean {
		if (operator !== T_EQ_EQ_EQ && operator !== T_NOT_EQ_EQ) {
			return false;
		}

		const subject = this.#unchained(tested);

		if (this.#reader.kind(subject) === N_CallExpression) {
			const value = this.#unitOf(other);

			return (
				value !== TYPE_NONE &&
				this.#testedPresence(
					subject,
					TEST_UNIT,
					value,
					operator === T_EQ_EQ_EQ,
				)
			);
		}

		if (this.#reader.kind(subject) === N_MemberExpression) {
			const value = this.#unitOf(other);

			return (
				value !== TYPE_NONE &&
				this.#testedMember(
					subject,
					TEST_UNIT,
					value,
					operator === T_EQ_EQ_EQ,
				)
			);
		}

		if (
			this.#reader.kind(subject) !== N_Identifier &&
			this.#reader.kind(subject) !== N_ThisExpression &&
			this.#reader.kind(subject) !== N_AssignmentExpression
		) {
			return false;
		}

		const unit = this.#unitOf(other);

		return (
			unit !== TYPE_NONE &&
			this.#unitGuards(subject, unit, operator === T_EQ_EQ_EQ)
		);
	}

	/**
	 * Sets `#whenTrue` and `#whenFalse` for a name or a property read
	 * compared with one value.
	 * @param tested The node compared: a name, or a property read.
	 * @param unit The value's type ID, a unit type.
	 * @param holds Whether the comparison holding means they are equal.
	 * @returns `true` when the comparison was read.
	 */
	#unitGuards(tested: number, unit: number, holds: boolean): boolean {
		const subject = this.#unchained(tested);
		const kind = this.#reader.kind(subject);

		if (kind === N_MemberExpression) {
			return this.#testedMember(subject, TEST_UNIT, unit, holds);
		}

		const symbol =
			kind === N_Identifier ||
			kind === N_ThisExpression ||
			kind === N_AssignmentExpression
				? this.#testedKey(subject)
				: -1;

		if (symbol === -1) {
			return false;
		}

		const type = this.#testedType;
		const equal = this.#guard(
			symbol,
			type,
			this.#narrowUnit(type, unit, true),
		);
		const unequal = this.#guard(
			symbol,
			type,
			this.#narrowUnit(type, unit, false),
		);

		this.#whenTrue = holds ? equal : unequal;
		this.#whenFalse = holds ? unequal : equal;

		return true;
	}

	/**
	 * Reads a call through a type predicate as a test of the argument the
	 * predicate is about: `isString(x)`, and as a statement,
	 * `assertString(x)`. Sets `#whenTrue` and `#whenFalse`.
	 * @param call The `CallExpression` node, the call last typed.
	 * @param asserting Whether to read an `asserts` predicate, which a
	 *      statement is, rather than one a test is.
	 * @returns `true` when the call was read.
	 */
	#testedCall(call: number, asserting: boolean): boolean {
		const reader = this.#reader;
		const builder = this.#builder;
		const predicate = this.#calledPredicate;

		if (
			this.#calledNode !== call ||
			predicate === TYPE_NONE ||
			((builder.typeField(predicate, TY_FLAGS) & TYF_VOID) !== 0) !==
				asserting
		) {
			return false;
		}

		const position = builder.typeField(predicate, TY_DATA0);
		let subject: number;

		if (position === 0) {
			// `this is T`: about what the method is called on.
			const callee = reader.field(call, NODE_A);

			if (reader.kind(callee) !== N_MemberExpression) {
				return false;
			}

			subject = reader.field(callee, NODE_A);
		} else {
			const at = position - (this.#calledThis ? 2 : 1);
			const args = reader.field(call, NODE_B);

			if (at < 0 || at >= reader.listSize(args)) {
				return false;
			}

			for (let i = 0; i < at; i++) {
				if (reader.kind(reader.listItem(args, i)) === N_SpreadElement) {
					return false;
				}
			}

			subject = reader.listItem(args, at);
		}

		const asserted = builder.typeField(predicate, TY_DATA1);

		this.#whenTrue = NO_GUARDS;
		this.#whenFalse = NO_GUARDS;
		this.#guardName(subject, (type, holds) =>
			asserted === TYPE_NONE
				? this.#narrowTruth(type, holds)
				: this.#narrowTo(type, asserted, holds),
		);

		return this.#whenTrue.length !== 0 || this.#whenFalse.length !== 0;
	}

	/**
	 * What a type predicate leaves of a type. Where it held, a
	 * constituent that is the type asserted, or one value of it, stays;
	 * a wider one becomes the type asserted, where that is one value of
	 * it; and one that certainly shares no value with it goes. Where it
	 * did not, a constituent that certainly is the type asserted goes.
	 * `unknown` and `any` become the type asserted where it held.
	 * @param type The type ID the name has where it is tested.
	 * @param asserted The type ID the predicate asserts.
	 * @param holds Whether the predicate held.
	 * @returns The type ID; the one passed in when nothing is taken away.
	 */
	#narrowTo(type: number, asserted: number, holds: boolean): number {
		const whole = this.#aliasedType(type);

		if (whole === TYPE_UNKNOWN || whole === TYPE_ANY) {
			return holds ? asserted : type;
		}

		const parts = this.#constituents(whole);
		const wanted = this.#constituents(this.#aliasedType(asserted)).map(
			part => this.#aliasedType(part),
		);
		const kept: number[] = [];
		let changed = false;

		for (let i = 0; i < parts.length; i++) {
			const part = this.#aliasedType(parts[i]);
			const narrower: number[] = [];
			let fit = FIT_NO;

			for (let j = 0; j < wanted.length && fit !== FIT_YES; j++) {
				const one = this.#assertedFit(part, wanted[j]);

				if (one === FIT_NARROWER) {
					narrower.push(wanted[j]);
					fit = FIT_MAYBE;
				} else if (one !== FIT_NO) {
					fit = one;
				}
			}

			if (!holds) {
				if (fit === FIT_YES) {
					changed = true;
				} else {
					kept.push(parts[i]);
				}
			} else if (fit === FIT_NO) {
				changed = true;
			} else if (fit !== FIT_YES && narrower.length !== 0) {
				for (let j = 0; j < narrower.length; j++) {
					kept.push(narrower[j]);
				}

				changed = true;
			} else {
				kept.push(parts[i]);
			}
		}

		if (!changed) {
			return type;
		}

		// Where none is left, the checker makes a type of both.
		if (kept.length === 0) {
			return holds ? type : TYPE_NEVER;
		}

		return this.#union(kept, 0);
	}

	/**
	 * How a type stands to one a predicate asserts.
	 * @param part The type ID tested, no union.
	 * @param wanted The type ID asserted, no union.
	 * @returns `FIT_YES` when every value of the first is one of the
	 *      second, `FIT_NARROWER` when the second is one value of the
	 *      first, `FIT_NO` when they certainly share no value, and
	 *      `FIT_MAYBE` otherwise.
	 */
	#assertedFit(part: number, wanted: number): number {
		const builder = this.#builder;

		if (
			part === wanted ||
			wanted === TYPE_UNKNOWN ||
			wanted === TYPE_ANY ||
			this.#sameType(part, wanted, MEMBER_LOOKUP_DEPTH) ||
			(this.#isUnit(part) && this.#wideOf(part) === wanted)
		) {
			return FIT_YES;
		}

		if (this.#isUnit(wanted) && this.#wideOf(wanted) === part) {
			return FIT_NARROWER;
		}

		if (wanted < TYPE_INTRINSIC_COUNT || part < TYPE_INTRINSIC_COUNT) {
			return this.#comparable(part, wanted) ? FIT_MAYBE : FIT_NO;
		}

		const shape = builder.typeField(wanted, TY_SHAPE);

		// An array of anything takes every array.
		if (
			(shape & TYS_ARRAY) !== 0 &&
			builder.poolItem(builder.typeField(wanted, TY_DATA0), 0) ===
				TYPE_ANY &&
			(builder.typeField(part, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE)) !== 0
		) {
			return FIT_YES;
		}

		if (!this.#comparable(part, wanted)) {
			return FIT_NO;
		}

		// A class or an interface: an instance, or certainly not one.
		const record = this.#recordOf(wanted);
		const named =
			(builder.typeField(record, TY_SHAPE) &
				(TYS_CLASS | TYS_INTERFACE)) !==
				0 || (shape & (TYS_REFERENCE | TYS_ARRAY)) === TYS_REFERENCE;

		return named && builder.typeField(wanted, TY_FLAGS) === TYF_OBJECT
			? this.#instanceRelation(part, record)
			: FIT_MAYBE;
	}

	/**
	 * What one of the tests this walk reads leaves of a type.
	 * @param test `TEST_TRUTH`, `TEST_KINDS`, or `TEST_UNIT`.
	 * @param operand The `TK_*` kinds a `TEST_KINDS` is about, or the
	 *      value a `TEST_UNIT` compares with.
	 * @param type The type ID tested.
	 * @param holds Whether the value was true, of those kinds, or equal.
	 * @returns The type ID; the one passed in when nothing is taken away.
	 */
	#applyTest(
		test: number,
		operand: number,
		type: number,
		holds: boolean,
	): number {
		if (test === TEST_TRUTH) {
			return this.#narrowTruth(type, holds);
		}

		return test === TEST_KINDS
			? this.#narrowKinds(type, operand, holds)
			: this.#narrowUnit(type, operand, holds);
	}

	/**
	 * The type a unit type is one value of: `boolean` for `true`, the
	 * enum for a member, the primitive for a literal.
	 * @param unit The unit type's ID.
	 * @returns The wider type's ID.
	 */
	#wideOf(unit: number): number {
		if (unit === TYPE_TRUE || unit === TYPE_FALSE) {
			return TYPE_BOOLEAN;
		}

		return (this.#builder.typeField(unit, TY_FLAGS) & TYF_ENUM_LITERAL) !==
			0
			? this.#builder.typeField(unit, TY_DATA1)
			: this.#widen(unit);
	}

	/**
	 * Whether two types may share a value, as far as this walk can tell:
	 * one type twice, a value and the type it is one of, two spellings of
	 * one value, or two types neither of which is known for a kind the
	 * other is not.
	 * @param a One type's ID.
	 * @param b The other's.
	 * @returns `false` only when they certainly share none.
	 */
	#comparable(a: number, b: number): boolean {
		if (a === b) {
			return true;
		}

		const builder = this.#builder;
		const unitA = this.#isUnit(a);
		const unitB = this.#isUnit(b);

		if (
			(unitA && this.#wideOf(a) === b) ||
			(unitB && this.#wideOf(b) === a)
		) {
			return true;
		}

		if (unitA && unitB) {
			const flags = builder.typeField(a, TY_FLAGS);

			// A member of an enum may be any number or string.
			if (
				((flags | builder.typeField(b, TY_FLAGS)) &
					TYF_ENUM_LITERAL) !==
				0
			) {
				return true;
			}

			return (
				flags === builder.typeField(b, TY_FLAGS) &&
				this.#sameUnit(a, b) !== UNIT_DIFFERENT
			);
		}

		const kindA = this.#typeofKind(a, MEMBER_LOOKUP_DEPTH);
		const kindB = this.#typeofKind(b, MEMBER_LOOKUP_DEPTH);
		const truth = TK_BOOLEAN | TK_TRUE | TK_FALSE;

		if (kindA === 0 || kindB === 0) {
			return true;
		}

		return (
			(kindA & kindB) !== 0 ||
			((kindA & truth) !== 0 && (kindB & truth) !== 0)
		);
	}

	/**
	 * Narrows a name by a test of one of its members, where the member
	 * tells the constituents of the name's type apart: `s.kind === "a"`.
	 * The checker's rule is followed. The member's type across the
	 * constituents — a value absorbed by a wider type beside it — is put
	 * through the test, and a constituent stays where its own member may
	 * still share a value with what is left. A member is one that tells
	 * constituents apart only when it is not the same in all of them and
	 * is one value, `null`, or `undefined` in at least one.
	 * @param member The `MemberExpression` tested.
	 * @param test `TEST_TRUTH`, `TEST_KINDS`, or `TEST_UNIT`.
	 * @param operand What the test is about: see `#applyTest()`.
	 * @param positive Whether the test holding means true, of those
	 *      kinds, or equal, rather than the opposite.
	 * @returns `true` when the test was read as one of a discriminant.
	 */
	#discriminated(
		member: number,
		test: number,
		operand: number,
		positive: boolean,
	): boolean {
		const reader = this.#reader;
		const object = reader.field(member, NODE_A);
		const property = reader.field(member, NODE_B);

		if (
			(reader.flags(member) & NF_COMPUTED) !== 0 ||
			(reader.kind(object) !== N_Identifier &&
				reader.kind(object) !== N_ThisExpression) ||
			reader.kind(property) !== N_Identifier
		) {
			return false;
		}

		/*
		 * Read through `?.`, the member tells apart the constituents that
		 * have it. Where the test went a way `undefined` does not, the
		 * object is none of the ones that are `null` or `undefined`;
		 * where it went the way `undefined` goes, it may be any of those
		 * as well as whichever of the others the test leaves.
		 */
		const optional = (reader.flags(member) & NF_OPTIONAL) !== 0;

		const symbol = this.#testedKey(object);

		if (symbol === -1) {
			return false;
		}

		const type = this.#testedType;
		let parts = this.#constituents(this.#aliasedType(type));
		const name = this.#ast.name(property);
		const held: number[][] = [];
		const all: number[] = [];
		let telling = false;
		let uniform = true;

		// The constituents a `?.` stops short on.
		const absent: number[] = [];

		if (optional) {
			parts = parts.filter(part => {
				const flags = this.#builder.typeField(
					this.#aliasedType(part),
					TY_FLAGS,
				);

				if (flags === 0 || (flags & ~TYF_NULLISH) !== 0) {
					return true;
				}

				absent.push(part);

				return false;
			});
		}

		if (parts.length < 2) {
			return false;
		}

		for (let i = 0; i < parts.length; i++) {
			const read = this.#memberType(parts[i], name, MEMBER_LOOKUP_DEPTH);

			if (read === TYPE_NONE) {
				return false;
			}

			const flat = this.#constituents(this.#aliasedType(read));

			for (let j = 0; j < flat.length; j++) {
				flat[j] = this.#aliasedType(flat[j]);
				telling ||=
					this.#isUnit(flat[j]) ||
					flat[j] === TYPE_NULL ||
					flat[j] === TYPE_UNDEFINED;

				if (!all.includes(flat[j])) {
					all.push(flat[j]);
					uniform &&= i === 0;
				}
			}

			uniform &&= flat.length === held[0]?.length || i === 0;
			held.push(flat);
		}

		if (!telling || uniform) {
			return false;
		}

		// A value beside the type it is one of adds nothing to it.
		const reduced = all.filter(
			part => !this.#isUnit(part) || !all.includes(this.#wideOf(part)),
		);
		const whole = this.#union(reduced, 0);
		const guards: (readonly number[])[] = [];

		for (let side = 0; side < 2; side++) {
			const left = this.#applyTest(test, operand, whole, side === 0);
			const remaining =
				left === TYPE_NEVER
					? []
					: this.#constituents(this.#aliasedType(left)).map(part =>
							this.#aliasedType(part),
						);
			const kept: number[] = [];

			for (let i = 0; i < parts.length; i++) {
				if (
					held[i].some(one =>
						remaining.some(other => this.#comparable(one, other)),
					)
				) {
					kept.push(parts[i]);
				}
			}

			// The chain may have stopped short on this side.
			const short =
				optional && this.#undefinedGoes(test, operand, side === 0);

			if (
				optional
					? short && kept.length === parts.length
					: kept.length === parts.length
			) {
				guards.push(NO_GUARDS);
				continue;
			}

			if (short) {
				for (let i = 0; i < absent.length; i++) {
					kept.push(absent[i]);
				}
			}

			guards.push([
				symbol,
				kept.length === 0 ? TYPE_NEVER : this.#union(kept, 0),
			]);
		}

		this.#whenTrue = guards[positive ? 0 : 1];
		this.#whenFalse = guards[positive ? 1 : 0];

		return true;
	}

	/**
	 * A type with what a strict comparison with one value rules out taken
	 * away. Where the two are equal, the type is that value wherever it
	 * could be: a constituent that is the value stays, the primitive or
	 * the enum the value is one of becomes the value, and a constituent
	 * that is another value, or of another kind altogether, goes. Where
	 * they are not equal, only a constituent that is exactly the value
	 * goes, and `boolean` loses the half compared with. A constituent
	 * the comparison says nothing certain of stays either way.
	 * @param type The type ID the name has where it is tested.
	 * @param unit The value's type ID, a unit type.
	 * @param holds Whether the two were equal.
	 * @returns The type ID; the one passed in when nothing is taken away.
	 */
	#narrowUnit(type: number, unit: number, holds: boolean): number {
		const builder = this.#builder;
		const parts = this.#constituents(this.#aliasedType(type));
		const flags = builder.typeField(unit, TY_FLAGS);
		const isBoolean = unit === TYPE_TRUE || unit === TYPE_FALSE;
		const isEnum = (flags & TYF_ENUM_LITERAL) !== 0;
		const kept: number[] = [];
		let wide = builder.typeField(unit, TY_DATA1);
		let kinds = 0;
		let changed = false;

		if (isBoolean) {
			wide = TYPE_BOOLEAN;
			kinds = TK_BOOLEAN | TK_TRUE | TK_FALSE;
		} else if (!isEnum) {
			wide = this.#widen(unit);
			kinds = this.#typeofKind(unit, MEMBER_LOOKUP_DEPTH);
		}

		for (let i = 0; i < parts.length; i++) {
			const part = this.#aliasedType(parts[i]);
			const same =
				part === unit
					? UNIT_SAME
					: this.#isUnit(part) &&
						  !isEnum &&
						  builder.typeField(part, TY_FLAGS) === flags
						? this.#sameUnit(part, unit)
						: UNIT_UNKNOWN;

			if (!holds) {
				if (same === UNIT_SAME) {
					changed = true;
				} else if (isBoolean && part === TYPE_BOOLEAN) {
					kept.push(unit === TYPE_TRUE ? TYPE_FALSE : TYPE_TRUE);
					changed = true;
				} else {
					kept.push(parts[i]);
				}

				continue;
			}

			if (same === UNIT_SAME) {
				kept.push(parts[i]);
			} else if (part === wide) {
				kept.push(unit);
				changed = true;
			} else if (same === UNIT_DIFFERENT) {
				changed = true;
			} else {
				const kind = isEnum
					? 0
					: this.#typeofKind(part, MEMBER_LOOKUP_DEPTH);

				// Another kind of value altogether is never equal to it.
				if (kind !== 0 && kinds !== 0 && (kind & kinds) === 0) {
					changed = true;
				} else {
					kept.push(parts[i]);
				}
			}
		}

		if (!changed) {
			return type;
		}

		return kept.length === 0 ? TYPE_NEVER : this.#union(kept, 0);
	}

	/**
	 * A union with the constituents a test rules out taken away. A
	 * constituent goes only when every value of it is of a kind the test
	 * rules out; one whose kind is not known stays, whichever way the test
	 * went. An `any` is no union, and the one thing that narrows it is a
	 * `typeof` comparison that held and names a primitive.
	 * @param type The type ID the name has where it is tested.
	 * @param mask The `TK_*` kinds the test is about.
	 * @param keep `true` to keep the constituents of those kinds, `false`
	 *      to keep the others.
	 * @returns The type ID; the one passed in when nothing is taken away.
	 */
	#narrowKinds(type: number, mask: number, keep: boolean): number {
		const builder = this.#builder;
		const union = this.#aliasedType(type);

		// An `any` that `typeof` calls a primitive is that primitive.
		if (union === TYPE_ANY && keep && (mask & TK_TYPEOF) !== 0) {
			const primitive = typeofPrimitive(mask);

			return primitive === TYPE_NONE ? type : primitive;
		}

		if (
			union < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(union, TY_FLAGS) & TYF_UNION) === 0
		) {
			return type;
		}

		const pool = builder.typeField(union, TY_DATA0);
		const count = builder.poolCount(pool);
		const parts: number[] = [];
		let changed = false;

		for (let i = 0; i < count; i++) {
			const part = builder.poolItem(pool, i);
			const kind = this.#typeofKind(part, MEMBER_LOOKUP_DEPTH);

			if (kind !== 0 && ((kind & mask) !== 0) !== keep) {
				changed = true;
			} else {
				parts.push(part);
			}
		}

		if (!changed) {
			return type;
		}

		return parts.length === 0 ? TYPE_NEVER : this.#union(parts, 0);
	}

	/**
	 * A type with what a test of its truth rules out taken away: the
	 * constituents that are never true, or never false, and one half of
	 * `boolean`.
	 * @param type The type ID the name has where it is tested.
	 * @param holds Whether the value passed for true.
	 * @returns The type ID; the one passed in when nothing is taken away.
	 */
	#narrowTruth(type: number, holds: boolean): number {
		const builder = this.#builder;
		const half = holds ? TYPE_TRUE : TYPE_FALSE;
		const narrowed = this.#narrowKinds(
			type,
			holds ? TK_FALSY : TK_TRUTHY,
			false,
		);
		const union = this.#aliasedType(narrowed);

		if (union === TYPE_BOOLEAN) {
			return half;
		}

		if (
			union < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(union, TY_FLAGS) & TYF_UNION) === 0
		) {
			return narrowed;
		}

		const pool = builder.typeField(union, TY_DATA0);
		const count = builder.poolCount(pool);
		const parts: number[] = [];
		let changed = false;

		for (let i = 0; i < count; i++) {
			const part = builder.poolItem(pool, i);

			changed ||= part === TYPE_BOOLEAN;
			parts.push(part === TYPE_BOOLEAN ? half : part);
		}

		return changed ? this.#union(parts, 0) : narrowed;
	}

	/**
	 * What kind of value a type holds, when every value of it is of one
	 * kind and the program says which.
	 * @param id The type ID.
	 * @param depth How many names and bases remain to follow.
	 * @returns One `TK_*` kind, `0` when the type is not known for one.
	 */
	#typeofKind(id: number, depth: number): number {
		switch (id) {
			case TYPE_STRING:
				return TK_STRING;
			case TYPE_NUMBER:
				return TK_NUMBER;
			case TYPE_BIGINT:
				return TK_BIGINT;
			case TYPE_BOOLEAN:
				return TK_BOOLEAN;
			case TYPE_SYMBOL:
				return TK_SYMBOL;
			case TYPE_UNDEFINED:
				return TK_UNDEFINED;
			case TYPE_NULL:
				return TK_NULL;
			case TYPE_TRUE:
				return TK_TRUE;
			case TYPE_FALSE:
				return TK_FALSE;
			default:
				break;
		}

		if (id < TYPE_INTRINSIC_COUNT || depth === 0) {
			return 0;
		}

		const builder = this.#builder;
		const shape = builder.typeField(id, TY_SHAPE);

		if ((shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0) {
			return 0;
		}

		// A name is whatever it names; only an array's is known unread.
		if ((shape & TYS_REFERENCE) !== 0) {
			if ((shape & TYS_ARRAY) !== 0) {
				return TK_OBJECT;
			}

			const target = builder.symbolField(
				builder.typeField(id, TY_SYMBOL) - 1,
				SY_TARGET,
			);

			return target === 0
				? 0
				: this.#typeofKind(builder.declaredType(target - 1), depth - 1);
		}

		switch (builder.typeField(id, TY_FLAGS)) {
			case TYF_STRING_LITERAL:
			case TYF_TEMPLATE_LITERAL:
				return TK_STRING;
			case TYF_NUMBER_LITERAL:
				return TK_NUMBER;
			case TYF_BIGINT_LITERAL:
				return TK_BIGINT;
			case TYF_OBJECT:
				break;
			default:
				return 0;
		}

		if (
			(shape &
				(TYS_FUNCTION |
					TYS_CONSTRUCTOR |
					TYS_OVERLOADED |
					TYS_CALLABLE)) !==
			0
		) {
			return TK_FUNCTION;
		}

		if ((shape & (TYS_ARRAY | TYS_TUPLE)) !== 0) {
			return TK_OBJECT;
		}

		// A base out of reach might make the values functions.
		if ((shape & (TYS_CLASS | TYS_INTERFACE)) !== 0) {
			const pool = builder.typeField(id, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (
					this.#typeofKind(builder.poolItem(pool, i), depth - 1) !==
					TK_OBJECT
				) {
					return 0;
				}
			}

			return TK_OBJECT;
		}

		// `{}` takes every value but `null` and `undefined`.
		return (shape & TYS_ANONYMOUS) !== 0 &&
			builder.typeField(id, TY_MEMBER_COUNT) !== 0
			? TK_OBJECT
			: 0;
	}

	/**
	 * Whether the type an assertion names is `const`: `x as const`, or the
	 * older `<const>x`. It names no type — it asks for the expression's own
	 * type, read without widening — so it is never converted.
	 * @param node The asserted type node's index.
	 * @returns `true` for a `const` assertion.
	 */
	#isConstAssertion(node: number): boolean {
		const reader = this.#reader;

		if (
			reader.kind(node) !== N_TSTypeReference ||
			reader.field(node, NODE_B) !== 0
		) {
			return false;
		}

		const name = reader.field(node, NODE_A);

		return (
			reader.kind(name) === N_Identifier &&
			this.#ast.name(name) === "const"
		);
	}

	/**
	 * Whether an expression makes a symbol where it stands: a call of
	 * `Symbol` or of `Symbol.for`, with `Symbol` the global.
	 * @param node The expression node's index.
	 * @returns `true` for such a call.
	 */
	#makesSymbol(node: number): boolean {
		const reader = this.#reader;

		if (reader.kind(node) !== N_CallExpression) {
			return false;
		}

		let callee = reader.field(node, NODE_A);

		if (
			reader.kind(callee) === N_MemberExpression &&
			(reader.flags(callee) & NF_COMPUTED) === 0 &&
			reader.kind(reader.field(callee, NODE_B)) === N_Identifier &&
			this.#ast.name(reader.field(callee, NODE_B)) === "for"
		) {
			callee = reader.field(callee, NODE_A);
		}

		return (
			reader.kind(callee) === N_Identifier &&
			this.#ast.name(callee) === "Symbol" &&
			this.#resolvedSymbol(callee, RF_VALUE) === -1
		);
	}

	/**
	 * Whether an expression is a name whose one declaration states its
	 * type: a variable or a parameter written with an annotation. The type
	 * read from it is the one the program stated, so a literal type it
	 * carries did not come from a literal expression and is not widened.
	 * @param node The expression node's index.
	 * @returns `true` for such a name.
	 */
	#isAnnotatedName(node: number): boolean {
		const reader = this.#reader;

		if (reader.kind(node) !== N_Identifier) {
			return false;
		}

		const symbol = this.#resolvedSymbol(node, RF_VALUE);

		if (symbol === -1) {
			return false;
		}

		const scope = this.#scope;
		const defs = scope.listItems(scope.symbolField(symbol, V_DEFINITIONS));

		if (defs.length !== 1) {
			return false;
		}

		const name = this.#nodeAt(scope.definitionField(defs[0], D_NAME));

		return (
			reader.kind(name) === N_Identifier &&
			reader.field(name, NODE_B) !== 0
		);
	}

	/**
	 * Whether an expression is a type assertion, `x as T` or `<T>x`. Its
	 * type is one the program stated, so it is not widened the way a
	 * literal written bare is.
	 * @param node The expression's node index.
	 * @returns `true` for an assertion.
	 */
	#isAssertion(node: number): boolean {
		const kind = this.#reader.kind(node);

		return kind === N_TSAsExpression || kind === N_TSTypeAssertion;
	}

	/**
	 * Types an expression in a const context. The context reaches the
	 * literals written directly under the assertion — an object literal's
	 * property values and an array literal's elements, at any depth — and
	 * nothing else: any other expression is typed as it always is.
	 * @param node The expression node's index.
	 * @returns The node's type ID, `TYPE_NONE` when nothing can be said.
	 */
	#expressConst(node: number): number {
		switch (this.#reader.kind(node)) {
			case N_ObjectExpression:
				return this.#expressObject(node, true);
			case N_ArrayExpression:
				return this.#expressConstArray(node);
			default:
				return this.#express(node);
		}
	}

	/**
	 * Types an array literal in a const context as the readonly tuple of its
	 * elements, each kept as written. The record's node is the literal.
	 *
	 * A hole is an element of type `undefined`. A spread of an array is the
	 * tuple's rest element, and a spread of a tuple is that tuple's elements
	 * in place. The checker allows a tuple one rest element, so two or more
	 * are merged, with everything written between them, into one. A literal
	 * that comes to nothing but a rest element is the array made readonly —
	 * the normalization `#tupleType()` applies to `[...T[]]`.
	 *
	 * A literal with a spread no longer has one element per written
	 * position, so its record carries the rest markers itself, in
	 * `TY_DATA1`, where a tuple type's are read off its syntax. A spread of
	 * something whose iteration is not modeled, or an element nothing is
	 * known about, leaves the literal untyped.
	 * @param node The `ArrayExpression` node's index.
	 * @returns The type ID, `TYPE_NONE` when nothing can be said.
	 */
	#expressConstArray(node: number): number {
		const reader = this.#reader;
		const list = reader.field(node, NODE_A);
		const size = reader.listSize(list);
		const builder = this.#builder;
		const elements: number[] = [];

		// One `TUPLE_ELEMENT_*` marker per element.
		const markers: number[] = [];
		let known = true;
		let spread = false;

		for (let i = 0; i < size; i++) {
			const element = reader.listItem(list, i);

			if (element === 0) {
				elements.push(TYPE_UNDEFINED);
				markers.push(TUPLE_ELEMENT_FIXED);
				continue;
			}

			if (reader.kind(element) === N_SpreadElement) {
				spread = true;

				if (
					!this.#spreadInto(
						this.#express(reader.field(element, NODE_A)),
						element,
						elements,
						markers,
					)
				) {
					known = false;
				}

				continue;
			}

			const type = this.#expressConst(element);

			if (type === TYPE_NONE) {
				known = false;
			} else {
				elements.push(type);
				markers.push(TUPLE_ELEMENT_FIXED);
			}
		}

		if (!known) {
			return TYPE_NONE;
		}

		this.#mergeRests(elements, markers, node);

		const type =
			elements.length === 1 && markers[0] === TUPLE_ELEMENT_REST
				? this.#arrayType(
						builder.poolItem(
							builder.typeField(elements[0], TY_DATA0),
							0,
						),
						node,
						true,
					)
				: builder.addType(
						TYF_OBJECT,
						TYS_TUPLE | TYS_READONLY,
						0,
						builder.poolList(elements),
						spread ? builder.poolList(markers) : 0,
						0,
						0,
						this.#handle(node),
					);

		this.#record(node, type);

		return type;
	}

	/**
	 * Adds what a spread contributes to a const array literal's elements: an
	 * array as the rest element, a tuple as its own elements in place, and
	 * anything else that can be iterated as a rest element of what it
	 * yields.
	 * @param type The spread expression's type ID.
	 * @param node The `SpreadElement` node's index.
	 * @param elements The element type IDs so far, added to.
	 * @param markers The element markers so far, added to.
	 * @returns `false` when the spread is of nothing this can spell.
	 */
	#spreadInto(
		type: number,
		node: number,
		elements: number[],
		markers: number[],
	): boolean {
		if (type === TYPE_NONE) {
			return false;
		}

		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);

		if ((shape & TYS_ARRAY) !== 0) {
			const rest = this.#restArray(type, node);

			if (rest === TYPE_NONE) {
				return false;
			}

			elements.push(rest);
			markers.push(TUPLE_ELEMENT_REST);

			return true;
		}

		if ((shape & TYS_TUPLE) === 0) {
			// A string, or an iterable: whatever iterating it yields.
			const element = this.#elementType(type);

			if (element === TYPE_NONE) {
				return false;
			}

			elements.push(this.#arrayType(element, node));
			markers.push(TUPLE_ELEMENT_REST);

			return true;
		}

		const pool = builder.typeField(type, TY_DATA0);
		const list = this.#tupleList(type);
		const size = this.#tupleSize(type);

		for (let i = 0; i < size; i++) {
			let part = builder.poolItem(pool, i);

			if (part === TYPE_NONE) {
				return false;
			}

			if (!this.#tupleRest(type, list, i)) {
				elements.push(part);
				markers.push(
					this.#tupleOptional(type, list, i)
						? TUPLE_ELEMENT_OPTIONAL
						: TUPLE_ELEMENT_FIXED,
				);
				continue;
			}

			part = this.#restArray(part, node);

			if (part === TYPE_NONE) {
				return false;
			}

			elements.push(part);
			markers.push(TUPLE_ELEMENT_REST);
		}

		return true;
	}

	/**
	 * The array a rest element of a readonly tuple spreads: the array
	 * itself, made mutable if it was readonly, since the tuple is what is
	 * readonly and not its rest element.
	 * @param type The spread type's ID.
	 * @param node The node a new array record is written for.
	 * @returns The array type's ID, `TYPE_NONE` when the type is no array
	 *      of a known element.
	 */
	#restArray(type: number, node: number): number {
		const builder = this.#builder;
		const shape = builder.typeField(type, TY_SHAPE);
		const pool = builder.typeField(type, TY_DATA0);

		if ((shape & TYS_ARRAY) === 0 || builder.poolCount(pool) === 0) {
			return TYPE_NONE;
		}

		return (shape & TYS_READONLY) !== 0
			? this.#arrayType(builder.poolItem(pool, 0), node)
			: type;
	}

	/**
	 * Puts a tuple literal's elements in the one order the checker allows:
	 * required elements, then optional ones, then a rest element, then
	 * required ones again.
	 *
	 * An optional element with a required one after it cannot be left out,
	 * so it becomes required and admits `undefined`. Every rest element is
	 * merged into one: from the first rest to the last — or to the last
	 * optional element after it, which cannot follow a rest — the rests'
	 * element types and whatever is written between them become the one
	 * rest element's union.
	 * @param elements The element type IDs.
	 * @param markers The element markers.
	 * @param node The `ArrayExpression` node's index.
	 * @returns Nothing.
	 */
	#mergeRests(elements: number[], markers: number[], node: number): void {
		const required = markers.lastIndexOf(TUPLE_ELEMENT_FIXED);

		for (let i = 0; i < required; i++) {
			if (markers[i] === TUPLE_ELEMENT_OPTIONAL) {
				elements[i] = this.#union([elements[i], TYPE_UNDEFINED], 0);
				markers[i] = TUPLE_ELEMENT_FIXED;
			}
		}

		const first = markers.indexOf(TUPLE_ELEMENT_REST);
		const last = Math.max(
			markers.lastIndexOf(TUPLE_ELEMENT_REST),
			markers.lastIndexOf(TUPLE_ELEMENT_OPTIONAL),
		);

		if (first === -1 || first >= last) {
			return;
		}

		const builder = this.#builder;
		const parts: number[] = [];

		for (let i = first; i <= last; i++) {
			if (markers[i] === TUPLE_ELEMENT_REST) {
				parts.push(
					builder.poolItem(
						builder.typeField(elements[i], TY_DATA0),
						0,
					),
				);
				continue;
			}

			parts.push(elements[i]);

			if (markers[i] === TUPLE_ELEMENT_OPTIONAL) {
				parts.push(TYPE_UNDEFINED);
			}
		}

		elements.splice(
			first,
			last - first + 1,
			this.#arrayType(this.#union(parts, 0), node),
		);
		markers.splice(first, last - first + 1, TUPLE_ELEMENT_REST);
	}

	/**
	 * Types an array literal as `Array<union of its widened elements>`. A
	 * spread contributes what iterating it yields — an array's element, a
	 * tuple's elements, a string's characters — which is not a literal
	 * written here and so is not widened.
	 *
	 * An element an assertion produced is not a literal written bare, and
	 * the checker keeps it: `["x" as const]` is `"x"[]`. It widens the whole
	 * union as soon as one element is a bare literal, though, so
	 * `["x" as const, "y"]` is `string[]` — asserted elements stay as
	 * written only when widening changes none of the others.
	 *
	 * An array pattern that destructures the literal directly reads it as
	 * a tuple, the way the checker does: each position has its own
	 * element's type, widened on its own unless an assertion produced it.
	 * Those are collected for the pattern as the literal is typed, and
	 * the literal itself is recorded as that tuple: [1, "x"] under
	 * [a, b] is a [number, string], with a literal inside it a tuple
	 * too where the pattern has a pattern at its position. A literal with
	 * an element of unknown type stays an array.
	 * @param node The `ArrayExpression` node's index.
	 * @param positions Where to collect each position's type for a pattern
	 *      — `TYPE_NONE` for a hole, for an element of unknown type, and
	 *      from a spread on — or `null` when no pattern asks.
	 * @returns The type ID.
	 */
	#expressArray(node: number, positions: number[] | null): number {
		const reader = this.#reader;
		const list = reader.field(node, NODE_A);
		const size = reader.listSize(list);
		const parts: number[] = [];
		const pattern = this.#contextPatterns.get(node) ?? 0;

		this.#contextPatterns.delete(node);

		// The literal as a tuple, while a pattern reads it and all is known.
		let tuple: number[] | null = pattern === 0 ? null : [];
		const markers: number[] = [];

		// Where in `parts` the asserted elements sit, still unwidened.
		const asserted: number[] = [];
		let widens = false;
		let unknown = size === 0;
		let spreads = false;

		// Each element's positions, while every one is a literal of one length.
		let rows: number[][] | null = size === 0 ? null : [];

		for (let i = 0; i < size; i++) {
			const element = reader.listItem(list, i);

			if (element === 0) {
				rows = null;

				if (positions !== null) {
					positions.push(TYPE_NONE);
				}

				if (tuple !== null) {
					tuple.push(TYPE_UNDEFINED);
					markers.push(TUPLE_ELEMENT_FIXED);
				}

				continue;
			}

			if (reader.kind(element) === N_SpreadElement) {
				spreads = true;
				rows = null;

				if (positions !== null) {
					positions.push(TYPE_NONE);
				}

				// Whatever iterating the spread value yields, as written.
				const spreadType = this.#express(reader.field(element, NODE_A));
				const spread = this.#elementType(spreadType);

				if (spread === TYPE_NONE) {
					unknown = true;
				} else {
					parts.push(spread);
				}

				if (
					tuple !== null &&
					!this.#spreadInto(spreadType, element, tuple, markers)
				) {
					tuple = null;
				}

				continue;
			}

			let row: number[] | null = null;
			let type: number;

			// The pattern at this position reads what is written at it.
			if (pattern !== 0 && !spreads) {
				this.#spreadContext(element, this.#patternAt(pattern, i));
			}

			if (reader.kind(element) === N_ArrayExpression) {
				row = [];
				type = this.#expressArray(element, row);
			} else {
				type = this.#express(element);
			}

			if (
				rows !== null &&
				row !== null &&
				row.length !== 0 &&
				!row.includes(TYPE_NONE) &&
				(rows.length === 0 || rows[0].length === row.length)
			) {
				rows.push(row);
			} else {
				rows = null;
			}

			let position = TYPE_NONE;

			if (type === TYPE_NONE) {
				unknown = true;
			} else if (this.#isAssertion(element)) {
				asserted.push(parts.length);
				parts.push(type);
				position = type;
			} else {
				const widened = this.#widen(type);

				if (widened !== type) {
					widens = true;
				}

				parts.push(widened);
				position = widened;
			}

			if (positions !== null) {
				positions.push(spreads ? TYPE_NONE : position);
			}

			if (tuple !== null) {
				if (position === TYPE_NONE) {
					tuple = null;
				} else {
					tuple.push(position);
					markers.push(TUPLE_ELEMENT_FIXED);
				}
			}
		}

		if (tuple !== null) {
			this.#mergeRests(tuple, markers, node);

			// A spread of an array and nothing else is that array.
			if (tuple.length !== 1 || markers[0] !== TUPLE_ELEMENT_REST) {
				const builder = this.#builder;
				const made = builder.addType(
					TYF_OBJECT,
					TYS_TUPLE,
					0,
					builder.poolList(tuple),
					spreads ? builder.poolList(markers) : 0,
					0,
					0,
					this.#handle(node),
				);

				this.#record(node, made);

				return made;
			}
		}

		if (widens) {
			for (let i = 0; i < asserted.length; i++) {
				parts[asserted[i]] = this.#widen(parts[asserted[i]]);
			}
		}

		const element = unknown ? TYPE_UNKNOWN : this.#union(parts, 0);
		const type = this.#arrayType(element, node);

		if (rows !== null) {
			this.#rowLiterals.set(type, rows);
		}

		this.#record(node, type);

		return type;
	}

	/**
	 * The pattern at one position of an array pattern, which reads what
	 * is written at that position of the literal it destructures.
	 * @param pattern The `ArrayPattern` node's index.
	 * @param index The position.
	 * @returns The pattern's node index, `0` when the position holds none.
	 */
	#patternAt(pattern: number, index: number): number {
		const reader = this.#reader;
		const list = reader.field(pattern, NODE_A);

		return index < reader.listSize(list)
			? this.#patternOf(reader.listItem(list, index))
			: 0;
	}

	/**
	 * The pattern a destructuring target is, a default aside.
	 * @param target The target's node index, `0` for a hole.
	 * @returns The `ArrayPattern` or `ObjectPattern` node's index, `0` for
	 *      any other target.
	 */
	#patternOf(target: number): number {
		const reader = this.#reader;
		let at = target;

		if (at !== 0 && reader.kind(at) === N_AssignmentPattern) {
			at = reader.field(at, NODE_A);
		}

		return at !== 0 &&
			(reader.kind(at) === N_ArrayPattern ||
				reader.kind(at) === N_ObjectPattern)
			? at
			: 0;
	}

	/**
	 * Hands a destructuring pattern's context to the array literals it
	 * reaches in the expression it destructures, as the checker does: the
	 * expression itself, both branches of `?:`, the left operand of `||`
	 * and `??` and the right one of `&&`, the last of a comma's, what `!`
	 * asserts, and under an object pattern the value an object literal
	 * writes for each property a pattern reads. Each array literal an
	 * array pattern reaches is noted for `#expressArray()`, which hands
	 * the context on to its own elements.
	 * @param node The expression's node index.
	 * @param pattern The pattern's node index, `0` for none.
	 * @returns Nothing.
	 */
	#spreadContext(node: number, pattern: number): void {
		const reader = this.#reader;

		if (pattern === 0) {
			return;
		}

		switch (reader.kind(node)) {
			case N_ArrayExpression:
				if (
					reader.kind(pattern) === N_ArrayPattern &&
					this.#tuplePattern(pattern) !== 0
				) {
					this.#contextPatterns.set(node, pattern);
				}

				return;

			case N_ObjectExpression: {
				if (reader.kind(pattern) !== N_ObjectPattern) {
					return;
				}

				const list = reader.field(pattern, NODE_A);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					const property = reader.listItem(list, i);

					if (reader.kind(property) !== N_Property) {
						continue;
					}

					const inner = this.#patternOf(
						reader.field(property, NODE_B),
					);
					const key = reader.field(property, NODE_A);
					const name =
						inner === 0
							? null
							: (reader.flags(property) & NF_COMPUTED) === 0
								? this.#keyName(key)
								: this.#constantKey(key);

					if (name !== null) {
						const value = this.#literalProperty(node, name);

						if (value !== node) {
							this.#spreadContext(value, inner);
						}
					}
				}

				return;
			}

			case N_ConditionalExpression:
				this.#spreadContext(reader.field(node, NODE_B), pattern);
				this.#spreadContext(reader.field(node, NODE_C), pattern);
				return;

			/*
			 * The right operand of `&&` is read by the pattern. That of
			 * `||` and `??` is read by the type of the left operand, so
			 * the pattern reaches it only where that type has a tuple in
			 * it: `#expressLogical()` decides once the left is typed.
			 */
			case N_LogicalExpression:
				if (reader.field(node, NODE_C) === T_AMPAMP) {
					this.#spreadContext(reader.field(node, NODE_B), pattern);
				} else {
					this.#spreadContext(reader.field(node, NODE_A), pattern);
					this.#logicalPatterns.set(node, pattern);
				}

				return;

			case N_SequenceExpression: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);

				if (size !== 0) {
					this.#spreadContext(
						reader.listItem(list, size - 1),
						pattern,
					);
				}

				return;
			}

			case N_TSNonNullExpression:
				this.#spreadContext(reader.field(node, NODE_A), pattern);
				return;

			default:
		}
	}

	/**
	 * An array pattern, when it makes a tuple of the array literal it
	 * destructures: one with a position to read. An empty pattern and one
	 * that is a rest element alone ask for an array.
	 * @param pattern The `ArrayPattern` node's index.
	 * @returns The pattern, or `0`.
	 */
	#tuplePattern(pattern: number): number {
		const reader = this.#reader;
		const list = reader.field(pattern, NODE_A);
		const size = reader.listSize(list);
		const only = size === 1 ? reader.listItem(list, 0) : 0;

		return size === 0 || (only !== 0 && reader.kind(only) === N_RestElement)
			? 0
			: pattern;
	}

	/**
	 * Types an object literal as an anonymous object with the properties it
	 * spells out. In a const context each property is readonly and keeps its
	 * value's type as written, where it would otherwise be widened — unless
	 * the value is a type assertion, whose type the program stated.
	 *
	 * Inside a method of an object literal `this` is the literal — unless
	 * something around the literal says what type it is to be, in which
	 * case `this` is that type, which is the checker's to work out. So only
	 * a literal with nothing around it to say so is typed that way: the
	 * initializer of a declaration with no annotation, and a literal that
	 * is a property's value in one. Its members are collected first, from
	 * the signatures of its functions, and the bodies of those functions
	 * are typed after its record exists.
	 * @param node The `ObjectExpression` node's index.
	 * @param constContext Whether a `const` assertion applies to the literal.
	 * @param ownThis Whether `this` inside the literal's functions is the
	 *      literal's own type.
	 * @returns The type ID.
	 */
	#expressObject(
		node: number,
		constContext = false,
		ownThis = false,
	): number {
		const reader = this.#reader;
		const list = reader.field(node, NODE_A);
		const size = reader.listSize(list);
		const entries: MemberEntry[] = [];

		// The functions whose bodies wait for the literal's own type.
		const waiting: number[] = [];

		// Which property each of them is the value of.
		const waitingAt: number[] = [];
		let inexact = false;

		for (let i = 0; i < size; i++) {
			const property = reader.listItem(list, i);

			if (reader.kind(property) !== N_Property) {
				// A spread: whatever it adds is not in the member list.
				this.#eachChild(property, child => this.#express(child));
				inexact = true;

				/*
				 * It may write over any member under a symbol before it,
				 * so none of those is known any longer.
				 */
				for (let e = entries.length - 1; e >= 0; e--) {
					if ((entries[e].flags & ENTRY_EXTRA) !== 0) {
						entries.splice(e, 1);
					}
				}

				entries.push(this.#openEntry());
				continue;
			}

			const flags = reader.flags(property);
			const value = reader.field(property, NODE_B);
			const methodKind = (flags & MKIND_MASK) >>> MKIND_SHIFT;

			if ((flags & NF_COMPUTED) !== 0) {
				const key = reader.field(property, NODE_A);

				this.#express(key);

				const computed = constContext
					? this.#expressConst(value)
					: this.#express(value);
				const symbol = this.#symbolName(key);

				inexact = true;

				// Any other key names no member the record can hold.
				if (symbol === 0) {
					entries.push(this.#openEntry());
					continue;
				}

				const accessor =
					methodKind === MKIND_GET || methodKind === MKIND_SET;

				/*
				 * A member written again takes the place of the one
				 * before it, but for a getter beside its setter.
				 */
				for (let e = entries.length - 1; e >= 0; e--) {
					if (
						entries[e].name === symbol &&
						(entries[e].flags & (ENTRY_EXTRA | ENTRY_OPEN)) ===
							ENTRY_EXTRA &&
						!(
							accessor &&
							(entries[e].flags & (TMF_GETTER | TMF_SETTER)) !== 0
						)
					) {
						entries.splice(e, 1);
					}
				}

				entries.push(
					accessor
						? this.#accessorEntry(
								symbol,
								computed,
								methodKind,
								TMF_SYMBOL | ENTRY_EXTRA,
								property,
							)
						: {
								name: symbol,
								type:
									constContext || this.#isAssertion(value)
										? computed
										: this.#widen(computed),
								flags:
									((flags & NF_METHOD) !== 0
										? TMF_METHOD
										: 0) |
									(constContext ? TMF_READONLY : 0) |
									TMF_SYMBOL |
									ENTRY_EXTRA,
								node: this.#handle(property),
							},
				);
				continue;
			}

			const valueKind = reader.kind(value);
			let valueType: number;

			if (ownThis && valueKind === N_FunctionExpression) {
				// Its signature is known; its body is typed below.
				valueType = this.#functionType(value);
				waiting.push(value);
				waitingAt.push(i);
			} else if (ownThis && valueKind === N_ObjectExpression) {
				valueType = this.#expressObject(value, false, true);
			} else if (constContext) {
				valueType = this.#expressConst(value);
			} else {
				valueType = this.#express(value);
			}

			const name = this.#memberName(reader.field(property, NODE_A));

			if (methodKind === MKIND_GET || methodKind === MKIND_SET) {
				// The value is a function expression, so it always typed.
				entries.push(
					this.#accessorEntry(
						name,
						valueType,
						methodKind,
						0,
						property,
					),
				);
				continue;
			}

			entries.push({
				name,
				type:
					constContext || this.#isAssertion(value)
						? valueType
						: this.#widen(valueType),
				flags:
					((flags & NF_METHOD) !== 0 ? TMF_METHOD : 0) |
					(constContext ? TMF_READONLY : 0),
				node: this.#handle(property),
			});
		}

		const [first, count] = this.#writeMembers(entries);
		const type = this.#builder.addType(
			TYF_OBJECT,
			TYS_ANONYMOUS | (inexact ? TYS_INEXACT : 0),
			0,
			0,
			0,
			first,
			count,
			this.#handle(node),
		);

		// The members under a symbol, which the run has no place for.
		this.#noteExtra(type);
		this.#record(node, type);

		for (let i = 0; i < waiting.length; i++) {
			const property = reader.listItem(list, waitingAt[i]);

			this.#freeFunction = waiting[i];

			const method = this.#expressFunction(waiting[i], type);

			// A getter with no annotation is what its body returns.
			if (
				(reader.flags(property) & MKIND_MASK) >>> MKIND_SHIFT ===
				MKIND_GET
			) {
				this.#patchGetter(
					type,
					this.#builder.stringAt(
						this.#memberName(reader.field(property, NODE_A)),
					),
					this.#builder.typeField(method, TY_DATA1),
				);
			}
		}

		return type;
	}

	/**
	 * Types a unary operator by its fixed result.
	 * @param node The `UnaryExpression` node's index.
	 * @returns The type ID.
	 */
	#expressUnary(node: number): number {
		const reader = this.#reader;
		const operand = this.#express(reader.field(node, NODE_A));
		const operator = reader.field(node, NODE_B);
		const signed = this.#signedLiteral(node, operator, operand);
		let type: number;

		if (signed !== TYPE_NONE) {
			this.#record(node, signed);

			return signed;
		}

		switch (operator) {
			case T_NOT:
				type = TYPE_BOOLEAN;
				break;
			case T_typeof:
				type = TYPE_STRING;
				break;
			case T_void:
				type = TYPE_UNDEFINED;
				break;
			case T_delete:
				type = TYPE_BOOLEAN;
				break;
			case T_PLUS:
				// `+x` coerces to a number; a bigint operand throws instead.
				type = TYPE_NUMBER;
				break;
			case T_MINUS:
			case T_TILDE:
				type = this.#numericResult(operand, TYPE_NONE);
				break;
			default:
				type = TYPE_NONE;
				break;
		}

		this.#record(node, type);

		return type;
	}

	/**
	 * `bigint` when the operand is bigint-like, `number` when it is anything
	 * else known, the fallback when it is untyped.
	 * @param operand The operand's type ID.
	 * @param fallback What an untyped operand yields.
	 * @returns The type ID.
	 */
	#numericResult(operand: number, fallback: number): number {
		if (operand === TYPE_NONE) {
			return fallback;
		}

		return (this.#builder.typeField(operand, TY_FLAGS) &
			TYF_BIGINT_LIKE) !==
			0
			? TYPE_BIGINT
			: TYPE_NUMBER;
	}

	/**
	 * Types a binary operator by its fixed result.
	 * @param node The `BinaryExpression` node's index.
	 * @returns The type ID.
	 */
	#expressBinary(node: number): number {
		const reader = this.#reader;
		const left = this.#express(reader.field(node, NODE_A));
		const right = this.#express(reader.field(node, NODE_B));
		const operator = reader.field(node, NODE_C);
		const type = this.#binaryResult(operator, left, right);

		this.#record(node, type);

		return type;
	}

	/**
	 * The result type of a binary operator over two operand types.
	 * @param operator The operator's token kind.
	 * @param left The left operand's type ID.
	 * @param right The right operand's type ID.
	 * @returns The type ID.
	 */
	#binaryResult(operator: number, left: number, right: number): number {
		// Comparisons, `in`, and `instanceof` always produce a boolean.
		if (
			(operator >= T_EQ_EQ && operator <= T_GT_EQ) ||
			operator === T_in ||
			operator === T_instanceof
		) {
			return TYPE_BOOLEAN;
		}

		const builder = this.#builder;
		const leftFlags =
			left === TYPE_NONE ? 0 : builder.typeField(left, TY_FLAGS);
		const rightFlags =
			right === TYPE_NONE ? 0 : builder.typeField(right, TY_FLAGS);

		/*
		 * `+` concatenates as soon as one operand is a string, whatever the
		 * other is, and adds only when both are numbers or both bigints. An
		 * operand that is merely *sometimes* a string — `string | number` —
		 * settles neither, and neither does one of unknown type.
		 */
		if (operator === T_PLUS) {
			const leftBase = this.#operandBase(left);
			const rightBase = this.#operandBase(right);

			if (leftBase === IB_STRING || rightBase === IB_STRING) {
				return TYPE_STRING;
			}

			if (leftBase === IB_NUMBER && rightBase === IB_NUMBER) {
				return TYPE_NUMBER;
			}

			return leftBase === IB_BIGINT && rightBase === IB_BIGINT
				? TYPE_BIGINT
				: TYPE_NONE;
		}

		/*
		 * The remaining arithmetic never concatenates, but two untyped
		 * operands could still both be bigints, so at least one operand has
		 * to be known before the result is.
		 */
		if (left === TYPE_NONE && right === TYPE_NONE) {
			return TYPE_NONE;
		}

		return ((leftFlags | rightFlags) & TYF_BIGINT_LIKE) !== 0
			? TYPE_BIGINT
			: TYPE_NUMBER;
	}

	/**
	 * The primitive every value of an operand's type belongs to: the one
	 * all of a union's constituents share, read through the names they are
	 * written as.
	 * @param type The operand's type ID, or `TYPE_NONE`.
	 * @returns One of the `IB_*` bases, `0` when there is no single one.
	 */
	#operandBase(type: number): number {
		if (type === TYPE_NONE) {
			return 0;
		}

		const builder = this.#builder;

		if ((builder.typeField(type, TY_FLAGS) & TYF_UNION) === 0) {
			return (
				this.#intersectionKind(type, INTERSECTION_NAME_DEPTH) >>>
				IK_BASE_SHIFT
			);
		}

		const pool = builder.typeField(type, TY_DATA0);
		const count = builder.poolCount(pool);
		let base = 0;

		for (let i = 0; i < count; i++) {
			const part = this.#operandBase(builder.poolItem(pool, i));

			if (part === 0 || (i > 0 && part !== base)) {
				return 0;
			}

			base = part;
		}

		return base;
	}

	/**
	 * The result type of a compound assignment, which is also what the
	 * target holds after it.
	 *
	 * `&&=`, `||=`, and `??=` keep the target or assign the right
	 * operand, so the result is the union `&&`, `||`, and `??` make:
	 * what the target passes on, and the value assigned. The checker
	 * reads that value against the type the target is declared with —
	 * the `[]` of `list ??= []` is a `number[]` to it — so where the
	 * target is declared with a union, the value is taken as the
	 * constituents of it the right operand may be one of. The arithmetic
	 * compounds reuse the binary rules with the assignment token mapped
	 * back to its operator.
	 * @param node The `AssignmentExpression` node's index.
	 * @param left The target's type ID where it is assigned to.
	 * @param right The right operand's type ID.
	 * @param declared The type ID the target is declared with, or
	 *      `TYPE_NONE`.
	 * @returns The type ID.
	 */
	#compoundResult(
		node: number,
		left: number,
		right: number,
		declared: number,
	): number {
		const reader = this.#reader;
		const operator = reader.field(node, NODE_C);

		if (operator >= T_ASSIGN_AMPAMP && operator <= T_ASSIGN_QQ) {
			if (left === TYPE_NONE || right === TYPE_NONE) {
				return TYPE_NONE;
			}

			let logical = T_PIPEPIPE;

			if (operator === T_ASSIGN_AMPAMP) {
				logical = T_AMPAMP;
			} else if (operator === T_ASSIGN_QQ) {
				logical = T_ASSIGN_QQ;
			}

			const fitted = this.#assignedGuard(0, declared, right);

			return this.#union(
				[
					this.#passedOn(left, logical),
					fitted.length === 0 ? right : fitted[1],
				],
				node,
			);
		}

		if (operator === T_ASSIGN_PLUS) {
			return this.#binaryResult(T_PLUS, left, right);
		}

		if (left === TYPE_NONE) {
			return this.#numericResult(right, TYPE_NONE);
		}

		const builder = this.#builder;
		const flags =
			builder.typeField(left, TY_FLAGS) |
			(right === TYPE_NONE ? 0 : builder.typeField(right, TY_FLAGS));

		return (flags & TYF_BIGINT_LIKE) !== 0 ? TYPE_BIGINT : TYPE_NUMBER;
	}

	/**
	 * Types a call through its callee's declared return type.
	 * @param node The `CallExpression` node's index.
	 * @returns The type ID.
	 */
	#expressCall(node: number): number {
		const reader = this.#reader;

		this.#typeAhead(reader.field(node, NODE_A));

		const callee = this.#calleeType(
			this.#chainLink(
				this.#express(reader.field(node, NODE_A)),
				(reader.flags(node) & NF_OPTIONAL) !== 0,
			),
		);

		// What a member the call is made through is read off.
		const through =
			callee === TYPE_NONE &&
			reader.kind(reader.field(node, NODE_A)) === N_MemberExpression &&
			this.#memberNode === reader.field(node, NODE_A)
				? this.#memberObject
				: TYPE_NONE;
		const args = reader.field(node, NODE_B);
		const size = reader.listSize(args);
		let type = TYPE_NONE;
		let types: number[] | null = null;

		// The one signature the call goes through, when it is known.
		let signature = TYPE_NONE;

		if (callee === TYPE_ANY) {
			// A call of an `any` is `any`, whatever it is passed.
			type = TYPE_ANY;
		} else if (
			callee !== TYPE_NONE &&
			(this.#builder.typeField(callee, TY_FLAGS) & TYF_UNION) !== 0
		) {
			type = this.#unionReturn(callee);
		} else if (callee !== TYPE_NONE) {
			const shape = this.#builder.typeField(callee, TY_SHAPE);

			if (
				(shape & TYS_FUNCTION) !== 0 &&
				(shape & TYS_CONSTRUCTOR) === 0
			) {
				type = this.#builder.typeField(callee, TY_DATA1);

				/*
				 * Overloads that return different types leave the answer
				 * to which one the call selects, and the arguments' types
				 * are what that turns on.
				 */
				if (type === TYPE_NONE && (shape & TYS_OVERLOADED) !== 0) {
					types = [];
				}

				if ((shape & TYS_OVERLOADED) === 0) {
					signature = callee;

					// Its own type parameters are inferred from the arguments.
					if (
						type !== TYPE_NONE &&
						reader.field(node, NODE_C) === 0 &&
						this.#ownParameters(callee).length > 0
					) {
						types = [];
					}
				}
			}
		}

		/*
		 * A function written as an argument takes the types of its
		 * parameters from the parameter it is passed to, so it is typed
		 * after the arguments that say what that parameter's type is.
		 */
		const overloaded =
			signature === TYPE_NONE &&
			callee !== TYPE_NONE &&
			(this.#builder.typeField(callee, TY_FLAGS) & TYF_UNION) === 0 &&
			(this.#builder.typeField(callee, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) ===
				(TYS_FUNCTION | TYS_OVERLOADED);
		const waiting =
			signature === TYPE_NONE && !overloaded
				? null
				: this.#contextSensitive(args);
		const given: number[] = [];

		for (let i = 0; i < size; i++) {
			const arg = reader.listItem(args, i);
			const one =
				waiting !== null && waiting[i]
					? TYPE_NONE
					: this.#expressApart(arg);

			// A library value passed by name: `filter(Boolean)`.
			if (
				overloaded &&
				one !== TYPE_NONE &&
				reader.kind(arg) === N_Identifier &&
				this.#isUnresolved(arg) &&
				!this.#plainCallable.has(one)
			) {
				this.#plainCallable.set(one, this.#isPlainCallable(one));
			}

			given.push(one);
		}

		let fixed: boolean[] | null = null;

		// The first signature the typed arguments fit, when others may too.
		let first = TYPE_NONE;

		if (waiting !== null && overloaded) {
			/*
			 * Through overloads, the arguments already typed rule some
			 * signatures out. One left standing is the signature the call
			 * goes through, or the call is an error. Several give the
			 * functions their parameters' types only where every one of
			 * them passes the same.
			 */
			const standing = this.#standing(callee, node, given);

			if (standing.length === 1) {
				signature = standing[0];
				type = this.#builder.typeField(signature, TY_DATA1);
				types = given;
			} else if (
				standing.length > 1 &&
				this.#passTheSame(standing, waiting)
			) {
				this.#giveContext(standing[0], node, given, waiting, true);
			} else if (
				standing.length > 1 &&
				this.#signatureFit(
					standing[0],
					given,
					waiting,
					this.#writtenCount(node),
				) === FIT_YES
			) {
				/*
				 * The checker gives the functions their parameters' types
				 * from the first signature the other arguments fit, and
				 * keeps them whichever signature it settles on.
				 */
				first = standing[0];
				fixed = this.#giveContext(first, node, given, waiting, false);
			}
		}

		if (waiting !== null && signature !== TYPE_NONE) {
			fixed = this.#giveContext(signature, node, given, waiting, false);
		}

		if (waiting !== null) {
			for (let i = 0; i < size; i++) {
				if (waiting[i]) {
					given[i] = this.#expressApart(reader.listItem(args, i));
				}
			}
		}

		if (types !== null) {
			types = given;
		}

		/*
		 * That first signature is the call's when what the functions
		 * return fits it. When it is not certain to, which signature the
		 * call goes through is not either.
		 */
		if (first !== TYPE_NONE && waiting !== null) {
			if (this.#callbacksFit(first, node, given, waiting, fixed)) {
				signature = first;
				type = this.#builder.typeField(first, TY_DATA1);
				types = given;
			} else {
				types = null;
			}
		}

		// The arguments are kept for one signature too, to infer from.
		if (types !== null && signature === TYPE_NONE) {
			const chosen = this.#resolveOverload(callee, node, types);

			if (chosen !== TYPE_NONE) {
				type = this.#builder.typeField(chosen, TY_DATA1);
				signature = chosen;
			}
		}

		if (signature !== TYPE_NONE && type !== TYPE_NONE) {
			const argsNode = reader.field(node, NODE_C);

			if (argsNode !== 0) {
				type = this.#writtenArguments(signature, argsNode, type);
			} else if (types !== null) {
				this.#fixed = fixed;
				type = this.#inferredArguments(signature, node, types, type);
				this.#fixed = null;
			}
		}

		/*
		 * Overloads that all return one type leave the call's type in no
		 * doubt, and which of them the call goes through is still worth
		 * the record: one of them may be deprecated.
		 */
		let named = signature;

		if (
			named === TYPE_NONE &&
			overloaded &&
			types === null &&
			first === TYPE_NONE
		) {
			named = this.#resolveOverload(callee, node, given);
		}

		// A bound function's signature is the library's to name.
		this.#builder.setResolvedCall(
			this.#handle(node),
			this.#boundTypes.has(named) ? TYPE_NONE : named,
		);
		this.#calledNode = node;
		this.#calledPredicate = TYPE_NONE;

		/*
		 * A call through a type predicate produces the plain value, a
		 * boolean or nothing; what it asserts stays on the signature, and
		 * is kept for a test or a statement the call is the whole of.
		 */
		if (
			type !== TYPE_NONE &&
			(this.#builder.typeField(type, TY_SHAPE) & TYS_PREDICATE) !== 0
		) {
			this.#calledPredicate = type;
			this.#calledThis =
				signature !== TYPE_NONE &&
				this.#parameterMarker(signature, 0) === PARAMETER_THIS;
			type =
				(this.#builder.typeField(type, TY_FLAGS) & TYF_VOID) !== 0
					? TYPE_VOID
					: TYPE_BOOLEAN;
		}

		if (type !== TYPE_NONE && this.#chainShort) {
			type = this.#union([type, TYPE_UNDEFINED], node);
		}

		if (type === TYPE_NONE && through !== TYPE_NONE) {
			type = this.#throughFunction(node, through);
		}

		/*
		 * A function whose return type is worked out from its body has
		 * none until the walk has typed that body, which may be after
		 * this call. The call is kept, and typed once the walk is done.
		 */
		if (type === TYPE_NONE && reader.field(node, NODE_C) === 0) {
			const name = reader.field(node, NODE_A);
			let symbol = -1;

			/*
			 * So has a name declared with a function for its value, which
			 * is typed where it is declared.
			 */
			if (callee === TYPE_NONE && reader.kind(name) === N_Identifier) {
				symbol = this.#resolvedSymbol(name, RF_VALUE);

				if (
					symbol !== -1 &&
					this.#builder.symbolType(symbol) !== TYPE_NONE
				) {
					symbol = -1;
				}
			}

			if (
				symbol !== -1 ||
				(signature !== TYPE_NONE &&
					signature === callee &&
					this.#builder.typeField(callee, TY_DATA1) === TYPE_NONE)
			) {
				this.#lateCallees.set(node, this.#lateCalls.length);
				this.#lateCalls.push(
					node,
					callee,
					this.#chainShort ? 1 : 0,
					symbol === -1 ? 0 : symbol,
				);
			}
		}

		this.#record(node, type);

		return type;
	}

	/**
	 * The type of `f.call()`, `f.apply()`, or `f.bind()` for a
	 * function the file writes, as the checker types the three under
	 * `strictBindCallApply`: `call` and `apply` are what the function
	 * returns, and `bind` with the one argument, the `this` to bind,
	 * is the function again. With more arguments it is a function of
	 * the parameters left, one fewer for each argument, whatever the
	 * arguments are: the checker reports one that does not fit and
	 * drops its parameter all the same.
	 *
	 * Of an overloaded function, `call` and `apply` are what its last
	 * signature returns, whatever is passed: the checker infers from a
	 * function with several signatures by its last, and selects among
	 * them only for a call written as one.
	 *
	 * A `this` parameter is the first argument's to fill, and a rest
	 * parameter that is a tuple is written out once an argument is
	 * bound, a parameter for each element. A function with type
	 * parameters is answered for `bind` with the `this` alone, which
	 * is the function again. So is a type predicate there, and any
	 * other use of one produces the plain value, a boolean or nothing:
	 * the checker infers what the function returns, and what it
	 * asserts is no part of that. With a `this` parameter every use
	 * is such a one, `bind` of `this` alone too, which drops the
	 * parameter and so is no longer the function as it was.
	 *
	 * It answers for a function whose return type is in hand, and only
	 * where the three are the library's: not for a function a namespace
	 * merges with or the file assigns such a member of, and not where a
	 * script or the file adds to `Function` or `CallableFunction`.
	 * @param node The `CallExpression` node's index, whose callee is a
	 *      `MemberExpression`.
	 * @param whole The type ID of what the member is read off.
	 * @returns The type ID, `TYPE_NONE` when unknown.
	 */
	#throughFunction(node: number, whole: number): number {
		const reader = this.#reader;
		let fn = whole;
		const builder = this.#builder;
		const member = reader.field(node, NODE_A);
		const property = reader.field(member, NODE_B);

		if (
			(reader.flags(member) & (NF_COMPUTED | NF_OPTIONAL)) !== 0 ||
			(reader.flags(node) & NF_OPTIONAL) !== 0 ||
			reader.field(node, NODE_C) !== 0 ||
			this.#chainShort ||
			reader.kind(property) !== N_Identifier
		) {
			return TYPE_NONE;
		}

		const name = this.#ast.name(property);

		if (
			(name !== "call" && name !== "apply" && name !== "bind") ||
			this.#library === null ||
			this.#globalNamed("Function") !== null ||
			this.#globalNamed("Object") !== null ||
			this.#globalNamed("CallableFunction") !== null ||
			this.#addsToGlobal("Function") ||
			this.#addsToGlobal("CallableFunction")
		) {
			return TYPE_NONE;
		}

		const args = reader.field(node, NODE_B);
		const size = reader.listSize(args);

		/*
		 * The last of several signatures, for a call or an apply, and for
		 * a bind that binds arguments. One that binds `this` alone is
		 * the function again, with every signature it has.
		 */
		if (
			builder.typeField(fn, TY_SHAPE) ===
				(TYS_FUNCTION | TYS_OVERLOADED) &&
			(builder.typeField(fn, TY_FLAGS) & TYF_UNION) === 0
		) {
			const signatures = builder.typeField(fn, TY_DATA0);
			const count = builder.poolCount(signatures);

			if (count === 0) {
				return TYPE_NONE;
			}

			if (name === "bind" && size === 1) {
				return reader.kind(reader.listItem(args, 0)) === N_SpreadElement
					? TYPE_NONE
					: this.#boundOverloads(whole);
			}

			fn = builder.poolItem(signatures, count - 1);
		}

		if (
			builder.typeField(fn, TY_SHAPE) !== TYS_FUNCTION ||
			builder.typeField(whole, TY_NODE) === 0 ||
			this.#mergesNamespace(whole) ||
			this.#assignsMember(name)
		) {
			return TYPE_NONE;
		}

		const returned = builder.typeField(fn, TY_DATA1);

		if (returned === TYPE_NONE) {
			return TYPE_NONE;
		}

		/*
		 * A `this` parameter is the first argument's to fill, and is
		 * none of the parameters left. It is read of a function with
		 * one signature. Type parameters and a type predicate are kept
		 * by the one use that gives the function back as it is, a
		 * `bind` of `this` alone where the function declares none.
		 */
		const own = this.#ownParameters(fn);
		const skip = this.#parameterMarker(fn, 0) === PARAMETER_THIS ? 1 : 0;
		const again = name === "bind" && size === 1 && skip === 0;

		const predicate =
			(builder.typeField(returned, TY_SHAPE) & TYS_PREDICATE) !== 0;

		if (
			(skip !== 0 && (fn !== whole || size === 0)) ||
			(own.length !== 0 && !again) ||
			(predicate && !again && fn !== whole)
		) {
			return TYPE_NONE;
		}

		// What a predicate produces, but for the function given back.
		let produced = returned;

		if (predicate && !again) {
			produced =
				(builder.typeField(returned, TY_FLAGS) & TYF_VOID) !== 0
					? TYPE_VOID
					: TYPE_BOOLEAN;
		}

		if (name !== "bind") {
			return produced;
		}

		// With arguments bound as well, it takes fewer.
		const pool = builder.typeField(fn, TY_DATA0);
		const count = builder.poolCount(pool);
		const bound = size - 1;

		if (size === 0 || bound > 255) {
			return TYPE_NONE;
		}

		for (let i = 0; i < size; i++) {
			if (reader.kind(reader.listItem(args, i)) === N_SpreadElement) {
				return TYPE_NONE;
			}
		}

		let copy = this.#boundCopies.get(fn * 256 + bound);

		if (copy !== undefined) {
			return copy;
		}

		/*
		 * The parameters, with a rest parameter that is a tuple written
		 * out as the checker writes it once an argument is bound: a
		 * parameter for each element, optional where the element is. A
		 * rest parameter that is an array written in place is left as it
		 * is however many arguments it takes up, and a read-only array is
		 * written as one that is not, as the checker writes it. Any
		 * other is not read.
		 */
		const types: number[] = [];
		const marks: number[] = [];
		let rest = -1;
		let spread = false;
		let loosened = false;

		for (let i = skip; i < count; i++) {
			const marker = this.#parameterMarker(fn, i);
			let type = builder.poolItem(pool, i);

			if (marker !== PARAMETER_REST || bound === 0) {
				types.push(type);
				marks.push(marker);
				continue;
			}

			// An array or a tuple behind a name is written as what it is.
			for (let hop = 0; hop < INTERSECTION_NAME_DEPTH; hop++) {
				if (
					type < TYPE_INTRINSIC_COUNT ||
					builder.typeField(type, TY_SHAPE) !== TYS_REFERENCE ||
					builder.typeField(type, TY_DATA0) !== 0
				) {
					break;
				}

				const target = builder.symbolField(
					builder.typeField(type, TY_SYMBOL) - 1,
					SY_TARGET,
				);

				if (
					target === 0 ||
					this.#aliasParameters(target - 1).length > 0
				) {
					return TYPE_NONE;
				}

				type = this.#declaredAhead(target - 1);
			}

			if (
				type < TYPE_INTRINSIC_COUNT ||
				builder.typeField(type, TY_FLAGS) !== TYF_OBJECT
			) {
				return TYPE_NONE;
			}

			const shape = builder.typeField(type, TY_SHAPE);

			if (shape === (TYS_REFERENCE | TYS_ARRAY)) {
				rest = types.length;
				types.push(type);
				marks.push(marker);
				continue;
			}

			if (
				shape === (TYS_REFERENCE | TYS_ARRAY | TYS_READONLY) &&
				builder.poolCount(builder.typeField(type, TY_DATA0)) === 1
			) {
				rest = types.length;
				types.push(
					this.#arrayType(
						builder.poolItem(builder.typeField(type, TY_DATA0), 0),
						0,
					),
				);
				marks.push(marker);
				loosened = true;
				continue;
			}

			if (shape !== TYS_TUPLE) {
				return TYPE_NONE;
			}

			const elements = builder.typeField(type, TY_DATA0);
			const kinds = builder.typeField(type, TY_DATA1);

			for (let j = 0; j < builder.poolCount(elements); j++) {
				const kind =
					kinds === 0 || j >= builder.poolCount(kinds)
						? TUPLE_ELEMENT_FIXED
						: builder.poolItem(kinds, j);

				if (
					kind !== TUPLE_ELEMENT_FIXED &&
					kind !== TUPLE_ELEMENT_OPTIONAL
				) {
					return TYPE_NONE;
				}

				// One that may be left out is `undefined` when it is.
				types.push(
					kind === TUPLE_ELEMENT_FIXED
						? builder.poolItem(elements, j)
						: this.#union(
								[builder.poolItem(elements, j), TYPE_UNDEFINED],
								0,
							),
				);
				marks.push(
					kind === TUPLE_ELEMENT_FIXED
						? PARAMETER_REQUIRED
						: PARAMETER_OPTIONAL,
				);
			}

			spread = true;
		}

		// An argument too many for a tuple's elements is not read.
		if (spread && bound > types.length) {
			return TYPE_NONE;
		}

		/*
		 * Each argument takes a parameter, up to a rest parameter, which
		 * stays. Without one, an argument too many drops nothing more.
		 */
		const limit = rest === -1 ? types.length : rest;
		const from = bound < limit ? bound : limit;
		let parameters = pool;
		let markers = builder.parameterMarkers(fn);

		if (from !== 0 || skip !== 0 || spread || loosened) {
			let plain = true;
			let required = false;

			// An optional parameter before one that is not has to be given.
			for (let i = marks.length - 1; spread && i >= from; i--) {
				if (marks[i] === PARAMETER_REQUIRED) {
					required = true;
				} else if (required && marks[i] === PARAMETER_OPTIONAL) {
					marks[i] = PARAMETER_REQUIRED;
				}
			}

			for (let i = from; i < marks.length; i++) {
				plain &&= marks[i] === PARAMETER_REQUIRED;
			}

			parameters = builder.poolList(types.slice(from));
			markers = plain ? 0 : builder.poolList(marks.slice(from));
		}

		// A function of its own: no name, and no declaration to read off.
		copy = builder.addType(
			builder.typeField(fn, TY_FLAGS),
			TYS_FUNCTION,
			0,
			parameters,
			produced,
			0,
			0,
			0,
		);

		if (markers !== 0) {
			builder.setParameterMarkers(copy, markers);
		}

		// Its type parameters are the function's own.
		if (own.length !== 0) {
			builder.setTypeParameters(
				copy,
				builder.poolList([own.length, ...own]),
			);
		}

		this.#boundCopies.set(fn * 256 + bound, copy);
		this.#boundTypes.add(copy);

		return copy;
	}

	/**
	 * What `bind` with the `this` to bind alone makes of a function
	 * with several signatures: the function again, as it is of one with
	 * a single signature. It answers where no signature has type
	 * parameters, a `this` parameter, or a type predicate, and each
	 * return type is in hand.
	 * @param whole The overloaded function's type ID.
	 * @returns The type ID of a function of its own with the same
	 *      signatures, `TYPE_NONE` when unknown.
	 */
	#boundOverloads(whole: number): number {
		const builder = this.#builder;
		const signatures = builder.typeField(whole, TY_DATA0);
		const count = builder.poolCount(signatures);

		if (
			builder.typeField(whole, TY_NODE) === 0 ||
			this.#mergesNamespace(whole) ||
			this.#assignsMember("bind")
		) {
			return TYPE_NONE;
		}

		for (let i = 0; i < count; i++) {
			const signature = builder.poolItem(signatures, i);
			const returned =
				builder.typeField(signature, TY_SHAPE) === TYS_FUNCTION
					? builder.typeField(signature, TY_DATA1)
					: TYPE_NONE;

			if (
				returned === TYPE_NONE ||
				(builder.typeField(returned, TY_SHAPE) & TYS_PREDICATE) !== 0 ||
				this.#ownParameters(signature).length !== 0 ||
				this.#parameterMarker(signature, 0) === PARAMETER_THIS
			) {
				return TYPE_NONE;
			}
		}

		let copy = this.#boundCopies.get(whole * 256);

		if (copy === undefined) {
			copy = builder.addType(
				TYF_OBJECT,
				TYS_FUNCTION | TYS_OVERLOADED,
				0,
				signatures,
				builder.typeField(whole, TY_DATA1),
				0,
				0,
				0,
			);
			this.#boundCopies.set(whole * 256, copy);
			this.#boundTypes.add(copy);
		}

		return copy;
	}

	/**
	 * Notes the top-level statements that declare a name a function: the
	 * ones a call written above them can be typed through.
	 * @returns Nothing.
	 */
	#noteHoistable(): void {
		const reader = this.#reader;
		const list = reader.field(reader.root, NODE_A);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			let statement = reader.listItem(list, i);
			let kind = reader.kind(statement);

			if (
				kind === N_ExportNamedDeclaration ||
				kind === N_ExportDefaultDeclaration
			) {
				statement = reader.field(statement, NODE_A);
				kind = statement === 0 ? 0 : reader.kind(statement);
			}

			if (kind === N_FunctionDeclaration) {
				const id = reader.field(statement, NODE_A);
				const symbol = id === 0 ? -1 : this.#declaredSymbol(id);

				if (symbol !== -1 && reader.field(statement, NODE_C) !== 0) {
					this.#hoistable.set(symbol, statement);
					this.#hoistableNodes.add(statement);
				}

				continue;
			}

			if (kind === N_ClassDeclaration || kind === N_TSEnumDeclaration) {
				this.#noteTopValues(reader.field(statement, NODE_A), statement);

				if (kind === N_ClassDeclaration) {
					this.#lastTopClass = reader.start(statement);
				}

				continue;
			}

			if (kind !== N_VariableDeclaration) {
				continue;
			}

			this.#noteTopValues(statement, statement);

			if (
				(reader.flags(statement) & DECL_MASK) >>> DECL_SHIFT !==
				DECL_CONST
			) {
				continue;
			}

			const declarators = reader.field(statement, NODE_A);
			const count = reader.listSize(declarators);
			const symbols: number[] = [];

			for (let j = 0; j < count; j++) {
				const declarator = reader.listItem(declarators, j);
				const id = reader.field(declarator, NODE_A);
				const init = reader.field(declarator, NODE_B);
				const symbol =
					reader.kind(id) === N_Identifier &&
					init !== 0 &&
					(reader.kind(init) === N_ArrowFunctionExpression ||
						reader.kind(init) === N_FunctionExpression)
						? this.#declaredSymbol(id)
						: -1;

				if (symbol === -1) {
					symbols.length = 0;
					break;
				}

				symbols.push(symbol);
			}

			for (let j = 0; j < symbols.length; j++) {
				this.#hoistable.set(symbols[j], statement);
				this.#hoistableNodes.add(statement);
			}
		}
	}

	/**
	 * Notes the names a top-level statement declares as values.
	 * @param node The node to look in: a name, a pattern, a declaration.
	 * @param statement The statement that declares them.
	 * @returns Nothing.
	 */
	#noteTopValues(node: number, statement: number): void {
		const reader = this.#reader;

		if (node === 0) {
			return;
		}

		switch (reader.kind(node)) {
			case N_Identifier: {
				const symbol = this.#declaredSymbol(node);

				if (symbol !== -1) {
					this.#topValues.set(symbol, statement);
				}

				return;
			}

			case N_VariableDeclaration: {
				const list = reader.field(node, NODE_A);
				const size = reader.listSize(list);

				for (let i = 0; i < size; i++) {
					this.#noteTopValues(
						reader.field(reader.listItem(list, i), NODE_A),
						statement,
					);
				}

				return;
			}

			case N_ObjectPattern:
			case N_ArrayPattern:
			case N_Property:
			case N_RestElement:
			case N_AssignmentPattern:
				this.#eachChild(node, child =>
					this.#noteTopValues(child, statement),
				);
				return;

			default:
		}
	}

	/**
	 * Whether a statement that declares functions has left one with no
	 * return type.
	 * @param statement The function declaration, or the `const`.
	 * @returns `true` when some function it declares returns nothing known.
	 */
	#returnsUnknown(statement: number): boolean {
		const reader = this.#reader;
		const builder = this.#builder;

		if (reader.kind(statement) === N_FunctionDeclaration) {
			return (
				builder.typeField(this.#functionType(statement), TY_DATA1) ===
				TYPE_NONE
			);
		}

		const list = reader.field(statement, NODE_A);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			const init = reader.field(reader.listItem(list, i), NODE_B);

			if (
				builder.typeField(this.#functionType(init), TY_DATA1) ===
				TYPE_NONE
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Types the statement that declares a called name a function, when
	 * the walk has not reached it yet: a call to a function declared
	 * further down the file is then typed by what the function returns,
	 * and so is everything worked out from the call.
	 *
	 * The statement is typed as it would be in its place at the top of
	 * the file, with nothing of where the call stands: no narrowing, no
	 * `this`, no class, no chain. One being typed already — the function
	 * calls itself, or two call each other — is left to
	 * `#settleLateCalls()`, and so is one more than a few calls deep.
	 *
	 * What is typed ahead may read what the walk has not reached: a
	 * variable or a class declared between the call and the function.
	 * Then it was typed with something missing, and it is typed again in
	 * its place; so is one left with no return type. Only a statement
	 * that read nothing of the kind stands as typed.
	 * @param callee The callee's node index.
	 * @returns Nothing.
	 */
	#typeAhead(callee: number): void {
		if (
			this.#hoistable.size === 0 ||
			this.#earlyDepth === EARLY_DEPTH ||
			this.#reader.kind(callee) !== N_Identifier
		) {
			return;
		}

		const symbol = this.#resolvedSymbol(callee, RF_VALUE);
		const statement =
			symbol === -1 ? undefined : this.#hoistable.get(symbol);

		if (statement === undefined) {
			return;
		}

		if (this.#begun.has(statement)) {
			// Still being typed, or waiting to be typed again in its place.
			if (
				this.#earlyDepth !== 0 &&
				!this.#typedEarly.has(statement) &&
				this.#reader.start(statement) >= this.#topStart
			) {
				this.#previewIncomplete = true;
			}

			return;
		}

		this.#begun.add(statement);

		const outerIncomplete = this.#previewIncomplete;

		this.#previewIncomplete = false;

		const narrowed = this.#narrowed;
		const dead = this.#dead;
		const thisType = this.#thisType;
		const classInstance = this.#classInstance;
		const classConstructor = this.#classConstructor;
		const chainShort = this.#chainShort;
		const chainEnd = this.#chainEnd;
		const blockEnd = this.#blockEnd;
		const afterIf = this.#afterIf;
		const whenTrue = this.#whenTrue;
		const whenFalse = this.#whenFalse;
		const initialized = this.#initialized.slice();
		const memberNode = this.#memberNode;
		const memberDeclared = this.#memberDeclared;
		const freeFunction = this.#freeFunction;

		this.#narrowed = [];
		this.#dead = false;
		this.#thisType = TYPE_NONE;
		this.#classInstance = TYPE_NONE;
		this.#classConstructor = TYPE_NONE;
		this.#chainShort = false;
		this.#chainEnd = 0;
		this.#freeFunction = 0;
		this.#earlyDepth++;
		this.#express(statement);
		this.#earlyDepth--;

		const incomplete =
			this.#previewIncomplete ||
			this.#lastTopClass >= this.#topStart ||
			this.#returnsUnknown(statement);

		if (!incomplete) {
			this.#typedEarly.add(statement);
		}

		this.#previewIncomplete = outerIncomplete || incomplete;
		this.#narrowed = narrowed;
		this.#dead = dead;
		this.#thisType = thisType;
		this.#classInstance = classInstance;
		this.#classConstructor = classConstructor;
		this.#chainShort = chainShort;
		this.#chainEnd = chainEnd;
		this.#blockEnd = blockEnd;
		this.#afterIf = afterIf;
		this.#whenTrue = whenTrue;
		this.#whenFalse = whenFalse;
		this.#initialized.length = 0;

		for (let i = 0; i < initialized.length; i++) {
			this.#initialized.push(initialized[i]);
		}

		this.#memberNode = memberNode;
		this.#memberDeclared = memberDeclared;
		this.#freeFunction = freeFunction;
	}

	/**
	 * Types the calls that were typed before their callee's return type
	 * was worked out, now that every function's body has been typed.
	 *
	 * A function that returns one such call and nothing else was left
	 * with no return type for the same reason, and takes its callee's
	 * first, for as long as that settles another. A return type that
	 * holds a type parameter is left alone: what it stands for depends on
	 * where the call is written.
	 *
	 * Only the call itself is typed. Whatever the walk worked out from it
	 * as it passed — a variable it initializes, a member read off it —
	 * was worked out without it.
	 * @returns Nothing.
	 */
	#settleLateCalls(): void {
		const builder = this.#builder;
		const calls = this.#lateCalls;
		const returns = this.#lateReturns;

		for (let settled = true; settled;) {
			settled = false;

			for (let i = 0; i < returns.length; i += 2) {
				const at = this.#lateCallees.get(returns[i + 1]);

				if (
					at === undefined ||
					builder.typeField(returns[i], TY_DATA1) !== TYPE_NONE
				) {
					continue;
				}

				const returned = this.#lateValue(at);

				if (returned !== TYPE_NONE) {
					// Widened as the value of any `return` is.
					builder.patchType(
						returns[i],
						TY_DATA1,
						(builder.typeField(returned, TY_FLAGS) & TYF_UNION) !==
							0
							? returned
							: this.#widen(returned),
					);
					settled = true;
				}
			}
		}

		for (let i = 0; i < calls.length; i += LATE_CALL_WORDS) {
			const type = this.#lateValue(i);

			if (type !== TYPE_NONE) {
				this.#record(
					calls[i],
					calls[i + 2] === 1
						? this.#union([type, TYPE_UNDEFINED], calls[i])
						: type,
				);
			}
		}
	}

	/**
	 * What a call kept for later produces, once its callee's return type
	 * is known: the return type, or the plain value a type predicate
	 * stands for.
	 * @param at Where the call is in `#lateCalls`.
	 * @returns The type ID, `TYPE_NONE` while the callee is not one
	 *      signature with a return type, or has one that holds a type
	 *      parameter.
	 */
	#lateValue(at: number): number {
		const builder = this.#builder;
		const calls = this.#lateCalls;
		let signature = calls[at + 1];

		// The name called has its type by now, if it ever does.
		if (signature === TYPE_NONE) {
			signature = this.#calleeType(builder.symbolType(calls[at + 3]));

			if (
				signature === TYPE_NONE ||
				(builder.typeField(signature, TY_FLAGS) & TYF_UNION) !== 0 ||
				(builder.typeField(signature, TY_SHAPE) &
					(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
					TYS_FUNCTION
			) {
				return TYPE_NONE;
			}
		}

		// Its own type parameters would be inferred from the arguments.
		if (this.#ownParameters(signature).length > 0) {
			return TYPE_NONE;
		}

		const type = builder.typeField(signature, TY_DATA1);

		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		if ((builder.typeField(type, TY_SHAPE) & TYS_PREDICATE) !== 0) {
			return (builder.typeField(type, TY_FLAGS) & TYF_VOID) !== 0
				? TYPE_VOID
				: TYPE_BOOLEAN;
		}

		return this.#holdsParameter(type, MEMBER_LOOKUP_DEPTH)
			? TYPE_NONE
			: type;
	}

	/**
	 * Whether a parameter of a function states no type: a name, a
	 * destructuring pattern, or a rest with no annotation, with or without
	 * a default.
	 * @param parameter The parameter node's index.
	 * @returns `true` when what the function is passed to may type it.
	 */
	#waitsForType(parameter: number): boolean {
		const reader = this.#reader;
		const binding =
			reader.kind(parameter) === N_AssignmentPattern
				? reader.field(parameter, NODE_A)
				: parameter;
		const kind = reader.kind(binding);

		return (
			(kind === N_Identifier ||
				kind === N_ObjectPattern ||
				kind === N_ArrayPattern ||
				kind === N_RestElement) &&
			reader.field(binding, NODE_B) === 0
		);
	}

	/**
	 * Whether a function reads `this`, outside any function or class
	 * inside it that has a `this` of its own.
	 * @param node A node inside the function.
	 * @returns `true` when a `this` is written there.
	 */
	#mentionsThis(node: number): boolean {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_ThisExpression:
				return true;

			case N_FunctionExpression:
			case N_FunctionDeclaration:
			case N_ClassExpression:
			case N_ClassDeclaration:
				return false;

			default:
				break;
		}

		let found = false;

		this.#eachChild(node, child => {
			found ||= this.#mentionsThis(child);
		});

		return found;
	}

	/**
	 * Which arguments of a call are functions that wait for what the call
	 * says of them: a function expression or an arrow function with a
	 * parameter that states no type, and a function expression that reads
	 * a `this` it does not declare.
	 * @param args The argument list handle.
	 * @returns One flag for each argument, or `null` when none waits or a
	 *      spread makes the positions uncertain.
	 */
	#contextSensitive(args: number): boolean[] | null {
		const reader = this.#reader;
		const size = reader.listSize(args);
		const waiting: boolean[] = [];
		let any = false;

		for (let i = 0; i < size; i++) {
			const arg = reader.listItem(args, i);
			const kind = reader.kind(arg);
			let waits = false;

			if (kind === N_SpreadElement) {
				return null;
			}

			if (
				kind === N_ArrowFunctionExpression ||
				kind === N_FunctionExpression
			) {
				const params = reader.field(arg, NODE_B);
				const count = reader.listSize(params);

				for (let j = 0; j < count && !waits; j++) {
					waits = this.#waitsForType(reader.listItem(params, j));
				}

				if (
					!waits &&
					kind === N_FunctionExpression &&
					(count === 0 ||
						!this.#isThisParameter(reader.listItem(params, 0)))
				) {
					waits = this.#mentionsThis(reader.field(arg, NODE_C));
				}
			}

			waiting.push(waits);
			any ||= waits;
		}

		return any ? waiting : null;
	}

	/**
	 * How a signature takes the argument at one of its parameters.
	 * @param signature The signature's type ID.
	 * @param index The parameter's position among the parameter types.
	 * @returns The `PARAMETER_*` marker.
	 */
	#parameterMarker(signature: number, index: number): number {
		const builder = this.#builder;
		const markers = builder.parameterMarkers(signature);

		return markers === 0 || index >= builder.poolCount(markers)
			? PARAMETER_REQUIRED
			: builder.poolItem(markers, index);
	}

	/**
	 * The function type a signature takes at one of its parameters: the
	 * parameter's type once `null` and `undefined` are set aside — a
	 * callback that may be left out is still a callback — when that is one
	 * function with no type parameters of its own.
	 * @param signature The signature's type ID.
	 * @param index The parameter's position among the parameter types.
	 * @returns The function's type ID, `TYPE_NONE` when the parameter
	 *      takes anything else.
	 */
	#callbackAt(signature: number, index: number): number {
		const builder = this.#builder;
		const written = builder.poolItem(
			builder.typeField(signature, TY_DATA0),
			index,
		);
		const expected =
			written === TYPE_NONE ? TYPE_NONE : this.#givenPart(written);

		return expected === TYPE_NONE ||
			(builder.typeField(expected, TY_SHAPE) &
				(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
				TYS_FUNCTION ||
			this.#ownParameters(expected).length > 0
			? TYPE_NONE
			: expected;
	}

	/**
	 * Whether several signatures pass the functions written as arguments
	 * the same things: at each such argument, a callback with the same
	 * parameter types, taken the same way.
	 * @param signatures The signatures' type IDs, two or more.
	 * @param waiting Which arguments are functions still to be typed.
	 * @returns `true` when they all do.
	 */
	#passTheSame(signatures: number[], waiting: boolean[]): boolean {
		const builder = this.#builder;

		for (let i = 0; i < waiting.length; i++) {
			if (!waiting[i]) {
				continue;
			}

			let first = TYPE_NONE;

			for (let j = 0; j < signatures.length; j++) {
				const signature = signatures[j];
				const start =
					this.#parameterMarker(signature, 0) === PARAMETER_THIS
						? 1
						: 0;

				if (
					start + i >=
						builder.poolCount(
							builder.typeField(signature, TY_DATA0),
						) ||
					this.#parameterMarker(signature, start + i) ===
						PARAMETER_REST
				) {
					return false;
				}

				const callback = this.#callbackAt(signature, start + i);

				if (callback === TYPE_NONE) {
					return false;
				}

				if (j === 0) {
					first = callback;
					continue;
				}

				const pool = builder.typeField(callback, TY_DATA0);
				const other = builder.typeField(first, TY_DATA0);
				const count = builder.poolCount(pool);

				if (count !== builder.poolCount(other)) {
					return false;
				}

				for (let k = 0; k < count; k++) {
					if (
						this.#parameterMarker(callback, k) !==
							this.#parameterMarker(first, k) ||
						!this.#sameType(
							builder.poolItem(pool, k),
							builder.poolItem(other, k),
							MEMBER_LOOKUP_DEPTH,
						)
					) {
						return false;
					}
				}
			}
		}

		return true;
	}

	/**
	 * Gives the functions written as arguments of a call the types their
	 * parameters take from the signature they are passed to: `x` in
	 * `names.map(x => x.length)` is a `string`, because `map` passes
	 * its callback one.
	 *
	 * The signature's own type parameters stand as what the arguments
	 * already typed say they are, and a parameter whose type still
	 * mentions one nothing has said is given no type. So is a parameter
	 * the function writes a type or a default for, a parameter with no
	 * counterpart, and every parameter from a rest on either side.
	 * @param signature The signature the call goes through.
	 * @param call The `CallExpression` node's index.
	 * @param given The arguments' type IDs, `TYPE_NONE` for the functions
	 *      still to be typed.
	 * @param waiting Which arguments are those functions.
	 * @param several Whether the signature stands for several the call
	 *      may go through, which pass the functions the same types. Its
	 *      own type parameters are then left unknown.
	 * @returns Which of the signature's own type parameters a parameter
	 *      was typed by, `null` when none was.
	 */
	#giveContext(
		signature: number,
		call: number,
		given: number[],
		waiting: boolean[],
		several: boolean,
	): boolean[] | null {
		const reader = this.#reader;
		const builder = this.#builder;
		const pool = builder.typeField(signature, TY_DATA0);
		const count = builder.poolCount(pool);
		const start =
			this.#parameterMarker(signature, 0) === PARAMETER_THIS ? 1 : 0;
		const from = this.#ownParameters(signature);
		let to: number[] | null = null;

		// Which of them a parameter is typed by, where one signature is.
		const marks: boolean[] | null =
			several || from.length === 0 ? null : from.map(() => false);

		if (several) {
			// Nothing says which signature's they would be.
		} else if (from.length > 0 && reader.field(call, NODE_C) !== 0) {
			// Written on the call, they are what they are written as.
			const written = this.#typeArguments(reader.field(call, NODE_C));

			to = [];

			for (let i = 0; i < from.length; i++) {
				to.push(i < written.length ? written[i] : TYPE_NONE);
			}
		} else if (from.length > 0) {
			to = this.#inferValues(
				from,
				signature,
				call,
				given,
				TYPE_NONE,
				waiting,
			);
		}

		const args = reader.field(call, NODE_B);

		for (let i = 0; i < waiting.length; i++) {
			if (
				!waiting[i] ||
				start + i >= count ||
				this.#parameterMarker(signature, start + i) === PARAMETER_REST
			) {
				continue;
			}

			let expected = this.#callbackAt(signature, start + i);

			// Several function types that take the same things are one.
			if (expected === TYPE_NONE) {
				expected = this.#agreedCallback(signature, start + i);
			}

			if (expected === TYPE_NONE) {
				continue;
			}

			const types = builder.typeField(expected, TY_DATA0);
			const size = builder.poolCount(types);
			const first =
				this.#parameterMarker(expected, 0) === PARAMETER_THIS ? 1 : 0;
			const callback = reader.listItem(args, i);
			const params = reader.field(callback, NODE_B);
			const written = reader.listSize(params);

			// A `this` the function declares for itself takes no argument.
			const own =
				written > 0 && this.#isThisParameter(reader.listItem(params, 0))
					? 1
					: 0;

			// What `this` is inside a function the signature says it for.
			if (
				first === 1 &&
				own === 0 &&
				reader.kind(callback) === N_FunctionExpression
			) {
				const type = this.#contextType(
					builder.poolItem(types, 0),
					from,
					to,
					marks,
				);

				if (type !== TYPE_NONE) {
					this.#contextualThis.set(callback, type);
				}
			}

			// The array a rest parameter collects, and what each element is.
			let collected = TYPE_NONE;
			let element = TYPE_NONE;
			let collecting = false;

			for (let j = own; j < written; j++) {
				const parameter = reader.listItem(params, j);
				const at = first + j - own;

				if (!collecting && at >= size) {
					break;
				}

				if (
					!collecting &&
					this.#parameterMarker(expected, at) === PARAMETER_REST
				) {
					const rest = builder.poolItem(types, at);
					const array =
						rest === TYPE_NONE
							? TYPE_NONE
							: this.#aliasedType(rest);

					// Only an array says what each argument is.
					if (
						array === TYPE_NONE ||
						(builder.typeField(array, TY_SHAPE) &
							(TYS_ARRAY | TYS_TUPLE)) !==
							TYS_ARRAY
					) {
						break;
					}

					collecting = true;
					collected = rest;
					element = builder.poolItem(
						builder.typeField(array, TY_DATA0),
						0,
					);
				}

				// A parameter with a default is the name the default is for.
				const defaulted =
					reader.kind(parameter) === N_AssignmentPattern;
				const binding = defaulted
					? reader.field(parameter, NODE_A)
					: parameter;
				const kind = reader.kind(binding);

				// A rest of its own collects everything from here on.
				if (kind === N_RestElement) {
					const argument = reader.field(binding, NODE_A);

					if (
						reader.field(binding, NODE_B) === 0 &&
						reader.kind(argument) === N_Identifier
					) {
						const spread = this.#contextType(
							collecting
								? collected
								: this.#contextRest(expected, at),
							from,
							to,
							marks,
						);

						this.#bindContext(argument, spread, spread);
					}

					break;
				}

				if (
					(kind !== N_Identifier &&
						kind !== N_ObjectPattern &&
						kind !== N_ArrayPattern) ||
					reader.field(binding, NODE_B) !== 0
				) {
					continue;
				}

				const passed = this.#contextType(
					collecting ? element : builder.poolItem(types, at),
					from,
					to,
					marks,
				);

				/*
				 * A default stands in for `undefined` wherever the name is
				 * read; the parameter itself is still what it is passed.
				 */
				const type = defaulted
					? this.#withoutUndefined(passed)
					: passed;

				if (kind === N_Identifier) {
					this.#bindContext(binding, type, passed);

					// Typing the default must not read the name as a use.
					if (passed !== type) {
						this.#contextualPassed.add(binding);
					}
				} else if (type !== TYPE_NONE) {
					// A pattern binds its names when the function is typed.
					this.#contextualPatterns.set(binding, type);
				}
			}
		}

		return marks !== null && marks.includes(true) ? marks : null;
	}

	/**
	 * What a function written as an argument is given at one place: the
	 * type the signature writes there, with the signature's own type
	 * parameters replaced by what the arguments already typed say they
	 * are.
	 * @param type The type the signature writes, or `TYPE_NONE`.
	 * @param from The signature's own type parameters.
	 * @param to What stands for each, `null` when nothing says.
	 * @param marks Where to note which of them the type mentions, `null`
	 *      to note nothing.
	 * @returns The type ID, `TYPE_NONE` when the type mentions a parameter
	 *      nothing has said.
	 */
	#contextType(
		type: number,
		from: number[],
		to: number[] | null,
		marks: boolean[] | null,
	): number {
		if (type === TYPE_NONE || from.length === 0) {
			return type;
		}

		// A parameter typed by one of them settles it.
		for (let k = 0; marks !== null && k < from.length; k++) {
			if (
				this.#instantiate(
					type,
					[from[k]],
					[TYPE_NONE],
					MEMBER_LOOKUP_DEPTH,
				) === TYPE_NONE
			) {
				marks[k] = true;
			}
		}

		return to === null
			? this.#withoutParameters(type, from)
			: this.#instantiate(type, from, to, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * Gives a parameter of a function written as an argument its type,
	 * unless something has typed it already.
	 * @param parameter The parameter's identifier node.
	 * @param type The type ID a read of the name has, or `TYPE_NONE`.
	 * @param passed The type ID the parameter itself has.
	 * @returns Nothing.
	 */
	#bindContext(parameter: number, type: number, passed: number): void {
		const builder = this.#builder;
		const symbol = this.#declaredSymbol(parameter);

		if (
			type !== TYPE_NONE &&
			symbol !== -1 &&
			builder.symbolType(symbol) === TYPE_NONE
		) {
			builder.setSymbolType(symbol, type);
			this.#record(parameter, passed);
		}
	}

	/**
	 * What a rest parameter of a function written as an argument collects
	 * from the parameters a signature passes, one position on: a tuple of
	 * them, when each is one the signature always passes.
	 * @param expected The function type the signature takes.
	 * @param at The first parameter collected.
	 * @returns The tuple's type ID, `TYPE_NONE` when a parameter from there
	 *      on may be left out, is a rest, or has no type.
	 */
	#contextRest(expected: number, at: number): number {
		const builder = this.#builder;
		const types = builder.typeField(expected, TY_DATA0);
		const size = builder.poolCount(types);
		const elements: number[] = [];

		for (let i = at; i < size; i++) {
			const type = builder.poolItem(types, i);

			if (
				type === TYPE_NONE ||
				this.#parameterMarker(expected, i) !== PARAMETER_REQUIRED
			) {
				return TYPE_NONE;
			}

			elements.push(type);
		}

		return elements.length === 0
			? TYPE_NONE
			: builder.addType(
					TYF_OBJECT,
					TYS_TUPLE,
					0,
					builder.poolList(elements),
					0,
					0,
					0,
					0,
				);
	}

	/**
	 * The function type a signature takes at one of its parameters, when
	 * the parameter is a union of function types that all take the same
	 * things: `((x: number) => void) | ((x: number) => string)`. They may
	 * return what they like.
	 * @param signature The signature's type ID.
	 * @param index The parameter's position among the parameter types.
	 * @returns The first of the function types, `TYPE_NONE` when the
	 *      parameter is no such union.
	 */
	#agreedCallback(signature: number, index: number): number {
		const builder = this.#builder;
		const written = builder.poolItem(
			builder.typeField(signature, TY_DATA0),
			index,
		);
		const named =
			written === TYPE_NONE ? TYPE_NONE : this.#aliasedType(written);

		if (
			named === TYPE_NONE ||
			(builder.typeField(named, TY_FLAGS) & TYF_UNION) === 0
		) {
			return TYPE_NONE;
		}

		const pool = builder.typeField(named, TY_DATA0);
		const count = builder.poolCount(pool);
		let found = TYPE_NONE;

		for (let i = 0; i < count; i++) {
			const part = builder.poolItem(pool, i);

			if ((builder.typeField(part, TY_FLAGS) & ~TYF_NULLISH) === 0) {
				continue;
			}

			const candidate = this.#aliasedType(part);

			if (
				(builder.typeField(candidate, TY_SHAPE) &
					(TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED)) !==
					TYS_FUNCTION ||
				this.#ownParameters(candidate).length > 0
			) {
				return TYPE_NONE;
			}

			if (found === TYPE_NONE) {
				found = candidate;
				continue;
			}

			const types = builder.typeField(found, TY_DATA0);
			const other = builder.typeField(candidate, TY_DATA0);
			const size = builder.poolCount(types);

			if (builder.poolCount(other) !== size) {
				return TYPE_NONE;
			}

			for (let j = 0; j < size; j++) {
				if (
					builder.poolItem(types, j) !== builder.poolItem(other, j) ||
					this.#parameterMarker(found, j) !==
						this.#parameterMarker(candidate, j)
				) {
					return TYPE_NONE;
				}
			}
		}

		return found;
	}

	/**
	 * A type with `undefined` taken out of it, as a default takes it out
	 * of what a parameter is given.
	 * @param type The type ID.
	 * @returns The type ID.
	 */
	#withoutUndefined(type: number): number {
		const builder = this.#builder;

		if (
			type < TYPE_INTRINSIC_COUNT ||
			(builder.typeField(type, TY_FLAGS) & TYF_UNION) === 0
		) {
			return type;
		}

		const pool = builder.typeField(type, TY_DATA0);
		const count = builder.poolCount(pool);
		const kept: number[] = [];

		for (let i = 0; i < count; i++) {
			if (builder.poolItem(pool, i) !== TYPE_UNDEFINED) {
				kept.push(builder.poolItem(pool, i));
			}
		}

		return kept.length === count ? type : this.#union(kept, 0);
	}

	/**
	 * Whether a parameter is the `this` a function declares.
	 * @param parameter The parameter node's index.
	 * @returns `true` for an identifier named `this`.
	 */
	#isThisParameter(parameter: number): boolean {
		return (
			this.#reader.kind(parameter) === N_Identifier &&
			this.#ast.name(parameter) === "this"
		);
	}

	/**
	 * The type parameters a signature declares of its own.
	 * @param signature The signature's type ID.
	 * @returns The parameters' type IDs, in order; empty when it declares
	 *      none, or was read from no node that could.
	 */
	#ownParameters(signature: number): number[] {
		// A function rewritten with its own parameters names the new ones.
		const rewritten = this.#rewrittenOwn.get(signature);

		if (rewritten !== undefined) {
			return rewritten;
		}

		const reader = this.#reader;
		const handle = this.#builder.typeField(signature, TY_NODE);

		// A function from another buffer has them named in the index.
		if (handle === 0) {
			const builder = this.#builder;
			const run = builder.typeParameters(signature);
			const own: number[] = [];

			for (let i = 1; run !== 0 && i < builder.poolCount(run); i++) {
				own.push(builder.poolItem(run, i));
			}

			return own;
		}

		const node = typeNodeAtHandle(reader, handle);

		switch (reader.kind(node)) {
			case N_TSFunctionType:
			case N_TSCallSignatureDeclaration:
			case N_TSConstructSignatureDeclaration:
				return this.#parameterTypes(reader.field(node, NODE_C));

			case N_FunctionDeclaration:
			case N_FunctionExpression:
			case N_ArrowFunctionExpression:
			case N_TSDeclareFunction:
			case N_TSEmptyBodyFunctionExpression:
			case N_TSMethodSignature:
				return this.#parameterTypes(reader.field(node, NODE_D));

			default:
				return [];
		}
	}

	/**
	 * What a call returns once the type arguments written on it stand in
	 * for the signature's own type parameters: `id<string>(x)` returns a
	 * `string` through `function id<T>(x: T): T`. A parameter the call
	 * writes no argument for takes its default, which may name a parameter
	 * before it.
	 * @param signature The signature's type ID.
	 * @param argsNode The call's `TSTypeParameterInstantiation` node.
	 * @param returns The signature's return type ID.
	 * @returns The type ID; `TYPE_NONE` when the return type mentions a
	 *      parameter with neither an argument nor a default.
	 */
	#writtenArguments(
		signature: number,
		argsNode: number,
		returns: number,
	): number {
		const from = this.#ownParameters(signature);

		if (from.length === 0) {
			return returns;
		}

		const args = this.#typeArguments(argsNode);
		const to: number[] = [];

		for (let i = 0; i < from.length; i++) {
			if (i < args.length) {
				to.push(args[i]);
			} else if (from[i] === TYPE_NONE) {
				to.push(TYPE_NONE);
			} else {
				to.push(
					this.#settled(
						this.#instantiate(
							this.#builder.typeField(from[i], TY_DATA1),
							from.slice(0, i),
							to,
							MEMBER_LOOKUP_DEPTH,
						),
					),
				);
			}
		}

		return this.#instantiate(returns, from, to, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * What a tagged template produces: what its tag returns, the tag being
	 * a function that is called with the template's strings and values.
	 * Type arguments written after the tag stand in for the tag's own type
	 * parameters; none are inferred, so a return type that mentions one
	 * the template does not write leaves the template untyped.
	 * @param tag The tag's type ID, `TYPE_NONE` when unknown.
	 * @param argsNode The `TSTypeParameterInstantiation` node, or `0`.
	 * @returns The type ID, `TYPE_NONE` when the tag is not one function
	 *      with a return type.
	 */
	#taggedResult(tag: number, argsNode: number): number {
		if (tag === TYPE_NONE) {
			return TYPE_NONE;
		}

		// A template tagged by an `any` is `any`.
		if (tag === TYPE_ANY) {
			return TYPE_ANY;
		}

		const builder = this.#builder;
		const shape = builder.typeField(tag, TY_SHAPE);

		if (
			(builder.typeField(tag, TY_FLAGS) & TYF_UNION) !== 0 ||
			(shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) !== TYS_FUNCTION
		) {
			return TYPE_NONE;
		}

		let type = builder.typeField(tag, TY_DATA1);

		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		if ((shape & TYS_OVERLOADED) === 0) {
			const from = this.#ownParameters(tag);

			if (argsNode !== 0) {
				type = this.#writtenArguments(tag, argsNode, type);
			} else if (from.length > 0) {
				const none: number[] = [];

				for (let i = 0; i < from.length; i++) {
					none.push(TYPE_NONE);
				}

				type = this.#instantiate(type, from, none, MEMBER_LOOKUP_DEPTH);
			}
		} else if (argsNode !== 0) {
			return TYPE_NONE;
		}

		// A predicate returns the plain value, as in any call.
		if (
			type !== TYPE_NONE &&
			(builder.typeField(type, TY_SHAPE) & TYS_PREDICATE) !== 0
		) {
			return (builder.typeField(type, TY_FLAGS) & TYF_VOID) !== 0
				? TYPE_VOID
				: TYPE_BOOLEAN;
		}

		return type;
	}

	/**
	 * A type, where it holds none of some type parameters.
	 * @param type The type ID.
	 * @param parameters The type parameters' type IDs.
	 * @returns `type`, or `TYPE_NONE` when it mentions one of them.
	 */
	#withoutParameters(type: number, parameters: number[]): number {
		if (parameters.length === 0) {
			return type;
		}

		const none: number[] = [];

		for (let i = 0; i < parameters.length; i++) {
			none.push(TYPE_NONE);
		}

		return this.#instantiate(type, parameters, none, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * The parameter list of a signature of any written kind.
	 * @param signature The signature's type ID.
	 * @returns The list handle, `-1` for a signature read from no node
	 *      that has one.
	 */
	#parameterList(signature: number): number {
		const reader = this.#reader;
		const handle = this.#builder.typeField(signature, TY_NODE);

		if (handle === 0) {
			return -1;
		}

		const node = typeNodeAtHandle(reader, handle);

		switch (reader.kind(node)) {
			case N_TSFunctionType:
			case N_TSCallSignatureDeclaration:
			case N_TSConstructSignatureDeclaration:
				return reader.field(node, NODE_A);

			case N_FunctionDeclaration:
			case N_FunctionExpression:
			case N_ArrowFunctionExpression:
			case N_TSDeclareFunction:
			case N_TSEmptyBodyFunctionExpression:
			case N_TSMethodSignature:
				return reader.field(node, NODE_B);

			default:
				return -1;
		}
	}

	/**
	 * What a call returns once the signature's own type parameters are
	 * inferred from the arguments: `id(s)` returns a `string` through
	 * `function id<T>(x: T): T` when `s` is one.
	 *
	 * A parameter is inferred only where every argument that bears on it
	 * says the same type. One no argument bears on takes its default, then
	 * its constraint, then `unknown`. A literal type is kept or widened by
	 * the checker's rule, and where that turns on something this analysis
	 * does not track — whether a literal type came from a literal
	 * expression — the parameter is left unknown. Whatever is left unknown
	 * leaves a return type that mentions it untyped: the call never
	 * returns the callee's own type parameter.
	 * @param signature The signature's type ID.
	 * @param call The `CallExpression` or `NewExpression` node's index.
	 * @param args The arguments' type IDs, in order.
	 * @param returns The signature's return type ID.
	 * @returns The type ID, `TYPE_NONE` when the return type mentions a
	 *      parameter that could not be inferred.
	 */
	#inferredArguments(
		signature: number,
		call: number,
		args: number[],
		returns: number,
	): number {
		const from = this.#ownParameters(signature);

		if (from.length === 0) {
			return returns;
		}

		const none: number[] = [];

		for (let i = 0; i < from.length; i++) {
			none.push(TYPE_NONE);
		}

		// A return type that mentions none of them is what it is.
		if (
			this.#instantiate(returns, from, none, MEMBER_LOOKUP_DEPTH) !==
			TYPE_NONE
		) {
			return returns;
		}

		const to = this.#inferValues(
			from,
			signature,
			call,
			args,
			returns,
			null,
			this.#fixed,
		);

		return to === null
			? TYPE_NONE
			: this.#instantiate(returns, from, to, MEMBER_LOOKUP_DEPTH);
	}

	/**
	 * What the arguments of a call say each of some type parameters is.
	 * @param from The type parameters' type IDs.
	 * @param signature The signature the call goes through, `TYPE_NONE`
	 *      for one that takes no argument.
	 * @param call The `CallExpression` or `NewExpression` node's index.
	 * @param args The arguments' type IDs, in order.
	 * @param returns The signature's return type ID, `TYPE_NONE` for a
	 *      constructor.
	 * @param waiting Which arguments are not typed yet and say nothing,
	 *      or `null` when all are typed. With arguments waiting, a
	 *      parameter no argument bears on is left unknown and takes no
	 *      default.
	 * @param fixed Which parameters a callback's own parameter was typed
	 *      by, or `null` for none.
	 * @returns One type ID for each parameter, `TYPE_NONE` for one left
	 *      unknown; `null` when the arguments cannot be matched at all.
	 */
	#inferValues(
		from: number[],
		signature: number,
		call: number,
		args: number[],
		returns: number,
		waiting: boolean[] | null = null,
		fixed: boolean[] | null = null,
	): number[] | null {
		const state: Inference = {
			from,
			none: [],
			found: [],
			nested: [],
			fresh: [],
			mixed: [],
		};

		for (let i = 0; i < from.length; i++) {
			state.none.push(TYPE_NONE);
			state.found.push(TYPE_NONE);
			state.nested.push(false);
			state.fresh.push(true);
			state.mixed.push(false);
		}

		const reader = this.#reader;
		const builder = this.#builder;
		const params =
			signature === TYPE_NONE ? 0 : this.#parameterList(signature);

		/*
		 * A signature read from another buffer has no list to read, and
		 * says how it takes its arguments in its markers.
		 */
		const marked = params === -1;
		const list = reader.field(call, NODE_B);
		const pool = builder.typeField(signature, TY_DATA0);
		let size = 0;
		let start = 0;

		if (marked) {
			size = builder.poolCount(pool);

			if (this.#parameterMarker(signature, 0) === PARAMETER_THIS) {
				start = 1;
			}
		} else if (signature !== TYPE_NONE) {
			size = reader.listSize(params);
		}

		// A `this` parameter takes no argument.
		if (!marked && size > 0) {
			const first = reader.listItem(params, 0);

			if (
				reader.kind(first) === N_Identifier &&
				this.#ast.name(first) === "this"
			) {
				start = 1;
			}
		}

		// The element a rest parameter collects, once one is reached.
		let rest = TYPE_NONE;
		let collecting = false;

		for (let i = 0; i < args.length; i++) {
			const arg = reader.listItem(list, i);
			const kind = reader.kind(arg);

			if (kind === N_SpreadElement) {
				return null;
			}

			const fresh =
				kind === N_Literal ||
				kind === N_TemplateLiteral ||
				(kind === N_UnaryExpression &&
					reader.kind(reader.field(arg, NODE_A)) === N_Literal);
			let parameter = TYPE_NONE;

			if (!collecting) {
				if (start + i >= size) {
					return null;
				}

				let collects: boolean;

				if (marked) {
					collects =
						this.#parameterMarker(signature, start + i) ===
						PARAMETER_REST;
				} else {
					let written = reader.listItem(params, start + i);

					if (reader.kind(written) === N_TSParameterProperty) {
						written = reader.field(written, NODE_A);
					}

					collects = reader.kind(written) === N_RestElement;
				}

				parameter = builder.poolItem(pool, start + i);

				if (collects) {
					collecting = true;

					const collected =
						parameter === TYPE_NONE
							? TYPE_NONE
							: this.#aliasedType(parameter);

					if (
						collected !== TYPE_NONE &&
						(builder.typeField(collected, TY_SHAPE) & TYS_ARRAY) !==
							0
					) {
						rest = builder.poolItem(
							builder.typeField(collected, TY_DATA0),
							0,
						);
					} else if (this.#mentions(parameter, state)) {
						return null;
					}
				}
			}

			// An argument still to be typed says nothing yet.
			if (waiting !== null && waiting[i]) {
				continue;
			}

			/*
			 * An array literal of array literals, where the parameter
			 * collects tuples, is read row by row as the tuples it holds.
			 */
			const rows = this.#rowLiterals.get(args[i]);
			const tuple =
				rows === undefined
					? TYPE_NONE
					: this.#rowTuple(
							collecting ? rest : parameter,
							rows[0].length,
						);

			if (rows !== undefined && tuple !== TYPE_NONE) {
				const items = builder.typeField(tuple, TY_DATA0);

				for (let r = 0; r < rows.length; r++) {
					for (let p = 0; p < rows[r].length; p++) {
						if (
							!this.#infer(
								builder.poolItem(items, p),
								rows[r][p],
								state,
								false,
								false,
							)
						) {
							return null;
						}
					}
				}

				continue;
			}

			if (
				!this.#infer(
					collecting ? rest : parameter,
					args[i],
					state,
					true,
					fresh,
				)
			) {
				return null;
			}
		}

		const to: number[] = [];

		for (let i = 0; i < from.length; i++) {
			const constraint =
				from[i] === TYPE_NONE
					? TYPE_NONE
					: builder.typeField(from[i], TY_DATA0);
			let value = state.found[i];

			// Handed straight back, the literals would be a union of them.
			if (state.mixed[i] && this.#returnsDirectly(returns, from[i])) {
				value = TYPE_NONE;
			}

			if (value === TYPE_NONE && waiting !== null) {
				// Left for the arguments still to be typed.
			} else if (value === TYPE_NONE) {
				const fallback =
					from[i] === TYPE_NONE
						? TYPE_NONE
						: builder.typeField(from[i], TY_DATA1);

				// No argument says: its default, its constraint, or unknown.
				if (fallback !== TYPE_NONE || constraint !== TYPE_NONE) {
					value = this.#settled(
						this.#instantiate(
							fallback !== TYPE_NONE ? fallback : constraint,
							from.slice(0, i),
							to,
							MEMBER_LOOKUP_DEPTH,
						),
					);
				} else {
					value = from[i] === TYPE_NONE ? TYPE_NONE : TYPE_UNKNOWN;
				}
			} else if (
				(builder.typeField(value, TY_FLAGS) &
					(TYF_LITERAL | TYF_ENUM_LITERAL)) !==
					0 &&
				!state.nested[i] &&
				((fixed !== null && fixed[i]) ||
					!this.#returnsDirectly(returns, from[i]))
			) {
				/*
				 * A literal inferred at the top of a parameter's type, for
				 * a type parameter the return type only holds inside
				 * another, or one a callback's parameter was typed by
				 * before the call was: the checker widens it when it came
				 * from a literal expression, unless the constraint is a
				 * primitive.
				 */
				if (constraint === TYPE_NONE) {
					value = state.fresh[i] ? this.#widen(value) : TYPE_NONE;
				} else {
					const flags = builder.typeField(constraint, TY_FLAGS);

					if (
						(flags & TYF_UNKNOWN) !== 0 ||
						(flags &
							(TYF_STRING_LIKE |
								TYF_NUMBER_LIKE |
								TYF_BIGINT_LIKE |
								TYF_BOOLEAN_LIKE |
								TYF_ENUM_LIKE)) ===
							0
					) {
						value = TYPE_NONE;
					}
				}
			}

			to.push(value);
		}

		return to;
	}

	/**
	 * A default or a constraint a type parameter falls back to, where it
	 * mentions no type parameter. One that still does names a parameter of
	 * another declaration — `then<R = T>()` in a class of `T` — and a
	 * member read through `P<string>` rewrote the method for `string`
	 * without rewriting the method's own parameters, so the `T` there
	 * stands for nothing the call can name.
	 * @param type The type ID, or `TYPE_NONE`.
	 * @returns `type`, or `TYPE_NONE` when it holds a type parameter.
	 */
	#settled(type: number): number {
		return type !== TYPE_NONE &&
			this.#holdsParameter(type, MEMBER_LOOKUP_DEPTH)
			? TYPE_NONE
			: type;
	}

	/**
	 * Whether a type holds a type parameter anywhere in it: in a union or
	 * an intersection, in the arguments of a reference, in a tuple, in a
	 * function's parameters and return type, or in an object type's
	 * members.
	 * @param type The type ID.
	 * @param depth How many levels remain.
	 * @returns `true` when it holds one, or is nested too deep to tell.
	 */
	#holdsParameter(type: number, depth: number): boolean {
		if (type < TYPE_INTRINSIC_COUNT) {
			return false;
		}

		if (depth === 0) {
			return true;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);
		const shape = builder.typeField(type, TY_SHAPE);
		const pool = builder.typeField(type, TY_DATA0);

		if ((flags & TYF_TYPE_PARAMETER) !== 0) {
			return true;
		}

		if ((shape & TYS_PREDICATE) !== 0) {
			return this.#holdsParameter(
				builder.typeField(type, TY_DATA1),
				depth - 1,
			);
		}

		const callable =
			(shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) === TYS_FUNCTION;

		if (
			callable ||
			(flags & (TYF_UNION | TYF_INTERSECTION)) !== 0 ||
			(shape & (TYS_REFERENCE | TYS_TUPLE)) !== 0
		) {
			const count = pool === 0 ? 0 : builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (
					this.#holdsParameter(builder.poolItem(pool, i), depth - 1)
				) {
					return true;
				}
			}

			return (
				callable &&
				this.#holdsParameter(
					builder.typeField(type, TY_DATA1),
					depth - 1,
				)
			);
		}

		if ((shape & TYS_ANONYMOUS) === 0 || (flags & TYF_OBJECT) === 0) {
			return false;
		}

		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			if (
				this.#holdsParameter(
					builder.memberField(first + i, TM_TYPE),
					depth - 1,
				)
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether a type holds any of the type parameters being inferred.
	 * @param type The type ID, or `TYPE_NONE`.
	 * @param state The inference under way.
	 * @returns `true` when it holds one, or is nested too deep to tell.
	 */
	#mentions(type: number, state: Inference): boolean {
		return (
			type !== TYPE_NONE &&
			this.#instantiate(
				type,
				state.from,
				state.none,
				MEMBER_LOOKUP_DEPTH,
			) === TYPE_NONE
		);
	}

	/**
	 * Whether a return type is a type parameter, or a union that holds it
	 * as a constituent.
	 * @param returns The return type ID.
	 * @param parameter The type parameter's type ID.
	 * @returns `true` when the parameter is at the top of the return type.
	 */
	#returnsDirectly(returns: number, parameter: number): boolean {
		if (returns === parameter) {
			return true;
		}

		if (returns === TYPE_NONE) {
			return false;
		}

		const builder = this.#builder;

		if ((builder.typeField(returns, TY_FLAGS) & TYF_UNION) === 0) {
			return false;
		}

		const pool = builder.typeField(returns, TY_DATA0);
		const count = builder.poolCount(pool);

		for (let i = 0; i < count; i++) {
			if (builder.poolItem(pool, i) === parameter) {
				return true;
			}
		}

		return false;
	}

	/**
	 * Whether every element of a tuple is required and none is a rest.
	 * @param type The tuple's type ID.
	 * @returns `true` for a tuple of one fixed length.
	 */
	#tuplePlain(type: number): boolean {
		const builder = this.#builder;
		const size = this.#tupleSize(type);
		let list = 0;

		if (builder.typeField(type, TY_DATA1) === 0) {
			if (builder.typeField(type, TY_NODE) === 0) {
				return false;
			}

			list = this.#tupleList(type);
		}

		for (let i = 0; i < size; i++) {
			if (
				this.#tupleRest(type, list, i) ||
				this.#tupleOptional(type, list, i)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * The union of an object type's members' types: what a string index
	 * signature of the type would hold. An optional member adds no
	 * `undefined`, as the checker adds none.
	 * @param type The object type's ID, one `#isListed()` accepts.
	 * @returns The type ID.
	 */
	#memberUnion(type: number): number {
		const builder = this.#builder;
		const first = builder.typeField(type, TY_MEMBER_FIRST);
		const count = builder.typeField(type, TY_MEMBER_COUNT);
		const parts: number[] = [];

		for (let i = 0; i < count; i++) {
			parts.push(builder.memberField(first + i, TM_TYPE));
		}

		return this.#union(parts, 0);
	}

	/**
	 * Notes what one argument says a type parameter is.
	 * @param at The parameter's position.
	 * @param type What the argument says it is.
	 * @param state The inference under way.
	 * @param top Whether the parameter is at the top of the parameter's
	 *      type, not inside another type.
	 * @param fresh Whether the argument is a literal expression.
	 * @returns `false` when another argument said a different type.
	 */
	#candidate(
		at: number,
		type: number,
		state: Inference,
		top: boolean,
		fresh: boolean,
	): boolean {
		const found = state.found[at];

		if (found !== TYPE_NONE && found !== type) {
			const builder = this.#builder;

			// One type written twice is one type.
			if (this.#sameType(found, type, MEMBER_LOOKUP_DEPTH)) {
				return true;
			}

			/*
			 * Two literals of one primitive are that primitive, where the
			 * return type does not hand the parameter straight back.
			 */
			if (
				(builder.typeField(found, TY_FLAGS) & TYF_LITERAL) !== 0 &&
				(builder.typeField(type, TY_FLAGS) & TYF_LITERAL) !== 0
			) {
				const widened = this.#widen(found);

				if (widened !== this.#widen(type)) {
					return false;
				}

				state.found[at] = widened;
				state.nested[at] ||= !top;
				state.mixed[at] = true;

				return true;
			}

			/*
			 * A literal beside the primitive it is one of is that
			 * primitive: `0` from one argument and `number` from what a
			 * callback returns are `number`.
			 */
			if (
				(builder.typeField(found, TY_FLAGS) & TYF_LITERAL) !== 0 &&
				this.#widen(found) === type
			) {
				state.found[at] = type;
				state.nested[at] ||= !top;

				return true;
			}

			return (
				(builder.typeField(type, TY_FLAGS) & TYF_LITERAL) !== 0 &&
				this.#widen(type) === found
			);
		}

		state.found[at] = type;
		state.nested[at] ||= !top;
		state.fresh[at] &&= top && fresh;

		return true;
	}

	/**
	 * Whether the functions written as arguments of a call certainly
	 * return what a signature asks of them, once typed with what it
	 * passes them. The checker tries signatures in order and gives such a
	 * function its parameters' types from the first one the other
	 * arguments fit; that signature is the call's when what the function
	 * returns fits too, and when it does not, a later one is tried with
	 * the parameters left as they are.
	 * @param signature The signature the functions were typed from.
	 * @param call The `CallExpression` node's index.
	 * @param given The arguments' type IDs, the functions' among them.
	 * @param waiting Which arguments are those functions.
	 * @param fixed Which of the signature's own type parameters a
	 *      function's parameter was typed by, or `null`.
	 * @returns `true` when every one certainly fits.
	 */
	#callbacksFit(
		signature: number,
		call: number,
		given: number[],
		waiting: boolean[],
		fixed: boolean[] | null,
	): boolean {
		const builder = this.#builder;
		const from = this.#ownParameters(signature);
		let to: number[] | null = null;

		if (from.length > 0) {
			to = this.#inferValues(
				from,
				signature,
				call,
				given,
				builder.typeField(signature, TY_DATA1),
				null,
				fixed,
			);

			if (to === null) {
				return false;
			}
		}

		const count = builder.poolCount(builder.typeField(signature, TY_DATA0));
		const start =
			this.#parameterMarker(signature, 0) === PARAMETER_THIS ? 1 : 0;
		const single = TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED;

		for (let i = 0; i < waiting.length; i++) {
			if (!waiting[i]) {
				continue;
			}

			if (
				start + i >= count ||
				this.#parameterMarker(signature, start + i) === PARAMETER_REST
			) {
				return false;
			}

			const expected = this.#callbackAt(signature, start + i);
			const actual =
				given[i] === TYPE_NONE
					? TYPE_NONE
					: this.#aliasedType(given[i]);

			if (
				expected === TYPE_NONE ||
				actual === TYPE_NONE ||
				(builder.typeField(actual, TY_SHAPE) & single) !== TYS_FUNCTION
			) {
				return false;
			}

			let wanted = builder.typeField(expected, TY_DATA1);

			if (wanted !== TYPE_NONE && to !== null) {
				wanted = this.#instantiate(
					wanted,
					from,
					to,
					MEMBER_LOOKUP_DEPTH,
				);
			}

			if (
				!this.#returnFits(builder.typeField(actual, TY_DATA1), wanted)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Whether what a function returns certainly fits what it is asked to
	 * return: anything where nothing, `any`, or `unknown` is asked; the
	 * same type; a primitive or a literal of the primitive asked for.
	 * @param returned The type ID the function returns, or `TYPE_NONE`.
	 * @param wanted The type ID it is asked to return, or `TYPE_NONE`.
	 * @returns `true` only when it certainly fits.
	 */
	#returnFits(returned: number, wanted: number): boolean {
		if (wanted === TYPE_NONE) {
			return false;
		}

		if (
			wanted === TYPE_VOID ||
			wanted === TYPE_ANY ||
			wanted === TYPE_UNKNOWN
		) {
			return true;
		}

		if (
			returned === TYPE_NONE ||
			(this.#builder.typeField(wanted, TY_SHAPE) & TYS_PREDICATE) !== 0
		) {
			return false;
		}

		return (
			returned === wanted ||
			returned === TYPE_ANY ||
			returned === TYPE_NEVER ||
			this.#argumentFit(returned, wanted, []) === FIT_YES ||
			this.#sameType(returned, wanted, MEMBER_LOOKUP_DEPTH)
		);
	}

	/**
	 * Reads what an argument's type says about the type parameters a
	 * parameter's type holds, matching the two types part for part: a
	 * parameter on its own takes the whole argument; beside `undefined` or
	 * `null` it takes what is left of the argument without them; and
	 * inside an array, a tuple, a reference of the same name, a function's
	 * return type, or an object type's member, it is read from the same
	 * place in the argument.
	 * @param parameter The parameter's type ID, or `TYPE_NONE`.
	 * @param arg The argument's type ID, or `TYPE_NONE`.
	 * @param state The inference under way.
	 * @param top Whether this is the whole of the parameter's type.
	 * @param fresh Whether the argument is a literal expression.
	 * @returns `false` when the two cannot be matched, or two arguments
	 *      disagree: nothing is then known of the call.
	 */
	#infer(
		parameter: number,
		arg: number,
		state: Inference,
		top: boolean,
		fresh: boolean,
	): boolean {
		if (parameter === TYPE_NONE) {
			return true;
		}

		const at = state.from.indexOf(parameter);

		if (at !== -1) {
			return (
				arg !== TYPE_NONE && this.#candidate(at, arg, state, top, fresh)
			);
		}

		if (!this.#mentions(parameter, state)) {
			return true;
		}

		if (arg === TYPE_NONE) {
			return false;
		}

		// A generic alias is matched as what its arguments make it.
		const target = this.#aliasedType(parameter);

		if (target !== parameter) {
			return this.#infer(target, arg, state, top, fresh);
		}

		const builder = this.#builder;
		const flags = builder.typeField(parameter, TY_FLAGS);
		const shape = builder.typeField(parameter, TY_SHAPE);
		const pool = builder.typeField(parameter, TY_DATA0);
		const actual = this.#aliasedType(arg);
		const actualFlags = builder.typeField(actual, TY_FLAGS);
		const actualShape = builder.typeField(actual, TY_SHAPE);
		const actualPool = builder.typeField(actual, TY_DATA0);

		if ((flags & TYF_UNION) !== 0) {
			const count = builder.poolCount(pool);
			let naked = -1;
			let other = TYPE_NONE;
			let others = 0;

			// One parameter on its own, beside `undefined` and `null`.
			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);
				const found = state.from.indexOf(part);

				if (found !== -1) {
					if (naked !== -1) {
						return false;
					}

					naked = found;
				} else if (
					(builder.typeField(part, TY_FLAGS) & ~TYF_NULLISH) !==
					0
				) {
					other = part;
					others++;
				}
			}

			/*
			 * An object type written out member by member is matched
			 * against the part that is a string index signature of a type
			 * parameter, wherever in the union that part is.
			 */
			if (this.#isListed(actual)) {
				const at = this.#indexedBy(parameter, state.from);

				if (at !== -1) {
					return this.#candidate(
						at,
						this.#memberUnion(actual),
						state,
						false,
						false,
					);
				}
			}

			// `null` for a parameter that takes it says nothing of any.
			if (
				naked === -1 &&
				actualFlags !== 0 &&
				(actualFlags & ~TYF_NULLISH) === 0
			) {
				for (let i = 0; i < count; i++) {
					if (
						builder.typeField(
							builder.poolItem(pool, i),
							TY_FLAGS,
						) === actualFlags
					) {
						return true;
					}
				}
			}

			if (others > 1) {
				return false;
			}

			/*
			 * One other part. With no parameter on its own, it is matched
			 * as if it stood alone: `((value: T) => U) | null`. Beside a
			 * parameter it is that parameter's promise — the `T |
			 * PromiseLike<T>` a callback may return — and the argument
			 * says the parameter is what it is, or what it resolves to.
			 */
			if (others === 1) {
				if (naked === -1) {
					return this.#infer(other, arg, state, top, fresh);
				}

				if (this.#isPromiseOf(other, state.from[naked])) {
					const awaited = this.#awaitedClosed(
						arg,
						MEMBER_LOOKUP_DEPTH,
						false,
					);

					return (
						awaited !== TYPE_NONE &&
						this.#candidate(
							naked,
							awaited,
							state,
							top && awaited === arg,
							fresh,
						)
					);
				}

				/*
				 * Or an array of it — the `U | readonly U[]` a
				 * `flatMap` callback returns — where an array says its
				 * element and a primitive says itself.
				 */
				if (
					(builder.typeField(other, TY_SHAPE) &
						(TYS_ARRAY | TYS_TUPLE)) !==
						TYS_ARRAY ||
					builder.poolItem(builder.typeField(other, TY_DATA0), 0) !==
						state.from[naked]
				) {
					return false;
				}

				if ((actualShape & (TYS_ARRAY | TYS_TUPLE)) === TYS_ARRAY) {
					return this.#candidate(
						naked,
						builder.poolItem(actualPool, 0),
						state,
						false,
						false,
					);
				}

				return (
					(actualFlags &
						(TYF_STRING_LIKE |
							TYF_NUMBER_LIKE |
							TYF_BIGINT_LIKE |
							TYF_BOOLEAN_LIKE)) !==
						0 &&
					(actualFlags & (TYF_UNION | TYF_ENUM_LIKE)) === 0 &&
					this.#candidate(naked, arg, state, top, fresh)
				);
			}

			if (naked === -1) {
				return false;
			}

			const left: number[] = [];

			if ((actualFlags & TYF_UNION) !== 0) {
				const actualCount = builder.poolCount(actualPool);

				for (let i = 0; i < actualCount; i++) {
					const part = builder.poolItem(actualPool, i);

					if (
						(builder.typeField(part, TY_FLAGS) & ~TYF_NULLISH) !==
						0
					) {
						left.push(part);
					}
				}

				if (left.length === actualCount) {
					return this.#candidate(naked, arg, state, top, fresh);
				}
			} else if ((actualFlags & ~TYF_NULLISH) !== 0) {
				return this.#candidate(naked, arg, state, top, fresh);
			}

			// An argument that is nothing but `null` says nothing here.
			return (
				left.length !== 0 &&
				this.#candidate(
					naked,
					left.length === 1 ? left[0] : this.#union(left, 0),
					state,
					top,
					fresh,
				)
			);
		}

		if ((flags & TYF_INTERSECTION) !== 0) {
			return false;
		}

		if ((shape & TYS_REFERENCE) !== 0) {
			// An object with no members says nothing of any of them.
			if (
				actualFlags === TYF_OBJECT &&
				actualShape === TYS_ANONYMOUS &&
				builder.typeField(actual, TY_MEMBER_COUNT) === 0 &&
				builder.callSignature(actual) === TYPE_NONE &&
				builder.constructSignature(actual) === TYPE_NONE
			) {
				return true;
			}

			// What an `Iterable` yields is what iterating the argument does.
			if (
				this.#isIterableReference(parameter) &&
				builder.typeField(actual, TY_SYMBOL) !==
					builder.typeField(parameter, TY_SYMBOL)
			) {
				const yielded = this.#elementType(arg);

				return (
					yielded !== TYPE_NONE &&
					this.#infer(
						builder.poolItem(pool, 0),
						yielded,
						state,
						false,
						false,
					)
				);
			}

			if (
				(actualShape & TYS_REFERENCE) === 0 ||
				actualPool === 0 ||
				((shape & actualShape & TYS_ARRAY) === 0 &&
					builder.typeField(actual, TY_SYMBOL) !==
						builder.typeField(parameter, TY_SYMBOL))
			) {
				return false;
			}

			const count = builder.poolCount(pool);

			if (builder.poolCount(actualPool) !== count) {
				return false;
			}

			for (let i = 0; i < count; i++) {
				if (
					!this.#infer(
						builder.poolItem(pool, i),
						builder.poolItem(actualPool, i),
						state,
						false,
						false,
					)
				) {
					return false;
				}
			}

			return true;
		}

		if ((shape & TYS_TUPLE) !== 0) {
			const count = builder.poolCount(pool);

			if (
				(actualShape & TYS_TUPLE) === 0 ||
				builder.poolCount(actualPool) !== count ||
				!this.#tuplePlain(parameter) ||
				!this.#tuplePlain(actual)
			) {
				return false;
			}

			for (let i = 0; i < count; i++) {
				if (
					!this.#infer(
						builder.poolItem(pool, i),
						builder.poolItem(actualPool, i),
						state,
						false,
						false,
					)
				) {
					return false;
				}
			}

			return true;
		}

		const single = TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED;

		if ((shape & single) === TYS_FUNCTION) {
			if (
				(actualShape & single) !== TYS_FUNCTION ||
				this.#ownParameters(actual).length > 0
			) {
				return false;
			}

			const count = builder.poolCount(pool);
			const actualCount = builder.poolCount(actualPool);

			/*
			 * A parameter of the argument that states its type bears on
			 * the inference the other way round, which is not followed.
			 */
			for (let i = 0; i < count; i++) {
				if (
					i < actualCount &&
					builder.poolItem(actualPool, i) !== TYPE_NONE &&
					this.#mentions(builder.poolItem(pool, i), state)
				) {
					return false;
				}
			}

			const returns = builder.typeField(parameter, TY_DATA1);

			// A predicate is matched by what the function passed asserts.
			if (
				returns !== TYPE_NONE &&
				(builder.typeField(returns, TY_SHAPE) & TYS_PREDICATE) !== 0
			) {
				const asserted = builder.typeField(returns, TY_DATA1);
				const given = builder.typeField(actual, TY_DATA1);

				if (!this.#mentions(asserted, state)) {
					return true;
				}

				return (
					given !== TYPE_NONE &&
					(builder.typeField(given, TY_SHAPE) & TYS_PREDICATE) !==
						0 &&
					this.#infer(
						asserted,
						builder.typeField(given, TY_DATA1),
						state,
						false,
						false,
					)
				);
			}

			return (
				!this.#mentions(returns, state) ||
				this.#infer(
					returns,
					builder.typeField(actual, TY_DATA1),
					state,
					false,
					false,
				)
			);
		}

		if ((shape & TYS_ANONYMOUS) === 0 || (flags & TYF_OBJECT) === 0) {
			return false;
		}

		// A string index signature of a type parameter, on its own.
		if (this.#isListed(actual)) {
			const at = this.#indexedBy(parameter, state.from);

			if (at !== -1) {
				return this.#candidate(
					at,
					this.#memberUnion(actual),
					state,
					false,
					false,
				);
			}
		}

		const first = builder.typeField(parameter, TY_MEMBER_FIRST);
		const count = builder.typeField(parameter, TY_MEMBER_COUNT);

		for (let i = 0; i < count; i++) {
			const member = builder.memberField(first + i, TM_TYPE);

			if (!this.#mentions(member, state)) {
				continue;
			}

			if (
				(builder.memberField(first + i, TM_FLAGS) &
					(TMF_INDEX_STRING | TMF_INDEX_NUMBER | TMF_OPTIONAL)) !==
				0
			) {
				return false;
			}

			if (
				!this.#infer(
					member,
					this.#memberType(
						arg,
						builder.stringAt(
							builder.memberField(first + i, TM_NAME),
						),
						MEMBER_LOOKUP_DEPTH,
					),
					state,
					false,
					false,
				)
			) {
				return false;
			}
		}

		return true;
	}

	/**
	 * Types `new` through the constructed instance type.
	 * @param node The `NewExpression` node's index.
	 * @returns The type ID.
	 */
	#expressNew(node: number): number {
		const reader = this.#reader;
		const calleeNode = reader.field(node, NODE_A);
		const value = this.#express(calleeNode);
		const callee =
			value === TYPE_NONE ? TYPE_NONE : this.#aliasedType(value);
		const args = reader.field(node, NODE_B);
		const size = reader.listSize(args);
		const types: number[] = [];

		for (let i = 0; i < size; i++) {
			types.push(this.#express(reader.listItem(args, i)));
		}

		// `new` of an `any` is `any`.
		let type = callee === TYPE_ANY ? TYPE_ANY : TYPE_NONE;

		if (callee !== TYPE_NONE) {
			const shape = this.#builder.typeField(callee, TY_SHAPE);

			if ((shape & TYS_CONSTRUCTOR) !== 0) {
				const instance = this.#builder.typeField(callee, TY_DATA1);

				type = this.#constructed(
					instance,
					reader.field(node, NODE_C),
					node,
					types,
				);

				// A constructor type written out is its own one signature.
				this.#builder.setResolvedCall(
					this.#handle(node),
					this.#builder.typeField(callee, TY_SYMBOL) !== 0
						? this.#newSignature(instance)
						: (shape & TYS_OVERLOADED) === 0
							? callee
							: TYPE_NONE,
				);
			}
		}

		// An object type with a construct signature is constructed by it.
		if (
			type === TYPE_NONE &&
			callee !== TYPE_NONE &&
			(this.#builder.typeField(callee, TY_FLAGS) & TYF_UNION) === 0
		) {
			const signature = this.#signatureOf(
				callee,
				TP_CONSTRUCT,
				MEMBER_LOOKUP_DEPTH,
			);

			if (signature !== TYPE_NONE) {
				// What each argument yields helps tell signatures apart.
				for (let i = 0; i < types.length; i++) {
					if (
						types[i] !== TYPE_NONE &&
						!this.#yielded.has(types[i]) &&
						(this.#builder.typeField(
							this.#aliasedType(types[i]),
							TY_SHAPE,
						) &
							(TYS_ARRAY | TYS_TUPLE)) ===
							0
					) {
						this.#yielded.set(
							types[i],
							this.#elementType(types[i]),
						);
					}
				}

				type = this.#constructedThrough(signature, node, types);
			}
		}

		/*
		 * `new C()` for a class imported from a file whose buffer was
		 * given: an instance of that class, named as an annotation names
		 * it and carrying any written type arguments.
		 */
		if (
			type === TYPE_NONE &&
			callee !== TYPE_NONE &&
			(this.#builder.typeField(callee, TY_SHAPE) & TYS_FOREIGN) !== 0
		) {
			type = this.#importedInstance(
				this.#builder.typeField(callee, TY_SYMBOL) - 1,
				reader.field(node, NODE_C),
				node,
			);
		}

		/*
		 * `new Map()` with no local `Map`: the standard library's. The
		 * instance is a library reference carrying any written type
		 * arguments.
		 */
		if (
			type === TYPE_NONE &&
			reader.kind(calleeNode) === N_Identifier &&
			this.#isUnresolved(calleeNode)
		) {
			const name = this.#ast.name(calleeNode);

			// A value with no type of its name, `Proxy`, makes no such type.
			if (
				this.#namesLibType(name) &&
				(this.#library === null ||
					this.#foreignDeclared(this.#library, name) !== TYPE_NONE)
			) {
				const argsNode = reader.field(node, NODE_C);
				const argIds: number[] = [];

				if (argsNode !== 0) {
					const list = reader.field(argsNode, NODE_A);
					const listSize = reader.listSize(list);

					for (let i = 0; i < listSize; i++) {
						argIds.push(this.#convert(reader.listItem(list, i)));
					}
				}

				const symbol = this.#libSymbol(name);
				const shape =
					TYS_REFERENCE |
					(name === "Array" || name === "ReadonlyArray"
						? TYS_ARRAY
						: 0);

				type =
					argIds.length === 0
						? this.#builder.internType(
								TYF_OBJECT,
								shape,
								symbol + 1,
								0,
								0,
							)
						: this.#builder.addType(
								TYF_OBJECT,
								shape,
								symbol + 1,
								this.#builder.poolList(argIds),
								0,
								0,
								0,
								this.#handle(node),
							);
			}
		}

		this.#record(node, type);

		return type;
	}

	/**
	 * What `new` makes of a generic class: a reference to the class that
	 * carries its type arguments, so that a member read through it takes
	 * them — `new Box<string>().value` is a `string`. The arguments are
	 * the ones written, or failing that the ones the constructor's
	 * arguments say, each left `TYPE_NONE` where they do not say.
	 * @param instance The type a constructor produces, or `TYPE_NONE`.
	 * @param argsNode The `TSTypeParameterInstantiation` node, or `0`.
	 * @param node The `NewExpression` node's index.
	 * @param types The arguments' type IDs, in order.
	 * @returns The reference's type ID, or `instance` when the class is
	 *      not generic or the instance is not a declared class's.
	 */
	#constructed(
		instance: number,
		argsNode: number,
		node: number,
		types: number[],
	): number {
		if (instance === TYPE_NONE) {
			return instance;
		}

		const builder = this.#builder;
		const symbol = builder.typeField(instance, TY_SYMBOL);

		if (
			(builder.typeField(instance, TY_SHAPE) & TYS_CLASS) === 0 ||
			symbol === 0
		) {
			/*
			 * A class read from another buffer is a name, and takes the
			 * type arguments written for it as an annotation would.
			 */
			if (
				argsNode !== 0 &&
				symbol !== 0 &&
				builder.typeField(instance, TY_SHAPE) === TYS_REFERENCE &&
				builder.typeField(instance, TY_DATA0) === 0 &&
				builder.symbolField(symbol - 1, SY_ORIGIN) !== TYO_LOCAL
			) {
				return builder.addType(
					TYF_OBJECT,
					TYS_REFERENCE,
					symbol,
					builder.poolList(this.#typeArguments(argsNode)),
					0,
					0,
					0,
					this.#handle(node),
				);
			}

			return instance;
		}

		const target = builder.symbolField(symbol - 1, SY_TARGET);

		if (target === 0 || builder.declaredType(target - 1) !== instance) {
			return instance;
		}

		const args =
			argsNode === 0
				? this.#inferredClass(instance, node, types)
				: this.#typeArguments(argsNode);

		if (args.length === 0) {
			return instance;
		}

		return builder.addType(
			TYF_OBJECT,
			TYS_REFERENCE,
			symbol,
			builder.poolList(args),
			0,
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * The type arguments `new` gives a generic class when it writes none:
	 * what the constructor's arguments say each of the class's type
	 * parameters is. A class with no constructor of its own takes no
	 * argument, unless it extends another, whose constructor is not read.
	 * @param instance The class's instance type ID.
	 * @param node The `NewExpression` node's index.
	 * @param types The arguments' type IDs, in order.
	 * @returns One type ID for each type parameter, `TYPE_NONE` for one
	 *      left unknown; empty when the class is not generic.
	 */
	#inferredClass(instance: number, node: number, types: number[]): number[] {
		const builder = this.#builder;
		const from = this.#parameterTypes(
			this.#typeParameters(
				this.#nodeAt(builder.typeField(instance, TY_NODE)),
			),
		);

		if (from.length === 0) {
			return from;
		}

		const signature = this.#constructSignatures.get(instance);
		let to: number[] | null = null;

		if (signature === undefined) {
			if (builder.typeField(instance, TY_DATA0) === 0) {
				to = this.#inferValues(from, TYPE_NONE, node, types, TYPE_NONE);
			}
		} else if (signature !== TYPE_NONE) {
			to = this.#inferValues(from, signature, node, types, TYPE_NONE);
		}

		if (to === null) {
			to = [];

			for (let i = 0; i < from.length; i++) {
				to.push(TYPE_NONE);
			}
		}

		return to;
	}

	/**
	 * Types a member access through the object's members, tuples by index,
	 * arrays by element.
	 * @param node The `MemberExpression` node's index.
	 * @returns The type ID.
	 */
	#expressMember(node: number): number {
		const reader = this.#reader;
		const flags = reader.flags(node);
		const object = this.#chainLink(
			this.#express(reader.field(node, NODE_A)),
			(flags & NF_OPTIONAL) !== 0,
		);
		const property = reader.field(node, NODE_B);
		let type = TYPE_NONE;

		if ((flags & NF_COMPUTED) !== 0) {
			const index = this.#expressApart(property);

			if (object !== TYPE_NONE) {
				// `x[Symbol.iterator]` names a member, as `x.name` does.
				const symbolic = this.#symbolName(property);

				type =
					symbolic === 0
						? this.#keyedMember(object, index)
						: this.#symbolMember(
								object,
								symbolic,
								MEMBER_LOOKUP_DEPTH,
							);

				// With no member under it, a symbol is read by a signature.
				if (type === TYPE_NONE && symbolic !== 0) {
					const indexed = this.#symbolIndex(
						object,
						symbolic,
						MEMBER_LOOKUP_DEPTH,
					);

					if (indexed !== SYMBOL_INDEX_ABSENT) {
						type = indexed;
					}
				}

				// A made symbol with no member is still a key to index by.
				if (
					type === TYPE_NONE &&
					symbolic !== 0 &&
					this.#isMadeName(symbolic)
				) {
					type = this.#keyedMember(object, index);
				}
			}
		} else if (object !== TYPE_NONE) {
			// A read inside this one keeps its own marks.
			const outerName = this.#markedName;
			const outerMarks = this.#memberMarks;

			this.#markedName = this.#ast.name(property);
			this.#memberMarks = 0;
			type = this.#memberType(
				object,
				this.#markedName,
				MEMBER_LOOKUP_DEPTH,
			);

			if (this.#memberMarks === MARK_DEPRECATED) {
				this.#builder.addDeprecated(this.#handle(property));
			}

			this.#markedName = outerName;
			this.#memberMarks = outerMarks;
		}

		type = this.#received(object, type);

		/*
		 * The instance type of a generic class, outside the class: one
		 * made by `new` of a class expression, which no reference names.
		 * Its type parameters mean nothing here.
		 */
		if (
			type >= TYPE_INTRINSIC_COUNT &&
			object !== this.#classInstance &&
			(this.#builder.typeField(object, TY_SHAPE) & TYS_CLASS) !== 0
		) {
			type = this.#withoutParameters(
				type,
				this.#parameterTypes(
					this.#typeParameters(
						this.#nodeAt(this.#builder.typeField(object, TY_NODE)),
					),
				),
			);
		}

		this.#memberNode = node;
		this.#memberObject = object;
		this.#memberDeclared = type;

		// A test of this very read may have narrowed it.
		const narrowed = this.#narrowedPath(node);

		if (narrowed !== TYPE_NONE) {
			type = narrowed;
		}

		/*
		 * Kept for a test that is made of this read: the property's own
		 * type, without the `undefined` of a chain that stops short, which
		 * says nothing of the property.
		 */
		this.#recentMembers[this.#recentAt] = node;
		this.#recentMembers[this.#recentAt + 1] = type;
		this.#recentAt = (this.#recentAt + 2) % (RECENT_MEMBERS * 2);

		if (type !== TYPE_NONE && this.#chainShort) {
			type = this.#union([type, TYPE_UNDEFINED], node);
		}

		this.#record(node, type);

		return type;
	}

	/**
	 * How a property read is written, when it is a path a test can
	 * narrow: names and literal keys off a name or `this`. A link written
	 * `?.` reads the same property, so it is the same path.
	 * @param node The `MemberExpression` node's index.
	 * @returns The text of every path it goes through, itself last, and
	 *      the scope symbol it starts at, `-1` for `this`; `null` for
	 *      any other read.
	 */
	#pathOf(node: number): { prefixes: string[]; root: number } | null {
		const reader = this.#reader;
		const segments: string[] = [];
		let at = node;

		while (reader.kind(at) === N_MemberExpression) {
			const flags = reader.flags(at);
			const property = reader.field(at, NODE_B);

			if (segments.length === 6) {
				return null;
			}

			if ((flags & NF_COMPUTED) === 0) {
				if (reader.kind(property) !== N_Identifier) {
					return null;
				}

				segments.push(`.${this.#ast.name(property)}`);
			} else if (
				reader.kind(property) === N_Literal &&
				reader.field(property, NODE_A) === LIT_STRING
			) {
				segments.push(`.${this.#ast.literalString(property)}`);
			} else if (
				reader.kind(property) === N_Literal &&
				reader.field(property, NODE_A) === LIT_NUMBER
			) {
				segments.push(`[${reader.text(property)}]`);
			} else {
				return null;
			}

			at = reader.field(at, NODE_A);
		}

		let root = -1;
		let text = "this";

		if (reader.kind(at) === N_Identifier) {
			root = this.#resolvedSymbol(at, RF_VALUE);
			text = `${root}`;

			if (root === -1) {
				return null;
			}
		} else if (reader.kind(at) !== N_ThisExpression) {
			return null;
		}

		const prefixes: string[] = [];

		for (let i = segments.length - 1; i >= 0; i--) {
			text += segments[i];
			prefixes.push(text);
		}

		return prefixes.length === 0 ? null : { prefixes, root };
	}

	/**
	 * The type a test left a property read with, where one in force
	 * covers the read.
	 * @param node The `MemberExpression` node's index.
	 * @returns The type ID, `TYPE_NONE` when no narrowing covers it.
	 */
	#narrowedPath(node: number): number {
		const narrowed = this.#narrowed;
		let any = false;

		for (let i = narrowed.length - 3; i >= 0 && !any; i -= 3) {
			any = narrowed[i] >= PATH_BASE;
		}

		const path = any ? this.#pathOf(node) : null;
		const index =
			path === null
				? undefined
				: this.#pathIds.get(path.prefixes[path.prefixes.length - 1]);

		if (index === undefined) {
			return TYPE_NONE;
		}

		for (let i = narrowed.length - 3; i >= 0; i -= 3) {
			if (narrowed[i] === PATH_BASE + index) {
				return narrowed[i + 1] !== TYPE_NONE &&
					this.#reader.start(node) < narrowed[i + 2]
					? narrowed[i + 1]
					: TYPE_NONE;
			}
		}

		return TYPE_NONE;
	}

	/**
	 * The narrowing in force for a name or a property where it is the
	 * target of a compound assignment, which reads it and then writes it:
	 * one that ends at this very write still holds for the read.
	 * @param target The node assigned to.
	 * @returns The type ID, `TYPE_NONE` when no narrowing reaches it.
	 */
	#heldBefore(target: number): number {
		const reader = this.#reader;
		const kind = reader.kind(target);
		let key = -1;

		if (kind === N_Identifier) {
			key = this.#resolvedSymbol(target, RF_VALUE);
		} else if (kind === N_MemberExpression) {
			const path = this.#pathOf(target);
			const index =
				path === null
					? undefined
					: this.#pathIds.get(
							path.prefixes[path.prefixes.length - 1],
						);

			if (index !== undefined) {
				key = PATH_BASE + index;
			}
		}

		if (key === -1) {
			return TYPE_NONE;
		}

		const narrowed = this.#narrowed;
		const at = reader.start(target);

		for (let i = narrowed.length - 3; i >= 0; i -= 3) {
			if (narrowed[i] === key) {
				return narrowed[i + 1] !== TYPE_NONE && at <= narrowed[i + 2]
					? narrowed[i + 1]
					: TYPE_NONE;
			}
		}

		return TYPE_NONE;
	}

	/**
	 * The key a property read is narrowed by, made on first asking.
	 * @param node The `MemberExpression` node's index.
	 * @returns The key, `-1` for a read that is no path, or one off a
	 *      name a closure writes.
	 */
	#pathKey(node: number): number {
		const path = this.#pathOf(node);

		if (
			path === null ||
			(path.root !== -1 && this.#writesOf(path.root) === CLOSURE_WRITES)
		) {
			return -1;
		}

		const text = path.prefixes[path.prefixes.length - 1];
		let index = this.#pathIds.get(text);

		if (index === undefined) {
			index = this.#pathRoots.length;
			this.#pathIds.set(text, index);
			this.#pathRoots.push(path.root);
			this.#pathPrefixes.push(path.prefixes);
			this.#pathWrites.push(undefined);
		}

		return PATH_BASE + index;
	}

	/**
	 * Notes a write to a property, or to each one a pattern assigns.
	 * @param target The node written to.
	 * @param writes Where each path is written, by its text.
	 * @returns Nothing.
	 */
	#noteMemberWrite(target: number, writes: Map<string, number[]>): void {
		const reader = this.#reader;

		switch (reader.kind(target)) {
			case N_MemberExpression: {
				const path = this.#pathOf(target);

				if (path !== null) {
					const text = path.prefixes[path.prefixes.length - 1];
					const at = writes.get(text);

					if (at === undefined) {
						writes.set(text, [reader.start(target)]);
					} else {
						at.push(reader.start(target));
					}
				}

				break;
			}

			case N_ArrayPattern:
			case N_ObjectPattern:
			case N_AssignmentPattern:
			case N_RestElement:
			case N_Property:
				this.#eachChild(target, child =>
					this.#noteMemberWrite(child, writes),
				);
				break;

			default:
				break;
		}
	}

	/**
	 * Finds every write to a property in the file: an assignment, `++`
	 * and `--`, `delete`, and the target of a `for…in` or `for…of`.
	 * @param node The node to look in.
	 * @param writes Where each path is written, by its text.
	 * @returns Nothing.
	 */
	#findMemberWrites(node: number, writes: Map<string, number[]>): void {
		const reader = this.#reader;

		switch (reader.kind(node)) {
			case N_AssignmentExpression:
			case N_UpdateExpression:
			case N_ForInStatement:
			case N_ForOfStatement:
				this.#noteMemberWrite(reader.field(node, NODE_A), writes);
				break;

			case N_UnaryExpression:
				if (reader.field(node, NODE_B) === T_delete) {
					this.#noteMemberWrite(reader.field(node, NODE_A), writes);
				}

				break;

			default:
				break;
		}

		this.#eachChild(node, child => this.#findMemberWrites(child, writes));
	}

	/**
	 * Where a narrowed property read, or something it goes through, is
	 * written: the name it starts at, and each property along the way.
	 * @param index The path's index.
	 * @returns The positions, first to last.
	 */
	#pathWritesOf(index: number): number[] {
		let writes = this.#pathWrites[index];

		if (writes !== undefined) {
			return writes;
		}

		if (this.#memberWrites === null) {
			this.#memberWrites = new Map();
			this.#findMemberWrites(this.#reader.root, this.#memberWrites);
		}

		const root = this.#pathRoots[index];
		const prefixes = this.#pathPrefixes[index];

		writes = root === -1 ? [] : this.#writesOf(root).slice();

		for (let i = 0; i < prefixes.length; i++) {
			const at = this.#memberWrites.get(prefixes[i]);

			for (let j = 0; at !== undefined && j < at.length; j++) {
				writes.push(at[j]);
			}
		}

		writes.sort((a, b) => a - b);
		this.#pathWrites[index] = writes;

		return writes;
	}

	/**
	 * Reads a test of a property read: as one of a member that tells the
	 * constituents of its object apart, which narrows the object, and as
	 * one of the read itself, which narrows that read wherever it is
	 * written the same way.
	 * @param member The `MemberExpression` tested.
	 * @param test `TEST_TRUTH`, `TEST_KINDS`, or `TEST_UNIT`.
	 * @param operand What the test is about: see `#applyTest()`.
	 * @param positive Whether the test holding means true, of those
	 *      kinds, or equal, rather than the opposite.
	 * @returns `true` when the test was read either way.
	 */
	#testedMember(
		member: number,
		test: number,
		operand: number,
		positive: boolean,
	): boolean {
		const told = this.#discriminated(member, test, operand, positive);
		let whenTrue = told ? this.#whenTrue : NO_GUARDS;
		let whenFalse = told ? this.#whenFalse : NO_GUARDS;

		/*
		 * A chain that went a way `undefined` does not go ran to its end.
		 * What that says of a name comes first, so that what a
		 * discriminant says of the same name stands.
		 */
		const present = this.#presentGuards(member);

		if (present.length !== 0) {
			if (!this.#undefinedGoes(test, operand, positive)) {
				whenTrue = joinGuards(present, whenTrue);
			}

			if (!this.#undefinedGoes(test, operand, !positive)) {
				whenFalse = joinGuards(present, whenFalse);
			}
		}

		const recent = this.#recentMembers;
		let type = TYPE_NONE;

		for (let i = 0; i < recent.length; i += 2) {
			if (recent[i] === member) {
				type = recent[i + 1];
			}
		}

		const key = type === TYPE_NONE ? -1 : this.#pathKey(member);

		if (key === -1) {
			this.#whenTrue = whenTrue;
			this.#whenFalse = whenFalse;

			return told || whenTrue.length !== 0 || whenFalse.length !== 0;
		}

		// A test made since the read was typed may have narrowed it: a
		// `switch` tests its subject once for each case.
		const since = this.#narrowedPath(member);

		if (since !== TYPE_NONE) {
			type = since;
		}

		const holds = this.#applyTest(test, operand, type, true);
		const fails = this.#applyTest(test, operand, type, false);

		this.#whenTrue = joinGuards(
			whenTrue,
			this.#guard(key, type, positive ? holds : fails),
		);
		this.#whenFalse = joinGuards(
			whenFalse,
			this.#guard(key, type, positive ? fails : holds),
		);

		return true;
	}

	/**
	 * Binds the names a destructuring pattern declares, each to the type
	 * the pattern reads it from: a property of an object pattern to the
	 * member of that name, an element of an array pattern to what its
	 * position holds. Nothing is widened — a member's or an element's type
	 * is one the program stated, which the checker keeps on a mutable
	 * binding too.
	 *
	 * The checker reads an array literal under an array pattern as a tuple,
	 * wherever in the initializer the literal sits, and the type recorded
	 * for the literal is an array of the union of its elements. So the
	 * expression a pattern destructures is followed beside its type, and an
	 * array pattern over anything that may be such a literal binds nothing.
	 * @param pattern The pattern node's index.
	 * @param type The type being destructured, `TYPE_NONE` when unknown.
	 * @param source The expression whose value is destructured, `0` when
	 *      the type did not come from one: an annotation, a loop.
	 * @returns Nothing.
	 */
	#bindPattern(pattern: number, type: number, source: number): void {
		const reader = this.#reader;
		const list = reader.field(pattern, NODE_A);
		const size = reader.listSize(list);
		const sourceKind = source === 0 ? 0 : reader.kind(source);
		const forwards =
			source !== 0 &&
			(sourceKind === N_ConditionalExpression ||
				sourceKind === N_LogicalExpression ||
				sourceKind === N_SequenceExpression ||
				sourceKind === N_TSSatisfiesExpression ||
				sourceKind === N_TSNonNullExpression);

		if (reader.kind(pattern) !== N_ObjectPattern) {
			/*
			 * A literal read as a tuple says what each position holds, and
			 * so does one a pattern with no position to read left an array.
			 */
			const read =
				sourceKind === N_ArrayExpression &&
				type !== TYPE_NONE &&
				((this.#builder.typeField(type, TY_SHAPE) & TYS_TUPLE) !== 0 ||
					this.#tuplePattern(pattern) === 0);

			// What the pattern's context made tuples of is read as them.
			const tuple =
				type !== TYPE_NONE &&
				(this.#builder.typeField(this.#aliasedType(type), TY_SHAPE) &
					TYS_TUPLE) !==
					0;
			const unread = forwards
				? !tuple && this.#tupleParts(type) === null
				: sourceKind === N_ArrayExpression && !read;

			this.#bindElements(list, size, unread ? TYPE_NONE : type);
			return;
		}

		// The names read so far, for what a rest element leaves.
		const taken: string[] = [];
		let known = true;

		for (let i = 0; i < size; i++) {
			const property = reader.listItem(list, i);

			// A rest element collects the members no property took.
			if (reader.kind(property) !== N_Property) {
				this.#bindTarget(
					reader.field(property, NODE_A),
					known
						? this.#restOfObject(type, taken, property)
						: TYPE_NONE,
					0,
				);
				continue;
			}

			const key = reader.field(property, NODE_A);
			const name =
				(reader.flags(property) & NF_COMPUTED) === 0
					? this.#keyName(key)
					: this.#constantKey(key);

			// A computed key that is no constant names a member at runtime.
			if (name === null) {
				known = false;
				continue;
			}

			taken.push(name);

			/*
			 * What the property destructures: the value written for it in
			 * an object literal, and anything else that hands the pattern's
			 * context on is passed down whole.
			 */
			let from = 0;

			if (forwards) {
				from = source;
			} else if (sourceKind === N_ObjectExpression) {
				from = this.#literalProperty(source, name);
			}

			this.#bindTarget(
				reader.field(property, NODE_B),
				this.#memberType(type, name, MEMBER_LOOKUP_DEPTH),
				from,
			);
		}
	}

	/**
	 * The name a computed key is known to spell: a literal written in the
	 * brackets, or a name bound to one string or whole-number literal.
	 * @param key The key expression's node index.
	 * @returns The name, or `null` for a key only running the program
	 *      settles.
	 */
	#constantKey(key: number): string | null {
		const reader = this.#reader;
		const builder = this.#builder;
		const kind = reader.kind(key);

		if (kind === N_Literal) {
			const subtype = reader.field(key, NODE_A);

			if (subtype === LIT_STRING) {
				return this.#ast.literalString(key);
			}

			return subtype === LIT_NUMBER &&
				indexOfName(reader.text(key)) !== -1
				? reader.text(key)
				: null;
		}

		if (kind !== N_Identifier) {
			return null;
		}

		const symbol = this.#resolvedSymbol(key, RF_VALUE);
		const bound = symbol === -1 ? TYPE_NONE : builder.symbolType(symbol);

		if (bound === TYPE_NONE) {
			return null;
		}

		const type = this.#aliasedType(bound);
		const flags = builder.typeField(type, TY_FLAGS);

		if (flags !== TYF_STRING_LITERAL && flags !== TYF_NUMBER_LITERAL) {
			return null;
		}

		const text = builder.stringAt(builder.typeField(type, TY_DATA0));

		return flags === TYF_STRING_LITERAL || indexOfName(text) !== -1
			? text
			: null;
	}

	/**
	 * What an object pattern's rest element collects: an object with the
	 * members the pattern's properties did not take, each no longer
	 * `readonly`. Only a type literal's members are known in full — an
	 * exact one, with no accessor, whose values a rest would read rather
	 * than carry over.
	 * @param type The type being destructured.
	 * @param taken The names the pattern's properties read.
	 * @param node The `RestElement` node's index.
	 * @returns The type ID, `TYPE_NONE` when the members are not all known.
	 */
	#restOfObject(type: number, taken: string[], node: number): number {
		if (type === TYPE_NONE) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const source = this.#aliasedType(type);

		if (
			builder.typeField(source, TY_FLAGS) !== TYF_OBJECT ||
			builder.typeField(source, TY_SHAPE) !== TYS_ANONYMOUS
		) {
			return TYPE_NONE;
		}

		const first = builder.typeField(source, TY_MEMBER_FIRST);
		const count = builder.typeField(source, TY_MEMBER_COUNT);
		const entries: MemberEntry[] = [];

		for (let i = 0; i < count; i++) {
			const flags = builder.memberField(first + i, TM_FLAGS);
			const name = builder.memberField(first + i, TM_NAME);

			if ((flags & (TMF_GETTER | TMF_SETTER)) !== 0) {
				return TYPE_NONE;
			}

			if (
				(flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) === 0 &&
				taken.includes(builder.stringAt(name))
			) {
				continue;
			}

			entries.push({
				name,
				type: builder.memberField(first + i, TM_TYPE),
				flags: flags & ~TMF_READONLY,
				node: builder.memberField(first + i, TM_NODE),
			});
		}

		const [restFirst, restCount] = this.#writeMembers(entries);

		return builder.addType(
			TYF_OBJECT,
			TYS_ANONYMOUS,
			0,
			0,
			0,
			restFirst,
			restCount,
			this.#handle(node),
		);
	}

	/**
	 * What an array pattern's rest element collects from a tuple: the
	 * tuple of the positions from the rest element on, no longer
	 * `readonly` — or the array itself, when all that is left is the
	 * tuple's own rest element.
	 * @param tuple The tuple's type ID.
	 * @param from The rest element's position in the pattern.
	 * @param node The `RestElement` node's index.
	 * @returns The type ID, `TYPE_NONE` when the tuple has nothing at the
	 *      position or a rest element of its own before it.
	 */
	#restOfTuple(tuple: number, from: number, node: number): number {
		const builder = this.#builder;
		const list = this.#tupleList(tuple);
		const size = this.#tupleSize(tuple);
		const pool = builder.typeField(tuple, TY_DATA0);
		const elements: number[] = [];
		const markers: number[] = [];

		if (from >= size) {
			return TYPE_NONE;
		}

		for (let i = 0; i < size; i++) {
			const rest = this.#tupleRest(tuple, list, i);

			if (i < from) {
				if (rest) {
					return TYPE_NONE;
				}

				continue;
			}

			elements.push(builder.poolItem(pool, i));

			if (rest) {
				markers.push(TUPLE_ELEMENT_REST);
			} else {
				markers.push(
					this.#tupleOptional(tuple, list, i)
						? TUPLE_ELEMENT_OPTIONAL
						: TUPLE_ELEMENT_FIXED,
				);
			}
		}

		if (elements.length === 1 && markers[0] === TUPLE_ELEMENT_REST) {
			return elements[0];
		}

		return builder.addType(
			TYF_OBJECT,
			TYS_TUPLE,
			0,
			builder.poolList(elements),
			builder.poolList(markers),
			0,
			0,
			this.#handle(node),
		);
	}

	/**
	 * The value an object literal writes for a property.
	 * @param literal The `ObjectExpression` node's index.
	 * @param name The property's name.
	 * @returns The value's node index. When the literal does not spell the
	 *      property out — a spread or a computed key may supply it — the
	 *      literal itself, which no array pattern binds from.
	 */
	#literalProperty(literal: number, name: string): number {
		const reader = this.#reader;
		const list = reader.field(literal, NODE_A);
		const size = reader.listSize(list);
		let found = literal;

		for (let i = 0; i < size; i++) {
			const property = reader.listItem(list, i);

			if (
				reader.kind(property) !== N_Property ||
				(reader.flags(property) & NF_COMPUTED) !== 0
			) {
				return literal;
			}

			if (this.#keyName(reader.field(property, NODE_A)) === name) {
				found = reader.field(property, NODE_B);
			}
		}

		return found;
	}

	/**
	 * Whether a type is a tuple, or a union with a tuple in it.
	 * @param type The type ID, or `TYPE_NONE`.
	 * @returns `true` when some value of it is known to be a tuple.
	 */
	#holdsTuple(type: number): boolean {
		if (type === TYPE_NONE) {
			return false;
		}

		const builder = this.#builder;
		const parts = this.#constituents(this.#aliasedType(type));

		for (let i = 0; i < parts.length; i++) {
			const part = this.#aliasedType(parts[i]);

			if (
				part >= TYPE_INTRINSIC_COUNT &&
				(builder.typeField(part, TY_SHAPE) & TYS_TUPLE) !== 0
			) {
				return true;
			}
		}

		return false;
	}

	/**
	 * The tuples a type is one of, when it is a union of nothing else.
	 * @param type The type ID, or `TYPE_NONE`.
	 * @returns The tuples' type IDs, `null` for any other type.
	 */
	#tupleParts(type: number): number[] | null {
		if (type === TYPE_NONE) {
			return null;
		}

		const builder = this.#builder;
		const parts = this.#constituents(this.#aliasedType(type));

		if (parts.length < 2) {
			return null;
		}

		for (let i = 0; i < parts.length; i++) {
			parts[i] = this.#aliasedType(parts[i]);

			if (
				parts[i] < TYPE_INTRINSIC_COUNT ||
				(builder.typeField(parts[i], TY_SHAPE) & TYS_TUPLE) === 0
			) {
				return null;
			}
		}

		return parts;
	}

	/**
	 * What one position holds across several tuples a value may be: the
	 * union of what each holds there, with `undefined` for a tuple that
	 * ends before it.
	 * @param tuples The tuples' type IDs.
	 * @param at The position read.
	 * @returns The type ID, `TYPE_NONE` when one of them is unknown.
	 */
	#positionOf(tuples: number[], at: number): number {
		const types: number[] = [];

		for (let i = 0; i < tuples.length; i++) {
			let type = this.#tupleIndexType(tuples[i], at);

			if (type === TYPE_NONE) {
				const list = this.#tupleList(tuples[i]);
				const size = this.#tupleSize(tuples[i]);
				let open = at < size;

				for (let j = 0; j < size && !open; j++) {
					open = this.#tupleRest(tuples[i], list, j);
				}

				if (open) {
					return TYPE_NONE;
				}

				type = TYPE_UNDEFINED;
			}

			types.push(type);
		}

		return this.#union(types, 0);
	}

	/**
	 * Binds the elements of an array pattern. A tuple is read position by
	 * position; anything else that can be iterated gives every position the
	 * one type iterating it yields, as the checker does without
	 * `noUncheckedIndexedAccess`.
	 * @param list The pattern's element list.
	 * @param size How many elements it has, holes included.
	 * @param type The type being destructured, `TYPE_NONE` when unknown.
	 * @returns Nothing.
	 */
	#bindElements(list: number, size: number, type: number): void {
		const reader = this.#reader;
		const builder = this.#builder;
		const source = type === TYPE_NONE ? TYPE_NONE : this.#aliasedType(type);
		const shape =
			source === TYPE_NONE ? 0 : builder.typeField(source, TY_SHAPE);
		const isTuple = (shape & TYS_TUPLE) !== 0;

		// Each of several tuples it may be, read position by position.
		const tuples =
			isTuple || type === TYPE_NONE ? null : this.#tupleParts(type);
		const element =
			isTuple || tuples !== null ? TYPE_NONE : this.#elementType(type);

		for (let i = 0; i < size; i++) {
			const target = reader.listItem(list, i);

			// A hole binds nothing.
			if (target === 0) {
				continue;
			}

			if (tuples !== null) {
				const isRest = reader.kind(target) === N_RestElement;

				this.#bindTarget(
					isRest ? reader.field(target, NODE_A) : target,
					isRest ? TYPE_NONE : this.#positionOf(tuples, i),
					0,
				);
				continue;
			}

			/*
			 * What is left of an array is an array of the same elements —
			 * the array's own type, or a mutable one made for a readonly
			 * source — and what is left of a tuple is a shorter tuple.
			 */
			if (reader.kind(target) === N_RestElement) {
				let rest = TYPE_NONE;

				if (isTuple) {
					rest = this.#restOfTuple(source, i, target);
				} else if ((shape & (TYS_ARRAY | TYS_READONLY)) === TYS_ARRAY) {
					rest = source;
				} else if ((shape & TYS_ARRAY) !== 0 && element !== TYPE_NONE) {
					rest = this.#arrayType(element, target);
				}

				this.#bindTarget(reader.field(target, NODE_A), rest, 0);
				continue;
			}

			this.#bindTarget(
				target,
				isTuple ? this.#tupleIndexType(source, i) : element,
				0,
			);
		}
	}

	/**
	 * Binds the elements of an array pattern that destructures an array
	 * literal, each from the literal's element at its position.
	 * @param pattern The `ArrayPattern` node's index.
	 * @param literal The `ArrayExpression` node's index.
	 * @param positions The literal's types, position by position.
	 * @param type The literal's type ID: the tuple it was read as, where
	 *      it was, which is what a rest element and a position a spread
	 *      fills read.
	 * @returns Nothing.
	 */
	#bindPositions(
		pattern: number,
		literal: number,
		positions: number[],
		type: number,
	): void {
		const reader = this.#reader;
		const list = reader.field(pattern, NODE_A);
		const size = reader.listSize(list);
		const elements = reader.field(literal, NODE_A);
		const tuple =
			type !== TYPE_NONE &&
			(this.#builder.typeField(type, TY_SHAPE) & TYS_TUPLE) !== 0
				? type
				: TYPE_NONE;

		for (let i = 0; i < size; i++) {
			const target = reader.listItem(list, i);

			if (target === 0) {
				continue;
			}

			/*
			 * What is left of the literal is a shorter tuple, and what is
			 * left of one read as an array is that array.
			 */
			if (reader.kind(target) === N_RestElement) {
				let rest = TYPE_NONE;

				if (tuple !== TYPE_NONE) {
					rest = this.#restOfTuple(tuple, i, target);
				} else if (
					type !== TYPE_NONE &&
					(this.#builder.typeField(type, TY_SHAPE) & TYS_ARRAY) !== 0
				) {
					rest = type;
				}

				this.#bindTarget(reader.field(target, NODE_A), rest, 0);
				continue;
			}

			if (i < positions.length && positions[i] !== TYPE_NONE) {
				this.#bindTarget(
					target,
					positions[i],
					reader.listItem(elements, i),
				);
			} else {
				// A hole, or what a spread put there.
				this.#bindTarget(
					target,
					tuple === TYPE_NONE
						? TYPE_NONE
						: this.#tupleIndexType(tuple, i),
					0,
				);
			}
		}
	}

	/**
	 * Binds what one position of a pattern holds: a name, a name with a
	 * default, or a pattern of its own.
	 * @param target The node at that position.
	 * @param type The type the position reads, `TYPE_NONE` when unknown.
	 * @param source The expression the position reads, `0` for none.
	 * @returns Nothing.
	 */
	#bindTarget(target: number, type: number, source: number): void {
		const reader = this.#reader;

		switch (reader.kind(target)) {
			case N_Identifier: {
				const symbol = this.#declaredSymbol(target);

				if (symbol === -1) {
					return;
				}

				if (
					type !== TYPE_NONE &&
					this.#builder.symbolType(symbol) === TYPE_NONE
				) {
					this.#builder.setSymbolType(symbol, type);
				}

				this.#record(target, this.#builder.symbolType(symbol));
				return;
			}

			/*
			 * A default takes the place of `undefined`, so the binding is
			 * the position's type only when that can never be `undefined`:
			 * anything else mixes in the default's type, which is the
			 * checker's to work out.
			 */
			case N_AssignmentPattern: {
				const fallback = this.#defaultTypes.get(target);

				this.#defaultTypes.delete(target);
				this.#bindTarget(
					reader.field(target, NODE_A),
					this.#defaultedType(
						type,
						fallback === undefined ? TYPE_NONE : fallback,
						this.#bindWidens &&
							!this.#isAssertion(reader.field(target, NODE_B)),
					),
					source,
				);
				return;
			}

			case N_ObjectPattern:
			case N_ArrayPattern:
				this.#bindPattern(target, type, source);
				return;

			default:
		}
	}

	/**
	 * What a position with a default binds. A default takes the place of
	 * `undefined`: a position that can never be `undefined` keeps its
	 * type, and one that can be loses `undefined` and gains the default's
	 * type — as written for a `const`, and widened as an initializer's is
	 * for a binding that can be assigned. Only a primitive default is
	 * added, since the checker folds an object default into the position's
	 * type by rules of its own.
	 * @param type The type the position reads, `TYPE_NONE` when unknown.
	 * @param fallback The default's type, `TYPE_NONE` when unknown.
	 * @param widens Whether the default's type is widened.
	 * @returns The type ID, `TYPE_NONE` when it is not settled.
	 */
	#defaultedType(type: number, fallback: number, widens: boolean): number {
		if (this.#neverUndefined(type, MEMBER_LOOKUP_DEPTH, false)) {
			return type;
		}

		if (type === TYPE_NONE || fallback === TYPE_NONE) {
			return TYPE_NONE;
		}

		const builder = this.#builder;
		const flags = builder.typeField(fallback, TY_FLAGS);

		if (flags === 0 || (flags & ~(TYF_PRIMITIVE | TYF_UNION)) !== 0) {
			return TYPE_NONE;
		}

		const present = this.#aliasedType(type);
		const parts: number[] = [];

		if ((builder.typeField(present, TY_FLAGS) & TYF_UNION) !== 0) {
			const pool = builder.typeField(present, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				const part = builder.poolItem(pool, i);

				if (part === TYPE_UNDEFINED) {
					continue;
				}

				if (!this.#neverUndefined(part, MEMBER_LOOKUP_DEPTH, false)) {
					return TYPE_NONE;
				}

				parts.push(part);
			}
		} else if (present !== TYPE_UNDEFINED) {
			return TYPE_NONE;
		}

		parts.push(widens ? this.#widen(fallback) : fallback);

		return this.#union(parts, 0);
	}

	/**
	 * The name a property key spells.
	 * @param key The key node's index.
	 * @returns The name.
	 */
	#keyName(key: number): string {
		const reader = this.#reader;

		if (reader.kind(key) === N_Literal) {
			const subtype = reader.field(key, NODE_A);

			return subtype === LIT_STRING
				? this.#ast.literalString(key)
				: subtype === LIT_NUMBER
					? numericKeyName(reader.text(key))
					: reader.text(key);
		}

		return this.#ast.name(key);
	}

	/**
	 * Whether no value of a type is `undefined`.
	 * @param type The type ID.
	 * @param depth How many references and constituents remain to follow.
	 * @param orNull Whether `null` is ruled out too.
	 * @returns `true` only when that is certain.
	 */
	#neverUndefined(type: number, depth: number, orNull: boolean): boolean {
		if (type === TYPE_NONE || depth === 0) {
			return false;
		}

		const builder = this.#builder;
		const flags = builder.typeField(type, TY_FLAGS);

		// A type parameter is never what its constraint never is.
		if (flags === TYF_TYPE_PARAMETER) {
			return this.#neverUndefined(
				builder.typeField(type, TY_DATA0),
				depth - 1,
				orNull,
			);
		}

		if (
			flags === 0 ||
			(flags &
				(TYF_ANY |
					TYF_UNKNOWN |
					TYF_UNDEFINED |
					TYF_VOID |
					TYF_TYPE_PARAMETER |
					(orNull ? TYF_NULL : 0))) !==
				0
		) {
			return false;
		}

		// A constituent may be a reference, which says nothing in its flags.
		if ((flags & (TYF_UNION | TYF_INTERSECTION)) !== 0) {
			const pool = builder.typeField(type, TY_DATA0);
			const count = builder.poolCount(pool);

			for (let i = 0; i < count; i++) {
				if (
					!this.#neverUndefined(
						builder.poolItem(pool, i),
						depth - 1,
						orNull,
					)
				) {
					return false;
				}
			}

			return true;
		}

		const shape = builder.typeField(type, TY_SHAPE);

		if ((shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0) {
			return false;
		}

		if ((shape & TYS_REFERENCE) === 0 || (shape & TYS_ARRAY) !== 0) {
			return true;
		}

		// A reference is as its target is: an alias can name `undefined`.
		const symbol = builder.typeField(type, TY_SYMBOL);
		const target =
			symbol === 0 ? 0 : builder.symbolField(symbol - 1, SY_TARGET);

		return (
			target !== 0 &&
			this.#neverUndefined(
				builder.declaredType(target - 1),
				depth - 1,
				orNull,
			)
		);
	}

	/**
	 * The integer a number-literal type spells, or `-1`.
	 * @param type The literal type's ID.
	 * @returns The value, or `-1` when it is not a small integer.
	 */
	#numericLiteralValue(type: number): number {
		const builder = this.#builder;
		const text = builder.stringAt(builder.typeField(type, TY_DATA0));
		let value = 0;

		for (let i = 0; i < text.length; i++) {
			const code = text.charCodeAt(i);

			if (code < 48 || code > 57) {
				return -1;
			}

			value = value * 10 + (code - 48);

			if (value > 0xffff) {
				return -1;
			}
		}

		return text.length === 0 ? -1 : value;
	}

	/**
	 * Types a `for…in` or `for…of` loop. The iterated expression is typed
	 * before the head that binds from it, which is the order the loop runs
	 * in, so the body's reads of the loop variable see its type.
	 * @param node The loop node's index.
	 * @returns Nothing.
	 */
	#expressLoop(node: number): void {
		const reader = this.#reader;
		const left = reader.field(node, NODE_A);
		const iterated = this.#express(reader.field(node, NODE_B));

		if (reader.kind(left) === N_VariableDeclaration) {
			let bound: number;

			if (reader.kind(node) === N_ForInStatement) {
				/*
				 * A key is a `string` unless the object might be generic,
				 * and an object of unknown type might be.
				 */
				bound =
					iterated === TYPE_NONE ||
					this.#mayBeGeneric(iterated, MEMBER_LOOKUP_DEPTH)
						? TYPE_NONE
						: TYPE_STRING;
			} else {
				bound = this.#elementType(iterated);

				// `for await` binds what awaiting each element produces.
				if ((reader.flags(node) & NF_ASYNC) !== 0) {
					if (bound === TYPE_NONE) {
						bound = this.#asyncElementType(
							iterated,
							MEMBER_LOOKUP_DEPTH,
						);
					}

					bound = this.#awaited(bound, node);
				}
			}

			this.#expressDeclaration(left, true, bound);
		} else {
			this.#express(left);
		}

		this.#express(reader.field(node, NODE_C));
	}

	/**
	 * Types the declarators of a declaration, widening initializer types for
	 * mutable bindings.
	 * @param node The `VariableDeclaration` node's index.
	 * @param loop Whether the declaration is a `for…in` or `for…of` head.
	 * @param bound The type the loop binds each iteration, when it is one.
	 * @returns Nothing.
	 */
	#expressDeclaration(node: number, loop: boolean, bound: number): void {
		const reader = this.#reader;

		// A call written before it may have typed it already.
		if (this.#hoistableNodes.has(node)) {
			if (this.#typedEarly.has(node)) {
				return;
			}

			this.#begun.add(node);
		}
		const declKind = (reader.flags(node) & DECL_MASK) >>> DECL_SHIFT;

		/*
		 * A loop head binds each value exactly as iterated — the checker
		 * widens an initializer, never an iterated element — and its
		 * binding never evolves, so it is held to the `const` rules.
		 */
		const isConst =
			loop ||
			declKind === DECL_CONST ||
			declKind === DECL_USING ||
			declKind === DECL_AWAIT_USING;
		const list = reader.field(node, NODE_A);
		const size = reader.listSize(list);

		for (let i = 0; i < size; i++) {
			const declarator = reader.listItem(list, i);

			if (reader.kind(declarator) !== N_VariableDeclarator) {
				continue;
			}

			const id = reader.field(declarator, NODE_A);
			const init = reader.field(declarator, NODE_B);

			/*
			 * An array literal under an array pattern is read position by
			 * position, so its positions are collected as it is typed.
			 */
			const positions: number[] | null =
				init !== 0 &&
				!loop &&
				reader.kind(id) === N_ArrayPattern &&
				reader.kind(init) === N_ArrayExpression &&
				reader.field(id, NODE_B) === 0
					? []
					: null;
			let expressed = TYPE_NONE;

			// An array literal the pattern's context reaches is a tuple.
			if (
				init !== 0 &&
				!loop &&
				reader.kind(id) !== N_Identifier &&
				reader.field(id, NODE_B) === 0
			) {
				this.#spreadContext(init, id);
			}

			if (positions !== null) {
				expressed = this.#expressArray(init, positions);
			} else if (
				init !== 0 &&
				!loop &&
				reader.kind(init) === N_ObjectExpression &&
				reader.kind(id) === N_Identifier &&
				reader.field(id, NODE_B) === 0
			) {
				// Nothing says what the literal is to be but the literal.
				expressed = this.#expressObject(init, false, true);
			} else if (init !== 0) {
				this.#freeFunction =
					!loop &&
					reader.kind(id) === N_Identifier &&
					reader.field(id, NODE_B) === 0
						? init
						: 0;
				expressed = this.#express(init);
			}

			/*
			 * A loop head's own initializer — `for (var k = 0 in o)`, which
			 * Annex B still allows — is overwritten before the body runs,
			 * so the loop's type is the binding's, not the initializer's.
			 */
			const initType = loop ? bound : expressed;

			if (reader.kind(id) !== N_Identifier) {
				// The defaults and computed keys a pattern holds.
				this.#express(id);

				const annotation = this.#annotated(reader.field(id, NODE_B));

				this.#bindWidens = !isConst;

				if (positions === null) {
					this.#bindPattern(
						id,
						annotation === TYPE_NONE ? initType : annotation,
						annotation === TYPE_NONE && !loop ? init : 0,
					);
				} else {
					this.#bindPositions(id, init, positions, expressed);
				}

				continue;
			}

			const symbol = this.#declaredSymbol(id);

			if (symbol === -1) {
				continue;
			}

			// A name with a type of its own starts as its value's.
			if (
				!loop &&
				init !== 0 &&
				initType !== TYPE_NONE &&
				reader.field(id, NODE_B) !== 0
			) {
				this.#initialized.push(symbol, initType);
			}

			if (
				this.#builder.symbolType(symbol) === TYPE_NONE &&
				initType !== TYPE_NONE
			) {
				/*
				 * Only a literal written bare is widened. One an assertion
				 * produced — `"a" as const`, `"a" as "a"` — is a type the
				 * program stated, which the checker keeps on a mutable
				 * binding too, and which is never an evolving one.
				 */
				const kept =
					isConst ||
					(!loop &&
						(this.#isAssertion(init) ||
							this.#isAnnotatedName(init)));
				/*
				 * A `const` whose value is a symbol made on the spot is a
				 * symbol of its own, as one annotated `unique symbol` is.
				 * Such a symbol read into any other name is a `symbol`
				 * there, `const` or not.
				 */
				const bound =
					declKind === DECL_CONST &&
					!loop &&
					initType === TYPE_SYMBOL &&
					this.#makesSymbol(init)
						? this.#builder.addType(
								TYF_UNIQUE_SYMBOL,
								0,
								0,
								0,
								0,
								0,
								0,
								this.#handle(id),
							)
						: kept &&
							  this.#builder.typeField(initType, TY_FLAGS) !==
									TYF_UNIQUE_SYMBOL
							? initType
							: this.#widen(initType);
				const valueFlags =
					this.#builder.typeField(bound, TY_FLAGS) &
					~(TYF_UNION | TYF_INTERSECTION);

				/*
				 * `let x = null` is an evolving binding: the checker types
				 * it by its later assignments, which one pass over the
				 * syntax cannot see, so claiming the initializer's nullish
				 * type at every use would be wrong the moment anything is
				 * assigned. A mutable nullish-initialized binding stays
				 * untyped.
				 */
				if (
					kept ||
					valueFlags === 0 ||
					(valueFlags & ~TYF_NULLISH) !== 0
				) {
					this.#builder.setSymbolType(symbol, bound);
				}
			}

			this.#record(id, this.#builder.symbolType(symbol));
		}
	}
}
