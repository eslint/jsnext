/**
 * @fileoverview The standard library's buffer: that it decodes, and that the
 * committed copy is the one the current walk writes.
 */

import { describe, expect, it } from "vitest";
import { analyze } from "../scope/index.js";
import { parse, toAST } from "../parse/index.js";
import {
	libSource,
	libSymbolMembers as symbolMembersOf,
	withoutNodeTypes,
} from "../../scripts/types/lib-source.mjs";
import { inferTypes } from "./index.js";
import { LIB_TYPES } from "./lib-buffer.js";
import { LIB_SYMBOL_MEMBERS } from "./lib-symbols.js";
import { libSymbolMembers, libTypes } from "./lib-types.js";
import { EX_TYPE, EX_VALUE, TYPE_NONE } from "./types-buffer.js";

describe("libTypes()", () => {
	it("decodes the library once and indexes its exports", () => {
		const library = libTypes();

		expect(libTypes()).toBe(library);

		const reader = library.reader;
		const map = library.exportOf("Map");
		const parseInt = library.exportOf("parseInt");

		expect(reader.exportField(map, EX_TYPE)).not.toBe(TYPE_NONE);
		expect(reader.exportField(map, EX_VALUE)).not.toBe(TYPE_NONE);
		expect(reader.exportField(parseInt, EX_TYPE)).toBe(TYPE_NONE);
		expect(library.exportOf("NoSuchGlobal")).toBe(-1);
	});

	it("finds a member by name among a type's own, and no index signature", () => {
		const library = libTypes();
		const array = library.reader.exportField(
			library.exportOf("Array"),
			EX_TYPE,
		);

		expect(library.memberOf(array, "push")).not.toBe(-1);
		expect(library.memberOf(array, "push")).toBe(
			library.memberOf(array, "push"),
		);
		expect(library.memberOf(array, "nothing")).toBe(-1);
		expect(library.memberOf(array, "")).toBe(-1);
	});
});

describe("the committed library buffer", () => {
	it("is what the walk writes for the library today", () => {
		const parsed = parse(libSource(), { source: true });
		const types = withoutNodeTypes(
			inferTypes(
				parsed,
				analyze(parsed, { sourceType: "script", lib: [] }),
				{ lib: false },
			),
		);

		/*
		 * A mismatch means the walk changed what it writes for a
		 * declaration file, or the TypeScript dependency moved:
		 * `npm run build:lib-types` regenerates the buffer.
		 */
		expect(Buffer.from(types).toString("base64") === LIB_TYPES).toBe(true);
	});

	it("is beside the symbol members the library declares today", () => {
		const parsed = parse(libSource(), { source: true });

		expect(JSON.stringify(symbolMembersOf(toAST(parsed)))).toBe(
			LIB_SYMBOL_MEMBERS,
		);
	});

	it("names the members a type declares under a symbol", () => {
		expect(libSymbolMembers("String")).toEqual(["[Symbol.iterator]"]);
		expect(libSymbolMembers("Map")).toEqual([
			"[Symbol.iterator]",
			"[Symbol.toStringTag]",
		]);
		expect(libSymbolMembers("Number")).toBeNull();
	});

	it("holds no node-type index", () => {
		expect(libTypes().reader.nodeTypeCount).toBe(0);
	});
});
