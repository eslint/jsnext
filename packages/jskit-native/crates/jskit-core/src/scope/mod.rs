//! The scope analyzer: one walk over the parse buffer, producing the binary
//! scope format.
//!
//! Port of the binary path of `packages/jskit/src/scope/` — `analyze()` only.
//! The tree entry point (`analyzeTree()`), the rehydrated object graph, and
//! the query views stay in TypeScript; they consume the buffer this module
//! produces.

pub mod binary_ast;
pub mod buffer;
pub mod builder;
pub mod lib_globals;
pub mod lib_tables;
pub mod options;
pub mod pattern;
pub mod referencer;

use std::borrow::Cow;

use binary_ast::BinaryAst;
use builder::ScopeBuilder;
pub use builder::ScopeBuffer;
use options::ResolvedOptions;
use referencer::Referencer;

pub use options::ScopeSourceType;

/// Finds the scopes of a parsed program and resolves every identifier in it.
///
/// `parse_words` is the parse buffer viewed as little-endian words, and
/// `source` is the exact text it was parsed from, as UTF-16 code units. The
/// result is the scope buffer, byte-identical to the TypeScript `analyze()`.
///
/// Panics on a `lib` name TypeScript does not define; a caller that takes the
/// names from outside checks them with `lib_globals::resolve_lib` first.
pub fn analyze(parse_words: &[u32], source: &[u16], options: ResolvedOptions) -> Vec<u8> {
    let graph = analyze_program(parse_words, source, options);
    let mut buffer = vec![0u8; graph.byte_length()];

    graph.write_to(&mut buffer);

    buffer
}

/// `analyze()`, leaving it to the caller to say where the buffer goes.
pub fn analyze_program(
    parse_words: &[u32],
    source: &[u16],
    options: ResolvedOptions,
) -> ScopeBuffer {
    let ast = BinaryAst::new(parse_words, source);
    let root = ast.root;
    let globals = options.globals.clone();
    let lib = lib_globals::resolve_lib(&options.lib).unwrap_or_else(|message| panic!("{message}"));
    let mut builder = ScopeBuilder::new(ast, options);

    Referencer::new(&mut builder).visit(root);

    // Even an empty `lib` declares the `const` of `x as const`.
    builder.lib_key = lib.key.clone();
    builder.add_lib_globals(&lib);

    if let Some(globals) = globals {
        builder.add_globals(&globals);
    }

    builder.finish()
}

/// Views a parse buffer's bytes as words. A little-endian machine reads them
/// in place; anything else, or a misaligned buffer, gets a converted copy.
pub fn words_of(buffer: &[u8]) -> Cow<'_, [u32]> {
    if cfg!(target_endian = "little") {
        // SAFETY: every bit pattern is a valid `u32`, and `align_to` puts
        // only aligned, whole words in the middle slice.
        let (before, words, _) = unsafe { buffer.align_to::<u32>() };

        if before.is_empty() {
            return Cow::Borrowed(words);
        }
    }

    buffer
        .chunks_exact(4)
        .map(|chunk| u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
        .collect()
}
