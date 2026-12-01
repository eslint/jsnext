/**
 * @fileoverview The members of the primitives, as a type buffer: what
 * `toUpperCase` is on a `string`, and `toFixed` on a `number`.
 *
 * A primitive has the members of the interface the standard library boxes
 * it as — `String`, `Number`, `Boolean`, `BigInt`, `Symbol`. The walk reads
 * one of those out of the library's buffer when a program reads it, and
 * writes the member's type into the file's buffer. A query has no walk to
 * do that for it, so the walk is run here, ahead of time, over a program
 * that reads every such member:
 *
 *     declare const value0: string;
 *     export const string = { toUpperCase: value0.toUpperCase, ... };
 *
 * The buffer it writes holds each member's type exactly as the walk writes
 * it into any file, under an export named for the primitive. `Types` reads
 * a primitive's members from there.
 *
 * `generate-boxed.mjs` writes the buffer to `src/types/boxed-buffer.ts`, and
 * `src/types/boxed-types.spec.ts` builds it again to check that the
 * committed buffer is the one the current walk writes. Both need the same
 * steps, which is why they live here.
 */

import { withoutNodeTypes } from "./lib-source.mjs";

/**
 * Each primitive's keyword, and the interface the library boxes it as.
 * @type {ReadonlyArray<readonly [string, string]>}
 */
export const BOXES = [
	["string", "String"],
	["number", "Number"],
	["boolean", "Boolean"],
	["bigint", "BigInt"],
	["symbol", "Symbol"],
];

/**
 * The program that reads every member of every boxing interface.
 * @param {ReadonlyArray<ReadonlyArray<readonly [string, number]>>} members
 *      For each of `BOXES`, its members' names and flags.
 * @returns {string} The program's text.
 */
function sourceOf(members) {
	let source = "";

	for (let i = 0; i < BOXES.length; i++) {
		source += `declare const value${i}: ${BOXES[i][0]};\nexport const ${BOXES[i][0]} = {\n`;

		for (const [name] of members[i]) {
			source += `\t${name}: value${i}.${name},\n`;
		}

		source += "};\n";
	}

	return source;
}

/**
 * Builds the buffer of the primitives' members.
 *
 * Two things the program above cannot say are written over what the walk
 * wrote. A member of an object literal is a plain property, so each
 * member's flags are replaced by the ones the library declares it with:
 * a method, readonly, deprecated. And the library's record is marked
 * inexact where the interface declares a member under a computed key,
 * `[Symbol.iterator]`, which no buffer lists; the mark is carried over, so
 * that a list of such a primitive's members is not taken for complete.
 * @param {typeof import("../../dist/jskit.js")} api The package, built or
 *      as source.
 * @param {import("../../dist/jskit.js").TypesBufferReader} library The
 *      standard library's type buffer.
 * @returns {ArrayBuffer} The type buffer, without its node-type index.
 * @throws {Error} When the library does not declare one of the interfaces,
 *      or names a member in a way the program cannot read it.
 */
export function boxedTypes(api, library) {
	const index = api.TMF_INDEX_STRING | api.TMF_INDEX_NUMBER;
	const members = [];
	const inexact = [];

	for (const [, name] of BOXES) {
		let declared = api.TYPE_NONE;

		for (let entry = 0; entry < library.exportCount; entry++) {
			if (
				library.string(library.exportField(entry, api.EX_NAME)) === name
			) {
				declared = library.exportField(entry, api.EX_TYPE);
			}
		}

		if (declared === api.TYPE_NONE) {
			throw new Error(`The library declares no ${name}.`);
		}

		const first = library.typeField(declared, api.TY_MEMBER_FIRST);
		const count = library.typeField(declared, api.TY_MEMBER_COUNT);
		const seen = new Map();

		for (let member = first; member < first + count; member++) {
			const flags = library.memberField(member, api.TM_FLAGS);

			if ((flags & index) !== 0) {
				continue;
			}

			const key = library.string(
				library.memberField(member, api.TM_NAME),
			);

			if (!/^[A-Za-z_$][\w$]*$/u.test(key)) {
				throw new Error(`${name} has a member named ${key}.`);
			}

			// The first member of a name is the one a read finds.
			if (!seen.has(key)) {
				seen.set(key, flags);
			}
		}

		members.push([...seen]);
		inexact.push(
			(library.typeField(declared, api.TY_SHAPE) & api.TYS_INEXACT) !== 0,
		);
	}

	const parsed = api.parse(sourceOf(members), {
		dialect: "ts",
		sourceType: "module",
		source: true,
	});
	const types = withoutNodeTypes(
		api.inferTypes(parsed, api.analyze(parsed, { sourceType: "module" })),
	);
	const reader = new api.TypesBufferReader(types);
	const words = new Uint32Array(types);

	for (let i = 0; i < BOXES.length; i++) {
		const value = reader.exportField(i, api.EX_VALUE);
		const first = reader.typeField(value, api.TY_MEMBER_FIRST);

		if (
			reader.string(reader.exportField(i, api.EX_NAME)) !== BOXES[i][0] ||
			reader.typeField(value, api.TY_MEMBER_COUNT) !== members[i].length
		) {
			throw new Error(`The walk did not record ${BOXES[i][0]} whole.`);
		}

		for (let at = 0; at < members[i].length; at++) {
			const record =
				words[api.TYPES_H_MEMBERS_BASE] +
				(first + at) * api.MEMBER_WORDS;

			if (reader.memberField(first + at, api.TM_TYPE) === api.TYPE_NONE) {
				throw new Error(
					`The walk did not type ${BOXES[i][1]}'s ${members[i][at][0]}.`,
				);
			}

			words[record + api.TM_FLAGS] = members[i][at][1];
			words[record + api.TM_NODE] = 0;
		}

		if (inexact[i]) {
			words[
				words[api.TYPES_H_TYPES_BASE] +
					value * api.TYPE_WORDS +
					api.TY_SHAPE
			] |= api.TYS_INEXACT;
		}
	}

	return types;
}
