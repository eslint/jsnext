/**
 * @fileoverview Types for `lib-source.mjs`, which the unit test that checks
 * the committed library buffer imports.
 */

/**
 * Reads the standard library's declaration files as one program.
 * @returns The text, each file after the files it references.
 */
export function libSource(): string;
