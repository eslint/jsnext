/**
 * @fileoverview Globals: what the walk reads from the type buffer of a
 * script the program can see, when `inferTypes()` is handed one. A script
 * is a file with no `import` and no `export`; every name it declares at
 * its top level is a global of the whole program.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferTypes,
	parse,
	toAST,
	Types,
	TYPES_F_MODULE,
	TYPES_H_FLAGS,
	TypesBufferReader,
	typeExportsOf,
	type InferTypesOptions,
} from "../../src/index.js";

/** A script: every name here is a global. */
const AMBIENT = `interface Shape { area(): number; name: string }
interface Wide extends Shape { extra: boolean }
interface GBox<T> { value: T; get(): T }
declare class Point { x: number; y: number; static origin: Point; dist(other: Point): number }
declare class Late extends Point { late: string }
declare const config: { debug: boolean; level: number };
declare function load(path: string): Promise<string>;
type Id = string | number;
type Many<T> = T[];
declare enum Color { Red, Green }
declare namespace NS { interface Inner { v: string } class Hidden { h: number } const k: number; const made: Hidden }
declare const hid: NS.Hidden;
interface Outer extends NS.Inner { o: 1 }
declare const mine: number;
/** @deprecated */ declare const old: string;`;

/** A program that names them. */
const USING = `declare const shape: Shape; declare const wide: Wide; declare const box: GBox<string>;
declare const id: Id; declare const many: Many<string>; declare const color: Color;
declare const inner: NS.Inner; declare const far: NS.Hidden;
class Mine extends Point { z = 1; }
interface Deep extends Wide { deep: 1 }
declare const deep: Deep;
shape; shape.area(); shape.name; wide.extra; wide.name; box.value; box.get();
id; many; color; Color.Red; inner.v; far.h; NS.k; NS.made.h; hid.h;
config; config.debug; config.level; load("x");
new Point(); new Point().x; Point.origin; Point.origin.dist(new Point());
new Mine().z; new Mine().x; new Late().late; new Late().y; deep.deep; deep.extra; deep.name;
declare const outer: Outer; outer.o; outer.v;
nothing; nothing.x; old;`;

/**
 * Infers the types of one program.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns The type buffer.
 */
function typesOf(code: string, options: InferTypesOptions = {}): ArrayBuffer {
	const parsed = parse(code, { source: true });

	return inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
}

/**
 * The type of every expression statement in a program, in source order.
 * @param code The source text.
 * @param options How the types are inferred.
 * @returns One entry for each statement: its own text, without its
 *      semicolon, then what `typeToString()` answers for the expression.
 */
function statements(code: string, options: InferTypesOptions = {}): string[] {
	const parsed = parse(code, { source: true });
	const types = inferTypes(
		parsed,
		analyze(parsed, { sourceType: "module" }),
		options,
	);
	const queries = new Types(types, parsed);
	const found: string[] = [];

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
			const text = code.slice(node.expression.start, node.expression.end);

			found.push(
				`${text} => ${queries.typeToString(node.expression as never)}`,
			);
		}

		for (const key of Object.keys(node)) {
			visit((node as Record<string, unknown>)[key]);
		}
	})(toAST(parsed));

	return found;
}

describe("a global a script declares, when its buffer is given", () => {
	it("is what the script says of it", () => {
		expect(statements(USING, { globals: [typesOf(AMBIENT)] })).toEqual([
			"shape => Shape",
			"shape.area() => number",
			"shape.name => string",
			"wide.extra => boolean",
			"wide.name => string",
			"box.value => string",
			"box.get() => string",
			"id => string | number",
			"many => Many<string>",
			"color => Color",
			"Color.Red => Color.Red",
			"inner.v => string",
			"far.h => number",
			"NS.k => number",
			"NS.made.h => number",
			"hid.h => number",
			"config => { debug: boolean; level: number }",
			"config.debug => boolean",
			"config.level => number",
			'load("x") => Promise<string>',
			"new Point() => Point",
			"new Point().x => number",
			"Point.origin => Point",
			"Point.origin.dist(new Point()) => number",
			"new Mine().z => number",
			"new Mine().x => number",
			"new Late().late => string",
			"new Late().y => number",
			"deep.deep => 1",
			"deep.extra => boolean",
			"deep.name => string",
			"outer.o => 1",
			"outer.v => string",
			"nothing => unknown",
			"nothing.x => unknown",
			"old => string",
		]);
	});

	it("is not known without the buffer", () => {
		const found = statements(USING);

		expect(found).toContain("shape.name => unknown");
		expect(found).toContain("config => unknown");
		expect(found).toContain("new Point().x => unknown");
		expect(found).toContain("id => Id");
		expect(found).toContain("new Mine().z => number");
	});

	it("is read by a script and by a module alike", () => {
		const globals = [typesOf(AMBIENT)];

		expect(
			statements(`export {}; config.level; new Point().y;`, { globals }),
		).toEqual(["config.level => number", "new Point().y => number"]);
		expect(statements(`config.level;`, { globals })).toEqual([
			"config.level => number",
		]);
	});

	it("is followed by a reader that is not given the script", () => {
		const code = `declare const wide: Wide; declare const box: GBox<string>; declare const far: NS.Hidden;
class Mine extends Point { z = 1; }
wide; box; far; new Mine(); nothing;`;
		const parsed = parse(code, { source: true });
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ globals: [typesOf(AMBIENT)] },
		);
		const queries = new Types(types, parsed);
		const [wide, box, far, mine, nothing] = toAST(parsed)
			.body.filter(statement => statement.type === "ExpressionStatement")
			.map(statement => statement.expression as never);

		/*
		 * The walk copied what the name declares into the file's own
		 * buffer, and the queries follow the name to the copy.
		 */
		expect(queries.typeToString(wide)).toBe("Wide");
		expect(queries.getPropertyNames(wide)).toEqual([
			"extra",
			"area",
			"name",
		]);
		expect(queries.isTypeOf(wide, "object")).toBe(true);
		expect(
			queries
				.getBaseTypeIds(wide)
				?.map(base => queries.typeToStringById(base)),
		).toEqual(["Shape"]);

		// With the type arguments the name is written with.
		expect(queries.getPropertyNames(box)).toEqual(["value", "get"]);
		expect(
			queries
				.getTypeArgumentIds(box)
				?.map(argument => queries.typeToStringById(argument)),
		).toEqual(["string"]);
		expect(
			queries.typeToStringById(queries.getPropertyTypeId(box, "value")),
		).toBe("string");

		// A class the script declares inside a namespace, and a base.
		expect(queries.getPropertyNames(far)).toEqual(["h"]);
		expect(queries.getPropertyNames(mine)).toEqual(["z", "x", "y", "dist"]);

		// A name no script declares still leads nowhere.
		expect(queries.getPropertyNames(nothing)).toBeNull();
	});
});

describe("which name a global is read for", () => {
	const globals = [typesOf(AMBIENT)];

	it("is never one the file declares itself", () => {
		expect(
			statements(
				`const config = "local"; interface Shape { own: 1 } declare const shape: Shape; config; shape.own; shape.name;`,
				{ globals },
			),
		).toEqual([
			'config => "local"',
			"shape.own => 1",
			"shape.name => unknown",
		]);
	});

	it("is never one the standard library declares", () => {
		const shadowing = typesOf(
			`declare const Math: { mine: string }; interface Map<K, V> { mine: K } declare const fresh: 1;`,
			{ lib: false },
		);

		expect(
			statements(
				`declare const map: Map<string, number>; Math.PI; map.size; fresh;`,
				{ globals: [shadowing] },
			),
		).toEqual(["Math.PI => number", "map.size => number", "fresh => 1"]);
	});

	it("is read where the standard library is not", () => {
		expect(
			statements(`config.debug; new Point().x; Math;`, {
				globals,
				lib: false,
			}),
		).toEqual([
			"config.debug => boolean",
			"new Point().x => number",
			"Math => unknown",
		]);
	});

	it("is not one two scripts declare, whose declarations merge", () => {
		const second = typesOf(
			`interface Shape { more: 1 } declare const only: 2;`,
		);

		expect(
			statements(
				`declare const shape: Shape; shape.name; shape.more; only; config.debug;`,
				{ globals: [globals[0], second] },
			),
		).toEqual([
			"shape.name => unknown",
			"shape.more => unknown",
			"only => 2",
			"config.debug => boolean",
		]);
	});

	it("is not one a module exports", () => {
		const module = typesOf(
			`export interface Shape { nope: 1 } export const config = 1; export class Point { p = 1; }`,
		);

		expect(
			statements(
				`declare const shape: Shape; shape.nope; config; new Point().p;`,
				{ globals: [module] },
			),
		).toEqual([
			"shape.nope => unknown",
			"config => unknown",
			"new Point().p => unknown",
		]);
	});

	it("is not an alias that takes type arguments", () => {
		expect(
			statements(
				`declare const many: Many<string>; declare const bare: Many; many; bare;`,
				{ globals },
			),
		).toEqual(["many => Many<string>", "bare => Many"]);
	});
});

describe("what a file that uses globals exports", () => {
	const globals = [typesOf(AMBIENT)];

	/**
	 * What a program's default export means.
	 * @param code The source text.
	 * @returns The `EXF_*` bits of the export.
	 */
	function defaultMeaning(code: string): { value: boolean; type: boolean } {
		const parsed = parse(code, { source: true });
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
			{ globals },
		);
		const found = typeExportsOf(types).find(
			entry => entry.name === "default",
		)!;

		return { value: found.isValue, type: found.isType };
	}

	it("says what a global it exports by default is", () => {
		expect(defaultMeaning(`export default config;`)).toEqual({
			value: true,
			type: false,
		});
		expect(defaultMeaning(`export default Point;`)).toEqual({
			value: true,
			type: true,
		});
		expect(defaultMeaning(`export default Shape;`)).toEqual({
			value: false,
			type: true,
		});
		expect(defaultMeaning(`export default nothing;`)).toEqual({
			value: false,
			type: false,
		});
	});

	it("is read by the file that imports it", () => {
		const exporting = typesOf(
			`export function make(): Wide { return null!; } export const origin = Point.origin; export class Mine extends Point { z = 1; }`,
			{ globals },
		);

		const importing = `import { make, origin, Mine } from "./a"; make(); make().extra; make().name; origin.x; new Mine().z; new Mine().y;`;

		expect(
			statements(importing, { imports: { "./a": exporting }, globals }),
		).toEqual([
			"make() => Wide",
			"make().extra => boolean",
			"make().name => string",
			"origin.x => number",
			"new Mine().z => number",
			"new Mine().y => number",
		]);

		/*
		 * A global is the same name in every file, so a file given no
		 * globals reads it as the name it is. What a class inherits from
		 * one is another matter: the exporting file's buffer holds it.
		 */
		expect(
			statements(importing, { imports: { "./a": exporting } }),
		).toEqual([
			"make() => Wide",
			"make().extra => unknown",
			"make().name => unknown",
			"origin.x => unknown",
			"new Mine().z => number",
			"new Mine().y => number",
		]);
	});
});

describe("how a buffer says which kind of file it is", () => {
	/**
	 * The header's flags word.
	 * @param code The source text.
	 * @returns The word.
	 */
	function flagsOf(code: string): number {
		return new TypesBufferReader(typesOf(code)).words[TYPES_H_FLAGS];
	}

	it("marks a module and leaves a script unmarked", () => {
		expect(flagsOf(`const a = 1;`) & TYPES_F_MODULE).toBe(0);
		expect(flagsOf(`declare const a: 1;`) & TYPES_F_MODULE).toBe(0);
		expect(flagsOf(`export const a = 1;`) & TYPES_F_MODULE).toBe(
			TYPES_F_MODULE,
		);
		expect(flagsOf(`import "./a";`) & TYPES_F_MODULE).toBe(TYPES_F_MODULE);
		expect(flagsOf(`export {};`) & TYPES_F_MODULE).toBe(TYPES_F_MODULE);
	});

	it("refuses a globals buffer that is no type buffer", () => {
		expect(() => typesOf(`a;`, { globals: [new ArrayBuffer(8)] })).toThrow(
			TypeError,
		);
	});
});
