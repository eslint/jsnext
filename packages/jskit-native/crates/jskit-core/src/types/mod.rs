//! The type analyzer: two passes over the parse and scope buffers, producing
//! the binary type format.
//!
//! Port of `packages/jskit/src/types/` — `inferTypes()` only. The reading
//! layers (`Types`, `TypesBufferReader`, `toTypeTree()`) stay in TypeScript.

pub mod buffer;
pub mod builder;
pub mod foreign;
pub mod walker;
pub mod well_known;

use crate::scope::binary_ast::BinaryAst;
use crate::scope::buffer::SCOPE_H_SYMBOL_COUNT;
use builder::TypesBuilder;
use foreign::ForeignTypes;
use walker::TypesWalker;

/// Infers what types a parsed program states, without checking anything.
///
/// `parse_words` is the parse buffer viewed as words, `source` the text it
/// was parsed from, and `scope_words` the scope buffer `analyze()` produced
/// over the same parse result. `lib` says whether to read the standard
/// library's types, which a program that is itself the library is read
/// without, and `imports` holds the type buffers of the files the program
/// imports, each with the module specifier the program writes for it.
/// `globals` holds the type buffers of the files whose globals the program
/// can name; a module's declares none and is passed over. `same_files`
/// holds, for a specifier of `imports`, a specifier that file writes for
/// a file the program names too and the program's specifier for it. The result is
/// the type buffer, byte-identical to the TypeScript `inferTypes()`.
pub fn infer_types(
    parse_words: &[u32],
    source: &[u16],
    scope_words: &[u32],
    lib: bool,
    imports: &[(Vec<u16>, ForeignTypes)],
    globals: &[ForeignTypes],
    files: &[Vec<u16>],
    declaration: bool,
    same_files: &[(Vec<u16>, Vec<u16>, Vec<u16>)],
) -> Vec<u8> {
    let ast = BinaryAst::new(parse_words, source);
    let mut builder = TypesBuilder::new(scope_words[SCOPE_H_SYMBOL_COUNT] as usize);
    let library = if lib { foreign::lib_types() } else { None };

    TypesWalker::new(
        &ast,
        scope_words,
        &mut builder,
        library,
        imports,
        globals,
        files,
        declaration,
        same_files,
    )
    .build();

    builder.finish()
}
