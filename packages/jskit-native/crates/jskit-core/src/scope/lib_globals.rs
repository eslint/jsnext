//! Turns `lib` names into the globals an analysis declares.
//!
//! Port of `packages/jskit/src/scope/lib.ts`, over the same strings in
//! `lib_tables.rs`. The order is depth first, each entry's references before
//! its own globals, every entry once; a name several entries declare keeps
//! its first position and gets the union of their characteristics. That
//! order is part of what makes the two scope buffers byte-identical.
//!
//! Resolution runs once per distinct `lib` list and is cached.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, OnceLock};

use super::lib_tables::LIB_TABLE;
use crate::pool::FastMap;

/// The globals one `lib` list declares, in declaration order.
pub struct LibGlobals {
    /// The global names, as UTF-16 code units.
    pub names: Vec<Vec<u16>>,

    /// Each name's `GLOBAL_*` characteristics, by position.
    pub characteristics: Vec<u8>,

    /// Each name's position, for looking a referenced name up.
    pub positions: FastMap<Vec<u16>, usize>,

    /// The list's names, lowercased and comma-joined: its cache key.
    pub key: String,
}

/// The name `x as const` and `<const>x` write where a type goes, declared as
/// a type whatever the `lib`. See `CONST_ASSERTION_NAME` in `lib.ts`.
pub const CONST_ASSERTION_NAME: &str = "const";

/// The `lib` an analysis gets when it is not told one.
pub fn default_lib() -> Vec<String> {
    vec!["esnext".to_string()]
}

/// Table entries by `lib` name.
fn entries() -> &'static HashMap<&'static str, &'static str> {
    static ENTRIES: OnceLock<HashMap<&'static str, &'static str>> = OnceLock::new();

    ENTRIES.get_or_init(|| {
        LIB_TABLE
            .iter()
            .map(|entry| (entry.split(' ').next().unwrap(), *entry))
            .collect()
    })
}

/// Resolved lists by their names, lowercased and comma-joined.
fn cache() -> &'static Mutex<HashMap<String, Arc<LibGlobals>>> {
    static CACHE: OnceLock<Mutex<HashMap<String, Arc<LibGlobals>>>> = OnceLock::new();

    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Resolves a `lib` list into the globals it declares.
///
/// Fails with the same message as the TypeScript implementation when a name
/// is not a `lib` TypeScript defines.
pub fn resolve_lib(lib: &[String]) -> Result<Arc<LibGlobals>, String> {
    let requested: Vec<String> = lib.iter().map(|name| name.to_lowercase()).collect();
    let key = requested.join(",");

    if let Some(resolved) = cache().lock().unwrap().get(&key) {
        return Ok(Arc::clone(resolved));
    }

    let mut names: Vec<&'static str> = Vec::new();
    let mut characteristics: Vec<u8> = Vec::new();
    let mut positions: HashMap<&'static str, usize> = HashMap::new();
    let mut visited: HashSet<&'static str> = HashSet::new();

    fn visit(
        name: &str,
        names: &mut Vec<&'static str>,
        characteristics: &mut Vec<u8>,
        positions: &mut HashMap<&'static str, usize>,
        visited: &mut HashSet<&'static str>,
    ) -> Result<(), String> {
        let entry = match entries().get(name) {
            Some(entry) => *entry,
            None => return Err(format!("Unknown lib \"{name}\".")),
        };
        let own_name = entry.split(' ').next().unwrap();

        if !visited.insert(own_name) {
            return Ok(());
        }

        for token in entry.split(' ').skip(1) {
            let first = token.as_bytes()[0];

            if first == b'@' {
                visit(&token[1..], names, characteristics, positions, visited)?;
                continue;
            }

            let global = &token[1..];
            let bits = first - b'0';

            match positions.get(global) {
                Some(&position) => characteristics[position] |= bits,
                None => {
                    positions.insert(global, names.len());
                    names.push(global);
                    characteristics.push(bits);
                }
            }
        }

        Ok(())
    }

    for name in &requested {
        visit(
            name,
            &mut names,
            &mut characteristics,
            &mut positions,
            &mut visited,
        )?;
    }

    let names: Vec<Vec<u16>> = names
        .iter()
        .map(|name| name.encode_utf16().collect())
        .collect();
    let positions = names
        .iter()
        .enumerate()
        .map(|(position, name)| (name.clone(), position))
        .collect();
    let resolved = Arc::new(LibGlobals {
        names,
        characteristics,
        positions,
        key: key.clone(),
    });

    cache().lock().unwrap().insert(key, Arc::clone(&resolved));

    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_a_name_across_entries() {
        let resolved = resolve_lib(&["ES2015".to_string()]).unwrap();
        let promise: Vec<u16> = "Promise".encode_utf16().collect();
        let position = resolved.names.iter().position(|name| *name == promise);

        assert_eq!(resolved.characteristics[position.unwrap()], 7);
    }

    #[test]
    fn rejects_an_unknown_name() {
        assert_eq!(
            resolve_lib(&["es1999".to_string()]).err().unwrap(),
            "Unknown lib \"es1999\"."
        );
    }
}
