//! Node-API bindings for jskit-core.
//!
//! Each function takes the source text as a JavaScript string, works on its
//! UTF-16 code units directly — the same units every offset in the binary
//! formats counts — and returns an `ArrayBuffer`. `parse()` and `analyze()`
//! write theirs into memory V8 allocated, because V8 can free that as soon as
//! it collects the object. Memory handed over from Rust is only freed when the
//! event loop next turns, so a caller that works through files synchronously
//! would touch fresh pages for every one.
//!
//! A `ParseError` crosses the boundary as an `Error` whose message packs the
//! structured fields with `\u{1}` separators; the JavaScript wrapper in
//! `@eslint/jskit` rebuilds a real `ParseError` from them.

#![deny(clippy::all)]

use napi::bindgen_prelude::*;
use napi::{check_status, sys, Env, JsArrayBuffer, JsObject, JsString, NapiRaw};
use napi_derive::napi;

use jskit_core::parse::{
    Dialect, ParseError, ParseOptions, SourceType, ValidateSourceType,
};
use jskit_core::scope::options::{ResolvedOptions, ScopeSourceType};

/// A program's text as UTF-16, in memory kept from call to call.
struct SourceText(Vec<u16>, usize);

thread_local! {
    static TEXT: std::cell::Cell<Vec<u16>> = const { std::cell::Cell::new(Vec::new()) };
}

/// Text buffers above this many code units are freed rather than kept.
const TEXT_LIMIT: usize = 4 << 20;

impl SourceText {
    /// Copies a JavaScript string's code units out of the engine.
    fn read(env: &Env, text: &JsString) -> Result<Self> {
        let length = text.utf16_len()?;
        let mut units = TEXT.with(|kept| kept.take());

        // The engine writes a NUL terminator after the text.
        if units.len() < length + 1 {
            units = vec![0; length + 1];
        }

        let mut written = 0;

        // SAFETY: the handle and environment are live for this call, and the
        // buffer holds the `units.len()` code units the engine is told about.
        check_status!(unsafe {
            sys::napi_get_value_string_utf16(
                env.raw(),
                text.raw(),
                units.as_mut_ptr(),
                units.len(),
                &mut written,
            )
        })?;

        Ok(SourceText(units, written))
    }

    /// The text's code units.
    fn units(&self) -> &[u16] {
        &self.0[..self.1]
    }
}

impl Drop for SourceText {
    fn drop(&mut self) {
        if self.0.len() <= TEXT_LIMIT {
            let units = std::mem::take(&mut self.0);
            let _ = TEXT.try_with(|kept| kept.set(units));
        }
    }
}

/// Creates an `ArrayBuffer` and has `write` fill it. `write` must store every
/// byte: the memory arrives with whatever was in it.
///
/// V8 zeroes what `napi_create_arraybuffer()` returns, which for a buffer of
/// megabytes costs about as much as filling it. A Node.js `Buffer` is not
/// zeroed, and the `ArrayBuffer` underneath one is an ordinary one, so the
/// result is taken from there whenever the `Buffer` has it to itself.
fn create_result(
    env: &Env,
    byte_length: usize,
    write: impl FnOnce(&mut [u8]),
) -> Result<JsArrayBuffer> {
    let mut data = std::ptr::null_mut();
    let mut view = std::ptr::null_mut();
    let mut backing = std::ptr::null_mut();
    let mut backing_length = 0;
    let mut offset = 0;

    // SAFETY: every out-pointer is live for the calls, and `view` and
    // `backing` are handles in the current scope once their calls succeed.
    unsafe {
        check_status!(sys::napi_create_buffer(
            env.raw(),
            byte_length,
            &mut data,
            &mut view
        ))?;
        check_status!(sys::napi_get_typedarray_info(
            env.raw(),
            view,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut backing,
            &mut offset
        ))?;
        check_status!(sys::napi_get_arraybuffer_info(
            env.raw(),
            backing,
            std::ptr::null_mut(),
            &mut backing_length
        ))?;
    }

    if offset == 0 && backing_length == byte_length && !data.is_null() {
        // SAFETY: `data` is `byte_length` bytes that only this call can reach.
        write(unsafe { std::slice::from_raw_parts_mut(data.cast::<u8>(), byte_length) });

        // SAFETY: `backing` is a live `ArrayBuffer` handle.
        return unsafe { JsArrayBuffer::from_napi_value(env.raw(), backing) };
    }

    let mut buffer = env.create_arraybuffer(byte_length)?;

    write(&mut buffer);

    Ok(buffer.into_raw())
}

/// The options `parse()` accepts, mirroring the TypeScript `ParseOptions`.
#[napi(object)]
#[derive(Default)]
pub struct NativeParseOptions {
    pub source_type: Option<String>,
    pub jsx: Option<bool>,
    pub dialect: Option<String>,
    pub source: Option<bool>,
    pub tokens: Option<bool>,
    pub parents: Option<bool>,
}

fn encode_parse_error(error: &ParseError) -> Error {
    Error::new(
        Status::GenericFailure,
        format!(
            "ParseError\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
            error.index, error.line_number, error.column, error.message
        ),
    )
}

fn resolve_options(options: Option<NativeParseOptions>) -> Result<ParseOptions> {
    let options = options.unwrap_or_default();
    let source_type = match options.source_type.as_deref() {
        None | Some("module") => SourceType::Module,
        Some("script") => SourceType::Script,
        Some("commonjs") => SourceType::CommonJs,
        Some(other) => {
            return Err(Error::new(
                Status::InvalidArg,
                format!("Unknown sourceType: {other}"),
            ))
        }
    };

    let dialect = match options.dialect.as_deref() {
        None | Some("ts") => Dialect::Ts,
        Some("js") => Dialect::Js,
        Some(other) => {
            return Err(Error::new(
                Status::InvalidArg,
                format!("Unknown dialect: {other}"),
            ))
        }
    };

    Ok(ParseOptions {
        source_type,
        jsx: options.jsx.unwrap_or(false),
        dialect,
        source: options.source.unwrap_or(false),
        tokens: options.tokens.unwrap_or(false),
        parents: options.parents.unwrap_or(false),
    })
}

/// Parses source text into one binary parse buffer.
#[napi]
pub fn parse(
    env: Env,
    code: JsString,
    options: Option<NativeParseOptions>,
) -> Result<JsArrayBuffer> {
    let options = resolve_options(options)?;
    let text = SourceText::read(&env, &code)?;
    let program = jskit_core::parse::parse_program(text.units(), &options)
        .map_err(|error| encode_parse_error(&error))?;
    create_result(&env, program.byte_length(), |out| program.write_to(out))
}

/// The options `validate()` accepts. The buffer's recorded source type is
/// resolved against the caller's request on the JavaScript side, which also
/// locates the reported offsets, so what crosses is already settled.
#[napi(object)]
#[derive(Default)]
pub struct NativeValidateOptions {
    pub source_type: Option<String>,
    pub dialect: Option<String>,
    pub jsx: Option<bool>,
    pub declaration: Option<bool>,
}

/// Checks a parse result for problems that depend on how the program is
/// meant to be interpreted.
///
/// `result` is the parse buffer `parse()` produced and `text` the exact
/// source it was parsed from; the JavaScript wrapper recovers the text from
/// the buffer's cache before calling in. Each problem comes back as
/// `{ message, start }`, with the message built from UTF-16 units so that a
/// quoted name keeps even a lone surrogate the program spelled.
#[napi]
pub fn validate(
    env: Env,
    result: JsArrayBuffer,
    text: JsString,
    options: Option<NativeValidateOptions>,
) -> Result<Vec<JsObject>> {
    let buffer = result.into_value()?;
    let words = jskit_core::scope::words_of(&buffer);
    let utf16 = text.into_utf16()?;
    let slice = utf16.as_slice();
    let units = &slice[..slice.len().saturating_sub(1)];
    let options = options.unwrap_or_default();
    let source_type = match options.source_type.as_deref() {
        None | Some("module") => ValidateSourceType::Module,
        Some("script") => ValidateSourceType::Script,
        Some("commonjs") => ValidateSourceType::CommonJs,
        Some(other) => {
            return Err(Error::new(
                Status::InvalidArg,
                format!("Unknown sourceType: {other}"),
            ))
        }
    };

    let problems = jskit_core::parse::validate_ast(
        &words,
        units,
        source_type,
        options.dialect.as_deref() == Some("js"),
        options.jsx.unwrap_or(false),
        options.declaration.unwrap_or(false),
    );

    let mut located = Vec::with_capacity(problems.len());

    for problem in problems {
        let mut object = env.create_object()?;

        object.set_named_property("message", env.create_string_utf16(&problem.message)?)?;
        object.set_named_property("start", problem.start)?;
        located.push(object);
    }

    Ok(located)
}

/// The options `analyze()` accepts, mirroring the TypeScript
/// `AnalyzeOptions` — `text` stays on the JavaScript side, which resolves the
/// source before calling in.
#[napi(object)]
#[derive(Default)]
pub struct NativeAnalyzeOptions {
    pub source_type: Option<String>,
    pub dialect: Option<String>,
    pub jsx: Option<bool>,
    pub implied_strict: Option<bool>,
    pub global_return: Option<bool>,
    pub ignore_eval: Option<bool>,
    pub globals: Option<Vec<String>>,
    pub lib: Option<Vec<String>>,
    pub lib_references: Option<String>,
    pub jsx_pragma: Option<String>,
    pub jsx_fragment_name: Option<String>,
}

fn utf16_units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

fn resolve_analyze_options(options: Option<NativeAnalyzeOptions>) -> Result<ResolvedOptions> {
    let options = options.unwrap_or_default();
    let source_type = match options.source_type.as_deref() {
        None | Some("module") => ScopeSourceType::Module,
        Some("script") => ScopeSourceType::Script,
        Some("commonjs") => ScopeSourceType::CommonJs,
        Some(other) => {
            return Err(Error::new(
                Status::InvalidArg,
                format!("Unknown sourceType: {other}"),
            ))
        }
    };

    let lib = options
        .lib
        .unwrap_or_else(jskit_core::scope::lib_globals::default_lib);

    if let Err(message) = jskit_core::scope::lib_globals::resolve_lib(&lib) {
        return Err(Error::new(Status::InvalidArg, message));
    }

    let lib_types_only = match options.lib_references.as_deref() {
        None | Some("all") => false,
        Some("types") => true,
        Some(other) => {
            return Err(Error::new(
                Status::InvalidArg,
                format!("Unknown libReferences: {other}"),
            ))
        }
    };

    Ok(ResolvedOptions {
        source_type,
        dialect_ts: options.dialect.as_deref() != Some("js"),
        jsx: options.jsx.unwrap_or(true),
        implied_strict: options.implied_strict.unwrap_or(false),
        global_return: options.global_return.unwrap_or(false),
        ignore_eval: options.ignore_eval.unwrap_or(false),
        globals: options
            .globals
            .map(|names| names.iter().map(|name| utf16_units(name)).collect()),
        lib,
        lib_types_only,
        jsx_pragma: options.jsx_pragma.as_deref().map(utf16_units),
        jsx_fragment_name: options.jsx_fragment_name.as_deref().map(utf16_units),
    })
}

/// Finds the scopes of a parsed program and resolves every identifier in it.
///
/// `result` is the parse buffer `parse()` produced and `text` the exact
/// source it was parsed from; the JavaScript wrapper recovers the text from
/// the buffer's cache before calling in.
#[napi]
pub fn analyze(
    env: Env,
    result: JsArrayBuffer,
    text: JsString,
    options: Option<NativeAnalyzeOptions>,
) -> Result<JsArrayBuffer> {
    let buffer = result.into_value()?;
    let words = jskit_core::scope::words_of(&buffer);
    let source = SourceText::read(&env, &text)?;
    let options = resolve_analyze_options(options)?;
    let graph = jskit_core::scope::analyze_program(&words, source.units(), options);
    create_result(&env, graph.byte_length(), |out| graph.write_to(out))
}

/// Builds the control flow graph of a parsed program.
///
/// `parsed` and `scope` are the parse and scope buffers over the same
/// program, and `text` is the exact source; the JavaScript wrapper validates
/// both buffers and recovers the text before calling in.
#[napi]
pub fn create_graph(
    env: Env,
    parsed: JsArrayBuffer,
    scope: JsArrayBuffer,
    text: JsString,
) -> Result<JsArrayBuffer> {
    let parse_buffer = parsed.into_value()?;
    let parse_words = jskit_core::scope::words_of(&parse_buffer);
    let scope_buffer = scope.into_value()?;
    let scope_words = jskit_core::scope::words_of(&scope_buffer);
    let utf16 = text.into_utf16()?;
    let slice = utf16.as_slice();
    let units = &slice[..slice.len().saturating_sub(1)];
    let flow_buffer = jskit_core::flow::create_graph(&parse_words, units, &scope_words);

    Ok(env.create_arraybuffer_with_data(flow_buffer)?.into_raw())
}

/// The native `inferTypes()`: byte-identical to the TypeScript walk.
///
/// `parsed` and `scope` are the parse and scope buffers over the same
/// program, and `text` is the exact source; the JavaScript wrapper validates
/// both buffers and recovers the text before calling in.
#[napi]
pub fn infer_types(
    env: Env,
    parsed: JsArrayBuffer,
    scope: JsArrayBuffer,
    text: JsString,
    lib: Option<bool>,
    specifiers: Option<Vec<String>>,
    imports: Option<Vec<JsArrayBuffer>>,
) -> Result<JsArrayBuffer> {
    let parse_buffer = parsed.into_value()?;
    let parse_words = jskit_core::scope::words_of(&parse_buffer);
    let scope_buffer = scope.into_value()?;
    let scope_words = jskit_core::scope::words_of(&scope_buffer);
    let utf16 = text.into_utf16()?;
    let slice = utf16.as_slice();
    let units = &slice[..slice.len().saturating_sub(1)];
    let mut imported = Vec::new();

    // Each imported file's type buffer, with the specifier that names it.
    for (specifier, buffer) in specifiers
        .unwrap_or_default()
        .into_iter()
        .zip(imports.unwrap_or_default())
    {
        let value = buffer.into_value()?;
        let foreign = jskit_core::types::foreign::ForeignTypes::new(&value).ok_or_else(|| {
            Error::new(
                Status::InvalidArg,
                "The buffer is not a type buffer.".to_string(),
            )
        })?;

        imported.push((specifier.encode_utf16().collect::<Vec<u16>>(), foreign));
    }

    let types_buffer = jskit_core::types::infer_types(
        &parse_words,
        units,
        &scope_words,
        lib.unwrap_or(true),
        &imported,
    );

    Ok(env.create_arraybuffer_with_data(types_buffer)?.into_raw())
}
