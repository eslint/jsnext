//! A type buffer read as another file's: by the names it exports and the
//! members its types have, with nothing but the buffer in hand.
//!
//! Port of `packages/jskit/src/types/foreign-types.ts` and `lib-types.ts`,
//! with the word-level reads `types-buffer-reader.ts` supplies there. The
//! walk reads its own file through the parse and scope buffers; a type that
//! lives in another buffer — the standard library's — has neither, so
//! everything the walk asks of it goes through here.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, OnceLock};

use super::buffer::*;

/// The standard library's type buffer, base64-encoded: the bytes
/// `packages/jskit/src/types/lib-buffer.ts` holds, written by the same run
/// of `scripts/types/generate-lib.mjs`.
const LIB_TYPES: &str = include_str!("lib_types.b64");

/// What every index over one buffer reads: the buffer, and what is
/// worked out of the whole of it.
struct Shared {
    /// The words of the whole buffer.
    words: Vec<u32>,

    /// Every string in the buffer, decoded, by ID.
    strings: Vec<Vec<u16>>,

    /// Type ID to the member ID each of its member names has.
    members: HashMap<u32, HashMap<Vec<u16>, u32>>,

    /// Symbol ID to the first class or interface that carries it.
    records: HashMap<u32, u32>,

    /// The symbols, plus one, two declarations each have a record for: a
    /// class and an interface of one name.
    split: HashSet<u32>,

    /// Type ID of a class's instances to the class's constructor.
    constructors: HashMap<u32, u32>,
}

/// A type buffer, indexed for reading from another file's walk.
///
/// A script's buffer also says what each ambient module it declares
/// exports. Those are read the way a file's own exports are, each through
/// an index of its own over the same buffer: `module()`.
pub struct ForeignTypes {
    /// The buffer, which the index of each ambient module shares.
    shared: Arc<Shared>,

    /// Exported name to the position of its export record.
    exports: HashMap<Vec<u16>, u32>,

    /// The positions of the export records indexed here, in order: the
    /// file's own exports, or those of one ambient module it declares.
    entries: Vec<u32>,

    /// What each ambient module the file declares exports, by the
    /// module's name. Empty for a file that declares none, and for the
    /// index of an ambient module itself.
    modules: HashMap<Vec<u16>, ForeignTypes>,

    /// What a module's `declare global` blocks declare, indexed as
    /// exports are; `None` for a module with none, and for a script,
    /// whose own exports are its globals.
    declared_globals: Option<Box<ForeignTypes>>,

    /// Whether any name indexed here is marked `@deprecated`.
    pub has_deprecated_exports: bool,
}

impl ForeignTypes {
    /// Indexes a type buffer, or `None` when the bytes are not a type
    /// buffer this version reads.
    pub fn new(bytes: &[u8]) -> Option<Self> {
        if bytes.len() < TYPES_HEADER_WORDS * 4 {
            return None;
        }

        let words: Vec<u32> = bytes
            .chunks_exact(4)
            .map(|chunk| u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]))
            .collect();

        if words[TYPES_H_MAGIC] != TYPES_BUFFER_MAGIC || words[TYPES_H_VERSION] != TYPES_BUFFER_VERSION
        {
            return None;
        }

        let strings_base = words[TYPES_H_STRINGS_BASE] as usize;
        let string_count = words[TYPES_H_STRING_COUNT] as usize;
        let data_base = (strings_base + string_count + 1) * 4;
        let mut strings: Vec<Vec<u16>> = Vec::with_capacity(string_count);

        for id in 0..string_count {
            let start = data_base + words[strings_base + id] as usize;
            let end = data_base + words[strings_base + id + 1] as usize;

            strings.push(
                String::from_utf8_lossy(&bytes[start..end])
                    .encode_utf16()
                    .collect(),
            );
        }

        let mut foreign = ForeignTypes {
            shared: Arc::new(Shared {
                words,
                strings,
                members: HashMap::new(),
                records: HashMap::new(),
                split: HashSet::new(),
                constructors: HashMap::new(),
            }),
            exports: HashMap::new(),
            entries: Vec::new(),
            modules: HashMap::new(),
            declared_globals: None,
            has_deprecated_exports: false,
        };

        foreign.index(0, foreign.export_count());

        let mut members: HashMap<u32, HashMap<Vec<u16>, u32>> = HashMap::new();
        let mut records: HashMap<u32, u32> = HashMap::new();
        let mut nodes: HashMap<u32, u32> = HashMap::new();
        let mut split: HashSet<u32> = HashSet::new();
        let mut constructors: HashMap<u32, u32> = HashMap::new();

        // Every type's member names, once: one buffer serves every file.
        for type_id in 0..foreign.shared.words[TYPES_H_TYPE_COUNT] {
            let first = foreign.type_field(type_id, TY_MEMBER_FIRST);
            let count = foreign.type_field(type_id, TY_MEMBER_COUNT);
            let shape = foreign.type_field(type_id, TY_SHAPE);
            let named = foreign.type_field(type_id, TY_SYMBOL);

            if named != 0
                && (shape & (TYS_CLASS | TYS_INTERFACE)) != 0
                && (shape & TYS_REFERENCE) == 0
            {
                records.entry(named - 1).or_insert(type_id);

                // A copy made for type arguments is of the same declaration.
                let node = foreign.type_field(type_id, TY_NODE);

                if node != 0 && *nodes.entry(named).or_insert(node) != node {
                    split.insert(named);
                }
            }

            if named != 0 && (shape & TYS_CONSTRUCTOR) != 0 {
                let made = foreign.type_field(type_id, TY_DATA1);

                constructors.entry(made).or_insert(type_id);
            }

            if count == 0 {
                continue;
            }

            let mut names: HashMap<Vec<u16>, u32> = HashMap::new();

            for member in first..first + count {
                if (foreign.member_field(member, TM_FLAGS) & (TMF_INDEX_STRING | TMF_INDEX_NUMBER))
                    != 0
                {
                    continue;
                }

                // The first member of a name is the one a read finds.
                names
                    .entry(foreign.string(foreign.member_field(member, TM_NAME)).to_vec())
                    .or_insert(member);
            }

            members.insert(type_id, names);
        }

        // No index of an ambient module holds the buffer yet.
        let shared = Arc::get_mut(&mut foreign.shared)?;

        shared.members = members;
        shared.records = records;
        shared.split = split;
        shared.constructors = constructors;

        // Each ambient module: the records from its name to the next one.
        let count = foreign.export_count() + foreign.shared.words[TYPES_H_AMBIENT_COUNT];
        let mut at = foreign.export_count();

        while at < count {
            let mut next = at + 1;

            while next < count
                && (foreign.export_field(next, EX_FLAGS) & (EXF_MODULE | EXF_GLOBAL)) == 0
            {
                next += 1;
            }

            let flags = foreign.export_field(at, EX_FLAGS);

            if (flags & (EXF_MODULE | EXF_GLOBAL)) != 0 {
                let mut module = ForeignTypes {
                    shared: Arc::clone(&foreign.shared),
                    exports: HashMap::new(),
                    entries: Vec::new(),
                    modules: HashMap::new(),
                    declared_globals: None,
                    has_deprecated_exports: false,
                };

                module.index(at + 1, next);

                if (flags & EXF_GLOBAL) != 0 {
                    foreign.declared_globals = Some(Box::new(module));
                } else {
                    foreign
                        .modules
                        .insert(foreign.string(foreign.export_field(at, EX_NAME)).to_vec(), module);
                }
            }

            at = next;
        }

        Some(foreign)
    }

    /// Indexes the export records from one position up to another.
    fn index(&mut self, first: u32, end: u32) {
        for entry in first..end {
            let name = self.string(self.export_field(entry, EX_NAME)).to_vec();

            self.entries.push(entry);
            self.exports.insert(name, entry);
            self.has_deprecated_exports |=
                (self.export_field(entry, EX_FLAGS) & EXF_DEPRECATED) != 0;
        }
    }

    /// The positions of the export records indexed here, in order.
    pub fn entries(&self) -> &[u32] {
        &self.entries
    }

    /// What an ambient module the file declares exports, `None` when it
    /// declares no module of that name.
    pub fn module(&self, name: &[u16]) -> Option<&ForeignTypes> {
        self.modules.get(name)
    }

    /// The globals the file declares, indexed as exports are: the
    /// file's own index for a script, whose exports are its globals, and
    /// for a module an index of what its `declare global` blocks declare;
    /// `None` for a module with none.
    pub fn globals(&self) -> Option<&ForeignTypes> {
        if self.is_module() {
            self.declared_globals.as_deref()
        } else {
            Some(self)
        }
    }

    /// Whether the file declares any ambient module.
    pub fn has_modules(&self) -> bool {
        !self.modules.is_empty()
    }

    /// The name of each ambient module the file declares, in no order.
    pub fn module_names(&self) -> impl Iterator<Item = &[u16]> {
        self.modules.keys().map(Vec::as_slice)
    }

    /// Reads one field of a type record.
    pub fn type_field(&self, type_id: u32, field: usize) -> u32 {
        self.shared.words[self.shared.words[TYPES_H_TYPES_BASE] as usize + type_id as usize * TYPE_WORDS + field]
    }

    /// Reads one field of a member record.
    pub fn member_field(&self, member: u32, field: usize) -> u32 {
        self.shared.words
            [self.shared.words[TYPES_H_MEMBERS_BASE] as usize + member as usize * MEMBER_WORDS + field]
    }

    /// Reads one field of a symbol record.
    pub fn symbol_field(&self, symbol: u32, field: usize) -> u32 {
        self.shared.words
            [self.shared.words[TYPES_H_SYMBOLS_BASE] as usize + symbol as usize * TYPE_SYMBOL_WORDS + field]
    }

    /// The type a scope symbol declares.
    pub fn declared_type(&self, symbol: u32) -> u32 {
        self.shared.words[self.shared.words[TYPES_H_DECLARED_TYPES_BASE] as usize + symbol as usize]
    }

    /// The items of a pooled list, empty for handle `0`.
    pub fn list_items(&self, handle: u32) -> Vec<u32> {
        if handle == 0 {
            return Vec::new();
        }

        let base = self.shared.words[TYPES_H_POOL_BASE] as usize + handle as usize;
        let count = self.shared.words[base] as usize;

        self.shared.words[base + 1..base + 1 + count].to_vec()
    }

    /// A string, by ID.
    pub fn string(&self, id: u32) -> &[u16] {
        &self.shared.strings[id as usize]
    }

    /// Whether the file is a module, whose exports are what it exports;
    /// a script's are the globals it declares.
    pub fn is_module(&self) -> bool {
        (self.shared.words[TYPES_H_FLAGS] & TYPES_F_MODULE) != 0
    }

    /// Whether the file may export a name as a type alone that its
    /// export record calls a value: `export type { C }` of a class.
    pub fn exports_types(&self) -> bool {
        (self.shared.words[TYPES_H_FLAGS] & TYPES_F_TYPE_EXPORTS) != 0
    }

    /// Whether it may for a reason other than `export type * from`.
    pub fn exports_type_names(&self) -> bool {
        (self.shared.words[TYPES_H_FLAGS] & TYPES_F_TYPE_NAMES) != 0
    }

    /// How many names the file exports.
    pub fn export_count(&self) -> u32 {
        self.shared.words[TYPES_H_EXPORT_COUNT]
    }

    /// Reads one field of an export record.
    pub fn export_field(&self, entry: u32, field: usize) -> u32 {
        self.shared.words[self.shared.words[TYPES_H_EXPORTS_BASE] as usize + entry as usize * EXPORT_WORDS + field]
    }

    /// Whether the file marks a name it exports `@deprecated`: it exports
    /// the name, and every declaration of it is deprecated.
    pub fn is_deprecated_export(&self, name: &[u16]) -> bool {
        if !self.has_deprecated_exports {
            return false;
        }

        match self.export_of(name) {
            Some(entry) => (self.export_field(entry, EX_FLAGS) & EXF_DEPRECATED) != 0,
            None => false,
        }
    }

    /// The export record of a name, `None` when the file exports no such
    /// name.
    pub fn export_of(&self, name: &[u16]) -> Option<u32> {
        self.exports.get(name).copied()
    }

    /// The class or interface a symbol names. A reference names its type
    /// by a scope symbol wherever there is one; this is the way to the
    /// record for a name that has none, which is a type the file copied
    /// from another to export it again.
    pub fn record_of(&self, symbol: u32) -> Option<u32> {
        self.shared.records.get(&symbol).copied()
    }

    /// Whether a class or an interface is one of two declarations that
    /// make one type, each with a record of its own: a class and an
    /// interface of one name. Neither record holds the other's members.
    pub fn is_split(&self, type_id: u32) -> bool {
        self.shared.split.contains(&self.type_field(type_id, TY_SYMBOL))
    }

    /// The records of the other declarations that make one type with a
    /// class or an interface, the interface of a class's name or the
    /// class of an interface's, in the order the buffer lists them. None
    /// for a type that is not split.
    pub fn halves_of(&self, type_id: u32) -> Vec<u32> {
        let symbol = self.type_field(type_id, TY_SYMBOL);
        let mut nodes = vec![self.type_field(type_id, TY_NODE)];
        let mut halves = Vec::new();

        if symbol == 0 {
            return halves;
        }

        for at in 0..self.shared.words[TYPES_H_TYPE_COUNT] {
            let shape = self.type_field(at, TY_SHAPE);
            let node = self.type_field(at, TY_NODE);

            // A copy made for type arguments is of the same declaration.
            if self.type_field(at, TY_SYMBOL) == symbol
                && node != 0
                && (shape & (TYS_CLASS | TYS_INTERFACE)) != 0
                && (shape & TYS_REFERENCE) == 0
                && !nodes.contains(&node)
            {
                nodes.push(node);
                halves.push(at);
            }
        }

        halves
    }

    /// The constructor of a class: what the class is as a value, which
    /// holds its static members. `None` when the type is no class the
    /// buffer declares.
    pub fn constructor_of(&self, instance: u32) -> Option<u32> {
        self.shared.constructors.get(&instance).copied()
    }

    /// The member of a type that has a name, among the type's own members.
    /// An index signature has no name and is never it.
    pub fn member_of(&self, type_id: u32, name: &[u16]) -> Option<u32> {
        self.shared.members.get(&type_id)?.get(name).copied()
    }

    /// The pool handle of the type parameters named for a generic function,
    /// class, or interface, by binary search over the sorted index; `0` for
    /// a type with none.
    pub fn type_parameters(&self, type_id: u32) -> u32 {
        self.indexed(type_id, TP_PARAMETERS)
    }

    /// The pool handle of a function's parameter markers — one
    /// `PARAMETER_*` for each parameter — `0` for a function whose every
    /// parameter is required.
    pub fn parameter_markers(&self, type_id: u32) -> u32 {
        self.indexed(type_id, TP_MARKERS)
    }

    /// The pool handle of an overloaded function's signatures in the
    /// order a call tries them, `0` when that is the order the record
    /// lists them in.
    pub fn call_order(&self, type_id: u32) -> u32 {
        self.indexed(type_id, TP_ORDER)
    }

    /// What an object type is called through: the type ID of a function,
    /// `0` for a type that declares no call signature.
    pub fn call_signature(&self, type_id: u32) -> u32 {
        self.indexed(type_id, TP_CALL)
    }

    /// What `new` of an object type goes through: the type ID of a
    /// function, `0` for a type that declares no construct signature.
    pub fn construct_signature(&self, type_id: u32) -> u32 {
        self.indexed(type_id, TP_CONSTRUCT)
    }

    /// What a type's member run leaves out: the pool handle of a word
    /// that is `1` where the list is all of it, then groups laid out as
    /// members are; `0` for a type with no such list.
    pub fn extra_members(&self, type_id: u32) -> u32 {
        self.indexed(type_id, TP_EXTRA)
    }

    /// One field of a type's entry in the type index, by binary search
    /// over the sorted entries; `0` for a type with no entry.
    fn indexed(&self, type_id: u32, field: usize) -> u32 {
        let base = self.shared.words[TYPES_H_PARAMETERS_BASE] as usize;
        let count = self.shared.words[TYPES_H_PARAMETER_COUNT] as usize;
        let mut low = 0;
        let mut high = count;

        while low < high {
            let mid = (low + high) / 2;

            if self.shared.words[base + mid * TYPE_PARAMETERS_WORDS + TP_TYPE] < type_id {
                low = mid + 1;
            } else {
                high = mid;
            }
        }

        if low < count && self.shared.words[base + low * TYPE_PARAMETERS_WORDS + TP_TYPE] == type_id {
            self.shared.words[base + low * TYPE_PARAMETERS_WORDS + field]
        } else {
            0
        }
    }
}

/// Decodes standard base64, ignoring anything that is not in its alphabet.
fn decode_base64(text: &str) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(text.len() / 4 * 3);
    let mut bits = 0u32;
    let mut held = 0u32;

    for byte in text.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => continue,
        };

        bits = (bits << 6) | u32::from(value);
        held += 6;

        if held >= 8 {
            held -= 8;
            bytes.push((bits >> held) as u8);
            bits &= (1 << held) - 1;
        }
    }

    bytes
}

/// The standard library's types, decoded on first use and kept; `None`
/// when no buffer has been generated.
pub fn lib_types() -> Option<&'static ForeignTypes> {
    static LIBRARY: OnceLock<Option<ForeignTypes>> = OnceLock::new();

    LIBRARY
        .get_or_init(|| ForeignTypes::new(&decode_base64(LIB_TYPES)))
        .as_ref()
}
