/**
 * @fileoverview Measures ESLint end to end, linting whole codebases, with
 * this package's `eslintParser` against the parsers each could use today.
 *
 * The parser benchmark says how much faster the parsing is. This one says how
 * much of that a person running ESLint would notice, which depends on how
 * much of the run is parsing — and that shrinks as more rules are enabled.
 * So each project is linted under several rule sets, from none at all upward:
 *
 * | JavaScript projects     | TypeScript projects                           |
 * | ----------------------- | --------------------------------------------- |
 * | no rules                | no rules                                      |
 * | `js/recommended`        | `js/recommended`, less `no-unused-vars`       |
 * | `js/all`                | `typescript-eslint` recommended, not type-aware |
 *
 * and each rule set is run once with every parser that applies:
 *
 * - **A TypeScript project** is linted with `@typescript-eslint/parser` and
 *   with `eslintParser`.
 * - **A JavaScript project** is linted with `espree`, which is ESLint's
 *   default, with `@typescript-eslint/parser`, and with `eslintParser`.
 *   `espree` reads only JavaScript, so this also compares the two parsers
 *   that read both languages on the same source.
 *
 * What is measured, and what is not:
 *
 * - **A sample is one whole process**, from Node.js starting to the last file
 *   being linted: loading ESLint, the parser, and any plugin, finding the
 *   files, reading them, and linting them. That is what a person waits for,
 *   short of the report being formatted. ESLint runs single-threaded and
 *   without its cache, which are its defaults.
 * - **The project's own configuration is not used**, so nothing needs to be
 *   installed in the checkout, and its `eslint-disable` and `eslint` comments
 *   are ignored, so that the rules that run are exactly the ones named.
 * - **No `project` or `projectService` is given to `@typescript-eslint/parser`**,
 *   so it never builds a type-aware program. This is its fastest mode.
 * - **`eslintParser` comes from the package's Node.js entry point**, which
 *   uses the native implementation when it is built. The header says which
 *   one ran, and `JSKIT_NATIVE=0` selects the TypeScript one.
 *
 * The parsers have to be doing the same job for the comparison to mean
 * anything, so the number of files linted, problems reported, and files that
 * failed to parse are compared with what the project's current parser gives,
 * and any difference is printed. A file that fails to parse is one no rule ran
 * on, which makes the run look faster.
 *
 * Samples are taken one at a time, never in parallel, and interleaved: each
 * pass runs every combination once, and passes take turns at which parser
 * goes first. Before any of it counts, each project's files are read once to
 * bring them into the disk cache, which would otherwise be charged to
 * whichever combination ran first.
 *
 * Every combination is then run once more under V8's CPU profiler, to show
 * where the time goes. That run is never counted as a sample, because the
 * profiler slows ESLint down by a quarter or more. For the same reason the
 * breakdown is printed as shares of the run rather than as times. The profiles
 * are left in `.benchmark-projects/profiles/`, and any of them can be opened
 * in Chrome DevTools or VS Code. `profile.js` says how time is attributed.
 *
 * Projects are cloned on first use, at a pinned tag, into
 * `.benchmark-projects/` at the root of this repository. They are kept out of
 * `packages/` because the conformance scripts reach this package through its
 * symlink in `node_modules`, and would take a checkout here for corpus.
 *
 * ```bash
 * node benchmarks/eslint/benchmark.js                     # every project
 * node benchmarks/eslint/benchmark.js eslint              # one project
 * node benchmarks/eslint/benchmark.js eslint vscode       # several, in order
 * node benchmarks/eslint/benchmark.js --configs=none,all  # some rule sets
 * node benchmarks/eslint/benchmark.js --runs=1            # a quick look
 * node benchmarks/eslint/benchmark.js --no-profile        # timings only
 * node benchmarks/eslint/benchmark.js --json=out.json     # plus a data file
 * ```
 */

import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { readProfile, SECTIONS } from "./profile.js";
import { PROJECTS } from "./projects.js";

/** Where the projects are cloned. */
const CHECKOUTS = fileURLToPath(
	new URL("../../../../.benchmark-projects/", import.meta.url),
);

/** Where the CPU profiles are written. */
const PROFILES = join(CHECKOUTS, "profiles");

/** How many samples are taken of each combination unless `--runs` says. */
const DEFAULT_RUNS = 3;

/**
 * The parser a project of the language uses today, whichever one that is.
 * It comes first in the language's `parsers`.
 */
const CURRENT = "current";

/** This package's parser, which comes last. */
const JSKIT = "jskit";

//-----------------------------------------------------------------------------
// Languages
//-----------------------------------------------------------------------------

/**
 * Loads one of `@eslint/js`'s rule sets.
 * @param name The name of the rule set.
 * @returns The configuration objects that enable it.
 */
async function loadCoreRules(name) {
	const { default: js } = await import("@eslint/js");

	return [js.configs[name]];
}

/**
 * Loads the recommended `typescript-eslint` rules, none of which is
 * type-aware.
 *
 * `flat/recommended` is a base object, the overrides that turn off the core
 * rules TypeScript makes redundant, and the rules. The base is replaced here
 * because it also sets the parser.
 * @returns The configuration objects that enable the rules.
 */
async function loadTypeScriptRules() {
	const { default: plugin } =
		await import("@typescript-eslint/eslint-plugin");
	const [, ...rules] = plugin.configs["flat/recommended"];

	return [{ plugins: { "@typescript-eslint": plugin } }, ...rules];
}

/**
 * Loads `@typescript-eslint/parser`.
 * @returns The parser.
 */
async function loadTypeScriptParser() {
	return (await import("@typescript-eslint/parser")).default;
}

/** This package's parser, as every language lists it. */
const JSKIT_PARSER = {
	id: JSKIT,
	name: "jskit",
	label: "jskit",
	load: async () => (await import("../../dist/jskit-node.js")).eslintParser,
};

/** The rule set that shows what ESLint costs before any rule runs. */
const NO_RULES = { name: "none", title: "no rules", load: async () => [] };

/**
 * What a project's `language` decides.
 *
 * Each of its `parsers` has an `id`, which is its key in the data file, a
 * `name`, and a `label` short enough to head a column. One that has to be told
 * that a file is CommonJS has the `parserOptions` for it in `commonjsOptions`.
 *
 * ESLint lints `.js`, `.mjs`, and `.cjs` files whatever `files` says, so a
 * TypeScript project has to ignore them to leave them out.
 */
const LANGUAGES = {
	javascript: {
		title: "JavaScript",
		files: ["**/*.js", "**/*.mjs", "**/*.cjs"],
		ignores: [],
		parsers: [
			{
				id: CURRENT,
				name: "espree",
				label: "espree",

				// `undefined` leaves the parser at ESLint's default.
				load: async () => undefined,
			},
			{
				id: "typescript-eslint",
				name: "@typescript-eslint/parser",
				label: "ts-eslint",
				load: loadTypeScriptParser,

				/*
				 * Without this, what a CommonJS file declares at its top level
				 * is taken for global, and rules report hundreds of problems
				 * that the other parsers do not lead to.
				 */
				commonjsOptions: { ecmaFeatures: { globalReturn: true } },
			},
			JSKIT_PARSER,
		],
		configs: [
			NO_RULES,
			{
				name: "recommended",
				title: "recommended",
				load: () => loadCoreRules("recommended"),
			},
			{ name: "all", title: "all", load: () => loadCoreRules("all") },
		],
	},
	typescript: {
		title: "TypeScript",
		files: ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts"],
		ignores: ["**/*.js", "**/*.mjs", "**/*.cjs"],
		parsers: [
			{
				id: CURRENT,
				name: "@typescript-eslint/parser",
				label: "ts-eslint",
				load: loadTypeScriptParser,
			},
			JSKIT_PARSER,
		],
		configs: [
			NO_RULES,
			{
				name: "recommended",
				title: "recommended",

				/*
				 * `no-unused-vars` does not support TypeScript, and with either
				 * parser it throws on some of VS Code, which ends the run.
				 * `typescript-eslint` turns it off in favor of its own.
				 */
				load: async () => [
					...(await loadCoreRules("recommended")),
					{ rules: { "no-unused-vars": "off" } },
				],
			},
			{
				name: "typescript-eslint",
				title: "typescript-eslint recommended",
				load: loadTypeScriptRules,
			},
		],
	},
};

//-----------------------------------------------------------------------------
// One Sample
//-----------------------------------------------------------------------------

/**
 * Builds the ESLint configuration for one combination.
 * @param project The project being linted.
 * @param directory Where the project is checked out.
 * @param configName The name of the rule set.
 * @param parserId The `id` of the parser to use.
 * @returns The configuration array.
 */
async function buildConfig(project, directory, configName, parserId) {
	const language = LANGUAGES[project.language];
	const ignores = [...language.ignores, ...(project.ignores ?? [])];

	if (project.ignoreFile) {
		ignores.push(
			...readFileSync(join(directory, project.ignoreFile), "utf8")
				.split(/\r?\n/u)
				.map(line => line.trim())
				.filter(line => line && !line.startsWith("#")),
		);
	}

	const languageOptions = {};
	const { load, commonjsOptions } = language.parsers.find(
		({ id }) => id === parserId,
	);
	const parser = await load();

	if (parser) {
		languageOptions.parser = parser;
	}

	if (project.globals) {
		const { default: globals } = await import("globals");

		languageOptions.globals = Object.assign(
			{},
			...project.globals.map(name => globals[name]),
		);
	}

	const rules = language.configs.find(({ name }) => name === configName);
	const config = [
		{ ignores },
		{
			files: language.files,
			languageOptions,
			linterOptions: { reportUnusedDisableDirectives: "off" },
		},
		...(await rules.load()),
	];

	if (project.sourceType) {
		config.push({
			files: ["**/*.js"],
			languageOptions: { sourceType: project.sourceType },
		});
	}

	if (commonjsOptions) {
		config.push({
			// ESLint reads `.cjs` files as CommonJS whatever the project says.
			files:
				project.sourceType === "commonjs"
					? ["**/*.cjs", "**/*.js"]
					: ["**/*.cjs"],
			languageOptions: { parserOptions: commonjsOptions },
		});
	}

	return config;
}

/**
 * Lints a project once and writes what happened to stdout as JSON.
 *
 * This is what a child process does. `performance.now()` counts from the
 * start of the process, so reading it once at the end takes in everything
 * from Node.js starting up.
 * @param project The project to lint.
 * @param directory Where the project is checked out.
 * @param configName The name of the rule set.
 * @param parserId The `id` of the parser to use.
 * @returns Nothing.
 */
async function measureOne(project, directory, configName, parserId) {
	const { ESLint } = await import("eslint");
	const eslint = new ESLint({
		cwd: directory,
		overrideConfigFile: true,
		overrideConfig: await buildConfig(
			project,
			directory,
			configName,
			parserId,
		),
		allowInlineConfig: false,
	});
	const results = await eslint.lintFiles(["."]);
	const milliseconds = performance.now();
	let problems = 0;
	let unparsed = 0;

	for (const { errorCount, warningCount, fatalErrorCount } of results) {
		problems += errorCount + warningCount;
		unparsed += fatalErrorCount;
	}

	process.stdout.write(
		JSON.stringify({
			milliseconds,
			files: results.length,
			problems,
			unparsed,
		}),
	);
}

/**
 * Takes one sample in a process of its own.
 * @param project The project to lint.
 * @param configName The name of the rule set.
 * @param parserId The `id` of the parser to use.
 * @param nodeOptions Options for the Node.js process itself.
 * @returns What `measureOne()` wrote.
 * @throws {Error} When the process fails, since a comparison missing one of
 *      its sides is not worth finishing.
 */
async function sample(project, configName, parserId, nodeOptions = []) {
	const child = spawn(
		process.execPath,
		[
			...nodeOptions,
			fileURLToPath(import.meta.url),
			`--measure=${parserId}`,
			`--configs=${configName}`,
			project.name,
		],
		{ stdio: ["ignore", "pipe", "inherit"] },
	);
	const chunks = [];

	child.stdout.on("data", chunk => chunks.push(chunk));

	// `close` rather than `exit`, which can fire before the output is read.
	const [code] = await once(child, "close");

	if (code !== 0) {
		throw new Error(
			`Linting ${project.name} with ${configName} and ${parserId} failed.`,
		);
	}

	return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Runs one combination under the CPU profiler.
 * @param project The project to lint.
 * @param configName The name of the rule set.
 * @param parserId The `id` of the parser to use.
 * @returns The milliseconds spent in each section, keyed by name.
 * @throws {Error} When the process fails, or leaves no profile behind.
 */
async function profile(project, configName, parserId) {
	const name = `${project.name}-${configName}-${parserId}.cpuprofile`;
	const file = join(PROFILES, name);

	/*
	 * Node.js exits normally even when it cannot write a profile, so one left
	 * by an earlier run would be read in place of the missing one.
	 */
	rmSync(file, { force: true });

	await sample(project, configName, parserId, [
		"--cpu-prof",
		`--cpu-prof-dir=${PROFILES}`,
		`--cpu-prof-name=${name}`,
	]);

	return readProfile(file).milliseconds;
}

//-----------------------------------------------------------------------------
// Projects
//-----------------------------------------------------------------------------

/**
 * Finds where a project is, or will be, checked out.
 *
 * The tag is part of the name, so changing a project's `ref` clones it again
 * instead of quietly measuring the old one.
 * @param project The project to locate.
 * @returns The directory.
 */
function checkoutOf(project) {
	return join(CHECKOUTS, `${project.name}-${project.ref}`);
}

/**
 * Clones a project unless it is already there.
 * @param project The project to clone.
 * @returns Nothing.
 * @throws {Error} When the clone fails.
 */
function ensureCheckout(project) {
	const directory = checkoutOf(project);

	if (existsSync(directory)) {
		return;
	}

	console.log(`Cloning ${project.repository} at ${project.ref}`);
	mkdirSync(CHECKOUTS, { recursive: true });

	/*
	 * Cloned under another name and then renamed, so that an interrupted
	 * clone is never mistaken for a whole project.
	 */
	const partial = `${directory}.partial`;

	rmSync(partial, { recursive: true, force: true });

	const { status } = spawnSync(
		"git",
		[
			// VS Code has paths longer than Windows allows by default.
			"-c",
			"core.longpaths=true",

			// The same bytes on every platform, whatever git is set to do.
			"-c",
			"core.autocrlf=false",
			"-c",
			"advice.detachedHead=false",
			"clone",
			"--depth=1",
			`--branch=${project.ref}`,
			project.repository,
			partial,
		],
		{ stdio: "inherit" },
	);

	if (status !== 0) {
		throw new Error(`Could not clone ${project.repository}.`);
	}

	renameSync(partial, directory);
}

/**
 * Reads every file in a project, to bring them into the disk cache.
 * @param directory Where the project is checked out.
 * @returns Nothing.
 */
function readAll(directory) {
	const { stdout } = spawnSync("git", ["ls-files", "-z"], {
		cwd: directory,
		encoding: "utf8",
		maxBuffer: Infinity,
	});

	for (const file of stdout.split("\0").filter(Boolean)) {
		try {
			readFileSync(join(directory, file));
		} catch {
			// A symbolic link to a directory, which has nothing to read.
		}
	}
}

//-----------------------------------------------------------------------------
// Runner
//-----------------------------------------------------------------------------

/**
 * Finds the middle value of a list of numbers.
 * @param values The numbers to reduce. Must not be empty.
 * @returns The median.
 */
function median(values) {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;

	return sorted.length % 2 === 1
		? sorted[middle]
		: (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Reduces the samples of one combination to what is reported.
 * @param samples What each run wrote. Must not be empty.
 * @returns The median time, every time it came from, and what was found.
 */
function summarize(samples) {
	const { files, problems, unparsed } = samples[0];
	const times = samples.map(({ milliseconds }) => milliseconds);

	return {
		milliseconds: median(times),
		samples: times,
		files,
		problems,
		unparsed,
	};
}

/**
 * Formats a time and how far the samples behind it disagreed.
 * @param summary What `summarize()` returned.
 * @returns The text to print.
 */
function formatTime({ milliseconds, samples }) {
	const spread =
		(100 * (Math.max(...samples) - Math.min(...samples))) /
		2 /
		milliseconds;

	return `${(milliseconds / 1000).toFixed(2)}s ±${spread.toFixed(0)}%`;
}

/**
 * Prints what share of each profiled run every section took.
 * @param results The measurements, each with its profiles.
 * @param parsers The parsers that were run.
 * @returns Nothing.
 */
function printProfiles(results, parsers) {
	const width = 11;
	const columns = results.flatMap(({ profiles }) =>
		parsers.map(({ id, label }) => ({
			label,
			milliseconds: profiles[id],
			total: Object.values(profiles[id]).reduce((a, b) => a + b),
		})),
	);
	const row = (label, cells) =>
		console.log(
			`  ${label.padEnd(26)}${cells
				.map(cell => cell.padStart(width))
				.join("")}`,
		);

	console.log("\n  Where the time went\n");

	// A rule set's name is printed over the columns of all its parsers.
	console.log(
		`  ${"".padEnd(26)}${results
			.map(({ config }) => config.padStart(width * parsers.length))
			.join("")}`,
	);
	row(
		"",
		columns.map(({ label }) => label),
	);

	for (const { name, title } of SECTIONS) {
		row(
			title,
			columns.map(
				({ milliseconds, total }) =>
					`${((100 * milliseconds[name]) / total).toFixed(1)}%`,
			),
		);
	}
}

/**
 * Lints one project with every combination and prints a table.
 * @param project The project to lint.
 * @param configs The rule sets to run.
 * @param runs How many samples to take of each combination.
 * @param profiling Whether to profile each combination as well.
 * @returns The measurements, for a caller collecting them into a data file.
 */
async function runProject(project, configs, runs, profiling) {
	const { title, parsers } = LANGUAGES[project.language];
	const [currentParser, ...otherParsers] = parsers;
	const samples = new Map(
		configs.map(({ name }) => [
			name,
			Object.fromEntries(parsers.map(({ id }) => [id, []])),
		]),
	);

	console.log(`\n${project.title} ${project.ref} (${title})`);
	readAll(checkoutOf(project));

	for (let run = 0; run < runs; run++) {
		// Each pass starts one parser further along than the last.
		const first = run % parsers.length;
		const order = [...parsers.slice(first), ...parsers.slice(0, first)];

		process.stdout.write(`  pass ${run + 1} of ${runs}: `);

		for (const { name } of configs) {
			for (const { id } of order) {
				samples.get(name)[id].push(await sample(project, name, id));

				// A dot per sample, so a run that takes minutes looks alive.
				process.stdout.write(".");
			}
		}

		process.stdout.write("\n");
	}

	const results = configs.map(config => ({
		config: config.name,
		title: config.title,
		...Object.fromEntries(
			parsers.map(({ id }) => [
				id,
				summarize(samples.get(config.name)[id]),
			]),
		),
	}));

	if (profiling) {
		process.stdout.write("  profiling:   ");

		for (const result of results) {
			result.profiles = {};

			for (const { id } of parsers) {
				result.profiles[id] = await profile(project, result.config, id);
				process.stdout.write(".");
			}
		}

		process.stdout.write("\n");
	}

	console.log(
		`\n  ${"rules".padEnd(30)} ${"parser".padEnd(25)} ` +
			`${"time".padStart(14)} ${"jskit speedup".padStart(14)}`,
	);

	for (const result of results) {
		for (const { id, name } of parsers) {
			const speedup =
				result[id].milliseconds / result[JSKIT].milliseconds;
			const cells = [
				(id === CURRENT ? result.title : "").padEnd(30),
				name.padEnd(25),
				formatTime(result[id]).padStart(14),
				(id === JSKIT ? "" : `${speedup.toFixed(2)}x`).padStart(14),
			];

			console.log(`  ${cells.join(" ")}`.trimEnd());
		}
	}

	console.log(`\n  ${results[0][JSKIT].files} files linted`);

	for (const result of results) {
		for (const { id, name } of otherParsers) {
			for (const [key, label] of [
				["files", "files linted"],
				["problems", "problems reported"],
				["unparsed", "files that failed to parse"],
			]) {
				const expected = result[CURRENT][key];
				const actual = result[id][key];

				if (actual !== expected) {
					console.log(
						`  DIFFERENT with ${result.title}: ${label} — ` +
							`${currentParser.name} ${expected}, ` +
							`${name} ${actual}`,
					);
				}
			}
		}
	}

	if (profiling) {
		printProfiles(results, parsers);
	}

	return {
		name: project.name,
		ref: project.ref,
		language: project.language,
		parser: currentParser.name,
		parsers: parsers.map(({ id, name }) => ({ id, name })),
		results,
	};
}

/**
 * Picks the entries with the given names.
 * @param kind What the entries are, for the error message.
 * @param entries The entries to pick from.
 * @param names The names to pick, in the order to return them.
 * @returns The entries.
 * @throws {Error} When a name matches nothing.
 */
function pick(kind, entries, names) {
	return names.map(name => {
		const found = entries.find(entry => entry.name === name);

		if (!found) {
			const known = [...new Set(entries.map(entry => entry.name))];

			throw new Error(
				`Unknown ${kind} "${name}". Choose from: ${known.join(", ")}.`,
			);
		}

		return found;
	});
}

/**
 * Reads the command line and runs what it asks for.
 * @returns Nothing.
 * @throws {Error} When the command line names something that does not exist.
 */
async function main() {
	const { values, positionals } = parseArgs({
		allowPositionals: true,
		allowNegative: true,
		options: {
			configs: { type: "string" },
			json: { type: "string" },
			measure: { type: "string" },
			profile: { type: "boolean", default: true },
			runs: { type: "string", default: String(DEFAULT_RUNS) },
		},
	});
	const projects =
		positionals.length > 0
			? pick("project", PROJECTS, positionals)
			: PROJECTS;
	const configNames = values.configs?.split(",");

	if (values.measure) {
		await measureOne(
			projects[0],
			checkoutOf(projects[0]),
			configNames[0],
			values.measure,
		);
		return;
	}

	const runs = Number(values.runs);

	if (!Number.isInteger(runs) || runs < 1) {
		throw new Error("--runs must be a positive whole number.");
	}

	if (configNames) {
		pick(
			"configuration",
			projects.flatMap(({ language }) => LANGUAGES[language].configs),
			configNames,
		);
	}

	// Everything is cloned up front, so that a failure to costs no samples.
	for (const project of projects) {
		ensureCheckout(project);
	}

	const { default: nativeBinding } =
		await import("@eslint/jskit-native").catch(() => ({ default: null }));
	const implementation =
		nativeBinding === null || process.env.JSKIT_NATIVE === "0"
			? "typescript"
			: "native";
	const { ESLint } = await import("eslint");

	console.log(
		`ESLint ${ESLint.version}, Node.js ${process.version}, ` +
			`jskit implementation: ${implementation}`,
	);

	const measured = [];

	for (const project of projects) {
		// A rule set only one language has is skipped for the other.
		const configs = LANGUAGES[project.language].configs.filter(
			({ name }) => !configNames || configNames.includes(name),
		);

		if (configs.length > 0) {
			measured.push(
				await runProject(project, configs, runs, values.profile),
			);
		}
	}

	if (values.json) {
		writeFileSync(
			values.json,
			`${JSON.stringify(
				{
					eslint: ESLint.version,
					node: process.version,
					platform: `${process.platform}-${process.arch}`,
					implementation,
					sections: SECTIONS,
					projects: measured,
				},
				null,
				2,
			)}\n`,
		);
		console.log(`\nWrote ${values.json}`);
	}
}

try {
	await main();
} catch (error) {
	console.error(`\n${error.message}`);
	process.exitCode = 1;
}
