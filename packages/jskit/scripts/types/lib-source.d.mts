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
