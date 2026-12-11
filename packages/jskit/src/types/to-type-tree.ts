/**
 * @fileoverview A plain-JSON view of a type buffer, for debugging and golden
 * files.
 *
 * Nothing here is needed to consume the analysis — `Types` answers queries
 * straight off the words. This view exists so a person can look at what the
 * walk recorded: every type with its flags spelled out, every typed symbol
 * by name, every typed node by position. The result is fully
 * JSON-serializable and self-contained.
 */

import { AstReader, NODE_KIND_NAMES } from "../parse/index.js";
import { ScopeBufferReader, V_NAME } from "../scope/index.js";
import { typeNodeAtHandle } from "./handles.js";
import { TypesBufferReader } from "./types-buffer-reader.js";
import { Types, type TypesOptions } from "./types.js";
import {
	EX_NAME,
	EX_PARAMETERS,
	EXF_DEPRECATED,
	EXF_GLOBAL,
	EXF_SYMBOL,
	EXF_TYPE_ONLY,
	EXF_MODULE,
	EXF_TYPE,
	EXF_VALUE,
	EX_FLAGS,
	EX_SOURCE,
	EX_SOURCE_NAME,
	EXF_NAMESPACE,
	EX_TYPE,
	EX_VALUE,
	NT_NODE,
	NT_TYPE,
	RC_NODE,
	RC_SIGNATURE,
	SY_NAME,
	SY_ORIGIN,
	SY_SPECIFIER,
	TM_FLAGS,
	TM_NAME,
	TM_NODE,
	TM_TYPE,
	MEMBER_WORDS,
	TMF_SYMBOL,
	TMF_ACCESSOR,
	TMF_INDEX_KEYED,
	TMF_ENUM_COMPUTED,
	TMF_ENUM_UNSETTLED,
	TMF_PRIVATE,
	TMF_PROTECTED,
	TMF_DEPRECATED,
	TMF_STATIC,
	TMF_GETTER,
	TMF_INDEX_NUMBER,
	TMF_INDEX_STRING,
	TMF_METHOD,
	TMF_OPTIONAL,
	TMF_READONLY,
	TMF_SETTER,
	TYF_ANY,
	TYF_BIGINT,
	TYF_BIGINT_LITERAL,
	TYF_BOOLEAN,
	TYF_BOOLEAN_LITERAL,
	TYF_ENUM,
	TYF_ENUM_LITERAL,
	TYF_INTERSECTION,
	TYF_NEVER,
	TYF_NON_PRIMITIVE,
	TYF_NULL,
	TYF_NUMBER,
	TYF_NUMBER_LITERAL,
	TYF_OBJECT,
	TYF_STRING,
	TYF_STRING_LITERAL,
	TYF_SYMBOL,
	TYF_TEMPLATE_LITERAL,
	TYF_TYPE_PARAMETER,
	TYF_UNDEFINED,
	TYF_UNION,
	TYF_UNIQUE_SYMBOL,
	TYF_UNKNOWN,
	TYF_VOID,
	TYO_LOCAL,
	TYPE_ORIGIN_NAMES,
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
	TYS_INDEXED,
	TYS_MAPPED,
	TYS_NAMESPACE,
	TYS_OVERLOADED,
	TYS_PREDICATE,
	TYS_READONLY,
	TYS_REFERENCE,
	TYS_TUPLE,
	TYS_UNRESOLVED,
} from "./types-buffer.js";

/** The flag bits and their names, in bit order. */
const FLAG_NAMES: readonly [number, string][] = [
	[TYF_ANY, "any"],
	[TYF_UNKNOWN, "unknown"],
	[TYF_STRING, "string"],
	[TYF_NUMBER, "number"],
	[TYF_BOOLEAN, "boolean"],
	[TYF_ENUM, "enum"],
	[TYF_BIGINT, "bigint"],
	[TYF_STRING_LITERAL, "string-literal"],
	[TYF_NUMBER_LITERAL, "number-literal"],
	[TYF_BOOLEAN_LITERAL, "boolean-literal"],
	[TYF_ENUM_LITERAL, "enum-literal"],
	[TYF_BIGINT_LITERAL, "bigint-literal"],
	[TYF_SYMBOL, "symbol"],
	[TYF_UNIQUE_SYMBOL, "unique-symbol"],
	[TYF_VOID, "void"],
	[TYF_UNDEFINED, "undefined"],
	[TYF_NULL, "null"],
	[TYF_NEVER, "never"],
	[TYF_TYPE_PARAMETER, "type-parameter"],
	[TYF_OBJECT, "object"],
	[TYF_UNION, "union"],
	[TYF_INTERSECTION, "intersection"],
	[TYF_NON_PRIMITIVE, "non-primitive"],
	[TYF_TEMPLATE_LITERAL, "template-literal"],
];

/** The shape bits and their names, in bit order. */
const SHAPE_NAMES: readonly [number, string][] = [
	[TYS_REFERENCE, "reference"],
	[TYS_ANONYMOUS, "anonymous"],
	[TYS_CLASS, "class"],
	[TYS_INTERFACE, "interface"],
	[TYS_ARRAY, "array"],
	[TYS_TUPLE, "tuple"],
	[TYS_FUNCTION, "function"],
	[TYS_CONSTRUCTOR, "constructor"],
	[TYS_NAMESPACE, "namespace"],
	[TYS_DEFERRED, "deferred"],
	[TYS_UNRESOLVED, "unresolved"],
	[TYS_FOREIGN, "foreign"],
	[TYS_INEXACT, "inexact"],
	[TYS_CALLABLE, "callable"],
	[TYS_OVERLOADED, "overloaded"],
	[TYS_READONLY, "readonly"],
	[TYS_PREDICATE, "predicate"],
	[TYS_MAPPED, "mapped"],
	[TYS_INDEXED, "indexed"],
];

/** The parameter markers' names, by marker. */
const PARAMETER_NAMES = ["required", "optional", "rest", "this"];

/** The member flag bits and their names, in bit order. */
const MEMBER_FLAG_NAMES: readonly [number, string][] = [
	[TMF_OPTIONAL, "optional"],
	[TMF_READONLY, "readonly"],
	[TMF_METHOD, "method"],
	[TMF_GETTER, "getter"],
	[TMF_SETTER, "setter"],
	[TMF_INDEX_STRING, "index-string"],
	[TMF_INDEX_NUMBER, "index-number"],
	[TMF_ENUM_COMPUTED, "computed"],
	[TMF_ENUM_UNSETTLED, "unsettled"],
	[TMF_PRIVATE, "private"],
	[TMF_PROTECTED, "protected"],
	[TMF_STATIC, "static"],
	[TMF_DEPRECATED, "deprecated"],
	[TMF_SYMBOL, "symbol"],
	[TMF_INDEX_KEYED, "index-keyed"],
	[TMF_ACCESSOR, "accessor"],
];

/**
 * A node, named by what and where it is.
 */
export interface TypeTreeNode {
	/** The ESTree node type. */
	type: string;

	/** The offset the node starts at. */
	start: number;

	/** The offset just past the node. */
	end: number;
}

/**
 * One member of an object-like type.
 */
export interface TypeTreeMember {
	/** The member's name, `null` for an index signature. */
	name: string | null;

	/**
	 * The type ID of the key, for an index signature keyed by anything
	 * but `string` or `number`; absent on every other member.
	 */
	key?: number;

	/** The member's type ID. */
	type: number;

	/** The member's flags, spelled out. */
	flags: string[];

	/**
	 * The node that declares the member, `null` for one read from another
	 * file's buffer.
	 */
	node: TypeTreeNode | null;
}

/**
 * One type record, spelled out.
 */
export interface TypeTreeType {
	/** The type's ID. */
	typeId: number;

	/** The flags set on it, in bit order. */
	flags: string[];

	/** The shape bits set on it, in bit order. */
	shape: string[];

	/** The type's name, `null` for an unnamed one. */
	name: string | null;

	/** Where the name came from, `null` for an unnamed type. */
	origin: string | null;

	/** The package or file the name came from, when the origin has one. */
	specifier: string | null;

	/** Pooled data — constituents, arguments, elements, parameters. */
	related: number[];

	/** The second data word, when the kind gives it meaning. */
	data: number;

	/** The members, for object-like types. */
	members: TypeTreeMember[];

	/** The function the type is called through, when it declares one. */
	call?: number;

	/** The function `new` of the type goes through, when it declares one. */
	construct?: number;

	/**
	 * What the members leave out, for a type with a list of it: the
	 * members under a well-known symbol and the index signatures keyed by
	 * anything but `string` or `number`.
	 */
	extra?: TypeTreeMember[];

	/**
	 * Whether `extra` is all the members leave out; present with it.
	 */
	extraComplete?: boolean;

	/**
	 * How a function takes each argument — `"required"`, `"optional"`,
	 * `"rest"`, or `"this"` — present only when some parameter is not
	 * required.
	 */
	parameters?: string[];

	/** The node the type was read from, `null` for none. */
	node: TypeTreeNode | null;

	/** The type, rendered readably. */
	text: string;
}

/**
 * One scope symbol with a recorded type.
 */
export interface TypeTreeSymbol {
	/** The scope buffer's symbol ID. */
	symbol: number;

	/** The symbol's name. */
	name: string;

	/** The recorded value type, `0` for none. */
	type: number;

	/** The recorded declared type, `0` for none. */
	declared: number;
}

/**
 * One typed node.
 */
export interface TypeTreeEntry {
	/** The node. */
	node: TypeTreeNode;

	/** Its recorded type ID. */
	type: number;
}

/**
 * The whole buffer, rendered to plain JSON.
 */
/** One name the file exports. */
export interface TypeTreeExport {
	/** The name it is exported under. */
	name: string;

	/** The type of its value, `0` for none. */
	value: number;

	/** The type it declares, `0` for none. */
	type: number;

	/** A generic alias's type parameters, as type IDs. */
	parameters: number[];

	/** Whether every declaration of the name is marked `@deprecated`. */
	deprecated: boolean;

	/**
	 * What the name means: `"value"`, `"type"`, both, or neither for a
	 * name whose meaning is not known; and `"namespace"` for a namespace,
	 * of which the other two are then both settled.
	 */
	meaning: string[];

	/**
	 * The module the name comes from, as the program writes it, and the
	 * name that module exports it under; `null` for a name the file
	 * declares.
	 */
	from: { specifier: string; name: string | null } | null;
}

/**
 * Where an exported name comes from.
 * @param buffer The reader.
 * @param index The export's position.
 * @returns The module and the name there, or `null` for a name the
 *      file declares.
 */
function exportSource(
	buffer: TypesBufferReader,
	index: number,
): { specifier: string; name: string | null } | null {
	const source = buffer.exportField(index, EX_SOURCE);
	const name = buffer.exportField(index, EX_SOURCE_NAME);

	return source === 0
		? null
		: {
				specifier: buffer.string(source - 1),
				name: name === 0 ? null : buffer.string(name - 1),
			};
}

export interface TypeTree {
	/** Every type record. */
	types: TypeTreeType[];

	/** Every name the file exports, in source order. */
	exports: TypeTreeExport[];

	/**
	 * Every ambient module the file declares, `declare module "name"`,
	 * with what the module exports, in source order. Empty for a file
	 * that declares none.
	 */
	modules: { name: string; exports: TypeTreeExport[] }[];

	/**
	 * Every global a module declares, `declare global { }`, in source
	 * order. Empty for a module that declares none, and for a script,
	 * whose globals are its `exports`.
	 */
	globals: TypeTreeExport[];

	/** Every scope symbol with a recorded type, in symbol order. */
	symbols: TypeTreeSymbol[];

	/** Every typed node, in handle order. */
	nodes: TypeTreeEntry[];

	/** Every identifier that names something deprecated, in handle order. */
	deprecated: TypeTreeNode[];

	/**
	 * Every call with a resolved signature, in handle order: the call's
	 * node, with the signature's type ID in place of the call's own type.
	 */
	calls: TypeTreeEntry[];
}

/**
 * Names the bits set in a flags word.
 * @param flags The word.
 * @param table The bit-name table.
 * @returns The names, in table order.
 */
function namesOf(flags: number, table: readonly [number, string][]): string[] {
	const names: string[] = [];

	for (let i = 0; i < table.length; i++) {
		if ((flags & table[i][0]) !== 0) {
			names.push(table[i][1]);
		}
	}

	return names;
}

/**
 * Renders a type buffer as a plain JSON tree.
 * @param types The type buffer returned by `inferTypes()`.
 * @param parsed The parse buffer the analysis ran over.
 * @param scope The scope buffer the analysis ran over.
 * @param options How the program should be read.
 * @returns The tree.
 * @throws {TypeError} When a buffer is not what its parameter claims, or
 *      `options.text` is not the text the parse buffer was parsed from.
 */
export function toTypeTree(
	types: ArrayBufferLike,
	parsed: ArrayBufferLike,
	scope: ArrayBufferLike,
	options: TypesOptions = {},
): TypeTree {
	// First, so that every reader below finds the text it supplies.
	const queries = new Types(types, parsed, options);
	const buffer = new TypesBufferReader(types);
	const reader = new AstReader(parsed);
	const scopeReader = new ScopeBufferReader(scope);

	const nodeOf = (handle: number): TypeTreeNode | null => {
		if (handle === 0) {
			return null;
		}

		const node = typeNodeAtHandle(reader, handle);

		return {
			type: NODE_KIND_NAMES[reader.kind(node)],
			start: reader.start(node),
			end: reader.end(node),
		};
	};

	const typeList: TypeTreeType[] = [];

	for (let type = 0; type < buffer.typeCount; type++) {
		const flags = buffer.typeField(type, TY_FLAGS);
		const shape = buffer.typeField(type, TY_SHAPE);
		const symbol = buffer.typeField(type, TY_SYMBOL);
		const data0 = buffer.typeField(type, TY_DATA0);
		const memberFirst = buffer.typeField(type, TY_MEMBER_FIRST);
		const memberCount = buffer.typeField(type, TY_MEMBER_COUNT);

		/*
		 * `TY_DATA0` is a pool handle for exactly these kinds; everywhere
		 * else it is a value the `text` rendering already presents.
		 */
		const pooled =
			(flags & (TYF_UNION | TYF_INTERSECTION)) !== 0 ||
			(shape &
				(TYS_REFERENCE |
					TYS_TUPLE |
					TYS_FUNCTION |
					TYS_CLASS |
					TYS_INTERFACE)) !==
				0;

		const members: TypeTreeMember[] = [];

		for (let i = 0; i < memberCount; i++) {
			const memberFlags = buffer.memberField(memberFirst + i, TM_FLAGS);
			const nameId = buffer.memberField(memberFirst + i, TM_NAME);

			members.push({
				name:
					(memberFlags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) !== 0
						? null
						: buffer.string(nameId),
				type: buffer.memberField(memberFirst + i, TM_TYPE),
				flags: namesOf(memberFlags, MEMBER_FLAG_NAMES),
				node: nodeOf(buffer.memberField(memberFirst + i, TM_NODE)),
			});
		}

		let origin: string | null = null;
		let specifier: string | null = null;

		if (symbol !== 0) {
			origin =
				TYPE_ORIGIN_NAMES[buffer.symbolField(symbol - 1, SY_ORIGIN)] ??
				TYPE_ORIGIN_NAMES[TYO_LOCAL];

			const specifierId = buffer.symbolField(symbol - 1, SY_SPECIFIER);

			if (specifierId !== 0) {
				specifier = buffer.string(specifierId - 1);
			}
		}

		const extraWords = buffer.listItems(buffer.extraMembers(type));
		const extra: TypeTreeMember[] = [];

		for (let at = 1; at < extraWords.length; at += MEMBER_WORDS) {
			const extraFlags = extraWords[at + TM_FLAGS];
			const keyed = (extraFlags & TMF_INDEX_KEYED) !== 0;

			extra.push({
				name: keyed ? null : buffer.string(extraWords[at + TM_NAME]),
				...(keyed ? { key: extraWords[at + TM_NAME] } : {}),
				type: extraWords[at + TM_TYPE],
				flags: namesOf(extraFlags, MEMBER_FLAG_NAMES),
				node: nodeOf(extraWords[at + TM_NODE]),
			});
		}

		const markers = buffer.listItems(buffer.parameterMarkers(type));
		const call = buffer.callSignature(type);
		const construct = buffer.constructSignature(type);

		typeList.push({
			typeId: type,
			flags: namesOf(flags, FLAG_NAMES),
			shape: namesOf(shape, SHAPE_NAMES),
			name:
				symbol === 0
					? null
					: buffer.string(buffer.symbolField(symbol - 1, SY_NAME)),
			origin,
			specifier,
			related: pooled ? buffer.listItems(data0) : [],
			data: buffer.typeField(type, TY_DATA1),
			members,
			...(call === 0 ? {} : { call }),
			...(construct === 0 ? {} : { construct }),
			...(extraWords.length === 0
				? {}
				: { extra, extraComplete: extraWords[0] === 1 }),
			...(markers.length === 0
				? {}
				: {
						parameters: markers.map(
							marker => PARAMETER_NAMES[marker],
						),
					}),
			node: nodeOf(buffer.typeField(type, TY_NODE)),
			text: queries.typeToStringById(type),
		});
	}

	const symbols: TypeTreeSymbol[] = [];

	for (let symbol = 0; symbol < buffer.scopeSymbolCount; symbol++) {
		const type = buffer.symbolType(symbol);
		const declared = buffer.declaredType(symbol);

		if (type === 0 && declared === 0) {
			continue;
		}

		symbols.push({
			symbol,
			name: scopeReader.string(scopeReader.symbolField(symbol, V_NAME)),
			type,
			declared,
		});
	}

	const nodes: TypeTreeEntry[] = [];

	for (let i = 0; i < buffer.nodeTypeCount; i++) {
		const node = nodeOf(buffer.nodeTypeField(i, NT_NODE));

		if (node !== null) {
			nodes.push({ node, type: buffer.nodeTypeField(i, NT_TYPE) });
		}
	}

	const exported: TypeTreeExport[] = [];

	const modules: { name: string; exports: TypeTreeExport[] }[] = [];

	const globals: TypeTreeExport[] = [];
	let listed = exported;

	for (let i = 0; i < buffer.exportCount + buffer.ambientCount; i++) {
		const flags = buffer.exportField(i, EX_FLAGS);

		if ((flags & EXF_MODULE) !== 0) {
			listed = [];
			modules.push({
				name: buffer.string(buffer.exportField(i, EX_NAME)),
				exports: listed,
			});
			continue;
		}

		if ((flags & EXF_GLOBAL) !== 0) {
			listed = globals;
			continue;
		}

		listed.push({
			name: buffer.string(buffer.exportField(i, EX_NAME)),
			value: buffer.exportField(i, EX_VALUE),
			type: buffer.exportField(i, EX_TYPE),
			parameters: buffer.listItems(buffer.exportField(i, EX_PARAMETERS)),
			deprecated:
				(buffer.exportField(i, EX_FLAGS) & EXF_DEPRECATED) !== 0,
			meaning: namesOf(buffer.exportField(i, EX_FLAGS), [
				[EXF_VALUE, "value"],
				[EXF_TYPE, "type"],
				[EXF_NAMESPACE, "namespace"],
				[EXF_SYMBOL, "symbol"],
				[EXF_TYPE_ONLY, "type-only"],
			]),
			from: exportSource(buffer, i),
		});
	}

	const deprecated: TypeTreeNode[] = [];

	for (let i = 0; i < buffer.deprecatedCount; i++) {
		const node = nodeOf(buffer.deprecatedAt(i));

		if (node !== null) {
			deprecated.push(node);
		}
	}

	const calls: TypeTreeEntry[] = [];

	for (let i = 0; i < buffer.resolvedCallCount; i++) {
		const node = nodeOf(buffer.resolvedCallField(i, RC_NODE));

		if (node !== null) {
			calls.push({
				node,
				type: buffer.resolvedCallField(i, RC_SIGNATURE),
			});
		}
	}

	return {
		types: typeList,
		exports: exported,
		modules,
		globals,
		symbols,
		nodes,
		deprecated,
		calls,
	};
}
