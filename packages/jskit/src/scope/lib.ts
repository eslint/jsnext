/**
 * @fileoverview Turns `lib` names into the globals an analysis declares.
 *
 * The tables in `lib-tables.ts` hold one entry per `lib` name, each listing
 * the libs it pulls in and the globals its own file declares. A `lib` option
 * names any number of them, so what an analysis declares is the union over
 * every entry they reach, in a fixed order: depth first, each entry's
 * references before its own globals, every entry once. A name several
 * entries declare keeps its first position and gets the union of their
 * characteristics — `interface Promise<T>` in `es5` and `declare var
 * Promise` in `es2015.promise` make one global that is a writable value and
 * a type.
 *
 * `jskit-native` resolves the same strings the same way, and the order is
 * part of what makes the two scope buffers byte-identical.
 *
 * Resolution runs once per distinct `lib` list and is cached, so a run over
 * many files with the same configuration pays for it once.
 */

import { LIB_TABLE } from "./lib-tables.js";

/** The globals one `lib` list declares, in declaration order. */
export interface LibGlobals {
	/** The global names. */
	readonly names: readonly string[];

	/** Each name's `GLOBAL_*` characteristics, by position. */
	readonly characteristics: Uint8Array;

	/** Each name's position, for looking a referenced name up. */
	readonly positions: ReadonlyMap<string, number>;

	/** The list's names, lowercased and comma-joined: its cache key. */
	readonly key: string;
}

/** The `lib` an analysis gets when it is not told one. */
export const DEFAULT_LIB: readonly string[] = ["esnext"];

/**
 * The name `x as const` and `<const>x` write where a type goes. TypeScript's
 * grammar makes it a type reference and no `lib` file declares it, so an
 * analysis declares it itself, as a type, whatever the `lib` — the way
 * `@typescript-eslint/scope-manager` does.
 */
export const CONST_ASSERTION_NAME = "const";

/** Character code of `0`, the base the characteristics digits count from. */
const DIGIT_ZERO = 48;

/** Character code of `@`, which marks a reference to another `lib`. */
const AT = 64;

/** Resolved lists by their names, lowercased and comma-joined. */
const cache = /* @__PURE__ */ new Map<string, LibGlobals>();

/** Table entries by `lib` name, built on first use. */
let entries: Map<string, string> | null = null;

/**
 * Finds a `lib` name's table entry.
 * @param name The lowercased `lib` name.
 * @returns The entry.
 * @throws {TypeError} When no `lib` has the name.
 */
function entryFor(name: string): string {
	if (entries === null) {
		entries = new Map();

		for (const entry of LIB_TABLE) {
			const space = entry.indexOf(" ");

			entries.set(space === -1 ? entry : entry.slice(0, space), entry);
		}
	}

	const entry = entries.get(name);

	if (entry === undefined) {
		throw new TypeError(`Unknown lib "${name}".`);
	}

	return entry;
}

/**
 * Resolves a `lib` list into the globals it declares.
 * @param lib The `lib` names, in any case, as `tsconfig.json` accepts them.
 * @returns The globals, shared with every other caller of the same list.
 * @throws {TypeError} When a name is not a `lib` TypeScript defines.
 */
export function resolveLib(lib: Iterable<string>): LibGlobals {
	const requested: string[] = [];

	for (const name of lib) {
		requested.push(name.toLowerCase());
	}

	const key = requested.join(",");
	let resolved = cache.get(key);

	if (resolved !== undefined) {
		return resolved;
	}

	const names: string[] = [];
	const characteristics: number[] = [];
	const positions = new Map<string, number>();
	const visited = new Set<string>();

	/**
	 * Adds one entry's globals, after those of everything it pulls in.
	 * @param name The lowercased `lib` name.
	 * @returns Nothing.
	 */
	function visit(name: string): void {
		if (visited.has(name)) {
			return;
		}

		visited.add(name);

		const tokens = entryFor(name).split(" ");

		for (let i = 1; i < tokens.length; i++) {
			const token = tokens[i];
			const first = token.charCodeAt(0);

			if (first === AT) {
				visit(token.slice(1));
				continue;
			}

			const global = token.slice(1);
			const bits = first - DIGIT_ZERO;
			const position = positions.get(global);

			if (position === undefined) {
				positions.set(global, names.length);
				names.push(global);
				characteristics.push(bits);
			} else {
				characteristics[position] |= bits;
			}
		}
	}

	for (const name of requested) {
		visit(name);
	}

	resolved = {
		names,
		characteristics: Uint8Array.from(characteristics),
		positions,
		key,
	};
	cache.set(key, resolved);

	return resolved;
}
