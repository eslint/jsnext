/**
 * @fileoverview How much of a program the type analysis speaks for, measured
 * against `ts.TypeChecker`.
 *
 * `conformance-ts.mjs` asks whether what the analysis claims is true. This
 * script asks the other question: at the expressions the checker can type,
 * how often has `inferTypes()` recorded anything, and how specific is it?
 * Silence is always a correct answer, so nothing here can fail — the numbers
 * are a measure to track, not a standard to meet.
 *
 * The checker is given the whole corpus as one program, with imports
 * resolved, because it is the reference: it types an expression however far
 * away the declaration it rests on is. The analysis is given one file at a
 * time, which is its contract. Every expression the checker types as
 * something other than `any` is one site, and what the analysis recorded on
 * the same span puts it in one of four buckets:
 *
 * - `silent`: nothing recorded;
 * - `opaque`: a record that claims nothing — deferred, unresolved, foreign,
 *   or `any`/`unknown`;
 * - `named`: a reference to a type this file does not declare, known by its
 *   name and origin only;
 * - `concrete`: a type whose structure the buffer holds.
 *
 * The last line gives two shares for all expressions and two for call
 * results: how many have anything recorded, then how many are `concrete`.
 *
 * The corpus is every `.ts` and `.tsx` file under the directory that is not
 * a declaration file — declaration files hold no expressions to speak of.
 * It defaults to this package's own sources.
 *
 * ```
 * node scripts/types/coverage-ts.mjs [directory]
 * ```
 */

import ts from "typescript";
import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	analyze,
	AstReader,
	inferTypes,
	NT_NODE,
	NT_TYPE,
	parse,
	TY_FLAGS,
	TY_SHAPE,
	TYF_ANY,
	TYF_UNKNOWN,
	TYPE_NONE,
	Types,
	TypesBufferReader,
	TYS_DEFERRED,
	TYS_FOREIGN,
	TYS_REFERENCE,
	TYS_UNRESOLVED,
} from "../../dist/jskit.js";

/** The buckets, from saying nothing to saying the most. */
const BUCKETS = ["silent", "opaque", "named", "concrete"];

/** The places an expression can stand that a lint rule asks about. */
const SITES = [
	"all",
	"callee",
	"callResult",
	"memberObject",
	"argument",
	"condition",
	"awaitOperand",
	"templateOrPlus",
];

/**
 * Collects the corpus: every TypeScript source file under a directory.
 * @param {string} directory The directory to search.
 * @param {string[]} [files] The list to add to.
 * @returns {string[]} The files found.
 */
function collect(directory, files = []) {
	for (const name of readdirSync(directory)) {
		if (name === "node_modules" || name === "dist") {
			continue;
		}

		const full = join(directory, name);

		if (statSync(full).isDirectory()) {
			collect(full, files);
		} else if (/\.tsx?$/u.test(name) && !/\.d\.ts$/u.test(name)) {
			files.push(full);
		}
	}

	return files;
}

/**
 * Names the sites an expression stands at.
 * @param {ts.Node} node The expression.
 * @returns {string[]} Every site that applies, `all` among them.
 */
function sitesOf(node) {
	const parent = node.parent;
	const sites = ["all"];

	if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
		sites.push("callResult");
	}

	if (!parent) {
		return sites;
	}

	if (ts.isCallExpression(parent) || ts.isNewExpression(parent)) {
		if (parent.expression === node) {
			sites.push("callee");
		} else if (parent.arguments?.includes(node)) {
			sites.push("argument");
		}
	}

	if (
		(ts.isPropertyAccessExpression(parent) ||
			ts.isElementAccessExpression(parent)) &&
		parent.expression === node
	) {
		sites.push("memberObject");
	}

	if (
		((ts.isIfStatement(parent) ||
			ts.isWhileStatement(parent) ||
			ts.isDoStatement(parent)) &&
			parent.expression === node) ||
		(ts.isConditionalExpression(parent) && parent.condition === node) ||
		(ts.isForStatement(parent) && parent.condition === node) ||
		(ts.isPrefixUnaryExpression(parent) &&
			parent.operator === ts.SyntaxKind.ExclamationToken) ||
		(ts.isBinaryExpression(parent) &&
			(parent.operatorToken.kind ===
				ts.SyntaxKind.AmpersandAmpersandToken ||
				parent.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
				parent.operatorToken.kind ===
					ts.SyntaxKind.QuestionQuestionToken))
	) {
		sites.push("condition");
	}

	if (ts.isAwaitExpression(parent)) {
		sites.push("awaitOperand");
	}

	if (
		ts.isTemplateSpan(parent) ||
		(ts.isBinaryExpression(parent) &&
			parent.operatorToken.kind === ts.SyntaxKind.PlusToken)
	) {
		sites.push("templateOrPlus");
	}

	return sites;
}

/**
 * Sorts a recorded type into its bucket.
 * @param {TypesBufferReader} buffer The reader over the type buffer.
 * @param {Types} queries The queries over the same buffer.
 * @param {number} typeId The type recorded.
 * @returns {number} The index of the bucket in `BUCKETS`.
 */
function bucketOf(buffer, queries, typeId) {
	if (typeId === TYPE_NONE) {
		return 0;
	}

	const flags = buffer.typeField(typeId, TY_FLAGS);
	const shape = buffer.typeField(typeId, TY_SHAPE);

	if (
		(shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) !== 0 ||
		(flags & ~(TYF_ANY | TYF_UNKNOWN)) === 0
	) {
		return 1;
	}

	if (
		(shape & TYS_REFERENCE) !== 0 &&
		queries.typeOriginById(typeId)?.kind !== "local"
	) {
		return 2;
	}

	// A local name for something that claims nothing claims nothing either.
	if ((queries.typeFlagsById(typeId) & ~(TYF_ANY | TYF_UNKNOWN)) === 0) {
		return 1;
	}

	return 3;
}

/**
 * Formats a share of a total.
 * @param {number} count The part.
 * @param {number} total The whole.
 * @returns {string} The percentage, to one decimal place.
 */
function percent(count, total) {
	return total === 0 ? "-" : `${((count / total) * 100).toFixed(1)}%`;
}

const corpus = resolve(process.argv[2] ?? "src");
const files = collect(corpus);
const program = ts.createProgram(files, {
	target: ts.ScriptTarget.ESNext,
	module: ts.ModuleKind.NodeNext,
	moduleResolution: ts.ModuleResolutionKind.NodeNext,
	jsx: ts.JsxEmit.Preserve,
	strict: true,
	skipLibCheck: true,
	noEmit: true,
	types: ["node"],
});
const checker = program.getTypeChecker();
const tally = new Map(SITES.map(site => [site, [0, 0, 0, 0]]));
let fileCount = 0;
let threw = 0;
let unjudged = 0;

for (const file of files) {
	const sourceFile = program.getSourceFile(file);

	if (!sourceFile || program.getSyntacticDiagnostics(sourceFile).length > 0) {
		continue;
	}

	const jsx = /\.tsx$/u.test(file);
	let buffer, ast, queries;

	try {
		const parsed = parse(sourceFile.text, { sourceType: "module", jsx });
		const scope = analyze(parsed, {
			sourceType: "module",
			dialect: "ts",
			jsx,
		});
		const types = inferTypes(parsed, scope);

		buffer = new TypesBufferReader(types);
		ast = new AstReader(parsed);
		queries = new Types(types, parsed);
	} catch {
		threw++;
		continue;
	}

	fileCount++;

	// Several nodes can share a span; the most specific record speaks for it.
	const bySpan = new Map();

	for (let i = 0; i < buffer.nodeTypeCount; i++) {
		const handle = buffer.nodeTypeField(i, NT_NODE);
		const node = (handle / 4 - ast.nodesBase) / ast.nodeWords;
		const bucket = bucketOf(
			buffer,
			queries,
			buffer.nodeTypeField(i, NT_TYPE),
		);
		const key = `${ast.start(node)}:${ast.end(node)}`;

		if ((bySpan.get(key) ?? 0) < bucket) {
			bySpan.set(key, bucket);
		}
	}

	/**
	 * Tallies every expression under a node.
	 * @param {ts.Node} node The node to visit.
	 * @returns {void}
	 */
	const visit = node => {
		// A type is not an expression, and neither is anything inside one.
		if (ts.isTypeNode(node)) {
			return;
		}

		if (
			ts.isExpressionNode(node) &&
			!ts.isParenthesizedExpression(node) &&
			node.kind !== ts.SyntaxKind.OmittedExpression
		) {
			const type = checker.getTypeAtLocation(node);

			// Where the checker has nothing to say there is nothing to cover.
			if (
				(type.flags & ts.TypeFlags.Any) !== 0 ||
				type.intrinsicName === "error"
			) {
				unjudged++;
			} else {
				const bucket =
					bySpan.get(
						`${node.getStart(sourceFile)}:${node.getEnd()}`,
					) ?? 0;

				for (const site of sitesOf(node)) {
					tally.get(site)[bucket]++;
				}
			}
		}

		ts.forEachChild(node, visit);
	};

	visit(sourceFile);
}

console.log(
	`${"site".padEnd(16)}${"sites".padStart(8)}${BUCKETS.map(name => name.padStart(10)).join("")}`,
);

for (const [site, counts] of tally) {
	const total = counts[0] + counts[1] + counts[2] + counts[3];

	console.log(
		`${site.padEnd(16)}${String(total).padStart(8)}${counts.map(count => percent(count, total).padStart(10)).join("")}`,
	);
}

/**
 * Summarizes one site: the share with anything recorded, then the share
 * recorded with its structure.
 * @param {string} site The site to summarize.
 * @returns {string} Both percentages.
 */
function summary(site) {
	const counts = tally.get(site);
	const total = counts[0] + counts[1] + counts[2] + counts[3];

	return `${percent(total - counts[0], total)}/${percent(counts[3], total)}`;
}

console.log(
	`files=${fileCount} threw=${threw} unjudged=${unjudged} expressions=${summary("all")} calls=${summary("callResult")}`,
);
