/**
 * @fileoverview The global scope's `set` when a `lib` is in effect: the
 * symbols the buffer holds, plus every other `lib` global on demand.
 *
 * The analysis declares only the `lib` globals some reference resolves to,
 * which keeps a buffer to the dozen names a file uses rather than the
 * hundreds its library defines. Rules look built-ins up by name, though —
 * `no-shadow` with `builtinGlobals` asks the global scope for `Promise` when
 * a function declares one, and the function's own references are exactly the
 * ones that never reached the global — so a name the buffer lacks is looked
 * up in the `lib` here and materialized the first time it is asked for.
 *
 * A materialized global is appended to the scope's `variables` as well, so
 * that `set` and `variables` keep agreeing on what they have handed out:
 * ESLint's own `addGlobals()` reaches a variable through `set` and then
 * expects every rule iterating `variables` to see it. What is never asked for
 * is never listed, so `variables` and `set`'s own iteration hold the
 * declared globals plus whatever has been looked up so far, not the whole
 * library.
 */

import type { LibGlobals } from "./lib.js";
import { GLOBAL_VALUE, GLOBAL_WRITABLE } from "./scope-buffer.js";
import type { Scope } from "./scope.js";
import { Variable } from "./variable.js";

/**
 * A global scope's variables by name, falling back to a `lib`.
 *
 * @template TNode How one node is represented.
 */
export class LibGlobalMap<TNode> extends Map<string, Variable<TNode>> {
	/** The global scope the map belongs to. */
	readonly #scope: Scope<TNode>;

	/** The library names fall back to. */
	readonly #lib: LibGlobals;

	/**
	 * Whether only type-only globals are looked up — `libReferences: "types"`,
	 * where every value name is the host's to declare.
	 */
	readonly #typesOnly: boolean;

	/**
	 * Creates an empty map.
	 * @param scope The global scope the map belongs to.
	 * @param lib The library names fall back to.
	 * @param typesOnly Whether to look up only globals that are not values.
	 */
	constructor(scope: Scope<TNode>, lib: LibGlobals, typesOnly = false) {
		super();
		this.#scope = scope;
		this.#lib = lib;
		this.#typesOnly = typesOnly;
	}

	/**
	 * The variable for a name, materializing a `lib` global the first time.
	 * @param name The name.
	 * @returns The variable, or `undefined` when neither the scope nor the
	 *      `lib` has the name.
	 */
	override get(name: string): Variable<TNode> | undefined {
		return super.get(name) ?? this.#materialize(name);
	}

	/**
	 * Whether the scope or the `lib` has a name.
	 * @param name The name.
	 * @returns `true` when `get()` would return a variable.
	 */
	override has(name: string): boolean {
		return super.has(name) || this.#position(name) !== undefined;
	}

	/**
	 * Creates the variable for a `lib` global the buffer has no symbol for.
	 * @param name The name.
	 * @returns The variable, or `undefined` when the `lib` lacks the name.
	 */
	#materialize(name: string): Variable<TNode> | undefined {
		const position = this.#position(name);

		if (position === undefined) {
			return undefined;
		}

		const variable = new Variable<TNode>(name, this.#scope);
		const characteristics = this.#lib.characteristics[position];

		variable.globalCharacteristics = characteristics;
		variable.writeable = (characteristics & GLOBAL_WRITABLE) !== 0;
		super.set(name, variable);
		this.#scope.variables.push(variable);

		return variable;
	}

	/**
	 * Where a name sits in the `lib`, if it may be looked up at all.
	 * @param name The name.
	 * @returns The position, or `undefined`.
	 */
	#position(name: string): number | undefined {
		const position = this.#lib.positions.get(name);

		if (
			position !== undefined &&
			this.#typesOnly &&
			(this.#lib.characteristics[position] & GLOBAL_VALUE) !== 0
		) {
			return undefined;
		}

		return position;
	}
}
