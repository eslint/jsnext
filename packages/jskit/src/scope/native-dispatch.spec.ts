/**
 * @fileoverview Unit tests for how `analyze()` calls a registered native
 * binding: which options cross, and in what form.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "../parse/index.js";
import { setNative, type NativeBinding } from "../parse/native.js";
import { analyze } from "./index.js";

afterEach(() => setNative(null));

describe("analyze() with a native binding", () => {
	it("resolves the defaults before they cross", () => {
		const parsed = parse("a;");
		const buffer = new ArrayBuffer(0);
		const native = vi.fn<NativeBinding["analyze"]>(() => buffer);

		setNative({ analyze: native } as unknown as NativeBinding);

		expect(analyze(parsed)).toBe(buffer);
		expect(native.mock.calls[0].slice(0, 2)).toEqual([parsed, "a;"]);
		expect(native.mock.calls[0][2]).toMatchObject({
			globals: undefined,
			lib: ["esnext"],
			jsxPragma: undefined,
			jsxFragmentName: undefined,
		});
	});

	it("passes the options a caller names", () => {
		const native = vi.fn<NativeBinding["analyze"]>(
			() => new ArrayBuffer(0),
		);

		const parsed = parse("a;");

		setNative({ analyze: native } as unknown as NativeBinding);
		analyze(parsed, {
			sourceType: "module",
			globals: ["window"],
			lib: [],
			jsxPragma: "h",
			jsxFragmentName: "Fragment",
		});

		expect(native.mock.calls[0][2]).toMatchObject({
			sourceType: "module",
			globals: ["window"],
			lib: [],
			jsxPragma: "h",
			jsxFragmentName: "Fragment",
		});
	});

	it("refuses an unknown library before calling it", () => {
		const parsed = parse("a;");
		const native = vi.fn();

		setNative({ analyze: native } as unknown as NativeBinding);

		expect(() => analyze(parsed, { lib: ["nope" as never] })).toThrow();
		expect(native).not.toHaveBeenCalled();
	});
});
