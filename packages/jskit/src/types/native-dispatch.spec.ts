/**
 * @fileoverview Unit tests for how `inferTypes()` calls a registered native
 * binding, and for the binding that predates it.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "../parse/index.js";
import { setNative, type NativeBinding } from "../parse/native.js";
import { analyze } from "../scope/index.js";
import { inferTypes } from "./index.js";

afterEach(() => setNative(null));

describe("inferTypes() with a native binding", () => {
	const parsed = parse("a;");
	const scope = analyze(parsed);

	it("hands over the buffers, the text, and the defaults", () => {
		const buffer = new ArrayBuffer(0);
		const native = vi.fn(() => buffer);

		setNative({ inferTypes: native } as unknown as NativeBinding);

		expect(inferTypes(parsed, scope)).toBe(buffer);
		expect(native).toHaveBeenCalledWith(parsed, scope, "a;", true, [], []);
	});

	it("splits the imports into specifiers and buffers", () => {
		const imported = inferTypes(parsed, scope);
		const native = vi.fn(() => new ArrayBuffer(0));

		setNative({ inferTypes: native } as unknown as NativeBinding);
		inferTypes(parsed, scope, { lib: false, imports: { "./b": imported } });

		expect(native).toHaveBeenCalledWith(
			parsed,
			scope,
			"a;",
			false,
			["./b"],
			[imported],
		);
	});

	it("runs the TypeScript walk for a binding without inferTypes()", () => {
		const expected = inferTypes(parsed, scope);

		setNative({} as NativeBinding);

		expect(inferTypes(parsed, scope)).toEqual(expected);
	});
});
