//! The binary type format, field by field.
//!
//! Port of `packages/jskit/src/types/types-buffer.ts`. Every constant here
//! must match its TypeScript counterpart exactly; the differential tools
//! compare raw bytes.

/// The first word of every type buffer: "JSTY" read as little-endian bytes.
pub const TYPES_BUFFER_MAGIC: u32 = 0x5954534a;

/// The format version this module writes.
pub const TYPES_BUFFER_VERSION: u32 = 1;

pub const TYPES_H_MAGIC: usize = 0;
pub const TYPES_H_VERSION: usize = 1;
pub const TYPES_H_FLAGS: usize = 2;

/// A bit of the header's flags word: the file is a module, one with an
/// `import` or an `export` at its top level. What a module's exports
/// section lists is what it exports; what a script's lists is the globals
/// it declares, which is why only a script's buffer is read for globals.
pub const TYPES_F_MODULE: u32 = 1;

/// A bit of the header's flags word: the file was read as a declaration
/// file, a `.d.ts`, because `inferTypes()` was told it is one. The
/// buffer's claims hold for the file read that way, so whatever asks it
/// a question reads the file the same way.
pub const TYPES_F_DECLARATION: u32 = 2;

/// A bit of the header's flags word: the module may export a name as a
/// type alone that its export record calls a value. An export record
/// says what the name means where it is declared, and
/// `export type { C }` of a class exports no value all the same. Set
/// for a module that writes `export type *`, that exports a name it
/// imported by `import =`, or that exports again
/// from a file whose buffer has the bit. Without it, a record that says
/// value exports one.
pub const TYPES_F_TYPE_EXPORTS: u32 = 4;

/// A bit of the header's flags word, beside `TYPES_F_TYPE_EXPORTS`: the
/// module may export a name as a type alone for a reason other than
/// `export type * from`, whose names are members of a namespace import
/// all the same.
pub const TYPES_F_TYPE_NAMES: u32 = 8;
pub const TYPES_H_TYPE_COUNT: usize = 3;
pub const TYPES_H_MEMBER_COUNT: usize = 4;
pub const TYPES_H_SYMBOL_COUNT: usize = 5;
pub const TYPES_H_TYPES_BASE: usize = 6;
pub const TYPES_H_MEMBERS_BASE: usize = 7;
pub const TYPES_H_POOL_BASE: usize = 8;
pub const TYPES_H_SYMBOLS_BASE: usize = 9;
pub const TYPES_H_SYMBOL_TYPES_BASE: usize = 10;
pub const TYPES_H_SYMBOL_TYPES_COUNT: usize = 11;
pub const TYPES_H_DECLARED_TYPES_BASE: usize = 12;
pub const TYPES_H_NODE_TYPE_BASE: usize = 13;
pub const TYPES_H_NODE_TYPE_COUNT: usize = 14;
pub const TYPES_H_STRINGS_BASE: usize = 15;
pub const TYPES_H_STRING_COUNT: usize = 16;
pub const TYPES_H_STRING_BYTES: usize = 17;
pub const TYPES_H_IMPORTS_BASE: usize = 18;
pub const TYPES_H_IMPORT_COUNT: usize = 19;

/// How many words the header occupies.
// The exports section: what the file makes visible to other files.
pub const TYPES_H_EXPORTS_BASE: usize = 20;
pub const TYPES_H_EXPORT_COUNT: usize = 21;

// The type-parameter index: the type parameters of a generic function,
// class, or interface, which its record has no word for.
pub const TYPES_H_PARAMETERS_BASE: usize = 22;
pub const TYPES_H_PARAMETER_COUNT: usize = 23;

/// The deprecated uses: the handle of every identifier the walk found to
/// name something its declaration marks `@deprecated`, sorted, one word
/// each.
pub const TYPES_H_DEPRECATED_BASE: usize = 24;
pub const TYPES_H_DEPRECATED_COUNT: usize = 25;

/// The resolved calls: for every call the walk knows the one signature
/// of, the call's handle and that signature's type ID, sorted by handle.
pub const TYPES_H_CALLS_BASE: usize = 26;
pub const TYPES_H_CALL_COUNT: usize = 27;

/// How many records follow the file's own exports in the exports
/// section: what it declares for other modules, which is no export of its
/// own. A record with `EXF_MODULE` names an ambient module, and the
/// records after it, up to the next such record, are what that module
/// exports. `TYPES_H_EXPORT_COUNT` counts none of them.
pub const TYPES_H_AMBIENT_COUNT: usize = 28;

pub const TYPES_HEADER_WORDS: usize = 29;

/// Words per resolved call. Entries are sorted by node handle.
pub const RESOLVED_CALL_WORDS: usize = 2;
pub const RC_NODE: usize = 0;
pub const RC_SIGNATURE: usize = 1;

/// Words per type index entry. Entries are sorted by type ID, and a
/// field that does not apply to the type is `0`.
pub const TYPE_PARAMETERS_WORDS: usize = 7;
pub const TP_TYPE: usize = 0;
pub const TP_PARAMETERS: usize = 1;
pub const TP_MARKERS: usize = 2;
pub const TP_ORDER: usize = 3;
pub const TP_CALL: usize = 4;
pub const TP_CONSTRUCT: usize = 5;

/// Pool handle of what the member run leaves out: a word that is `1`
/// where the list is all of it, then groups laid out as members are.
pub const TP_EXTRA: usize = 6;

/// How a function takes one argument: a marker for each parameter.
pub const PARAMETER_REQUIRED: u32 = 0;
pub const PARAMETER_OPTIONAL: u32 = 1;
pub const PARAMETER_REST: u32 = 2;
pub const PARAMETER_THIS: u32 = 3;

/// Words per export record. Exports are in source order.
pub const EXPORT_WORDS: usize = 7;
pub const EX_NAME: usize = 0;
pub const EX_VALUE: usize = 1;
pub const EX_TYPE: usize = 2;
pub const EX_PARAMETERS: usize = 3;
pub const EX_FLAGS: usize = 4;

/// String ID, plus one, of the module specifier an exported name comes
/// from, as the program writes it; `0` for a name the file declares.
pub const EX_SOURCE: usize = 5;

/// String ID, plus one, of the name that module exports it under:
/// `default` for a default import, `*` for the module as a whole.
/// With no `EX_SOURCE`, the constant of a symbol the file made and
/// exports under another name.
pub const EX_SOURCE_NAME: usize = 6;

/// The name of the record that stands for an `export * from` whose names
/// the buffer does not list.
pub const EXPORT_STAR: &str = "*";

/// The name of the record that says what `export = name` exports: the
/// module as `import x = require()` binds it.
pub const EXPORT_ASSIGN: &str = "export=";

/// Every declaration of the exported name is marked `@deprecated`.
pub const EXF_DEPRECATED: u32 = 1;

/// The exported name can stand where a value is expected. A name with
/// neither this nor `EXF_TYPE` is one whose meaning is not known.
pub const EXF_VALUE: u32 = 2;

/// The exported name can stand where a type is expected.
pub const EXF_TYPE: u32 = 4;

/// The exported name is a namespace, and the two bits beside this one are
/// both settled: one that holds only types carries this bit and neither
/// of those, which says "neither" where no bit at all says "not known".
pub const EXF_NAMESPACE: u32 = 8;

/// The record exports nothing itself. It names an ambient module a script
/// declares, `declare module "name"`, by the module's name, and the
/// records after it are what that module exports.
pub const EXF_MODULE: u32 = 16;

/// The record exports nothing itself. The records after it are the
/// globals a module declares, `declare global { }`, listed as a script's
/// exports list its globals.
pub const EXF_GLOBAL: u32 = 32;

/// The exported name is a symbol the file made, a `const` that is a
/// `unique symbol`, and the one the file's types list a member under as
/// `[name]`. A file that imports the name from this one, under the name,
/// names the same symbol by it. Only the file that makes the symbol says
/// so: a record that exports it again, or under another name, does not.
pub const EXF_SYMBOL: u32 = 64;

/// The name is exported as a type alone, `export type { C }` or
/// `export { type C }`, whatever the bits beside this one say the name
/// is: a class exported so is still a value and a type, and can be
/// named in a type query, but is no value an importing file can use and
/// no member of the module as an object.
pub const EXF_TYPE_ONLY: u32 = 128;

/// Words per type record.
pub const TYPE_WORDS: usize = 8;
pub const TY_FLAGS: usize = 0;
pub const TY_SHAPE: usize = 1;
pub const TY_SYMBOL: usize = 2;
pub const TY_DATA0: usize = 3;
pub const TY_DATA1: usize = 4;
pub const TY_MEMBER_FIRST: usize = 5;
pub const TY_MEMBER_COUNT: usize = 6;
pub const TY_NODE: usize = 7;

/// Words per member record.
pub const MEMBER_WORDS: usize = 4;
pub const TM_NAME: usize = 0;
pub const TM_TYPE: usize = 1;
pub const TM_FLAGS: usize = 2;
pub const TM_NODE: usize = 3;

pub const TMF_OPTIONAL: u32 = 1;
pub const TMF_READONLY: u32 = 2;
pub const TMF_METHOD: u32 = 4;
pub const TMF_GETTER: u32 = 8;
pub const TMF_SETTER: u32 = 16;
pub const TMF_INDEX_STRING: u32 = 32;
pub const TMF_INDEX_NUMBER: u32 = 64;
pub const TMF_ENUM_COMPUTED: u32 = 128;
pub const TMF_ENUM_UNSETTLED: u32 = 256;
pub const TMF_PRIVATE: u32 = 512;
pub const TMF_PROTECTED: u32 = 1024;
pub const TMF_STATIC: u32 = 2048;

/// A member every declaration of which is marked `@deprecated`: the one
/// that writes it, or each signature of an overloaded method.
pub const TMF_DEPRECATED: u32 = 4096;

/// A member named by a well-known symbol: a group of a `TP_EXTRA` list
/// whose `TM_NAME` is the string ID of the name as written.
pub const TMF_SYMBOL: u32 = 8192;

/// An index signature keyed by anything but a lone `string` or
/// `number`: a group of a `TP_EXTRA` list whose `TM_NAME` is the type
/// ID of the key.
pub const TMF_INDEX_KEYED: u32 = 16384;

/// A class field written `accessor`, which is a getter and a setter over
/// a private field: a property as any other to read and to write, and
/// one a spread leaves behind, as it does every accessor of a class.
pub const TMF_ACCESSOR: u32 = 32768;

/// Words per symbol record.
pub const TYPE_SYMBOL_WORDS: usize = 5;
pub const SY_NAME: usize = 0;
pub const SY_ORIGIN: usize = 1;
pub const SY_SPECIFIER: usize = 2;
pub const SY_DECL: usize = 3;
pub const SY_TARGET: usize = 4;

// Type flags, `ts.TypeFlags`-aligned where both define a bit.
pub const TYF_ANY: u32 = 1 << 0;
pub const TYF_UNKNOWN: u32 = 1 << 1;
pub const TYF_STRING: u32 = 1 << 2;
pub const TYF_NUMBER: u32 = 1 << 3;
pub const TYF_BOOLEAN: u32 = 1 << 4;
pub const TYF_ENUM: u32 = 1 << 5;
pub const TYF_BIGINT: u32 = 1 << 6;
pub const TYF_STRING_LITERAL: u32 = 1 << 7;
pub const TYF_NUMBER_LITERAL: u32 = 1 << 8;
pub const TYF_BOOLEAN_LITERAL: u32 = 1 << 9;
pub const TYF_ENUM_LITERAL: u32 = 1 << 10;
pub const TYF_BIGINT_LITERAL: u32 = 1 << 11;
pub const TYF_SYMBOL: u32 = 1 << 12;
pub const TYF_UNIQUE_SYMBOL: u32 = 1 << 13;
pub const TYF_VOID: u32 = 1 << 14;
pub const TYF_UNDEFINED: u32 = 1 << 15;
pub const TYF_NULL: u32 = 1 << 16;
pub const TYF_NEVER: u32 = 1 << 17;
pub const TYF_TYPE_PARAMETER: u32 = 1 << 18;
pub const TYF_OBJECT: u32 = 1 << 19;
pub const TYF_UNION: u32 = 1 << 20;
pub const TYF_INTERSECTION: u32 = 1 << 21;
pub const TYF_NON_PRIMITIVE: u32 = 1 << 26;
pub const TYF_TEMPLATE_LITERAL: u32 = 1 << 27;

pub const TYF_STRING_LIKE: u32 = TYF_STRING | TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL;
pub const TYF_NUMBER_LIKE: u32 = TYF_NUMBER | TYF_NUMBER_LITERAL | TYF_ENUM;
pub const TYF_BIGINT_LIKE: u32 = TYF_BIGINT | TYF_BIGINT_LITERAL;
pub const TYF_BOOLEAN_LIKE: u32 = TYF_BOOLEAN | TYF_BOOLEAN_LITERAL;
pub const TYF_ENUM_LIKE: u32 = TYF_ENUM | TYF_ENUM_LITERAL;
pub const TYF_LITERAL: u32 =
    TYF_STRING_LITERAL | TYF_NUMBER_LITERAL | TYF_BOOLEAN_LITERAL | TYF_BIGINT_LITERAL;
pub const TYF_NULLISH: u32 = TYF_NULL | TYF_UNDEFINED | TYF_VOID;

// Shapes.
pub const TYS_REFERENCE: u32 = 1 << 0;
pub const TYS_ANONYMOUS: u32 = 1 << 1;
pub const TYS_CLASS: u32 = 1 << 2;
pub const TYS_INTERFACE: u32 = 1 << 3;
pub const TYS_ARRAY: u32 = 1 << 4;
pub const TYS_TUPLE: u32 = 1 << 5;
pub const TYS_FUNCTION: u32 = 1 << 6;
pub const TYS_CONSTRUCTOR: u32 = 1 << 7;
pub const TYS_NAMESPACE: u32 = 1 << 8;
pub const TYS_DEFERRED: u32 = 1 << 9;
pub const TYS_UNRESOLVED: u32 = 1 << 10;
pub const TYS_FOREIGN: u32 = 1 << 11;
pub const TYS_INEXACT: u32 = 1 << 12;
pub const TYS_CALLABLE: u32 = 1 << 13;
pub const TYS_OVERLOADED: u32 = 1 << 14;
pub const TYS_READONLY: u32 = 1 << 15;
pub const TYS_PREDICATE: u32 = 1 << 16;

/// A deferred record that stands for a mapped type, `{ [K in T]: V }`. It
/// still claims nothing about what the type is, but one thing about what
/// it is not: a mapped type has no call and no construct signature,
/// whatever it maps over.
pub const TYS_MAPPED: u32 = 1 << 17;

/// A deferred record that stands for an indexed access type the walk
/// could not read, `T[K]`: `TY_DATA0` is the object type's ID and
/// `TY_DATA1` the key type's. It claims nothing about what the type is;
/// it is what lets the read be made once a type parameter in either is
/// replaced.
pub const TYS_INDEXED: u32 = 1 << 18;

// Origins.
pub const TYO_LOCAL: u32 = 0;
pub const TYO_LIB: u32 = 1;
pub const TYO_PACKAGE: u32 = 2;
pub const TYO_FILE: u32 = 3;
pub const TYO_GLOBAL: u32 = 4;

// Intrinsic type IDs, pinned by internment order.
pub const TYPE_NONE: u32 = 0;
pub const TYPE_ANY: u32 = 1;
pub const TYPE_UNKNOWN: u32 = 2;
pub const TYPE_NEVER: u32 = 3;
pub const TYPE_VOID: u32 = 4;
pub const TYPE_UNDEFINED: u32 = 5;
pub const TYPE_NULL: u32 = 6;
pub const TYPE_STRING: u32 = 7;
pub const TYPE_NUMBER: u32 = 8;
pub const TYPE_BIGINT: u32 = 9;
pub const TYPE_BOOLEAN: u32 = 10;
pub const TYPE_SYMBOL: u32 = 11;
pub const TYPE_OBJECT: u32 = 12;
pub const TYPE_TRUE: u32 = 13;
pub const TYPE_FALSE: u32 = 14;

/// A tuple element at a fixed position, in a tuple record's own markers.
pub const TUPLE_ELEMENT_FIXED: u32 = 0;

/// A tuple's rest element; its entry is the array it spreads.
pub const TUPLE_ELEMENT_REST: u32 = 1;

/// A tuple element that may be absent; its entry is its type when present.
pub const TUPLE_ELEMENT_OPTIONAL: u32 = 2;

/// How many intrinsic types there are: every ID below it is one.
pub const TYPE_INTRINSIC_COUNT: u32 = 15;

/// Words per node-type index entry. Entries are sorted by node handle.
pub const NODE_TYPE_WORDS: usize = 2;
