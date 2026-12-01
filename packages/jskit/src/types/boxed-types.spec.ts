/**
 * @fileoverview The buffer of the primitives' members: that it decodes, that
 * it holds only what the overlay copies, and that the committed copy is the
 * one the current walk writes.
 */

import { describe, expect, it } from "vitest";
import * as api from "../index.js";
import {
	BOXES,
	boxedTypes as build,
} from "../../scripts/types/boxed-source.mjs";
import { BOXED_TYPES } from "./boxed-buffer.js";
import { boxedTypes } from "./boxed-types.js";
import { libTypes } from "./lib-types.js";
import {
	EX_NAME,
	EX_VALUE,
	TYF_OBJECT,
	TYF_STRING_LITERAL,
	TYF_UNION,
	TYPE_INTRINSIC_COUNT,
	TYS_PREDICATE,
	TYS_TUPLE,
	TY_FLAGS,
	TY_MEMBER_COUNT,
	TY_SHAPE,
} from "./types-buffer.js";

describe("boxedTypes()", () => {
	it("decodes the buffer once", () => {
		expect(boxedTypes()).toBe(boxedTypes());
	});

	it("exports an object for each primitive, in the order Types reads them", () => {
		const reader = boxedTypes();

		expect(reader.exportCount).toBe(BOXES.length);

		for (let i = 0; i < BOXES.length; i++) {
			const value = reader.exportField(i, EX_VALUE);

			expect(reader.string(reader.exportField(i, EX_NAME))).toBe(
				BOXES[i][0],
			);
			expect(reader.typeField(value, TY_FLAGS)).toBe(TYF_OBJECT);
			expect(reader.typeField(value, TY_MEMBER_COUNT)).toBeGreaterThan(0);
		}
	});

	it("holds only the kinds of type the overlay copies", () => {
		const reader = boxedTypes();

		/*
		 * `TypesOverlay.mount()` reads a record as a string literal or as
		 * a list of types and a type, and copies no type parameters and no
		 * call signature of an object. A member typed any other way needs
		 * `mount()` taught to copy it.
		 */
		for (let type = TYPE_INTRINSIC_COUNT; type < reader.typeCount; type++) {
			const flags = reader.typeField(type, TY_FLAGS);

			expect(
				flags === TYF_STRING_LITERAL ||
					flags === TYF_OBJECT ||
					(flags & TYF_UNION) !== 0,
			).toBe(true);
			expect(
				reader.typeField(type, TY_SHAPE) & (TYS_TUPLE | TYS_PREDICATE),
			).toBe(0);
			expect(reader.typeParameters(type)).toBe(0);
			expect(reader.callSignature(type)).toBe(0);
			expect(reader.constructSignature(type)).toBe(0);
		}
	});
});

describe("the committed buffer of the primitives' members", () => {
	it("is what the walk writes for them today", () => {
		/*
		 * A mismatch means the walk changed what it writes for a member
		 * read from the library, or the library's buffer moved:
		 * `npm run build:lib-types` regenerates both.
		 */
		expect(
			Buffer.from(build(api, libTypes().reader)).toString("base64") ===
				BOXED_TYPES,
		).toBe(true);
	});

	it("holds no node-type index", () => {
		expect(boxedTypes().nodeTypeCount).toBe(0);
	});
});
