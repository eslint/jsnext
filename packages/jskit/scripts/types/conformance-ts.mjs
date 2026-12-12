/**
 * @fileoverview Spot-check of the type analysis' claims against
 * `ts.TypeChecker`.
 *
 * The type analysis has no reference implementation to diff buffers against,
 * but its *claims* are checkable: every positive answer `Types` gives —
 * `isTypeOf()`, `isNullish()`, `isNonNullish()`, `isArray()`, `isTuple()`, `isAwaitable()`,
 * and each list of what a type holds —
 * is a statement about runtime behavior that TypeScript's own checker can
 * confirm or contradict. This script runs a corpus through `inferTypes()`,
 * asks `Types` about every node the analysis recorded a type for, and holds
 * each positive claim up against `checker.getTypeAtLocation()` on the same
 * span.
 *
 * The comparison is one-directional by design. The analysis is syntax-
 * directed and conservative — silence is its answer whenever the program
 * does not state a type — so a node TypeScript can type and this analysis
 * cannot is correct behavior, not a miss. Only a positive claim the checker
 * contradicts is a defect.
 *
 * The checker runs with `noResolve`, so imports stay unresolved on both
 * sides: the analysis marks them foreign and claims nothing, and the
 * checker types them `any`, which this script skips as unjudgeable. That
 * keeps the comparison about what one file states, which is the analysis'
 * whole contract. Claims the checker cannot judge — a type involving
 * `any`, `unknown`, a type parameter, or a type-level operator — are
 * counted as `skipped` rather than graded.
 *
 * The corpus is working code other people wrote, and nearly all of it is
 * declaration files, so it holds almost no calls. The programs in
 * `tests/types/fixtures/conformance.json` are graded ahead of it on every
 * run, to reach what it does not: a call through an overloaded function, a
 * member read off an interface declared twice.
 *
 * One more list is graded with them:
 * `tests/types/fixtures/conformance-programs.json`, programs of several
 * files each. There the imports are resolved on both sides. The checker
 * is given the whole program, and `inferProgramTypes()` gives each file's
 * analysis the type buffers of the files it imports and of the program's
 * scripts, whose top-level names are its globals. So what a file says of
 * a type another file declares is graded as everything else is, and so is what
 * `resolveTypeExport()` finds for each name a file imports, against
 * `getAliasedSymbol()`.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	analyze,
	AstReader,
	inferProgramTypes,
	inferTypes,
	NODE_KIND_NAMES,
	NT_NODE,
	NT_TYPE,
	parse,
	RC_NODE,
	RC_SIGNATURE,
	resolveTypeExport,
	TY_NODE,
	TYF_BIGINT,
	TYF_BIGINT_LITERAL,
	TYF_BOOLEAN,
	TYF_BOOLEAN_LITERAL,
	TYF_NULL,
	TYF_NUMBER,
	TYF_NUMBER_LITERAL,
	TYF_STRING,
	TYF_STRING_LITERAL,
	TYF_SYMBOL,
	TYF_TEMPLATE_LITERAL,
	TYF_TYPE_PARAMETER,
	TYF_UNDEFINED,
	TYF_UNION,
	TYF_UNIQUE_SYMBOL,
	TYF_VOID,
	TYPE_INTRINSIC_COUNT,
	Types,
	typeExportsOf,
	TypesBufferReader,
} from "../../dist/jskit.js";

/*
 * The checker to grade against. A third argument names another installed
 * package with the same API, `typescript-6` say, so one run can be
 * repeated against each version a rule may meet.
 */
const { default: ts } = await import(process.argv[4] ?? "typescript");

/** The `typeof` answers `Types.isTypeOf()` accepts. */
const TYPEOF_NAMES = [
	"string",
	"number",
	"bigint",
	"boolean",
	"symbol",
	"undefined",
	"object",
	"function",
];

/**
 * Type flags the checker cannot be graded on: `any` and `unknown` admit
 * everything, `never` admits nothing, and the rest are type-level
 * machinery whose runtime category depends on an instantiation this
 * single-file view never sees.
 */
const UNJUDGEABLE =
	ts.TypeFlags.Any |
	ts.TypeFlags.Unknown |
	ts.TypeFlags.Never |
	ts.TypeFlags.TypeParameter |
	ts.TypeFlags.Index |
	ts.TypeFlags.IndexedAccess |
	ts.TypeFlags.Conditional |
	ts.TypeFlags.Substitution;

/**
 * What the checker has where it could not resolve a type, since nothing
 * is resolved across files here, or where it narrowed every possibility
 * away. A list of what such a type holds compares with nothing.
 */
const UNSETTLED = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;

/**
 * Collects every TypeScript file under a directory.
 * @param dir The directory to walk.
 * @param out Where to collect the paths.
 * @param depth How deep the walk already is.
 * @returns The collected paths.
 */
function walk(dir, out = [], depth = 0) {
	if (depth > 7) {
		return out;
	}

	let entries;

	try {
		entries = readdirSync(dir);
	} catch {
		return out;
	}

	for (const name of entries) {
		const full = join(dir, name);
		let stats;

		try {
			stats = statSync(full);
		} catch {
			continue;
		}

		if (stats.isDirectory()) {
			walk(full, out, depth + 1);
		} else if (/\.(ts|mts|cts|tsx)$/u.test(name) && stats.size < 900_000) {
			out.push(full);
		}
	}

	return out;
}

/**
 * The `typeof` category of one non-union type, or `null` when the checker
 * cannot commit to one.
 * @param type The checker's type.
 * @param checker The checker it came from.
 * @returns The `typeof` answer values of the type produce, or `null`.
 */
function categoryOf(type, checker) {
	const flags = type.flags;

	if ((flags & UNJUDGEABLE) !== 0) {
		return null;
	}

	if ((flags & ts.TypeFlags.StringLike) !== 0) {
		return "string";
	}

	if ((flags & ts.TypeFlags.NumberLike) !== 0) {
		return "number";
	}

	if ((flags & ts.TypeFlags.BigIntLike) !== 0) {
		return "bigint";
	}

	if ((flags & ts.TypeFlags.BooleanLike) !== 0) {
		return "boolean";
	}

	if ((flags & ts.TypeFlags.ESSymbolLike) !== 0) {
		return "symbol";
	}

	if ((flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)) !== 0) {
		return "undefined";
	}

	if ((flags & ts.TypeFlags.Null) !== 0) {
		return "object";
	}

	/*
	 * An intersection with a callable member — `{ kind: K } & Validator` —
	 * is a function at runtime, and the checker resolves the combined
	 * signatures when asked about the intersection itself. Otherwise a
	 * primitive constituent pins the answer — `string & Brand` is a
	 * string, whichever side the brand is written on — and only an
	 * all-object intersection is an object.
	 */
	if (type.isIntersection()) {
		if (callableOf(type, checker)) {
			return "function";
		}

		let sawObject = false;

		for (const part of type.types) {
			const category = categoryOf(part, checker);

			if (category === null) {
				continue;
			}

			if (category === "object" || category === "function") {
				sawObject = true;
				continue;
			}

			return category;
		}

		return sawObject ? "object" : null;
	}

	if ((flags & (ts.TypeFlags.Object | ts.TypeFlags.NonPrimitive)) !== 0) {
		return callableOf(type, checker) ? "function" : "object";
	}

	return null;
}

/**
 * Whether values of a type can be called or constructed, which is what
 * makes `typeof` answer `"function"`.
 * @param type The checker's type.
 * @param checker The checker it came from.
 * @returns `true` when the type has a call or construct signature.
 */
function callableOf(type, checker) {
	return (
		checker.getSignaturesOfType(type, ts.SignatureKind.Call).length > 0 ||
		checker.getSignaturesOfType(type, ts.SignatureKind.Construct).length > 0
	);
}

/**
 * The union constituents of a checker type, or the type itself.
 * @param type The checker's type.
 * @returns The constituents.
 */
function partsOf(type) {
	return type.isUnion() ? type.types : [type];
}

/**
 * Grades one `typeof` claim.
 * @param name The claimed `typeof` answer.
 * @param type The checker's type at the same node.
 * @param checker The checker it came from.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeTypeOf(name, type, checker, sourceFile) {
	for (const part of partsOf(type)) {
		/*
		 * Declaration merging across files is outside the analysis'
		 * single-file contract: `interface ArrayConstructor` in one lib
		 * file gains its construct signatures from another, so what the
		 * checker knows about such a symbol's structure is not what one
		 * file states. Structural claims on such a type are ungradeable.
		 * A symbol whose declarations are all in this file is graded like
		 * any other: overloads and merged interfaces are stated here.
		 */
		if (
			(name === "object" || name === "function") &&
			mergedElsewhere(part, sourceFile)
		) {
			return "skip";
		}

		const category = categoryOf(part, checker);

		if (category === null) {
			return "skip";
		}

		if (category !== name) {
			return "disagree";
		}
	}

	return "agree";
}

/**
 * Whether a type's symbol has more than one declaration and any of them is
 * outside the file under test — declaration merging a single-file analysis
 * never promises to see.
 * @param type The checker's type.
 * @param sourceFile The file the claim was made about.
 * @returns `true` when the symbol is multiply declared across files.
 */
function mergedElsewhere(type, sourceFile) {
	const symbol = type.aliasSymbol ?? type.symbol;

	return Boolean(
		symbol !== undefined &&
		symbol.declarations !== undefined &&
		symbol.declarations.length > 1 &&
		symbol.declarations.some(
			declaration => declaration.getSourceFile() !== sourceFile,
		),
	);
}

/** A file of the standard library, by its path. */
const LIBRARY_FILE = /[\\/]lib[\\/]lib\.[^\\/]+\.d\.ts$/u;

/** A file of the library that describes a host, not the language. */
const HOST_LIBRARY_FILE =
	/[\\/]lib[\\/]lib\.(?:dom|webworker|scripthost)\b[^\\/]*\.d\.ts$/u;

/**
 * The paths of the files whose buffers the queries over the file under
 * test were given as globals.
 */
let globalFiles = new Set();

/**
 * The names of the members the program's scripts add to a type of the
 * standard library. The library the checker reads may be a later one
 * than the analysis's copy, so such a type's list is graded by these:
 * each has to be listed, and nothing the checker does not list.
 * @param type The checker's type.
 * @param sourceFile The file the claim was made about.
 * @returns The names, or `null` for a type no script given adds to,
 *      and for one the file under test declares part of itself.
 */
function addedByGlobals(type, sourceFile) {
	const declarations = (type.target ?? type).symbol?.declarations;

	if (
		declarations === undefined ||
		declarations.some(
			declaration => declaration.getSourceFile() === sourceFile,
		) ||
		!declarations.some(declaration =>
			LIBRARY_FILE.test(declaration.getSourceFile().fileName),
		)
	) {
		return null;
	}

	const added = declarations.filter(
		declaration =>
			globalFiles.has(declaration.getSourceFile().fileName) &&
			ts.isInterfaceDeclaration(declaration),
	);

	return added.length === 0
		? null
		: added.flatMap(declaration =>
				declaration.members
					.filter(member => member.name !== undefined)
					.map(member =>
						ts.isStringLiteral(member.name) ||
						ts.isIdentifier(member.name)
							? member.name.text
							: member.name.getText(),
					),
			);
}

/**
 * The names of the members the file under test adds to a type of the
 * standard library in its own text, as a script does at its top. Such a
 * type's list is graded as one a script given adds to is: by these, and
 * by what the checker lists.
 * @param type The checker's type.
 * @param sourceFile The file the claim was made about.
 * @returns The names, or `null` for a type the file adds nothing to,
 *      and for one a third file declares part of.
 */
function addedBySelf(type, sourceFile) {
	const declarations = (type.target ?? type).symbol?.declarations;

	/*
	 * The analysis has the ECMAScript library and no other: what a script
	 * adds to a type of the DOM is merged with declarations it never
	 * sees, as what it adds to another script's is.
	 */
	if (
		declarations === undefined ||
		!declarations.some(
			declaration =>
				declaration.getSourceFile() !== sourceFile &&
				LIBRARY_FILE.test(declaration.getSourceFile().fileName),
		) ||
		declarations.some(declaration => {
			const name = declaration.getSourceFile().fileName;

			return (
				declaration.getSourceFile() !== sourceFile &&
				(!LIBRARY_FILE.test(name) || HOST_LIBRARY_FILE.test(name))
			);
		})
	) {
		return null;
	}

	const added = declarations.filter(
		declaration =>
			declaration.getSourceFile() === sourceFile &&
			ts.isInterfaceDeclaration(declaration),
	);

	return added.length === 0
		? null
		: added.flatMap(declaration =>
				declaration.members
					.filter(member => member.name !== undefined)
					.map(member =>
						ts.isStringLiteral(member.name) ||
						ts.isIdentifier(member.name)
							? member.name.text
							: member.name.getText(),
					),
			);
}

/**
 * Whether a union was written with a name another file declares too: an
 * alias the checker reads from the first declaration it met, which may
 * list other types than the one in the file under test.
 * @param type The checker's type.
 * @param sourceFile The file the claim was made about.
 * @param depth How many unions remain to enter.
 * @returns `true` when a name in it is declared across files.
 */
function namedElsewhere(type, sourceFile, depth) {
	if (mergedElsewhere(type, sourceFile)) {
		return true;
	}

	// What the union was written as, before the checker flattened it.
	const written = type.origin ?? type;

	return (
		depth > 0 &&
		written.isUnion() &&
		written.types.some(part => namedElsewhere(part, sourceFile, depth - 1))
	);
}

/**
 * Grades a nullishness claim: every constituent must be `null`,
 * `undefined`, or `void`.
 * @param type The checker's type at the same node.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeNullish(type) {
	const nullish =
		ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

	for (const part of partsOf(type)) {
		if ((part.flags & UNJUDGEABLE) !== 0) {
			return "skip";
		}

		if ((part.flags & nullish) === 0) {
			return "disagree";
		}
	}

	return "agree";
}

/**
 * Grades a claim that a value is never nullish: no constituent may be
 * `null`, `undefined`, or `void`.
 * @param type The checker's type at the same node.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeNonNullish(type) {
	const nullish =
		ts.TypeFlags.Null | ts.TypeFlags.Undefined | ts.TypeFlags.Void;

	for (const part of partsOf(type)) {
		if ((part.flags & UNJUDGEABLE) !== 0) {
			return "skip";
		}

		if ((part.flags & nullish) !== 0) {
			return "disagree";
		}
	}

	return "agree";
}

/**
 * Grades an array or tuple claim. A tuple counts as an array — that is what
 * `Array.isArray()` says — but not the other way around.
 * @param type The checker's type at the same node.
 * @param checker The checker it came from.
 * @param tuple Whether the claim was `isTuple()` rather than `isArray()`.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeArray(type, checker, tuple) {
	for (const part of partsOf(type)) {
		if ((part.flags & UNJUDGEABLE) !== 0) {
			return "skip";
		}

		if (
			tuple
				? !checker.isTupleType(part)
				: !checker.isArrayType(part) && !checker.isTupleType(part)
		) {
			return "disagree";
		}
	}

	return "agree";
}

/**
 * Grades an awaitability claim: the non-nullable type must have a `then`
 * member, which is both what the analysis looked for and what `await`
 * dispatches on.
 * @param type The checker's type at the same node.
 * @param checker The checker it came from.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeAwaitable(type, checker) {
	for (const part of partsOf(type)) {
		if ((part.flags & UNJUDGEABLE) !== 0) {
			return "skip";
		}
	}

	const then = checker.getNonNullableType(type).getProperty("then");

	return then === undefined ? "disagree" : "agree";
}

/**
 * Whether a node is a class or enum declaration, whose name binds a value
 * *and* declares a type.
 * @param tsNode The checker's node.
 * @returns `true` for a class or enum declaration.
 */
function declaresBoth(tsNode) {
	return (
		ts.isClassDeclaration(tsNode) ||
		ts.isClassExpression(tsNode) ||
		ts.isEnumDeclaration(tsNode)
	);
}

/**
 * The checker's type for a node, with one reconciliation: at a class or
 * enum declaration — and on its name — the checker answers with the *type*
 * the declaration declares, while the analysis records the binding's
 * *value*: the constructor, or the enum object. The symbol's value type is
 * the checker's spelling of the same answer.
 * @param tsNode The checker's node.
 * @param checker The checker it belongs to.
 * @returns The type to grade against.
 */
function typeAt(tsNode, checker) {
	let name = null;

	if (declaresBoth(tsNode) && tsNode.name !== undefined) {
		name = tsNode.name;
	} else if (
		ts.isIdentifier(tsNode) &&
		declaresBoth(tsNode.parent) &&
		tsNode.parent.name === tsNode
	) {
		name = tsNode;
	}

	if (name === null && ts.isIdentifier(tsNode)) {
		/*
		 * `class X extends Base` — the analysis reads `Base` as the value
		 * expression it is, the constructor, while the checker reports the
		 * heritage type. The symbol's value type is the checker's spelling
		 * of the constructor.
		 */
		const parent = tsNode.parent;

		if (
			(ts.isExpressionWithTypeArguments(parent) &&
				parent.expression === tsNode) ||
			ts.isExportAssignment(parent)
		) {
			name = tsNode;
		}
	}

	if (name !== null) {
		const symbol = checker.getSymbolAtLocation(name);

		if (symbol !== undefined) {
			return checker.getTypeOfSymbolAtLocation(symbol, tsNode);
		}
	}

	return checker.getTypeAtLocation(tsNode);
}

/** The declarations whose calls answer by the signature the call resolves to. */
const SIGNATURE_KINDS = new Set([
	ts.SyntaxKind.FunctionDeclaration,
	ts.SyntaxKind.MethodDeclaration,
	ts.SyntaxKind.MethodSignature,
	ts.SyntaxKind.Constructor,
]);

/**
 * Whether a symbol's or a signature's JSDoc tags say `@deprecated`.
 * @param tagged The symbol or signature, or `undefined`.
 * @param checker The type checker.
 * @returns `true` when the tag is there.
 */
function hasDeprecatedTag(tagged, checker) {
	return (
		tagged !== undefined &&
		tagged.getJsDocTags(checker).some(tag => tag.name === "deprecated")
	);
}

/**
 * Grades a claim that an identifier names something deprecated, the way
 * `@typescript-eslint/no-deprecated` decides it: a call of a function or
 * a method by the signature it resolves to, and every other name by its
 * symbol, an import followed to what it names.
 * @param tsNode The checker's node for the identifier.
 * @param checker The type checker.
 * @returns `"agree"` or `"disagree"`.
 */
function gradeDeprecated(tsNode, checker) {
	if (!ts.isIdentifier(tsNode) && !ts.isPrivateIdentifier(tsNode)) {
		return "disagree";
	}

	const parent = tsNode.parent;
	let symbol;

	if (ts.isShorthandPropertyAssignment(parent)) {
		symbol = checker.getShorthandAssignmentValueSymbol(parent);
	} else if (ts.isExportSpecifier(parent)) {
		symbol = checker.getExportSpecifierLocalTargetSymbol(parent);
	} else {
		symbol = checker.getSymbolAtLocation(tsNode);
	}

	if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) {
		symbol = checker.getAliasedSymbol(symbol);
	}

	let callee = tsNode;
	let call = parent;

	if (ts.isPropertyAccessExpression(parent) && parent.name === tsNode) {
		callee = parent;
		call = parent.parent;
	}

	const signature =
		(ts.isCallExpression(call) || ts.isNewExpression(call)) &&
		call.expression === callee
			? checker.getResolvedSignature(call)
			: undefined;
	const first = symbol?.declarations?.[0];

	if (
		signature !== undefined &&
		first !== undefined &&
		SIGNATURE_KINDS.has(first.kind)
	) {
		return hasDeprecatedTag(signature, checker) ? "agree" : "disagree";
	}

	return hasDeprecatedTag(symbol, checker) ||
		hasDeprecatedTag(signature, checker)
		? "agree"
		: "disagree";
}

/**
 * Whether a type, or a type it extends, is declared in part outside the
 * file under test: the standard library's files add to each other's
 * interfaces, and a single-file analysis sees one of them.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @param depth How many bases remain to follow.
 * @returns `true` when part of the structure is merged in from elsewhere.
 */
function heritageMergedElsewhere(type, checker, sourceFile, depth) {
	if (mergedElsewhere(type, sourceFile)) {
		return true;
	}

	if (depth === 0 || (type.flags & ts.TypeFlags.Object) === 0) {
		return false;
	}

	const target = type.target ?? type;

	if ((target.objectFlags & ts.ObjectFlags.ClassOrInterface) === 0) {
		return false;
	}

	return checker
		.getBaseTypes(target)
		.some(base =>
			heritageMergedElsewhere(base, checker, sourceFile, depth - 1),
		);
}

/** The flags of a primitive, whose members are a library interface's. */
const BOXED =
	ts.TypeFlags.StringLike |
	ts.TypeFlags.NumberLike |
	ts.TypeFlags.BooleanLike |
	ts.TypeFlags.BigIntLike |
	ts.TypeFlags.ESSymbolLike;

/**
 * Whether the structure the checker reads a type's members from is more
 * than the analysis has: part of it merged in from another file. A
 * primitive's members are those of the interface the standard library
 * boxes it as, and the analysis has the whole library, so what counts
 * there is a declaration outside both the library and the file.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `true` when part of the structure is out of the analysis's
 *      reach.
 */
function structureOutOfReach(type, checker, sourceFile) {
	const apparent = checker.getApparentType(type);

	if ((type.flags & BOXED) === 0) {
		return heritageMergedElsewhere(apparent, checker, sourceFile, 8);
	}

	return Boolean(
		apparent.symbol?.declarations?.some(declaration => {
			const declaredIn = declaration.getSourceFile();

			return (
				declaredIn !== sourceFile &&
				!LIBRARY_FILE.test(declaredIn.fileName)
			);
		}),
	);
}

/**
 * How two lists of names differ, for a disagreement's report.
 * @param claimed The names the analysis lists.
 * @param expected The names the checker lists.
 * @returns What each has that the other lacks.
 */
function differenceOf(claimed, expected) {
	const extra = claimed.filter(name => !expected.includes(name));
	const missing = expected.filter(name => !claimed.includes(name));

	return `extra=[${extra.slice(0, 6)}] missing=[${missing.slice(0, 6)}]`;
}

/**
 * The name a property is listed under by `Types.propertyNamesById()`: a
 * private name as it is written, where the checker's symbol is named
 * `__#1@#x`.
 * @param symbol The property's symbol.
 * @returns The name.
 */
function propertyName(symbol) {
	const mangled = /^__#\d+@(#.+)$/u.exec(symbol.name);

	// A member under a well-known symbol is named `__@iterator@8`.
	const keyed = /^__@(\w+)@\d+$/u.exec(symbol.name);

	if (keyed !== null) {
		/*
		 * The symbol the member is under: a well-known one is a member
		 * of `SymbolConstructor`, and one the program made is not. The
		 * checker keeps it as the type the member's name has, and the
		 * queries list the second by its name alone, `[key]`.
		 */
		const under = symbol.links?.nameType?.symbol;

		return under === undefined ||
			under.parent?.escapedName === "SymbolConstructor"
			? `[Symbol.${keyed[1]}]`
			: `[${keyed[1]}]`;
	}

	return mangled === null ? symbol.name : mangled[1];
}

/** What kind of constituent each of the analysis's type flags makes. */
const CONSTITUENT_KINDS = [
	[TYF_STRING, "string"],
	[TYF_STRING_LITERAL, "string literal"],
	[TYF_TEMPLATE_LITERAL, "string literal"],
	[TYF_NUMBER, "number"],
	[TYF_NUMBER_LITERAL, "number literal"],
	[TYF_BIGINT, "bigint"],
	[TYF_BIGINT_LITERAL, "bigint literal"],
	[TYF_BOOLEAN_LITERAL, "boolean"],
	[TYF_SYMBOL, "symbol"],
	[TYF_UNIQUE_SYMBOL, "unique symbol"],
	[TYF_UNDEFINED, "undefined"],
	[TYF_NULL, "null"],
	[TYF_VOID, "void"],
];

/** The same for the checker's type flags. */
const TS_CONSTITUENT_KINDS = [
	[ts.TypeFlags.String, "string"],
	[ts.TypeFlags.StringLiteral, "string literal"],
	[ts.TypeFlags.TemplateLiteral, "string literal"],
	[ts.TypeFlags.Number, "number"],
	[ts.TypeFlags.NumberLiteral, "number literal"],
	[ts.TypeFlags.BigInt, "bigint"],
	[ts.TypeFlags.BigIntLiteral, "bigint literal"],
	[ts.TypeFlags.BooleanLiteral, "boolean"],
	[ts.TypeFlags.ESSymbol, "symbol"],
	[ts.TypeFlags.UniqueESSymbol, "unique symbol"],
	[ts.TypeFlags.Undefined, "undefined"],
	[ts.TypeFlags.Null, "null"],
	[ts.TypeFlags.Void, "void"],
];

/**
 * The kind of each constituent of the type the analysis holds, a union
 * named by an alias read through: which primitive each is, or `other`.
 * A `boolean` is the two literals the checker has for it.
 * @param queries The `Types` object.
 * @param type The type ID.
 * @param depth How many aliases deep to look.
 * @returns The kinds, one for a type that is no union.
 */
function constituentKinds(queries, type, depth) {
	const resolved = queries.resolveTypeId(type);
	const parts = queries.constituentTypeIds(resolved);

	if (parts.length >= 2 && depth !== 0) {
		return parts.flatMap(part =>
			constituentKinds(queries, part, depth - 1),
		);
	}

	const flags = queries.typeFlagsById(resolved);

	if (flags === TYF_BOOLEAN) {
		return ["boolean", "boolean"];
	}

	return [CONSTITUENT_KINDS.find(([flag]) => flag === flags)?.[1] ?? "other"];
}

/**
 * Whether the checker holds a union of the same kinds of constituents
 * as the analysis does. Where it has narrowed the union — to fewer, or
 * a `string` to the literal `""` — the two are different types, and
 * what one lists says nothing of the other.
 * @param kinds What `constituentKinds()` found.
 * @param type The checker's type.
 * @returns `true` when the two compare.
 */
function sameUnionKinds(kinds, type) {
	if (kinds.length < 2) {
		return true;
	}

	if (!type.isUnion() || type.types.length !== kinds.length) {
		return false;
	}

	const expected = type.types
		.map(
			part =>
				TS_CONSTITUENT_KINDS.find(
					([flag]) => (part.flags & flag) !== 0,
				)?.[1] ?? "other",
		)
		.sort();

	return kinds
		.slice()
		.sort()
		.every((kind, index) => kind === expected[index]);
}

/**
 * Grades a claim to list every property of a type, against
 * `getPropertiesOfType()`.
 * @param names The names the analysis lists.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeProperties(names, type, checker, sourceFile) {
	// Unresolved to the checker, or narrowed away: nothing to compare.
	if ((type.flags & UNSETTLED) !== 0) {
		return "skip";
	}

	const added =
		addedByGlobals(type, sourceFile) ?? addedBySelf(type, sourceFile);

	if (added !== null) {
		const listed = checker.getPropertiesOfType(type).map(propertyName);

		return added.every(name => names.includes(name)) &&
			names.every(name => listed.includes(name))
			? "agree"
			: "disagree";
	}

	// A type parameter's properties are its constraint's.
	if (structureOutOfReach(type, checker, sourceFile)) {
		return "skip";
	}

	// A union has what every constituent has, wherever each is declared.
	if (
		type.isUnion() &&
		type.types.some(part => structureOutOfReach(part, checker, sourceFile))
	) {
		return "skip";
	}

	const expected = checker.getPropertiesOfType(type).map(propertyName);

	if (
		expected.length !== names.length ||
		!expected.every(name => names.includes(name))
	) {
		return "disagree";
	}

	// The order is a claim too, wherever both read the one type.
	return !orderIsRead(type) ||
		expected.every((name, index) => name === names[index])
		? "agree"
		: "disagree";
}

/**
 * Whether the order the analysis lists a type's members in is held to
 * the checker's. It is for every type but two kinds. A union's order
 * turns on which constituent the checker made first, which the analysis
 * does not claim to know. And an intersection is no type the analysis
 * lists the members of, so a list graded against one is the list of
 * some other type: `this` narrowed to a subclass, say, which the
 * checker reads as `this & Sub`.
 * @param type The checker's type.
 * @returns `false` for a list that is graded as a set.
 */
function orderIsRead(type) {
	return !type.isUnionOrIntersection();
}

/**
 * Grades a claim to list the types a class or an interface extends,
 * against `getBaseTypes()`: as many, under the same names.
 * @param names The name of each base the analysis lists, `null` for one
 *      it has no name for.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeBases(names, type, checker, sourceFile) {
	if ((type.flags & UNSETTLED) !== 0) {
		return "skip";
	}

	// `this`, narrowed: an intersection with the `this` type.
	if (
		(type.flags & ts.TypeFlags.Intersection) !== 0 &&
		type.types.some(part => (part.flags & ts.TypeFlags.TypeParameter) !== 0)
	) {
		return "skip";
	}

	if ((type.flags & ts.TypeFlags.Object) === 0) {
		return "disagree";
	}

	const target = type.target ?? type;

	if ((target.objectFlags & ts.ObjectFlags.ClassOrInterface) === 0) {
		return "disagree";
	}

	if (mergedElsewhere(target, sourceFile)) {
		return "skip";
	}

	const expected = checker.getBaseTypes(target);

	/*
	 * With nothing resolved, a base imported from another file is an
	 * error to the checker, and it lists none.
	 */
	if (
		expected.length !== names.length &&
		declaredHeritage(target) === names.length
	) {
		return "skip";
	}

	return expected.length === names.length &&
		expected.every((base, index) => {
			const symbol = base.aliasSymbol ?? base.symbol;

			return (
				names[index] === null ||
				names[index] === "export=" ||
				symbol === undefined ||
				symbol.name === names[index]
			);
		})
		? "agree"
		: "disagree";
}

/**
 * How many types a class's or an interface's declarations write after
 * `extends`.
 * @param type The checker's class or interface type.
 * @returns The count over every declaration.
 */
function declaredHeritage(type) {
	let count = 0;

	for (const declaration of type.symbol?.declarations ?? []) {
		for (const clause of declaration.heritageClauses ?? []) {
			if (clause.token === ts.SyntaxKind.ExtendsKeyword) {
				count += clause.types.length;
			}
		}
	}

	return count;
}

/**
 * Grades a claim to list the index signatures of a type, against
 * `getIndexInfosOfType()`: the same keys, each readonly or not as the
 * checker has it.
 * @param keys The key type of each signature the analysis lists, after
 *      `readonly` where it is.
 * @param types The type of each, where it is a primitive or a union of
 *      them, and `null` for any other.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeIndexes(keys, types, type, checker, sourceFile) {
	if ((type.flags & UNSETTLED) !== 0) {
		return "skip";
	}

	if (structureOutOfReach(type, checker, sourceFile)) {
		return "skip";
	}

	const expected = checker
		.getIndexInfosOfType(checker.getApparentType(type))
		.map(
			info =>
				`${info.isReadonly ? "readonly " : ""}${checker.typeToString(info.keyType)}`,
		);

	if (
		expected.length !== keys.length ||
		!expected.every(key => keys.includes(key))
	) {
		return "disagree";
	}

	// A type the analysis gives a signature is the checker's, in any order.
	for (const info of checker.getIndexInfosOfType(
		checker.getApparentType(type),
	)) {
		const key = `${info.isReadonly ? "readonly " : ""}${checker.typeToString(info.keyType)}`;
		const claimed = types[keys.indexOf(key)];

		if (
			claimed !== null &&
			claimed.split(" | ").sort().join() !==
				checker.typeToString(info.type).split(" | ").sort().join()
		) {
			return "disagree";
		}
	}

	return "agree";
}

/**
 * Grades a claim to list the type arguments of a type, against
 * `getTypeArguments()`: as many, and the same type wherever the
 * analysis names an intrinsic type or a type parameter.
 * @param names The name of each argument that is one of those, `null`
 *      for any other.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeTypeArguments(names, type, checker, sourceFile) {
	if (
		(type.flags & UNJUDGEABLE) !== 0 ||
		mergedElsewhere(type.target ?? type, sourceFile)
	) {
		return "skip";
	}

	// A type that takes none is no reference to the checker.
	const expected =
		(type.flags & ts.TypeFlags.Object) !== 0 &&
		(type.objectFlags & ts.ObjectFlags.Reference) !== 0
			? checker.getTypeArguments(type)
			: [];

	return expected.length === names.length &&
		expected.every(
			(argument, index) =>
				names[index] === null ||
				// A type parameter is compared by its name.
				(argument.flags & UNJUDGEABLE & ~ts.TypeFlags.TypeParameter) !==
					0 ||
				// `[...U]` is `U` to the analysis, and a tuple to the checker.
				checker.typeToString(argument) === `[...${names[index]}]` ||
				checker.typeToString(argument) === names[index],
		)
		? "agree"
		: "disagree";
}

/**
 * Grades a claim about what `await` makes of a type, against
 * `getAwaitedType()`: the type itself where the analysis says awaiting
 * changes nothing, and otherwise another type — the same one, wherever
 * the analysis names an intrinsic type.
 * @param same Whether the analysis answers with the type itself.
 * @param name The name of the awaited type when it is an intrinsic one,
 *      `null` for any other.
 * @param parts What `unionNames()` made of the awaited type.
 * @param type The checker's type.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeAwaited(same, name, parts, type, checker, sourceFile) {
	if (
		partsOf(type).some(part => (part.flags & UNJUDGEABLE) !== 0) ||
		heritageMergedElsewhere(type, checker, sourceFile, 8)
	) {
		return "skip";
	}

	const expected = checker.getAwaitedType(type);

	if (expected === undefined) {
		return "skip";
	}

	if (same) {
		return expected === type ? "agree" : "disagree";
	}

	return expected !== type &&
		(name === null || checker.typeToString(expected) === name) &&
		sameConstituents(parts, expected, checker)
		? "agree"
		: "disagree";
}

/**
 * The constituents of a union the analysis answers with, which may be
 * one a query made: the name of each that is an intrinsic type, `null`
 * for any other.
 * @param queries The analysis' queries.
 * @param type The answer's type ID.
 * @returns The names, or `null` for an answer that is no union.
 */
function unionNames(queries, type) {
	if (
		type < TYPE_INTRINSIC_COUNT ||
		(queries.typeFlagsById(type) & TYF_UNION) === 0
	) {
		return null;
	}

	return queries
		.constituentTypeIds(type)
		.map(part =>
			part < TYPE_INTRINSIC_COUNT ? queries.typeToStringById(part) : null,
		);
}

/**
 * Whether a union the analysis answers with is the checker's: as many
 * constituents, and every intrinsic type among them one of the
 * checker's.
 * @param names What `unionNames()` made of the answer.
 * @param expected The checker's answer.
 * @param checker The type checker.
 * @returns `true` for an answer that is no union, which has nothing to
 *      compare here, and for a union that matches.
 */
function sameConstituents(names, expected, checker) {
	if (names === null) {
		return true;
	}

	const parts = partsOf(expected).map(part => checker.typeToString(part));

	return (
		parts.length === names.length &&
		names.every(name => name === null || parts.includes(name))
	);
}

/**
 * The checker's own type for the name of an intrinsic type.
 * @param name The name, as `Types.typeToStringById()` spells it.
 * @param checker The type checker.
 * @returns The type, or `undefined` for a name with none.
 */
function intrinsicType(name, checker) {
	switch (name) {
		case "any":
			return checker.getAnyType();
		case "unknown":
			return checker.getUnknownType();
		case "never":
			return checker.getNeverType();
		case "void":
			return checker.getVoidType();
		case "undefined":
			return checker.getUndefinedType();
		case "null":
			return checker.getNullType();
		case "string":
			return checker.getStringType();
		case "number":
			return checker.getNumberType();
		case "bigint":
			return checker.getBigIntType();
		case "boolean":
			return checker.getBooleanType();
		case "symbol":
			return checker.getESSymbolType();
		case "object":
			return checker.getNonPrimitiveType();
		case "true":
			return checker.getTrueType();
		case "false":
			return checker.getFalseType();
		default:
			return undefined;
	}
}

/**
 * Grades a claim about a type the analysis derives from another, against
 * what the checker derives.
 *
 * Where the two hold the same type for the node, the answers have to
 * match: the checker's is the intrinsic type the analysis names, or —
 * where the analysis answers with the type it was asked about — that
 * type again, assignable each way, since the checker may build the same
 * union anew. Any other answer names a type of the program, which has
 * no counterpart to compare, and is taken as it is.
 *
 * The analysis may hold a wider type for a node than the checker does:
 * the declared type where the checker narrowed, `number` where the
 * checker kept `-1`. What it derives from that is right about what it
 * holds and need not be what the checker derives from less, so there
 * the answer is only held to cover the checker's: an intrinsic type the
 * checker's answer is assignable to. It may hold a narrower one too — a
 * later `case` of a `switch (true)` is reached only when the earlier
 * ones failed, which the checker does not use — so an answer the
 * checker's merely includes is skipped, and only one unrelated to it is
 * a disagreement.
 * @param sameInput Whether both hold the same type for the node.
 * @param same Whether the analysis answers with the type itself.
 * @param name The name of the derived type when it is an intrinsic one,
 *      `null` for any other.
 * @param parts What `unionNames()` made of the derived type.
 * @param type The checker's type.
 * @param expected What the checker derives from it.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeDerived(
	sameInput,
	same,
	name,
	parts,
	type,
	expected,
	checker,
	sourceFile,
) {
	if (partsOf(type).some(part => (part.flags & UNJUDGEABLE) !== 0)) {
		return "skip";
	}

	// A union listed out is of the names as this file declares them.
	if (parts !== null && namedElsewhere(type, sourceFile, 4)) {
		return "skip";
	}

	if (!sameInput) {
		const covering =
			name === null ? undefined : intrinsicType(name, checker);

		if (covering === undefined) {
			return "skip";
		}

		if (checker.isTypeAssignableTo(expected, covering)) {
			return "agree";
		}

		// Narrower than the checker's, where the analysis narrowed further.
		return checker.isTypeAssignableTo(covering, expected)
			? "skip"
			: "disagree";
	}

	if (name !== null) {
		return checker.typeToString(expected) === name ? "agree" : "disagree";
	}

	// A union the analysis answers with is held to the checker's.
	if (!same) {
		return sameConstituents(parts, expected, checker)
			? "agree"
			: "disagree";
	}

	return checker.isTypeAssignableTo(expected, type) &&
		checker.isTypeAssignableTo(type, expected)
		? "agree"
		: "disagree";
}

/**
 * Grades a claim that a call goes through one signature, against
 * `getResolvedSignature()`. A signature this file declares is the one
 * the checker resolved to when its declaration is where the analysis
 * says: the checker's node holds the analysis' own, which for a method
 * is the function inside it. A signature read from the standard library
 * has no node in this file, and is held to take as many parameters.
 * @param span The extent of the signature's declaration as the analysis
 *      has it, `null` for one declared outside the file.
 * @param parameters How many parameters the signature takes.
 * @param call The checker's call expression.
 * @param checker The type checker.
 * @param sourceFile The file the claim was made about.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeSignature(span, parameters, call, checker, sourceFile) {
	const resolved = checker.getResolvedSignature(call);
	const declaration = resolved?.declaration;

	// A signature the checker made up, as for a call of an `any`.
	if (declaration === undefined) {
		return "skip";
	}

	if (span === null || declaration.getSourceFile() !== sourceFile) {
		return span === null &&
			declaration.getSourceFile() !== sourceFile &&
			resolved.parameters.length === parameters
			? "agree"
			: "disagree";
	}

	return declaration.getStart(sourceFile) <= span[0] &&
		span[1] <= declaration.getEnd()
		? "agree"
		: "disagree";
}

/**
 * A type's spelling with the names of a signature's parameters taken out,
 * which the analysis does not print: `(x: string) => void` and
 * `(string) => void` are one spelling.
 * @param text The type as either side prints it.
 * @returns The spelling to compare.
 */
function unnamed(text) {
	return text.replace(/(?<=[([,] ?)(?:\.\.\.)?[\w$]+\??: /gu, "");
}

/** What closes each bracket a type's spelling opens. */
const CLOSERS = { "(": ")", "[": "]", "{": "}", "<": ">" };

/**
 * A type's spelling with everything two printers may do differently for
 * one type made the same: parameter and tuple element names taken out,
 * the members of each union in one order, no `;` after an object
 * type's last member, and no `undefined` in an optional member's type.
 * @param text The type as either side prints it.
 * @returns The spelling to compare.
 */
function canonical(text) {
	const source = unnamed(text).replace(/; \}/gu, " }");
	let at = 0;

	/**
	 * One union's members in one order, after the name of the member it
	 * is the type of. An optional member's type is printed with
	 * `undefined` by the checker and without by the analysis, and is one
	 * type either way.
	 * @param parts The union's members, the first after what it is the
	 *      type of.
	 * @returns The union's text.
	 */
	const joined = parts => {
		const trimmed = parts.map(part => part.trim());
		const named = /^(?:readonly )?(?:[\w$"'#-]+|\[[^\]]*\])\??: /u.exec(
			trimmed[0],
		);

		if (named === null) {
			return trimmed.sort().join(" | ");
		}

		const types = [trimmed[0].slice(named[0].length), ...trimmed.slice(1)];

		return (
			named[0] +
			types
				.filter(
					part => part !== "undefined" || !named[0].endsWith("?: "),
				)
				.sort()
				.join(" | ")
		);
	};

	/**
	 * Reads up to a closing bracket, sorting each union on the way.
	 * @param closer The bracket that ends this level, `""` for the end.
	 * @returns The level's text.
	 */
	const level = closer => {
		let done = "";
		let parts = [""];

		while (at < source.length && source[at] !== closer) {
			const ch = source[at];

			if (source.startsWith("=>", at)) {
				parts[parts.length - 1] += "=>";
				at += 2;
			} else if (ch in CLOSERS) {
				at++;
				parts[parts.length - 1] +=
					ch + level(CLOSERS[ch]) + CLOSERS[ch];
				at++;
			} else if (source.startsWith(" | ", at)) {
				parts.push("");
				at += 3;
			} else if (ch === "," || ch === ";") {
				done += joined(parts) + ch;
				parts = [""];
				at++;
			} else {
				parts[parts.length - 1] += ch;
				at++;
			}
		}

		return done + joined(parts);
	};

	return level("");
}

/**
 * Grades a signature the queries made for a call — one with the call's
 * type arguments in place, or one for a call through a union — against
 * `getResolvedSignature()`: as many parameters, each of the same type,
 * and the same return type, by their spelling.
 *
 * The signature is made from the type the analysis recorded for the
 * call, and is as exact as that type is. Where the checker has another
 * type for the call — a literal where the analysis kept `number` — the
 * two signatures do not compare.
 * @param parameters The parameters' types as the analysis prints them,
 *      `null` for one the analysis left as the signature declares it.
 * @param returns The return type as the analysis prints it.
 * @param call The checker's call expression.
 * @param checker The type checker.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeMadeSignature(parameters, returns, call, checker) {
	const resolved = checker.getResolvedSignature(call);

	if (resolved === undefined) {
		return "disagree";
	}

	const theirs = madeSignatureOf(resolved, call, checker);

	if (canonical(theirs.at(-1)) !== canonical(returns)) {
		return canonical(
			checker.typeToString(
				checker.getTypeAtLocation(call),
				undefined,
				ts.TypeFormatFlags.NoTruncation,
			),
		) === canonical(returns)
			? "disagree"
			: "skip";
	}

	if (theirs.length !== parameters.length + 1) {
		return "disagree";
	}

	let grade = "agree";

	for (let i = 0; i < parameters.length; i++) {
		if (parameters[i] === null) {
			continue;
		}

		/*
		 * A callback with type parameters of its own is printed with
		 * their list by the checker, `<V>(v: V) => string`, and
		 * without by the analysis.
		 */
		const ours = canonical(parameters[i]);
		const expected = canonical(
			theirs[i].replace(/<(?:[^<>()]|<[^<>()]*>)*>(?=\()/gu, ""),
		);

		if (ours === expected) {
			continue;
		}

		/*
		 * The signature the call went through was itself read off a
		 * receiver the analysis knows less of than the checker does: an
		 * element it has as `unknown` and the checker as `any`. That is
		 * no difference in what the call made of the type parameters.
		 */
		if (ours.replace(/\bunknown\b/gu, "any") === expected) {
			grade = "skip";
			continue;
		}

		/*
		 * An argument the checker could not type at all — a name from a
		 * file this run did not give it — is `any` to it, and what it
		 * inferred from that says nothing of what the call makes of
		 * its type parameters in a program that has the file.
		 */
		if (
			!(call.arguments ?? []).some(
				argument =>
					checker.getTypeAtLocation(argument).intrinsicName ===
					"error",
			)
		) {
			return "disagree";
		}

		grade = "skip";
	}

	return grade;
}

/**
 * The types of a checker's signature at a call, printed.
 * @param resolved The signature.
 * @param call The checker's call expression.
 * @param checker The type checker.
 * @returns Each parameter's type, then the return type.
 */
function madeSignatureOf(resolved, call, checker) {
	return [
		...resolved.parameters.map(parameter =>
			checker.typeToString(
				checker.getTypeOfSymbolAtLocation(parameter, call),
				undefined,
				ts.TypeFormatFlags.NoTruncation,
			),
		),
		checker.typeToString(
			checker.getReturnTypeOfSignature(resolved),
			undefined,
			ts.TypeFormatFlags.NoTruncation,
		),
	];
}

/**
 * Grades a claim about what an exported name means — a value, a type, or
 * both — against the flags of the checker's symbol for it, an alias
 * followed to what it names.
 * @param isValue Whether the analysis says the name is a value.
 * @param isType Whether the analysis says the name is a type.
 * @param symbol The checker's symbol for the export.
 * @param checker The type checker.
 * @param reach The files the analysis was given: the one the claim was
 *      made about, and those of its program.
 * @returns `"agree"`, `"disagree"`, or `"skip"`.
 */
function gradeMeaning(isValue, isType, symbol, checker, reach) {
	const target =
		(symbol.flags & ts.SymbolFlags.Alias) !== 0
			? checker.getAliasedSymbol(symbol)
			: symbol;

	// Nothing resolved, or declared in part where the analysis cannot see.
	if (
		target.declarations === undefined ||
		target.declarations.some(
			declaration => !reach.has(declaration.getSourceFile()),
		)
	) {
		return "skip";
	}

	return ((target.flags & ts.SymbolFlags.Value) !== 0) === isValue &&
		((target.flags & ts.SymbolFlags.Type) !== 0) === isType
		? "agree"
		: "disagree";
}

/**
 * Maps every span in a TypeScript source file to the deepest node covering
 * exactly that span, which is how a typed node in the buffer finds its
 * counterpart: children are visited after their parents, so the last node
 * written for a span is the innermost one — the `Identifier` rather than
 * the `ExpressionStatement` wrapped around it.
 * @param sourceFile The checker's source file.
 * @returns Spans (`start:end`) to nodes.
 */
function spansOf(sourceFile) {
	const spans = new Map();

	const visit = node => {
		spans.set(`${node.getStart(sourceFile)}:${node.getEnd()}`, node);
		node.forEachChild(visit);
	};

	visit(sourceFile);

	return spans;
}

const root = resolve(process.argv[2] ?? "../../node_modules");
const files = walk(root).slice(0, Number(process.argv[3] ?? 400));

const options = {
	target: ts.ScriptTarget.ESNext,
	module: ts.ModuleKind.ESNext,
	jsx: ts.JsxEmit.Preserve,
	strict: true,
	noResolve: true,
	skipLibCheck: true,
};

/*
 * One program per file, because the analysis is per-file by contract: one
 * shared program would let the checker see cross-file interface merging —
 * `interface BufferConstructor` gaining its construct signatures from a
 * sibling declaration file — that a single-file analysis never promises
 * to know about. The host caches parsed source files, so the standard
 * library is parsed and bound once rather than per program.
 */
const host = ts.createCompilerHost(options);
const sourceCache = new Map();
const uncachedGetSourceFile = host.getSourceFile.bind(host);

/*
 * The fixture programs, each under a file name of its own beside the list
 * they come from. They exist only in this map, so the host answers for
 * them before it looks at the disk.
 */
const fixturesFile = fileURLToPath(
	new URL("../../tests/types/fixtures/conformance.json", import.meta.url),
);
const fixtures = new Map(
	JSON.parse(readFileSync(fixturesFile, "utf8")).map((code, index) => [
		// The checker asks its host for paths with forward slashes.
		join(fixturesFile, `../conformance-${index}.ts`).replaceAll("\\", "/"),
		code,
	]),
);

/*
 * The programs of several files, each in a directory of its own beside
 * the list: every file's path to the paths of its program's files.
 */
const programsFile = fileURLToPath(
	new URL(
		"../../tests/types/fixtures/conformance-programs.json",
		import.meta.url,
	),
);
const programFiles = new Map();
const programDirectories = new Set();

JSON.parse(readFileSync(programsFile, "utf8")).forEach((sources, index) => {
	const directory = join(programsFile, `../programs-${index}`).replaceAll(
		"\\",
		"/",
	);
	const paths = Object.keys(sources).map(name => `${directory}/${name}`);

	programDirectories.add(directory);

	for (const name of Object.keys(sources)) {
		fixtures.set(`${directory}/${name}`, sources[name]);
		programFiles.set(`${directory}/${name}`, paths);
	}
});

/** A program of several files resolves its imports, among its own files. */
const programOptions = {
	...options,
	noResolve: false,
	moduleResolution: ts.ModuleResolutionKind.Bundler,
};

/**
 * The file of a program an import names, as the checker resolves it.
 * @param importer The path of the file that writes the import.
 * @param specifier The module specifier.
 * @returns The path, or `null` for a module that is no file of the
 *      program.
 */
function resolveProgramFile(importer, specifier) {
	if (!specifier.startsWith(".")) {
		return null;
	}

	const base = join(importer, "..", specifier)
		.replaceAll("\\", "/")
		.replace(/\.[cm]?jsx?$/u, "");

	for (const suffix of [".ts", ".tsx", ".d.ts", "/index.ts"]) {
		if (programFiles.has(base + suffix)) {
			return base + suffix;
		}
	}

	return null;
}

/** Every program file inferred so far, by path. */
const programBuffers = new Map();

/**
 * Whether a program's file is a script: one with no `import` and no
 * `export`, whose top-level names are globals of the whole program.
 * @param path The file's path.
 * @returns `true` for a script.
 */
function isProgramScript(path) {
	// At the start of a line: one inside `declare module { }` is indented.
	return !/^(?:import|export)\b/mu.test(fixtures.get(path));
}

/**
 * Whether a program's file declares globals, or says what a module
 * exports: a script, or a module with a `declare global` block or a
 * `declare module`, which adds to another module.
 * @param path The file's path.
 * @returns `true` for a file whose buffer says what some global is, or
 *      some module.
 */
function declaresGlobals(path) {
	return (
		isProgramScript(path) ||
		/^\s*declare (?:global|module)\b/mu.test(fixtures.get(path))
	);
}

/**
 * The parse and type buffers of a program's file, inferred as
 * `inferProgramTypes()` infers it: after the files it imports, with their
 * type buffers, and with those of the program's scripts for the globals
 * they declare.
 * @param path The file's path.
 * @returns The buffers.
 */
function programBuffersOf(path) {
	return inferProgramTypes([path], {
		resolve: (specifier, importer) =>
			resolveProgramFile(importer, specifier),
		read(id) {
			const code = fixtures.get(id);
			const jsx = /\.tsx$/u.test(id);
			const parsed = parse(code, { sourceType: "module", jsx });

			return {
				parsed,
				scope: analyze(parsed, {
					sourceType: "module",
					dialect: "ts",
					jsx,
				}),
			};
		},
		globals: programFiles.get(path).filter(declaresGlobals),
		cache: programBuffers,
	}).get(path);
}

const uncachedFileExists = host.fileExists.bind(host);
const uncachedReadFile = host.readFile.bind(host);
const uncachedDirectoryExists = host.directoryExists.bind(host);

host.directoryExists = name =>
	programDirectories.has(name.replaceAll("\\", "/")) ||
	uncachedDirectoryExists(name);

host.fileExists = name => fixtures.has(name) || uncachedFileExists(name);
host.readFile = name => fixtures.get(name) ?? uncachedReadFile(name);
host.getSourceFile = (name, languageVersion, ...rest) => {
	let cached = sourceCache.get(name);

	if (cached === undefined) {
		const code = fixtures.get(name);

		cached =
			code === undefined
				? uncachedGetSourceFile(name, languageVersion, ...rest)
				: ts.createSourceFile(name, code, languageVersion, true);
		sourceCache.set(name, cached);
	}

	return cached;
};

const tally = {
	files: 0,
	claims: 0,
	agree: 0,
	disagree: 0,
	skipped: 0,
	unmatched: 0,
	threw: 0,
};
const seen = new Set();

/**
 * Records one graded claim, printing the first case of each distinct
 * disagreement.
 * @param grade How the claim came out.
 * @param detail What to print when it disagreed.
 * @returns Nothing.
 */
function record(grade, detail) {
	tally.claims++;

	if (grade === "agree") {
		tally.agree++;
		return;
	}

	if (grade === "skip") {
		tally.skipped++;
		return;
	}

	tally.disagree++;

	const key = detail().replace(/^DIFF \S+/u, "");

	if (!seen.has(key)) {
		seen.add(key);
		console.log(detail());
	}
}

for (const file of [...fixtures.keys(), ...files]) {
	const together = programFiles.get(file);
	const program =
		together === undefined
			? ts.createProgram([file], options, host)
			: ts.createProgram(together, programOptions, host);
	const checker = program.getTypeChecker();
	const sourceFile = program.getSourceFile(file);

	if (sourceFile === undefined) {
		continue;
	}

	// What the analysis was given: this file, and those of its program.
	const reach = new Set(
		(together ?? [file]).map(path => program.getSourceFile(path)),
	);

	/*
	 * A file TypeScript itself cannot parse cleanly is out of scope: its
	 * recovered tree types nothing trustworthy, and the parser rejecting
	 * it outright is not a defect. `threw` below then means what it
	 * should — a file the checker parses and this toolkit does not.
	 */
	if (program.getSyntacticDiagnostics(sourceFile).length > 0) {
		continue;
	}

	const code = sourceFile.text;
	const jsx = /\.tsx$/u.test(file);
	let queries;
	let buffer;
	let ast;

	try {
		let parsed;
		let types;
		let imports = {};

		if (together === undefined) {
			parsed = parse(code, { sourceType: "module", jsx });
			types = inferTypes(
				parsed,
				analyze(parsed, { sourceType: "module", dialect: "ts", jsx }),
			);
		} else {
			const inferred = programBuffersOf(file);

			({ parsed, types } = inferred);

			// What `inferTypes()` was given, for a namespace import's names.
			imports = Object.fromEntries(
				[...inferred.imports].map(([specifier, id]) => [
					specifier,
					programBuffersOf(id).types,
				]),
			);
		}

		const globals =
			together === undefined
				? []
				: together.filter(
						path => path !== file && declaresGlobals(path),
					);

		globalFiles = new Set(globals);
		queries = new Types(types, parsed, {
			globals: globals.map(path => programBuffersOf(path).types),
			imports,
		});
		buffer = new TypesBufferReader(types);
		ast = new AstReader(parsed);
	} catch (error) {
		tally.threw++;

		const key = `T${error.message.slice(0, 80)}`;

		if (!seen.has(key)) {
			seen.add(key);
			console.log(`THROW ${file}: ${error.message}`);
		}

		continue;
	}

	tally.files++;

	let spans = null;

	for (let entry = 0; entry < buffer.nodeTypeCount; entry++) {
		const handle = buffer.nodeTypeField(entry, NT_NODE);
		const typeId = buffer.nodeTypeField(entry, NT_TYPE);
		const node = (handle / 4 - ast.nodesBase) / ast.nodeWords;

		/*
		 * Collect the positive claims first: most recorded types make at
		 * least one, but a node that makes none needs no checker time.
		 */
		const typeofClaims = TYPEOF_NAMES.filter(name =>
			queries.isTypeOfById(typeId, name),
		);
		const nullish = queries.isNullishById(typeId);
		const nonNullish = queries.isNonNullishById(typeId);
		const array = queries.isArrayById(typeId);
		const tuple = queries.isTupleById(typeId);
		const awaitable = queries.isAwaitableById(typeId);
		const properties = queries.propertyNamesById(typeId);
		const bases = queries.baseTypeIdsById(typeId);
		const indexes = queries.indexSignaturesById(typeId);
		const typeArguments = queries.typeArgumentIdsById(typeId);
		const awaited = queries.awaitedTypeIdById(typeId);
		const nonNullable = queries.nonNullableTypeIdById(typeId);
		const literalBase = queries.baseTypeOfLiteralIdById(typeId);

		if (
			typeofClaims.length === 0 &&
			!nullish &&
			!nonNullish &&
			!array &&
			!tuple &&
			!awaitable &&
			properties === null &&
			bases === null &&
			indexes === null &&
			typeArguments === null &&
			awaited === 0 &&
			nonNullable === 0 &&
			literalBase === 0
		) {
			continue;
		}

		spans ??= spansOf(sourceFile);

		const start = ast.start(node);
		const end = ast.end(node);
		let tsNode = spans.get(`${start}:${end}`);

		if (tsNode === undefined) {
			tally.unmatched++;
			continue;
		}

		/*
		 * A reference that writes no type arguments is as long as its
		 * name, and the name alone is the type as declared: `Box<T>`
		 * where the reference is `Box<string>`, by a default.
		 */
		if (
			ts.isIdentifier(tsNode) &&
			ts.isTypeReferenceNode(tsNode.parent) &&
			tsNode.parent.typeName === tsNode &&
			tsNode.parent.typeArguments === undefined
		) {
			tsNode = tsNode.parent;
		}

		const tsType = typeAt(tsNode, checker);

		const detail = claim => () =>
			`DIFF ${file}:${start}-${end} ${NODE_KIND_NAMES[ast.kind(node)]} ` +
			`claim=${claim} jskit=${queries.typeToStringById(typeId)} ` +
			`ts=${checker.typeToString(tsType)}`;

		for (const name of typeofClaims) {
			record(
				gradeTypeOf(name, tsType, checker, sourceFile),
				detail(`typeof-${name}`),
			);
		}

		if (nullish) {
			record(gradeNullish(tsType), detail("nullish"));
		}

		if (nonNullish) {
			record(gradeNonNullish(tsType), detail("non-nullish"));
		}

		if (array) {
			record(gradeArray(tsType, checker, false), detail("array"));
		}

		if (tuple) {
			record(gradeArray(tsType, checker, true), detail("tuple"));
		}

		if (awaitable) {
			record(gradeAwaitable(tsType, checker), detail("awaitable"));
		}

		/*
		 * A list says what the type the analysis holds for the node has.
		 * Where the checker narrowed the node to another named type — a
		 * subclass, after `instanceof` — its list is of that one, and the
		 * two do not compare.
		 */
		const named = queries.typeNameById(queries.resolveTypeId(typeId));
		const tsNamed = (tsType.aliasSymbol ?? tsType.symbol)?.name;
		const sameNamed =
			named === null ||
			tsNamed === undefined ||
			tsNamed.startsWith("__") ||
			named === tsNamed ||
			// What `export =` exports is named for that here.
			named === "export=";

		/*
		 * Nor do they compare where the analysis holds a union, or a
		 * type parameter constrained to one, and the checker has
		 * narrowed it, to one constituent or to fewer.
		 */
		const sameUnion = sameUnionKinds(
			constituentKinds(queries, queries.constrainedTypeIdById(typeId), 8),
			tsType,
		);

		if (bases !== null && sameNamed) {
			const names = bases.map(base => queries.typeNameById(base));

			record(
				gradeBases(names, tsType, checker, sourceFile),
				detail(`bases[${names}]`),
			);
		}

		if (indexes !== null && sameNamed) {
			const keys = indexes.map(
				index =>
					`${index.readonly ? "readonly " : ""}${queries.typeToStringById(index.keyTypeId)}`,
			);

			// Only a union of primitives is written one way by both.
			const made = indexes.map(index => {
				const text =
					index.typeId === 0
						? ""
						: queries.typeToStringById(index.typeId);

				return /^(?:string|number|bigint|boolean)(?: | (?:string|number|bigint|boolean))*$/u.test(
					text,
				)
					? text
					: null;
			});

			record(
				gradeIndexes(keys, made, tsType, checker, sourceFile),
				detail(`indexes[${keys}]`),
			);
		}

		if (typeArguments !== null && sameNamed) {
			const rendered = typeArguments.map(argument =>
				queries.typeToStringById(argument),
			);

			record(
				gradeTypeArguments(
					typeArguments.map(argument =>
						argument !== 0 &&
						(argument < TYPE_INTRINSIC_COUNT ||
							queries.typeFlagsById(argument) ===
								TYF_TYPE_PARAMETER)
							? queries.typeToStringById(argument)
							: null,
					),
					tsType,
					checker,
					sourceFile,
				),
				detail(`type-arguments<${rendered}>`),
			);
		}

		if (awaited !== 0) {
			record(
				gradeAwaited(
					awaited === typeId,
					awaited < TYPE_INTRINSIC_COUNT
						? queries.typeToStringById(awaited)
						: null,
					unionNames(queries, awaited),
					tsType,
					checker,
					sourceFile,
				),
				detail(`awaited=${queries.typeToStringById(awaited)}`),
			);
		}

		for (const [claim, derived, expected] of [
			[
				"non-nullable",
				nonNullable,
				() => checker.getNonNullableType(tsType),
			],
			[
				"literal-base",
				literalBase,
				() => checker.getBaseTypeOfLiteralType(tsType),
			],
		]) {
			if (derived !== 0) {
				record(
					gradeDerived(
						queries.typeToStringById(typeId) ===
							checker.typeToString(tsType),
						derived === typeId,
						derived < TYPE_INTRINSIC_COUNT
							? queries.typeToStringById(derived)
							: null,
						unionNames(queries, derived),
						tsType,
						expected(),
						checker,
						sourceFile,
					),
					detail(`${claim}=${queries.typeToStringById(derived)}`),
				);
			}
		}

		if (properties !== null && sameNamed && sameUnion) {
			record(
				gradeProperties(properties, tsType, checker, sourceFile),
				detail(
					`properties(${differenceOf(
						properties,
						checker.getPropertiesOfType(tsType).map(propertyName),
					)})`,
				),
			);
		}
	}

	// Every call said to go through one signature.
	for (let entry = 0; entry < buffer.resolvedCallCount; entry++) {
		const handle = buffer.resolvedCallField(entry, RC_NODE);
		const signature = buffer.resolvedCallField(entry, RC_SIGNATURE);
		const node = (handle / 4 - ast.nodesBase) / ast.nodeWords;
		const start = ast.start(node);
		const end = ast.end(node);

		spans ??= spansOf(sourceFile);

		const tsNode = spans.get(`${start}:${end}`);

		if (
			tsNode === undefined ||
			!(ts.isCallExpression(tsNode) || ts.isNewExpression(tsNode))
		) {
			tally.unmatched++;
			continue;
		}

		const declared = buffer.typeField(signature, TY_NODE);
		const at = (declared / 4 - ast.nodesBase) / ast.nodeWords;

		record(
			gradeSignature(
				declared === 0 ? null : [ast.start(at), ast.end(at)],
				queries.parameterTypeIdsById(signature).length,
				tsNode,
				checker,
				sourceFile,
			),
			() =>
				`DIFF ${file}:${start}-${end} ${ts.SyntaxKind[tsNode.kind]} claim=signature ` +
				`jskit=${queries.typeToStringById(signature)} ` +
				`at=${declared === 0 ? "elsewhere" : `${ast.start(at)}-${ast.end(at)}`}`,
		);
	}

	// Every signature the queries made for a call, beside the buffer.
	for (let node = 1; node < ast.nodeCount; node++) {
		const kind = NODE_KIND_NAMES[ast.kind(node)];

		if (kind !== "CallExpression" && kind !== "NewExpression") {
			continue;
		}

		const made = queries.getResolvedSignature(node);
		const recorded = buffer.resolvedSignature(
			(node * ast.nodeWords + ast.nodesBase) * 4,
		);

		// What the walk recorded is graded above, as it was recorded.
		if (made === recorded) {
			continue;
		}

		const start = ast.start(node);
		const end = ast.end(node);

		spans ??= spansOf(sourceFile);

		const tsNode = spans.get(`${start}:${end}`);

		if (
			tsNode === undefined ||
			!(ts.isCallExpression(tsNode) || ts.isNewExpression(tsNode))
		) {
			tally.unmatched++;
			continue;
		}

		// The signature the walk recorded, which the made one was made from.
		const declared = queries.parameterTypeIdsById(recorded);
		const parameters = queries
			.parameterTypeIdsById(made)
			.map((parameter, i) =>
				parameter === declared[i]
					? null
					: queries.typeToStringById(parameter),
			);
		const returns = queries.typeToStringById(
			queries.returnTypeIdById(made),
		);

		record(
			gradeMadeSignature(parameters, returns, tsNode, checker),
			() =>
				`DIFF ${file}:${start}-${end} ${kind} claim=made-signature ` +
				`jskit=(${parameters.map(text => text ?? "…").join(", ")}) => ${returns} ` +
				`ts=${(resolved => (resolved === undefined ? "none" : madeSignatureOf(resolved, tsNode, checker).join(" ; ")))(checker.getResolvedSignature(tsNode))}`,
		);
	}

	// Every exported name said to be a value, a type, or both.
	const moduleSymbol = checker.getSymbolAtLocation(sourceFile);

	if (moduleSymbol !== undefined) {
		const exported = new Map(
			checker
				.getExportsOfModule(moduleSymbol)
				.map(symbol => [symbol.name, symbol]),
		);

		for (const entry of queries.getExports()) {
			// Neither, with nothing saying it is settled, is "not known".
			if (!entry.isValue && !entry.isType && !entry.isNamespace) {
				continue;
			}

			const symbol = exported.get(entry.name);

			if (symbol === undefined) {
				tally.unmatched++;
				continue;
			}

			record(
				gradeMeaning(
					entry.isValue,
					entry.isType,
					symbol,
					checker,
					reach,
				),
				() =>
					`DIFF ${file} export ${entry.name} claim=meaning ` +
					`value=${entry.isValue} type=${entry.isType}`,
			);
		}
	}

	/*
	 * Every name a file of a program imports, followed to the file that
	 * declares it: which file that is, and what the name means there.
	 */
	if (together !== undefined) {
		const load = (specifier, importer) => {
			// A name that is no path is first a module a script declares.
			if (!/^[./]/u.test(specifier)) {
				const declaring = together.filter(
					path =>
						isProgramScript(path) &&
						typeExportsOf(programBuffersOf(path).types, specifier)
							.length > 0,
				);

				if (declaring.length === 1) {
					return {
						id: declaring[0],
						types: programBuffersOf(declaring[0]).types,
						module: specifier,
					};
				}

				if (declaring.length > 1) {
					return null;
				}
			}

			const path = resolveProgramFile(importer, specifier);
			return path === null
				? null
				: { id: path, types: programBuffersOf(path).types };
		};

		for (const statement of sourceFile.statements) {
			const clause = ts.isImportDeclaration(statement)
				? statement.importClause
				: undefined;

			if (clause === undefined) {
				continue;
			}

			const names = clause.name ? [["default", clause.name]] : [];

			if (
				clause.namedBindings &&
				ts.isNamedImports(clause.namedBindings)
			) {
				for (const element of clause.namedBindings.elements) {
					names.push([
						(element.propertyName ?? element.name).text,
						element.name,
					]);
				}
			}

			for (const [name, identifier] of names) {
				const found = resolveTypeExport(
					load,
					statement.moduleSpecifier.text,
					name,
					file,
				);

				// Nothing found, or a chain that ends short of a declaration.
				if (found === null || found.export.source !== null) {
					continue;
				}

				const symbol = checker.getSymbolAtLocation(identifier);
				const aliased =
					symbol === undefined ||
					(symbol.flags & ts.SymbolFlags.Alias) === 0
						? undefined
						: checker.getAliasedSymbol(symbol);
				const declared = aliased?.declarations?.map(declaration =>
					declaration.getSourceFile().fileName.replaceAll("\\", "/"),
				);
				let grade = "skip";

				if (declared !== undefined && declared.length > 0) {
					grade = !declared.includes(found.id)
						? "disagree"
						: !found.export.isValue &&
							  !found.export.isType &&
							  !found.export.isNamespace
							? "agree"
							: gradeMeaning(
									found.export.isValue,
									found.export.isType,
									aliased,
									checker,
									reach,
								);
				}

				record(
					grade,
					() =>
						`DIFF ${file} import ${name} claim=declared-in ${found.id} ` +
						`value=${found.export.isValue} type=${found.export.isType} ` +
						`ts=${declared}`,
				);
			}
		}
	}

	// Every identifier said to name something deprecated.
	for (let entry = 0; entry < buffer.deprecatedCount; entry++) {
		const handle = buffer.deprecatedAt(entry);
		const node = (handle / 4 - ast.nodesBase) / ast.nodeWords;
		const start = ast.start(node);
		const end = ast.end(node);

		spans ??= spansOf(sourceFile);

		const tsNode = spans.get(`${start}:${end}`);

		if (tsNode === undefined) {
			tally.unmatched++;
			continue;
		}

		record(
			gradeDeprecated(tsNode, checker),
			() =>
				`DIFF ${file}:${start}-${end} ${NODE_KIND_NAMES[ast.kind(node)]} ` +
				`claim=deprecated name=${code.slice(start, end)}`,
		);
	}
}

console.log(
	`typescript=${ts.version} ` +
		`files=${tally.files} claims=${tally.claims} agree=${tally.agree} ` +
		`disagree=${tally.disagree} skipped=${tally.skipped} ` +
		`unmatched=${tally.unmatched} threw=${tally.threw}`,
);

if (tally.disagree > 0) {
	process.exitCode = 1;
}
