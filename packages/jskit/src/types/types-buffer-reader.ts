/**
 * @fileoverview Point queries against a type buffer's words.
 *
 * This and `types-builder.ts` are the only two modules that know the layout.
 * Everything here is a one-multiply-one-add typed-array load; the semantic
 * layer — flag tests, reference chasing, `NodeRef` resolution — lives in
 * `Types`, which reads through this class.
 */

import {
	MEMBER_WORDS,
	NODE_TYPE_WORDS,
	RC_NODE,
	RC_SIGNATURE,
	RESOLVED_CALL_WORDS,
	NT_NODE,
	NT_TYPE,
	TYPES_BUFFER_MAGIC,
	TYPES_BUFFER_VERSION,
	TYPES_H_DECLARED_TYPES_BASE,
	TYPES_H_AMBIENT_COUNT,
	TYPES_H_CALLS_BASE,
	TYPES_H_CALL_COUNT,
	TYPES_H_DEPRECATED_BASE,
	TYPES_H_DEPRECATED_COUNT,
	TYPES_H_MAGIC,
	TYPES_H_MEMBERS_BASE,
	EXPORT_WORDS,
	TYPES_H_EXPORTS_BASE,
	TYPES_H_EXPORT_COUNT,
	TP_CALL,
	TP_CONSTRUCT,
	TP_EXTRA,
	TP_MARKERS,
	TP_ORDER,
	TP_PARAMETERS,
	TP_TYPE,
	TYPES_H_PARAMETERS_BASE,
	TYPES_H_PARAMETER_COUNT,
	TYPE_PARAMETERS_WORDS,
	TYPES_H_MEMBER_COUNT,
	TYPES_H_NODE_TYPE_BASE,
	TYPES_H_NODE_TYPE_COUNT,
	TYPES_H_POOL_BASE,
	TYPES_H_STRINGS_BASE,
	TYPES_H_STRING_COUNT,
	TYPES_H_SYMBOLS_BASE,
	TYPES_H_SYMBOL_COUNT,
	TYPES_H_SYMBOL_TYPES_BASE,
	TYPES_H_SYMBOL_TYPES_COUNT,
	TYPES_H_TYPES_BASE,
	TYPES_H_TYPE_COUNT,
	TYPES_H_VERSION,
	TYPE_NONE,
	TYPE_SYMBOL_WORDS,
	TYPE_WORDS,
} from "./types-buffer.js";

/** Decodes the string table lazily. */
const decoder = /* @__PURE__ */ new TextDecoder();

/**
 * Reads a type buffer.
 */
export class TypesBufferReader {
	/** The words of the whole buffer. */
	readonly words: Uint32Array;

	/** How many type records the buffer holds. */
	readonly typeCount: number;

	/** How many member records the buffer holds. */
	readonly memberCount: number;

	/** How many symbol records the buffer holds. */
	readonly symbolCount: number;

	/** How many scope symbols the two dense arrays cover. */
	readonly scopeSymbolCount: number;

	/** How many node-type pairs the index holds. */
	readonly nodeTypeCount: number;

	/** How many names the file exports. */
	readonly exportCount: number;

	/**
	 * How many records follow those: what the file declares for other
	 * modules. They are read by position as the exports are, from
	 * `exportCount` on.
	 */
	readonly ambientCount: number;

	/** Word index of the export records. */
	readonly #exportsBase: number;

	/** How many generic types the type-parameter index names. */
	readonly typeParameterCount: number;

	/** Word index of the type-parameter index. */
	readonly #parametersBase: number;

	/** Word index of the type records. */
	readonly #typesBase: number;

	/** Word index of the member records. */
	readonly #membersBase: number;

	/** Word index of the pool. */
	readonly #poolBase: number;

	/** Word index of the symbol records. */
	readonly #symbolsBase: number;

	/** Word index of the symbol value-type array. */
	readonly #symbolTypesBase: number;

	/** Word index of the symbol declared-type array. */
	readonly #declaredTypesBase: number;

	/** Word index of the node-type pairs. */
	readonly #nodeTypeBase: number;

	/** Word index of the string offset table. */
	readonly #stringsBase: number;

	/** How many identifiers name something deprecated. */
	readonly deprecatedCount: number;

	/** Word index of the deprecated uses. */
	readonly #deprecatedBase: number;

	/** How many calls have a resolved signature. */
	readonly resolvedCallCount: number;

	/** Word index of the resolved calls. */
	readonly #callsBase: number;

	/** The string table's bytes. */
	readonly #stringBytes: Uint8Array;

	/** Strings already decoded, by ID. */
	readonly #strings: (string | undefined)[];

	/**
	 * Creates a reader over one buffer.
	 * @param buffer The type buffer.
	 * @throws {TypeError} When the buffer is not a type buffer this version
	 *      reads.
	 */
	constructor(buffer: ArrayBufferLike) {
		const words = new Uint32Array(buffer);

		if (
			words.length < TYPES_H_TYPE_COUNT ||
			words[TYPES_H_MAGIC] !== TYPES_BUFFER_MAGIC
		) {
			throw new TypeError("The buffer is not a type buffer.");
		}

		if (words[TYPES_H_VERSION] !== TYPES_BUFFER_VERSION) {
			throw new TypeError(
				`The type buffer is version ${words[TYPES_H_VERSION]}; this reader reads version ${TYPES_BUFFER_VERSION}.`,
			);
		}

		this.words = words;
		this.typeCount = words[TYPES_H_TYPE_COUNT];
		this.memberCount = words[TYPES_H_MEMBER_COUNT];
		this.symbolCount = words[TYPES_H_SYMBOL_COUNT];
		this.scopeSymbolCount = words[TYPES_H_SYMBOL_TYPES_COUNT];
		this.nodeTypeCount = words[TYPES_H_NODE_TYPE_COUNT];
		this.exportCount = words[TYPES_H_EXPORT_COUNT];
		this.ambientCount = words[TYPES_H_AMBIENT_COUNT];
		this.deprecatedCount = words[TYPES_H_DEPRECATED_COUNT];
		this.#deprecatedBase = words[TYPES_H_DEPRECATED_BASE];
		this.resolvedCallCount = words[TYPES_H_CALL_COUNT];
		this.#callsBase = words[TYPES_H_CALLS_BASE];
		this.#exportsBase = words[TYPES_H_EXPORTS_BASE];
		this.typeParameterCount = words[TYPES_H_PARAMETER_COUNT];
		this.#parametersBase = words[TYPES_H_PARAMETERS_BASE];
		this.#typesBase = words[TYPES_H_TYPES_BASE];
		this.#membersBase = words[TYPES_H_MEMBERS_BASE];
		this.#poolBase = words[TYPES_H_POOL_BASE];
		this.#symbolsBase = words[TYPES_H_SYMBOLS_BASE];
		this.#symbolTypesBase = words[TYPES_H_SYMBOL_TYPES_BASE];
		this.#declaredTypesBase = words[TYPES_H_DECLARED_TYPES_BASE];
		this.#nodeTypeBase = words[TYPES_H_NODE_TYPE_BASE];
		this.#stringsBase = words[TYPES_H_STRINGS_BASE];

		const stringDataBase =
			this.#stringsBase + words[TYPES_H_STRING_COUNT] + 1;

		this.#stringBytes = new Uint8Array(buffer, stringDataBase * 4);
		this.#strings = new Array<string | undefined>(
			words[TYPES_H_STRING_COUNT],
		);
	}

	//-------------------------------------------------------------------------
	// Records
	//-------------------------------------------------------------------------

	/**
	 * Reads one field of a type record.
	 * @param type The type's ID.
	 * @param field The `TY_*` field index.
	 * @returns The word.
	 */
	typeField(type: number, field: number): number {
		return this.words[this.#typesBase + type * TYPE_WORDS + field];
	}

	/**
	 * Reads one field of a member record.
	 * @param member The member's ID.
	 * @param field The `TM_*` field index.
	 * @returns The word.
	 */
	memberField(member: number, field: number): number {
		return this.words[this.#membersBase + member * MEMBER_WORDS + field];
	}

	/**
	 * Reads one field of a symbol record.
	 * @param symbol The symbol's ID.
	 * @param field The `SY_*` field index.
	 * @returns The word.
	 */
	symbolField(symbol: number, field: number): number {
		return this.words[
			this.#symbolsBase + symbol * TYPE_SYMBOL_WORDS + field
		];
	}

	/**
	 * The value type recorded for a scope symbol.
	 * @param symbol The scope symbol's ID.
	 * @returns The type ID, `TYPE_NONE` when nothing was recorded.
	 */
	symbolType(symbol: number): number {
		return symbol < this.scopeSymbolCount
			? this.words[this.#symbolTypesBase + symbol]
			: TYPE_NONE;
	}

	/**
	 * The declared type recorded for a scope symbol.
	 * @param symbol The scope symbol's ID.
	 * @returns The type ID, `TYPE_NONE` for a symbol that declares none.
	 */
	declaredType(symbol: number): number {
		return symbol < this.scopeSymbolCount
			? this.words[this.#declaredTypesBase + symbol]
			: TYPE_NONE;
	}

	//-------------------------------------------------------------------------
	// Lists
	//-------------------------------------------------------------------------

	/**
	 * How many items a pooled list holds.
	 * @param handle The pool handle.
	 * @returns The item count, `0` for the empty list.
	 */
	listCount(handle: number): number {
		return handle === 0 ? 0 : this.words[this.#poolBase + handle];
	}

	/**
	 * One item of a pooled list.
	 * @param handle The pool handle.
	 * @param index The item's position.
	 * @returns The item.
	 */
	listItem(handle: number, index: number): number {
		return this.words[this.#poolBase + handle + 1 + index];
	}

	/**
	 * A pooled list as an array.
	 * @param handle The pool handle.
	 * @returns The items, empty for handle `0`.
	 */
	listItems(handle: number): number[] {
		const count = this.listCount(handle);
		const items: number[] = [];

		for (let i = 0; i < count; i++) {
			items.push(this.listItem(handle, i));
		}

		return items;
	}

	//-------------------------------------------------------------------------
	// Exports
	//-------------------------------------------------------------------------

	/**
	 * Reads one field of an export record.
	 * @param entry The export's position, in source order: below
	 *      `exportCount` for an export of the file's own, and from there
	 *      on for a record of what it declares for other modules.
	 * @param field One of the `EX_*` fields.
	 * @returns The word.
	 * @throws {RangeError} When the position is out of range.
	 */
	exportField(entry: number, field: number): number {
		if (entry < 0 || entry >= this.exportCount + this.ambientCount) {
			throw new RangeError(`There is no export ${entry}.`);
		}

		return this.words[this.#exportsBase + entry * EXPORT_WORDS + field];
	}

	//-------------------------------------------------------------------------
	// Deprecated uses
	//-------------------------------------------------------------------------

	/**
	 * The handle of one identifier that names something deprecated.
	 * @param index The use's position, in handle order.
	 * @returns The identifier's node handle.
	 * @throws {RangeError} When the position is out of range.
	 */
	deprecatedAt(index: number): number {
		if (index < 0 || index >= this.deprecatedCount) {
			throw new RangeError(`There is no deprecated use ${index}.`);
		}

		return this.words[this.#deprecatedBase + index];
	}

	/**
	 * Whether an identifier names something its declaration marks
	 * `@deprecated`, by binary search over the sorted handles.
	 * @param handle The identifier's node handle.
	 * @returns `true` when the walk recorded it.
	 */
	isDeprecated(handle: number): boolean {
		let low = this.#deprecatedBase;
		let high = low + this.deprecatedCount - 1;

		while (low <= high) {
			const middle = (low + high) >>> 1;
			const found = this.words[middle];

			if (found === handle) {
				return true;
			}

			if (found < handle) {
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}

		return false;
	}

	//-------------------------------------------------------------------------
	// The type index
	//-------------------------------------------------------------------------

	/**
	 * The type parameters of a generic function, class, or interface, by
	 * binary search over the sorted index.
	 * @param type The type's ID.
	 * @returns The pool handle of the run — how many type parameters one
	 *      declaration has, then the parameters, a group for each
	 *      declaration — or `0` for a type with none.
	 */
	typeParameters(type: number): number {
		return this.#indexed(type, TP_PARAMETERS);
	}

	/**
	 * How a function takes its arguments: one `PARAMETER_*` marker for
	 * each parameter, in the order of the parameter types.
	 * @param type The function's type ID.
	 * @returns The pool handle of the markers, or `0` for a function
	 *      whose every parameter is required.
	 */
	parameterMarkers(type: number): number {
		return this.#indexed(type, TP_MARKERS);
	}

	/**
	 * The order a call tries an overloaded function's signatures in.
	 * @param type The overloaded function's type ID.
	 * @returns The pool handle of the signatures in that order, or `0`
	 *      when it is the order the record lists them in.
	 */
	callOrder(type: number): number {
		return this.#indexed(type, TP_ORDER);
	}

	/**
	 * What an object type is called through: the call signature an
	 * interface or a type literal declares, or the overloaded function
	 * that holds several.
	 * @param type The object type's ID.
	 * @returns The function's type ID, or `0` for a type that declares no
	 *      call signature.
	 */
	callSignature(type: number): number {
		return this.#indexed(type, TP_CALL);
	}

	/**
	 * What `new` of an object type goes through: the construct signature
	 * it declares, as a function whose return type is what `new` makes.
	 * @param type The object type's ID.
	 * @returns The function's type ID, or `0` for a type that declares no
	 *      construct signature.
	 */
	constructSignature(type: number): number {
		return this.#indexed(type, TP_CONSTRUCT);
	}

	/**
	 * What a type's member run leaves out: the members under a
	 * well-known symbol and the index signatures keyed by anything but
	 * `string` or `number`.
	 * @param type The object type's ID.
	 * @returns The pool handle of the list — a word that is `1` where
	 *      the list is all the run leaves out, then groups laid out as
	 *      members are — or `0` for a type with no such list.
	 */
	extraMembers(type: number): number {
		return this.#indexed(type, TP_EXTRA);
	}

	/**
	 * One field of a type's entry in the type index, by binary search over
	 * the sorted entries.
	 * @param type The type's ID.
	 * @param field The `TP_*` field.
	 * @returns The word, `0` for a type with no entry.
	 */
	#indexed(type: number, field: number): number {
		const words = this.words;
		const base = this.#parametersBase;
		let low = 0;
		let high = this.typeParameterCount;

		while (low < high) {
			const mid = (low + high) >>> 1;

			if (words[base + mid * TYPE_PARAMETERS_WORDS + TP_TYPE] < type) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}

		return low < this.typeParameterCount &&
			words[base + low * TYPE_PARAMETERS_WORDS + TP_TYPE] === type
			? words[base + low * TYPE_PARAMETERS_WORDS + field]
			: 0;
	}

	//-------------------------------------------------------------------------
	// Resolved calls
	//-------------------------------------------------------------------------

	/**
	 * Reads one field of a resolved call.
	 * @param entry The entry's position, in handle order.
	 * @param field `RC_NODE` or `RC_SIGNATURE`.
	 * @returns The word.
	 * @throws {RangeError} When the position is out of range.
	 */
	resolvedCallField(entry: number, field: number): number {
		if (entry < 0 || entry >= this.resolvedCallCount) {
			throw new RangeError(`There is no resolved call ${entry}.`);
		}

		return this.words[
			this.#callsBase + entry * RESOLVED_CALL_WORDS + field
		];
	}

	/**
	 * The signature a call goes through, by binary search over the sorted
	 * pairs.
	 * @param handle The call's node handle.
	 * @returns The signature's type ID, `TYPE_NONE` when the walk did not
	 *      settle which signature takes the call.
	 */
	resolvedSignature(handle: number): number {
		const words = this.words;
		const base = this.#callsBase;
		let low = 0;
		let high = this.resolvedCallCount - 1;

		while (low <= high) {
			const middle = (low + high) >>> 1;
			const found = words[base + middle * RESOLVED_CALL_WORDS + RC_NODE];

			if (found === handle) {
				return words[
					base + middle * RESOLVED_CALL_WORDS + RC_SIGNATURE
				];
			}

			if (found < handle) {
				low = middle + 1;
			} else {
				high = middle - 1;
			}
		}

		return TYPE_NONE;
	}

	//-------------------------------------------------------------------------
	// The node-type index
	//-------------------------------------------------------------------------

	/**
	 * Reads one field of a node-type index entry.
	 * @param entry The entry's position.
	 * @param field `NT_NODE` or `NT_TYPE`.
	 * @returns The word.
	 */
	nodeTypeField(entry: number, field: number): number {
		return this.words[this.#nodeTypeBase + entry * NODE_TYPE_WORDS + field];
	}

	/**
	 * The type recorded for a node, by binary search over the sorted pairs.
	 *
	 * When a node was recorded more than once, the entry with the lowest
	 * type ID answers — the total ordering makes the answer independent of
	 * how the sort ran.
	 * @param handle The node's handle.
	 * @returns The type ID, `TYPE_NONE` when the node has no entry.
	 */
	typeOfNode(handle: number): number {
		const words = this.words;
		const base = this.#nodeTypeBase;
		let low = 0;
		let high = this.nodeTypeCount;

		while (low < high) {
			const mid = (low + high) >>> 1;

			if (words[base + mid * NODE_TYPE_WORDS + NT_NODE] < handle) {
				low = mid + 1;
			} else {
				high = mid;
			}
		}

		if (
			low < this.nodeTypeCount &&
			words[base + low * NODE_TYPE_WORDS + NT_NODE] === handle
		) {
			return words[base + low * NODE_TYPE_WORDS + NT_TYPE];
		}

		return TYPE_NONE;
	}

	//-------------------------------------------------------------------------
	// Strings
	//-------------------------------------------------------------------------

	/**
	 * The string with an ID, decoding it the first time it is asked for.
	 * @param id The string ID.
	 * @returns The string.
	 */
	string(id: number): string {
		let value = this.#strings[id];

		if (value === undefined) {
			const start = this.words[this.#stringsBase + id];
			const end = this.words[this.#stringsBase + id + 1];

			value = decoder.decode(this.#stringBytes.subarray(start, end));
			this.#strings[id] = value;
		}

		return value;
	}
}
