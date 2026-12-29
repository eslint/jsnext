/**
 * @fileoverview Unit tests for how `createGraph()` calls a registered native
 * binding, and for when it does not.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { parse } from "../parse/index.js";
import { setNative, type NativeBinding } from "../parse/native.js";
import { analyze } from "../scope/index.js";
import { createGraph } from "./index.js";

afterEach(() => setNative(null));

describe("createGraph() with a native binding", () => {
	it("hands over both buffers and the text", () => {
		const parsed = parse("a;");
		const scope = analyze(parsed);
		const buffer = new ArrayBuffer(0);
		const native = vi.fn(() => buffer);

		setNative({ createGraph: native } as unknown as NativeBinding);

		expect(createGraph(parsed, scope)).toBe(buffer);
		expect(native).toHaveBeenCalledWith(parsed, scope, "a;");
	});

	it("runs the TypeScript walk when the text is out of reach", () => {
		const parsed = parse("a;") as ArrayBuffer;
		const scope = analyze(parsed);
		const expected = createGraph(parsed, scope);
		const native = vi.fn();

		setNative({ createGraph: native } as unknown as NativeBinding);

		// A copy is a buffer the source cache has never seen.
		expect(createGraph(parsed.slice(0), scope)).toEqual(expected);
		expect(native).not.toHaveBeenCalled();
	});
});
