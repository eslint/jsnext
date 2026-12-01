/**
 * @fileoverview Types for `lib-source.mjs`, which the unit test that checks
 * the committed library buffer imports.
 */

/**
 * Reads the standard library's declaration files as one program.
 * @returns The text, each file after the files it references.
 */
export function libSource(): string;

/**
 * A type buffer without its node-type index, which nothing reads of the
 * library's.
 * @param types The type buffer `inferTypes()` wrote.
 * @returns The same buffer with an empty node-type index.
 */
export function withoutNodeTypes(types: ArrayBuffer): ArrayBuffer;

/**
 * The members the standard library declares under a well-known symbol,
 * which the library's type buffer does not record.
 * @param program The library's syntax tree, as `toAST()` decodes it.
 * @returns The members' names, by the name of the type that has them.
 */
export function libSymbolMembers(program: object): Record<string, string[]>;
