/**
 * @fileoverview The name an `import type` binds. It is written as a
 * type, so the `K` of `import type { K }` means the class's instances
 * where a plain import's means its constructor, and the walk gives the
 * name no value's type.
 */

import { describe, expect, it } from "vitest";
import { analyze, inferProgramTypes, parse, Types } from "../../src/index.js";

/**
 * The type the queries give the first `K` a file writes.
 * @param main The file's text, which imports from `./base`.
 * @returns The type, as text.
 */
function nameOf(main: string): string {
	const sources: Record<string, string> = {
		"/main.ts": main,
		"/base.ts": "export class K { m = 1 }\nexport default class D {}",
	};
	const files = inferProgramTypes(["/main.ts"], {
		resolve: specifier => `/${specifier.slice(2)}.ts`,
		read(id) {
			const parsed = parse(sources[id], { source: true });

			return { parsed, scope: analyze(parsed, { sourceType: "module" }) };
		},
	});
	const file = files.get("/main.ts")!;
	const start = main.indexOf("K");

	return new Types(file.types, file.parsed).typeToString({
		type: "Identifier",
		start,
		end: start + 1,
	} as never);
}

describe("the name an import binds", () => {
	it("is the constructor for a class imported as a value", () => {
		expect(nameOf('import { K } from "./base";\nnew K().m;')).toBe(
			"typeof K",
		);
	});

	it("is given no value's type where it is imported as a type alone", () => {
		for (const main of [
			'import type { K } from "./base";\ndeclare const k: K; k.m;',
			'import { type K } from "./base";\ndeclare const k: K; k.m;',
			'import type K from "./base";\ndeclare const k: K; k;',
			'import type * as K from "./base";\ndeclare const k: K.K; k.m;',
			'import type { K } from "./base";\nexport { K };',
		]) {
			expect(nameOf(main), main).toBe("unknown");
		}
	});
});
