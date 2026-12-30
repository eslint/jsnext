/**
 * @fileoverview Turns a V8 CPU profile of an ESLint run into the time spent
 * in each part of the job.
 *
 * A profile is a tree of call frames, with each sample charged to the frame
 * that was on top of the stack. A frame alone rarely says what it was working
 * on — `Map.prototype.get` is called by everything — so each is given the
 * section of its nearest ancestor that has one, starting from the root. What
 * a frame's own section is comes from the file it was defined in.
 *
 * Two refinements on "nearest ancestor":
 *
 * - **Some sections keep everything beneath them.** Reading a module off the
 *   disk is part of loading modules, and a parser's helpers are part of
 *   parsing whichever package they come from.
 * - **The parsers do scope analysis inside `parseForESLint()`,** so parsing
 *   gives way to scope analysis, and nothing else.
 *
 * Time the process spends idle is charged to the file system, because reading
 * files is the only thing ESLint ever waits for.
 *
 * Work a rule asks for by calling into a scope graph is charged to scope
 * analysis rather than to the rule. A graph can put work off until somebody
 * reads it, and charging that to the reader would make putting it off look
 * like a saving.
 */

import { readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { sep } from "node:path";
import { fileURLToPath } from "node:url";

/** The sections, in the order they are reported. */
export const SECTIONS = [
	{ name: "startup", title: "Startup and module loading" },
	{ name: "files", title: "File system" },
	{ name: "parse", title: "Parsing" },
	{ name: "scope", title: "Scope analysis" },
	{ name: "source", title: "SourceCode setup" },
	{ name: "flow", title: "Control flow analysis" },
	{ name: "traverse", title: "Traversal" },
	{ name: "rules", title: "Rule execution" },
	{ name: "gc", title: "Garbage collection" },
	{ name: "other", title: "Other" },
];

/** Where this package's bundle is, as a profile spells it. */
const JSKIT_BUNDLE = new URL("../../dist/jskit-node.js", import.meta.url).href;

/**
 * Which section a file belongs to, tried in order. The paths are matched
 * against the frame's URL with forward slashes.
 */
const FILE_SECTIONS = [
	[/^node:internal\/(?:modules|bootstrap|main|vm)\b/u, "startup"],
	[/^node:(?:internal\/)?fs\b/u, "files"],
	[/\/node_modules\/(?:@humanfs|@nodelib|graceful-fs)\//u, "files"],
	[
		/\/node_modules\/(?:eslint-scope|@typescript-eslint\/scope-manager)\//u,
		"scope",
	],
	[
		/\/node_modules\/(?:espree|acorn|acorn-jsx|typescript|@typescript-eslint\/(?:parser|typescript-estree))\//u,
		"parse",
	],
	[/\/eslint\/lib\/linter\/code-path-analysis\//u, "flow"],
	[
		/\/eslint\/lib\/(?:linter\/(?:source-code-(?:traverser|visitor)|esquery)|shared\/traverser)\.js$/u,
		"traverse",
	],
	[/\/node_modules\/esquery\//u, "traverse"],
	[/\/eslint\/lib\/languages\/js\/source-code\//u, "source"],
	[/\/eslint\/lib\/rules\/(?!index\.js|utils\/lazy-)/u, "rules"],
	[/\/node_modules\/@typescript-eslint\/eslint-plugin\//u, "rules"],
];

/** Which sections a section gives way to. One not listed gives way to all. */
const GIVES_WAY_TO = {
	startup: [],
	files: [],
	scope: [],
	parse: ["scope"],
	flow: [],
	rules: ["startup", "scope"],
};

/**
 * Creates a function that finds where in this package a bundled function came
 * from.
 *
 * Everything ships as one file, so its URL says nothing about which analysis
 * a function belongs to, but the source map does.
 * @returns A function taking a call frame and returning its section, or
 *      `undefined` when it belongs to neither.
 */
function createBundleLookup() {
	const map = new SourceMap(
		JSON.parse(
			readFileSync(fileURLToPath(new URL(`${JSKIT_BUNDLE}.map`)), "utf8"),
		),
	);

	return ({ lineNumber, columnNumber }) => {
		const source = map.findEntry(lineNumber, columnNumber).originalSource;
		const directory = /\/src\/(parse|scope)\//u.exec(source ?? "");

		return directory?.[1];
	};
}

/**
 * Finds the section a call frame has in its own right.
 * @param frame The call frame.
 * @param lookUpBundled What `createBundleLookup()` returned.
 * @returns The section, or `undefined` when the frame is a helper that could
 *      be working for any of them.
 */
function sectionOf(frame, lookUpBundled) {
	if (frame.functionName === "(garbage collector)") {
		return "gc";
	}

	if (frame.functionName === "(idle)") {
		return "files";
	}

	if (frame.url === JSKIT_BUNDLE) {
		return lookUpBundled(frame);
	}

	// CommonJS modules appear by path and ES modules by URL.
	const url = frame.url.replaceAll(sep, "/");

	// The method that produces the traversal steps, which rules never call.
	if (
		frame.functionName === "traverse" &&
		url.endsWith("/eslint/lib/languages/js/source-code/source-code.js")
	) {
		return "traverse";
	}

	return FILE_SECTIONS.find(([pattern]) => pattern.test(url))?.[1];
}

/**
 * Adds up the time a profile spent in each section.
 * @param file The path of the `.cpuprofile` file.
 * @returns The milliseconds spent in each section, keyed by name, and the
 *      frames behind `other`, slowest first, which is where to look for a
 *      section that ought to exist.
 */
export function readProfile(file) {
	const { nodes, samples, timeDeltas } = JSON.parse(
		readFileSync(file, "utf8"),
	);
	const lookUpBundled = createBundleLookup();
	const byId = new Map(nodes.map(node => [node.id, node]));
	const sections = new Map();
	const pending = [[nodes[0], "other"]];

	while (pending.length > 0) {
		const [node, inherited] = pending.pop();
		const own = sectionOf(node.callFrame, lookUpBundled);
		const allowed = GIVES_WAY_TO[inherited];
		const section =
			own && (!allowed || allowed.includes(own)) ? own : inherited;

		sections.set(node.id, section);

		for (const child of node.children ?? []) {
			pending.push([byId.get(child), section]);
		}
	}

	const milliseconds = Object.fromEntries(
		SECTIONS.map(({ name }) => [name, 0]),
	);
	const others = new Map();

	for (let index = 0; index < samples.length; index++) {
		/*
		 * A delta is the time since the previous sample, so the time a sample
		 * accounts for is the next one's.
		 */
		const elapsed = (timeDeltas[index + 1] ?? 0) / 1000;
		const section = sections.get(samples[index]);

		milliseconds[section] += elapsed;

		if (section === "other") {
			const { functionName, url } = byId.get(samples[index]).callFrame;
			const key = `${functionName || "(anonymous)"} ${url}`;

			others.set(key, (others.get(key) ?? 0) + elapsed);
		}
	}

	return {
		milliseconds,
		others: [...others].sort(([, a], [, b]) => b - a),
	};
}
