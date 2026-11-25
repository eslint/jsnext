/**
 * @fileoverview The standard library as one program: the text of every
 * `lib.*.d.ts` file the `esnext` library is made of, in the order the files
 * reference one another.
 *
 * `generate-lib.mjs` turns this text into the type buffer the walk reads
 * library types from, and `tests/types/lib.test.ts` builds it again to
 * check that the committed buffer is the one the current walk writes. Both
 * need the same text, which is why it lives here.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

/** The library whose files, and the files they reference, are read. */
const ROOT_LIBRARY = "esnext";

/**
 * Makes a library file that is written as a module read as the script the
 * rest are. `lib.esnext.iterator.d.ts` is the one: it is a module so that
 * it can declare an abstract class out of the global scope, and everything
 * it means to declare globally sits in a `declare global` block. That
 * block's contents are what the file contributes.
 * @param {string} text The file's text.
 * @returns {string} The text of the declarations it makes global.
 */
function globalsOf(text) {
	if (!/^export \{\};$/mu.test(text)) {
		return text;
	}

	const start = text.indexOf("declare global {");

	return start === -1
		? ""
		: text.slice(start + "declare global {".length, text.lastIndexOf("}"));
}

/**
 * Reads the standard library's declaration files as one program.
 * @returns {string} The text, each file after the files it references.
 */
export function libSource() {
	const require = createRequire(import.meta.url);
	const directory = dirname(require.resolve("typescript"));
	const seen = new Set();
	const texts = [];

	/**
	 * Adds a library file after everything it references.
	 * @param {string} name The library's name, as a reference writes it.
	 * @returns {void}
	 */
	function add(name) {
		if (seen.has(name)) {
			return;
		}

		seen.add(name);

		const text = readFileSync(join(directory, `lib.${name}.d.ts`), "utf8");

		for (const match of text.matchAll(
			/\/\/\/\s*<reference\s+lib="([^"]+)"\s*\/>/gu,
		)) {
			add(match[1]);
		}

		texts.push(globalsOf(text));
	}

	add(ROOT_LIBRARY);

	return texts.join("\n");
}

/*
 * The header words of a type buffer this file reads, as `types-buffer.ts`
 * names them. Every word in `BASE_WORDS` holds where a section starts.
 */
const TYPES_H_NODE_TYPE_BASE = 13;
const TYPES_H_NODE_TYPE_COUNT = 14;
const NODE_TYPE_WORDS = 2;
const BASE_WORDS = [6, 7, 8, 9, 10, 12, 13, 15, 18, 20, 22];

/**
 * A type buffer without its node-type index, which says what type each
 * node of the program has. Nothing reads the library's: its types are
 * reached by the names it exports, and its syntax tree is not kept. The
 * index is a quarter of the buffer.
 * @param {ArrayBuffer} types The type buffer `inferTypes()` wrote.
 * @returns {ArrayBuffer} The same buffer with an empty node-type index.
 */
export function withoutNodeTypes(types) {
	const words = new Uint32Array(types);
	const start = words[TYPES_H_NODE_TYPE_BASE];
	const removed = words[TYPES_H_NODE_TYPE_COUNT] * NODE_TYPE_WORDS;
	const out = new Uint32Array(words.length - removed);

	out.set(words.subarray(0, start));
	out.set(words.subarray(start + removed), start);
	out[TYPES_H_NODE_TYPE_COUNT] = 0;

	for (const word of BASE_WORDS) {
		if (words[word] > start) {
			out[word] = words[word] - removed;
		}
	}

	return out.buffer;
}
