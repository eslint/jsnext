# Configuring `eslintParser`

`eslintParser` is a ready-made parser object for ESLint. It replaces both
`espree` and `@typescript-eslint/parser`, and it supplies the scope graph too,
so one parser covers JavaScript, TypeScript, and JSX.

> [!WARNING]
> `@eslint/jskit` is experimental. The parser's options and behavior may change
> in any release, so pin an exact version.

## Getting started

```bash
npm install --save-dev --save-exact eslint @eslint/jskit
```

Set `eslintParser` as the parser in a flat config file:

```js
// eslint.config.js
import { defineConfig } from "eslint/config";
import { eslintParser } from "@eslint/jskit";

export default defineConfig([
	{
		files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
		languageOptions: {
			parser: eslintParser,
		},
	},
]);
```

`files` does two jobs here. It says which files use this parser, and it makes
ESLint lint them at all: without it, ESLint looks only at `.js`, `.mjs`, and
`.cjs` files.

## What the file name decides

Most projects need no parser options, because the file's extension supplies
them:

| Extension                   | Language   | JSX | Declaration file |
| --------------------------- | ---------- | --- | ---------------- |
| `.js`, `.mjs`, `.cjs`       | JavaScript | no  | no               |
| `.jsx`                      | JavaScript | yes | no               |
| `.ts`, `.mts`, `.cts`       | TypeScript | no  | no               |
| `.tsx`                      | TypeScript | yes | no               |
| `.d.ts`, `.d.mts`, `.d.cts` | TypeScript | no  | yes              |
| anything else, or no name   | TypeScript | no  | no               |

Syntax that does not belong in a file is a parsing error. A type annotation in
a `.js` file is one example, and an element in a `.ts` file is another.

## Options

ESLint's own `languageOptions.sourceType` is respected. Everything else goes in
`languageOptions.parserOptions`:

| Option                       | Type             | Default                                          | What it does                                                                          |
| ---------------------------- | ---------------- | ------------------------------------------------ | ------------------------------------------------------------------------------------- |
| `dialect`                    | `"js"` \| `"ts"` | from the file name                               | Whether to read the file as JavaScript or TypeScript.                                 |
| `ecmaFeatures.jsx`           | `boolean`        | from the file name                               | Whether JSX is allowed.                                                               |
| `ecmaFeatures.globalReturn`  | `boolean`        | `false`                                          | Allows `return` at the top level of a script. Ignored for modules.                    |
| `ecmaFeatures.impliedStrict` | `boolean`        | `false`                                          | Makes scope analysis treat the file as strict mode code without a directive.          |
| `declaration`                | `boolean`        | from the file name                               | Whether to treat the whole file as a declaration file.                                |
| `lib`                        | `string[]`       | `["esnext"]` for TypeScript, none for JavaScript | The TypeScript standard libraries whose types are known, named as in `tsconfig.json`. |

Any other parser option is ignored. In particular, `ecmaVersion` has no effect
on parsing, because the latest syntax is always accepted, and `project` and
`projectService` do nothing (see [Limitations](#limitations)).

## Common setups

### JSX in `.js` files

```js
{
	files: ["**/*.js"],
	languageOptions: {
		parser: eslintParser,
		parserOptions: {
			ecmaFeatures: { jsx: true },
		},
	},
}
```

Leave this off for `.ts` files. With JSX on, `<T>value` is read as an element
rather than a type assertion.

### CommonJS

ESLint already treats `.cjs` files as CommonJS and `.js` files as modules. If
your `.js` files are CommonJS, say so with `sourceType`:

```js
{
	files: ["**/*.js"],
	languageOptions: {
		parser: eslintParser,
		sourceType: "commonjs",
	},
}
```

### Browser types in TypeScript

The default `lib` leaves out the DOM, so `no-undef` reports a type such as
`HTMLElement`. Add `"dom"` to make those types known:

```js
{
	files: ["**/*.ts", "**/*.tsx"],
	languageOptions: {
		parser: eslintParser,
		parserOptions: {
			lib: ["esnext", "dom"],
		},
	},
}
```

`lib` covers names used as types. Names used as values, such as `document`,
still come from `languageOptions.globals`.

### With `typescript-eslint` rules

The `typescript-eslint` rules that do not need type information work with
`eslintParser`. Its shared configs also set `@typescript-eslint/parser`, so put
`eslintParser` **after** them, where it takes precedence.

The example below needs two more packages:

```bash
npm install --save-dev @eslint/js @typescript-eslint/eslint-plugin
```

```js
// eslint.config.js
import { defineConfig } from "eslint/config";
import js from "@eslint/js";
import tseslint from "@typescript-eslint/eslint-plugin";
import { eslintParser } from "@eslint/jskit";

export default defineConfig([
	js.configs.recommended,
	tseslint.configs["flat/recommended"],
	{
		files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
		languageOptions: {
			parser: eslintParser,
		},
	},

	// The shared config reads every file as a module, so set this back.
	{
		files: ["**/*.cjs"],
		languageOptions: {
			sourceType: "commonjs",
		},
	},
]);
```

### Core rules on TypeScript

Turn off two of ESLint's core rules for TypeScript files, as
`typescript-eslint`'s recommended config does:

- `no-unused-vars` reports the parameters of overloads and other signatures
  that have no body. Use `@typescript-eslint/no-unused-vars` instead.
- `no-undef` duplicates a check TypeScript already makes, and does not know
  about globals your project's type packages declare.

## Limitations

- **No type-aware rules.** The parser does not run the type checker, so a rule
  that needs type information, such as
  `@typescript-eslint/no-floating-promises`, stops ESLint with an error. Keep
  using `@typescript-eslint/parser` if you depend on those rules.

## Choosing the implementation

On Node.js, the parser runs in Rust when `@eslint/jskit-native` has a binary for
your platform, and in TypeScript otherwise. The results are the same either
way, and there is nothing to configure. To rule the native code out while
tracking down a problem, set `JSKIT_NATIVE=0` in the environment.

## More information

- [Using it with ESLint](./parse/api.md#using-it-with-eslint) in the parser's
  API documentation covers what `parseForESLint()` returns and how its tree
  differs from `toAST()`'s.
- [Deviations](../../../docs/deviations.md) lists every deliberate difference
  from `espree` and `@typescript-eslint/parser`.
- [The benchmarks](../benchmarks/README.md) include one that lints whole
  codebases with this parser and the one it replaces.
