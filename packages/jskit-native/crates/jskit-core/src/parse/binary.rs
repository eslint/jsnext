//! The binary parse buffer layout and its assembly.
//!
//! Port of `packages/jskit/src/parse/binary.ts`. The buffer this module
//! produces must be byte-identical to the one the TypeScript implementation
//! builds for the same source and options.

use super::node_kinds::{NODE_A, NODE_BYTES, NODE_KIND, NODE_WORDS};
use crate::pool::{self, copy_words, Slot};
use super::slots::{SLOT_DATA, SLOT_DESCRIPTORS, SLOT_LIST};

/// Magic number identifying a parse buffer: "JSPB" in little-endian ASCII.
pub const PARSE_MAGIC: u32 = 0x4250534a;

/// Format version of the parse buffer.
pub const PARSE_VERSION: u32 = 2;

/// Size of the parse buffer header in bytes.
pub const PARSE_HEADER_BYTES: u32 = 68;

pub const PARSE_HEADER_MAGIC: usize = 0;
pub const PARSE_HEADER_VERSION: usize = 1;
pub const PARSE_HEADER_FLAGS: usize = 2;
pub const PARSE_HEADER_ROOT: usize = 3;
pub const PARSE_HEADER_NODE_COUNT: usize = 4;
pub const PARSE_HEADER_NODE_BYTES: usize = 5;
pub const PARSE_HEADER_NODES_OFFSET: usize = 6;
pub const PARSE_HEADER_LIST_COUNT: usize = 7;
pub const PARSE_HEADER_LIST_OFFSET: usize = 8;
pub const PARSE_HEADER_TOKEN_COUNT: usize = 9;
pub const PARSE_HEADER_TOKEN_BYTES: usize = 10;
pub const PARSE_HEADER_TOKENS_OFFSET: usize = 11;
pub const PARSE_HEADER_LINE_COUNT: usize = 12;
pub const PARSE_HEADER_LINES_OFFSET: usize = 13;
pub const PARSE_HEADER_SOURCE_LENGTH: usize = 14;
pub const PARSE_HEADER_SOURCE_OFFSET: usize = 15;
pub const PARSE_HEADER_PARENTS_OFFSET: usize = 16;

pub const PARSE_FLAG_SOURCE_EMBEDDED: u32 = 1;
pub const PARSE_FLAG_PARENTS: u32 = 1 << 1;
pub const PARSE_FLAG_TOKENS: u32 = 1 << 4;

pub const PARSE_SOURCE_TYPE_SHIFT: u32 = 2;
pub const SOURCE_TYPE_MODULE: u32 = 0;
pub const SOURCE_TYPE_SCRIPT: u32 = 1;
pub const SOURCE_TYPE_COMMONJS: u32 = 2;

/// Size of one token record in bytes.
pub const TOKEN_BYTES: u32 = 16;

/// A line terminator appeared between this token and the previous one.
pub const TF_NEWLINE_BEFORE: u32 = 1 << 0;

/// The token's text contains at least one backslash escape sequence.
pub const TF_HAS_ESCAPE: u32 = 1 << 1;

/// The token contains an escape that is invalid outside a tagged template.
pub const TF_INVALID_ESCAPE: u32 = 1 << 2;

/// The token uses legacy octal syntax, which is banned in strict mode.
pub const TF_LEGACY_OCTAL: u32 = 1 << 3;

/// A growable array of 32-bit words.
///
/// Unlike `Vec::truncate`, shrinking `length` leaves the words beyond it in
/// place, which the tokenizer's peek cache relies on: a rolled-back record can
/// be reinstated by putting the length back, exactly as in the TypeScript
/// `WordBuffer`.
pub struct WordBuffer {
    /// The backing storage; grown by doubling, never shrunk.
    pub words: Vec<u32>,

    /// Number of words written so far.
    pub length: usize,
}

impl WordBuffer {
    pub fn new(initial_words: usize) -> Self {
        WordBuffer {
            words: vec![0; initial_words.max(1)],
            length: 0,
        }
    }

    /// Creates a buffer over working memory kept from an earlier call. Its
    /// words are stale, so whoever reserves from it must write every one.
    pub fn pooled(slot: Slot, initial_words: usize) -> Self {
        WordBuffer {
            words: pool::take(slot, initial_words.max(1)),
            length: 0,
        }
    }

    /// Ensures `count` more words fit and returns the index to write at.
    #[inline]
    pub fn reserve(&mut self, count: usize) -> usize {
        let needed = self.length + count;

        if needed > self.words.len() {
            self.grow(needed);
        }

        let start = self.length;

        self.length = needed;

        start
    }

    fn grow(&mut self, needed: usize) {
        let mut capacity = self.words.len() * 2;

        while capacity < needed {
            capacity *= 2;
        }

        self.words.resize(capacity, 0);
    }

    /// Appends a single word.
    #[inline]
    pub fn push(&mut self, value: u32) -> usize {
        let index = self.reserve(1);

        self.words[index] = value;

        index
    }
}

/// Rounds a byte count up to the next multiple of four.
#[inline]
pub fn align_words(bytes: u32) -> u32 {
    (bytes + 3) & !3
}

/// Derives the parent of every node from the node and list regions.
pub fn fill_parent_table(
    parents: &mut [u32],
    nodes: &[u32],
    node_count: u32,
    lists: &[u32],
) {
    for node in 1..node_count as usize {
        let base = node * NODE_WORDS;
        let mut descriptors = SLOT_DESCRIPTORS[nodes[base + NODE_KIND] as usize];
        let mut word = base + NODE_A;

        while descriptors != 0 {
            let descriptor = (descriptors & 3) as u32;

            if descriptor != SLOT_DATA {
                let value = nodes[word] as usize;

                // Zero is the empty list and the absent child alike.
                if value != 0 {
                    if descriptor == SLOT_LIST {
                        let size = lists[value] as usize;

                        for i in 1..=size {
                            let child = lists[value + i] as usize;

                            // A zero element is an array hole, as in `[a, , b]`.
                            if child != 0 {
                                parents[child] = node as u32;
                            }
                        }
                    } else {
                        parents[value] = node as u32;
                    }
                }
            }

            word += 1;
            descriptors >>= 2;
        }
    }
}

/// Everything a parse produced, before it is laid out in one buffer.
///
/// The caller owns the memory the buffer is written to, so that the Node-API
/// binding can have it written straight into an `ArrayBuffer`. Dropping this
/// keeps the working memory for the next parse on the thread.
pub struct ParsedProgram<'a> {
    pub nodes: WordBuffer,
    pub node_count: u32,
    pub lists: WordBuffer,
    pub root: u32,
    pub tokens: WordBuffer,
    pub token_count: u32,
    pub store_tokens: bool,
    pub line_starts: Vec<u32>,
    pub line_count: u32,
    pub source: &'a [u16],
    pub embed_source: bool,
    pub parents: bool,
    pub source_type: u32,
}

impl Drop for ParsedProgram<'_> {
    fn drop(&mut self) {
        pool::give(Slot::Nodes, std::mem::take(&mut self.nodes.words));
        pool::give(Slot::Lists, std::mem::take(&mut self.lists.words));
        pool::give(Slot::Lines, std::mem::take(&mut self.line_starts));

        // Nothing was taken when the records were not wanted.
        if self.store_tokens {
            pool::give(Slot::Tokens, std::mem::take(&mut self.tokens.words));
        }
    }
}

impl ParsedProgram<'_> {
    /// The byte offsets of every region, in order, ending with the total.
    fn layout(&self) -> [u32; 7] {
        let nodes_offset = PARSE_HEADER_BYTES;
        let parents_offset = nodes_offset + self.node_count * NODE_BYTES;
        let list_offset = parents_offset + if self.parents { self.node_count * 4 } else { 0 };
        let tokens_offset = list_offset + (self.lists.length as u32) * 4;
        let lines_offset = tokens_offset
            + if self.store_tokens {
                self.token_count * TOKEN_BYTES
            } else {
                0
            };
        let source_offset = lines_offset + self.line_count * 4;
        let total = source_offset
            + if self.embed_source {
                align_words((self.source.len() as u32) * 2)
            } else {
                0
            };

        [
            nodes_offset,
            parents_offset,
            list_offset,
            tokens_offset,
            lines_offset,
            source_offset,
            total,
        ]
    }

    /// How many bytes `write_to()` fills.
    pub fn byte_length(&self) -> usize {
        self.layout()[6] as usize
    }

    /// Writes the parse buffer into `out`, which must be exactly
    /// `byte_length()` long. Every byte is stored, so `out` need not be zeroed.
    pub fn write_to(&self, out: &mut [u8]) {
        let [nodes_offset, parents_offset, list_offset, tokens_offset, lines_offset, source_offset, _] =
            self.layout();
        let mut header = [0u32; (PARSE_HEADER_BYTES / 4) as usize];

        header[PARSE_HEADER_MAGIC] = PARSE_MAGIC;
        header[PARSE_HEADER_VERSION] = PARSE_VERSION;
        header[PARSE_HEADER_FLAGS] = (if self.embed_source { PARSE_FLAG_SOURCE_EMBEDDED } else { 0 })
            | (if self.parents { PARSE_FLAG_PARENTS } else { 0 })
            | (if self.store_tokens { PARSE_FLAG_TOKENS } else { 0 })
            | (self.source_type << PARSE_SOURCE_TYPE_SHIFT);
        header[PARSE_HEADER_ROOT] = self.root;
        header[PARSE_HEADER_NODE_COUNT] = self.node_count;
        header[PARSE_HEADER_NODE_BYTES] = NODE_BYTES;
        header[PARSE_HEADER_NODES_OFFSET] = nodes_offset;
        header[PARSE_HEADER_PARENTS_OFFSET] = parents_offset;
        header[PARSE_HEADER_LIST_COUNT] = self.lists.length as u32;
        header[PARSE_HEADER_LIST_OFFSET] = list_offset;
        header[PARSE_HEADER_TOKEN_COUNT] = self.token_count;
        header[PARSE_HEADER_TOKEN_BYTES] = TOKEN_BYTES;
        header[PARSE_HEADER_TOKENS_OFFSET] = tokens_offset;
        header[PARSE_HEADER_LINE_COUNT] = self.line_count;
        header[PARSE_HEADER_LINES_OFFSET] = lines_offset;
        header[PARSE_HEADER_SOURCE_LENGTH] = self.source.len() as u32;
        header[PARSE_HEADER_SOURCE_OFFSET] = source_offset;

        copy_words(out, 0, &header);

        let nodes = &self.nodes.words[..self.node_count as usize * NODE_WORDS];

        copy_words(out, nodes_offset as usize, nodes);

        if self.parents {
            let mut parents = vec![0u32; self.node_count as usize];

            fill_parent_table(&mut parents, nodes, self.node_count, &self.lists.words);
            copy_words(out, parents_offset as usize, &parents);
        }

        copy_words(out, list_offset as usize, &self.lists.words[..self.lists.length]);

        if self.store_tokens {
            let words = self.token_count as usize * (TOKEN_BYTES / 4) as usize;

            copy_words(out, tokens_offset as usize, &self.tokens.words[..words]);
        }

        copy_words(
            out,
            lines_offset as usize,
            &self.line_starts[..self.line_count as usize],
        );

        if self.embed_source {
            for (target, unit) in out[source_offset as usize..]
                .chunks_exact_mut(2)
                .zip(self.source)
            {
                target.copy_from_slice(&unit.to_le_bytes());
            }

            // An odd length leaves half a word of padding.
            out[source_offset as usize + self.source.len() * 2..].fill(0);
        }
    }
}
