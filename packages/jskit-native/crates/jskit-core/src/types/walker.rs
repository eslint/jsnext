//! The walk that reads types out of a parsed program.
//!
//! Port of `packages/jskit/src/types/types-walker.ts`, method for method.
//! Creation order is source order and internments are by exact key, so the
//! buffer this produces is byte-identical to the TypeScript walk's.

use std::collections::{HashMap, HashSet};

use crate::parse::node_kinds::*;
use crate::parse::slots::{SLOT_COUNT, SLOT_LIST, SLOT_NODE, SLOT_TABLE};
use crate::parse::token_kinds::{
    T_AMP, T_AMPAMP, T_ASSIGN, T_ASSIGN_AMPAMP, T_ASSIGN_PLUS, T_ASSIGN_QQ, T_CARET, T_DELETE,
    T_EQ_EQ, T_EQ_EQ_EQ, T_GT_EQ, T_IN, T_INSTANCEOF, T_MINUS, T_NOT, T_NOT_EQ, T_NOT_EQ_EQ,
    T_PERCENT, T_PIPE, T_PIPEPIPE, T_PLUS, T_READONLY, T_SAR, T_KEYOF, T_SHL, T_SHR, T_SLASH,
    T_STAR, T_STARSTAR, T_TILDE, T_TYPEOF, T_UNIQUE, T_VOID,
};
use crate::parse::values::decode_escapes;
use crate::scope::binary_ast::BinaryAst;
use crate::scope::buffer::{
    DEF_CODE_CLASS, DEF_CODE_ENUM, DEF_CODE_ENUM_MEMBER, DEF_CODE_FUNCTION, DEF_CODE_IMPORT,
    DEF_CODE_MODULE, DEF_CODE_PARAMETER, DEF_CODE_TYPE, DEF_CODE_VARIABLE,
    DEFINITION_WORDS, D_NAME, D_NODE, D_PARENT, D_TYPE, REFERENCE_WORDS, RF_CAPTURED, RF_INIT,
    RF_TYPE, RF_VALUE, RF_WRITE, R_FLAGS, R_IDENTIFIER, R_NAME, R_RESOLVED, SCOPE_H_DEFINITIONS_BASE, SCOPE_H_IDENT_REF_BASE, SCOPE_H_REFERENCE_COUNT,
    SCOPE_H_IDENT_REF_COUNT, SCOPE_H_POOL_BASE, SCOPE_H_REFERENCES_BASE, SCOPE_H_STRINGS_BASE,
    SCOPE_H_STRING_COUNT, SCOPE_H_SYMBOLS_BASE, SCOPE_H_SYMBOL_COUNT, SYMBOL_WORDS,
    V_DEFINITIONS, V_FLAGS, V_IDENTIFIERS, V_NAME, V_REFERENCES, V_WRITE_COUNT, VF_LIB_GLOBAL,
    VF_DEFINITION_SHIFT,
};

use super::buffer::*;
use super::builder::TypesBuilder;
use super::foreign::ForeignTypes;
use super::well_known::is_well_known_lib_type;

/// What the arguments of one call say about the signature's own type
/// parameters, each list indexed as the parameters are.
struct Inference {
    /// The type parameters' type IDs.
    from: Vec<u32>,

    /// One `TYPE_NONE` for each, to ask whether a type mentions any.
    none: Vec<u32>,

    /// What each was inferred to be, `TYPE_NONE` when no argument says.
    found: Vec<u32>,

    /// Whether any argument settled it from inside a type.
    nested: Vec<bool>,

    /// Whether two different literals settled it as their primitive.
    mixed: Vec<bool>,

    /// Whether every argument that settled it was a literal expression.
    fresh: Vec<bool>,
}

/// How many generic aliases are applied one inside another. An alias that
/// names itself with arguments of its own making never stops otherwise.
const APPLIED_ALIAS_DEPTH: u32 = 4;

/// How deep a member lookup follows references and heritage before giving up.
const MEMBER_LOOKUP_DEPTH: u32 = 8;

/// What `symbol_index()` answers for a type that surely has no member
/// under a symbol and no index signature to read one by: no type ID.
const SYMBOL_INDEX_ABSENT: u32 = 0xffff_ffff;

/// How many namespaces inside one another are read to say whether one holds
/// a value.
const MODULE_STATE_DEPTH: u32 = 16;

/// A read found a member marked `@deprecated`.
const MARK_DEPRECATED: u32 = 1;

/// A read found a member that is not marked.
const MARK_PLAIN: u32 = 2;

// The kinds of declaration a scope symbol has, as its flags hold them once
// shifted down by `VF_DEFINITION_SHIFT`: bit `code` for the definition
// type with that code.

/// The declarations that make a name a value: a catch clause's binding, a
/// parameter, a function, a class, a variable, an implicit global, an
/// enum, and an enum member.
const DEFINES_VALUE: u32 =
    (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 6) | (1 << 8) | (1 << 10);

/// The declarations that make a name a type: a class, a type, an enum.
const DEFINES_TYPE: u32 = (1 << 3) | (1 << 7) | (1 << 8);

/// The declarations that make a name both at once: a class, an enum.
const DEFINES_BOTH: u32 = (1 << 3) | (1 << 8);

/// The declaration of a namespace.
const DEFINES_NAMESPACE: u32 = 1 << 9;

/// What an export exports of its name, where it is not one declaration:
/// everything the name means, as `export { name }` does.
const PART_WHOLE: u32 = u32::MAX;

/// The tag that marks a declaration deprecated, as UTF-16 code units.
const DEPRECATED_TAG: [u16; 11] = [
    0x40, 0x64, 0x65, 0x70, 0x72, 0x65, 0x63, 0x61, 0x74, 0x65, 0x64,
];

/// Whether a character ends a line.
fn is_line_break(code: u16) -> bool {
    code == 0x0a || code == 0x0d || code == 0x2028 || code == 0x2029
}

/// The members every object has from `Object.prototype`. A read of one is
/// that member, never what an index signature says of the name.
const OBJECT_MEMBER_NAMES: [&str; 7] = [
    "constructor",
    "toString",
    "toLocaleString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
];

/// The members every function has from `Function.prototype`, and the ones a
/// class's constructor has of its own. A read of one off a class is that
/// member, never what a static index signature says of the name.
const FUNCTION_MEMBER_NAMES: [&str; 8] = [
    "name",
    "length",
    "prototype",
    "apply",
    "call",
    "bind",
    "arguments",
    "caller",
];

/// The array index a member name spells: decimal digits with no leading
/// zero, which is how an index is written as a property name. `-1` when the
/// name is not a small one.
fn index_of_name(name: &[u16]) -> i64 {
    let mut value: i64 = 0;

    if name.is_empty() || (name.len() > 1 && name[0] == 48) {
        return -1;
    }

    for &unit in name {
        if !(48..=57).contains(&unit) {
            return -1;
        }

        value = value * 10 + i64::from(unit - 48);

        if value > 0xffff {
            return -1;
        }
    }

    value
}

const MKIND_MASK: u32 = 7 << MKIND_SHIFT;
const IMPORT_PHASE_MASK: u32 = 7 << IMPORT_PHASE_SHIFT;

/// How many words `late_calls` holds for each call.
const LATE_CALL_WORDS: usize = 4;

/// The member flags for the access a class member is written with:
/// `TMF_PRIVATE`, `TMF_PROTECTED`, or `0` for a member that is public,
/// written so or not.
fn access_flags(flags: u32) -> u32 {
    match (flags & ACCESS_MASK) >> ACCESS_SHIFT {
        ACCESS_PRIVATE => TMF_PRIVATE,
        ACCESS_PROTECTED => TMF_PROTECTED,
        _ => 0,
    }
}
const DECL_MASK: u32 = 7 << DECL_SHIFT;

/// A signature cannot take the call.
const FIT_NO: u32 = 0;

/// Nothing here rules the signature out, and nothing settles it.
const FIT_MAYBE: u32 = 1;

/// The signature takes the call, whatever follows it.
const FIT_YES: u32 = 2;

/// The flags of a parameter type that can never be `void`, which is what
/// lets a call leave an argument out.
const TYF_NEVER_VOID: u32 = TYF_ANY
    | TYF_UNKNOWN
    | TYF_STRING_LIKE
    | TYF_NUMBER
    | TYF_NUMBER_LITERAL
    | TYF_BIGINT_LIKE
    | TYF_BOOLEAN_LIKE
    | TYF_SYMBOL
    | TYF_UNIQUE_SYMBOL
    | TYF_UNDEFINED
    | TYF_NULL;

/// The flags of the types whose values are primitives and nothing else. A
/// type made only of these never takes a primitive of another kind.
const TYF_PRIMITIVE: u32 = TYF_STRING_LIKE
    | TYF_NUMBER
    | TYF_NUMBER_LITERAL
    | TYF_BIGINT_LIKE
    | TYF_BOOLEAN_LIKE
    | TYF_SYMBOL
    | TYF_UNIQUE_SYMBOL
    | TYF_VOID
    | TYF_UNDEFINED
    | TYF_NULL
    | TYF_NEVER;

/// The four kinds of primitive an argument is compared by, as pairs: the
/// flags a type of the kind may carry, then the flags of the kind's own
/// keyword.
const PRIMITIVE_KINDS: [(u32, u32); 4] = [
    (TYF_STRING_LIKE, TYF_STRING),
    (TYF_NUMBER | TYF_NUMBER_LITERAL, TYF_NUMBER),
    (TYF_BIGINT_LIKE, TYF_BIGINT),
    (TYF_BOOLEAN_LIKE, TYF_BOOLEAN),
];

/// An enum whose values, some or all, are numbers: see `enum_boxes()`.
const ENUM_BOX_NUMBER: u32 = 1;

/// An enum whose values, some or all, are strings.
const ENUM_BOX_STRING: u32 = 2;

/// A member entry collected before its run is written contiguously.
#[derive(Clone, Copy)]
struct MemberEntry {
    name: u32,
    type_id: u32,

    /// The `TMF_*` flags, and for an entry that is no member but a call
    /// or construct signature, `ENTRY_CALL` or `ENTRY_CONSTRUCT`.
    flags: u32,

    /// The handle of the node that declares the member, `0` for none.
    node: u32,
}

/// The name a call signature is collected under, and a construct
/// signature: neither is any string's ID, so that signatures of one kind
/// are folded into overloads as the methods of one name are, and no member
/// is.
const ENTRY_NAME_CALL: u32 = 0xffff_fff0;
const ENTRY_NAME_CONSTRUCT: u32 = 0xffff_fff1;

/// An entry that is a call signature, not a member.
const ENTRY_CALL: u32 = 1 << 16;

/// An entry that is a construct signature, not a member.
const ENTRY_CONSTRUCT: u32 = 1 << 17;

/// An entry whose `TMF_DEPRECATED` is settled: several signatures folded
/// into one member are deprecated only when each is, whatever the first
/// one's declaration says.
const ENTRY_SETTLED: u32 = 1 << 18;

/// An entry for the list of what a member run leaves out: a member under
/// a well-known symbol, or an index signature keyed by anything but
/// `string` or `number`, whose `name` is its key's type ID.
const ENTRY_EXTRA: u32 = 1 << 19;

/// An entry that is nothing but word that the declaration writes more
/// than its entries hold: a member under a key nothing here names.
const ENTRY_OPEN: u32 = 1 << 20;

/// The name an `ENTRY_OPEN` entry is collected under.
const ENTRY_NAME_OPEN: u32 = 0xffff_fff2;

/// An entry that says a declaration writes more than its entries hold.
const OPEN_ENTRY: MemberEntry = MemberEntry {
    name: ENTRY_NAME_OPEN,
    type_id: TYPE_NONE,
    flags: ENTRY_EXTRA | ENTRY_OPEN,
    node: 0,
};

/// What the blocks of one namespace that several blocks declare export
/// between them: a name read inside any one of them may be what another
/// exports.
struct SharedExports {
    /// Scope symbol ID of what the namespace exports as a type, by name.
    types: HashMap<Vec<u16>, u32>,

    /// The same, of what it exports as a value.
    values: HashMap<Vec<u16>, u32>,

    /// The same, of the namespaces it exports.
    spaces: HashMap<Vec<u16>, u32>,
}

/// An interface's declarations so far, for merging the ones that follow.
struct InterfaceMerge {
    /// The interface's type ID.
    type_id: u32,

    /// Every declaration's members, in source order, overloads unfolded.
    entries: Vec<MemberEntry>,

    /// Where each later declaration's members start in `entries`.
    bounds: Vec<usize>,

    /// Every declaration's `extends` bases, in source order.
    bases: Vec<u32>,

    /// The `TYS_*` shape bits the later declarations earned.
    shape: u32,

    /// Whether there is a later declaration at all.
    merged: bool,

    /// Whether a later declaration has added to `bases`.
    extended: bool,
}

/// The standard-library types whose first type argument is what iterating
/// them yields.
const LIB_ITERABLES: [&str; 13] = [
    "Array",
    "ReadonlyArray",
    "Set",
    "ReadonlySet",
    "Iterable",
    "IterableIterator",
    "Generator",
    "IteratorObject",
    "ArrayIterator",
    "MapIterator",
    "SetIterator",
    "StringIterator",
    "RegExpStringIterator",
];

/// No iterator method.
const ITERATOR_NONE: usize = 0;

/// A `[Symbol.iterator]()` method.
const ITERATOR_SYNC: usize = 1;

/// A `[Symbol.asyncIterator]()` method.
const ITERATOR_ASYNC: usize = 2;

/// The standard-library types that yield a pair of their two type arguments.
const LIB_PAIR_ITERABLES: [&str; 2] = ["Map", "ReadonlyMap"];

/// The typed arrays whose elements are numbers.
const LIB_NUMBER_ARRAYS: [&str; 10] = [
    "Int8Array",
    "Uint8Array",
    "Uint8ClampedArray",
    "Int16Array",
    "Uint16Array",
    "Int32Array",
    "Uint32Array",
    "Float16Array",
    "Float32Array",
    "Float64Array",
];

/// The typed arrays whose elements are bigints.
const LIB_BIGINT_ARRAYS: [&str; 2] = ["BigInt64Array", "BigUint64Array"];

/// The standard-library types only `for await` iterates, whose first type
/// argument is what they yield.
const LIB_ASYNC_ITERABLES: [&str; 3] = ["AsyncIterable", "AsyncIterableIterator", "AsyncGenerator"];

/// The most alternatives an intersection is distributed into. Past it the
/// intersection is recorded as written.
const INTERSECTION_ALTERNATIVES: usize = 16;

/// How many names an intersection's constituent is followed through.
const INTERSECTION_NAME_DEPTH: u32 = 8;

/// An intersection constituent nothing is reduced against.
const IK_OPAQUE: u32 = 0;

/// A primitive's keyword: `string`.
const IK_KEYWORD: u32 = 1;

/// One value of a primitive: `"a"`, `1`, `true`, `null`.
const IK_UNIT: u32 = 2;

/// A type narrower than its primitive, of values not known here.
const IK_NARROW: u32 = 3;

/// The empty object type, `{}`.
const IK_EMPTY: u32 = 4;

/// The `object` keyword.
const IK_NON_PRIMITIVE: u32 = 5;

/// A type whose values are objects: a literal, array, tuple, or function.
const IK_OBJECT: u32 = 6;

/// An enum member whose value is stated: a unit type of its own.
const IK_MEMBER: u32 = 7;

/// An enum whose members are all stated and share a base.
const IK_ENUM: u32 = 8;

/// A constituent another one made redundant after it was kept.
const IK_DROPPED: u32 = 9;

/// The bits of an intersection kind that hold the `IK_*` value.
const IK_MASK: u32 = 15;

/// How far above the kind its `IB_*` base sits.
const IK_BASE_SHIFT: u32 = 4;

const IB_STRING: u32 = 1;
const IB_NUMBER: u32 = 2;
const IB_BIGINT: u32 = 3;
const IB_BOOLEAN: u32 = 4;
const IB_SYMBOL: u32 = 5;
const IB_NULL: u32 = 6;
const IB_UNDEFINED: u32 = 7;

/// A type one value of which is the type it is weighed against.
const FIT_NARROWER: u32 = 3;

/// A way out of a test that never reaches the code after it.
const END_NEVER: u32 = u32::MAX;

/// A way out of a test that leaves a name as nothing in particular.
const END_OPEN: u32 = u32::MAX - 1;

/// A way out of a test that leaves a name as it was before the test.
const END_SAME: u32 = u32::MAX - 2;

/// Where the keys of narrowed property reads start: a guard's key is a
/// scope symbol below this, and a path's index above it.
const PATH_BASE: u32 = 0x4000_0000;

/// How many property reads back a test can find the type of one.
const RECENT_MEMBERS: usize = 16;

/// How many statements may be typed ahead of their place, one from inside
/// another: a call to a function declared further down, which calls one
/// declared further down still. Deeper than this the calls are typed late.
const EARLY_DEPTH: u32 = 8;

/// A test of a value's truth.
const TEST_TRUTH: u32 = 0;

/// A test of what kind of value it is: `null`, `undefined`, `typeof`.
const TEST_KINDS: u32 = 1;

/// A comparison with one value.
const TEST_UNIT: u32 = 2;

/// A type not known to have a member of a name, or to lack it.
const MEMBER_UNKNOWN: u32 = 0;

/// A type that certainly has no member of a name.
const MEMBER_ABSENT: u32 = 1;

/// A type that has the member, and always.
const MEMBER_REQUIRED: u32 = 2;

/// A type that may have the member.
const MEMBER_OPTIONAL: u32 = 3;

/// Two literal types that are one value.
const UNIT_SAME: u32 = 0;

/// Two literal types that are different values.
const UNIT_DIFFERENT: u32 = 1;

/// Two literal types whose values could not both be read.
const UNIT_UNKNOWN: u32 = 2;

/// An enum member whose value only running the program produces.
const ENUM_VALUE_COMPUTED: u8 = 0;

/// An enum member whose initializer states a number.
const ENUM_VALUE_NUMBER: u8 = 1;

/// An enum member whose initializer states a string.
const ENUM_VALUE_STRING: u8 = 2;

/// An enum member whose initializer names something this file does not
/// settle — an import, a global, a namespace's member — so it may be any of
/// the other three.
const ENUM_VALUE_UNKNOWN: u8 = 3;

/// How many constants and enums an enum member's initializer is read through.
const ENUM_VALUE_DEPTH: u32 = 8;

/// How many types inside one another are brought in from another buffer.
/// A name is not followed until a member of it is read, so only a type
/// written out in full — a function returning a function, an object in an
/// object — goes this deep.
const FOREIGN_DEPTH: u32 = 12;

/// A type buffer the walk reads types out of, and what it has read so far.
struct ForeignSource<'s> {
    /// The buffer, indexed by export and by member name.
    types: &'s ForeignTypes,

    /// The origin a name the buffer declares has in this file.
    origin: u32,

    /// The specifier that goes with the origin, as a string ID plus one.
    specifier: u32,

    /// Type ID in the buffer to the type it was brought in as.
    known: HashMap<u32, u32>,

    /// Type ID of a class, an interface, or an enum the buffer declares and
    /// does not export under its name, to the symbol it is named by here.
    hidden: HashMap<u32, u32>,

    /// Symbol ID of a name the buffer itself read from somewhere else, to
    /// the symbol it is named by here.
    others: HashMap<u32, u32>,

    /// Type ID of a class or an interface the buffer declares, to the copy
    /// of it this file re-exports.
    copied: HashMap<u32, u32>,

    /// What `known` is while a re-export is being written: there a class
    /// or an interface is its copy, not its name, so nothing brought in for
    /// the file's own use can be reused.
    rewritten: HashMap<u32, u32>,

    /// Whether the buffer is one of several that say what a module
    /// exports, read for the names it alone declares.
    part: bool,

    /// Whether `known` and `rewritten` are changed over, as they are while
    /// a copy is made from the buffer.
    copying: bool,
}

/// What a module specifier means.
#[derive(Clone)]
struct ModuleParts<'b> {
    /// The one buffer that says what the module exports, `None` when
    /// none does or more than one does.
    whole: Option<&'b ForeignTypes>,

    /// Every buffer that says something of it: that one, or the several,
    /// and then each that adds to the module.
    parts: Vec<&'b ForeignTypes>,
}

/// A default import binds what the module's `export =` assigns.
const ASSIGNED_DEFAULT: u32 = 1;

/// An `import *` binds it too.
const ASSIGNED_WHOLE: u32 = 2;

/// What the scripts given make of one global name.
struct GlobalName {
    /// The one buffer that declares the name, `None` when several do.
    only: Option<usize>,

    /// The buffer whose declaration makes the name a value, `None` when
    /// none does or more than one does.
    value: Option<usize>,

    /// The buffers whose declarations make the name a type: one, or
    /// several that each declare a class or an interface without type
    /// parameters, which merge — the class's first. Empty when none does,
    /// or when those that do make no one type this reads.
    types: Vec<usize>,

    /// The buffers that each declare the name a function and nothing
    /// else, when more than one does: its signatures are theirs, in the
    /// buffers' order. Empty otherwise.
    functions: Vec<usize>,
}

/// Where a narrowing that nothing writes to ends: never.
const NO_LIMIT: u32 = 0x7fff_ffff;

/// A test that is not written as `true` or `false`.
const TEST_OPEN: u32 = 0;

/// A test written as `true`.
const TEST_TRUE: u32 = 1;

/// A test written as `false`.
const TEST_FALSE: u32 = 2;

// What `typeof` answers for every value of a type, one bit each so that a
// guard is a mask. `null` has a bit of its own — `typeof` calls it an
// object, and a test for truth does not — and so do the two boolean
// literals. Zero is a type whose values are not all of one kind, or not
// known to be.
const TK_STRING: u32 = 1;
const TK_NUMBER: u32 = 2;
const TK_BIGINT: u32 = 4;
const TK_BOOLEAN: u32 = 8;
const TK_SYMBOL: u32 = 16;
const TK_UNDEFINED: u32 = 32;
const TK_OBJECT: u32 = 64;
const TK_FUNCTION: u32 = 128;
const TK_NULL: u32 = 256;
const TK_TRUE: u32 = 512;
const TK_FALSE: u32 = 1024;

/// The kinds a value that passes for false cannot be.
const TK_TRUTHY: u32 = TK_OBJECT | TK_FUNCTION | TK_SYMBOL | TK_TRUE;

/// The kinds a value that passes for true cannot be.
const TK_FALSY: u32 = TK_NULL | TK_UNDEFINED | TK_FALSE;

/// Set in a mask that a `typeof` comparison made. It is no kind: it says
/// the test names its kinds outright, which is what narrows an `any`.
const TK_TYPEOF: u32 = 2048;

/// The kinds a `typeof` result names, `0` for a string `typeof` never
/// answers.
fn typeof_mask(tag: &[u16]) -> u32 {
    const TAGS: [(&str, u32); 8] = [
        ("string", TK_STRING),
        ("number", TK_NUMBER),
        ("bigint", TK_BIGINT),
        ("boolean", TK_BOOLEAN | TK_TRUE | TK_FALSE),
        ("symbol", TK_SYMBOL),
        ("undefined", TK_UNDEFINED),
        ("object", TK_OBJECT | TK_NULL),
        ("function", TK_FUNCTION),
    ];

    for (name, mask) in TAGS {
        if is_ascii_name(tag, name) {
            return TK_TYPEOF | mask;
        }
    }

    0
}

/// The primitive a `typeof` comparison names, which is what an `any`
/// becomes where the comparison held: `TYPE_NONE` for `"object"` and
/// `"function"`, which name no one type.
fn typeof_primitive(mask: u32) -> u32 {
    const BOOLEAN: u32 = TK_BOOLEAN | TK_TRUE | TK_FALSE;

    match mask & !TK_TYPEOF {
        TK_STRING => TYPE_STRING,
        TK_NUMBER => TYPE_NUMBER,
        TK_BIGINT => TYPE_BIGINT,
        BOOLEAN => TYPE_BOOLEAN,
        TK_SYMBOL => TYPE_SYMBOL,
        TK_UNDEFINED => TYPE_UNDEFINED,
        _ => TYPE_NONE,
    }
}

/// Whether `undefined` goes a given way through a test: what an optional
/// chain that stopped short would do, so a chain that went the other way
/// ran to its end.
fn undefined_goes(test: u32, operand: u32, holds: bool) -> bool {
    if test == TEST_TRUTH {
        return !holds;
    }

    if test == TEST_KINDS {
        ((operand & TK_UNDEFINED) != 0) == holds
    } else {
        (operand == TYPE_UNDEFINED) == holds
    }
}

/// One guard as a list, or none when the test took nothing away.
fn guard(symbol: u32, type_id: u32, narrowed: u32) -> Vec<u32> {
    if narrowed == type_id {
        Vec::new()
    } else {
        vec![symbol, narrowed]
    }
}

/// The value an enum member's initializer folds to, when it is stated and
/// folding it takes only arithmetic.
#[derive(Clone, PartialEq)]
enum FoldValue {
    /// Not folded.
    None,
    Number(f64),
    Text(Vec<u16>),
}

/// What an enum member's initializer folds to.
#[derive(Clone)]
struct EnumFold {
    /// One of the `ENUM_VALUE_*` kinds.
    kind: u8,
    value: FoldValue,
}

impl EnumFold {
    /// A fold known for its kind and no further.
    fn of(kind: u8) -> Self {
        EnumFold {
            kind,
            value: FoldValue::None,
        }
    }
}

/// A folded number. `NaN` is known for a number and not by value: it is
/// what an unreadable literal reads as, too.
fn number_fold(value: f64) -> EnumFold {
    if value.is_nan() {
        EnumFold::of(ENUM_VALUE_NUMBER)
    } else {
        EnumFold {
            kind: ENUM_VALUE_NUMBER,
            value: FoldValue::Number(value),
        }
    }
}

/// The engine's `ToInt32`: the low thirty-two bits of a number's integer
/// part, read as signed.
fn to_int32(value: f64) -> i32 {
    if !value.is_finite() {
        return 0;
    }

    (value.trunc().rem_euclid(4_294_967_296.0) as u32) as i32
}

/// The largest whole number below which every whole number is exact.
const MAX_EXACT_INTEGER: f64 = 9_007_199_254_740_992.0;

/// The largest exponent `**` is folded for.
const MAX_FOLDED_EXPONENT: f64 = 1023.0;

/// Whether a number is a whole number.
fn is_integer(value: f64) -> bool {
    value.is_finite() && value.fract() == 0.0
}

/// The text a folded value adds to a string it is joined into: a number is
/// spelled the way the language spells one. `None` when the value is not
/// known.
fn fold_text(value: FoldValue) -> Option<Vec<u16>> {
    match value {
        FoldValue::None => None,
        FoldValue::Text(text) => Some(text),
        FoldValue::Number(number) => Some(number_text(number).encode_utf16().collect()),
    }
}

/// The name a member written with a numeric key goes by: the number's own
/// spelling, so that `0x10` and `16` are one member and `1e3` is `1000`.
fn numeric_key_name(text: &[u16]) -> Vec<u16> {
    let plain = text.len() < 16
        && (text.len() == 1 || text.first() != Some(&48))
        && text.iter().all(|unit| (48..=57).contains(unit));

    // Plain decimal digits, few enough to be exact, spell themselves.
    if plain {
        return text.to_vec();
    }

    let value = numeric_literal_value(text);

    if value.is_nan() {
        text.to_vec()
    } else {
        number_text(value).encode_utf16().collect()
    }
}

/// A number as the language's `Number::toString` spells it: the shortest
/// digits that read back as the same number, laid out plainly between
/// `1e-7` and `1e21` and with an exponent outside them.
fn number_text(value: f64) -> String {
    if value == 0.0 {
        return String::from("0");
    }

    if value.is_infinite() {
        return String::from(if value < 0.0 { "-Infinity" } else { "Infinity" });
    }

    // `{:e}` writes those same shortest digits, as `d.ddde±x`.
    let scientific = format!("{:e}", value.abs());
    let (mantissa, exponent) = scientific.split_once('e').unwrap_or((&scientific, "0"));
    let digits: String = mantissa.chars().filter(|&unit| unit != '.').collect();
    let count = digits.len() as i32;

    // Where the decimal point falls, counted in digits from the left.
    let point = exponent.parse::<i32>().unwrap_or(0) + 1;
    let mut text = String::from(if value < 0.0 { "-" } else { "" });

    if count <= point && point <= 21 {
        text.push_str(&digits);
        text.push_str(&"0".repeat((point - count) as usize));
    } else if 0 < point && point <= 21 {
        text.push_str(&digits[..point as usize]);
        text.push('.');
        text.push_str(&digits[point as usize..]);
    } else if -6 < point && point <= 0 {
        text.push_str("0.");
        text.push_str(&"0".repeat((-point) as usize));
        text.push_str(&digits);
    } else {
        text.push_str(&digits[..1]);

        if count > 1 {
            text.push('.');
            text.push_str(&digits[1..]);
        }

        text.push('e');
        text.push(if point > 0 { '+' } else { '-' });
        text.push_str(&(point - 1).abs().to_string());
    }

    text
}

/// Where a run of units first occurs in a text at or after a position.
fn find_units(text: &[u16], part: &[u16], from: usize) -> Option<usize> {
    if part.is_empty() {
        return if from <= text.len() { Some(from) } else { None };
    }

    if from >= text.len() || part.len() > text.len() - from {
        return None;
    }

    (from..=text.len() - part.len()).find(|&at| &text[at..at + part.len()] == part)
}

/// The value of a template with no substitution: its text with the escapes
/// resolved, and a carriage return read as the line feed it stands for.
fn template_text(raw: &[u16]) -> Vec<u16> {
    if raw.contains(&0x5c) {
        return decode_escapes(raw);
    }

    let mut text: Vec<u16> = Vec::with_capacity(raw.len());
    let mut at = 0;

    while at < raw.len() {
        if raw[at] == 0x0d {
            text.push(0x0a);

            if raw.get(at + 1) == Some(&0x0a) {
                at += 1;
            }
        } else {
            text.push(raw[at]);
        }

        at += 1;
    }

    text
}

/// Folds `**` over two whole numbers by multiplying, which is exact while
/// the product is: any other power's last digit is the engine's own.
fn power_fold(base: f64, exponent: f64) -> EnumFold {
    if !is_integer(base)
        || !is_integer(exponent)
        || exponent < 0.0
        || exponent > MAX_FOLDED_EXPONENT
    {
        return EnumFold::of(ENUM_VALUE_NUMBER);
    }

    let mut result = 1.0;

    for _ in 0..exponent as u32 {
        result *= base;

        if f64::abs(result) > MAX_EXACT_INTEGER {
            return EnumFold::of(ENUM_VALUE_NUMBER);
        }
    }

    number_fold(result)
}

/// Folds a binary operator over two numbers, the way the engine computes
/// it.
fn arithmetic_fold(operator: u32, left: f64, right: f64) -> EnumFold {
    let shift = (to_int32(right) as u32) & 31;

    match operator {
        T_PLUS => number_fold(left + right),
        T_MINUS => number_fold(left - right),
        T_STAR => number_fold(left * right),
        T_SLASH => number_fold(left / right),
        T_PERCENT => number_fold(left % right),
        T_PIPE => number_fold(f64::from(to_int32(left) | to_int32(right))),
        T_AMP => number_fold(f64::from(to_int32(left) & to_int32(right))),
        T_CARET => number_fold(f64::from(to_int32(left) ^ to_int32(right))),
        T_SHL => number_fold(f64::from(to_int32(left).wrapping_shl(shift))),
        T_SAR => number_fold(f64::from(to_int32(left) >> shift)),
        T_SHR => number_fold(f64::from((to_int32(left) as u32) >> shift)),
        T_STARSTAR => power_fold(left, right),
        _ => EnumFold::of(ENUM_VALUE_NUMBER),
    }
}

/// Reads types out of the parse and scope buffers and records them into a
/// `TypesBuilder`.
pub struct TypesWalker<'a, 'b> {
    ast: &'b BinaryAst<'a>,
    scope_words: &'b [u32],
    builder: &'b mut TypesBuilder,

    /// Identifier node handle to the scope symbol it declares.
    symbol_of_ident: HashMap<u32, u32>,

    /// Our symbol ID for a scope symbol, `-1` until created.
    type_symbol_of: Vec<i64>,

    /// Scope symbol ID to the symbol that stands for it. A class declaration
    /// binds its name twice — once where it is declared and once inside its
    /// own body — and the inner binding stands for the outer one, so that a
    /// mention of the class inside the class means the same class.
    canonical: Vec<u32>,

    /// Node index to the type already computed for it.
    node_type_memo: HashMap<u32, u32>,

    /// Each overloaded function's scope symbol with its signatures, in the
    /// order the symbols were first seen. Only a symbol with two or more
    /// signatures has an entry.
    overloads: Vec<(u32, Vec<u32>)>,

    /// Every interface that owns its name, in declaration order. A second
    /// declaration of the name adds to the entry, and the member run is
    /// rewritten once the declaration pass has seen them all.
    interfaces: Vec<InterfaceMerge>,

    /// Scope symbol ID to its index in `interfaces`.
    interface_of: HashMap<u32, usize>,

    /// Type ID of a class's instances, or of an interface, to the records
    /// of the other declarations of its name: a class and an interface of
    /// one name in one scope are one type, and each has a record of its
    /// own.
    companions: HashMap<u32, Vec<u32>>,

    /// The type IDs among `companions` whose name some declaration gives
    /// type parameters. Each declaration's are its own, so a member read
    /// off another's record is rewritten for the first's.
    generic_companions: HashSet<u32>,

    /// Type ID of a record `companions` holds or is keyed by, to the
    /// declaration it was made for: the node whose type parameters its
    /// members mention.
    companion_nodes: HashMap<u32, u32>,

    /// Scope symbol ID to every declaration of an interface that several
    /// blocks of one namespace export: the `TSInterfaceDeclaration` nodes,
    /// in source order. The scope analysis gives each block's a symbol of
    /// its own, and the walk reads them all as the first's.
    shared_interfaces: HashMap<u32, Vec<u32>>,

    /// Scope symbol ID to the scope symbols it stands for: those of the
    /// later blocks' declarations of a name several blocks export.
    shared_symbols: HashMap<u32, Vec<u32>>,

    /// Every block of a namespace that several blocks declare, an outer one
    /// before those inside it: where its `TSModuleDeclaration` starts and
    /// ends, and its index in `shared_exports`. Empty for most files.
    shared_blocks: Vec<(u32, u32, usize)>,

    /// What the blocks of each such namespace export between them.
    shared_exports: Vec<SharedExports>,

    /// Whether the program is a declaration file: its namespaces are ambient.
    declaration_file: bool,

    /// Overloaded type ID to its signatures in the order a call tries them.
    /// Only a record whose order differs from the one it lists has an entry.
    candidates: HashMap<u32, Vec<u32>>,

    /// The `TSEnumDeclaration` nodes already declared.
    declared_enums: HashSet<u32>,

    /// The `TSTypeAliasDeclaration` nodes already declared.
    declared_aliases: HashSet<u32>,

    /// The enum member types whose value the declaration computes rather
    /// than states. The checker does not reduce such a member against
    /// `number`.
    computed_enum_members: HashSet<u32>,

    /// Class instance or interface type ID to what iterating it yields: the
    /// first type argument of the iterator its `[Symbol.iterator]()` method
    /// is annotated to return. A computed key has no member record, so the
    /// answer is kept here.
    iterators: HashMap<u32, u32>,

    /// The same for `[Symbol.asyncIterator]()`, which `for await` reads.
    async_iterators: HashMap<u32, u32>,

    /// Class instance type ID to the constructor type that makes it, which
    /// is where the class's static members are. A static member is inherited
    /// through the base *constructor*, and heritage names the base instance.
    constructors: HashMap<u32, u32>,

    /// The instance type IDs of the classes whose static members are not
    /// all known: one with a static member under a key the walk has no
    /// name for, or one that extends something its record does not list.
    open_statics: HashSet<u32>,
    unknown_enum_members: HashSet<u32>,

    /// Enum member type ID to the value it folds to, for the members whose
    /// value is known. Two members of one enum with one value share a type,
    /// so two valued members with different IDs differ in value.
    enum_member_values: HashMap<u32, EnumFold>,

    /// The template literal types written so far, each keyed by its text
    /// parts' string IDs then its placeholders' type IDs, so that one
    /// pattern written twice is one type.
    templates: HashMap<(Vec<u32>, Vec<u32>), u32>,

    /// What each type read through a reference to a generic declaration
    /// became, keyed by the reference and the type.
    applied_memo: HashMap<(u32, u32), u32>,

    /// What the arguments of each reference to a generic alias made of the
    /// alias, keyed by the alias's scope symbol and the arguments' type
    /// IDs. An application still being worked out reads as `TYPE_NONE`,
    /// which is what stops an alias that names itself.
    applied_aliases: HashMap<(u32, Vec<u32>), u32>,

    /// How many generic aliases are being applied, one inside another.
    applying: u32,

    /// The signature of each class's constructor, keyed by the class's
    /// instance type: `TYPE_NONE` for a class that declares more than one.
    construct_signatures: HashMap<u32, u32>,
    /// The signature `new` of a class goes through, by the class's
    /// instance type: written the first time a `new` needs it.
    new_signatures: HashMap<u32, u32>,

    /// The calls typed before their callee's return type was worked out,
    /// `LATE_CALL_WORDS` words each: the call's node; the callee's type
    /// ID, or `TYPE_NONE` when the name called had no type yet; `1` when
    /// the call's optional chain may stop short; and the scope symbol of
    /// the name called, for a callee with no type yet.
    late_calls: Vec<u32>,

    /// Where each of those calls is in the list, by the call's node.
    late_callees: HashMap<u32, usize>,

    /// The functions whose return type waits on such a call, being the
    /// one value they return, two words each: the function's type ID and
    /// the call's node.
    late_returns: Vec<u32>,

    /// Every polymorphic `this` type written so far, one a declaration.
    this_types: Vec<u32>,

    /// The `this` type of each class that has one, by the class's
    /// instance type: the one its members wrote, or the one made for the
    /// expression `this` in its body.
    selves: HashMap<u32, u32>,

    /// What each type read through a value became once `this` in it was
    /// that value's type, keyed by the value's type and the type.
    received_memo: HashMap<(u32, u32), u32>,

    /// The `this` type of the class or interface whose members are being
    /// converted, `TYPE_NONE` until one of them writes it.
    this_record: u32,

    /// Whether the members of a class or an interface are being converted.
    this_open: bool,

    /// The parameters written with a default and no annotation — each
    /// `AssignmentPattern` node — whose default has yet to be typed, and
    /// whether the parameter is a parameter property.
    defaulted: HashMap<u32, bool>,

    /// The function about to be typed that nothing around it gives a type
    /// to: a class's method, the initializer of a declaration or a field
    /// with no annotation, a method of an object literal that is one. Any
    /// other function expression may take its parameters' types from where
    /// it is written — a callback's from the function it is passed to — and
    /// a default says nothing certain about those.
    free_function: u32,

    /// The narrowings in force where the walk stands, three words each:
    /// the scope symbol, the type a read of it has, and the source position
    /// the narrowing ends at — the first write to the symbol inside the
    /// code the narrowing covers. A type of `TYPE_NONE` withholds every
    /// narrowing of the symbol beneath it. The last entry for a symbol is
    /// the one read.
    narrowed: Vec<u32>,

    /// What the condition last typed says of names when it holds.
    when_true: Vec<u32>,

    /// What the condition last typed says of names when it does not.
    when_false: Vec<u32>,

    /// What the `if` statement last typed says of names in the statements
    /// that follow it: the guards of the branch that did not leave.
    after_if: Vec<u32>,

    /// Every property read a test has narrowed, by how it is written from
    /// a name or `this`: its text to its index, which with `PATH_BASE` is
    /// its key among the guards.
    path_ids: HashMap<Vec<u16>, u32>,

    /// The guard keys made for `this`: one for each type `this` has been
    /// tested as, since `this` in a function of its own is another value.
    this_keys: HashSet<u32>,

    /// The `case` tests of a `switch (true)` typed as its guards were
    /// read, each to be skipped once when its clause is typed.
    tested_cases: HashSet<u32>,

    /// For each such path, the scope symbol it starts at, `-1` for `this`.
    path_roots: Vec<i64>,

    /// For each, the text of every path it goes through, itself last.
    path_prefixes: Vec<Vec<Vec<u16>>>,

    /// For each, where it or something it goes through is written.
    path_writes: Vec<Option<Vec<u32>>>,

    /// Where every property is written in the file, by the path's text;
    /// `None` until a test of a property asks.
    member_writes: Option<HashMap<Vec<u16>, Vec<u32>>>,

    /// The property reads last typed, each node and then its type.
    recent_members: Vec<u32>,

    /// Where in `recent_members` the next one goes.
    recent_at: usize,

    /// What holds of names at the end of the list of statements last
    /// typed, in pairs of a key and a type; `None` when part of the list
    /// may never run to its end.
    block_end: Option<Vec<u32>>,

    /// The assignments typed since the statement being typed began,
    /// three words each: the `AssignmentExpression` node, the type the
    /// target holds after it, and — for a property — the type the property
    /// is declared to hold, else `TYPE_NONE`.
    assignments: Vec<u32>,

    /// What the assignment `tested_name()` last read as the thing tested
    /// leaves its target as, whichever way the test goes.
    tested_assigned: Vec<u32>,

    /// The declarations a `@deprecated` doc comment stands before, by node
    /// index: a function, a class, the one declarator of a variable
    /// statement, a member.
    deprecated_nodes: HashSet<u32>,

    /// Whether each scope symbol is deprecated, once asked: `0` for not
    /// asked yet, `1` for no, `2` for yes.
    deprecated_symbols: Vec<u8>,

    /// The name of the member being read, `None` when none is.
    marked_name: Option<Vec<u16>>,

    /// What the read of `marked_name` found: `MARK_DEPRECATED` for a
    /// deprecated member, `MARK_PLAIN` for any other, both for some of
    /// each.
    member_marks: u32,

    /// The property read last typed.
    member_node: u32,

    /// The type that read has by its object's type alone, before any test
    /// of the read narrowed it: what the property is declared to hold.
    member_declared: u32,

    /// The names the declaration last typed gave both a type and a value:
    /// each scope symbol, then the value's type.
    initialized: Vec<u32>,

    /// The call last typed.
    called_node: u32,

    /// The type predicate the call last typed went through, with the
    /// signature's type parameters as the call settled them, or
    /// `TYPE_NONE`.
    called_predicate: u32,

    /// Whether the signature that call went through declares `this`.
    called_this: bool,

    /// The buffers the walk reads types out of.
    sources: Vec<ForeignSource<'b>>,

    /// The type buffers of the files the program imports, by module
    /// specifier as the program writes it.
    imports: HashMap<&'b [u16], &'b ForeignTypes>,

    /// The specifiers that mean a file whose buffer is not to hand.
    files: HashSet<&'b [u16]>,

    /// A specifier's string ID plus one to the buffer it names, `None` for
    /// a specifier no buffer was given for.
    import_sources: HashMap<u32, Option<usize>>,

    /// A specifier's string ID plus one to what it means, once asked.
    module_parts: HashMap<u32, ModuleParts<'b>>,

    /// The source made for each part of a module read name by name, by
    /// the part's address.
    part_sources: HashMap<usize, usize>,

    /// Symbol ID of a name one part of a module declares without
    /// exporting it, to that part: such a name is found nowhere else.
    part_hidden: HashMap<u32, usize>,

    /// Type ID, in the library's buffer, of an interface to the buffers
    /// of `globals` that declare an interface of its name, and so add to
    /// it.
    library_added: HashMap<u32, Vec<usize>>,

    /// The name of each symbol the file makes, by the scope symbol of the
    /// constant that holds it: `None` until one is asked for.
    made_symbols: Option<HashMap<u32, Vec<u16>>>,

    /// A made symbol's name to its scope symbol ID, with `made_symbols`.
    made_by_name: HashMap<Vec<u16>, u32>,

    /// Scope symbol ID of an import binding, to the buffer of the file
    /// that made the symbol it binds, `None` for any other binding.
    symbol_sources: HashMap<u32, Option<usize>>,

    /// Each identifier that names a made symbol as the key of a member an
    /// interface or a type literal declares, in the order met. The walk
    /// types no expression there, so each is typed once all are.
    made_keys: Vec<u32>,

    /// The identifiers of `made_keys`, to tell one met before.
    made_keys_seen: HashSet<u32>,

    /// Whether the file may itself declare more of each global asked about.
    added_globals: HashMap<Vec<u16>, bool>,

    /// The type of each function several buffers of `globals` declare.
    global_functions: HashMap<Vec<u16>, u32>,

    /// The overloaded function made of each list of signatures several
    /// declarations hold between them, by the list and the order tried.
    joined: HashMap<(Vec<u32>, Vec<u32>), u32>,

    /// The buffers of the scripts whose globals the program can name, as
    /// positions in `sources`, in the order given.
    globals: Vec<usize>,

    /// The scope symbol of each name the file's own `declare global`
    /// blocks declare, `-1` for a name two blocks do; `None` for a file
    /// with no such block.
    own_globals: Option<HashMap<Vec<u16>, i64>>,

    /// Symbol ID of a name one of those buffers declares without making
    /// it a global, to that buffer. A global is found by its name; one of
    /// these can only be found here.
    global_hidden: HashMap<u32, usize>,

    /// Symbol ID of a name another buffer declares without exporting it,
    /// to the type ID it declares there. An exported name is found among
    /// the buffer's exports; one of these can only be found here.
    hidden_declared: HashMap<u32, u32>,

    /// Scope symbol ID of an imported generic alias to its type
    /// parameters, which the file that declares it lists with its export.
    imported_aliases: HashMap<u32, Vec<u32>>,

    /// Scope symbol ID of an import binding to the position of the export
    /// record it names, in the buffer of the file it is imported from.
    imported_entries: HashMap<u32, u32>,

    /// Whether a re-export is being written.
    copying: bool,

    /// Every namespace declaration with a name, in source order: the scope
    /// symbol it declares, the object made for it, its node, and whether
    /// it is ambient, which makes every declaration in it an export.
    namespaces: Vec<(u32, u32, u32, bool)>,

    /// Type ID of an array literal whose every element is an array literal
    /// of one length, to the types at each position of each: the rows of
    /// `[["a", 1], ["b", 2]]`, which the checker reads as tuples where a
    /// signature asks for them.
    row_literals: HashMap<u32, Vec<Vec<u32>>>,

    /// Array literal node to the array pattern whose context reaches it:
    /// the pattern that destructures it, directly or through what hands a
    /// pattern's context on. `express_array()` takes its entry.
    context_patterns: HashMap<u32, u32>,

    /// `||` or `??` node to the pattern whose context reaches it. Its
    /// right operand is read by the type of its left one, which is known
    /// only once that is typed, so the pattern waits here until then.
    logical_patterns: HashMap<u32, u32>,

    /// Scope symbol to the top-level statement that declares it a
    /// function: a function declaration, or a `const` whose every
    /// initializer is a function. A call to one written before the walk
    /// reaches it types the statement first, so the call is typed by what
    /// the function returns. Filled when the expression pass starts.
    hoistable: HashMap<u32, u32>,

    /// Those statements.
    hoistable_nodes: HashSet<u32>,

    /// The ones the walk has begun to type, whichever way it got there.
    begun: HashSet<u32>,

    /// The ones typed ahead of their place with nothing missing, which the
    /// walk then skips. One typed ahead that read something the walk had
    /// not reached is typed again in its place.
    typed_early: HashSet<u32>,

    /// Scope symbol to the top-level statement that declares it a value
    /// other than a function declaration: a variable, a class, an enum.
    /// Read from a statement typed ahead of its place, one the walk has
    /// not reached has no type yet.
    top_values: HashMap<u32, u32>,

    /// Where the top-level statement the walk has reached starts.
    top_start: u32,

    /// Where the last top-level class declaration starts, `-1` for none.
    last_top_class: i64,

    /// Whether the statement being typed ahead of its place has read
    /// something the walk has not reached.
    preview_incomplete: bool,

    /// How many statements are being typed ahead of their place, nested.
    early_depth: u32,

    /// Type ID to what iterating it yields, for the arguments of the `new`
    /// being typed that are neither arrays nor tuples.
    yielded: HashMap<u32, u32>,

    /// Function expression node to what `this` is inside it, for one
    /// written as an argument where a signature says:
    /// `(this: Date) => void`.
    contextual_this: HashMap<u32, u32>,

    /// Destructuring pattern node to the type it destructures, for a
    /// parameter of a function written as an argument.
    contextual_patterns: HashMap<u32, u32>,

    /// Identifier nodes of the parameters with a default, of functions
    /// written as arguments, that are passed one type where a read of the
    /// name has another: `undefined` is in the first only.
    contextual_passed: HashSet<u32>,

    /// Function type ID to its own type parameters, for a function that
    /// was rewritten together with them: its node still declares the ones
    /// it had before.
    rewritten_own: HashMap<u32, Vec<u32>>,

    /// Scope symbols of the namespaces that merge with a function, a
    /// class, or an enum, whose type is what the name holds as a value.
    merged_namespaces: Vec<u32>,

    /// The namespace declarations that sit inside an ambient one.
    ambient_namespaces: HashSet<u32>,

    /// Scope symbol of a namespace to the record of the types it exports,
    /// once the walk is done and there are any.
    namespace_types: HashMap<u32, u32>,

    /// The call signature the member run last written set apart.
    written_call: u32,

    /// The construct signature the member run last written set apart.
    written_construct: u32,

    /// What the member run last written set apart for the type's list of
    /// what the run leaves out: a group of `MEMBER_WORDS` words for each.
    written_extra: Vec<u32>,

    /// Whether the entries last written leave out more than that.
    written_open: bool,

    /// The pool handle of the markers of the parameter list last read by
    /// `parameter_pool()`, `0` when every parameter in it is required.
    pool_markers: u32,

    /// Which of a signature's own type parameters typed the parameter of a
    /// function written as an argument of the call being typed, `None`
    /// when none did. The checker settles such a parameter before it reads
    /// the function, and widens a literal it settled on.
    fixed: Option<Vec<bool>>,

    /// Which of them is the standard library's, `None` when the walk reads
    /// without one.
    library: Option<usize>,

    /// The type of the expression the file exports as its default.
    default_export: u32,

    /// The names already listed as exports.
    exported: HashSet<Vec<u16>>,

    /// Each name the file exports from a symbol of its own, to where its
    /// export is listed and to that symbol.
    exported_at: HashMap<Vec<u16>, (u32, u32)>,

    /// The names two declarations of the ambient module being listed
    /// declare apart, `None` while the file's own exports are listed.
    conflicts: Option<Vec<Vec<u16>>>,

    /// The type buffers of the scripts given that declare an ambient
    /// module, `declare module "name"`, in the order given.
    ambients: Vec<&'b ForeignTypes>,

    /// The buffers given that are modules and declare a module all the
    /// same: each adds to what the module of that name exports.
    augments: Vec<&'b ForeignTypes>,

    /// The scope symbols `import * as name` declares.
    namespace_imports: HashSet<u32>,

    /// The types of the values the function being typed returns, one for
    /// each `return` with a value in its own body, or `None` for a
    /// function whose return type is not being worked out.
    returns: Option<Vec<u32>>,

    /// Whether the function being typed has a `return` with no value.
    returns_bare: bool,

    /// The value of the `return` last typed.
    return_value: u32,

    /// The one `return` statement of the function being typed, when what
    /// it returns may make the function a type predicate; `0` otherwise.
    predicate_return: u32,

    /// What the value a function returns says of names where it is true.
    return_true: Vec<u32>,

    /// The same, where it is false.
    return_false: Vec<u32>,

    /// Type ID of a standard-library value passed by name, `Boolean`, to
    /// whether it is called through one signature that is no type
    /// predicate.
    plain_callable: HashMap<u32, bool>,

    /// The function about to be typed that is a class's method, which the
    /// checker gives `void` rather than `never` when it returns nothing.
    method_function: u32,

    /// Whether the code being typed may never run: it follows a statement
    /// that does not run to its end, or is the branch a test written as
    /// `true` or `false` rules out. The checker types such code without
    /// narrowing anything, so nothing is narrowed in it here.
    dead: bool,

    /// The expression statements that call a function declared to return
    /// `never`: nothing after one runs.
    never_calls: HashSet<u32>,

    /// Scope symbol ID to the positions of the references that write it,
    /// in source order, and `None` for a symbol a closure writes: it is
    /// never narrowed, since the closure may run between a test and a read.
    writes: HashMap<u32, Option<Vec<u32>>>,

    /// The template a tag is applied to, about to be typed. Its text is
    /// handed to the tag in pieces, and the checker gives it no literal
    /// type.
    tagged_quasi: u32,

    /// `AssignmentPattern` node to the type of its default, for the ones a
    /// destructuring pattern holds: the pattern is bound after its defaults
    /// are typed, and a name that may be missing takes its default's type
    /// beside its own.
    default_types: HashMap<u32, u32>,

    /// Whether the pattern being bound declares mutable bindings — `let`,
    /// `var`, a parameter — whose literal defaults are widened.
    bind_widens: bool,

    /// What `this` is where the expression pass stands: the instance inside
    /// a class's own methods and field initializers, the constructor inside
    /// its static ones, and nothing anywhere a function of its own rebinds
    /// it.
    this_type: u32,

    /// Whether the optional chain being expressed may stop short: a link
    /// written `?.` has been passed whose object may be `null` or
    /// `undefined`. Every link after it produces `undefined` as readily as
    /// its own type, whether or not it is written `?.` itself.
    chain_short: bool,

    /// The last link of the optional chain being expressed, `0` for none.
    chain_end: u32,

    /// The instance type of the class whose body is being expressed.
    class_instance: u32,

    /// The constructor type of the class whose body is being expressed.
    class_constructor: u32,
}

impl<'a, 'b> TypesWalker<'a, 'b> {
    /// Creates a walker over one program.
    pub fn new(
        ast: &'b BinaryAst<'a>,
        scope_words: &'b [u32],
        builder: &'b mut TypesBuilder,
        library: Option<&'static ForeignTypes>,
        imports: &'b [(Vec<u16>, ForeignTypes)],
        globals: &'b [ForeignTypes],
        files: &'b [Vec<u16>],
        declaration: bool,
    ) -> Self {
        let symbol_count = scope_words[SCOPE_H_SYMBOL_COUNT] as usize;
        let mut sources: Vec<ForeignSource<'b>> = library
            .map(|types| ForeignSource {
                types,
                origin: TYO_LIB,
                specifier: 0,
                known: HashMap::new(),
                hidden: HashMap::new(),
                others: HashMap::new(),
                copied: HashMap::new(),
                rewritten: HashMap::new(),
                copying: false,
                part: false,
            })
            .into_iter()
            .collect();
        let mut global_sources: Vec<usize> = Vec::new();
        let mut ambients: Vec<&'b ForeignTypes> = Vec::new();
        let mut augments: Vec<&'b ForeignTypes> = Vec::new();

        // A module's buffer declares no globals and is passed over.
        for types in globals {
            // A script declares a module; a module adds to one.
            if types.has_modules() {
                if types.is_module() {
                    augments.push(types);
                } else {
                    ambients.push(types);
                }
            }
        }

        // A script's exports, then what each module's `declare global`
        // lists: the order the checker merges them in, so the order a
        // merged interface's members are in.
        for pass in 0..2 {
            for types in globals {
                if types.is_module() != (pass == 1) {
                    continue;
                }

                if let Some(declared) = types.globals() {
                    global_sources.push(sources.len());
                    sources.push(ForeignSource {
                        types: declared,
                        origin: TYO_GLOBAL,
                        specifier: 0,
                        known: HashMap::new(),
                        hidden: HashMap::new(),
                        others: HashMap::new(),
                        copied: HashMap::new(),
                        rewritten: HashMap::new(),
                        copying: false,
                        part: false,
                    });
                }
            }
        }

        let mut symbol_of_ident: HashMap<u32, u32> = HashMap::new();
        let mut canonical: Vec<u32> = (0..symbol_count as u32).collect();

        // Every declared name, keyed by the identifier that declares it.
        for symbol in 0..symbol_count as u32 {
            let pool = scope_symbol_field(scope_words, symbol, V_IDENTIFIERS);
            let count = scope_list_count(scope_words, pool);

            for i in 0..count {
                let ident = scope_list_item(scope_words, pool, i);

                match symbol_of_ident.get(&ident) {
                    None => {
                        symbol_of_ident.insert(ident, symbol);
                    }
                    Some(&first) => {
                        let defs = scope_symbol_field(scope_words, symbol, V_DEFINITIONS);

                        if count == 1
                            && scope_list_count(scope_words, defs) > 0
                            && scope_definition_field(
                                scope_words,
                                scope_list_item(scope_words, defs, 0),
                                D_TYPE,
                            ) == DEF_CODE_CLASS
                        {
                            canonical[symbol as usize] = first;
                        }
                    }
                }
            }
        }

        TypesWalker {
            ast,
            scope_words,
            builder,
            symbol_of_ident,
            canonical,
            type_symbol_of: vec![-1; symbol_count],
            node_type_memo: HashMap::new(),
            overloads: Vec::new(),
            interfaces: Vec::new(),
            interface_of: HashMap::new(),
            companions: HashMap::new(),
            generic_companions: HashSet::new(),
            companion_nodes: HashMap::new(),
            shared_interfaces: HashMap::new(),
            shared_symbols: HashMap::new(),
            shared_blocks: Vec::new(),
            shared_exports: Vec::new(),
            declaration_file: declaration,
            candidates: HashMap::new(),
            declared_enums: HashSet::new(),
            declared_aliases: HashSet::new(),
            computed_enum_members: HashSet::new(),
            iterators: HashMap::new(),
            async_iterators: HashMap::new(),
            constructors: HashMap::new(),
            open_statics: HashSet::new(),
            unknown_enum_members: HashSet::new(),
            enum_member_values: HashMap::new(),
            templates: HashMap::new(),
            applied_memo: HashMap::new(),
            applied_aliases: HashMap::new(),
            applying: 0,
            construct_signatures: HashMap::new(),
            new_signatures: HashMap::new(),
            late_calls: Vec::new(),
            late_callees: HashMap::new(),
            late_returns: Vec::new(),
            this_types: Vec::new(),
            selves: HashMap::new(),
            received_memo: HashMap::new(),
            this_record: TYPE_NONE,
            this_open: false,
            defaulted: HashMap::new(),
            free_function: 0,
            narrowed: Vec::new(),
            when_true: Vec::new(),
            when_false: Vec::new(),
            after_if: Vec::new(),
            path_ids: HashMap::new(),
            this_keys: HashSet::new(),
            tested_cases: HashSet::new(),
            path_roots: Vec::new(),
            path_prefixes: Vec::new(),
            path_writes: Vec::new(),
            member_writes: None,
            recent_members: Vec::new(),
            recent_at: 0,
            block_end: None,
            assignments: Vec::new(),
            tested_assigned: Vec::new(),
            deprecated_nodes: HashSet::new(),
            deprecated_symbols: vec![0; symbol_count],
            marked_name: None,
            member_marks: 0,
            member_node: 0,
            member_declared: TYPE_NONE,
            initialized: Vec::new(),
            called_node: 0,
            called_predicate: TYPE_NONE,
            called_this: false,
            sources,
            globals: global_sources,
            own_globals: None,
            global_hidden: HashMap::new(),
            library: library.map(|_| 0),
            imports: imports
                .iter()
                .map(|(specifier, types)| (specifier.as_slice(), types))
                .collect(),
            files: files.iter().map(Vec::as_slice).collect(),
            import_sources: HashMap::new(),
            module_parts: HashMap::new(),
            part_sources: HashMap::new(),
            part_hidden: HashMap::new(),
            library_added: HashMap::new(),
            made_symbols: None,
            made_by_name: HashMap::new(),
            symbol_sources: HashMap::new(),
            made_keys: Vec::new(),
            made_keys_seen: HashSet::new(),
            added_globals: HashMap::new(),
            global_functions: HashMap::new(),
            joined: HashMap::new(),
            hidden_declared: HashMap::new(),
            imported_aliases: HashMap::new(),
            imported_entries: HashMap::new(),
            exported_at: HashMap::new(),
            conflicts: None,
            ambients,
            augments,
            namespace_imports: HashSet::new(),
            copying: false,
            namespaces: Vec::new(),
            row_literals: HashMap::new(),
            context_patterns: HashMap::new(),
            logical_patterns: HashMap::new(),
            hoistable: HashMap::new(),
            hoistable_nodes: HashSet::new(),
            begun: HashSet::new(),
            typed_early: HashSet::new(),
            top_values: HashMap::new(),
            top_start: 0,
            last_top_class: -1,
            preview_incomplete: false,
            early_depth: 0,
            yielded: HashMap::new(),
            contextual_this: HashMap::new(),
            contextual_patterns: HashMap::new(),
            contextual_passed: HashSet::new(),
            rewritten_own: HashMap::new(),
            merged_namespaces: Vec::new(),
            ambient_namespaces: HashSet::new(),
            namespace_types: HashMap::new(),
            written_call: TYPE_NONE,
            written_construct: TYPE_NONE,
            written_extra: Vec::new(),
            written_open: false,
            pool_markers: 0,
            fixed: None,
            default_export: TYPE_NONE,
            exported: HashSet::new(),
            returns: None,
            returns_bare: false,
            return_value: 0,
            predicate_return: 0,
            return_true: Vec::new(),
            return_false: Vec::new(),
            plain_callable: HashMap::new(),
            method_function: 0,
            dead: false,
            never_calls: HashSet::new(),
            writes: HashMap::new(),
            tagged_quasi: 0,
            default_types: HashMap::new(),
            bind_widens: false,
            this_type: TYPE_NONE,
            chain_short: false,
            chain_end: 0,
            class_instance: TYPE_NONE,
            class_constructor: TYPE_NONE,
        }
    }

    /// Runs both passes over the whole program.
    pub fn build(&mut self) {
        self.share_blocks(&[0], u32::from(self.declaration_file));
        self.shared_blocks.sort_by_key(|block| block.0);
        self.find_own_globals();
        self.find_deprecated();
        self.declare(self.ast.root);

        // An overloaded function's record was written at its second
        // signature, before the rest were known; the list goes in now.
        for i in 0..self.overloads.len() {
            let pool = self.builder.pool_list(&self.overloads[i].1);
            let merged = self.builder.symbol_type(self.overloads[i].0);

            self.builder.patch_type(merged, TY_DATA0, pool);

            let signatures = std::mem::take(&mut self.overloads[i].1);

            self.remember_candidates(merged, &signatures, None);
        }

        // An interface declared more than once is one type with every
        // declaration's members, so its member run is written again now
        // that all of them are known.
        let interfaces = std::mem::take(&mut self.interfaces);

        for mut merge in interfaces {
            if merge.merged {
                self.merge_overloads(&mut merge.entries, Some(&merge.bounds));

                let (first, count) = self.write_members(&merge.entries);

                self.note_signatures(merge.type_id);
                self.builder.patch_type(merge.type_id, TY_MEMBER_FIRST, first);
                self.builder.patch_type(merge.type_id, TY_MEMBER_COUNT, count);

                let shape = self.builder.type_field(merge.type_id, TY_SHAPE) | merge.shape;

                self.builder.patch_type(merge.type_id, TY_SHAPE, shape);

                if merge.extended {
                    let pool = self.builder.pool_list(&merge.bases);

                    self.builder.patch_type(merge.type_id, TY_DATA0, pool);
                }
            }
        }

        self.interface_of.clear();

        self.note_hoistable();
        self.express(self.ast.root);
        self.settle_late_calls();
        self.record_made_keys();
        self.name_declared_parameters();
        self.write_namespaces();
        self.note_deprecated();
        self.write_exports();
        self.copy_foreign();
    }

    /// Copies every class and interface of another file that a type of
    /// this file names, when that file's buffer was given. A reader of
    /// this buffer is not given the buffers this file read, so a name it
    /// cannot follow into them is followed into the copy: an import
    /// binding declares its copy, and any other name is the symbol the
    /// copy carries.
    fn copy_foreign(&mut self) {
        if self.imports.is_empty() && self.globals.is_empty() {
            return;
        }

        let count = self.builder.type_count();
        let mut named: Vec<u32> = Vec::new();

        for type_id in TYPE_INTRINSIC_COUNT..count {
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);

            if symbol != 0 && (self.builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) != 0 {
                named.push(symbol - 1);
            }
        }

        named.sort_unstable();
        named.dedup();

        for symbol in named {
            let origin = self.builder.symbol_field(symbol, SY_ORIGIN);

            if origin != TYO_FILE && origin != TYO_PACKAGE && origin != TYO_GLOBAL {
                continue;
            }

            let target = self.builder.symbol_field(symbol, SY_TARGET);
            let mut found = self.source_of(symbol);

            // A global several scripts declare, by the first of them.
            if found.is_none() && origin == TYO_GLOBAL && target == 0 {
                found = self.merged_global(symbol).first().copied();
            }

            let Some(source) = found else {
                continue;
            };
            let types = self.sources[source].types;
            let declared = if target == 0 {
                match self.hidden_declared.get(&symbol) {
                    Some(&hidden) => hidden,
                    None => {
                        let name = self
                            .builder
                            .string_at(self.builder.symbol_field(symbol, SY_NAME))
                            .to_vec();

                        self.foreign_declared(source, &name)
                    }
                }
            } else {
                match self.imported_entries.get(&(target - 1)) {
                    Some(&entry) => types.export_field(entry, EX_TYPE),
                    None => TYPE_NONE,
                }
            };
            let shape = if declared == TYPE_NONE {
                0
            } else {
                types.type_field(declared, TY_SHAPE)
            };

            if (shape & (TYS_CLASS | TYS_INTERFACE)) == 0 || (shape & TYS_REFERENCE) != 0 {
                continue;
            }

            let entered = self.enter_copy(source);

            self.copying = true;

            let copy = self.copy_declared(source, declared, MEMBER_LOOKUP_DEPTH);

            self.leave_copy(source, entered);
            self.copying = false;

            if target != 0 {
                self.builder.replace_declared_type(target - 1, copy);
            }
        }
    }

    /// Lists what the file makes visible to other files. A module exports
    /// the names its `export` declarations give; a script, which is a file
    /// with no `import` and no `export`, makes every name it declares at
    /// its top level a global, and those are listed instead.
    fn write_exports(&mut self) {
        let ast = self.ast;
        let list = ast.field(ast.root, NODE_A);
        let size = ast.raw_list_size(list);
        let is_module = (0..size).any(|i| {
            matches!(
                ast.kind(ast.raw_list_item(list, i)),
                N_IMPORT_DECLARATION
                    | N_EXPORT_NAMED_DECLARATION
                    | N_EXPORT_DEFAULT_DECLARATION
                    | N_EXPORT_ALL_DECLARATION
                    | N_TS_EXPORT_ASSIGNMENT
                    | N_TS_IMPORT_EQUALS_DECLARATION
            )
        });

        if is_module {
            self.builder.mark_module();
        }

        if self.declaration_file {
            self.builder.mark_declaration();
        }

        // Each `export * from` with a buffer, to list after the named exports.
        let mut stars: Vec<usize> = Vec::new();

        // The specifier each of them names, as a string ID plus one.
        let mut star_specifiers: Vec<u32> = Vec::new();

        // A module's function declarations are bound before anything
        // else in it, so the names they export come first, as the
        // checker lists them. A script's globals are listed as written.
        for pass in (if is_module { 0 } else { 1 })..2 {
            for i in 0..size {
                let statement = ast.raw_list_item(list, i);

                if !is_module {
                    self.export_declared(statement);
                } else if self.is_bound_first(statement) == (pass == 0) {
                    self.export_statement(statement, &mut stars, &mut star_specifiers);
                }
            }
        }

        self.export_stars(&stars, &star_specifiers);

        if is_module {
            self.write_global();
        }

        // A script declares these modules; a module adds to them.
        self.write_ambient();
    }

    /// Whether a statement is a function declaration, exported or not:
    /// what a module or a block binds before its other statements.
    fn is_bound_first(&self, statement: u32) -> bool {
        let ast = self.ast;
        let mut kind = ast.kind(statement);

        if kind == N_EXPORT_NAMED_DECLARATION || kind == N_EXPORT_DEFAULT_DECLARATION {
            let declaration = ast.field(statement, NODE_A);

            kind = if declaration == 0 {
                0
            } else {
                ast.kind(declaration)
            };
        }

        kind == N_FUNCTION_DECLARATION || kind == N_TS_DECLARE_FUNCTION
    }

    /// The `declare global { }` blocks at the top level of a module:
    /// the `TSModuleDeclaration` nodes, none for a script.
    fn global_blocks(&self) -> Vec<u32> {
        let ast = self.ast;
        let list = ast.field(ast.root, NODE_A);
        let size = ast.raw_list_size(list);
        let mut nodes: Vec<u32> = Vec::new();
        let mut is_module = false;

        for i in 0..size {
            let statement = ast.raw_list_item(list, i);

            match ast.kind(statement) {
                N_IMPORT_DECLARATION
                | N_EXPORT_NAMED_DECLARATION
                | N_EXPORT_DEFAULT_DECLARATION
                | N_EXPORT_ALL_DECLARATION
                | N_TS_EXPORT_ASSIGNMENT
                | N_TS_IMPORT_EQUALS_DECLARATION => is_module = true,

                N_TS_MODULE_DECLARATION => {
                    if ast.kind(ast.field(statement, NODE_A)) != N_LITERAL
                        && ast.is_global_module(statement)
                    {
                        nodes.push(statement);
                    }
                }

                _ => {}
            }
        }

        if is_module {
            nodes
        } else {
            Vec::new()
        }
    }

    /// Finds the names the file's own `declare global` blocks declare.
    fn find_own_globals(&mut self) {
        let blocks = self.global_blocks();

        if blocks.is_empty() {
            return;
        }

        let ast = self.ast;
        let mut own: HashMap<Vec<u16>, i64> = HashMap::new();

        for &block in &blocks {
            for (statement, _) in self.namespace_statements(block) {
                for id in self.declared_names(statement) {
                    let symbol = self.declared_symbol(id);

                    // Each block has a scope, so two make two symbols.
                    own.entry(ast.name(id))
                        .and_modify(|known| {
                            if *known != symbol {
                                *known = -1;
                            }
                        })
                        .or_insert(symbol);
                }
            }
        }

        self.own_globals = Some(own);
    }

    /// The scope symbol a name has as a global this file itself declares,
    /// in `declare global { }`. Such a name is declared in the block's own
    /// scope, so a use of it anywhere else in the file resolves to nothing,
    /// and is read as any other file given this one's buffer reads it. The
    /// standard library is asked first, and then the buffers given: a name
    /// either declares is theirs to describe. `-1` for a name the file's
    /// blocks do not declare, or two of them do.
    fn own_global(&self, name: &[u16]) -> i64 {
        let Some(own) = &self.own_globals else {
            return -1;
        };

        match own.get(name) {
            Some(&symbol)
                if symbol != -1
                    && !is_well_known_lib_type(name)
                    && !self
                        .library
                        .is_some_and(|library| self.sources[library].types.export_of(name).is_some())
                    && self.global_named(name).is_none() =>
            {
                symbol
            }
            _ => -1,
        }
    }

    /// The type of a member the file's own `declare global` block adds to
    /// an interface the standard library or a script given declares, for
    /// the type arguments of the reference it is read through. The
    /// declarations merge, so a member the block alone declares is the
    /// block's, and one the others have too is an overload or a repeat
    /// and is not read: `TYPE_NONE`. `None` for a member the file does
    /// not add.
    fn own_added_member(
        &mut self,
        reference: u32,
        symbol: u32,
        name: &[u16],
        depth: u32,
    ) -> Option<u32> {
        let origin = self.builder.symbol_field(symbol, SY_ORIGIN);

        if origin != TYO_LIB && origin != TYO_GLOBAL {
            return None;
        }

        let global = self.builder.string_at(self.builder.symbol_field(symbol, SY_NAME)).to_vec();
        let part = match self.own_globals.as_ref()?.get(&global) {
            Some(&part) if part != -1 => part as u32,
            _ => return None,
        };
        let declared = self.builder.declared_type(part);
        let name_id = self.builder.string_id(name);

        if declared == TYPE_NONE
            || name_id == -1
            || (self.builder.type_field(declared, TY_SHAPE)
                & (TYS_INTERFACE | TYS_CLASS | TYS_REFERENCE))
                != TYS_INTERFACE
        {
            return None;
        }

        let first = self.builder.type_field(declared, TY_MEMBER_FIRST);
        let count = self.builder.type_field(declared, TY_MEMBER_COUNT);
        let has = (0..count).any(|i| {
            i64::from(self.builder.member_field(first + i, TM_NAME)) == name_id
                && (self.builder.member_field(first + i, TM_FLAGS)
                    & (TMF_INDEX_STRING | TMF_INDEX_NUMBER))
                    == 0
        });

        if !has {
            return None;
        }

        // The declaration the block adds to, or the first of them.
        let source = match self.source_of(symbol) {
            Some(source) => Some(source),
            None => self.global_named(&global).and_then(|named| named.types.first().copied()),
        };
        let Some(source) = source else {
            return Some(TYPE_NONE);
        };
        let theirs = self.foreign_declared(source, &global);

        if theirs == TYPE_NONE {
            return Some(TYPE_NONE);
        }

        let node = self.node_at(self.builder.type_field(declared, TY_NODE));
        let parameters = self.parameter_types(self.type_parameters(node));

        // The checker merges only declarations that write one list.
        match self.parameter_names(source, theirs) {
            Some(names) if names.len() == parameters.len() => {
                for (i, &parameter) in parameters.iter().enumerate() {
                    let text = self.builder.string_at(self.builder.symbol_field(
                        self.builder.type_field(parameter, TY_SYMBOL) - 1,
                        SY_NAME,
                    ));

                    if text != names[i] {
                        return Some(TYPE_NONE);
                    }
                }
            }
            _ => return Some(TYPE_NONE),
        }

        // One the others have as well is not this declaration's alone.
        if self.foreign_reference_member(reference, symbol, name, depth) != TYPE_NONE {
            return Some(TYPE_NONE);
        }

        let found = self.member_type(declared, name, depth - 1);

        Some(self.applied(reference, part, found))
    }

    /// The identifier node of each name a statement declares at its own
    /// level: a variable's, where it is a plain identifier, a function's, a
    /// class's, a type's, a namespace's.
    fn declared_names(&self, statement: u32) -> Vec<u32> {
        let ast = self.ast;
        let mut ids: Vec<u32> = Vec::new();

        match ast.kind(statement) {
            N_VARIABLE_DECLARATION => {
                let list = ast.field(statement, NODE_A);
                let size = ast.raw_list_size(list);

                for j in 0..size {
                    let id = ast.field(ast.raw_list_item(list, j), NODE_A);

                    if ast.kind(id) == N_IDENTIFIER {
                        ids.push(id);
                    }
                }
            }

            N_FUNCTION_DECLARATION
            | N_TS_DECLARE_FUNCTION
            | N_CLASS_DECLARATION
            | N_TS_INTERFACE_DECLARATION
            | N_TS_TYPE_ALIAS_DECLARATION
            | N_TS_ENUM_DECLARATION
            | N_TS_MODULE_DECLARATION => {
                let id = ast.field(statement, NODE_A);

                if id != 0 && ast.kind(id) == N_IDENTIFIER {
                    ids.push(id);
                }
            }

            _ => {}
        }

        ids
    }

    /// Lists the globals a module declares, `declare global { }`, after
    /// the module's own exports: one record that says globals follow, then
    /// what every such block declares, as a script's globals are listed.
    fn write_global(&mut self) {
        let nodes = self.global_blocks();

        if !nodes.is_empty() {
            let name: Vec<u16> = "global".encode_utf16().collect();
            let id = self.builder.intern(&name);

            self.builder.mark_ambient(id, EXF_GLOBAL);
            self.export_section(&nodes);
        }
    }

    /// Lists what one statement of a module exports, where it is an
    /// `export` of some kind. `stars` is each `export * from` with a
    /// buffer so far and `star_specifiers` the specifier each names, as a
    /// string ID plus one; both are added to.
    fn export_statement(
        &mut self,
        statement: u32,
        stars: &mut Vec<usize>,
        star_specifiers: &mut Vec<u32>,
    ) {
        let ast = self.ast;
        let declaration = ast.field(statement, NODE_A);

        if ast.kind(statement) == N_TS_EXPORT_ASSIGNMENT {
            // `export = name` is the module, whole: all the name is.
            if ast.kind(declaration) == N_IDENTIFIER {
                let mut symbol = self.resolved_symbol(declaration, RF_VALUE);

                if symbol == -1 {
                    symbol = self.resolved_symbol(declaration, RF_TYPE);
                }

                if symbol != -1 {
                    self.export(
                        EXPORT_ASSIGN.encode_utf16().collect(),
                        symbol as u32,
                        PART_WHOLE,
                    );

                    return;
                }
            }

            // Something is assigned, and what it is is not known.
            self.export_foreign(EXPORT_ASSIGN.encode_utf16().collect(), 0, 0, 0);

            return;
        }

        if ast.kind(statement) == N_EXPORT_ALL_DECLARATION {
            let from = ast.field(statement, NODE_B);
            let source = self.source_named(from);
            let specifier = self.builder.intern(&ast.literal_string(from)) + 1;

            if declaration == 0 {
                match source {
                    // Names only the other file's buffer could list.
                    None => self.export_star(specifier),
                    Some(source) => {
                        stars.push(source);
                        star_specifiers.push(specifier);
                    }
                }

                return;
            }

            // `export * as ns` exports one name: the other file, whole.
            let name: Vec<u16> = if ast.kind(declaration) == N_IDENTIFIER {
                ast.name(declaration).to_vec()
            } else {
                ast.literal_string(declaration).to_vec()
            };

            match source {
                None => {
                    let whole = self.builder.intern(&star_name()) + 1;

                    self.export_foreign(name, specifier, whole, EXF_VALUE | EXF_NAMESPACE);
                }
                Some(source) => self.export_namespace(name, source, specifier),
            }

            return;
        }

        if ast.kind(statement) == N_EXPORT_DEFAULT_DECLARATION {
            let kind = ast.kind(declaration);
            let mut symbol: i64 = -1;
            let mut part = PART_WHOLE;

            if kind == N_IDENTIFIER {
                symbol = self.resolved_symbol(declaration, RF_VALUE);

                // A name that is no value may be a type's.
                if symbol == -1 {
                    symbol = self.resolved_symbol(declaration, RF_TYPE);
                }
            } else if (kind == N_FUNCTION_DECLARATION
                || kind == N_TS_DECLARE_FUNCTION
                || kind == N_CLASS_DECLARATION)
                && ast.field(declaration, NODE_A) != 0
            {
                symbol = self.declared_symbol(ast.field(declaration, NODE_A));
                part = if kind == N_CLASS_DECLARATION {
                    EXF_VALUE | EXF_TYPE
                } else {
                    EXF_VALUE
                };
            }

            let name: Vec<u16> = "default".encode_utf16().collect();

            if symbol != -1 {
                self.export(name, symbol as u32, part);
            } else if !self.exported.contains(&name) {
                let id = self.builder.intern(&name);

                let meaning = if kind == N_CLASS_DECLARATION {
                    EXF_VALUE | EXF_TYPE
                } else if kind == N_TS_INTERFACE_DECLARATION {
                    EXF_TYPE
                } else if kind == N_IDENTIFIER {
                    // A name no scope declares is a global, or nothing.
                    self.lib_meaning(&ast.name(declaration))
                } else {
                    EXF_VALUE
                };

                self.exported.insert(name);
                // What a file exports by default is not a module's it declares.
                let value = if self.conflicts.is_none() {
                    self.default_export
                } else {
                    TYPE_NONE
                };

                self.builder
                    .add_export(id, value, TYPE_NONE, 0, meaning, 0, 0);
            }
        } else if ast.kind(statement) != N_EXPORT_NAMED_DECLARATION {
            return;
        } else if declaration != 0 && ast.kind(declaration) == N_TS_IMPORT_EQUALS_DECLARATION {
            // `export import A = B`: a name, and what it is is not known.
            let id = ast.field(declaration, NODE_A);

            if id != 0 && ast.kind(id) == N_IDENTIFIER {
                let name = ast.name(id).to_vec();

                self.export_foreign(name, 0, 0, 0);
            }
        } else if declaration != 0 {
            self.export_declared(declaration);
        } else if ast.field(statement, NODE_C) == 0 {
            // With a source, the names are another file's to describe.
            let specifiers = ast.field(statement, NODE_B);
            let count = ast.raw_list_size(specifiers);

            for j in 0..count {
                let specifier = ast.raw_list_item(specifiers, j);
                let local = ast.field(specifier, NODE_A);
                let exported = ast.field(specifier, NODE_B);

                if ast.kind(local) != N_IDENTIFIER {
                    continue;
                }

                let symbol = self.resolved_symbol(local, RF_VALUE);

                if symbol != -1 {
                    let name: Vec<u16> = if ast.kind(exported) == N_IDENTIFIER {
                        ast.name(exported).to_vec()
                    } else {
                        ast.literal_string(exported).to_vec()
                    };

                    self.export(name, symbol as u32, PART_WHOLE);
                }
            }
        } else {
            let from = ast.field(statement, NODE_C);
            let source = self.source_named(from);
            let module = self.builder.intern(&ast.literal_string(from)) + 1;
            let specifiers = ast.field(statement, NODE_B);
            let count = ast.raw_list_size(specifiers);

            for j in 0..count {
                let specifier = ast.raw_list_item(specifiers, j);
                let local = ast.field(specifier, NODE_A);
                let exported = ast.field(specifier, NODE_B);
                let there: Vec<u16> = if ast.kind(local) == N_IDENTIFIER {
                    ast.name(local).to_vec()
                } else {
                    ast.literal_string(local).to_vec()
                };
                let here: Vec<u16> = if ast.kind(exported) == N_IDENTIFIER {
                    ast.name(exported).to_vec()
                } else {
                    ast.literal_string(exported).to_vec()
                };
                let found = match source {
                    Some(source) => self.sources[source].types.export_of(&there),
                    None => None,
                };
                let name = self.builder.intern(&there) + 1;

                match (source, found) {
                    (Some(source), Some(entry)) => {
                        self.reexport(here, source, entry, module, name);
                    }
                    // The other file's to describe, and not described.
                    _ => self.export_foreign(here, module, name, 0),
                }
            }
        }
    }

    /// Lists what each ambient module a script declares exports,
    /// `declare module "name"`, after the script's own exports: a record
    /// that names the module, then its exports as a module's are listed.
    /// A module declared more than once is listed once, from every
    /// declaration.
    fn write_ambient(&mut self) {
        let ast = self.ast;
        let list = ast.field(ast.root, NODE_A);
        let size = ast.raw_list_size(list);

        // Each module's declarations by its name, in the order first written.
        let mut declared: Vec<(Vec<u16>, Vec<u32>)> = Vec::new();

        for i in 0..size {
            let statement = ast.raw_list_item(list, i);

            if ast.kind(statement) != N_TS_MODULE_DECLARATION
                || ast.kind(ast.field(statement, NODE_A)) != N_LITERAL
                || (ast.flags(statement) & NF_DECLARE) == 0
            {
                continue;
            }

            let name = ast.literal_string(ast.field(statement, NODE_A)).to_vec();

            match declared.iter_mut().find(|(known, _)| *known == name) {
                Some((_, nodes)) => nodes.push(statement),
                None => declared.push((name, vec![statement])),
            }
        }

        for (name, nodes) in declared {
            let id = self.builder.intern(&name);

            self.builder.mark_ambient(id, EXF_MODULE);
            self.export_section(&nodes);
        }
    }

    /// Lists what the bodies of one ambient module's declarations export,
    /// with a list of names of their own. Each declaration has its own
    /// scope, so a name two of them declare is two symbols whose
    /// declarations merge: it is listed once and says nothing, "not
    /// known".
    fn export_section(&mut self, nodes: &[u32]) {
        let exported = std::mem::take(&mut self.exported);
        let exported_at = std::mem::take(&mut self.exported_at);

        self.conflicts = Some(Vec::new());

        for &node in nodes {
            self.export_body(node);
        }

        for name in self.conflicts.take().unwrap_or_default() {
            if let Some(&(index, _)) = self.exported_at.get(&name) {
                self.builder.patch_export(index, EX_VALUE, TYPE_NONE);
                self.builder.patch_export(index, EX_TYPE, TYPE_NONE);
                self.builder.patch_export(index, EX_PARAMETERS, 0);
                self.builder.patch_export(index, EX_FLAGS, 0);
            }
        }

        self.exported = exported;
        self.exported_at = exported_at;
    }

    /// Lists what the body of an ambient module's declaration exports. It
    /// exports as a module does, and one thing more: where it has no
    /// `export { }`, `export * from`, `export =`, or `export default` of
    /// an expression, every declaration in it is exported, with `export`
    /// or without.
    fn export_body(&mut self, node: u32) {
        let ast = self.ast;
        let body = ast.field(node, NODE_B);

        // `declare module "name";` says only that the module exists.
        if body == 0 || ast.kind(body) != N_TS_MODULE_BLOCK {
            return;
        }

        let list = ast.field(body, NODE_A);
        let size = ast.raw_list_size(list);
        let mut every = true;

        for i in 0..size {
            if !every {
                break;
            }

            let statement = ast.raw_list_item(list, i);
            let declaration = ast.field(statement, NODE_A);

            match ast.kind(statement) {
                N_EXPORT_ALL_DECLARATION | N_TS_EXPORT_ASSIGNMENT => every = false,
                N_EXPORT_NAMED_DECLARATION => every = declaration != 0,
                N_EXPORT_DEFAULT_DECLARATION => {
                    every = matches!(
                        ast.kind(declaration),
                        N_FUNCTION_DECLARATION
                            | N_TS_DECLARE_FUNCTION
                            | N_CLASS_DECLARATION
                            | N_TS_INTERFACE_DECLARATION
                    );
                }
                _ => {}
            }
        }

        let mut stars: Vec<usize> = Vec::new();
        let mut star_specifiers: Vec<u32> = Vec::new();

        // The function declarations first, as in a file that is a module.
        for pass in 0..2 {
            for i in 0..size {
                let statement = ast.raw_list_item(list, i);

                if self.is_bound_first(statement) != (pass == 0) {
                    continue;
                }

                match ast.kind(statement) {
                    N_EXPORT_ALL_DECLARATION
                    | N_EXPORT_NAMED_DECLARATION
                    | N_EXPORT_DEFAULT_DECLARATION
                    | N_TS_EXPORT_ASSIGNMENT => {
                        self.export_statement(statement, &mut stars, &mut star_specifiers);
                    }
                    _ => {
                        if every {
                            self.export_declared(statement);
                        }
                    }
                }
            }
        }

        self.export_stars(&stars, &star_specifiers);
    }

    /// Lists a name another file exports and no buffer here describes: the
    /// name, where it comes from, and what is certain of it all the same.
    fn export_foreign(&mut self, name: Vec<u16>, source: u32, source_name: u32, flags: u32) {
        if self.exported.contains(&name) {
            return;
        }

        let id = self.builder.intern(&name);

        self.exported.insert(name);
        self.builder
            .add_export(id, TYPE_NONE, TYPE_NONE, 0, flags, source, source_name);
    }

    /// Lists an `export * from` whose names this buffer does not hold: a
    /// record no export is named as, with the module as its source.
    fn export_star(&mut self, source: u32) {
        let id = self.builder.intern(&star_name());

        self.builder
            .add_export(id, TYPE_NONE, TYPE_NONE, 0, 0, source, 0);
    }

    /// What a name no scope of the file declares means, where the standard
    /// library declares it: the bits the library's buffer lists for it, or
    /// those of the one script given that declares it; `0` for a name
    /// neither declares.
    fn lib_meaning(&self, name: &[u16]) -> u32 {
        let Some(source) = self.ambient_source(name) else {
            // What the scripts that declare it between them make it.
            return match self.global_named(name) {
                Some(named) => {
                    (if named.value.is_some() || !named.functions.is_empty() {
                        EXF_VALUE
                    } else {
                        0
                    })
                        | (if named.types.is_empty() { 0 } else { EXF_TYPE })
                }
                None => 0,
            };
        };
        let types = self.sources[source].types;

        match types.export_of(name) {
            Some(entry) => {
                types.export_field(entry, EX_FLAGS) & (EXF_VALUE | EXF_TYPE | EXF_NAMESPACE)
            }
            None => 0,
        }
    }

    /// The buffer that declares a global: the standard library's for a
    /// name it declares, and failing that the buffer of the one script
    /// given that does. `None` for a name neither declares.
    fn ambient_source(&self, name: &[u16]) -> Option<usize> {
        match self.library {
            Some(library) if self.sources[library].types.export_of(name).is_some() => {
                Some(library)
            }
            _ => self.global_source(name),
        }
    }

    /// The buffer of the one script given that declares a global, `None`
    /// for a name none declares or more than one does.
    fn global_source(&self, name: &[u16]) -> Option<usize> {
        self.global_named(name).and_then(|named| named.only)
    }

    /// What the scripts given make of a global. One script's declarations
    /// are what its buffer says. Those of several merge, and this reads
    /// the two merges that leave every part whole: a value one script
    /// declares for a type another does, and classes and interfaces
    /// without type parameters, whose members add up. A namespace, a
    /// function declared twice, an enum, and a generic interface merge
    /// into something no one buffer describes, and are not read. `None`
    /// for a name no script declares.
    fn global_named(&self, name: &[u16]) -> Option<GlobalName> {
        let mut parts: Vec<usize> = Vec::new();

        for &source in &self.globals {
            if self.sources[source].types.export_of(name).is_some() {
                parts.push(source);
            }
        }

        if parts.is_empty() {
            return None;
        }

        if parts.len() == 1 {
            return Some(GlobalName {
                only: Some(parts[0]),
                value: Some(parts[0]),
                types: parts,
                functions: Vec::new(),
            });
        }

        let mut types: Vec<usize> = Vec::new();
        let mut value: Option<usize> = None;
        let mut values = 0;
        let mut whole = true;
        let mut functions = true;

        for &part in &parts {
            let foreign = self.sources[part].types;
            let (flags, made) = match foreign.export_of(name) {
                Some(entry) => (
                    foreign.export_field(entry, EX_FLAGS),
                    foreign.export_field(entry, EX_VALUE),
                ),
                None => (0, TYPE_NONE),
            };

            // A function and nothing else: an overload of the others.
            functions &= (flags & (EXF_VALUE | EXF_TYPE | EXF_NAMESPACE)) == EXF_VALUE
                && made != TYPE_NONE
                && (foreign.type_field(made, TY_SHAPE) & !TYS_OVERLOADED) == TYS_FUNCTION;

            // A part that says nothing of the name leaves it unknown.
            whole &= (flags & EXF_NAMESPACE) == 0 && (flags & (EXF_VALUE | EXF_TYPE)) != 0;

            if (flags & EXF_VALUE) != 0 {
                value = Some(part);
                values += 1;
            }

            if (flags & EXF_TYPE) != 0 {
                types.push(part);
            }
        }

        // Several declarations of a type merge as records do.
        if types.len() > 1 {
            let mut shared: Option<Vec<&[u16]>> = None;

            for i in 0..types.len() {
                let foreign = self.sources[types[i]].types;
                let declared = self.foreign_declared(types[i], name);
                let run = if declared == TYPE_NONE {
                    Vec::new()
                } else {
                    foreign.list_items(foreign.type_parameters(declared))
                };
                let mut names: Vec<&[u16]> = Vec::new();
                let mut same = declared != TYPE_NONE;

                // Each writes the type parameters the others write, by
                // name: the checker merges no others.
                for j in 1..run.len() {
                    let text = foreign.string(
                        foreign.symbol_field(foreign.type_field(run[j], TY_SYMBOL) - 1, SY_NAME),
                    );

                    if j <= run[0] as usize {
                        names.push(text);
                    } else {
                        same &= names[(j - 1) % run[0] as usize] == text;
                    }
                }

                if let Some(known) = &shared {
                    same &= *known == names;
                }

                whole &= same;
                shared = Some(names);

                // The class is the declaration the others add to.
                if i != 0
                    && declared != TYPE_NONE
                    && (foreign.type_field(declared, TY_SHAPE) & TYS_CLASS) != 0
                {
                    let class = types.remove(i);

                    types.insert(0, class);
                }
            }
        }

        Some(GlobalName {
            only: None,
            value: if whole && values == 1 { value } else { None },
            types: if whole { types } else { Vec::new() },
            functions: if functions { parts } else { Vec::new() },
        })
    }

    /// The buffers that declare a global class or interface between them,
    /// when more than one does, the class's first; none for a name that
    /// is no such global.
    fn merged_global(&self, symbol: u32) -> Vec<usize> {
        if self.globals.len() < 2
            || self.builder.symbol_field(symbol, SY_ORIGIN) != TYO_GLOBAL
            || self.global_hidden.contains_key(&symbol)
        {
            return Vec::new();
        }

        match self.global_named(
            self.builder
                .string_at(self.builder.symbol_field(symbol, SY_NAME)),
        ) {
            Some(named) if named.types.len() > 1 => named.types,
            _ => Vec::new(),
        }
    }

    /// The buffers that declare, between them, the global a record of one
    /// of them is a part of, the class's first; none for a record that is
    /// the whole of its type.
    fn merged_parts(&self, source: usize, declared: u32) -> Vec<usize> {
        if self.sources[source].origin != TYO_GLOBAL || self.globals.len() < 2 {
            return Vec::new();
        }

        let types = self.sources[source].types;
        let symbol = types.type_field(declared, TY_SYMBOL);

        if symbol == 0 {
            return Vec::new();
        }

        let name = types.string(types.symbol_field(symbol - 1, SY_NAME));

        // A record inside a namespace may share a global's name.
        match types.export_of(name) {
            Some(entry) if types.export_field(entry, EX_TYPE) == declared => {}
            _ => return Vec::new(),
        }

        match self.global_named(name) {
            Some(named) if named.types.len() > 1 => named.types,
            _ => Vec::new(),
        }
    }

    /// Changes a buffer over to what it is while a copy is made from it:
    /// there a class or an interface is its copy, not its name.
    /// Returns whether it was changed, which is what `leave_copy()` is
    /// told: a buffer already being copied from stays as it is.
    fn enter_copy(&mut self, source: usize) -> bool {
        let from = &mut self.sources[source];

        if from.copying {
            return false;
        }

        std::mem::swap(&mut from.known, &mut from.rewritten);
        from.copying = true;

        true
    }

    /// Changes a buffer back once a copy has been made from it.
    fn leave_copy(&mut self, source: usize, entered: bool) {
        if entered {
            let from = &mut self.sources[source];

            std::mem::swap(&mut from.known, &mut from.rewritten);
            from.copying = false;
        }
    }

    /// Our symbol for a class or an interface the scripts given declare
    /// as a global, `None` when they declare no class or interface of
    /// that name that this reads.
    fn global_record_symbol(&mut self, name: &[u16]) -> Option<u32> {
        let source = *self.global_named(name)?.types.first()?;

        if self.foreign_declared(source, name) == TYPE_NONE {
            return None;
        }

        let name_id = self.builder.intern(name);

        Some(self.builder.intern_symbol(name_id, TYO_GLOBAL, 0, 0, 0))
    }

    /// What a global names that is no class and no interface, where a
    /// script given declares it: the type an alias stands for, or an enum.
    /// `TYPE_NONE` when no one script declares such a type, or the alias
    /// takes type arguments.
    fn global_aliased(&mut self, name: &[u16]) -> u32 {
        let source = match self.global_named(name) {
            Some(named) if named.types.len() == 1 => named.types[0],
            _ => return TYPE_NONE,
        };
        let types = self.sources[source].types;
        let Some(entry) = types.export_of(name) else {
            return TYPE_NONE;
        };
        let declared = types.export_field(entry, EX_TYPE);

        if declared == TYPE_NONE
            || types.export_field(entry, EX_PARAMETERS) != 0
            || (types.type_field(declared, TY_SHAPE) & TYS_NAMESPACE) != 0
        {
            return TYPE_NONE;
        }

        self.import_type(source, declared, FOREIGN_DEPTH)
    }

    /// What type arguments make of a global alias a script given
    /// declares: `Many<string>`, for `type Many<T> = T[]`, is `string[]`.
    /// `TYPE_NONE` when no one script declares an alias of that name that
    /// takes type arguments.
    fn global_applied(&mut self, name: &[u16], args: &[u32], node: u32) -> u32 {
        let source = match self.global_named(name) {
            Some(named) if named.types.len() == 1 => named.types[0],
            _ => return TYPE_NONE,
        };
        let types = self.sources[source].types;
        let Some(entry) = types.export_of(name) else {
            return TYPE_NONE;
        };
        let parameters = types.export_field(entry, EX_PARAMETERS);

        if parameters == 0 {
            return TYPE_NONE;
        }

        self.foreign_qualified(
            source,
            types.export_field(entry, EX_TYPE),
            &[name.to_vec()],
            1,
            args,
            node,
            parameters,
        )
    }

    /// Lists what `export * from` exports: every name of the other file
    /// but `default`, unless this file exports the name itself. A name two
    /// of them would export is exported by neither. A file that has names
    /// of its own it could not list passes that on: this file lists it the
    /// same way.
    fn export_stars(&mut self, stars: &[usize], specifiers: &[u32]) {
        let mut times: HashMap<&[u16], u32> = HashMap::new();

        for &source in stars {
            let types = self.sources[source].types;

            for &j in types.entries() {
                let name = types.string(types.export_field(j, EX_NAME));

                // What `export =` exports is no name of the module's.
                if !is_ascii_name(name, EXPORT_ASSIGN) {
                    *times.entry(name).or_insert(0) += 1;
                }
            }
        }

        for (i, &source) in stars.iter().enumerate() {
            let types = self.sources[source].types;
            let mut open = false;

            for &j in types.entries() {
                let name = types.string(types.export_field(j, EX_NAME));

                if is_ascii_name(name, EXPORT_STAR) {
                    open = true;
                } else if !is_ascii_name(name, "default") && times.get(name) == Some(&1) {
                    let source_name = self.builder.intern(name) + 1;

                    self.reexport(name.to_vec(), source, j, specifiers[i], source_name);
                }
            }

            if open {
                self.export_star(specifiers[i]);
            }
        }
    }

    /// Lists the names a declaration declares, each as what the
    /// declaration makes it: a value, a type, or both.
    fn export_declared(&mut self, node: u32) {
        let ast = self.ast;

        match ast.kind(node) {
            N_VARIABLE_DECLARATION => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    self.export_name(ast.field(ast.raw_list_item(list, i), NODE_A), EXF_VALUE);
                }
            }

            N_FUNCTION_DECLARATION | N_TS_DECLARE_FUNCTION => {
                self.export_name(ast.field(node, NODE_A), EXF_VALUE);
            }

            N_CLASS_DECLARATION | N_TS_ENUM_DECLARATION => {
                self.export_name(ast.field(node, NODE_A), EXF_VALUE | EXF_TYPE);
            }

            N_TS_INTERFACE_DECLARATION | N_TS_TYPE_ALIAS_DECLARATION => {
                self.export_name(ast.field(node, NODE_A), EXF_TYPE);
            }

            N_TS_MODULE_DECLARATION => self.export_name(ast.field(node, NODE_A), 0),

            _ => {}
        }
    }

    /// Lists the name an identifier declares, as what its declaration
    /// makes the name: `EXF_VALUE`, `EXF_TYPE`, both, or `0` for a
    /// namespace. A pattern declares several and is passed over, and so is
    /// a module named by a string.
    fn export_name(&mut self, id: u32, part: u32) {
        let ast = self.ast;

        if id == 0 {
            return;
        }

        match ast.kind(id) {
            N_OBJECT_PATTERN | N_ARRAY_PATTERN => {
                let list = ast.field(id, NODE_A);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let item = ast.raw_list_item(list, i);

                    // A property binds what its value does.
                    let bound = if item != 0 && ast.kind(item) == N_PROPERTY {
                        ast.field(item, NODE_B)
                    } else {
                        item
                    };

                    self.export_name(bound, part);
                }

                return;
            }

            N_ASSIGNMENT_PATTERN | N_REST_ELEMENT => {
                self.export_name(ast.field(id, NODE_A), part);

                return;
            }

            N_IDENTIFIER => {}

            _ => return,
        }

        let symbol = self.declared_symbol(id);

        if symbol != -1 {
            let name = self.ast.name(id).to_vec();

            self.export(name, symbol as u32, part);
        }
    }

    /// Gives what several blocks of one namespace export under one name one
    /// scope symbol, the first's, where the checker merges them: an
    /// interface each block declares, and a namespace each block declares.
    /// `namespace Intl { interface NumberFormat { … } }` written once for
    /// each version of the language is one `NumberFormat`. The scope
    /// analysis gives each block a scope of its own, so each declaration has
    /// a symbol of its own there; from here on the identifier that declares
    /// a later one declares the first, and a reference to a later one
    /// resolves to the first.
    ///
    /// A block exports what it writes `export` before, and an ambient one
    /// everything, unless it holds a list of exported names. Only a name
    /// whose every declaration in its block is an interface, or is a
    /// namespace, is shared. An interface may have a variable of its name
    /// beside it, `var NumberFormat: NumberFormatConstructor`, which the
    /// name goes on meaning as a value. A class one block declares is
    /// shared with the interfaces the others do, where no declaration of
    /// the name has type parameters and no other block declares a class.
    ///
    /// `blocks` is the `TSModuleDeclaration` node of each block of one
    /// namespace, in source order; `0` alone for the program, and an
    /// ambient module's alone. `ambient` has a bit for each block, from the
    /// lowest: whether it is ambient.
    fn share_blocks(&mut self, blocks: &[u32], ambient: u32) {
        let ast = self.ast;
        let mut interfaces: HashMap<Vec<u16>, Vec<u32>> = HashMap::new();
        let mut first: HashMap<(bool, Vec<u16>), u32> = HashMap::new();
        let mut namespaces: Vec<(u32, Vec<u32>)> = Vec::new();

        for (i, &block) in blocks.iter().enumerate() {
            let list = self.block_list(block);
            let size = ast.raw_list_size(list);
            let declared = (ambient & (1 << i)) != 0;
            let all = declared && self.exports_all(list);

            for j in 0..size {
                let mut statement = ast.raw_list_item(list, j);
                let mut exported = all;

                if ast.kind(statement) == N_EXPORT_NAMED_DECLARATION {
                    statement = ast.field(statement, NODE_A);
                    exported = true;
                }

                if statement == 0 {
                    continue;
                }

                let kind = ast.kind(statement);

                if kind != N_TS_INTERFACE_DECLARATION
                    && kind != N_CLASS_DECLARATION
                    && kind != N_TS_MODULE_DECLARATION
                {
                    continue;
                }

                let id = ast.field(statement, NODE_A);
                let inside = declared || (ast.flags(statement) & NF_DECLARE) != 0;
                let found = if ast.kind(id) == N_IDENTIFIER
                    && !(kind == N_TS_MODULE_DECLARATION && ast.is_global_module(statement))
                {
                    self.declared_symbol(id)
                } else {
                    -1
                };

                // A block of no namespace the walk reads is read by itself.
                if found == -1 {
                    if kind == N_TS_MODULE_DECLARATION {
                        self.share_blocks(&[statement], u32::from(inside));
                    }

                    continue;
                }

                let mut symbol = found as u32;

                if exported && blocks.len() > 1 {
                    let name = ast.name(id);
                    let key = (kind != N_TS_MODULE_DECLARATION, name.clone());
                    let mut known = true;

                    match first.get(&key).copied() {
                        None => {
                            known = self.shares_with(symbol, symbol, kind);

                            if known {
                                first.insert(key, symbol);
                            }
                        }
                        Some(shared) => {
                            if shared != symbol {
                                known = self.shares_with(symbol, shared, kind);

                                if known {
                                    self.share_symbol(symbol, shared);
                                    symbol = shared;
                                }
                            }
                        }
                    }

                    if known && kind == N_TS_INTERFACE_DECLARATION {
                        let nodes = interfaces.entry(name).or_default();

                        nodes.push(statement);

                        if nodes.len() > 1 {
                            self.shared_interfaces.insert(symbol, nodes.clone());
                        }
                    }
                }

                if kind == N_TS_MODULE_DECLARATION {
                    let at = match namespaces.iter().position(|entry| entry.0 == symbol) {
                        Some(at) => at,
                        None => {
                            namespaces.push((symbol, Vec::new()));
                            namespaces.len() - 1
                        }
                    };

                    // The block, then whether it is ambient.
                    namespaces[at].1.push(statement);
                    namespaces[at].1.push(u32::from(inside));
                }
            }
        }

        if blocks.len() > 1 {
            self.share_exports(blocks, ambient);
        }

        for (_, inner) in &namespaces {
            let mut nodes: Vec<u32> = Vec::new();
            let mut bits = 0u32;
            let mut i = 0;

            // A bit for each block is all there is room for.
            while i < inner.len() && nodes.len() < 31 {
                bits |= inner[i + 1] << nodes.len();
                nodes.push(inner[i]);
                i += 2;
            }

            self.share_blocks(&nodes, bits);
        }
    }

    /// Notes what the blocks of one namespace export between them, for a
    /// name read in one block and declared in another: the first
    /// declaration of each name as a type, as a value, and as a namespace.
    fn share_exports(&mut self, blocks: &[u32], ambient: u32) {
        let ast = self.ast;
        let mut exports = SharedExports {
            types: HashMap::new(),
            values: HashMap::new(),
            spaces: HashMap::new(),
        };
        let group = self.shared_exports.len();

        for (i, &block) in blocks.iter().enumerate() {
            let list = self.block_list(block);
            let size = ast.raw_list_size(list);
            let all = (ambient & (1 << i)) != 0 && self.exports_all(list);

            for j in 0..size {
                let mut statement = ast.raw_list_item(list, j);
                let mut exported = all;

                if ast.kind(statement) == N_EXPORT_NAMED_DECLARATION {
                    statement = ast.field(statement, NODE_A);
                    exported = true;
                }

                if statement == 0 || !exported {
                    continue;
                }

                let kind = ast.kind(statement);

                for id in self.declared_names(statement) {
                    let symbol = self.declared_symbol(id);

                    if symbol == -1 {
                        continue;
                    }

                    let symbol = symbol as u32;
                    let name = ast.name(id);

                    if kind == N_TS_MODULE_DECLARATION {
                        exports.spaces.entry(name).or_insert(symbol);
                        continue;
                    }

                    if kind != N_TS_INTERFACE_DECLARATION && kind != N_TS_TYPE_ALIAS_DECLARATION {
                        exports.values.entry(name.clone()).or_insert(symbol);
                    }

                    if kind == N_TS_INTERFACE_DECLARATION
                        || kind == N_TS_TYPE_ALIAS_DECLARATION
                        || kind == N_CLASS_DECLARATION
                        || kind == N_TS_ENUM_DECLARATION
                    {
                        exports.types.entry(name).or_insert(symbol);
                    }
                }
            }

            self.shared_blocks
                .push((ast.start(block), ast.end(block), group));
        }

        self.shared_exports.push(exports);
    }

    /// What a name read inside a block of a namespace is where another
    /// block of the namespace exports it: `A` in
    /// `namespace N { const a: A }` beside `namespace N { export interface A
    /// { } }`. The scope analysis reads each block by itself, and resolves
    /// such a name to whatever a scope around the namespace declares, or to
    /// nothing. A name the block itself declares, or something inside it
    /// does, is nearer and is left as it is.
    ///
    /// `namespace_flag` is `RF_VALUE` or `RF_TYPE`, which meaning of the
    /// name to find, or `0` for any. Returns `-1` when no block around the
    /// name has such an export nearer than what the name resolves to.
    fn shared_export(&self, ident: u32, namespace_flag: u32) -> i64 {
        let ast = self.ast;

        if ast.kind(ident) != N_IDENTIFIER {
            return -1;
        }

        let refs = self.references_at(self.handle(ident));
        let at = ast.start(ident);
        let mut name: Option<Vec<u16>> = None;

        // Innermost first: the one that starts last.
        for &(start, end, group) in self.shared_blocks.iter().rev() {
            if start > at || end <= at {
                continue;
            }

            // What the name resolves to inside the block is nearer.
            for &reference in &refs {
                let resolved = self.reference_field(reference, R_RESOLVED);

                if resolved == 0 || self.is_lib_global(resolved - 1) {
                    continue;
                }

                let defs = scope_symbol_field(self.scope_words, resolved - 1, V_DEFINITIONS);

                if scope_list_count(self.scope_words, defs) == 0 {
                    continue;
                }

                let def = scope_list_item(self.scope_words, defs, 0);
                let declared =
                    ast.start(self.node_at(scope_definition_field(self.scope_words, def, D_NODE)));

                if declared >= start && declared < end {
                    return -1;
                }
            }

            let name = name.get_or_insert_with(|| ast.name(ident));
            let exports = &self.shared_exports[group];
            let mut found = if namespace_flag == RF_VALUE {
                None
            } else {
                exports.types.get(name)
            };

            if found.is_none() && namespace_flag != RF_TYPE {
                found = exports.values.get(name);
            }

            if let Some(&symbol) = found.or_else(|| exports.spaces.get(name)) {
                return i64::from(symbol);
            }
        }

        -1
    }

    /// Whether an ambient block exports everything it declares: one with
    /// no export of its own that is no declaration, `export {}` or
    /// `export =`.
    fn exports_all(&self, list: u32) -> bool {
        let ast = self.ast;

        for i in 0..ast.raw_list_size(list) {
            let statement = ast.raw_list_item(list, i);
            let kind = ast.kind(statement);

            if kind == N_EXPORT_ALL_DECLARATION
                || kind == N_EXPORT_DEFAULT_DECLARATION
                || kind == N_TS_EXPORT_ASSIGNMENT
                || (kind == N_EXPORT_NAMED_DECLARATION && ast.field(statement, NODE_A) == 0)
            {
                return false;
            }
        }

        true
    }

    /// The statement list of a namespace declaration's block, the
    /// program's for `0`; `0` for a declaration with no block.
    fn block_list(&self, node: u32) -> u32 {
        let ast = self.ast;

        if node == 0 {
            return ast.field(ast.root, NODE_A);
        }

        let body = ast.field(node, NODE_B);

        if body == 0 || ast.kind(body) != N_TS_MODULE_BLOCK {
            0
        } else {
            ast.field(body, NODE_A)
        }
    }

    /// Whether every declaration of a scope symbol is of one node kind,
    /// a variable's declaration aside where `variables` says so.
    fn declares_only(&self, symbol: u32, kind: u32, variables: bool) -> bool {
        let defs = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);

        for i in 0..scope_list_count(self.scope_words, defs) {
            let def = scope_list_item(self.scope_words, defs, i);
            let declared = self
                .ast
                .kind(self.node_at(scope_definition_field(self.scope_words, def, D_NODE)));

            if declared != kind && !(variables && declared == N_VARIABLE_DECLARATOR) {
                return false;
            }
        }

        true
    }

    /// Whether every declaration of a scope symbol is a class's or an
    /// interface's with no type parameters: `0` when one is not, `2` when
    /// a class is among them, and `1` when they are all interfaces.
    fn declares_plain(&self, symbol: u32) -> u32 {
        let defs = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let mut plain = 1;

        for i in 0..scope_list_count(self.scope_words, defs) {
            let def = scope_list_item(self.scope_words, defs, i);
            let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));
            let kind = self.ast.kind(node);

            if kind == N_CLASS_DECLARATION {
                if self.ast.field(node, NODE_D) != 0 {
                    return 0;
                }

                plain = 2;
            } else if kind != N_TS_INTERFACE_DECLARATION || self.ast.field(node, NODE_C) != 0 {
                return 0;
            }
        }

        plain
    }

    /// Whether what one block of a namespace declares under a name is
    /// merged with what an earlier block declares under it: a namespace
    /// with a namespace, an interface with an interface, and a class with
    /// interfaces where nothing has type parameters and there is one
    /// class. `shared` is the earlier block's symbol, or the same one to
    /// ask whether the name is shared at all.
    fn shares_with(&self, symbol: u32, shared: u32, kind: u32) -> bool {
        if kind == N_TS_MODULE_DECLARATION {
            return self.declares_only(symbol, kind, false);
        }

        if self.declares_only(symbol, N_TS_INTERFACE_DECLARATION, true)
            && (symbol == shared || self.declares_only(shared, N_TS_INTERFACE_DECLARATION, true))
        {
            return true;
        }

        let plain = self.declares_plain(symbol);

        if plain == 0 || symbol == shared {
            return plain != 0;
        }

        let other = self.declares_plain(shared);

        other != 0 && plain + other < 4
    }

    /// Makes one scope symbol stand for another: what declares the one
    /// declares the other, and a reference to it resolves to the other.
    fn share_symbol(&mut self, symbol: u32, shared: u32) {
        let idents = scope_symbol_field(self.scope_words, symbol, V_IDENTIFIERS);

        self.shared_symbols.entry(shared).or_default().push(symbol);
        self.canonical[symbol as usize] = shared;

        for i in 0..scope_list_count(self.scope_words, idents) {
            self.symbol_of_ident
                .insert(scope_list_item(self.scope_words, idents, i), shared);
        }
    }

    /// Each statement of a namespace declaration's body, with an `export`
    /// in front of a declaration taken off, and whether one was there.
    fn namespace_statements(&self, node: u32) -> Vec<(u32, bool)> {
        let ast = self.ast;
        let body = ast.field(node, NODE_B);
        let mut statements: Vec<(u32, bool)> = Vec::new();

        if body == 0 || ast.kind(body) != N_TS_MODULE_BLOCK {
            return statements;
        }

        let list = ast.field(body, NODE_A);
        let size = ast.raw_list_size(list);

        for i in 0..size {
            let statement = ast.raw_list_item(list, i);

            if ast.kind(statement) != N_EXPORT_NAMED_DECLARATION {
                statements.push((statement, false));
            } else if ast.field(statement, NODE_A) != 0 {
                statements.push((ast.field(statement, NODE_A), true));
            }
        }

        statements
    }

    /// The identifier node of each name a namespace exports: what its
    /// declarations write `export` before, or every declaration in an
    /// ambient one. A namespace declared more than once exports from each
    /// declaration.
    fn namespace_exports(&self, symbol: u32) -> Vec<u32> {
        let mut ids: Vec<u32> = Vec::new();

        for &(declared, _, node, ambient) in &self.namespaces {
            if declared != symbol {
                continue;
            }

            // An ambient block with an export of its own that is no
            // declaration exports what says `export` and what such a
            // list names, and nothing else.
            let list = self.block_list(node);
            let all = ambient && self.exports_all(list);
            let listed = if ambient && !all {
                self.listed_names(list)
            } else {
                Vec::new()
            };

            for (statement, exported) in self.namespace_statements(node) {
                if exported || all {
                    ids.extend(self.declared_names(statement));
                } else if !listed.is_empty() {
                    for id in self.declared_names(statement) {
                        if listed.contains(&self.ast.name(id)) {
                            ids.push(id);
                        }
                    }
                }
            }
        }

        ids
    }

    /// The names a block exports by a list, `export { a, b }`, under the
    /// names they are declared with; none for a block with no such list.
    fn listed_names(&self, list: u32) -> Vec<Vec<u16>> {
        let ast = self.ast;
        let mut names: Vec<Vec<u16>> = Vec::new();

        for i in 0..ast.raw_list_size(list) {
            let statement = ast.raw_list_item(list, i);

            // `export { a } from "b"` exports nothing the block declares.
            if ast.kind(statement) != N_EXPORT_NAMED_DECLARATION
                || ast.field(statement, NODE_A) != 0
                || ast.field(statement, NODE_C) != 0
            {
                continue;
            }

            let specifiers = ast.field(statement, NODE_B);

            for j in 0..ast.raw_list_size(specifiers) {
                let specifier = ast.raw_list_item(specifiers, j);
                let local = ast.field(specifier, NODE_A);
                let exported = ast.field(specifier, NODE_B);

                if ast.kind(local) == N_IDENTIFIER
                    && (exported == 0
                        || exported == local
                        || (ast.kind(exported) == N_IDENTIFIER
                            && ast.name(exported) == ast.name(local)))
                {
                    names.push(ast.name(local));
                }
            }
        }

        names
    }

    /// The scope symbol a namespace exports under a name, `None` when the
    /// namespace exports no such name.
    fn namespace_export(&self, symbol: u32, name: &[u16]) -> Option<u32> {
        let ast = self.ast;
        let id = self
            .namespace_exports(symbol)
            .into_iter()
            .find(|&id| ast.name(id) == name)?;
        let found = self.declared_symbol(id);

        if found == -1 {
            None
        } else {
            Some(found as u32)
        }
    }

    /// Writes what every namespace exports, now that the walk has typed
    /// it: the values as the member run of the namespace's object, and the
    /// types as a record of their own, one member for each name that
    /// declares a type, a namespace inside counting as the record of its
    /// own types. The record is what the file's exports list for the
    /// namespace's name as a type, which is how `Intl.DateTimeFormat` is
    /// found by a file that reads this one's buffer.
    fn write_namespaces(&mut self) {
        let ast = self.ast;
        let mut done: HashSet<u32> = HashSet::new();

        // Last first: a namespace inside another is declared after it.
        for i in (0..self.namespaces.len()).rev() {
            let symbol = self.namespaces[i].0;

            if !done.insert(symbol) {
                continue;
            }

            let mut values: Vec<MemberEntry> = Vec::new();
            let mut types: Vec<MemberEntry> = Vec::new();
            let mut seen: HashSet<u32> = HashSet::new();

            for id in self.namespace_exports(symbol) {
                let exported = self.declared_symbol(id);
                let name = self.builder.intern(&ast.name(id));

                if exported == -1 || !seen.insert(name) {
                    continue;
                }

                let exported = exported as u32;
                let value = self.builder.symbol_type(exported);
                let declared = if self.builder.declared_type(exported) != TYPE_NONE {
                    self.builder.declared_type(exported)
                } else {
                    self.namespace_types
                        .get(&exported)
                        .copied()
                        .unwrap_or(TYPE_NONE)
                };

                let node = self.handle(id);
                let flags = TMF_READONLY
                    | if self.is_deprecated_symbol(exported) {
                        TMF_DEPRECATED
                    } else {
                        0
                    };

                if value != TYPE_NONE {
                    values.push(MemberEntry {
                        name,
                        type_id: value,
                        flags,
                        node,
                    });
                }

                if declared != TYPE_NONE {
                    types.push(MemberEntry {
                        name,
                        type_id: declared,
                        flags,
                        node,
                    });
                }
            }

            if !values.is_empty() {
                let (first, count) = self.write_members(&values);

                for j in 0..self.namespaces.len() {
                    if self.namespaces[j].0 == symbol {
                        let object = self.namespaces[j].1;

                        self.builder.patch_type(object, TY_MEMBER_FIRST, first);
                        self.builder.patch_type(object, TY_MEMBER_COUNT, count);
                    }
                }
            }

            // A namespace that merges with a function, a class, or an enum
            // adds its values to what that declaration's name holds, which
            // is where a reader of this buffer looks for them.
            let partner = if self.merged_namespaces.contains(&symbol) {
                self.builder.symbol_type(symbol)
            } else {
                TYPE_NONE
            };

            if !values.is_empty()
                && partner != TYPE_NONE
                && self.builder.type_field(partner, TY_FLAGS) == TYF_OBJECT
                && (self.builder.type_field(partner, TY_SHAPE) & TYS_REFERENCE) == 0
            {
                let first = self.builder.type_field(partner, TY_MEMBER_FIRST);
                let count = self.builder.type_field(partner, TY_MEMBER_COUNT);
                let mut all: Vec<MemberEntry> = Vec::new();

                for j in 0..count {
                    all.push(MemberEntry {
                        name: self.builder.member_field(first + j, TM_NAME),
                        type_id: self.builder.member_field(first + j, TM_TYPE),
                        flags: self.builder.member_field(first + j, TM_FLAGS),
                        node: self.builder.member_field(first + j, TM_NODE),
                    });
                }

                all.append(&mut values);

                let (merged_first, merged_count) = self.write_members(&all);

                self.builder.patch_type(partner, TY_MEMBER_FIRST, merged_first);
                self.builder.patch_type(partner, TY_MEMBER_COUNT, merged_count);
            }

            if !types.is_empty() {
                let (first, count) = self.write_members(&types);
                let named = self.symbol_for(symbol) + 1;
                let record = self
                    .builder
                    .add_type(TYF_OBJECT, TYS_NAMESPACE, named, 0, 0, first, count, 0);

                self.namespace_types.insert(symbol, record);
            }
        }
    }

    /// Lists one export: a name, and what the symbol behind it holds and
    /// declares. A name is listed once, by its first export; a later one of
    /// the same symbol adds what its declaration makes the name. `part` is
    /// what this export exports of the name: `PART_WHOLE`, or what one
    /// declaration makes it.
    fn export(&mut self, name: Vec<u16>, symbol: u32, part: u32) {
        if self.exported.contains(&name) {
            if let Some(&(index, listed)) = self.exported_at.get(&name) {
                if listed == symbol {
                    self.export_more(index, symbol, part);
                } else if let Some(conflicts) = self.conflicts.as_mut() {
                    if !conflicts.contains(&name) {
                        conflicts.push(name);
                    }
                }
            }

            return;
        }

        let mut source = 0u32;
        let mut source_name = 0u32;
        let meaning;

        // A name imported and exported again is the other file's to describe.
        if self.is_imported(symbol) {
            let named = self.symbol_for(symbol);
            let entry = self.imported_entries.get(&symbol).copied();
            let from = self.source_of(named);
            let whole = self.namespace_imports.contains(&symbol);

            source = self.builder.symbol_field(named, SY_SPECIFIER);

            if source != 0 {
                source_name = if whole {
                    self.builder.intern(&star_name())
                } else {
                    self.builder.symbol_field(named, SY_NAME)
                } + 1;
            }

            if let (Some(entry), Some(from)) = (entry, from) {
                self.reexport(name, from, entry, source, source_name);

                return;
            }

            // The module as a whole is an object, whatever is in it.
            meaning = if whole { EXF_VALUE | EXF_NAMESPACE } else { 0 };
        } else {
            meaning = self.meaning_of(symbol, part);
        }

        let apart = self.is_declared_apart(symbol);
        let typed = !apart || meaning & EXF_TYPE != 0;
        let parameters = if typed {
            self.alias_parameters(symbol)
        } else {
            Vec::new()
        };

        // A namespace's name declares the types the namespace exports.
        let declared = if !typed {
            TYPE_NONE
        } else if self.builder.declared_type(symbol) != TYPE_NONE {
            self.builder.declared_type(symbol)
        } else {
            self.namespace_types
                .get(&symbol)
                .copied()
                .unwrap_or(TYPE_NONE)
        };
        let id = self.builder.intern(&name);

        // A namespace of types alone holds nothing.
        let value = if (apart || meaning & EXF_NAMESPACE != 0) && meaning & EXF_VALUE == 0 {
            TYPE_NONE
        } else {
            self.builder.symbol_type(symbol)
        };
        let pool = if parameters.is_empty() {
            0
        } else {
            self.builder.pool_list(&parameters)
        };

        // A symbol of the file's own, under the name it is listed by.
        let made = !self.is_imported(symbol)
            && self
                .made_symbol_names()
                .get(&symbol)
                .is_some_and(|made| *made == name);
        let flags = if self.is_deprecated_symbol(symbol) {
            EXF_DEPRECATED
        } else {
            0
        } | if made { EXF_SYMBOL } else { 0 }
            | meaning;
        let index = self
            .builder
            .add_export(id, value, declared, pool, flags, source, source_name);

        self.exported_at.insert(name.clone(), (index, symbol));
        self.exported.insert(name);
    }

    /// Adds to an export what another declaration of its name makes the
    /// name, where the name's declarations are a value's and a type's.
    fn export_more(&mut self, index: u32, symbol: u32, part: u32) {
        let flags = self.builder.export_field(index, EX_FLAGS);
        let whole = if part == PART_WHOLE {
            EXF_VALUE | EXF_TYPE
        } else {
            part
        };
        let more = whole & !flags;

        if more == 0 || !self.is_declared_apart(symbol) {
            return;
        }

        self.builder.patch_export(index, EX_FLAGS, flags | more);

        if more & EXF_VALUE != 0 {
            let value = self.builder.symbol_type(symbol);

            self.builder.patch_export(index, EX_VALUE, value);
        }

        if more & EXF_TYPE != 0 {
            let parameters = self.alias_parameters(symbol);
            let declared = self.builder.declared_type(symbol);
            let pool = if parameters.is_empty() {
                0
            } else {
                self.builder.pool_list(&parameters)
            };

            self.builder.patch_export(index, EX_TYPE, declared);
            self.builder.patch_export(index, EX_PARAMETERS, pool);
        }
    }

    /// Whether a scope symbol is an import's binding: its first declaration
    /// is an import specifier.
    fn is_imported(&self, symbol: u32) -> bool {
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);

        scope_list_count(self.scope_words, defs_pool) > 0
            && scope_definition_field(
                self.scope_words,
                scope_list_item(self.scope_words, defs_pool, 0),
                D_TYPE,
            ) == DEF_CODE_IMPORT
    }

    /// Whether a name is a value by one declaration and a type by another,
    /// so that what is exported turns on which of them is. Not a class or
    /// an enum, which is both by itself, and not a namespace.
    fn is_declared_apart(&self, symbol: u32) -> bool {
        let kinds = scope_symbol_field(self.scope_words, symbol, V_FLAGS) >> VF_DEFINITION_SHIFT;

        kinds & DEFINES_VALUE != 0
            && kinds & DEFINES_TYPE != 0
            && kinds & (DEFINES_BOTH | DEFINES_NAMESPACE) == 0
    }

    /// What a name the file declares means: a value, a type, or both, read
    /// off the kinds of its declarations. An import binding says nothing,
    /// being whatever the other file exports. A class or an enum is both
    /// by itself. A name one declaration makes a value and another a type
    /// means what its exported declarations make it, which `part` says. A
    /// namespace is a value exactly when something in it is: where its
    /// declarations say, the name is marked a namespace and the other two
    /// bits are settled, and where they do not, nothing is claimed.
    fn meaning_of(&self, symbol: u32, part: u32) -> u32 {
        let kinds = scope_symbol_field(self.scope_words, symbol, V_FLAGS) >> VF_DEFINITION_SHIFT;
        let value = kinds & DEFINES_VALUE != 0;
        let type_too = kinds & DEFINES_TYPE != 0;

        if kinds & DEFINES_NAMESPACE != 0 {
            let state = if value { 1 } else { self.namespace_state(symbol) };

            if state == -1 {
                return 0;
            }

            return if state == 1 { EXF_VALUE } else { 0 }
                | if type_too { EXF_TYPE } else { 0 }
                | EXF_NAMESPACE;
        }

        if kinds & DEFINES_BOTH != 0 {
            return EXF_VALUE | EXF_TYPE;
        }

        if value && type_too {
            return if part == PART_WHOLE {
                EXF_VALUE | EXF_TYPE
            } else {
                part
            };
        }

        if !value && !type_too {
            return 0;
        }

        if value { EXF_VALUE } else { EXF_TYPE }
    }

    /// Whether anything in a namespace is a value, over every declaration
    /// of it: `1` when something is, `0` when nothing is, and `-1` when
    /// its declarations do not say.
    fn namespace_state(&self, symbol: u32) -> i32 {
        let mut state = 0;

        for &(declared, _, node, _) in &self.namespaces {
            if state == 1 {
                break;
            }

            if declared == symbol {
                let around = self.scopes_around(node);
                let next = self.module_state(node, &around, MODULE_STATE_DEPTH);

                if next != 0 {
                    state = next;
                }
            }
        }

        state
    }

    /// Whether anything one namespace declaration holds is a value, as the
    /// checker decides whether the namespace is one: an interface, a type
    /// alias, an import, and a namespace of only those are not, and every
    /// other statement is. A list of exported names, `export { a }`, is
    /// one where a name in it is. `around` is the statement lists the
    /// declaration is inside, innermost first. `-1` for a declaration that
    /// does not say: one with no block.
    fn module_state(&self, node: u32, around: &[u32], depth: u32) -> i32 {
        let ast = self.ast;
        let body = ast.field(node, NODE_B);

        if body == 0 || ast.kind(body) != N_TS_MODULE_BLOCK || depth == 0 {
            return -1;
        }

        let list = ast.field(body, NODE_A);
        let size = ast.raw_list_size(list);
        let mut scopes = vec![list];
        let mut state = 0;

        scopes.extend_from_slice(around);

        for i in 0..size {
            if state == 1 {
                break;
            }

            let written = ast.raw_list_item(list, i);
            let mut statement = written;
            let mut exported = false;

            if ast.kind(statement) == N_EXPORT_NAMED_DECLARATION {
                statement = ast.field(statement, NODE_A);
                exported = true;
            }

            let next = if statement == 0 {
                self.export_list_state(written, &scopes, depth)
            } else {
                self.statement_state(statement, exported, &scopes, depth)
            };

            if next != 0 {
                state = next;
            }
        }

        state
    }

    /// The statement lists a namespace declaration is written inside: the
    /// body of each namespace around it, innermost first, and then the
    /// program's.
    fn scopes_around(&self, node: u32) -> Vec<u32> {
        let ast = self.ast;
        let mut around: Vec<u32> = Vec::new();

        for &(_, _, other, _) in &self.namespaces {
            let body = ast.field(other, NODE_B);

            if other != node
                && ast.start(other) <= ast.start(node)
                && ast.end(other) >= ast.end(node)
                && body != 0
                && ast.kind(body) == N_TS_MODULE_BLOCK
            {
                around.push(other);
            }
        }

        // Innermost first: the one that starts last.
        around.sort_by(|&a, &b| ast.start(b).cmp(&ast.start(a)));

        let mut lists: Vec<u32> = around
            .iter()
            .map(|&other| ast.field(ast.field(other, NODE_B), NODE_A))
            .collect();

        lists.push(ast.field(ast.root, NODE_A));

        lists
    }

    /// Whether one statement of a namespace is a value: `1`, `0`, or `-1`.
    /// The statement has any `export` taken off, and `exported` says
    /// whether it had one.
    fn statement_state(&self, statement: u32, exported: bool, scopes: &[u32], depth: u32) -> i32 {
        match self.ast.kind(statement) {
            N_TS_INTERFACE_DECLARATION | N_TS_TYPE_ALIAS_DECLARATION | N_IMPORT_DECLARATION => 0,
            N_TS_IMPORT_EQUALS_DECLARATION => i32::from(exported),
            N_TS_MODULE_DECLARATION => self.module_state(statement, scopes, depth - 1),
            _ => 1,
        }
    }

    /// Whether a list of exported names in a namespace, `export { a }`,
    /// names a value. The checker looks each name up among the statements
    /// around the list, in the nearest block that declares it: a name that
    /// only types declare there is no value, and a name nothing declares
    /// may be one.
    fn export_list_state(&self, node: u32, scopes: &[u32], depth: u32) -> i32 {
        let ast = self.ast;
        let specifiers = ast.field(node, NODE_B);
        let size = ast.raw_list_size(specifiers);
        let mut state = 0;

        // `export { a } from "b"` is no declaration of a namespace's.
        if ast.field(node, NODE_C) != 0 {
            return -1;
        }

        for i in 0..size {
            let local = ast.field(ast.raw_list_item(specifiers, i), NODE_A);
            let next = if ast.kind(local) == N_IDENTIFIER {
                self.named_state(&ast.name(local), scopes, depth)
            } else {
                1
            };

            if next == 1 {
                return 1;
            }

            if next != 0 {
                state = next;
            }
        }

        state
    }

    /// Whether a name a namespace exports by a list is a value, by what
    /// declares it in the nearest block that does: `1`, `0`, or `-1`, and
    /// `1` for a name nothing declares.
    fn named_state(&self, name: &[u16], scopes: &[u32], depth: u32) -> i32 {
        let ast = self.ast;

        for (i, &scope) in scopes.iter().enumerate() {
            let size = ast.raw_list_size(scope);
            let mut found = false;
            let mut state = 0;

            for j in 0..size {
                let mut statement = ast.raw_list_item(scope, j);
                let mut exported = false;

                if ast.kind(statement) == N_EXPORT_NAMED_DECLARATION {
                    statement = ast.field(statement, NODE_A);
                    exported = true;
                }

                if statement == 0 || !self.declares_name(statement, name) {
                    continue;
                }

                // An `import =` that is named again is a value.
                let next = if ast.kind(statement) == N_TS_IMPORT_EQUALS_DECLARATION {
                    1
                } else {
                    self.statement_state(statement, exported, &scopes[i..], depth)
                };

                if next == 1 {
                    return 1;
                }

                found = true;

                if next != 0 {
                    state = next;
                }
            }

            if found {
                return state;
            }
        }

        1
    }

    /// Whether a statement declares a name: a variable, a function, a
    /// class, an interface, a type alias, an enum, a namespace, or an
    /// `import =` of that name.
    fn declares_name(&self, statement: u32, name: &[u16]) -> bool {
        let ast = self.ast;
        let first = ast.field(statement, NODE_A);

        match ast.kind(statement) {
            N_VARIABLE_DECLARATION => (0..ast.raw_list_size(first)).any(|i| {
                let id = ast.field(ast.raw_list_item(first, i), NODE_A);

                ast.kind(id) == N_IDENTIFIER && ast.name(id) == name
            }),
            N_FUNCTION_DECLARATION
            | N_TS_DECLARE_FUNCTION
            | N_CLASS_DECLARATION
            | N_TS_INTERFACE_DECLARATION
            | N_TS_TYPE_ALIAS_DECLARATION
            | N_TS_ENUM_DECLARATION
            | N_TS_MODULE_DECLARATION
            | N_TS_IMPORT_EQUALS_DECLARATION => {
                first != 0 && ast.kind(first) == N_IDENTIFIER && ast.name(first) == name
            }
            _ => false,
        }
    }

    //-------------------------------------------------------------------------
    // Deprecation
    //-------------------------------------------------------------------------

    /// Finds every declaration a `@deprecated` tag marks. Few files hold
    /// the tag at all, so the text is searched for it first and the tree
    /// is consulted only where it is found: the tag marks the declaration
    /// its doc comment stands before.
    fn find_deprecated(&mut self) {
        let source = self.ast.source;
        let length = DEPRECATED_TAG.len();
        let mut at = 0usize;

        while at + length <= source.len() {
            if source[at] != DEPRECATED_TAG[0] || source[at..at + length] != DEPRECATED_TAG {
                at += 1;
                continue;
            }

            let before = if at == 0 { 0x20 } else { source[at - 1] };
            let after = source.get(at + length).copied().unwrap_or(0);

            // A tag starts a word and ends one: `@deprecatedly` is another
            // tag, and `a@deprecated` may be none.
            if (before == 0x20
                || before == 0x09
                || before == 0x0a
                || before == 0x0d
                || before == 0x2a)
                && !((0x30..=0x39).contains(&after)
                    || (0x41..=0x5a).contains(&after)
                    || (0x61..=0x7a).contains(&after)
                    || after == 0x5f
                    || after == 0x24
                    || after >= 0x80)
            {
                self.mark_deprecated(at as u32);
            }

            at += length;
        }
    }

    /// Marks the declaration a `@deprecated` tag belongs to, when the tag
    /// is in the last doc comment before one. The position is the offset
    /// of the tag's `@`.
    fn mark_deprecated(&mut self, position: u32) {
        let ast = self.ast;
        let mut node = ast.root;

        // Down to the innermost node whose own text the tag is in.
        loop {
            let inner = self
                .child_nodes(node)
                .into_iter()
                .find(|&child| ast.start(child) <= position && position < ast.end(child));

            match inner {
                Some(child) => node = child,
                None => break,
            }
        }

        // Only a list of statements or of members holds declarations.
        match ast.kind(node) {
            N_PROGRAM
            | N_BLOCK_STATEMENT
            | N_TS_MODULE_BLOCK
            | N_CLASS_BODY
            | N_TS_INTERFACE_BODY
            | N_TS_TYPE_LITERAL
            | N_TS_ENUM_BODY
            | N_OBJECT_EXPRESSION => {}
            _ => return,
        }

        let mut unit = 0u32;
        let mut from = if node == ast.root { 0 } else { ast.start(node) };

        for child in self.child_nodes(node) {
            if ast.end(child) <= position {
                from = from.max(ast.end(child));
            } else if unit == 0 || ast.start(child) < ast.start(unit) {
                unit = child;
            }
        }

        if unit == 0 || !self.is_last_doc(from as usize, ast.start(unit) as usize, position as usize)
        {
            return;
        }

        // What an `export` declares is what the comment is about.
        if ast.kind(unit) == N_EXPORT_NAMED_DECLARATION
            || ast.kind(unit) == N_EXPORT_DEFAULT_DECLARATION
        {
            unit = ast.field(unit, NODE_A);
        }

        // A statement that declares several variables is passed over: the
        // checker reads the comment as the first one's alone.
        if unit != 0 && ast.kind(unit) == N_VARIABLE_DECLARATION {
            let list = ast.field(unit, NODE_A);

            unit = if ast.raw_list_size(list) == 1 {
                ast.raw_list_item(list, 0)
            } else {
                0
            };
        }

        if unit == 0 {
            return;
        }

        // Among statements, only these declare a name the comment is
        // about. An `import x = require()` is left out: the checker
        // answers for what it names, not for the alias.
        if matches!(
            ast.kind(node),
            N_PROGRAM | N_BLOCK_STATEMENT | N_TS_MODULE_BLOCK
        ) && !matches!(
            ast.kind(unit),
            N_FUNCTION_DECLARATION
                | N_TS_DECLARE_FUNCTION
                | N_CLASS_DECLARATION
                | N_VARIABLE_DECLARATOR
                | N_TS_INTERFACE_DECLARATION
                | N_TS_TYPE_ALIAS_DECLARATION
                | N_TS_ENUM_DECLARATION
                | N_TS_MODULE_DECLARATION
        ) {
            return;
        }

        self.deprecated_nodes.insert(unit);
    }

    /// Whether an offset is inside the last doc comment of the trivia
    /// before a declaration, outside any backticks. The checker reads a
    /// declaration's doc comments from the first line break after the
    /// token before it — a comment on that token's own line belongs to
    /// the token — and its tags from the last of them. The trivia runs
    /// from the end of the token before to where the declaration starts.
    fn is_last_doc(&self, from: usize, to: usize, position: usize) -> bool {
        let source = self.ast.source;
        let code_at = |index: usize| source.get(index).copied().unwrap_or(0);
        let mut at = from;
        let mut doc: Option<usize> = None;
        let mut doc_end = 0usize;

        // Nothing comes before the start of a file, hashbang or no.
        let mut fresh = from == 0;

        if from == 0 && code_at(0) == 0x23 && code_at(1) == 0x21 {
            while at < to && !is_line_break(code_at(at)) {
                at += 1;
            }
        }

        while at < to {
            let code = code_at(at);
            let next = code_at(at + 1);

            if is_line_break(code) {
                fresh = true;
                at += 1;
            } else if code == 0x2f && next == 0x2f {
                while at < to && !is_line_break(code_at(at)) {
                    at += 1;
                }
            } else if code == 0x2f && next == 0x2a {
                let mut end = at + 2;

                while end + 1 < source.len() && !(source[end] == 0x2a && source[end + 1] == 0x2f) {
                    end += 1;
                }

                if end + 1 >= source.len() || end + 2 > to {
                    return false;
                }

                // `/**/` is no doc comment; `/***/` is one.
                if fresh && code_at(at + 2) == 0x2a && code_at(at + 3) != 0x2f {
                    doc = Some(at);
                    doc_end = end + 2;
                }

                at = end + 2;
            } else if code == 0x20
                || code == 0x09
                || code == 0x0b
                || code == 0x0c
                || code == 0xa0
                || code == 0xfeff
            {
                at += 1;
            } else {
                // A token: whatever came before it is not this declaration's.
                doc = None;
                fresh = false;
                at += 1;
            }
        }

        let Some(doc) = doc else {
            return false;
        };

        if position < doc || position >= doc_end {
            return false;
        }

        source[doc..position]
            .iter()
            .filter(|&&code| code == 0x60)
            .count()
            % 2
            == 0
    }

    /// Whether every declaration of a scope symbol is marked
    /// `@deprecated`. A function with overloads is its signatures: the
    /// implementation is none of them. An import binding is what the file
    /// it names says of the name, and a global the standard library
    /// declares is what the library says.
    fn is_deprecated_symbol(&mut self, symbol: u32) -> bool {
        let mut state = self.deprecated_symbols[symbol as usize];

        if state == 0 {
            state = if self.finds_deprecated(symbol) { 2 } else { 1 };
            self.deprecated_symbols[symbol as usize] = state;
        }

        state == 2
    }

    /// Works out what `is_deprecated_symbol()` keeps.
    fn finds_deprecated(&mut self, symbol: u32) -> bool {
        let ast = self.ast;

        if self.is_lib_global(symbol) {
            let name = scope_string(
                self.scope_words,
                scope_symbol_field(self.scope_words, symbol, V_NAME),
            );

            return match self.library {
                Some(source) => self.sources[source].types.is_deprecated_export(&name),
                None => false,
            };
        }

        if let Some(&entry) = self.imported_entries.get(&symbol) {
            let named = self.symbol_for(symbol);

            return match self.source_of(named) {
                Some(source) => {
                    (self.sources[source].types.export_field(entry, EX_FLAGS) & EXF_DEPRECATED)
                        != 0
                }
                None => false,
            };
        }

        if self.deprecated_nodes.is_empty() {
            return false;
        }

        // Every block's declarations, for a name several blocks share.
        if let Some(others) = self.shared_symbols.get(&symbol).cloned() {
            for other in others {
                if !self.finds_deprecated(other) {
                    return false;
                }
            }
        }

        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);
        let mut overloaded = false;

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);
            let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));

            overloaded |= ast.kind(node) == N_TS_DECLARE_FUNCTION;
        }

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);
            let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));

            if overloaded && ast.kind(node) == N_FUNCTION_DECLARATION {
                continue;
            }

            // The name must be the declaration's own: a parameter's
            // declaration is the function it belongs to, and a name bound
            // by a pattern is not what the comment is about.
            if !self.deprecated_nodes.contains(&node)
                || ast.field(node, NODE_A)
                    != self.node_at(scope_definition_field(self.scope_words, def, D_NAME))
            {
                return false;
            }
        }

        count > 0
    }

    /// Notes every reference to a deprecated symbol. The name a
    /// declaration writes is no use of it, initializer or not.
    fn note_deprecated(&mut self) {
        let library = self.library.map(|source| self.sources[source].types);

        self.note_deprecated_calls();

        if self.deprecated_nodes.is_empty()
            && self.imported_entries.is_empty()
            && !library.is_some_and(|types| types.has_deprecated_exports)
        {
            return;
        }

        for i in 0..self.scope_words[SCOPE_H_REFERENCE_COUNT] {
            let resolved = self.reference_field(i, R_RESOLVED);
            let ident = self.reference_field(i, R_IDENTIFIER);

            // What another block of the namespace around it exports.
            let shared = if self.shared_blocks.is_empty() {
                -1
            } else {
                self.shared_export(self.node_at(ident), 0)
            };

            if shared != -1 {
                if self.is_deprecated_symbol(shared as u32) {
                    self.builder.add_deprecated(ident);
                }
            } else if resolved == 0 {
                let name = scope_string(self.scope_words, self.reference_field(i, R_NAME));

                // A name nothing declares is the library's, if anything's.
                if library.is_some_and(|types| types.is_deprecated_export(&name)) {
                    self.builder.add_deprecated(ident);
                } else if !self.deprecated_nodes.is_empty() {
                    // Or a global of the file's own.
                    let own = self.own_global(&name);

                    if own != -1 && self.is_deprecated_symbol(own as u32) {
                        self.builder.add_deprecated(ident);
                    }
                }
            } else if self.is_deprecated_symbol(self.canonical[resolved as usize - 1])
                && self.symbol_of_ident.get(&ident) != Some(&self.canonical[resolved as usize - 1])
            {
                self.builder.add_deprecated(ident);
            }
        }
    }

    /// Notes the name each call is made through, where the one signature
    /// the call goes through is marked `@deprecated`. A function some of
    /// whose overloads are deprecated is not deprecated as a name, and a
    /// call of it is a use of something deprecated only through one of
    /// those overloads.
    fn note_deprecated_calls(&mut self) {
        if self.deprecated_nodes.is_empty() {
            return;
        }

        let ast = self.ast;

        for (call, signature) in self.builder.resolved_calls() {
            let declared = self.builder.type_field(signature, TY_NODE);

            if declared == 0 || !self.is_deprecated_signature(self.node_at(declared)) {
                continue;
            }

            // The name: the callee's own, or the property it is read by.
            let mut name = ast.field(self.node_at(call), NODE_A);

            if ast.kind(name) == N_MEMBER_EXPRESSION {
                if (ast.flags(name) & NF_COMPUTED) != 0 {
                    continue;
                }

                name = ast.field(name, NODE_B);
            }

            if ast.kind(name) == N_IDENTIFIER {
                let handle = self.handle(name);

                self.builder.add_deprecated(handle);
            }
        }
    }

    /// Whether the declaration a signature was read from is marked
    /// `@deprecated`: the declaration itself, or the method whose function
    /// it is.
    fn is_deprecated_signature(&self, node: u32) -> bool {
        if self.deprecated_nodes.contains(&node) {
            return true;
        }

        let ast = self.ast;

        self.deprecated_nodes.iter().any(|&unit| {
            let kind = ast.kind(unit);

            (kind == N_METHOD_DEFINITION || kind == N_TS_ABSTRACT_METHOD_DEFINITION)
                && ast.field(unit, NODE_B) == node
        })
    }

    /// Marks the read under way with what a namespace's export is.
    fn mark_export(&mut self, exported: Option<u32>, name: &[u16]) {
        if let Some(exported) = exported {
            if self.marked_name.as_deref() == Some(name) {
                self.member_marks |= if self.is_deprecated_symbol(exported) {
                    MARK_DEPRECATED
                } else {
                    MARK_PLAIN
                };
            }
        }
    }

    /// A member entry's flags as they are written: with `TMF_DEPRECATED`
    /// where its declaration is deprecated, unless that was settled when
    /// its signatures were folded together.
    fn settled_flags(&self, entry: &MemberEntry) -> u32 {
        if (entry.flags & ENTRY_SETTLED) != 0 {
            return entry.flags & !ENTRY_SETTLED;
        }

        if entry.node != 0
            && !self.deprecated_nodes.is_empty()
            && self.deprecated_nodes.contains(&self.node_at(entry.node))
        {
            entry.flags | TMF_DEPRECATED
        } else {
            entry.flags
        }
    }

    //-------------------------------------------------------------------------
    // Shared plumbing
    //-------------------------------------------------------------------------

    #[inline]
    fn handle(&self, node: u32) -> u32 {
        self.ast.handle_of(node)
    }

    fn record(&mut self, node: u32, type_id: u32) {
        if type_id != TYPE_NONE {
            let handle = self.handle(node);

            self.builder.add_node_type(handle, type_id);
        }
    }

    /// The source text of a node, as UTF-16 code units.
    fn text(&self, node: u32) -> &'a [u16] {
        &self.ast.source[self.ast.start(node) as usize..self.ast.end(node) as usize]
    }

    /// The scope symbol an identifier declares, or `-1`.
    fn declared_symbol(&self, ident: u32) -> i64 {
        match self.symbol_of_ident.get(&self.handle(ident)) {
            Some(&symbol) => i64::from(symbol),
            None => -1,
        }
    }

    /// Whether a symbol also has a value declaration — a function, class,
    /// enum, or variable a namespace of the same name merges with.
    fn merges_with_value(&self, symbol: u32) -> bool {
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);
            let code = scope_definition_field(self.scope_words, def, D_TYPE);

            if code == DEF_CODE_CLASS
                || code == DEF_CODE_FUNCTION
                || code == DEF_CODE_ENUM
                || code == DEF_CODE_VARIABLE
            {
                return true;
            }
        }

        false
    }

    /// The reference IDs recorded at an identifier's handle.
    fn references_at(&self, handle: u32) -> Vec<u32> {
        let base = self.scope_words[SCOPE_H_IDENT_REF_BASE] as usize;
        let count = self.scope_words[SCOPE_H_IDENT_REF_COUNT] as usize;
        let mut low = 0usize;
        let mut high = count;

        while low < high {
            let mid = (low + high) / 2;

            if self.scope_words[base + mid * 2] < handle {
                low = mid + 1;
            } else {
                high = mid;
            }
        }

        let mut refs = Vec::new();

        while low < count && self.scope_words[base + low * 2] == handle {
            refs.push(self.scope_words[base + low * 2 + 1]);
            low += 1;
        }

        refs
    }

    #[inline]
    fn reference_field(&self, reference: u32, field: usize) -> u32 {
        let base = self.scope_words[SCOPE_H_REFERENCES_BASE] as usize;

        self.scope_words[base + reference as usize * REFERENCE_WORDS + field]
    }

    /// The scope symbol an identifier reference resolves to, or `-1`.
    fn resolved_symbol(&self, ident: u32, namespace_flag: u32) -> i64 {
        let refs = self.references_at(self.handle(ident));
        let mut fallback: i64 = -1;

        // Another block of the namespace around it may export the name.
        if !self.shared_blocks.is_empty() && !refs.is_empty() {
            let shared = self.shared_export(ident, namespace_flag);

            if shared != -1 {
                return shared;
            }
        }

        for &reference in &refs {
            let resolved = self.reference_field(reference, R_RESOLVED);

            if resolved == 0 || self.is_lib_global(resolved - 1) {
                continue;
            }

            let flags = self.reference_field(reference, R_FLAGS);

            if (flags & namespace_flag) != 0 {
                return i64::from(self.canonical[resolved as usize - 1]);
            }

            if fallback == -1 {
                fallback = i64::from(self.canonical[resolved as usize - 1]);
            }
        }

        // A type the file's own `declare global` declares has no flow to it.
        if fallback == -1
            && namespace_flag == RF_TYPE
            && !refs.is_empty()
            && self.ast.kind(ident) == N_IDENTIFIER
        {
            self.own_global(&self.ast.name(ident))
        } else {
            fallback
        }
    }

    /// Whether an identifier reference resolves to nothing — a global.
    fn is_unresolved(&self, ident: u32) -> bool {
        let refs = self.references_at(self.handle(ident));

        if refs.is_empty()
            || (!self.shared_blocks.is_empty() && self.shared_export(ident, 0) != -1)
        {
            return false;
        }

        for &reference in &refs {
            let resolved = self.reference_field(reference, R_RESOLVED);

            if resolved != 0 && !self.is_lib_global(resolved - 1) {
                return false;
            }
        }

        true
    }

    /// Whether a scope symbol is a global the `lib` option declared. A
    /// reference to one is the standard library's, exactly as an unresolved
    /// reference to a well-known name is, so both read it as unresolved.
    fn is_lib_global(&self, symbol: u32) -> bool {
        scope_symbol_field(self.scope_words, symbol, V_FLAGS) & VF_LIB_GLOBAL != 0
    }

    /// Our symbol for a name the standard library declares.
    fn lib_symbol(&mut self, name: &str) -> u32 {
        let name_id = self.builder.intern_ascii(name);

        self.builder.intern_symbol(name_id, TYO_LIB, 0, 0, 0)
    }

    /// Our symbol for a scope symbol, created on first use.
    fn symbol_for(&mut self, symbol: u32) -> u32 {
        let cached = self.type_symbol_of[symbol as usize];

        if cached != -1 {
            return cached as u32;
        }

        let name_units = scope_string(
            self.scope_words,
            scope_symbol_field(self.scope_words, symbol, V_NAME),
        );
        let mut name = self.builder.intern(&name_units);
        let mut origin = TYO_LOCAL;
        let mut specifier = 0u32;
        let mut decl = 0u32;
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);

        if scope_list_count(self.scope_words, defs_pool) > 0 {
            let def = scope_list_item(self.scope_words, defs_pool, 0);

            decl = scope_definition_field(self.scope_words, def, D_NAME);

            if scope_definition_field(self.scope_words, def, D_TYPE) == DEF_CODE_IMPORT
                && !self.is_source_phase(scope_definition_field(self.scope_words, def, D_PARENT))
            {
                let from =
                    self.import_source(scope_definition_field(self.scope_words, def, D_PARENT));

                if let Some(from) = &from {
                    origin = if from.first() == Some(&(b'.' as u16))
                        || from.first() == Some(&(b'/' as u16))
                    {
                        TYO_FILE
                    } else {
                        TYO_PACKAGE
                    };
                    specifier = self.builder.intern(from) + 1;
                }

                name = self.imported_name(
                    scope_definition_field(self.scope_words, def, D_NODE),
                    name,
                    from.as_deref(),
                );
                decl = scope_definition_field(self.scope_words, def, D_NODE);
            }
        }

        let id = self
            .builder
            .intern_symbol(name, origin, specifier, decl, symbol + 1);

        self.type_symbol_of[symbol as usize] = i64::from(id);

        id
    }

    /// Whether an import declaration is a source phase import, whose binding
    /// is the module's source object rather than any export, and so a local
    /// the analysis knows nothing about.
    fn is_source_phase(&self, handle: u32) -> bool {
        if handle == 0 {
            return false;
        }

        let node = self.node_at(handle);

        self.ast.kind(node) == N_IMPORT_DECLARATION
            && (self.ast.flags(node) & IMPORT_PHASE_MASK) >> IMPORT_PHASE_SHIFT == IMPORT_PHASE_SOURCE
    }

    /// The module specifier of an import declaration.
    fn import_source(&self, handle: u32) -> Option<Vec<u16>> {
        if handle == 0 {
            return None;
        }

        let node = self.node_at(handle);

        if self.ast.kind(node) == N_TS_IMPORT_EQUALS_DECLARATION {
            // `import x = require("m")`; `import x = A.B` names no module.
            let reference = self.ast.field(node, NODE_B);

            return if self.ast.kind(reference) == N_TS_EXTERNAL_MODULE_REFERENCE {
                Some(self.ast.literal_string(self.ast.field(reference, NODE_A)))
            } else {
                None
            };
        }

        if self.ast.kind(node) != N_IMPORT_DECLARATION {
            return None;
        }

        Some(self.ast.literal_string(self.ast.field(node, NODE_B)))
    }

    /// The name an import binding was exported under.
    fn imported_name(&mut self, handle: u32, fallback: u32, from: Option<&[u16]>) -> u32 {
        if handle == 0 {
            return fallback;
        }

        let node = self.node_at(handle);
        let kind = self.ast.kind(node);

        if kind == N_IMPORT_SPECIFIER {
            let imported = self.ast.field(node, NODE_A);
            let units = if self.ast.kind(imported) == N_LITERAL {
                self.ast.literal_string(imported)
            } else {
                self.ast.name(imported)
            };

            return self.builder.intern(&units);
        }

        // A module that ends in `export =` has that for its default.
        if kind == N_IMPORT_DEFAULT_SPECIFIER {
            return self.builder.intern_ascii(match from {
                Some(from) if (self.assigned_export(from) & ASSIGNED_DEFAULT) != 0 => EXPORT_ASSIGN,
                _ => "default",
            });
        }

        // And is that, imported whole, where it is nothing to call.
        if kind == N_IMPORT_NAMESPACE_SPECIFIER {
            if let Some(from) = from {
                if (self.assigned_export(from) & ASSIGNED_WHOLE) != 0 {
                    return self.builder.intern_ascii(EXPORT_ASSIGN);
                }
            }
        }

        // `import x = require("m")` binds what `export =` exports.
        if kind == N_TS_IMPORT_EQUALS_DECLARATION
            && self.ast.kind(self.ast.field(node, NODE_B)) == N_TS_EXTERNAL_MODULE_REFERENCE
        {
            return self.builder.intern_ascii(EXPORT_ASSIGN);
        }

        fallback
    }

    /// How a module that ends in `export =` is imported by an `import`
    /// declaration. Its default import is what it assigns, with the
    /// checker's synthetic default or without: a program that compiles
    /// reads one thing either way, unless what is assigned has a member
    /// named `default`, which is then the default. An `import *` is what
    /// it assigns too, where that is nothing called or constructed — the
    /// checker gives one of those a type of its own under
    /// `esModuleInterop`. `0` for a module with no `export =`, one with
    /// a `default` of its own, and one whose assigned value is a name
    /// whose members are not in hand.
    fn assigned_export(&self, from: &[u16]) -> u32 {
        let default: Vec<u16> = "default".encode_utf16().collect();
        let assign: Vec<u16> = EXPORT_ASSIGN.encode_utf16().collect();
        let mut found = 0;

        for types in self.parts_of(from).parts {
            if types.export_of(&default).is_some() {
                return 0;
            }

            let Some(entry) = types.export_of(&assign) else {
                continue;
            };
            let value = types.export_field(entry, EX_VALUE);
            let shape = if value < TYPE_INTRINSIC_COUNT {
                0
            } else {
                types.type_field(value, TY_SHAPE)
            };

            if found != 0
                || (shape & TYS_REFERENCE) != 0
                || (value >= TYPE_INTRINSIC_COUNT && types.member_of(value, &default).is_some())
            {
                return 0;
            }

            found = if value >= TYPE_INTRINSIC_COUNT
                && (shape & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED | TYS_CALLABLE)) == 0
            {
                ASSIGNED_DEFAULT | ASSIGNED_WHOLE
            } else {
                ASSIGNED_DEFAULT
            };
        }

        found
    }

    /// The node a handle names.
    #[inline]
    fn node_at(&self, handle: u32) -> u32 {
        (handle as usize / 4 - self.ast.nodes_base) as u32 / self.ast.node_words as u32
    }

    //-------------------------------------------------------------------------
    // Type construction helpers
    //-------------------------------------------------------------------------

    /// A record for a construct this analysis does not model.
    fn deferred(&mut self, node: u32) -> u32 {
        let handle = self.handle(node);

        self.builder
            .add_type(TYF_UNKNOWN, TYS_DEFERRED, 0, 0, 0, 0, 0, handle)
    }

    /// An `Array<element>` reference, or a `ReadonlyArray<element>` one.
    fn array_type(&mut self, element: u32, node: u32, readonly: bool) -> u32 {
        let symbol = self.lib_symbol(if readonly { "ReadonlyArray" } else { "Array" });
        let pool = self.builder.pool_list(&[element]);
        let handle = self.handle(node);

        self.builder.add_type(
            TYF_OBJECT,
            if readonly {
                TYS_REFERENCE | TYS_ARRAY | TYS_READONLY
            } else {
                TYS_REFERENCE | TYS_ARRAY
            },
            symbol + 1,
            pool,
            0,
            0,
            0,
            handle,
        )
    }

    /// A `Promise<value>` reference.
    fn promise_type(&mut self, value: u32, node: u32) -> u32 {
        let symbol = self.lib_symbol("Promise");
        let pool = self.builder.pool_list(&[value]);
        let handle = self.handle(node);

        self.builder
            .add_type(TYF_OBJECT, TYS_REFERENCE, symbol + 1, pool, 0, 0, 0, handle)
    }

    /// A union of already-built types.
    fn union(&mut self, ids: &[u32], node: u32) -> u32 {
        let mut flat: Vec<u32> = Vec::new();

        // A name for a local alias is read as what it names. Three words
        // for each named union: the name, and its run in `flat`.
        let mut groups: Vec<u32> = Vec::new();

        for &id in ids {
            self.spread(id, &mut flat, &mut groups, INTERSECTION_NAME_DEPTH);
        }

        let mut distinct: Vec<u32> = Vec::new();

        // Which literal flags a primitive keyword in the union makes
        // redundant.
        let mut covered: u32 = 0;
        let mut unknown = false;

        for &id in &flat {
            // `any` absorbs every other constituent, `unknown` included.
            if id == TYPE_ANY {
                return TYPE_ANY;
            }

            // `never` has no value to add.
            if id == TYPE_NEVER || distinct.contains(&id) {
                continue;
            }

            distinct.push(id);

            match id {
                TYPE_UNKNOWN => unknown = true,
                TYPE_STRING => covered |= TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL,
                TYPE_NUMBER => covered |= TYF_NUMBER_LITERAL,
                TYPE_BIGINT => covered |= TYF_BIGINT_LITERAL,
                TYPE_BOOLEAN => covered |= TYF_BOOLEAN_LITERAL,
                _ => {}
            }
        }

        // `unknown` absorbs everything but `any`.
        if unknown {
            return TYPE_UNKNOWN;
        }

        if !self.templates.is_empty() {
            self.drop_matched(&mut distinct);
        }

        // The checker's literal reduction: a plain literal is dropped when
        // the union also holds the primitive it belongs to. The flags word
        // has to be one covered literal bit and nothing else — an
        // intersection carrying its constituents' bits is not a plain
        // literal. An enum member is a literal of its base too, unless its
        // value is computed, and an enum gives way to the members the
        // primitive does not cover.
        let unique: Vec<u32> = if covered == 0 {
            distinct
        } else {
            let mut kept: Vec<u32> = Vec::with_capacity(distinct.len());

            for id in distinct {
                let flags = self.builder.type_field(id, TY_FLAGS);

                if (flags & covered) != 0 && (flags & !covered) == 0 {
                    continue;
                }

                match self.enum_remainder(id, covered) {
                    None => {
                        if !kept.contains(&id) {
                            kept.push(id);
                        }
                    }
                    Some(left) => {
                        for member in left {
                            if !kept.contains(&member) {
                                kept.push(member);
                            }
                        }
                    }
                }
            }

            kept
        };

        let unique = Self::drop_equal_numbers(self.builder, unique);
        let unique = if groups.is_empty() {
            unique
        } else {
            Self::regroup(unique, &flat, &groups)
        };
        let builder = &mut self.builder;

        if unique.is_empty() {
            return TYPE_NEVER;
        }

        if unique.len() == 1 {
            return unique[0];
        }

        let mut flags = TYF_UNION;

        for &id in &unique {
            flags |= builder.type_field(id, TY_FLAGS);
        }

        let pool = builder.pool_list(&unique);
        let handle = if node == 0 { 0 } else { self.ast.handle_of(node) };

        self.builder
            .add_type(flags, 0, 0, pool, 0, 0, 0, handle)
    }

    /// An intersection of already-built types, reduced the way the checker
    /// reduces one. An intersection nested in it is flattened into it;
    /// `never` makes the whole `never` and `any` makes it `any`; `unknown`
    /// adds nothing and is dropped; and what is left is distributed over its
    /// unions and reduced (`distribute()`).
    ///
    /// The flags of a record left an intersection are the OR of its
    /// constituents', but never `TYF_UNION`, which a union constituent
    /// carries: `(A | B) & C` left as written is an intersection, and a
    /// reader that tests the union bit first would walk its two parts as
    /// alternatives. `keep_empty` is whether `{}` stays beside a
    /// primitive, as it does in the type written `string & {}`.
    fn intersection(&mut self, written: &[u32], node: u32, keep_empty: bool) -> u32 {
        let mut parts: Vec<u32> = Vec::with_capacity(written.len());
        let mut any = false;

        for &id in written {
            let flags = self.builder.type_field(id, TY_FLAGS);

            if (flags & TYF_INTERSECTION) == 0 || (flags & TYF_UNION) != 0 {
                parts.push(id);
                continue;
            }

            let pool = self.builder.type_field(id, TY_DATA0);
            let count = self.builder.pool_count(pool);

            for j in 0..count {
                parts.push(self.builder.pool_item(pool, j));
            }
        }

        let mut known: Vec<u32> = Vec::with_capacity(parts.len());

        for &part in &parts {
            match part {
                TYPE_NEVER => return TYPE_NEVER,
                TYPE_ANY => any = true,
                TYPE_UNKNOWN => {}
                _ => known.push(part),
            }
        }

        if any {
            return TYPE_ANY;
        }

        if known.is_empty() {
            return TYPE_UNKNOWN;
        }

        if known.len() == 1 {
            return known[0];
        }

        let distributed = self.distribute(&known, node, keep_empty);

        if distributed != TYPE_NONE {
            return distributed;
        }

        let mut flags = TYF_INTERSECTION;

        for &id in &known {
            flags |= self.builder.type_field(id, TY_FLAGS) & !TYF_UNION;
        }

        let pool = self.builder.pool_list(&known);
        let handle = if node == 0 { 0 } else { self.handle(node) };

        self.builder.add_type(flags, 0, 0, pool, 0, 0, 0, handle)
    }

    /// Whether an intersection is one of the forms the checker leaves its
    /// `{}` in: exactly two types written, one of them the literal `{}`
    /// and the other `string`, `number`, `bigint`, or a template literal
    /// type — `string & {}`, the idiom for a string that is not widened
    /// away. The other type may be named through an alias; the `{}` may not.
    fn keeps_empty_object(&self, list: u32, parts: &[u32]) -> bool {
        if parts.len() != 2 {
            return false;
        }

        let ast = self.ast;
        let mut other = TYPE_NONE;

        for i in 0..2u32 {
            let item = ast.raw_list_item(list, i);

            if ast.kind(item) == N_TS_TYPE_LITERAL
                && ast.raw_list_size(ast.field(item, NODE_A)) == 0
            {
                other = parts[1 - i as usize];
                break;
            }
        }

        if other == TYPE_NONE {
            return false;
        }

        let other = self.aliased_type(other);

        other == TYPE_STRING
            || other == TYPE_NUMBER
            || other == TYPE_BIGINT
            || self.builder.type_field(other, TY_FLAGS) == TYF_TEMPLATE_LITERAL
    }

    /// An intersection distributed the way the checker distributes it over
    /// the unions among its constituents: `(A | B) & C` is the union of
    /// `A & C` and `B & C`, each alternative then reduced. With no union
    /// among them there is one alternative, the intersection itself, reduced
    /// the same way: `"a" & {}` is `"a"`.
    ///
    /// The alternatives multiply, so past `INTERSECTION_ALTERNATIVES` the
    /// intersection is left as written — `TYPE_NONE` here — which claims
    /// less and is never wrong. So is one holding a type that is not
    /// evaluated, whose record carries the unknown flag.
    fn distribute(&mut self, parts: &[u32], node: u32, keep_empty: bool) -> u32 {
        let mut choices: Vec<Vec<u32>> = Vec::with_capacity(parts.len());
        let mut total: usize = 1;

        for &part in parts {
            let mut choice: Vec<u32> = Vec::new();

            if !self.alternatives_of(part, INTERSECTION_NAME_DEPTH, &mut choice) {
                return TYPE_NONE;
            }

            total *= choice.len();

            if total > INTERSECTION_ALTERNATIVES {
                return TYPE_NONE;
            }

            choices.push(choice);
        }

        let mut alternatives: Vec<u32> = Vec::new();

        // The one alternative of an intersection with no union is its record.
        let handle = if total == 1 && node != 0 {
            self.handle(node)
        } else {
            0
        };

        // The constituent sets already written, each sorted.
        let mut written: Vec<Vec<u32>> = Vec::new();

        // The checker's order: the first union's constituents vary fastest.
        for n in 0..total {
            let mut picked: Vec<u32> = Vec::with_capacity(choices.len());
            let mut rest = n;

            for choice in &choices {
                picked.push(choice[rest % choice.len()]);
                rest /= choice.len();
            }

            let reduced = match self.reduce_intersection(&picked, keep_empty) {
                Some(reduced) => reduced,
                None => continue,
            };

            if reduced.len() == 1 {
                alternatives.push(reduced[0]);
                continue;
            }

            // `A & B` and `B & A` are one type, written once.
            let mut key = reduced.clone();

            key.sort_unstable();

            if written.contains(&key) {
                continue;
            }

            written.push(key);

            let mut flags = TYF_INTERSECTION;

            for &id in &reduced {
                flags |= self.builder.type_field(id, TY_FLAGS) & !TYF_UNION;
            }

            let pool = self.builder.pool_list(&reduced);

            alternatives.push(self.builder.add_type(flags, 0, 0, pool, 0, 0, 0, handle));
        }

        self.collapse_enums(&mut alternatives);

        self.union(&alternatives, node)
    }

    /// Puts an enum back where a distributed intersection left every one of
    /// its members: all of an enum's members are the enum, and the checker
    /// names it so.
    fn collapse_enums(&mut self, ids: &mut Vec<u32>) {
        let mut i = 0;

        while i < ids.len() {
            let id = ids[i];
            let flags = self.builder.type_field(id, TY_FLAGS);

            i += 1;

            if (flags & TYF_ENUM_LITERAL) == 0 || (flags & (TYF_UNION | TYF_INTERSECTION)) != 0 {
                continue;
            }

            let symbol = self.builder.type_field(id, TY_SYMBOL);

            // Only an enum a reference can name is put back.
            if self.builder.symbol_field(symbol - 1, SY_TARGET) == 0 {
                continue;
            }

            let owner = self.builder.type_field(id, TY_DATA1);
            let first = self.builder.type_field(owner, TY_MEMBER_FIRST);
            let count = self.builder.type_field(owner, TY_MEMBER_COUNT);
            let complete =
                (0..count).all(|m| ids.contains(&self.builder.member_field(first + m, TM_TYPE)));

            if !complete {
                continue;
            }

            let at = i - 1;
            let mut j = ids.len() - 1;

            while j > at {
                let other = self.builder.type_field(ids[j], TY_FLAGS);

                if (other & TYF_ENUM_LITERAL) != 0
                    && (other & (TYF_UNION | TYF_INTERSECTION)) == 0
                    && self.builder.type_field(ids[j], TY_DATA1) == owner
                {
                    ids.remove(j);
                }

                j -= 1;
            }

            ids[at] = self
                .builder
                .intern_type(TYF_OBJECT, TYS_REFERENCE, symbol, 0, 0);
        }
    }

    /// The enum a type is: an enum type itself, or a bare reference to one.
    /// `TYPE_NONE` for anything else.
    fn enum_behind(&mut self, id: u32) -> u32 {
        if (self.builder.type_field(id, TY_FLAGS) & TYF_ENUM) != 0 {
            return id;
        }

        if self.builder.type_field(id, TY_SHAPE) != TYS_REFERENCE
            || self.builder.type_field(id, TY_DATA0) != 0
        {
            return TYPE_NONE;
        }

        // A bare reference: every one this walk writes carries a symbol.
        let symbol = self.builder.type_field(id, TY_SYMBOL);
        let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

        if target == 0 {
            TYPE_NONE
        } else {
            self.enum_of(target - 1)
        }
    }

    /// The alternatives one constituent of an intersection stands for: a
    /// union's constituents, whether the union is written in place or behind
    /// a name that is an alias of one; the members of an enum that mixes
    /// strings and numbers; and otherwise the constituent alone.
    /// `false` when the constituent holds `any` or `unknown`.
    fn alternatives_of(&mut self, id: u32, depth: u32, into: &mut Vec<u32>) -> bool {
        let flags = self.builder.type_field(id, TY_FLAGS);

        if (flags & (TYF_ANY | TYF_UNKNOWN)) != 0 {
            return false;
        }

        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(id, TY_DATA0);
            let count = self.builder.pool_count(pool);

            for i in 0..count {
                let item = self.builder.pool_item(pool, i);

                if !self.alternatives_of(item, depth, into) {
                    return false;
                }
            }

            return true;
        }

        let behind = if depth == 0 {
            TYPE_NONE
        } else {
            self.union_behind(id)
        };

        if behind != TYPE_NONE {
            return self.alternatives_of(behind, depth - 1, into);
        }

        let applied = if depth == 0 {
            None
        } else {
            self.applied_alias(id)
        };

        if let Some(parts) = applied {
            for part in parts {
                if !self.alternatives_of(part, depth - 1, into) {
                    return false;
                }
            }

            return true;
        }

        if let Some(members) = self.mixed_enum_members(id) {
            for member in members {
                if !into.contains(&member) {
                    into.push(member);
                }
            }

            return true;
        }

        if !into.contains(&id) {
            into.push(id);
        }

        true
    }

    /// The members of an enum that mixes strings and numbers, or stated
    /// values and computed ones, which an intersection has to take one by
    /// one: `M & number` is the numeric members and none of the others, and
    /// a computed member keeps `number` beside it where a stated one does
    /// not. `None` for anything else — an enum whose members share a base
    /// and are all stated is reduced whole, and one with a member a name
    /// from elsewhere initializes is not read at all.
    fn mixed_enum_members(&mut self, id: u32) -> Option<Vec<u32>> {
        let mut enum_type = TYPE_NONE;

        if (self.builder.type_field(id, TY_FLAGS) & TYF_ENUM) != 0 {
            enum_type = id;
        } else if self.builder.type_field(id, TY_SHAPE) == TYS_REFERENCE
            && self.builder.type_field(id, TY_DATA0) == 0
        {
            // A bare reference: every one this walk writes carries a symbol.
            let symbol = self.builder.type_field(id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target != 0 {
                enum_type = self.enum_of(target - 1);
            }
        }

        if enum_type == TYPE_NONE {
            return None;
        }

        let first = self.builder.type_field(enum_type, TY_MEMBER_FIRST);
        let count = self.builder.type_field(enum_type, TY_MEMBER_COUNT);
        let mut members: Vec<u32> = Vec::with_capacity(count as usize);
        let mut mixed = false;

        for i in 0..count {
            let member = self.builder.member_field(first + i, TM_TYPE);

            if self.unknown_enum_members.contains(&member) {
                return None;
            }

            if self.computed_enum_members.contains(&member)
                || (i > 0
                    && self.builder.type_field(member, TY_FLAGS)
                        != self.builder.type_field(members[0], TY_FLAGS))
            {
                mixed = true;
            }

            members.push(member);
        }

        if mixed {
            Some(members)
        } else {
            None
        }
    }

    /// The constituents a reference to a generic alias stands for, each type
    /// argument written where the alias's union names the parameter:
    /// `G<string>` with `type G<T> = T | null` is `string` and `null`. A
    /// parameter left without an argument takes its default.
    ///
    /// Only a parameter that is a constituent of its own is replaced. Type
    /// arguments are not substituted into a type, so a union that holds a
    /// parameter any deeper — `T[] | null` — is not read this way, and
    /// neither is one holding anything not plainly free of them. `None`
    /// when the type is no such reference, or the alias cannot be read.
    fn applied_alias(&mut self, id: u32) -> Option<Vec<u32>> {
        let args = self.builder.type_field(id, TY_DATA0);

        if self.builder.type_field(id, TY_SHAPE) != TYS_REFERENCE {
            return None;
        }

        // Every reference this walk writes carries a symbol.
        let symbol = self.builder.type_field(id, TY_SYMBOL);
        let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

        if target == 0 {
            return None;
        }

        let declared = self.declared_ahead(target - 1);

        if declared == TYPE_NONE {
            return None;
        }

        let parameters = self.alias_parameters(target - 1);

        if parameters.is_empty() {
            return None;
        }

        let flags = self.builder.type_field(declared, TY_FLAGS);
        let mut parts: Vec<u32> = Vec::new();

        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(declared, TY_DATA0);
            let count = self.builder.pool_count(pool);

            for i in 0..count {
                parts.push(self.builder.pool_item(pool, i));
            }
        } else if parameters.contains(&declared) {
            // `type Id<T> = T`.
            parts.push(declared);
        } else {
            return None;
        }

        // Written bare, every parameter takes its default.
        let given = if args == 0 {
            0
        } else {
            self.builder.pool_count(args) as usize
        };

        // What stands in each parameter's place: its argument or default.
        let mut values: Vec<u32> = Vec::with_capacity(parameters.len());

        for i in 0..parameters.len() {
            let mut value = if i < given {
                self.builder.pool_item(args, i as u32)
            } else {
                self.builder.type_field(parameters[i], TY_DATA1)
            };

            if i >= given {
                // A default may name a parameter before it: `U = T`.
                if let Some(earlier) = parameters.iter().position(|&p| p == value) {
                    value = if earlier < i {
                        values[earlier]
                    } else {
                        TYPE_NONE
                    };
                } else if value != TYPE_NONE && !self.is_closed_type(value) {
                    value = TYPE_NONE;
                }
            }

            values.push(value);
        }

        for part in parts.iter_mut() {
            if let Some(at) = parameters.iter().position(|&p| p == *part) {
                if values[at] == TYPE_NONE {
                    return None;
                }

                *part = values[at];
            } else if !self.is_closed_type(*part) {
                return None;
            }
        }

        Some(parts)
    }

    /// The type parameters a local type alias declares, in order; empty
    /// when the symbol is no generic alias.
    fn alias_parameters(&self, symbol: u32) -> Vec<u32> {
        if let Some(imported) = self.imported_aliases.get(&symbol) {
            return imported.clone();
        }

        let ast = self.ast;
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);

            if scope_definition_field(self.scope_words, def, D_TYPE) != DEF_CODE_TYPE {
                continue;
            }

            let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));

            if ast.kind(node) != N_TS_TYPE_ALIAS_DECLARATION {
                continue;
            }

            return self.parameter_types(ast.field(node, NODE_C));
        }

        Vec::new()
    }

    /// Whether a type plainly mentions no type parameter: a keyword, a
    /// literal, an enum or one of its members, or a name with no type
    /// arguments. Anything with a structure of its own — an object, an
    /// array, a function, a reference with arguments — could hold one.
    fn is_closed_type(&self, id: u32) -> bool {
        if id < TYPE_INTRINSIC_COUNT {
            return true;
        }

        let flags = self.builder.type_field(id, TY_FLAGS);

        if flags == TYF_STRING_LITERAL
            || flags == TYF_NUMBER_LITERAL
            || flags == TYF_BIGINT_LITERAL
            || (flags & (TYF_ENUM | TYF_ENUM_LITERAL)) != 0
        {
            return true;
        }

        flags == TYF_OBJECT
            && self.builder.type_field(id, TY_SHAPE) == TYS_REFERENCE
            && self.builder.type_field(id, TY_DATA0) == 0
    }

    /// The union, or the further name, that a bare reference to a local type
    /// alias stands for; `TYPE_NONE` for anything else. A generic alias is
    /// read by `applied_alias()` instead.
    fn spread(&mut self, id: u32, flat: &mut Vec<u32>, groups: &mut Vec<u32>, depth: u32) {
        let behind = if depth == 0 {
            TYPE_NONE
        } else {
            self.behind_name(id)
        };
        let type_id = if behind == TYPE_NONE { id } else { behind };

        if (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) == 0 {
            flat.push(type_id);

            return;
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let start = flat.len() as u32;

        for i in 0..count {
            let item = self.builder.pool_item(pool, i);

            self.spread(item, flat, groups, depth.saturating_sub(1));
        }

        if type_id != id {
            groups.push(id);
            groups.push(start);
            groups.push(flat.len() as u32);
        }
    }

    /// What a union reads a bare name for a local alias as: the literal,
    /// the keyword, the template literal type, or the union the alias is
    /// declared as, through any further such name. `TYPE_NONE` for a type
    /// that is no such name, and for a name for anything else.
    fn behind_name(&mut self, id: u32) -> u32 {
        let mut type_id = id;

        for _ in 0..INTERSECTION_NAME_DEPTH {
            if type_id < TYPE_INTRINSIC_COUNT
                || self.builder.type_field(type_id, TY_SHAPE) != TYS_REFERENCE
                || self.builder.type_field(type_id, TY_DATA0) != 0
            {
                break;
            }

            // Every reference this walk writes carries a symbol.
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target == 0 {
                return TYPE_NONE;
            }

            let declared = self.declared_ahead(target - 1);

            // A generic alias's type may hold its parameters.
            if declared == TYPE_NONE || !self.alias_parameters(target - 1).is_empty() {
                return TYPE_NONE;
            }

            type_id = declared;
        }

        if type_id == id {
            return TYPE_NONE;
        }

        if type_id < TYPE_INTRINSIC_COUNT {
            return type_id;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        if self.builder.type_field(type_id, TY_SHAPE) != 0 {
            return TYPE_NONE;
        }

        if (flags & TYF_UNION) != 0
            || flags == TYF_STRING_LITERAL
            || flags == TYF_NUMBER_LITERAL
            || flags == TYF_BIGINT_LITERAL
            || flags == TYF_TEMPLATE_LITERAL
        {
            type_id
        } else {
            TYPE_NONE
        }
    }

    /// Writes a reduced union's constituents back as the names they were
    /// spread from: a named union every constituent of which is left takes
    /// their place, the widest such name first.
    fn regroup(unique: Vec<u32>, flat: &[u32], groups: &[u32]) -> Vec<u32> {
        let mut whole: Vec<usize> = Vec::new();

        for g in (0..groups.len()).step_by(3) {
            let start = groups[g + 1] as usize;
            let end = groups[g + 2] as usize;

            if end > start && flat[start..end].iter().all(|id| unique.contains(id)) {
                whole.push(g);
            }
        }

        if whole.is_empty() {
            return unique;
        }

        let mut result: Vec<u32> = Vec::with_capacity(unique.len());

        for &id in &unique {
            let mut put = id;
            let mut span = 0;

            for &g in &whole {
                let start = groups[g + 1] as usize;
                let end = groups[g + 2] as usize;

                if end - start > span && flat[start..end].contains(&id) {
                    put = groups[g];
                    span = end - start;
                }
            }

            if !result.contains(&put) {
                result.push(put);
            }
        }

        result
    }

    fn union_behind(&mut self, id: u32) -> u32 {
        if self.builder.type_field(id, TY_SHAPE) != TYS_REFERENCE
            || self.builder.type_field(id, TY_DATA0) != 0
        {
            return TYPE_NONE;
        }

        // Every reference this walk writes carries a symbol.
        let symbol = self.builder.type_field(id, TY_SYMBOL);
        let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

        if target == 0 {
            return TYPE_NONE;
        }

        let declared = self.declared_ahead(target - 1);

        // A generic alias's union may hold its parameters.
        if declared == TYPE_NONE || !self.alias_parameters(target - 1).is_empty() {
            return TYPE_NONE;
        }

        if (self.builder.type_field(declared, TY_FLAGS) & TYF_UNION) != 0
            || (self.builder.type_field(declared, TY_SHAPE) == TYS_REFERENCE
                && self.builder.type_field(declared, TY_DATA0) == 0)
        {
            declared
        } else {
            TYPE_NONE
        }
    }

    /// One alternative of a distributed intersection, reduced the way the
    /// checker reduces it; `None` when the alternative is `never`. Only
    /// what the constituents themselves settle is reduced: two different
    /// primitives, or two different literals of one, have no value in
    /// common; a literal narrows the primitive it belongs to; `null` and
    /// `undefined` are no object; and `{}` adds nothing to a primitive or an
    /// object. The `object` keyword is kept beside an object, as the checker
    /// keeps it. A name is reduced by what it declares, where that is
    /// already known, and otherwise left standing beside whatever it is
    /// intersected with.
    fn reduce_intersection(&mut self, ids: &[u32], keep_empty: bool) -> Option<Vec<u32>> {
        let mut kept: Vec<u32> = Vec::with_capacity(ids.len());
        let mut kinds: Vec<u32> = Vec::with_capacity(ids.len());
        let mut base = 0;
        let mut narrowed = false;
        let mut has_keyword = false;
        let mut has_empty = false;
        let mut has_object = false;
        let mut has_non_primitive = false;

        'ids: for &id in ids {
            if id == TYPE_NEVER {
                return None;
            }

            if kept.contains(&id) {
                continue;
            }

            let kind = self.intersection_kind(id, INTERSECTION_NAME_DEPTH);
            let its_base = kind >> IK_BASE_SHIFT;

            if its_base != 0 {
                // Two different primitives share no value.
                if base != 0 && base != its_base {
                    return None;
                }

                base = its_base;
            }

            match kind & IK_MASK {
                IK_UNIT => {
                    for j in 0..kept.len() {
                        // No literal is an enum member, whatever its value.
                        if (kinds[j] & IK_MASK) == IK_MEMBER || (kinds[j] & IK_MASK) == IK_ENUM {
                            return None;
                        }

                        if (kinds[j] & IK_MASK) == IK_UNIT {
                            match self.same_unit(kept[j], id) {
                                UNIT_DIFFERENT => return None,

                                // A second spelling of a value already kept.
                                UNIT_SAME => continue 'ids,
                                _ => {}
                            }
                        }
                    }

                    narrowed = true;
                }
                IK_MEMBER => {
                    let owner = self.builder.type_field(id, TY_DATA1);

                    for j in 0..kept.len() {
                        let other = kinds[j] & IK_MASK;

                        if other == IK_UNIT {
                            return None;
                        }

                        if other == IK_MEMBER {
                            // Members of two enums share no value, and
                            // neither do two of one enum whose values are
                            // both known: with one value they would be one
                            // type.
                            if self.builder.type_field(kept[j], TY_DATA1) != owner
                                || (self.enum_member_values.contains_key(&kept[j])
                                    && self.enum_member_values.contains_key(&id))
                            {
                                return None;
                            }
                        } else if other == IK_ENUM {
                            if self.enum_behind(kept[j]) != owner {
                                return None;
                            }

                            // The member narrows its own enum.
                            kinds[j] = IK_DROPPED;
                        }
                    }

                    narrowed = true;
                }
                IK_ENUM => {
                    let owner = self.enum_behind(id);

                    for j in 0..kept.len() {
                        let other = kinds[j] & IK_MASK;

                        if other == IK_UNIT {
                            return None;
                        }

                        if other != IK_MEMBER && other != IK_ENUM {
                            continue;
                        }

                        let its_owner = if other == IK_MEMBER {
                            self.builder.type_field(kept[j], TY_DATA1)
                        } else {
                            self.enum_behind(kept[j])
                        };

                        if its_owner != owner {
                            return None;
                        }

                        // One of its members, or the enum under another name.
                        continue 'ids;
                    }

                    narrowed = true;
                }
                IK_KEYWORD => {
                    // A second name for a primitive already kept.
                    if has_keyword {
                        continue 'ids;
                    }

                    has_keyword = true;
                }
                IK_NARROW => narrowed = true,
                IK_EMPTY => {
                    // A second `{}` beside one already kept.
                    if has_empty {
                        continue 'ids;
                    }

                    has_empty = true;
                }
                IK_OBJECT => has_object = true,
                IK_NON_PRIMITIVE => has_non_primitive = true,
                _ => {}
            }

            kept.push(id);
            kinds.push(kind);
        }

        // A string literal beside a template literal type is the literal
        // when the template matches it, and nothing when it does not.
        if base == IB_STRING && !self.templates.is_empty() {
            for i in 0..kept.len() {
                let literal = self.aliased_type(kept[i]);

                if (kinds[i] & IK_MASK) != IK_UNIT
                    || self.builder.type_field(literal, TY_FLAGS) != TYF_STRING_LITERAL
                {
                    continue;
                }

                let text = self
                    .builder
                    .string_at(self.builder.type_field(literal, TY_DATA0))
                    .to_vec();

                for j in 0..kept.len() {
                    let template = self.aliased_type(kept[j]);

                    if (kinds[j] & IK_MASK) != IK_NARROW
                        || self.builder.type_field(template, TY_FLAGS) != TYF_TEMPLATE_LITERAL
                    {
                        continue;
                    }

                    match self.template_match(template, &text) {
                        UNIT_DIFFERENT => return None,
                        UNIT_SAME => kinds[j] = IK_DROPPED,
                        _ => {}
                    }
                }
            }
        }

        if base != 0 {
            let nullish = base == IB_NULL || base == IB_UNDEFINED;

            // A primitive is no object, and a nullish one not even `{}`.
            if has_non_primitive || (nullish && (has_empty || has_object)) {
                return None;
            }
        }

        let mut reduced: Vec<u32> = Vec::with_capacity(kept.len());

        for i in 0..kept.len() {
            let kind = kinds[i] & IK_MASK;

            // `string & "a"` is `"a"`, and `{}` adds nothing to a primitive
            // or to an object.
            if kind == IK_DROPPED
                || (kind == IK_KEYWORD && narrowed)
                || (kind == IK_EMPTY
                    && !keep_empty
                    && (base != 0 || has_object || has_non_primitive))
            {
                continue;
            }

            reduced.push(kept[i]);
        }

        Some(reduced)
    }

    /// What a constituent of an intersection is, for reducing it: one of the
    /// `IK_*` kinds, with an `IB_*` base above `IK_BASE_SHIFT` for a
    /// primitive.
    fn intersection_kind(&mut self, id: u32, depth: u32) -> u32 {
        match id {
            TYPE_STRING => return IK_KEYWORD | (IB_STRING << IK_BASE_SHIFT),
            TYPE_NUMBER => return IK_KEYWORD | (IB_NUMBER << IK_BASE_SHIFT),
            TYPE_BIGINT => return IK_KEYWORD | (IB_BIGINT << IK_BASE_SHIFT),
            TYPE_BOOLEAN => return IK_KEYWORD | (IB_BOOLEAN << IK_BASE_SHIFT),
            TYPE_SYMBOL => return IK_KEYWORD | (IB_SYMBOL << IK_BASE_SHIFT),
            TYPE_TRUE | TYPE_FALSE => return IK_UNIT | (IB_BOOLEAN << IK_BASE_SHIFT),
            TYPE_NULL => return IK_UNIT | (IB_NULL << IK_BASE_SHIFT),
            TYPE_UNDEFINED => return IK_UNIT | (IB_UNDEFINED << IK_BASE_SHIFT),
            TYPE_OBJECT => return IK_NON_PRIMITIVE,
            _ => {}
        }

        // `void` and the rest: nothing is reduced against them.
        if id < TYPE_INTRINSIC_COUNT {
            return IK_OPAQUE;
        }

        let flags = self.builder.type_field(id, TY_FLAGS);

        if flags == TYF_STRING_LITERAL {
            return IK_UNIT | (IB_STRING << IK_BASE_SHIFT);
        }

        if flags == TYF_NUMBER_LITERAL {
            return IK_UNIT | (IB_NUMBER << IK_BASE_SHIFT);
        }

        if flags == TYF_BIGINT_LITERAL {
            return IK_UNIT | (IB_BIGINT << IK_BASE_SHIFT);
        }

        if flags == TYF_TEMPLATE_LITERAL {
            return IK_NARROW | (IB_STRING << IK_BASE_SHIFT);
        }

        if flags == (TYF_STRING_LITERAL | TYF_ENUM_LITERAL) {
            return IK_MEMBER | (IB_STRING << IK_BASE_SHIFT);
        }

        if flags == (TYF_NUMBER_LITERAL | TYF_ENUM_LITERAL) {
            // A member a name from elsewhere initializes may be a string.
            if self.unknown_enum_members.contains(&id) {
                return IK_OPAQUE;
            }

            // A computed member is a number the checker cannot name: it
            // shares no value with a string, and `number` stays beside it
            // rather than giving way to it.
            return if self.computed_enum_members.contains(&id) {
                IK_OPAQUE | (IB_NUMBER << IK_BASE_SHIFT)
            } else {
                IK_MEMBER | (IB_NUMBER << IK_BASE_SHIFT)
            };
        }

        if flags != TYF_OBJECT {
            return IK_OPAQUE;
        }

        let shape = self.builder.type_field(id, TY_SHAPE);

        if (shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) != 0 {
            return IK_OPAQUE;
        }

        if (shape & TYS_REFERENCE) != 0 {
            return if (shape & TYS_ARRAY) != 0 {
                IK_OBJECT
            } else {
                self.named_kind(id, depth)
            };
        }

        if (shape
            & (TYS_CLASS
                | TYS_INTERFACE
                | TYS_TUPLE
                | TYS_FUNCTION
                | TYS_CONSTRUCTOR
                | TYS_OVERLOADED
                | TYS_CALLABLE))
            != 0
        {
            return IK_OBJECT;
        }

        if (shape & TYS_ANONYMOUS) == 0 {
            return IK_OPAQUE;
        }

        if shape == TYS_ANONYMOUS && self.builder.type_field(id, TY_MEMBER_COUNT) == 0 {
            IK_EMPTY
        } else {
            IK_OBJECT
        }
    }

    /// What a reference to a local name is, for reducing an intersection: an
    /// interface or a class is an object, an enum is narrower than the base
    /// its members share, and an alias is whatever it is an alias of.
    ///
    /// The reference stays the constituent, and a name for one value is
    /// compared by that value all the same. A name declared further down the file
    /// than the intersection is read all the same: an alias and an enum are
    /// declared on the spot, and an interface or a class is known for an
    /// object from the scope analysis.
    fn named_kind(&mut self, id: u32, depth: u32) -> u32 {
        // Every reference this walk writes carries a symbol.
        let symbol = self.builder.type_field(id, TY_SYMBOL);
        let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

        if target == 0 || depth == 0 {
            return IK_OPAQUE;
        }

        let enum_type = self.enum_of(target - 1);

        if enum_type != TYPE_NONE {
            let first = self.builder.type_field(enum_type, TY_MEMBER_FIRST);
            let count = self.builder.type_field(enum_type, TY_MEMBER_COUNT);
            let mut kind = IK_OPAQUE;

            for i in 0..count {
                let member_type = self.builder.member_field(first + i, TM_TYPE);
                let member = self.intersection_kind(member_type, depth - 1);

                // A computed member, or one of another base than the rest.
                if (member & IK_MASK) != IK_MEMBER || (i > 0 && member != kind) {
                    return IK_OPAQUE;
                }

                kind = member;
            }

            return if kind == IK_OPAQUE {
                IK_OPAQUE
            } else {
                IK_ENUM | ((kind >> IK_BASE_SHIFT) << IK_BASE_SHIFT)
            };
        }

        let declared = self.declared_ahead(target - 1);

        if declared == TYPE_NONE {
            return if self.declares_object(target - 1) {
                IK_OBJECT
            } else {
                IK_OPAQUE
            };
        }

        self.intersection_kind(declared, depth - 1)
    }

    /// The type a chain of bare references to local aliases ends at, for
    /// comparing a name for one literal — `type L = "a"` — by its value.
    fn aliased_type(&self, id: u32) -> u32 {
        let mut id = id;

        for _ in 0..INTERSECTION_NAME_DEPTH {
            if id < TYPE_INTRINSIC_COUNT
                || self.builder.type_field(id, TY_SHAPE) != TYS_REFERENCE
            {
                break;
            }

            // With arguments, only a generic alias is read through.
            if self.builder.type_field(id, TY_DATA0) != 0 {
                let applied = self.builder.type_field(id, TY_DATA1);

                if applied == TYPE_NONE {
                    break;
                }

                id = applied;
                continue;
            }

            // Every reference this walk writes carries a symbol.
            let symbol = self.builder.type_field(id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);
            let declared = if target == 0 {
                TYPE_NONE
            } else {
                self.builder.declared_type(target - 1)
            };

            if declared == TYPE_NONE {
                break;
            }

            id = declared;
        }

        id
    }

    /// Whether two literal types of one primitive are one value, each read
    /// through any name it is written as. Two IDs that differ settle it for a
    /// string or a boolean; a number or a bigint may be one value spelled
    /// twice, and a spelling that is not one literal is `UNIT_UNKNOWN`.
    fn same_unit(&self, a: u32, b: u32) -> u32 {
        let a = self.aliased_type(a);
        let b = self.aliased_type(b);

        if a == b {
            return UNIT_SAME;
        }

        let builder = &self.builder;
        let flags = builder.type_field(a, TY_FLAGS);
        let left = builder.string_at(builder.type_field(a, TY_DATA0));
        let right = builder.string_at(builder.type_field(b, TY_DATA0));

        if flags == TYF_NUMBER_LITERAL {
            let left = numeric_literal_value(left);
            let right = numeric_literal_value(right);

            return if left.is_nan() || right.is_nan() {
                UNIT_UNKNOWN
            } else if left == right {
                UNIT_SAME
            } else {
                UNIT_DIFFERENT
            };
        }

        if flags == TYF_BIGINT_LITERAL {
            return match (bigint_literal_value(left), bigint_literal_value(right)) {
                (Some(left), Some(right)) if left == right => UNIT_SAME,
                (Some(_), Some(_)) => UNIT_DIFFERENT,
                _ => UNIT_UNKNOWN,
            };
        }

        UNIT_DIFFERENT
    }

    /// What is left of a union constituent that is an enum member, or a whole
    /// enum, once the union's own `number` or `string` has covered what it
    /// can: nothing of a covered member, and of an enum the members that are
    /// not covered. `None` when the constituent stays as it is.
    fn enum_remainder(&mut self, id: u32, covered: u32) -> Option<Vec<u32>> {
        let flags = self.builder.type_field(id, TY_FLAGS);

        if (flags & TYF_ENUM_LITERAL) != 0 {
            return if self.is_covered_member(id, covered) {
                Some(Vec::new())
            } else {
                None
            };
        }

        let mut enum_type = TYPE_NONE;

        if (flags & TYF_ENUM) != 0 {
            enum_type = id;
        } else if self.builder.type_field(id, TY_SHAPE) == TYS_REFERENCE
            && self.builder.type_field(id, TY_DATA0) == 0
        {
            // A bare reference: every one this walk writes carries a symbol.
            let symbol = self.builder.type_field(id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target != 0 {
                enum_type = self.enum_of(target - 1);
            }
        }

        if enum_type == TYPE_NONE {
            return None;
        }

        let first = self.builder.type_field(enum_type, TY_MEMBER_FIRST);
        let count = self.builder.type_field(enum_type, TY_MEMBER_COUNT);
        let mut left: Vec<u32> = Vec::new();

        for i in 0..count {
            let member = self.builder.member_field(first + i, TM_TYPE);

            if !self.is_covered_member(member, covered) {
                left.push(member);
            }
        }

        // With no member covered the enum stays one constituent.
        if left.len() == count as usize {
            None
        } else {
            Some(left)
        }
    }

    /// Whether an enum member type is a literal of a primitive a union holds.
    fn is_covered_member(&self, id: u32, covered: u32) -> bool {
        (self.builder.type_field(id, TY_FLAGS) & !TYF_ENUM_LITERAL & covered) != 0
            && !self.computed_enum_members.contains(&id)
    }

    /// The enum type a scope symbol declares, declaring it first when the
    /// declaration pass has not reached it yet: an enum is complete from its
    /// own syntax, so a use ahead of the declaration can still read it.
    fn enum_of(&mut self, symbol: u32) -> u32 {
        if self.builder.declared_type(symbol) == TYPE_NONE {
            let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
            let count = scope_list_count(self.scope_words, defs_pool);

            for i in 0..count {
                let def = scope_list_item(self.scope_words, defs_pool, i);

                if scope_definition_field(self.scope_words, def, D_TYPE) == DEF_CODE_ENUM {
                    let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));

                    self.enum_type(node);
                }
            }
        }

        let declared = self.builder.declared_type(symbol);

        if declared != TYPE_NONE && (self.builder.type_field(declared, TY_FLAGS) & TYF_ENUM) != 0 {
            declared
        } else {
            TYPE_NONE
        }
    }

    /// Drops every number or bigint literal that spells the value of one
    /// before it: `0x10 | 16` is one type to the checker, which keeps
    /// numbers by value, and two records here, which keep them by source
    /// text. `0x10n | 16n` is the same story.
    fn drop_equal_numbers(builder: &TypesBuilder, ids: Vec<u32>) -> Vec<u32> {
        let mut values: Vec<f64> = Vec::new();
        let mut bigints: Vec<(bool, Vec<u32>)> = Vec::new();
        let mut kept: Vec<u32> = Vec::with_capacity(ids.len());

        for id in ids {
            let flags = builder.type_field(id, TY_FLAGS);

            if flags == TYF_BIGINT_LITERAL {
                if let Some(value) =
                    bigint_literal_value(builder.string_at(builder.type_field(id, TY_DATA0)))
                {
                    if bigints.contains(&value) {
                        continue;
                    }

                    bigints.push(value);
                }
            }

            // An enum member carries the bit too, and its text is its name.
            if flags == TYF_NUMBER_LITERAL {
                let value =
                    numeric_literal_value(builder.string_at(builder.type_field(id, TY_DATA0)));

                // `NaN` is equal to nothing, itself included.
                if values.iter().any(|&seen| seen == value) {
                    continue;
                }

                values.push(value);
            }

            kept.push(id);
        }

        kept
    }

    /// A literal type widened to its base, for a mutable binding.
    fn widen(&mut self, type_id: u32) -> u32 {
        let flags = self.builder.type_field(type_id, TY_FLAGS);

        // A union first: its flags word carries the OR of its constituents.
        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut widened: Vec<u32> = Vec::new();

            for i in 0..count {
                let item = self.builder.pool_item(pool, i);

                widened.push(self.widen(item));
            }

            return self.union(&widened, 0);
        }

        // An intersection carries its constituents' literal bits as well,
        // and is no literal: `"a" & Brand` is what the program wrote.
        if (flags & TYF_INTERSECTION) != 0 {
            return type_id;
        }

        if (flags & TYF_ENUM_LITERAL) != 0 {
            return self.builder.type_field(type_id, TY_DATA1);
        }

        // One symbol of its own is a `symbol` wherever else it is kept.
        if flags == TYF_UNIQUE_SYMBOL {
            return TYPE_SYMBOL;
        }

        if (flags & (TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL)) != 0 {
            return TYPE_STRING;
        }

        if (flags & TYF_NUMBER_LITERAL) != 0 {
            return TYPE_NUMBER;
        }

        if type_id == TYPE_TRUE || type_id == TYPE_FALSE {
            return TYPE_BOOLEAN;
        }

        if (flags & TYF_BIGINT_LITERAL) != 0 {
            return TYPE_BIGINT;
        }

        type_id
    }

    /// Whether a type is a `Promise` or `PromiseLike` reference from the
    /// standard library.
    fn is_promise_reference(&self, type_id: u32) -> bool {
        let builder = &self.builder;

        if (builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) == 0 {
            return false;
        }

        // Every reference this walk writes carries a symbol.
        let symbol = builder.type_field(type_id, TY_SYMBOL);

        if builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LIB {
            return false;
        }

        let name = i64::from(builder.symbol_field(symbol - 1, SY_NAME));

        name == builder.string_id_ascii("Promise") || name == builder.string_id_ascii("PromiseLike")
    }

    /// Whether a type is a reference to one of the standard library's
    /// types of the names given. Provenance-checked: a program's own
    /// `Object` resolves locally and is not the library's.
    fn is_lib_named(&self, type_id: u32, names: &[&str]) -> bool {
        let builder = &self.builder;

        if type_id < TYPE_INTRINSIC_COUNT
            || (builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) == 0
        {
            return false;
        }

        // Every reference this walk writes carries a symbol.
        let symbol = builder.type_field(type_id, TY_SYMBOL);

        if builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LIB {
            return false;
        }

        let name = i64::from(builder.symbol_field(symbol - 1, SY_NAME));

        names
            .iter()
            .any(|wanted| name == builder.string_id_ascii(wanted))
    }

    /// Whether a type is the standard library's `Awaited` applied to a
    /// type: the name a library signature writes for what a value resolves
    /// to, left unevaluated until its argument is known.
    fn is_awaited_reference(&self, type_id: u32) -> bool {
        let builder = &self.builder;
        let symbol = builder.type_field(type_id, TY_SYMBOL);

        symbol != 0
            && builder.symbol_field(symbol - 1, SY_ORIGIN) == TYO_LIB
            && i64::from(builder.symbol_field(symbol - 1, SY_NAME))
                == builder.string_id_ascii("Awaited")
    }

    /// Whether a type is a promise of exactly one type: `Promise<T>` or
    /// `PromiseLike<T>` for the `T` given.
    fn is_promise_of(&self, type_id: u32, of: u32) -> bool {
        let builder = &self.builder;
        let pool = builder.type_field(type_id, TY_DATA0);

        self.is_promise_reference(type_id)
            && pool != 0
            && builder.pool_count(pool) == 1
            && builder.pool_item(pool, 0) == of
    }

    /// What a value of a type resolves to when awaited, for the types it
    /// is certain of: a primitive, a literal, an enum, an array, or a
    /// tuple is itself; a promise is what its argument resolves to; a
    /// union is the union of what its constituents resolve to. An object
    /// type may have a `then` of its own, which is the checker's to read.
    /// `TYPE_NONE` when it is not certain. `deep` says whether a promise
    /// of a promise is resolved all the way, as `Awaited` resolves it, or
    /// one level, as a callback's `T | PromiseLike<T>` is matched.
    fn awaited_closed(&mut self, type_id: u32, depth: u32, deep: bool) -> u32 {
        if type_id == TYPE_NONE || depth == 0 {
            return TYPE_NONE;
        }

        if type_id < TYPE_INTRINSIC_COUNT {
            return type_id;
        }

        let named = self.aliased_type(type_id);
        let flags = self.builder.type_field(named, TY_FLAGS);
        let pool = self.builder.type_field(named, TY_DATA0);

        if (flags & TYF_UNION) != 0 {
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::new();
            let mut changed = false;

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let awaited = self.awaited_closed(part, depth - 1, deep);

                if awaited == TYPE_NONE {
                    return TYPE_NONE;
                }

                changed |= awaited != part;
                parts.push(awaited);
            }

            return if changed {
                self.union(&parts, 0)
            } else {
                type_id
            };
        }

        if self.is_promise_reference(named) {
            if pool == 0 || self.builder.pool_count(pool) != 1 {
                return TYPE_NONE;
            }

            let inner = self.builder.pool_item(pool, 0);

            return if deep {
                self.awaited_closed(inner, depth - 1, true)
            } else {
                inner
            };
        }

        if (flags
            & (TYF_STRING_LIKE
                | TYF_NUMBER_LIKE
                | TYF_BIGINT_LIKE
                | TYF_BOOLEAN_LIKE
                | TYF_ENUM_LIKE))
            != 0
            || (self.builder.type_field(named, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE)) != 0
        {
            type_id
        } else {
            TYPE_NONE
        }
    }

    /// The type `await` produces from an operand's type.
    fn awaited(&mut self, type_id: u32, node: u32) -> u32 {
        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        // An alias is awaited as the type it names.
        let named = self.aliased_type(type_id);
        let flags = self.builder.type_field(named, TY_FLAGS);

        if (flags & (TYF_ANY | TYF_UNKNOWN)) != 0 {
            return type_id;
        }

        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(named, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::new();
            let mut changed = false;

            for i in 0..count {
                let item = self.builder.pool_item(pool, i);
                let awaited = self.awaited(item, node);

                // One constituent awaited through a `then` leaves no answer.
                if awaited == TYPE_NONE {
                    return TYPE_NONE;
                }

                changed |= awaited != item;
                parts.push(awaited);
            }

            // A name for a union with nothing to await stays the name.
            if named != type_id && !changed {
                return type_id;
            }

            return self.union(&parts, node);
        }

        if self.is_promise_reference(named) {
            let pool = self.builder.type_field(named, TY_DATA0);

            return if self.builder.pool_count(pool) > 0 {
                self.builder.pool_item(pool, 0)
            } else {
                TYPE_UNKNOWN
            };
        }

        // An object with a `then`, its own or one it inherits — a class
        // that extends `Promise` — is awaited through it, which is the
        // checker's to read.
        if (flags & TYF_OBJECT) != 0 {
            let then: Vec<u16> = "then".encode_utf16().collect();

            if self.member_type(type_id, &then, MEMBER_LOOKUP_DEPTH) != TYPE_NONE {
                return TYPE_NONE;
            }
        }

        type_id
    }

    /// A type with `null` and `undefined` removed, as `!` asserts.
    fn non_nullable(&mut self, type_id: u32) -> u32 {
        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        // An alias loses what the type it names loses.
        let named = self.aliased_type(type_id);
        let flags = self.builder.type_field(named, TY_FLAGS);

        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(named, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut kept: Vec<u32> = Vec::new();

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let part_flags = self.builder.type_field(part, TY_FLAGS);

                if part_flags != 0 && (part_flags & !TYF_NULLISH) == 0 {
                    continue;
                }

                kept.push(part);
            }

            // A name for a union that loses nothing stays the name.
            if named != type_id && kept.len() as u32 == count {
                return type_id;
            }

            return self.union(&kept, 0);
        }

        if flags != 0 && (flags & !TYF_NULLISH) == 0 {
            return TYPE_NEVER;
        }

        type_id
    }

    /// The type a `for…of` loop binds from an iterated type, and a spread
    /// spreads: an array's element, the union of a tuple's elements,
    /// `string` for a string, `any` for `any`, and what a standard-library
    /// iterable yields. A name is iterated as what it declares: an alias as
    /// its target, and a class or an interface by the iterator it declares
    /// or inherits.
    fn element_type(&mut self, type_id: u32) -> u32 {
        self.element_type_at(type_id, MEMBER_LOOKUP_DEPTH)
    }

    /// `element_type()`, to a fixed depth of names followed.
    fn element_type_at(&mut self, type_id: u32, depth: u32) -> u32 {
        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        // A type parameter is iterated as its constraint is.
        if flags == TYF_TYPE_PARAMETER {
            if depth == 0 {
                return TYPE_NONE;
            }

            let constraint = self.builder.type_field(type_id, TY_DATA0);

            return self.element_type_at(constraint, depth - 1);
        }

        // A union first, for the reason `widen()` gives.
        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::new();

            for i in 0..count {
                let item = self.builder.pool_item(pool, i);
                let part = self.element_type_at(item, depth);

                if part == TYPE_NONE {
                    return TYPE_NONE;
                }

                parts.push(part);
            }

            return self.union(&parts, 0);
        }

        if (flags & TYF_INTERSECTION) != 0 {
            return TYPE_NONE;
        }

        if flags == TYF_ANY {
            return type_id;
        }

        if (flags & TYF_STRING_LIKE) != 0 {
            return TYPE_STRING;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);
        let pool = self.builder.type_field(type_id, TY_DATA0);

        if (shape & TYS_ARRAY) != 0 {
            return if self.builder.pool_count(pool) > 0 {
                self.builder.pool_item(pool, 0)
            } else {
                TYPE_NONE
            };
        }

        if (shape & TYS_TUPLE) != 0 {
            return self.tuple_element_type(type_id);
        }

        let element = self.lib_element_type(type_id);

        if element != TYPE_NONE || depth == 0 {
            element
        } else {
            self.declared_element_type(type_id, depth, ITERATOR_SYNC)
        }
    }

    /// What iterating a value of a declared type yields. A reference to a
    /// local alias is iterated as the alias's target. A class or an
    /// interface yields what its own `[Symbol.iterator]()` method is
    /// annotated to produce, or failing that what its first iterable base
    /// yields.
    ///
    /// Type arguments are not substituted, so a generic class or interface
    /// answers only when the element is free of type parameters, or is one
    /// of its own parameters with an argument written for it —
    /// `Coll<string>` over `Iterator<T>` yields `string`. A generic alias
    /// does not answer. `depth` is at least one.
    fn declared_element_type(&mut self, type_id: u32, depth: u32, iterator: usize) -> u32 {
        let mut declared = type_id;
        let mut args = 0u32;

        // The scope symbol a reference names.
        let mut named: i64 = -1;

        if (self.builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) != 0 {
            // Every reference this walk writes carries a symbol.
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target == 0 {
                return TYPE_NONE;
            }

            declared = self.builder.declared_type(target - 1);
            args = self.builder.type_field(type_id, TY_DATA0);
            named = (target - 1) as i64;

            if declared == TYPE_NONE {
                return TYPE_NONE;
            }

            if (self.builder.type_field(declared, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) == 0 {
                // A generic alias is iterated as what its arguments make it.
                if !self.alias_parameters(target - 1).is_empty() {
                    let applied = self.builder.type_field(type_id, TY_DATA1);

                    return self.iterated_type(applied, depth - 1, iterator);
                }

                // An alias, or a type parameter's own reference.
                return if (self.builder.type_field(declared, TY_FLAGS) & TYF_TYPE_PARAMETER) != 0 {
                    TYPE_NONE
                } else {
                    self.iterated_type(declared, depth - 1, iterator)
                };
            }
        } else if (self.builder.type_field(type_id, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) == 0 {
            return TYPE_NONE;
        }

        let own = if iterator == ITERATOR_ASYNC {
            self.async_iterators.get(&declared)
        } else {
            self.iterators.get(&declared)
        };
        let mut element = own.copied().unwrap_or(TYPE_NONE);

        if element == TYPE_NONE {
            let bases = self.builder.type_field(declared, TY_DATA0);
            let count = self.builder.pool_count(bases);

            for i in 0..count {
                let base = self.builder.pool_item(bases, i);

                element = self.iterated_type(base, depth - 1, iterator);

                if element != TYPE_NONE {
                    break;
                }
            }
        }

        if element == TYPE_NONE {
            return TYPE_NONE;
        }

        // Read through a reference, the element takes its arguments.
        if named != -1 {
            return self.applied(type_id, named as u32, element);
        }

        let node = self.node_at(self.builder.type_field(declared, TY_NODE));
        let parameters = self.parameter_types(self.type_parameters(node));

        if parameters.is_empty() {
            return element;
        }

        if let Some(at) = parameters.iter().position(|&p| p == element) {
            return if args != 0 && (at as u32) < self.builder.pool_count(args) {
                self.builder.pool_item(args, at as u32)
            } else {
                TYPE_NONE
            };
        }

        if self.is_closed_type(element) {
            element
        } else {
            TYPE_NONE
        }
    }

    /// What a loop of one kind draws from a type: `element_type_at()` for
    /// `for…of`, `async_element_type()` for what only `for await` reads.
    fn iterated_type(&mut self, type_id: u32, depth: u32, iterator: usize) -> u32 {
        if iterator == ITERATOR_ASYNC {
            self.async_element_type(type_id, depth)
        } else {
            self.element_type_at(type_id, depth)
        }
    }

    /// The type parameter list a declaration carries: `0` for none, or for
    /// a node that is no class, interface, or alias.
    fn type_parameters(&self, node: u32) -> u32 {
        match self.ast.kind(node) {
            N_CLASS_DECLARATION | N_CLASS_EXPRESSION => self.ast.field(node, NODE_D),
            N_TS_INTERFACE_DECLARATION | N_TS_TYPE_ALIAS_DECLARATION => {
                self.ast.field(node, NODE_C)
            }
            _ => 0,
        }
    }

    /// The types a type parameter list declared, in order.
    fn parameter_types(&self, declaration: u32) -> Vec<u32> {
        let mut parameters: Vec<u32> = Vec::new();

        if declaration == 0 {
            return parameters;
        }

        let ast = self.ast;
        let list = ast.field(declaration, NODE_A);
        let size = ast.raw_list_size(list);

        for i in 0..size {
            let parameter = ast.raw_list_item(list, i);

            if ast.kind(parameter) != N_TS_TYPE_PARAMETER {
                continue;
            }

            let name = self.declared_symbol(ast.field(parameter, NODE_A));

            // A parameter with no symbol matches no type.
            parameters.push(if name == -1 {
                TYPE_NONE
            } else {
                self.builder.declared_type(name as u32)
            });
        }

        parameters
    }

    /// Which iterator method a member's computed key names:
    /// `[Symbol.iterator]` or `[Symbol.asyncIterator]`, with `Symbol` the
    /// global and not a name the program declares.
    fn iterator_key(&self, key: u32) -> usize {
        let ast = self.ast;

        if ast.kind(key) != N_MEMBER_EXPRESSION || (ast.flags(key) & NF_COMPUTED) != 0 {
            return ITERATOR_NONE;
        }

        let object = ast.field(key, NODE_A);
        let property = ast.field(key, NODE_B);

        if ast.kind(object) != N_IDENTIFIER
            || ast.kind(property) != N_IDENTIFIER
            || !is_ascii_name(&ast.name(object), "Symbol")
            || self.resolved_symbol(object, RF_VALUE) != -1
        {
            return ITERATOR_NONE;
        }

        let name = ast.name(property);

        if is_ascii_name(&name, "iterator") {
            ITERATOR_SYNC
        } else if is_ascii_name(&name, "asyncIterator") {
            ITERATOR_ASYNC
        } else {
            ITERATOR_NONE
        }
    }

    /// What an iterator method yields, read off the type it is annotated to
    /// return: the first type argument of the library's `Iterator`, or of
    /// an iterable that is its own iterator — `IterableIterator`,
    /// `Generator` — and their async counterparts.
    fn iterator_element(&self, iterator: usize, returns: u32) -> u32 {
        if returns == TYPE_NONE {
            return TYPE_NONE;
        }

        let known = if iterator == ITERATOR_ASYNC {
            self.is_lib_type(returns, &["AsyncIterator"])
                || self.is_lib_type(returns, &LIB_ASYNC_ITERABLES)
        } else {
            self.is_lib_type(returns, &["Iterator"]) || self.is_lib_type(returns, &LIB_ITERABLES)
        };

        if !known {
            return TYPE_NONE;
        }

        let pool = self.builder.type_field(returns, TY_DATA0);

        if self.builder.pool_count(pool) > 0 {
            self.builder.pool_item(pool, 0)
        } else {
            TYPE_NONE
        }
    }

    /// Records what a class's or an interface's own iterator methods yield.
    /// The first declaration to state one keeps it.
    fn note_iterators(&mut self, type_id: u32, iterators: &[u32; 2]) {
        if iterators[0] != TYPE_NONE {
            self.iterators.entry(type_id).or_insert(iterators[0]);
        }

        if iterators[1] != TYPE_NONE {
            self.async_iterators.entry(type_id).or_insert(iterators[1]);
        }
    }

    /// The types a type argument list writes, in order.
    fn type_arguments(&mut self, args_node: u32) -> Vec<u32> {
        let ast = self.ast;
        let mut args: Vec<u32> = Vec::new();

        if args_node != 0 && ast.kind(args_node) == N_TS_TYPE_PARAMETER_INSTANTIATION {
            let list = ast.field(args_node, NODE_A);
            let size = ast.raw_list_size(list);

            for i in 0..size {
                let item = ast.raw_list_item(list, i);

                args.push(self.convert(item));
            }
        }

        args
    }

    /// What iterating one of the standard library's iterables yields: the
    /// first type argument of a `Set`, an `Iterable`, a `Generator`, or an
    /// iterator object; a pair of the two type arguments of a `Map`; and a
    /// number or a bigint for a typed array. `TYPE_NONE` for anything else.
    fn lib_element_type(&mut self, type_id: u32) -> u32 {
        let pool = self.builder.type_field(type_id, TY_DATA0);
        let count = self.builder.pool_count(pool);

        if self.is_lib_type(type_id, &LIB_ITERABLES) {
            return if count > 0 {
                self.builder.pool_item(pool, 0)
            } else {
                TYPE_NONE
            };
        }

        if self.is_lib_type(type_id, &LIB_PAIR_ITERABLES) {
            let node = self.builder.type_field(type_id, TY_NODE);

            if count < 2 || node == 0 {
                return TYPE_NONE;
            }

            // `[K, V]`, a tuple no syntax spells, so it carries its own
            // markers and names the reference it was read from.
            let key = self.builder.pool_item(pool, 0);
            let value = self.builder.pool_item(pool, 1);
            let elements = self.builder.pool_list(&[key, value]);
            let markers = self
                .builder
                .pool_list(&[TUPLE_ELEMENT_FIXED, TUPLE_ELEMENT_FIXED]);

            return self
                .builder
                .add_type(TYF_OBJECT, TYS_TUPLE, 0, elements, markers, 0, 0, node);
        }

        if self.is_lib_type(type_id, &LIB_NUMBER_ARRAYS) {
            TYPE_NUMBER
        } else if self.is_lib_type(type_id, &LIB_BIGINT_ARRAYS) {
            TYPE_BIGINT
        } else {
            TYPE_NONE
        }
    }

    /// What a `for await` loop draws from an async iterable, before it is
    /// awaited: the first type argument of an `AsyncIterable` or an
    /// `AsyncGenerator`, and what a name that declares an async iterator
    /// yields.
    fn async_element_type(&mut self, type_id: u32, depth: u32) -> u32 {
        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        if !self.is_lib_type(type_id, &LIB_ASYNC_ITERABLES) {
            return if depth == 0 {
                TYPE_NONE
            } else {
                self.declared_element_type(type_id, depth, ITERATOR_ASYNC)
            };
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);

        if self.builder.pool_count(pool) > 0 {
            self.builder.pool_item(pool, 0)
        } else {
            TYPE_NONE
        }
    }

    /// Whether a type is a reference to one of the standard-library types
    /// named. Provenance-checked, as "is a promise" is: a program's own
    /// `Set` resolves locally and is not the library's.
    fn is_lib_type(&self, type_id: u32, names: &[&str]) -> bool {
        let builder = &self.builder;

        if (builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) == 0 {
            return false;
        }

        // Every reference this walk writes carries a symbol.
        let symbol = builder.type_field(type_id, TY_SYMBOL);

        if builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LIB {
            return false;
        }

        let name = builder.string_at(builder.symbol_field(symbol - 1, SY_NAME));

        names.iter().any(|candidate| is_ascii_name(name, candidate))
    }

    /// The union of what iterating a tuple produces: every element, a rest
    /// element contributing its array's element type.
    fn tuple_element_type(&mut self, type_id: u32) -> u32 {
        let list = self.tuple_list(type_id);
        let size = self.tuple_size(type_id);
        let mut parts: Vec<u32> = Vec::new();

        for i in 0..size {
            let part = if self.tuple_rest(type_id, list, i) {
                let pool = self.builder.type_field(type_id, TY_DATA0);
                let spread = self.builder.pool_item(pool, i);
                let element = self.element_type(spread);

                if element == TYPE_NONE {
                    return TYPE_NONE;
                }

                element
            } else {
                self.tuple_slot(type_id, list, i)
            };

            parts.push(part);
        }

        self.union(&parts, 0)
    }

    /// What reading one position of a tuple produces. Up to a rest element
    /// that is the element at that position; from the rest on it could be
    /// any of the rest's elements or any element after it.
    fn tuple_index_type(&mut self, type_id: u32, at: u32) -> u32 {
        let list = self.tuple_list(type_id);
        let size = self.tuple_size(type_id);
        let rest = (0..size).find(|&i| self.tuple_rest(type_id, list, i));

        let rest = match rest {
            Some(rest) if at >= rest => rest,
            _ => {
                return if at < size {
                    self.tuple_slot(type_id, list, at)
                } else {
                    TYPE_NONE
                };
            }
        };

        // Only an array rest is read this way: a spread tuple is flattened
        // into fixed positions by the checker, which this record does not do.
        let pool = self.builder.type_field(type_id, TY_DATA0);
        let spread = self.builder.pool_item(pool, rest);

        if (self.builder.type_field(spread, TY_SHAPE) & TYS_ARRAY) == 0 {
            return TYPE_NONE;
        }

        let element = self.element_type(spread);

        if element == TYPE_NONE {
            return TYPE_NONE;
        }

        let mut parts = vec![element];

        for i in rest + 1..size {
            parts.push(self.tuple_slot(type_id, list, i));
        }

        self.union(&parts, 0)
    }

    /// The type of a tuple's `length`: the one number of elements it has,
    /// each number it can have when its last elements are optional, and
    /// `number` when it has a rest element.
    fn tuple_length(&mut self, type_id: u32) -> u32 {
        let list = self.tuple_list(type_id);
        let size = self.tuple_size(type_id);
        let mut required = size;

        for i in 0..size {
            if self.tuple_rest(type_id, list, i) {
                return TYPE_NUMBER;
            }

            if required == size && self.tuple_optional(type_id, list, i) {
                required = i;
            }
        }

        let mut lengths: Vec<u32> = Vec::new();

        for length in required..=size {
            let text: Vec<u16> = length.to_string().encode_utf16().collect();
            let value = self.builder.intern(&text);

            lengths.push(
                self.builder
                    .intern_type(TYF_NUMBER_LITERAL, 0, 0, value, 0),
            );
        }

        self.union(&lengths, 0)
    }

    /// How many elements a tuple's record holds.
    fn tuple_size(&self, type_id: u32) -> u32 {
        self.builder
            .pool_count(self.builder.type_field(type_id, TY_DATA0))
    }

    /// Whether a tuple's element is its rest element. A tuple type spells
    /// that `...T[]` in its own syntax; a tuple built from an array literal's
    /// spreads has no syntax its positions line up with, and says it in the
    /// markers its record carries instead.
    fn tuple_rest(&self, type_id: u32, list: u32, at: u32) -> bool {
        let markers = self.builder.type_field(type_id, TY_DATA1);

        if markers != 0 {
            return self.builder.pool_item(markers, at) == TUPLE_ELEMENT_REST;
        }

        let element = self.ast.raw_list_item(list, at);

        // A hole in a const array literal is no node at all.
        element != 0 && self.ast.kind(element) == N_TS_REST_TYPE
    }

    /// Whether a tuple's element is optional: `T?`, or a label with `?`, in
    /// a tuple type, and the marker of one spread into an array literal.
    fn tuple_optional(&self, type_id: u32, list: u32, at: u32) -> bool {
        let markers = self.builder.type_field(type_id, TY_DATA1);

        if markers != 0 {
            return self.builder.pool_item(markers, at) == TUPLE_ELEMENT_OPTIONAL;
        }

        let ast = self.ast;
        let element = ast.raw_list_item(list, at);

        if element == 0 {
            return false;
        }

        let kind = ast.kind(element);

        kind == N_TS_OPTIONAL_TYPE
            || (kind == N_TS_NAMED_TUPLE_MEMBER && (ast.flags(element) & NF_OPTIONAL) != 0)
    }

    /// The element list of a tuple's own syntax — a tuple type's, or that of
    /// the array literal a const assertion made a tuple of — where the
    /// optional and rest markers the record unwraps are still written.
    fn tuple_list(&self, type_id: u32) -> u32 {
        let handle = self.builder.type_field(type_id, TY_NODE);

        // A tuple with no node carries every marker itself.
        if handle == 0 {
            0
        } else {
            self.ast.field(self.node_at(handle), NODE_A)
        }
    }

    /// What a tuple's element at a fixed position holds: an optional element
    /// holds `undefined` as readily as its type, the checker's answer under
    /// `strict`.
    fn tuple_slot(&mut self, type_id: u32, list: u32, at: u32) -> u32 {
        let pool = self.builder.type_field(type_id, TY_DATA0);
        let part = self.builder.pool_item(pool, at);

        if part != TYPE_NONE && self.tuple_optional(type_id, list, at) {
            return self.union(&[part, TYPE_UNDEFINED], 0);
        }

        part
    }

    /// Whether a type might be generic in the sense `keyof` cares about: a
    /// type parameter, a deferred type-level operator, or a reference whose
    /// arguments or alias target contains either. Running out of depth
    /// answers `true`.
    fn may_be_generic(&self, type_id: u32, depth: u32) -> bool {
        if depth == 0 {
            return true;
        }

        let builder = &self.builder;
        let flags = builder.type_field(type_id, TY_FLAGS);

        if (flags & (TYF_TYPE_PARAMETER | TYF_UNKNOWN)) != 0 {
            return true;
        }

        let shape = builder.type_field(type_id, TY_SHAPE);

        if (flags & (TYF_UNION | TYF_INTERSECTION)) != 0
            || (shape & (TYS_REFERENCE | TYS_TUPLE)) != 0
        {
            let pool = builder.type_field(type_id, TY_DATA0);
            let count = builder.pool_count(pool);

            for i in 0..count {
                if self.may_be_generic(builder.pool_item(pool, i), depth - 1) {
                    return true;
                }
            }
        }

        if (shape & TYS_REFERENCE) != 0 {
            // Every reference this walk writes carries a symbol.
            let symbol = builder.type_field(type_id, TY_SYMBOL);
            let target = builder.symbol_field(symbol - 1, SY_TARGET);

            if target != 0 {
                let declared = builder.declared_type(target - 1);

                return declared != TYPE_NONE && self.may_be_generic(declared, depth - 1);
            }
        }

        false
    }

    /// What a type read out of a generic declaration is when it is read
    /// through a reference to it: each of the declaration's type parameters
    /// replaced by the argument the reference writes for it, or by the
    /// parameter's default where it writes none. An interface declared
    /// twice declares its parameters twice, and each list takes the same
    /// arguments. `TYPE_NONE` when the type mentions a parameter that has
    /// neither an argument nor a default, or cannot be rewritten.
    fn applied(&mut self, reference: u32, symbol: u32, found: u32) -> u32 {
        if found < TYPE_INTRINSIC_COUNT {
            return found;
        }

        if let Some(&known) = self.applied_memo.get(&(reference, found)) {
            return known;
        }

        let ast = self.ast;
        let args = self.builder.type_field(reference, TY_DATA0);
        let given = if args == 0 {
            0
        } else {
            self.builder.pool_count(args)
        };
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let imported = self.imported_aliases.get(&symbol).cloned();
        let shared = self.shared_interfaces.get(&symbol).cloned();
        let count = if imported.is_some() {
            1
        } else if let Some(nodes) = &shared {
            nodes.len() as u32
        } else {
            scope_list_count(self.scope_words, defs_pool)
        };
        let mut from: Vec<u32> = Vec::new();
        let mut to: Vec<u32> = Vec::new();

        // An imported alias has one list, and no declaration here to read.
        for i in 0..count {
            let parameters = match &imported {
                Some(list) => list.clone(),
                None => {
                    // Every block's declaration, for an interface several share.
                    let node = match &shared {
                        Some(nodes) => nodes[i as usize],
                        None => {
                            let def = scope_list_item(self.scope_words, defs_pool, i);

                            self.node_at(scope_definition_field(self.scope_words, def, D_NODE))
                        }
                    };
                    let kind = ast.kind(node);

                    if kind != N_CLASS_DECLARATION
                        && kind != N_TS_INTERFACE_DECLARATION
                        && kind != N_TS_TYPE_ALIAS_DECLARATION
                    {
                        continue;
                    }

                    self.parameter_types(self.type_parameters(node))
                }
            };

            for (j, &parameter) in parameters.iter().enumerate() {
                let mut value = TYPE_NONE;

                if (j as u32) < given {
                    value = self.builder.pool_item(args, j as u32);
                } else if parameter != TYPE_NONE {
                    // A default may name a parameter before it: `U = T`.
                    let fallback = self.builder.type_field(parameter, TY_DATA1);

                    value = self.instantiate(fallback, &from, &to, MEMBER_LOOKUP_DEPTH);
                }

                from.push(parameter);
                to.push(value);
            }
        }

        let type_id = if from.is_empty() {
            found
        } else {
            self.instantiate(found, &from, &to, MEMBER_LOOKUP_DEPTH)
        };

        self.applied_memo.insert((reference, found), type_id);

        type_id
    }

    /// A type with some type parameters replaced, wherever it holds them: in
    /// a union or an intersection, in the arguments of a reference — an
    /// array's element among them — in a tuple's elements, in the members
    /// of an object type, and in a function's parameters and return type,
    /// each signature of an overloaded one and what a type predicate
    /// asserts included. A type that holds none of them is returned as it
    /// is, and so is one that is not read into. `TYPE_NONE`
    /// when the type holds a parameter nothing stands in for, or is nested
    /// too deep to read.
    fn instantiate(&mut self, type_id: u32, from: &[u32], to: &[u32], depth: u32) -> u32 {
        if type_id < TYPE_INTRINSIC_COUNT {
            return type_id;
        }

        if let Some(at) = from.iter().position(|&id| id == type_id) {
            return to[at];
        }

        if depth == 0 {
            return TYPE_NONE;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);
        let shape = self.builder.type_field(type_id, TY_SHAPE);
        let pool = self.builder.type_field(type_id, TY_DATA0);

        if (shape & TYS_PREDICATE) != 0 {
            let asserted = self.builder.type_field(type_id, TY_DATA1);
            let next = self.instantiate(asserted, from, to, depth - 1);

            if next == asserted {
                return type_id;
            }

            if next == TYPE_NONE {
                return TYPE_NONE;
            }

            // No node: the text written there names the parameter.
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);

            return self
                .builder
                .add_type(flags, shape, symbol, pool, next, 0, 0, 0);
        }

        // A function's pool is its parameters, or its signatures.
        let callable = (shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) == TYS_FUNCTION;

        if callable
            || (flags & (TYF_UNION | TYF_INTERSECTION)) != 0
            || (shape & (TYS_REFERENCE | TYS_TUPLE)) != 0
        {
            let count = if pool == 0 {
                0
            } else {
                self.builder.pool_count(pool)
            };
            let mut parts: Vec<u32> = Vec::new();
            let mut changed = false;

            // A function's own type parameters are rewritten with it, where
            // a constraint or a default names a parameter being replaced:
            // `then<R = T>()`, read through a `P<string>`, defaults to
            // `string`. The signature is then rewritten to name the new
            // ones. A parameter that cannot be rewritten is left as it was.
            let own = if callable && (shape & TYS_OVERLOADED) == 0 {
                self.own_parameters(type_id)
            } else {
                Vec::new()
            };
            let mut rewritten: Option<Vec<u32>> = None;
            let mut from_own: Vec<u32> = Vec::new();
            let mut to_own: Vec<u32> = Vec::new();
            let (mut from, mut to) = (from, to);

            for i in 0..own.len() {
                let parameter = own[i];

                if parameter < TYPE_INTRINSIC_COUNT
                    || self.builder.type_field(parameter, TY_FLAGS) != TYF_TYPE_PARAMETER
                {
                    continue;
                }

                let constraint = self.builder.type_field(parameter, TY_DATA0);
                let fallback = self.builder.type_field(parameter, TY_DATA1);
                let (next_constraint, next_fallback) = if rewritten.is_some() {
                    (
                        self.instantiate(constraint, &from_own, &to_own, depth - 1),
                        self.instantiate(fallback, &from_own, &to_own, depth - 1),
                    )
                } else {
                    (
                        self.instantiate(constraint, from, to, depth - 1),
                        self.instantiate(fallback, from, to, depth - 1),
                    )
                };

                if (next_constraint == constraint && next_fallback == fallback)
                    || (next_constraint == TYPE_NONE && constraint != TYPE_NONE)
                    || (next_fallback == TYPE_NONE && fallback != TYPE_NONE)
                {
                    continue;
                }

                if rewritten.is_none() {
                    rewritten = Some(own.clone());
                    from_own = from.to_vec();
                    to_own = to.to_vec();
                }

                // No node: the text written there names what was replaced.
                let parameter_shape = self.builder.type_field(parameter, TY_SHAPE);
                let parameter_symbol = self.builder.type_field(parameter, TY_SYMBOL);
                let made = self.builder.add_type(
                    TYF_TYPE_PARAMETER,
                    parameter_shape,
                    parameter_symbol,
                    next_constraint,
                    next_fallback,
                    0,
                    0,
                    0,
                );

                if let Some(list) = rewritten.as_mut() {
                    list[i] = made;
                }

                from_own.push(parameter);
                to_own.push(made);
                changed = true;
            }

            if rewritten.is_some() {
                from = &from_own;
                to = &to_own;
            }

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let next = self.instantiate(part, from, to, depth - 1);

                if next == TYPE_NONE && part != TYPE_NONE {
                    return TYPE_NONE;
                }

                changed |= next != part;
                parts.push(next);
            }

            let mut second = self.builder.type_field(type_id, TY_DATA1);

            // A rewritten reference to a generic alias is applied afresh.
            if changed && (shape & TYS_REFERENCE) != 0 {
                let target = self.builder.symbol_field(
                    self.builder.type_field(type_id, TY_SYMBOL) - 1,
                    SY_TARGET,
                );

                second = if target == 0 {
                    TYPE_NONE
                } else {
                    self.applied_target(target - 1, &parts)
                };
            }

            // `Awaited<T>`, once `T` is a type whose awaiting is certain.
            if changed
                && (shape & TYS_REFERENCE) != 0
                && parts.len() == 1
                && self.is_awaited_reference(type_id)
            {
                let awaited = self.awaited_closed(parts[0], MEMBER_LOOKUP_DEPTH, true);

                if awaited != TYPE_NONE {
                    return awaited;
                }
            }

            if callable {
                let returns = self.instantiate(second, from, to, depth - 1);

                if returns == TYPE_NONE && second != TYPE_NONE {
                    return TYPE_NONE;
                }

                changed |= returns != second;
                second = returns;
            }

            if !changed {
                return type_id;
            }

            if (flags & TYF_UNION) != 0 {
                return self.union(&parts, 0);
            }

            if (flags & TYF_INTERSECTION) != 0 {
                return self.intersection(&parts, 0, false);
            }

            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let handle = self.builder.type_field(type_id, TY_NODE);
            let list = self.builder.pool_list(&parts);
            let made = self
                .builder
                .add_type(flags, shape, symbol, list, second, 0, 0, handle);

            // A function rewritten for its class keeps its own parameters,
            // or names the ones rewritten with it.
            let named = self.builder.type_parameters(type_id);

            if let Some(list) = rewritten {
                let mut run: Vec<u32> = vec![list.len() as u32];

                run.extend_from_slice(&list);

                let pool = self.builder.pool_list(&run);

                self.builder.set_type_parameters(made, pool);
                self.rewritten_own.insert(made, list);
            } else if named != 0 {
                self.builder.set_type_parameters(made, named);
            }

            // And says how it takes its arguments as it did.
            let markers = self.builder.parameter_markers(type_id);

            if markers != 0 {
                self.builder.set_parameter_markers(made, markers);
            }

            // The order overloads are tried in follows their signatures.
            if let Some(ordered) = self.candidates.get(&type_id) {
                let mut moved: Vec<u32> = Vec::new();

                for &signature in ordered {
                    for j in 0..count {
                        if self.builder.pool_item(pool, j) == signature {
                            moved.push(parts[j as usize]);
                            break;
                        }
                    }
                }

                let order = self.builder.pool_list(&moved);

                self.candidates.insert(made, moved);
                self.builder.set_call_order(made, order);
            }

            return made;
        }

        if (shape & TYS_ANONYMOUS) == 0 || (flags & TYF_OBJECT) == 0 {
            return type_id;
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);
        let mut types: Vec<u32> = Vec::new();
        let mut changed = false;

        for i in 0..count {
            let member = self.builder.member_field(first + i, TM_TYPE);
            let next = self.instantiate(member, from, to, depth - 1);

            if next == TYPE_NONE && member != TYPE_NONE {
                return TYPE_NONE;
            }

            changed |= next != member;
            types.push(next);
        }

        // What it is called and constructed through is rewritten with it.
        let call = self.builder.call_signature(type_id);
        let construct = self.builder.construct_signature(type_id);
        let next_call = self.instantiate(call, from, to, depth - 1);
        let next_construct = self.instantiate(construct, from, to, depth - 1);

        if (next_call == TYPE_NONE && call != TYPE_NONE)
            || (next_construct == TYPE_NONE && construct != TYPE_NONE)
        {
            return TYPE_NONE;
        }

        changed |= next_call != call || next_construct != construct;

        // And so is what the member run leaves out, group by group.
        let extra_pool = self.builder.extra_members(type_id);
        let mut extra: Vec<u32> = (0..self.builder.pool_count(extra_pool))
            .map(|i| self.builder.pool_item(extra_pool, i))
            .collect();
        let mut at = 1;

        while at < extra.len() {
            let keyed = (extra[at + TM_FLAGS] & TMF_INDEX_KEYED) != 0;

            for field in (if keyed { TM_NAME } else { TM_TYPE })..=TM_TYPE {
                let next = self.instantiate(extra[at + field], from, to, depth - 1);

                if next == TYPE_NONE && extra[at + field] != TYPE_NONE {
                    return TYPE_NONE;
                }

                changed |= next != extra[at + field];
                extra[at + field] = next;
            }

            at += MEMBER_WORDS;
        }

        if !changed {
            return type_id;
        }

        // Written after every member's own type, so the run is contiguous.
        let mut run = 0u32;

        for i in 0..count {
            let name = self.builder.member_field(first + i, TM_NAME);
            let member_flags = self.builder.member_field(first + i, TM_FLAGS);
            let member_node = self.builder.member_field(first + i, TM_NODE);
            let member =
                self.builder
                    .add_member(name, types[i as usize], member_flags, member_node);

            if i == 0 {
                run = member;
            }
        }

        let symbol = self.builder.type_field(type_id, TY_SYMBOL);
        let data1 = self.builder.type_field(type_id, TY_DATA1);
        let handle = self.builder.type_field(type_id, TY_NODE);
        let made = self
            .builder
            .add_type(flags, shape, symbol, pool, data1, run, count, handle);

        if next_call != TYPE_NONE {
            self.builder.set_call_signature(made, next_call);
        }

        if next_construct != TYPE_NONE {
            self.builder.set_construct_signature(made, next_construct);
        }

        if !extra.is_empty() {
            let pool = self.builder.pool_list(&extra);

            self.builder.set_extra_members(made, pool);
        }

        made
    }

    /// The type of a member on a type, following references and heritage.
    fn member_type(&mut self, type_id: u32, name: &[u16], depth: u32) -> u32 {
        if type_id == TYPE_NONE || depth == 0 {
            return TYPE_NONE;
        }

        // Whatever is read off an `any` is `any`.
        if type_id == TYPE_ANY {
            return TYPE_ANY;
        }

        // A type parameter has the members its constraint has.
        if self.builder.type_field(type_id, TY_FLAGS) == TYF_TYPE_PARAMETER {
            let constraint = self.builder.type_field(type_id, TY_DATA0);

            return self.member_type(constraint, name, depth - 1);
        }

        // A union first, for the reason `widen()` gives: a member read
        // through one is the union of what each constituent declares for
        // it, and nothing when any of them declares nothing.
        if (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::with_capacity(count as usize);

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let found = self.member_type(part, name, depth - 1);

                if found == TYPE_NONE {
                    return TYPE_NONE;
                }

                parts.push(found);
            }

            return self.union(&parts, 0);
        }

        // A member read through an intersection is the intersection of what
        // its constituents declare for it, from as many as declare anything.
        if (self.builder.type_field(type_id, TY_FLAGS) & TYF_INTERSECTION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::new();

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let found = self.member_type(part, name, depth - 1);

                if found != TYPE_NONE && !parts.contains(&found) {
                    parts.push(found);
                }
            }

            if parts.len() < 2 {
                return parts.first().copied().unwrap_or(TYPE_NONE);
            }

            return self.intersection(&parts, 0, false);
        }

        let own = self.named_member(type_id, name, depth);
        let mut found = self.with_companions(type_id, own, name, depth);

        if found == TYPE_NONE && !self.merged_namespaces.is_empty() {
            found = self.merged_member(type_id, name);
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        // A name no member has is read through an index signature, when
        // the type declares one that covers it. A reference was asked
        // through its target, index signatures and all; a callable has
        // `Function`'s members, which no record holds — but they are few,
        // so a class's constructor still answers for every other name
        // through a static index signature.
        if found != TYPE_NONE
            || (shape & (TYS_REFERENCE | TYS_CALLABLE)) != 0
            || OBJECT_MEMBER_NAMES
                .iter()
                .any(|known| is_ascii_name(name, known))
            || ((shape & TYS_FUNCTION) != 0
                && (FUNCTION_MEMBER_NAMES
                    .iter()
                    .any(|known| is_ascii_name(name, known))
                    || self
                        .constructors
                        .get(&self.builder.type_field(type_id, TY_DATA1))
                        != Some(&type_id)))
        {
            return found;
        }

        self.index_type(type_id, index_of_name(name) != -1, depth)
    }

    /// A member read off a class's or an interface's record, with what
    /// another declaration of the name adds: a class and an interface of
    /// one name are one type. A member two of them declare is an error
    /// for a property, which is not read, and a set of overloads for a
    /// method, the signatures of each in the declarations' order — but
    /// for an optional method, which may be absent. One that a
    /// declaration writes and another inherits is not read.
    fn with_companions(&mut self, type_id: u32, found: u32, name: &[u16], depth: u32) -> u32 {
        if depth <= 1 {
            return found;
        }

        let Some(companions) = self.companions.get(&type_id).cloned() else {
            return found;
        };
        let generic = self.generic_companions.contains(&type_id);
        let flags = self.declared_flags(type_id, name);
        let own = flags != -1;
        let mut parts: Vec<u32> = if own { vec![found] } else { Vec::new() };
        let mut every = if own { flags } else { i64::from(TMF_METHOD) };
        let mut found = found;

        for companion in companions {
            let other = self.named_member(companion, name, depth - 1);
            let theirs = self.declared_flags(companion, name);

            if theirs != -1 {
                every = (every & theirs & i64::from(TMF_METHOD))
                    | ((every | theirs) & i64::from(TMF_OPTIONAL));
                parts.push(if generic {
                    self.recast(companion, type_id, other)
                } else {
                    other
                });
            } else if other != TYPE_NONE && !generic {
                if found != TYPE_NONE {
                    return TYPE_NONE;
                }

                found = other;
            }
        }

        if parts.is_empty() {
            return found;
        }

        // One a declaration writes, beside one another inherits.
        if !own && found != TYPE_NONE {
            return TYPE_NONE;
        }

        if parts.len() == 1 {
            return parts[0];
        }

        // Methods all, and none of them optional.
        if every == i64::from(TMF_METHOD) {
            self.joined_overloads(&parts)
        } else {
            TYPE_NONE
        }
    }

    /// The flags of the member of a name among a record's own — whether
    /// it is a method and whether it is optional, as `TMF_*` flags — and
    /// `-1` when the declaration writes no such member: what it writes,
    /// and nothing a base adds.
    fn declared_flags(&self, type_id: u32, name: &[u16]) -> i64 {
        let name_id = self.builder.string_id(name);

        if name_id == -1 {
            return -1;
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);

        for i in 0..count {
            if i64::from(self.builder.member_field(first + i, TM_NAME)) == name_id
                && (self.builder.member_field(first + i, TM_FLAGS)
                    & (TMF_INDEX_STRING | TMF_INDEX_NUMBER))
                    == 0
            {
                return i64::from(
                    self.builder.member_field(first + i, TM_FLAGS) & (TMF_METHOD | TMF_OPTIONAL),
                );
            }
        }

        -1
    }

    /// Rewrites a member's type read off one declaration of a generic
    /// name for another's type parameters: the `T` of `class Box<T>` and
    /// of `interface Box<T>` are two records and one parameter. The
    /// checker asks that every declaration write the same list, and the
    /// type is `TYPE_NONE` where the two differ.
    fn recast(&mut self, companion: u32, type_id: u32, found: u32) -> u32 {
        if found < TYPE_INTRINSIC_COUNT {
            return found;
        }

        let from = self.companion_parameters(companion);
        let to = self.companion_parameters(type_id);

        if from.len() != to.len() {
            return TYPE_NONE;
        }

        for i in 0..from.len() {
            if from[i] == TYPE_NONE
                || to[i] == TYPE_NONE
                || self
                    .builder
                    .symbol_field(self.builder.type_field(from[i], TY_SYMBOL) - 1, SY_NAME)
                    != self
                        .builder
                        .symbol_field(self.builder.type_field(to[i], TY_SYMBOL) - 1, SY_NAME)
            {
                return TYPE_NONE;
            }
        }

        self.instantiate(found, &from, &to, MEMBER_LOOKUP_DEPTH)
    }

    /// The type parameters of the declaration a companion record was made
    /// for: none for a record of no note.
    fn companion_parameters(&self, type_id: u32) -> Vec<u32> {
        match self.companion_nodes.get(&type_id) {
            Some(&node) => self.parameter_types(self.type_parameters(node)),
            None => Vec::new(),
        }
    }

    /// A value a namespace exports, read off the function, class, or enum
    /// the namespace merges with: `merged.extra`, for `function merged()`
    /// beside `namespace merged { export const extra = 1 }`. `TYPE_NONE`
    /// when the type is not what a merged namespace's name holds or the
    /// namespace exports no such value.
    fn merged_member(&mut self, type_id: u32, name: &[u16]) -> u32 {
        for i in 0..self.merged_namespaces.len() {
            let symbol = self.merged_namespaces[i];

            if self.builder.symbol_type(symbol) == type_id {
                let exported = self.namespace_export(symbol, name);

                self.mark_export(exported, name);

                return match exported {
                    Some(exported) => self.builder.symbol_type(exported),
                    None => TYPE_NONE,
                };
            }
        }

        TYPE_NONE
    }

    /// The type of a member a type declares by name, itself or through its
    /// heritage. The type is no union and no intersection.
    fn named_member(&mut self, type_id: u32, name: &[u16], depth: u32) -> u32 {
        if type_id == TYPE_NONE || depth == 0 {
            return TYPE_NONE;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        // A primitive has the members of the interface it is boxed as.
        if let Some(boxed) = self.boxed_name(type_id) {
            return self.library_member(boxed, name, depth);
        }

        // An enum, or a member of one, is read as the primitive its
        // members are: a member of both kinds is what both interfaces say
        // of it.
        let boxes = self.enum_boxes(type_id);

        if boxes != 0 {
            let as_number = if (boxes & ENUM_BOX_NUMBER) != 0 {
                self.library_member("Number", name, depth)
            } else {
                TYPE_NONE
            };
            let as_string = if (boxes & ENUM_BOX_STRING) != 0 {
                self.library_member("String", name, depth)
            } else {
                TYPE_NONE
            };

            if boxes != (ENUM_BOX_NUMBER | ENUM_BOX_STRING) {
                return if boxes == ENUM_BOX_NUMBER {
                    as_number
                } else {
                    as_string
                };
            }

            return if as_number == TYPE_NONE || as_string == TYPE_NONE {
                TYPE_NONE
            } else {
                self.union(&[as_string, as_number], 0)
            };
        }

        // A namespace this file declares has no member run until the walk
        // is done, and is read by what its declarations export.
        if (shape & TYS_NAMESPACE) != 0 && self.builder.type_field(type_id, TY_MEMBER_COUNT) == 0 {
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = if symbol == 0 {
                0
            } else {
                self.builder.symbol_field(symbol - 1, SY_TARGET)
            };

            if target == 0 {
                return TYPE_NONE;
            }

            let exported = self.namespace_export(target - 1, name);

            self.mark_export(exported, name);

            return match exported {
                Some(exported) => self.builder.symbol_type(exported),
                None => TYPE_NONE,
            };
        }

        // A reference is asked through the symbol it names.
        if (shape & TYS_REFERENCE) != 0 {
            if (shape & TYS_ARRAY) != 0 {
                if is_ascii_name(name, "length") {
                    return TYPE_NUMBER;
                }

                // An index written as a name reads an element.
                if index_of_name(name) != -1 {
                    return self.element_type(type_id);
                }
            }

            // Every reference this walk writes carries a symbol.
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            // A name this file does not declare is read where it is
            // declared. An import binding standing where a value does is the
            // value: a namespace's member is the export of that name, and
            // what a class has as a value — its static members — is not
            // what its instances have.
            if (shape & TYS_FOREIGN) != 0 {
                let exported = self.namespace_member(symbol - 1, name);

                return if exported == TYPE_NONE {
                    self.imported_static(symbol - 1, name, depth - 1)
                } else {
                    exported
                };
            }

            // An imported enum was brought in whole, and is read here.
            if target != 0 {
                let declared = self.builder.declared_type(target - 1);

                if declared != TYPE_NONE && self.builder.type_field(declared, TY_FLAGS) == TYF_ENUM
                {
                    return self.named_member(declared, name, depth - 1);
                }
            }

            if target == 0
                || (self.builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL
                    && !self.imported_aliases.contains_key(&(target - 1)))
            {
                // What the file's own `declare global` adds comes first.
                if let Some(added) = self.own_added_member(type_id, symbol - 1, name, depth) {
                    return added;
                }

                return self.foreign_reference_member(type_id, symbol - 1, name, depth);
            }

            let declared = self.builder.declared_type(target - 1);
            let found = self.member_type(declared, name, depth - 1);

            return self.applied(type_id, target - 1, found);
        }

        if (shape & TYS_TUPLE) != 0 {
            if is_ascii_name(name, "length") {
                return self.tuple_length(type_id);
            }

            let at = index_of_name(name);

            if at != -1 {
                return self.tuple_index_type(type_id, at as u32);
            }

            // Every other member is the one an array of its elements has.
            let element = self.tuple_element_type(type_id);

            if element == TYPE_NONE {
                return TYPE_NONE;
            }

            let symbol = self.lib_symbol(if (shape & TYS_READONLY) != 0 {
                "ReadonlyArray"
            } else {
                "Array"
            });
            let pool = self.builder.pool_list(&[element]);
            let array = self.builder.intern_type(
                TYF_OBJECT,
                TYS_REFERENCE | TYS_ARRAY | (shape & TYS_READONLY),
                symbol + 1,
                pool,
                0,
            );

            return self.named_member(array, name, depth - 1);
        }

        let name_id = self.builder.string_id(name);

        if name_id != -1 {
            let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
            let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);

            for i in 0..count {
                if i64::from(self.builder.member_field(first + i, TM_NAME)) == name_id
                    && (self.builder.member_field(first + i, TM_FLAGS)
                        & (TMF_INDEX_STRING | TMF_INDEX_NUMBER))
                        == 0
                {
                    let found = self.builder.member_field(first + i, TM_TYPE);

                    if self.marked_name.as_deref() == Some(name) {
                        self.member_marks |= if (self.builder.member_field(first + i, TM_FLAGS)
                            & TMF_DEPRECATED)
                            != 0
                        {
                            MARK_DEPRECATED
                        } else {
                            MARK_PLAIN
                        };
                    }

                    // An optional member may simply be absent, so reading
                    // it produces `undefined` as readily as its type —
                    // which is the checker's answer for `a.b` too.
                    if found != TYPE_NONE
                        && (self.builder.member_field(first + i, TM_FLAGS) & TMF_OPTIONAL) != 0
                    {
                        return self.union(&[found, TYPE_UNDEFINED], 0);
                    }

                    return found;
                }
            }
        }

        // A class's constructor inherits the static members of the classes
        // its instance extends.
        if (shape & TYS_CONSTRUCTOR) != 0 {
            let instance = self.builder.type_field(type_id, TY_DATA1);

            if self.constructors.get(&instance) == Some(&type_id) {
                let pool = self.builder.type_field(instance, TY_DATA0);
                let count = self.builder.pool_count(pool);

                for i in 0..count {
                    let mut base = self.builder.pool_item(pool, i);

                    // A base written with type arguments is a reference.
                    if (self.builder.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0 {
                        let named = self.builder.type_field(base, TY_SYMBOL) - 1;
                        let target = self.builder.symbol_field(named, SY_TARGET);

                        // An imported base's static members are in its file.
                        if self.builder.symbol_field(named, SY_ORIGIN) != TYO_LOCAL {
                            let found = self.base_static(named, name, depth - 1);

                            if found != TYPE_NONE {
                                return found;
                            }
                        }

                        base = if target == 0 {
                            TYPE_NONE
                        } else {
                            self.builder.declared_type(target - 1)
                        };
                    }

                    if let Some(&constructor) = self.constructors.get(&base) {
                        let mut found = self.named_member(constructor, name, depth - 1);

                        if found == TYPE_NONE {
                            found = self.merged_member(constructor, name);
                        }

                        if found != TYPE_NONE {
                            return found;
                        }
                    }
                }
            }

            return TYPE_NONE;
        }

        // Heritage: `extends` bases of classes and interfaces.
        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);

            for i in 0..count {
                let base = self.builder.pool_item(pool, i);
                let own = self.named_member(base, name, depth - 1);
                let found = self.with_companions(base, own, name, depth - 1);

                if found != TYPE_NONE {
                    return found;
                }
            }
        }

        TYPE_NONE
    }

    /// What a type's index signature says a key holds: the signature's own
    /// type, with no `undefined` added, which is the checker's answer
    /// without `noUncheckedIndexedAccess`. A number key is covered by a
    /// number signature first and a string one after; any other key by a
    /// string signature alone. An array and a tuple answer a number key with
    /// what iterating them yields.
    fn index_type(&mut self, type_id: u32, numeric: bool, depth: u32) -> u32 {
        if type_id == TYPE_NONE || depth == 0 {
            return TYPE_NONE;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);
        let shape = self.builder.type_field(type_id, TY_SHAPE);
        let pool = self.builder.type_field(type_id, TY_DATA0);

        // A type parameter is indexed as its constraint is.
        if flags == TYF_TYPE_PARAMETER {
            return self.index_type(pool, numeric, depth - 1);
        }

        // A union first, for the reason `widen()` gives.
        if (flags & (TYF_UNION | TYF_INTERSECTION)) != 0 {
            let every = (flags & TYF_UNION) != 0;
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::new();

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let found = self.index_type(part, numeric, depth - 1);

                if found == TYPE_NONE {
                    if every {
                        return TYPE_NONE;
                    }
                } else if !parts.contains(&found) {
                    parts.push(found);
                }
            }

            if parts.len() < 2 {
                return parts.first().copied().unwrap_or(TYPE_NONE);
            }

            return if every {
                self.union(&parts, 0)
            } else {
                self.intersection(&parts, 0, false)
            };
        }

        if (shape & (TYS_ARRAY | TYS_TUPLE)) != 0 {
            return if numeric {
                self.element_type(type_id)
            } else {
                TYPE_NONE
            };
        }

        if (shape & TYS_REFERENCE) != 0 {
            // Every reference this walk writes carries a symbol.
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target == 0 {
                return TYPE_NONE;
            }

            let declared = self.builder.declared_type(target - 1);
            let found = self.index_type(declared, numeric, depth - 1);

            return self.applied(type_id, target - 1, found);
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);
        let mut string = TYPE_NONE;

        for i in 0..count {
            let member_flags = self.builder.member_field(first + i, TM_FLAGS);

            if numeric && (member_flags & TMF_INDEX_NUMBER) != 0 {
                return self.builder.member_field(first + i, TM_TYPE);
            }

            if string == TYPE_NONE && (member_flags & TMF_INDEX_STRING) != 0 {
                string = self.builder.member_field(first + i, TM_TYPE);
            }
        }

        if string != TYPE_NONE {
            return string;
        }

        // Heritage: `extends` bases of classes and interfaces.
        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            let bases = self.builder.pool_count(pool);

            for i in 0..bases {
                let base = self.builder.pool_item(pool, i);
                let found = self.index_type(base, numeric, depth - 1);

                if found != TYPE_NONE {
                    return found;
                }
            }
        }

        TYPE_NONE
    }

    /// The type of a member under a well-known symbol,
    /// `x[Symbol.iterator]`, read off the list a type keeps of what its
    /// member run leaves out: this file's own record, or the record of the
    /// buffer that declares the type — the standard library's for an array
    /// and for the interface a primitive is boxed as. A union has the
    /// member every constituent has. A tuple, an intersection, an enum, an
    /// import binding, and an object literal do not answer.
    fn symbol_member(&mut self, type_id: u32, name: u32, depth: u32) -> u32 {
        if type_id == TYPE_NONE || depth == 0 {
            return TYPE_NONE;
        }

        // Whatever is read off an `any` is `any`, by any key.
        if type_id == TYPE_ANY {
            return TYPE_ANY;
        }

        // A primitive has the members of the interface it is boxed as.
        if let Some(boxed) = self.boxed_name(type_id) {
            // No other file's member is under a symbol this one made.
            if self.is_made_name(name) {
                return TYPE_NONE;
            }

            let Some(library) = self.library else {
                return TYPE_NONE;
            };
            let units: Vec<u16> = boxed.encode_utf16().collect();
            let declared = self.foreign_declared(library, &units);

            if declared == TYPE_NONE {
                return TYPE_NONE;
            }

            let member = self.builder.string_at(name).to_vec();

            return self.foreign_symbol_member(library, declared, &member, depth);
        }

        if type_id < TYPE_INTRINSIC_COUNT {
            return TYPE_NONE;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);
        let shape = self.builder.type_field(type_id, TY_SHAPE);

        // A type parameter has the members its constraint has.
        if flags == TYF_TYPE_PARAMETER {
            let constraint = self.builder.type_field(type_id, TY_DATA0);

            return self.symbol_member(constraint, name, depth - 1);
        }

        // A union has what every constituent has.
        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::with_capacity(count as usize);

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let found = self.symbol_member(part, name, depth - 1);

                if found == TYPE_NONE {
                    return TYPE_NONE;
                }

                parts.push(found);
            }

            return self.union(&parts, 0);
        }

        // An intersection has what any constituent has, and where several
        // do, all of them at once. A constituent with no answer has to be
        // one that is known to declare no such member.
        if (flags & TYF_INTERSECTION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut parts: Vec<u32> = Vec::with_capacity(count as usize);

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);
                let found = self.symbol_member(part, name, depth - 1);

                if found == TYPE_NONE {
                    if !self.lacks_symbol_members(part, depth - 1) {
                        return TYPE_NONE;
                    }
                } else if !parts.contains(&found) {
                    parts.push(found);
                }
            }

            if parts.len() < 2 {
                return parts.first().copied().unwrap_or(TYPE_NONE);
            }

            return self.intersection(&parts, 0, false);
        }

        if flags != TYF_OBJECT {
            return TYPE_NONE;
        }

        // A tuple has the members an array of its elements has.
        if (shape & TYS_TUPLE) != 0 {
            let element = self.tuple_element_type(type_id);

            if element == TYPE_NONE {
                return TYPE_NONE;
            }

            let symbol = self.lib_symbol(if (shape & TYS_READONLY) != 0 {
                "ReadonlyArray"
            } else {
                "Array"
            });
            let pool = self.builder.pool_list(&[element]);
            let array = self.builder.intern_type(
                TYF_OBJECT,
                TYS_REFERENCE | TYS_ARRAY | (shape & TYS_READONLY),
                symbol + 1,
                pool,
                0,
            );

            return self.symbol_member(array, name, depth - 1);
        }

        if (shape & TYS_REFERENCE) != 0 {
            // An import binding standing where a value does is no instance.
            if (shape & TYS_FOREIGN) != 0 {
                return TYPE_NONE;
            }

            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);
            let origin = self.builder.symbol_field(symbol - 1, SY_ORIGIN);

            // A name this file does not declare is read where it is declared.
            if target == 0
                || (origin != TYO_LOCAL && !self.imported_aliases.contains_key(&(target - 1)))
            {
                // A symbol of another file than the type's is no key to it.
                if self.is_made_name(name) {
                    let shared = match self.source_of(symbol - 1) {
                        Some(from) => self.shares_symbol(from, name),
                        None => false,
                    };

                    if !shared {
                        return TYPE_NONE;
                    }
                }

                let member = self.builder.string_at(name).to_vec();

                return self.foreign_reference_symbol_member(type_id, symbol - 1, &member, depth);
            }

            if origin != TYO_LOCAL {
                return TYPE_NONE;
            }

            let declared = self.builder.declared_type(target - 1);
            let found = self.symbol_member(declared, name, depth - 1);

            return self.applied(type_id, target - 1, found);
        }

        let extra = self.builder.extra_members(type_id);
        let length = if extra == 0 {
            0
        } else {
            self.builder.pool_count(extra)
        };
        let mut at = 1;

        while at < length {
            let found = self.builder.pool_item(extra, at + TM_FLAGS as u32);

            if (found & TMF_SYMBOL) != 0
                && self.builder.pool_item(extra, at + TM_NAME as u32) == name
            {
                let stated = self.builder.pool_item(extra, at + TM_TYPE as u32);

                // An optional member may be absent, as one under a name.
                return if stated != TYPE_NONE && (found & TMF_OPTIONAL) != 0 {
                    self.union(&[stated, TYPE_UNDEFINED], 0)
                } else {
                    stated
                };
            }

            at += MEMBER_WORDS as u32;
        }

        // A class's constructor inherits the static members of the classes
        // its instance extends: those of this file, and what the
        // standard library's constructor of a class of its own declares,
        // since a base of another file has its statics there. One that
        // extends nothing is a
        // function like any other, and has what `Function` declares,
        // `[Symbol.hasInstance]` say, where every static member it has
        // is known.
        if (shape & TYS_CONSTRUCTOR) != 0 {
            let instance = self.builder.type_field(type_id, TY_DATA1);

            if self.constructors.get(&instance) != Some(&type_id) {
                return TYPE_NONE;
            }

            let pool = self.builder.type_field(instance, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut alone = !self.open_statics.contains(&instance);

            for i in 0..count {
                let mut extended = self.builder.pool_item(pool, i);
                let mut library = TYPE_NONE;

                // A base written with type arguments is a reference.
                if (self.builder.type_field(extended, TY_SHAPE) & TYS_REFERENCE) != 0 {
                    let named = self.builder.type_field(extended, TY_SYMBOL) - 1;
                    let target = self.builder.symbol_field(named, SY_TARGET);

                    // A static member under an unnamed key may be this one.
                    library = if !self.open_statics.contains(&instance) {
                        self.library_static_symbol(named, name, depth - 1)
                    } else {
                        TYPE_NONE
                    };
                    extended = if target == 0
                        || self.builder.symbol_field(named, SY_ORIGIN) != TYO_LOCAL
                    {
                        TYPE_NONE
                    } else {
                        self.builder.declared_type(target - 1)
                    };
                }

                let found = match self.constructors.get(&extended).copied() {
                    Some(base) => self.symbol_member(base, name, depth - 1),
                    None => library,
                };

                // A base answers for itself, `Function` and all.
                alone = false;

                if found != TYPE_NONE {
                    return found;
                }
            }

            if !alone || self.is_made_name(name) {
                return TYPE_NONE;
            }

            let Some(library) = self.library else {
                return TYPE_NONE;
            };
            let units: Vec<u16> = "Function".encode_utf16().collect();
            let declared = self.foreign_declared(library, &units);

            if declared == TYPE_NONE {
                return TYPE_NONE;
            }

            let member = self.builder.string_at(name).to_vec();

            return self.foreign_symbol_member(library, declared, &member, depth);
        }

        // Heritage: `extends` bases of classes and interfaces.
        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);

            for i in 0..count {
                let base = self.builder.pool_item(pool, i);
                let found = self.symbol_member(base, name, depth - 1);

                if found != TYPE_NONE {
                    return found;
                }
            }
        }

        TYPE_NONE
    }

    /// A member under a well-known symbol of the constructor of a class
    /// the standard library declares, `Array[Symbol.species]`: what the
    /// interface that types the value of that name declares,
    /// `ArrayConstructor`, and where it surely declares none, what
    /// `Function` does, as for any function.
    fn library_static_symbol(&mut self, named: u32, name: u32, depth: u32) -> u32 {
        let Some(library) = self.library else {
            return TYPE_NONE;
        };

        if depth == 0
            || self.builder.symbol_field(named, SY_ORIGIN) != TYO_LIB
            || self.is_made_name(name)
        {
            return TYPE_NONE;
        }

        let types = self.sources[library].types;
        let written = self
            .builder
            .string_at(self.builder.symbol_field(named, SY_NAME))
            .to_vec();
        let mut value = match types.export_of(&written) {
            Some(entry) => types.export_field(entry, EX_VALUE),
            None => TYPE_NONE,
        };

        // The value is typed by a name: the interface of its constructor.
        if value >= TYPE_INTRINSIC_COUNT && (types.type_field(value, TY_SHAPE) & TYS_REFERENCE) != 0
        {
            let target = types.symbol_field(types.type_field(value, TY_SYMBOL) - 1, SY_TARGET);

            value = if target == 0 {
                TYPE_NONE
            } else {
                types.declared_type(target - 1)
            };
        }

        if value < TYPE_INTRINSIC_COUNT
            || types.type_field(value, TY_FLAGS) != TYF_OBJECT
            || (types.type_field(value, TY_SHAPE) & !(TYS_INEXACT | TYS_CALLABLE)) != TYS_INTERFACE
            || types.type_parameters(value) != 0
        {
            return TYPE_NONE;
        }

        let member = self.builder.string_at(name).to_vec();
        let found = self.foreign_symbol_member(library, value, &member, depth);

        if found != TYPE_NONE || !self.foreign_lacks_symbols(library, value, depth) {
            return found;
        }

        let units: Vec<u16> = "Function".encode_utf16().collect();
        let declared = self.foreign_declared(library, &units);

        if declared == TYPE_NONE {
            TYPE_NONE
        } else {
            self.foreign_symbol_member(library, declared, &member, depth)
        }
    }

    /// Whether an interface of the standard library is known to have
    /// nothing a symbol is read by but the members
    /// `foreign_symbol_member()` reads: a record that leaves out no more
    /// than its call and construct signatures, that nothing adds to,
    /// with no index signature, and whose bases are all the same. A
    /// record marked inexact with no list of what it leaves out is one
    /// with signatures alone, since the library computes no key but
    /// from a well-known symbol, which makes a list.
    fn foreign_lacks_symbols(&mut self, source: usize, declared: u32, depth: u32) -> bool {
        let types = self.sources[source].types;
        let shape = types.type_field(declared, TY_SHAPE);
        let extra = types.list_items(types.extra_members(declared));

        // What an inexact record leaves out is listed, or not known.
        if depth == 0
            || (shape & !(TYS_INEXACT | TYS_CALLABLE)) != TYS_INTERFACE
            || ((shape & TYS_INEXACT) != 0
                && if extra.is_empty() {
                    (shape & TYS_CALLABLE) == 0
                } else {
                    extra[0] != 1
                })
            || (self.library == Some(source)
                && !self.globals.is_empty()
                && !self.added_to(source, declared).is_empty())
            || self.is_added_to(source, declared)
            || !self.merged_parts(source, declared).is_empty()
        {
            return false;
        }

        let named = types.type_field(declared, TY_SYMBOL);

        if named == 0 {
            return false;
        }

        let global = types.string(types.symbol_field(named - 1, SY_NAME)).to_vec();

        if self.adds_to_global(&global) {
            return false;
        }

        let first = types.type_field(declared, TY_MEMBER_FIRST);
        let count = types.type_field(declared, TY_MEMBER_COUNT);

        for member in first..first + count {
            if (types.member_field(member, TM_FLAGS) & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) != 0 {
                return false;
            }
        }

        let mut at = 1;

        // A signature keyed by a symbol is kept beside the run.
        while at < extra.len() {
            if (extra[at + TM_FLAGS] & TMF_SYMBOL) == 0 {
                return false;
            }

            at += MEMBER_WORDS;
        }

        let bases = types.list_items(types.type_field(declared, TY_DATA0));

        for &written_base in &bases {
            let mut base = written_base;

            // A base named with type arguments is a reference to follow.
            if (types.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0 {
                let target = types.symbol_field(types.type_field(base, TY_SYMBOL) - 1, SY_TARGET);

                base = if target == 0 {
                    TYPE_NONE
                } else {
                    types.declared_type(target - 1)
                };
            }

            if base == TYPE_NONE || !self.foreign_lacks_symbols(source, base, depth - 1) {
                return false;
            }
        }

        true
    }

    /// What a type's index signature says a symbol holds, `only[key]` for
    /// an `interface Only { [k: symbol]: number }`: a signature keyed by
    /// `symbol`, and a string signature where there is none, which is
    /// what the checker reads a symbol by too. A member under the symbol
    /// comes before either, so the answer is given only for a class, an
    /// interface, or a type literal of this file whose record is known to
    /// hold every such member, bases and all, and to hold none under this
    /// symbol. `SYMBOL_INDEX_ABSENT` where the type surely has neither a
    /// member nor a signature, and `TYPE_NONE` where that is not known.
    fn symbol_index(&mut self, type_id: u32, name: u32, depth: u32) -> u32 {
        if type_id < TYPE_INTRINSIC_COUNT || depth == 0 {
            return TYPE_NONE;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if self.builder.type_field(type_id, TY_FLAGS) != TYF_OBJECT {
            return TYPE_NONE;
        }

        if (shape & TYS_REFERENCE) != 0 {
            if (shape & (TYS_FOREIGN | TYS_ARRAY)) != 0 {
                return TYPE_NONE;
            }

            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target == 0 || self.builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL {
                return TYPE_NONE;
            }

            let declared = self.builder.declared_type(target - 1);
            let found = self.symbol_index(declared, name, depth - 1);

            return if found == TYPE_NONE || found == SYMBOL_INDEX_ABSENT {
                found
            } else {
                self.applied(type_id, target - 1, found)
            };
        }

        let extra = self.builder.extra_members(type_id);
        let length = if extra == 0 {
            0
        } else {
            self.builder.pool_count(extra)
        };

        // A record marked inexact for anything but its list leaves out
        // members no list says, and a list that is short leaves out more.
        if (shape & !(TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS | TYS_INEXACT)) != 0
            || (if extra == 0 {
                (shape & TYS_INEXACT) != 0
            } else {
                self.builder.pool_item(extra, 0) == 0
            })
        {
            return TYPE_NONE;
        }

        let mut found = SYMBOL_INDEX_ABSENT;
        let mut at = 1;

        while at < length {
            let flags = self.builder.pool_item(extra, at + TM_FLAGS as u32);

            if (flags & TMF_INDEX_KEYED) != 0 {
                // A key that is a union or a pattern may cover the symbol.
                if self.builder.pool_item(extra, at + TM_NAME as u32) != TYPE_SYMBOL {
                    return TYPE_NONE;
                }

                if found == SYMBOL_INDEX_ABSENT {
                    found = self.builder.pool_item(extra, at + TM_TYPE as u32);
                }
            } else if (flags & TMF_SYMBOL) == 0
                || self.builder.pool_item(extra, at + TM_NAME as u32) == name
            {
                // The member itself, which had no type to read.
                return TYPE_NONE;
            }

            at += MEMBER_WORDS as u32;
        }

        if found == TYPE_NONE {
            return TYPE_NONE;
        }

        if found == SYMBOL_INDEX_ABSENT {
            let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
            let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);

            for i in 0..count {
                if (self.builder.member_field(first + i, TM_FLAGS) & TMF_INDEX_STRING) != 0 {
                    found = self.builder.member_field(first + i, TM_TYPE);

                    if found == TYPE_NONE {
                        return TYPE_NONE;
                    }

                    break;
                }
            }
        }

        // A base's member comes before this type's signature.
        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let bases = self.builder.pool_count(pool);

            for i in 0..bases {
                let base = self.builder.pool_item(pool, i);
                let inherited = self.symbol_index(base, name, depth - 1);

                if inherited == TYPE_NONE {
                    return TYPE_NONE;
                }

                if found == SYMBOL_INDEX_ABSENT {
                    found = inherited;
                }
            }
        }

        found
    }

    /// Whether a type is known to declare no member under any symbol: a
    /// class, an interface, or a type literal of this file whose record
    /// leaves nothing out, with no index signature a symbol could be read
    /// through and no base that might have one. Anything else is not
    /// known, which is not the same as having none.
    fn lacks_symbol_members(&mut self, type_id: u32, depth: u32) -> bool {
        if type_id < TYPE_INTRINSIC_COUNT || depth == 0 {
            return false;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if self.builder.type_field(type_id, TY_FLAGS) != TYF_OBJECT {
            return false;
        }

        if (shape & TYS_REFERENCE) != 0 {
            if (shape & (TYS_FOREIGN | TYS_ARRAY)) != 0 {
                return false;
            }

            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target == 0 || self.builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL {
                return false;
            }

            let declared = self.builder.declared_type(target - 1);

            return self.lacks_symbol_members(declared, depth - 1);
        }

        // A function has `Function`'s, and the rest are no plain object.
        if (shape & !(TYS_CLASS | TYS_INTERFACE | TYS_ANONYMOUS)) != 0
            || self.builder.extra_members(type_id) != 0
        {
            return false;
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);

        for i in 0..count {
            if (self.builder.member_field(first + i, TM_FLAGS)
                & (TMF_INDEX_STRING | TMF_INDEX_NUMBER))
                != 0
            {
                return false;
            }
        }

        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let bases = self.builder.pool_count(pool);

            for i in 0..bases {
                let base = self.builder.pool_item(pool, i);

                if !self.lacks_symbol_members(base, depth - 1) {
                    return false;
                }
            }
        }

        true
    }

    /// A member under a well-known symbol read through a reference to a
    /// type another buffer declares: `[Symbol.iterator]` on a
    /// `Map<string, number>`, and on a `string[]`, which is the library's
    /// `Array`. `foreign_reference_member()`, for a symbol.
    fn foreign_reference_symbol_member(
        &mut self,
        reference: u32,
        symbol: u32,
        name: &[u16],
        depth: u32,
    ) -> u32 {
        // A global several scripts declare is asked of the first.
        let Some(source) = self
            .source_of(symbol)
            .or_else(|| self.merged_global(symbol).first().copied())
        else {
            return TYPE_NONE;
        };
        let declared = match self.hidden_declared.get(&symbol) {
            Some(&hidden) => hidden,
            None => {
                let declared_name = self
                    .builder
                    .string_at(self.builder.symbol_field(symbol, SY_NAME))
                    .to_vec();

                self.foreign_declared(source, &declared_name)
            }
        };

        if declared == TYPE_NONE {
            return TYPE_NONE;
        }

        let found = self.foreign_symbol_member(source, declared, name, depth);

        if found < TYPE_INTRINSIC_COUNT {
            return found;
        }

        if let Some(&known) = self.applied_memo.get(&(reference, found)) {
            return known;
        }

        let args = self.builder.type_field(reference, TY_DATA0);
        let type_id = self.apply_foreign(source, declared, args, found);

        self.applied_memo.insert((reference, found), type_id);

        type_id
    }

    /// Whether the file may itself declare more of a global: a name one of
    /// its `declare global` blocks declares, or one a statement at its top
    /// level does, which in a script is the global.
    fn adds_to_global(&mut self, name: &[u16]) -> bool {
        if let Some(&adds) = self.added_globals.get(name) {
            return adds;
        }

        let ast = self.ast;
        let body = ast.field(ast.root, NODE_A);
        let size = ast.raw_list_size(body);
        let adds = self
            .own_globals
            .as_ref()
            .is_some_and(|own| own.contains_key(name))
            || (0..size).any(|i| self.declares_name(ast.raw_list_item(body, i), name));

        self.added_globals.insert(name.to_vec(), adds);

        adds
    }

    /// The type of a member under a well-known symbol of a global class
    /// or interface several scripts declare: the member's, where one
    /// declaration alone writes it once and every declaration lists all
    /// it has. Two that write it write overloads, or one property twice,
    /// and a base's is not looked for.
    fn merged_symbol_member(
        &mut self,
        parts: &[usize],
        toward: usize,
        declared: u32,
        name: &[u16],
    ) -> u32 {
        let types = self.sources[toward].types;
        let global = types
            .string(types.symbol_field(types.type_field(declared, TY_SYMBOL) - 1, SY_NAME))
            .to_vec();
        let mut owner: Option<usize> = None;
        let mut found = TYPE_NONE;
        let mut optional = false;

        for &part in parts {
            let foreign = self.sources[part].types;
            let record = self.foreign_declared(part, &global);
            let extra = foreign.list_items(foreign.extra_members(record));

            if (foreign.type_field(record, TY_SHAPE) & TYS_INEXACT) != 0
                && (extra.is_empty() || extra[0] == 0)
            {
                return TYPE_NONE;
            }

            let mut at = 1;

            while at < extra.len() {
                let flags = extra[at + TM_FLAGS];

                if (flags & TMF_SYMBOL) != 0 && foreign.string(extra[at + TM_NAME]) == name {
                    if owner.is_some() {
                        return TYPE_NONE;
                    }

                    owner = Some(part);
                    found = extra[at + TM_TYPE];
                    optional = (flags & TMF_OPTIONAL) != 0;
                }

                at += MEMBER_WORDS;
            }
        }

        let Some(owner) = owner else {
            return TYPE_NONE;
        };
        let brought = self.import_type(owner, found, FOREIGN_DEPTH);
        let read = if brought != TYPE_NONE && optional {
            self.union(&[brought, TYPE_UNDEFINED], 0)
        } else {
            brought
        };

        self.reparametered(owner, toward, &global, read)
    }

    /// The type of a member under a well-known symbol of a class or
    /// interface another buffer holds, brought into this one:
    /// `foreign_member()`, read off the list beside the member run. A type
    /// another buffer or the file itself adds to is not read, since what
    /// is added may be an overload of the member; a global several
    /// scripts declare is read where one of them alone has the member.
    fn foreign_symbol_member(
        &mut self,
        source: usize,
        declared: u32,
        name: &[u16],
        depth: u32,
    ) -> u32 {
        if depth == 0
            || (self.library == Some(source)
                && !self.globals.is_empty()
                && !self.added_to(source, declared).is_empty())
            || self.is_added_to(source, declared)
        {
            return TYPE_NONE;
        }

        let parts = self.merged_parts(source, declared);

        let types = self.sources[source].types;
        let origin = self.sources[source].origin;

        if origin == TYO_LIB || origin == TYO_GLOBAL {
            let named = types.type_field(declared, TY_SYMBOL);

            if named != 0 {
                let global = types.string(types.symbol_field(named - 1, SY_NAME)).to_vec();

                if self.adds_to_global(&global) {
                    return TYPE_NONE;
                }
            }
        }

        if !parts.is_empty() {
            // A made symbol is one buffer's, and these are several.
            return if starts_with_ascii_units(name, "[Symbol.") {
                self.merged_symbol_member(&parts, source, declared, name)
            } else {
                TYPE_NONE
            };
        }

        let extra = types.list_items(types.extra_members(declared));
        let mut at = 1;

        while at < extra.len() {
            let flags = extra[at + TM_FLAGS];

            if (flags & TMF_SYMBOL) != 0 && types.string(extra[at + TM_NAME]) == name {
                let type_id = self.import_type(source, extra[at + TM_TYPE], FOREIGN_DEPTH);

                // An optional member may be absent, as one under a name.
                return if type_id != TYPE_NONE && (flags & TMF_OPTIONAL) != 0 {
                    self.union(&[type_id, TYPE_UNDEFINED], 0)
                } else {
                    type_id
                };
            }

            at += MEMBER_WORDS;
        }

        let bases = types.list_items(types.type_field(declared, TY_DATA0));

        for &written_base in &bases {
            let mut base = written_base;
            let mut args = 0;

            // A base named with type arguments is a reference to follow.
            if (types.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0 {
                let symbol = types.type_field(base, TY_SYMBOL) - 1;
                let target = types.symbol_field(symbol, SY_TARGET);

                args = types.type_field(base, TY_DATA0);
                base = if target == 0 {
                    types.record_of(symbol).unwrap_or(TYPE_NONE)
                } else {
                    types.declared_type(target - 1)
                };
            }

            if base == TYPE_NONE
                || (types.type_field(base, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) == 0
                || (types.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0
            {
                continue;
            }

            let found = self.foreign_symbol_member(source, base, name, depth - 1);

            if found == TYPE_NONE {
                continue;
            }

            if found < TYPE_INTRINSIC_COUNT {
                return found;
            }

            let written = types.list_items(args);
            let mut local: Vec<u32> = Vec::with_capacity(written.len());

            for &argument in &written {
                local.push(self.import_type(source, argument, FOREIGN_DEPTH));
            }

            let pool = if local.is_empty() {
                0
            } else {
                self.builder.pool_list(&local)
            };

            return self.apply_foreign(source, base, pool, found);
        }

        TYPE_NONE
    }

    /// The type a computed read produces, from the object's type and the
    /// key's. A key of one literal type names a member; a `string` or a
    /// `number` key is read through an index signature; a tuple is read by
    /// position and an array by element.
    fn keyed_member(&mut self, object: u32, index: u32) -> u32 {
        let target = self.aliased_type(object);

        // Whatever is read off an `any` is `any`, by any key.
        if target == TYPE_ANY {
            return TYPE_ANY;
        }

        let shape = self.builder.type_field(target, TY_SHAPE);
        let flags = if index == TYPE_NONE {
            0
        } else {
            self.builder.type_field(index, TY_FLAGS)
        };

        if (shape & TYS_TUPLE) != 0 && (flags & TYF_NUMBER_LITERAL) != 0 {
            let at = self.numeric_literal_value(index);

            return if at >= 0 {
                self.tuple_index_type(target, at as u32)
            } else {
                TYPE_NONE
            };
        }

        // A string key names a member — `arr["length"]` is a number — and
        // only an index reads an element. A symbol is no index either.
        if (shape & TYS_ARRAY) != 0
            && (flags & (TYF_STRING_LIKE | TYF_SYMBOL | TYF_UNIQUE_SYMBOL)) == 0
        {
            let pool = self.builder.type_field(target, TY_DATA0);

            return if self.builder.pool_count(pool) > 0 {
                self.builder.pool_item(pool, 0)
            } else {
                TYPE_NONE
            };
        }

        if flags == TYF_STRING_LITERAL {
            let name = self
                .builder
                .string_at(self.builder.type_field(index, TY_DATA0))
                .to_vec();

            return self.member_type(object, &name, MEMBER_LOOKUP_DEPTH);
        }

        if flags == TYF_NUMBER_LITERAL {
            let at = self.numeric_literal_value(index);

            if at < 0 {
                return TYPE_NONE;
            }

            let name: Vec<u16> = at.to_string().encode_utf16().collect();

            return self.member_type(object, &name, MEMBER_LOOKUP_DEPTH);
        }

        if index == TYPE_STRING || index == TYPE_NUMBER {
            return self.index_type(object, index == TYPE_NUMBER, MEMBER_LOOKUP_DEPTH);
        }

        TYPE_NONE
    }

    //-------------------------------------------------------------------------
    // Annotation conversion
    //-------------------------------------------------------------------------

    /// The type a `TSTypeAnnotation` wrapper denotes.
    fn annotated(&mut self, annotation: u32) -> u32 {
        if annotation == 0 {
            return TYPE_NONE;
        }

        let inner = self.ast.field(annotation, NODE_A);

        self.convert(inner)
    }

    /// Converts a written type to a type record, memoized per node.
    fn convert(&mut self, node: u32) -> u32 {
        if let Some(&type_id) = self.node_type_memo.get(&node) {
            return type_id;
        }

        let type_id = self.convert_uncached(node);

        self.node_type_memo.insert(node, type_id);
        self.record(node, type_id);

        type_id
    }

    /// The conversion behind `convert()`.
    fn convert_uncached(&mut self, node: u32) -> u32 {
        let ast = self.ast;

        match ast.kind(node) {
            N_TS_ANY_KEYWORD => TYPE_ANY,
            N_TS_UNKNOWN_KEYWORD => TYPE_UNKNOWN,
            N_TS_NEVER_KEYWORD => TYPE_NEVER,
            N_TS_VOID_KEYWORD => TYPE_VOID,
            N_TS_UNDEFINED_KEYWORD => TYPE_UNDEFINED,
            N_TS_NULL_KEYWORD => TYPE_NULL,
            N_TS_STRING_KEYWORD => TYPE_STRING,
            N_TS_NUMBER_KEYWORD => TYPE_NUMBER,
            N_TS_BIG_INT_KEYWORD => TYPE_BIGINT,
            N_TS_BOOLEAN_KEYWORD => TYPE_BOOLEAN,
            N_TS_SYMBOL_KEYWORD => TYPE_SYMBOL,
            N_TS_OBJECT_KEYWORD => TYPE_OBJECT,

            N_TS_LITERAL_TYPE => {
                let literal = ast.field(node, NODE_A);

                self.literal_type(literal)
            }

            N_TS_TEMPLATE_LITERAL_TYPE => self.template_type(node),

            N_TS_UNION_TYPE => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);
                let mut parts: Vec<u32> = Vec::new();

                for i in 0..size {
                    let item = ast.raw_list_item(list, i);

                    parts.push(self.convert(item));
                }

                self.union(&parts, node)
            }

            N_TS_INTERSECTION_TYPE => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);
                let mut parts: Vec<u32> = Vec::new();

                for i in 0..size {
                    let item = ast.raw_list_item(list, i);

                    parts.push(self.convert(item));
                }

                let keep_empty = self.keeps_empty_object(list, &parts);

                self.intersection(&parts, node, keep_empty)
            }

            N_TS_ARRAY_TYPE => {
                let element = self.convert(ast.field(node, NODE_A));

                self.array_type(element, node, false)
            }

            N_TS_TUPLE_TYPE => self.tuple_type(node, false),

            N_TS_FUNCTION_TYPE => self.signature_type(
                ast.field(node, NODE_A),
                ast.field(node, NODE_B),
                ast.field(node, NODE_C),
                false,
                false,
                node,
            ),

            N_TS_CONSTRUCTOR_TYPE => {
                let instance = self.annotated(ast.field(node, NODE_B));
                let pool = self.parameter_pool(ast.field(node, NODE_A));
                let handle = self.handle(node);
                let made = self.builder.add_type(
                    TYF_OBJECT,
                    TYS_FUNCTION | TYS_CONSTRUCTOR,
                    0,
                    pool,
                    instance,
                    0,
                    0,
                    handle,
                );

                if self.pool_markers != 0 {
                    self.builder.set_parameter_markers(made, self.pool_markers);
                }

                made
            }

            N_TS_TYPE_LITERAL => {
                let (first, count, extra) = self.signature_members(ast.field(node, NODE_A));
                let handle = self.handle(node);
                let made = self.builder.add_type(
                    TYF_OBJECT,
                    TYS_ANONYMOUS | extra,
                    0,
                    0,
                    0,
                    first,
                    count,
                    handle,
                );

                self.note_signatures(made);

                made
            }

            N_TS_TYPE_REFERENCE => self.type_reference(node),

            N_TS_TYPE_QUERY => self.type_query(node),

            N_TS_THIS_TYPE => self.polymorphic_this(node),

            // A predicate signature returns a boolean — unless it asserts,
            // in which case it returns nothing at all.
            // `readonly` is the one type operator that is modeled: `keyof`
            // and `unique` compute a type, where `readonly` only marks one.
            // `readonly` only marks a type. `keyof` computes one, which is
            // done where the operand's members are all in this file, and
            // `unique symbol` is a symbol type of the declaration's own.
            N_TS_TYPE_OPERATOR => {
                let operator = ast.field(node, NODE_B);

                if operator == T_READONLY {
                    return self.readonly_type(node);
                }

                if operator == T_UNIQUE {
                    let handle = self.handle(node);

                    return self
                        .builder
                        .add_type(TYF_UNIQUE_SYMBOL, 0, 0, 0, 0, 0, 0, handle);
                }

                let keys = if operator == T_KEYOF {
                    self.keyof_type(node)
                } else {
                    TYPE_NONE
                };

                if keys == TYPE_NONE {
                    self.deferred(node)
                } else {
                    keys
                }
            }

            N_TS_INDEXED_ACCESS_TYPE => {
                let found = self.indexed_access_type(node);

                if found == TYPE_NONE {
                    self.deferred(node)
                } else {
                    found
                }
            }

            N_TS_TYPE_PREDICATE => {
                if ast.field(node, NODE_C) == 1 {
                    TYPE_VOID
                } else {
                    TYPE_BOOLEAN
                }
            }

            // Named, optional, and rest elements exist only inside tuples,
            // and `tuple_element()` unwraps them there; everything else
            // unmodeled defers.
            _ => self.deferred(node),
        }
    }

    /// The type `keyof T` denotes: the union of the names `T` declares, each
    /// as a literal type, and `TYPE_NONE` when the names are not all known.
    fn keyof_type(&mut self, node: u32) -> u32 {
        let operand = self.convert(self.ast.field(node, NODE_A));
        let mut keys: Vec<u32> = Vec::new();

        if !self.keys_of(operand, MEMBER_LOOKUP_DEPTH, &mut keys) {
            return TYPE_NONE;
        }

        if keys.is_empty() {
            TYPE_NEVER
        } else {
            self.union(&keys, node)
        }
    }

    /// Collects the keys of an object type: a literal type for each named
    /// member, `string | number` for a string index signature and `number`
    /// for a number one. Only a type whose members are stated in full and
    /// for good answers: an exact type literal, by itself or behind a name
    /// with no type arguments. An interface does not, since any other
    /// declaration of it — in another file, too — adds to its keys; nor
    /// does a class, whose private members are no keys. `false` when the
    /// keys are not all known.
    fn keys_of(&mut self, type_id: u32, depth: u32, keys: &mut Vec<u32>) -> bool {
        if type_id == TYPE_NONE || depth == 0 {
            return false;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if self.builder.type_field(type_id, TY_FLAGS) != TYF_OBJECT {
            return false;
        }

        if shape == TYS_REFERENCE {
            if self.builder.type_field(type_id, TY_DATA0) != 0 {
                return false;
            }

            // Every reference this walk writes carries a symbol.
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);
            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            if target == 0 {
                return false;
            }

            let declared = self.declared_ahead(target - 1);

            return self.keys_of(declared, depth - 1, keys);
        }

        // Only a type literal is closed. An interface can be added to by
        // another declaration of it, in this file or in any other, and a
        // class's private members are no keys.
        if shape != TYS_ANONYMOUS {
            return false;
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);

        for i in 0..count {
            let flags = self.builder.member_field(first + i, TM_FLAGS);

            if (flags & TMF_INDEX_STRING) != 0 {
                keys.push(TYPE_STRING);
                keys.push(TYPE_NUMBER);
                continue;
            }

            if (flags & TMF_INDEX_NUMBER) != 0 {
                keys.push(TYPE_NUMBER);
                continue;
            }

            let name_id = self.builder.member_field(first + i, TM_NAME);
            let name = self.builder.string_at(name_id);
            let code = name.first().copied().unwrap_or(0);

            // A key written as a number is the number it spells, which is
            // read here only from an index's plain digits.
            if index_of_name(name) != -1 {
                keys.push(
                    self.builder
                        .intern_type(TYF_NUMBER_LITERAL, 0, 0, name_id, 0),
                );
            } else if (48..=57).contains(&code) || code == 46 {
                return false;
            } else {
                keys.push(
                    self.builder
                        .intern_type(TYF_STRING_LITERAL, 0, 0, name_id, 0),
                );
            }
        }

        true
    }

    /// The type an indexed access type denotes, `T[K]`: what reading the
    /// key off the object type gives, for a key that is one literal type, a
    /// union of them, `string`, or `number`. `TYPE_NONE` when the read is
    /// not settled here.
    fn indexed_access_type(&mut self, node: u32) -> u32 {
        let object = self.convert(self.ast.field(node, NODE_A));
        let index = self.convert(self.ast.field(node, NODE_B));
        let shape = self.builder.type_field(object, TY_SHAPE);

        let key = self.aliased_type(index);
        let flags = self.builder.type_field(key, TY_FLAGS);

        if (flags & TYF_UNION) == 0 {
            return self.accessed_type(object, key);
        }

        let pool = self.builder.type_field(key, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut parts: Vec<u32> = Vec::with_capacity(count as usize);

        for i in 0..count {
            let part = self.aliased_type(self.builder.pool_item(pool, i));
            let found = self.accessed_type(object, part);

            if found == TYPE_NONE {
                return TYPE_NONE;
            }

            parts.push(found);
        }

        self.union(&parts, node)
    }

    /// What one key of an indexed access type reads; the key is no union
    /// and no alias. `TYPE_NONE` for a key that settles nothing.
    fn accessed_type(&mut self, object: u32, key: u32) -> u32 {
        let flags = self.builder.type_field(key, TY_FLAGS);

        if flags == TYF_STRING_LITERAL
            || flags == TYF_NUMBER_LITERAL
            || key == TYPE_STRING
            || key == TYPE_NUMBER
        {
            self.keyed_member(object, key)
        } else {
            TYPE_NONE
        }
    }

    /// The type a template literal type denotes. One with no placeholder is
    /// the string literal it spells. Any other is a record of its pattern:
    /// the text parts around the placeholders, escapes resolved, and the
    /// placeholders' types.
    fn template_type(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let quasis = ast.field(node, NODE_A);
        let types = ast.field(node, NODE_B);
        let holes = ast.raw_list_size(types);
        let mut type_ids: Vec<u32> = Vec::with_capacity(holes as usize);
        let mut text_ids: Vec<u32> = Vec::new();

        for i in 0..holes {
            type_ids.push(self.convert(ast.raw_list_item(types, i)));
        }

        for i in 0..ast.raw_list_size(quasis) {
            let quasi = ast.raw_list_item(quasis, i);
            let raw =
                &ast.source[ast.field(quasi, NODE_A) as usize..ast.field(quasi, NODE_B) as usize];

            text_ids.push(self.builder.intern(&template_text(raw)));
        }

        if holes == 0 && text_ids.len() == 1 {
            return self
                .builder
                .intern_type(TYF_STRING_LITERAL, 0, 0, text_ids[0], 0);
        }

        // A pattern always has one more text part than it has placeholders.
        if text_ids.len() != holes as usize + 1 {
            return self.builder.intern_type(TYF_TEMPLATE_LITERAL, 0, 0, 0, 0);
        }

        let spelled = self.spell_template(&text_ids, &type_ids, node);

        if spelled != TYPE_NONE {
            return spelled;
        }

        let key = (text_ids, type_ids);

        if let Some(&type_id) = self.templates.get(&key) {
            return type_id;
        }

        let parts = self.builder.pool_list(&key.0);
        let placeholders = self.builder.pool_list(&key.1);
        let handle = self.handle(node);
        let type_id = self.builder.add_type(
            TYF_TEMPLATE_LITERAL,
            0,
            0,
            parts,
            placeholders,
            0,
            0,
            handle,
        );

        self.templates.insert(key, type_id);

        type_id
    }

    /// The union of string literals a template literal type spells out when
    /// every placeholder is a literal type or a union of them. `TYPE_NONE`
    /// when a placeholder is anything else or the strings are too many to
    /// list.
    fn spell_template(&mut self, text_ids: &[u32], type_ids: &[u32], node: u32) -> u32 {
        let mut texts: Vec<Vec<u16>> = vec![self.builder.string_at(text_ids[0]).to_vec()];

        for (i, &type_id) in type_ids.iter().enumerate() {
            let type_id = self.aliased_type(type_id);
            let mut spellings: Vec<Vec<u16>> = Vec::new();

            if (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) != 0 {
                let pool = self.builder.type_field(type_id, TY_DATA0);
                let count = self.builder.pool_count(pool);

                for j in 0..count {
                    let part = self.aliased_type(self.builder.pool_item(pool, j));

                    match self.spelling(part) {
                        Some(spelling) => spellings.push(spelling),
                        None => return TYPE_NONE,
                    }
                }
            } else if type_id == TYPE_BOOLEAN {
                // `boolean` is `false | true`, in the checker's order.
                spellings.push("false".encode_utf16().collect());
                spellings.push("true".encode_utf16().collect());
            } else {
                match self.spelling(type_id) {
                    Some(spelling) => spellings.push(spelling),
                    None => return TYPE_NONE,
                }
            }

            if texts.len() * spellings.len() > INTERSECTION_ALTERNATIVES {
                return TYPE_NONE;
            }

            let after = self.builder.string_at(text_ids[i + 1]).to_vec();
            let mut next: Vec<Vec<u16>> = Vec::with_capacity(texts.len() * spellings.len());

            for text in &texts {
                for spelling in &spellings {
                    let mut joined = text.clone();

                    joined.extend_from_slice(spelling);
                    joined.extend_from_slice(&after);
                    next.push(joined);
                }
            }

            texts = next;
        }

        let mut parts: Vec<u32> = Vec::with_capacity(texts.len());

        for text in &texts {
            let value = self.builder.intern(text);

            parts.push(
                self.builder
                    .intern_type(TYF_STRING_LITERAL, 0, 0, value, 0),
            );
        }

        self.union(&parts, node)
    }

    /// How a literal type is spelled inside a template: a string as itself,
    /// a whole number by its digits, `true` and `false` by name. `None`
    /// for a type that spells no one string here — a number written any
    /// other way among them.
    fn spelling(&self, type_id: u32) -> Option<Vec<u16>> {
        if type_id == TYPE_TRUE {
            return Some("true".encode_utf16().collect());
        }

        if type_id == TYPE_FALSE {
            return Some("false".encode_utf16().collect());
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        if flags != TYF_STRING_LITERAL && flags != TYF_NUMBER_LITERAL {
            return None;
        }

        let text = self
            .builder
            .string_at(self.builder.type_field(type_id, TY_DATA0));

        if flags == TYF_STRING_LITERAL || index_of_name(text) != -1 {
            Some(text.to_vec())
        } else {
            None
        }
    }

    /// Whether a string is one a template literal type matches. Only a
    /// pattern whose placeholders are all `string` is decided: the text has
    /// to begin with the first part, end with the last, and hold the parts
    /// between in order, each found at its first chance — which is how the
    /// checker matches one. `UNIT_SAME` for a match, `UNIT_DIFFERENT` for
    /// none, and `UNIT_UNKNOWN` for a pattern this does not decide.
    fn template_match(&self, template: u32, text: &[u16]) -> u32 {
        let builder = &self.builder;
        let parts = builder.type_field(template, TY_DATA0);
        let types = builder.type_field(template, TY_DATA1);
        let holes = builder.pool_count(types);

        if parts == 0 {
            return UNIT_UNKNOWN;
        }

        if (0..holes).any(|i| builder.pool_item(types, i) != TYPE_STRING) {
            return UNIT_UNKNOWN;
        }

        let first = builder.string_at(builder.pool_item(parts, 0));
        let last = builder.string_at(builder.pool_item(parts, holes));

        if text.len() < first.len() + last.len()
            || !text.starts_with(first)
            || !text.ends_with(last)
        {
            return UNIT_DIFFERENT;
        }

        let end = text.len() - last.len();
        let mut at = first.len();

        for i in 1..holes {
            let part = builder.string_at(builder.pool_item(parts, i));

            match find_units(text, part, at) {
                Some(found) if found + part.len() <= end => at = found + part.len(),
                _ => return UNIT_DIFFERENT,
            }
        }

        UNIT_SAME
    }

    /// Drops from a union's constituents the string literals a template
    /// literal type beside them already matches.
    fn drop_matched(&self, ids: &mut Vec<u32>) {
        let builder = &self.builder;
        let templates: Vec<u32> = ids
            .iter()
            .map(|&id| self.aliased_type(id))
            .filter(|&type_id| builder.type_field(type_id, TY_FLAGS) == TYF_TEMPLATE_LITERAL)
            .collect();

        if templates.is_empty() {
            return;
        }

        ids.retain(|&id| {
            let type_id = self.aliased_type(id);

            if builder.type_field(type_id, TY_FLAGS) != TYF_STRING_LITERAL {
                return true;
            }

            let text = builder.string_at(builder.type_field(type_id, TY_DATA0));

            !templates
                .iter()
                .any(|&template| self.template_match(template, text) == UNIT_SAME)
        });
    }

    /// The literal type a `TSLiteralType` wraps.
    fn literal_type(&mut self, literal: u32) -> u32 {
        let kind = self.ast.kind(literal);

        if kind == N_LITERAL {
            return self.literal_value_type(literal);
        }

        if kind == N_TEMPLATE_LITERAL {
            return self.template_type(literal);
        }

        if kind == N_UNARY_EXPRESSION {
            // `-1` in type position: the literal is the whole written text,
            // and is a bigint when what the sign is written on is one.
            let operand = self.ast.field(literal, NODE_A);
            let flags = if self.ast.kind(operand) == N_LITERAL
                && self.ast.field(operand, NODE_A) == LIT_BIGINT
            {
                TYF_BIGINT_LITERAL
            } else {
                TYF_NUMBER_LITERAL
            };
            let text = self.text(literal).to_vec();
            let value = self.builder.intern(&text);

            return self.builder.intern_type(flags, 0, 0, value, 0);
        }

        self.deferred(literal)
    }

    /// The literal type of a `Literal` node.
    fn literal_value_type(&mut self, literal: u32) -> u32 {
        let subtype = self.ast.field(literal, NODE_A);

        match subtype {
            LIT_STRING => {
                let units = self.ast.literal_string(literal);
                let value = self.builder.intern(&units);

                self.builder
                    .intern_type(TYF_STRING_LITERAL, 0, 0, value, 0)
            }

            LIT_NUMBER => {
                let text = self.text(literal).to_vec();
                let value = self.builder.intern(&text);

                self.builder
                    .intern_type(TYF_NUMBER_LITERAL, 0, 0, value, 0)
            }

            // `true` is four characters long; `false` is five.
            LIT_BOOLEAN => {
                if self.ast.end(literal) - self.ast.start(literal) == 4 {
                    TYPE_TRUE
                } else {
                    TYPE_FALSE
                }
            }

            LIT_NULL => TYPE_NULL,

            LIT_BIGINT => {
                let text = self.text(literal).to_vec();
                let value = self.builder.intern(&text);

                self.builder
                    .intern_type(TYF_BIGINT_LITERAL, 0, 0, value, 0)
            }

            LIT_REGEXP => {
                let symbol = self.lib_symbol("RegExp");

                self.builder
                    .intern_type(TYF_OBJECT, TYS_REFERENCE, symbol + 1, 0, 0)
            }

            _ => TYPE_STRING,
        }
    }

    /// The type a `readonly` operator denotes. `readonly T[]` is the type
    /// `ReadonlyArray<T>` spells, and is recorded as the same reference, on
    /// the operator's node.
    fn readonly_type(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let operand = ast.field(node, NODE_A);

        if ast.kind(operand) == N_TS_ARRAY_TYPE {
            let element = self.convert(ast.field(operand, NODE_A));

            return self.array_type(element, node, true);
        }

        if ast.kind(operand) == N_TS_TUPLE_TYPE {
            return self.tuple_type(operand, true);
        }

        self.deferred(node)
    }

    /// The type a tuple's syntax denotes. The record's node is always the
    /// `TSTupleType` itself, whether or not a `readonly` operator wraps it.
    /// Whether a type is a tuple's own record, with its elements and
    /// their markers to read, and no name that stands for one.
    fn is_written_tuple(&self, type_id: u32) -> bool {
        type_id >= TYPE_INTRINSIC_COUNT
            && self.builder.type_field(type_id, TY_FLAGS) == TYF_OBJECT
            && (self.builder.type_field(type_id, TY_SHAPE)
                & (TYS_TUPLE | TYS_REFERENCE | TYS_DEFERRED))
                == TYS_TUPLE
    }

    fn tuple_type(&mut self, node: u32, readonly: bool) -> u32 {
        let ast = self.ast;
        let list = ast.field(node, NODE_A);
        let size = ast.raw_list_size(list);

        // `[...string[]]` is not a fixed-length tuple — it admits any
        // length — and the checker normalizes it to the array type it
        // spreads. So does this, and `readonly [...string[]]` is that
        // array made readonly. A type parameter's spread stays a tuple
        // of whatever it stands for, which is not the parameter: its
        // `length` is a `number` whatever the constraint's is. And a
        // tuple's spread is that tuple, `[...[1, 2]]`, read-only where
        // this one is and not where the one spread is.
        if size == 1 && ast.kind(ast.raw_list_item(list, 0)) == N_TS_REST_TYPE {
            let argument = self.rest_spread(ast.raw_list_item(list, 0));
            let spread = self.convert(argument);

            if self.builder.type_field(spread, TY_FLAGS) == TYF_TYPE_PARAMETER {
                return self.deferred(node);
            }

            if self.is_written_tuple(spread) {
                if ((self.builder.type_field(spread, TY_SHAPE) & TYS_READONLY) != 0) == readonly {
                    return spread;
                }

                let inner = self.builder.type_field(spread, TY_DATA0);
                let mut marked = self.builder.type_field(spread, TY_DATA1);

                // This node's elements are not the record's, so it says.
                if marked == 0 {
                    let all = vec![TUPLE_ELEMENT_FIXED; self.builder.pool_count(inner) as usize];

                    marked = self.builder.pool_list(&all);
                }

                let handle = self.handle(node);

                return self.builder.add_type(
                    TYF_OBJECT,
                    if readonly {
                        TYS_TUPLE | TYS_READONLY
                    } else {
                        TYS_TUPLE
                    },
                    0,
                    inner,
                    marked,
                    0,
                    0,
                    handle,
                );
            }

            if !readonly {
                return spread;
            }

            let pool = self.builder.type_field(spread, TY_DATA0);

            return if (self.builder.type_field(spread, TY_SHAPE) & TYS_ARRAY) != 0
                && self.builder.pool_count(pool) > 0
            {
                let element = self.builder.pool_item(pool, 0);

                self.array_type(element, node, true)
            } else {
                self.deferred(node)
            };
        }

        let mut elements: Vec<u32> = Vec::new();
        let mut markers: Vec<u32> = Vec::new();
        let mut written: Vec<u32> = Vec::new();
        let mut written_markers: Vec<u32> = Vec::new();
        let mut spreads = false;

        for i in 0..size {
            let item = ast.raw_list_item(list, i);
            let kind = ast.kind(item);
            let mut marker = TUPLE_ELEMENT_FIXED;

            if kind == N_TS_REST_TYPE {
                marker = TUPLE_ELEMENT_REST;
            } else if kind == N_TS_OPTIONAL_TYPE
                || (kind == N_TS_NAMED_TUPLE_MEMBER && (ast.flags(item) & NF_OPTIONAL) != 0)
            {
                marker = TUPLE_ELEMENT_OPTIONAL;
            }

            let type_id = self.tuple_element(item);

            written_markers.push(marker);
            written.push(type_id);

            // A tuple spread in is its elements, where it was written.
            if marker == TUPLE_ELEMENT_REST && self.is_written_tuple(type_id) {
                let inner = self.builder.type_field(type_id, TY_DATA0);
                let marked = self.builder.type_field(type_id, TY_DATA1);
                let count = self.builder.pool_count(inner);

                for j in 0..count {
                    elements.push(self.builder.pool_item(inner, j));
                    markers.push(if marked == 0 {
                        TUPLE_ELEMENT_FIXED
                    } else {
                        self.builder.pool_item(marked, j)
                    });
                }

                spreads = true;
            } else {
                markers.push(marker);
                elements.push(type_id);
            }
        }

        // The checker lays the elements out again where they come in an
        // order no tuple is written in — a required one after an optional
        // one, a second rest — and that is left as it was written.
        if spreads {
            let mut optional = false;
            let mut rest = false;

            for &marker in &markers {
                if marker == TUPLE_ELEMENT_REST {
                    spreads = !rest;
                    rest = true;
                } else if marker == TUPLE_ELEMENT_OPTIONAL {
                    spreads = !rest;
                    optional = true;
                } else {
                    spreads = !optional;
                }

                if !spreads {
                    break;
                }
            }

            if !spreads {
                elements = written;
                markers = written_markers;
            }
        }

        let fixed = markers.iter().all(|&marker| marker == TUPLE_ELEMENT_FIXED);
        let pool = self.builder.pool_list(&elements);

        // The markers are in the record, so no reader needs the node.
        let marked = if fixed && !spreads {
            0
        } else {
            self.builder.pool_list(&markers)
        };
        let handle = self.handle(node);

        self.builder.add_type(
            TYF_OBJECT,
            if readonly {
                TYS_TUPLE | TYS_READONLY
            } else {
                TYS_TUPLE
            },
            0,
            pool,
            marked,
            0,
            0,
            handle,
        )
    }

    /// One tuple element's type, unwrapping labels, optionality, and rest.
    fn tuple_element(&mut self, element: u32) -> u32 {
        let kind = self.ast.kind(element);

        if kind == N_TS_NAMED_TUPLE_MEMBER {
            return self.convert(self.ast.field(element, NODE_B));
        }

        if kind == N_TS_REST_TYPE {
            let spread = self.rest_spread(element);

            return self.convert(spread);
        }

        if kind == N_TS_OPTIONAL_TYPE {
            return self.convert(self.ast.field(element, NODE_A));
        }

        self.convert(element)
    }

    /// The type node a rest element spreads: `...T[]`, or the `T[]` of a
    /// labeled `...rest: T[]`, whose label is a name and not a type.
    fn rest_spread(&self, rest: u32) -> u32 {
        let inner = self.ast.field(rest, NODE_A);

        if self.ast.kind(inner) == N_TS_NAMED_TUPLE_MEMBER {
            self.ast.field(inner, NODE_B)
        } else {
            inner
        }
    }

    /// The type a `TSTypeReference` names.
    fn type_reference(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let type_name = ast.field(node, NODE_A);
        let args_node = ast.field(node, NODE_B);
        let mut args: Vec<u32> = Vec::new();

        if args_node != 0 && ast.kind(args_node) == N_TS_TYPE_PARAMETER_INSTANTIATION {
            let list = ast.field(args_node, NODE_A);
            let size = ast.raw_list_size(list);

            for i in 0..size {
                let item = ast.raw_list_item(list, i);

                args.push(self.convert(item));
            }
        }

        let symbol: u32;
        let mut shape = TYS_REFERENCE;

        // The scope symbol a plain name resolves to in this file.
        let mut local: i64 = -1;

        if ast.kind(type_name) == N_TS_QUALIFIED_NAME {
            // `A.B.C` names a member of a namespace this analysis does not
            // model.
            let mut root = type_name;

            while ast.kind(root) == N_TS_QUALIFIED_NAME {
                root = ast.field(root, NODE_A);
            }

            let root_symbol = self.resolved_symbol(root, RF_TYPE);

            // `E.A` on an enum is the one qualified name the program itself
            // settles: the member's own type, which already is the answer.
            if root_symbol != -1 && ast.field(type_name, NODE_A) == root {
                let member =
                    self.enum_member_type(root_symbol as u32, ast.field(type_name, NODE_B));

                if member != TYPE_NONE {
                    return member;
                }
            }

            // A name a namespace exports: of this file's, or the library's.
            if root_symbol != -1 {
                if let Some(exported) = self.qualified_symbol(type_name, root_symbol as u32) {
                    return self.named_reference(exported, &args, node);
                }

                // One an imported file exports: `ns.Point`, `merged.I`.
                let names = self.qualified_names(type_name);
                let named = self.import_qualified(&names, root_symbol as u32, &args, node);

                if named != TYPE_NONE {
                    return named;
                }
            } else if self.is_unresolved(root) {
                let named = self.library_qualified(type_name, &args, node);

                if named != TYPE_NONE {
                    return named;
                }
            }

            let text = self.text(type_name).to_vec();
            let name = self.builder.intern(&text);

            if root_symbol != -1 {
                let root_id = self.symbol_for(root_symbol as u32);
                let origin = self.builder.symbol_field(root_id, SY_ORIGIN);
                let specifier = self.builder.symbol_field(root_id, SY_SPECIFIER);
                let decl = self.handle(type_name);

                symbol = self.builder.intern_symbol(name, origin, specifier, decl, 0);
            } else {
                symbol = self.builder.intern_symbol(name, TYO_GLOBAL, 0, 0, 0);
            }

            shape |= TYS_DEFERRED;
        } else {
            let name_units = ast.name(type_name);
            let resolved = self.resolved_symbol(type_name, RF_TYPE);

            if resolved != -1 {
                local = resolved;
                symbol = self.symbol_for(resolved as u32);

                // A type parameter's reference is the parameter itself.
                let declared = self.builder.declared_type(resolved as u32);

                if declared != TYPE_NONE
                    && self.builder.type_field(declared, TY_FLAGS) == TYF_TYPE_PARAMETER
                    && self.builder.type_field(declared, TY_SYMBOL) == symbol + 1
                {
                    return declared;
                }
            } else if self.names_lib_type(&name_units) {
                symbol = {
                    let name_id = self.builder.intern(&name_units);

                    self.builder.intern_symbol(name_id, TYO_LIB, 0, 0, 0)
                };

                if is_ascii_name(&name_units, "Array") {
                    shape |= TYS_ARRAY;
                } else if is_ascii_name(&name_units, "ReadonlyArray") {
                    shape |= TYS_ARRAY | TYS_READONLY;
                }
            } else if let Some(global) = self.global_record_symbol(&name_units) {
                // A class or an interface a script given declares.
                symbol = global;
            } else {
                // An alias or an enum one declares is what its name names.
                let aliased = if args.is_empty() {
                    self.global_aliased(&name_units)
                } else {
                    self.global_applied(&name_units, &args, node)
                };

                if aliased != TYPE_NONE {
                    return aliased;
                }

                let name_id = self.builder.intern(&name_units);

                symbol = self.builder.intern_symbol(name_id, TYO_GLOBAL, 0, 0, 0);
                shape |= TYS_UNRESOLVED;
            }
        }

        if args.is_empty() {
            return self
                .builder
                .intern_type(TYF_OBJECT, shape, symbol + 1, 0, 0);
        }

        let applied = if local == -1 {
            TYPE_NONE
        } else {
            self.applied_target(local as u32, &args)
        };
        let pool = self.builder.pool_list(&args);
        let handle = self.handle(node);

        self.builder
            .add_type(TYF_OBJECT, shape, symbol + 1, pool, applied, 0, 0, handle)
    }

    /// The names a qualified type name is made of, outermost first: `A`,
    /// `B`, `C` for `A.B.C`. Empty when the name does not start at a plain
    /// identifier.
    fn qualified_names(&self, type_name: u32) -> Vec<Vec<u16>> {
        let ast = self.ast;
        let mut names: Vec<Vec<u16>> = Vec::new();
        let mut at = type_name;

        while ast.kind(at) == N_TS_QUALIFIED_NAME {
            names.insert(0, ast.name(ast.field(at, NODE_B)));
            at = ast.field(at, NODE_A);
        }

        if ast.kind(at) != N_IDENTIFIER {
            return Vec::new();
        }

        names.insert(0, ast.name(at));

        names
    }

    /// The scope symbol a qualified type name names, when each name before
    /// the last is a namespace this file declares that exports the next.
    fn qualified_symbol(&self, type_name: u32, root: u32) -> Option<u32> {
        let names = self.qualified_names(type_name);

        if names.is_empty() {
            return None;
        }

        let mut symbol = root;

        for name in &names[1..] {
            symbol = self.namespace_export(symbol, name)?;
        }

        Some(symbol)
    }

    /// A reference to a type this file declares, by its scope symbol: what
    /// a plain name that resolved to the symbol would be.
    fn named_reference(&mut self, symbol: u32, args: &[u32], node: u32) -> u32 {
        let named = self.symbol_for(symbol);

        if args.is_empty() {
            return self
                .builder
                .intern_type(TYF_OBJECT, TYS_REFERENCE, named + 1, 0, 0);
        }

        let pool = self.builder.pool_list(args);
        let applied = self.applied_target(symbol, args);
        let handle = self.handle(node);

        self.builder.add_type(
            TYF_OBJECT,
            TYS_REFERENCE,
            named + 1,
            pool,
            applied,
            0,
            0,
            handle,
        )
    }

    /// The base a class or an interface names through a namespace:
    /// `extends N.C`, for a namespace this file declares, and
    /// `extends ns.Point`, for an import. `usage` is how the clause reads
    /// the first name: `RF_VALUE` for a class's, which is an expression,
    /// and `RF_TYPE` for an interface's, which is a type. `TYPE_NONE`
    /// when the names do not lead to a type.
    fn qualified_base(&mut self, expression: u32, args_node: u32, usage: u32) -> u32 {
        let ast = self.ast;
        let mut names: Vec<Vec<u16>> = Vec::new();
        let mut at = expression;

        while ast.kind(at) == N_MEMBER_EXPRESSION {
            let property = ast.field(at, NODE_B);

            if (ast.flags(at) & NF_COMPUTED) != 0 || ast.kind(property) != N_IDENTIFIER {
                return TYPE_NONE;
            }

            names.insert(0, ast.name(property).to_vec());
            at = ast.field(at, NODE_A);
        }

        let root = if ast.kind(at) == N_IDENTIFIER {
            self.resolved_symbol(at, usage)
        } else {
            -1
        };

        if root == -1 {
            return TYPE_NONE;
        }

        names.insert(0, ast.name(at).to_vec());

        let args = self.type_arguments(args_node);
        let mut symbol = Some(root as u32);

        for name in &names[1..] {
            symbol = match symbol {
                Some(found) => self.namespace_export(found, name),
                None => None,
            };
        }

        if let Some(found) = symbol {
            return if self.builder.declared_type(found) == TYPE_NONE {
                TYPE_NONE
            } else {
                self.named_reference(found, &args, expression)
            };
        }

        self.import_qualified(&names, root as u32, &args, expression)
    }

    /// A qualified type name whose first name is a namespace the standard
    /// library declares: `Intl.DateTimeFormat`. Each name is looked up in
    /// the record of the types the namespace before it exports.
    /// `TYPE_NONE` when the library declares no such type, or it takes
    /// type arguments and is no class or interface.
    fn library_qualified(&mut self, type_name: u32, args: &[u32], node: u32) -> u32 {
        let names = self.qualified_names(type_name);

        if names.is_empty() {
            return TYPE_NONE;
        }

        let Some(source) = self.ambient_source(&names[0]) else {
            return TYPE_NONE;
        };
        let types = self.sources[source].types;
        let start = types
            .export_of(&names[0])
            .map_or(TYPE_NONE, |entry| types.export_field(entry, EX_TYPE));

        self.foreign_qualified(source, start, &names, 1, args, node, 0)
    }

    /// A qualified name whose first name is an import binding of a file
    /// whose buffer was given: `ns.Point` for `import * as ns`, where the
    /// second name is one the file exports, and `merged.I` for an imported
    /// namespace, where it is a type the namespace exports. `TYPE_NONE`
    /// when the first name is no such binding or the file declares no such
    /// type.
    fn import_qualified(&mut self, names: &[Vec<u16>], root: u32, args: &[u32], node: u32) -> u32 {
        if names.len() < 2 {
            return TYPE_NONE;
        }

        let symbol = self.symbol_for(root);
        let decl = self.builder.symbol_field(symbol, SY_DECL);

        if decl == 0 {
            return TYPE_NONE;
        }

        let Some(source) = self.source_of(symbol) else {
            return TYPE_NONE;
        };

        // A namespace import, or `import x = require()` of such a module.
        let whole = self.ast.kind(self.node_at(decl)) == N_IMPORT_NAMESPACE_SPECIFIER
            || self.namespace_imports.contains(&root);
        let types = self.sources[source].types;
        let entry = if whole {
            types.export_of(&names[1])
        } else {
            self.imported_entries.get(&root).copied()
        };
        let start = entry.map_or(TYPE_NONE, |entry| types.export_field(entry, EX_TYPE));

        // A generic alias the file exports lists its type parameters.
        let parameters = match entry {
            Some(entry) if whole && names.len() == 2 => types.export_field(entry, EX_PARAMETERS),
            _ => 0,
        };

        self.foreign_qualified(
            source,
            start,
            names,
            if whole { 2 } else { 1 },
            args,
            node,
            parameters,
        )
    }

    /// The type the rest of a qualified name names in another buffer, each
    /// name looked up in the record of the types the namespace before it
    /// exports. `parameters` is the pool handle, in that buffer, of the
    /// type parameters of the alias `start` is, when no name is left to
    /// look up. `TYPE_NONE` when the buffer declares no such type, or it
    /// takes type arguments and is neither a class, an interface, nor an
    /// alias whose parameters are known.
    #[allow(clippy::too_many_arguments)]
    fn foreign_qualified(
        &mut self,
        source: usize,
        start: u32,
        names: &[Vec<u16>],
        from: usize,
        args: &[u32],
        node: u32,
        parameters: u32,
    ) -> u32 {
        let types = self.sources[source].types;
        let mut record = start;

        for (at, name) in names.iter().enumerate().skip(from) {
            // The last name may be a member of an enum: `ns.E.A`.
            if record != TYPE_NONE
                && types.type_field(record, TY_FLAGS) == TYF_ENUM
                && at == names.len() - 1
                && args.is_empty()
            {
                return match types.member_of(record, name) {
                    Some(member) => self.import_type(
                        source,
                        types.member_field(member, TM_TYPE),
                        FOREIGN_DEPTH,
                    ),
                    None => TYPE_NONE,
                };
            }

            if record == TYPE_NONE
                || types.type_field(record, TY_FLAGS) != TYF_OBJECT
                || (types.type_field(record, TY_SHAPE) & TYS_NAMESPACE) == 0
            {
                return TYPE_NONE;
            }

            record = types
                .member_of(record, name)
                .map_or(TYPE_NONE, |member| types.member_field(member, TM_TYPE));
        }

        // The last name has to declare a type, not more names.
        if record == TYPE_NONE
            || (types.type_field(record, TY_FLAGS) == TYF_OBJECT
                && (types.type_field(record, TY_SHAPE) & TYS_NAMESPACE) != 0)
        {
            return TYPE_NONE;
        }

        let named = self.import_type(source, record, FOREIGN_DEPTH);

        if args.is_empty() || named == TYPE_NONE {
            return named;
        }

        // Type arguments are written on a name, and a name takes them.
        if self.builder.type_field(named, TY_SHAPE) == TYS_REFERENCE
            && self.builder.type_field(named, TY_DATA0) == 0
        {
            let flags = self.builder.type_field(named, TY_FLAGS);
            let symbol = self.builder.type_field(named, TY_SYMBOL);
            let pool = self.builder.pool_list(args);
            let handle = self.handle(node);

            return self
                .builder
                .add_type(flags, TYS_REFERENCE, symbol, pool, 0, 0, 0, handle);
        }

        // Or on a generic alias, which is applied to them.
        let own = self.import_list(source, parameters, FOREIGN_DEPTH);

        if own.is_empty() || own.contains(&TYPE_NONE) {
            return TYPE_NONE;
        }

        let mut to: Vec<u32> = Vec::new();

        for i in 0..own.len() {
            let value = if i < args.len() {
                args[i]
            } else {
                let fallback = self.builder.type_field(own[i], TY_DATA1);

                self.instantiate(fallback, &own[..i], &to, MEMBER_LOOKUP_DEPTH)
            };

            to.push(value);
        }

        self.instantiate(named, &own, &to, MEMBER_LOOKUP_DEPTH)
    }

    /// What type arguments make of a generic alias: the alias's target with
    /// each of its type parameters replaced by the argument written for it,
    /// or by the parameter's default. `TYPE_NONE` when the symbol is no
    /// generic alias, the alias is the one being declared, or its target
    /// cannot be rewritten.
    fn applied_target(&mut self, symbol: u32, args: &[u32]) -> u32 {
        let declared = self.declared_ahead(symbol);

        if declared == TYPE_NONE {
            return TYPE_NONE;
        }

        let from = self.alias_parameters(symbol);

        if from.is_empty() {
            return TYPE_NONE;
        }

        let key = (symbol, args.to_vec());

        if let Some(&known) = self.applied_aliases.get(&key) {
            return known;
        }

        if self.applying == APPLIED_ALIAS_DEPTH {
            return TYPE_NONE;
        }

        self.applying += 1;
        self.applied_aliases.insert(key.clone(), TYPE_NONE);

        let mut to: Vec<u32> = Vec::new();

        for i in 0..from.len() {
            if i < args.len() {
                to.push(args[i]);
            } else if from[i] == TYPE_NONE {
                to.push(TYPE_NONE);
            } else {
                let fallback = self.builder.type_field(from[i], TY_DATA1);
                let value = self.instantiate(fallback, &from[..i], &to, MEMBER_LOOKUP_DEPTH);

                to.push(value);
            }
        }

        let type_id = self.instantiate(declared, &from, &to, MEMBER_LOOKUP_DEPTH);

        self.applying -= 1;
        self.applied_aliases.insert(key, type_id);

        type_id
    }

    //-------------------------------------------------------------------------
    // Signatures and members
    //-------------------------------------------------------------------------

    /// Declares a list of type parameters, binding each name.
    fn declare_type_parameters(&mut self, declaration: u32) {
        if declaration == 0 {
            return;
        }

        let ast = self.ast;
        let list = ast.field(declaration, NODE_A);
        let size = ast.raw_list_size(list);

        for i in 0..size {
            let parameter = ast.raw_list_item(list, i);

            if ast.kind(parameter) != N_TS_TYPE_PARAMETER {
                continue;
            }

            let name = ast.field(parameter, NODE_A);
            let constraint_node = ast.field(parameter, NODE_B);
            let default_node = ast.field(parameter, NODE_C);
            let constraint = if constraint_node == 0 {
                TYPE_NONE
            } else {
                self.convert(constraint_node)
            };
            let fallback = if default_node == 0 {
                TYPE_NONE
            } else {
                self.convert(default_node)
            };
            let symbol = self.declared_symbol(name);
            let symbol_word = if symbol == -1 {
                0
            } else {
                self.symbol_for(symbol as u32) + 1
            };
            let handle = self.handle(parameter);
            let type_id = self.builder.add_type(
                TYF_TYPE_PARAMETER,
                0,
                symbol_word,
                constraint,
                fallback,
                0,
                0,
                handle,
            );

            if symbol != -1 {
                self.builder.set_declared_type(symbol as u32, type_id);
            }

            self.record(parameter, type_id);
        }
    }

    /// The pool of a parameter list's types, binding annotated names.
    fn parameter_pool(&mut self, params: u32) -> u32 {
        let size = self.ast.raw_list_size(params);
        let mut types: Vec<u32> = Vec::new();

        for i in 0..size {
            let item = self.ast.raw_list_item(params, i);

            types.push(self.parameter_type(item));
        }

        let pool = self.builder.pool_list(&types);

        // How each parameter takes its argument, for whoever makes the
        // record: left where the next thing to read it is the caller,
        // since a parameter's own type may be a function with a list of
        // its own.
        let ast = self.ast;
        let mut markers: Vec<u32> = Vec::with_capacity(size as usize);
        let mut plain = true;

        for i in 0..size {
            let mut parameter = ast.raw_list_item(params, i);

            if ast.kind(parameter) == N_TS_PARAMETER_PROPERTY {
                parameter = ast.field(parameter, NODE_A);
            }

            let kind = ast.kind(parameter);
            let marker = if kind == N_REST_ELEMENT {
                PARAMETER_REST
            } else if kind == N_ASSIGNMENT_PATTERN || (ast.flags(parameter) & NF_OPTIONAL) != 0 {
                PARAMETER_OPTIONAL
            } else if i == 0 && kind == N_IDENTIFIER && is_ascii_name(&ast.name(parameter), "this")
            {
                PARAMETER_THIS
            } else {
                PARAMETER_REQUIRED
            };

            plain &= marker == PARAMETER_REQUIRED;
            markers.push(marker);
        }

        self.pool_markers = if plain {
            0
        } else {
            self.builder.pool_list(&markers)
        };

        pool
    }

    /// An annotated parameter's type with its optionality applied: `x?: T`
    /// admits `undefined` — the argument may simply be absent — so the
    /// recorded type is `T | undefined`, which is also the checker's answer.
    fn optional_parameter(&mut self, parameter: u32, type_id: u32) -> u32 {
        if type_id == TYPE_NONE || (self.ast.flags(parameter) & NF_OPTIONAL) == 0 {
            return type_id;
        }

        self.union(&[type_id, TYPE_UNDEFINED], parameter)
    }

    /// One parameter's written type, binding its name when it has one.
    fn parameter_type(&mut self, parameter: u32) -> u32 {
        let ast = self.ast;

        match ast.kind(parameter) {
            N_IDENTIFIER => {
                let annotated = self.annotated(ast.field(parameter, NODE_B));
                let type_id = self.optional_parameter(parameter, annotated);

                if type_id != TYPE_NONE {
                    let symbol = self.declared_symbol(parameter);

                    if symbol != -1 {
                        self.builder.set_symbol_type(symbol as u32, type_id);
                    }

                    self.record(parameter, type_id);
                }

                type_id
            }

            N_ASSIGNMENT_PATTERN => self.parameter_type(ast.field(parameter, NODE_A)),

            N_TS_PARAMETER_PROPERTY => self.parameter_type(ast.field(parameter, NODE_A)),

            N_OBJECT_PATTERN | N_ARRAY_PATTERN => {
                let annotated = self.annotated(ast.field(parameter, NODE_B));

                self.optional_parameter(parameter, annotated)
            }

            N_REST_ELEMENT => {
                let type_id = self.annotated(ast.field(parameter, NODE_B));
                let argument = ast.field(parameter, NODE_A);

                if type_id != TYPE_NONE && ast.kind(argument) == N_IDENTIFIER {
                    let symbol = self.declared_symbol(argument);

                    if symbol != -1 {
                        self.builder.set_symbol_type(symbol as u32, type_id);
                    }

                    self.record(argument, type_id);
                }

                type_id
            }

            _ => TYPE_NONE,
        }
    }

    /// A function or method type from its written signature.
    fn signature_type(
        &mut self,
        params: u32,
        return_annotation: u32,
        type_parameters: u32,
        is_async: bool,
        is_generator: bool,
        node: u32,
    ) -> u32 {
        self.declare_type_parameters(type_parameters);

        let pool = self.parameter_pool(params);
        let markers = self.pool_markers;
        let mut returns = self.annotated(return_annotation);

        if return_annotation != 0 {
            let written = self.ast.field(return_annotation, NODE_A);

            if self.ast.kind(written) == N_TS_TYPE_PREDICATE {
                returns = self.predicate_type(params, written, returns);
            }
        }

        // An unannotated `async` function still returns a `Promise`; an
        // async generator returns an `AsyncGenerator`, left unclaimed.
        if is_async && !is_generator && returns == TYPE_NONE {
            returns = self.promise_type(TYPE_UNKNOWN, node);
        }

        let handle = self.handle(node);
        let type_id = self
            .builder
            .add_type(TYF_OBJECT, TYS_FUNCTION, 0, pool, returns, 0, 0, handle);

        if type_parameters != 0 {
            let own = self.parameter_types(type_parameters);

            self.name_type_parameters(type_id, &[own]);
        }

        if markers != 0 {
            self.builder.set_parameter_markers(type_id, markers);
        }

        type_id
    }

    /// Whether two types are one type written twice. Two records with one
    /// ID are; so are two references to one name with the same arguments,
    /// and two unions, intersections, or tuples of the same parts in the
    /// same order — `string[]` written in two signatures is two records
    /// and one type. Anything else is told apart by its ID alone, which
    /// errs toward "different".
    fn same_type(&self, a: u32, b: u32, depth: u32) -> bool {
        if a == b {
            return true;
        }

        if a < TYPE_INTRINSIC_COUNT || b < TYPE_INTRINSIC_COUNT || depth == 0 {
            return false;
        }

        let builder = &self.builder;
        let flags = builder.type_field(a, TY_FLAGS);
        let shape = builder.type_field(a, TY_SHAPE);

        if flags != builder.type_field(b, TY_FLAGS)
            || shape != builder.type_field(b, TY_SHAPE)
            || builder.type_field(a, TY_SYMBOL) != builder.type_field(b, TY_SYMBOL)
            || ((shape & (TYS_REFERENCE | TYS_TUPLE)) == 0
                && (flags & (TYF_UNION | TYF_INTERSECTION)) == 0)
        {
            return false;
        }

        let first = builder.type_field(a, TY_DATA0);
        let second = builder.type_field(b, TY_DATA0);
        let count = builder.pool_count(first);

        if count != builder.pool_count(second) {
            return false;
        }

        for i in 0..count {
            if !self.same_type(builder.pool_item(first, i), builder.pool_item(second, i), depth - 1)
            {
                return false;
            }
        }

        // A tuple is its elements and which of them are optional or rest.
        if (shape & TYS_TUPLE) != 0 {
            let marked = builder.type_field(a, TY_DATA1);
            let other = builder.type_field(b, TY_DATA1);

            for i in 0..count {
                let one = if marked == 0 {
                    TUPLE_ELEMENT_FIXED
                } else {
                    builder.pool_item(marked, i)
                };
                let two = if other == 0 {
                    TUPLE_ELEMENT_FIXED
                } else {
                    builder.pool_item(other, i)
                };

                if one != two {
                    return false;
                }
            }
        }

        true
    }

    /// Names a generic type's parameters in the type-parameter index: the
    /// type parameters of each declaration of the function, class, or
    /// interface.
    fn name_type_parameters(&mut self, type_id: u32, groups: &[Vec<u32>]) {
        let mut run: Vec<u32> = Vec::new();

        for group in groups {
            if group.is_empty() {
                continue;
            }

            // Every declaration of one name has as many as the first.
            if run.is_empty() {
                run.push(group.len() as u32);
            }

            run.extend_from_slice(group);
        }

        if !run.is_empty() {
            let pool = self.builder.pool_list(&run);

            self.builder.set_type_parameters(type_id, pool);
        }
    }

    /// Names the type parameters of every generic class and interface the
    /// file declares, each declaration's in source order.
    fn name_declared_parameters(&mut self) {
        let ast = self.ast;
        let symbol_count = self.scope_words[SCOPE_H_SYMBOL_COUNT];

        for symbol in 0..symbol_count {
            let declared = self.builder.declared_type(symbol);

            if declared < TYPE_INTRINSIC_COUNT {
                continue;
            }

            let shape = self.builder.type_field(declared, TY_SHAPE);
            let own = self.builder.type_field(declared, TY_SYMBOL);

            // Only the name that declares the record, not an alias of it.
            if (shape & (TYS_CLASS | TYS_INTERFACE)) == 0
                || (shape & TYS_REFERENCE) != 0
                || own == 0
                || self.builder.symbol_field(own - 1, SY_TARGET) != symbol + 1
            {
                continue;
            }

            let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
            let count = scope_list_count(self.scope_words, defs_pool);
            let mut groups: Vec<Vec<u32>> = Vec::new();

            for i in 0..count {
                let def = scope_list_item(self.scope_words, defs_pool, i);
                let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));
                let kind = ast.kind(node);

                if kind == N_CLASS_DECLARATION || kind == N_TS_INTERFACE_DECLARATION {
                    groups.push(self.parameter_types(self.type_parameters(node)));
                }
            }

            self.name_type_parameters(declared, &groups);
        }
    }

    /// What a signature written with a type predicate returns: a record
    /// that reads as the `boolean` or `void` a call produces and says which
    /// parameter the predicate is about and what it asserts of it. When the
    /// predicate names no parameter of the signature, `returns` as given.
    fn predicate_type(&mut self, params: u32, node: u32, returns: u32) -> u32 {
        let ast = self.ast;
        let subject = ast.field(node, NODE_A);

        // `this is T` is about no parameter.
        let mut position = 0;

        if ast.kind(subject) == N_IDENTIFIER {
            let name = ast.name(subject);
            let size = ast.raw_list_size(params);

            for i in 0..size {
                if position != 0 {
                    break;
                }

                let mut parameter = ast.raw_list_item(params, i);

                if ast.kind(parameter) == N_TS_PARAMETER_PROPERTY {
                    parameter = ast.field(parameter, NODE_A);
                }

                if ast.kind(parameter) == N_ASSIGNMENT_PATTERN
                    || ast.kind(parameter) == N_REST_ELEMENT
                {
                    parameter = ast.field(parameter, NODE_A);
                }

                if ast.kind(parameter) == N_IDENTIFIER && ast.name(parameter) == name {
                    position = i + 1;
                }
            }

            if position == 0 {
                return returns;
            }
        }

        let asserted = ast.field(node, NODE_B);
        let type_id = if asserted == 0 {
            TYPE_NONE
        } else if ast.kind(asserted) == N_TS_TYPE_ANNOTATION {
            self.annotated(asserted)
        } else {
            self.convert(asserted)
        };
        let handle = self.handle(node);

        self.builder.add_type(
            if returns == TYPE_VOID {
                TYF_VOID
            } else {
                TYF_BOOLEAN
            },
            TYS_PREDICATE,
            0,
            position,
            type_id,
            0,
            0,
            handle,
        )
    }

    /// The member run of an interface body or type literal, returning the
    /// extra `TYS_*` shape bits the list earned — `TYS_INEXACT`,
    /// `TYS_CALLABLE`, or both.
    fn signature_members(&mut self, list: u32) -> (u32, u32, u32) {
        let mut entries: Vec<MemberEntry> = Vec::new();

        // A type literal's members are not the enclosing declaration's.
        let open = self.this_open;

        self.this_open = false;

        let shape = self.signature_entries(list, &mut entries, None);

        self.this_open = open;

        self.merge_overloads(&mut entries, None);

        let (first, count) = self.write_members(&entries);

        (first, count, shape)
    }

    /// Reads the members of an interface body or type literal onto
    /// `entries`, overloads still unfolded, returning the extra `TYS_*`
    /// shape bits the list earned. `iterators` is where to note what the
    /// list's own iterator methods yield — the sync one first, the async
    /// one second — or `None` for a list nobody iterates by name.
    fn signature_entries(
        &mut self,
        list: u32,
        entries: &mut Vec<MemberEntry>,
        mut iterators: Option<&mut [u32; 2]>,
    ) -> u32 {
        let ast = self.ast;
        let size = ast.raw_list_size(list);
        let mut shape = 0;

        for i in 0..size {
            let member = ast.raw_list_item(list, i);
            let kind = ast.kind(member);
            let flags = ast.flags(member);

            if kind == N_TS_PROPERTY_SIGNATURE {
                if (flags & NF_COMPUTED) != 0 {
                    let name = self.signature_symbol_name(ast.field(member, NODE_A));

                    shape |= TYS_INEXACT;

                    if name == 0 {
                        entries.push(OPEN_ENTRY);
                        continue;
                    }

                    let type_id = self.annotated(ast.field(member, NODE_B));

                    entries.push(MemberEntry {
                        name,
                        type_id,
                        flags: (if (flags & NF_OPTIONAL) != 0 { TMF_OPTIONAL } else { 0 })
                            | (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 })
                            | TMF_SYMBOL
                            | ENTRY_EXTRA,
                        node: self.handle(member),
                    });
                    continue;
                }

                let name = self.member_name(ast.field(member, NODE_A));
                let type_id = self.annotated(ast.field(member, NODE_B));

                entries.push(MemberEntry {
                    name,
                    type_id,
                    flags: (if (flags & NF_OPTIONAL) != 0 { TMF_OPTIONAL } else { 0 })
                        | (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 }),
                    node: self.handle(member),
                });
                continue;
            }

            if kind == N_TS_METHOD_SIGNATURE {
                if (flags & NF_COMPUTED) != 0 {
                    shape |= TYS_INEXACT;

                    let iterator = if iterators.is_some() {
                        self.iterator_key(ast.field(member, NODE_A))
                    } else {
                        ITERATOR_NONE
                    };
                    let name = self.signature_symbol_name(ast.field(member, NODE_A));

                    // A member under a well-known symbol is read as any is.
                    if name != 0 {
                        let signature = self.signature_type(
                            ast.field(member, NODE_B),
                            ast.field(member, NODE_C),
                            ast.field(member, NODE_D),
                            false,
                            false,
                            member,
                        );
                        let extra = (if (flags & NF_OPTIONAL) != 0 { TMF_OPTIONAL } else { 0 })
                            | TMF_SYMBOL
                            | ENTRY_EXTRA;

                        entries.push(self.accessor_entry(
                            name,
                            signature,
                            (flags & MKIND_MASK) >> MKIND_SHIFT,
                            extra,
                            member,
                        ));

                        if let Some(found) = iterators.as_deref_mut() {
                            if iterator != ITERATOR_NONE && found[iterator - 1] == TYPE_NONE {
                                found[iterator - 1] = self.iterator_element(
                                    iterator,
                                    self.builder.type_field(signature, TY_DATA1),
                                );
                            }
                        }

                        continue;
                    }

                    entries.push(OPEN_ENTRY);

                    if let Some(found) = iterators.as_deref_mut() {
                        if iterator != ITERATOR_NONE && found[iterator - 1] == TYPE_NONE {
                            let returns = self.annotated(ast.field(member, NODE_C));

                            found[iterator - 1] = self.iterator_element(iterator, returns);
                        }
                    }

                    continue;
                }

                let method_kind = (flags & MKIND_MASK) >> MKIND_SHIFT;
                let signature = self.signature_type(
                    ast.field(member, NODE_B),
                    ast.field(member, NODE_C),
                    ast.field(member, NODE_D),
                    false,
                    false,
                    member,
                );
                let name = self.member_name(ast.field(member, NODE_A));
                let extra = if (flags & NF_OPTIONAL) != 0 { TMF_OPTIONAL } else { 0 };

                entries.push(self.accessor_entry(name, signature, method_kind, extra, member));
                continue;
            }

            if kind == N_TS_INDEX_SIGNATURE {
                let type_id = self.annotated(ast.field(member, NODE_B));
                let index_kind = self.index_kind_of(ast.field(member, NODE_A));

                // A signature keyed by anything but string or number - a
                // symbol, a template pattern, a named type - covers keys no
                // flag here describes, so it is left out of the run and
                // the type is inexact for it. It goes on the list of what
                // the run leaves out, under its key's type.
                if index_kind == 0 {
                    shape |= TYS_INEXACT;

                    let entry = self.keyed_entry(
                        ast.field(member, NODE_A),
                        type_id,
                        if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 },
                        member,
                    );

                    entries.push(entry);
                } else {
                    entries.push(MemberEntry {
                        name: 0,
                        type_id,
                        flags: index_kind
                            | (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 }),
                        node: self.handle(member),
                    });
                }

                continue;
            }

            // A call or construct signature is no member, which makes the
            // type inexact — and callable, which is what decides `typeof`:
            // a value of the type answers `"function"`. It is collected
            // with the members, under a name no member has, so that
            // several of one kind are folded into overloads, and is set
            // apart again when the members are written.
            if kind == N_TS_CALL_SIGNATURE_DECLARATION
                || kind == N_TS_CONSTRUCT_SIGNATURE_DECLARATION
            {
                let is_call = kind == N_TS_CALL_SIGNATURE_DECLARATION;

                shape |= TYS_CALLABLE | TYS_INEXACT;

                let signature = self.signature_type(
                    ast.field(member, NODE_A),
                    ast.field(member, NODE_B),
                    ast.field(member, NODE_C),
                    false,
                    false,
                    member,
                );

                entries.push(MemberEntry {
                    name: if is_call {
                        ENTRY_NAME_CALL
                    } else {
                        ENTRY_NAME_CONSTRUCT
                    },
                    type_id: signature,
                    flags: TMF_METHOD
                        | if is_call {
                            ENTRY_CALL
                        } else {
                            ENTRY_CONSTRUCT
                        },
                    node: self.handle(member),
                });
            }
        }

        shape
    }

    /// The entry for an index signature keyed by anything but `string` or
    /// `number`: a symbol, a template pattern, a union, a named type. It
    /// is one for the list of what the run leaves out, or one that says
    /// only that something is left out for a key with no type to read.
    fn keyed_entry(
        &mut self,
        parameters: u32,
        type_id: u32,
        extra_flags: u32,
        declaration: u32,
    ) -> MemberEntry {
        let ast = self.ast;
        let mut key = TYPE_NONE;

        if ast.raw_list_size(parameters) != 0 {
            let parameter = ast.raw_list_item(parameters, 0);
            let annotation = if ast.kind(parameter) == N_IDENTIFIER {
                ast.field(parameter, NODE_B)
            } else {
                0
            };

            if annotation != 0 {
                key = self.annotated(annotation);
            }
        }

        if key == TYPE_NONE {
            return OPEN_ENTRY;
        }

        MemberEntry {
            name: key,
            type_id,
            flags: TMF_INDEX_KEYED | ENTRY_EXTRA | extra_flags,
            node: self.handle(declaration),
        }
    }

    /// The name of a member whose computed key is a well-known symbol,
    /// `[Symbol.iterator]`, with `Symbol` the global and not a name the
    /// program declares: the string ID of the name as it is written,
    /// brackets and all, or `0` for any other key.
    fn symbol_name(&mut self, key: u32) -> u32 {
        let ast = self.ast;

        // A symbol the file made is named for the constant that holds it.
        if ast.kind(key) == N_IDENTIFIER {
            let symbol = self.resolved_symbol(key, RF_VALUE);

            if symbol == -1 {
                return 0;
            }

            let Some(made) = self.made_symbol_names().get(&(symbol as u32)) else {
                return 0;
            };
            let mut name: Vec<u16> = vec![u16::from(b'[')];

            name.extend_from_slice(made);
            name.push(u16::from(b']'));

            return self.intern_key(&name);
        }

        if ast.kind(key) != N_MEMBER_EXPRESSION || (ast.flags(key) & NF_COMPUTED) != 0 {
            return 0;
        }

        let object = ast.field(key, NODE_A);
        let property = ast.field(key, NODE_B);

        if ast.kind(object) != N_IDENTIFIER
            || ast.kind(property) != N_IDENTIFIER
            || !is_ascii_name(&ast.name(object), "Symbol")
        {
            return 0;
        }

        let symbol = self.resolved_symbol(object, RF_VALUE);

        if symbol != -1 && !self.is_symbol_constructor(symbol as u32) {
            return 0;
        }

        let mut name: Vec<u16> = "[Symbol.".encode_utf16().collect();

        name.extend_from_slice(&ast.name(property));
        name.push(u16::from(b']'));

        self.intern_key(&name)
    }

    /// Interns the name of a member under a symbol, which `0` cannot be:
    /// `symbol_name()` answers `0` for a key that is no symbol. The
    /// first string a file interns is given the ID after the empty
    /// string's.
    fn intern_key(&mut self, name: &[u16]) -> u32 {
        if self.builder.string_count() == 0 {
            self.builder.intern(&[]);
        }

        self.builder.intern(name)
    }

    /// Every symbol the file makes that a member can be named for: a
    /// `const` annotated `unique symbol`, or one with no annotation whose
    /// value is `Symbol()` or `Symbol.for()` called on the spot. A member
    /// under it is listed as `[key]`, the name of the constant, which
    /// tells the symbol apart only where no other made symbol in the file
    /// has the name, in any scope, and where the name is written as it
    /// reads. So two of one name name nothing, and neither does a name
    /// written with an escape.
    fn made_symbol_names(&mut self) -> &HashMap<u32, Vec<u16>> {
        if self.made_symbols.is_none() {
            let ast = self.ast;
            let mut times: HashMap<Vec<u16>, u32> = HashMap::new();
            let mut made: HashMap<u32, Vec<u16>> = HashMap::new();

            for symbol in 0..self.scope_words[SCOPE_H_SYMBOL_COUNT] {
                let defs = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);

                if self.canonical[symbol as usize] != symbol
                    || scope_list_count(self.scope_words, defs) != 1
                {
                    continue;
                }

                let def = scope_list_item(self.scope_words, defs, 0);

                // A symbol another file made, imported under its own name.
                if scope_definition_field(self.scope_words, def, D_TYPE) == DEF_CODE_IMPORT {
                    // Under the name that file exports it by, whatever
                    // the import calls it here.
                    if self.shared_symbol_source(symbol).is_some() {
                        let named = self.symbol_for(symbol);
                        let name = self
                            .builder
                            .string_at(self.builder.symbol_field(named, SY_NAME))
                            .to_vec();

                        *times.entry(name.clone()).or_insert(0) += 1;
                        made.insert(symbol, name);
                    }

                    continue;
                }

                if scope_definition_field(self.scope_words, def, D_TYPE) != DEF_CODE_VARIABLE {
                    continue;
                }

                let declarator =
                    self.node_at(scope_definition_field(self.scope_words, def, D_NODE));
                let parent = scope_definition_field(self.scope_words, def, D_PARENT);

                if parent == 0
                    || ast.kind(declarator) != N_VARIABLE_DECLARATOR
                    || (ast.flags(self.node_at(parent)) & DECL_MASK) >> DECL_SHIFT != DECL_CONST
                {
                    continue;
                }

                let id = ast.field(declarator, NODE_A);

                if ast.kind(id) != N_IDENTIFIER {
                    continue;
                }

                let annotation = ast.field(id, NODE_B);
                let init = ast.field(declarator, NODE_B);
                let stated = if annotation == 0 {
                    0
                } else {
                    ast.field(annotation, NODE_A)
                };
                let skip = if stated == 0 {
                    init == 0 || self.library.is_none() || !self.makes_symbol(init)
                } else {
                    ast.kind(stated) != N_TS_TYPE_OPERATOR || ast.field(stated, NODE_B) != T_UNIQUE
                };

                if skip {
                    continue;
                }

                let name = ast.name(id).to_vec();

                *times.entry(name.clone()).or_insert(0) += 1;

                // The text between the name's ends is the name, or an escape.
                let end = if annotation == 0 {
                    ast.end(id)
                } else {
                    ast.start(annotation)
                };
                let mut written = &ast.source[ast.start(id) as usize..end as usize];

                while let Some((&first, rest)) = written.split_first() {
                    if !is_trimmed_unit(first) {
                        break;
                    }

                    written = rest;
                }

                while let Some((&last, rest)) = written.split_last() {
                    if !is_trimmed_unit(last) {
                        break;
                    }

                    written = rest;
                }

                if written == name.as_slice() {
                    made.insert(symbol, name);
                }
            }

            made.retain(|_, name| times.get(name) == Some(&1));

            for (&symbol, name) in &made {
                self.made_by_name.insert(name.clone(), symbol);
            }

            self.made_symbols = Some(made);
        }

        self.made_symbols.as_ref().expect("just made")
    }

    /// The buffer of the file that made the symbol an import binds:
    /// `import { key } from "./keys"`, where that file's buffer was given
    /// and flags its export `key` with `EXF_SYMBOL`. The binding has to
    /// be under the name the file exports, since that file lists a member
    /// under the symbol as `[key]` and a type read from its buffer is
    /// listed here the same way. `None` for any other symbol.
    fn shared_symbol_source(&mut self, symbol: u32) -> Option<usize> {
        if let Some(&known) = self.symbol_sources.get(&symbol) {
            return known;
        }

        let ast = self.ast;
        let defs = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let mut source = None;

        if scope_list_count(self.scope_words, defs) == 1 {
            let def = scope_list_item(self.scope_words, defs, 0);

            if scope_definition_field(self.scope_words, def, D_TYPE) == DEF_CODE_IMPORT {
                let specifier =
                    self.node_at(scope_definition_field(self.scope_words, def, D_NODE));
                let imported = if ast.kind(specifier) == N_IMPORT_SPECIFIER {
                    ast.field(specifier, NODE_A)
                } else {
                    0
                };
                let named = self.symbol_for(symbol);
                let exported = self
                    .builder
                    .string_at(self.builder.symbol_field(named, SY_NAME))
                    .to_vec();

                // The text of the name is the name, or an escape.
                if imported != 0
                    && ast.source[ast.start(imported) as usize..ast.end(imported) as usize]
                        == exported[..]
                {
                    if let Some(from) = self.source_of(named) {
                        let types = self.sources[from].types;

                        if let Some(entry) = types.export_of(&exported) {
                            if (types.export_field(entry, EX_FLAGS) & EXF_SYMBOL) != 0 {
                                source = Some(from);
                            }
                        }
                    }
                }
            }
        }

        self.symbol_sources.insert(symbol, source);

        source
    }

    /// Whether a made symbol's name is the name of one symbol here and in
    /// another buffer: the symbol that buffer's file made, imported here
    /// under its own name.
    fn shares_symbol(&mut self, source: usize, name: u32) -> bool {
        self.made_symbol_names();

        let text = self.builder.string_at(name);
        let Some(&symbol) = self.made_by_name.get(&text[1..text.len() - 1]) else {
            return false;
        };

        match self.symbol_sources.get(&symbol) {
            Some(&Some(from)) => {
                std::ptr::eq(self.sources[from].types, self.sources[source].types)
            }
            _ => false,
        }
    }

    /// Whether a name is one a member under a made symbol is listed by,
    /// `[key]`, and not a well-known symbol's, `[Symbol.iterator]`. Such
    /// a name tells a symbol apart in one file only: another file's
    /// `[key]` is another symbol.
    fn is_made_name(&self, name: u32) -> bool {
        !starts_with_ascii_units(self.builder.string_at(name), "[Symbol.")
    }

    /// The name of a member an interface or a type literal declares under
    /// a symbol, as `symbol_name()` gives it, noting a key that is a made
    /// symbol: the walk types no expression inside a type, and a reader
    /// of the buffer tells such a key by its type.
    fn signature_symbol_name(&mut self, key: u32) -> u32 {
        let name = self.symbol_name(key);

        if name != 0 && self.ast.kind(key) == N_IDENTIFIER && self.made_keys_seen.insert(key) {
            self.made_keys.push(key);
        }

        name
    }

    /// Types each made symbol written as a key in a type, as the symbol
    /// its constant holds, once every constant has its type.
    fn record_made_keys(&mut self) {
        for i in 0..self.made_keys.len() {
            let key = self.made_keys[i];
            let symbol = self.resolved_symbol(key, RF_VALUE);
            let type_id = if symbol == -1 {
                TYPE_NONE
            } else {
                self.builder.symbol_type(symbol as u32)
            };

            if type_id >= TYPE_INTRINSIC_COUNT
                && self.builder.type_field(type_id, TY_FLAGS) == TYF_UNIQUE_SYMBOL
            {
                self.record(key, type_id);
            }
        }
    }

    /// Whether a name the program declares is the global `Symbol` itself:
    /// the standard library's own `declare var Symbol: SymbolConstructor`,
    /// in a walk with no library beside it.
    fn is_symbol_constructor(&self, symbol: u32) -> bool {
        if self.library.is_some() {
            return false;
        }

        let ast = self.ast;
        let pool = scope_symbol_field(self.scope_words, symbol, V_IDENTIFIERS);

        for i in 0..scope_list_count(self.scope_words, pool) {
            let node = self.node_at(scope_list_item(self.scope_words, pool, i));
            let annotation = if ast.kind(node) == N_IDENTIFIER {
                ast.field(node, NODE_B)
            } else {
                0
            };

            if annotation != 0
                && is_ascii_name(self.text(ast.field(annotation, NODE_A)), "SymbolConstructor")
            {
                return true;
            }
        }

        false
    }

    /// The index-signature flag for a parameter list's key type, `0` for a
    /// key that is neither `number` nor `string`.
    fn index_kind_of(&self, parameters: u32) -> u32 {
        let ast = self.ast;

        if ast.raw_list_size(parameters) > 0 {
            let parameter = ast.raw_list_item(parameters, 0);

            if ast.kind(parameter) == N_IDENTIFIER {
                let annotation = ast.field(parameter, NODE_B);

                let key = if annotation == 0 {
                    0
                } else {
                    ast.kind(ast.field(annotation, NODE_A))
                };

                if key == N_TS_NUMBER_KEYWORD {
                    return TMF_INDEX_NUMBER;
                }

                if key == N_TS_STRING_KEYWORD {
                    return TMF_INDEX_STRING;
                }
            }
        }

        0
    }

    /// A member entry for a method, getter, or setter.
    fn accessor_entry(
        &self,
        name: u32,
        signature: u32,
        method_kind: u32,
        extra_flags: u32,
        declaration: u32,
    ) -> MemberEntry {
        let builder = &self.builder;
        let node = self.handle(declaration);

        if method_kind == MKIND_GET {
            return MemberEntry {
                name,
                type_id: builder.type_field(signature, TY_DATA1),
                flags: TMF_GETTER | extra_flags,
                node,
            };
        }

        if method_kind == MKIND_SET {
            let pool = builder.type_field(signature, TY_DATA0);

            return MemberEntry {
                name,
                type_id: if builder.pool_count(pool) > 0 {
                    builder.pool_item(pool, 0)
                } else {
                    TYPE_NONE
                },
                flags: TMF_SETTER | extra_flags,
                node,
            };
        }

        MemberEntry {
            name,
            type_id: signature,
            flags: TMF_METHOD | extra_flags,
            node,
        }
    }

    /// The string ID of a member key.
    fn member_name(&mut self, key: u32) -> u32 {
        if self.ast.kind(key) == N_LITERAL {
            let subtype = self.ast.field(key, NODE_A);
            let units = if subtype == LIT_STRING {
                self.ast.literal_string(key)
            } else if subtype == LIT_NUMBER {
                numeric_key_name(self.text(key))
            } else {
                self.text(key).to_vec()
            };

            return self.builder.intern(&units);
        }

        let units = self.ast.name(key);

        self.builder.intern(&units)
    }

    /// Writes a collected member run contiguously.
    fn write_members(&mut self, entries: &[MemberEntry]) -> (u32, u32) {
        let first = self.builder.member_count();
        let mut count = 0;

        self.written_call = TYPE_NONE;
        self.written_construct = TYPE_NONE;
        self.written_extra.clear();
        self.written_open = false;

        for entry in entries {
            // A signature is no member: it is kept for `note_signatures()`.
            if (entry.flags & ENTRY_CALL) != 0 {
                self.written_call = entry.type_id;
            } else if (entry.flags & ENTRY_CONSTRUCT) != 0 {
                self.written_construct = entry.type_id;
            } else if (entry.flags & ENTRY_OPEN) != 0 {
                self.written_open = true;
            } else if (entry.flags & ENTRY_EXTRA) != 0 {
                // Nor is this one: it is kept for `note_extra()`.
                let flags = self.settled_flags(entry) & !ENTRY_EXTRA;

                self.written_extra
                    .extend_from_slice(&[entry.name, entry.type_id, flags, entry.node]);
            } else {
                let flags = self.settled_flags(entry);

                self.builder
                    .add_member(entry.name, entry.type_id, flags, entry.node);
                count += 1;
            }
        }

        (first, count)
    }

    /// Says what a type is called and constructed through, from the
    /// signatures the member run last written set apart.
    fn note_signatures(&mut self, type_id: u32) {
        if self.written_call != TYPE_NONE {
            self.builder.set_call_signature(type_id, self.written_call);
        }

        if self.written_construct != TYPE_NONE {
            self.builder
                .set_construct_signature(type_id, self.written_construct);
        }

        self.note_extra(type_id);
    }

    /// Says what a type's member run leaves out, from what the member run
    /// last written set apart: nothing, for a run that set nothing apart.
    fn note_extra(&mut self, type_id: u32) {
        if self.written_extra.is_empty() {
            return;
        }

        let mut extra = vec![if self.written_open { 0 } else { 1 }];

        extra.extend_from_slice(&self.written_extra);

        let pool = self.builder.pool_list(&extra);

        self.builder.set_extra_members(type_id, pool);
    }

    //-------------------------------------------------------------------------
    // Declarations
    //-------------------------------------------------------------------------

    /// Descends into every child of a node with the declaration pass.
    fn declare_children(&mut self, node: u32) {
        let ast = self.ast;
        let kind = ast.kind(node);
        let base = kind as usize * SLOT_COUNT;

        for slot in 0..SLOT_COUNT {
            let shape = SLOT_TABLE[base + slot];

            if u32::from(shape) == SLOT_NODE {
                let child = ast.field(node, NODE_A + slot);

                if child != 0 {
                    self.declare(child);
                }
            } else if u32::from(shape) == SLOT_LIST {
                let list = ast.field(node, NODE_A + slot);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let child = ast.raw_list_item(list, i);

                    if child != 0 {
                        self.declare(child);
                    }
                }
            }
        }
    }

    /// The declaration pass: reads every signature and declared type.
    fn declare(&mut self, node: u32) {
        let ast = self.ast;

        match ast.kind(node) {
            N_FUNCTION_DECLARATION | N_TS_DECLARE_FUNCTION => {
                let type_id = self.function_type(node);
                let id = ast.field(node, NODE_A);

                if id != 0 {
                    let symbol = self.declared_symbol(id);

                    if symbol != -1 {
                        self.bind_function(symbol as u32, node, type_id);
                    }

                    self.record(id, type_id);
                }

                self.record(node, type_id);
            }

            N_FUNCTION_EXPRESSION
            | N_ARROW_FUNCTION_EXPRESSION
            | N_TS_EMPTY_BODY_FUNCTION_EXPRESSION => {
                let type_id = self.function_type(node);

                self.record(node, type_id);
            }

            N_CLASS_DECLARATION | N_CLASS_EXPRESSION => {
                self.class_type(node);
            }

            N_TS_INTERFACE_DECLARATION => {
                self.interface_type(node);
                return;
            }

            N_TS_TYPE_ALIAS_DECLARATION => {
                self.alias_type(node);
                return;
            }

            N_TS_ENUM_DECLARATION => {
                self.enum_type(node);
                return;
            }

            N_TS_MODULE_DECLARATION => {
                let id = ast.field(node, NODE_A);
                let symbol = if ast.kind(id) == N_IDENTIFIER {
                    self.declared_symbol(id)
                } else {
                    -1
                };
                let symbol_word = if symbol == -1 {
                    0
                } else {
                    self.symbol_for(symbol as u32) + 1
                };
                let handle = self.handle(node);
                let type_id = self.builder.add_type(
                    TYF_OBJECT,
                    TYS_NAMESPACE,
                    symbol_word,
                    0,
                    0,
                    0,
                    0,
                    handle,
                );

                // A namespace can merge with a function, class, enum, or
                // variable of the same name, and the merged value is that
                // declaration's: `typeof getBindingIdentifiers` stays a
                // function after `declare namespace getBindingIdentifiers`
                // adds to it, wherever the two sit in the file. When such
                // a declaration shares the symbol, the namespace types
                // neither the symbol nor its own node beyond what the
                // merge partner already recorded. The symbol's *declared
                // type* is never the namespace object either way: a bare
                // namespace name is not a type, and the interface, alias,
                // or enum it merges with is what a type reference means.
                let merged = symbol != -1 && self.merges_with_value(symbol as u32);

                if symbol != -1 && !merged {
                    self.builder.set_symbol_type(symbol as u32, type_id);
                }

                // A namespace inside an ambient module is ambient too.
                if (ast.kind(ast.field(node, NODE_A)) == N_LITERAL || ast.is_global_module(node))
                    && (ast.flags(node) & NF_DECLARE) != 0
                {
                    for (statement, _) in self.namespace_statements(node) {
                        if ast.kind(statement) == N_TS_MODULE_DECLARATION {
                            self.ambient_namespaces.insert(statement);
                        }
                    }
                }

                if symbol != -1 {
                    let ambient = self.declaration_file
                        || (ast.flags(node) & NF_DECLARE) != 0
                        || self.ambient_namespaces.contains(&node);

                    self.namespaces
                        .push((symbol as u32, type_id, node, ambient));

                    if merged && !self.merged_namespaces.contains(&(symbol as u32)) {
                        self.merged_namespaces.push(symbol as u32);
                    }

                    // A namespace inside an ambient one is ambient too.
                    if ambient {
                        for (statement, _) in self.namespace_statements(node) {
                            if ast.kind(statement) == N_TS_MODULE_DECLARATION {
                                self.ambient_namespaces.insert(statement);
                            }
                        }
                    }
                }

                let recorded = if merged {
                    self.builder.symbol_type(symbol as u32)
                } else {
                    type_id
                };

                self.record(node, recorded);
            }

            N_VARIABLE_DECLARATOR => {
                let id = ast.field(node, NODE_A);

                if ast.kind(id) == N_IDENTIFIER {
                    let type_id = self.annotated(ast.field(id, NODE_B));

                    if type_id != TYPE_NONE {
                        let symbol = self.declared_symbol(id);

                        if symbol != -1 {
                            self.builder.set_symbol_type(symbol as u32, type_id);
                        }

                        self.record(id, type_id);
                    }
                } else {
                    // A destructuring pattern can still carry an annotation.
                    let type_id = self.annotated(ast.field(id, NODE_B));

                    self.record(id, type_id);
                }
            }

            N_IMPORT_DECLARATION => {
                self.declare_imports(node);
                return;
            }

            N_TS_IMPORT_EQUALS_DECLARATION => {
                if ast.kind(ast.field(node, NODE_B)) == N_TS_EXTERNAL_MODULE_REFERENCE {
                    let local = ast.field(node, NODE_A);
                    let symbol = self.declared_symbol(local);

                    if symbol != -1 {
                        let name: Vec<u16> = EXPORT_ASSIGN.encode_utf16().collect();

                        self.declare_binding(local, symbol as u32, Some(&name));

                        // A module with no `export =` is bound whole.
                        if !self.imported_entries.contains_key(&(symbol as u32)) {
                            self.namespace_imports.insert(symbol as u32);
                        }
                    }

                    return;
                }
            }

            N_CATCH_CLAUSE => {
                let parameter = ast.field(node, NODE_A);

                if parameter != 0 && ast.kind(parameter) == N_IDENTIFIER {
                    self.parameter_type(parameter);
                }
            }

            _ => {}
        }

        self.declare_children(node);
    }

    /// Binds a function declaration's type to its symbol. The first
    /// declaration binds as it stands; a further body-less one is another
    /// overload, and the symbol's type becomes an overloaded record over all
    /// of them. A declaration with a body that follows signatures is their
    /// implementation, which callers never see.
    fn bind_function(&mut self, symbol: u32, node: u32, type_id: u32) {
        let current = self.builder.symbol_type(symbol);

        if current == TYPE_NONE {
            self.builder.set_symbol_type(symbol, type_id);
            return;
        }

        if self.ast.kind(node) != N_TS_DECLARE_FUNCTION {
            return;
        }

        // Overloads sit together, so the newest entry is almost always it.
        if let Some(index) = self.overloads.iter().rposition(|entry| entry.0 == symbol) {
            self.overloads[index].1.push(type_id);

            if self.builder.type_field(current, TY_DATA1)
                != self.builder.type_field(type_id, TY_DATA1)
            {
                self.builder.patch_type(current, TY_DATA1, TYPE_NONE);
            }

            return;
        }

        // Whatever else already holds the name keeps it.
        if (self.builder.type_field(current, TY_SHAPE) & (TYS_FUNCTION | TYS_CONSTRUCTOR))
            != TYS_FUNCTION
        {
            return;
        }

        let pair = vec![current, type_id];
        let merged = self.overload_type(&pair, 0);

        self.overloads.push((symbol, pair));
        self.builder.replace_symbol_type(symbol, merged);
    }

    /// The record of a function with several signatures. Its return type is
    /// the one every signature shares, and nothing when they differ. `pool`
    /// is the pool handle of the list, `0` to fill in later.
    fn overload_type(&mut self, signatures: &[u32], pool: u32) -> u32 {
        let mut returns = self.builder.type_field(signatures[0], TY_DATA1);

        for &signature in &signatures[1..] {
            if !self.same_type(
                self.builder.type_field(signature, TY_DATA1),
                returns,
                MEMBER_LOOKUP_DEPTH,
            ) {
                returns = TYPE_NONE;
                break;
            }
        }

        let node = self.builder.type_field(signatures[0], TY_NODE);

        self.builder.add_type(
            TYF_OBJECT,
            TYS_FUNCTION | TYS_OVERLOADED,
            0,
            pool,
            returns,
            0,
            0,
            node,
        )
    }

    /// Folds the methods of one name in a member list into a single member
    /// whose type is their overloaded record, at the first one's position.
    /// `bounds` is where each declaration after the first starts in
    /// `entries`, or `None` when one declaration wrote them all.
    fn merge_overloads(&mut self, entries: &mut Vec<MemberEntry>, bounds: Option<&[usize]>) {
        // Which declaration each entry came from, kept beside it as it moves.
        let mut groups: Vec<u32> = Vec::new();

        if let Some(bounds) = bounds {
            let mut group = 0;

            for i in 0..entries.len() {
                while group < bounds.len() && bounds[group] <= i {
                    group += 1;
                }

                groups.push(group as u32);
            }
        }

        let grouped = bounds.is_some();
        let mut i = 0;

        while i < entries.len() {
            if (entries[i].flags & TMF_METHOD) != 0 {
                let name = entries[i].name;
                let mut signatures: Vec<u32> = Vec::new();
                let mut declarations: Vec<u32> = Vec::new();
                let mut kept = i + 1;

                // A method is deprecated when every signature of it is.
                let mut flags = self.settled_flags(&entries[i]);

                for j in (i + 1)..entries.len() {
                    if entries[j].name == name
                        && (entries[j].flags & TMF_METHOD) != 0
                        && ((entries[j].flags ^ entries[i].flags) & ENTRY_EXTRA) == 0
                    {
                        flags &= self.settled_flags(&entries[j]) | !TMF_DEPRECATED;

                        if signatures.is_empty() {
                            signatures.push(entries[i].type_id);

                            if grouped {
                                declarations.push(groups[i]);
                            }
                        }

                        signatures.push(entries[j].type_id);

                        if grouped {
                            declarations.push(groups[j]);
                        }
                    } else {
                        if grouped {
                            groups[kept] = groups[j];
                        }

                        entries.swap(kept, j);
                        kept += 1;
                    }
                }

                if !signatures.is_empty() {
                    entries.truncate(kept);

                    let pool = self.builder.pool_list(&signatures);
                    let type_id = self.overload_type(&signatures, pool);

                    self.remember_candidates(
                        type_id,
                        &signatures,
                        if grouped { Some(&declarations) } else { None },
                    );
                    entries[i].type_id = type_id;
                    entries[i].flags = if self.deprecated_nodes.is_empty() {
                        flags
                    } else {
                        flags | ENTRY_SETTLED
                    };
                }
            }

            i += 1;
        }
    }

    /// Works out the order a call tries an overloaded record's signatures in,
    /// and keeps it when it is not the order the record lists them in. The
    /// checker tries a later declaration's signatures before an earlier
    /// one's, and before either, every signature with a parameter whose type
    /// is written as a literal; this is its own procedure, step for step.
    /// `declarations` says which declaration each signature came from, or
    /// is `None` when one declaration holds them all.
    fn remember_candidates(
        &mut self,
        type_id: u32,
        signatures: &[u32],
        declarations: Option<&[u32]>,
    ) {
        let mut ordered: Vec<u32> = Vec::with_capacity(signatures.len());
        let mut moved = false;
        let mut last: i64 = -1;
        let mut cutoff = 0;
        let mut index = 0;
        let mut specialized = 0;

        for (i, &signature) in signatures.iter().enumerate() {
            let declaration = declarations.map_or(0, |list| list[i] as i64);

            if declaration == last {
                index += 1;
            } else {
                last = declaration;
                index = cutoff;
            }

            let at = if self.has_literal_parameter(signature) {
                specialized += 1;
                cutoff += 1;
                specialized - 1
            } else {
                index
            };

            if at < ordered.len() {
                moved = true;
                ordered.insert(at, signature);
            } else {
                ordered.push(signature);
            }
        }

        if moved {
            let pool = self.builder.pool_list(&ordered);

            self.candidates.insert(type_id, ordered);
            self.builder.set_call_order(type_id, pool);
        }
    }

    /// The parameter list of a signature.
    fn signature_parameters(&self, signature: u32) -> u32 {
        let handle = self.builder.type_field(signature, TY_NODE);
        let node = self.ast.node_at_handle(handle);
        let kind = self.ast.kind(node);

        // A call or construct signature has no name before its parameters.
        if kind == N_TS_CALL_SIGNATURE_DECLARATION || kind == N_TS_CONSTRUCT_SIGNATURE_DECLARATION {
            self.ast.field(node, NODE_A)
        } else {
            self.ast.field(node, NODE_B)
        }
    }

    /// Whether any parameter of a signature has a type written as a literal:
    /// `"a"`, `1`, `true`, `null`. A union of literals is not one.
    fn has_literal_parameter(&self, signature: u32) -> bool {
        let ast = self.ast;
        let params = self.signature_parameters(signature);
        let size = ast.raw_list_size(params);

        for i in 0..size {
            let mut parameter = ast.raw_list_item(params, i);

            if ast.kind(parameter) == N_TS_PARAMETER_PROPERTY {
                parameter = ast.field(parameter, NODE_A);
            }

            if ast.kind(parameter) == N_ASSIGNMENT_PATTERN {
                parameter = ast.field(parameter, NODE_A);
            }

            let annotation = ast.field(parameter, NODE_B);

            if annotation != 0 {
                let kind = ast.kind(ast.field(annotation, NODE_A));

                if kind == N_TS_LITERAL_TYPE || kind == N_TS_NULL_KEYWORD {
                    return true;
                }
            }
        }

        false
    }

    /// Picks the signature of an overloaded record a call selects, when what
    /// the call states leaves no doubt: the first signature, in the order the
    /// checker tries them, that certainly takes the call, provided none
    /// before it might — or the one signature left when the rest cannot.
    /// `args` is the type ID of each argument, `TYPE_NONE` where unknown.
    /// Returns `TYPE_NONE` when the choice is not certain.
    fn resolve_overload(&self, callee: u32, call: u32, args: &[u32]) -> u32 {
        if !self.weighable(call, args.len() as u32) {
            return TYPE_NONE;
        }

        let ordered = self.candidates.get(&callee);
        let pool = self.builder.type_field(callee, TY_DATA0);
        let count = match ordered {
            Some(list) => list.len() as u32,
            None => self.builder.pool_count(pool),
        };
        let mut pending = TYPE_NONE;

        for i in 0..count {
            let signature = match ordered {
                Some(list) => list[i as usize],
                None => self.builder.pool_item(pool, i),
            };
            let fit = self.signature_fit(signature, args, None, self.written_count(call));

            if fit == FIT_NO {
                continue;
            }

            // Two that might take the call: choosing is the checker's job.
            if pending != TYPE_NONE {
                return TYPE_NONE;
            }

            if fit == FIT_YES {
                return signature;
            }

            pending = signature;
        }

        pending
    }

    /// Whether a call's arguments can be weighed against signatures at
    /// all: it writes no type arguments, which rule signatures out by
    /// their arity, and spreads no argument, which hides how many there
    /// are.
    fn weighable(&self, call: u32, count: u32) -> bool {
        let ast = self.ast;
        let list = ast.field(call, NODE_B);

        (0..count).all(|i| ast.kind(ast.raw_list_item(list, i)) != N_SPREAD_ELEMENT)
    }

    /// How many type arguments a call writes, `0` for one that writes
    /// none.
    fn written_count(&self, call: u32) -> u32 {
        let ast = self.ast;
        let written = ast.field(call, NODE_C);

        if written == 0 {
            0
        } else {
            ast.raw_list_size(ast.field(written, NODE_A))
        }
    }

    /// The signatures of an overloaded record that the arguments typed so
    /// far do not rule out, in the order the checker tries them; empty
    /// when the arguments cannot be weighed. `args` is the type ID of each
    /// argument, `TYPE_NONE` where unknown or not typed yet.
    fn standing(&self, callee: u32, call: u32, args: &[u32]) -> Vec<u32> {
        let mut standing: Vec<u32> = Vec::new();

        if !self.weighable(call, args.len() as u32) {
            return standing;
        }

        let ordered = self.candidates.get(&callee);
        let pool = self.builder.type_field(callee, TY_DATA0);
        let count = match ordered {
            Some(list) => list.len() as u32,
            None => self.builder.pool_count(pool),
        };

        for i in 0..count {
            let signature = match ordered {
                Some(list) => list[i as usize],
                None => self.builder.pool_item(pool, i),
            };

            let fit = self.signature_fit(signature, args, None, self.written_count(call));

            if fit != FIT_NO {
                standing.push(signature);
            }

            // One that certainly takes the call is never passed over.
            if fit == FIT_YES {
                break;
            }
        }

        standing
    }

    /// Whether a signature can take a call's arguments, by how many there are
    /// and by what each one is: `FIT_NO`, `FIT_MAYBE`, or `FIT_YES`.
    /// `args` is the type ID of each argument, `TYPE_NONE` where unknown.
    /// A signature read from another buffer has no parameter list, and
    /// says how it takes its arguments in its markers.
    fn signature_fit(
        &self,
        signature: u32,
        args: &[u32],
        waiting: Option<&[bool]>,
        written: u32,
    ) -> u32 {
        let count = args.len() as u32;
        let ast = self.ast;
        let pool = self.builder.type_field(signature, TY_DATA0);
        let size;
        let mut start = 0;
        let mut rest = false;
        let mut required = 0;

        if self.builder.type_field(signature, TY_NODE) == 0 {
            size = self.builder.pool_count(pool);

            // A `this` parameter takes no argument.
            if self.parameter_marker(signature, 0) == PARAMETER_THIS {
                start = 1;
            }

            for i in start..size {
                let marker = self.parameter_marker(signature, i);

                if marker == PARAMETER_REST {
                    rest = true;
                } else if marker != PARAMETER_OPTIONAL {
                    required = i - start + 1;
                }
            }
        } else {
            let params = self.signature_parameters(signature);

            size = ast.raw_list_size(params);

            // A `this` parameter takes no argument.
            if size > 0 {
                let first = ast.raw_list_item(params, 0);

                if ast.kind(first) == N_IDENTIFIER && ast.name(first) == [116, 104, 105, 115] {
                    start = 1;
                }
            }

            for i in start..size {
                let mut parameter = ast.raw_list_item(params, i);

                if ast.kind(parameter) == N_TS_PARAMETER_PROPERTY {
                    parameter = ast.field(parameter, NODE_A);
                }

                let kind = ast.kind(parameter);

                if kind == N_REST_ELEMENT {
                    rest = true;
                } else if kind != N_ASSIGNMENT_PATTERN && (ast.flags(parameter) & NF_OPTIONAL) == 0
                {
                    required = i - start + 1;
                }
            }
        }

        if !rest && count > size - start {
            return FIT_NO;
        }

        // An argument can be left out only when its parameter's type admits
        // `void`, so one that never can rules the signature out.
        for i in count..required {
            if self.never_void(self.builder.pool_item(pool, start + i), 4) {
                return FIT_NO;
            }
        }

        // The receiver a `this` parameter constrains is never looked at.
        let mut fit = if start == 0 && count >= required {
            FIT_YES
        } else {
            FIT_MAYBE
        };
        let plain = size - start - u32::from(rest);
        let own = self.own_parameters(signature);

        // A signature has to take the type arguments the call writes, and
        // its arguments are then not weighed, since its type parameters are
        // no longer its to infer. One past those written needs a default.
        if written > 0 {
            if (own.len() as u32) < written
                || own[written as usize..]
                    .iter()
                    .any(|&parameter| self.builder.type_field(parameter, TY_DATA1) == TYPE_NONE)
            {
                return FIT_NO;
            }

            return FIT_MAYBE;
        }

        for i in 0..count {
            // A function still to be typed is left out of the judgement.
            if waiting.is_some_and(|waiting| waiting[i as usize]) {
                continue;
            }

            // What a rest parameter collects is not compared.
            let one = if i < plain {
                self.argument_fit(
                    args[i as usize],
                    self.builder.pool_item(pool, start + i),
                    &own,
                )
            } else {
                FIT_MAYBE
            };

            if one == FIT_NO {
                return FIT_NO;
            }

            if one == FIT_MAYBE {
                fit = FIT_MAYBE;
            }
        }

        fit
    }

    /// Whether a parameter takes an argument. Four things are judged, and
    /// everything else — an object against an object, a literal against a
    /// literal of its kind — is left to the checker:
    ///
    /// - a parameter that is the signature's own type parameter, with no
    ///   constraint, takes anything;
    /// - an argument that is a string, number, bigint, or boolean
    ///   certainly fits a parameter of its own keyword, `any`, or
    ///   `unknown`, and certainly does not fit one made only of other
    ///   primitives;
    /// - a function that cannot be a type predicate does not fit a
    ///   parameter that has to be one;
    /// - an object type written out member by member fits a parameter
    ///   that is a string index signature of the signature's own type
    ///   parameter.
    fn argument_fit(&self, arg: u32, parameter: u32, own: &[u32]) -> u32 {
        if parameter != TYPE_NONE
            && own.contains(&parameter)
            && self.builder.type_field(parameter, TY_DATA0) == TYPE_NONE
        {
            return FIT_YES;
        }

        if arg == TYPE_NONE {
            return FIT_MAYBE;
        }

        let flags = self.builder.type_field(arg, TY_FLAGS);

        // `null` and `undefined` fit a union that names them.
        if (arg == TYPE_NULL || arg == TYPE_UNDEFINED)
            && parameter != TYPE_NONE
            && (self.builder.type_field(parameter, TY_FLAGS) & TYF_UNION) != 0
        {
            let pool = self.builder.type_field(parameter, TY_DATA0);

            for i in 0..self.builder.pool_count(pool) {
                if self.builder.pool_item(pool, i) == arg {
                    return FIT_YES;
                }
            }
        }

        for (kind, keyword) in PRIMITIVE_KINDS {
            if flags != 0 && (flags & !kind) == 0 {
                return self.parameter_fit(parameter, kind, keyword);
            }
        }

        if parameter == TYPE_NONE {
            return FIT_MAYBE;
        }

        // An object is never a primitive.
        if self.is_object_value(arg) && self.only_primitive(parameter) {
            return FIT_NO;
        }

        // A library object has no member its interface does not declare.
        let named = self.builder.type_field(arg, TY_SYMBOL);

        if named != 0
            && (self.builder.type_field(arg, TY_SHAPE) & (TYS_REFERENCE | TYS_ARRAY))
                == TYS_REFERENCE
            && self.builder.symbol_field(named - 1, SY_ORIGIN) == TYO_LIB
        {
            let name = self
                .builder
                .string_at(self.builder.symbol_field(named - 1, SY_NAME))
                .to_vec();

            if self.lacks_member(parameter, &name) {
                return FIT_NO;
            }
        }

        if let Some(position) = self.predicate_position(parameter) {
            // A predicate about that parameter is what is asked for.
            if self.is_predicate_about(arg, position) {
                return FIT_YES;
            }

            if self.never_predicate(arg, position) {
                return FIT_NO;
            }
        }

        if self.collection_fit(arg, parameter, own) {
            return FIT_YES;
        }

        if self.indexed_by(parameter, own).is_some() && self.is_listed(arg) {
            FIT_YES
        } else {
            FIT_MAYBE
        }
    }

    /// Whether a type is the standard library's `Iterable` of one type: a
    /// reference to it with one type argument.
    fn is_iterable_reference(&self, type_id: u32) -> bool {
        let builder = &self.builder;
        let symbol = builder.type_field(type_id, TY_SYMBOL);
        let pool = builder.type_field(type_id, TY_DATA0);

        (builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) != 0
            && symbol != 0
            && pool != 0
            && builder.pool_count(pool) == 1
            && builder.symbol_field(symbol - 1, SY_ORIGIN) == TYO_LIB
            && i64::from(builder.symbol_field(symbol - 1, SY_NAME))
                == builder.string_id_ascii("Iterable")
    }

    /// Whether an argument certainly fits a parameter that collects the
    /// signature's own type parameters: `readonly T[]` and `Iterable<T>`,
    /// which take any array and anything known to be iterable, and the
    /// same of a tuple of them, `readonly (readonly [K, V])[]`, which take
    /// what holds tuples of that length — an array literal of array
    /// literals among them, which the checker reads as tuples there. This
    /// is how `new Map(pairs)` and `new Set(values)` are told from the
    /// signatures beside them.
    fn collection_fit(&self, arg: u32, parameter: u32, own: &[u32]) -> bool {
        let builder = &self.builder;
        let expected = self.given_part(parameter);

        if expected == TYPE_NONE {
            return false;
        }

        let expected_shape = builder.type_field(expected, TY_SHAPE);
        let listed =
            (expected_shape & (TYS_REFERENCE | TYS_ARRAY)) == (TYS_REFERENCE | TYS_ARRAY);

        if !listed && !self.is_iterable_reference(expected) {
            return false;
        }

        let element =
            self.aliased_type(builder.pool_item(builder.type_field(expected, TY_DATA0), 0));
        let actual = self.aliased_type(arg);
        let actual_shape = builder.type_field(actual, TY_SHAPE);
        let is_array = (actual_shape & (TYS_ARRAY | TYS_TUPLE)) != 0;

        // An array that cannot be written is not one that can.
        if listed
            && (!is_array
                || ((actual_shape & TYS_READONLY) != 0 && (expected_shape & TYS_READONLY) == 0))
        {
            return false;
        }

        let mut yielded = TYPE_NONE;

        if (actual_shape & (TYS_ARRAY | TYS_TUPLE)) == TYS_ARRAY {
            yielded = builder.pool_item(builder.type_field(actual, TY_DATA0), 0);
        } else if !is_array {
            yielded = self.yielded.get(&arg).copied().unwrap_or(TYPE_NONE);
        }

        if own.contains(&element) {
            return (is_array || yielded != TYPE_NONE) && self.own_takes(element, yielded);
        }

        // What it holds is the very keyword asked for: `Iterable<number>`.
        if yielded != TYPE_NONE
            && yielded == element
            && (builder.type_field(element, TY_FLAGS) & !TYF_PRIMITIVE) == 0
            && builder.type_field(element, TY_SHAPE) == 0
        {
            return true;
        }

        if element == TYPE_NONE
            || (builder.type_field(element, TY_SHAPE) & TYS_TUPLE) == 0
            || !self.tuple_plain(element)
        {
            return false;
        }

        let items = builder.type_field(element, TY_DATA0);
        let count = builder.pool_count(items);

        for i in 0..count {
            if !own.contains(&builder.pool_item(items, i)) {
                return false;
            }
        }

        if let Some(rows) = self.row_literals.get(&arg) {
            return rows[0].len() as u32 == count
                && rows.iter().all(|row| {
                    (0..count).all(|i| self.own_takes(builder.pool_item(items, i), row[i as usize]))
                });
        }

        let row = if yielded == TYPE_NONE {
            TYPE_NONE
        } else {
            self.aliased_type(yielded)
        };

        if row == TYPE_NONE
            || (builder.type_field(row, TY_SHAPE) & TYS_TUPLE) == 0
            || !self.tuple_plain(row)
            || builder.pool_count(builder.type_field(row, TY_DATA0)) != count
            || ((builder.type_field(row, TY_SHAPE) & TYS_READONLY) != 0
                && (builder.type_field(element, TY_SHAPE) & TYS_READONLY) == 0)
        {
            return false;
        }

        let held = builder.type_field(row, TY_DATA0);

        (0..count)
            .all(|i| self.own_takes(builder.pool_item(items, i), builder.pool_item(held, i)))
    }

    /// Whether one of a signature's own type parameters certainly takes a
    /// type: always, with no constraint; and an object, where the
    /// constraint is `object` or the library's `WeakKey`.
    fn own_takes(&self, parameter: u32, value: u32) -> bool {
        let builder = &self.builder;
        let constraint = builder.type_field(parameter, TY_DATA0);

        if constraint == TYPE_NONE {
            return true;
        }

        if value == TYPE_NONE || !self.is_object_value(value) {
            return false;
        }

        let symbol = builder.type_field(constraint, TY_SYMBOL);

        (builder.type_field(constraint, TY_FLAGS) & TYF_NON_PRIMITIVE) != 0
            || (symbol != 0
                && (builder.type_field(constraint, TY_SHAPE) & TYS_REFERENCE) != 0
                && builder.symbol_field(symbol - 1, SY_ORIGIN) == TYO_LIB
                && i64::from(builder.symbol_field(symbol - 1, SY_NAME))
                    == builder.string_id_ascii("WeakKey"))
    }

    /// The tuple a parameter collects rows of: the element of an array, or
    /// what an `Iterable` yields, when that is a tuple of a given length.
    /// `TYPE_NONE` when the parameter collects nothing of that shape.
    fn row_tuple(&self, parameter: u32, length: usize) -> u32 {
        let builder = &self.builder;
        let expected = if parameter == TYPE_NONE {
            TYPE_NONE
        } else {
            self.given_part(parameter)
        };

        if expected == TYPE_NONE
            || ((builder.type_field(expected, TY_SHAPE) & (TYS_REFERENCE | TYS_ARRAY))
                != (TYS_REFERENCE | TYS_ARRAY)
                && !self.is_iterable_reference(expected))
        {
            return TYPE_NONE;
        }

        let element =
            self.aliased_type(builder.pool_item(builder.type_field(expected, TY_DATA0), 0));

        if element != TYPE_NONE
            && (builder.type_field(element, TY_SHAPE) & TYS_TUPLE) != 0
            && self.tuple_plain(element)
            && builder.pool_count(builder.type_field(element, TY_DATA0)) as usize == length
        {
            element
        } else {
            TYPE_NONE
        }
    }

    /// The one part of a type that is neither `null` nor `undefined`: what
    /// a parameter that may be left out takes when it is given. The type
    /// the name stands for, or its one such part; `TYPE_NONE` when a union
    /// has two or more.
    fn given_part(&self, type_id: u32) -> u32 {
        let named = self.aliased_type(type_id);

        if (self.builder.type_field(named, TY_FLAGS) & TYF_UNION) == 0 {
            return named;
        }

        let pool = self.builder.type_field(named, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut found = TYPE_NONE;

        for i in 0..count {
            let part = self.builder.pool_item(pool, i);

            if (self.builder.type_field(part, TY_FLAGS) & !TYF_NULLISH) != 0 {
                if found != TYPE_NONE {
                    return TYPE_NONE;
                }

                found = self.aliased_type(part);
            }
        }

        found
    }

    /// Which parameter a parameter's type has to be a type predicate
    /// about: `(value: T) => value is S` has to be given a function that
    /// says what its first parameter is. The one-based position of the
    /// parameter the predicate tests, `0` for `this`; `None` when the type
    /// is no function that returns a predicate.
    fn predicate_position(&self, parameter: u32) -> Option<u32> {
        let expected = self.given_part(parameter);

        if expected == TYPE_NONE
            || (self.builder.type_field(expected, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
        {
            return None;
        }

        let returns = self.builder.type_field(expected, TY_DATA1);

        if returns != TYPE_NONE
            && (self.builder.type_field(returns, TY_SHAPE) & TYS_PREDICATE) != 0
        {
            Some(self.builder.type_field(returns, TY_DATA0))
        } else {
            None
        }
    }

    /// Whether a function is a type predicate about one of its parameters:
    /// one declared to be, or one whose returned test this walk found to be
    /// one.
    fn is_predicate_about(&self, arg: u32, position: u32) -> bool {
        let actual = self.aliased_type(arg);

        if position == 0
            || (self.builder.type_field(actual, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
        {
            return false;
        }

        let returns = self.builder.type_field(actual, TY_DATA1);

        returns != TYPE_NONE
            && (self.builder.type_field(returns, TY_SHAPE) & TYS_PREDICATE) != 0
            && (self.builder.type_field(returns, TY_FLAGS) & TYF_VOID) == 0
            && self.builder.type_field(returns, TY_DATA0) == position
    }

    /// Whether a value the standard library declares is called through one
    /// signature whose return type is no type predicate: `Boolean`, which
    /// `filter(Boolean)` passes where a predicate could go.
    fn is_plain_callable(&mut self, type_id: u32) -> bool {
        let symbol = self.builder.type_field(type_id, TY_SYMBOL);

        if (self.builder.type_field(type_id, TY_SHAPE) & TYS_REFERENCE) == 0
            || symbol == 0
            || self.builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LIB
        {
            return false;
        }

        let signature = self.signature_of(type_id, TP_CALL, MEMBER_LOOKUP_DEPTH);

        if signature == TYPE_NONE
            || (self.builder.type_field(signature, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
        {
            return false;
        }

        let returns = self.builder.type_field(signature, TY_DATA1);

        returns != TYPE_NONE && (self.builder.type_field(returns, TY_SHAPE) & TYS_PREDICATE) == 0
    }

    /// Whether a function certainly is no type predicate about one of its
    /// parameters. A function is one when it is declared to be, and since
    /// the checker infers predicates, when its body is one expression
    /// that tells the parameter's type apart. So a function is certainly
    /// none when it states a return type that is no predicate, or is
    /// `async` or a generator, or has no such parameter, or never reads
    /// it — and, for an arrow function with an expression for a body, when
    /// the parameter's type is not one a test could tell apart and every
    /// read of it is the object of a member access: `x => x.id === id`.
    /// `position` is the one-based position of the parameter, `0` for
    /// `this`.
    fn never_predicate(&self, arg: u32, position: u32) -> bool {
        let ast = self.ast;
        let actual = self.aliased_type(arg);
        let handle = self.builder.type_field(actual, TY_NODE);

        if position == 0 {
            return false;
        }

        // A library value called through a signature that is none.
        if self.plain_callable.get(&arg) == Some(&true) {
            return true;
        }

        if handle == 0
            || (self.builder.type_field(actual, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
        {
            return false;
        }

        let returns = self.builder.type_field(actual, TY_DATA1);

        // A predicate about another parameter is none about this one.
        if returns != TYPE_NONE
            && (self.builder.type_field(returns, TY_SHAPE) & TYS_PREDICATE) != 0
        {
            return self.builder.type_field(returns, TY_DATA0) != position;
        }

        let node = ast.node_at_handle(handle);

        match ast.kind(node) {
            // A signature with no body is what it is written as.
            N_TS_FUNCTION_TYPE
            | N_TS_DECLARE_FUNCTION
            | N_TS_EMPTY_BODY_FUNCTION_EXPRESSION
            | N_TS_METHOD_SIGNATURE
            | N_TS_CALL_SIGNATURE_DECLARATION
            | N_TS_CONSTRUCT_SIGNATURE_DECLARATION => return true,

            N_FUNCTION_DECLARATION | N_FUNCTION_EXPRESSION | N_ARROW_FUNCTION_EXPRESSION => {}

            _ => return false,
        }

        if ast.field(node, NODE_E) != 0 || (ast.flags(node) & (NF_ASYNC | NF_GENERATOR)) != 0 {
            return true;
        }

        let params = ast.field(node, NODE_B);

        if position > ast.raw_list_size(params) {
            return true;
        }

        let parameter = ast.raw_list_item(params, position - 1);

        // A pattern or a rest is never what a predicate is about.
        if ast.kind(parameter) != N_IDENTIFIER {
            return ast.kind(parameter) != N_ASSIGNMENT_PATTERN;
        }

        let symbol = self.declared_symbol(parameter);

        if symbol == -1 {
            return false;
        }

        let symbol = symbol as u32;
        let references = scope_symbol_field(self.scope_words, symbol, V_REFERENCES);

        if scope_list_count(self.scope_words, references) == 0 {
            return true;
        }

        let body = ast.field(node, NODE_C);
        let type_id = self.builder.symbol_type(symbol);

        if type_id == TYPE_NONE
            || ast.kind(node) != N_ARROW_FUNCTION_EXPRESSION
            || ast.kind(body) == N_BLOCK_STATEMENT
        {
            return false;
        }

        // A type with nothing in it for a test to tell apart.
        let flags = self
            .builder
            .type_field(self.aliased_type(type_id), TY_FLAGS);

        (flags == TYF_OBJECT || flags == TYF_STRING || flags == TYF_NUMBER || flags == TYF_BIGINT)
            && !self.reads_bare(body, symbol)
    }

    /// Whether an expression reads a name any other way than as the object
    /// of a member access: `x.a` and `x[0]` are that, and `x`, `f(x)`,
    /// `x instanceof C`, and `x.m()` — which may be a method that says
    /// what `x` is — are not. A function or a class inside the expression
    /// is taken to read it bare.
    fn reads_bare(&self, node: u32, symbol: u32) -> bool {
        let ast = self.ast;
        let kind = ast.kind(node);
        let names = |ident: u32| self.resolved_symbol(ident, RF_VALUE) == i64::from(symbol);

        match kind {
            N_IDENTIFIER => return names(node),

            N_FUNCTION_EXPRESSION | N_ARROW_FUNCTION_EXPRESSION | N_CLASS_EXPRESSION => {
                return true
            }

            N_MEMBER_EXPRESSION => {
                let object = ast.field(node, NODE_A);

                if (ast.kind(object) != N_IDENTIFIER || !names(object))
                    && self.reads_bare(object, symbol)
                {
                    return true;
                }

                return (ast.flags(node) & NF_COMPUTED) != 0
                    && self.reads_bare(ast.field(node, NODE_B), symbol);
            }

            N_CALL_EXPRESSION | N_NEW_EXPRESSION => {
                let callee = ast.field(node, NODE_A);

                if ast.kind(callee) == N_MEMBER_EXPRESSION {
                    let object = ast.field(callee, NODE_A);

                    if ast.kind(object) == N_IDENTIFIER && names(object) {
                        return true;
                    }
                }
            }

            _ => {}
        }

        let base = kind as usize * SLOT_COUNT;

        for slot in 0..SLOT_COUNT {
            let shape = u32::from(SLOT_TABLE[base + slot]);

            if shape == SLOT_NODE {
                let child = ast.field(node, NODE_A + slot);

                if child != 0 && self.reads_bare(child, symbol) {
                    return true;
                }
            } else if shape == SLOT_LIST {
                let list = ast.field(node, NODE_A + slot);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let child = ast.raw_list_item(list, i);

                    if child != 0 && self.reads_bare(child, symbol) {
                        return true;
                    }
                }
            }
        }

        false
    }

    /// Which of a signature's own type parameters a parameter's type is a
    /// string index signature of: `{ [key: string]: T }`, alone or as one
    /// part of a union. The type parameter's position in `own`.
    fn indexed_by(&self, parameter: u32, own: &[u32]) -> Option<usize> {
        let named = self.aliased_type(parameter);

        if (self.builder.type_field(named, TY_FLAGS) & TYF_UNION) != 0 {
            let pool = self.builder.type_field(named, TY_DATA0);
            let count = self.builder.pool_count(pool);

            return (0..count).find_map(|i| self.indexed_by(self.builder.pool_item(pool, i), own));
        }

        if self.builder.type_field(named, TY_FLAGS) != TYF_OBJECT
            || self.builder.type_field(named, TY_SHAPE) != TYS_ANONYMOUS
            || self.builder.type_field(named, TY_MEMBER_COUNT) != 1
        {
            return None;
        }

        let member = self.builder.type_field(named, TY_MEMBER_FIRST);

        if (self.builder.member_field(member, TM_FLAGS) & TMF_INDEX_STRING) == 0 {
            return None;
        }

        let indexed = self.builder.member_field(member, TM_TYPE);

        own.iter().position(|&id| id == indexed)
    }

    /// Whether a type is an object type written out member by member, with
    /// every member's type known and no index signature: the kind the
    /// checker reads as having a string index signature of its members.
    /// `true` for such a type with at least one member.
    fn is_listed(&self, type_id: u32) -> bool {
        if self.builder.type_field(type_id, TY_FLAGS) != TYF_OBJECT
            || self.builder.type_field(type_id, TY_SHAPE) != TYS_ANONYMOUS
        {
            return false;
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);

        count > 0
            && (0..count).all(|i| {
                self.builder.member_field(first + i, TM_TYPE) != TYPE_NONE
                    && (self.builder.member_field(first + i, TM_FLAGS)
                        & (TMF_INDEX_STRING | TMF_INDEX_NUMBER | TMF_GETTER | TMF_SETTER))
                        == 0
            })
    }

    /// Whether a parameter type takes a primitive of one kind: `kind` is
    /// the flags a type of the argument's kind may carry, `keyword` the
    /// flags of that kind's keyword type.
    fn parameter_fit(&self, parameter: u32, kind: u32, keyword: u32) -> u32 {
        if parameter == TYPE_NONE {
            return FIT_MAYBE;
        }

        let flags = self.builder.type_field(parameter, TY_FLAGS);

        // A union takes what any constituent takes; they are never unions.
        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(parameter, TY_DATA0);
            let count = self.builder.pool_count(pool);
            let mut fit = FIT_NO;

            for i in 0..count {
                let one = self.parameter_fit(self.builder.pool_item(pool, i), kind, keyword);

                if one == FIT_YES {
                    return FIT_YES;
                }

                if one == FIT_MAYBE {
                    fit = FIT_MAYBE;
                }
            }

            return fit;
        }

        if (flags & (TYF_ANY | TYF_UNKNOWN)) != 0 || flags == keyword {
            return FIT_YES;
        }

        if flags != 0 && (flags & !TYF_PRIMITIVE) == 0 && (flags & kind) == 0 {
            return FIT_NO;
        }

        let boxed = if keyword == TYF_STRING {
            "String"
        } else if keyword == TYF_NUMBER {
            "Number"
        } else if keyword == TYF_BIGINT {
            "BigInt"
        } else {
            "Boolean"
        };
        let units: Vec<u16> = boxed.encode_utf16().collect();

        // An object type with a member no value of the kind has takes none.
        if self.lacks_member(parameter, &units) {
            FIT_NO
        } else {
            FIT_MAYBE
        }
    }

    /// Whether a type is one only an object has: an array, a tuple, a
    /// function, an object type written out, a class, or an interface of
    /// this file.
    fn is_object_value(&self, type_id: u32) -> bool {
        let actual = self.aliased_type(type_id);

        self.builder.type_field(actual, TY_FLAGS) == TYF_OBJECT
            && (self.builder.type_field(actual, TY_SHAPE)
                & (TYS_ARRAY
                    | TYS_TUPLE
                    | TYS_FUNCTION
                    | TYS_ANONYMOUS
                    | TYS_CLASS
                    | TYS_INTERFACE))
                != 0
    }

    /// Whether a type is made of nothing but primitives: a keyword, a
    /// literal, or a union of them.
    fn only_primitive(&self, type_id: u32) -> bool {
        let flags = self.builder.type_field(type_id, TY_FLAGS);

        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);

            return count > 0
                && (0..count).all(|i| self.only_primitive(self.builder.pool_item(pool, i)));
        }

        flags != 0 && (flags & !TYF_PRIMITIVE) == 0
    }

    /// Whether an object type has a member that a library interface has
    /// none of: `{ id: number }` takes no number, since the library's
    /// `Number` has no `id`, and no `Map` either. The type is one written
    /// out member by member, or a class or an interface this file
    /// declares, and only the members it lists itself are looked at. The
    /// interface is one that extends nothing. `false` when the type may
    /// take a value of it, or the library is not read.
    fn lacks_member(&self, parameter: u32, interface_name: &[u16]) -> bool {
        let Some(library) = self.library else {
            return false;
        };
        let builder = &self.builder;
        let mut record = parameter;

        if (builder.type_field(record, TY_SHAPE) & TYS_REFERENCE) != 0 {
            let symbol = builder.type_field(record, TY_SYMBOL);
            let target = if symbol == 0 || builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL
            {
                0
            } else {
                builder.symbol_field(symbol - 1, SY_TARGET)
            };

            record = if target == 0 {
                TYPE_NONE
            } else {
                builder.declared_type(target - 1)
            };
        }

        if record == TYPE_NONE
            || builder.type_field(record, TY_FLAGS) != TYF_OBJECT
            || (builder.type_field(record, TY_SHAPE) & (TYS_ANONYMOUS | TYS_CLASS | TYS_INTERFACE))
                == 0
            || (builder.type_field(record, TY_SHAPE) & TYS_REFERENCE) != 0
        {
            return false;
        }

        let declared = self.foreign_declared(library, interface_name);
        let types = self.sources[library].types;

        if declared == TYPE_NONE
            || !types
                .list_items(types.type_field(declared, TY_DATA0))
                .is_empty()
        {
            return false;
        }

        let first = builder.type_field(record, TY_MEMBER_FIRST);
        let count = builder.type_field(record, TY_MEMBER_COUNT);

        for i in 0..count {
            if (builder.member_field(first + i, TM_FLAGS)
                & (TMF_OPTIONAL | TMF_INDEX_STRING | TMF_INDEX_NUMBER))
                != 0
            {
                continue;
            }

            let name = builder.string_at(builder.member_field(first + i, TM_NAME));

            if !OBJECT_MEMBER_NAMES
                .iter()
                .any(|known| is_ascii_name(name, known))
                && types.member_of(declared, name).is_none()
            {
                return true;
            }
        }

        false
    }

    /// Whether a parameter type certainly does not admit `void`, following
    /// at most `depth` references.
    fn never_void(&self, type_id: u32, depth: u32) -> bool {
        if type_id == TYPE_NONE || depth == 0 {
            return false;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        if flags != TYF_OBJECT {
            return flags != 0 && (flags & !TYF_NEVER_VOID) == 0;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if (shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) != 0 {
            return false;
        }

        if (shape & TYS_REFERENCE) == 0 {
            return true;
        }

        // A reference is as its target is: an alias can name `void`.
        let symbol = self.builder.type_field(type_id, TY_SYMBOL);
        let target = if symbol == 0 {
            0
        } else {
            self.builder.symbol_field(symbol - 1, SY_TARGET)
        };

        target != 0 && self.never_void(self.builder.declared_type(target - 1), depth - 1)
    }

    /// A function-like node's type, memoized so both passes agree.
    fn function_type(&mut self, node: u32) -> u32 {
        if let Some(&type_id) = self.node_type_memo.get(&node) {
            return type_id;
        }

        let flags = self.ast.flags(node);
        let type_id = self.signature_type(
            self.ast.field(node, NODE_B),
            self.ast.field(node, NODE_E),
            self.ast.field(node, NODE_D),
            (flags & NF_ASYNC) != 0,
            (flags & NF_GENERATOR) != 0,
            node,
        );

        self.node_type_memo.insert(node, type_id);

        type_id
    }

    /// Declares a class: its constructor type, instance type, and members.
    fn class_type(&mut self, node: u32) -> u32 {
        if let Some(&memo) = self.node_type_memo.get(&node) {
            return memo;
        }

        let ast = self.ast;
        let id = ast.field(node, NODE_A);
        let scope_symbol = if id == 0 { -1 } else { self.declared_symbol(id) };
        let symbol = if scope_symbol == -1 {
            let name_units = if id == 0 { Vec::new() } else { ast.name(id) };
            let name = self.builder.intern(&name_units);
            let handle = self.handle(node);

            self.builder.intern_symbol(name, TYO_LOCAL, 0, handle, 0)
        } else {
            self.symbol_for(scope_symbol as u32)
        };

        self.declare_type_parameters(ast.field(node, NODE_D));

        // The `extends` base, when it names a class this file declares —
        // its instance type, or a reference to it when the clause writes
        // type arguments — or one the standard library does: a reference
        // with the type arguments written for it.
        let super_class = ast.field(node, NODE_B);
        let mut heritage = 0u32;

        if super_class != 0 && ast.kind(super_class) == N_IDENTIFIER {
            let mut base_symbol = self.resolved_symbol(super_class, RF_VALUE);

            // A class the file's own `declare global` declares.
            if base_symbol == -1 && self.is_unresolved(super_class) {
                base_symbol = self.own_global(&ast.name(super_class));
            }

            if base_symbol != -1 {
                let base = self.builder.declared_type(base_symbol as u32);

                if base != TYPE_NONE {
                    let args_node = ast.field(node, NODE_E);
                    // An imported class is named, and read where it is
                    // declared.
                    let named = self.symbol_for(base_symbol as u32);
                    let base = if args_node == 0
                        && self.builder.symbol_field(named, SY_ORIGIN) == TYO_LOCAL
                    {
                        base
                    } else {
                        self.heritage_reference(super_class, args_node)
                    };

                    heritage = self.builder.pool_list(&[base]);
                }
            } else if self.names_lib_type(&ast.name(super_class))
                || self.global_record_symbol(&ast.name(super_class)).is_some()
            {
                let base = self.heritage_reference(super_class, ast.field(node, NODE_E));

                heritage = self.builder.pool_list(&[base]);
            }
        } else if super_class != 0 && ast.kind(super_class) == N_MEMBER_EXPRESSION {
            let base = self.qualified_base(super_class, ast.field(node, NODE_E), RF_VALUE);

            if base != TYPE_NONE {
                heritage = self.builder.pool_list(&[base]);
            }
        }

        let handle = self.handle(node);
        let instance = self.builder.add_type(
            TYF_OBJECT,
            TYS_CLASS,
            symbol + 1,
            heritage,
            0,
            0,
            0,
            handle,
        );
        let outer_this = self.this_record;
        let outer_open = self.this_open;

        self.this_record = TYPE_NONE;
        self.this_open = true;

        let (first, count, inexact, static_first, static_count, static_extra) =
            self.class_members(
                ast.field(node, NODE_C),
                instance,
                super_class != 0 && heritage == 0,
            );

        self.close_this(instance, outer_this, outer_open);

        self.builder.patch_type(instance, TY_MEMBER_FIRST, first);
        self.builder.patch_type(instance, TY_MEMBER_COUNT, count);

        // A class that extends something its record does not list has
        // members the record lacks too. A copy of the record in another
        // file's buffer has no declaration to say so, and reads the bit.
        if inexact || (super_class != 0 && heritage == 0) {
            self.builder
                .patch_type(instance, TY_SHAPE, TYS_CLASS | TYS_INEXACT);
        }

        let constructor = self.builder.add_type(
            TYF_OBJECT,
            TYS_FUNCTION | TYS_CONSTRUCTOR,
            symbol + 1,
            0,
            instance,
            if static_count == 0 { 0 } else { static_first },
            static_count,
            handle,
        );

        self.constructors.insert(instance, constructor);

        // What the class itself has under a symbol, `static [key] = 1`.
        if static_extra != 0 {
            self.builder.set_extra_members(constructor, static_extra);
        }

        if scope_symbol != -1 {
            self.builder.set_symbol_type(scope_symbol as u32, constructor);
            self.builder.set_declared_type(scope_symbol as u32, instance);
            self.accompany(scope_symbol as u32, instance, node);
        }

        self.node_type_memo.insert(node, constructor);
        self.record(node, constructor);

        constructor
    }

    /// The two member runs of a class body: the instance members, then the
    /// static ones, which belong to the constructor. The class's own
    /// iterator methods are noted against `instance`. Returns the instance
    /// run's first member ID, its count, and inexactness, then the static
    /// run's first member ID and count, and the pooled list of what the
    /// static run leaves out, `0` for nothing. `open` says an instance
    /// has members no part of the body says, as one that extends something
    /// its record does not list.
    fn class_members(
        &mut self,
        body: u32,
        instance: u32,
        open: bool,
    ) -> (u32, u32, bool, u32, u32, u32) {
        let ast = self.ast;
        let list = ast.field(body, NODE_A);
        let size = ast.raw_list_size(list);
        let mut instance_entries: Vec<MemberEntry> = Vec::new();
        let mut static_entries: Vec<MemberEntry> = Vec::new();
        let mut iterators = [TYPE_NONE, TYPE_NONE];
        let mut inexact = false;

        if open {
            instance_entries.push(OPEN_ENTRY);
        }

        for i in 0..size {
            let member = ast.raw_list_item(list, i);
            let kind = ast.kind(member);
            let flags = ast.flags(member);
            let is_static = (flags & NF_STATIC) != 0;

            let is_method = kind == N_METHOD_DEFINITION || kind == N_TS_ABSTRACT_METHOD_DEFINITION;

            // What the member is written with: its access, and `static`.
            // A method written `m?()` may be absent, as a property
            // written so may; a property says so where it is listed.
            let modifiers = access_flags(flags)
                | if is_static { TMF_STATIC } else { 0 }
                | if is_method && (flags & NF_OPTIONAL) != 0 {
                    TMF_OPTIONAL
                } else {
                    0
                };
            let entries = if is_static {
                &mut static_entries
            } else {
                &mut instance_entries
            };

            if is_method {
                let method_kind = (flags & MKIND_MASK) >> MKIND_SHIFT;
                let value = ast.field(member, NODE_B);

                if method_kind == MKIND_CONSTRUCTOR {
                    // The signature still binds its annotated parameters.
                    let signature = self.function_type(value);
                    let noted = if self.construct_signatures.contains_key(&instance) {
                        TYPE_NONE
                    } else {
                        signature
                    };

                    self.construct_signatures.insert(instance, noted);

                    if !self.parameter_properties(value, &mut instance_entries) {
                        inexact = true;
                        instance_entries.push(OPEN_ENTRY);
                    }

                    continue;
                }

                if (flags & NF_COMPUTED) != 0 {
                    let signature = self.function_type(value);
                    let iterator = if is_static {
                        ITERATOR_NONE
                    } else {
                        self.iterator_key(ast.field(member, NODE_A))
                    };

                    if iterator != ITERATOR_NONE && iterators[iterator - 1] == TYPE_NONE {
                        iterators[iterator - 1] = self.iterator_element(
                            iterator,
                            self.builder.type_field(signature, TY_DATA1),
                        );
                    }

                    let name = self.symbol_name(ast.field(member, NODE_A));

                    // A static member is no part of what an instance has.
                    if !is_static {
                        inexact = true;
                    }

                    if name == 0 {
                        entries.push(OPEN_ENTRY);
                        continue;
                    }

                    let entry = self.accessor_entry(
                        name,
                        signature,
                        method_kind,
                        modifiers | TMF_SYMBOL | ENTRY_EXTRA,
                        member,
                    );

                    // The implementation behind overloads, as below.
                    if (entry.flags & TMF_METHOD) == 0
                        || ast.kind(value) == N_TS_EMPTY_BODY_FUNCTION_EXPRESSION
                        || !entries.iter().any(|other| {
                            other.name == name
                                && (other.flags & TMF_METHOD) != 0
                                && (other.flags & ENTRY_EXTRA) != 0
                        })
                    {
                        entries.push(entry);
                    }

                    continue;
                }

                let name = self.member_name(ast.field(member, NODE_A));
                let signature = self.function_type(value);
                let entry = self.accessor_entry(name, signature, method_kind, modifiers, member);

                // A method with a body that follows others of its name is
                // the implementation behind their overload signatures, and
                // no caller sees its signature.
                if (entry.flags & TMF_METHOD) != 0
                    && ast.kind(value) != N_TS_EMPTY_BODY_FUNCTION_EXPRESSION
                    && entries
                        .iter()
                        .any(|other| {
                            other.name == name
                                && (other.flags & TMF_METHOD) != 0
                                && (other.flags & ENTRY_EXTRA) == 0
                        })
                {
                    continue;
                }

                entries.push(entry);
                continue;
            }

            if kind == N_PROPERTY_DEFINITION
                || kind == N_TS_ABSTRACT_PROPERTY_DEFINITION
                || kind == N_ACCESSOR_PROPERTY
                || kind == N_TS_ABSTRACT_ACCESSOR_PROPERTY
            {
                // A field written `accessor` is a pair of accessors.
                let accessor = if kind == N_ACCESSOR_PROPERTY
                    || kind == N_TS_ABSTRACT_ACCESSOR_PROPERTY
                {
                    TMF_ACCESSOR
                } else {
                    0
                };

                if (flags & NF_COMPUTED) != 0 {
                    let name = self.symbol_name(ast.field(member, NODE_A));

                    if !is_static {
                        inexact = true;
                    }

                    if name == 0 {
                        entries.push(OPEN_ENTRY);
                        continue;
                    }

                    let type_id = self.annotated(ast.field(member, NODE_D));

                    entries.push(MemberEntry {
                        name,
                        type_id,
                        flags: (if (flags & NF_OPTIONAL) != 0 { TMF_OPTIONAL } else { 0 })
                            | (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 })
                            | modifiers
                            | accessor
                            | TMF_SYMBOL
                            | ENTRY_EXTRA,
                        node: self.handle(member),
                    });
                    continue;
                }

                let name = self.member_name(ast.field(member, NODE_A));
                let type_id = self.annotated(ast.field(member, NODE_D));

                entries.push(MemberEntry {
                    name,
                    type_id,
                    flags: (if (flags & NF_OPTIONAL) != 0 { TMF_OPTIONAL } else { 0 })
                        | (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 })
                        | modifiers
                        | accessor,
                    node: self.handle(member),
                });
                continue;
            }

            // An index signature, as in an interface body.
            if kind == N_TS_INDEX_SIGNATURE {
                let type_id = self.annotated(ast.field(member, NODE_B));
                let index_kind = self.index_kind_of(ast.field(member, NODE_A));

                if index_kind != 0 {
                    entries.push(MemberEntry {
                        name: 0,
                        type_id,
                        flags: index_kind
                            | (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 })
                            | modifiers,
                        node: self.handle(member),
                    });
                } else {
                    // Listed as an interface's is, for the queries to read.
                    let entry = self.keyed_entry(
                        ast.field(member, NODE_A),
                        type_id,
                        (if (flags & NF_READONLY) != 0 { TMF_READONLY } else { 0 }) | modifiers,
                        member,
                    );

                    if !is_static {
                        inexact = true;
                        entries.push(entry);
                    }
                }
            }
        }

        self.merge_overloads(&mut instance_entries, None);
        self.merge_overloads(&mut static_entries, None);
        self.note_iterators(instance, &iterators);

        let (first, count) = self.write_members(&instance_entries);

        self.note_extra(instance);
        let (static_first, static_count) = self.write_members(&static_entries);

        if open || self.written_open {
            self.open_statics.insert(instance);
        }

        let static_extra = if self.written_extra.is_empty() {
            0
        } else {
            let mut extra = vec![if self.written_open { 0 } else { 1 }];

            extra.extend_from_slice(&self.written_extra);
            self.builder.pool_list(&extra)
        };

        (
            first,
            count,
            inexact,
            static_first,
            static_count,
            static_extra,
        )
    }

    /// Adds a constructor's parameter properties to the instance members:
    /// `constructor(readonly x: string)` declares `x` as surely as a field
    /// does. The type is the parameter's annotation, read after the
    /// signature converted it. Returns `false` when a parameter property
    /// has no name to record.
    fn parameter_properties(&mut self, value: u32, entries: &mut Vec<MemberEntry>) -> bool {
        let ast = self.ast;
        let params = ast.field(value, NODE_B);
        let size = ast.raw_list_size(params);
        let mut named = true;

        for i in 0..size {
            let parameter = ast.raw_list_item(params, i);

            if ast.kind(parameter) != N_TS_PARAMETER_PROPERTY {
                continue;
            }

            let mut binding = ast.field(parameter, NODE_A);

            if ast.kind(binding) == N_ASSIGNMENT_PATTERN {
                binding = ast.field(binding, NODE_A);
            }

            if ast.kind(binding) != N_IDENTIFIER {
                named = false;
                continue;
            }

            let name = self.member_name(binding);
            let type_id = self.annotated(ast.field(binding, NODE_B));

            entries.push(MemberEntry {
                name,
                type_id,
                flags: (if (ast.flags(binding) & NF_OPTIONAL) != 0 {
                    TMF_OPTIONAL
                } else {
                    0
                }) | (if (ast.flags(parameter) & NF_READONLY) != 0 {
                    TMF_READONLY
                } else {
                    0
                }) | access_flags(ast.flags(parameter)),
                node: self.handle(parameter),
            });
        }

        named
    }

    /// Declares an interface: its symbol, heritage, and members. When an
    /// interface is declared twice, the first declaration's record is the
    /// type and the later ones add their members and bases to it.
    fn interface_type(&mut self, node: u32) {
        let outer_this = self.this_record;
        let outer_open = self.this_open;

        self.this_record = TYPE_NONE;
        self.this_open = true;

        let type_id = self.interface_record(node);

        self.close_this(type_id, outer_this, outer_open);
    }

    /// The type `typeof Name` denotes where the name is a class of the
    /// file: the constructor's type, which is what a read of the name has.
    /// A class's name is never narrowed and never assigned another type,
    /// so the type is the same wherever the query is written. Any other
    /// query is deferred: a variable's type is the one it has where the
    /// query stands, a function may be given members by assignment, and
    /// `typeof Name<string>` instantiates the constructor.
    fn type_query(&mut self, node: u32) -> u32 {
        let name = self.ast.field(node, NODE_A);

        if name != 0 && self.ast.kind(name) == N_IDENTIFIER && self.ast.field(node, NODE_B) == 0 {
            let symbol = self.resolved_symbol(name, RF_VALUE);
            let type_id = if symbol == -1 {
                TYPE_NONE
            } else {
                self.builder.symbol_type(symbol as u32)
            };

            if type_id >= TYPE_INTRINSIC_COUNT
                && (self.builder.type_field(type_id, TY_SHAPE) & TYS_CONSTRUCTOR) != 0
                && self
                    .constructors
                    .get(&self.builder.type_field(type_id, TY_DATA1))
                    == Some(&type_id)
            {
                return type_id;
            }
        }

        self.deferred(node)
    }

    /// The `this` type of the declaration whose members are being
    /// converted: a type parameter of its own, named `this`, that stands for
    /// whatever type a member is read through. A deferred type outside a
    /// class or an interface.
    fn polymorphic_this(&mut self, node: u32) -> u32 {
        if !self.this_open {
            return self.deferred(node);
        }

        if self.this_record == TYPE_NONE {
            let name = self.builder.intern_ascii("this");
            let symbol = self.builder.intern_symbol(name, TYO_LOCAL, 0, 0, 0);
            let handle = self.handle(node);

            self.this_record = self.builder.add_type(
                TYF_TYPE_PARAMETER,
                0,
                symbol + 1,
                TYPE_NONE,
                TYPE_NONE,
                0,
                0,
                handle,
            );
            self.this_types.push(self.this_record);
        }

        self.this_record
    }

    /// What the expression `this` is where the expression pass stands. In
    /// a class's own methods and field initializers it is the class's
    /// `this` type, as it is to the checker: a type parameter constrained
    /// to the instance type, so that a method returning `this` returns the
    /// type of whatever it is called on. The record is the one the class's
    /// members wrote as a type, and is made here for a class that wrote
    /// none. Anywhere else `this` is what the code around it made it.
    fn self_type(&mut self) -> u32 {
        let instance = self.this_type;

        if instance == TYPE_NONE || instance != self.class_instance {
            return instance;
        }

        if let Some(&known) = self.selves.get(&instance) {
            return known;
        }

        let name = self.builder.intern_ascii("this");
        let symbol = self.builder.intern_symbol(name, TYO_LOCAL, 0, 0, 0);
        let handle = self.builder.type_field(instance, TY_NODE);
        let made = self.builder.add_type(
            TYF_TYPE_PARAMETER,
            0,
            symbol + 1,
            instance,
            TYPE_NONE,
            0,
            0,
            handle,
        );

        self.this_types.push(made);
        self.selves.insert(instance, made);

        made
    }

    /// Ends the conversion of a declaration's members: constrains the
    /// `this` type they wrote, if any, to the declaration's own type.
    fn close_this(&mut self, type_id: u32, outer_this: u32, outer_open: bool) {
        if self.this_record != TYPE_NONE {
            self.builder.patch_type(self.this_record, TY_DATA0, type_id);
            self.selves.insert(type_id, self.this_record);
        }

        self.this_record = outer_this;
        self.this_open = outer_open;
    }

    /// What a type read through a value is once every `this` type in it is
    /// the type of that value. Read through the `this` of the code being
    /// typed it stays `this`, as it is to the checker.
    fn received(&mut self, object: u32, found: u32) -> u32 {
        if found < TYPE_INTRINSIC_COUNT
            || self.this_types.is_empty()
            || object == self.this_type
            || (self.this_type == self.class_instance
                && self.selves.get(&self.this_type) == Some(&object))
        {
            return found;
        }

        if let Some(&known) = self.received_memo.get(&(object, found)) {
            return known;
        }

        let from = self.this_types.clone();
        let to = vec![object; from.len()];
        let type_id = self.instantiate(found, &from, &to, MEMBER_LOOKUP_DEPTH);

        self.received_memo.insert((object, found), type_id);

        type_id
    }

    /// Declares an interface, or adds a later declaration to the first.
    /// Notes that a record is of a declaration that makes one type with
    /// the one its name already stands for: a class declared beside an
    /// interface, or an interface beside a class.
    fn accompany(&mut self, scope_symbol: u32, type_id: u32, node: u32) {
        let declared = self.builder.declared_type(scope_symbol);

        if self.type_parameters(node) != 0 {
            self.generic_companions.insert(declared);
        }

        self.companion_nodes.insert(type_id, node);

        if declared == type_id
            || (self.builder.type_field(declared, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) == 0
            || (self.builder.type_field(declared, TY_SHAPE) & TYS_REFERENCE) != 0
        {
            return;
        }

        self.companions.entry(declared).or_default().push(type_id);
    }

    fn interface_record(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let id = ast.field(node, NODE_A);
        let scope_symbol = self.declared_symbol(id);
        let symbol = if scope_symbol == -1 {
            let name_units = ast.name(id);
            let name = self.builder.intern(&name_units);
            let handle = self.handle(id);

            self.builder.intern_symbol(name, TYO_LOCAL, 0, handle, 0)
        } else {
            self.symbol_for(scope_symbol as u32)
        };

        self.declare_type_parameters(ast.field(node, NODE_C));

        let merge = if scope_symbol == -1 {
            None
        } else {
            self.interface_of.get(&(scope_symbol as u32)).copied()
        };

        if let Some(index) = merge {
            let body = ast.field(node, NODE_B);
            let mut bases = std::mem::take(&mut self.interfaces[index].bases);
            let mut entries = std::mem::take(&mut self.interfaces[index].entries);
            let known = bases.len();

            self.interfaces[index].bounds.push(entries.len());
            self.interface_bases(node, &mut bases);

            let mut iterators = [TYPE_NONE, TYPE_NONE];
            let shape =
                self.signature_entries(ast.field(body, NODE_A), &mut entries, Some(&mut iterators));
            let merged_type = self.interfaces[index].type_id;

            self.note_iterators(merged_type, &iterators);

            let merge = &mut self.interfaces[index];

            merge.shape |= shape;
            merge.merged = true;
            merge.extended |= bases.len() != known;
            merge.bases = bases;
            merge.entries = entries;

            let type_id = merge.type_id;

            self.record(node, type_id);
            self.record(id, type_id);

            return type_id;
        }

        let mut bases: Vec<u32> = Vec::new();

        self.interface_bases(node, &mut bases);

        let heritage_pool = self.builder.pool_list(&bases);
        let body = ast.field(node, NODE_B);
        let mut entries: Vec<MemberEntry> = Vec::new();
        let mut iterators = [TYPE_NONE, TYPE_NONE];
        let extra =
            self.signature_entries(ast.field(body, NODE_A), &mut entries, Some(&mut iterators));
        let mut written = entries.clone();

        self.merge_overloads(&mut written, None);

        let (first, count) = self.write_members(&written);
        let handle = self.handle(node);
        let type_id = self.builder.add_type(
            TYF_OBJECT,
            TYS_INTERFACE | extra,
            symbol + 1,
            heritage_pool,
            0,
            first,
            count,
            handle,
        );

        self.note_signatures(type_id);
        self.note_iterators(type_id, &iterators);

        if scope_symbol != -1 {
            self.builder.set_declared_type(scope_symbol as u32, type_id);
            self.accompany(scope_symbol as u32, type_id, node);

            // A class of the same name declared first keeps the name.
            if self.builder.declared_type(scope_symbol as u32) == type_id {
                self.interface_of
                    .insert(scope_symbol as u32, self.interfaces.len());
                self.interfaces.push(InterfaceMerge {
                    type_id,
                    entries,
                    bounds: Vec::new(),
                    bases,
                    shape: 0,
                    merged: false,
                    extended: false,
                });
            }
        }

        self.record(node, type_id);
        self.record(id, type_id);

        type_id
    }

    /// Reads an interface declaration's `extends` clause onto `bases`.
    fn interface_bases(&mut self, node: u32, bases: &mut Vec<u32>) {
        let ast = self.ast;
        let extends_list = ast.field(node, NODE_D);
        let extends_size = ast.raw_list_size(extends_list);

        for i in 0..extends_size {
            let heritage = ast.raw_list_item(extends_list, i);

            if ast.kind(heritage) != N_TS_INTERFACE_HERITAGE {
                continue;
            }

            let expression = ast.field(heritage, NODE_A);

            if ast.kind(expression) == N_IDENTIFIER {
                let base = self.heritage_reference(expression, ast.field(heritage, NODE_B));

                bases.push(base);
                continue;
            }

            // A base named through a namespace, `extends N.Base`, is
            // followed as a class's is. One the names do not lead to —
            // `extends React.FC<P>` — is a structure this analysis does
            // not model, and dropping it would make the interface look
            // self-contained: members it inherits would seem absent, and
            // callability it inherits would seem ruled out. A deferred
            // base keeps the unknown on the record.
            let base = if ast.kind(expression) == N_MEMBER_EXPRESSION {
                self.qualified_base(expression, ast.field(heritage, NODE_B), RF_TYPE)
            } else {
                TYPE_NONE
            };
            let base = if base == TYPE_NONE {
                self.deferred(expression)
            } else {
                base
            };

            bases.push(base);
        }
    }

    /// A reference type for one `extends` clause name, with the type
    /// arguments the clause writes for it.
    fn heritage_reference(&mut self, expression: u32, args_node: u32) -> u32 {
        let name_units = self.ast.name(expression);
        let resolved = self.resolved_symbol(expression, RF_TYPE);
        let symbol: u32;
        let mut shape = TYS_REFERENCE;

        if resolved != -1 {
            symbol = self.symbol_for(resolved as u32);
        } else if self.names_lib_type(&name_units) {
            let name_id = self.builder.intern(&name_units);

            symbol = self.builder.intern_symbol(name_id, TYO_LIB, 0, 0, 0);
        } else if let Some(global) = self.global_record_symbol(&name_units) {
            symbol = global;
        } else {
            let name_id = self.builder.intern(&name_units);

            symbol = self.builder.intern_symbol(name_id, TYO_GLOBAL, 0, 0, 0);
            shape |= TYS_UNRESOLVED;
        }

        let args = self.type_arguments(args_node);

        if args.is_empty() {
            return self
                .builder
                .intern_type(TYF_OBJECT, shape, symbol + 1, 0, 0);
        }

        let pool = self.builder.pool_list(&args);
        let handle = self.handle(expression);

        self.builder
            .add_type(TYF_OBJECT, shape, symbol + 1, pool, 0, 0, 0, handle)
    }

    /// Declares a type alias: its name's declared type is the type it is an
    /// alias of.
    fn alias_type(&mut self, node: u32) {
        // A use ahead of the declaration may have declared it already — and
        // may be asking again from inside it, for an alias that names
        // itself, which then finds no declared type yet.
        if !self.declared_aliases.insert(node) {
            return;
        }

        let ast = self.ast;

        self.declare_type_parameters(ast.field(node, NODE_C));

        let type_id = self.convert(ast.field(node, NODE_B));
        let symbol = self.declared_symbol(ast.field(node, NODE_A));

        if symbol != -1 {
            self.builder.set_declared_type(symbol as u32, type_id);
        }

        self.record(ast.field(node, NODE_A), type_id);
    }

    /// The declared type of a name an intersection is being reduced through,
    /// declaring it first when it is a type alias the declaration pass has
    /// not reached: an alias is settled by its own syntax, wherever in the
    /// file it is written.
    fn declared_ahead(&mut self, symbol: u32) -> u32 {
        if self.builder.declared_type(symbol) == TYPE_NONE {
            let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
            let count = scope_list_count(self.scope_words, defs_pool);

            for i in 0..count {
                let def = scope_list_item(self.scope_words, defs_pool, i);

                if scope_definition_field(self.scope_words, def, D_TYPE) != DEF_CODE_TYPE {
                    continue;
                }

                let node = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));

                if self.ast.kind(node) == N_TS_TYPE_ALIAS_DECLARATION {
                    self.alias_type(node);
                }
            }
        }

        self.builder.declared_type(symbol)
    }

    /// Whether a name is declared as an interface or a class, whose values
    /// are objects whatever the declaration holds. Answered from the scope
    /// analysis, so it does not wait for the declaration pass.
    fn declares_object(&self, symbol: u32) -> bool {
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);
            let code = scope_definition_field(self.scope_words, def, D_TYPE);

            if code == DEF_CODE_CLASS {
                return true;
            }

            if code == DEF_CODE_TYPE
                && self
                    .ast
                    .kind(self.node_at(scope_definition_field(self.scope_words, def, D_NODE)))
                    == N_TS_INTERFACE_DECLARATION
            {
                return true;
            }
        }

        false
    }

    /// The type of a member named on an enum, for `E.A` in type position:
    /// `TYPE_NONE` when the symbol is no enum or declares no such member.
    fn enum_member_type(&mut self, symbol: u32, property: u32) -> u32 {
        let enum_type = self.enum_of(symbol);

        if enum_type == TYPE_NONE {
            return TYPE_NONE;
        }

        let name_id = self.builder.string_id(&self.ast.name(property));
        let first = self.builder.type_field(enum_type, TY_MEMBER_FIRST);
        let count = self.builder.type_field(enum_type, TY_MEMBER_COUNT);

        for i in 0..count {
            if i64::from(self.builder.member_field(first + i, TM_NAME)) == name_id {
                return self.builder.member_field(first + i, TM_TYPE);
            }
        }

        TYPE_NONE
    }

    /// What an enum member's initializer evaluates to, read off its syntax
    /// the way the checker folds a constant enum expression: literals, the
    /// operators over them, the members declared before it, named bare or
    /// through the enum, another enum's members, and a `const` variable
    /// whose own initializer folds. A call, or any other value only running
    /// the program produces, is a number the checker cannot name. A name
    /// whose value lies outside this file is not known to be any of those.
    ///
    /// The value itself is folded too where that takes no more than
    /// arithmetic — it is what tells two members of one value apart from two
    /// of different values. A power that multiplying whole numbers does not
    /// reach exactly, and a template with a substitution that does not
    /// fold, are known for a number or a string and no further.
    ///
    /// A template literal expression anywhere is folded by the same rules,
    /// with no enum's members in scope.
    fn enum_value(
        &mut self,
        node: u32,
        values: &HashMap<u32, EnumFold>,
        enum_name: &[u16],
        depth: u32,
    ) -> EnumFold {
        let ast = self.ast;

        match ast.kind(node) {
            N_LITERAL => match ast.field(node, NODE_A) {
                LIT_STRING => EnumFold {
                    kind: ENUM_VALUE_STRING,
                    value: FoldValue::Text(ast.literal_string(node)),
                },
                LIT_NUMBER => number_fold(numeric_literal_value(self.text(node))),
                _ => EnumFold::of(ENUM_VALUE_COMPUTED),
            },

            // A template is a string whatever it holds, and the string it
            // spells when every substitution folds.
            N_TEMPLATE_LITERAL => {
                let quasis = ast.field(node, NODE_A);
                let holes = ast.field(node, NODE_B);
                let count = ast.raw_list_size(holes);

                if ast.raw_list_size(quasis) != count + 1 {
                    return EnumFold::of(ENUM_VALUE_STRING);
                }

                let mut text: Vec<u16> = Vec::new();

                for i in 0..=count {
                    let quasi = ast.raw_list_item(quasis, i);
                    let raw = &ast.source
                        [ast.field(quasi, NODE_A) as usize..ast.field(quasi, NODE_B) as usize];

                    text.extend(template_text(raw));

                    if i == count {
                        break;
                    }

                    let hole =
                        self.enum_value(ast.raw_list_item(holes, i), values, enum_name, depth);

                    match fold_text(hole.value) {
                        Some(part) => text.extend(part),
                        None => return EnumFold::of(ENUM_VALUE_STRING),
                    }
                }

                EnumFold {
                    kind: ENUM_VALUE_STRING,
                    value: FoldValue::Text(text),
                }
            }

            N_UNARY_EXPRESSION => {
                let operator = ast.field(node, NODE_B);
                let operand = self.enum_value(ast.field(node, NODE_A), values, enum_name, depth);

                if operand.kind == ENUM_VALUE_UNKNOWN {
                    return EnumFold::of(ENUM_VALUE_UNKNOWN);
                }

                if operand.kind != ENUM_VALUE_NUMBER
                    || (operator != T_PLUS && operator != T_MINUS && operator != T_TILDE)
                {
                    return EnumFold::of(ENUM_VALUE_COMPUTED);
                }

                let value = match operand.value {
                    FoldValue::Number(value) => value,
                    _ => return EnumFold::of(ENUM_VALUE_NUMBER),
                };

                if operator == T_PLUS {
                    return operand;
                }

                number_fold(if operator == T_MINUS {
                    -value
                } else {
                    f64::from(!to_int32(value))
                })
            }

            N_BINARY_EXPRESSION => {
                let left = self.enum_value(ast.field(node, NODE_A), values, enum_name, depth);
                let right = self.enum_value(ast.field(node, NODE_B), values, enum_name, depth);

                if left.kind == ENUM_VALUE_COMPUTED || right.kind == ENUM_VALUE_COMPUTED {
                    return EnumFold::of(ENUM_VALUE_COMPUTED);
                }

                if left.kind == ENUM_VALUE_UNKNOWN || right.kind == ENUM_VALUE_UNKNOWN {
                    return EnumFold::of(ENUM_VALUE_UNKNOWN);
                }

                let operator = ast.field(node, NODE_C);

                if left.kind == ENUM_VALUE_NUMBER && right.kind == ENUM_VALUE_NUMBER {
                    return match (&left.value, &right.value) {
                        (FoldValue::Number(left), FoldValue::Number(right)) => {
                            arithmetic_fold(operator, *left, *right)
                        }
                        _ => EnumFold::of(ENUM_VALUE_NUMBER),
                    };
                }

                // Only concatenation takes a string operand.
                if operator != T_PLUS {
                    return EnumFold::of(ENUM_VALUE_COMPUTED);
                }

                match (fold_text(left.value), fold_text(right.value)) {
                    (Some(mut before), Some(after)) => {
                        before.extend_from_slice(&after);

                        EnumFold {
                            kind: ENUM_VALUE_STRING,
                            value: FoldValue::Text(before),
                        }
                    }
                    _ => EnumFold::of(ENUM_VALUE_STRING),
                }
            }

            N_IDENTIFIER => {
                let name = ast.name(node);
                let id = self.builder.string_id(&name);

                if id >= 0 {
                    if let Some(member) = values.get(&(id as u32)) {
                        return member.clone();
                    }
                }

                let symbol = self.resolved_symbol(node, RF_VALUE);

                if symbol != -1 {
                    return self.constant_value(symbol as u32, node, depth);
                }

                if is_ascii_name(&name, "Infinity") {
                    number_fold(f64::INFINITY)
                } else if is_ascii_name(&name, "NaN") {
                    EnumFold::of(ENUM_VALUE_NUMBER)
                } else if self.is_lib_reference(node) {
                    // The library declares its values with a type, never a value.
                    EnumFold::of(ENUM_VALUE_COMPUTED)
                } else {
                    EnumFold::of(ENUM_VALUE_UNKNOWN)
                }
            }

            N_MEMBER_EXPRESSION => {
                let object = ast.field(node, NODE_A);
                let property = ast.field(node, NODE_B);
                let name = if (ast.flags(node) & NF_COMPUTED) == 0 {
                    if ast.kind(property) != N_IDENTIFIER {
                        return EnumFold::of(ENUM_VALUE_UNKNOWN);
                    }

                    ast.name(property)
                } else if ast.kind(property) == N_LITERAL
                    && ast.field(property, NODE_A) == LIT_STRING
                {
                    ast.literal_string(property)
                } else {
                    // `E[k]` is read while the program runs.
                    return EnumFold::of(ENUM_VALUE_COMPUTED);
                };

                // `A.B.C` may be a namespace's enum, which is not modeled.
                if ast.kind(object) != N_IDENTIFIER {
                    return EnumFold::of(ENUM_VALUE_UNKNOWN);
                }

                let name_id = self.builder.string_id(&name);

                if ast.name(object)[..] == *enum_name {
                    // A member named as the enum is hides the enum itself.
                    if self.names_member(values, enum_name) || name_id < 0 {
                        return EnumFold::of(ENUM_VALUE_UNKNOWN);
                    }

                    return match values.get(&(name_id as u32)) {
                        Some(member) => member.clone(),
                        None => EnumFold::of(ENUM_VALUE_UNKNOWN),
                    };
                }

                let symbol = self.resolved_symbol(object, RF_VALUE);

                if symbol == -1 {
                    return EnumFold::of(if self.is_lib_reference(object) {
                        ENUM_VALUE_COMPUTED
                    } else {
                        ENUM_VALUE_UNKNOWN
                    });
                }

                if depth == 0 {
                    EnumFold::of(ENUM_VALUE_UNKNOWN)
                } else {
                    self.enum_member_value(symbol as u32, name_id)
                }
            }

            _ => EnumFold::of(ENUM_VALUE_COMPUTED),
        }
    }

    /// Whether an identifier names a global the `lib` option declared.
    fn is_lib_reference(&self, ident: u32) -> bool {
        let refs = self.references_at(self.handle(ident));

        if !self.shared_blocks.is_empty() && self.shared_export(ident, 0) != -1 {
            return false;
        }

        for &reference in &refs {
            let resolved = self.reference_field(reference, R_RESOLVED);

            if resolved != 0 && self.is_lib_global(resolved - 1) {
                return true;
            }
        }

        false
    }

    /// What a local name is worth in an enum member's initializer. The
    /// checker folds a `const` variable declared before the use, with an
    /// initializer and no type annotation, and nothing else that holds a
    /// value: a function, a class, a `let`.
    fn constant_value(&mut self, symbol: u32, use_node: u32, depth: u32) -> EnumFold {
        let ast = self.ast;
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);

        if count != 1 {
            // Declarations that merge: a namespace may be among them.
            return EnumFold::of(if count == 0 {
                ENUM_VALUE_COMPUTED
            } else {
                ENUM_VALUE_UNKNOWN
            });
        }

        let def = scope_list_item(self.scope_words, defs_pool, 0);
        let code = scope_definition_field(self.scope_words, def, D_TYPE);

        if code == DEF_CODE_IMPORT || code == DEF_CODE_MODULE || code == DEF_CODE_ENUM_MEMBER {
            return EnumFold::of(ENUM_VALUE_UNKNOWN);
        }

        if code != DEF_CODE_VARIABLE {
            return EnumFold::of(ENUM_VALUE_COMPUTED);
        }

        let declarator = self.node_at(scope_definition_field(self.scope_words, def, D_NODE));
        let parent = scope_definition_field(self.scope_words, def, D_PARENT);

        if parent == 0
            || ast.kind(declarator) != N_VARIABLE_DECLARATOR
            || (ast.flags(self.node_at(parent)) & DECL_MASK) >> DECL_SHIFT != DECL_CONST
        {
            return EnumFold::of(ENUM_VALUE_COMPUTED);
        }

        let id = ast.field(declarator, NODE_A);
        let init = ast.field(declarator, NODE_B);

        if ast.kind(id) != N_IDENTIFIER
            || ast.field(id, NODE_B) != 0
            || init == 0
            || ast.start(declarator) >= ast.start(use_node)
        {
            return EnumFold::of(ENUM_VALUE_COMPUTED);
        }

        if depth == 0 {
            EnumFold::of(ENUM_VALUE_UNKNOWN)
        } else {
            self.enum_value(init, &HashMap::new(), &[], depth - 1)
        }
    }

    /// What a member named on another local name is worth in an enum
    /// member's initializer: the member's own value when the name is an
    /// enum. The name ID is `-1` for a name no type mentions.
    fn enum_member_value(&mut self, symbol: u32, name_id: i64) -> EnumFold {
        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);
        let mut is_enum = false;

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);
            let code = scope_definition_field(self.scope_words, def, D_TYPE);

            if code == DEF_CODE_ENUM {
                is_enum = true;
            } else if code == DEF_CODE_IMPORT
                || code == DEF_CODE_MODULE
                // A member that hides an enum of its name, which `E.A` still means.
                || code == DEF_CODE_ENUM_MEMBER
            {
                return EnumFold::of(ENUM_VALUE_UNKNOWN);
            }
        }

        // A property of a variable, a function, a class: read at run time.
        if !is_enum {
            return EnumFold::of(ENUM_VALUE_COMPUTED);
        }

        // `TYPE_NONE` for an enum that is being declared right now.
        let enum_type = self.enum_of(symbol);

        if enum_type == TYPE_NONE {
            return EnumFold::of(ENUM_VALUE_UNKNOWN);
        }

        let first = self.builder.type_field(enum_type, TY_MEMBER_FIRST);
        let count = self.builder.type_field(enum_type, TY_MEMBER_COUNT);

        for i in 0..count {
            if i64::from(self.builder.member_field(first + i, TM_NAME)) != name_id {
                continue;
            }

            let member = self.builder.member_field(first + i, TM_TYPE);

            if let Some(valued) = self.enum_member_values.get(&member) {
                return valued.clone();
            }

            return EnumFold::of(if self.unknown_enum_members.contains(&member) {
                ENUM_VALUE_UNKNOWN
            } else if self.computed_enum_members.contains(&member) {
                ENUM_VALUE_COMPUTED
            } else if (self.builder.type_field(member, TY_FLAGS) & TYF_STRING_LITERAL) != 0 {
                ENUM_VALUE_STRING
            } else {
                ENUM_VALUE_NUMBER
            });
        }

        EnumFold::of(ENUM_VALUE_UNKNOWN)
    }

    /// Whether a name is one of the members declared so far.
    fn names_member(&self, values: &HashMap<u32, EnumFold>, name: &[u16]) -> bool {
        let id = self.builder.string_id(name);

        id >= 0 && values.contains_key(&(id as u32))
    }

    /// Declares an enum: one type for the enum, one literal per member. A
    /// member is a string literal when its initializer states a string and a
    /// number literal otherwise, which is what a computed one has to be.
    ///
    /// An enum declared more than once is one enum with every declaration's
    /// members, so the first declaration reached declares them all: one
    /// record, whose node is the first declaration, over one member run.
    fn enum_type(&mut self, declaration: u32) {
        // A use ahead of the declaration, or a merged one, got here first.
        if self.declared_enums.contains(&declaration) {
            return;
        }

        let ast = self.ast;
        let scope_symbol = self.declared_symbol(ast.field(declaration, NODE_A));
        let declarations = self.enum_declarations(scope_symbol, declaration);

        for &each in &declarations {
            self.declared_enums.insert(each);
        }

        let node = declarations[0];
        let id = ast.field(node, NODE_A);
        let symbol = if scope_symbol == -1 {
            let name_units = ast.name(id);
            let name = self.builder.intern(&name_units);
            let handle = self.handle(id);

            self.builder.intern_symbol(name, TYO_LOCAL, 0, handle, 0)
        } else {
            self.symbol_for(scope_symbol as u32)
        };
        let handle = self.handle(node);
        let enum_type = self
            .builder
            .add_type(TYF_ENUM, 0, symbol + 1, 0, 0, 0, 0, handle);
        let mut entries: Vec<MemberEntry> = Vec::new();
        let enum_name = ast.name(id).to_vec();

        // Member name ID to what it folds to, for a later member naming it.
        let mut values: HashMap<u32, EnumFold> = HashMap::new();

        // The member types whose value is known, in the order declared.
        let mut valued: Vec<u32> = Vec::new();

        for &each in &declarations {
            let body = ast.field(each, NODE_B);
            let list = ast.field(body, NODE_A);
            let size = ast.raw_list_size(list);
            // The first member of a declaration counts up from zero.
            let mut previous = number_fold(-1.0);

            for i in 0..size {
                let member = ast.raw_list_item(list, i);

                if ast.kind(member) != N_TS_ENUM_MEMBER {
                    continue;
                }

                let member_id = ast.field(member, NODE_A);
                let name_id = self.member_name(member_id);
                let initializer = ast.field(member, NODE_B);
                let fold = if initializer != 0 {
                    self.enum_value(initializer, &values, &enum_name, ENUM_VALUE_DEPTH)
                } else if previous.kind != ENUM_VALUE_NUMBER {
                    EnumFold::of(ENUM_VALUE_COMPUTED)
                } else if let FoldValue::Number(before) = previous.value {
                    // One more than the member before, when that is a number.
                    number_fold(before + 1.0)
                } else {
                    EnumFold::of(ENUM_VALUE_NUMBER)
                };

                previous = fold.clone();
                values.insert(name_id, fold.clone());

                let value = fold.kind;

                // A member's type is its enum and its value, so a member
                // that states the value of an earlier one is that member's
                // type under another name.
                let mut member_type = TYPE_NONE;

                if fold.value != FoldValue::None {
                    for &earlier in &valued {
                        if self.enum_member_values[&earlier].value == fold.value {
                            member_type = earlier;
                            break;
                        }
                    }
                }

                if member_type == TYPE_NONE {
                    member_type = self.builder.intern_type(
                        (if value == ENUM_VALUE_STRING {
                            TYF_STRING_LITERAL
                        } else {
                            TYF_NUMBER_LITERAL
                        }) | TYF_ENUM_LITERAL,
                        0,
                        symbol + 1,
                        name_id,
                        enum_type,
                    );

                    if fold.value != FoldValue::None {
                        valued.push(member_type);
                        self.enum_member_values.insert(member_type, fold);
                    }
                }

                if value == ENUM_VALUE_COMPUTED || value == ENUM_VALUE_UNKNOWN {
                    self.computed_enum_members.insert(member_type);
                }

                if value == ENUM_VALUE_UNKNOWN {
                    self.unknown_enum_members.insert(member_type);
                }

                // Said in the record too, for a file that imports the enum.
                let mut said = 0;

                if self.computed_enum_members.contains(&member_type) {
                    said |= TMF_ENUM_COMPUTED;
                }

                if self.unknown_enum_members.contains(&member_type) {
                    said |= TMF_ENUM_UNSETTLED;
                }

                entries.push(MemberEntry {
                    name: name_id,
                    type_id: member_type,
                    flags: said,
                    node: self.handle(member),
                });
                self.record(member, member_type);

                let member_symbol = self.declared_symbol(member_id);

                if member_symbol != -1 {
                    self.builder.set_symbol_type(member_symbol as u32, member_type);
                }
            }
        }

        let (first, count) = self.write_members(&entries);

        self.builder.patch_type(enum_type, TY_MEMBER_FIRST, first);
        self.builder.patch_type(enum_type, TY_MEMBER_COUNT, count);

        // The declaration binds two answers, the way a class does. The
        // *type* `E` is the enum type above — a value of it is a member,
        // so it classifies by the members' base. The *value* `E` is the
        // object the declaration creates, whose properties are the members
        // and whose `typeof` is `"object"`, never `"number"`. Both share
        // one member run, so `E.A` resolves through either.
        let id_handle = self.handle(id);
        let enum_object = self.builder.add_type(
            TYF_OBJECT,
            TYS_NAMESPACE,
            symbol + 1,
            0,
            0,
            first,
            count,
            id_handle,
        );

        if scope_symbol != -1 {
            self.builder.set_symbol_type(scope_symbol as u32, enum_object);
            self.builder.set_declared_type(scope_symbol as u32, enum_type);
        }

        for &each in &declarations {
            self.record(each, enum_object);
            self.record(ast.field(each, NODE_A), enum_object);
        }
    }

    /// Every declaration of the enum a symbol names, in source order; the
    /// asking one alone when the symbol does not list it.
    fn enum_declarations(&self, symbol: i64, declaration: u32) -> Vec<u32> {
        if symbol == -1 {
            return vec![declaration];
        }

        let defs_pool = scope_symbol_field(self.scope_words, symbol as u32, V_DEFINITIONS);
        let count = scope_list_count(self.scope_words, defs_pool);
        let mut declarations: Vec<u32> = Vec::new();

        for i in 0..count {
            let def = scope_list_item(self.scope_words, defs_pool, i);

            if scope_definition_field(self.scope_words, def, D_TYPE) == DEF_CODE_ENUM {
                declarations
                    .push(self.node_at(scope_definition_field(self.scope_words, def, D_NODE)));
            }
        }

        if declarations.contains(&declaration) {
            declarations
        } else {
            vec![declaration]
        }
    }

    /// Declares every binding of an import declaration as a foreign type.
    fn declare_imports(&mut self, node: u32) {
        let ast = self.ast;

        // A source phase binding is not an export; see `is_source_phase()`.
        if (ast.flags(node) & IMPORT_PHASE_MASK) >> IMPORT_PHASE_SHIFT == IMPORT_PHASE_SOURCE {
            return;
        }

        let specifiers = ast.field(node, NODE_A);
        let size = ast.raw_list_size(specifiers);

        for i in 0..size {
            let specifier = ast.raw_list_item(specifiers, i);
            let local = if ast.kind(specifier) == N_IMPORT_SPECIFIER {
                ast.field(specifier, NODE_B)
            } else {
                ast.field(specifier, NODE_A)
            };
            let symbol = self.declared_symbol(local);

            if symbol == -1 {
                continue;
            }

            let named = self.symbol_for(symbol as u32);
            let name = self
                .builder
                .string_at(self.builder.symbol_field(named, SY_NAME))
                .to_vec();

            // What a module assigns is bound as `import x = require()` has it.
            if ast.kind(specifier) != N_IMPORT_NAMESPACE_SPECIFIER
                || is_ascii_name(&name, EXPORT_ASSIGN)
            {
                self.declare_binding(local, symbol as u32, Some(&name));
            } else {
                self.namespace_imports.insert(symbol as u32);
                self.declare_binding(local, symbol as u32, None);
            }
        }
    }

    /// Declares one binding of an import as a foreign type, and as what
    /// the module exports under a name where its buffer was given:
    /// `exported`, `None` for the module as a whole.
    fn declare_binding(&mut self, local: u32, symbol: u32, exported: Option<&[u16]>) {
        {
            let named = self.symbol_for(symbol);
            let type_id = self
                .builder
                .intern_type(0, TYS_REFERENCE | TYS_FOREIGN, named + 1, 0, 0);
            let mut value = type_id;
            let mut declared = type_id;

            // With the buffer of the file the name comes from in hand, the
            // binding is what that file exports under the name: the type of
            // its value, and for an alias the type it names. A class, an
            // interface, or an enum stays the name it is, to be followed
            // when a member of it is read.
            let found = match (self.source_of(named), exported) {
                (Some(source), Some(name)) => self.sources[source]
                    .types
                    .export_of(name)
                    .map(|entry| (source, entry)),
                _ => None,
            };

            if let Some((source, entry)) = found {
                self.imported_entries.insert(symbol, entry);

                let foreign = self.sources[source].types;
                let exported = foreign.export_field(entry, EX_TYPE);
                let shape = if exported == TYPE_NONE {
                    0
                } else {
                    foreign.type_field(exported, TY_SHAPE)
                };
                let imported =
                    self.import_type(source, foreign.export_field(entry, EX_VALUE), FOREIGN_DEPTH);

                // A value brought in as nothing known stays the name. A
                // class is its constructor, as it is in the file that
                // declares it: the name alone would be read as the type
                // it declares, an instance.
                if imported != TYPE_NONE
                    && (self.builder.type_field(imported, TY_SHAPE) & TYS_DEFERRED) == 0
                {
                    value = imported;
                }

                if exported != TYPE_NONE && foreign.type_field(exported, TY_FLAGS) == TYF_ENUM {
                    // An enum is its type, with nothing to apply it to.
                    declared = self.import_type(source, exported, FOREIGN_DEPTH);
                } else if exported != TYPE_NONE
                    && ((shape & (TYS_CLASS | TYS_INTERFACE)) == 0 || (shape & TYS_REFERENCE) != 0)
                {
                    let target = self.import_type(source, exported, FOREIGN_DEPTH);

                    if target != TYPE_NONE {
                        let parameters = self.import_list(
                            source,
                            foreign.export_field(entry, EX_PARAMETERS),
                            FOREIGN_DEPTH,
                        );

                        declared = target;
                        self.imported_aliases.insert(symbol, parameters);
                    }
                }
            }

            // A symbol the other file made is that one symbol here too.
            if exported.is_some() && self.shared_symbol_source(symbol).is_some() {
                let handle = self.handle(local);

                value = self
                    .builder
                    .add_type(TYF_UNIQUE_SYMBOL, 0, 0, 0, 0, 0, 0, handle);
            }

            self.builder.set_symbol_type(symbol, value);
            self.builder.set_declared_type(symbol, declared);
            self.record(local, value);
        }
    }

    //-------------------------------------------------------------------------
    // Expressions
    //-------------------------------------------------------------------------

    /// Descends into every child of a node with the expression pass.
    fn express_children(&mut self, node: u32) {
        self.express_children_except(node, 0);
    }

    /// Descends into every child of a node except one — the key a member
    /// case withholds — with the expression pass.
    fn express_children_except(&mut self, node: u32, skipped: u32) {
        self.express_slots(node, 0, skipped);
    }

    /// Descends into the children a node holds from one slot on, except
    /// one, with the expression pass.
    fn express_slots(&mut self, node: u32, from: usize, skipped: u32) {
        let ast = self.ast;
        let kind = ast.kind(node);
        let base = kind as usize * SLOT_COUNT;

        for slot in from..SLOT_COUNT {
            let shape = SLOT_TABLE[base + slot];

            if u32::from(shape) == SLOT_NODE {
                let child = ast.field(node, NODE_A + slot);

                if child != 0 && child != skipped {
                    self.express(child);
                }
            } else if u32::from(shape) == SLOT_LIST {
                let list = ast.field(node, NODE_A + slot);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let child = ast.raw_list_item(list, i);

                    if child != 0 && child != skipped {
                        self.express(child);
                    }
                }
            }
        }
    }

    /// The expression pass: types what the rules can say something about.
    fn express(&mut self, node: u32) -> u32 {
        let ast = self.ast;

        match ast.kind(node) {
            N_LITERAL => {
                let type_id = self.literal_value_type(node);

                self.record(node, type_id);

                type_id
            }

            // `export as namespace Name` names the module, as a global.
            // The name is no reference to whatever else the file declares
            // under it, so it is not typed as one.
            N_TS_NAMESPACE_EXPORT_DECLARATION => TYPE_NONE,

            N_TAGGED_TEMPLATE_EXPRESSION => {
                let type_arguments = ast.field(node, NODE_C);
                let tag = self.express(ast.field(node, NODE_A));
                let tag = self.callee_type(tag);

                self.tagged_quasi = ast.field(node, NODE_B);
                self.express(ast.field(node, NODE_B));

                if type_arguments != 0 {
                    self.express(type_arguments);
                }

                let type_id = self.tagged_result(tag, type_arguments);

                self.record(node, type_id);

                type_id
            }

            N_TEMPLATE_LITERAL => {
                let is_tagged = self.tagged_quasi == node;

                self.tagged_quasi = 0;
                self.express_children(node);

                // A template whose substitutions all fold is the string it
                // spells, as the checker types one — though the checker
                // leaves one with a substitution a `string` when what it
                // spells is empty.
                let fold = if is_tagged {
                    EnumFold::of(ENUM_VALUE_STRING)
                } else {
                    self.enum_value(node, &HashMap::new(), &[], ENUM_VALUE_DEPTH)
                };
                let type_id = match fold.value {
                    FoldValue::Text(text)
                        if !text.is_empty()
                            || ast.raw_list_size(ast.field(node, NODE_B)) == 0 =>
                    {
                        let value = self.builder.intern(&text);

                        self.builder
                            .intern_type(TYF_STRING_LITERAL, 0, 0, value, 0)
                    }
                    _ => TYPE_STRING,
                };

                self.record(node, type_id);

                type_id
            }

            N_IDENTIFIER => self.express_identifier(node),

            N_ARRAY_EXPRESSION => self.express_array(node, None),

            N_OBJECT_EXPRESSION => self.express_object(node, false, false),

            // An arrow function keeps the `this` around it; no other does.
            N_ARROW_FUNCTION_EXPRESSION => self.express_function(node, self.this_type),

            // One passed where a signature says what `this` is has that.
            N_FUNCTION_EXPRESSION
            | N_TS_EMPTY_BODY_FUNCTION_EXPRESSION
            | N_FUNCTION_DECLARATION
            | N_TS_DECLARE_FUNCTION => {
                let this_type = self
                    .contextual_this
                    .get(&node)
                    .copied()
                    .unwrap_or(TYPE_NONE);

                self.express_function(node, this_type)
            }

            N_THIS_EXPRESSION => {
                let own = self.self_type();
                let held = if own == TYPE_NONE {
                    TYPE_NONE
                } else {
                    self.held_this(node)
                };
                let type_id = if held == TYPE_NONE { own } else { held };

                self.record(node, type_id);

                type_id
            }

            N_CLASS_DECLARATION | N_CLASS_EXPRESSION => {
                let type_id = self.class_type(node);
                let outer = self.class_instance;
                let outer_constructor = self.class_constructor;

                self.class_instance = self.builder.type_field(type_id, TY_DATA1);
                self.class_constructor = type_id;
                self.express_children(node);
                self.class_instance = outer;
                self.class_constructor = outer_constructor;
                self.record(node, type_id);

                type_id
            }

            // A static block runs with the class itself as `this`.
            N_STATIC_BLOCK => {
                self.express_with_this(node, false, self.class_constructor);

                TYPE_NONE
            }

            N_UNARY_EXPRESSION => self.express_unary(node),

            N_UPDATE_EXPRESSION => {
                let operand = self.express(ast.field(node, NODE_A));
                let type_id = self.numeric_result(operand, TYPE_NONE);

                self.record(node, type_id);

                type_id
            }

            N_BINARY_EXPRESSION => self.express_binary(node),

            N_LOGICAL_EXPRESSION => self.express_logical(node),

            // Each branch is typed under what the test says of it.
            N_CONDITIONAL_EXPRESSION => {
                let consequent = ast.field(node, NODE_B);
                let alternate = ast.field(node, NODE_C);

                let test = ast.field(node, NODE_A);
                let written = self.written_test(test);

                self.condition(test);

                let when_true = std::mem::take(&mut self.when_true);
                let when_false = std::mem::take(&mut self.when_false);
                let left = self.branch(&when_true, consequent, written == TEST_FALSE);
                let right = self.branch(&when_false, alternate, written == TEST_TRUE);

                if left == TYPE_NONE || right == TYPE_NONE {
                    return TYPE_NONE;
                }

                let type_id = self.union(&[left, right], node);

                self.record(node, type_id);

                type_id
            }

            N_IF_STATEMENT => {
                self.express_if(node);

                TYPE_NONE
            }

            N_RETURN_STATEMENT => {
                let argument = ast.field(node, NODE_A);

                if argument == 0 {
                    self.returns_bare = true;

                    return TYPE_NONE;
                }

                // Its truth may be what makes the function a predicate.
                let type_id = if node == self.predicate_return {
                    let made = self.condition(argument);

                    self.return_true = self.when_true.clone();
                    self.return_false = self.when_false.clone();
                    made
                } else {
                    self.express(argument)
                };

                if let Some(returns) = self.returns.as_mut() {
                    returns.push(type_id);
                    self.return_value = argument;
                }

                TYPE_NONE
            }

            N_PROGRAM | N_BLOCK_STATEMENT | N_TS_MODULE_BLOCK => {
                self.express_statements(ast.field(node, NODE_A), node);

                TYPE_NONE
            }

            // `import A = B.C` names an entity, a value, a type, or a
            // namespace, and is no expression with a type of its own.
            N_TS_IMPORT_EQUALS_DECLARATION => TYPE_NONE,

            N_SWITCH_CASE => {
                let test = ast.field(node, NODE_A);

                // A test read as a condition was typed then.
                if test != 0 && !self.tested_cases.remove(&test) {
                    self.express(test);
                }

                self.express_statements(ast.field(node, NODE_B), node);

                TYPE_NONE
            }

            // A call that never returns ends the code it stands in.
            N_EXPRESSION_STATEMENT => {
                let expression = ast.field(node, NODE_A);

                if self.express(expression) == TYPE_NEVER
                    && ast.kind(expression) == N_CALL_EXPRESSION
                {
                    self.never_calls.insert(node);
                }

                TYPE_NONE
            }

            // A loop runs its body again, so a write anywhere in it comes
            // before every read in it: a name the loop writes is read
            // without its narrowing for as long as the loop lasts.
            N_WHILE_STATEMENT | N_DO_WHILE_STATEMENT | N_FOR_STATEMENT => {
                let kind = ast.kind(node);

                // A loop whose test is `false` never runs its body.
                if kind != N_DO_WHILE_STATEMENT
                    && self.written_test(ast.field(
                        node,
                        if kind == N_FOR_STATEMENT { NODE_B } else { NODE_A },
                    )) == TEST_FALSE
                {
                    self.express_dead(node, false);

                    return TYPE_NONE;
                }

                let mark = self.withhold(node);
                let mut after: Vec<u32> = Vec::new();
                let body: u32;

                // The body runs where the test held, each time round, and
                // the code after the loop where it did not — unless a
                // `break` is another way out.
                if kind == N_WHILE_STATEMENT {
                    body = ast.field(node, NODE_B);
                    self.condition(ast.field(node, NODE_A));
                    after = std::mem::take(&mut self.when_false);

                    let when_true = std::mem::take(&mut self.when_true);

                    self.branch(&when_true, body, false);
                } else if kind == N_DO_WHILE_STATEMENT {
                    body = ast.field(node, NODE_A);
                    self.express(body);
                    self.condition(ast.field(node, NODE_B));
                    after = std::mem::take(&mut self.when_false);
                } else {
                    let init = ast.field(node, NODE_A);
                    let test = ast.field(node, NODE_B);
                    let update = ast.field(node, NODE_C);
                    let mut when_true: Vec<u32> = Vec::new();

                    body = ast.field(node, NODE_D);

                    if init != 0 {
                        self.express(init);
                    }

                    if test != 0 {
                        self.condition(test);
                        when_true = std::mem::take(&mut self.when_true);
                        after = std::mem::take(&mut self.when_false);
                    }

                    if update != 0 {
                        self.express(update);
                    }

                    self.branch(&when_true, body, false);
                }

                self.narrowed.truncate(mark);
                self.after_if = if after.is_empty() || self.holds_break(body) {
                    Vec::new()
                } else {
                    after
                };

                TYPE_NONE
            }

            N_SWITCH_STATEMENT => {
                self.express_switch(node);

                TYPE_NONE
            }

            N_ASSIGNMENT_EXPRESSION => {
                let target = ast.field(node, NODE_A);
                let value = ast.field(node, NODE_B);
                let operator = ast.field(node, NODE_C);

                let left = self.express(target);

                // What a property assigned to is declared to hold.
                let declared = if self.member_node == target {
                    self.member_declared
                } else {
                    TYPE_NONE
                };

                // An array literal a pattern is assigned from is a tuple.
                if operator == T_ASSIGN
                    && (ast.kind(target) == N_ARRAY_PATTERN || ast.kind(target) == N_OBJECT_PATTERN)
                {
                    self.spread_context(value, target);
                }

                let right = self.express(value);
                let mut type_id = right;

                if operator != T_ASSIGN {
                    // What the target is declared to hold, a name's too.
                    let mut held = declared;

                    if ast.kind(target) == N_IDENTIFIER {
                        let symbol = self.resolved_symbol(target, RF_VALUE);

                        held = if symbol == -1 {
                            TYPE_NONE
                        } else {
                            self.builder.symbol_type(symbol as u32)
                        };
                    }

                    // The target is read before it is written.
                    let before = self.held_before(target);
                    let read = if before == TYPE_NONE { left } else { before };

                    type_id = self.compound_result(node, read, right, held);
                }

                self.assignments.extend_from_slice(&[node, type_id, declared]);
                self.record(node, type_id);

                type_id
            }

            N_SEQUENCE_EXPRESSION => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);
                let mut last = TYPE_NONE;

                for i in 0..size {
                    last = self.express(ast.raw_list_item(list, i));
                }

                self.record(node, last);

                last
            }

            N_CALL_EXPRESSION => self.express_call(node),

            N_NEW_EXPRESSION => self.express_new(node),

            N_MEMBER_EXPRESSION => self.express_member(node),

            // One chain's stopping short is no business of the one around it.
            N_CHAIN_EXPRESSION => {
                let outer = self.chain_end;

                self.chain_end = ast.field(node, NODE_A);

                let type_id = self.express_apart(self.chain_end);

                self.chain_end = outer;

                self.record(node, type_id);

                type_id
            }

            N_AWAIT_EXPRESSION => {
                let operand = self.express(ast.field(node, NODE_A));
                let type_id = self.awaited(operand, node);

                self.record(node, type_id);

                type_id
            }

            N_IMPORT_EXPRESSION => {
                self.express_children(node);

                let type_id = self.promise_type(TYPE_UNKNOWN, node);

                self.record(node, type_id);

                type_id
            }

            N_TS_AS_EXPRESSION | N_TS_SATISFIES_EXPRESSION => {
                let asserted = ast.field(node, NODE_B);
                let is_const =
                    ast.kind(node) == N_TS_AS_EXPRESSION && self.is_const_assertion(asserted);
                let inner = if is_const {
                    self.express_const(ast.field(node, NODE_A))
                } else {
                    self.express(ast.field(node, NODE_A))
                };
                let type_id = if ast.kind(node) == N_TS_AS_EXPRESSION && !is_const {
                    self.convert(asserted)
                } else {
                    inner
                };

                self.record(node, type_id);

                type_id
            }

            N_TS_TYPE_ASSERTION => {
                let asserted = ast.field(node, NODE_A);
                let type_id = if self.is_const_assertion(asserted) {
                    self.express_const(ast.field(node, NODE_B))
                } else {
                    self.express(ast.field(node, NODE_B));
                    self.convert(asserted)
                };

                self.record(node, type_id);

                type_id
            }

            // Inside a chain that may stop short, `!` asserts what the link
            // before it holds, not that the chain got that far — unless it
            // ends the chain, where it asserts the whole of it.
            N_TS_NON_NULL_EXPRESSION => {
                let inner = self.express(ast.field(node, NODE_A));
                let mut type_id = self.non_nullable(inner);

                if type_id != TYPE_NONE && self.chain_short && node != self.chain_end {
                    type_id = self.union(&[type_id, TYPE_UNDEFINED], node);
                }

                self.record(node, type_id);

                type_id
            }

            N_TS_INSTANTIATION_EXPRESSION => {
                let type_id = self.express(ast.field(node, NODE_A));

                self.record(node, type_id);

                type_id
            }

            // A name with a default. For a parameter that has no annotation
            // the default is all the program states about it, so the name
            // takes the default's type, widened as an initializer's is.
            N_ASSIGNMENT_PATTERN => {
                let name = ast.field(node, NODE_A);
                let value = ast.field(node, NODE_B);

                // A parameter is what it is passed, whatever a read of the
                // name is, and that is recorded for it already.
                if name != 0 && !self.contextual_passed.contains(&name) {
                    self.express(name);
                }

                let type_id = if value == 0 {
                    TYPE_NONE
                } else {
                    self.express(value)
                };

                // The name and the default are the first two slots.
                self.express_slots(node, 2, 0);

                let is_property = self.defaulted.get(&node).copied() == Some(true);

                if type_id == TYPE_NONE {
                    self.defaulted.remove(&node);
                } else if self.defaulted.remove(&node).is_none() {
                    // A pattern's default, for when the pattern is bound.
                    self.default_types.insert(node, type_id);
                } else {
                    let symbol = self.declared_symbol(name);

                    if symbol != -1 && self.builder.symbol_type(symbol as u32) == TYPE_NONE {
                        let bound = if self.is_assertion(value) {
                            type_id
                        } else {
                            self.widen(type_id)
                        };

                        self.builder.set_symbol_type(symbol as u32, bound);
                        self.record(name, bound);

                        // A parameter property is a member of that type too.
                        if is_property {
                            let member = ast.name(name);

                            self.patch_field(self.class_instance, &member, bound);
                        }
                    }
                }

                TYPE_NONE
            }

            // A class body's fields are typed ahead of its methods, since a
            // field with no annotation has its initializer's type and a
            // method written above the field may read it.
            N_CLASS_BODY => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                // A member runs whenever it is called, not where it is written.
                let narrowed = std::mem::take(&mut self.narrowed);

                for pass in 0..2 {
                    for i in 0..size {
                        let member = ast.raw_list_item(list, i);
                        let kind = ast.kind(member);
                        let is_field = kind == N_PROPERTY_DEFINITION
                            || kind == N_ACCESSOR_PROPERTY
                            || kind == N_TS_ABSTRACT_PROPERTY_DEFINITION
                            || kind == N_TS_ABSTRACT_ACCESSOR_PROPERTY;

                        if is_field == (pass == 0) {
                            self.express(member);
                        }
                    }
                }

                self.narrowed = narrowed;

                TYPE_NONE
            }

            N_VARIABLE_DECLARATION => {
                self.express_declaration(node, false, TYPE_NONE);

                TYPE_NONE
            }

            N_FOR_IN_STATEMENT | N_FOR_OF_STATEMENT => {
                let mark = self.withhold(node);

                self.express_loop(node);
                self.narrowed.truncate(mark);

                TYPE_NONE
            }

            N_TS_INTERFACE_DECLARATION | N_TS_TYPE_ALIAS_DECLARATION | N_TS_ENUM_DECLARATION => {
                TYPE_NONE
            }

            // Type-context subtrees a generic descent would otherwise walk
            // into: annotations, generic parameter lists, type arguments,
            // and heritage clauses. Everything inside them is a type, not a
            // value — `convert()` records the type nodes where a
            // declaration asks for them — and an identifier inside them
            // names a type, so the value rules must not read it as an
            // expression: `MapSource` in a return annotation is the
            // instance, not the function that constructs it.
            N_TS_TYPE_ANNOTATION
            | N_TS_TYPE_PARAMETER_DECLARATION
            | N_TS_TYPE_PARAMETER_INSTANTIATION
            | N_TS_CLASS_IMPLEMENTS
            | N_TS_INTERFACE_HERITAGE => TYPE_NONE,

            // A type-only export names types, not values: the `Stack` in
            // `export type { Stack }` means the declared type — the class
            // instance — not the constructor the value rules would read.
            // The same flag on one specifier is `export { type Stack }`.
            N_EXPORT_DEFAULT_DECLARATION => {
                self.default_export = self.express(ast.field(node, NODE_A));

                TYPE_NONE
            }

            N_EXPORT_NAMED_DECLARATION => {
                if (ast.flags(node) & NF_TYPE_ONLY) == 0 {
                    self.express_children(node);
                }

                TYPE_NONE
            }

            N_EXPORT_SPECIFIER => {
                if (ast.flags(node) & NF_TYPE_ONLY) == 0 {
                    self.express_children(node);
                }

                TYPE_NONE
            }

            // A module's name is a name, not an expression: the `"*.css"`
            // in `declare module "*.css"` is never a string value at
            // runtime. The body is ordinary code.
            N_TS_MODULE_DECLARATION => {
                let body = ast.field(node, NODE_B);
                let narrowed = std::mem::take(&mut self.narrowed);

                if body != 0 {
                    self.express_with_this(body, true, TYPE_NONE);
                }

                self.narrowed = narrowed;

                TYPE_NONE
            }

            // An object or pattern member: a non-computed key is a name,
            // not an expression — the `"a"` in `{ "a": 1 }` is never a
            // string value at runtime — so only a computed key is
            // expressed, along with every other child.
            N_PROPERTY => {
                let key = ast.field(node, NODE_A);
                let computed = (ast.flags(node) & NF_COMPUTED) != 0;

                self.express_children_except(node, if computed { 0 } else { key });

                TYPE_NONE
            }

            // A class member's key is a name the same way. Its value — the
            // method, or the field's initializer — is where `this` is the
            // class's own, the instance or for a static member the
            // constructor; a computed key and a decorator are evaluated
            // outside it.
            N_METHOD_DEFINITION
            | N_PROPERTY_DEFINITION
            | N_ACCESSOR_PROPERTY
            | N_TS_ABSTRACT_METHOD_DEFINITION
            | N_TS_ABSTRACT_PROPERTY_DEFINITION
            | N_TS_ABSTRACT_ACCESSOR_PROPERTY => {
                let key = ast.field(node, NODE_A);
                let value = ast.field(node, NODE_B);
                let flags = ast.flags(node);
                let kind = ast.kind(node);
                let is_method =
                    kind == N_METHOD_DEFINITION || kind == N_TS_ABSTRACT_METHOD_DEFINITION;
                let own = if (flags & NF_STATIC) != 0 {
                    self.class_constructor
                } else {
                    self.class_instance
                };

                if (flags & NF_COMPUTED) != 0 && key != 0 {
                    self.express(key);
                }

                if value != 0 {
                    if is_method {
                        self.free_function = value;
                        self.method_function = value;

                        let method = self.express_function(value, own);

                        // A getter with no annotation is what its body returns.
                        if (flags & MKIND_MASK) >> MKIND_SHIFT == MKIND_GET {
                            if (flags & NF_COMPUTED) != 0 {
                                let name = self.symbol_name(key);
                                let returns = self.builder.type_field(method, TY_DATA1);

                                self.patch_symbol_member(own, name, returns, true);
                            } else {
                                let name = self.key_name(key);
                                let returns = self.builder.type_field(method, TY_DATA1);

                                self.patch_getter(own, &name, returns);
                            }
                        }
                    } else {
                        let outer = self.this_type;

                        self.this_type = own;
                        self.free_function = if ast.field(node, NODE_D) == 0 {
                            value
                        } else {
                            0
                        };

                        let type_id = self.express(value);

                        self.this_type = outer;

                        // A field with no annotation has its initializer's
                        // type: widened, unless the field is `readonly` or
                        // an assertion stated the type.
                        if type_id != TYPE_NONE && ast.field(node, NODE_D) == 0 {
                            let bound = if (flags & NF_READONLY) != 0 || self.is_assertion(value)
                            {
                                type_id
                            } else {
                                self.widen(type_id)
                            };

                            if (flags & NF_COMPUTED) != 0 {
                                let name = self.symbol_name(key);

                                self.patch_symbol_member(own, name, bound, false);
                            } else {
                                let name = self.key_name(key);

                                self.patch_field(own, &name, bound);
                            }
                        }
                    }
                }

                // The key and the value are the first two slots.
                self.express_slots(node, 2, 0);

                TYPE_NONE
            }

            _ => {
                self.express_children(node);

                TYPE_NONE
            }
        }
    }

    /// Gives a type to a member that was declared with none: a class field
    /// or a parameter property with no annotation, whose type is only known
    /// once the expression pass has typed its initializer. `owner` is a
    /// class's instance type, or its constructor type for a static member.
    fn patch_field(&mut self, owner: u32, name: &[u16], type_id: u32) {
        let name_id = self.builder.string_id(name);

        if owner == TYPE_NONE || name_id == -1 {
            return;
        }

        let first = self.builder.type_field(owner, TY_MEMBER_FIRST);
        let count = self.builder.type_field(owner, TY_MEMBER_COUNT);

        for i in 0..count {
            if i64::from(self.builder.member_field(first + i, TM_NAME)) == name_id
                && self.builder.member_field(first + i, TM_TYPE) == TYPE_NONE
                && (self.builder.member_field(first + i, TM_FLAGS)
                    & (TMF_METHOD
                        | TMF_GETTER
                        | TMF_SETTER
                        | TMF_INDEX_STRING
                        | TMF_INDEX_NUMBER))
                    == 0
            {
                self.builder.patch_member(first + i, TM_TYPE, type_id);
                return;
            }
        }
    }

    /// Gives a type to a member under a symbol that was declared with
    /// none, `[key] = 1` and `get [key]() { return 1; }`, on the list its
    /// owner keeps beside the member run: `patch_field()` and
    /// `patch_getter()`, for a member that is in no run. `name` is `0`
    /// for a key that names no symbol.
    fn patch_symbol_member(&mut self, owner: u32, name: u32, type_id: u32, getter: bool) {
        if owner == TYPE_NONE || type_id == TYPE_NONE || name == 0 {
            return;
        }

        let extra = self.builder.extra_members(owner);
        let length = if extra == 0 {
            0
        } else {
            self.builder.pool_count(extra)
        };
        let mut at = 1;

        while at < length {
            let flags = self.builder.pool_item(extra, at + TM_FLAGS as u32);

            if (flags & TMF_SYMBOL) != 0
                && self.builder.pool_item(extra, at + TM_NAME as u32) == name
                && self.builder.pool_item(extra, at + TM_TYPE as u32) == TYPE_NONE
                && (flags & (TMF_METHOD | TMF_GETTER | TMF_SETTER))
                    == (if getter { TMF_GETTER } else { 0 })
            {
                self.builder.patch_pool(extra, at + TM_TYPE as u32, type_id);
                return;
            }

            at += MEMBER_WORDS as u32;
        }
    }

    /// Gives a getter that states no type the type its body returns, which
    /// is known once the expression pass has typed the body.
    fn patch_getter(&mut self, owner: u32, name: &[u16], type_id: u32) {
        let name_id = self.builder.string_id(name);

        if owner == TYPE_NONE || type_id == TYPE_NONE || name_id == -1 {
            return;
        }

        let first = self.builder.type_field(owner, TY_MEMBER_FIRST);
        let count = self.builder.type_field(owner, TY_MEMBER_COUNT);

        for i in 0..count {
            if i64::from(self.builder.member_field(first + i, TM_NAME)) == name_id
                && self.builder.member_field(first + i, TM_TYPE) == TYPE_NONE
                && (self.builder.member_field(first + i, TM_FLAGS) & TMF_GETTER) != 0
            {
                self.builder.patch_member(first + i, TM_TYPE, type_id);
                return;
            }
        }
    }

    /// Types a function and everything in it, with `this` as given inside.
    fn express_function(&mut self, node: u32, this_type: u32) -> u32 {
        let ast = self.ast;
        let type_id = self.function_type(node);

        // A call written before it may have typed it already.
        if self.hoistable_nodes.contains(&node) {
            if self.typed_early.contains(&node) {
                return type_id;
            }

            self.begun.insert(node);
        }
        let id = ast.field(node, NODE_A);
        let params = ast.field(node, NODE_B);
        let body = ast.field(node, NODE_C);
        let size = ast.raw_list_size(params);
        let outer = self.this_type;
        let node_kind = ast.kind(node);

        // A function runs when it is called, which may be after the name a
        // test narrowed has been written again. A function expression keeps
        // the narrowings of the names nothing ever writes; a declaration,
        // which is hoisted above the test, keeps none.
        let narrowed = std::mem::take(&mut self.narrowed);

        if !narrowed.is_empty()
            && (node_kind == N_ARROW_FUNCTION_EXPRESSION || node_kind == N_FUNCTION_EXPRESSION)
        {
            self.narrowed =
                self.constant_narrowings(&narrowed, node_kind == N_ARROW_FUNCTION_EXPRESSION);
        }

        // A declaration is typed by nothing but itself.
        let is_free = self.free_function == node
            || node_kind == N_FUNCTION_DECLARATION
            || node_kind == N_TS_DECLARE_FUNCTION;

        self.free_function = 0;
        self.this_type = this_type;

        // A `this` parameter says what `this` is, whatever is around.
        if size != 0 && node_kind != N_ARROW_FUNCTION_EXPRESSION {
            let first = ast.raw_list_item(params, 0);

            if self.is_this_parameter(first) {
                self.this_type = self.annotated(ast.field(first, NODE_B));
            }
        }

        if id != 0 {
            self.express(id);
        }

        // The parameters, defaults and all. A parameter with a default and
        // no annotation is noted first, so that typing the default binds
        // the name.
        for i in 0..size {
            let parameter = ast.raw_list_item(params, i);
            let is_property = ast.kind(parameter) == N_TS_PARAMETER_PROPERTY;
            let binding = if is_property {
                ast.field(parameter, NODE_A)
            } else {
                parameter
            };

            if ast.kind(binding) == N_ASSIGNMENT_PATTERN {
                let name = ast.field(binding, NODE_A);

                if is_free && ast.kind(name) == N_IDENTIFIER && ast.field(name, NODE_B) == 0 {
                    self.defaulted.insert(binding, is_property);
                    self.express(parameter);
                    self.state_default(type_id, i, name);
                    continue;
                }
            }

            self.express(parameter);
        }

        // A destructured parameter binds its names from its annotation. It
        // waits for this pass because the annotation may name a type the
        // file declares further down.
        for i in 0..size {
            let mut parameter = ast.raw_list_item(params, i);

            if ast.kind(parameter) == N_TS_PARAMETER_PROPERTY {
                parameter = ast.field(parameter, NODE_A);
            }

            if ast.kind(parameter) == N_ASSIGNMENT_PATTERN {
                parameter = ast.field(parameter, NODE_A);
            }

            let kind = ast.kind(parameter);

            if kind == N_OBJECT_PATTERN || kind == N_ARRAY_PATTERN {
                // With no annotation, what the function is passed to gives.
                let annotation = if ast.field(parameter, NODE_B) != 0 {
                    self.annotated(ast.field(parameter, NODE_B))
                } else {
                    self.contextual_patterns
                        .get(&parameter)
                        .copied()
                        .unwrap_or(TYPE_NONE)
                };

                self.bind_widens = true;
                self.bind_pattern(parameter, annotation, 0);
            }
        }

        let is_method = self.method_function == node;
        let outer_bare = self.returns_bare;
        let outer_value = self.return_value;

        // A block body's `return` statements are collected as they are
        // typed, for a function that states no return type and is no
        // generator, whose type is its yields'.
        let collects = body != 0
            && ast.kind(body) == N_BLOCK_STATEMENT
            && ast.field(node, NODE_E) == 0
            && (ast.flags(node) & NF_GENERATOR) == 0
            && (self.builder.type_field(type_id, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                == TYS_FUNCTION;
        let outer_returns =
            std::mem::replace(&mut self.returns, if collects { Some(Vec::new()) } else { None });

        self.method_function = 0;
        self.returns_bare = false;

        // A function that returns one test of a parameter may be a type
        // predicate about it, so that test is typed as one.
        let subject = self.predicate_subject(node, body, size);
        let outer_subject = std::mem::replace(
            &mut self.predicate_return,
            if subject == body { 0 } else { subject },
        );
        let outer_true = std::mem::take(&mut self.return_true);
        let outer_false = std::mem::take(&mut self.return_false);

        // What follows the body in the node is type syntax, never expressed.
        let returned = if body == 0 {
            TYPE_NONE
        } else if subject == body {
            let made = self.condition(body);

            self.return_true = self.when_true.clone();
            self.return_false = self.when_false.clone();
            made
        } else {
            self.express(body)
        };

        if let Some(collected) = self.returns.take() {
            let lone = collected.len() == 1;
            let returns = self.block_return(node, body, collected, is_method);

            if returns != TYPE_NONE {
                self.builder.patch_type(type_id, TY_DATA1, returns);
            } else if lone
                && !self.returns_bare
                && (ast.flags(node) & NF_ASYNC) == 0
                && self.late_callees.contains_key(&self.return_value)
                && self.never_ends(body)
            {
                // Its one value is a call that is typed later.
                self.late_returns.push(type_id);
                self.late_returns.push(self.return_value);
            }
        }

        self.returns = outer_returns;
        self.returns_bare = outer_bare;
        self.return_value = outer_value;
        self.this_type = outer;
        self.narrowed = narrowed;

        // An arrow function with an expression for a body returns that
        // expression, so one with no return annotation is given the body's
        // type as its return type once the body has been typed, wrapped in
        // a `Promise` when the function is `async`. One literal is widened
        // as an initializer's is; a union of them is returned as it stands,
        // which is where the checker stops widening too. A call typed
        // before this point has already seen the signature without it.
        if returned != TYPE_NONE
            && node_kind == N_ARROW_FUNCTION_EXPRESSION
            && ast.kind(body) != N_BLOCK_STATEMENT
            && ast.field(node, NODE_E) == 0
        {
            let mut returns = if self.is_assertion(body)
                || (self.builder.type_field(returned, TY_FLAGS) & TYF_UNION) != 0
            {
                returned
            } else {
                self.widen(returned)
            };

            if (ast.flags(node) & NF_ASYNC) != 0 {
                let awaited = self.awaited(returns, node);

                returns = self.promise_type(awaited, node);
            }

            self.builder.patch_type(type_id, TY_DATA1, returns);
        } else if returned == TYPE_NONE
            && node_kind == N_ARROW_FUNCTION_EXPRESSION
            && body != 0
            && ast.kind(body) != N_BLOCK_STATEMENT
            && ast.field(node, NODE_E) == 0
            && (ast.flags(node) & NF_ASYNC) == 0
            && self.late_callees.contains_key(&body)
        {
            // Its body is a call that is typed later.
            self.late_returns.push(type_id);
            self.late_returns.push(body);
        }

        // A test that sorts a parameter's type cleanly asserts what it keeps.
        let when_true = std::mem::replace(&mut self.return_true, outer_true);
        let when_false = std::mem::replace(&mut self.return_false, outer_false);

        if subject != 0 && self.builder.type_field(type_id, TY_DATA1) == TYPE_BOOLEAN {
            let predicate = self.inferred_predicate(params, size, &when_true, &when_false);

            if predicate != TYPE_NONE {
                self.builder.patch_type(type_id, TY_DATA1, predicate);
            }
        }

        self.predicate_return = outer_subject;
        self.record(node, type_id);

        type_id
    }

    /// Writes what a default says a parameter is into the signature of its
    /// function, which was made before any default was typed and left the
    /// parameter's place empty: `function f(x = 1) {}` takes an optional
    /// `number`.
    fn state_default(&mut self, type_id: u32, position: u32, name: u32) {
        let symbol = self.declared_symbol(name);
        let bound = if symbol == -1 {
            TYPE_NONE
        } else {
            self.builder.symbol_type(symbol as u32)
        };

        if bound == TYPE_NONE
            || (self.builder.type_field(type_id, TY_SHAPE)
                & (TYS_FUNCTION | TYS_OVERLOADED | TYS_REFERENCE))
                != TYS_FUNCTION
        {
            return;
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);

        if position < self.builder.pool_count(pool)
            && self.builder.pool_item(pool, position) == TYPE_NONE
        {
            self.builder.patch_pool(pool, position, bound);
        }
    }

    /// Where a function returns the one value that may make it a type
    /// predicate, as the checker infers one: a function that states no
    /// return type, is neither `async` nor a generator, takes a parameter,
    /// and returns a comparison, a `!`, or an `&&` or `||` — as an arrow
    /// function's body, or from the one statement of a block. The body,
    /// for an expression; the `return` statement, for a block; `0` for a
    /// function that can be no predicate.
    fn predicate_subject(&self, node: u32, body: u32, size: u32) -> u32 {
        let ast = self.ast;

        if body == 0
            || size == 0
            || ast.field(node, NODE_E) != 0
            || (ast.flags(node) & (NF_ASYNC | NF_GENERATOR)) != 0
        {
            return 0;
        }

        let mut subject = body;
        let mut tested = body;

        if ast.kind(body) == N_BLOCK_STATEMENT {
            let list = ast.field(body, NODE_A);

            if ast.raw_list_size(list) != 1 {
                return 0;
            }

            subject = ast.raw_list_item(list, 0);

            if ast.kind(subject) != N_RETURN_STATEMENT {
                return 0;
            }

            tested = ast.field(subject, NODE_A);
        } else if ast.kind(node) != N_ARROW_FUNCTION_EXPRESSION {
            return 0;
        }

        if tested == 0 {
            return 0;
        }

        let kind = ast.kind(tested);

        if kind == N_LOGICAL_EXPRESSION {
            return subject;
        }

        if kind == N_UNARY_EXPRESSION {
            return if ast.field(tested, NODE_B) == T_NOT {
                subject
            } else {
                0
            };
        }

        if kind == N_BINARY_EXPRESSION {
            let operator = ast.field(tested, NODE_C);

            return if (T_EQ_EQ..=T_NOT_EQ_EQ).contains(&operator) {
                subject
            } else {
                0
            };
        }

        0
    }

    /// The type predicate a function is, by what the value it returns says
    /// of its parameters: `x is T` for the first parameter that the value
    /// being true leaves as `T` and being false leaves as everything else
    /// its type holds, each constituent on one side only. That is the
    /// checker's rule — true must mean `T`, and false must mean not `T` —
    /// for the tests this walk narrows by, which only ever move whole
    /// constituents. A parameter the function writes to is passed over.
    /// `TYPE_NONE` for none.
    fn inferred_predicate(
        &mut self,
        params: u32,
        size: u32,
        when_true: &[u32],
        when_false: &[u32],
    ) -> u32 {
        if when_true.is_empty() || when_false.is_empty() {
            return TYPE_NONE;
        }

        let ast = self.ast;

        for i in 0..size {
            let parameter = ast.raw_list_item(params, i);

            if ast.kind(parameter) != N_IDENTIFIER || self.is_this_parameter(parameter) {
                continue;
            }

            let symbol = self.declared_symbol(parameter);

            if symbol == -1 {
                continue;
            }

            let symbol = symbol as u32;
            let mut kept = TYPE_NONE;
            let mut dropped = TYPE_NONE;

            for pair in when_true.chunks_exact(2) {
                if pair[0] == symbol {
                    kept = pair[1];
                }
            }

            for pair in when_false.chunks_exact(2) {
                if pair[0] == symbol {
                    dropped = pair[1];
                }
            }

            if kept == TYPE_NONE
                || dropped == TYPE_NONE
                || !self.is_constant(symbol)
                || !self.partitions(self.builder.symbol_type(symbol), kept, dropped)
            {
                continue;
            }

            // No node: nothing is written there.
            return self
                .builder
                .add_type(TYF_BOOLEAN, TYS_PREDICATE, 0, i + 1, kept, 0, 0, 0);
        }

        TYPE_NONE
    }

    /// The constituents of a union, or the type itself as the only one.
    fn constituents(&self, type_id: u32) -> Vec<u32> {
        if type_id < TYPE_INTRINSIC_COUNT
            || (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) == 0
        {
            return vec![type_id];
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);

        (0..self.builder.pool_count(pool))
            .map(|i| self.builder.pool_item(pool, i))
            .collect()
    }

    /// Whether two types split a third between them: every constituent of
    /// the whole is in exactly one of the two, and neither has any other.
    fn partitions(&self, whole: u32, one: u32, other: u32) -> bool {
        if whole == TYPE_NONE || one == TYPE_NEVER || other == TYPE_NEVER {
            return false;
        }

        let all = self.constituents(self.aliased_type(whole));
        let first = self.constituents(one);
        let second = self.constituents(other);

        first.len() + second.len() == all.len()
            && first
                .iter()
                .all(|part| all.contains(part) && !second.contains(part))
            && second.iter().all(|part| all.contains(part))
    }

    /// The return type of a function with a block for a body and no return
    /// annotation: the union of what its `return` statements return, with
    /// `undefined` beside them when the function can also end without one.
    ///
    /// One literal is widened as an initializer's is, and a union is
    /// returned as it stands, which is where the checker stops widening
    /// too. A function that returns no value returns `void` — or `never`,
    /// for a function expression that certainly never ends. Whether a body
    /// can run off its end is read from its shape: only a body that
    /// certainly cannot is taken not to, so the `undefined` is at worst one
    /// constituent too many. `TYPE_NONE` when a returned value has no type.
    fn block_return(&mut self, node: u32, body: u32, mut returns: Vec<u32>, is_method: bool) -> u32 {
        let ast = self.ast;

        if returns.contains(&TYPE_NONE) {
            return TYPE_NONE;
        }

        let falls = self.returns_bare || !self.never_ends(body);
        let mut type_id: u32;

        if returns.is_empty() {
            type_id = if falls || is_method || ast.kind(node) == N_FUNCTION_DECLARATION {
                TYPE_VOID
            } else {
                TYPE_NEVER
            };
        } else {
            let single = !falls && returns.len() == 1;

            if falls {
                returns.push(TYPE_UNDEFINED);
            }

            type_id = self.union(&returns, 0);

            if (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) == 0
                && !(single && self.is_assertion(self.return_value))
            {
                type_id = self.widen(type_id);
            }
        }

        if (ast.flags(node) & NF_ASYNC) != 0 {
            let awaited = self.awaited(type_id, node);

            self.promise_type(awaited, node)
        } else {
            type_id
        }
    }

    /// Whether a statement certainly never runs to its end: it returns or
    /// throws, or every way through it does, or it is a loop with nothing
    /// to end it.
    fn never_ends(&self, node: u32) -> bool {
        let ast = self.ast;

        match ast.kind(node) {
            N_RETURN_STATEMENT | N_THROW_STATEMENT => true,

            N_BLOCK_STATEMENT => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                size != 0 && self.never_ends(ast.raw_list_item(list, size - 1))
            }

            N_IF_STATEMENT => {
                let alternate = ast.field(node, NODE_C);

                alternate != 0
                    && self.never_ends(ast.field(node, NODE_B))
                    && self.never_ends(alternate)
            }

            N_WHILE_STATEMENT => {
                self.written_test(ast.field(node, NODE_A)) == TEST_TRUE
                    && !self.has_break(ast.field(node, NODE_B))
            }

            N_FOR_STATEMENT => {
                let test = ast.field(node, NODE_B);

                (test == 0 || self.written_test(test) == TEST_TRUE)
                    && !self.has_break(ast.field(node, NODE_D))
            }

            N_TRY_STATEMENT => {
                let handler = ast.field(node, NODE_B);
                let finalizer = ast.field(node, NODE_C);

                (finalizer != 0 && self.never_ends(finalizer))
                    || (self.never_ends(ast.field(node, NODE_A))
                        && (handler == 0 || self.never_ends(ast.field(handler, NODE_B))))
            }

            _ => false,
        }
    }

    /// Whether a statement holds a `break` anywhere in it, whatever it
    /// breaks out of. A loop with no test and none of these never ends.
    fn has_break(&self, node: u32) -> bool {
        let ast = self.ast;
        let kind = ast.kind(node);

        match kind {
            N_BREAK_STATEMENT => true,

            N_BLOCK_STATEMENT
            | N_SWITCH_STATEMENT
            | N_SWITCH_CASE
            | N_IF_STATEMENT
            | N_WHILE_STATEMENT
            | N_DO_WHILE_STATEMENT
            | N_FOR_STATEMENT
            | N_FOR_IN_STATEMENT
            | N_FOR_OF_STATEMENT
            | N_LABELED_STATEMENT
            | N_WITH_STATEMENT
            | N_TRY_STATEMENT
            | N_CATCH_CLAUSE => {
                let base = kind as usize * SLOT_COUNT;

                for slot in 0..SLOT_COUNT {
                    let shape = u32::from(SLOT_TABLE[base + slot]);

                    if shape == SLOT_NODE {
                        let child = ast.field(node, NODE_A + slot);

                        if child != 0 && self.has_break(child) {
                            return true;
                        }
                    } else if shape == SLOT_LIST {
                        let list = ast.field(node, NODE_A + slot);
                        let size = ast.raw_list_size(list);

                        for i in 0..size {
                            let child = ast.raw_list_item(list, i);

                            if child != 0 && self.has_break(child) {
                                return true;
                            }
                        }
                    }
                }

                false
            }

            _ => false,
        }
    }

    /// Runs the expression pass with `this` set to a type for as long as it
    /// takes, over the node itself when `whole` and over its children only
    /// otherwise.
    fn express_with_this(&mut self, node: u32, whole: bool, this_type: u32) {
        let outer = self.this_type;

        self.this_type = this_type;

        if whole {
            self.express(node);
        } else {
            self.express_children(node);
        }

        self.this_type = outer;
    }

    /// Types an expression that is no link of the optional chain around it —
    /// an argument, a computed key, a chain of its own — so that the chain's
    /// stopping short adds no `undefined` to it.
    fn express_apart(&mut self, node: u32) -> u32 {
        let outer = self.chain_short;

        self.chain_short = false;

        let type_id = self.express(node);

        self.chain_short = outer;

        type_id
    }

    /// What a member read or a call acts on, from the type of the expression
    /// before it. `null` and `undefined` are taken out: `?.` skips the link
    /// for them, a link after one that was skipped never runs, and a plain
    /// read off a value that may be either is one the checker rejects unless
    /// the value was narrowed first — and answers with the same type when it
    /// does reject it.
    fn chain_link(&mut self, type_id: u32, optional: bool) -> u32 {
        if optional && !self.never_undefined(type_id, MEMBER_LOOKUP_DEPTH, true) {
            self.chain_short = true;
        }

        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        let flags = self.builder.type_field(self.aliased_type(type_id), TY_FLAGS);

        if (flags & TYF_UNION) != 0 && (flags & TYF_NULLISH) != 0 {
            self.non_nullable(type_id)
        } else {
            type_id
        }
    }

    /// The signature behind a callee: a callee typed by a name for a
    /// function type — `type Fn = () => string` — is called through the
    /// type the name stands for.
    fn callee_type(&mut self, type_id: u32) -> u32 {
        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        let named = self.aliased_type(type_id);

        // An object type with a call signature is called through it.
        if (self.builder.type_field(named, TY_FLAGS) & TYF_UNION) == 0
            && (self.builder.type_field(named, TY_SHAPE) & TYS_FUNCTION) == 0
        {
            let signature = self.signature_of(named, TP_CALL, MEMBER_LOOKUP_DEPTH);

            if signature != TYPE_NONE {
                return signature;
            }
        }

        named
    }

    /// What an object type is called or constructed through: the signature
    /// the type declares, read through a reference to it — with the
    /// reference's type arguments in place of the declaration's type
    /// parameters — and through the interfaces it extends. `field` is
    /// `TP_CALL` or `TP_CONSTRUCT`. `TYPE_NONE` when the type declares no
    /// such signature or it is out of reach.
    fn signature_of(&mut self, type_id: u32, field: usize, depth: u32) -> u32 {
        if type_id < TYPE_INTRINSIC_COUNT || depth == 0 {
            return TYPE_NONE;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if (shape & TYS_REFERENCE) != 0 {
            let symbol = self.builder.type_field(type_id, TY_SYMBOL);

            if symbol == 0 || (shape & TYS_FOREIGN) != 0 {
                return TYPE_NONE;
            }

            let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

            // A name this file does not declare is read where it is.
            if target == 0
                || (self.builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL
                    && !self.imported_aliases.contains_key(&(target - 1)))
            {
                return self.foreign_signature(type_id, symbol - 1, field);
            }

            let declared = self.builder.declared_type(target - 1);
            let found = self.signature_of(declared, field, depth - 1);

            return self.applied(type_id, target - 1, found);
        }

        if (self.builder.type_field(type_id, TY_FLAGS) & TYF_OBJECT) == 0 {
            return TYPE_NONE;
        }

        let own = if field == TP_CALL {
            self.builder.call_signature(type_id)
        } else {
            self.builder.construct_signature(type_id)
        };

        if own != TYPE_NONE || (shape & TYS_INTERFACE) == 0 {
            return own;
        }

        // An interface is called as the interfaces it extends are.
        let bases = self.builder.type_field(type_id, TY_DATA0);
        let count = if bases == 0 {
            0
        } else {
            self.builder.pool_count(bases)
        };

        for i in 0..count {
            let base = self.builder.pool_item(bases, i);
            let found = self.signature_of(base, field, depth - 1);

            if found != TYPE_NONE {
                return found;
            }
        }

        TYPE_NONE
    }

    /// What a type another buffer declares is called or constructed
    /// through, read through a reference to it. `TYPE_NONE` when the
    /// buffer is out of reach or the type declares no such signature.
    fn foreign_signature(&mut self, reference: u32, symbol: u32, field: usize) -> u32 {
        let Some(source) = self.source_of(symbol) else {
            return TYPE_NONE;
        };
        let declared_name = self
            .builder
            .string_at(self.builder.symbol_field(symbol, SY_NAME))
            .to_vec();
        let declared = match self.hidden_declared.get(&symbol) {
            Some(&hidden) => hidden,
            None => self.foreign_declared(source, &declared_name),
        };

        if declared == TYPE_NONE {
            return TYPE_NONE;
        }

        let types = self.sources[source].types;
        let written = if field == TP_CALL {
            types.call_signature(declared)
        } else {
            types.construct_signature(declared)
        };
        let found = self.import_type(source, written, FOREIGN_DEPTH);

        if found < TYPE_INTRINSIC_COUNT {
            return found;
        }

        if let Some(&known) = self.applied_memo.get(&(reference, found)) {
            return known;
        }

        let args = self.builder.type_field(reference, TY_DATA0);
        let type_id = self.apply_foreign(source, declared, args, found);

        self.applied_memo.insert((reference, found), type_id);

        type_id
    }

    /// What `new` makes when several signatures may take the arguments and
    /// every one of them makes the same thing of them: whichever the
    /// checker picks, that is the answer. `TYPE_NONE` when the call writes
    /// type arguments, one signature's result is unknown, or two differ.
    fn agreed(&mut self, callee: u32, node: u32, args: &[u32]) -> u32 {
        if self.written_count(node) != 0 {
            return TYPE_NONE;
        }

        let standing = self.standing(callee, node, args);
        let mut agreed = TYPE_NONE;

        for (i, &signature) in standing.iter().enumerate() {
            let returns = self.builder.type_field(signature, TY_DATA1);
            let made = if returns == TYPE_NONE {
                TYPE_NONE
            } else {
                self.inferred_arguments(signature, node, args, returns)
            };

            if made == TYPE_NONE || (i > 0 && !self.same_type(agreed, made, MEMBER_LOOKUP_DEPTH)) {
                return TYPE_NONE;
            }

            if i == 0 {
                agreed = made;
            }
        }

        if standing.len() < 2 {
            TYPE_NONE
        } else {
            agreed
        }
    }

    /// What `new` makes through a construct signature, or through the
    /// several an object type declares: the signature's return type, with
    /// the signature's own type parameters as the call writes them or as
    /// its arguments say. `TYPE_NONE` when the choice of signature is not
    /// certain or a type parameter is left unknown.
    fn constructed_through(&mut self, callee: u32, node: u32, args: &[u32]) -> u32 {
        let mut type_id = self.builder.type_field(callee, TY_DATA1);
        let mut signature = callee;
        let mut chosen = callee;

        if (self.builder.type_field(callee, TY_SHAPE) & TYS_OVERLOADED) != 0 {
            // Named for the record even where every overload makes one thing.
            chosen = self.resolve_overload(callee, node, args);
            signature = TYPE_NONE;

            if type_id == TYPE_NONE {
                signature = chosen;
                type_id = if signature == TYPE_NONE {
                    self.agreed(callee, node, args)
                } else {
                    self.builder.type_field(signature, TY_DATA1)
                };
            }
        }

        let handle = self.handle(node);

        self.builder.set_resolved_call(handle, chosen);

        if signature == TYPE_NONE || type_id == TYPE_NONE {
            return type_id;
        }

        let args_node = self.ast.field(node, NODE_C);

        if args_node != 0 {
            self.written_arguments(signature, args_node, type_id)
        } else {
            self.inferred_arguments(signature, node, args, type_id)
        }
    }

    /// The signature `new` of a class of this file goes through: the
    /// parameters of the one constructor the class declares, returning
    /// the class's instance type.
    ///
    /// A class with no constructor of its own is constructed through one
    /// the checker makes up, or through the constructor of the class it
    /// extends with another return type, and a class whose constructor is
    /// overloaded through whichever takes the arguments. None of those
    /// is answered: `TYPE_NONE` when there is no one constructor to name.
    fn new_signature(&mut self, instance: u32) -> u32 {
        if let Some(&made) = self.new_signatures.get(&instance) {
            return made;
        }

        let declared = self
            .construct_signatures
            .get(&instance)
            .copied()
            .unwrap_or(TYPE_NONE);
        let mut signature = TYPE_NONE;

        if declared != TYPE_NONE
            && (self.builder.type_field(instance, TY_SHAPE) & TYS_CLASS) != 0
            && (self.builder.type_field(declared, TY_SHAPE) & TYS_OVERLOADED) == 0
        {
            let markers = self.builder.parameter_markers(declared);
            let parameters = self.builder.type_field(declared, TY_DATA0);
            let at = self.builder.type_field(declared, TY_NODE);

            signature = self.builder.add_type(
                TYF_OBJECT,
                TYS_FUNCTION | TYS_CONSTRUCTOR,
                0,
                parameters,
                instance,
                0,
                0,
                at,
            );

            if markers != 0 {
                self.builder.set_parameter_markers(signature, markers);
            }
        }

        self.new_signatures.insert(instance, signature);

        signature
    }

    /// What a call through a union of functions returns: the union of what
    /// each constituent returns, whichever of them the value turns out to
    /// be. `TYPE_NONE` unless every constituent is one signature with a
    /// return type.
    fn union_return(&mut self, callee: u32) -> u32 {
        let pool = self.builder.type_field(callee, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut parts: Vec<u32> = Vec::with_capacity(count as usize);

        for i in 0..count {
            let part = self.aliased_type(self.builder.pool_item(pool, i));

            if (self.builder.type_field(part, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
            {
                return TYPE_NONE;
            }

            let mut returns = self.builder.type_field(part, TY_DATA1);

            if returns == TYPE_NONE {
                return TYPE_NONE;
            }

            // Its own type parameters would have to be inferred.
            let own = self.own_parameters(part);

            returns = self.without_parameters(returns, &own);

            if returns == TYPE_NONE {
                return TYPE_NONE;
            }

            // A predicate returns the plain value, as in any call.
            if (self.builder.type_field(returns, TY_SHAPE) & TYS_PREDICATE) != 0 {
                returns = if (self.builder.type_field(returns, TY_FLAGS) & TYF_VOID) != 0 {
                    TYPE_VOID
                } else {
                    TYPE_BOOLEAN
                };
            }

            parts.push(returns);
        }

        self.union(&parts, 0)
    }

    /// Types an identifier read through its resolved symbol. The one name
    /// that resolves to nothing and is typed all the same is `undefined`,
    /// which is a global and not a literal.
    fn express_identifier(&mut self, node: u32) -> u32 {
        let symbol = self.resolved_symbol(node, RF_VALUE);

        if symbol == -1 {
            if self.is_unresolved(node) && is_ascii_name(&self.ast.name(node), "undefined") {
                self.record(node, TYPE_UNDEFINED);

                return TYPE_UNDEFINED;
            }

            // A global the standard library declares: `Math`, `parseInt`.
            let global = if self.is_unresolved(node) {
                let name = self.ast.name(node).to_vec();

                self.global_value(&name)
            } else {
                TYPE_NONE
            };

            self.record(node, global);

            return global;
        }

        // Read ahead of the statement that gives it its type.
        if self.early_depth != 0 && !self.preview_incomplete {
            if let Some(&declared) = self.top_values.get(&(symbol as u32)) {
                self.preview_incomplete = !self.typed_early.contains(&declared)
                    && self.ast.start(declared) >= self.top_start;
            }
        }

        let type_id = self.narrowed_type(node, symbol as u32);

        self.record(node, type_id);

        type_id
    }

    //-------------------------------------------------------------------------
    // Types from another buffer
    //-------------------------------------------------------------------------

    /// Which primitives the values of an enum are: numbers, strings, or
    /// some of each. A member whose value the file does not settle may be
    /// either, so an enum with one says nothing. `0` for a type that is no
    /// enum and no member of one, an enum with no members, and one with a
    /// member that is not settled.
    fn enum_boxes(&self, type_id: u32) -> u32 {
        if type_id < TYPE_INTRINSIC_COUNT {
            return 0;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        if (flags & TYF_ENUM_LITERAL) != 0 {
            if self.unknown_enum_members.contains(&type_id) {
                return 0;
            }

            return if (flags & TYF_STRING_LITERAL) != 0 {
                ENUM_BOX_STRING
            } else {
                ENUM_BOX_NUMBER
            };
        }

        if flags != TYF_ENUM {
            return 0;
        }

        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);
        let mut boxes = 0;

        for i in 0..count {
            let member = self.builder.member_field(first + i, TM_TYPE);
            let member_flags = self.builder.type_field(member, TY_FLAGS);

            if (member_flags & TYF_ENUM_LITERAL) == 0 || self.unknown_enum_members.contains(&member)
            {
                return 0;
            }

            boxes |= if (member_flags & TYF_STRING_LITERAL) != 0 {
                ENUM_BOX_STRING
            } else {
                ENUM_BOX_NUMBER
            };
        }

        boxes
    }

    /// The standard-library interface a primitive is read through: a member
    /// of a string is `String`'s, as the checker reads it. A literal is
    /// boxed as its primitive is. `None` for a type that is no primitive.
    fn boxed_name(&self, type_id: u32) -> Option<&'static str> {
        match type_id {
            TYPE_STRING => return Some("String"),
            TYPE_NUMBER => return Some("Number"),
            TYPE_BIGINT => return Some("BigInt"),
            TYPE_BOOLEAN | TYPE_TRUE | TYPE_FALSE => return Some("Boolean"),
            TYPE_SYMBOL => return Some("Symbol"),
            _ => {}
        }

        if type_id < TYPE_INTRINSIC_COUNT {
            return None;
        }

        match self.builder.type_field(type_id, TY_FLAGS) {
            TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL => Some("String"),
            TYF_NUMBER_LITERAL => Some("Number"),
            TYF_BIGINT_LITERAL => Some("BigInt"),
            _ => None,
        }
    }

    /// A member of an interface the standard library declares with no type
    /// parameters, read by the interface's name. `TYPE_NONE` when the
    /// library is not read or says nothing of such a member.
    fn library_member(&mut self, name: &str, member: &[u16], depth: u32) -> u32 {
        let Some(source) = self.library else {
            return TYPE_NONE;
        };
        let units: Vec<u16> = name.encode_utf16().collect();
        let declared = self.foreign_declared(source, &units);

        if declared == TYPE_NONE {
            TYPE_NONE
        } else {
            self.foreign_member(source, declared, member, depth)
        }
    }

    /// Whether a name that resolves to nothing in the file names a type the
    /// standard library declares: one of the well-known names, or any type
    /// the library's buffer exports.
    fn names_lib_type(&self, name: &[u16]) -> bool {
        if is_well_known_lib_type(name) {
            return true;
        }

        let Some(source) = self.library else {
            return false;
        };
        let types = self.sources[source].types;

        let declared = types
            .export_of(name)
            .map_or(TYPE_NONE, |entry| types.export_field(entry, EX_TYPE));

        // What a namespace's name declares is its types, not a type.
        declared != TYPE_NONE && (types.type_field(declared, TY_SHAPE) & TYS_NAMESPACE) == 0
    }

    /// The buffer a symbol's declaration lives in, when the walk was given
    /// one: the standard library's, for a name the library declares.
    fn source_of(&mut self, symbol: u32) -> Option<usize> {
        let origin = self.builder.symbol_field(symbol, SY_ORIGIN);

        if origin == TYO_LIB {
            return self.library;
        }

        if origin == TYO_GLOBAL {
            if let Some(&hidden) = self.global_hidden.get(&symbol) {
                return Some(hidden);
            }

            // The one script that declares the type, whatever the value.
            return match self.global_named(
                self.builder
                    .string_at(self.builder.symbol_field(symbol, SY_NAME)),
            ) {
                Some(named) if named.types.len() == 1 => Some(named.types[0]),
                _ => None,
            };
        }

        let specifier = self.builder.symbol_field(symbol, SY_SPECIFIER);

        if (self.imports.is_empty() && self.ambients.is_empty() && self.augments.is_empty())
            || specifier == 0
            || (origin != TYO_FILE && origin != TYO_PACKAGE)
        {
            return None;
        }

        if let Some(&hidden) = self.part_hidden.get(&symbol) {
            return Some(hidden);
        }

        let whole = self.source_at(specifier, origin);

        if !self.module_parts.contains_key(&specifier) {
            let module = self.parts_of(self.builder.string_at(specifier - 1));

            self.module_parts.insert(specifier, module);
        }

        let found: &'b ForeignTypes = {
            let module = &self.module_parts[&specifier];

            // One buffer describes the module, and nothing adds to it.
            if module.whole.is_some() && module.parts.len() == 1 {
                return whole;
            }

            let decl = self.builder.symbol_field(symbol, SY_DECL);

            // The module as a whole is what the one buffer says, or unknown.
            if decl != 0 && self.ast.kind(self.node_at(decl)) == N_IMPORT_NAMESPACE_SPECIFIER {
                return whole;
            }

            let name = self
                .builder
                .string_at(self.builder.symbol_field(symbol, SY_NAME));

            if module
                .whole
                .is_some_and(|types| types.export_of(name).is_some())
            {
                return whole;
            }

            // A name one part alone declares is that part's.
            let mut declaring = module
                .parts
                .iter()
                .copied()
                .filter(|types| types.export_of(name).is_some());

            match (declaring.next(), declaring.next()) {
                (Some(types), None) => types,
                _ => return whole,
            }
        };
        Some(self.part_source(found, origin, specifier))
    }

    /// The source that reads one of the buffers that describe a module
    /// between them.
    fn part_source(&mut self, found: &'b ForeignTypes, origin: u32, specifier: u32) -> usize {
        let key = std::ptr::from_ref(found) as usize;

        if let Some(&source) = self.part_sources.get(&key) {
            return source;
        }

        self.sources.push(ForeignSource {
            types: found,
            origin,
            specifier,
            known: HashMap::new(),
            hidden: HashMap::new(),
            others: HashMap::new(),
            copied: HashMap::new(),
            rewritten: HashMap::new(),
            copying: false,
            part: true,
        });
        self.part_sources.insert(key, self.sources.len() - 1);

        self.sources.len() - 1
    }

    /// The other buffers that say something of the module a buffer
    /// describes, each of which may add to an interface it exports:
    /// `declare module "pkg" { interface Request { user: string } }`.
    /// None for a buffer that is no module's or is the only one.
    fn other_parts(&mut self, source: usize) -> Vec<&'b ForeignTypes> {
        let specifier = self.sources[source].specifier;
        let origin = self.sources[source].origin;

        if specifier == 0
            || (origin != TYO_FILE && origin != TYO_PACKAGE)
            || (self.imports.is_empty() && self.ambients.is_empty() && self.augments.is_empty())
        {
            return Vec::new();
        }

        if !self.module_parts.contains_key(&specifier) {
            let module = self.parts_of(self.builder.string_at(specifier - 1));

            self.module_parts.insert(specifier, module);
        }

        let parts = &self.module_parts[&specifier].parts;

        if parts.len() < 2 {
            return Vec::new();
        }

        let own = std::ptr::from_ref(self.sources[source].types) as usize;

        parts
            .iter()
            .copied()
            .filter(|part| std::ptr::from_ref(*part) as usize != own)
            .collect()
    }

    /// Whether another buffer of the module declares more of a class or
    /// an interface a buffer exports, so that the record is not the
    /// whole of its type.
    fn is_added_to(&mut self, source: usize, declared: u32) -> bool {
        let others = self.other_parts(source);

        if others.is_empty() {
            return false;
        }

        let types = self.sources[source].types;
        let symbol = types.type_field(declared, TY_SYMBOL);

        if symbol == 0 {
            return false;
        }

        let name = types.string(types.symbol_field(symbol - 1, SY_NAME));

        if self.foreign_declared(source, name) != declared {
            return false;
        }

        others.iter().any(|other| {
            other
                .export_of(name)
                .is_some_and(|entry| other.export_field(entry, EX_TYPE) != TYPE_NONE)
        })
    }

    /// The type of a member another buffer of a module adds to an
    /// interface this one exports, in terms of `source`'s type
    /// parameters. The declarations merge, so a member one of the others
    /// alone declares is that one's, and a method two declare has the
    /// signatures of both. `TYPE_NONE` for a member that is added and
    /// not read, and `None` for one no other buffer adds.
    fn module_added_member(
        &mut self,
        source: usize,
        declared: u32,
        name: &[u16],
        depth: u32,
    ) -> Option<u32> {
        let others = self.other_parts(source);

        if others.is_empty() {
            return None;
        }

        let types = self.sources[source].types;
        let symbol = types.type_field(declared, TY_SYMBOL);

        if symbol == 0 {
            return None;
        }

        let exported = types.string(types.symbol_field(symbol - 1, SY_NAME));

        // A type inside a namespace is no export of that name.
        if self.foreign_declared(source, exported) != declared {
            return None;
        }

        let origin = self.sources[source].origin;
        let specifier = self.sources[source].specifier;
        let mut found: Vec<u32> = Vec::new();
        let mut added = false;

        // The module's own comes first: it is declared first.
        if types.member_of(declared, name).is_some() {
            found.push(self.part_member(source, declared, name, depth));
        }

        for part in others {
            let other = self.part_source(part, origin, specifier);
            let theirs = self.foreign_declared(other, exported);

            if theirs == TYPE_NONE || part.member_of(theirs, name).is_none() {
                continue;
            }

            // The checker merges only declarations that write one list.
            match (
                self.parameter_names(other, theirs),
                self.parameter_names(source, declared),
            ) {
                (Some(names), Some(ours)) if names == ours => {}
                _ => return Some(TYPE_NONE),
            }

            added = true;

            let member = self.part_member(other, theirs, name, depth);

            found.push(self.reparametered(other, source, exported, member));
        }

        if !added {
            return None;
        }

        if found.len() == 1 {
            return Some(found[0]);
        }

        // A class's method and an interface's are not read as one.
        Some(if (types.type_field(declared, TY_SHAPE) & TYS_CLASS) != 0 {
            TYPE_NONE
        } else {
            self.joined_overloads(&found)
        })
    }

    /// What a module specifier means: the buffers that say what the
    /// module exports.
    ///
    /// A name that is no path is first an ambient module, where a script
    /// given declares one of that name: that is where the checker looks
    /// before it looks for a file. Failing that it is the file whose buffer
    /// was given. Failing that, where no file was found, it is the ambient
    /// module whose pattern fits best, `declare module "*.css"`: the one
    /// with the longest text before its `*`.
    ///
    /// Then what adds to it: `declare module "name"` in a file that is a
    /// module adds to the module of that name, which is found for a name
    /// that is no path, the only kind two files write the same way.
    fn parts_of(&self, text: &[u16]) -> ModuleParts<'b> {
        let star = u16::from(b'*');
        let is_path = matches!(
            text.first(),
            Some(&unit) if unit == u16::from(b'.') || unit == u16::from(b'/')
        );
        let mut parts: Vec<&'b ForeignTypes> = Vec::new();

        if !is_path {
            for types in &self.ambients {
                if let Some(declared) = types.module(text) {
                    parts.push(declared);
                }
            }
        }

        if parts.is_empty() {
            if let Some(&given) = self.imports.get(text) {
                parts.push(given);
            } else if !self.files.contains(text) {
                // No file: the pattern that fits best, if one does.
                let mut best: Option<&'b [u16]> = None;
                let mut prefix: Option<usize> = None;

                for types in &self.ambients {
                    for pattern in types.module_names() {
                        let Some(at) = pattern.iter().position(|&unit| unit == star) else {
                            continue;
                        };

                        if pattern.iter().rposition(|&unit| unit == star) != Some(at)
                            || text.len() < pattern.len() - 1
                            || !text.starts_with(&pattern[..at])
                            || !text.ends_with(&pattern[at + 1..])
                        {
                            continue;
                        }

                        if prefix.is_none_or(|known| at > known) {
                            best = Some(pattern);
                            prefix = Some(at);
                        } else if prefix == Some(at) && best != Some(pattern) {
                            // Two that fit as well: which one is not settled here.
                            best = None;
                        }
                    }
                }

                if let Some(best) = best {
                    for types in &self.ambients {
                        if let Some(declared) = types.module(best) {
                            parts.push(declared);
                        }
                    }
                }
            }
        }

        let whole = if parts.len() == 1 {
            Some(parts[0])
        } else {
            None
        };

        if !is_path {
            for types in &self.augments {
                if let Some(added) = types.module(text) {
                    parts.push(added);
                }
            }
        }

        ModuleParts { whole, parts }
    }

    /// The type buffer a module specifier means. A name that is no path
    /// is first an ambient module, where a script given declares one of
    /// that name: that is where the checker looks before it looks for a
    /// file. Two scripts that declare it declare one module between them,
    /// which neither describes, so it is read from nowhere.
    fn module_types(&self, text: &[u16]) -> Option<&'b ForeignTypes> {
        self.parts_of(text).whole
    }

    /// The buffer given for a module specifier: the specifier's string ID
    /// plus one, and the origin a name from that module has.
    fn source_at(&mut self, specifier: u32, origin: u32) -> Option<usize> {
        if let Some(&known) = self.import_sources.get(&specifier) {
            return known;
        }

        let found = self.module_types(self.builder.string_at(specifier - 1));
        let source = found.map(|types| {
            self.sources.push(ForeignSource {
                types,
                origin,
                specifier,
                known: HashMap::new(),
                hidden: HashMap::new(),
                others: HashMap::new(),
                copied: HashMap::new(),
                rewritten: HashMap::new(),
                copying: false,
                part: false,
            });

            self.sources.len() - 1
        });

        self.import_sources.insert(specifier, source);

        source
    }

    /// The buffer given for the module an `export … from` names. The
    /// specifier is noted in this buffer only when a buffer was given for
    /// it, so that a file handed no buffers is written as it always was.
    fn source_named(&mut self, node: u32) -> Option<usize> {
        let ast = self.ast;
        let text = ast.literal_string(node);

        if self.module_types(&text[..]).is_none() {
            return None;
        }

        let origin = match text.first() {
            Some(&unit) if unit == u16::from(b'.') || unit == u16::from(b'/') => TYO_FILE,
            _ => TYO_PACKAGE,
        };
        let specifier = self.builder.intern(&text) + 1;

        self.source_at(specifier, origin)
    }

    /// Lists a name this file exports from another file, as that file's
    /// buffer describes it: the value's type is brought in, and a class or
    /// an interface is copied with its members, so that this buffer says
    /// all a reader of it can ask about the name.
    /// `module` is the string ID, plus one, of the specifier the file is
    /// named by here, and `source_name` that of its name there.
    fn reexport(&mut self, name: Vec<u16>, source: usize, entry: u32, module: u32, source_name: u32) {
        if self.exported.contains(&name) {
            return;
        }

        let types = self.sources[source].types;

        // Whatever the export mentions of the other file's classes and
        // interfaces is copied too: a reader of this buffer cannot follow
        // a name into a file it was not given.
        let entered = self.enter_copy(source);

        self.copying = true;

        let value = self.import_type(source, types.export_field(entry, EX_VALUE), FOREIGN_DEPTH);
        let declared = self.copy_declared(
            source,
            types.export_field(entry, EX_TYPE),
            MEMBER_LOOKUP_DEPTH,
        );
        let parameters = self.import_list(
            source,
            types.export_field(entry, EX_PARAMETERS),
            FOREIGN_DEPTH,
        );

        self.leave_copy(source, entered);
        self.copying = false;

        let id = self.builder.intern(&name);
        let pool = if parameters.is_empty() {
            0
        } else {
            self.builder.pool_list(&parameters)
        };

        self.exported.insert(name);
        self.builder.add_export(
            id,
            value,
            declared,
            pool,
            types.export_field(entry, EX_FLAGS) & !EXF_SYMBOL,
            module,
            source_name,
        );
    }

    /// Lists the name `export * as name from` exports: an object with a
    /// member for every value the other file exports.
    /// `module` is the string ID, plus one, of the specifier the file is
    /// named by here.
    fn export_namespace(&mut self, name: Vec<u16>, source: usize, module: u32) {
        if self.exported.contains(&name) {
            return;
        }

        let types = self.sources[source].types;
        let entered = self.enter_copy(source);
        let mut names: Vec<u32> = Vec::new();
        let mut values: Vec<u32> = Vec::new();
        let mut inexact = false;

        self.copying = true;

        // Every member's type first, so that the run is contiguous. A
        // name that is a value is a member whatever is known of its
        // type, and one that is a type or a namespace of types is none.
        // The object does not hold every member where the module assigns
        // what it exports, exports all of a file no buffer was given
        // for, or exports a name that is not known to be either.
        for &i in types.entries() {
            let exported = types.string(types.export_field(i, EX_NAME));
            let meaning =
                types.export_field(i, EX_FLAGS) & (EXF_VALUE | EXF_TYPE | EXF_NAMESPACE);

            if is_ascii_name(exported, EXPORT_ASSIGN)
                || is_ascii_name(exported, EXPORT_STAR)
                || meaning == 0
            {
                inexact = true;
                continue;
            }

            if (meaning & EXF_VALUE) != 0 {
                let value =
                    self.import_type(source, types.export_field(i, EX_VALUE), FOREIGN_DEPTH);

                names.push(types.export_field(i, EX_NAME));
                values.push(value);
            }
        }

        self.leave_copy(source, entered);
        self.copying = false;

        let mut run = 0;

        for i in 0..names.len() {
            let member_name = self.builder.intern(types.string(names[i]));
            let member = self
                .builder
                .add_member(member_name, values[i], TMF_READONLY, 0);

            if i == 0 {
                run = member;
            }
        }

        let id = self.builder.intern(&name);
        let made = self.builder.add_type(
            TYF_OBJECT,
            TYS_ANONYMOUS | (if inexact { TYS_INEXACT } else { 0 }),
            0,
            0,
            0,
            run,
            names.len() as u32,
            0,
        );

        let whole = self.builder.intern(&star_name()) + 1;

        self.exported.insert(name);
        // The other file, whole: an object, and a value.
        self.builder.add_export(
            id,
            made,
            TYPE_NONE,
            0,
            EXF_VALUE | EXF_NAMESPACE,
            module,
            whole,
        );
    }

    /// The symbol this file names a class or an interface of another
    /// buffer by, where no import binding does: the name the buffer exports
    /// it under, or for one it does not export under its name, a symbol of
    /// its own that remembers what it declares.
    fn foreign_symbol(&mut self, source: usize, declared: u32) -> u32 {
        let types = self.sources[source].types;
        let text = types.string(types.symbol_field(types.type_field(declared, TY_SYMBOL) - 1, SY_NAME));
        let name = self.builder.intern(text);

        if types
            .export_of(text)
            .is_some_and(|entry| types.export_field(entry, EX_TYPE) == declared)
        {
            return self.builder.intern_symbol(
                name,
                self.sources[source].origin,
                self.sources[source].specifier,
                0,
                0,
            );
        }

        if let Some(&known) = self.sources[source].hidden.get(&declared) {
            return known;
        }

        let named = self.builder.add_symbol(
            name,
            self.sources[source].origin,
            self.sources[source].specifier,
        );

        self.sources[source].hidden.insert(declared, named);
        self.hidden_declared.insert(named, declared);

        if self.sources[source].origin == TYO_GLOBAL {
            self.global_hidden.insert(named, source);
        }

        if self.sources[source].part {
            self.part_hidden.insert(named, source);
        }

        named
    }

    /// The declarations a copy of a class or an interface is made from:
    /// each buffer with the record's type ID in it. Those of a global
    /// several scripts declare add up to one list of members where no two
    /// declare a member of one name, at most one has an index signature,
    /// and none but the first is called, constructed, or itself short of
    /// a member. Where they do not, the first alone is answered.
    fn merged_pieces(&self, parts: &[usize], source: usize, id: u32) -> Vec<(usize, u32)> {
        let alone = vec![(source, id)];

        if parts.is_empty() {
            return alone;
        }

        let types = self.sources[source].types;
        let name = types.string(types.symbol_field(types.type_field(id, TY_SYMBOL) - 1, SY_NAME));
        let mut pieces: Vec<(usize, u32)> = Vec::new();
        let mut seen: HashSet<&[u16]> = HashSet::new();
        let mut keyed: HashSet<u32> = HashSet::new();
        let mut patterned = false;

        for (p, &part) in parts.iter().enumerate() {
            let foreign = self.sources[part].types;
            let declared = self.foreign_declared(part, name);
            let first = foreign.type_field(declared, TY_MEMBER_FIRST);
            let count = foreign.type_field(declared, TY_MEMBER_COUNT);
            let shape = foreign.type_field(declared, TY_SHAPE);
            let extra = foreign.list_items(foreign.extra_members(declared));
            let mut names: Vec<&[u16]> = Vec::new();
            let mut keys: Vec<u32> = Vec::new();
            let mut patterns = false;

            // A record with a list beside its run is marked as short of a
            // member, and is short of none where the list is whole.
            if p != 0
                && (foreign.call_signature(declared) != TYPE_NONE
                    || foreign.construct_signature(declared) != TYPE_NONE
                    || (shape & TYS_CALLABLE) != 0
                    || ((shape & TYS_INEXACT) != 0 && (extra.is_empty() || extra[0] == 0)))
            {
                return alone;
            }

            for i in 0..count {
                let flags = foreign.member_field(first + i, TM_FLAGS);

                if (flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) != 0 {
                    if (flags & TMF_INDEX_STRING) != 0 {
                        keys.push(TYPE_STRING);
                    }

                    if (flags & TMF_INDEX_NUMBER) != 0 {
                        keys.push(TYPE_NUMBER);
                    }

                    continue;
                }

                let member = foreign.string(foreign.member_field(first + i, TM_NAME));

                if seen.contains(member) {
                    return alone;
                }

                names.push(member);
            }

            let mut at = 1;

            while at < extra.len() {
                let flags = extra[at + TM_FLAGS];

                if (flags & TMF_INDEX_KEYED) != 0 {
                    // A key that is a pattern is compared with no other.
                    if extra[at + TM_NAME] < TYPE_INTRINSIC_COUNT {
                        keys.push(extra[at + TM_NAME]);
                    } else {
                        patterns = true;
                    }
                } else if (flags & TMF_SYMBOL) != 0 {
                    let member = foreign.string(extra[at + TM_NAME]);

                    if seen.contains(member) {
                        return alone;
                    }

                    names.push(member);
                }

                at += MEMBER_WORDS;
            }

            if (patterns && patterned) || keys.iter().any(|key| keyed.contains(key)) {
                return alone;
            }

            patterned |= patterns;
            keyed.extend(keys);
            seen.extend(names);
            pieces.push((part, declared));
        }

        pieces
    }

    /// What a name declares in another buffer, as this file re-exports it.
    /// A class or an interface is copied: a record of this buffer's own,
    /// with the members, the type parameters, and the bases it names
    /// without type arguments. Anything else — the type an alias stands
    /// for — is brought in as any type is.
    ///
    /// A base named with type arguments is left out, and the copy is
    /// marked as not listing every member it has.
    fn copy_declared(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let shape = if id == TYPE_NONE {
            0
        } else {
            types.type_field(id, TY_SHAPE)
        };

        if (shape & (TYS_CLASS | TYS_INTERFACE)) == 0 || (shape & TYS_REFERENCE) != 0 {
            return self.import_type(source, id, FOREIGN_DEPTH);
        }

        if let Some(&known) = self.sources[source].copied.get(&id) {
            return known;
        }

        let parts = self.merged_parts(source, id);

        // A global several scripts declare is copied once, from the first
        // of them, whichever of its declarations is asked for.
        if !parts.is_empty() && parts[0] != source {
            let first = parts[0];
            let name = types
                .string(types.symbol_field(types.type_field(id, TY_SYMBOL) - 1, SY_NAME))
                .to_vec();
            let entered = self.enter_copy(first);
            let declared = self.foreign_declared(first, &name);
            let whole = self.copy_declared(first, declared, depth);

            self.leave_copy(first, entered);
            self.sources[source].copied.insert(id, whole);

            return whole;
        }

        let named = if types.type_field(id, TY_SYMBOL) == 0 {
            0
        } else {
            self.foreign_symbol(source, id) + 1
        };
        let made = self
            .builder
            .add_type(TYF_OBJECT, shape, named, 0, 0, 0, 0, 0);

        self.sources[source].copied.insert(id, made);

        let mut own = types.list_items(types.type_parameters(id));

        for i in 1..own.len() {
            own[i] = self.import_type(source, own[i], FOREIGN_DEPTH);
        }

        if !own.is_empty() {
            let pool = self.builder.pool_list(&own);

            self.builder.set_type_parameters(made, pool);
        }

        // The declarations the copy is made of: the one, or every
        // declaration of a merged global where they add up to a list of
        // members. Where they do not, the copy is the first alone, marked
        // as not listing every member.
        let pieces = self.merged_pieces(&parts, source, id);
        let mut kept: Vec<u32> = Vec::new();
        let mut swaps: Vec<(Vec<u32>, Vec<u32>)> = Vec::new();
        let mut inexact = pieces.len() < parts.len() || self.is_added_to(source, id);

        for (p, &(piece, record)) in pieces.iter().enumerate() {
            let part = self.sources[piece].types;
            let bases = part.list_items(part.type_field(record, TY_DATA0));
            let entered = self.enter_copy(piece);

            // A later declaration's type parameters are the first's.
            let theirs = if p == 0 || own.is_empty() {
                Vec::new()
            } else {
                self.imported_parameters(piece, record)
            };
            let mut ours: Vec<u32> = Vec::new();

            for i in 0..theirs.len() {
                ours.push(own[1 + i % (own[0] as usize)]);
            }

            for &written in &bases {
                let mut base = written;

                // A base the buffer names bare, which is one it imports,
                // is the record the name declares there: its own copy of
                // it.
                if (part.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0
                    && part.type_field(base, TY_DATA0) == 0
                    && part.type_field(base, TY_SYMBOL) != 0
                {
                    let symbol = part.type_field(base, TY_SYMBOL) - 1;
                    let target = part.symbol_field(symbol, SY_TARGET);
                    let named = if target == 0 {
                        part.record_of(symbol).unwrap_or(TYPE_NONE)
                    } else {
                        part.declared_type(target - 1)
                    };

                    if named != TYPE_NONE {
                        base = named;
                    }
                }

                let base_shape = part.type_field(base, TY_SHAPE);
                let base_symbol = part.type_field(base, TY_SYMBOL);

                if depth > 0
                    && (base_shape & (TYS_CLASS | TYS_INTERFACE)) != 0
                    && (base_shape & TYS_REFERENCE) == 0
                {
                    kept.push(self.copy_declared(piece, base, depth - 1));
                } else if (base_shape & TYS_REFERENCE) != 0
                    && base_symbol != 0
                    && part.symbol_field(base_symbol - 1, SY_ORIGIN) == TYO_LIB
                {
                    // A base of the standard library's is a name any file
                    // reads.
                    let named = self.import_type(piece, base, FOREIGN_DEPTH);

                    kept.push(self.instantiate(named, &theirs, &ours, MEMBER_LOOKUP_DEPTH));
                } else {
                    inexact = true;
                }
            }

            self.leave_copy(piece, entered);
            swaps.push((theirs, ours));
        }

        // Every member's type first, so that the run is contiguous.
        let mut members: Vec<(usize, u32)> = Vec::new();
        let mut member_types: Vec<u32> = Vec::new();

        // In the order the declarations are in: a class is the first piece
        // as the record the others add to, and its members are listed where
        // it is declared.
        let mut order: Vec<usize> = (0..pieces.len()).collect();

        order.sort_by_key(|&p| pieces[p].0);

        for &p in &order {
            let (piece, record) = pieces[p];
            let part = self.sources[piece].types;
            let first = part.type_field(record, TY_MEMBER_FIRST);
            let count = part.type_field(record, TY_MEMBER_COUNT);
            let entered = self.enter_copy(piece);

            for i in 0..count {
                let brought =
                    self.import_type(piece, part.member_field(first + i, TM_TYPE), FOREIGN_DEPTH);

                members.push((piece, first + i));
                member_types.push(self.instantiate(
                    brought,
                    &swaps[p].0,
                    &swaps[p].1,
                    MEMBER_LOOKUP_DEPTH,
                ));
            }

            self.leave_copy(piece, entered);
        }

        let mut run = 0;

        for (i, &(piece, at)) in members.iter().enumerate() {
            let part = self.sources[piece].types;
            let flags = part.member_field(at, TM_FLAGS);
            let name = if (flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) != 0 {
                0
            } else {
                self.builder
                    .intern(part.string(part.member_field(at, TM_NAME)))
            };
            let member = self.builder.add_member(name, member_types[i], flags, 0);

            if i == 0 {
                run = member;
            }
        }

        if !kept.is_empty() {
            let pool = self.builder.pool_list(&kept);

            self.builder.patch_type(made, TY_DATA0, pool);
        }

        if inexact {
            self.builder.patch_type(made, TY_SHAPE, shape | TYS_INEXACT);
        }

        self.builder.patch_type(made, TY_MEMBER_FIRST, run);
        self.builder
            .patch_type(made, TY_MEMBER_COUNT, member_types.len() as u32);
        self.import_signatures(source, id, made, FOREIGN_DEPTH);

        if pieces.len() > 1 {
            self.import_merged_extra(&pieces, &order, &swaps, made, shape, inexact);
        } else {
            self.import_extra(source, id, made, FOREIGN_DEPTH, inexact);
        }

        // A class's static members are on its constructor, which is copied
        // beside it, so a reader finds them for a class that extends this
        // one.
        if (shape & TYS_CLASS) != 0 {
            if let Some(constructor) = types.constructor_of(id) {
                if !self.sources[source].known.contains_key(&constructor) {
                    self.import_constructor(source, constructor, FOREIGN_DEPTH);
                }
            }
        }

        made
    }

    /// What `new` makes of an imported name: a reference to the class the
    /// name's file exports under it. `TYPE_NONE` when the file's buffer
    /// was not given or the name is not a class there.
    fn imported_instance(&mut self, symbol: u32, args_node: u32, node: u32) -> u32 {
        let ast = self.ast;
        let Some(source) = self.source_of(symbol) else {
            return TYPE_NONE;
        };
        let name = self
            .builder
            .string_at(self.builder.symbol_field(symbol, SY_NAME))
            .to_vec();
        let declared = self.foreign_declared(source, &name);

        if declared == TYPE_NONE
            || (self.sources[source].types.type_field(declared, TY_SHAPE) & TYS_CLASS) == 0
        {
            return TYPE_NONE;
        }

        let mut args: Vec<u32> = Vec::new();

        if args_node != 0 {
            let list = ast.field(args_node, NODE_A);
            let size = ast.raw_list_size(list);

            for i in 0..size {
                args.push(self.convert(ast.raw_list_item(list, i)));
            }
        }

        if args.is_empty() {
            self.builder
                .intern_type(TYF_OBJECT, TYS_REFERENCE, symbol + 1, 0, 0)
        } else {
            let pool = self.builder.pool_list(&args);
            let handle = self.handle(node);

            self.builder
                .add_type(TYF_OBJECT, TYS_REFERENCE, symbol + 1, pool, 0, 0, 0, handle)
        }
    }

    /// A member read off a namespace import: `ns.name`, for
    /// `import * as ns from "./file"`, is the value the file exports
    /// under that name. `TYPE_NONE` when the binding is no namespace
    /// import, its file's buffer was not given, or the file exports no
    /// such value.
    fn namespace_member(&mut self, symbol: u32, name: &[u16]) -> u32 {
        let decl = self.builder.symbol_field(symbol, SY_DECL);

        if decl == 0 {
            return TYPE_NONE;
        }

        let Some(source) = self.source_of(symbol) else {
            return TYPE_NONE;
        };

        let target = self.builder.symbol_field(symbol, SY_TARGET);

        if self.ast.kind(self.node_at(decl)) != N_IMPORT_NAMESPACE_SPECIFIER
            && (target == 0 || !self.namespace_imports.contains(&(target - 1)))
        {
            return TYPE_NONE;
        }

        let types = self.sources[source].types;

        match types.export_of(name).filter(|_| !is_ascii_name(name, EXPORT_ASSIGN)) {
            Some(entry) => {
                self.import_type(source, types.export_field(entry, EX_VALUE), FOREIGN_DEPTH)
            }
            None => TYPE_NONE,
        }
    }

    /// The type of a global value the standard library declares, `Math`,
    /// `JSON`, `parseInt`, or that a script given does. `TYPE_NONE` when
    /// neither declares such a value.
    fn global_value(&mut self, name: &[u16]) -> u32 {
        let found = match self.library {
            Some(library) if self.sources[library].types.export_of(name).is_some() => {
                Some(library)
            }
            _ => self.global_named(name).and_then(|named| named.value),
        };
        let Some(source) = found else {
            let functions = match self.global_named(name) {
                Some(named) => named.functions,
                None => Vec::new(),
            };

            if !functions.is_empty() {
                return self.global_function(name, &functions);
            }

            let own = self.own_global(name);

            return if own == -1 {
                TYPE_NONE
            } else {
                self.builder.symbol_type(own as u32)
            };
        };
        let types = self.sources[source].types;

        match types.export_of(name) {
            Some(entry) => {
                self.import_type(source, types.export_field(entry, EX_VALUE), FOREIGN_DEPTH)
            }
            None => TYPE_NONE,
        }
    }

    /// The type of a global function several scripts given declare: one
    /// function with the signatures of each, in the scripts' order, which
    /// is the order the checker tries them in. `TYPE_NONE` when a
    /// signature is out of reach.
    fn global_function(&mut self, name: &[u16], parts: &[usize]) -> u32 {
        if let Some(&known) = self.global_functions.get(name) {
            return known;
        }

        let mut declared: Vec<u32> = Vec::new();

        for &source in parts {
            let types = self.sources[source].types;

            declared.push(match types.export_of(name) {
                Some(entry) => {
                    self.import_type(source, types.export_field(entry, EX_VALUE), FOREIGN_DEPTH)
                }
                None => TYPE_NONE,
            });
        }

        let ty = self.joined_overloads(&declared);

        self.global_functions.insert(name.to_vec(), ty);

        ty
    }

    /// One function for what several declarations of a name each make a
    /// function: its signatures are theirs. The checker tries a later
    /// declaration's before an earlier one's, and before either, every
    /// signature with a parameter whose type is written as a literal —
    /// which only the declaration's own text says, so such a function is
    /// not made. `parts` is the type each declaration makes, in the
    /// declarations' order. `TYPE_NONE` where one is no function, and
    /// where a parameter's type is a literal.
    fn joined_overloads(&mut self, parts: &[u32]) -> u32 {
        let mut signatures: Vec<u32> = Vec::new();
        let mut ordered: Vec<u32> = Vec::new();

        for &part in parts {
            let shape = if part == TYPE_NONE {
                0
            } else {
                self.builder.type_field(part, TY_SHAPE)
            };
            let mut tried: Vec<u32> = Vec::new();

            if shape == TYS_FUNCTION {
                tried.push(part);
            } else if shape == (TYS_FUNCTION | TYS_OVERLOADED) {
                let pool = self.builder.type_field(part, TY_DATA0);

                for j in 0..self.builder.pool_count(pool) {
                    tried.push(self.builder.pool_item(pool, j));
                }
            } else {
                return TYPE_NONE;
            }

            for &signature in &tried {
                let parameters = self.builder.type_field(signature, TY_DATA0);

                for k in 0..self.builder.pool_count(parameters) {
                    if self.is_literal_typed(self.builder.pool_item(parameters, k)) {
                        return TYPE_NONE;
                    }
                }

                signatures.push(signature);
            }

            let mut next = match self.candidates.get(&part) {
                Some(known) => known.clone(),
                None => tried,
            };

            next.extend(ordered);
            ordered = next;
        }

        let key = (signatures.clone(), ordered.clone());

        if let Some(&known) = self.joined.get(&key) {
            return known;
        }

        let pool = self.builder.pool_list(&signatures);
        let ty = self.overload_type(&signatures, pool);
        let order = self.builder.pool_list(&ordered);

        self.candidates.insert(ty, ordered);
        self.builder.set_call_order(ty, order);
        self.joined.insert(key, ty);

        ty
    }

    /// Whether a parameter's type may be one written as a literal: a
    /// literal, `null`, or a union with either in it, as an optional
    /// parameter's is.
    fn is_literal_typed(&self, ty: u32) -> bool {
        let literal = TYF_STRING_LITERAL
            | TYF_NUMBER_LITERAL
            | TYF_BOOLEAN_LITERAL
            | TYF_BIGINT_LITERAL
            | TYF_NULL;
        let flags = self.builder.type_field(ty, TY_FLAGS);

        if (flags & literal) != 0 {
            return true;
        }

        if (flags & TYF_UNION) != 0 {
            let pool = self.builder.type_field(ty, TY_DATA0);

            for i in 0..self.builder.pool_count(pool) {
                if (self.builder.type_field(self.builder.pool_item(pool, i), TY_FLAGS) & literal)
                    != 0
                {
                    return true;
                }
            }
        }

        false
    }

    /// A member read through a reference to a type another buffer declares:
    /// `get` on a `Map<string, number>`. The member is found in that
    /// buffer, among the type's own members or its bases', brought into
    /// this one, and rewritten for the reference's type arguments.
    fn foreign_reference_member(
        &mut self,
        reference: u32,
        symbol: u32,
        name: &[u16],
        depth: u32,
    ) -> u32 {
        let declared_name = self
            .builder
            .string_at(self.builder.symbol_field(symbol, SY_NAME))
            .to_vec();
        let Some(source) = self.source_of(symbol) else {
            // A global several scripts declare: its member, in terms of
            // the first declaration's type parameters, for the
            // reference's type arguments.
            let parts = self.merged_global(symbol);

            if parts.is_empty() {
                return TYPE_NONE;
            }

            let member = self.merged_global_member(&parts, &declared_name, name, depth, parts[0]);

            if member < TYPE_INTRINSIC_COUNT {
                return member;
            }

            let declared = self.foreign_declared(parts[0], &declared_name);
            let args = self.builder.type_field(reference, TY_DATA0);

            return self.apply_foreign(parts[0], declared, args, member);
        };
        let declared = match self.hidden_declared.get(&symbol) {
            Some(&hidden) => hidden,
            None => self.foreign_declared(source, &declared_name),
        };

        if declared == TYPE_NONE {
            return TYPE_NONE;
        }

        let found = self.foreign_member(source, declared, name, depth);

        if found < TYPE_INTRINSIC_COUNT {
            return found;
        }

        if let Some(&known) = self.applied_memo.get(&(reference, found)) {
            return known;
        }

        let args = self.builder.type_field(reference, TY_DATA0);
        let type_id = self.apply_foreign(source, declared, args, found);

        self.applied_memo.insert((reference, found), type_id);

        type_id
    }

    /// The class or interface a name declares in another buffer, as a type
    /// ID in that buffer; `TYPE_NONE` when the name is not exported or
    /// declares something else: an alias, an enum.
    fn foreign_declared(&self, source: usize, name: &[u16]) -> u32 {
        let types = self.sources[source].types;
        let Some(entry) = types.export_of(name) else {
            return TYPE_NONE;
        };
        let declared = types.export_field(entry, EX_TYPE);
        let shape = if declared == TYPE_NONE {
            0
        } else {
            types.type_field(declared, TY_SHAPE)
        };

        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 && (shape & TYS_REFERENCE) == 0 {
            declared
        } else {
            TYPE_NONE
        }
    }

    /// The type of a member of a class or interface another buffer holds,
    /// brought into this one. It still mentions the declaration's own type
    /// parameters; a member found in a base has had the base's replaced by
    /// the arguments the declaration extends it with.
    fn foreign_member(&mut self, source: usize, declared: u32, name: &[u16], depth: u32) -> u32 {
        let parts = self.merged_parts(source, declared);

        if parts.is_empty() {
            // What a script adds to the library's interface comes first.
            if self.library == Some(source) && !self.globals.is_empty() {
                if let Some(added) = self.added_member(source, declared, name, depth) {
                    return added;
                }
            }

            // And what another buffer of a module adds to its interface.
            if let Some(added) = self.module_added_member(source, declared, name, depth) {
                return added;
            }

            return self.part_member(source, declared, name, depth);
        }

        let types = self.sources[source].types;
        let global = types
            .string(types.symbol_field(types.type_field(declared, TY_SYMBOL) - 1, SY_NAME))
            .to_vec();

        self.merged_global_member(&parts, &global, name, depth, source)
    }

    /// The buffers given as globals that add to an interface of the
    /// standard library, `interface Array<T> { last(): T }` in a script:
    /// those that declare an interface of that name.
    fn added_to(&mut self, library: usize, declared: u32) -> Vec<usize> {
        if let Some(parts) = self.library_added.get(&declared) {
            return parts.clone();
        }

        let types = self.sources[library].types;
        let symbol = types.type_field(declared, TY_SYMBOL);
        let mut parts: Vec<usize> = Vec::new();

        if symbol != 0 {
            let name = types.string(types.symbol_field(symbol - 1, SY_NAME));

            // A type inside a namespace is no global of that name.
            if self.foreign_declared(library, name) == declared {
                for i in 0..self.globals.len() {
                    let part = self.globals[i];
                    let added = self.foreign_declared(part, name);

                    if added != TYPE_NONE
                        && (self.sources[part].types.type_field(added, TY_SHAPE) & TYS_CLASS) == 0
                    {
                        parts.push(part);
                    }
                }
            }
        }

        self.library_added.insert(declared, parts.clone());

        parts
    }

    /// The names of the type parameters a class or interface another
    /// buffer holds is declared with; `None` where two declarations in
    /// that buffer write different ones.
    fn parameter_names(&self, source: usize, declared: u32) -> Option<Vec<&'b [u16]>> {
        let types = self.sources[source].types;
        let run = types.list_items(types.type_parameters(declared));
        let mut names: Vec<&[u16]> = Vec::new();

        for i in 1..run.len() {
            let text =
                types.string(types.symbol_field(types.type_field(run[i], TY_SYMBOL) - 1, SY_NAME));

            if i <= run[0] as usize {
                names.push(text);
            } else if names[(i - 1) % run[0] as usize] != text {
                return None;
            }
        }

        Some(names)
    }

    /// The type of a member a script adds to an interface of the standard
    /// library, in terms of the library's type parameters. The
    /// declarations merge, so a member one script alone declares is that
    /// script's, and one that two declare, or one the library's own
    /// declaration has too, is an overload or a repeat and is not read:
    /// `TYPE_NONE`. `None` for a member no script adds.
    fn added_member(
        &mut self,
        library: usize,
        declared: u32,
        name: &[u16],
        depth: u32,
    ) -> Option<u32> {
        let parts = self.added_to(library, declared);

        if parts.is_empty() {
            return None;
        }

        let types = self.sources[library].types;
        let global = types.string(types.symbol_field(types.type_field(declared, TY_SYMBOL) - 1, SY_NAME));
        let mut owners: Vec<usize> = Vec::new();

        for &part in &parts {
            let added = self.foreign_declared(part, global);

            if self.sources[part].types.member_of(added, name).is_some() {
                owners.push(part);
            }
        }

        if owners.is_empty() {
            return None;
        }

        let mut found: Vec<u32> = Vec::new();

        // The library's own comes first: it is declared first.
        if types.member_of(declared, name).is_some() {
            found.push(self.part_member(library, declared, name, depth));
        }

        for &owner in &owners {
            let added = self.foreign_declared(owner, global);

            // The checker merges only declarations that write one list.
            match (
                self.parameter_names(owner, added),
                self.parameter_names(library, declared),
            ) {
                (Some(theirs), Some(ours)) if theirs == ours => {}
                _ => return Some(TYPE_NONE),
            }

            let member = self.part_member(owner, added, name, depth);

            found.push(self.reparametered(owner, library, global, member));
        }

        // Two that declare it declare overloads of one method, or nothing.
        Some(if found.len() == 1 {
            found[0]
        } else {
            self.joined_overloads(&found)
        })
    }

    /// The type parameters of a class or interface another buffer holds,
    /// brought into this one: those of each declaration in turn, each as
    /// many as the first.
    fn imported_parameters(&mut self, source: usize, declared: u32) -> Vec<u32> {
        let types = self.sources[source].types;
        let run = types.list_items(types.type_parameters(declared));
        let mut parameters: Vec<u32> = Vec::new();

        for i in 1..run.len() {
            parameters.push(self.import_type(source, run[i], FOREIGN_DEPTH));
        }

        parameters
    }

    /// Rewrites a type read from one declaration of a generic global for
    /// another's type parameters: each script's `T` of `Box<T>` is a
    /// record of its own buffer, and they are one parameter by position.
    fn reparametered(&mut self, owner: usize, toward: usize, global: &[u16], found: u32) -> u32 {
        if owner == toward || found < TYPE_INTRINSIC_COUNT {
            return found;
        }

        let owner_declared = self.foreign_declared(owner, global);
        let from = self.imported_parameters(owner, owner_declared);

        if from.is_empty() {
            return found;
        }

        let types = self.sources[toward].types;
        let declared = self.foreign_declared(toward, global);
        let arity = types.list_items(types.type_parameters(declared))[0] as usize;
        let parameters = self.imported_parameters(toward, declared);
        let mut to: Vec<u32> = Vec::new();

        for i in 0..from.len() {
            to.push(parameters[i % arity]);
        }

        self.instantiate(found, &from, &to, MEMBER_LOOKUP_DEPTH)
    }

    /// The type of a member of a global class or interface several
    /// scripts declare. A member one declaration has is that
    /// declaration's. One that two have is an overload of the other, or
    /// the same property written twice, and is not read. One that none
    /// has is a base's, read where every declaration that inherits it
    /// inherits the same type.
    fn merged_global_member(
        &mut self,
        parts: &[usize],
        global: &[u16],
        name: &[u16],
        depth: u32,
        toward: usize,
    ) -> u32 {
        let mut owned: Vec<u32> = Vec::new();

        for &part in parts {
            let declared = self.foreign_declared(part, global);

            if self.sources[part].types.member_of(declared, name).is_some() {
                // A class's method and an interface's are not read as one.
                if !owned.is_empty() {
                    let first = self.foreign_declared(parts[0], global);

                    if (self.sources[parts[0]].types.type_field(first, TY_SHAPE) & TYS_CLASS) != 0 {
                        return TYPE_NONE;
                    }
                }

                let member = self.part_member(part, declared, name, depth);

                owned.push(self.reparametered(part, toward, global, member));
            }
        }

        if !owned.is_empty() {
            // Two that declare it declare overloads of one method, or nothing.
            return if owned.len() == 1 {
                owned[0]
            } else {
                self.joined_overloads(&owned)
            };
        }

        let mut found = TYPE_NONE;

        for &part in parts {
            let declared = self.foreign_declared(part, global);
            let member = self.part_member(part, declared, name, depth);
            let inherited = self.reparametered(part, toward, global, member);

            if inherited == TYPE_NONE {
                continue;
            }

            if found != TYPE_NONE && found != inherited {
                return TYPE_NONE;
            }

            found = inherited;
        }

        found
    }

    /// The type of a member of one declaration of a class or interface
    /// another buffer holds: `foreign_member()`, for a record that is the
    /// whole of its type or one part of it.
    fn part_member(&mut self, source: usize, declared: u32, name: &[u16], depth: u32) -> u32 {
        if depth == 0 {
            return TYPE_NONE;
        }

        let types = self.sources[source].types;

        if let Some(member) = types.member_of(declared, name) {
            if self.marked_name.as_deref() == Some(name) {
                self.member_marks |=
                    if (types.member_field(member, TM_FLAGS) & TMF_DEPRECATED) != 0 {
                        MARK_DEPRECATED
                    } else {
                        MARK_PLAIN
                    };
            }

            let type_id =
                self.import_type(source, types.member_field(member, TM_TYPE), FOREIGN_DEPTH);

            // An optional member may be absent, as one read locally may.
            return if type_id != TYPE_NONE
                && (types.member_field(member, TM_FLAGS) & TMF_OPTIONAL) != 0
            {
                self.union(&[type_id, TYPE_UNDEFINED], 0)
            } else {
                type_id
            };
        }

        let bases = types.list_items(types.type_field(declared, TY_DATA0));

        for &written_base in &bases {
            let mut base = written_base;
            let mut args = 0;

            // A base named with type arguments is a reference to follow.
            if (types.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0 {
                let symbol = types.type_field(base, TY_SYMBOL) - 1;
                let target = types.symbol_field(symbol, SY_TARGET);

                args = types.type_field(base, TY_DATA0);
                // One the buffer copied from a third file is found by its
                // symbol.
                base = if target == 0 {
                    types.record_of(symbol).unwrap_or(TYPE_NONE)
                } else {
                    types.declared_type(target - 1)
                };
            }

            if base == TYPE_NONE
                || (types.type_field(base, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) == 0
                || (types.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0
            {
                continue;
            }

            let found = self.foreign_member(source, base, name, depth - 1);

            if found == TYPE_NONE {
                continue;
            }

            if found < TYPE_INTRINSIC_COUNT {
                return found;
            }

            let written = types.list_items(args);
            let mut local: Vec<u32> = Vec::with_capacity(written.len());

            for &argument in &written {
                local.push(self.import_type(source, argument, FOREIGN_DEPTH));
            }

            let pool = if local.is_empty() {
                0
            } else {
                self.builder.pool_list(&local)
            };

            return self.apply_foreign(source, base, pool, found);
        }

        TYPE_NONE
    }

    /// Rewrites a type read from a generic class or interface in another
    /// buffer for the type arguments it is referenced with: each of the
    /// declaration's type parameters gives way to the argument at its
    /// position, or to its default. `TYPE_NONE` when the type mentions a
    /// parameter nothing gives a value.
    fn apply_foreign(&mut self, source: usize, declared: u32, args: u32, found: u32) -> u32 {
        let types = self.sources[source].types;
        let run = types.list_items(types.type_parameters(declared));

        if run.is_empty() {
            return found;
        }

        let given = if args == 0 {
            0
        } else {
            self.builder.pool_count(args)
        };
        let mut from: Vec<u32> = Vec::new();
        let mut to: Vec<u32> = Vec::new();

        // One group for each declaration, each as many as the first.
        for i in 1..run.len() {
            let at = ((i - 1) as u32) % run[0];
            let parameter = self.import_type(source, run[i], FOREIGN_DEPTH);
            let mut value = TYPE_NONE;

            if at < given {
                value = self.builder.pool_item(args, at);
            } else if parameter != TYPE_NONE {
                // A default may name a parameter before it: `U = T`.
                let default = self.builder.type_field(parameter, TY_DATA1);

                value = self.instantiate(default, &from, &to, MEMBER_LOOKUP_DEPTH);
            }

            from.push(parameter);
            to.push(value);
        }

        self.instantiate(found, &from, &to, MEMBER_LOOKUP_DEPTH)
    }

    /// Brings a type from another buffer into this one. What a record holds
    /// is copied; what it only names stays a name — a reference to a class
    /// or an interface becomes a reference here, to be followed back into
    /// the other buffer when a member of it is read — so a type costs what
    /// is read of it and no more.
    ///
    /// A record is brought in once. Nothing brought in has a node: every
    /// question the walk would put to the syntax tree is answered from the
    /// record itself, or not at all. `TYPE_NONE` for none, or for a type
    /// nested deeper than is followed.
    fn import_type(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        if id < TYPE_INTRINSIC_COUNT {
            return id;
        }

        if let Some(&known) = self.sources[source].known.get(&id) {
            return known;
        }

        if depth == 0 {
            return TYPE_NONE;
        }

        let type_id = self.import_unknown(source, id, depth);

        self.sources[source].known.entry(id).or_insert(type_id);

        type_id
    }

    /// Brings in a type that has not been brought in before.
    fn import_unknown(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let flags = types.type_field(id, TY_FLAGS);
        let shape = types.type_field(id, TY_SHAPE);

        if flags == TYF_TYPE_PARAMETER {
            return self.import_parameter(source, id, depth);
        }

        if (shape & TYS_PREDICATE) != 0 {
            let asserted = self.import_type(source, types.type_field(id, TY_DATA1), depth - 1);

            return self.builder.add_type(
                flags,
                shape,
                0,
                types.type_field(id, TY_DATA0),
                asserted,
                0,
                0,
                0,
            );
        }

        if flags == TYF_ENUM {
            return self.import_enum(source, id);
        }

        // A member is brought in with its enum, which holds them all.
        if (flags & TYF_ENUM_LITERAL) != 0 {
            self.import_type(source, types.type_field(id, TY_DATA1), depth);

            return match self.sources[source].known.get(&id) {
                Some(&known) => known,
                None => self.opaque(),
            };
        }

        if (flags & (TYF_UNION | TYF_INTERSECTION)) != 0 {
            let parts = self.import_list(source, types.type_field(id, TY_DATA0), depth);

            if parts.contains(&TYPE_NONE) {
                return self.opaque();
            }

            return if (flags & TYF_UNION) != 0 {
                self.union(&parts, 0)
            } else {
                self.intersection(&parts, 0, false)
            };
        }

        match flags {
            TYF_STRING_LITERAL | TYF_NUMBER_LITERAL | TYF_BIGINT_LITERAL => {
                let value = self.builder.intern(types.string(types.type_field(id, TY_DATA0)));

                return self.builder.intern_type(flags, 0, 0, value, 0);
            }

            TYF_TEMPLATE_LITERAL => {
                let texts = types.list_items(types.type_field(id, TY_DATA0));
                let mut spellings: Vec<u32> = Vec::with_capacity(texts.len());

                for &text in &texts {
                    spellings.push(self.builder.intern(types.string(text)));
                }

                let holes = self.import_list(source, types.type_field(id, TY_DATA1), depth);
                let spelled = self.builder.pool_list(&spellings);
                let held = if holes.is_empty() {
                    0
                } else {
                    self.builder.pool_list(&holes)
                };

                return self.builder.intern_type(flags, 0, 0, spelled, held);
            }

            TYF_OBJECT => {}

            _ => return self.opaque(),
        }

        if (shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) != 0 {
            return if (shape & TYS_REFERENCE) != 0 {
                self.import_name(source, id, depth, TYPE_NONE)
            } else {
                self.opaque()
            };
        }

        if (shape & TYS_REFERENCE) != 0 {
            return self.import_reference(source, id, depth);
        }

        // A class or an interface met bare is named, as a reference is.
        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            return if types.type_field(id, TY_SYMBOL) == 0 {
                self.opaque()
            } else {
                self.import_name(source, id, depth, id)
            };
        }

        if (shape & TYS_TUPLE) != 0 {
            let elements = self.import_list(source, types.type_field(id, TY_DATA0), depth);
            let mut markers = types.list_items(types.type_field(id, TY_DATA1));

            // Written out in full, so that no reader looks for a node.
            while markers.len() < elements.len() {
                markers.push(TUPLE_ELEMENT_FIXED);
            }

            let pool = self.builder.pool_list(&elements);
            let marked = self.builder.pool_list(&markers);

            return self
                .builder
                .add_type(TYF_OBJECT, shape, 0, pool, marked, 0, 0, 0);
        }

        if (shape & TYS_CONSTRUCTOR) != 0 {
            return self.import_constructor(source, id, depth);
        }

        if (shape & TYS_FUNCTION) != 0 {
            return self.import_function(source, id, depth);
        }

        if (shape & TYS_NAMESPACE) != 0 {
            return self.import_enum_object(source, id, depth);
        }

        if (shape & TYS_ANONYMOUS) != 0 {
            self.import_object(source, id, depth)
        } else {
            self.opaque()
        }
    }

    /// Brings in an enum: the type, and with it the type of every member.
    /// Two members that share a type in the other buffer, which is how it
    /// says they share a value, share one here.
    ///
    /// What a buffer says of a member is its name, whether it is a string
    /// or a number, and whether its value was computed or left unsettled,
    /// but not the value. So a member is classified here as it was where
    /// it is declared, and no member is known to differ in value from
    /// another.
    fn import_enum(&mut self, source: usize, id: u32) -> u32 {
        let types = self.sources[source].types;
        let symbol = types.type_field(id, TY_SYMBOL) - 1;
        let text = types.string(types.symbol_field(symbol, SY_NAME));
        let name = self.builder.intern(text);
        let origin = types.symbol_field(symbol, SY_ORIGIN);
        let exported = origin == TYO_LOCAL
            && types
                .export_of(text)
                .is_some_and(|entry| types.export_field(entry, EX_TYPE) == id);

        // The name the buffer exports it under, or a symbol of its own.
        let named = if exported {
            self.builder.intern_symbol(
                name,
                self.sources[source].origin,
                self.sources[source].specifier,
                0,
                0,
            )
        } else if origin == TYO_LOCAL {
            self.builder.add_symbol(
                name,
                self.sources[source].origin,
                self.sources[source].specifier,
            )
        } else {
            self.builder.add_symbol(name, origin, 0)
        };
        let made = self
            .builder
            .add_type(TYF_ENUM, 0, named + 1, 0, 0, 0, 0, 0);

        self.sources[source].known.insert(id, made);

        let first = types.type_field(id, TY_MEMBER_FIRST);
        let count = types.type_field(id, TY_MEMBER_COUNT);
        let mut member_types: Vec<u32> = Vec::with_capacity(count as usize);

        for i in 0..count {
            let member = types.member_field(first + i, TM_TYPE);
            let local = match self.sources[source].known.get(&member) {
                Some(&known) => known,
                None => {
                    let spelled = self
                        .builder
                        .intern(types.string(types.type_field(member, TY_DATA0)));
                    let local = self.builder.intern_type(
                        types.type_field(member, TY_FLAGS),
                        0,
                        named + 1,
                        spelled,
                        made,
                    );

                    self.sources[source].known.insert(member, local);
                    local
                }
            };
            let said = types.member_field(first + i, TM_FLAGS);

            if (said & TMF_ENUM_COMPUTED) != 0 {
                self.computed_enum_members.insert(local);
            }

            if (said & TMF_ENUM_UNSETTLED) != 0 {
                self.unknown_enum_members.insert(local);
            }

            member_types.push(local);
        }

        let mut run = 0;

        for i in 0..count {
            let member_name = self
                .builder
                .intern(types.string(types.member_field(first + i, TM_NAME)));
            let member = self.builder.add_member(
                member_name,
                member_types[i as usize],
                types.member_field(first + i, TM_FLAGS),
                0,
            );

            if i == 0 {
                run = member;
            }
        }

        self.builder.patch_type(made, TY_MEMBER_FIRST, run);
        self.builder.patch_type(made, TY_MEMBER_COUNT, count);

        made
    }

    /// Brings in what an enum's name is as a value: the object whose
    /// properties are the members. It shares the enum type's member run,
    /// as the two do where the enum is declared. A type that claims
    /// nothing for an object that is no enum's, or an enum with no members.
    fn import_enum_object(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let member = if types.type_field(id, TY_MEMBER_COUNT) == 0 {
            TYPE_NONE
        } else {
            types.member_field(types.type_field(id, TY_MEMBER_FIRST), TM_TYPE)
        };

        if member == TYPE_NONE {
            return self.opaque();
        }

        // A namespace's: the values it exports, as an object's members.
        if (types.type_field(member, TY_FLAGS) & TYF_ENUM_LITERAL) == 0 {
            return self.import_object(source, id, depth);
        }

        let made = self.import_type(source, types.type_field(member, TY_DATA1), depth);

        if made == TYPE_NONE {
            return self.opaque();
        }

        let object = self.builder.add_type(
            TYF_OBJECT,
            TYS_NAMESPACE,
            self.builder.type_field(made, TY_SYMBOL),
            0,
            0,
            self.builder.type_field(made, TY_MEMBER_FIRST),
            self.builder.type_field(made, TY_MEMBER_COUNT),
            0,
        );

        // What a namespace merged with the enum adds comes after its members.
        let own = types.type_field(types.type_field(member, TY_DATA1), TY_MEMBER_COUNT);

        self.import_merged(source, id, object, own, depth);

        object
    }

    /// Brings in the members a merged namespace added to a function or an
    /// enum's object, after the members the type brought in already has.
    /// `from` is how many of its members in that buffer are its own.
    fn import_merged(&mut self, source: usize, id: u32, made: u32, from: u32, depth: u32) {
        let types = self.sources[source].types;
        let first = types.type_field(id, TY_MEMBER_FIRST);
        let count = types.type_field(id, TY_MEMBER_COUNT);

        if count <= from {
            return;
        }

        // Every member's type first, so that the run is contiguous.
        let mut member_types: Vec<u32> = Vec::new();

        for i in from..count {
            member_types.push(self.import_type(
                source,
                types.member_field(first + i, TM_TYPE),
                depth - 1,
            ));
        }

        let own_first = self.builder.type_field(made, TY_MEMBER_FIRST);
        let own_count = self.builder.type_field(made, TY_MEMBER_COUNT);
        let mut run = 0;

        for i in 0..own_count {
            let name = self.builder.member_field(own_first + i, TM_NAME);
            let member_type = self.builder.member_field(own_first + i, TM_TYPE);
            let flags = self.builder.member_field(own_first + i, TM_FLAGS);
            let own_node = self.builder.member_field(own_first + i, TM_NODE);
            let member = self.builder.add_member(name, member_type, flags, own_node);

            if i == 0 {
                run = member;
            }
        }

        for i in from..count {
            let name = self
                .builder
                .intern(types.string(types.member_field(first + i, TM_NAME)));
            let flags = types.member_field(first + i, TM_FLAGS);
            let member = self
                .builder
                .add_member(name, member_types[(i - from) as usize], flags, 0);

            if i == from && own_count == 0 {
                run = member;
            }
        }

        self.builder.patch_type(made, TY_MEMBER_FIRST, run);
        self.builder
            .patch_type(made, TY_MEMBER_COUNT, own_count + count - from);
    }

    /// A type that claims nothing, standing for one in another buffer that
    /// is not brought in: a conditional type, an enum, a constructor.
    fn opaque(&mut self) -> u32 {
        self.builder.intern_type(TYF_UNKNOWN, TYS_DEFERRED, 0, 0, 0)
    }

    /// Brings in each type of a pooled list, in order.
    fn import_list(&mut self, source: usize, pool: u32, depth: u32) -> Vec<u32> {
        let mut items = self.sources[source].types.list_items(pool);

        for item in items.iter_mut() {
            *item = self.import_type(source, *item, depth - 1);
        }

        items
    }

    /// Brings in a type parameter. The record is made before its constraint
    /// and default are, since either may mention it. A parameter named
    /// `this` is the `this` type of its class or interface, and joins the
    /// ones a member read replaces with the type it was read through.
    fn import_parameter(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let name = types.string(types.symbol_field(types.type_field(id, TY_SYMBOL) - 1, SY_NAME));
        let name_id = self.builder.intern(name);
        let symbol = self.builder.intern_symbol(name_id, TYO_LOCAL, 0, 0, 0);
        let made = self.builder.add_type(
            TYF_TYPE_PARAMETER,
            0,
            symbol + 1,
            TYPE_NONE,
            TYPE_NONE,
            0,
            0,
            0,
        );

        self.sources[source].known.insert(id, made);

        if is_ascii_name(name, "this") {
            self.this_types.push(made);

            return made;
        }

        let constraint = self.import_type(source, types.type_field(id, TY_DATA0), depth - 1);

        self.builder.patch_type(made, TY_DATA0, constraint);

        let default = self.import_type(source, types.type_field(id, TY_DATA1), depth - 1);

        self.builder.patch_type(made, TY_DATA1, default);

        made
    }

    /// Brings in a reference. One to a class or an interface the buffer
    /// declares stays a reference; one to an alias is read through to what
    /// the alias names, with its type arguments already applied where the
    /// buffer applied them.
    fn import_reference(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let symbol = types.type_field(id, TY_SYMBOL) - 1;
        let target = types.symbol_field(symbol, SY_TARGET);

        let origin = types.symbol_field(symbol, SY_ORIGIN);

        // A name the buffer read from a third file is followed when the
        // buffer says what it is: an import binding declares what was
        // brought in for it. One it declares nothing for stays a name.
        if origin != TYO_LOCAL {
            let third = origin == TYO_FILE || origin == TYO_PACKAGE;
            let declared = if third && target != 0 {
                types.declared_type(target - 1)
            } else {
                TYPE_NONE
            };

            if !third
                || (target != 0
                    && (declared == TYPE_NONE
                        || (types.type_field(declared, TY_SHAPE) & TYS_FOREIGN) != 0))
            {
                return self.import_name(source, id, depth, TYPE_NONE);
            }
        }

        // A name with no scope symbol behind it is one the buffer made for
        // a class or an interface it copied from another file, and the
        // record is found by that symbol.
        if target == 0 {
            let record = types.record_of(symbol).unwrap_or(TYPE_NONE);

            return self.import_name(source, id, depth, record);
        }

        let declared = types.declared_type(target - 1);
        let shape = if declared == TYPE_NONE {
            0
        } else {
            types.type_field(declared, TY_SHAPE)
        };

        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 && (shape & TYS_REFERENCE) == 0 {
            return self.import_name(source, id, depth, declared);
        }

        // The library's `Awaited<T>` is kept as its name, to be read
        // once a call says what `T` is; the conditional type behind it
        // is not brought in.
        if self.sources[source].origin == TYO_LIB
            && types.type_field(id, TY_DATA0) != 0
            && is_ascii_name(types.string(types.symbol_field(symbol, SY_NAME)), "Awaited")
        {
            return self.import_name(source, id, depth, declared);
        }

        // An alias: what it names, or what its arguments make of it. An
        // enum is read the same way, and is what its name names.
        let aliased = if types.type_field(id, TY_DATA0) == 0 {
            declared
        } else {
            types.type_field(id, TY_DATA1)
        };

        // One that is not read through is still the name the buffer exports.
        if aliased == TYPE_NONE {
            self.import_name(source, id, depth, declared)
        } else {
            self.import_type(source, aliased, depth - 1)
        }
    }

    /// Brings in a named type as a reference to its name: a class, an
    /// interface, or a name the buffer itself could not follow. A name the
    /// buffer declares is stamped with where the buffer is from; any other
    /// keeps the origin the buffer recorded. `declared` is the class or
    /// interface the name declares in that buffer, `TYPE_NONE` for a name
    /// that declares neither there.
    fn import_name(&mut self, source: usize, id: u32, depth: u32, declared: u32) -> u32 {
        let types = self.sources[source].types;
        let symbol = types.type_field(id, TY_SYMBOL) - 1;
        let name = types.string(types.symbol_field(symbol, SY_NAME));
        let is_reference = (types.type_field(id, TY_SHAPE) & TYS_REFERENCE) != 0;
        let declared_shape = if declared == TYPE_NONE {
            TYS_REFERENCE
        } else {
            types.type_field(declared, TY_SHAPE)
        };
        let is_record = (declared_shape & (TYS_CLASS | TYS_INTERFACE)) != 0
            && (declared_shape & TYS_REFERENCE) == 0;

        // In a re-export, a class or an interface is its copy: the record
        // itself where it is named bare, and a reference to the copy's own
        // symbol where it is given type arguments.
        if self.copying && is_record {
            let copy = self.copy_declared(source, declared, MEMBER_LOOKUP_DEPTH);
            let copied = self.builder.type_field(copy, TY_SYMBOL);

            if !is_reference || types.type_field(id, TY_DATA0) == 0 {
                return copy;
            }

            if copied != 0 {
                let args = self.import_list(source, types.type_field(id, TY_DATA0), depth);
                let pool = self.builder.pool_list(&args);

                return self.builder.intern_type(
                    types.type_field(id, TY_FLAGS),
                    TYS_REFERENCE | (types.type_field(id, TY_SHAPE) & (TYS_ARRAY | TYS_READONLY)),
                    copied,
                    pool,
                    0,
                );
            }
        }

        let args = if is_reference {
            self.import_list(source, types.type_field(id, TY_DATA0), depth)
        } else {
            Vec::new()
        };
        let origin = types.symbol_field(symbol, SY_ORIGIN);
        let name_id = self.builder.intern(name);
        let local;
        let mut shape = TYS_REFERENCE
            | if is_reference {
                types.type_field(id, TY_SHAPE)
                    & (TYS_ARRAY | TYS_READONLY | TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)
            } else {
                0
            };

        if origin == TYO_LOCAL || is_record {
            // A name is followed back into the buffer by looking it up
            // among the exports. One that would find something else there,
            // or nothing, is given a symbol of its own that remembers what
            // it declares; one that declares nothing to follow is kept as
            // a name that leads nowhere.
            if types
                .export_of(name)
                .is_some_and(|entry| types.export_field(entry, EX_TYPE) == declared)
            {
                let source_origin = self.sources[source].origin;

                local = self.builder.intern_symbol(
                    name_id,
                    source_origin,
                    self.sources[source].specifier,
                    0,
                    0,
                );

                // The library's own arrays are arrays here.
                if source_origin == TYO_LIB && is_ascii_name(name, "Array") {
                    shape |= TYS_ARRAY;
                } else if source_origin == TYO_LIB && is_ascii_name(name, "ReadonlyArray") {
                    shape |= TYS_ARRAY | TYS_READONLY;
                }
            } else if is_record {
                local = match self.sources[source].hidden.get(&declared) {
                    Some(&known) => known,
                    None => {
                        let made = self.builder.add_symbol(
                            name_id,
                            self.sources[source].origin,
                            self.sources[source].specifier,
                        );

                        self.sources[source].hidden.insert(declared, made);
                        self.hidden_declared.insert(made, declared);

                        if self.sources[source].part {
                            self.part_hidden.insert(made, source);
                        }

                        if self.sources[source].origin == TYO_GLOBAL {
                            self.global_hidden.insert(made, source);
                        }

                        made
                    }
                };
            } else {
                local = self.builder.intern_symbol(name_id, TYO_GLOBAL, 0, 0, 0);
                shape |= TYS_UNRESOLVED;
            }
        } else if origin != TYO_FILE && origin != TYO_PACKAGE {
            local = self.builder.intern_symbol(name_id, origin, 0, 0, 0);
        } else {
            // A name an imported file read from a third: its specifier was
            // written for that file and says nothing from this one, so the
            // name keeps its origin and is never followed.
            local = match self.sources[source].others.get(&symbol) {
                Some(&known) => known,
                None => {
                    let made = self.builder.add_symbol(name_id, origin, 0);

                    self.sources[source].others.insert(symbol, made);
                    made
                }
            };
        }

        let pool = if args.is_empty() {
            0
        } else {
            self.builder.pool_list(&args)
        };

        // A name that is not known for an object keeps the flags it had.
        let flags = if is_reference {
            types.type_field(id, TY_FLAGS)
        } else {
            TYF_OBJECT
        };

        self.builder.intern_type(flags, shape, local + 1, pool, 0)
    }

    /// Brings in a function, or the signatures of an overloaded one. Its
    /// own type parameters are named in this buffer as they were in the
    /// other, which is where a call looks for them.
    fn import_function(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let parts = self.import_list(source, types.type_field(id, TY_DATA0), depth);
        let returns = self.import_type(source, types.type_field(id, TY_DATA1), depth - 1);
        let mut own = types.list_items(types.type_parameters(id));

        for i in 1..own.len() {
            own[i] = self.import_type(source, own[i], depth - 1);
        }

        let pool = self.builder.pool_list(&parts);
        let made = self.builder.add_type(
            TYF_OBJECT,
            types.type_field(id, TY_SHAPE),
            0,
            pool,
            returns,
            0,
            0,
            0,
        );

        if !own.is_empty() {
            let named = self.builder.pool_list(&own);

            self.builder.set_type_parameters(made, named);
        }

        let markers = types.list_items(types.parameter_markers(id));

        if !markers.is_empty() {
            let pool = self.builder.pool_list(&markers);

            self.builder.set_parameter_markers(made, pool);
        }

        // The order its signatures are tried in, where the buffer says one.
        let mut order = types.list_items(types.call_order(id));

        if !order.is_empty() {
            for i in 0..order.len() {
                order[i] = self.import_type(source, order[i], depth - 1);
            }

            let pool = self.builder.pool_list(&order);

            self.candidates.insert(made, order);
            self.builder.set_call_order(made, pool);
        }

        self.import_merged(source, id, made, 0, depth);

        made
    }

    /// Brings in a constructor: what a class is as a value, with its
    /// static members, or a type written `new () => T`. What it constructs
    /// is brought in as any type is, so a class's instances are named and
    /// followed when a member of one is read. The parameters of a class's
    /// own constructor are not in a buffer, and none are brought in.
    fn import_constructor(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let made = self.builder.add_type(
            TYF_OBJECT,
            types.type_field(id, TY_SHAPE),
            0,
            0,
            TYPE_NONE,
            0,
            0,
            0,
        );

        self.sources[source].known.insert(id, made);

        let written = types.type_field(id, TY_DATA0);
        let parameters = self.import_list(source, written, depth);
        let instance = self.import_type(source, types.type_field(id, TY_DATA1), depth - 1);

        // The members to bring in: the constructor's own, then those of
        // the constructor of each class the instance extends, nearest
        // first, where no nearer one has the name. A static member is
        // inherited, and none mentions a type parameter of its class.
        let mut members: Vec<u32> = Vec::new();
        let mut names: HashSet<u32> = HashSet::new();
        let mut from = Some(id);

        for _ in 0..MEMBER_LOOKUP_DEPTH {
            let Some(constructor) = from else {
                break;
            };
            let start = types.type_field(constructor, TY_MEMBER_FIRST);
            let size = types.type_field(constructor, TY_MEMBER_COUNT);

            for member in start..start + size {
                if names.insert(types.member_field(member, TM_NAME)) {
                    members.push(member);
                }
            }

            from = self.foreign_base_constructor(source, constructor);
        }

        // Every member's type first, so that the run is contiguous.
        let mut member_types: Vec<u32> = Vec::with_capacity(members.len());

        for &member in &members {
            member_types.push(self.import_type(
                source,
                types.member_field(member, TM_TYPE),
                depth - 1,
            ));
        }

        let mut run = 0;

        for (i, &member) in members.iter().enumerate() {
            let name = self
                .builder
                .intern(types.string(types.member_field(member, TM_NAME)));
            let added = self.builder.add_member(
                name,
                member_types[i],
                types.member_field(member, TM_FLAGS),
                0,
            );

            if i == 0 {
                run = added;
            }
        }

        // A class's constructor is named as the class is.
        if types.type_field(id, TY_SYMBOL) != 0 && instance != TYPE_NONE {
            let named = self.builder.type_field(instance, TY_SYMBOL);

            self.builder.patch_type(made, TY_SYMBOL, named);
        }

        if written != 0 {
            let pool = self.builder.pool_list(&parameters);

            self.builder.patch_type(made, TY_DATA0, pool);
        }

        self.builder.patch_type(made, TY_DATA1, instance);
        self.builder.patch_type(made, TY_MEMBER_FIRST, run);
        self.builder
            .patch_type(made, TY_MEMBER_COUNT, members.len() as u32);

        made
    }

    /// The constructor of the class a class extends, in another buffer:
    /// a type ID in that buffer, `None` when the class extends none the
    /// buffer declares.
    fn foreign_base_constructor(&self, source: usize, constructor: u32) -> Option<u32> {
        let types = self.sources[source].types;
        let instance = types.type_field(constructor, TY_DATA1);

        if instance == TYPE_NONE
            || (types.type_field(instance, TY_SHAPE) & (TYS_CLASS | TYS_REFERENCE)) != TYS_CLASS
        {
            return None;
        }

        let bases = types.list_items(types.type_field(instance, TY_DATA0));
        let mut base = *bases.first()?;

        // A base named with type arguments is a reference to follow.
        if (types.type_field(base, TY_SHAPE) & TYS_REFERENCE) != 0 {
            let symbol = types.type_field(base, TY_SYMBOL) - 1;
            let target = types.symbol_field(symbol, SY_TARGET);

            // One the buffer copied from a third file is found by its symbol.
            base = if target == 0 {
                types.record_of(symbol).unwrap_or(TYPE_NONE)
            } else {
                types.declared_type(target - 1)
            };
        }

        if base == TYPE_NONE {
            None
        } else {
            types.constructor_of(base)
        }
    }

    /// A static member a class inherits from a base another file declares:
    /// one named by an import binding, or one found through a namespace,
    /// `extends ns.Point`, which is named by the record it declares.
    /// `TYPE_NONE` when the base is no class of a file whose buffer was
    /// given, or the class has no such member.
    fn base_static(&mut self, symbol: u32, name: &[u16], depth: u32) -> u32 {
        let found = self.imported_static(symbol, name, depth);

        if found != TYPE_NONE {
            return found;
        }

        let Some(source) = self.source_of(symbol) else {
            return TYPE_NONE;
        };
        let declared = match self.hidden_declared.get(&symbol) {
            Some(&declared) => declared,
            None => {
                let name = self
                    .builder
                    .string_at(self.builder.symbol_field(symbol, SY_NAME))
                    .to_vec();

                self.foreign_declared(source, &name)
            }
        };

        if declared == TYPE_NONE {
            return TYPE_NONE;
        }

        let Some(constructor) = self.sources[source].types.constructor_of(declared) else {
            return TYPE_NONE;
        };
        let constructor = self.import_type(source, constructor, FOREIGN_DEPTH);

        self.member_type(constructor, name, depth)
    }

    /// A static member read off an imported class: `Point.origin`, for
    /// `import { Point } from "./file"`. The binding itself stays the name
    /// it is, which is what `new` and an annotation read; what the class
    /// has as a value is looked up when a member of it is asked for.
    /// `TYPE_NONE` when the binding is no class of a file whose buffer was
    /// given, or the class has no such member.
    fn imported_static(&mut self, symbol: u32, name: &[u16], depth: u32) -> u32 {
        let target = self.builder.symbol_field(symbol, SY_TARGET);

        if target == 0 {
            return TYPE_NONE;
        }

        let Some(&entry) = self.imported_entries.get(&(target - 1)) else {
            return TYPE_NONE;
        };
        let Some(source) = self.source_of(symbol) else {
            return TYPE_NONE;
        };
        let types = self.sources[source].types;
        let value = types.export_field(entry, EX_VALUE);

        if value == TYPE_NONE || (types.type_field(value, TY_SHAPE) & TYS_CONSTRUCTOR) == 0 {
            return TYPE_NONE;
        }

        let constructor = self.import_type(source, value, FOREIGN_DEPTH);

        self.member_type(constructor, name, depth)
    }

    /// Brings in an object type with its members. The record is made
    /// before its members are, since a member may name the type it belongs
    /// to.
    fn import_object(&mut self, source: usize, id: u32, depth: u32) -> u32 {
        let types = self.sources[source].types;
        let first = types.type_field(id, TY_MEMBER_FIRST);
        let count = types.type_field(id, TY_MEMBER_COUNT);
        let made = self.builder.add_type(
            TYF_OBJECT,
            types.type_field(id, TY_SHAPE),
            0,
            0,
            0,
            0,
            0,
            0,
        );

        self.sources[source].known.insert(id, made);

        // Every member's type first, so that the run is contiguous.
        let mut member_types: Vec<u32> = Vec::with_capacity(count as usize);

        for i in 0..count {
            member_types.push(self.import_type(
                source,
                types.member_field(first + i, TM_TYPE),
                depth - 1,
            ));
        }

        let mut run = 0;

        for i in 0..count {
            let flags = types.member_field(first + i, TM_FLAGS);
            let name = if (flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) != 0 {
                0
            } else {
                self.builder
                    .intern(types.string(types.member_field(first + i, TM_NAME)))
            };
            let member = self
                .builder
                .add_member(name, member_types[i as usize], flags, 0);

            if i == 0 {
                run = member;
            }
        }

        self.builder.patch_type(made, TY_MEMBER_FIRST, run);
        self.builder.patch_type(made, TY_MEMBER_COUNT, count);
        self.import_signatures(source, id, made, depth);
        self.import_extra(source, id, made, depth, false);

        made
    }

    /// Brings in what an object type is called and constructed through.
    fn import_signatures(&mut self, source: usize, id: u32, made: u32, depth: u32) {
        let types = self.sources[source].types;
        let call = self.import_type(source, types.call_signature(id), depth - 1);
        let construct = self.import_type(source, types.construct_signature(id), depth - 1);

        if call != TYPE_NONE {
            self.builder.set_call_signature(made, call);
        }

        if construct != TYPE_NONE {
            self.builder.set_construct_signature(made, construct);
        }
    }

    /// Brings in what the member runs of a global's declarations leave
    /// out, as one list: each declaration's in the order the declarations
    /// are in. The list is whole where every declaration's is, and a
    /// declaration short of a member with no list of its own leaves it
    /// short. `swaps` holds each piece's type parameters and the copy's,
    /// `shape` the copy's shape as the first declaration has it, and
    /// `open` says the copy leaves out more than the lists say.
    fn import_merged_extra(
        &mut self,
        pieces: &[(usize, u32)],
        order: &[usize],
        swaps: &[(Vec<u32>, Vec<u32>)],
        made: u32,
        shape: u32,
        open: bool,
    ) {
        let mut merged: Vec<u32> = vec![1];
        let mut whole = !open;

        for &p in order {
            let (piece, record) = pieces[p];
            let types = self.sources[piece].types;
            let extra = types.list_items(types.extra_members(record));

            if extra.is_empty() {
                if (types.type_field(record, TY_SHAPE) & TYS_INEXACT) != 0 {
                    whole = false;
                }

                continue;
            }

            if extra[0] == 0 {
                whole = false;
            }

            let entered = self.enter_copy(piece);
            let mut i = 1;

            while i < extra.len() {
                let at = merged.len();
                let keyed = (extra[i + TM_FLAGS] & TMF_INDEX_KEYED) != 0;

                merged.extend_from_slice(&extra[i..i + MEMBER_WORDS]);
                merged[at + TM_NAME] = if keyed {
                    self.import_type(piece, extra[i + TM_NAME], FOREIGN_DEPTH - 1)
                } else {
                    self.builder.intern(types.string(extra[i + TM_NAME]))
                };

                let brought = self.import_type(piece, extra[i + TM_TYPE], FOREIGN_DEPTH - 1);

                merged[at + TM_TYPE] =
                    self.instantiate(brought, &swaps[p].0, &swaps[p].1, MEMBER_LOOKUP_DEPTH);
                merged[at + TM_NODE] = 0;

                // As `import_extra()` leaves out what it cannot list.
                if ((merged[at + TM_FLAGS] & TMF_SYMBOL) != 0
                    && self.is_made_name(merged[at + TM_NAME]))
                    || (keyed && merged[at + TM_NAME] == TYPE_NONE)
                {
                    whole = false;
                    merged[at + TM_FLAGS] = 0;
                }

                i += MEMBER_WORDS;
            }

            self.leave_copy(piece, entered);
        }

        if merged.len() == 1 {
            return;
        }

        merged[0] = u32::from(whole);

        let pool = self.builder.pool_list(&merged);

        self.builder.set_extra_members(made, pool);
        self.builder
            .patch_type(made, TY_SHAPE, shape | TYS_INEXACT);
    }

    /// Brings in what an object type's member run leaves out. `open`
    /// says the copy leaves out more than the list it was made from says.
    fn import_extra(&mut self, source: usize, id: u32, made: u32, depth: u32, open: bool) {
        let types = self.sources[source].types;
        let mut extra = types.list_items(types.extra_members(id));

        if extra.is_empty() {
            return;
        }

        if open {
            extra[0] = 0;
        }

        let mut at = 1;

        while at < extra.len() {
            let keyed = (extra[at + TM_FLAGS] & TMF_INDEX_KEYED) != 0;

            extra[at + TM_NAME] = if keyed {
                self.import_type(source, extra[at + TM_NAME], depth - 1)
            } else {
                self.builder.intern(types.string(extra[at + TM_NAME]))
            };
            extra[at + TM_TYPE] = self.import_type(source, extra[at + TM_TYPE], depth - 1);
            extra[at + TM_NODE] = 0;

            // A member under a symbol the other file made is under no
            // symbol of this one, whatever this file calls its own,
            // unless this file imports that very symbol under its name.
            if (extra[at + TM_FLAGS] & TMF_SYMBOL) != 0
                && self.is_made_name(extra[at + TM_NAME])
                && !self.shares_symbol(source, extra[at + TM_NAME])
            {
                extra[0] = 0;
                extra[at + TM_FLAGS] = 0;
            }

            // A key with no type here is a signature this cannot list.
            if keyed && extra[at + TM_NAME] == TYPE_NONE {
                extra[0] = 0;
                extra[at + TM_FLAGS] = 0;
            }

            at += MEMBER_WORDS;
        }

        let pool = self.builder.pool_list(&extra);

        self.builder.set_extra_members(made, pool);
    }

    //-------------------------------------------------------------------------
    // Narrowing
    //-------------------------------------------------------------------------

    /// The type a read of a name has where the walk stands: the symbol's
    /// own, unless a test narrowed it. A narrowing holds up to the first
    /// write inside the code it covers, and the last one made for the name
    /// is the one in force.
    fn narrowed_type(&self, node: u32, symbol: u32) -> u32 {
        let narrowed = &self.narrowed;
        let mut i = narrowed.len();

        while i >= 3 {
            i -= 3;

            if narrowed[i] == symbol {
                if narrowed[i + 1] != TYPE_NONE && self.ast.start(node) < narrowed[i + 2] {
                    return narrowed[i + 1];
                }

                break;
            }
        }

        self.builder.symbol_type(symbol)
    }

    /// Types an expression that is tested, and works out what the test says
    /// of the names in it: `when_true` and `when_false` are left holding
    /// the guards — a scope symbol and the type a read of it has, in pairs
    /// — for where the expression held and where it did not.
    ///
    /// A guard only ever takes constituents out of a union, and only ones
    /// the checker takes out too, so a narrowed type is never narrower than
    /// the checker's. The tests read are a name on its own, `!`, `&&` and
    /// `||`, a name compared with `null` or `undefined`, and `typeof` of a
    /// name compared with a string.
    fn condition(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let kind = ast.kind(node);

        if kind == N_LOGICAL_EXPRESSION {
            return self.express_logical(node);
        }

        if kind == N_UNARY_EXPRESSION && ast.field(node, NODE_B) == T_NOT {
            self.condition(ast.field(node, NODE_A));
            std::mem::swap(&mut self.when_true, &mut self.when_false);
            self.record(node, TYPE_BOOLEAN);

            return TYPE_BOOLEAN;
        }

        let type_id = self.express(node);
        let inner = self.unchained(node);
        let inner_kind = ast.kind(inner);

        self.when_true.clear();
        self.when_false.clear();
        self.tested_assigned.clear();

        if kind == N_IDENTIFIER {
            let symbol = self.guarded(node, type_id);

            if symbol != -1 {
                let holds = self.narrow_truth(type_id, true);
                let fails = self.narrow_truth(type_id, false);

                self.when_true = guard(symbol as u32, type_id, holds);
                self.when_false = guard(symbol as u32, type_id, fails);
            }
        } else if kind == N_THIS_EXPRESSION || kind == N_ASSIGNMENT_EXPRESSION {
            if let Some((key, held)) = self.tested_name(node) {
                let holds = self.narrow_truth(held, true);
                let fails = self.narrow_truth(held, false);

                self.when_true = guard(key, held, holds);
                self.when_false = guard(key, held, fails);
            }
        } else if inner_kind == N_MEMBER_EXPRESSION {
            self.tested_member(inner, TEST_TRUTH, 0, true);
        } else if inner_kind == N_CALL_EXPRESSION {
            if !self.tested_call(inner, false) {
                self.tested_presence(inner, TEST_TRUTH, 0, true);
            }
        } else if kind == N_BINARY_EXPRESSION {
            let operator = ast.field(node, NODE_C);

            if (T_EQ_EQ..=T_NOT_EQ_EQ).contains(&operator) {
                let left = ast.field(node, NODE_A);
                let right = ast.field(node, NODE_B);

                if !self.compared(left, right, operator)
                    && !self.compared(right, left, operator)
                    && !self.compared_unit(left, right, operator)
                {
                    self.compared_unit(right, left, operator);
                }
            } else if operator == T_INSTANCEOF {
                self.tested_instance(ast.field(node, NODE_A), ast.field(node, NODE_B));
            } else if operator == T_IN {
                self.tested_in(ast.field(node, NODE_A), ast.field(node, NODE_B));
            }
        }

        // An assignment tested was made whichever way the test went.
        if !self.tested_assigned.is_empty() {
            let assigned = std::mem::take(&mut self.tested_assigned);

            self.when_true.splice(0..0, assigned.iter().copied());
            self.when_false.splice(0..0, assigned);
        }

        type_id
    }

    /// What an optional chain wraps: the chain's last link.
    fn unchained(&self, node: u32) -> u32 {
        if self.ast.kind(node) == N_CHAIN_EXPRESSION {
            self.ast.field(node, NODE_A)
        } else {
            node
        }
    }

    /// What a chain's having run to its end says of it: everything a `?.`
    /// in it follows is neither `null` nor `undefined`. One guard for each
    /// name or property read a `?.` follows that loses something by it.
    fn present_guards(&mut self, node: u32) -> Vec<u32> {
        let ast = self.ast;
        let mut guards: Vec<u32> = Vec::new();
        let mut at = node;

        loop {
            let kind = ast.kind(at);

            if kind != N_MEMBER_EXPRESSION && kind != N_CALL_EXPRESSION {
                break;
            }

            let object = ast.field(at, NODE_A);

            if (ast.flags(at) & NF_OPTIONAL) != 0 {
                if let Some((key, type_id)) = self.tested_name(object) {
                    let present = self.non_nullable(type_id);

                    if present != type_id {
                        guards.push(key);
                        guards.push(present);
                    }
                }
            }

            at = object;
        }

        guards
    }

    /// Reads a test of a call at the end of an optional chain, which says
    /// nothing of what the call returned but may say the chain ran: sets
    /// `when_true` and `when_false` to what that says of the chain. Says
    /// whether the chain has a `?.` the test says something of.
    fn tested_presence(&mut self, call: u32, test: u32, operand: u32, positive: bool) -> bool {
        let present = self.present_guards(call);

        if present.is_empty() {
            return false;
        }

        self.when_true = if undefined_goes(test, operand, positive) {
            Vec::new()
        } else {
            present.clone()
        };
        self.when_false = if undefined_goes(test, operand, !positive) {
            Vec::new()
        } else {
            present
        };

        true
    }

    /// The key a tested name or property read is narrowed by — a scope
    /// symbol, or a path — and the type it has where it is tested, when a
    /// test can narrow it.
    fn tested_name(&mut self, tested: u32) -> Option<(u32, u32)> {
        let name = self.unchained(tested);

        if self.ast.kind(name) == N_MEMBER_EXPRESSION {
            let mut type_id = TYPE_NONE;

            for entry in self.recent_members.chunks_exact(2) {
                if entry[0] == name {
                    type_id = entry[1];
                }
            }

            if type_id == TYPE_NONE {
                return None;
            }

            let key = self.path_key(name)?;

            // A test made since the read was typed may have narrowed it.
            let since = self.narrowed_path(name);

            return Some((key, if since == TYPE_NONE { type_id } else { since }));
        }

        if self.ast.kind(name) == N_THIS_EXPRESSION {
            return self.tested_this(name);
        }

        if self.ast.kind(name) == N_ASSIGNMENT_EXPRESSION {
            return self.tested_assignment(name);
        }

        if self.ast.kind(name) != N_IDENTIFIER {
            return None;
        }

        let symbol = self.resolved_symbol(name, RF_VALUE);

        if symbol == -1 {
            return None;
        }

        let type_id = self.narrowed_type(name, symbol as u32);

        if self.guarded(name, type_id) == -1 {
            None
        } else {
            Some((symbol as u32, type_id))
        }
    }

    /// `tested_name()` for `name = value`, which is a test of the name as
    /// the assignment leaves it: the type it is declared with, less what
    /// the value certainly is none of. That much holds whichever way the
    /// test goes, and is left in `tested_assigned`.
    fn tested_assignment(&mut self, node: u32) -> Option<(u32, u32)> {
        let ast = self.ast;
        let target = ast.field(node, NODE_A);

        if ast.field(node, NODE_C) != T_ASSIGN || ast.kind(target) != N_IDENTIFIER {
            return None;
        }

        let symbol = self.resolved_symbol(target, RF_VALUE);

        if symbol == -1 {
            return None;
        }

        let symbol = symbol as u32;
        let declared = self.builder.symbol_type(symbol);

        if declared == TYPE_NONE || !self.note_writes(symbol) {
            return None;
        }

        let assigned = self
            .assignments
            .chunks_exact(3)
            .rev()
            .find(|entry| entry[0] == node)
            .map(|entry| entry[1]);
        let left = match assigned {
            Some(assigned) => self.assigned_guard(symbol, declared, assigned),
            None => Vec::new(),
        };
        let type_id = if left.is_empty() { declared } else { left[1] };

        self.tested_assigned = left;

        Some((symbol, type_id))
    }

    /// The guards among some that a stretch of code does not end: those of
    /// the names and properties nothing in it writes.
    fn unwritten(&mut self, guards: &[u32], node: u32) -> Vec<u32> {
        let start = self.ast.start(node);
        let end = self.ast.end(node);
        let mut kept: Vec<u32> = Vec::with_capacity(guards.len());

        for pair in guards.chunks_exact(2) {
            if self.first_write(pair[0], start, end) == NO_LIMIT {
                kept.extend_from_slice(pair);
            }
        }

        kept
    }

    /// `tested_name()` for `this`. A class's own `this` type is weighed as
    /// the instance type it is constrained to: what a test leaves of that
    /// is no narrower than what the checker makes of the two together.
    fn tested_this(&mut self, node: u32) -> Option<(u32, u32)> {
        if self.self_type() == TYPE_NONE {
            return None;
        }

        let held = self.held_this(node);
        let type_id = if held == TYPE_NONE {
            self.this_type
        } else {
            held
        };

        Some((self.this_key(), type_id))
    }

    /// Reads `name instanceof Class`. Where it held, a constituent that
    /// certainly is no instance goes: a primitive, `null`, `undefined`, and
    /// an object type that lacks a member the class requires. Where it did
    /// not, a constituent that certainly is one goes: the class itself and
    /// a class that extends it. Anything else stays either way, since an
    /// object type the class's members fit is an instance to the checker.
    fn tested_instance(&mut self, subject: u32, constructor: u32) {
        let instance = self.instance_of(constructor);

        if instance == TYPE_NONE {
            return;
        }

        let tested = self.tested_name(subject);
        let inner = self.unchained(subject);
        let mut present = self.present_guards(inner);
        let Some((symbol, type_id)) = tested else {
            self.when_true = present;
            return;
        };
        let holds = self.narrow_instance(type_id, instance, true);
        let fails = self.narrow_instance(type_id, instance, false);

        present.extend(guard(symbol, type_id, holds));
        self.when_true = present;
        self.when_false = guard(symbol, type_id, fails);
    }

    /// What `instanceof` leaves of a type, where it held and where it did
    /// not.
    fn narrow_instance(&mut self, type_id: u32, instance: u32, holds: bool) -> u32 {
        let whole = self.aliased_type(type_id);

        // Nothing is known of the value but this.
        if whole == TYPE_UNKNOWN {
            return if holds { instance } else { type_id };
        }

        // An `any` is the instance, but stays `any` for the two classes
        // everything callable or not is an instance of.
        if whole == TYPE_ANY {
            return if holds && !self.is_lib_named(instance, &["Object", "Function"]) {
                instance
            } else {
                type_id
            };
        }

        let parts = self.constituents(whole);
        let dropped = if holds { FIT_NO } else { FIT_YES };
        let mut kept: Vec<u32> = Vec::new();
        let mut changed = false;
        let mut narrowed = false;
        let mut named = false;

        for &part in &parts {
            let relation = self.instance_relation(part, instance);

            if holds && relation == FIT_NARROWER {
                // The class may be a kind of this: then it is the class.
                changed = true;
                narrowed = true;
            } else if relation == dropped {
                changed = true;
            } else {
                kept.push(part);
                named = named || self.record_of(part) == instance;
            }
        }

        // Once, and not beside the class named as a constituent.
        if narrowed && !named {
            kept.push(instance);
        }

        if !changed {
            type_id
        } else if kept.is_empty() {
            // Where none is left, the checker makes a type of both.
            if holds {
                type_id
            } else {
                TYPE_NEVER
            }
        } else {
            self.union(&kept, 0)
        }
    }

    /// What `new` of an expression makes, for the classes `instanceof` is
    /// read with: a class this file declares, by its name, and a class the
    /// standard library declares, by a global name. `TYPE_NONE` for
    /// anything else.
    fn instance_of(&mut self, node: u32) -> u32 {
        let ast = self.ast;

        if ast.kind(node) != N_IDENTIFIER {
            return TYPE_NONE;
        }

        let symbol = self.resolved_symbol(node, RF_VALUE);

        if symbol != -1 {
            let value = self.builder.symbol_type(symbol as u32);
            let instance = if value != TYPE_NONE
                && (self.builder.type_field(value, TY_SHAPE) & TYS_CONSTRUCTOR) != 0
            {
                self.builder.type_field(value, TY_DATA1)
            } else {
                TYPE_NONE
            };

            return if instance != TYPE_NONE && self.constructors.get(&instance) == Some(&value) {
                instance
            } else {
                TYPE_NONE
            };
        }

        let name = ast.name(node);
        let Some(library) = self.library else {
            return TYPE_NONE;
        };

        if !self.is_unresolved(node)
            || !self.names_lib_type(&name)
            || self.foreign_declared(library, &name) == TYPE_NONE
        {
            return TYPE_NONE;
        }

        let is_array = is_ascii_name(&name, "Array");
        let text = String::from_utf16_lossy(&name);
        let symbol = self.lib_symbol(&text);

        self.builder.intern_type(
            TYF_OBJECT,
            TYS_REFERENCE | if is_array { TYS_ARRAY } else { 0 },
            symbol + 1,
            0,
            0,
        )
    }

    /// The class or interface record a type is, read through a name of
    /// this file; otherwise the type itself.
    fn record_of(&self, type_id: u32) -> u32 {
        let builder = &self.builder;
        let named = self.aliased_type(type_id);

        if named < TYPE_INTRINSIC_COUNT || (builder.type_field(named, TY_SHAPE) & TYS_REFERENCE) == 0
        {
            return named;
        }

        let symbol = builder.type_field(named, TY_SYMBOL);
        let target = if symbol == 0 || builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL {
            0
        } else {
            builder.symbol_field(symbol - 1, SY_TARGET)
        };
        let declared = if target == 0 {
            TYPE_NONE
        } else {
            builder.declared_type(target - 1)
        };

        if declared != TYPE_NONE
            && (builder.type_field(declared, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) != 0
        {
            declared
        } else {
            named
        }
    }

    /// Whether a class is, or extends, another, by the bases this file
    /// names.
    fn extends_record(&self, record: u32, base: u32, depth: u32) -> bool {
        if record == base {
            return true;
        }

        if depth == 0
            || record < TYPE_INTRINSIC_COUNT
            || (self.builder.type_field(record, TY_SHAPE) & TYS_CLASS) == 0
        {
            return false;
        }

        let pool = self.builder.type_field(record, TY_DATA0);

        (0..self.builder.pool_count(pool)).any(|i| {
            let named = self.record_of(self.builder.pool_item(pool, i));

            self.extends_record(named, base, depth - 1)
        })
    }

    /// Whether a value of one type is an instance of a class: `FIT_YES`
    /// when it certainly is, `FIT_NO` when it certainly is not,
    /// `FIT_MAYBE` otherwise.
    fn instance_relation(&self, type_id: u32, instance: u32) -> u32 {
        let builder = &self.builder;
        let record = self.record_of(type_id);
        let kind = self.typeof_kind(record, MEMBER_LOOKUP_DEPTH);

        if kind != 0 && kind != TK_OBJECT && kind != TK_FUNCTION {
            return FIT_NO;
        }

        if record < TYPE_INTRINSIC_COUNT {
            return FIT_MAYBE;
        }

        let shape = builder.type_field(record, TY_SHAPE);
        let wanted = builder.type_field(instance, TY_SHAPE);

        // A class of the library: one name, or any array for `Array`.
        if (wanted & TYS_REFERENCE) != 0 {
            if (shape & TYS_REFERENCE) != 0
                && builder.type_field(record, TY_SYMBOL) == builder.type_field(instance, TY_SYMBOL)
            {
                return FIT_YES;
            }

            if (wanted & TYS_ARRAY) != 0 && (shape & (TYS_ARRAY | TYS_TUPLE)) != 0 {
                return FIT_YES;
            }
        } else if self.extends_record(record, instance, MEMBER_LOOKUP_DEPTH) {
            return FIT_YES;
        }

        if !self.lacks_required(record, instance) {
            return FIT_MAYBE;
        }

        // It is no instance as it stands, and the class may still be a
        // kind of it — one that extends it, or has every member it asks
        // for — which the checker narrows to the class.
        if self.lacks_required(instance, record) {
            FIT_NO
        } else {
            FIT_NARROWER
        }
    }

    /// Whether a type certainly lacks a member that a class or an
    /// interface requires, which makes no value of it one of those. The
    /// class or interface is a record of this file, or a reference to a
    /// library name.
    fn lacks_required(&self, type_id: u32, wanted: u32) -> bool {
        let builder = &self.builder;
        let skipped = TMF_OPTIONAL | TMF_INDEX_STRING | TMF_INDEX_NUMBER;

        if (builder.type_field(wanted, TY_SHAPE) & TYS_REFERENCE) == 0 {
            let first = builder.type_field(wanted, TY_MEMBER_FIRST);
            let count = builder.type_field(wanted, TY_MEMBER_COUNT);

            return (0..count).any(|i| {
                (builder.member_field(first + i, TM_FLAGS) & skipped) == 0
                    && self.presence(
                        type_id,
                        builder.string_at(builder.member_field(first + i, TM_NAME)),
                        MEMBER_LOOKUP_DEPTH,
                    ) == MEMBER_ABSENT
            });
        }

        let symbol = builder.type_field(wanted, TY_SYMBOL);
        let Some(library) = self.library else {
            return false;
        };

        if symbol == 0 || builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LIB {
            return false;
        }

        let declared = self.foreign_declared(
            library,
            builder.string_at(builder.symbol_field(symbol - 1, SY_NAME)),
        );

        if declared == TYPE_NONE {
            return false;
        }

        let types = self.sources[library].types;
        let first = types.type_field(declared, TY_MEMBER_FIRST);
        let count = types.type_field(declared, TY_MEMBER_COUNT);

        (0..count).any(|i| {
            (types.member_field(first + i, TM_FLAGS) & skipped) == 0
                && self.presence(
                    type_id,
                    types.string(types.member_field(first + i, TM_NAME)),
                    MEMBER_LOOKUP_DEPTH,
                ) == MEMBER_ABSENT
        })
    }

    /// Whether a type has a member of a name, where that is certain: an
    /// object type written out, a class or an interface of this file
    /// whose every base is one too, and a library type that extends
    /// nothing. `MEMBER_REQUIRED`, `MEMBER_OPTIONAL`, `MEMBER_ABSENT`, or
    /// `MEMBER_UNKNOWN`.
    fn presence(&self, type_id: u32, name: &[u16], depth: u32) -> u32 {
        let builder = &self.builder;
        let record = self.record_of(type_id);

        if record < TYPE_INTRINSIC_COUNT || depth == 0 {
            return MEMBER_UNKNOWN;
        }

        if OBJECT_MEMBER_NAMES
            .iter()
            .any(|known| is_ascii_name(name, known))
        {
            return MEMBER_UNKNOWN;
        }

        let shape = builder.type_field(record, TY_SHAPE);

        if (shape & TYS_REFERENCE) != 0 {
            let symbol = builder.type_field(record, TY_SYMBOL);
            let Some(library) = self.library else {
                return MEMBER_UNKNOWN;
            };

            if symbol == 0 || builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LIB {
                return MEMBER_UNKNOWN;
            }

            let declared = self.foreign_declared(
                library,
                builder.string_at(builder.symbol_field(symbol - 1, SY_NAME)),
            );

            if declared == TYPE_NONE {
                return MEMBER_UNKNOWN;
            }

            let types = self.sources[library].types;

            if let Some(member) = types.member_of(declared, name) {
                return if (types.member_field(member, TM_FLAGS) & TMF_OPTIONAL) != 0 {
                    MEMBER_OPTIONAL
                } else {
                    MEMBER_REQUIRED
                };
            }

            return if types
                .list_items(types.type_field(declared, TY_DATA0))
                .is_empty()
            {
                MEMBER_ABSENT
            } else {
                MEMBER_UNKNOWN
            };
        }

        if builder.type_field(record, TY_FLAGS) != TYF_OBJECT
            || (shape & (TYS_ANONYMOUS | TYS_CLASS | TYS_INTERFACE)) == 0
        {
            return MEMBER_UNKNOWN;
        }

        let name_id = builder.string_id(name);
        let first = builder.type_field(record, TY_MEMBER_FIRST);
        let count = builder.type_field(record, TY_MEMBER_COUNT);
        let mut indexed = false;

        for i in 0..count {
            let flags = builder.member_field(first + i, TM_FLAGS);

            if (flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) != 0 {
                indexed = true;
            } else if i64::from(builder.member_field(first + i, TM_NAME)) == name_id {
                return if (flags & TMF_OPTIONAL) != 0 {
                    MEMBER_OPTIONAL
                } else {
                    MEMBER_REQUIRED
                };
            }
        }

        if indexed || (shape & TYS_INEXACT) != 0 {
            return MEMBER_UNKNOWN;
        }

        // A base may have it; all of them have to be known not to.
        if (shape & TYS_ANONYMOUS) == 0 {
            let pool = builder.type_field(record, TY_DATA0);

            for i in 0..builder.pool_count(pool) {
                let inherited = self.presence(builder.pool_item(pool, i), name, depth - 1);

                if inherited != MEMBER_ABSENT {
                    return inherited;
                }
            }
        }

        MEMBER_ABSENT
    }

    /// Reads `"name" in value`. Where it held, a constituent that
    /// certainly has no such member goes; where it did not, one that
    /// certainly has it, and not as an optional member, goes.
    fn tested_in(&mut self, key: u32, subject: u32) {
        let ast = self.ast;

        if ast.kind(key) != N_LITERAL || ast.field(key, NODE_A) != LIT_STRING {
            return;
        }

        let name = ast.literal_string(key);
        let Some((symbol, type_id)) = self.tested_name(subject) else {
            return;
        };
        let holds = self.narrow_in(type_id, &name, true);
        let fails = self.narrow_in(type_id, &name, false);

        self.when_true = guard(symbol, type_id, holds);
        self.when_false = guard(symbol, type_id, fails);
    }

    /// What `in` leaves of a type, where it held and where it did not.
    fn narrow_in(&mut self, type_id: u32, name: &[u16], holds: bool) -> u32 {
        let parts = self.constituents(self.aliased_type(type_id));
        let dropped = if holds {
            MEMBER_ABSENT
        } else {
            MEMBER_REQUIRED
        };
        let kept: Vec<u32> = parts
            .iter()
            .copied()
            .filter(|&part| self.presence(part, name, MEMBER_LOOKUP_DEPTH) != dropped)
            .collect();

        if kept.len() == parts.len() {
            type_id
        } else if kept.is_empty() {
            // Where none is left, the checker makes a type that has it.
            if holds {
                type_id
            } else {
                TYPE_NEVER
            }
        } else {
            self.union(&kept, 0)
        }
    }

    /// Types `&&`, `||`, or `??`. The right operand of the first two runs
    /// only when the left one held, or did not, so it is typed under what
    /// the left one says; the whole says of names what both operands do
    /// where both are known to have gone one way.
    fn express_logical(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let left_node = ast.field(node, NODE_A);
        let right_node = ast.field(node, NODE_B);
        let operator = ast.field(node, NODE_C);
        let written = self.written_test(left_node);
        let left = self.condition(left_node);
        let mut when_true = std::mem::take(&mut self.when_true);
        let mut when_false = std::mem::take(&mut self.when_false);
        let right: u32;

        // A pattern's context, handed on where the left operand is a tuple.
        if let Some(pattern) = self.logical_patterns.remove(&node) {
            if self.holds_tuple(left) {
                self.spread_context(right_node, pattern);
            }
        }

        // The right operand of `false && x` or `true || x` never runs.
        if (operator == T_AMPAMP && written == TEST_FALSE)
            || (operator == T_PIPEPIPE && written == TEST_TRUE)
        {
            right = self.express_dead(right_node, true);
            when_true.clear();
            when_false.clear();
        } else if operator == T_AMPAMP {
            let mark = self.narrow(&when_true, right_node, right_node);

            right = self.condition(right_node);
            self.narrowed.truncate(mark);

            // False when either was: a name is what either leaves it.
            let either = std::mem::take(&mut self.when_false);

            when_false = self.either_guards(&when_false, &either);
            when_true = self.unwritten(&when_true, right_node);
            when_true.extend_from_slice(&self.when_true);
        } else if operator == T_PIPEPIPE {
            let mark = self.narrow(&when_false, right_node, right_node);

            right = self.condition(right_node);
            self.narrowed.truncate(mark);

            // True when either was.
            let either = std::mem::take(&mut self.when_true);

            when_true = self.either_guards(&when_true, &either);
            when_false = self.unwritten(&when_false, right_node);
            when_false.extend_from_slice(&self.when_false);
        } else {
            right = self.express(right_node);
            when_true.clear();
            when_false.clear();
        }

        self.when_true = when_true;
        self.when_false = when_false;

        if left == TYPE_NONE || right == TYPE_NONE {
            return TYPE_NONE;
        }

        let passed = self.passed_on(left, operator);
        let type_id = self.union(&[passed, right], node);

        self.record(node, type_id);

        type_id
    }

    /// What the left operand of `&&`, `||`, or `??` gives the whole
    /// expression: its value where the right operand did not run. So `??`
    /// passes on no `null` or `undefined`, `||` nothing that is never
    /// true, and `&&` nothing that is never false. A constituent whose
    /// values may go either way stays whole.
    fn passed_on(&mut self, left: u32, operator: u32) -> u32 {
        if operator != T_AMPAMP && operator != T_PIPEPIPE {
            return self.non_nullable(left);
        }

        let holds = operator == T_PIPEPIPE;
        let type_id = self.narrow_truth(left, holds);
        let kind = self.typeof_kind(self.aliased_type(type_id), MEMBER_LOOKUP_DEPTH);

        if (kind & (if holds { TK_FALSY } else { TK_TRUTHY })) != 0 {
            TYPE_NEVER
        } else {
            type_id
        }
    }

    /// What holds of names where one of two tests went a given way, the
    /// second having run only where the first went the other: a name both
    /// say something of is the union of what each leaves it, and a name
    /// only one speaks of is left as it was.
    fn either_guards(&mut self, first: &[u32], second: &[u32]) -> Vec<u32> {
        let mut either: Vec<u32> = Vec::new();

        // Where a list speaks of a name twice, the later is in force.
        for one in first.chunks_exact(2).rev() {
            if either.chunks_exact(2).any(|done| done[0] == one[0]) {
                continue;
            }

            for other in second.chunks_exact(2).rev() {
                if one[0] == other[0] {
                    let joined = self.union(&[one[1], other[1]], 0);

                    either.push(one[0]);
                    either.push(joined);
                    break;
                }
            }
        }

        either
    }

    /// Types an `if` statement, each branch under what the test says of it,
    /// and leaves in `after_if` what holds in the statements after it: when
    /// one branch always leaves — it ends in `return`, `throw`, `break`, or
    /// `continue` — what follows runs only by way of the other.
    fn express_if(&mut self, node: u32) {
        let ast = self.ast;
        let test = ast.field(node, NODE_A);
        let consequent = ast.field(node, NODE_B);
        let alternate = ast.field(node, NODE_C);
        let written = self.written_test(test);

        self.condition(test);

        let when_true = std::mem::take(&mut self.when_true);
        let when_false = std::mem::take(&mut self.when_false);

        self.block_end = Some(Vec::new());
        self.after_if = Vec::new();
        self.branch(&when_true, consequent, written == TEST_FALSE);

        let then_end = self.branch_end(consequent);
        let mut else_end: Option<Vec<u32>> = Some(Vec::new());

        if alternate != 0 {
            self.block_end = Some(Vec::new());
            self.after_if = Vec::new();
            self.branch(&when_false, alternate, written == TEST_TRUE);
            else_end = self.branch_end(alternate);
        }

        let then_leaves = self.leaves(consequent);
        let else_leaves = alternate != 0 && self.leaves(alternate);
        let mut after: Vec<u32> = Vec::new();

        // After the statement, a name is what either branch left it as:
        // the union of the two, where both say something, and what one
        // says, where the other never gets there. A branch written so as
        // never to run counts for nothing, and one that may stop part of
        // the way through leaves nothing said.
        if written == TEST_OPEN
            && !(then_leaves && else_leaves)
            && (then_leaves || then_end.is_some())
            && (else_leaves || else_end.is_some())
        {
            let then_pairs = then_end.clone().unwrap_or_default();
            let else_pairs = else_end.clone().unwrap_or_default();
            let mut keys: Vec<u32> = Vec::new();

            // Where the test ends, since a test may itself write a name.
            let at = ast.end(test);

            for list in [&when_true, &when_false, &then_pairs, &else_pairs] {
                for pair in list.chunks_exact(2) {
                    if !keys.contains(&pair[0]) {
                        keys.push(pair[0]);
                    }
                }
            }

            for &key in &keys {
                let mut first = if then_leaves {
                    END_NEVER
                } else {
                    self.end_type(key, consequent, then_end.as_deref(), &when_true)
                };
                let mut second = END_NEVER;

                if !else_leaves && alternate != 0 {
                    second = self.end_type(key, alternate, else_end.as_deref(), &when_false);
                } else if !else_leaves {
                    second = END_SAME;

                    for pair in when_false.chunks_exact(2) {
                        if pair[0] == key {
                            second = pair[1];
                        }
                    }
                }

                if first == END_OPEN || second == END_OPEN {
                    continue;
                }

                let standing = self.standing_type(key, at);

                if first == END_SAME {
                    first = standing;
                }

                if second == END_SAME {
                    second = standing;
                }

                if first == TYPE_NONE || second == TYPE_NONE {
                    continue;
                }

                let mut joined = if first == END_NEVER { second } else { first };

                if first != END_NEVER && second != END_NEVER {
                    // Whatever joins the type a name was declared with is it.
                    if key < PATH_BASE {
                        let declared = self.builder.symbol_type(key);

                        if first == declared || second == declared {
                            if standing != declared {
                                after.push(key);
                                after.push(declared);
                            }

                            continue;
                        }
                    }

                    joined = self.union(&[first, second], 0);
                }

                // Said again in another order, it is nothing new.
                if !self.same_parts(joined, standing) {
                    after.push(key);
                    after.push(joined);
                }
            }
        }

        self.after_if = after;
    }

    /// Whether one type holds every constituent of another, in any order:
    /// what a join made says nothing new when it leaves out nothing of
    /// what stood before it.
    fn same_parts(&self, a: u32, b: u32) -> bool {
        if a == b {
            return true;
        }

        let first = self.constituents(self.aliased_type(a));
        let second = self.constituents(self.aliased_type(b));

        second.iter().all(|part| first.contains(part))
    }

    /// What held where a branch of a test ended: what its list of
    /// statements left, for a block; what an `if` it is left after itself,
    /// for an `else if`; nothing, for any other statement that runs to
    /// its end. `None` when the branch may stop part of the way through.
    fn branch_end(&mut self, branch: u32) -> Option<Vec<u32>> {
        match self.ast.kind(branch) {
            N_BLOCK_STATEMENT => self.block_end.clone(),
            N_IF_STATEMENT => Some(self.after_if.clone()),
            _ => {
                if self.may_leave(branch) {
                    None
                } else {
                    Some(Vec::new())
                }
            }
        }
    }

    /// What one way out of a test leaves a name as, where the code after
    /// the test is reached: a type, `END_OPEN` for a name the branch wrote
    /// and said nothing of since, or `END_SAME`.
    fn end_type(&mut self, key: u32, branch: u32, ended: Option<&[u32]>, guards: &[u32]) -> u32 {
        if let Some(ended) = ended {
            for pair in ended.chunks_exact(2) {
                if pair[0] == key && pair[1] != TYPE_NONE {
                    return pair[1];
                }
            }
        }

        let start = self.ast.start(branch);
        let end = self.ast.end(branch);

        if self.first_write(key, start, end) != NO_LIMIT {
            return END_OPEN;
        }

        for pair in guards.chunks_exact(2) {
            if pair[0] == key {
                return pair[1];
            }
        }

        END_SAME
    }

    /// What is said of a name where the walk stands, a test's branches
    /// aside: a narrowing in force, or the type the name holds.
    /// `TYPE_NONE` for a path nothing has narrowed.
    fn standing_type(&self, key: u32, at: u32) -> u32 {
        for entry in self.narrowed.chunks_exact(3).rev() {
            if entry[0] == key {
                if entry[1] != TYPE_NONE && at < entry[2] {
                    return entry[1];
                }

                break;
            }
        }

        if key >= PATH_BASE {
            TYPE_NONE
        } else {
            self.builder.symbol_type(key)
        }
    }

    /// Puts guards in force from the statement after one to the end of
    /// its list. With no statement after it, they are in force over
    /// nothing, and are there only to be found where the list ends.
    fn narrow_from(&mut self, guards: &[u32], statement: u32, next: u32, last: u32) {
        if next != last || self.ast.end(statement) < self.ast.start(next) {
            self.narrow(guards, next, last);
        } else if !self.dead {
            for pair in guards.chunks_exact(2) {
                self.narrowed.extend_from_slice(&[pair[0], pair[1], NO_LIMIT]);
            }
        }
    }

    /// What an assignment leaves a name as: the type it is declared with,
    /// less the constituents the value assigned certainly is none of. One
    /// guard for a plain name or a property read of a union type, else
    /// none.
    ///
    /// Nothing is said where the statement writes the target again after
    /// the assignment: that write may be one it only sometimes makes.
    fn assigned(&mut self, node: u32, assigned: u32, declared: u32, statement: u32) -> Vec<u32> {
        let target = self.ast.field(node, NODE_A);
        let mut guards: Vec<u32> = Vec::new();

        if self.ast.kind(target) == N_MEMBER_EXPRESSION {
            if declared != TYPE_NONE {
                if let Some(key) = self.path_key(target) {
                    guards = self.assigned_guard(key, declared, assigned);
                }
            }
        } else if self.ast.kind(target) == N_IDENTIFIER {
            let symbol = self.resolved_symbol(target, RF_VALUE);

            if symbol != -1 {
                guards = self.assigned_to(symbol as u32, assigned);
            }
        }

        if guards.is_empty() {
            return guards;
        }

        let after = self.ast.start(target) + 1;
        let end = self.ast.end(statement);

        if self.first_write(guards[0], after, end) == NO_LIMIT {
            guards
        } else {
            Vec::new()
        }
    }

    /// Whether a link of a chain may be left unevaluated: it, or a link
    /// before it, is written `?.`.
    fn may_stop_short(&self, node: u32) -> bool {
        let ast = self.ast;
        let mut at = node;

        loop {
            let kind = ast.kind(at);

            if kind == N_MEMBER_EXPRESSION || kind == N_CALL_EXPRESSION {
                if (ast.flags(at) & NF_OPTIONAL) != 0 {
                    return true;
                }
            } else if kind != N_TS_NON_NULL_EXPRESSION {
                return false;
            }

            at = ast.field(at, NODE_A);
        }
    }

    /// Finds the assignments a statement certainly makes whenever it runs
    /// to its end, in the order it makes them: one that is the statement,
    /// and one in a part of it that is always evaluated — an operand, an
    /// argument, the object of a property read, a declaration's
    /// initializer — but not in the right operand of `&&`, `||`, or `??`,
    /// a branch of `?:`, what follows a `?.`, or a function.
    fn certain_assignments(&self, node: u32, found: &mut Vec<u32>) {
        let ast = self.ast;

        match ast.kind(node) {
            N_ASSIGNMENT_EXPRESSION => {
                let operator = ast.field(node, NODE_C);

                // `&&=`, `||=`, and `??=` may not evaluate their value.
                if !(T_ASSIGN_AMPAMP..=T_ASSIGN_QQ).contains(&operator) {
                    self.certain_assignments(ast.field(node, NODE_B), found);
                }

                found.push(node);
                return;
            }

            N_LOGICAL_EXPRESSION | N_CONDITIONAL_EXPRESSION => {
                self.certain_assignments(ast.field(node, NODE_A), found);
                return;
            }

            // Past a `?.`, the rest of a chain may not be evaluated.
            N_MEMBER_EXPRESSION | N_CALL_EXPRESSION => {
                if self.may_stop_short(node) {
                    self.certain_assignments(ast.field(node, NODE_A), found);
                    return;
                }
            }

            N_EXPRESSION_STATEMENT
            | N_VARIABLE_DECLARATION
            | N_VARIABLE_DECLARATOR
            | N_SEQUENCE_EXPRESSION
            | N_BINARY_EXPRESSION
            | N_UNARY_EXPRESSION
            | N_UPDATE_EXPRESSION
            | N_AWAIT_EXPRESSION
            | N_SPREAD_ELEMENT
            | N_CHAIN_EXPRESSION
            | N_NEW_EXPRESSION
            | N_ARRAY_EXPRESSION
            | N_OBJECT_EXPRESSION
            | N_PROPERTY
            | N_TEMPLATE_LITERAL
            | N_TAGGED_TEMPLATE_EXPRESSION
            | N_TS_AS_EXPRESSION
            | N_TS_NON_NULL_EXPRESSION
            | N_TS_SATISFIES_EXPRESSION
            | N_TS_TYPE_ASSERTION => {}

            _ => return,
        }

        for child in self.child_nodes(node) {
            self.certain_assignments(child, found);
        }
    }

    /// `assigned()`, for a name by its scope symbol.
    fn assigned_to(&mut self, symbol: u32, assigned: u32) -> Vec<u32> {
        if !self.note_writes(symbol) {
            return Vec::new();
        }

        let declared = self.builder.symbol_type(symbol);

        self.assigned_guard(symbol, declared, assigned)
    }

    /// The guard an assignment makes: what is assigned to, as the type it
    /// is declared with less what the value certainly is none of.
    fn assigned_guard(&mut self, key: u32, declared: u32, assigned: u32) -> Vec<u32> {
        if declared == TYPE_NONE
            || assigned == TYPE_NONE
            || assigned == TYPE_ANY
            || assigned == TYPE_UNKNOWN
        {
            return Vec::new();
        }

        // A `boolean` is `true | false`, and is the one assigned.
        if self.aliased_type(declared) == TYPE_BOOLEAN
            && (assigned == TYPE_TRUE || assigned == TYPE_FALSE)
        {
            return vec![key, assigned];
        }

        let parts = self.constituents(self.aliased_type(declared));
        let values: Vec<u32> = self
            .constituents(self.aliased_type(assigned))
            .into_iter()
            .map(|part| self.aliased_type(part))
            .collect();
        let mut kept: Vec<u32> = Vec::new();

        if parts.len() < 2 {
            return Vec::new();
        }

        for &written in &parts {
            let part = self.aliased_type(written);
            let mut fits = false;

            for &value in &values {
                if self.asserted_fit(value, part) != FIT_NO {
                    fits = true;
                    break;
                }
            }

            if fits {
                kept.push(written);
            }
        }

        if kept.is_empty() || kept.len() == parts.len() {
            Vec::new()
        } else {
            let narrowed = self.union(&kept, 0);

            vec![key, narrowed]
        }
    }

    /// Whether a loop's body holds a `break` at all, which may be a way
    /// out of the loop that its test did not fail on.
    fn holds_break(&self, node: u32) -> bool {
        self.ast.kind(node) == N_BREAK_STATEMENT
            || self
                .child_nodes(node)
                .into_iter()
                .any(|child| self.holds_break(child))
    }

    /// Types a `switch`. A clause entered only by its own `case` runs
    /// where what is switched on equals that case's value, and the
    /// `default` clause where it equals none of them; clauses with nothing
    /// between them share the union of theirs. A clause the one before may
    /// run on into is typed with nothing said.
    fn express_switch(&mut self, node: u32) {
        let ast = self.ast;
        let subject = ast.field(node, NODE_A);
        let cases = ast.field(node, NODE_B);
        let count = ast.raw_list_size(cases);
        let mark = self.narrowed.len();
        let mut entered: Vec<Vec<u32>> = Vec::new();
        let mut otherwise: Vec<u32> = Vec::new();

        let switched = self.express(subject);

        // `switch (typeof x)`: each case is `typeof x === "…"`.
        let kinds =
            ast.kind(subject) == N_UNARY_EXPRESSION && ast.field(subject, NODE_B) == T_TYPEOF;

        // `switch (true)`: each case is a condition that held.
        let truths = ast.kind(subject) == N_LITERAL && switched == TYPE_TRUE;

        // Each case's value in turn, where none before it was the one.
        for i in 0..count {
            let test = ast.field(ast.raw_list_item(cases, i), NODE_A);
            let unit = if test == 0 || kinds || truths {
                TYPE_NONE
            } else {
                self.unit_of(test)
            };

            self.when_true = Vec::new();
            self.when_false = Vec::new();

            if unit != TYPE_NONE {
                self.unit_guards(subject, unit, true);
            } else if kinds && test != 0 {
                self.compared(subject, test, T_EQ_EQ_EQ);
            } else if truths && test != 0 {
                // Typed here, where every case before it has failed.
                self.condition(test);
                self.tested_cases.insert(test);
            }

            // None before it was the one, and this one is.
            let mut own = otherwise.clone();

            own.extend_from_slice(&self.when_true);
            entered.push(own);

            if !self.when_false.is_empty() {
                let fails = std::mem::take(&mut self.when_false);

                otherwise.extend_from_slice(&fails);
                self.narrow(&fails, node, node);
            }
        }

        self.narrowed.truncate(mark);

        // What holds where the clause before runs on into the next: what
        // it was entered with, less the names it writes. A clause may say
        // more of a name by its end, never less, so what it was entered
        // with still holds there. `None` where the clause before leaves.
        let mut flowing: Option<Vec<u32>> = None;

        for i in 0..count {
            let clause = ast.raw_list_item(cases, i);
            let list = ast.field(clause, NODE_B);
            let size = ast.raw_list_size(list);
            let mut guards = if ast.field(clause, NODE_A) == 0 {
                otherwise.clone()
            } else {
                entered[i as usize].clone()
            };

            // Reached from the clause before, or by its own case.
            if let Some(flowing) = &flowing {
                guards = self.either_guards(flowing, &guards);
            }

            if size == 0 {
                flowing = Some(guards);
                self.express(clause);
                continue;
            }

            self.branch(&guards, clause, false);

            if self.leaves(ast.raw_list_item(list, size - 1)) {
                flowing = None;
                continue;
            }

            let start = ast.start(clause);
            let end = ast.end(clause);
            let mut carried: Vec<u32> = Vec::new();

            for pair in guards.chunks_exact(2) {
                if self.first_write(pair[0], start, end) == NO_LIMIT {
                    carried.push(pair[0]);
                    carried.push(pair[1]);
                }
            }

            flowing = Some(carried);
        }
    }

    /// Whether a statement never runs to its end: it is a jump, or a block
    /// whose last statement is one.
    fn leaves(&self, node: u32) -> bool {
        let ast = self.ast;
        let mut statement = node;

        loop {
            match ast.kind(statement) {
                N_RETURN_STATEMENT | N_THROW_STATEMENT | N_BREAK_STATEMENT
                | N_CONTINUE_STATEMENT => return true,

                N_BLOCK_STATEMENT => {
                    let list = ast.field(statement, NODE_A);
                    let size = ast.raw_list_size(list);

                    if size == 0 {
                        return false;
                    }

                    statement = ast.raw_list_item(list, size - 1);
                }

                _ => return false,
            }
        }
    }

    /// Types one branch of a test under what the test says of it; `dead`
    /// when the test is written so that the branch never runs.
    fn branch(&mut self, guards: &[u32], node: u32, dead: bool) -> u32 {
        if dead {
            return self.express_dead(node, true);
        }

        let mark = self.narrow(guards, node, node);
        let type_id = self.express(node);

        self.narrowed.truncate(mark);

        type_id
    }

    /// Types code that may never run, with nothing narrowed in it: the
    /// node itself when `whole`, and its children only otherwise.
    fn express_dead(&mut self, node: u32, whole: bool) -> u32 {
        let narrowed = std::mem::take(&mut self.narrowed);
        let dead = self.dead;
        let mut type_id = TYPE_NONE;

        self.dead = true;

        if whole {
            type_id = self.express(node);
        } else {
            self.express_children(node);
        }

        self.narrowed = narrowed;
        self.dead = dead;

        type_id
    }

    /// Whether a test is written as `true` or `false`. The checker reads
    /// one that is as settled, and the branch it rules out as code that
    /// never runs.
    fn written_test(&self, node: u32) -> u32 {
        let ast = self.ast;

        if node == 0 || ast.kind(node) != N_LITERAL || ast.field(node, NODE_A) != LIT_BOOLEAN {
            return TEST_OPEN;
        }

        // `true` is four characters long; `false` is five.
        if ast.end(node) - ast.start(node) == 4 {
            TEST_TRUE
        } else {
            TEST_FALSE
        }
    }

    /// Types a list of statements in order. An `if` among them that leaves
    /// narrows the statements after it, to the end of the list, and nothing
    /// is narrowed in the statements after one that may not run to its end.
    fn express_statements(&mut self, list: u32, last: u32) {
        let ast = self.ast;
        let size = ast.raw_list_size(list);
        let mark = self.narrowed.len();
        let dead = self.dead;
        let mut outer: Option<Vec<u32>> = None;

        let mut open = true;
        let top = last == ast.root;

        for i in 0..size {
            let statement = ast.raw_list_item(list, i);
            let kind = ast.kind(statement);
            let base = self.assignments.len();

            if top {
                self.top_start = ast.start(statement);
            }

            if kind == N_IF_STATEMENT
                || kind == N_WHILE_STATEMENT
                || kind == N_DO_WHILE_STATEMENT
                || kind == N_FOR_STATEMENT
            {
                // A test, and what it leaves of names in what follows it.
                self.after_if = Vec::new();
                self.express(statement);

                if i + 1 < size {
                    let after = self.after_if.clone();

                    self.narrow(&after, ast.raw_list_item(list, i + 1), last);
                }
            } else {
                self.initialized.clear();
                self.express(statement);

                // A call that asserts narrows what follows it.
                let written = if kind == N_EXPRESSION_STATEMENT {
                    ast.field(statement, NODE_A)
                } else {
                    0
                };

                // What follows the statement, to the end of the list; with
                // nothing after it, the statement itself, so that what it
                // says still holds where the list ends.
                let next = if i + 1 < size {
                    ast.raw_list_item(list, i + 1)
                } else {
                    last
                };

                // A name is what it was just assigned, by each assignment
                // the statement certainly makes, in the order it makes them.
                if base != self.assignments.len()
                    && (kind == N_EXPRESSION_STATEMENT || kind == N_VARIABLE_DECLARATION)
                {
                    let mut certain: Vec<u32> = Vec::new();

                    self.certain_assignments(statement, &mut certain);

                    for &made in &certain {
                        let found = self.assignments[base..]
                            .chunks_exact(3)
                            .find(|entry| entry[0] == made)
                            .map(|entry| (entry[1], entry[2]));

                        if let Some((assigned, declared)) = found {
                            let after = self.assigned(made, assigned, declared, statement);

                            self.narrow_from(&after, statement, next, last);
                        }
                    }
                }

                if written != 0
                    && ast.kind(written) == N_CALL_EXPRESSION
                    && self.tested_call(written, true)
                {
                    let after = std::mem::take(&mut self.when_true);

                    self.narrow_from(&after, statement, next, last);
                } else if kind == N_VARIABLE_DECLARATION {
                    let initialized = self.initialized.clone();

                    for pair in initialized.chunks_exact(2) {
                        let after = self.assigned_to(pair[0], pair[1]);

                        self.narrow_from(&after, statement, next, last);
                    }
                }
            }

            self.assignments.truncate(base);

            if i + 1 < size && !self.dead && self.may_leave(statement) {
                outer = Some(std::mem::take(&mut self.narrowed));
                self.dead = true;
                open = false;
            }
        }

        // What holds where the list ends, for the test it may be a branch
        // of: the last thing said of each name in it that no write has
        // ended since.
        let mut ended: Option<Vec<u32>> = None;

        if open && !self.dead {
            let end = ast.end(last);
            let mut pairs: Vec<u32> = Vec::new();
            let mut at = self.narrowed.len();

            while at >= mark + 3 {
                at -= 3;

                let key = self.narrowed[at];

                if !pairs.chunks_exact(2).any(|pair| pair[0] == key) {
                    pairs.push(key);
                    pairs.push(if self.narrowed[at + 2] >= end {
                        self.narrowed[at + 1]
                    } else {
                        TYPE_NONE
                    });
                }
            }

            ended = Some(pairs);
        }

        if let Some(narrowed) = outer {
            self.narrowed = narrowed;
        }

        self.narrowed.truncate(mark);
        self.dead = dead;
        self.block_end = ended;
    }

    /// Whether a statement may be one the checker reads as never running
    /// to its end, which makes what follows it code that never runs. The
    /// answer errs toward `true`: it is `false` only where the statement
    /// certainly can end.
    fn may_leave(&self, node: u32) -> bool {
        let ast = self.ast;

        match ast.kind(node) {
            N_RETURN_STATEMENT | N_THROW_STATEMENT | N_BREAK_STATEMENT
            | N_CONTINUE_STATEMENT => true,

            N_EXPRESSION_STATEMENT => self.never_calls.contains(&node),

            N_BLOCK_STATEMENT => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                (0..size).any(|i| self.may_leave(ast.raw_list_item(list, i)))
            }

            // Both branches leave, or the one a written test leaves open.
            N_IF_STATEMENT => {
                let alternate = ast.field(node, NODE_C);
                let first = self.may_leave(ast.field(node, NODE_B));
                let second = alternate != 0 && self.may_leave(alternate);

                (first && second)
                    || ((first || second)
                        && self.written_test(ast.field(node, NODE_A)) != TEST_OPEN)
            }

            // A loop with no test to fail ends only by a `break`.
            N_WHILE_STATEMENT => {
                self.written_test(ast.field(node, NODE_A)) == TEST_TRUE
                    && !self.breaks(ast.field(node, NODE_B))
            }

            N_FOR_STATEMENT => {
                let test = ast.field(node, NODE_B);

                (test == 0 || self.written_test(test) == TEST_TRUE)
                    && !self.breaks(ast.field(node, NODE_D))
            }

            N_DO_WHILE_STATEMENT => {
                let body = ast.field(node, NODE_A);

                self.may_leave(body)
                    || (self.written_test(ast.field(node, NODE_B)) == TEST_TRUE
                        && !self.breaks(body))
            }

            N_LABELED_STATEMENT | N_WITH_STATEMENT => self.may_leave(ast.field(node, NODE_B)),

            N_TRY_STATEMENT => {
                let handler = ast.field(node, NODE_B);
                let finalizer = ast.field(node, NODE_C);

                self.may_leave(ast.field(node, NODE_A))
                    || (handler != 0 && self.may_leave(ast.field(handler, NODE_B)))
                    || (finalizer != 0 && self.may_leave(finalizer))
            }

            // Every way through ends at the last statement of the last case.
            N_SWITCH_STATEMENT => {
                let cases = ast.field(node, NODE_B);
                let count = ast.raw_list_size(cases);

                if count == 0 {
                    return false;
                }

                let list = ast.field(ast.raw_list_item(cases, count - 1), NODE_B);
                let size = ast.raw_list_size(list);

                if size == 0 {
                    return false;
                }

                // A `break` there only ends the `switch`.
                let end = ast.raw_list_item(list, size - 1);

                (ast.kind(end) != N_BREAK_STATEMENT || ast.field(end, NODE_A) != 0)
                    && self.may_leave(end)
            }

            _ => false,
        }
    }

    /// Whether a loop's body certainly holds a `break` that ends the loop
    /// and can be reached: one with no label, outside any loop or `switch`
    /// of its own, and not after a statement that may not run to its end.
    fn breaks(&self, node: u32) -> bool {
        let ast = self.ast;

        match ast.kind(node) {
            N_BREAK_STATEMENT => ast.field(node, NODE_A) == 0,

            N_BLOCK_STATEMENT => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let statement = ast.raw_list_item(list, i);

                    if self.breaks(statement) {
                        return true;
                    }

                    if self.may_leave(statement) {
                        return false;
                    }
                }

                false
            }

            N_IF_STATEMENT => {
                let alternate = ast.field(node, NODE_C);

                self.written_test(ast.field(node, NODE_A)) == TEST_OPEN
                    && (self.breaks(ast.field(node, NODE_B))
                        || (alternate != 0 && self.breaks(alternate)))
            }

            _ => false,
        }
    }

    /// Puts guards in force over a stretch of code, from the start of one
    /// node to the end of another, and returns the length to cut
    /// `narrowed` back to when the stretch ends.
    fn narrow(&mut self, guards: &[u32], first: u32, last: u32) -> usize {
        let mark = self.narrowed.len();

        if !guards.is_empty() && !self.dead {
            let start = self.ast.start(first);
            let end = self.ast.end(last);

            for pair in guards.chunks_exact(2) {
                let limit = self.first_write(pair[0], start, end);

                self.narrowed.extend_from_slice(&[pair[0], pair[1], limit]);
            }
        }

        mark
    }

    /// Withholds, for the length of a loop, the narrowing of every name the
    /// loop writes, and returns the length to cut `narrowed` back to when
    /// the loop ends.
    fn withhold(&mut self, node: u32) -> usize {
        let mark = self.narrowed.len();

        if mark != 0 {
            let start = self.ast.start(node);
            let end = self.ast.end(node);

            for i in (0..mark).step_by(3) {
                let symbol = self.narrowed[i];

                if self.narrowed[i + 1] != TYPE_NONE
                    && self.first_write(symbol, start, end) != NO_LIMIT
                {
                    self.narrowed.extend_from_slice(&[symbol, TYPE_NONE, 0]);
                }
            }
        }

        mark
    }

    /// The narrowings a function expression keeps from the code around it:
    /// those of the names nothing ever writes.
    fn constant_narrowings(&self, narrowed: &[u32], arrow: bool) -> Vec<u32> {
        let mut kept = Vec::new();

        for entry in narrowed.chunks_exact(3) {
            if entry[1] == TYPE_NONE {
                continue;
            }

            // A property may be written by the time the function runs; an
            // arrow function's `this` is the one around it.
            let keeps = if entry[0] < PATH_BASE {
                self.is_constant(entry[0])
            } else {
                arrow && self.this_keys.contains(&entry[0])
            };

            if keeps {
                kept.extend_from_slice(&[entry[0], entry[1], NO_LIMIT]);
            }
        }

        kept
    }

    /// The text `this` is keyed by where the walk stands.
    fn this_text(&self) -> Vec<u16> {
        format!("this:{}", self.this_type).encode_utf16().collect()
    }

    /// The key `this` is narrowed by where the walk stands, made on first
    /// asking. It is kept with the paths, as one that starts at `this` and
    /// goes nowhere, so nothing ever writes it.
    fn this_key(&mut self) -> u32 {
        let text = self.this_text();

        if let Some(&index) = self.path_ids.get(&text) {
            return PATH_BASE + index;
        }

        let index = self.path_roots.len() as u32;

        self.path_ids.insert(text.clone(), index);
        self.path_roots.push(-1);
        self.path_prefixes.push(vec![text]);
        self.path_writes.push(None);
        self.this_keys.insert(PATH_BASE + index);

        PATH_BASE + index
    }

    /// The type a test left `this` with, where one in force covers a
    /// read; `TYPE_NONE` when no narrowing covers it.
    fn held_this(&self, node: u32) -> u32 {
        if self.this_keys.is_empty() {
            return TYPE_NONE;
        }

        let Some(&index) = self.path_ids.get(&self.this_text()) else {
            return TYPE_NONE;
        };

        for entry in self.narrowed.chunks_exact(3).rev() {
            if entry[0] == PATH_BASE + index {
                return if entry[1] != TYPE_NONE && self.ast.start(node) < entry[2] {
                    entry[1]
                } else {
                    TYPE_NONE
                };
            }
        }

        TYPE_NONE
    }

    /// Whether a name holds one value for as long as it lives: a `const`,
    /// or a parameter nothing assigns. The checker keeps the narrowing of
    /// such a name inside a function expression.
    fn is_constant(&self, symbol: u32) -> bool {
        if scope_symbol_field(self.scope_words, symbol, V_WRITE_COUNT) != 0 {
            return false;
        }

        let defs_pool = scope_symbol_field(self.scope_words, symbol, V_DEFINITIONS);

        if scope_list_count(self.scope_words, defs_pool) != 1 {
            return false;
        }

        let def = scope_list_item(self.scope_words, defs_pool, 0);
        let code = scope_definition_field(self.scope_words, def, D_TYPE);

        if code == DEF_CODE_PARAMETER {
            return true;
        }

        let parent = scope_definition_field(self.scope_words, def, D_PARENT);

        code == DEF_CODE_VARIABLE
            && parent != 0
            && (self.ast.flags(self.node_at(parent)) & DECL_MASK) >> DECL_SHIFT == DECL_CONST
    }

    /// Works out where a name is written, once, and says whether it may be
    /// narrowed at all: a name a closure writes may not.
    fn note_writes(&mut self, symbol: u32) -> bool {
        if let Some(writes) = self.writes.get(&symbol) {
            return writes.is_some();
        }

        let pool = scope_symbol_field(self.scope_words, symbol, V_REFERENCES);
        let count = scope_list_count(self.scope_words, pool);
        let mut writes = Some(Vec::new());

        for i in 0..count {
            let reference = scope_list_item(self.scope_words, pool, i);
            let flags = self.reference_field(reference, R_FLAGS);

            if (flags & RF_WRITE) == 0 {
                continue;
            }

            // An initializer is in the name's own function, wherever it is.
            if (flags & (RF_CAPTURED | RF_INIT)) == RF_CAPTURED {
                writes = None;
                break;
            }

            let ident = self.node_at(self.reference_field(reference, R_IDENTIFIER));

            if let Some(list) = writes.as_mut() {
                list.push(self.ast.start(ident));
            }
        }

        if let Some(list) = writes.as_mut() {
            list.sort_unstable();
        }

        let found = writes.is_some();

        self.writes.insert(symbol, writes);

        found
    }

    /// Where the first write to a name inside a stretch of code is,
    /// `NO_LIMIT` when nothing in it writes the name.
    fn first_write(&mut self, symbol: u32, start: u32, end: u32) -> u32 {
        if symbol >= PATH_BASE {
            return self.first_path_write((symbol - PATH_BASE) as usize, start, end);
        }

        // A name a closure writes is never narrowed, and never asked about.
        self.note_writes(symbol);

        if let Some(Some(writes)) = self.writes.get(&symbol) {
            for &write in writes {
                if write >= end {
                    break;
                }

                if write >= start {
                    return write;
                }
            }
        }

        NO_LIMIT
    }

    /// The symbol a tested name may be narrowed through, `-1` when the name
    /// has no type or a closure writes it.
    fn guarded(&mut self, node: u32, type_id: u32) -> i64 {
        if type_id == TYPE_NONE {
            return -1;
        }

        let symbol = self.resolved_symbol(node, RF_VALUE);

        if symbol != -1 && self.note_writes(symbol as u32) {
            symbol
        } else {
            -1
        }
    }

    /// Reads one side of an equality as the thing tested and the other as
    /// what it is tested against: a name against `null` or `undefined`, or
    /// `typeof` of a name against a string. Sets `when_true` and
    /// `when_false` when it is one of those, and says whether it was.
    fn compared(&mut self, subject: u32, other: u32, operator: u32) -> bool {
        let ast = self.ast;
        let mut name = subject;
        let mut mask: u32;

        if ast.kind(subject) == N_UNARY_EXPRESSION && ast.field(subject, NODE_B) == T_TYPEOF {
            if ast.kind(other) != N_LITERAL || ast.field(other, NODE_A) != LIT_STRING {
                return false;
            }

            name = ast.field(subject, NODE_A);
            mask = typeof_mask(&ast.literal_string(other));
        } else {
            // `==` and `!=` take `null` and `undefined` for each other.
            let loose = operator == T_EQ_EQ || operator == T_NOT_EQ;

            if ast.kind(other) == N_LITERAL {
                if ast.field(other, NODE_A) != LIT_NULL {
                    return false;
                }

                mask = TK_NULL;
            } else if ast.kind(other) == N_IDENTIFIER
                && self.is_unresolved(other)
                && is_ascii_name(&ast.name(other), "undefined")
            {
                mask = TK_UNDEFINED;
            } else {
                return false;
            }

            if loose {
                mask = TK_NULL | TK_UNDEFINED;
            }
        }

        name = self.unchained(name);

        if mask != 0 && ast.kind(name) == N_CALL_EXPRESSION {
            return self.tested_presence(
                name,
                TEST_KINDS,
                mask,
                operator == T_EQ_EQ || operator == T_EQ_EQ_EQ,
            );
        }

        if mask != 0 && ast.kind(name) == N_MEMBER_EXPRESSION {
            return self.tested_member(
                name,
                TEST_KINDS,
                mask,
                operator == T_EQ_EQ || operator == T_EQ_EQ_EQ,
            );
        }

        if mask == 0
            || (ast.kind(name) != N_IDENTIFIER
                && ast.kind(name) != N_THIS_EXPRESSION
                && ast.kind(name) != N_ASSIGNMENT_EXPRESSION)
        {
            return false;
        }

        let Some((symbol, type_id)) = self.tested_name(name) else {
            return false;
        };
        let equal_type = self.narrow_kinds(type_id, mask, true);
        let unequal_type = self.narrow_kinds(type_id, mask, false);
        let equal = guard(symbol, type_id, equal_type);
        let unequal = guard(symbol, type_id, unequal_type);

        if operator == T_EQ_EQ || operator == T_EQ_EQ_EQ {
            self.when_true = equal;
            self.when_false = unequal;
        } else {
            self.when_true = unequal;
            self.when_false = equal;
        }

        true
    }

    /// Whether a type is one value: a literal, `true` or `false`, or a
    /// member of an enum.
    fn is_unit(&self, type_id: u32) -> bool {
        if type_id == TYPE_TRUE || type_id == TYPE_FALSE {
            return true;
        }

        if type_id < TYPE_INTRINSIC_COUNT {
            return false;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        (flags & (TYF_UNION | TYF_TEMPLATE_LITERAL)) == 0
            && (flags & (TYF_LITERAL | TYF_ENUM_LITERAL)) != 0
    }

    /// The one value an expression is, where the program says so by how
    /// it is written: a literal, a name declared `const` with a literal
    /// type, or a member of an enum. `TYPE_NONE` for any other expression.
    fn unit_of(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let mut type_id = TYPE_NONE;

        match ast.kind(node) {
            N_LITERAL => {
                let subtype = ast.field(node, NODE_A);

                if subtype == LIT_STRING
                    || subtype == LIT_NUMBER
                    || subtype == LIT_BIGINT
                    || subtype == LIT_BOOLEAN
                {
                    type_id = self.literal_value_type(node);
                }
            }

            N_IDENTIFIER => {
                let symbol = self.resolved_symbol(node, RF_VALUE);

                if symbol != -1 && self.is_constant(symbol as u32) {
                    type_id = self.builder.symbol_type(symbol as u32);
                }
            }

            N_MEMBER_EXPRESSION => {
                let object = ast.field(node, NODE_A);
                let property = ast.field(node, NODE_B);

                if (ast.flags(node) & NF_COMPUTED) == 0
                    && ast.kind(object) == N_IDENTIFIER
                    && ast.kind(property) == N_IDENTIFIER
                {
                    let symbol = self.resolved_symbol(object, RF_VALUE);

                    if symbol != -1 {
                        type_id = self.enum_member_type(symbol as u32, property);
                    }
                }
            }

            _ => {}
        }

        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        let named = self.aliased_type(type_id);

        if self.is_unit(named) {
            named
        } else {
            TYPE_NONE
        }
    }

    /// Reads one side of `===` or `!==` as a name and the other as one
    /// value it is compared with. Sets `when_true` and `when_false` when
    /// it is that, and says whether it was.
    fn compared_unit(&mut self, tested: u32, other: u32, operator: u32) -> bool {
        if operator != T_EQ_EQ_EQ && operator != T_NOT_EQ_EQ {
            return false;
        }

        let subject = self.unchained(tested);

        if self.ast.kind(subject) == N_CALL_EXPRESSION {
            let value = self.unit_of(other);

            return value != TYPE_NONE
                && self.tested_presence(subject, TEST_UNIT, value, operator == T_EQ_EQ_EQ);
        }

        if self.ast.kind(subject) == N_MEMBER_EXPRESSION {
            let value = self.unit_of(other);

            return value != TYPE_NONE
                && self.tested_member(subject, TEST_UNIT, value, operator == T_EQ_EQ_EQ);
        }

        if self.ast.kind(subject) != N_IDENTIFIER
            && self.ast.kind(subject) != N_THIS_EXPRESSION
            && self.ast.kind(subject) != N_ASSIGNMENT_EXPRESSION
        {
            return false;
        }

        let unit = self.unit_of(other);

        if unit == TYPE_NONE {
            return false;
        }

        self.unit_guards(subject, unit, operator == T_EQ_EQ_EQ)
    }

    /// Sets `when_true` and `when_false` for a name or a property read
    /// compared with one value. `holds` is whether the comparison holding
    /// means they are equal. Says whether the comparison was read.
    fn unit_guards(&mut self, tested: u32, unit: u32, holds: bool) -> bool {
        let subject = self.unchained(tested);
        let kind = self.ast.kind(subject);

        if kind == N_MEMBER_EXPRESSION {
            return self.tested_member(subject, TEST_UNIT, unit, holds);
        }

        if kind != N_IDENTIFIER && kind != N_THIS_EXPRESSION && kind != N_ASSIGNMENT_EXPRESSION {
            return false;
        }

        let Some((symbol, type_id)) = self.tested_name(subject) else {
            return false;
        };
        let equal_type = self.narrow_unit(type_id, unit, true);
        let unequal_type = self.narrow_unit(type_id, unit, false);
        let equal = guard(symbol, type_id, equal_type);
        let unequal = guard(symbol, type_id, unequal_type);

        if holds {
            self.when_true = equal;
            self.when_false = unequal;
        } else {
            self.when_true = unequal;
            self.when_false = equal;
        }

        true
    }

    /// Reads a call through a type predicate as a test of the argument the
    /// predicate is about: `isString(x)`, and as a statement,
    /// `assertString(x)`. Sets `when_true` and `when_false`. `asserting`
    /// reads an `asserts` predicate, which a statement is, rather than one
    /// a test is. Says whether the call was read.
    fn tested_call(&mut self, call: u32, asserting: bool) -> bool {
        let ast = self.ast;
        let predicate = self.called_predicate;

        if self.called_node != call
            || predicate == TYPE_NONE
            || ((self.builder.type_field(predicate, TY_FLAGS) & TYF_VOID) != 0) != asserting
        {
            return false;
        }

        let position = self.builder.type_field(predicate, TY_DATA0);
        let subject = if position == 0 {
            // `this is T`: about what the method is called on.
            let callee = ast.field(call, NODE_A);

            if ast.kind(callee) != N_MEMBER_EXPRESSION {
                return false;
            }

            ast.field(callee, NODE_A)
        } else {
            let skipped = if self.called_this { 2 } else { 1 };
            let args = ast.field(call, NODE_B);

            if position < skipped || position - skipped >= ast.raw_list_size(args) {
                return false;
            }

            let at = position - skipped;

            if (0..at).any(|i| ast.kind(ast.raw_list_item(args, i)) == N_SPREAD_ELEMENT) {
                return false;
            }

            ast.raw_list_item(args, at)
        };

        let asserted = self.builder.type_field(predicate, TY_DATA1);

        self.when_true = Vec::new();
        self.when_false = Vec::new();

        let Some((symbol, type_id)) = self.tested_name(subject) else {
            return false;
        };
        let (holds, fails) = if asserted == TYPE_NONE {
            (
                self.narrow_truth(type_id, true),
                self.narrow_truth(type_id, false),
            )
        } else {
            (
                self.narrow_to(type_id, asserted, true),
                self.narrow_to(type_id, asserted, false),
            )
        };

        self.when_true = guard(symbol, type_id, holds);
        self.when_false = guard(symbol, type_id, fails);

        !self.when_true.is_empty() || !self.when_false.is_empty()
    }

    /// What a type predicate leaves of a type. Where it held, a
    /// constituent that is the type asserted, or one value of it, stays;
    /// a wider one becomes the type asserted, where that is one value of
    /// it; and one that certainly shares no value with it goes. Where it
    /// did not, a constituent that certainly is the type asserted goes.
    /// `unknown` and `any` become the type asserted where it held.
    fn narrow_to(&mut self, type_id: u32, asserted: u32, holds: bool) -> u32 {
        let whole = self.aliased_type(type_id);

        if whole == TYPE_UNKNOWN || whole == TYPE_ANY {
            return if holds { asserted } else { type_id };
        }

        let parts = self.constituents(whole);
        let wanted: Vec<u32> = self
            .constituents(self.aliased_type(asserted))
            .into_iter()
            .map(|part| self.aliased_type(part))
            .collect();
        let mut kept: Vec<u32> = Vec::new();
        let mut changed = false;

        for &written in &parts {
            let part = self.aliased_type(written);
            let mut narrower: Vec<u32> = Vec::new();
            let mut fit = FIT_NO;

            for &one in &wanted {
                if fit == FIT_YES {
                    break;
                }

                let found = self.asserted_fit(part, one);

                if found == FIT_NARROWER {
                    narrower.push(one);
                    fit = FIT_MAYBE;
                } else if found != FIT_NO {
                    fit = found;
                }
            }

            if !holds {
                if fit == FIT_YES {
                    changed = true;
                } else {
                    kept.push(written);
                }
            } else if fit == FIT_NO {
                changed = true;
            } else if fit != FIT_YES && !narrower.is_empty() {
                kept.extend_from_slice(&narrower);
                changed = true;
            } else {
                kept.push(written);
            }
        }

        if !changed {
            return type_id;
        }

        if kept.is_empty() {
            // Where none is left, the checker makes a type of both.
            if holds {
                type_id
            } else {
                TYPE_NEVER
            }
        } else {
            self.union(&kept, 0)
        }
    }

    /// How a type stands to one a predicate asserts, neither a union:
    /// `FIT_YES` when every value of the first is one of the second,
    /// `FIT_NARROWER` when the second is one value of the first, `FIT_NO`
    /// when they certainly share no value, and `FIT_MAYBE` otherwise.
    fn asserted_fit(&mut self, part: u32, wanted: u32) -> u32 {
        if part == wanted
            || wanted == TYPE_UNKNOWN
            || wanted == TYPE_ANY
            || self.same_type(part, wanted, MEMBER_LOOKUP_DEPTH)
            || (self.is_unit(part) && self.wide_of(part) == wanted)
        {
            return FIT_YES;
        }

        if self.is_unit(wanted) && self.wide_of(wanted) == part {
            return FIT_NARROWER;
        }

        if wanted < TYPE_INTRINSIC_COUNT || part < TYPE_INTRINSIC_COUNT {
            return if self.comparable(part, wanted) {
                FIT_MAYBE
            } else {
                FIT_NO
            };
        }

        let shape = self.builder.type_field(wanted, TY_SHAPE);

        // An array of anything takes every array.
        if (shape & TYS_ARRAY) != 0
            && self
                .builder
                .pool_item(self.builder.type_field(wanted, TY_DATA0), 0)
                == TYPE_ANY
            && (self.builder.type_field(part, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE)) != 0
        {
            return FIT_YES;
        }

        if !self.comparable(part, wanted) {
            return FIT_NO;
        }

        // A class or an interface: an instance, or certainly not one.
        let record = self.record_of(wanted);
        let named = (self.builder.type_field(record, TY_SHAPE) & (TYS_CLASS | TYS_INTERFACE)) != 0
            || (shape & (TYS_REFERENCE | TYS_ARRAY)) == TYS_REFERENCE;

        if named && self.builder.type_field(wanted, TY_FLAGS) == TYF_OBJECT {
            self.instance_relation(part, record)
        } else {
            FIT_MAYBE
        }
    }

    /// What one of the tests this walk reads leaves of a type. `operand`
    /// is the `TK_*` kinds a `TEST_KINDS` is about, or the value a
    /// `TEST_UNIT` compares with; `holds` is whether the value was true,
    /// of those kinds, or equal.
    fn apply_test(&mut self, test: u32, operand: u32, type_id: u32, holds: bool) -> u32 {
        if test == TEST_TRUTH {
            self.narrow_truth(type_id, holds)
        } else if test == TEST_KINDS {
            self.narrow_kinds(type_id, operand, holds)
        } else {
            self.narrow_unit(type_id, operand, holds)
        }
    }

    /// The type a unit type is one value of: `boolean` for `true`, the
    /// enum for a member, the primitive for a literal.
    fn wide_of(&mut self, unit: u32) -> u32 {
        if unit == TYPE_TRUE || unit == TYPE_FALSE {
            return TYPE_BOOLEAN;
        }

        if (self.builder.type_field(unit, TY_FLAGS) & TYF_ENUM_LITERAL) != 0 {
            self.builder.type_field(unit, TY_DATA1)
        } else {
            self.widen(unit)
        }
    }

    /// Whether two types may share a value, as far as this walk can tell:
    /// one type twice, a value and the type it is one of, two spellings of
    /// one value, or two types neither of which is known for a kind the
    /// other is not. `false` only when they certainly share none.
    fn comparable(&mut self, a: u32, b: u32) -> bool {
        if a == b {
            return true;
        }

        let unit_a = self.is_unit(a);
        let unit_b = self.is_unit(b);

        if (unit_a && self.wide_of(a) == b) || (unit_b && self.wide_of(b) == a) {
            return true;
        }

        if unit_a && unit_b {
            let flags = self.builder.type_field(a, TY_FLAGS);
            let other = self.builder.type_field(b, TY_FLAGS);

            // A member of an enum may be any number or string.
            if ((flags | other) & TYF_ENUM_LITERAL) != 0 {
                return true;
            }

            return flags == other && self.same_unit(a, b) != UNIT_DIFFERENT;
        }

        let kind_a = self.typeof_kind(a, MEMBER_LOOKUP_DEPTH);
        let kind_b = self.typeof_kind(b, MEMBER_LOOKUP_DEPTH);
        let truth = TK_BOOLEAN | TK_TRUE | TK_FALSE;

        if kind_a == 0 || kind_b == 0 {
            return true;
        }

        (kind_a & kind_b) != 0 || ((kind_a & truth) != 0 && (kind_b & truth) != 0)
    }

    /// Narrows a name by a test of one of its members, where the member
    /// tells the constituents of the name's type apart: `s.kind === "a"`.
    /// The checker's rule is followed. The member's type across the
    /// constituents — a value absorbed by a wider type beside it — is put
    /// through the test, and a constituent stays where its own member may
    /// still share a value with what is left. A member is one that tells
    /// constituents apart only when it is not the same in all of them and
    /// is one value, `null`, or `undefined` in at least one. `positive`
    /// is whether the test holding means true, of those kinds, or equal.
    /// Says whether the test was read as one of a discriminant.
    fn discriminated(&mut self, member: u32, test: u32, operand: u32, positive: bool) -> bool {
        let ast = self.ast;
        let object = ast.field(member, NODE_A);
        let property = ast.field(member, NODE_B);

        if (ast.flags(member) & NF_COMPUTED) != 0
            || (ast.kind(object) != N_IDENTIFIER && ast.kind(object) != N_THIS_EXPRESSION)
            || ast.kind(property) != N_IDENTIFIER
        {
            return false;
        }

        // Read through `?.`, the member tells apart the constituents that
        // have it. Where the test went a way `undefined` does not, the
        // object is none of the ones that are `null` or `undefined`;
        // where it went the way `undefined` goes, it may be any of those
        // as well as whichever of the others the test leaves.
        let optional = (ast.flags(member) & NF_OPTIONAL) != 0;

        let Some((symbol, type_id)) = self.tested_name(object) else {
            return false;
        };
        let mut parts = self.constituents(self.aliased_type(type_id));
        let name = ast.name(property);
        let mut held: Vec<Vec<u32>> = Vec::new();
        let mut all: Vec<u32> = Vec::new();
        let mut telling = false;
        let mut uniform = true;

        // The constituents a `?.` stops short on.
        let mut absent: Vec<u32> = Vec::new();

        if optional {
            let whole = std::mem::take(&mut parts);

            for part in whole {
                let flags = self.builder.type_field(self.aliased_type(part), TY_FLAGS);

                if flags == 0 || (flags & !TYF_NULLISH) != 0 {
                    parts.push(part);
                } else {
                    absent.push(part);
                }
            }
        }

        if parts.len() < 2 {
            return false;
        }

        for (i, &part) in parts.iter().enumerate() {
            let read = self.member_type(part, &name, MEMBER_LOOKUP_DEPTH);

            if read == TYPE_NONE {
                return false;
            }

            let mut flat = self.constituents(self.aliased_type(read));

            for one in flat.iter_mut() {
                *one = self.aliased_type(*one);
                telling |= self.is_unit(*one) || *one == TYPE_NULL || *one == TYPE_UNDEFINED;

                if !all.contains(one) {
                    all.push(*one);
                    uniform &= i == 0;
                }
            }

            uniform &= i == 0 || flat.len() == held[0].len();
            held.push(flat);
        }

        if !telling || uniform {
            return false;
        }

        // A value beside the type it is one of adds nothing to it.
        let mut reduced: Vec<u32> = Vec::new();

        for &part in &all {
            if !self.is_unit(part) || !all.contains(&self.wide_of(part)) {
                reduced.push(part);
            }
        }

        let whole = self.union(&reduced, 0);
        let mut guards: Vec<Vec<u32>> = Vec::new();

        for side in 0..2 {
            let left = self.apply_test(test, operand, whole, side == 0);
            let remaining: Vec<u32> = if left == TYPE_NEVER {
                Vec::new()
            } else {
                self.constituents(self.aliased_type(left))
                    .into_iter()
                    .map(|part| self.aliased_type(part))
                    .collect()
            };
            let mut kept: Vec<u32> = Vec::new();

            for (i, &part) in parts.iter().enumerate() {
                let mut shares = false;

                'held: for &one in &held[i] {
                    for &other in &remaining {
                        if self.comparable(one, other) {
                            shares = true;
                            break 'held;
                        }
                    }
                }

                if shares {
                    kept.push(part);
                }
            }

            // The chain may have stopped short on this side.
            let short = optional && undefined_goes(test, operand, side == 0);
            let silent = if optional {
                short && kept.len() == parts.len()
            } else {
                kept.len() == parts.len()
            };

            if short && !silent {
                kept.extend_from_slice(&absent);
            }

            guards.push(if silent {
                Vec::new()
            } else if kept.is_empty() {
                vec![symbol, TYPE_NEVER]
            } else {
                let narrowed = self.union(&kept, 0);

                vec![symbol, narrowed]
            });
        }

        let fails = guards.pop().unwrap_or_default();
        let holds = guards.pop().unwrap_or_default();

        if positive {
            self.when_true = holds;
            self.when_false = fails;
        } else {
            self.when_true = fails;
            self.when_false = holds;
        }

        true
    }

    /// A type with what a strict comparison with one value rules out taken
    /// away. Where the two are equal, the type is that value wherever it
    /// could be: a constituent that is the value stays, the primitive or
    /// the enum the value is one of becomes the value, and a constituent
    /// that is another value, or of another kind altogether, goes. Where
    /// they are not equal, only a constituent that is exactly the value
    /// goes, and `boolean` loses the half compared with. A constituent
    /// the comparison says nothing certain of stays either way. Returns
    /// the type passed in when nothing is taken away.
    fn narrow_unit(&mut self, type_id: u32, unit: u32, holds: bool) -> u32 {
        let parts = self.constituents(self.aliased_type(type_id));
        let flags = self.builder.type_field(unit, TY_FLAGS);
        let is_boolean = unit == TYPE_TRUE || unit == TYPE_FALSE;
        let is_enum = (flags & TYF_ENUM_LITERAL) != 0;
        let mut kept: Vec<u32> = Vec::new();
        let mut wide = self.builder.type_field(unit, TY_DATA1);
        let mut kinds = 0;
        let mut changed = false;

        if is_boolean {
            wide = TYPE_BOOLEAN;
            kinds = TK_BOOLEAN | TK_TRUE | TK_FALSE;
        } else if !is_enum {
            wide = self.widen(unit);
            kinds = self.typeof_kind(unit, MEMBER_LOOKUP_DEPTH);
        }

        for &written in &parts {
            let part = self.aliased_type(written);
            let same = if part == unit {
                UNIT_SAME
            } else if self.is_unit(part)
                && !is_enum
                && self.builder.type_field(part, TY_FLAGS) == flags
            {
                self.same_unit(part, unit)
            } else {
                UNIT_UNKNOWN
            };

            if !holds {
                if same == UNIT_SAME {
                    changed = true;
                } else if is_boolean && part == TYPE_BOOLEAN {
                    kept.push(if unit == TYPE_TRUE {
                        TYPE_FALSE
                    } else {
                        TYPE_TRUE
                    });
                    changed = true;
                } else {
                    kept.push(written);
                }

                continue;
            }

            if same == UNIT_SAME {
                kept.push(written);
            } else if part == wide {
                kept.push(unit);
                changed = true;
            } else if same == UNIT_DIFFERENT {
                changed = true;
            } else {
                let kind = if is_enum {
                    0
                } else {
                    self.typeof_kind(part, MEMBER_LOOKUP_DEPTH)
                };

                // Another kind of value altogether is never equal to it.
                if kind != 0 && kinds != 0 && (kind & kinds) == 0 {
                    changed = true;
                } else {
                    kept.push(written);
                }
            }
        }

        if !changed {
            return type_id;
        }

        if kept.is_empty() {
            TYPE_NEVER
        } else {
            self.union(&kept, 0)
        }
    }

    /// A union with the constituents a test rules out taken away. A
    /// constituent goes only when every value of it is of a kind the test
    /// rules out; one whose kind is not known stays, whichever way the test
    /// went. `keep` keeps the constituents of the masked kinds, and the
    /// others otherwise. Returns the type passed in when nothing is taken
    /// away.
    fn narrow_kinds(&mut self, type_id: u32, mask: u32, keep: bool) -> u32 {
        let union = self.aliased_type(type_id);

        // An `any` that `typeof` calls a primitive is that primitive.
        if union == TYPE_ANY && keep && (mask & TK_TYPEOF) != 0 {
            let primitive = typeof_primitive(mask);

            return if primitive == TYPE_NONE {
                type_id
            } else {
                primitive
            };
        }

        if union < TYPE_INTRINSIC_COUNT
            || (self.builder.type_field(union, TY_FLAGS) & TYF_UNION) == 0
        {
            return type_id;
        }

        let pool = self.builder.type_field(union, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut parts: Vec<u32> = Vec::new();
        let mut changed = false;

        for i in 0..count {
            let part = self.builder.pool_item(pool, i);
            let kind = self.typeof_kind(part, MEMBER_LOOKUP_DEPTH);

            if kind != 0 && ((kind & mask) != 0) != keep {
                changed = true;
            } else {
                parts.push(part);
            }
        }

        if !changed {
            return type_id;
        }

        if parts.is_empty() {
            TYPE_NEVER
        } else {
            self.union(&parts, 0)
        }
    }

    /// A type with what a test of its truth rules out taken away: the
    /// constituents that are never true, or never false, and one half of
    /// `boolean`.
    fn narrow_truth(&mut self, type_id: u32, holds: bool) -> u32 {
        let half = if holds { TYPE_TRUE } else { TYPE_FALSE };
        let narrowed = self.narrow_kinds(type_id, if holds { TK_FALSY } else { TK_TRUTHY }, false);
        let union = self.aliased_type(narrowed);

        if union == TYPE_BOOLEAN {
            return half;
        }

        if union < TYPE_INTRINSIC_COUNT
            || (self.builder.type_field(union, TY_FLAGS) & TYF_UNION) == 0
        {
            return narrowed;
        }

        let pool = self.builder.type_field(union, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut parts: Vec<u32> = Vec::new();
        let mut changed = false;

        for i in 0..count {
            let part = self.builder.pool_item(pool, i);

            changed |= part == TYPE_BOOLEAN;
            parts.push(if part == TYPE_BOOLEAN { half } else { part });
        }

        if changed {
            self.union(&parts, 0)
        } else {
            narrowed
        }
    }

    /// What kind of value a type holds, when every value of it is of one
    /// kind and the program says which: one `TK_*` kind, `0` when the type
    /// is not known for one.
    fn typeof_kind(&self, id: u32, depth: u32) -> u32 {
        match id {
            TYPE_STRING => return TK_STRING,
            TYPE_NUMBER => return TK_NUMBER,
            TYPE_BIGINT => return TK_BIGINT,
            TYPE_BOOLEAN => return TK_BOOLEAN,
            TYPE_SYMBOL => return TK_SYMBOL,
            TYPE_UNDEFINED => return TK_UNDEFINED,
            TYPE_NULL => return TK_NULL,
            TYPE_TRUE => return TK_TRUE,
            TYPE_FALSE => return TK_FALSE,
            _ => {}
        }

        if id < TYPE_INTRINSIC_COUNT || depth == 0 {
            return 0;
        }

        let builder = &self.builder;
        let shape = builder.type_field(id, TY_SHAPE);

        if (shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) != 0 {
            return 0;
        }

        // A name is whatever it names; only an array's is known unread.
        if (shape & TYS_REFERENCE) != 0 {
            if (shape & TYS_ARRAY) != 0 {
                return TK_OBJECT;
            }

            let target = builder.symbol_field(builder.type_field(id, TY_SYMBOL) - 1, SY_TARGET);

            return if target == 0 {
                0
            } else {
                self.typeof_kind(builder.declared_type(target - 1), depth - 1)
            };
        }

        match builder.type_field(id, TY_FLAGS) {
            TYF_STRING_LITERAL | TYF_TEMPLATE_LITERAL => return TK_STRING,
            TYF_NUMBER_LITERAL => return TK_NUMBER,
            TYF_BIGINT_LITERAL => return TK_BIGINT,
            TYF_OBJECT => {}
            _ => return 0,
        }

        if (shape & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED | TYS_CALLABLE)) != 0 {
            return TK_FUNCTION;
        }

        if (shape & (TYS_ARRAY | TYS_TUPLE)) != 0 {
            return TK_OBJECT;
        }

        // A base out of reach might make the values functions.
        if (shape & (TYS_CLASS | TYS_INTERFACE)) != 0 {
            let pool = builder.type_field(id, TY_DATA0);
            let count = builder.pool_count(pool);

            for i in 0..count {
                if self.typeof_kind(builder.pool_item(pool, i), depth - 1) != TK_OBJECT {
                    return 0;
                }
            }

            return TK_OBJECT;
        }

        // `{}` takes every value but `null` and `undefined`.
        if (shape & TYS_ANONYMOUS) != 0 && builder.type_field(id, TY_MEMBER_COUNT) != 0 {
            TK_OBJECT
        } else {
            0
        }
    }

    /// Whether the type an assertion names is `const`: `x as const`, or the
    /// older `<const>x`. It names no type, so it is never converted.
    fn is_const_assertion(&self, node: u32) -> bool {
        let ast = self.ast;

        if ast.kind(node) != N_TS_TYPE_REFERENCE || ast.field(node, NODE_B) != 0 {
            return false;
        }

        let name = ast.field(node, NODE_A);

        ast.kind(name) == N_IDENTIFIER && is_ascii_name(&ast.name(name), "const")
    }

    /// Whether an expression makes a symbol where it stands: a call of
    /// `Symbol` or of `Symbol.for`, with `Symbol` the global.
    fn makes_symbol(&self, node: u32) -> bool {
        let ast = self.ast;

        if ast.kind(node) != N_CALL_EXPRESSION {
            return false;
        }

        let mut callee = ast.field(node, NODE_A);

        if ast.kind(callee) == N_MEMBER_EXPRESSION
            && (ast.flags(callee) & NF_COMPUTED) == 0
            && ast.kind(ast.field(callee, NODE_B)) == N_IDENTIFIER
            && is_ascii_name(&ast.name(ast.field(callee, NODE_B)), "for")
        {
            callee = ast.field(callee, NODE_A);
        }

        ast.kind(callee) == N_IDENTIFIER
            && is_ascii_name(&ast.name(callee), "Symbol")
            && self.resolved_symbol(callee, RF_VALUE) == -1
    }

    /// Whether an expression is a name whose one declaration states its
    /// type: a variable or a parameter written with an annotation. The
    /// type read from it is the one the program stated, so a literal type
    /// it carries did not come from a literal expression and is not
    /// widened.
    fn is_annotated_name(&self, node: u32) -> bool {
        let ast = self.ast;

        if ast.kind(node) != N_IDENTIFIER {
            return false;
        }

        let symbol = self.resolved_symbol(node, RF_VALUE);

        if symbol == -1 {
            return false;
        }

        let defs_pool = scope_symbol_field(self.scope_words, symbol as u32, V_DEFINITIONS);

        if scope_list_count(self.scope_words, defs_pool) != 1 {
            return false;
        }

        let def = scope_list_item(self.scope_words, defs_pool, 0);
        let name = self.node_at(scope_definition_field(self.scope_words, def, D_NAME));

        ast.kind(name) == N_IDENTIFIER && ast.field(name, NODE_B) != 0
    }

    /// Whether an expression is a type assertion, `x as T` or `<T>x`. Its
    /// type is one the program stated, so it is not widened the way a
    /// literal written bare is.
    fn is_assertion(&self, node: u32) -> bool {
        let kind = self.ast.kind(node);

        kind == N_TS_AS_EXPRESSION || kind == N_TS_TYPE_ASSERTION
    }

    /// Types an expression in a const context, which reaches the object and
    /// array literals written directly under the assertion and nothing else.
    fn express_const(&mut self, node: u32) -> u32 {
        match self.ast.kind(node) {
            N_OBJECT_EXPRESSION => self.express_object(node, true, false),
            N_ARRAY_EXPRESSION => self.express_const_array(node),
            _ => self.express(node),
        }
    }

    /// Types an array literal in a const context as the readonly tuple of
    /// its elements, each kept as written. A hole is an element of type
    /// `undefined`; a spread of an array is the rest element, and a spread of
    /// a tuple is that tuple's elements in place. Two or more rest elements
    /// are merged, with everything between them, into one, and a literal
    /// that comes to nothing but a rest element is the array made readonly.
    ///
    /// A literal with a spread no longer has one element per written
    /// position, so its record carries the rest markers itself, in
    /// `TY_DATA1`. A spread of anything else, or an element nothing is known
    /// about, leaves the literal untyped.
    fn express_const_array(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let list = ast.field(node, NODE_A);
        let size = ast.raw_list_size(list);
        let mut elements: Vec<u32> = Vec::new();

        // One `TUPLE_ELEMENT_*` marker per element.
        let mut markers: Vec<u32> = Vec::new();
        let mut known = true;
        let mut spread = false;

        for i in 0..size {
            let element = ast.raw_list_item(list, i);

            if element == 0 {
                elements.push(TYPE_UNDEFINED);
                markers.push(TUPLE_ELEMENT_FIXED);
                continue;
            }

            if ast.kind(element) == N_SPREAD_ELEMENT {
                spread = true;

                let spread_type = self.express(ast.field(element, NODE_A));

                if !self.spread_into(spread_type, element, &mut elements, &mut markers) {
                    known = false;
                }

                continue;
            }

            let type_id = self.express_const(element);

            if type_id == TYPE_NONE {
                known = false;
            } else {
                elements.push(type_id);
                markers.push(TUPLE_ELEMENT_FIXED);
            }
        }

        if !known {
            return TYPE_NONE;
        }

        self.merge_rests(&mut elements, &mut markers, node);

        let type_id = if elements.len() == 1 && markers[0] == TUPLE_ELEMENT_REST {
            let pool = self.builder.type_field(elements[0], TY_DATA0);
            let element = self.builder.pool_item(pool, 0);

            self.array_type(element, node, true)
        } else {
            let pool = self.builder.pool_list(&elements);
            let marker_pool = if spread {
                self.builder.pool_list(&markers)
            } else {
                0
            };
            let handle = self.handle(node);

            self.builder.add_type(
                TYF_OBJECT,
                TYS_TUPLE | TYS_READONLY,
                0,
                pool,
                marker_pool,
                0,
                0,
                handle,
            )
        };

        self.record(node, type_id);

        type_id
    }

    /// Adds what a spread contributes to a const array literal's elements:
    /// an array as the rest element, a tuple as its own elements in place.
    /// `false` when the spread is of nothing this can spell.
    fn spread_into(
        &mut self,
        type_id: u32,
        node: u32,
        elements: &mut Vec<u32>,
        markers: &mut Vec<u32>,
    ) -> bool {
        if type_id == TYPE_NONE {
            return false;
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if (shape & TYS_ARRAY) != 0 {
            let rest = self.rest_array(type_id, node);

            if rest == TYPE_NONE {
                return false;
            }

            elements.push(rest);
            markers.push(TUPLE_ELEMENT_REST);

            return true;
        }

        if (shape & TYS_TUPLE) == 0 {
            // A string, or an iterable: whatever iterating it yields.
            let element = self.element_type(type_id);

            if element == TYPE_NONE {
                return false;
            }

            let rest = self.array_type(element, node, false);

            elements.push(rest);
            markers.push(TUPLE_ELEMENT_REST);

            return true;
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);
        let list = self.tuple_list(type_id);
        let size = self.tuple_size(type_id);

        for i in 0..size {
            let part = self.builder.pool_item(pool, i);

            if part == TYPE_NONE {
                return false;
            }

            if !self.tuple_rest(type_id, list, i) {
                elements.push(part);
                markers.push(if self.tuple_optional(type_id, list, i) {
                    TUPLE_ELEMENT_OPTIONAL
                } else {
                    TUPLE_ELEMENT_FIXED
                });
                continue;
            }

            let rest = self.rest_array(part, node);

            if rest == TYPE_NONE {
                return false;
            }

            elements.push(rest);
            markers.push(TUPLE_ELEMENT_REST);
        }

        true
    }

    /// The array a rest element of a readonly tuple spreads: the array
    /// itself, made mutable if it was readonly, since the tuple is what is
    /// readonly and not its rest element. `TYPE_NONE` when the type is no
    /// array of a known element.
    fn rest_array(&mut self, type_id: u32, node: u32) -> u32 {
        let shape = self.builder.type_field(type_id, TY_SHAPE);
        let pool = self.builder.type_field(type_id, TY_DATA0);

        if (shape & TYS_ARRAY) == 0 || self.builder.pool_count(pool) == 0 {
            return TYPE_NONE;
        }

        if (shape & TYS_READONLY) != 0 {
            let item = self.builder.pool_item(pool, 0);

            self.array_type(item, node, false)
        } else {
            type_id
        }
    }

    /// Puts a tuple literal's elements in the one order the checker allows:
    /// required elements, then optional ones, then a rest element, then
    /// required ones again.
    ///
    /// An optional element with a required one after it cannot be left out,
    /// so it becomes required and admits `undefined`. Every rest element is
    /// merged into one: from the first rest to the last — or to the last
    /// optional element after it, which cannot follow a rest — the rests'
    /// element types and whatever is written between them become the one
    /// rest element's union.
    fn merge_rests(&mut self, elements: &mut Vec<u32>, markers: &mut Vec<u32>, node: u32) {
        if let Some(required) = markers.iter().rposition(|&m| m == TUPLE_ELEMENT_FIXED) {
            for i in 0..required {
                if markers[i] == TUPLE_ELEMENT_OPTIONAL {
                    elements[i] = self.union(&[elements[i], TYPE_UNDEFINED], 0);
                    markers[i] = TUPLE_ELEMENT_FIXED;
                }
            }
        }

        let first = markers.iter().position(|&m| m == TUPLE_ELEMENT_REST);
        let last = markers
            .iter()
            .rposition(|&m| m == TUPLE_ELEMENT_REST || m == TUPLE_ELEMENT_OPTIONAL);

        let (first, last) = match (first, last) {
            (Some(first), Some(last)) if first < last => (first, last),
            _ => return,
        };

        let mut parts: Vec<u32> = Vec::with_capacity(last - first + 2);

        for i in first..=last {
            if markers[i] == TUPLE_ELEMENT_REST {
                let pool = self.builder.type_field(elements[i], TY_DATA0);

                parts.push(self.builder.pool_item(pool, 0));
                continue;
            }

            parts.push(elements[i]);

            if markers[i] == TUPLE_ELEMENT_OPTIONAL {
                parts.push(TYPE_UNDEFINED);
            }
        }

        let union = self.union(&parts, 0);
        let merged = self.array_type(union, node, false);

        elements.splice(first..=last, [merged]);
        markers.splice(first..=last, [TUPLE_ELEMENT_REST]);
    }

    /// Types an array literal as `Array<union of its widened elements>`. An
    /// element an assertion produced stays as written, as the checker keeps
    /// it — but only when widening changes none of the other elements, since
    /// one bare literal makes the checker widen the whole union.
    ///
    /// An array pattern that destructures the literal directly reads it as
    /// a tuple, the way the checker does: each position has its own
    /// element's type, widened on its own unless an assertion produced it.
    /// Those are collected into `positions` when a pattern asks —
    /// `TYPE_NONE` for a hole, for an element of unknown type, and from a
    /// spread on.
    fn express_array(&mut self, node: u32, mut positions: Option<&mut Vec<u32>>) -> u32 {
        let ast = self.ast;
        let list = ast.field(node, NODE_A);
        let size = ast.raw_list_size(list);
        let mut parts: Vec<u32> = Vec::new();
        let pattern = self.context_patterns.remove(&node).unwrap_or(0);

        // The literal as a tuple, while a pattern reads it and all is known.
        let mut tuple: Option<Vec<u32>> = if pattern == 0 { None } else { Some(Vec::new()) };
        let mut markers: Vec<u32> = Vec::new();

        // Where in `parts` the asserted elements sit, still unwidened.
        let mut asserted: Vec<usize> = Vec::new();
        let mut widens = false;
        let mut unknown = size == 0;
        let mut spreads = false;

        // Each element's positions, while every one is a literal of one length.
        let mut rows: Option<Vec<Vec<u32>>> = if size == 0 { None } else { Some(Vec::new()) };

        for i in 0..size {
            let element = ast.raw_list_item(list, i);

            if element == 0 {
                rows = None;

                if let Some(positions) = positions.as_deref_mut() {
                    positions.push(TYPE_NONE);
                }

                if let Some(tuple) = tuple.as_mut() {
                    tuple.push(TYPE_UNDEFINED);
                    markers.push(TUPLE_ELEMENT_FIXED);
                }

                continue;
            }

            if ast.kind(element) == N_SPREAD_ELEMENT {
                spreads = true;
                rows = None;

                if let Some(positions) = positions.as_deref_mut() {
                    positions.push(TYPE_NONE);
                }

                // Whatever iterating the spread value yields, as written.
                let spread_type = self.express(ast.field(element, NODE_A));
                let spread = self.element_type(spread_type);

                if spread == TYPE_NONE {
                    unknown = true;
                } else {
                    parts.push(spread);
                }

                if let Some(mut elements) = tuple.take() {
                    if self.spread_into(spread_type, element, &mut elements, &mut markers) {
                        tuple = Some(elements);
                    }
                }

                continue;
            }

            let mut row: Option<Vec<u32>> = None;

            // The pattern at this position reads what is written at it.
            if pattern != 0 && !spreads {
                let inner = self.pattern_at(pattern, i);

                self.spread_context(element, inner);
            }

            let type_id = if ast.kind(element) == N_ARRAY_EXPRESSION {
                let mut inner: Vec<u32> = Vec::new();
                let made = self.express_array(element, Some(&mut inner));

                row = Some(inner);
                made
            } else {
                self.express(element)
            };

            rows = match (rows, row) {
                (Some(mut rows), Some(row))
                    if !row.is_empty()
                        && !row.contains(&TYPE_NONE)
                        && (rows.is_empty() || rows[0].len() == row.len()) =>
                {
                    rows.push(row);
                    Some(rows)
                }
                _ => None,
            };

            let mut position = TYPE_NONE;

            if type_id == TYPE_NONE {
                unknown = true;
            } else if self.is_assertion(element) {
                asserted.push(parts.len());
                parts.push(type_id);
                position = type_id;
            } else {
                let widened = self.widen(type_id);

                if widened != type_id {
                    widens = true;
                }

                parts.push(widened);
                position = widened;
            }

            if let Some(positions) = positions.as_deref_mut() {
                positions.push(if spreads { TYPE_NONE } else { position });
            }

            if position == TYPE_NONE {
                tuple = None;
            } else if let Some(tuple) = tuple.as_mut() {
                tuple.push(position);
                markers.push(TUPLE_ELEMENT_FIXED);
            }
        }

        if let Some(mut tuple) = tuple {
            self.merge_rests(&mut tuple, &mut markers, node);

            // A spread of an array and nothing else is that array.
            if tuple.len() != 1 || markers[0] != TUPLE_ELEMENT_REST {
                let pool = self.builder.pool_list(&tuple);
                let marker_pool = if spreads {
                    self.builder.pool_list(&markers)
                } else {
                    0
                };
                let handle = self.handle(node);
                let made =
                    self.builder
                        .add_type(TYF_OBJECT, TYS_TUPLE, 0, pool, marker_pool, 0, 0, handle);

                self.record(node, made);

                return made;
            }
        }

        if widens {
            for &at in &asserted {
                parts[at] = self.widen(parts[at]);
            }
        }

        let element = if unknown {
            TYPE_UNKNOWN
        } else {
            self.union(&parts, 0)
        };
        let type_id = self.array_type(element, node, false);

        if let Some(rows) = rows {
            self.row_literals.insert(type_id, rows);
        }

        self.record(node, type_id);

        type_id
    }

    /// The pattern at one position of an array pattern, which reads what
    /// is written at that position of the literal it destructures: `0`
    /// when the position holds none.
    fn pattern_at(&self, pattern: u32, index: u32) -> u32 {
        let ast = self.ast;
        let list = ast.field(pattern, NODE_A);

        if index < ast.raw_list_size(list) {
            self.pattern_of(ast.raw_list_item(list, index))
        } else {
            0
        }
    }

    /// The pattern a destructuring target is, a default aside: `0` for a
    /// hole and for any target that is no pattern.
    fn pattern_of(&self, target: u32) -> u32 {
        let ast = self.ast;
        let mut at = target;

        if at != 0 && ast.kind(at) == N_ASSIGNMENT_PATTERN {
            at = ast.field(at, NODE_A);
        }

        if at != 0 && (ast.kind(at) == N_ARRAY_PATTERN || ast.kind(at) == N_OBJECT_PATTERN) {
            at
        } else {
            0
        }
    }

    /// Hands a destructuring pattern's context to the array literals it
    /// reaches in the expression it destructures, as the checker does: the
    /// expression itself, both branches of `?:`, the left operand of `||`
    /// and `??` and the right one of `&&`, the last of a comma's, what `!`
    /// asserts, and under an object pattern the value an object literal
    /// writes for each property a pattern reads. Each array literal an
    /// array pattern reaches is noted for `express_array()`, which hands
    /// the context on to its own elements.
    fn spread_context(&mut self, node: u32, pattern: u32) {
        let ast = self.ast;

        if pattern == 0 {
            return;
        }

        match ast.kind(node) {
            N_ARRAY_EXPRESSION => {
                if ast.kind(pattern) == N_ARRAY_PATTERN && self.tuple_pattern(pattern) != 0 {
                    self.context_patterns.insert(node, pattern);
                }
            }

            N_OBJECT_EXPRESSION => {
                if ast.kind(pattern) != N_OBJECT_PATTERN {
                    return;
                }

                let list = ast.field(pattern, NODE_A);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let property = ast.raw_list_item(list, i);

                    if ast.kind(property) != N_PROPERTY {
                        continue;
                    }

                    let inner = self.pattern_of(ast.field(property, NODE_B));
                    let key = ast.field(property, NODE_A);
                    let name = if inner == 0 {
                        None
                    } else if (ast.flags(property) & NF_COMPUTED) == 0 {
                        Some(self.key_name(key))
                    } else {
                        self.constant_key(key)
                    };

                    if let Some(name) = name {
                        let value = self.literal_property(node, &name);

                        if value != node {
                            self.spread_context(value, inner);
                        }
                    }
                }
            }

            N_CONDITIONAL_EXPRESSION => {
                self.spread_context(ast.field(node, NODE_B), pattern);
                self.spread_context(ast.field(node, NODE_C), pattern);
            }

            // The right operand of `&&` is read by the pattern. That of
            // `||` and `??` is read by the type of the left operand, so
            // the pattern reaches it only where that type has a tuple in
            // it: `express_logical()` decides once the left is typed.
            N_LOGICAL_EXPRESSION => {
                if ast.field(node, NODE_C) == T_AMPAMP {
                    self.spread_context(ast.field(node, NODE_B), pattern);
                } else {
                    self.spread_context(ast.field(node, NODE_A), pattern);
                    self.logical_patterns.insert(node, pattern);
                }
            }

            N_SEQUENCE_EXPRESSION => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                if size != 0 {
                    self.spread_context(ast.raw_list_item(list, size - 1), pattern);
                }
            }

            N_TS_NON_NULL_EXPRESSION => {
                self.spread_context(ast.field(node, NODE_A), pattern);
            }

            _ => {}
        }
    }

    /// An array pattern, when it makes a tuple of the array literal it
    /// destructures: one with a position to read. An empty pattern and one
    /// that is a rest element alone ask for an array, and give `0`.
    fn tuple_pattern(&self, pattern: u32) -> u32 {
        let ast = self.ast;
        let list = ast.field(pattern, NODE_A);
        let size = ast.raw_list_size(list);
        let only = if size == 1 {
            ast.raw_list_item(list, 0)
        } else {
            0
        };

        if size == 0 || (only != 0 && ast.kind(only) == N_REST_ELEMENT) {
            0
        } else {
            pattern
        }
    }

    /// Types an object literal as an anonymous object. In a const context
    /// each property is readonly and keeps its value's type as written.
    ///
    /// Inside a method of an object literal `this` is the literal — unless
    /// something around the literal says what type it is to be, in which
    /// case `this` is that type, which is the checker's to work out. So only
    /// a literal with nothing around it to say so is typed that way
    /// (`own_this`): the initializer of a declaration with no annotation,
    /// and a literal that is a property's value in one. Its members are
    /// collected first, from the signatures of its functions, and the bodies
    /// of those functions are typed after its record exists.
    fn express_object(&mut self, node: u32, const_context: bool, own_this: bool) -> u32 {
        let ast = self.ast;
        let list = ast.field(node, NODE_A);
        let size = ast.raw_list_size(list);
        let mut entries: Vec<MemberEntry> = Vec::new();

        // The functions whose bodies wait for the literal's own type, and
        // which property each of them is the value of.
        let mut waiting: Vec<u32> = Vec::new();
        let mut waiting_at: Vec<u32> = Vec::new();
        let mut inexact = false;

        for i in 0..size {
            let property = ast.raw_list_item(list, i);

            if ast.kind(property) != N_PROPERTY {
                // A spread: whatever it adds is not in the member list.
                self.express_children(property);
                inexact = true;

                // It may write over any member under a symbol before it,
                // so none of those is known any longer.
                entries.retain(|entry| (entry.flags & ENTRY_EXTRA) == 0);
                entries.push(OPEN_ENTRY);
                continue;
            }

            let flags = ast.flags(property);
            let value = ast.field(property, NODE_B);
            let method_kind = (flags & MKIND_MASK) >> MKIND_SHIFT;

            if (flags & NF_COMPUTED) != 0 {
                let key = ast.field(property, NODE_A);

                self.express(key);

                let computed = if const_context {
                    self.express_const(value)
                } else {
                    self.express(value)
                };
                let symbol = self.symbol_name(key);

                inexact = true;

                // Any other key names no member the record can hold.
                if symbol == 0 {
                    entries.push(OPEN_ENTRY);
                    continue;
                }

                let accessor = method_kind == MKIND_GET || method_kind == MKIND_SET;

                // A member written again takes the place of the one before
                // it, but for a getter beside its setter.
                entries.retain(|entry| {
                    !(entry.name == symbol
                        && (entry.flags & (ENTRY_EXTRA | ENTRY_OPEN)) == ENTRY_EXTRA
                        && !(accessor && (entry.flags & (TMF_GETTER | TMF_SETTER)) != 0))
                });

                if accessor {
                    entries.push(self.accessor_entry(
                        symbol,
                        computed,
                        method_kind,
                        TMF_SYMBOL | ENTRY_EXTRA,
                        property,
                    ));
                } else {
                    let member_type = if const_context || self.is_assertion(value) {
                        computed
                    } else {
                        self.widen(computed)
                    };

                    entries.push(MemberEntry {
                        name: symbol,
                        type_id: member_type,
                        flags: (if (flags & NF_METHOD) != 0 { TMF_METHOD } else { 0 })
                            | (if const_context { TMF_READONLY } else { 0 })
                            | TMF_SYMBOL
                            | ENTRY_EXTRA,
                        node: self.handle(property),
                    });
                }

                continue;
            }

            let value_kind = ast.kind(value);
            let value_type = if own_this && value_kind == N_FUNCTION_EXPRESSION {
                // Its signature is known; its body is typed below.
                waiting.push(value);
                waiting_at.push(i);
                self.function_type(value)
            } else if own_this && value_kind == N_OBJECT_EXPRESSION {
                self.express_object(value, false, true)
            } else if const_context {
                self.express_const(value)
            } else {
                self.express(value)
            };
            let name = self.member_name(ast.field(property, NODE_A));

            if method_kind == MKIND_GET || method_kind == MKIND_SET {
                // The value is a function expression, so it always typed.
                entries.push(self.accessor_entry(name, value_type, method_kind, 0, property));
                continue;
            }

            let member_type = if const_context || self.is_assertion(value) {
                value_type
            } else {
                self.widen(value_type)
            };

            entries.push(MemberEntry {
                name,
                type_id: member_type,
                flags: (if (flags & NF_METHOD) != 0 { TMF_METHOD } else { 0 })
                    | (if const_context { TMF_READONLY } else { 0 }),
                node: self.handle(property),
            });
        }

        let (first, count) = self.write_members(&entries);
        let handle = self.handle(node);
        let type_id = self.builder.add_type(
            TYF_OBJECT,
            TYS_ANONYMOUS | if inexact { TYS_INEXACT } else { 0 },
            0,
            0,
            0,
            first,
            count,
            handle,
        );

        // The members under a symbol, which the run has no place for.
        self.note_extra(type_id);
        self.record(node, type_id);

        for (&function, &at) in waiting.iter().zip(&waiting_at) {
            let property = ast.raw_list_item(list, at);

            self.free_function = function;

            let method = self.express_function(function, type_id);

            // A getter with no annotation is what its body returns.
            if (ast.flags(property) & MKIND_MASK) >> MKIND_SHIFT == MKIND_GET {
                let name_id = self.member_name(ast.field(property, NODE_A));
                let name = self.builder.string_at(name_id).to_vec();
                let returns = self.builder.type_field(method, TY_DATA1);

                self.patch_getter(type_id, &name, returns);
            }
        }

        type_id
    }

    /// The literal type of a numeric literal with a sign written on it:
    /// `-1` is the literal `-1`, and `+1` the literal `1`. Only a literal
    /// the sign is written on directly is one, so `-(1)` is a `number`, and
    /// so is anything with more than white space between the two.
    /// `TYPE_NONE` for any other expression.
    fn signed_literal(&mut self, node: u32, operator: u32, operand: u32) -> u32 {
        let ast = self.ast;
        let written = ast.field(node, NODE_A);

        if (operator != T_MINUS && operator != T_PLUS) || ast.kind(written) != N_LITERAL {
            return TYPE_NONE;
        }

        let subtype = ast.field(written, NODE_A);

        // `+1n` is an error, and no literal.
        if subtype != LIT_NUMBER && (subtype != LIT_BIGINT || operator != T_MINUS) {
            return TYPE_NONE;
        }

        let gap = (ast.start(written) - ast.start(node)) as usize;

        if self.text(node)[1..gap].iter().any(|&unit| unit > 32) {
            return TYPE_NONE;
        }

        if operator == T_PLUS {
            return operand;
        }

        let mut text: Vec<u16> = vec![45];

        text.extend_from_slice(self.text(written));

        let name = self.builder.intern(&text);

        self.builder.intern_type(
            if subtype == LIT_BIGINT {
                TYF_BIGINT_LITERAL
            } else {
                TYF_NUMBER_LITERAL
            },
            0,
            0,
            name,
            0,
        )
    }

    /// Types a unary operator by its fixed result.
    fn express_unary(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let operand = self.express(ast.field(node, NODE_A));
        let operator = ast.field(node, NODE_B);
        let signed = self.signed_literal(node, operator, operand);

        if signed != TYPE_NONE {
            self.record(node, signed);

            return signed;
        }

        let type_id = match operator {
            T_NOT => TYPE_BOOLEAN,
            T_TYPEOF => TYPE_STRING,
            T_VOID => TYPE_UNDEFINED,
            T_DELETE => TYPE_BOOLEAN,
            // `+x` coerces to a number; a bigint operand throws instead.
            T_PLUS => TYPE_NUMBER,
            T_MINUS | T_TILDE => self.numeric_result(operand, TYPE_NONE),
            _ => TYPE_NONE,
        };

        self.record(node, type_id);

        type_id
    }

    /// `bigint` when the operand is bigint-like, `number` when known.
    fn numeric_result(&self, operand: u32, fallback: u32) -> u32 {
        if operand == TYPE_NONE {
            return fallback;
        }

        if (self.builder.type_field(operand, TY_FLAGS) & TYF_BIGINT_LIKE) != 0 {
            TYPE_BIGINT
        } else {
            TYPE_NUMBER
        }
    }

    /// Types a binary operator by its fixed result.
    fn express_binary(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let left = self.express(ast.field(node, NODE_A));
        let right = self.express(ast.field(node, NODE_B));
        let operator = ast.field(node, NODE_C);
        let type_id = self.binary_result(operator, left, right);

        self.record(node, type_id);

        type_id
    }

    /// The primitive every value of an operand's type belongs to: the one
    /// all of a union's constituents share, read through the names they are
    /// written as. `0` when there is no single one.
    fn operand_base(&mut self, type_id: u32) -> u32 {
        if type_id == TYPE_NONE {
            return 0;
        }

        if (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) == 0 {
            return self.intersection_kind(type_id, INTERSECTION_NAME_DEPTH) >> IK_BASE_SHIFT;
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut base = 0;

        for i in 0..count {
            let item = self.builder.pool_item(pool, i);
            let part = self.operand_base(item);

            if part == 0 || (i > 0 && part != base) {
                return 0;
            }

            base = part;
        }

        base
    }

    /// The result type of a binary operator over two operand types.
    fn binary_result(&mut self, operator: u32, left: u32, right: u32) -> u32 {
        // Comparisons, `in`, and `instanceof` always produce a boolean.
        if (T_EQ_EQ..=T_GT_EQ).contains(&operator)
            || operator == T_IN
            || operator == T_INSTANCEOF
        {
            return TYPE_BOOLEAN;
        }

        let left_flags = if left == TYPE_NONE {
            0
        } else {
            self.builder.type_field(left, TY_FLAGS)
        };
        let right_flags = if right == TYPE_NONE {
            0
        } else {
            self.builder.type_field(right, TY_FLAGS)
        };

        // `+` concatenates as soon as one operand is a string, whatever the
        // other is, and adds only when both are numbers or both bigints. An
        // operand that is merely *sometimes* a string — `string | number` —
        // settles neither, and neither does one of unknown type.
        if operator == T_PLUS {
            let left_base = self.operand_base(left);
            let right_base = self.operand_base(right);

            if left_base == IB_STRING || right_base == IB_STRING {
                return TYPE_STRING;
            }

            if left_base == IB_NUMBER && right_base == IB_NUMBER {
                return TYPE_NUMBER;
            }

            return if left_base == IB_BIGINT && right_base == IB_BIGINT {
                TYPE_BIGINT
            } else {
                TYPE_NONE
            };
        }

        // The remaining arithmetic never concatenates, but two untyped
        // operands could still both be bigints.
        if left == TYPE_NONE && right == TYPE_NONE {
            return TYPE_NONE;
        }

        if ((left_flags | right_flags) & TYF_BIGINT_LIKE) != 0 {
            TYPE_BIGINT
        } else {
            TYPE_NUMBER
        }
    }

    /// The result type of a compound assignment.
    fn compound_result(&mut self, node: u32, left: u32, right: u32, declared: u32) -> u32 {
        let operator = self.ast.field(node, NODE_C);

        // `&&=`, `||=`, and `??=` keep the target or assign the right
        // operand: what the target passes on, and the value assigned, read
        // against the type the target is declared with.
        if (T_ASSIGN_AMPAMP..=T_ASSIGN_QQ).contains(&operator) {
            if left == TYPE_NONE || right == TYPE_NONE {
                return TYPE_NONE;
            }

            let logical = if operator == T_ASSIGN_AMPAMP {
                T_AMPAMP
            } else if operator == T_ASSIGN_QQ {
                T_ASSIGN_QQ
            } else {
                T_PIPEPIPE
            };
            let fitted = self.assigned_guard(0, declared, right);
            let passed = self.passed_on(left, logical);
            let value = if fitted.is_empty() { right } else { fitted[1] };

            return self.union(&[passed, value], node);
        }

        if operator == T_ASSIGN_PLUS {
            return self.binary_result(T_PLUS, left, right);
        }

        if left == TYPE_NONE {
            return self.numeric_result(right, TYPE_NONE);
        }

        let flags = self.builder.type_field(left, TY_FLAGS)
            | if right == TYPE_NONE {
                0
            } else {
                self.builder.type_field(right, TY_FLAGS)
            };

        if (flags & TYF_BIGINT_LIKE) != 0 {
            TYPE_BIGINT
        } else {
            TYPE_NUMBER
        }
    }

    /// Types a call through its callee's declared return type.
    fn express_call(&mut self, node: u32) -> u32 {
        let ast = self.ast;

        self.type_ahead(ast.field(node, NODE_A));

        let callee = self.express(ast.field(node, NODE_A));
        let callee = self.chain_link(callee, (ast.flags(node) & NF_OPTIONAL) != 0);
        let callee = self.callee_type(callee);
        let args = ast.field(node, NODE_B);
        let size = ast.raw_list_size(args);
        let mut type_id = TYPE_NONE;
        let mut resolving = false;

        // The one signature the call goes through, when it is known.
        let mut signature = TYPE_NONE;
        let mut inferring = false;

        if callee == TYPE_ANY {
            // A call of an `any` is `any`, whatever it is passed.
            type_id = TYPE_ANY;
        } else if callee != TYPE_NONE
            && (self.builder.type_field(callee, TY_FLAGS) & TYF_UNION) != 0
        {
            type_id = self.union_return(callee);
        } else if callee != TYPE_NONE {
            let shape = self.builder.type_field(callee, TY_SHAPE);

            if (shape & TYS_FUNCTION) != 0 && (shape & TYS_CONSTRUCTOR) == 0 {
                type_id = self.builder.type_field(callee, TY_DATA1);

                // Overloads that return different types leave the answer
                // to which one the call selects, and the arguments' types
                // are what that turns on.
                resolving = type_id == TYPE_NONE && (shape & TYS_OVERLOADED) != 0;

                if (shape & TYS_OVERLOADED) == 0 {
                    signature = callee;

                    // Its own type parameters are inferred from the arguments.
                    inferring = type_id != TYPE_NONE
                        && ast.field(node, NODE_C) == 0
                        && !self.own_parameters(callee).is_empty();
                }
            }
        }

        // A function written as an argument takes the types of its
        // parameters from the parameter it is passed to, so it is typed
        // after the arguments that say what that parameter's type is.
        let overloaded = signature == TYPE_NONE
            && callee != TYPE_NONE
            && (self.builder.type_field(callee, TY_FLAGS) & TYF_UNION) == 0
            && (self.builder.type_field(callee, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                == (TYS_FUNCTION | TYS_OVERLOADED);
        let waiting = if signature == TYPE_NONE && !overloaded {
            None
        } else {
            self.context_sensitive(args)
        };
        let mut types: Vec<u32> = Vec::with_capacity(size as usize);

        for i in 0..size {
            let arg = ast.raw_list_item(args, i);
            let one = if waiting.as_ref().is_some_and(|waiting| waiting[i as usize]) {
                TYPE_NONE
            } else {
                self.express_apart(arg)
            };

            // A library value passed by name: `filter(Boolean)`.
            if overloaded
                && one != TYPE_NONE
                && ast.kind(arg) == N_IDENTIFIER
                && self.is_unresolved(arg)
                && !self.plain_callable.contains_key(&one)
            {
                let plain = self.is_plain_callable(one);

                self.plain_callable.insert(one, plain);
            }

            types.push(one);
        }

        let mut fixed: Option<Vec<bool>> = None;

        // The first signature the typed arguments fit, when others may too.
        let mut first = TYPE_NONE;

        if let Some(waiting) = &waiting {
            if overloaded {
                // Through overloads, the arguments already typed rule some
                // signatures out. One left standing is the signature the
                // call goes through, or the call is an error. Several
                // give the functions their parameters' types only where
                // every one of them passes the same.
                let standing = self.standing(callee, node, &types);

                if standing.len() == 1 {
                    signature = standing[0];
                    type_id = self.builder.type_field(signature, TY_DATA1);
                    inferring = true;
                } else if standing.len() > 1 && self.pass_the_same(&standing, waiting) {
                    self.give_context(standing[0], node, &types, waiting, true);
                } else if standing.len() > 1
                    && self.signature_fit(
                        standing[0],
                        &types,
                        Some(waiting),
                        self.written_count(node),
                    ) == FIT_YES
                {
                    // The checker gives the functions their parameters'
                    // types from the first signature the other arguments
                    // fit, and keeps them whichever signature it settles on.
                    first = standing[0];
                    fixed = self.give_context(first, node, &types, waiting, false);
                }
            }

            if signature != TYPE_NONE {
                fixed = self.give_context(signature, node, &types, waiting, false);
            }

            for i in 0..size {
                if waiting[i as usize] {
                    types[i as usize] = self.express_apart(ast.raw_list_item(args, i));
                }
            }

            // That first signature is the call's when what the functions
            // return fits it. When it is not certain to, which signature
            // the call goes through is not either.
            if first != TYPE_NONE {
                if self.callbacks_fit(first, node, &types, waiting, fixed.as_deref()) {
                    signature = first;
                    type_id = self.builder.type_field(first, TY_DATA1);
                    inferring = true;
                } else {
                    resolving = false;
                }
            }
        }

        // The arguments are kept for one signature too, to infer from.
        if resolving && signature == TYPE_NONE {
            let chosen = self.resolve_overload(callee, node, &types);

            if chosen != TYPE_NONE {
                type_id = self.builder.type_field(chosen, TY_DATA1);
                signature = chosen;
            }
        }

        if signature != TYPE_NONE && type_id != TYPE_NONE {
            let args_node = ast.field(node, NODE_C);

            if args_node != 0 {
                type_id = self.written_arguments(signature, args_node, type_id);
            } else if resolving || inferring {
                self.fixed = fixed;
                type_id = self.inferred_arguments(signature, node, &types, type_id);
                self.fixed = None;
            }
        }

        // Overloads that all return one type leave the call's type in no
        // doubt, and which of them the call goes through is still worth
        // the record: one of them may be deprecated.
        let mut named = signature;

        if named == TYPE_NONE && overloaded && !resolving && first == TYPE_NONE {
            named = self.resolve_overload(callee, node, &types);
        }

        let call_handle = self.handle(node);

        self.builder.set_resolved_call(call_handle, named);
        self.called_node = node;
        self.called_predicate = TYPE_NONE;

        // A call through a type predicate produces the plain value, a
        // boolean or nothing; what it asserts stays on the signature, and
        // is kept for a test or a statement the call is the whole of.
        if type_id != TYPE_NONE
            && (self.builder.type_field(type_id, TY_SHAPE) & TYS_PREDICATE) != 0
        {
            self.called_predicate = type_id;
            self.called_this =
                signature != TYPE_NONE && self.parameter_marker(signature, 0) == PARAMETER_THIS;
            type_id = if (self.builder.type_field(type_id, TY_FLAGS) & TYF_VOID) != 0 {
                TYPE_VOID
            } else {
                TYPE_BOOLEAN
            };
        }

        if type_id != TYPE_NONE && self.chain_short {
            type_id = self.union(&[type_id, TYPE_UNDEFINED], node);
        }

        // A function whose return type is worked out from its body has
        // none until the walk has typed that body, which may be after
        // this call. The call is kept, and typed once the walk is done.
        if type_id == TYPE_NONE && ast.field(node, NODE_C) == 0 {
            let name = ast.field(node, NODE_A);
            let mut symbol: i64 = -1;

            // So has a name declared with a function for its value, which
            // is typed where it is declared.
            if callee == TYPE_NONE && ast.kind(name) == N_IDENTIFIER {
                symbol = self.resolved_symbol(name, RF_VALUE);

                if symbol != -1 && self.builder.symbol_type(symbol as u32) != TYPE_NONE {
                    symbol = -1;
                }
            }

            if symbol != -1
                || (signature != TYPE_NONE
                    && signature == callee
                    && self.builder.type_field(callee, TY_DATA1) == TYPE_NONE)
            {
                self.late_callees.insert(node, self.late_calls.len());
                self.late_calls.extend_from_slice(&[
                    node,
                    callee,
                    u32::from(self.chain_short),
                    if symbol == -1 { 0 } else { symbol as u32 },
                ]);
            }
        }

        self.record(node, type_id);

        type_id
    }

    /// Notes the top-level statements that declare a name a function: the
    /// ones a call written above them can be typed through.
    fn note_hoistable(&mut self) {
        let ast = self.ast;
        let list = ast.field(ast.root, NODE_A);
        let size = ast.raw_list_size(list);

        for i in 0..size {
            let mut statement = ast.raw_list_item(list, i);
            let mut kind = ast.kind(statement);

            if kind == N_EXPORT_NAMED_DECLARATION || kind == N_EXPORT_DEFAULT_DECLARATION {
                statement = ast.field(statement, NODE_A);
                kind = if statement == 0 {
                    0
                } else {
                    ast.kind(statement)
                };
            }

            if kind == N_FUNCTION_DECLARATION {
                let id = ast.field(statement, NODE_A);
                let symbol = if id == 0 {
                    -1
                } else {
                    self.declared_symbol(id)
                };

                if symbol != -1 && ast.field(statement, NODE_C) != 0 {
                    self.hoistable.insert(symbol as u32, statement);
                    self.hoistable_nodes.insert(statement);
                }

                continue;
            }

            if kind == N_CLASS_DECLARATION || kind == N_TS_ENUM_DECLARATION {
                self.note_top_values(ast.field(statement, NODE_A), statement);

                if kind == N_CLASS_DECLARATION {
                    self.last_top_class = i64::from(ast.start(statement));
                }

                continue;
            }

            if kind != N_VARIABLE_DECLARATION {
                continue;
            }

            self.note_top_values(statement, statement);

            if (ast.flags(statement) & DECL_MASK) >> DECL_SHIFT != DECL_CONST {
                continue;
            }

            let declarators = ast.field(statement, NODE_A);
            let count = ast.raw_list_size(declarators);
            let mut symbols: Vec<u32> = Vec::new();

            for j in 0..count {
                let declarator = ast.raw_list_item(declarators, j);
                let id = ast.field(declarator, NODE_A);
                let init = ast.field(declarator, NODE_B);
                let symbol = if ast.kind(id) == N_IDENTIFIER
                    && init != 0
                    && (ast.kind(init) == N_ARROW_FUNCTION_EXPRESSION
                        || ast.kind(init) == N_FUNCTION_EXPRESSION)
                {
                    self.declared_symbol(id)
                } else {
                    -1
                };

                if symbol == -1 {
                    symbols.clear();
                    break;
                }

                symbols.push(symbol as u32);
            }

            for symbol in symbols {
                self.hoistable.insert(symbol, statement);
                self.hoistable_nodes.insert(statement);
            }
        }
    }

    /// Notes the names a top-level statement declares as values.
    fn note_top_values(&mut self, node: u32, statement: u32) {
        let ast = self.ast;

        if node == 0 {
            return;
        }

        match ast.kind(node) {
            N_IDENTIFIER => {
                let symbol = self.declared_symbol(node);

                if symbol != -1 {
                    self.top_values.insert(symbol as u32, statement);
                }
            }

            N_VARIABLE_DECLARATION => {
                let list = ast.field(node, NODE_A);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let id = ast.field(ast.raw_list_item(list, i), NODE_A);

                    self.note_top_values(id, statement);
                }
            }

            N_OBJECT_PATTERN | N_ARRAY_PATTERN | N_PROPERTY | N_REST_ELEMENT
            | N_ASSIGNMENT_PATTERN => {
                for child in self.child_nodes(node) {
                    self.note_top_values(child, statement);
                }
            }

            _ => {}
        }
    }

    /// Whether a statement that declares functions has left one with no
    /// return type.
    fn returns_unknown(&mut self, statement: u32) -> bool {
        let ast = self.ast;

        if ast.kind(statement) == N_FUNCTION_DECLARATION {
            let function = self.function_type(statement);

            return self.builder.type_field(function, TY_DATA1) == TYPE_NONE;
        }

        let list = ast.field(statement, NODE_A);
        let size = ast.raw_list_size(list);

        for i in 0..size {
            let init = ast.field(ast.raw_list_item(list, i), NODE_B);
            let function = self.function_type(init);

            if self.builder.type_field(function, TY_DATA1) == TYPE_NONE {
                return true;
            }
        }

        false
    }

    /// Types the statement that declares a called name a function, when
    /// the walk has not reached it yet: a call to a function declared
    /// further down the file is then typed by what the function returns,
    /// and so is everything worked out from the call.
    ///
    /// The statement is typed as it would be in its place at the top of
    /// the file, with nothing of where the call stands: no narrowing, no
    /// `this`, no class, no chain. One being typed already — the function
    /// calls itself, or two call each other — is left to
    /// `settle_late_calls()`, and so is one more than a few calls deep.
    ///
    /// What is typed ahead may read what the walk has not reached: a
    /// variable or a class declared between the call and the function.
    /// Then it was typed with something missing, and it is typed again in
    /// its place; so is one left with no return type. Only a statement
    /// that read nothing of the kind stands as typed.
    fn type_ahead(&mut self, callee: u32) {
        if self.hoistable.is_empty()
            || self.early_depth == EARLY_DEPTH
            || self.ast.kind(callee) != N_IDENTIFIER
        {
            return;
        }

        let symbol = self.resolved_symbol(callee, RF_VALUE);

        if symbol == -1 {
            return;
        }

        let Some(&statement) = self.hoistable.get(&(symbol as u32)) else {
            return;
        };

        if self.begun.contains(&statement) {
            // Still being typed, or waiting to be typed again in its place.
            if self.early_depth != 0
                && !self.typed_early.contains(&statement)
                && self.ast.start(statement) >= self.top_start
            {
                self.preview_incomplete = true;
            }

            return;
        }

        self.begun.insert(statement);

        let outer_incomplete = self.preview_incomplete;

        self.preview_incomplete = false;

        let narrowed = std::mem::take(&mut self.narrowed);
        let dead = self.dead;
        let this_type = self.this_type;
        let class_instance = self.class_instance;
        let class_constructor = self.class_constructor;
        let chain_short = self.chain_short;
        let chain_end = self.chain_end;
        let block_end = self.block_end.take();
        let after_if = std::mem::take(&mut self.after_if);
        let when_true = std::mem::take(&mut self.when_true);
        let when_false = std::mem::take(&mut self.when_false);
        let initialized = std::mem::take(&mut self.initialized);
        let member_node = self.member_node;
        let member_declared = self.member_declared;
        let free_function = self.free_function;

        self.dead = false;
        self.this_type = TYPE_NONE;
        self.class_instance = TYPE_NONE;
        self.class_constructor = TYPE_NONE;
        self.chain_short = false;
        self.chain_end = 0;
        self.free_function = 0;
        self.early_depth += 1;
        self.express(statement);
        self.early_depth -= 1;

        let incomplete = self.preview_incomplete
            || self.last_top_class >= i64::from(self.top_start)
            || self.returns_unknown(statement);

        if !incomplete {
            self.typed_early.insert(statement);
        }

        self.preview_incomplete = outer_incomplete || incomplete;
        self.narrowed = narrowed;
        self.dead = dead;
        self.this_type = this_type;
        self.class_instance = class_instance;
        self.class_constructor = class_constructor;
        self.chain_short = chain_short;
        self.chain_end = chain_end;
        self.block_end = block_end;
        self.after_if = after_if;
        self.when_true = when_true;
        self.when_false = when_false;
        self.initialized = initialized;
        self.member_node = member_node;
        self.member_declared = member_declared;
        self.free_function = free_function;
    }

    /// Types the calls that were typed before their callee's return type
    /// was worked out, now that every function's body has been typed.
    ///
    /// A function that returns one such call and nothing else was left
    /// with no return type for the same reason, and takes its callee's
    /// first, for as long as that settles another. A return type that
    /// holds a type parameter is left alone: what it stands for depends on
    /// where the call is written.
    ///
    /// Only the call itself is typed. Whatever the walk worked out from it
    /// as it passed — a variable it initializes, a member read off it —
    /// was worked out without it.
    fn settle_late_calls(&mut self) {
        let mut settled = true;

        while settled {
            settled = false;

            let mut i = 0;

            while i < self.late_returns.len() {
                let function = self.late_returns[i];
                let call = self.late_returns[i + 1];

                i += 2;

                let at = match self.late_callees.get(&call) {
                    Some(&at) => at,
                    None => continue,
                };

                if self.builder.type_field(function, TY_DATA1) != TYPE_NONE {
                    continue;
                }

                let returned = self.late_value(at);

                if returned != TYPE_NONE {
                    // Widened as the value of any `return` is.
                    let widened = if (self.builder.type_field(returned, TY_FLAGS) & TYF_UNION) != 0 {
                        returned
                    } else {
                        self.widen(returned)
                    };

                    self.builder.patch_type(function, TY_DATA1, widened);
                    settled = true;
                }
            }
        }

        let mut i = 0;

        while i < self.late_calls.len() {
            let type_id = self.late_value(i);

            if type_id != TYPE_NONE {
                let node = self.late_calls[i];
                let recorded = if self.late_calls[i + 2] == 1 {
                    self.union(&[type_id, TYPE_UNDEFINED], node)
                } else {
                    type_id
                };

                self.record(node, recorded);
            }

            i += LATE_CALL_WORDS;
        }
    }

    /// What a call kept for later produces, once its callee's return type
    /// is known: the return type, or the plain value a type predicate
    /// stands for. `TYPE_NONE` while the callee is not one signature with
    /// a return type, or has one that holds a type parameter.
    fn late_value(&mut self, at: usize) -> u32 {
        let mut signature = self.late_calls[at + 1];

        // The name called has its type by now, if it ever does.
        if signature == TYPE_NONE {
            let named = self.builder.symbol_type(self.late_calls[at + 3]);

            signature = self.callee_type(named);

            if signature == TYPE_NONE
                || (self.builder.type_field(signature, TY_FLAGS) & TYF_UNION) != 0
                || (self.builder.type_field(signature, TY_SHAPE)
                    & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                    != TYS_FUNCTION
            {
                return TYPE_NONE;
            }
        }

        // Its own type parameters would be inferred from the arguments.
        if !self.own_parameters(signature).is_empty() {
            return TYPE_NONE;
        }

        let type_id = self.builder.type_field(signature, TY_DATA1);

        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        if (self.builder.type_field(type_id, TY_SHAPE) & TYS_PREDICATE) != 0 {
            return if (self.builder.type_field(type_id, TY_FLAGS) & TYF_VOID) != 0 {
                TYPE_VOID
            } else {
                TYPE_BOOLEAN
            };
        }

        if self.holds_parameter(type_id, MEMBER_LOOKUP_DEPTH) {
            TYPE_NONE
        } else {
            type_id
        }
    }

    /// Types `new` through the constructed instance type.
    fn express_new(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let callee_node = ast.field(node, NODE_A);
        let value = self.express(callee_node);
        let callee = if value == TYPE_NONE {
            TYPE_NONE
        } else {
            self.aliased_type(value)
        };
        let args = ast.field(node, NODE_B);
        let size = ast.raw_list_size(args);
        let mut types: Vec<u32> = Vec::new();

        for i in 0..size {
            let arg = self.express(ast.raw_list_item(args, i));

            types.push(arg);
        }

        // `new` of an `any` is `any`.
        let mut type_id = if callee == TYPE_ANY { TYPE_ANY } else { TYPE_NONE };

        if callee != TYPE_NONE {
            let shape = self.builder.type_field(callee, TY_SHAPE);

            if (shape & TYS_CONSTRUCTOR) != 0 {
                let instance = self.builder.type_field(callee, TY_DATA1);

                type_id = self.constructed(instance, ast.field(node, NODE_C), node, &types);

                // A constructor type written out is its own one signature.
                let signature = if self.builder.type_field(callee, TY_SYMBOL) != 0 {
                    self.new_signature(instance)
                } else if (shape & TYS_OVERLOADED) == 0 {
                    callee
                } else {
                    TYPE_NONE
                };
                let handle = self.handle(node);

                self.builder.set_resolved_call(handle, signature);
            }
        }

        // An object type with a construct signature is constructed by it.
        if type_id == TYPE_NONE
            && callee != TYPE_NONE
            && (self.builder.type_field(callee, TY_FLAGS) & TYF_UNION) == 0
        {
            let signature = self.signature_of(callee, TP_CONSTRUCT, MEMBER_LOOKUP_DEPTH);

            if signature != TYPE_NONE {
                // What each argument yields helps tell signatures apart.
                for i in 0..types.len() {
                    let arg = types[i];

                    if arg != TYPE_NONE
                        && !self.yielded.contains_key(&arg)
                        && (self.builder.type_field(self.aliased_type(arg), TY_SHAPE)
                            & (TYS_ARRAY | TYS_TUPLE))
                            == 0
                    {
                        let yielded = self.element_type(arg);

                        self.yielded.insert(arg, yielded);
                    }
                }

                type_id = self.constructed_through(signature, node, &types);
            }
        }

        // `new C()` for a class imported from a file whose buffer was
        // given: an instance of that class, named as an annotation names
        // it and carrying any written type arguments.
        if type_id == TYPE_NONE
            && callee != TYPE_NONE
            && (self.builder.type_field(callee, TY_SHAPE) & TYS_FOREIGN) != 0
        {
            let symbol = self.builder.type_field(callee, TY_SYMBOL) - 1;

            type_id = self.imported_instance(symbol, ast.field(node, NODE_C), node);
        }

        // `new Map()` with no local `Map`: the standard library's.
        if type_id == TYPE_NONE
            && ast.kind(callee_node) == N_IDENTIFIER
            && self.is_unresolved(callee_node)
        {
            let name_units = ast.name(callee_node);

            // A value with no type of its name, `Proxy`, makes no such type.
            if self.names_lib_type(&name_units)
                && self
                    .library
                    .is_none_or(|library| self.foreign_declared(library, &name_units) != TYPE_NONE)
            {
                let args_node = ast.field(node, NODE_C);
                let mut arg_ids: Vec<u32> = Vec::new();

                if args_node != 0 {
                    let list = ast.field(args_node, NODE_A);
                    let list_size = ast.raw_list_size(list);

                    for i in 0..list_size {
                        let item = ast.raw_list_item(list, i);

                        arg_ids.push(self.convert(item));
                    }
                }

                let symbol = {
                    let name_id = self.builder.intern(&name_units);

                    self.builder.intern_symbol(name_id, TYO_LIB, 0, 0, 0)
                };
                let shape = TYS_REFERENCE
                    | if is_ascii_name(&name_units, "Array")
                        || is_ascii_name(&name_units, "ReadonlyArray")
                    {
                        TYS_ARRAY
                    } else {
                        0
                    };

                type_id = if arg_ids.is_empty() {
                    self.builder
                        .intern_type(TYF_OBJECT, shape, symbol + 1, 0, 0)
                } else {
                    let pool = self.builder.pool_list(&arg_ids);
                    let handle = self.handle(node);

                    self.builder
                        .add_type(TYF_OBJECT, shape, symbol + 1, pool, 0, 0, 0, handle)
                };
            }
        }

        self.record(node, type_id);

        type_id
    }

    /// Whether a parameter of a function states no type: a name, a
    /// destructuring pattern, or a rest with no annotation, with or
    /// without a default.
    fn waits_for_type(&self, parameter: u32) -> bool {
        let ast = self.ast;
        let binding = if ast.kind(parameter) == N_ASSIGNMENT_PATTERN {
            ast.field(parameter, NODE_A)
        } else {
            parameter
        };
        let kind = ast.kind(binding);

        (kind == N_IDENTIFIER
            || kind == N_OBJECT_PATTERN
            || kind == N_ARRAY_PATTERN
            || kind == N_REST_ELEMENT)
            && ast.field(binding, NODE_B) == 0
    }

    /// Whether a function reads `this`, outside any function or class
    /// inside it that has a `this` of its own.
    fn mentions_this(&self, node: u32) -> bool {
        let ast = self.ast;
        let kind = ast.kind(node);

        match kind {
            N_THIS_EXPRESSION => return true,

            N_FUNCTION_EXPRESSION
            | N_FUNCTION_DECLARATION
            | N_CLASS_EXPRESSION
            | N_CLASS_DECLARATION => return false,

            _ => {}
        }

        let base = kind as usize * SLOT_COUNT;

        for slot in 0..SLOT_COUNT {
            let shape = u32::from(SLOT_TABLE[base + slot]);

            if shape == SLOT_NODE {
                let child = ast.field(node, NODE_A + slot);

                if child != 0 && self.mentions_this(child) {
                    return true;
                }
            } else if shape == SLOT_LIST {
                let list = ast.field(node, NODE_A + slot);
                let size = ast.raw_list_size(list);

                for i in 0..size {
                    let child = ast.raw_list_item(list, i);

                    if child != 0 && self.mentions_this(child) {
                        return true;
                    }
                }
            }
        }

        false
    }

    /// Which arguments of a call are functions that wait for what the call
    /// says of them: a function expression or an arrow function with a
    /// parameter that states no type, and a function expression that reads
    /// a `this` it does not declare. `None` when none waits or a spread
    /// makes the positions uncertain.
    fn context_sensitive(&self, args: u32) -> Option<Vec<bool>> {
        let ast = self.ast;
        let size = ast.raw_list_size(args);
        let mut waiting: Vec<bool> = Vec::with_capacity(size as usize);
        let mut any = false;

        for i in 0..size {
            let arg = ast.raw_list_item(args, i);
            let kind = ast.kind(arg);
            let mut waits = false;

            if kind == N_SPREAD_ELEMENT {
                return None;
            }

            if kind == N_ARROW_FUNCTION_EXPRESSION || kind == N_FUNCTION_EXPRESSION {
                let params = ast.field(arg, NODE_B);
                let count = ast.raw_list_size(params);
                let mut j = 0;

                while j < count && !waits {
                    waits = self.waits_for_type(ast.raw_list_item(params, j));
                    j += 1;
                }

                if !waits
                    && kind == N_FUNCTION_EXPRESSION
                    && (count == 0 || !self.is_this_parameter(ast.raw_list_item(params, 0)))
                {
                    waits = self.mentions_this(ast.field(arg, NODE_C));
                }
            }

            waiting.push(waits);
            any |= waits;
        }

        if any {
            Some(waiting)
        } else {
            None
        }
    }

    /// How a signature takes the argument at one of its parameters: the
    /// `PARAMETER_*` marker at a position among the parameter types.
    fn parameter_marker(&self, signature: u32, index: u32) -> u32 {
        let markers = self.builder.parameter_markers(signature);

        if markers == 0 || index >= self.builder.pool_count(markers) {
            PARAMETER_REQUIRED
        } else {
            self.builder.pool_item(markers, index)
        }
    }

    /// The function type a signature takes at one of its parameters: the
    /// parameter's type once `null` and `undefined` are set aside — a
    /// callback that may be left out is still a callback — when that is
    /// one function with no type parameters of its own. `TYPE_NONE` when
    /// the parameter takes anything else.
    fn callback_at(&self, signature: u32, index: u32) -> u32 {
        let written = self
            .builder
            .pool_item(self.builder.type_field(signature, TY_DATA0), index);
        let expected = if written == TYPE_NONE {
            TYPE_NONE
        } else {
            self.given_part(written)
        };

        if expected == TYPE_NONE
            || (self.builder.type_field(expected, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
            || !self.own_parameters(expected).is_empty()
        {
            TYPE_NONE
        } else {
            expected
        }
    }

    /// Whether several signatures pass the functions written as arguments
    /// the same things: at each such argument, a callback with the same
    /// parameter types, taken the same way.
    fn pass_the_same(&self, signatures: &[u32], waiting: &[bool]) -> bool {
        for i in 0..waiting.len() as u32 {
            if !waiting[i as usize] {
                continue;
            }

            let mut first = TYPE_NONE;

            for (j, &signature) in signatures.iter().enumerate() {
                let start = u32::from(self.parameter_marker(signature, 0) == PARAMETER_THIS);

                if start + i
                    >= self
                        .builder
                        .pool_count(self.builder.type_field(signature, TY_DATA0))
                    || self.parameter_marker(signature, start + i) == PARAMETER_REST
                {
                    return false;
                }

                let callback = self.callback_at(signature, start + i);

                if callback == TYPE_NONE {
                    return false;
                }

                if j == 0 {
                    first = callback;
                    continue;
                }

                let pool = self.builder.type_field(callback, TY_DATA0);
                let other = self.builder.type_field(first, TY_DATA0);
                let count = self.builder.pool_count(pool);

                if count != self.builder.pool_count(other) {
                    return false;
                }

                for k in 0..count {
                    if self.parameter_marker(callback, k) != self.parameter_marker(first, k)
                        || !self.same_type(
                            self.builder.pool_item(pool, k),
                            self.builder.pool_item(other, k),
                            MEMBER_LOOKUP_DEPTH,
                        )
                    {
                        return false;
                    }
                }
            }
        }

        true
    }

    /// Gives the functions written as arguments of a call the types their
    /// parameters take from the signature they are passed to: `x` in
    /// `names.map(x => x.length)` is a `string`, because `map` passes
    /// its callback one.
    ///
    /// The signature's own type parameters stand as what the arguments
    /// already typed say they are, and a parameter whose type still
    /// mentions one nothing has said is given no type. So is a parameter
    /// the function writes a type or a default for, a parameter with no
    /// counterpart, and every parameter from a rest of the function's own.
    /// Returns which of the signature's own type parameters a parameter
    /// was typed by, `None` when none was.
    fn give_context(
        &mut self,
        signature: u32,
        call: u32,
        given: &[u32],
        waiting: &[bool],
        several: bool,
    ) -> Option<Vec<bool>> {
        let ast = self.ast;
        let pool = self.builder.type_field(signature, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let start = u32::from(self.parameter_marker(signature, 0) == PARAMETER_THIS);
        let from = self.own_parameters(signature);
        let mut to: Option<Vec<u32>> = None;

        // Which of them a parameter is typed by, where one signature is.
        let mut marks: Option<Vec<bool>> = if several || from.is_empty() {
            None
        } else {
            Some(vec![false; from.len()])
        };

        if several {
            // Nothing says which signature's they would be.
        } else if !from.is_empty() && ast.field(call, NODE_C) != 0 {
            // Written on the call, they are what they are written as.
            let written = self.type_arguments(ast.field(call, NODE_C));

            to = Some(
                (0..from.len())
                    .map(|i| {
                        if i < written.len() {
                            written[i]
                        } else {
                            TYPE_NONE
                        }
                    })
                    .collect(),
            );
        } else if !from.is_empty() {
            to = self.infer_values(
                from.clone(),
                signature,
                call,
                given,
                TYPE_NONE,
                Some(waiting),
                None,
            );
        }

        let args = ast.field(call, NODE_B);

        for i in 0..waiting.len() as u32 {
            if !waiting[i as usize]
                || start + i >= count
                || self.parameter_marker(signature, start + i) == PARAMETER_REST
            {
                continue;
            }

            let mut expected = self.callback_at(signature, start + i);

            // Several function types that take the same things are one.
            if expected == TYPE_NONE {
                expected = self.agreed_callback(signature, start + i);
            }

            if expected == TYPE_NONE {
                continue;
            }

            let types = self.builder.type_field(expected, TY_DATA0);
            let size = self.builder.pool_count(types);
            let first = u32::from(self.parameter_marker(expected, 0) == PARAMETER_THIS);
            let callback = ast.raw_list_item(args, i);
            let params = ast.field(callback, NODE_B);
            let written = ast.raw_list_size(params);

            // A `this` the function declares for itself takes no argument.
            let own = u32::from(written > 0 && self.is_this_parameter(ast.raw_list_item(params, 0)));

            // What `this` is inside a function the signature says it for.
            if first == 1 && own == 0 && ast.kind(callback) == N_FUNCTION_EXPRESSION {
                let written_this = self.builder.pool_item(types, 0);
                let type_id = self.context_type(written_this, &from, &to, &mut marks);

                if type_id != TYPE_NONE {
                    self.contextual_this.insert(callback, type_id);
                }
            }

            // The array a rest parameter collects, and what each element is.
            let mut collected = TYPE_NONE;
            let mut element = TYPE_NONE;
            let mut collecting = false;

            for j in own..written {
                let parameter = ast.raw_list_item(params, j);
                let at = first + j - own;

                if !collecting && at >= size {
                    break;
                }

                if !collecting && self.parameter_marker(expected, at) == PARAMETER_REST {
                    let rest = self.builder.pool_item(types, at);
                    let array = if rest == TYPE_NONE {
                        TYPE_NONE
                    } else {
                        self.aliased_type(rest)
                    };

                    // Only an array says what each argument is.
                    if array == TYPE_NONE
                        || (self.builder.type_field(array, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE))
                            != TYS_ARRAY
                    {
                        break;
                    }

                    collecting = true;
                    collected = rest;
                    element = self
                        .builder
                        .pool_item(self.builder.type_field(array, TY_DATA0), 0);
                }

                // A parameter with a default is the name the default is for.
                let defaulted = ast.kind(parameter) == N_ASSIGNMENT_PATTERN;
                let binding = if defaulted {
                    ast.field(parameter, NODE_A)
                } else {
                    parameter
                };
                let kind = ast.kind(binding);

                // A rest of its own collects everything from here on.
                if kind == N_REST_ELEMENT {
                    let argument = ast.field(binding, NODE_A);

                    if ast.field(binding, NODE_B) == 0 && ast.kind(argument) == N_IDENTIFIER {
                        let spread = if collecting {
                            collected
                        } else {
                            self.context_rest(expected, at)
                        };
                        let type_id = self.context_type(spread, &from, &to, &mut marks);

                        self.bind_context(argument, type_id, type_id);
                    }

                    break;
                }

                if (kind != N_IDENTIFIER && kind != N_OBJECT_PATTERN && kind != N_ARRAY_PATTERN)
                    || ast.field(binding, NODE_B) != 0
                {
                    continue;
                }

                let given_type = if collecting {
                    element
                } else {
                    self.builder.pool_item(types, at)
                };
                let passed = self.context_type(given_type, &from, &to, &mut marks);

                // A default stands in for `undefined` wherever the name is
                // read; the parameter itself is still what it is passed.
                let type_id = if defaulted {
                    self.without_undefined(passed)
                } else {
                    passed
                };

                if kind == N_IDENTIFIER {
                    self.bind_context(binding, type_id, passed);

                    // Typing the default must not read the name as a use.
                    if passed != type_id {
                        self.contextual_passed.insert(binding);
                    }
                } else if type_id != TYPE_NONE {
                    // A pattern binds its names when the function is typed.
                    self.contextual_patterns.insert(binding, type_id);
                }
            }
        }

        marks.filter(|marks| marks.contains(&true))
    }

    /// What a function written as an argument is given at one place: the
    /// type the signature writes there, with the signature's own type
    /// parameters replaced by what the arguments already typed say they
    /// are. `marks` notes which of them the type mentions. `TYPE_NONE`
    /// when the type mentions a parameter nothing has said.
    fn context_type(
        &mut self,
        type_id: u32,
        from: &[u32],
        to: &Option<Vec<u32>>,
        marks: &mut Option<Vec<bool>>,
    ) -> u32 {
        if type_id == TYPE_NONE || from.is_empty() {
            return type_id;
        }

        // A parameter typed by one of them settles it.
        if let Some(marks) = marks.as_mut() {
            for k in 0..from.len() {
                if self.instantiate(type_id, &[from[k]], &[TYPE_NONE], MEMBER_LOOKUP_DEPTH)
                    == TYPE_NONE
                {
                    marks[k] = true;
                }
            }
        }

        match to {
            None => self.without_parameters(type_id, from),
            Some(to) => self.instantiate(type_id, from, to, MEMBER_LOOKUP_DEPTH),
        }
    }

    /// Gives a parameter of a function written as an argument its type,
    /// unless something has typed it already: `type_id` is what a read of
    /// the name has, and `passed` what the parameter itself has.
    fn bind_context(&mut self, parameter: u32, type_id: u32, passed: u32) {
        let symbol = self.declared_symbol(parameter);

        if type_id != TYPE_NONE
            && symbol != -1
            && self.builder.symbol_type(symbol as u32) == TYPE_NONE
        {
            self.builder.set_symbol_type(symbol as u32, type_id);
            self.record(parameter, passed);
        }
    }

    /// What a rest parameter of a function written as an argument collects
    /// from the parameters a signature passes, one position on: a tuple of
    /// them, when each is one the signature always passes. `TYPE_NONE`
    /// when a parameter from there on may be left out, is a rest, or has
    /// no type.
    fn context_rest(&mut self, expected: u32, at: u32) -> u32 {
        let types = self.builder.type_field(expected, TY_DATA0);
        let size = self.builder.pool_count(types);
        let mut elements: Vec<u32> = Vec::new();

        for i in at..size {
            let type_id = self.builder.pool_item(types, i);

            if type_id == TYPE_NONE || self.parameter_marker(expected, i) != PARAMETER_REQUIRED {
                return TYPE_NONE;
            }

            elements.push(type_id);
        }

        if elements.is_empty() {
            return TYPE_NONE;
        }

        let pool = self.builder.pool_list(&elements);

        self.builder
            .add_type(TYF_OBJECT, TYS_TUPLE, 0, pool, 0, 0, 0, 0)
    }

    /// The function type a signature takes at one of its parameters, when
    /// the parameter is a union of function types that all take the same
    /// things: `((x: number) => void) | ((x: number) => string)`. They may
    /// return what they like. `TYPE_NONE` when the parameter is no such
    /// union.
    fn agreed_callback(&self, signature: u32, index: u32) -> u32 {
        let written = self
            .builder
            .pool_item(self.builder.type_field(signature, TY_DATA0), index);

        if written == TYPE_NONE {
            return TYPE_NONE;
        }

        let named = self.aliased_type(written);

        if (self.builder.type_field(named, TY_FLAGS) & TYF_UNION) == 0 {
            return TYPE_NONE;
        }

        let pool = self.builder.type_field(named, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let mut found = TYPE_NONE;

        for i in 0..count {
            let part = self.builder.pool_item(pool, i);

            if (self.builder.type_field(part, TY_FLAGS) & !TYF_NULLISH) == 0 {
                continue;
            }

            let candidate = self.aliased_type(part);

            if (self.builder.type_field(candidate, TY_SHAPE)
                & (TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED))
                != TYS_FUNCTION
                || !self.own_parameters(candidate).is_empty()
            {
                return TYPE_NONE;
            }

            if found == TYPE_NONE {
                found = candidate;
                continue;
            }

            let types = self.builder.type_field(found, TY_DATA0);
            let other = self.builder.type_field(candidate, TY_DATA0);
            let size = self.builder.pool_count(types);

            if self.builder.pool_count(other) != size {
                return TYPE_NONE;
            }

            for j in 0..size {
                if self.builder.pool_item(types, j) != self.builder.pool_item(other, j)
                    || self.parameter_marker(found, j) != self.parameter_marker(candidate, j)
                {
                    return TYPE_NONE;
                }
            }
        }

        found
    }

    /// A type with `undefined` taken out of it, as a default takes it out
    /// of what a parameter is given.
    fn without_undefined(&mut self, type_id: u32) -> u32 {
        if type_id < TYPE_INTRINSIC_COUNT
            || (self.builder.type_field(type_id, TY_FLAGS) & TYF_UNION) == 0
        {
            return type_id;
        }

        let pool = self.builder.type_field(type_id, TY_DATA0);
        let count = self.builder.pool_count(pool);
        let kept: Vec<u32> = (0..count)
            .map(|i| self.builder.pool_item(pool, i))
            .filter(|&part| part != TYPE_UNDEFINED)
            .collect();

        if kept.len() as u32 == count {
            type_id
        } else {
            self.union(&kept, 0)
        }
    }

    /// Whether a parameter is the `this` a function declares.
    fn is_this_parameter(&self, parameter: u32) -> bool {
        self.ast.kind(parameter) == N_IDENTIFIER && is_ascii_name(&self.ast.name(parameter), "this")
    }

    /// The type parameters a signature declares of its own: empty when it
    /// declares none, or was read from no node that could.
    fn own_parameters(&self, signature: u32) -> Vec<u32> {
        // A function rewritten with its own parameters names the new ones.
        if let Some(rewritten) = self.rewritten_own.get(&signature) {
            return rewritten.clone();
        }

        let ast = self.ast;
        let handle = self.builder.type_field(signature, TY_NODE);

        // A function from another buffer has them named in the index.
        if handle == 0 {
            let run = self.builder.type_parameters(signature);

            return if run == 0 {
                Vec::new()
            } else {
                (1..self.builder.pool_count(run))
                    .map(|i| self.builder.pool_item(run, i))
                    .collect()
            };
        }

        let node = ast.node_at_handle(handle);

        match ast.kind(node) {
            N_TS_FUNCTION_TYPE
            | N_TS_CALL_SIGNATURE_DECLARATION
            | N_TS_CONSTRUCT_SIGNATURE_DECLARATION => {
                self.parameter_types(ast.field(node, NODE_C))
            }
            N_FUNCTION_DECLARATION
            | N_FUNCTION_EXPRESSION
            | N_ARROW_FUNCTION_EXPRESSION
            | N_TS_DECLARE_FUNCTION
            | N_TS_EMPTY_BODY_FUNCTION_EXPRESSION
            | N_TS_METHOD_SIGNATURE => self.parameter_types(ast.field(node, NODE_D)),
            _ => Vec::new(),
        }
    }

    /// What a call returns once the type arguments written on it stand in
    /// for the signature's own type parameters. A parameter the call writes
    /// no argument for takes its default, which may name a parameter before
    /// it. `TYPE_NONE` when the return type mentions a parameter with
    /// neither an argument nor a default.
    fn written_arguments(&mut self, signature: u32, args_node: u32, returns: u32) -> u32 {
        let from = self.own_parameters(signature);

        if from.is_empty() {
            return returns;
        }

        let args = self.type_arguments(args_node);
        let mut to: Vec<u32> = Vec::new();

        for i in 0..from.len() {
            if i < args.len() {
                to.push(args[i]);
            } else if from[i] == TYPE_NONE {
                to.push(TYPE_NONE);
            } else {
                let fallback = self.builder.type_field(from[i], TY_DATA1);
                let value = self.instantiate(fallback, &from[..i], &to, MEMBER_LOOKUP_DEPTH);
                let value = self.settled(value);

                to.push(value);
            }
        }

        self.instantiate(returns, &from, &to, MEMBER_LOOKUP_DEPTH)
    }

    /// What a tagged template produces: what its tag returns. Type
    /// arguments written after the tag stand in for the tag's own type
    /// parameters; none are inferred, so a return type that mentions one
    /// the template does not write leaves the template untyped.
    /// `TYPE_NONE` when the tag is not one function with a return type.
    fn tagged_result(&mut self, tag: u32, args_node: u32) -> u32 {
        if tag == TYPE_NONE {
            return TYPE_NONE;
        }

        // A template tagged by an `any` is `any`.
        if tag == TYPE_ANY {
            return TYPE_ANY;
        }

        let shape = self.builder.type_field(tag, TY_SHAPE);

        if (self.builder.type_field(tag, TY_FLAGS) & TYF_UNION) != 0
            || (shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) != TYS_FUNCTION
        {
            return TYPE_NONE;
        }

        let mut type_id = self.builder.type_field(tag, TY_DATA1);

        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        if (shape & TYS_OVERLOADED) == 0 {
            let from = self.own_parameters(tag);

            if args_node != 0 {
                type_id = self.written_arguments(tag, args_node, type_id);
            } else if !from.is_empty() {
                let none = vec![TYPE_NONE; from.len()];

                type_id = self.instantiate(type_id, &from, &none, MEMBER_LOOKUP_DEPTH);
            }
        } else if args_node != 0 {
            return TYPE_NONE;
        }

        // A predicate returns the plain value, as in any call.
        if type_id != TYPE_NONE
            && (self.builder.type_field(type_id, TY_SHAPE) & TYS_PREDICATE) != 0
        {
            return if (self.builder.type_field(type_id, TY_FLAGS) & TYF_VOID) != 0 {
                TYPE_VOID
            } else {
                TYPE_BOOLEAN
            };
        }

        type_id
    }

    /// A type, where it holds none of some type parameters: `TYPE_NONE`
    /// when it mentions one of them.
    fn without_parameters(&mut self, type_id: u32, parameters: &[u32]) -> u32 {
        if parameters.is_empty() {
            return type_id;
        }

        let none = vec![TYPE_NONE; parameters.len()];

        self.instantiate(type_id, parameters, &none, MEMBER_LOOKUP_DEPTH)
    }

    /// The parameter list of a signature of any written kind, `None` for a
    /// signature read from no node that has one.
    fn parameter_list(&self, signature: u32) -> Option<u32> {
        let ast = self.ast;
        let handle = self.builder.type_field(signature, TY_NODE);

        if handle == 0 {
            return None;
        }

        let node = ast.node_at_handle(handle);

        match ast.kind(node) {
            N_TS_FUNCTION_TYPE
            | N_TS_CALL_SIGNATURE_DECLARATION
            | N_TS_CONSTRUCT_SIGNATURE_DECLARATION => Some(ast.field(node, NODE_A)),
            N_FUNCTION_DECLARATION
            | N_FUNCTION_EXPRESSION
            | N_ARROW_FUNCTION_EXPRESSION
            | N_TS_DECLARE_FUNCTION
            | N_TS_EMPTY_BODY_FUNCTION_EXPRESSION
            | N_TS_METHOD_SIGNATURE => Some(ast.field(node, NODE_B)),
            _ => None,
        }
    }

    /// What a call returns once the signature's own type parameters are
    /// inferred from the arguments. A parameter is inferred only where
    /// every argument that bears on it says the same type. One no argument
    /// bears on takes its default, then its constraint, then `unknown`. A
    /// literal type is kept or widened by the checker's rule, and where
    /// that turns on whether a literal type came from a literal expression,
    /// which is not tracked, the parameter is left unknown. `TYPE_NONE`
    /// when the return type mentions a parameter that could not be
    /// inferred: the call never returns the callee's own type parameter.
    fn inferred_arguments(&mut self, signature: u32, call: u32, args: &[u32], returns: u32) -> u32 {
        let from = self.own_parameters(signature);

        if from.is_empty() {
            return returns;
        }

        let none = vec![TYPE_NONE; from.len()];

        // A return type that mentions none of them is what it is.
        if self.instantiate(returns, &from, &none, MEMBER_LOOKUP_DEPTH) != TYPE_NONE {
            return returns;
        }

        let fixed = self.fixed.clone();

        match self.infer_values(
            from.clone(),
            signature,
            call,
            args,
            returns,
            None,
            fixed.as_deref(),
        ) {
            Some(to) => self.instantiate(returns, &from, &to, MEMBER_LOOKUP_DEPTH),
            None => TYPE_NONE,
        }
    }

    /// What the arguments of a call say each of some type parameters is:
    /// one type ID for each, `TYPE_NONE` for one left unknown, and `None`
    /// when the arguments cannot be matched at all. `signature` is
    /// `TYPE_NONE` for a call that takes no argument, and `returns` for a
    /// constructor.
    fn infer_values(
        &mut self,
        from: Vec<u32>,
        signature: u32,
        call: u32,
        args: &[u32],
        returns: u32,
        waiting: Option<&[bool]>,
        fixed: Option<&[bool]>,
    ) -> Option<Vec<u32>> {
        let size_of = from.len();
        let mut state = Inference {
            from,
            none: vec![TYPE_NONE; size_of],
            found: vec![TYPE_NONE; size_of],
            nested: vec![false; size_of],
            fresh: vec![true; size_of],
            mixed: vec![false; size_of],
        };

        let ast = self.ast;
        let listed = if signature == TYPE_NONE {
            Some(0)
        } else {
            self.parameter_list(signature)
        };

        // A signature read from another buffer has no list to read, and
        // says how it takes its arguments in its markers.
        let marked = listed.is_none();
        let params = listed.unwrap_or(0);
        let list = ast.field(call, NODE_B);
        let pool = self.builder.type_field(signature, TY_DATA0);
        let mut size = 0;
        let mut start = 0u32;

        if marked {
            size = self.builder.pool_count(pool);

            if self.parameter_marker(signature, 0) == PARAMETER_THIS {
                start = 1;
            }
        } else if signature != TYPE_NONE {
            size = ast.raw_list_size(params);
        }

        // A `this` parameter takes no argument.
        if !marked && size > 0 {
            let first = ast.raw_list_item(params, 0);

            if ast.kind(first) == N_IDENTIFIER && ast.name(first) == [116, 104, 105, 115] {
                start = 1;
            }
        }

        // The element a rest parameter collects, once one is reached.
        let mut rest = TYPE_NONE;
        let mut collecting = false;

        for i in 0..args.len() as u32 {
            let arg = ast.raw_list_item(list, i);
            let kind = ast.kind(arg);

            if kind == N_SPREAD_ELEMENT {
                return None;
            }

            let fresh = kind == N_LITERAL
                || kind == N_TEMPLATE_LITERAL
                || (kind == N_UNARY_EXPRESSION && ast.kind(ast.field(arg, NODE_A)) == N_LITERAL);
            let mut parameter = TYPE_NONE;

            if !collecting {
                if start + i >= size {
                    return None;
                }

                let collects = if marked {
                    self.parameter_marker(signature, start + i) == PARAMETER_REST
                } else {
                    let mut written = ast.raw_list_item(params, start + i);

                    if ast.kind(written) == N_TS_PARAMETER_PROPERTY {
                        written = ast.field(written, NODE_A);
                    }

                    ast.kind(written) == N_REST_ELEMENT
                };

                parameter = self.builder.pool_item(pool, start + i);

                if collects {
                    collecting = true;

                    let collected = if parameter == TYPE_NONE {
                        TYPE_NONE
                    } else {
                        self.aliased_type(parameter)
                    };

                    if collected != TYPE_NONE
                        && (self.builder.type_field(collected, TY_SHAPE) & TYS_ARRAY) != 0
                    {
                        rest = self
                            .builder
                            .pool_item(self.builder.type_field(collected, TY_DATA0), 0);
                    } else if self.mentions(parameter, &state) {
                        return None;
                    }
                }
            }

            // An argument still to be typed says nothing yet.
            if waiting.is_some_and(|waiting| waiting[i as usize]) {
                continue;
            }

            let against = if collecting { rest } else { parameter };

            // An array literal of array literals, where the parameter
            // collects tuples, is read row by row as the tuples it holds.
            let rows = self.row_literals.get(&args[i as usize]).cloned();
            let tuple = match &rows {
                Some(rows) => self.row_tuple(against, rows[0].len()),
                None => TYPE_NONE,
            };

            if let (Some(rows), true) = (rows, tuple != TYPE_NONE) {
                let items = self.builder.type_field(tuple, TY_DATA0);

                for row in &rows {
                    for (p, &position) in row.iter().enumerate() {
                        let item = self.builder.pool_item(items, p as u32);

                        if !self.infer(item, position, &mut state, false, false) {
                            return None;
                        }
                    }
                }

                continue;
            }

            if !self.infer(against, args[i as usize], &mut state, true, fresh) {
                return None;
            }
        }

        let mut to: Vec<u32> = Vec::new();

        for i in 0..size_of {
            let parameter = state.from[i];
            let constraint = if parameter == TYPE_NONE {
                TYPE_NONE
            } else {
                self.builder.type_field(parameter, TY_DATA0)
            };
            let mut value = state.found[i];

            // Handed straight back, the literals would be a union of them.
            if state.mixed[i] && self.returns_directly(returns, parameter) {
                value = TYPE_NONE;
            }

            if value == TYPE_NONE && waiting.is_some() {
                // Left for the arguments still to be typed.
            } else if value == TYPE_NONE {
                let fallback = if parameter == TYPE_NONE {
                    TYPE_NONE
                } else {
                    self.builder.type_field(parameter, TY_DATA1)
                };

                // No argument says: its default, its constraint, or unknown.
                if fallback != TYPE_NONE || constraint != TYPE_NONE {
                    let earlier = state.from[..i].to_vec();

                    value = self.instantiate(
                        if fallback != TYPE_NONE {
                            fallback
                        } else {
                            constraint
                        },
                        &earlier,
                        &to,
                        MEMBER_LOOKUP_DEPTH,
                    );
                    value = self.settled(value);
                } else {
                    value = if parameter == TYPE_NONE {
                        TYPE_NONE
                    } else {
                        TYPE_UNKNOWN
                    };
                }
            } else if (self.builder.type_field(value, TY_FLAGS) & (TYF_LITERAL | TYF_ENUM_LITERAL))
                != 0
                && !state.nested[i]
                && (fixed.is_some_and(|fixed| fixed[i])
                    || !self.returns_directly(returns, parameter))
            {
                // A literal inferred at the top of a parameter's type, for
                // a type parameter the return type only holds inside
                // another, or one a callback's parameter was typed by
                // before the call was: the checker widens it when it came
                // from a literal expression, unless the constraint is a
                // primitive.
                if constraint == TYPE_NONE {
                    value = if state.fresh[i] {
                        self.widen(value)
                    } else {
                        TYPE_NONE
                    };
                } else {
                    let flags = self.builder.type_field(constraint, TY_FLAGS);

                    if (flags & TYF_UNKNOWN) != 0
                        || (flags
                            & (TYF_STRING_LIKE
                                | TYF_NUMBER_LIKE
                                | TYF_BIGINT_LIKE
                                | TYF_BOOLEAN_LIKE
                                | TYF_ENUM_LIKE))
                            == 0
                    {
                        value = TYPE_NONE;
                    }
                }
            }

            to.push(value);
        }

        Some(to)
    }

    /// A default or a constraint a type parameter falls back to, where it
    /// mentions no type parameter. One that still does names a parameter
    /// of another declaration — `then<R = T>()` in a class of `T` — and a
    /// member read through `P<string>` rewrote the method for `string`
    /// without rewriting the method's own parameters, so the `T` there
    /// stands for nothing the call can name.
    fn settled(&self, type_id: u32) -> u32 {
        if type_id != TYPE_NONE && self.holds_parameter(type_id, MEMBER_LOOKUP_DEPTH) {
            TYPE_NONE
        } else {
            type_id
        }
    }

    /// Whether a type holds a type parameter anywhere in it: in a union or
    /// an intersection, in the arguments of a reference, in a tuple, in a
    /// function's parameters and return type, or in an object type's
    /// members. `true` too for a type nested too deep to tell.
    fn holds_parameter(&self, type_id: u32, depth: u32) -> bool {
        if type_id < TYPE_INTRINSIC_COUNT {
            return false;
        }

        if depth == 0 {
            return true;
        }

        let builder = &self.builder;
        let flags = builder.type_field(type_id, TY_FLAGS);
        let shape = builder.type_field(type_id, TY_SHAPE);
        let pool = builder.type_field(type_id, TY_DATA0);

        if (flags & TYF_TYPE_PARAMETER) != 0 {
            return true;
        }

        if (shape & TYS_PREDICATE) != 0 {
            return self.holds_parameter(builder.type_field(type_id, TY_DATA1), depth - 1);
        }

        let callable = (shape & (TYS_FUNCTION | TYS_CONSTRUCTOR)) == TYS_FUNCTION;

        if callable
            || (flags & (TYF_UNION | TYF_INTERSECTION)) != 0
            || (shape & (TYS_REFERENCE | TYS_TUPLE)) != 0
        {
            let count = if pool == 0 {
                0
            } else {
                builder.pool_count(pool)
            };

            for i in 0..count {
                if self.holds_parameter(builder.pool_item(pool, i), depth - 1) {
                    return true;
                }
            }

            return callable
                && self.holds_parameter(builder.type_field(type_id, TY_DATA1), depth - 1);
        }

        if (shape & TYS_ANONYMOUS) == 0 || (flags & TYF_OBJECT) == 0 {
            return false;
        }

        let first = builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = builder.type_field(type_id, TY_MEMBER_COUNT);

        (0..count)
            .any(|i| self.holds_parameter(builder.member_field(first + i, TM_TYPE), depth - 1))
    }

    /// Whether a type holds any of the type parameters being inferred, or
    /// is nested too deep to tell.
    fn mentions(&mut self, type_id: u32, state: &Inference) -> bool {
        type_id != TYPE_NONE
            && self.instantiate(type_id, &state.from, &state.none, MEMBER_LOOKUP_DEPTH)
                == TYPE_NONE
    }

    /// Whether a return type is a type parameter, or a union that holds it
    /// as a constituent.
    fn returns_directly(&self, returns: u32, parameter: u32) -> bool {
        if returns == parameter {
            return true;
        }

        if returns == TYPE_NONE {
            return false;
        }

        if (self.builder.type_field(returns, TY_FLAGS) & TYF_UNION) == 0 {
            return false;
        }

        let pool = self.builder.type_field(returns, TY_DATA0);
        let count = self.builder.pool_count(pool);

        for i in 0..count {
            if self.builder.pool_item(pool, i) == parameter {
                return true;
            }
        }

        false
    }

    /// Whether every element of a tuple is required and none is a rest.
    fn tuple_plain(&self, type_id: u32) -> bool {
        let size = self.tuple_size(type_id);
        let mut list = 0u32;

        if self.builder.type_field(type_id, TY_DATA1) == 0 {
            if self.builder.type_field(type_id, TY_NODE) == 0 {
                return false;
            }

            list = self.tuple_list(type_id);
        }

        for i in 0..size {
            if self.tuple_rest(type_id, list, i) || self.tuple_optional(type_id, list, i) {
                return false;
            }
        }

        true
    }

    /// The union of an object type's members' types: what a string index
    /// signature of the type would hold. An optional member adds no
    /// `undefined`, as the checker adds none.
    fn member_union(&mut self, type_id: u32) -> u32 {
        let first = self.builder.type_field(type_id, TY_MEMBER_FIRST);
        let count = self.builder.type_field(type_id, TY_MEMBER_COUNT);
        let parts: Vec<u32> = (0..count)
            .map(|i| self.builder.member_field(first + i, TM_TYPE))
            .collect();

        self.union(&parts, 0)
    }

    /// Notes what one argument says a type parameter is: `false` when
    /// another argument said a different type.
    fn candidate(
        &mut self,
        at: usize,
        type_id: u32,
        state: &mut Inference,
        top: bool,
        fresh: bool,
    ) -> bool {
        let found = state.found[at];

        if found != TYPE_NONE && found != type_id {
            // One type written twice is one type.
            if self.same_type(found, type_id, MEMBER_LOOKUP_DEPTH) {
                return true;
            }

            // Two literals of one primitive are that primitive, where the
            // return type does not hand the parameter straight back.
            if (self.builder.type_field(found, TY_FLAGS) & TYF_LITERAL) != 0
                && (self.builder.type_field(type_id, TY_FLAGS) & TYF_LITERAL) != 0
            {
                let widened = self.widen(found);

                if widened != self.widen(type_id) {
                    return false;
                }

                state.found[at] = widened;
                state.nested[at] |= !top;
                state.mixed[at] = true;

                return true;
            }

            // A literal beside the primitive it is one of is that
            // primitive: `0` from one argument and `number` from what a
            // callback returns are `number`.
            if (self.builder.type_field(found, TY_FLAGS) & TYF_LITERAL) != 0
                && self.widen(found) == type_id
            {
                state.found[at] = type_id;
                state.nested[at] |= !top;

                return true;
            }

            return (self.builder.type_field(type_id, TY_FLAGS) & TYF_LITERAL) != 0
                && self.widen(type_id) == found;
        }

        state.found[at] = type_id;
        state.nested[at] |= !top;
        state.fresh[at] &= top && fresh;

        true
    }

    /// Whether the functions written as arguments of a call certainly
    /// return what a signature asks of them, once typed with what it
    /// passes them. The checker tries signatures in order and gives such a
    /// function its parameters' types from the first one the other
    /// arguments fit; that signature is the call's when what the function
    /// returns fits too, and when it does not, a later one is tried with
    /// the parameters left as they are.
    fn callbacks_fit(
        &mut self,
        signature: u32,
        call: u32,
        given: &[u32],
        waiting: &[bool],
        fixed: Option<&[bool]>,
    ) -> bool {
        let from = self.own_parameters(signature);
        let mut to: Option<Vec<u32>> = None;

        if !from.is_empty() {
            let returns = self.builder.type_field(signature, TY_DATA1);

            to = self.infer_values(from.clone(), signature, call, given, returns, None, fixed);

            if to.is_none() {
                return false;
            }
        }

        let count = self
            .builder
            .pool_count(self.builder.type_field(signature, TY_DATA0));
        let start = u32::from(self.parameter_marker(signature, 0) == PARAMETER_THIS);
        let single = TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED;

        for i in 0..waiting.len() as u32 {
            if !waiting[i as usize] {
                continue;
            }

            if start + i >= count || self.parameter_marker(signature, start + i) == PARAMETER_REST {
                return false;
            }

            let expected = self.callback_at(signature, start + i);
            let actual = if given[i as usize] == TYPE_NONE {
                TYPE_NONE
            } else {
                self.aliased_type(given[i as usize])
            };

            if expected == TYPE_NONE
                || actual == TYPE_NONE
                || (self.builder.type_field(actual, TY_SHAPE) & single) != TYS_FUNCTION
            {
                return false;
            }

            let mut wanted = self.builder.type_field(expected, TY_DATA1);

            if wanted != TYPE_NONE {
                if let Some(to) = &to {
                    wanted = self.instantiate(wanted, &from, to, MEMBER_LOOKUP_DEPTH);
                }
            }

            let returned = self.builder.type_field(actual, TY_DATA1);

            if !self.return_fits(returned, wanted) {
                return false;
            }
        }

        true
    }

    /// Whether what a function returns certainly fits what it is asked to
    /// return: anything where nothing, `any`, or `unknown` is asked; the
    /// same type; a primitive or a literal of the primitive asked for.
    fn return_fits(&self, returned: u32, wanted: u32) -> bool {
        if wanted == TYPE_NONE {
            return false;
        }

        if wanted == TYPE_VOID || wanted == TYPE_ANY || wanted == TYPE_UNKNOWN {
            return true;
        }

        if returned == TYPE_NONE
            || (self.builder.type_field(wanted, TY_SHAPE) & TYS_PREDICATE) != 0
        {
            return false;
        }

        returned == wanted
            || returned == TYPE_ANY
            || returned == TYPE_NEVER
            || self.argument_fit(returned, wanted, &[]) == FIT_YES
            || self.same_type(returned, wanted, MEMBER_LOOKUP_DEPTH)
    }

    /// Reads what an argument's type says about the type parameters a
    /// parameter's type holds, matching the two types part for part: a
    /// parameter on its own takes the whole argument; beside `undefined` or
    /// `null` it takes what is left of the argument without them; and
    /// inside an array, a tuple, a reference of the same name, a function's
    /// return type, or an object type's member, it is read from the same
    /// place in the argument. `false` when the two cannot be matched, or
    /// two arguments disagree: nothing is then known of the call.
    fn infer(
        &mut self,
        parameter: u32,
        arg: u32,
        state: &mut Inference,
        top: bool,
        fresh: bool,
    ) -> bool {
        if parameter == TYPE_NONE {
            return true;
        }

        if let Some(at) = state.from.iter().position(|&id| id == parameter) {
            return arg != TYPE_NONE && self.candidate(at, arg, state, top, fresh);
        }

        if !self.mentions(parameter, state) {
            return true;
        }

        if arg == TYPE_NONE {
            return false;
        }

        // A generic alias is matched as what its arguments make it.
        let target = self.aliased_type(parameter);

        if target != parameter {
            return self.infer(target, arg, state, top, fresh);
        }

        let flags = self.builder.type_field(parameter, TY_FLAGS);
        let shape = self.builder.type_field(parameter, TY_SHAPE);
        let pool = self.builder.type_field(parameter, TY_DATA0);
        let actual = self.aliased_type(arg);
        let actual_flags = self.builder.type_field(actual, TY_FLAGS);
        let actual_shape = self.builder.type_field(actual, TY_SHAPE);
        let actual_pool = self.builder.type_field(actual, TY_DATA0);

        if (flags & TYF_UNION) != 0 {
            let count = self.builder.pool_count(pool);
            let mut naked: Option<usize> = None;
            let mut other = TYPE_NONE;
            let mut others = 0;

            // One parameter on its own, beside `undefined` and `null`.
            for i in 0..count {
                let part = self.builder.pool_item(pool, i);

                if let Some(found) = state.from.iter().position(|&id| id == part) {
                    if naked.is_some() {
                        return false;
                    }

                    naked = Some(found);
                } else if (self.builder.type_field(part, TY_FLAGS) & !TYF_NULLISH) != 0 {
                    other = part;
                    others += 1;
                }
            }

            // An object type written out member by member is matched
            // against the part that is a string index signature of a type
            // parameter, wherever in the union that part is.
            if self.is_listed(actual) {
                if let Some(at) = self.indexed_by(parameter, &state.from) {
                    let members = self.member_union(actual);

                    return self.candidate(at, members, state, false, false);
                }
            }

            // `null` for a parameter that takes it says nothing of any.
            if naked.is_none() && actual_flags != 0 && (actual_flags & !TYF_NULLISH) == 0 {
                for i in 0..count {
                    let part = self.builder.pool_item(pool, i);

                    if self.builder.type_field(part, TY_FLAGS) == actual_flags {
                        return true;
                    }
                }
            }

            if others > 1 {
                return false;
            }

            // One other part. With no parameter on its own, it is matched
            // as if it stood alone: `((value: T) => U) | null`. Beside a
            // parameter it is that parameter's promise — the `T |
            // PromiseLike<T>` a callback may return — and the argument
            // says the parameter is what it is, or what it resolves to.
            if others == 1 {
                let Some(naked) = naked else {
                    return self.infer(other, arg, state, top, fresh);
                };
                let of = state.from[naked];

                if self.is_promise_of(other, of) {
                    let awaited = self.awaited_closed(arg, MEMBER_LOOKUP_DEPTH, false);

                    return awaited != TYPE_NONE
                        && self.candidate(naked, awaited, state, top && awaited == arg, fresh);
                }

                // Or an array of it — the `U | readonly U[]` a `flatMap`
                // callback returns — where an array says its element and
                // a primitive says itself.
                if (self.builder.type_field(other, TY_SHAPE) & (TYS_ARRAY | TYS_TUPLE)) != TYS_ARRAY
                    || self
                        .builder
                        .pool_item(self.builder.type_field(other, TY_DATA0), 0)
                        != of
                {
                    return false;
                }

                if (actual_shape & (TYS_ARRAY | TYS_TUPLE)) == TYS_ARRAY {
                    let element = self.builder.pool_item(actual_pool, 0);

                    return self.candidate(naked, element, state, false, false);
                }

                return (actual_flags
                    & (TYF_STRING_LIKE | TYF_NUMBER_LIKE | TYF_BIGINT_LIKE | TYF_BOOLEAN_LIKE))
                    != 0
                    && (actual_flags & (TYF_UNION | TYF_ENUM_LIKE)) == 0
                    && self.candidate(naked, arg, state, top, fresh);
            }

            let naked = match naked {
                Some(naked) => naked,
                None => return false,
            };
            let mut left: Vec<u32> = Vec::new();

            if (actual_flags & TYF_UNION) != 0 {
                let actual_count = self.builder.pool_count(actual_pool);

                for i in 0..actual_count {
                    let part = self.builder.pool_item(actual_pool, i);

                    if (self.builder.type_field(part, TY_FLAGS) & !TYF_NULLISH) != 0 {
                        left.push(part);
                    }
                }

                if left.len() as u32 == actual_count {
                    return self.candidate(naked, arg, state, top, fresh);
                }
            } else if (actual_flags & !TYF_NULLISH) != 0 {
                return self.candidate(naked, arg, state, top, fresh);
            }

            // An argument that is nothing but `null` says nothing here.
            if left.is_empty() {
                return false;
            }

            let remaining = if left.len() == 1 {
                left[0]
            } else {
                self.union(&left, 0)
            };

            return self.candidate(naked, remaining, state, top, fresh);
        }

        if (flags & TYF_INTERSECTION) != 0 {
            return false;
        }

        if (shape & TYS_REFERENCE) != 0 {
            // An object with no members says nothing of any of them.
            if actual_flags == TYF_OBJECT
                && actual_shape == TYS_ANONYMOUS
                && self.builder.type_field(actual, TY_MEMBER_COUNT) == 0
                && self.builder.call_signature(actual) == TYPE_NONE
                && self.builder.construct_signature(actual) == TYPE_NONE
            {
                return true;
            }

            // What an `Iterable` yields is what iterating the argument does.
            if self.is_iterable_reference(parameter)
                && self.builder.type_field(actual, TY_SYMBOL)
                    != self.builder.type_field(parameter, TY_SYMBOL)
            {
                let yielded = self.element_type(arg);

                if yielded == TYPE_NONE {
                    return false;
                }

                let item = self.builder.pool_item(pool, 0);

                return self.infer(item, yielded, state, false, false);
            }

            if (actual_shape & TYS_REFERENCE) == 0
                || actual_pool == 0
                || ((shape & actual_shape & TYS_ARRAY) == 0
                    && self.builder.type_field(actual, TY_SYMBOL)
                        != self.builder.type_field(parameter, TY_SYMBOL))
            {
                return false;
            }

            let count = self.builder.pool_count(pool);

            if self.builder.pool_count(actual_pool) != count {
                return false;
            }

            for i in 0..count {
                let one = self.builder.pool_item(pool, i);
                let other = self.builder.pool_item(actual_pool, i);

                if !self.infer(one, other, state, false, false) {
                    return false;
                }
            }

            return true;
        }

        if (shape & TYS_TUPLE) != 0 {
            let count = self.builder.pool_count(pool);

            if (actual_shape & TYS_TUPLE) == 0
                || self.builder.pool_count(actual_pool) != count
                || !self.tuple_plain(parameter)
                || !self.tuple_plain(actual)
            {
                return false;
            }

            for i in 0..count {
                let one = self.builder.pool_item(pool, i);
                let other = self.builder.pool_item(actual_pool, i);

                if !self.infer(one, other, state, false, false) {
                    return false;
                }
            }

            return true;
        }

        let single = TYS_FUNCTION | TYS_CONSTRUCTOR | TYS_OVERLOADED;

        if (shape & single) == TYS_FUNCTION {
            if (actual_shape & single) != TYS_FUNCTION || !self.own_parameters(actual).is_empty() {
                return false;
            }

            let count = self.builder.pool_count(pool);
            let actual_count = self.builder.pool_count(actual_pool);

            // A parameter of the argument that states its type bears on
            // the inference the other way round, which is not followed.
            for i in 0..count {
                if i < actual_count && self.builder.pool_item(actual_pool, i) != TYPE_NONE {
                    let one = self.builder.pool_item(pool, i);

                    if self.mentions(one, state) {
                        return false;
                    }
                }
            }

            let returns = self.builder.type_field(parameter, TY_DATA1);

            // A predicate is matched by what the function passed asserts.
            if returns != TYPE_NONE
                && (self.builder.type_field(returns, TY_SHAPE) & TYS_PREDICATE) != 0
            {
                let asserted = self.builder.type_field(returns, TY_DATA1);
                let given = self.builder.type_field(actual, TY_DATA1);

                if !self.mentions(asserted, state) {
                    return true;
                }

                if given == TYPE_NONE
                    || (self.builder.type_field(given, TY_SHAPE) & TYS_PREDICATE) == 0
                {
                    return false;
                }

                let said = self.builder.type_field(given, TY_DATA1);

                return self.infer(asserted, said, state, false, false);
            }

            if !self.mentions(returns, state) {
                return true;
            }

            let other = self.builder.type_field(actual, TY_DATA1);

            return self.infer(returns, other, state, false, false);
        }

        if (shape & TYS_ANONYMOUS) == 0 || (flags & TYF_OBJECT) == 0 {
            return false;
        }

        // A string index signature of a type parameter, on its own.
        if self.is_listed(actual) {
            if let Some(at) = self.indexed_by(parameter, &state.from) {
                let members = self.member_union(actual);

                return self.candidate(at, members, state, false, false);
            }
        }

        let first = self.builder.type_field(parameter, TY_MEMBER_FIRST);
        let count = self.builder.type_field(parameter, TY_MEMBER_COUNT);

        for i in 0..count {
            let member = self.builder.member_field(first + i, TM_TYPE);

            if !self.mentions(member, state) {
                continue;
            }

            if (self.builder.member_field(first + i, TM_FLAGS)
                & (TMF_INDEX_STRING | TMF_INDEX_NUMBER | TMF_OPTIONAL))
                != 0
            {
                return false;
            }

            let name = self
                .builder
                .string_at(self.builder.member_field(first + i, TM_NAME))
                .to_vec();
            let found = self.member_type(arg, &name, MEMBER_LOOKUP_DEPTH);

            if !self.infer(member, found, state, false, false) {
                return false;
            }
        }

        true
    }

    /// What `new` makes of a generic class: a reference to the class that
    /// carries its type arguments, so that a member read through it takes
    /// them. The arguments are the ones written, or failing that the ones
    /// the constructor's arguments say, each left `TYPE_NONE` where they
    /// do not say. `instance` when the class is not generic or the
    /// instance is not a declared class's.
    fn constructed(&mut self, instance: u32, args_node: u32, node: u32, types: &[u32]) -> u32 {
        if instance == TYPE_NONE {
            return instance;
        }

        let symbol = self.builder.type_field(instance, TY_SYMBOL);

        if (self.builder.type_field(instance, TY_SHAPE) & TYS_CLASS) == 0 || symbol == 0 {
            // A class read from another buffer is a name, and takes the
            // type arguments written for it as an annotation would.
            if args_node != 0
                && symbol != 0
                && self.builder.type_field(instance, TY_SHAPE) == TYS_REFERENCE
                && self.builder.type_field(instance, TY_DATA0) == 0
                && self.builder.symbol_field(symbol - 1, SY_ORIGIN) != TYO_LOCAL
            {
                let args = self.type_arguments(args_node);
                let pool = self.builder.pool_list(&args);
                let handle = self.handle(node);

                return self
                    .builder
                    .add_type(TYF_OBJECT, TYS_REFERENCE, symbol, pool, 0, 0, 0, handle);
            }

            return instance;
        }

        let target = self.builder.symbol_field(symbol - 1, SY_TARGET);

        if target == 0 || self.builder.declared_type(target - 1) != instance {
            return instance;
        }

        let args = if args_node == 0 {
            self.inferred_class(instance, node, types)
        } else {
            self.type_arguments(args_node)
        };

        if args.is_empty() {
            return instance;
        }

        let pool = self.builder.pool_list(&args);
        let handle = self.handle(node);

        self.builder
            .add_type(TYF_OBJECT, TYS_REFERENCE, symbol, pool, 0, 0, 0, handle)
    }

    /// The type arguments `new` gives a generic class when it writes none:
    /// what the constructor's arguments say each of the class's type
    /// parameters is, `TYPE_NONE` for one left unknown. A class with no
    /// constructor of its own takes no argument, unless it extends
    /// another, whose constructor is not read. Empty when the class is not
    /// generic.
    fn inferred_class(&mut self, instance: u32, node: u32, types: &[u32]) -> Vec<u32> {
        let declaration = self.node_at(self.builder.type_field(instance, TY_NODE));
        let from = self.parameter_types(self.type_parameters(declaration));

        if from.is_empty() {
            return from;
        }

        let size = from.len();
        let to = match self.construct_signatures.get(&instance).copied() {
            None => {
                if self.builder.type_field(instance, TY_DATA0) == 0 {
                    self.infer_values(from, TYPE_NONE, node, types, TYPE_NONE, None, None)
                } else {
                    None
                }
            }
            Some(TYPE_NONE) => None,
            Some(signature) => {
                self.infer_values(from, signature, node, types, TYPE_NONE, None, None)
            }
        };

        to.unwrap_or_else(|| vec![TYPE_NONE; size])
    }

    /// Types a member access.
    fn express_member(&mut self, node: u32) -> u32 {
        let ast = self.ast;
        let flags = ast.flags(node);
        let object = self.express(ast.field(node, NODE_A));
        let object = self.chain_link(object, (flags & NF_OPTIONAL) != 0);
        let property = ast.field(node, NODE_B);
        let mut type_id = TYPE_NONE;

        if (flags & NF_COMPUTED) != 0 {
            let index = self.express_apart(property);

            if object != TYPE_NONE {
                // `x[Symbol.iterator]` names a member, as `x.name` does.
                let symbolic = self.symbol_name(property);

                type_id = if symbolic == 0 {
                    self.keyed_member(object, index)
                } else {
                    self.symbol_member(object, symbolic, MEMBER_LOOKUP_DEPTH)
                };

                // With no member under it, a symbol is read by a signature.
                if type_id == TYPE_NONE && symbolic != 0 {
                    let indexed = self.symbol_index(object, symbolic, MEMBER_LOOKUP_DEPTH);

                    if indexed != SYMBOL_INDEX_ABSENT {
                        type_id = indexed;
                    }
                }

                // A made symbol with no member is still a key to index by.
                if type_id == TYPE_NONE && symbolic != 0 && self.is_made_name(symbolic) {
                    type_id = self.keyed_member(object, index);
                }
            }
        } else if object != TYPE_NONE {
            let name = ast.name(property);

            // A read inside this one keeps its own marks.
            let outer_name = self.marked_name.replace(name.clone());
            let outer_marks = self.member_marks;

            self.member_marks = 0;
            type_id = self.member_type(object, &name, MEMBER_LOOKUP_DEPTH);

            if self.member_marks == MARK_DEPRECATED {
                let handle = self.handle(property);

                self.builder.add_deprecated(handle);
            }

            self.marked_name = outer_name;
            self.member_marks = outer_marks;
        }

        type_id = self.received(object, type_id);

        // The instance type of a generic class, outside the class: one
        // made by `new` of a class expression, which no reference names.
        // Its type parameters mean nothing here.
        if type_id >= TYPE_INTRINSIC_COUNT
            && object != self.class_instance
            && (self.builder.type_field(object, TY_SHAPE) & TYS_CLASS) != 0
        {
            let declaration = self.node_at(self.builder.type_field(object, TY_NODE));
            let parameters = self.parameter_types(self.type_parameters(declaration));

            type_id = self.without_parameters(type_id, &parameters);
        }

        self.member_node = node;
        self.member_declared = type_id;

        // A test of this very read may have narrowed it.
        let narrowed = self.narrowed_path(node);

        if narrowed != TYPE_NONE {
            type_id = narrowed;
        }

        // Kept for a test that is made of this read: the property's own
        // type, without the `undefined` of a chain that stops short, which
        // says nothing of the property.
        if self.recent_members.len() < self.recent_at + 2 {
            self.recent_members.resize(self.recent_at + 2, 0);
        }

        self.recent_members[self.recent_at] = node;
        self.recent_members[self.recent_at + 1] = type_id;
        self.recent_at = (self.recent_at + 2) % (RECENT_MEMBERS * 2);

        if type_id != TYPE_NONE && self.chain_short {
            type_id = self.union(&[type_id, TYPE_UNDEFINED], node);
        }

        self.record(node, type_id);

        type_id
    }

    /// How a property read is written, when it is a path a test can
    /// narrow: names and literal keys off a name or `this`. A link written
    /// `?.` reads the same property, so it is the same path.
    /// The text of every path it goes through, itself last, and the scope
    /// symbol it starts at, `-1` for `this`; `None` for any other read.
    fn path_of(&self, node: u32) -> Option<(Vec<Vec<u16>>, i64)> {
        let ast = self.ast;
        let mut segments: Vec<Vec<u16>> = Vec::new();
        let mut at = node;

        while ast.kind(at) == N_MEMBER_EXPRESSION {
            let flags = ast.flags(at);
            let property = ast.field(at, NODE_B);

            if segments.len() == 6 {
                return None;
            }

            if (flags & NF_COMPUTED) == 0 {
                if ast.kind(property) != N_IDENTIFIER {
                    return None;
                }

                let mut segment: Vec<u16> = vec![u16::from(b'.')];

                segment.extend_from_slice(&ast.name(property));
                segments.push(segment);
            } else if ast.kind(property) == N_LITERAL && ast.field(property, NODE_A) == LIT_STRING
            {
                let mut segment: Vec<u16> = vec![u16::from(b'.')];

                segment.extend_from_slice(&ast.literal_string(property));
                segments.push(segment);
            } else if ast.kind(property) == N_LITERAL && ast.field(property, NODE_A) == LIT_NUMBER
            {
                let mut segment: Vec<u16> = vec![u16::from(b'[')];

                segment.extend_from_slice(self.text(property));
                segment.push(u16::from(b']'));
                segments.push(segment);
            } else {
                return None;
            }

            at = ast.field(at, NODE_A);
        }

        let mut root: i64 = -1;
        let mut text: Vec<u16> = "this".encode_utf16().collect();

        if ast.kind(at) == N_IDENTIFIER {
            root = self.resolved_symbol(at, RF_VALUE);

            if root == -1 {
                return None;
            }

            text = root.to_string().encode_utf16().collect();
        } else if ast.kind(at) != N_THIS_EXPRESSION {
            return None;
        }

        let mut prefixes: Vec<Vec<u16>> = Vec::new();

        for segment in segments.iter().rev() {
            text.extend_from_slice(segment);
            prefixes.push(text.clone());
        }

        if prefixes.is_empty() {
            None
        } else {
            Some((prefixes, root))
        }
    }

    /// The type a test left a property read with, where one in force
    /// covers the read; `TYPE_NONE` when none does.
    fn narrowed_path(&self, node: u32) -> u32 {
        if !self
            .narrowed
            .chunks_exact(3)
            .any(|entry| entry[0] >= PATH_BASE)
        {
            return TYPE_NONE;
        }

        let Some((prefixes, _)) = self.path_of(node) else {
            return TYPE_NONE;
        };
        let Some(&index) = self.path_ids.get(&prefixes[prefixes.len() - 1]) else {
            return TYPE_NONE;
        };

        for entry in self.narrowed.chunks_exact(3).rev() {
            if entry[0] == PATH_BASE + index {
                return if entry[1] != TYPE_NONE && self.ast.start(node) < entry[2] {
                    entry[1]
                } else {
                    TYPE_NONE
                };
            }
        }

        TYPE_NONE
    }

    /// The narrowing in force for a name or a property where it is the
    /// target of a compound assignment, which reads it and then writes it:
    /// one that ends at this very write still holds for the read.
    fn held_before(&mut self, target: u32) -> u32 {
        let kind = self.ast.kind(target);
        let mut key: Option<u32> = None;

        if kind == N_IDENTIFIER {
            let symbol = self.resolved_symbol(target, RF_VALUE);

            if symbol != -1 {
                key = Some(symbol as u32);
            }
        } else if kind == N_MEMBER_EXPRESSION {
            if let Some((prefixes, _)) = self.path_of(target) {
                if let Some(&index) = self.path_ids.get(&prefixes[prefixes.len() - 1]) {
                    key = Some(PATH_BASE + index);
                }
            }
        }

        let Some(key) = key else {
            return TYPE_NONE;
        };
        let at = self.ast.start(target);

        for entry in self.narrowed.chunks_exact(3).rev() {
            if entry[0] == key {
                return if entry[1] != TYPE_NONE && at <= entry[2] {
                    entry[1]
                } else {
                    TYPE_NONE
                };
            }
        }

        TYPE_NONE
    }

    /// The key a property read is narrowed by, made on first asking;
    /// `None` for a read that is no path, or one off a name a closure
    /// writes.
    fn path_key(&mut self, node: u32) -> Option<u32> {
        let (prefixes, root) = self.path_of(node)?;

        if root != -1 && !self.note_writes(root as u32) {
            return None;
        }

        let text = prefixes[prefixes.len() - 1].clone();

        if let Some(&index) = self.path_ids.get(&text) {
            return Some(PATH_BASE + index);
        }

        let index = self.path_roots.len() as u32;

        self.path_ids.insert(text, index);
        self.path_roots.push(root);
        self.path_prefixes.push(prefixes);
        self.path_writes.push(None);

        Some(PATH_BASE + index)
    }

    /// Every child node of a node, in slot order.
    fn child_nodes(&self, node: u32) -> Vec<u32> {
        let ast = self.ast;
        let base = ast.kind(node) as usize * SLOT_COUNT;
        let mut children: Vec<u32> = Vec::new();

        for slot in 0..SLOT_COUNT {
            let shape = u32::from(SLOT_TABLE[base + slot]);

            if shape == SLOT_NODE {
                let child = ast.field(node, NODE_A + slot);

                if child != 0 {
                    children.push(child);
                }
            } else if shape == SLOT_LIST {
                let list = ast.field(node, NODE_A + slot);

                for i in 0..ast.raw_list_size(list) {
                    let child = ast.raw_list_item(list, i);

                    if child != 0 {
                        children.push(child);
                    }
                }
            }
        }

        children
    }

    /// Notes a write to a property, or to each one a pattern assigns.
    fn note_member_write(&self, target: u32, writes: &mut HashMap<Vec<u16>, Vec<u32>>) {
        let ast = self.ast;

        match ast.kind(target) {
            N_MEMBER_EXPRESSION => {
                if let Some((prefixes, _)) = self.path_of(target) {
                    writes
                        .entry(prefixes[prefixes.len() - 1].clone())
                        .or_default()
                        .push(ast.start(target));
                }
            }

            N_ARRAY_PATTERN | N_OBJECT_PATTERN | N_ASSIGNMENT_PATTERN | N_REST_ELEMENT
            | N_PROPERTY => {
                for child in self.child_nodes(target) {
                    self.note_member_write(child, writes);
                }
            }

            _ => {}
        }
    }

    /// Finds every write to a property in the file: an assignment, `++`
    /// and `--`, `delete`, and the target of a `for…in` or `for…of`.
    fn find_member_writes(&self, node: u32, writes: &mut HashMap<Vec<u16>, Vec<u32>>) {
        let ast = self.ast;

        match ast.kind(node) {
            N_ASSIGNMENT_EXPRESSION | N_UPDATE_EXPRESSION | N_FOR_IN_STATEMENT
            | N_FOR_OF_STATEMENT => {
                self.note_member_write(ast.field(node, NODE_A), writes);
            }

            N_UNARY_EXPRESSION => {
                if ast.field(node, NODE_B) == T_DELETE {
                    self.note_member_write(ast.field(node, NODE_A), writes);
                }
            }

            _ => {}
        }

        for child in self.child_nodes(node) {
            self.find_member_writes(child, writes);
        }
    }

    /// Where the first write to a narrowed property read, or to something
    /// it goes through, is inside a stretch of code: the name it starts
    /// at, and each property along the way. `NO_LIMIT` for none.
    fn first_path_write(&mut self, index: usize, start: u32, end: u32) -> u32 {
        if self.path_writes[index].is_none() {
            if self.member_writes.is_none() {
                let mut found: HashMap<Vec<u16>, Vec<u32>> = HashMap::new();

                self.find_member_writes(self.ast.root, &mut found);
                self.member_writes = Some(found);
            }

            let root = self.path_roots[index];
            let mut writes: Vec<u32> = Vec::new();

            if root != -1 {
                self.note_writes(root as u32);

                if let Some(Some(list)) = self.writes.get(&(root as u32)) {
                    writes.extend_from_slice(list);
                }
            }

            if let Some(found) = &self.member_writes {
                for prefix in &self.path_prefixes[index] {
                    if let Some(list) = found.get(prefix) {
                        writes.extend_from_slice(list);
                    }
                }
            }

            writes.sort_unstable();
            self.path_writes[index] = Some(writes);
        }

        if let Some(writes) = &self.path_writes[index] {
            for &write in writes {
                if write >= end {
                    break;
                }

                if write >= start {
                    return write;
                }
            }
        }

        NO_LIMIT
    }

    /// Reads a test of a property read: as one of a member that tells the
    /// constituents of its object apart, which narrows the object, and as
    /// one of the read itself, which narrows that read wherever it is
    /// written the same way. Says whether the test was read either way.
    fn tested_member(&mut self, member: u32, test: u32, operand: u32, positive: bool) -> bool {
        let told = self.discriminated(member, test, operand, positive);
        let mut when_true = if told {
            std::mem::take(&mut self.when_true)
        } else {
            Vec::new()
        };
        let mut when_false = if told {
            std::mem::take(&mut self.when_false)
        } else {
            Vec::new()
        };

        // A chain that went a way `undefined` does not go ran to its end.
        // What that says of a name comes first, so that what a
        // discriminant says of the same name stands.
        let present = self.present_guards(member);

        if !present.is_empty() {
            if !undefined_goes(test, operand, positive) {
                let mut joined = present.clone();

                joined.append(&mut when_true);
                when_true = joined;
            }

            if !undefined_goes(test, operand, !positive) {
                let mut joined = present;

                joined.append(&mut when_false);
                when_false = joined;
            }
        }

        let mut type_id = TYPE_NONE;

        for entry in self.recent_members.chunks_exact(2) {
            if entry[0] == member {
                type_id = entry[1];
            }
        }

        let key = if type_id == TYPE_NONE {
            None
        } else {
            self.path_key(member)
        };
        let Some(key) = key else {
            let read = told || !when_true.is_empty() || !when_false.is_empty();

            self.when_true = when_true;
            self.when_false = when_false;

            return read;
        };

        // A test made since the read was typed may have narrowed it: a
        // `switch` tests its subject once for each case.
        let since = self.narrowed_path(member);

        if since != TYPE_NONE {
            type_id = since;
        }

        let holds = self.apply_test(test, operand, type_id, true);
        let fails = self.apply_test(test, operand, type_id, false);

        when_true.extend(guard(key, type_id, if positive { holds } else { fails }));
        when_false.extend(guard(key, type_id, if positive { fails } else { holds }));
        self.when_true = when_true;
        self.when_false = when_false;

        true
    }

    /// The integer a number-literal type spells, or `-1`.
    fn numeric_literal_value(&self, type_id: u32) -> i64 {
        let text = self
            .builder
            .string_at(self.builder.type_field(type_id, TY_DATA0));
        let mut value: i64 = 0;

        for &unit in text {
            if !(48..=57).contains(&unit) {
                return -1;
            }

            value = value * 10 + i64::from(unit - 48);

            if value > 0xffff {
                return -1;
            }
        }

        if text.is_empty() {
            -1
        } else {
            value
        }
    }

    /// Types a `for…in` or `for…of` loop. The iterated expression is typed
    /// before the head that binds from it, which is the order the loop runs
    /// in, so the body's reads of the loop variable see its type.
    fn express_loop(&mut self, node: u32) {
        let ast = self.ast;
        let left = ast.field(node, NODE_A);
        let iterated = self.express(ast.field(node, NODE_B));

        if ast.kind(left) == N_VARIABLE_DECLARATION {
            let bound = if ast.kind(node) == N_FOR_IN_STATEMENT {
                // A key is a `string` unless the object might be generic,
                // and an object of unknown type might be.
                if iterated == TYPE_NONE || self.may_be_generic(iterated, MEMBER_LOOKUP_DEPTH) {
                    TYPE_NONE
                } else {
                    TYPE_STRING
                }
            } else {
                let element = self.element_type(iterated);

                // `for await` binds what awaiting each element produces.
                if (ast.flags(node) & NF_ASYNC) != 0 {
                    let element = if element == TYPE_NONE {
                        self.async_element_type(iterated, MEMBER_LOOKUP_DEPTH)
                    } else {
                        element
                    };

                    self.awaited(element, node)
                } else {
                    element
                }
            };

            self.express_declaration(left, true, bound);
        } else {
            self.express(left);
        }

        self.express(ast.field(node, NODE_C));
    }

    /// Types the declarators of a declaration, widening initializer types
    /// for mutable bindings. `loop_head` marks a `for…in` or `for…of` head, which
    /// binds `bound` each iteration.
    fn express_declaration(&mut self, node: u32, loop_head: bool, bound: u32) {
        let ast = self.ast;

        // A call written before it may have typed it already.
        if self.hoistable_nodes.contains(&node) {
            if self.typed_early.contains(&node) {
                return;
            }

            self.begun.insert(node);
        }
        let decl_kind = (ast.flags(node) & DECL_MASK) >> DECL_SHIFT;

        // A loop head binds each value exactly as iterated — the checker
        // widens an initializer, never an iterated element — and its
        // binding never evolves, so it is held to the `const` rules.
        let is_const = loop_head
            || decl_kind == DECL_CONST
            || decl_kind == DECL_USING
            || decl_kind == DECL_AWAIT_USING;
        let list = ast.field(node, NODE_A);
        let size = ast.raw_list_size(list);

        for i in 0..size {
            let declarator = ast.raw_list_item(list, i);

            if ast.kind(declarator) != N_VARIABLE_DECLARATOR {
                continue;
            }

            let id = ast.field(declarator, NODE_A);
            let init = ast.field(declarator, NODE_B);

            // An array literal the pattern's context reaches is a tuple.
            if init != 0 && !loop_head && ast.kind(id) != N_IDENTIFIER && ast.field(id, NODE_B) == 0
            {
                self.spread_context(init, id);
            }

            // An array literal under an array pattern is read position by
            // position, so its positions are collected as it is typed.
            let mut positions: Option<Vec<u32>> = if init != 0
                && !loop_head
                && ast.kind(id) == N_ARRAY_PATTERN
                && ast.kind(init) == N_ARRAY_EXPRESSION
                && ast.field(id, NODE_B) == 0
            {
                Some(Vec::new())
            } else {
                None
            };
            let expressed = if init == 0 {
                TYPE_NONE
            } else if positions.is_some() {
                self.express_array(init, positions.as_mut())
            } else if !loop_head
                && ast.kind(init) == N_OBJECT_EXPRESSION
                && ast.kind(id) == N_IDENTIFIER
                && ast.field(id, NODE_B) == 0
            {
                // Nothing says what the literal is to be but the literal.
                self.express_object(init, false, true)
            } else {
                self.free_function =
                    if !loop_head && ast.kind(id) == N_IDENTIFIER && ast.field(id, NODE_B) == 0 {
                        init
                    } else {
                        0
                    };
                self.express(init)
            };

            // A loop head's own initializer — `for (var k = 0 in o)`, which
            // Annex B still allows — is overwritten before the body runs, so
            // the loop's type is the binding's, not the initializer's.
            let init_type = if loop_head { bound } else { expressed };

            if ast.kind(id) != N_IDENTIFIER {
                // The defaults and computed keys a pattern holds.
                self.express(id);

                let annotation = self.annotated(ast.field(id, NODE_B));

                self.bind_widens = !is_const;

                match &positions {
                    Some(positions) => self.bind_positions(id, init, positions, expressed),
                    None => self.bind_pattern(
                        id,
                        if annotation == TYPE_NONE {
                            init_type
                        } else {
                            annotation
                        },
                        if annotation == TYPE_NONE && !loop_head {
                            init
                        } else {
                            0
                        },
                    ),
                }

                continue;
            }

            let symbol = self.declared_symbol(id);

            if symbol == -1 {
                continue;
            }

            // A name with a type of its own starts as its value's.
            if !loop_head && init != 0 && init_type != TYPE_NONE && ast.field(id, NODE_B) != 0 {
                self.initialized.push(symbol as u32);
                self.initialized.push(init_type);
            }

            if self.builder.symbol_type(symbol as u32) == TYPE_NONE && init_type != TYPE_NONE {
                // Only a literal written bare is widened. One an assertion
                // produced — `"a" as const`, `"a" as "a"` — is a type the
                // program stated, which the checker keeps on a mutable
                // binding too, and which is never an evolving one.
                let kept = is_const
                    || (!loop_head && (self.is_assertion(init) || self.is_annotated_name(init)));

                // A `const` whose value is a symbol made on the spot is a
                // symbol of its own, as one annotated `unique symbol` is.
                // Such a symbol read into any other name is a `symbol`
                // there, `const` or not.
                let stored = if decl_kind == DECL_CONST
                    && !loop_head
                    && init_type == TYPE_SYMBOL
                    && self.makes_symbol(init)
                {
                    let handle = self.handle(id);

                    self.builder
                        .add_type(TYF_UNIQUE_SYMBOL, 0, 0, 0, 0, 0, 0, handle)
                } else if kept && self.builder.type_field(init_type, TY_FLAGS) != TYF_UNIQUE_SYMBOL
                {
                    init_type
                } else {
                    self.widen(init_type)
                };
                let value_flags =
                    self.builder.type_field(stored, TY_FLAGS) & !(TYF_UNION | TYF_INTERSECTION);

                // `let x = null` is an evolving binding: the checker types
                // it by its later assignments, which one pass over the
                // syntax cannot see, so claiming the initializer's nullish
                // type at every use would be wrong the moment anything is
                // assigned. A mutable nullish-initialized binding stays
                // untyped.
                if kept || value_flags == 0 || (value_flags & !TYF_NULLISH) != 0 {
                    self.builder.set_symbol_type(symbol as u32, stored);
                }
            }

            let final_type = self.builder.symbol_type(symbol as u32);

            self.record(id, final_type);
        }
    }

    /// Binds the names a destructuring pattern declares, each to the type
    /// the pattern reads it from: a property of an object pattern to the
    /// member of that name, an element of an array pattern to what its
    /// position holds. Nothing is widened — a member's or an element's type
    /// is one the program stated, which the checker keeps on a mutable
    /// binding too.
    ///
    /// The checker reads an array literal under an array pattern as a tuple,
    /// wherever in the initializer the literal sits, and the type recorded
    /// for the literal is an array of the union of its elements. So the
    /// expression a pattern destructures is followed beside its type —
    /// `source`, `0` when the type did not come from one — and an array
    /// pattern over anything that may be such a literal binds nothing.
    fn bind_pattern(&mut self, pattern: u32, type_id: u32, source: u32) {
        let ast = self.ast;
        let list = ast.field(pattern, NODE_A);
        let size = ast.raw_list_size(list);
        let source_kind = if source == 0 { 0 } else { ast.kind(source) };
        let forwards = source != 0
            && (source_kind == N_CONDITIONAL_EXPRESSION
                || source_kind == N_LOGICAL_EXPRESSION
                || source_kind == N_SEQUENCE_EXPRESSION
                || source_kind == N_TS_SATISFIES_EXPRESSION
                || source_kind == N_TS_NON_NULL_EXPRESSION);

        if ast.kind(pattern) != N_OBJECT_PATTERN {
            // A literal read as a tuple says what each position holds, and
            // so does one a pattern with no position to read left an array.
            let literal = source != 0 && source_kind == N_ARRAY_EXPRESSION;
            let tuple = literal
                && type_id != TYPE_NONE
                && ((self.builder.type_field(type_id, TY_SHAPE) & TYS_TUPLE) != 0
                    || self.tuple_pattern(pattern) == 0);
            // What the pattern's context made tuples of is read as them.
            let whole = type_id != TYPE_NONE
                && (self
                    .builder
                    .type_field(self.aliased_type(type_id), TY_SHAPE)
                    & TYS_TUPLE)
                    != 0;
            let unread = if forwards {
                !whole && self.tuple_parts(type_id).is_none()
            } else {
                literal && !tuple
            };
            let read = if unread { TYPE_NONE } else { type_id };

            self.bind_elements(list, size, read);
            return;
        }

        // The names read so far, for what a rest element leaves.
        let mut taken: Vec<Vec<u16>> = Vec::new();
        let mut known = true;

        for i in 0..size {
            let property = ast.raw_list_item(list, i);

            // A rest element collects the members no property took.
            if ast.kind(property) != N_PROPERTY {
                let rest = if known {
                    self.rest_of_object(type_id, &taken, property)
                } else {
                    TYPE_NONE
                };

                self.bind_target(ast.field(property, NODE_A), rest, 0);
                continue;
            }

            let key = ast.field(property, NODE_A);
            let name = if (ast.flags(property) & NF_COMPUTED) == 0 {
                Some(self.key_name(key))
            } else {
                self.constant_key(key)
            };

            // A computed key that is no constant names a member at runtime.
            let Some(name) = name else {
                known = false;
                continue;
            };

            taken.push(name.clone());

            // What the property destructures: the value written for it in
            // an object literal, and anything else that hands the pattern's
            // context on is passed down whole.
            let from = if forwards {
                source
            } else if source != 0 && source_kind == N_OBJECT_EXPRESSION {
                self.literal_property(source, &name)
            } else {
                0
            };
            let member = self.member_type(type_id, &name, MEMBER_LOOKUP_DEPTH);

            self.bind_target(ast.field(property, NODE_B), member, from);
        }
    }

    /// The name a computed key is known to spell: a literal written in the
    /// brackets, or a name bound to one string or whole-number literal.
    /// `None` for a key only running the program settles.
    fn constant_key(&self, key: u32) -> Option<Vec<u16>> {
        let ast = self.ast;
        let kind = ast.kind(key);

        if kind == N_LITERAL {
            let subtype = ast.field(key, NODE_A);

            if subtype == LIT_STRING {
                return Some(ast.literal_string(key));
            }

            let text = self.text(key);

            return if subtype == LIT_NUMBER && index_of_name(text) != -1 {
                Some(text.to_vec())
            } else {
                None
            };
        }

        if kind != N_IDENTIFIER {
            return None;
        }

        let symbol = self.resolved_symbol(key, RF_VALUE);

        if symbol == -1 {
            return None;
        }

        let bound = self.builder.symbol_type(symbol as u32);

        if bound == TYPE_NONE {
            return None;
        }

        let type_id = self.aliased_type(bound);
        let flags = self.builder.type_field(type_id, TY_FLAGS);

        if flags != TYF_STRING_LITERAL && flags != TYF_NUMBER_LITERAL {
            return None;
        }

        let text = self
            .builder
            .string_at(self.builder.type_field(type_id, TY_DATA0));

        if flags == TYF_STRING_LITERAL || index_of_name(text) != -1 {
            Some(text.to_vec())
        } else {
            None
        }
    }

    /// What an object pattern's rest element collects: an object with the
    /// members the pattern's properties did not take, each no longer
    /// `readonly`. Only a type literal's members are known in full — an
    /// exact one, with no accessor, whose values a rest would read rather
    /// than carry over. `TYPE_NONE` when the members are not all known.
    fn rest_of_object(&mut self, type_id: u32, taken: &[Vec<u16>], node: u32) -> u32 {
        if type_id == TYPE_NONE {
            return TYPE_NONE;
        }

        let source = self.aliased_type(type_id);

        if self.builder.type_field(source, TY_FLAGS) != TYF_OBJECT
            || self.builder.type_field(source, TY_SHAPE) != TYS_ANONYMOUS
        {
            return TYPE_NONE;
        }

        let first = self.builder.type_field(source, TY_MEMBER_FIRST);
        let count = self.builder.type_field(source, TY_MEMBER_COUNT);
        let mut entries: Vec<MemberEntry> = Vec::new();

        for i in 0..count {
            let flags = self.builder.member_field(first + i, TM_FLAGS);
            let name = self.builder.member_field(first + i, TM_NAME);

            if (flags & (TMF_GETTER | TMF_SETTER)) != 0 {
                return TYPE_NONE;
            }

            if (flags & (TMF_INDEX_STRING | TMF_INDEX_NUMBER)) == 0 {
                let text = self.builder.string_at(name);

                if taken.iter().any(|other| other.as_slice() == text) {
                    continue;
                }
            }

            entries.push(MemberEntry {
                name,
                type_id: self.builder.member_field(first + i, TM_TYPE),
                flags: flags & !TMF_READONLY,
                node: self.builder.member_field(first + i, TM_NODE),
            });
        }

        let (rest_first, rest_count) = self.write_members(&entries);
        let handle = self.handle(node);

        self.builder.add_type(
            TYF_OBJECT,
            TYS_ANONYMOUS,
            0,
            0,
            0,
            rest_first,
            rest_count,
            handle,
        )
    }

    /// What an array pattern's rest element collects from a tuple: the
    /// tuple of the positions from the rest element on, no longer
    /// `readonly` — or the array itself, when all that is left is the
    /// tuple's own rest element. `TYPE_NONE` when the tuple has nothing at
    /// the position or a rest element of its own before it.
    fn rest_of_tuple(&mut self, tuple: u32, from: u32, node: u32) -> u32 {
        let list = self.tuple_list(tuple);
        let size = self.tuple_size(tuple);
        let pool = self.builder.type_field(tuple, TY_DATA0);
        let mut elements: Vec<u32> = Vec::new();
        let mut markers: Vec<u32> = Vec::new();

        if from >= size {
            return TYPE_NONE;
        }

        for i in 0..size {
            let rest = self.tuple_rest(tuple, list, i);

            if i < from {
                if rest {
                    return TYPE_NONE;
                }

                continue;
            }

            elements.push(self.builder.pool_item(pool, i));

            if rest {
                markers.push(TUPLE_ELEMENT_REST);
            } else if self.tuple_optional(tuple, list, i) {
                markers.push(TUPLE_ELEMENT_OPTIONAL);
            } else {
                markers.push(TUPLE_ELEMENT_FIXED);
            }
        }

        if elements.len() == 1 && markers[0] == TUPLE_ELEMENT_REST {
            return elements[0];
        }

        let element_pool = self.builder.pool_list(&elements);
        let marker_pool = self.builder.pool_list(&markers);
        let handle = self.handle(node);

        self.builder.add_type(
            TYF_OBJECT,
            TYS_TUPLE,
            0,
            element_pool,
            marker_pool,
            0,
            0,
            handle,
        )
    }

    /// The value an object literal writes for a property. When the literal
    /// does not spell the property out — a spread or a computed key may
    /// supply it — the literal itself, which no array pattern binds from.
    fn literal_property(&self, literal: u32, name: &[u16]) -> u32 {
        let ast = self.ast;
        let list = ast.field(literal, NODE_A);
        let size = ast.raw_list_size(list);
        let mut found = literal;

        for i in 0..size {
            let property = ast.raw_list_item(list, i);

            if ast.kind(property) != N_PROPERTY || (ast.flags(property) & NF_COMPUTED) != 0 {
                return literal;
            }

            if self.key_name(ast.field(property, NODE_A)) == name {
                found = ast.field(property, NODE_B);
            }
        }

        found
    }

    /// Whether a type is a tuple, or a union with a tuple in it.
    fn holds_tuple(&self, type_id: u32) -> bool {
        if type_id == TYPE_NONE {
            return false;
        }

        self.constituents(self.aliased_type(type_id))
            .into_iter()
            .map(|part| self.aliased_type(part))
            .any(|part| {
                part >= TYPE_INTRINSIC_COUNT
                    && (self.builder.type_field(part, TY_SHAPE) & TYS_TUPLE) != 0
            })
    }

    /// The tuples a type is one of, when it is a union of nothing else.
    fn tuple_parts(&self, type_id: u32) -> Option<Vec<u32>> {
        if type_id == TYPE_NONE {
            return None;
        }

        let mut parts = self.constituents(self.aliased_type(type_id));

        if parts.len() < 2 {
            return None;
        }

        for part in parts.iter_mut() {
            *part = self.aliased_type(*part);

            if *part < TYPE_INTRINSIC_COUNT
                || (self.builder.type_field(*part, TY_SHAPE) & TYS_TUPLE) == 0
            {
                return None;
            }
        }

        Some(parts)
    }

    /// What one position holds across several tuples a value may be: the
    /// union of what each holds there, with `undefined` for a tuple that
    /// ends before it; `TYPE_NONE` when one of them is unknown.
    fn position_of(&mut self, tuples: &[u32], at: u32) -> u32 {
        let mut types: Vec<u32> = Vec::new();

        for &tuple in tuples {
            let mut type_id = self.tuple_index_type(tuple, at);

            if type_id == TYPE_NONE {
                let list = self.tuple_list(tuple);
                let size = self.tuple_size(tuple);
                let mut open = at < size;

                for j in 0..size {
                    if open {
                        break;
                    }

                    open = self.tuple_rest(tuple, list, j);
                }

                if open {
                    return TYPE_NONE;
                }

                type_id = TYPE_UNDEFINED;
            }

            types.push(type_id);
        }

        self.union(&types, 0)
    }

    /// Binds the elements of an array pattern. A tuple is read position by
    /// position; anything else that can be iterated gives every position the
    /// one type iterating it yields, as the checker does without
    /// `noUncheckedIndexedAccess`.
    fn bind_elements(&mut self, list: u32, size: u32, type_id: u32) {
        let ast = self.ast;
        let source = if type_id == TYPE_NONE {
            TYPE_NONE
        } else {
            self.aliased_type(type_id)
        };
        let shape = if source == TYPE_NONE {
            0
        } else {
            self.builder.type_field(source, TY_SHAPE)
        };
        let is_tuple = (shape & TYS_TUPLE) != 0;

        // Each of several tuples it may be, read position by position.
        let tuples = if is_tuple || type_id == TYPE_NONE {
            None
        } else {
            self.tuple_parts(type_id)
        };
        let element = if is_tuple || tuples.is_some() {
            TYPE_NONE
        } else {
            self.element_type(type_id)
        };

        for i in 0..size {
            let target = ast.raw_list_item(list, i);

            // A hole binds nothing.
            if target == 0 {
                continue;
            }

            if let Some(tuples) = &tuples {
                if ast.kind(target) == N_REST_ELEMENT {
                    self.bind_target(ast.field(target, NODE_A), TYPE_NONE, 0);
                } else {
                    let slot = self.position_of(tuples, i);

                    self.bind_target(target, slot, 0);
                }

                continue;
            }

            // What is left of an array is an array of the same elements —
            // the array's own type, or a mutable one made for a readonly
            // source — and what is left of a tuple is a shorter tuple.
            if ast.kind(target) == N_REST_ELEMENT {
                let rest = if is_tuple {
                    self.rest_of_tuple(source, i, target)
                } else if (shape & (TYS_ARRAY | TYS_READONLY)) == TYS_ARRAY {
                    source
                } else if (shape & TYS_ARRAY) != 0 && element != TYPE_NONE {
                    self.array_type(element, target, false)
                } else {
                    TYPE_NONE
                };

                self.bind_target(ast.field(target, NODE_A), rest, 0);
                continue;
            }

            let slot = if is_tuple {
                self.tuple_index_type(source, i)
            } else {
                element
            };

            self.bind_target(target, slot, 0);
        }
    }

    /// Binds the elements of an array pattern that destructures an array
    /// literal, each from the literal's element at its position.
    fn bind_positions(&mut self, pattern: u32, literal: u32, positions: &[u32], type_id: u32) {
        let ast = self.ast;
        let list = ast.field(pattern, NODE_A);
        let size = ast.raw_list_size(list);
        let elements = ast.field(literal, NODE_A);

        // The tuple the literal was read as, where it was.
        let tuple = if type_id != TYPE_NONE
            && (self.builder.type_field(type_id, TY_SHAPE) & TYS_TUPLE) != 0
        {
            type_id
        } else {
            TYPE_NONE
        };

        for i in 0..size {
            let target = ast.raw_list_item(list, i);

            if target == 0 {
                continue;
            }

            // What is left of the literal is a shorter tuple, and what is
            // left of one read as an array is that array.
            if ast.kind(target) == N_REST_ELEMENT {
                let rest = if tuple != TYPE_NONE {
                    self.rest_of_tuple(tuple, i, target)
                } else if type_id != TYPE_NONE
                    && (self.builder.type_field(type_id, TY_SHAPE) & TYS_ARRAY) != 0
                {
                    type_id
                } else {
                    TYPE_NONE
                };

                self.bind_target(ast.field(target, NODE_A), rest, 0);
                continue;
            }

            match positions.get(i as usize) {
                Some(&slot) if slot != TYPE_NONE => {
                    self.bind_target(target, slot, ast.raw_list_item(elements, i))
                }
                // A hole, or what a spread put there.
                _ => {
                    let slot = if tuple == TYPE_NONE {
                        TYPE_NONE
                    } else {
                        self.tuple_index_type(tuple, i)
                    };

                    self.bind_target(target, slot, 0);
                }
            }
        }
    }

    /// Binds what one position of a pattern holds: a name, a name with a
    /// default, or a pattern of its own.
    fn bind_target(&mut self, target: u32, type_id: u32, source: u32) {
        let ast = self.ast;

        match ast.kind(target) {
            N_IDENTIFIER => {
                let symbol = self.declared_symbol(target);

                if symbol == -1 {
                    return;
                }

                if type_id != TYPE_NONE && self.builder.symbol_type(symbol as u32) == TYPE_NONE {
                    self.builder.set_symbol_type(symbol as u32, type_id);
                }

                let final_type = self.builder.symbol_type(symbol as u32);

                self.record(target, final_type);
            }

            // A default takes the place of `undefined`, so the binding is
            // the position's type only when that can never be `undefined`:
            // anything else mixes in the default's type, which is the
            // checker's to work out.
            N_ASSIGNMENT_PATTERN => {
                let fallback = self.default_types.remove(&target).unwrap_or(TYPE_NONE);
                let widens = self.bind_widens && !self.is_assertion(ast.field(target, NODE_B));
                let kept = self.defaulted_type(type_id, fallback, widens);

                self.bind_target(ast.field(target, NODE_A), kept, source);
            }

            N_OBJECT_PATTERN | N_ARRAY_PATTERN => self.bind_pattern(target, type_id, source),

            _ => {}
        }
    }

    /// What a position with a default binds. A default takes the place of
    /// `undefined`: a position that can never be `undefined` keeps its
    /// type, and one that can be loses `undefined` and gains the default's
    /// type — as written for a `const`, and widened as an initializer's is
    /// when `widens`, for a binding that can be assigned. Only a primitive
    /// default is added, since the checker folds an object default into the
    /// position's type by rules of its own. `TYPE_NONE` when it is not
    /// settled.
    fn defaulted_type(&mut self, type_id: u32, fallback: u32, widens: bool) -> u32 {
        if self.never_undefined(type_id, MEMBER_LOOKUP_DEPTH, false) {
            return type_id;
        }

        if type_id == TYPE_NONE || fallback == TYPE_NONE {
            return TYPE_NONE;
        }

        let flags = self.builder.type_field(fallback, TY_FLAGS);

        if flags == 0 || (flags & !(TYF_PRIMITIVE | TYF_UNION)) != 0 {
            return TYPE_NONE;
        }

        let present = self.aliased_type(type_id);
        let mut parts: Vec<u32> = Vec::new();

        if (self.builder.type_field(present, TY_FLAGS) & TYF_UNION) != 0 {
            let pool = self.builder.type_field(present, TY_DATA0);
            let count = self.builder.pool_count(pool);

            for i in 0..count {
                let part = self.builder.pool_item(pool, i);

                if part == TYPE_UNDEFINED {
                    continue;
                }

                if !self.never_undefined(part, MEMBER_LOOKUP_DEPTH, false) {
                    return TYPE_NONE;
                }

                parts.push(part);
            }
        } else if present != TYPE_UNDEFINED {
            return TYPE_NONE;
        }

        let added = if widens {
            self.widen(fallback)
        } else {
            fallback
        };

        parts.push(added);

        self.union(&parts, 0)
    }

    /// The name a property key spells.
    fn key_name(&self, key: u32) -> Vec<u16> {
        if self.ast.kind(key) == N_LITERAL {
            let subtype = self.ast.field(key, NODE_A);

            return if subtype == LIT_STRING {
                self.ast.literal_string(key)
            } else if subtype == LIT_NUMBER {
                numeric_key_name(self.text(key))
            } else {
                self.text(key).to_vec()
            };
        }

        self.ast.name(key)
    }

    /// Whether no value of a type is `undefined` — nor `null`, when
    /// `or_null` — which is `true` only when that is certain.
    fn never_undefined(&self, type_id: u32, depth: u32, or_null: bool) -> bool {
        if type_id == TYPE_NONE || depth == 0 {
            return false;
        }

        let flags = self.builder.type_field(type_id, TY_FLAGS);

        // A type parameter is never what its constraint never is.
        if flags == TYF_TYPE_PARAMETER {
            let constraint = self.builder.type_field(type_id, TY_DATA0);

            return self.never_undefined(constraint, depth - 1, or_null);
        }
        let ruled_out = TYF_ANY
            | TYF_UNKNOWN
            | TYF_UNDEFINED
            | TYF_VOID
            | TYF_TYPE_PARAMETER
            | (if or_null { TYF_NULL } else { 0 });

        if flags == 0 || (flags & ruled_out) != 0 {
            return false;
        }

        // A constituent may be a reference, which says nothing in its flags.
        if (flags & (TYF_UNION | TYF_INTERSECTION)) != 0 {
            let pool = self.builder.type_field(type_id, TY_DATA0);
            let count = self.builder.pool_count(pool);

            return (0..count).all(|i| {
                self.never_undefined(self.builder.pool_item(pool, i), depth - 1, or_null)
            });
        }

        let shape = self.builder.type_field(type_id, TY_SHAPE);

        if (shape & (TYS_DEFERRED | TYS_UNRESOLVED | TYS_FOREIGN)) != 0 {
            return false;
        }

        if (shape & TYS_REFERENCE) == 0 || (shape & TYS_ARRAY) != 0 {
            return true;
        }

        // A reference is as its target is: an alias can name `undefined`.
        let symbol = self.builder.type_field(type_id, TY_SYMBOL);
        let target = if symbol == 0 {
            0
        } else {
            self.builder.symbol_field(symbol - 1, SY_TARGET)
        };

        target != 0
            && self.never_undefined(self.builder.declared_type(target - 1), depth - 1, or_null)
    }
}

/// The value a bigint literal type's text spells: a bigint literal token as
/// written — separators, radix prefix, and the `n` — or one behind a `-`.
/// Text that is not one literal is `None`, equal to nothing.
///
/// The value is its sign and its magnitude in base 2^32, least significant
/// limb first with no leading zero limb, so two spellings of one integer are
/// one value whatever radix each was written in. Zero has no sign.
fn bigint_literal_value(text: &[u16]) -> Option<(bool, Vec<u32>)> {
    let mut at = 0;
    let mut negative = false;

    if text.first() == Some(&45) {
        negative = true;
        at = 1;

        while at < text.len() && text[at] <= 32 {
            at += 1;
        }
    }

    if text.last() != Some(&110) {
        return None;
    }

    // `_` separates digits and means nothing.
    let digits: Vec<u16> = text[at..text.len() - 1]
        .iter()
        .copied()
        .filter(|&unit| unit != 95)
        .collect();
    let mut radix: u64 = 10;
    let mut from = 0;

    if digits.len() > 1 && digits[0] == 48 {
        match digits[1] | 32 {
            120 => radix = 16,
            111 => radix = 8,
            98 => radix = 2,
            _ => {}
        }

        if radix != 10 {
            from = 2;
        }
    }

    if from >= digits.len() {
        return None;
    }

    let mut limbs: Vec<u32> = Vec::new();

    for &unit in &digits[from..] {
        let digit = if (48..=57).contains(&unit) {
            u64::from(unit - 48)
        } else if (97..=102).contains(&(unit | 32)) {
            u64::from((unit | 32) - 87)
        } else {
            return None;
        };

        if digit >= radix {
            return None;
        }

        let mut carry = digit;

        for limb in &mut limbs {
            let wide = u64::from(*limb) * radix + carry;

            *limb = wide as u32;
            carry = wide >> 32;
        }

        if carry != 0 {
            limbs.push(carry as u32);
        }
    }

    Some((negative && !limbs.is_empty(), limbs))
}

/// The value a number literal type's text spells, for telling two spellings
/// of one number apart from two numbers. The text is a numeric literal token
/// as written — separators, radix prefix, legacy octal and all — or one
/// behind a `-`. Text that is not one literal is `NaN`, equal to nothing.
///
/// The radix forms are accumulated digit by digit, exactly as the
/// TypeScript implementation does, so that a literal too long for a double
/// rounds the same way in both.
fn numeric_literal_value(text: &[u16]) -> f64 {
    let mut at = 0;
    let mut negative = false;

    if text.first() == Some(&45) {
        negative = true;
        at = 1;

        while at < text.len() && text[at] <= 32 {
            at += 1;
        }
    }

    // `_` separates digits and means nothing.
    let digits: Vec<u16> = text[at..].iter().copied().filter(|&unit| unit != 95).collect();
    let first = match digits.first() {
        Some(&unit) => unit,
        None => return f64::NAN,
    };

    // A literal starts with a digit or a `.`; anything else is not one.
    if !((48..=57).contains(&first) || first == 46) {
        return f64::NAN;
    }

    let mut radix: u16 = 0;
    let mut from = 0;

    if first == 48 && digits.len() > 1 {
        let second = digits[1] | 32;

        if second == 120 {
            radix = 16;
            from = 2;
        } else if second == 111 {
            radix = 8;
            from = 2;
        } else if second == 98 {
            radix = 2;
            from = 2;
        } else {
            // A leading zero makes a legacy octal literal when every digit
            // after it is one — `010` is eight — and an ordinary decimal
            // otherwise: `08`, `0.5`, `0e1`.
            radix = 8;
            from = 1;

            if digits[1..].iter().any(|unit| !(48..=55).contains(unit)) {
                radix = 0;
            }
        }
    }

    let value = if radix == 0 {
        // The token is ASCII, and `f64`'s parser rounds a decimal the way
        // `Number()` does. It also accepts spellings no token has, which
        // the check on the first character has already ruled out.
        let ascii: String = digits
            .iter()
            .map(|&unit| if unit < 128 { unit as u8 as char } else { '?' })
            .collect();

        ascii.parse::<f64>().unwrap_or(f64::NAN)
    } else {
        let mut value: f64 = 0.0;

        for &unit in &digits[from..] {
            let lower = unit | 32;
            let digit = if (48..=57).contains(&unit) {
                unit - 48
            } else if (97..=102).contains(&lower) {
                lower - 87
            } else {
                return f64::NAN;
            };

            if digit >= radix {
                return f64::NAN;
            }

            value = value * f64::from(radix) + f64::from(digit);
        }

        value
    };

    if negative {
        -value
    } else {
        value
    }
}

/// The name of the record that stands for an `export * from`, as UTF-16.
fn star_name() -> Vec<u16> {
    EXPORT_STAR.encode_utf16().collect()
}

/// Whether UTF-16 code units spell an ASCII name.
fn is_ascii_name(units: &[u16], name: &str) -> bool {
    units.len() == name.len()
        && name
            .bytes()
            .zip(units.iter())
            .all(|(byte, &unit)| u16::from(byte) == unit)
}

/// One word of a scope symbol record.
#[inline]
fn scope_symbol_field(scope_words: &[u32], symbol: u32, field: usize) -> u32 {
    let base = scope_words[SCOPE_H_SYMBOLS_BASE] as usize;

    scope_words[base + symbol as usize * SYMBOL_WORDS + field]
}

/// One word of a scope definition record.
#[inline]
fn scope_definition_field(scope_words: &[u32], definition: u32, field: usize) -> u32 {
    let base = scope_words[SCOPE_H_DEFINITIONS_BASE] as usize;

    scope_words[base + definition as usize * DEFINITION_WORDS + field]
}

/// How many items a scope pool list holds.
#[inline]
fn scope_list_count(scope_words: &[u32], handle: u32) -> u32 {
    if handle == 0 {
        0
    } else {
        scope_words[scope_words[SCOPE_H_POOL_BASE] as usize + handle as usize]
    }
}

/// One item of a scope pool list.
#[inline]
fn scope_list_item(scope_words: &[u32], handle: u32, index: u32) -> u32 {
    scope_words[scope_words[SCOPE_H_POOL_BASE] as usize + handle as usize + 1 + index as usize]
}

/// A string from the scope buffer's table, as UTF-16 code units.
fn scope_string(scope_words: &[u32], id: u32) -> Vec<u16> {
    let strings_base = scope_words[SCOPE_H_STRINGS_BASE] as usize;
    let count = scope_words[SCOPE_H_STRING_COUNT] as usize;
    let start = scope_words[strings_base + id as usize] as usize;
    let end = scope_words[strings_base + id as usize + 1] as usize;
    let data_base = (strings_base + count + 1) * 4;
    let mut bytes: Vec<u8> = Vec::with_capacity(end - start);

    for at in start..end {
        let byte_index = data_base + at;

        bytes.push(((scope_words[byte_index / 4] >> ((byte_index % 4) * 8)) & 0xff) as u8);
    }

    String::from_utf8_lossy(&bytes).encode_utf16().collect()
}

/// Whether `String.prototype.trim()` takes a code unit off an end: white
/// space or a line terminator.
fn is_trimmed_unit(unit: u16) -> bool {
    matches!(
        unit,
        0x09..=0x0d
            | 0x20
            | 0xa0
            | 0x1680
            | 0x2000..=0x200a
            | 0x2028
            | 0x2029
            | 0x202f
            | 0x205f
            | 0x3000
            | 0xfeff
    )
}

/// Whether a string of code units begins with an ASCII one.
fn starts_with_ascii_units(units: &[u16], prefix: &str) -> bool {
    units.len() >= prefix.len()
        && prefix
            .bytes()
            .zip(units)
            .all(|(byte, &unit)| u16::from(byte) == unit)
}
