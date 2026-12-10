/**
 * @fileoverview A program of several files: `inferProgramTypes()` infers
 * each file after the files it imports, asking a host which file a
 * specifier means and what a file's buffers are.
 */

import { describe, expect, it } from "vitest";
import {
	analyze,
	inferProgramTypes,
	inferTypes,
	moduleSpecifiersOf,
	neededModuleSpecifiersOf,
	parse,
	resolveTypeExport,
	toAST,
	Types,
	type ProgramFile,
	type ProgramHost,
} from "../../src/index.js";

/**
 * A host over files held in memory, which notes what it is asked.
 * @param sources Each file's text, by path. A specifier `./x` means the
 *      file `/x.ts`.
 * @param more What else the host says.
 * @returns The host, and the paths it was asked to read, in order.
 */
function hostOf(
	sources: Record<string, string>,
	more: Partial<ProgramHost<string>> = {},
): { host: ProgramHost<string>; read: string[] } {
	const read: string[] = [];

	return {
		read,
		host: {
			resolve(specifier) {
				return specifier.startsWith("./")
					? `/${specifier.slice(2)}.ts`
					: null;
			},
			read(id) {
				read.push(id);

				if (!(id in sources)) {
					return null;
				}

				const parsed = parse(sources[id], { source: true });

				return {
					parsed,
					scope: analyze(parsed, { sourceType: "module" }),
				};
			},
			...more,
		},
	};
}

/**
 * The type of every expression statement in a file, in source order.
 * @param file The file, inferred.
 * @returns One entry for each statement: its own text, without its
 *      semicolon, then what `typeToString()` answers for the expression.
 */
function statements(file: ProgramFile<string>): string[] {
	const queries = new Types(file.types, file.parsed);
	const found: string[] = [];

	for (const statement of toAST(file.parsed).body) {
		if (statement.type === "ExpressionStatement") {
			found.push(queries.typeToString(statement.expression as never));
		}
	}

	return found;
}

describe("the modules a file reads names from", () => {
	it("are those of its imports and of its exports from", () => {
		const parsed = parse(
			`import a from "./a"; import type { B } from './b'; import "./side";
export { c } from "./c"; export * from "./d"; export * as e from "./e";
import again from "./a"; export const own = 1; export { own as other };
import escaped from "./with\\u0041";
const lazy = import("./lazy"); import old = require("./old");`,
			{ source: true },
		);

		expect(moduleSpecifiersOf(parsed)).toEqual([
			"./a",
			"./b",
			"./side",
			"./c",
			"./d",
			"./e",
			"./withA",
			"./old",
		]);
	});

	it("are those of the modules it declares, too", () => {
		const parsed = parse(
			`declare module "a" { import { x } from "inner"; export * from "star"; import y = require("assigned"); import z = Local.Name; }
declare module "b";
namespace Local { declare module "nested" { import w from "deeper"; } }
import top from "./top";`,
			{ source: true },
		);

		expect(moduleSpecifiersOf(parsed)).toEqual([
			"inner",
			"star",
			"assigned",
			"./top",
		]);
		expect(
			neededModuleSpecifiersOf(
				parsed,
				analyze(parsed, { sourceType: "module" }),
			),
		).toEqual(["star"]);
	});

	it("are none for a script", () => {
		expect(
			moduleSpecifiersOf(parse(`const a = 1;`, { source: true })),
		).toEqual([]);
	});

	it("are read with the text a buffer does not carry", () => {
		const code = `import a from "./a";`;

		expect(moduleSpecifiersOf(parse(code), code)).toEqual(["./a"]);
	});
});

describe("the modules a file needs the buffers of", () => {
	/**
	 * The specifiers the loop would follow for a program.
	 * @param code The source text.
	 * @returns What `neededModuleSpecifiersOf()` lists.
	 */
	function needed(code: string): string[] {
		const parsed = parse(code, { source: true });

		return neededModuleSpecifiersOf(
			parsed,
			analyze(parsed, { sourceType: "module" }),
		);
	}

	it("are those a name is used from, and every export from", () => {
		expect(
			needed(`import used from "./used"; import { unused } from "./unused";
import "./side"; import * as ns from "./ns"; import * as idle from "./idle";
import type { T } from "./type"; import { a, b as c } from "./some";
import { again } from "./used"; import {} from "./empty";
import { out } from "./out"; import d, { e } from "./mixed";
export { x } from "./from"; export * from "./star"; export * as all from "./all";
used; ns.member; let t: T; c; e; export { out };`),
		).toEqual([
			"./used",
			"./ns",
			"./type",
			"./some",
			"./out",
			"./mixed",
			"./from",
			"./star",
			"./all",
		]);
	});

	it("are those an `import x = require()` binds a used name from", () => {
		expect(
			needed(
				`import used = require("./used"); import unused = require("./unused"); used;`,
			),
		).toEqual(["./used"]);
	});

	it("are none where nothing is used", () => {
		expect(needed(`import a from "./a"; import "./b";`)).toEqual([]);
		expect(needed(`const a = 1;`)).toEqual([]);
	});

	it("are read with the text a buffer does not carry", () => {
		const code = `import a from "./a"; a;`;
		const parsed = parse(code);

		expect(
			neededModuleSpecifiersOf(
				parsed,
				analyze(parsed, { sourceType: "module" }),
				code,
			),
		).toEqual(["./a"]);
	});
});

describe("the modules a program's scripts declare", () => {
	it("are given the files their own imports name", () => {
		const { host } = hostOf(
			{
				"/main.ts": `import { made } from "pkg"; made.deep;`,
				"/shims.d.ts": `declare module "pkg" { import { Deep } from "./deep"; export const made: Deep; }`,
				"/deep.ts": `export interface Deep { deep: 1 }`,
			},
			{ globals: ["/shims.d.ts"] },
		);
		const files = inferProgramTypes(["/main.ts"], host);

		expect([...files.keys()]).toEqual([
			"/deep.ts",
			"/shims.d.ts",
			"/main.ts",
		]);
		expect(statements(files.get("/main.ts")!)).toEqual(["1"]);
	});

	it("stand in by pattern for no file the host resolved", () => {
		const sources = {
			"/a.ts": `import { b } from "./b"; import css from "./style.css"; export const a = 1; b; css;`,
			"/b.ts": `import { a } from "./a"; export const b = 2; a;`,
			"/shims.d.ts": `declare module "./a*" { export const a: "pattern"; export const b: "pattern"; }
declare module "*.css" { const classes: "css"; export default classes; }`,
		};
		const { host } = hostOf(sources, {
			globals: ["/shims.d.ts"],
			resolve: specifier =>
				specifier.endsWith(".css") ? null : `/${specifier.slice(2)}.ts`,
		});
		const files = inferProgramTypes(["/a.ts"], host);

		// `./a` is a file still being inferred, and no pattern's.
		expect(statements(files.get("/b.ts")!)).toEqual(["1"]);
		expect(statements(files.get("/a.ts")!)).toEqual(["2", '"css"']);
	});

	it("are where resolveTypeExport() follows a name to", () => {
		const shims = `declare module "pkg" { export { inner as outer } from "other"; export * from "star"; export const own: 1; }
declare module "other" { export const inner: 2; }
declare module "star" { export const starred: 3; }`;
		const parsed = parse(shims, { source: true });
		const types = inferTypes(
			parsed,
			analyze(parsed, { sourceType: "module" }),
		);
		const load = (
			specifier: string,
		): { id: string; types: ArrayBuffer; module: string } => ({
			id: "/shims.d.ts",
			types,
			module: specifier,
		});

		expect(resolveTypeExport(load, "pkg", "own")).toMatchObject({
			id: "/shims.d.ts",
			name: "own",
			export: { isValue: true, source: null },
		});
		expect(resolveTypeExport(load, "pkg", "outer")).toMatchObject({
			name: "inner",
			export: { isValue: true, source: null },
		});
		expect(resolveTypeExport(load, "pkg", "starred")).toMatchObject({
			name: "starred",
			export: { isValue: true, source: null },
		});
		expect(resolveTypeExport(load, "pkg", "absent")).toBeNull();
		expect(resolveTypeExport(load, "undeclared", "own")).toBeNull();
	});
});

describe("a program's files, inferred in the order their imports need", () => {
	it("reads only the files a name is used from", () => {
		const imports = Array.from(
			{ length: 50 },
			(unused, i) => `import { n${i} } from "./f${i}";`,
		).join("\n");
		const all: Record<string, string> = {
			"/main.ts": `${imports}\nimport "./side";\nn7;`,
			"/side.ts": `export {};`,
		};

		for (let i = 0; i < 50; i++) {
			all[`/f${i}.ts`] = `export const n${i} = ${i};`;
		}

		const asked: string[] = [];
		const { host, read } = hostOf(all, {
			resolve(specifier) {
				asked.push(specifier);

				return `/${specifier.slice(2)}.ts`;
			},
		});
		const files = inferProgramTypes(["/main.ts"], host);

		expect(asked).toEqual(["./f7"]);
		expect(read).toEqual(["/main.ts", "/f7.ts"]);
		expect([...files.get("/main.ts")!.imports]).toEqual([
			["./f7", "/f7.ts"],
		]);
		expect(statements(files.get("/main.ts")!)).toEqual(["7"]);
	});

	const sources = {
		"/main.ts": `import { make } from "./far"; import { Root } from "./root"; import { gone } from "./gone"; import fs from "node:fs";
make().own; make().inherited; new Root().inherited; gone; fs;`,
		"/far.ts": `import { Root } from "./root"; export class Far extends Root { own = 1; } export function make(): Far { return new Far(); }`,
		"/root.ts": `export class Root { inherited = "a"; }`,
	};

	it("gives each file the buffers of the files it imports", () => {
		const { host, read } = hostOf(sources);
		const files = inferProgramTypes(["/main.ts"], host);

		expect([...files.keys()]).toEqual(["/root.ts", "/far.ts", "/main.ts"]);
		expect(statements(files.get("/main.ts")!)).toEqual([
			"number",
			"string",
			"string",
			"gone",
			"default",
		]);

		// Each file is read once, however many files import it.
		expect(read).toEqual(["/main.ts", "/far.ts", "/root.ts", "/gone.ts"]);
	});

	it("says which file each specifier was resolved to", () => {
		const { host } = hostOf(sources);
		const files = inferProgramTypes(["/main.ts"], host);
		const main = files.get("/main.ts")!;

		expect([...main.imports]).toEqual([
			["./far", "/far.ts"],
			["./root", "/root.ts"],
		]);

		// Which is the lookup `resolveTypeExport()` follows a name by.
		const found = resolveTypeExport(
			(specifier, importer) => {
				const id = files.get(importer)!.imports.get(specifier);

				return id === undefined
					? null
					: { id, types: files.get(id)!.types };
			},
			"./far",
			"make",
			"/main.ts",
		);

		expect(found?.id).toBe("/far.ts");
		expect(found?.export.isValue).toBe(true);
	});

	it("writes what inferTypes() writes, given the same buffers", () => {
		const { host } = hostOf(sources);
		const files = inferProgramTypes(["/main.ts"], host);
		const far = files.get("/far.ts")!;
		const alone = inferTypes(far.parsed, far.scope, {
			imports: { "./root": files.get("/root.ts")!.types },
		});

		expect(Buffer.from(far.types).equals(Buffer.from(alone))).toBe(true);
	});

	it("infers every entry, and nothing an entry does not reach", () => {
		const { host } = hostOf({
			...sources,
			"/apart.ts": `export const a = 1;`,
		});

		expect([
			...inferProgramTypes(
				["/far.ts", "/root.ts", "/far.ts"],
				host,
			).keys(),
		]).toEqual(["/root.ts", "/far.ts"]);
		expect([...inferProgramTypes([], host).keys()]).toEqual([]);
		expect([...inferProgramTypes(["/nowhere.ts"], host).keys()]).toEqual(
			[],
		);
	});

	it("stops where the host resolves nothing", () => {
		const { host, read } = hostOf(sources, { resolve: () => null });
		const files = inferProgramTypes(["/main.ts"], host);

		expect(read).toEqual(["/main.ts"]);
		expect(statements(files.get("/main.ts")!)).toEqual([
			"unknown",
			"unknown",
			"unknown",
			"gone",
			"default",
		]);
		expect(files.get("/main.ts")!.imports.size).toBe(0);
	});

	it("hands each file its text and the lib option", () => {
		const code = `export const size = Math.PI; size;`;
		const files = inferProgramTypes(["/a.ts"], {
			resolve: () => null,
			read() {
				const parsed = parse(code);

				return {
					parsed,
					scope: analyze(parsed, { sourceType: "module" }),
					text: code,
				};
			},
			lib: false,
		});

		expect(statements(files.get("/a.ts")!)).toEqual(["unknown"]);
	});
});

describe("files that import each other", () => {
	const sources = {
		"/a.ts": `import { b } from "./b"; export const a = 1; b;`,
		"/b.ts": `import { a } from "./a"; export const b = "b"; a;`,
		"/self.ts": `import * as me from "./self"; export const one = 1; me.one;`,
	};

	it("are read once each, and each reads the other's types", () => {
		const { host, read } = hostOf(sources);
		const files = inferProgramTypes(["/a.ts", "/self.ts"], host);

		expect([...files.keys()]).toEqual(["/b.ts", "/a.ts", "/self.ts"]);
		expect(read).toEqual(["/a.ts", "/b.ts", "/self.ts"]);

		// The one inferred first is inferred again once the other is made.
		expect(statements(files.get("/b.ts")!)).toEqual(["1"]);
		expect(statements(files.get("/a.ts")!)).toEqual(['"b"']);
		expect(statements(files.get("/self.ts")!)).toEqual(["1"]);

		// Both are still told which file the specifier means.
		expect(files.get("/b.ts")!.imports.get("./a")).toBe("/a.ts");
		expect(files.get("/self.ts")!.imports.get("./self")).toBe("/self.ts");
	});

	it("read the same types whichever is the entry", () => {
		for (const entries of [["/a.ts"], ["/b.ts"], ["/b.ts", "/a.ts"]]) {
			const files = inferProgramTypes(entries, hostOf(sources).host);

			expect(statements(files.get("/b.ts")!)).toEqual(["1"]);
			expect(statements(files.get("/a.ts")!)).toEqual(['"b"']);
		}

		// One a cache holds from another entry's turn is the one kept.
		const cache = new Map<string, ProgramFile<string>>();
		const { host } = hostOf(sources, { cache });

		inferProgramTypes(["/b.ts"], host);

		const kept = cache.get("/a.ts");

		inferProgramTypes(["/a.ts"], host);
		expect(cache.get("/a.ts")).toBe(kept);
		expect(statements(cache.get("/a.ts")!)).toEqual(['"b"']);
	});

	it("are each inferred again in a ring of three", () => {
		const ring = {
			"/a.ts": `import { c } from "./c"; export const a = 1; c;`,
			"/b.ts": `import { a } from "./a"; export const b = "b"; a;`,
			"/c.ts": `import { b } from "./b"; export const c = true; b;`,
		};

		for (const entry of ["/a.ts", "/b.ts", "/c.ts"]) {
			const { host, read } = hostOf(ring);
			const files = inferProgramTypes([entry], host);

			expect(read).toHaveLength(3);
			expect(statements(files.get("/a.ts")!)).toEqual(["true"]);
			expect(statements(files.get("/b.ts")!)).toEqual(["1"]);
			expect(statements(files.get("/c.ts")!)).toEqual(['"b"']);
		}
	});

	it("infer again a file that had every buffer, after one that changed", () => {
		// `/side` is made after `/b`, whose first buffer has no type for `a`.
		const files = inferProgramTypes(
			["/a.ts"],
			hostOf({
				"/a.ts": `import { b } from "./b"; import { s } from "./side"; export const a = 1; b; s;`,
				"/b.ts": `import { a } from "./a"; export const b = a; b;`,
				"/side.ts": `import { b } from "./b"; export const s = b; s;`,
			}).host,
		);

		expect(statements(files.get("/b.ts")!)).toEqual(["1"]);
		expect(statements(files.get("/side.ts")!)).toEqual(["1"]);
		expect(statements(files.get("/a.ts")!)).toEqual(["1", "1"]);
	});

	it("leave a file outside the ring inferred once", () => {
		const sources = {
			"/a.ts": `import { b } from "./b"; import { leaf } from "./leaf"; export const a = leaf; b;`,
			"/b.ts": `import { a } from "./a"; export const b = "b"; a;`,
			"/leaf.ts": `export const leaf = 7;`,
			"/top.ts": `import { a } from "./a"; a;`,
		};
		const { host, read } = hostOf(sources);
		const files = inferProgramTypes(["/top.ts"], host);
		const kept = [...files.values()];

		expect(read).toHaveLength(4);
		expect(statements(files.get("/b.ts")!)).toEqual(["7"]);
		expect(statements(files.get("/top.ts")!)).toEqual(["7"]);

		// Asked again, nothing is read or made again.
		inferProgramTypes(["/top.ts", "/b.ts"], { ...host, cache: files });
		expect(read).toHaveLength(4);
		expect([...files.values()]).toEqual(kept);
	});

	it("are followed however long the chain", () => {
		const chain: Record<string, string> = {};
		const length = 5000;

		for (let i = 0; i < length; i++) {
			chain[`/f${i}.ts`] =
				i === length - 1
					? `export const v = 1;`
					: `export { v } from "./f${i + 1}";`;
		}

		chain["/top.ts"] = `import { v } from "./f0"; v;`;

		const files = inferProgramTypes(["/top.ts"], hostOf(chain).host);

		expect(files.size).toBe(length + 1);
		expect(statements(files.get("/top.ts")!)).toEqual(["1"]);
	});
});

describe("what a host keeps between calls", () => {
	const sources = {
		"/main.ts": `import { limit } from "./util"; limit;`,
		"/other.ts": `import { limit } from "./util"; limit;`,
		"/util.ts": `export const limit = 10;`,
	};

	it("is not read or inferred again", () => {
		const cache = new Map<string, ProgramFile<string>>();
		const { host, read } = hostOf(sources, { cache });
		const first = inferProgramTypes(["/main.ts"], host);

		expect(first).toBe(cache);
		expect(read).toEqual(["/main.ts", "/util.ts"]);

		const util = cache.get("/util.ts")!;
		const second = inferProgramTypes(["/other.ts", "/main.ts"], host);

		expect(read).toEqual(["/main.ts", "/util.ts", "/other.ts"]);
		expect(second.get("/util.ts")).toBe(util);
		expect(statements(second.get("/other.ts")!)).toEqual(["10"]);
	});
});

describe("the globals of a program", () => {
	const sources = {
		"/main.ts": `import { make } from "./far"; make().name; config.debug; second;`,
		"/far.ts": `export function make(): Shape { return null!; }`,
		"/ambient.ts": `interface Shape { name: string } declare const config: { debug: boolean };`,
		"/more.ts": `declare const second: Shape["name"]; declare const viaFirst: Shape;`,
		"/module.ts": `export const config = 1;`,
	};

	it("are given to every file", () => {
		const { host, read } = hostOf(sources, {
			globals: ["/ambient.ts", "/more.ts", "/module.ts", "/absent.ts"],
		});
		const files = inferProgramTypes(["/main.ts"], host);

		// The globals first, in the order given: none names a later one's.
		expect(read).toEqual([
			"/ambient.ts",
			"/more.ts",
			"/module.ts",
			"/absent.ts",
			"/main.ts",
			"/far.ts",
		]);
		expect(statements(files.get("/main.ts")!)).toEqual([
			"string",
			"boolean",
			"string",
		]);
	});

	it("are given to each other, whichever is listed first", () => {
		const scripts = {
			"/first.ts": `declare const fromLater: Later; declare const size: Later["size"]; fromLater.size; size;`,
			"/later.ts": `interface Later { size: number; back: Early } declare const early: Early; early.name;`,
			"/early.ts": `interface Early { name: string }`,
			"/main.ts": `fromLater.size; fromLater.back.name; size; early.name;`,
		};

		for (const globals of [
			["/first.ts", "/later.ts", "/early.ts"],
			["/early.ts", "/later.ts", "/first.ts"],
			["/later.ts", "/first.ts", "/early.ts"],
		]) {
			const { host } = hostOf(scripts, { globals });
			const files = inferProgramTypes(["/main.ts"], host);

			// Each reads what a file listed after it declares.
			expect(statements(files.get("/first.ts")!)).toEqual([
				"number",
				"number",
			]);
			expect(statements(files.get("/later.ts")!)).toEqual(["string"]);
			expect(statements(files.get("/main.ts")!)).toEqual([
				"number",
				"string",
				"number",
				"string",
			]);
		}
	});

	it("are read once each, however many times a file is inferred", () => {
		/**
		 * The files a program's host is asked for.
		 * @param files Each file's text, by path.
		 * @param globals The files of globals, in order.
		 * @returns The paths, in the order asked.
		 */
		function readsOf(
			files: Record<string, string>,
			globals: string[],
		): string[] {
			const { host, read } = hostOf(files, {
				globals,
				resolve: specifier =>
					specifier.startsWith("./")
						? `/${specifier.slice(2)}.ts`
						: `/${specifier}.ts`,
			});

			inferProgramTypes([], host);

			return read;
		}

		// Files that write no specifier are planned, and each read once.
		expect(
			readsOf(
				{
					"/a.ts": "declare const x: Later;",
					"/b.ts": "interface Later { size: number }",
				},
				["/a.ts", "/b.ts"],
			),
		).toEqual(["/a.ts", "/b.ts"]);
		expect(
			readsOf(
				{
					"/a.ts": "declare const x: Later;",
					"/b.ts": "interface Later { size: number }",
				},
				["/b.ts", "/a.ts"],
			),
		).toEqual(["/b.ts", "/a.ts"]);

		// A name an earlier file leads to, and one a file it imports writes.
		expect(
			readsOf(
				{
					"/k.ts": "interface A { b: B }",
					"/i.ts": "declare const a: A;",
					"/j.ts": "interface B { c: 1 }",
				},
				["/k.ts", "/i.ts", "/j.ts"],
			),
		).toEqual(["/k.ts", "/i.ts", "/j.ts"]);
		expect(
			readsOf(
				{
					"/i.ts":
						"import { make } from './m'; declare global { const x: ReturnType<typeof make>; }",
					"/m.ts": "export function make(): B { return null!; }",
					"/j.ts": "interface B { c: 1 }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/m.ts", "/j.ts"]);

		// Two modules that each import, the first naming the second's.
		expect(
			readsOf(
				{
					"/i.ts":
						"import { make } from './m'; declare global { const x: ReturnType<typeof make>; const viaJ: Later; }",
					"/m.ts": "export function make(): 1 { return 1; }",
					"/j.ts":
						"import { size } from './n'; declare global { interface Later { size: typeof size } }",
					"/n.ts": "export const size = 2;",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/m.ts", "/j.ts", "/n.ts"]);

		// A file of globals that another imports, listed after it.
		expect(
			readsOf(
				{
					"/i.ts":
						"import { b } from './j'; declare global { const x: typeof b; }",
					"/j.ts":
						"export const b = 1; declare global { interface B { c: 1 } }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/j.ts"]);

		// Two that import each other take one turn between them.
		expect(
			readsOf(
				{
					"/i.ts":
						"import { b } from './j'; export const a = 1; declare global { const x: typeof b; }",
					"/j.ts":
						"import { a } from './i'; export const b = 1; declare global { const y: typeof a; }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/j.ts"]);

		// Two that add to one interface, one importing the other.
		expect(
			readsOf(
				{
					"/i.ts":
						"import { b } from './j'; declare global { const x: typeof b; interface Settings { a: 1 } }",
					"/j.ts":
						"export const b = 1; declare global { interface Settings { b: 2 } }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/j.ts"]);
		expect(
			readsOf(
				{
					"/i.ts":
						"import { b } from './j'; declare global { const x: typeof b; interface Settings { a: 1 } }",
					"/j.ts":
						"export const b = 1; declare global { interface Settings { b: 2 } }",
				},
				["/j.ts", "/i.ts"],
			),
		).toEqual(["/j.ts", "/i.ts"]);

		// A later file that adds to the library is read by every file.
		expect(
			readsOf(
				{
					"/i.ts": "declare const n: number;",
					"/j.ts": "interface Array<T> { last: T }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/j.ts"]);

		// A module declared later, by name and by a pattern.
		expect(
			readsOf(
				{
					"/i.ts":
						"declare module 'uses' { export { v } from 'pkg'; }",
					"/j.ts": "declare module 'pkg' { export const v: 1; }",
					"/pkg.ts": "export const v = 2;",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/pkg.ts", "/j.ts"]);
		expect(
			readsOf(
				{
					"/i.ts": "interface P { p: 1 }",
					"/j.ts": "declare module '*.css' { export const k: 1; }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/j.ts"]);

		// A module the file declares and imports is its own declaration.
		expect(
			readsOf(
				{
					"/i.ts":
						"declare module 'own' { export const v: 1; } declare module 'uses' { import { v } from 'own'; export const t: typeof v; }",
					"/j.ts": "interface Z { z: 1 }",
					"/own.ts": "export const v = 2;",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/own.ts", "/j.ts"]);

		// An escape could spell any name.
		expect(
			readsOf(
				{
					"/i.ts": "declare const e: \\u0042;",
					"/j.ts": "interface B { c: 1 }",
				},
				["/i.ts", "/j.ts"],
			),
		).toEqual(["/i.ts", "/j.ts"]);
	});

	it("are read through what a planned file imports", () => {
		// What the first imports names an interface the second declares.
		const sources = {
			"/i.ts":
				"import { made } from './m'; declare global { const viaJ: Later; const keep: typeof made; }",
			"/m.ts":
				"export const made: Later = null!; export function use() { return made.size; }",
			"/j.ts":
				"import { size } from './n'; declare global { interface Later { size: 2; n: typeof size } }",
			"/n.ts": "export const size = 2;",
			"/main.ts":
				"import { made, use } from './m'; viaJ.size; made.size; use(); made;",
		};

		for (const globals of [
			["/i.ts", "/j.ts"],
			["/j.ts", "/i.ts"],
		]) {
			const { host, read } = hostOf(sources, { globals });
			const files = inferProgramTypes(["/main.ts"], host);

			// Each file is read once, in either order.
			expect(read.slice().sort(), globals.join()).toEqual([
				"/i.ts",
				"/j.ts",
				"/m.ts",
				"/main.ts",
				"/n.ts",
			]);
			expect(statements(files.get("/main.ts")!), globals.join()).toEqual([
				"2",
				"2",
				"number",
				"Later",
			]);
		}
	});

	it("are what a second reading would make of them", () => {
		const scripts = {
			"/p.ts": "interface P { p: 1 } declare const p: P;",
			"/q.ts": "interface Q { q: P } declare const q: Q;",
			"/main.ts": "p.p; q.q.p;",
		};
		const { host, read } = hostOf(scripts, { globals: ["/p.ts", "/q.ts"] });
		const files = inferProgramTypes(["/main.ts"], host);

		expect(read).toEqual(["/p.ts", "/q.ts", "/main.ts"]);
		expect(statements(files.get("/main.ts")!)).toEqual(["1", "1"]);
	});

	it("are, for files inferred once by a plan, what two whole rounds make", () => {
		/**
		 * Every order of a list.
		 * @param list The list.
		 * @returns Each order.
		 */
		function ordersOf(list: string[]): string[][] {
			return list.length <= 1
				? [list]
				: list.flatMap((item, i) =>
						ordersOf([
							...list.slice(0, i),
							...list.slice(i + 1),
						]).map(rest => [item, ...rest]),
					);
		}

		const programs: Record<string, string>[] = [
			// Named by nothing, and naming a later file.
			{
				"/a.ts": "declare const x: Later;",
				"/b.ts": "interface Later { size: number }",
			},

			// A chain, and two that name each other.
			{
				"/a.ts": "declare const a: A1; interface A1 { b: B1 }",
				"/b.ts": "interface B1 { c: C1 }",
				"/c.ts": "interface C1 { d: 1 }",
			},
			{
				"/a.ts": "interface A2 { b: B2 } declare const a: A2;",
				"/b.ts": "interface B2 { a: A2 } declare const b: B2;",
			},

			// One interface in three files, read by a fourth.
			{
				"/a.ts": "interface M { a: 1 }",
				"/b.ts": "interface M { b: 2 }",
				"/c.ts": "interface M { c: 3 }",
				"/d.ts": "declare const m: M; declare const u: M['c'];",
			},

			// A class with a base elsewhere, and an interface beside it.
			{
				"/a.ts": "declare class K extends Base { a: 1 }",
				"/b.ts": "interface K { b: 2 }",
				"/c.ts": "declare class Base { base: 0 }",
			},

			// A name of the library's, a pattern, and a module by name.
			{
				"/a.ts":
					"declare const p: Promise<1>; declare const v: typeof w;",
				"/b.ts":
					"interface Promise<T> { extra: T } declare const w: 3;",
			},
			{
				"/a.ts":
					"function f() { const inner = 1; return inner; } const { p } = { p: 1 };",
				"/b.ts": "declare const inner: 2; declare const q: typeof p;",
			},
			{
				"/a.ts": "declare const t: import('pkg').T;",
				"/b.ts": "declare module 'pkg' { export type T = 1; }",
			},

			// One late and named, one late and named by nothing.
			{
				"/a.ts": "declare const w: typeof x;",
				"/b.ts":
					"declare const x: typeof y; declare const b0: typeof w2;",
				"/c.ts": "declare const y: 1; declare const w2: 2;",
				"/d.ts": "declare const z: typeof x;",
			},
		];

		for (const sources of programs) {
			for (const globals of ordersOf(Object.keys(sources))) {
				const { host } = hostOf(sources, { globals });
				const files = inferProgramTypes([], host);
				const read = globals.map(id => host.read(id)!);
				const first: ArrayBuffer[] = [];

				// The first round: each with those before it.
				for (const { parsed, scope } of read) {
					first.push(
						inferTypes(parsed, scope, { globals: first.slice() }),
					);
				}

				// The second: each with what the first made of the rest.
				globals.forEach((id, i) => {
					const second = inferTypes(read[i].parsed, read[i].scope, {
						globals: first.filter((_, j) => j !== i),
					});

					expect(
						Array.from(new Uint8Array(files.get(id)!.types)),
						`${id} of ${globals.join()}`,
					).toEqual(Array.from(new Uint8Array(second)));
				});
			}
		}
	});

	it("are read once where one imports another, wherever each is listed", () => {
		/**
		 * Every order of a list.
		 * @param list The list.
		 * @returns Each order.
		 */
		function ordersOf(list: string[]): string[][] {
			return list.length <= 1
				? [list]
				: list.flatMap((item, i) =>
						ordersOf([
							...list.slice(0, i),
							...list.slice(i + 1),
						]).map(rest => [item, ...rest]),
					);
		}

		const first =
			"export const b = 1; declare global { interface B { n: 1 } }";
		const programs: Record<string, string>[] = [
			{
				"/b.ts": first,
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; const y: B }",
			},

			// The importing file names a later one, and is named by it.
			{
				"/b.ts": first,
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; const l: Later }",
				"/c.ts": "interface Later { s: 1 } declare const z: typeof x;",
			},

			// It names a later one, and nothing names it.
			{
				"/b.ts": first,
				"/a.ts":
					"import { b } from './b'; declare global { const lone: [typeof b, Later] }",
				"/c.ts": "interface Later { s: 1 }",
			},

			// Through a file between.
			{
				"/b.ts": first,
				"/a.ts":
					"import { m } from './m'; declare global { const x: typeof m; const y: B }",
				"/m.ts": "import { b } from './b'; export const m = b;",
			},

			// Two that import one, beside a script.
			{
				"/a.ts":
					"import { b } from './b'; import { d } from './d'; declare global { const x: typeof b; const w: typeof d }",
				"/d.ts":
					"import { b } from './b'; export const d = b; declare global { const y: B }",
				"/b.ts": first,
				"/c.ts": "interface Lone { c: 3 }\ndeclare const z: Lone;",
			},
		];

		// Inferred again: the imported file could name what is not made yet.
		const again: Record<string, string>[] = [
			{
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; interface A { k: 1 } }",
				"/b.ts": "export const b = 1; declare global { const y: A }",
			},
			{
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; interface Settings { a: B } }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { interface B { n: C } interface Settings { b: 2 } const s: Settings }",
				"/c.ts":
					"export const c = 3; declare global { interface C { m: 1 } interface Settings { c: 3 } }",
			},

			// The importing file is, and the imported one is not.
			{
				"/a.ts":
					"import { b } from './b'; declare global { const x: typeof b; interface Settings { a: 1 } const s: Settings }",
				"/d.ts":
					"export {}; declare global { interface Settings { d: 4 } }",
				"/b.ts": first,
			},
		];

		for (const sources of [...programs, ...again]) {
			const listed = Object.keys(sources).filter(id => id !== "/m.ts");

			for (const globals of ordersOf(listed)) {
				const planned = hostOf(sources, { globals });
				const files = inferProgramTypes([], planned.host);

				// Each file is asked for once.
				if (programs.includes(sources)) {
					expect(planned.read.slice().sort(), globals.join()).toEqual(
						Object.keys(sources).sort(),
					);
				}

				/*
				 * A module one of them declares leaves no plan, and the two
				 * whole rounds are what a plan has to make.
				 */
				const rounds = hostOf(
					{
						...sources,
						"/mod.ts":
							"declare module 'unused-zz' { export const v: 1; }",
					},
					{ globals: [...globals, "/mod.ts"] },
				);
				const whole = inferProgramTypes([], rounds.host);

				for (const id of Object.keys(sources)) {
					expect(
						Array.from(new Uint8Array(files.get(id)!.types)),
						`${id} of ${globals.join()}`,
					).toEqual(Array.from(new Uint8Array(whole.get(id)!.types)));
				}
			}
		}
	});

	it("are inferred once where two import each other, as two whole rounds make them", () => {
		/**
		 * Every order of a list.
		 * @param list The list.
		 * @returns Each order.
		 */
		function ordersOf(list: string[]): string[][] {
			return list.length <= 1
				? [list]
				: list.flatMap((item, i) =>
						ordersOf([
							...list.slice(0, i),
							...list.slice(i + 1),
						]).map(rest => [item, ...rest]),
					);
		}

		const programs: Record<string, string>[] = [
			// Each reads a name the other exports.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { a } from './a'; export const b = 2; declare global { const y: typeof a; }",
			},

			// Each names a global the other declares, and one of its own.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { interface A { b: B; own: typeof b } const viaA: B; }",
				"/b.ts":
					"import { a } from './a'; export const b = 2; declare global { interface B { a: A; own: typeof a } const viaB: A; const mine: B; }",
			},

			// Two that add to one interface, and read it.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { interface Settings { a: typeof b } const s: Settings; }",
				"/b.ts":
					"import { a } from './a'; export const b = 2; declare global { interface Settings { b: typeof a } const t: Settings['a']; }",
			},

			// Through a file between, with files of globals apart.
			{
				"/a.ts":
					"import { m } from './m'; export const a = 1; declare global { const x: typeof m; const early: Early; }",
				"/b.ts":
					"import { a } from './a'; export const b = 2; declare global { const y: typeof a; interface B { e: Early } }",
				"/m.ts":
					"import { b } from './b'; export const m = b; export const viaM: B = null!;",
				"/early.ts": "interface Early { e: 1 }",
				"/user.ts": "declare const u: [typeof x, typeof y, B];",
			},

			// One of the two imports a file of globals outside them.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; const viaBase: Base; }",
				"/b.ts":
					"import { a } from './a'; import { base } from './base'; export const b = base; declare global { const y: typeof a; }",
				"/base.ts":
					"export const base = 3; declare global { interface Base { n: 1 } }",
			},
		];

		for (const sources of programs) {
			const listed = Object.keys(sources).filter(id => id !== "/m.ts");

			for (const globals of ordersOf(listed)) {
				const planned = hostOf(sources, { globals });
				const files = inferProgramTypes([], planned.host);

				// Each file is asked for once.
				expect(planned.read.slice().sort(), globals.join()).toEqual(
					Object.keys(sources).sort(),
				);

				// A module one of them declares leaves no plan.
				const rounds = hostOf(
					{
						...sources,
						"/mod.ts":
							"declare module 'unused-zz' { export const v: 1; }",
					},
					{ globals: [...globals, "/mod.ts"] },
				);
				const whole = inferProgramTypes([], rounds.host);

				for (const id of Object.keys(sources)) {
					expect(
						Array.from(new Uint8Array(files.get(id)!.types)),
						`${id} of ${globals.join()}`,
					).toEqual(Array.from(new Uint8Array(whole.get(id)!.types)));
				}
			}
		}
	});

	it("are, where they import each other in a ring, what two whole rounds make them", () => {
		/**
		 * Every order of a list.
		 * @param list The list.
		 * @returns Each order.
		 */
		function ordersOf(list: string[]): string[][] {
			return list.length <= 1
				? [list]
				: list.flatMap((item, i) =>
						ordersOf([
							...list.slice(0, i),
							...list.slice(i + 1),
						]).map(rest => [item, ...rest]),
					);
		}

		// A file whose name starts with `p` is no file of globals.
		const programs: Record<string, string>[] = [
			// Three, each reading what the next exports.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1; }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; }",
			},

			// The same, each with a comment that names what the others give.
			{
				"/a.ts":
					"// y, z\nimport { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; /** x and z */ declare global { const y: 1; }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; /* x, y */ }",
			},

			// Each names what the others give, so one turn would not do.
			{
				"/a.ts":
					"import { b } from './b'; export const a = b; declare global { interface A { b: B; c: C; own: typeof b } const viaA: [B, C]; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { interface B { a: A; c: C; own: typeof c } const viaB: [A, C]; }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { interface C { a: A; b: B; own: typeof a } const viaC: [A, B]; }",
			},

			// One names the rest, and takes the turn where it is made last.
			{
				"/a.ts":
					"import { b } from './b'; export const a = b; declare global { interface A { b: B; c: C; own: typeof b } const viaA: [B, C]; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { interface B { own: typeof c } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { interface C { own: typeof a } }",
			},

			// Three that add to one interface, and read it.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { interface Settings { a: typeof b } const s: Settings; }",
				"/b.ts":
					"import { c } from './c'; export const b = 2; declare global { interface Settings { b: typeof c } }",
				"/c.ts":
					"import { a } from './a'; export const c = 3; declare global { interface Settings { c: typeof a } }",
			},

			// One reads a type of the next that names what the next gives.
			{
				"/a.ts":
					"import { b } from './b'; export const a = b; export const q = gb; declare global { interface A { b: B } const ga: B['own']; }",
				"/b.ts":
					"import { c } from './c'; export const b = 2; declare global { interface B { own: typeof c } const gb: typeof c; }",
				"/c.ts":
					"import { a } from './a'; export const c: GC = null!; export const d: GC['own'] = a; declare global { interface GC { own: typeof a; n: 1 } }",
			},

			// Through files between, with files of globals apart.
			{
				"/a.ts":
					"import { m } from './pm'; export const a = 1; declare global { const x: typeof m; const early: Early; }",
				"/b.ts":
					"import { n } from './pn'; export const b = n; declare global { const y: typeof n; interface B { e: Early } }",
				"/c.ts":
					"import { a } from './a'; export const c = 2; declare global { const z: typeof a; interface C { n: 1 } }",
				"/pm.ts":
					"import { b } from './b'; export const m = b; export const viaM: [B, C] = null!; export const w = [y, z];",
				"/pn.ts": "import { c } from './c'; export const n = c;",
				"/early.ts": "interface Early { e: 1 }",
				"/user.ts": "declare const u: [typeof x, typeof y, B, C];",
			},

			// Two of them import a file of globals outside the ring.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; const viaBase: Base; }",
				"/b.ts":
					"import { c } from './c'; import { base } from './base'; export const b = [base, c]; declare global { const y: typeof c; }",
				"/c.ts":
					"import { a } from './a'; import { base } from './base'; export const c = [base, a]; declare global { const z: Base; }",
				"/base.ts":
					"export const base = 3; declare global { interface Base { n: 1 } }",
			},

			// Four, and files that read their globals at every point.
			{
				"/a.ts":
					"import { f } from './pf'; import { b } from './b'; import { h } from './ph'; export const a = [f, h, b, gb, gc, gd]; declare global { const ga: 1; }",
				"/b.ts":
					"import { c } from './c'; export const b = [c, ga]; declare global { const gb: 2; }",
				"/c.ts":
					"import { g } from './pg'; import { d } from './d'; export const c = [d, g]; declare global { const gc: 3; }",
				"/d.ts":
					"import { a } from './a'; export const d = [a, ga]; declare global { const gd: 4; }",
				"/pf.ts": "export const f = [ga];",
				"/pg.ts": "export const g = [ga];",
				"/ph.ts":
					"export const h = [ga, gb, gc, gd]; export const t: [typeof gb] = null!;",
			},

			// Two, and a file made before one of them that names its globals.
			{
				"/a.ts":
					"import { f } from './pf'; import { b } from './b'; export const a = [f, b]; declare global { const x: typeof b; }",
				"/b.ts":
					"import { a } from './a'; export const b = a; declare global { interface Y { n: 1 } const y: Y; }",
				"/pf.ts":
					"export const f: [Y, Y] = null!; export const g = [y]; export let h: Y['n'];",
			},

			// One reads what the one made before it gives, and no other does.
			{
				"/a.ts":
					"import { b } from './b'; export const a = b; declare global { const x: typeof b; const viaA: [C, typeof z]; }",
				"/b.ts":
					"import { c } from './c'; export const b: C = c; export const r = [z, c]; declare global { const y: C['n']; interface B { c: C } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; interface C { n: 3 } }",
			},

			// And the first listed reads what that one gives in turn.
			{
				"/a.ts":
					"import { b } from './b'; export const a = b; export const q = [y, z]; declare global { const x: B; }",
				"/b.ts":
					"import { c } from './c'; export const b: C = c; declare global { const y: C['n']; interface B { c: C } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; interface C { n: 3 } }",
			},

			// Four, where two read the two made first, and files between do.
			{
				"/a.ts":
					"import { b } from './b'; import { h } from './ph'; export const a = [b, h, gc, gd]; declare global { const ga: 1; }",
				"/b.ts":
					"import { g } from './pg'; import { c } from './c'; export const b = [c, gd, g]; declare global { const gb: typeof gc; }",
				"/c.ts":
					"import { d } from './d'; export const c = [d]; declare global { const gc: 3; interface GC { n: 1 } }",
				"/d.ts":
					"import { a } from './a'; export const d = [a]; declare global { const gd: 4; }",
				"/pg.ts":
					"export const g: GC = null!; export const k = [gc, gd];",
				"/ph.ts":
					"export const h = [gc, gd]; export const t: GC = null!;",
			},

			// Two, one of which reads its own globals.
			{
				"/a.ts":
					"import { b } from './b'; export const a = b; declare global { const x: typeof b; }",
				"/b.ts":
					"import { a } from './a'; export const b: [Y, Y] = null!; export const g = [y, a]; export let h: Y['n']; declare global { interface Y { n: 1 } const y: Y; }",
			},

			// The first listed reads the other's, and a file apart reads it.
			{
				"/a.ts":
					"import { vb } from './b'; export const va = [vb] as const; declare global { interface TA { n: 0; r0: TB; r1: TM } const ga: [TB, TM]; }",
				"/b.ts":
					"import { va } from './a'; export const vb = [va] as const; declare global { interface TB { n: 1; r0: TA } const gb: [TA]; }",
				"/l.ts":
					"export const vl = 1; declare global { interface TL { n: 2; r0: TA } const gl: [TA]; }",
				"/m.ts":
					"export const vm = 1; declare global { interface TM { n: 3; r0: TB } const gm: [TB]; }",
			},

			// A file listed between the two reads the later, and is read.
			{
				"/a.ts":
					"import { vb } from './b'; export const va = [vb] as const; declare global { interface TA { n: 0 } }",
				"/b.ts":
					"import { va } from './a'; export const vb = [va] as const; declare global { interface TB { n: 1; r0: TA } const gb: [TA]; }",
				"/l.ts":
					"export const vl = 1; declare global { interface TL { n: 2; r0: TB } const gl: [TB]; }",
				"/m.ts":
					"export const vm = 1; declare global { interface TM { n: 3; r0: TL } const gm: [TL]; }",
			},

			// A file of globals outside the ring imports one of it.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; }",
				"/lead.ts":
					"import { c } from './c'; export const l = c; declare global { const viaLead: typeof c; }",
			},

			// And reads what the ring gives, through a file between too.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; }",
				"/lead.ts":
					"import { m } from './pm'; import { a } from './a'; export const l = [a, m, x, y, z]; declare global { const viaLead: [typeof x, typeof y, B]; }",
				"/pm.ts":
					"import { b } from './b'; export const m: B = null!; export const w = [b, y];",
			},

			// The ring names what that file gives, so it is made again.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b: Lead = c; declare global { const y: 1; interface B { n: Lead } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; }",
				"/lead.ts":
					"import { b } from './b'; export const l = b; declare global { interface Lead { n: B } }",
			},

			// Two outside, one importing the other, and a file both name.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; }",
				"/lead.ts":
					"import { a } from './a'; export const l = a; declare global { interface Lead { n: B; t: Tail } }",
				"/more.ts":
					"import { l } from './lead'; import { b } from './b'; export const m = [l, b]; declare global { const more: [Lead, Tail, typeof y]; }",
				"/tail.ts":
					"export {}; declare global { interface Tail { l: Lead; b: B } }",
			},

			// Two rings, and a file that imports one of each.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b; }",
				"/b.ts":
					"import { a } from './a'; export const b = a; declare global { const y: 1; }",
				"/q.ts":
					"import { r } from './r'; export const q = 2; declare global { const v: typeof r; }",
				"/r.ts":
					"import { q } from './q'; export const r = q; declare global { interface R { n: 1 } }",
				"/lead.ts":
					"import { b } from './b'; import { r } from './r'; export const l = [b, r]; declare global { const viaLead: [R, typeof y]; }",
			},

			// One of the ring imports two of it.
			{
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = [b, c]; declare global { const x: typeof b; interface A { n: 1 } }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; interface C { n: 3 } }",
			},

			// And the other way about, reading what the first made gives.
			{
				"/a.ts":
					"import { c } from './c'; import { b } from './b'; export const a = [b, c, y, z]; declare global { const x: [C, typeof c]; }",
				"/b.ts":
					"import { c } from './c'; export const b: C = c; declare global { const y: C['n']; interface B { c: C } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; interface C { n: 3 } }",
			},

			// One file in two pairs.
			{
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = 1; declare global { const x: [typeof b, typeof c] }",
				"/b.ts":
					"import { a } from './a'; export const b = a; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = 1; declare global { const z: typeof a }",
			},

			// One file in two pairs, and not the first listed.
			{
				"/a.ts":
					"import { b } from './b'; export const a = 1; declare global { const x: typeof b }",
				"/b.ts":
					"import { a } from './a'; import { c } from './c'; export const b = [a, c, z]; declare global { const y: [typeof a, C] }",
				"/c.ts":
					"import { b } from './b'; export const c = 1; declare global { const z: typeof b; interface C { n: 3 } }",
			},

			// The same, where the last made reads what the others give.
			{
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = [b, c, y, z]; declare global { const x: [B, C] }",
				"/b.ts":
					"import { a } from './a'; export const b = a; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = 1; declare global { const z: 3; interface C { n: 3 } }",
			},

			// Three, each importing both others.
			{
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = [b, c]; declare global { const x: 1; interface A { n: 1 } }",
				"/b.ts":
					"import { c } from './c'; import { a } from './a'; export const b = [c, a]; declare global { const y: 2; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; import { b } from './b'; export const c = [a, b]; declare global { const z: 3; interface C { n: 3 } }",
			},

			// And each naming what the others give, which one turn would not do.
			{
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = [b, c, y, z]; declare global { const x: [B, C]; interface A { n: 1 } }",
				"/b.ts":
					"import { c } from './c'; import { a } from './a'; export const b = [c, a, x, z]; declare global { const y: [A, C]; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; import { b } from './b'; export const c = [a, b, x, y]; declare global { const z: [A, B]; interface C { n: 3 } }",
			},

			// Four in two rings that share a file, through files between.
			{
				"/a.ts":
					"import { m } from './pm'; import { d } from './d'; export const a = [m, d, gc, gd]; declare global { const ga: 1; }",
				"/b.ts":
					"import { c } from './c'; export const b = [c, gc]; declare global { const gb: typeof gc; }",
				"/c.ts":
					"import { a } from './a'; export const c = [a]; declare global { const gc: 3; interface GC { n: 1 } }",
				"/d.ts":
					"import { n } from './pn'; export const d: GC = null!; export const e = [n, gc]; declare global { const gd: 4; }",
				"/pm.ts": "import { b } from './b'; export const m = [b, gc];",
				"/pn.ts":
					"import { a } from './a'; import { c } from './c'; export const n = [a, c]; export const t: GC = null!;",
			},

			// A ring with a chord, and a file of globals apart that imports one.
			{
				"/a.ts":
					"import { b } from './b'; import { c } from './c'; export const a = [b, c]; declare global { const x: typeof b; }",
				"/b.ts":
					"import { c } from './c'; export const b = c; declare global { const y: 1; interface B { n: 2 } }",
				"/c.ts":
					"import { a } from './a'; export const c = a; declare global { const z: 1; }",
				"/lead.ts":
					"import { b } from './b'; export const l = [b, y]; declare global { const viaLead: [B, typeof z]; }",
			},
		];

		for (const sources of programs) {
			const listed = Object.keys(sources).filter(
				id => !id.startsWith("/p"),
			);

			for (const globals of ordersOf(listed)) {
				const files = inferProgramTypes(
					[],
					hostOf(sources, { globals }).host,
				);

				// A module one of them declares leaves no plan.
				const rounds = hostOf(
					{
						...sources,
						"/mod.ts":
							"declare module 'unused-zz' { export const v: 1; }",
					},
					{ globals: [...globals, "/mod.ts"] },
				);
				const whole = inferProgramTypes([], rounds.host);

				for (const id of Object.keys(sources)) {
					expect(
						Array.from(new Uint8Array(files.get(id)!.types)),
						`${id} of ${globals.join()}`,
					).toEqual(Array.from(new Uint8Array(whole.get(id)!.types)));
				}
			}
		}

		/*
		 * What the ring's globals are to a file that reads them. The
		 * first is the type of what a file exports that was made
		 * without the buffer of the one it imports, as in any ring.
		 */
		const { host } = hostOf(
			{
				...programs[0],
				"/main.ts": "x; y; z;",
			},
			{ globals: ["/c.ts", "/a.ts", "/b.ts"] },
		);

		expect(
			statements(inferProgramTypes(["/main.ts"], host).get("/main.ts")!),
		).toEqual(["?", "1", "1"]);
	});

	it("are inferred once where they add to one interface, one importing another", () => {
		/**
		 * Every order of a list.
		 * @param list The list.
		 * @returns Each order.
		 */
		function ordersOf(list: string[]): string[][] {
			return list.length <= 1
				? [list]
				: list.flatMap((item, i) =>
						ordersOf([
							...list.slice(0, i),
							...list.slice(i + 1),
						]).map(rest => [item, ...rest]),
					);
		}

		const programs: {
			sources: Record<string, string>;
			imports: Record<string, string[]>;
		}[] = [
			{
				sources: {
					"/a.ts":
						"export const a = 1; declare global { interface I { x: 1 } }",
					"/b.ts":
						"import { a } from './a'; declare global { interface I { y: typeof a } }",
				},
				imports: { "/b.ts": ["/a.ts"] },
			},
			{
				sources: {
					"/a.ts":
						"import { b } from './b'; declare global { const x: typeof b; interface Settings { a: B } }",
					"/b.ts":
						"import { c } from './c'; export const b = c; declare global { interface B { n: C } interface Settings { b: 2 } }",
					"/c.ts":
						"export const c = 3; declare global { interface C { m: 1 } interface Settings { c: 3 } }",
				},
				imports: { "/a.ts": ["/b.ts"], "/b.ts": ["/c.ts"] },
			},
			{
				sources: {
					"/a.ts":
						"import { b } from './b'; declare global { const x: typeof b; interface Settings { a: 1 } }",
					"/d.ts":
						"export {}; declare global { interface Settings { d: 4 } }",
					"/b.ts":
						"export const b = 1; declare global { interface B { n: 1 } }",
				},
				imports: { "/a.ts": ["/b.ts"] },
			},
		];

		for (const { sources, imports } of programs) {
			for (const globals of ordersOf(Object.keys(sources))) {
				const planned = hostOf(sources, { globals });
				const files = inferProgramTypes([], planned.host);

				// Each file is asked for once.
				expect(planned.read.slice().sort(), globals.join()).toEqual(
					Object.keys(sources).sort(),
				);

				// The listing with each file after what it imports.
				const sorted: string[] = [];
				const visit = (id: string): void => {
					if (!sorted.includes(id)) {
						(imports[id] ?? []).forEach(visit);
						sorted.push(id);
					}
				};

				globals.forEach(visit);

				// A module one of them declares leaves no plan.
				const rounds = hostOf(
					{
						...sources,
						"/mod.ts":
							"declare module 'unused-zz' { export const v: 1; }",
					},
					{ globals: [...sorted, "/mod.ts"] },
				);
				const whole = inferProgramTypes([], rounds.host);

				for (const id of Object.keys(sources)) {
					expect(
						Array.from(new Uint8Array(files.get(id)!.types)),
						`${id} of ${globals.join()}`,
					).toEqual(Array.from(new Uint8Array(whole.get(id)!.types)));
				}
			}
		}

		// What a file reads of the interface is every file's part of it.
		const { host } = hostOf(
			{
				"/a.ts": programs[0].sources["/a.ts"],
				"/b.ts":
					"import { a } from './a'; declare global { interface I { y: 2 } const z: typeof a }",
				"/main.ts": "declare const i: I; i.x; i.y; i;",
			},
			{ globals: ["/b.ts", "/a.ts"] },
		);

		expect(
			statements(inferProgramTypes(["/main.ts"], host).get("/main.ts")!),
		).toEqual(["1", "2", "I"]);
	});

	it("are, for a chain of imports, what listing each after what it imports makes", () => {
		const sources: Record<string, string> = {
			"/a.ts":
				"import { b } from './b'; declare global { const x: typeof b; const viaA: B }",
			"/b.ts":
				"import { c } from './c'; export const b = c; declare global { interface B { n: C } }",
			"/c.ts":
				"export const c = 3; declare global { interface C { m: 1 } }",
		};
		const bytes = (globals: string[], more: string[] = []): number[][] => {
			const { host, read } = hostOf(
				{
					...sources,
					"/mod.ts":
						"declare module 'unused-zz' { export const v: 1; }",
				},
				{ globals: [...globals, ...more] },
			);
			const files = inferProgramTypes([], host);

			// Each is asked for once, where there is a plan.
			if (more.length === 0) {
				expect(read.slice().sort(), globals.join()).toEqual(
					Object.keys(sources).sort(),
				);
			}

			return Object.keys(sources).map(id =>
				Array.from(new Uint8Array(files.get(id)!.types)),
			);
		};

		/*
		 * Listed so, the first round of two has made each buffer a
		 * later file reads. Listed any other way it has not, and the
		 * two rounds leave `C` a name the first file cannot follow.
		 */
		const whole = bytes(["/c.ts", "/b.ts", "/a.ts"], ["/mod.ts"]);

		for (const globals of [
			["/c.ts", "/b.ts", "/a.ts"],
			["/a.ts", "/b.ts", "/c.ts"],
			["/b.ts", "/a.ts", "/c.ts"],
			["/b.ts", "/c.ts", "/a.ts"],
			["/a.ts", "/c.ts", "/b.ts"],
			["/c.ts", "/a.ts", "/b.ts"],
		]) {
			expect(bytes(globals), globals.join()).toEqual(whole);
		}
	});

	it("are given in the order listed, whichever is inferred first", () => {
		const sources = {
			"/a.ts":
				"import { b } from './b'; declare global { const x: typeof b; interface Settings { a: 1 } }",
			"/b.ts":
				"export const b = 1; declare global { interface B { n: 1 } }",
			"/d.ts":
				"export {}; declare global { interface Settings { d: 4 } }",
			"/main.ts": "export {}; declare const s: Settings; s.a; s.d; s;",
		};
		const names = (globals: string[]): string[] => {
			const { host } = hostOf(sources, { globals });
			const files = inferProgramTypes(["/main.ts"], host);
			const main = files.get("/main.ts")!;
			const queries = new Types(main.types, main.parsed, {
				globals: globals.map(id => files.get(id)!.types),
			});
			const body = toAST(main.parsed).body;
			const last = body[body.length - 1];

			// The imported file's turn is before the importing one's.
			expect(
				[...files.keys()].indexOf("/b.ts"),
				globals.join(),
			).toBeLessThan([...files.keys()].indexOf("/a.ts"));
			expect(statements(main), globals.join()).toEqual([
				"1",
				"4",
				"Settings",
			]);

			return last.type === "ExpressionStatement"
				? (queries.getPropertyNames(last.expression) ?? [])
				: [];
		};

		// The blocks' members in the order of the list.
		expect(names(["/a.ts", "/d.ts", "/b.ts"])).toEqual(["a", "d"]);
		expect(names(["/d.ts", "/a.ts", "/b.ts"])).toEqual(["d", "a"]);
		expect(names(["/b.ts", "/d.ts", "/a.ts"])).toEqual(["d", "a"]);
	});

	it("are read once where there is one, and once where they are kept", () => {
		const one = hostOf(sources, { globals: ["/ambient.ts"] });

		inferProgramTypes(["/main.ts"], one.host);
		expect(one.read).toEqual(["/ambient.ts", "/main.ts", "/far.ts"]);

		const cache = new Map<string, ProgramFile<string>>();
		const kept = hostOf(sources, {
			globals: ["/ambient.ts", "/more.ts"],
			cache,
		});

		inferProgramTypes(["/main.ts"], kept.host);
		kept.read.length = 0;
		inferProgramTypes(["/main.ts"], kept.host);
		expect(kept.read).toEqual([]);
	});

	it("declare modules no file is looked up for", () => {
		const asked: string[] = [];
		const { host } = hostOf(
			{
				"/ambient.d.ts": `declare module "pkg" { export const version: string }`,
				"/second.d.ts": `declare module "later" { export { version } from "pkg"; }`,
				"/main.ts": `import { version } from "pkg"; import { version as later } from "later";
import { own } from "other"; version; later; own;`,
				"/pkg.ts": `export const version = 1;`,
				"/other.ts": `export const own = true;`,
			},
			{
				globals: ["/ambient.d.ts", "/second.d.ts"],
				resolve(specifier) {
					asked.push(specifier);

					return `/${specifier}.ts`;
				},
			},
		);
		const files = inferProgramTypes(["/main.ts"], host);
		const main = files.get("/main.ts") as ProgramFile<string>;

		expect(statements(main)).toEqual(["string", "string", "true"]);
		expect(asked).toEqual(["other"]);
		expect(Array.from(main.imports)).toEqual([["other", "/other.ts"]]);
		expect(files.has("/pkg.ts")).toBe(false);
	});

	it("are not known without them", () => {
		const files = inferProgramTypes(["/main.ts"], hostOf(sources).host);

		expect(statements(files.get("/main.ts")!)).toEqual([
			"unknown",
			"unknown",
			"unknown",
		]);
	});
});
