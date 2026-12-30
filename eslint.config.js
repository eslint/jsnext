import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";
import { eslintParser } from "./packages/jskit/dist/jskit.js";

/*
 * `typescript-eslint`'s `flat/recommended` is three objects: a base that
 * registers the plugin and sets `@typescript-eslint/parser`, the overrides
 * that switch off core rules TypeScript already checks, and the rules
 * themselves. The base is the one left out, so every rule runs on this
 * repository's own parser and scope graph rather than the reference ones —
 * which is the point: a rule that misbehaves here is a compatibility bug.
 * None of these rules is type-aware, so none of them needs `parserServices`.
 */
const [, tsOverrides, tsRecommended] = tseslint.configs["flat/recommended"];

export default defineConfig([
	/*
	 * `test262` is where AGENTS.md says to clone the suite, and it is 52,000
	 * files of deliberately invalid JavaScript. Linting it is neither wanted nor
	 * survivable. `.benchmark-projects` holds whole codebases that the end-to-end
	 * benchmark lints with configurations of its own. `.claude/worktrees` holds other checkouts of this repository,
	 * each with its own config and its own (possibly unbuilt) `dist/`.
	 */
	globalIgnores([
		"**/dist/",
		"test262/**",
		".benchmark-projects/",
		".claude/worktrees/",
		"packages/jskit-inspect/.astro/",
	]),
	{
		files: ["**/*.js", "**/*.mjs", "**/*.ts"],
		plugins: { js, "@typescript-eslint": tseslint },
		extends: ["js/recommended"],
		languageOptions: {
			parser: eslintParser,
			globals: globals.node,
		},
	},
	{
		...tsRecommended,
		files: ["**/*.js", "**/*.mjs", "**/*.ts"],
	},

	/*
	 * Among other things this turns off `no-undef`, which only understands
	 * values and so reports every type name in TypeScript as undefined. Its own
	 * `files` also names `.tsx`, `.mts`, and `.cts`, and naming a file is what
	 * makes ESLint lint it, so this narrows it to what the first block parses.
	 */
	{
		...tsOverrides,
		files: ["**/*.ts"],
	},
	{
		/*
		 * The binding loader is CommonJS on purpose: it has to `require()` a
		 * `.node` file and a package whose name it computes at runtime.
		 */
		files: ["packages/jskit-native/index.js"],
		rules: {
			"@typescript-eslint/no-require-imports": "off",
		},
	},
]);
