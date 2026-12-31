/**
 * @fileoverview Parity tests: the native binding must produce byte-identical
 * buffers to the TypeScript implementation, through the public entry point.
 *
 * When the binding has not been built — no Rust toolchain on this machine —
 * the suite reports itself skipped rather than failing, the same way the
 * build script skips. The differential corpus runs in
 * `tools/diff-parse.mjs`, `tools/diff-analyze.mjs`, and
 * `tools/diff-graph.mjs` are the exhaustive version of what this checks.
 */

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const binding = require("./index.js");

test("the standard library's buffer is one buffer", () => {
	const here = fileURLToPath(new URL(".", import.meta.url));
	const native = readFileSync(
		`${here}crates/jskit-core/src/types/lib_types.b64`,
		"utf8",
	);
	const script = readFileSync(
		`${here}../jskit/src/types/lib-buffer.ts`,
		"utf8",
	);

	// Both walks must read the same bytes to write the same buffers.
	assert.ok(native.length > 0);
	assert.ok(script.includes(`"${native}"`));
});

if (binding === null) {
	test(
		"native binding",
		{ skip: "binding not built on this machine" },
		() => {},
	);
} else {
	const jskit = await import("@eslint/jskit");

	/**
	 * The source files the parity checks run over.
	 * @returns The path and text of each sample.
	 */
	function samples() {
		const here = fileURLToPath(new URL(".", import.meta.url));
		const files = [
			"../jskit/src/parse/parser-expressions.ts",
			"../jskit/src/scope/referencer.ts",
			"../jskit/src/flow/flow-walker.ts",
		];

		return files.map(file => ({
			file,
			text: readFileSync(new URL(file, `file://${here}`), "utf8"),
		}));
	}

	/**
	 * Runs a producer under the native binding and again under the
	 * TypeScript implementation, and asserts the buffers are identical.
	 * @param produce Builds the buffer through the public API.
	 * @returns Nothing.
	 */
	function assertParity(produce) {
		const nativeBuffer = Buffer.from(produce());

		jskit.setNative(null);

		try {
			const tsBuffer = Buffer.from(produce());

			assert.strictEqual(Buffer.compare(nativeBuffer, tsBuffer), 0);
		} finally {
			jskit.setNative(binding);
		}
	}

	/**
	 * Runs `validate()` under the native binding and again under the
	 * TypeScript implementation, and asserts the problem lists are identical.
	 * @param buffer The parse buffer to validate.
	 * @param options The validation options.
	 * @returns Nothing.
	 */
	function assertValidateParity(buffer, options) {
		const nativeProblems = JSON.stringify(jskit.validate(buffer, options));

		jskit.setNative(null);

		try {
			const tsProblems = JSON.stringify(jskit.validate(buffer, options));

			assert.strictEqual(nativeProblems, tsProblems);
		} finally {
			jskit.setNative(binding);
		}
	}

	for (const { file, text } of samples()) {
		test(`parse parity: ${file}`, () => {
			assertParity(() =>
				jskit.parse(text, { tokens: true, parents: true }),
			);
		});

		test(`validate parity: ${file}`, () => {
			const parsed = jskit.parse(text);

			assertValidateParity(parsed, {});
			assertValidateParity(parsed, { dialect: "js" });
		});

		test(`analyze parity: ${file}`, () => {
			const parsed = jskit.parse(text);

			assertParity(() => jskit.analyze(parsed, { globals: ["window"] }));
			assertParity(() => jskit.analyze(parsed, { lib: [] }));
			assertParity(() =>
				jskit.analyze(parsed, { libReferences: "types" }),
			);
			assertParity(() =>
				jskit.analyze(parsed, {
					lib: ["ES5", "dom"],
					globals: ["Promise"],
				}),
			);
		});

		test(`createGraph parity: ${file}`, () => {
			const parsed = jskit.parse(text);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.createGraph(parsed, scope));
		});

		test(`inferTypes parity: ${file}`, () => {
			const parsed = jskit.parse(text);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
		});
	}

	test("analyze parity: the `const` of a const assertion", () => {
		const parsed = jskit.parse(
			"[1] as const; let k: PropertyKey; <const>[2]; k as Missing;",
		);

		assertParity(() => jskit.analyze(parsed));
		assertParity(() => jskit.analyze(parsed, { lib: [] }));
		assertParity(() => jskit.analyze(parsed, { libReferences: "types" }));
		assertParity(() => jskit.analyze(parsed, { globals: ["const"] }));
	});

	test("inferTypes parity: an interface that extends an alias", () => {
		const parsed = jskit.parse(
			[
				"interface Fn { (x: string): void; a: 1 }",
				"type M<T extends { a: 1 }> = T & { b: 1 };",
				"type N<A, R> = { [K in keyof A]: R } & ((x: string) => I<R>);",
				"interface I<R> extends N<{ k: 1 }, R> { b: 1 }",
				"interface J extends M<Fn> {}",
				"declare const i: I<string>, j: J;",
				'if (typeof i === "function") i;',
				'if (typeof j === "object") j;',
			].join("\n"),
		);

		assertParity(() => jskit.inferTypes(parsed, jskit.analyze(parsed)));
	});

	test("inferTypes parity: a name imported from another file", () => {
		const exporting = jskit.parse(
			[
				"export interface Shape { name: string; area(): number; self(): this }",
				"export interface Box<T> { value: T; get(): T }",
				"export type Maybe<T> = T | null;",
				"export class Point { x = 0; norm(): number { return 0; } }",
				"export function parse(text: string): Shape { return null!; }",
				"export const limit = 10, names: string[] = [];",
				'import { Far } from "./c";',
				"interface Hidden { secret: number; next(): Hidden; box: Box<Far> }",
				"export function hidden(): Hidden { return null!; }",
				"export enum Mode { On, Off, Same = On, Sum = On + 1, Long = 'x'.length }",
				"export enum Color { Red = 'r', Green = 'g' }",
				"enum Secret { Yes, No }",
				"export function secret(): Secret { return Secret.Yes; }",
				"export const mode = Mode.On;",
				"export interface WithMode { mode: Mode; pick(c: Color): Mode | Color }",
				"export class Root { static shared = 1; static create(): Root { return new Root(); } }",
				"export class Leaf<T> extends Root { static of<U>(v: U): Leaf<U> { return null!; } static zero = 0; item!: T; }",
				"export const ctor = Leaf; export const make: new () => Root = Root;",
			].join("\n"),
		);
		const exported = jskit.inferTypes(exporting, jskit.analyze(exporting));
		const parsed = jskit.parse(
			[
				'import { Shape, Box, Maybe, Point, parse, limit, names, hidden } from "./b";',
				'import * as ns from "./b";',
				'import { other } from "./c";',
				"declare const maybe: Maybe<Shape>; declare const box: Box<string>;",
				'parse("x").area(); parse("x").self(); new Point().norm(); maybe;',
				"box.get(); limit; names.length; ns.limit; ns.parse; other;",
				"hidden().secret; hidden().next().box.value; hidden().next().next();",
				'import { Mode, Color, secret, mode, WithMode } from "./b";',
				"declare const m: Mode; declare const w: WithMode;",
				"Mode.On; Mode.Same; Mode.Long; Color.Red; m + 1; mode; secret();",
				"w.mode; w.pick(Color.Green); ns.Mode.Sum; enum Local { P = Mode.Off }",
				'import { Root, Leaf, ctor, make } from "./b";',
				"Leaf.zero; Leaf.shared; Leaf.create(); Leaf.of<string>('a').item; Root.nothing;",
				"new ctor(); ctor.zero; new make(); ns.Leaf.zero; new ns.Leaf<number>().item;",
			].join("\n"),
		);
		const scope = jskit.analyze(parsed);

		assertParity(() =>
			jskit.inferTypes(parsed, scope, { imports: { "./b": exported } }),
		);
		assert.throws(
			() =>
				jskit.inferTypes(parsed, scope, {
					imports: { "./b": new ArrayBuffer(8) },
				}),
			/not a type buffer/u,
		);
	});

	test("inferTypes parity: a name exported from another file", () => {
		const first = jskit.parse(
			[
				"export interface Shape { name: string; twin: Shape }",
				"export interface Box<T> { value: T; shape: Shape }",
				"export class Base { id = 1; }",
				"export class Point extends Base { x = 0; }",
				"export class List<T> extends Array<T> { first(): T { return this[0]; } }",
				"export function parse(text: string): Shape { return null!; }",
				"export function boxed(): Box<string> { return null!; }",
				"export type Maybe<T> = T | null;",
				"export const clash = 1;",
				"export default function main(): string { return ''; }",
			].join("\n"),
		);
		const second = jskit.parse("export const clash = 2, only = true;");
		const middle = jskit.parse(
			[
				'import { Shape as Mine, boxed } from "./c";',
				"export { Mine, boxed };",
				'export { parse as read, default as entry } from "./c";',
				'export * from "./c";',
				'export * from "./d";',
				'export * as all from "./d";',
				'export { missing } from "./nowhere";',
			].join("\n"),
		);
		const last = jskit.parse(
			[
				'import { Mine, boxed, read, entry, Point, List, Maybe, all } from "./b";',
				"declare const mine: Mine; declare const maybe: Maybe<Point>;",
				"mine.twin.name; boxed().shape.name; read('x').twin; entry();",
				"new Point().id; new List<string>().first(); maybe; all.only;",
			].join("\n"),
		);
		const c = jskit.inferTypes(first, jskit.analyze(first));
		const d = jskit.inferTypes(second, jskit.analyze(second));
		const scope = jskit.analyze(middle);
		const imports = { "./c": c, "./d": d };

		assertParity(() => jskit.inferTypes(middle, scope, { imports }));

		const b = jskit.inferTypes(middle, scope, { imports });

		assertParity(() =>
			jskit.inferTypes(last, jskit.analyze(last), {
				imports: { "./b": b },
			}),
		);
	});

	for (const code of [
		"enum E { 1 }",
		"enum E { 12, 123, 0x10, 1_000, 1.50, 1e21, 1e-7, .5 }",
		// Rounded once, from every digit, and printed with the even last digit.
		"enum E { 0x200000000000011, 0x20000000000001000000000001, 0b1111, 1000000000000000.25, 5e-324, 9007199254740993 }",
		"enum E { [1], [true], [null], [10n], ['a'], 'b', '\\x63' }",
	]) {
		test(`analyze parity: enum members named by literals: ${code}`, () => {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.analyze(parsed));
			assertParity(() => jskit.inferTypes(parsed, scope));
		});
	}

	test("inferTypes parity: a library type whose first slot is no pool handle", () => {
		// Reduced from lodash-es/_getTag.js.
		for (const code of [
			"new DataView(new ArrayBuffer(1));",
			"new Set(new ArrayBuffer(1)); new Map(new Date());",
			"import DataView from './_DataView.js'; new DataView(new ArrayBuffer(1));",
		]) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
		}
	});

	test("inferTypes parity: accessors around an object spread", () => {
		const get = "get a(): number { return 1; }";
		const set = "set a(v: string | number) {}";

		for (const code of [
			`({ ${get}, ...{}, ${set} }).a;`,
			`({ ${set}, ...{}, ${get} }).a;`,
			`({ a: "x", ${set}, ...{}, ${get}, ...{}, a: 1 }).a;`,
			`({ ${get}, ...{ a: true }, ${set} }).a;`,
			`const o = { get a() { return this.b; }, b: "x", ...{ b: 1 }, get a() { return "z"; } }; o.a;`,
			`const o = { get a() { return 1; }, ...{}, set a(v) {}, ...{}, get a() { return "z"; } }; o.a;`,
			"class C { accessor a = 1; } ({ a: 'x', ...new C() }).a;",
			"class C { accessor a = 1; } class D extends C {} ({ a: 'x', ...new D() }).a;",
		]) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
		}
	});

	test("inferTypes parity: line endings beside escapes in a template", () => {
		for (const code of [
			"const a = `x\r\ny\rz`;",
			"const a = `\\\\x\r\ny\rz`;",
			"const a = `\\\r\nx\r\n`;",
			"type A = `\\n\r\n${string}\r`;",
			"enum E { A = `\\t\r\n` }",
		]) {
			const parsed = jskit.parse(code);
			const scope = jskit.analyze(parsed);

			assertParity(() => jskit.inferTypes(parsed, scope));
		}
	});

	test("inferTypes parity: malformed escapes in a template", () => {
		for (const escape of [
			"\\u{110000}",
			"\\u{FFFFFFFF}",
			"\\u{r}",
			"\\u{",
			"\\u12",
			"\\xg",
			"\\01",
		]) {
			for (const code of [
				`const a = \`${escape}\`;`,
				`tag\`${escape}\`;`,
				`type A = \`${escape}\`;`,
				`enum E { A = \`${escape}\` }`,
			]) {
				const parsed = jskit.parse(code);
				const scope = jskit.analyze(parsed);

				assertParity(() => jskit.inferTypes(parsed, scope));
			}
		}
	});

	test("parse errors carry ParseError fields", () => {
		assert.throws(
			() => jskit.parse("const ="),
			error =>
				error.name === "ParseError" &&
				error.index === 6 &&
				error.lineNumber === 1 &&
				error.column === 7,
		);
	});

	test("parse error parity: JSX without the jsx option", () => {
		for (const code of [
			"const a = <div />;",
			"const f = (p: P): JSX.Element => <div>{p.x}</div>;",
			"const a = <any>;",
			"const a = <div />;\nconst b = ;",
		]) {
			const describe = () => {
				try {
					jskit.parse(code);
				} catch (error) {
					return [error.message, error.index, error.lineNumber];
				}

				return null;
			};
			const native = describe();

			jskit.setNative(null);

			try {
				assert.deepStrictEqual(native, describe(), code);
				assert.notStrictEqual(native, null, code);
			} finally {
				jskit.setNative(binding);
			}
		}
	});
}
