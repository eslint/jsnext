/**
 * @fileoverview A name bound in one scope.
 */

import type { Definition } from "./definition.js";
import {
	DEF_IMPORT_BINDING,
	DEF_TS_ENUM_NAME,
	DEF_TS_MODULE_NAME,
} from "./kinds.js";
import type { Reference } from "./reference.js";
import type { Scope } from "./scope.js";
import { GLOBAL_TYPE, GLOBAL_VALUE } from "./scope-buffer.js";

/**
 * A locally scoped name, together with everywhere it is declared and used.
 *
 * @template TNode How one node is represented.
 */
export class Variable<TNode> {
	/** The name as written in the source. */
	readonly name: string;

	/** The `Identifier` nodes that declare the name. */
	readonly identifiers: TNode[] = [];

	/**
	 * Every occurrence that resolved to this variable. Append through
	 * `addReference()` rather than directly, so that `readCount` and
	 * `writeCount` keep pace with it.
	 */
	readonly references: Reference<TNode>[] = [];

	/** How many of those occurrences read the variable. */
	readCount = 0;

	/**
	 * How many of them assign it. A read-write such as `x += 1` counts in
	 * both, so the two do not sum to `references.length`. An initializer is
	 * not an assignment and is not counted here: it sets `initialized`
	 * instead, so `let a = 1;` leaves this at 0.
	 */
	writeCount = 0;

	/**
	 * Whether some occurrence initializes the variable — a declarator's
	 * `= value`, or the binding a `for-in`/`for-of` head declares.
	 */
	initialized = false;

	/** Every declaration of the name. */
	readonly defs: Definition<TNode>[] = [];

	/** The scope the name is bound in. */
	readonly scope: Scope<TNode>;

	/** Whether a `with` statement could redirect a reference to this name. */
	tainted = false;

	/** Whether every reference comes from the variable's own function scope. */
	stack = true;

	/**
	 * Set by ESLint's own machinery to mark a variable as used. It is not
	 * written here, only carried, because rules expect the field to exist.
	 */
	eslintUsed = false;

	/**
	 * The variable's ID in the scope buffer it was rehydrated from, or `-1`
	 * on a variable the walk built directly. IDs are assigned when the buffer
	 * is written and never change, so this is the stable way to correlate a
	 * rehydrated variable with `Scopes` queries over the same buffer.
	 */
	symbolId = -1;

	/**
	 * For a global the analysis declared without any code — from the `lib`
	 * or the `globals` option — its `GLOBAL_*` characteristics: whether it is
	 * a value, a type, and writable. `0` for every other variable, including
	 * a global the file declares itself.
	 */
	globalCharacteristics = 0;

	/**
	 * Set on a `lib` global only, to whether a program may assign it — the
	 * field `@typescript-eslint/scope-manager` sets on its library variables
	 * and ESLint sets on a configured global, and the one `no-global-assign`
	 * reads. Declared rather than initialized, so no other variable carries
	 * it.
	 */
	declare writeable?: boolean;

	/**
	 * Creates a variable.
	 * @param name The name as written in the source.
	 * @param scope The scope the name is bound in.
	 */
	constructor(name: string, scope: Scope<TNode>) {
		this.name = name;
		this.scope = scope;
	}

	/**
	 * Records an occurrence of the variable and keeps the read and write
	 * counts and `initialized` current. The counts are what rules like `prefer-const` and
	 * `no-unused-vars` ask for, and asking them should not mean walking the
	 * reference list.
	 * @param reference The occurrence that resolved here.
	 * @returns Nothing.
	 */
	addReference(reference: Reference<TNode>): void {
		this.references.push(reference);

		if (reference.isRead()) {
			this.readCount++;
		}

		if (reference.isWrite()) {
			if (reference.init) {
				this.initialized = true;
			} else {
				this.writeCount++;
			}
		}
	}

	/**
	 * Whether the name can be used where a type is expected.
	 * @returns `true` when at least one declaration binds a type, when the
	 *      variable is a global that is a type, or when it has no
	 *      declarations and is no such global, as `arguments` is not.
	 */
	get isTypeVariable(): boolean {
		if (this.defs.length === 0) {
			return (
				this.globalCharacteristics === 0 ||
				(this.globalCharacteristics & GLOBAL_TYPE) !== 0
			);
		}

		return this.defs.some(def => def.isTypeDefinition);
	}

	/**
	 * Whether the name can be the leftmost one of a qualified type name, the
	 * `A` of `A.B` in type position.
	 * @returns `true` when at least one declaration is an import, an enum, or
	 *      a namespace, or when the variable has no declarations.
	 */
	get isTypeQualifiedNameVariable(): boolean {
		return (
			this.defs.length === 0 ||
			this.defs.some(
				def =>
					def.type === DEF_IMPORT_BINDING ||
					def.type === DEF_TS_ENUM_NAME ||
					def.type === DEF_TS_MODULE_NAME,
			)
		);
	}

	/**
	 * Whether the name can be used where a value is expected.
	 * @returns `true` when at least one declaration binds a value, when the
	 *      variable is a global that is a value, or when it has no
	 *      declarations and is no such global.
	 */
	get isValueVariable(): boolean {
		if (this.defs.length === 0) {
			return (
				this.globalCharacteristics === 0 ||
				(this.globalCharacteristics & GLOBAL_VALUE) !== 0
			);
		}

		return this.defs.some(def => def.isVariableDefinition);
	}
}
