/**
 * @fileoverview The members of the primitives, as a type buffer built ahead
 * of time.
 *
 * A primitive has the members of the interface the standard library boxes
 * it as: `toUpperCase` on a `string` is `String`'s. The walk brings one into
 * a file's buffer when the program reads it, and a query asked about one
 * the program never read has no walk to do the same. `boxed-buffer.ts`
 * holds what the walk writes for a program that reads them all, generated
 * by `scripts/types/generate-boxed.mjs` and committed: under an export
 * named for each primitive — `string`, `number`, `boolean`, `bigint`,
 * `symbol` — an object type whose members are the interface's, each typed
 * as the walk types it in any file. It is decoded on first use and kept.
 */

import { BOXED_TYPES } from "./boxed-buffer.js";
import { TypesBufferReader } from "./types-buffer-reader.js";

/** The decoded buffer, `undefined` until it is asked for. */
let boxed: TypesBufferReader | undefined;

/**
 * The primitives' members.
 * @returns A reader over the buffer that holds them.
 * @throws {TypeError} When the committed buffer is not one this version
 *      reads, which means it was not regenerated after the format changed.
 */
export function boxedTypes(): TypesBufferReader {
	if (boxed === undefined) {
		const text = atob(BOXED_TYPES);
		const bytes = new Uint8Array(text.length);

		for (let i = 0; i < text.length; i++) {
			bytes[i] = text.charCodeAt(i);
		}

		boxed = new TypesBufferReader(bytes.buffer);
	}

	return boxed;
}
