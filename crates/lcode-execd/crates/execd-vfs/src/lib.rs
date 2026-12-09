use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::UNIX_EPOCH;

use encoding_rs::Encoding;
use execd_protocol::OutlineSymbol;
use ignore::WalkBuilder;
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;

pub const DEFAULT_MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_SINGLE_CACHED_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_CACHED_TREES: usize = 24;
const MAX_CACHED_OUTLINES: usize = 512;

#[derive(Debug, Clone)]
pub struct CachedOutlineSnapshot {
    pub language: String,
    pub total_lines: usize,
    pub symbols: Arc<[OutlineSymbol]>,
}

#[derive(Clone)]
struct CachedOutlineEntry {
    snapshot: CachedOutlineSnapshot,
    mtime_ns: u128,
    size: u64,
    last_access_tick: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathAccess {
    Read,
    Write,
}

#[derive(Clone)]
struct CachedFileEntry {
    bytes: Arc<[u8]>,
    mtime_ns: u128,
    size: u64,
    last_access_tick: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct TreeCacheKey {
    root: PathBuf,
    include_hidden: bool,
    respect_ignore: bool,
}

#[derive(Clone)]
struct CachedTreeEntry {
    files: Arc<[PathBuf]>,
    generation: u64,
}

struct CacheStore {
    files: HashMap<PathBuf, CachedFileEntry>,
    trees: HashMap<TreeCacheKey, CachedTreeEntry>,
    outlines: HashMap<PathBuf, CachedOutlineEntry>,
    watched_roots: HashSet<PathBuf>,
    total_bytes: usize,
    max_bytes: usize,
    access_clock: u64,
}

pub struct WorkspaceCache {
    generation: AtomicU64,
    tree_epoch: AtomicU64,
    store: Mutex<CacheStore>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    enabled: bool,
}

static GLOBAL_CACHE: OnceLock<Arc<WorkspaceCache>> = OnceLock::new();

impl WorkspaceCache {
    pub fn global() -> &'static Arc<WorkspaceCache> {
        GLOBAL_CACHE.get_or_init(|| {
            let disabled = std::env::var("LCODE_EXECD_NO_CACHE")
                .ok()
                .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));
            Self::new(DEFAULT_MAX_CACHE_BYTES, !disabled)
        })
    }

    pub fn new(max_bytes: usize, enabled: bool) -> Arc<Self> {
        let cache = Arc::new(Self {
            generation: AtomicU64::new(1),
            tree_epoch: AtomicU64::new(1),
            store: Mutex::new(CacheStore {
                files: HashMap::new(),
                trees: HashMap::new(),
                outlines: HashMap::new(),
                watched_roots: HashSet::new(),
                total_bytes: 0,
                max_bytes,
                access_clock: 0,
            }),
            watcher: Mutex::new(None),
            enabled,
        });

        if enabled {
            let weak = Arc::downgrade(&cache);
            let watcher_res =
                notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
                    if let Ok(event) = res {
                        if event.kind.is_modify()
                            || event.kind.is_create()
                            || event.kind.is_remove()
                        {
                            if let Some(c) = weak.upgrade() {
                                c.handle_fs_event(&event);
                            }
                        }
                    }
                });
            if let Ok(w) = watcher_res {
                *cache.watcher.lock() = Some(w);
            }
        }

        cache
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(Ordering::Acquire)
    }

    pub fn total_bytes(&self) -> usize {
        self.store.lock().total_bytes
    }

    pub fn ensure_watched(&self, root: &Path) {
        if !self.enabled {
            return;
        }
        let canonical = canonicalize_clean(root).unwrap_or_else(|_| root.to_path_buf());
        {
            let store = self.store.lock();
            if store.watched_roots.contains(&canonical) {
                return;
            }
        }
        let mut watcher_guard = self.watcher.lock();
        if let Some(w) = watcher_guard.as_mut() {
            if w.watch(&canonical, RecursiveMode::Recursive).is_ok() {
                self.store.lock().watched_roots.insert(canonical);
            }
        }
    }

    fn handle_fs_event(&self, event: &Event) {
        let is_structural = event.kind.is_create() || event.kind.is_remove();
        let mut store = self.store.lock();
        for p in &event.paths {
            let clean = normalize_key_path(p);
            if let Some(removed) = store.files.remove(&clean) {
                store.total_bytes = store.total_bytes.saturating_sub(removed.bytes.len());
            }
            store.outlines.remove(&clean);
            // Also evict any cached entries under a renamed/removed directory.
            if is_structural {
                let mut to_remove = Vec::new();
                for k in store.files.keys() {
                    if k.starts_with(&clean) {
                        to_remove.push(k.clone());
                    }
                }
                for k in to_remove {
                    if let Some(removed) = store.files.remove(&k) {
                        store.total_bytes = store.total_bytes.saturating_sub(removed.bytes.len());
                    }
                }
                store.outlines.retain(|k, _| !k.starts_with(&clean));
            }
        }
        if is_structural {
            store.trees.clear();
            self.tree_epoch.fetch_add(1, Ordering::AcqRel);
        }
        self.generation.fetch_add(1, Ordering::AcqRel);
    }

    /// Write-through synchronous invalidation invoked when LCode mutates files via Edit/Write/builtins.
    pub fn invalidate_paths(&self, paths: &[PathBuf]) -> u64 {
        let mut store = self.store.lock();
        if paths.is_empty() {
            store.files.clear();
            store.trees.clear();
            store.outlines.clear();
            store.total_bytes = 0;
            self.tree_epoch.fetch_add(1, Ordering::AcqRel);
            return self.generation.fetch_add(1, Ordering::AcqRel) + 1;
        }

        for raw in paths {
            let clean = normalize_key_path(raw);
            if let Some(removed) = store.files.remove(&clean) {
                store.total_bytes = store.total_bytes.saturating_sub(removed.bytes.len());
            }
            store.outlines.remove(&clean);
            let mut prefix_hits = Vec::new();
            for k in store.files.keys() {
                if k.starts_with(&clean) {
                    prefix_hits.push(k.clone());
                }
            }
            for k in prefix_hits {
                if let Some(removed) = store.files.remove(&k) {
                    store.total_bytes = store.total_bytes.saturating_sub(removed.bytes.len());
                }
            }
            store.outlines.retain(|k, _| !k.starts_with(&clean));
        }
        // Evict directory trees conservatively so newly created/deleted files show up immediately.
        store.trees.clear();
        self.tree_epoch.fetch_add(1, Ordering::AcqRel);
        self.generation.fetch_add(1, Ordering::AcqRel) + 1
    }

    /// Invalidates cached directory file-lists after an external subprocess completes while
    /// preserving the 64 MB mtime/size-verified file content cache.
    pub fn invalidate_trees_only(&self) -> u64 {
        let mut store = self.store.lock();
        store.trees.clear();
        self.tree_epoch.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn read_file_bytes(&self, path: &Path) -> Result<Arc<[u8]>, String> {
        let meta = fs::metadata(path).map_err(|e| format!("{}: {}", path.display(), e))?;
        if !meta.is_file() {
            return Err(format!("{}: not a regular file", path.display()));
        }
        let size = meta.len();
        if !self.enabled || size > MAX_SINGLE_CACHED_FILE_BYTES {
            let data = fs::read(path).map_err(|e| format!("{}: {}", path.display(), e))?;
            return Ok(Arc::from(data));
        }

        let mtime_ns = file_mtime_ns(&meta);
        let key = normalize_key_path(path);

        {
            let mut store = self.store.lock();
            store.access_clock += 1;
            let tick = store.access_clock;
            if let Some(entry) = store.files.get_mut(&key) {
                if entry.size == size && entry.mtime_ns == mtime_ns {
                    entry.last_access_tick = tick;
                    return Ok(Arc::clone(&entry.bytes));
                }
                let old_len = entry.bytes.len();
                store.files.remove(&key);
                store.total_bytes = store.total_bytes.saturating_sub(old_len);
            }
        }

        let raw = fs::read(path).map_err(|e| format!("{}: {}", path.display(), e))?;
        let arc: Arc<[u8]> = Arc::from(raw);

        if arc.len() <= self.max_bytes() {
            let mut store = self.store.lock();
            store.access_clock += 1;
            let tick = store.access_clock;
            evict_until_fits(&mut store, arc.len());
            if let Some(prev) = store.files.insert(
                key,
                CachedFileEntry {
                    bytes: Arc::clone(&arc),
                    mtime_ns,
                    size,
                    last_access_tick: tick,
                },
            ) {
                store.total_bytes = store.total_bytes.saturating_sub(prev.bytes.len());
            }
            store.total_bytes += arc.len();
        }

        Ok(arc)
    }

    pub fn file_stamp(&self, path: &Path) -> Result<(PathBuf, u128, u64), String> {
        let meta = fs::metadata(path).map_err(|e| format!("{}: {}", path.display(), e))?;
        if !meta.is_file() {
            return Err(format!("{}: not a regular file", path.display()));
        }
        Ok((normalize_key_path(path), file_mtime_ns(&meta), meta.len()))
    }

    pub fn get_outline(
        &self,
        key: &Path,
        mtime_ns: u128,
        size: u64,
    ) -> Option<CachedOutlineSnapshot> {
        if !self.enabled || size > MAX_SINGLE_CACHED_FILE_BYTES {
            return None;
        }
        let mut store = self.store.lock();
        store.access_clock += 1;
        let tick = store.access_clock;
        if let Some(entry) = store.outlines.get_mut(key) {
            if entry.size == size && entry.mtime_ns == mtime_ns {
                entry.last_access_tick = tick;
                return Some(entry.snapshot.clone());
            }
            store.outlines.remove(key);
        }
        None
    }

    pub fn put_outline(
        &self,
        key: PathBuf,
        mtime_ns: u128,
        size: u64,
        snapshot: CachedOutlineSnapshot,
    ) {
        if !self.enabled || size > MAX_SINGLE_CACHED_FILE_BYTES {
            return;
        }
        let mut store = self.store.lock();
        if store.outlines.len() >= MAX_CACHED_OUTLINES && !store.outlines.contains_key(&key) {
            if let Some(oldest_key) = store
                .outlines
                .iter()
                .min_by_key(|(_, entry)| entry.last_access_tick)
                .map(|(k, _)| k.clone())
            {
                store.outlines.remove(&oldest_key);
            }
        }
        store.access_clock += 1;
        let tick = store.access_clock;
        store.outlines.insert(
            key,
            CachedOutlineEntry {
                snapshot,
                mtime_ns,
                size,
                last_access_tick: tick,
            },
        );
    }

    fn max_bytes(&self) -> usize {
        self.store.lock().max_bytes
    }

    pub fn walk_files(
        &self,
        root: &Path,
        include_hidden: bool,
        respect_ignore: bool,
    ) -> Result<Arc<[PathBuf]>, String> {
        if !root.exists() {
            return Err(format!("{}: No such file or directory", root.display()));
        }
        if root.is_file() {
            return Ok(Arc::from(vec![root.to_path_buf()]));
        }

        let clean_root = normalize_key_path(root);
        self.ensure_watched(&clean_root);

        let key = TreeCacheKey {
            root: clean_root.clone(),
            include_hidden,
            respect_ignore,
        };
        let epoch_before = self.tree_epoch.load(Ordering::Acquire);

        if self.enabled {
            let store = self.store.lock();
            if let Some(cached) = store.trees.get(&key) {
                if cached.generation == epoch_before {
                    return Ok(Arc::clone(&cached.files));
                }
            }
        }

        let mut builder = WalkBuilder::new(&clean_root);
        builder
            .hidden(!include_hidden)
            .ignore(respect_ignore)
            .git_ignore(respect_ignore)
            .git_global(respect_ignore)
            .git_exclude(respect_ignore)
            .parents(respect_ignore);
        if respect_ignore {
            builder.add_custom_ignore_filename(".lcodeignore");
        }

        let mut files = Vec::new();
        for entry in builder.build().flatten() {
            let p = entry.path();
            if include_hidden
                && p.components()
                    .any(|c| c.as_os_str().eq_ignore_ascii_case(".git"))
            {
                continue;
            }
            if entry.file_type().is_some_and(|ft| ft.is_file()) {
                files.push(p.to_path_buf());
            }
        }
        files.sort();
        let arc: Arc<[PathBuf]> = Arc::from(files);

        if self.enabled && self.tree_epoch.load(Ordering::Acquire) == epoch_before {
            let mut store = self.store.lock();
            if store.trees.len() >= MAX_CACHED_TREES {
                store.trees.clear();
            }
            store.trees.insert(
                key,
                CachedTreeEntry {
                    files: Arc::clone(&arc),
                    generation: epoch_before,
                },
            );
        }

        Ok(arc)
    }
}

fn evict_until_fits(store: &mut CacheStore, needed: usize) {
    while store.total_bytes + needed > store.max_bytes && !store.files.is_empty() {
        let oldest_key = store
            .files
            .iter()
            .min_by_key(|(_, v)| v.last_access_tick)
            .map(|(k, _)| k.clone());
        if let Some(k) = oldest_key {
            if let Some(removed) = store.files.remove(&k) {
                store.total_bytes = store.total_bytes.saturating_sub(removed.bytes.len());
            }
        } else {
            break;
        }
    }
}

fn file_mtime_ns(meta: &fs::Metadata) -> u128 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

pub fn canonicalize_clean(path: &Path) -> Result<PathBuf, std::io::Error> {
    let c = fs::canonicalize(path)?;
    Ok(strip_verbatim_prefix(c))
}

pub fn strip_verbatim_prefix(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{}", rest));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path
}

pub fn normalize_key_path(path: &Path) -> PathBuf {
    canonicalize_clean(path).unwrap_or_else(|_| lexical_normalize(path))
}

pub fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

pub fn translate_input_path(raw: &str, cwd: &Path) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(h) = home_dir() {
            return h;
        }
    }
    if let Some(rest) = trimmed
        .strip_prefix("~/")
        .or_else(|| trimmed.strip_prefix("~\\"))
    {
        if let Some(h) = home_dir() {
            return h.join(rest);
        }
    }
    #[cfg(windows)]
    {
        let bytes = trimmed.as_bytes();
        if bytes.len() >= 2
            && bytes[0] == b'/'
            && bytes[1].is_ascii_alphabetic()
            && (bytes.len() == 2 || bytes[2] == b'/')
        {
            let drive = (bytes[1] as char).to_ascii_uppercase();
            let rest = if bytes.len() > 2 {
                trimmed[2..].replace('/', "\\")
            } else {
                "\\".to_string()
            };
            return PathBuf::from(format!("{}:{}", drive, rest));
        }
    }
    let p = Path::new(trimmed);
    if p.is_absolute() {
        p.to_path_buf()
    } else {
        cwd.join(p)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopeError {
    /// 目标超出 `workspace_root`：Tier-0 VFS 仅缓存工作区内文件，内建层应零副作用回退外部执行，
    /// 不得替代 PermissionService 伪造 `exit_code = 1`。
    OutsideWorkspace(String),
    /// Tier-0 写内建命中受控工作区记忆目录（`.lcode/memory`、`.lcode/memories`、`.lcode/memory-state`），
    /// 拒绝由 Tier-0 直接落盘，回退外部执行避免旁路记忆治理层。
    ProtectedMemoryWrite(String),
}

impl std::fmt::Display for ScopeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::OutsideWorkspace(msg) | Self::ProtectedMemoryWrite(msg) => f.write_str(msg),
        }
    }
}

/// Resolves a path against `cwd` without enforcing a `workspace_root` fence,
/// eagerly resolving symlinks/NTFS junctions on existing ancestor segments.
pub fn resolve_unscoped_path(raw: &str, cwd: &Path) -> PathBuf {
    let candidate = translate_input_path(raw, cwd);
    resolve_with_existing_ancestors(&candidate)
}

pub fn is_protected_memory_path(path: &Path) -> bool {
    let segs: Vec<String> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(os) => Some(os.to_string_lossy().to_ascii_lowercase()),
            _ => None,
        })
        .collect();
    for window in segs.windows(2) {
        if window[0] == ".lcode"
            && matches!(window[1].as_str(), "memory" | "memories" | "memory-state")
        {
            return true;
        }
    }
    for window in segs.windows(3) {
        if window[0] == ".lcode" && window[1] == "cli" && window[2] == "memories" {
            return true;
        }
    }
    if segs.last().is_some_and(|last| last == ".lcode")
        && (path.join("memory").exists()
            || path.join("memories").exists()
            || path.join("memory-state").exists())
    {
        return true;
    }
    false
}

/// Resolves a path against `cwd` and enforces `workspace_root` boundary and Project Memory write
/// isolation for Tier-0 builtins, eagerly resolving symlinks/NTFS junctions on existing ancestors.
pub fn resolve_scoped_path(
    raw: &str,
    cwd: &Path,
    workspace_root: Option<&Path>,
    access: PathAccess,
) -> Result<PathBuf, ScopeError> {
    let resolved = resolve_unscoped_path(raw, cwd);

    if let Some(fence) = workspace_root {
        let canonical_fence = resolve_with_existing_ancestors(fence);
        if !is_path_within(&resolved, &canonical_fence) {
            return Err(ScopeError::OutsideWorkspace(format!(
                "Path '{}' escapes workspace boundary '{}'",
                raw,
                canonical_fence.display()
            )));
        }
    }
    if access == PathAccess::Write && is_protected_memory_path(&resolved) {
        return Err(ScopeError::ProtectedMemoryWrite(format!(
            "Path '{}' targets managed Project Memory storage",
            raw
        )));
    }
    Ok(resolved)
}

fn resolve_with_existing_ancestors(path: &Path) -> PathBuf {
    let normalized = lexical_normalize(path);
    if let Ok(c) = canonicalize_clean(&normalized) {
        return c;
    }
    let mut tail: Vec<std::ffi::OsString> = Vec::new();
    let mut cursor = normalized.as_path();
    while let Some(name) = cursor.file_name() {
        tail.push(name.to_os_string());
        let Some(parent) = cursor.parent() else {
            break;
        };
        if let Ok(canon_parent) = canonicalize_clean(parent) {
            let mut rebuilt = canon_parent;
            for seg in tail.into_iter().rev() {
                rebuilt.push(seg);
            }
            return lexical_normalize(&rebuilt);
        }
        cursor = parent;
    }
    normalized
}

pub fn is_path_within(child: &Path, root: &Path) -> bool {
    #[cfg(windows)]
    {
        let c = child
            .to_string_lossy()
            .replace('/', "\\")
            .to_ascii_lowercase();
        let mut r = root
            .to_string_lossy()
            .replace('/', "\\")
            .to_ascii_lowercase();
        if r.ends_with('\\') && r.len() > 3 {
            r.pop();
        }
        if c == r {
            return true;
        }
        let prefix = if r.ends_with('\\') {
            r
        } else {
            format!("{}\\", r)
        };
        c.starts_with(&prefix)
    }
    #[cfg(not(windows))]
    {
        child.starts_with(root)
    }
}

pub fn is_probably_binary(bytes: &[u8]) -> bool {
    let check_len = bytes.len().min(8_192);
    memchr::memchr(0, &bytes[..check_len]).is_some()
}

pub fn decode_bytes_with_encoding(
    bytes: &[u8],
    explicit_encoding: Option<&str>,
) -> Result<String, String> {
    if let Some(enc_name) = explicit_encoding {
        let label = enc_name.trim();
        let enc = Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("Unsupported encoding '{}'", label))?;
        let (cow, _, _) = enc.decode(bytes);
        return Ok(cow.into_owned());
    }

    let stripped = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(stripped) {
        return Ok(s.to_string());
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return Ok(cow.into_owned());
    }
    let (cow, _, had_err) = encoding_rs::GB18030.decode(bytes);
    if !had_err {
        return Ok(cow.into_owned());
    }
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_through_invalidation_prevents_stale_reads() {
        let dir = std::env::temp_dir().join(format!("execd_vfs_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("sample.txt");

        let cache = WorkspaceCache::new(4 * 1024 * 1024, true);
        fs::write(&file, b"v1_content").unwrap();
        let r1 = cache.read_file_bytes(&file).unwrap();
        assert_eq!(&*r1, b"v1_content");

        // Immediate overwrite within the same filesystem timestamp tick + write-through invalidation
        fs::write(&file, b"v2_updated_immediately").unwrap();
        let gen = cache.invalidate_paths(std::slice::from_ref(&file));
        assert!(gen >= 2);

        let r2 = cache.read_file_bytes(&file).unwrap();
        assert_eq!(&*r2, b"v2_updated_immediately");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn workspace_boundary_blocks_escape() {
        let root = std::env::temp_dir().join("lcode_fence_root");
        let _ = fs::create_dir_all(&root);
        let ok = resolve_scoped_path("sub/file.ts", &root, Some(&root), PathAccess::Read);
        assert!(ok.is_ok());
        let bad = resolve_scoped_path("../../outside.txt", &root, Some(&root), PathAccess::Read);
        assert!(matches!(bad, Err(ScopeError::OutsideWorkspace(_))));

        let mem_read = resolve_scoped_path(
            ".lcode/memory/MEMORY.md",
            &root,
            Some(&root),
            PathAccess::Read,
        );
        assert!(
            mem_read.is_ok(),
            "Tier-0 reads on workspace memory remain allowed"
        );
        let mem_write = resolve_scoped_path(
            ".lcode/memory/MEMORY.md",
            &root,
            Some(&root),
            PathAccess::Write,
        );
        assert!(matches!(
            mem_write,
            Err(ScopeError::ProtectedMemoryWrite(_))
        ));
        let state_write = resolve_scoped_path(
            ".lcode/memory-state/journal/x.json",
            &root,
            Some(&root),
            PathAccess::Write,
        );
        assert!(matches!(
            state_write,
            Err(ScopeError::ProtectedMemoryWrite(_))
        ));
    }
}
