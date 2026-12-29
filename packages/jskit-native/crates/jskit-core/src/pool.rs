//! Working memory kept between calls, and the hasher the hot maps use.
//!
//! A parse of a 200 KB file fills several megabytes of working buffers. The
//! allocator hands blocks that large back to the operating system, so taking
//! them fresh every call means every page faults in, zeroed, every call.
//! Keeping them on the thread that used them removes that cost, and the next
//! call finds them already in the CPU's caches.

use std::cell::RefCell;
use std::hash::{BuildHasherDefault, Hasher};

/// Buffers above this many elements are freed rather than kept, so that one
/// enormous file does not pin its working memory for the life of the thread.
const LIMIT: usize = 4 << 20;

/// Which working buffer is being taken; each one is kept separately.
#[derive(Clone, Copy)]
pub enum Slot {
    Nodes,
    Lists,
    Tokens,
    Lines,
    Scopes,
    Symbols,
    References,
    Definitions,
    Cells,
    ScopePool,
}

const SLOTS: usize = 10;

thread_local! {
    static WORDS: RefCell<[Vec<u32>; SLOTS]> =
        const { RefCell::new([const { Vec::new() }; SLOTS]) };
}

/// Takes a buffer of at least `size` words. **The words are whatever the last
/// user left**, so a caller has to write each one before it reads it.
pub fn take(slot: Slot, size: usize) -> Vec<u32> {
    let kept = WORDS.with(|words| std::mem::take(&mut words.borrow_mut()[slot as usize]));

    if kept.len() >= size {
        kept
    } else {
        vec![0; size]
    }
}

/// Gives a buffer back for the next call on this thread.
pub fn give(slot: Slot, words: Vec<u32>) {
    if words.len() <= LIMIT {
        // The thread may be shutting down, in which case it is just dropped.
        let _ = WORDS.try_with(|kept| kept.borrow_mut()[slot as usize] = words);
    }
}

/// Copies words into a byte region in the little-endian order the formats
/// store, and returns the offset just past them.
pub fn copy_words(out: &mut [u8], at: usize, words: &[u32]) -> usize {
    let end = at + words.len() * 4;

    for (target, word) in out[at..end].chunks_exact_mut(4).zip(words) {
        target.copy_from_slice(&word.to_le_bytes());
    }

    end
}

/// A multiply-and-rotate hasher for short keys: names and small integers.
/// The standard hasher resists crafted collisions at several times the cost.
#[derive(Default, Clone, Copy)]
pub struct FastHasher(u64);

impl FastHasher {
    #[inline]
    fn add(&mut self, value: u64) {
        self.0 = (self.0.rotate_left(5) ^ value).wrapping_mul(0x517c_c1b7_2722_0a95);
    }
}

impl Hasher for FastHasher {
    #[inline]
    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);

        for chunk in &mut chunks {
            self.add(u64::from_le_bytes(chunk.try_into().unwrap()));
        }

        let mut rest = 0u64;

        for &byte in chunks.remainder() {
            rest = (rest << 8) | u64::from(byte);
        }

        self.add(rest);
    }

    #[inline]
    fn write_u32(&mut self, value: u32) {
        self.add(u64::from(value));
    }

    #[inline]
    fn write_usize(&mut self, value: usize) {
        self.add(value as u64);
    }

    #[inline]
    fn finish(&self) -> u64 {
        // The table index comes from the low bits, which the multiplication
        // mixes least.
        self.0.rotate_left(26)
    }
}

/// A hash map over [`FastHasher`].
pub type FastMap<K, V> = std::collections::HashMap<K, V, BuildHasherDefault<FastHasher>>;
