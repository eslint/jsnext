/**
 * @fileoverview The types a query makes, read as though the buffer held them.
 *
 * A type buffer is finished when `inferTypes()` returns it, and some answers
 * are types the program never wrote: `string | number` for what is left of
 * `string | number | null` without the `null`. `Types` reads the buffer
 * through this class, which keeps such types beside it. One made here has an
 * ID past the last the buffer holds, and its record and its list of
 * constituents are laid out as the buffer's own are, so every query reads it
 * as it reads any other type.
 *
 * Nothing here writes to the buffer. A made type's ID means something to the
 * one `Types` instance that made it, and to nothing else that reads the
 * buffer.
 */

import { TypesBufferReader } from "./types-buffer-reader.js";
import { TYF_UNION, TYPE_WORDS, TY_DATA0, TY_FLAGS } from "./types-buffer.js";

/**
 * Reads a type buffer and the types made beside it.
 */
export class TypesOverlay extends TypesBufferReader {
	/** The made types' records, `TYPE_WORDS` words each. */
	readonly #records: number[] = [];

	/** The made lists: a count, then the items. */
	readonly #pool: number[] = [];

	/** The made unions by their constituents, so that one list is one type. */
	readonly #unions = new Map<string, number>();

	/**
	 * Reads one field of a type record, the buffer's or a made one.
	 * @param type The type's ID.
	 * @param field The `TY_*` field index.
	 * @returns The word.
	 */
	override typeField(type: number, field: number): number {
		return type < this.typeCount
			? super.typeField(type, field)
			: this.#records[(type - this.typeCount) * TYPE_WORDS + field];
	}

	/**
	 * How many items a pooled list holds, the buffer's or a made one.
	 * @param handle The pool handle.
	 * @returns The item count, `0` for the empty list.
	 */
	override listCount(handle: number): number {
		return handle < this.words.length
			? super.listCount(handle)
			: this.#pool[handle - this.words.length];
	}

	/**
	 * One item of a pooled list, the buffer's or a made one.
	 * @param handle The pool handle.
	 * @param index The item's position.
	 * @returns The item.
	 */
	override listItem(handle: number, index: number): number {
		return handle < this.words.length
			? super.listItem(handle, index)
			: this.#pool[handle - this.words.length + 1 + index];
	}

	/**
	 * The union of some types, made the first time it is asked for.
	 * @param parts The constituents, two or more, already reduced: no
	 *      union among them, and no type twice.
	 * @returns The union's type ID, the same for the same constituents in
	 *      the same order.
	 */
	union(parts: readonly number[]): number {
		const key = parts.join(",");
		const known = this.#unions.get(key);

		if (known !== undefined) {
			return known;
		}

		/*
		 * No handle the buffer gives out reaches the length of the buffer,
		 * so one at or past it is a made list's.
		 */
		const list = this.words.length + this.#pool.length;
		let flags = TYF_UNION;

		this.#pool.push(parts.length);

		for (let i = 0; i < parts.length; i++) {
			flags |= this.typeField(parts[i], TY_FLAGS);
			this.#pool.push(parts[i]);
		}

		const type = this.typeCount + this.#records.length / TYPE_WORDS;

		for (let field = 0; field < TYPE_WORDS; field++) {
			this.#records.push(0);
		}

		this.#records[this.#records.length - TYPE_WORDS + TY_FLAGS] = flags;
		this.#records[this.#records.length - TYPE_WORDS + TY_DATA0] = list;
		this.#unions.set(key, type);

		return type;
	}
}
