/**
 * @fileoverview The codebases the end-to-end ESLint benchmark can lint.
 *
 * Adding a project means adding an entry to `PROJECTS`; nothing in
 * `benchmark.js` names one. Each entry has these properties:
 *
 * - `name` — what the project is called on the command line.
 * - `title` — what it is called in the output.
 * - `repository` — the URL to clone.
 * - `ref` — the tag to clone. Always a tag and never a branch, because two
 *   runs are only comparable when they lint the same source.
 * - `language` — `"javascript"` or `"typescript"`. This decides which files
 *   are linted, which rule sets are run, and which parser is the baseline. A
 *   project is treated as purely one or the other: the few files of the other
 *   language in it are not linted.
 * - `sourceType` — optional. How to read the project's `.js` files. ESLint
 *   assumes `"module"` for them otherwise.
 * - `globals` — optional. Names of the `globals` package's environments to
 *   declare, so that `no-undef` reports roughly what it would for the
 *   project's own configuration.
 * - `ignores` — optional. Patterns for what not to lint, which should follow
 *   what the project leaves out of its own lint run.
 * - `ignoreFile` — optional. A file in the project holding more such
 *   patterns, one per line, for a project that keeps its list in one.
 */

export const PROJECTS = [
	{
		name: "eslint",
		title: "ESLint",
		repository: "https://github.com/eslint/eslint",
		ref: "v10.17.0",
		language: "javascript",
		sourceType: "commonjs",
		globals: ["node", "mocha"],

		// The global ignores in the project's own `eslint.config.js`.
		ignores: [
			"docs/!(src|tools)/",
			"docs/src/!(_data)",
			"templates/**",
			"tests/bench/**",
			"tests/fixtures/**",
			"tests/performance/**",
		],
	},
	{
		name: "vscode",
		title: "VS Code",
		repository: "https://github.com/microsoft/vscode",
		ref: "1.151.1",
		language: "typescript",
		globals: ["browser", "node", "mocha"],

		// The project's own `eslint.config.js` reads its ignores from here.
		ignoreFile: ".eslint-ignore",
	},
];
