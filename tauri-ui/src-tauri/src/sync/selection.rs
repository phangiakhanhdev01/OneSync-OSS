//! Events select branches of the normal, filtered directory traversal.
//! Never open an event path directly. Renamed directories include all descendants.
use std::{
    collections::HashMap,
    ffi::{OsStr, OsString},
    path::{Component, Path, PathBuf},
};

#[derive(Default)]
pub(crate) enum ScanScope {
    #[default]
    All,
    Branches(HashMap<OsString, ScanScope>),
}

fn key(name: &OsStr) -> OsString {
    #[cfg(windows)]
    if let Some(name) = name.to_str() {
        return name.to_lowercase().into();
    }
    name.to_owned()
}

impl ScanScope {
    pub(crate) fn for_paths(
        source: &Path,
        destination: &Path,
        paths: impl IntoIterator<Item = PathBuf>,
    ) -> Self {
        let mut scope = Self::Branches(HashMap::new());
        for path in paths {
            let Ok(relative) = path
                .strip_prefix(source)
                .or_else(|_| path.strip_prefix(destination))
            else {
                return Self::All;
            };
            // Bound trie depth as well as the number of paths in the inbox.
            if relative.components().count() > 128 || relative.as_os_str().is_empty() {
                return Self::All;
            }
            let mut node = &mut scope;
            for component in relative.components() {
                let Component::Normal(name) = component else {
                    return Self::All;
                };
                let Self::Branches(children) = node else {
                    break;
                };
                node = children
                    .entry(key(name))
                    .or_insert_with(|| Self::Branches(HashMap::new()));
            }
            *node = Self::All;
        }
        scope
    }

    pub(super) fn child(&self, name: &OsStr) -> Option<&Self> {
        match self {
            Self::All => Some(self),
            Self::Branches(children) => children.get(&key(name)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn directory_events_override_descendants_and_out_of_root_requests_full_scan() {
        let a = Path::new("a");
        let b = Path::new("b");
        for events in [
            [a.join("d/file"), b.join("d")],
            [b.join("d"), a.join("d/file")],
        ] {
            let scope = ScanScope::for_paths(a, b, events);
            assert!(matches!(scope.child(OsStr::new("d")), Some(ScanScope::All)));
            assert!(scope.child(OsStr::new("other")).is_none());
        }
        for unexpected in [a.to_owned(), a.join("../outside"), PathBuf::from("other/x")] {
            assert!(matches!(
                ScanScope::for_paths(a, b, [unexpected]),
                ScanScope::All
            ));
        }
    }
}
