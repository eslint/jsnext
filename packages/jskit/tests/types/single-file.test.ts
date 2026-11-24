/**
 * @fileoverview What one file settles without a checker: the types a
 * program states somewhere other than at the expression that reads them —
 * on the class around a `this`, on the source of a destructuring, on the
 * constituents of a union. Each program here is also graded against
 * `ts.TypeChecker` through `fixtures/conformance.json`.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferTypes, parse, toAST, Types } from "../../src/index.js";

/**
 * The type of every expression statement in a program, as text.
 * @param code The source text.
 * @returns Each statement's own text, without its semicolon, mapped to what
 *      `typeToString()` answers for the expression.
 */
function statementTypes(code: string): Record<string, string> {
	const parsed = parse(code, { source: true });
	const types = inferTypes(parsed, analyze(parsed, { sourceType: "module" }));
	const queries = new Types(types, parsed);
	const found: Record<string, string> = {};

	(function visit(value: unknown): void {
		if (value === null || typeof value !== "object") {
			return;
		}

		if (Array.isArray(value)) {
			value.forEach(visit);
			return;
		}

		const node = value as {
			type?: string;
			expression?: { start: number; end: number };
		};

		if (node.type === "ExpressionStatement" && node.expression) {
			found[code.slice(node.expression.start, node.expression.end)] =
				queries.typeToString(node.expression as never);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

describe("this inside a class", () => {
	it("is the instance in a method, an accessor, and a constructor", () => {
		const types = statementTypes(`class C {
	x: string = "";
	o?: number;
	m(): number { this; this.x; this.m(); this.o; return 1; }
	get g(): string { this.g; return ""; }
	constructor() { this.m; }
}`);

		expect(types).toEqual({
			this: "C",
			"this.x": "string",
			"this.m()": "number",
			"this.o": "number | undefined",
			"this.g": "string",
			"this.m": "() => number",
		});
	});

	it("is the instance in a field initializer and in an arrow function", () => {
		const types = statementTypes(`class C {
	x: string = "";
	y = () => { this.x; };
	m() { const f = () => { this.m; }; }
}`);

		expect(types).toEqual({ "this.x": "string", "this.m": "() => ?" });
	});

	it("reads a private member apart from a public one of its name", () => {
		const types = statementTypes(`class C {
	#p: number = 1;
	p: string = "";
	m() { this.#p; this.p; }
}`);

		expect(types).toEqual({ "this.#p": "number", "this.p": "string" });
	});

	it("reaches an inherited member and an abstract one", () => {
		const types =
			statementTypes(`abstract class A { abstract k: number; f(): string { return ""; } }
class B extends A { k: number = 1; m() { this.k; this.f(); } }`);

		expect(types).toEqual({ "this.k": "number", "this.f()": "string" });
	});

	it("is the innermost class's", () => {
		const types = statementTypes(`class C {
	x: string = "";
	m() { class D { q: number = 1; n() { this.q; this.x; } } }
}`);

		expect(types).toEqual({ "this.q": "number", "this.x": "unknown" });
	});

	it("is nothing where a function of its own rebinds it", () => {
		const types = statementTypes(`class C {
	x: string = "";
	w = function () { this.x; };
	m() { function g() { this; } const o = { k() { this.m; } }; }
}`);

		expect(types).toEqual({
			"this.x": "unknown",
			this: "unknown",
			"this.m": "unknown",
		});
	});

	it("is nothing outside a class, in a computed key, and in a namespace", () => {
		const types = statementTypes(`this;
class C { x: string = ""; [(this, "k")]() {} m() { namespace N { this.x; } } }`);

		expect(types).toEqual({ this: "unknown", "this.x": "unknown" });
	});
});

describe("a class's name inside its own body", () => {
	it("is the class, as a value and as a type", () => {
		const types = statementTypes(`class A {
	x: string = "";
	m() { new A(); new A().x; let a!: A; a.x; }
}`);

		expect(types).toEqual({
			"new A()": "A",
			"new A().x": "string",
			"a.x": "string",
		});
	});

	it("is the same type inside and outside", () => {
		const types = statementTypes(`class A {
	m(inner: A) { [inner, outer]; }
}
declare const outer: A;`);

		expect(types).toEqual({ "[inner, outer]": "A[]" });
	});
});
