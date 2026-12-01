/**
 * @fileoverview Types for `boxed-source.mjs`, which the unit test that
 * checks the committed buffer of the primitives' members imports.
 */

import type { TypesBufferReader } from "../../src/index.js";

/** Each primitive's keyword, and the interface the library boxes it as. */
export const BOXES: ReadonlyArray<readonly [string, string]>;

/**
 * Builds the buffer of the primitives' members.
 * @param api The package, built or as source.
 * @param library The standard library's type buffer.
 * @returns The type buffer, without its node-type index.
 * @throws {Error} When the library does not declare one of the interfaces,
 *      or names a member in a way the program cannot read it.
 */
export function boxedTypes(
	api: typeof import("../../src/index.js"),
	library: TypesBufferReader,
): ArrayBuffer;
