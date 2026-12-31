use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use encoding_rs::Encoding;
use execd_protocol::OutlineSymbol;
use ignore::{WalkBuilder, WalkState};
use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::{Condvar, Mutex, RwLock};

pub const HIGH_RAM_MAX_CACHE_BYTES: usize = 128 * 1024 * 1024;
pub const DEFAULT_MAX_CACHE_BYTES: usize = 64 * 1024 * 1024;
pub const LOW_RAM_MAX_CACHE_BYTES: usize = 32 * 1024 * 1024;
pub const MAX_SINGLE_CACHED_FILE_BYTES: u64 = 2 * 1024 * 1024;
const HIGH_RAM_THRESHOLD_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MID_RAM_THRESHOLD_BYTES: u64 = 4 * 1024 * 1024 * 1024;
const MAX_WATCHED_TREE_FILES: usize = 50_000;
const MAX_CACHED_TREE_RECORDS: usize = 250_000;
const UNWATCHED_LARGE_TREE_TTL: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VfsBudgetConfig {
    pub max_bytes: usize,
    pub max_outlines: usize,
    pub max_trees: usize,
    pub host_memory_bytes: u64,
    pub enabled: bool,
}

#[derive(Debug, Clone, Default)]
pub struct VfsStatsSnapshot {
    pub host_memory_bytes: u64,
    pub enabled: bool,
    pub max_bytes: usize,
    pub total_bytes: usize,
    pub cached_files: usize,
    pub cached_trees: usize,
    pub max_trees: usize,
    pub cached_outlines: usize,
    pub max_outlines: usize,
    pub generation: u64,
    pub file_hits: u64,
    pub file_misses: u64,
    pub tree_hits: u64,
    pub tree_misses: u64,
    pub outline_hits: u64,
    pub outline_misses: u64,
    pub invalidations: u64,
}

#[derive(Debug, Clone)]
pub struct TreeFileRecord {
    pub path: PathBuf,
    pub mtime_ns: u128,
    pub size: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TrimCacheSummary {
    pub freed_file_bytes: usize,
    pub remaining_file_bytes: usize,
    pub remaining_files: usize,
    pub remaining_trees: usize,
    pub remaining_outlines: usize,
    pub active_watchers: usize,
    pub generation: u64,
}

pub fn resolve_cache_budget(
    no_cache_env: Option<&str>,
    cache_mb_env: Option<&str>,
    host_memory_bytes: u64,
) -> VfsBudgetConfig {
    let disabled_by_flag = no_cache_env
        .map(str::trim)
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"));

    if let Some(raw_mb) = cache_mb_env.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(parsed_mb) = raw_mb.parse::<usize>() {
            if parsed_mb == 0 {
                return VfsBudgetConfig {
                    max_bytes: 0,
                    max_outlines: 0,
                    max_trees: 0,
                    host_memory_bytes,
                    enabled: false,
                };
            }
            let clamped_mb = parsed_mb.clamp(4, 1_024);
            return VfsBudgetConfig {
                max_bytes: clamped_mb * 1024 * 1024,
                max_outlines: (clamped_mb * 64).clamp(512, 32_768),
                max_trees: (clamped_mb / 2).clamp(16, 256),
                host_memory_bytes,
                enabled: !disabled_by_flag,
            };
        }
    }

    let (max_bytes, max_outlines, max_trees) = if host_memory_bytes >= HIGH_RAM_THRESHOLD_BYTES {
        (HIGH_RAM_MAX_CACHE_BYTES, 8_192, 64)
    } else if host_memory_bytes > 0 && host_memory_bytes < MID_RAM_THRESHOLD_BYTES {
        (LOW_RAM_MAX_CACHE_BYTES, 2_048, 24)
    } else {
        (DEFAULT_MAX_CACHE_BYTES, 4_096, 48)
    };

    VfsBudgetConfig {
        max_bytes,
        max_outlines,
        max_trees,
        host_memory_bytes,
        enabled: !disabled_by_flag,
    }
}

pub fn detect_host_total_memory_bytes() -> u64 {
    #[cfg(windows)]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            length: u32,
            memory_load: u32,
            total_phys: u64,
            avail_phys: u64,
            total_page_file: u64,
            avail_page_file: u64,
            total_virtual: u64,
            avail_virtual: u64,
            avail_extended_virtual: u64,
        }
        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        }
        let mut status = MemoryStatusEx {
            length: std::mem::size_of::<MemoryStatusEx>() as u32,
            memory_load: 0,
            total_phys: 0,
            avail_phys: 0,
            total_page_file: 0,
            avail_page_file: 0,
            total_virtual: 0,
            avail_virtual: 0,
            avail_extended_virtual: 0,
        };
        // SAFETY: `status` is properly sized and initialized with `dwLength = sizeof(MEMORYSTATUSEX)`.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status as *mut MemoryStatusEx) };
        if ok != 0 {
            return status.total_phys;
        }
        0
    }
    #[cfg(unix)]
    {
        #[cfg(target_os = "linux")]
        if let Ok(meminfo) = fs::read_to_string("/proc/meminfo") {
            for line in meminfo.lines() {
                if let Some(rest) = line.strip_prefix("MemTotal:") {
                    if let Some(kb_str) = rest.split_whitespace().next() {
                        if let Ok(kb) = kb_str.parse::<u64>() {
                            return kb.saturating_mul(1024);
                        }
                    }
                }
            }
        }
        // SAFETY: `sysconf` with standard POSIX constants has no memory-safety preconditions.
        unsafe {
            let pages = libc::sysconf(libc::_SC_PHYS_PAGES);
            let page_size = libc::sysconf(libc::_SC_PAGESIZE);
            if pages > 0 && page_size > 0 {
                return (pages as u64).saturating_mul(page_size as u64);
            }
        }
        0
    }
    #[cfg(not(any(windows, unix)))]
    {
        0
    }
}

#[derive(Debug, Clone)]
pub struct CachedOutlineSnapshot {
    pub language: String,
    pub total_lines: usize,
    pub symbols: Arc<[OutlineSymbol]>,
}

struct CachedOutlineEntry {
    snapshot: CachedOutlineSnapshot,
    mtime_ns: u128,
    size: u64,
    last_access_tick: AtomicU64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PathAccess {
    Read,
    Write,
}

struct CachedFileEntry {
    bytes: Arc<[u8]>,
    mtime_ns: u128,
    size: u64,
    last_access_tick: AtomicU64,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct TreeCacheKey {
    root: PathBuf,
    include_hidden: bool,
    respect_ignore: bool,
}

#[derive(Clone)]
struct CachedTreeEntry {
    partial_io: bool,
    files: Arc<[PathBuf]>,
    records: Arc<[TreeFileRecord]>,
    generation: u64,
    watched: bool,
    cached_at: Instant,
}

struct CacheStore {
    files: HashMap<PathBuf, CachedFileEntry>,
    trees: HashMap<TreeCacheKey, CachedTreeEntry>,
    outlines: HashMap<PathBuf, CachedOutlineEntry>,
    watched_roots: HashSet<PathBuf>,
    total_bytes: usize,
    max_bytes: usize,
    max_outlines: usize,
    max_trees: usize,
}

pub struct WorkspaceCache {
    generation: AtomicU64,
    tree_epoch: AtomicU64,
    access_clock: AtomicU64,
    file_hits: AtomicU64,
    file_misses: AtomicU64,
    tree_hits: AtomicU64,
    tree_misses: AtomicU64,
    outline_hits: AtomicU64,
    outline_misses: AtomicU64,
    invalidations: AtomicU64,
    host_memory_bytes: u64,
    // 原因：并行子代理与多线程 vfs_grep/rg 高频并发读缓存；改用 RwLock + 原子 LRU 时钟消除只读热路径写锁争抢。
    store: RwLock<CacheStore>,
    in_flight_trees: Mutex<HashMap<TreeCacheKey, Arc<TreeWalkFlight>>>,
    watcher: Mutex<Option<RecommendedWatcher>>,
    enabled: bool,
}

struct TreeWalkFlight {
    result: Mutex<Option<Result<CachedTreeEntry, String>>>,
    ready: Condvar,
}

static GLOBAL_CACHE: OnceLock<Arc<WorkspaceCache>> = OnceLock::new();

impl WorkspaceCache {
    pub fn global() -> &'static Arc<WorkspaceCache> {
        GLOBAL_CACHE.get_or_init(|| {
            let no_cache = std::env::var("LCODE_EXECD_NO_CACHE").ok();
            let cache_mb = std::env::var("LCODE_EXECD_CACHE_MB").ok();
            let host_ram = detect_host_total_memory_bytes();
            let budget = resolve_cache_budget(no_cache.as_deref(), cache_mb.as_deref(), host_ram);
            Self::with_budget(budget)
        })
    }

    pub fn new(max_bytes: usize, enabled: bool) -> Arc<Self> {
        let mb = (max_bytes / (1024 * 1024)).max(1);
        Self::with_budget(VfsBudgetConfig {
            max_bytes,
            max_outlines: (mb * 64).clamp(512, 32_768),
            max_trees: (mb / 2).clamp(16, 256),
            host_memory_bytes: 0,
            enabled,
        })
    }

    pub fn with_budget(budget: VfsBudgetConfig) -> Arc<Self> {
        let cache = Arc::new(Self {
            generation: AtomicU64::new(1),
            tree_epoch: AtomicU64::new(1),
            access_clock: AtomicU64::new(0),
            file_hits: AtomicU64::new(0),
            file_misses: AtomicU64::new(0),
            tree_hits: AtomicU64::new(0),
            tree_misses: AtomicU64::new(0),
            outline_hits: AtomicU64::new(0),
            outline_misses: AtomicU64::new(0),
            invalidations: AtomicU64::new(0),
            host_memory_bytes: budget.host_memory_bytes,
            store: RwLock::new(CacheStore {
                files: HashMap::new(),
                trees: HashMap::new(),
                outlines: HashMap::new(),
                watched_roots: HashSet::new(),
                total_bytes: 0,
                max_bytes: budget.max_bytes,
                max_outlines: budget.max_outlines,
                max_trees: budget.max_trees,
            }),
            in_flight_trees: Mutex::new(HashMap::new()),
            watcher: Mutex::new(None),
            enabled: budget.enabled,
        });

        if budget.enabled {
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
        self.store.read().total_bytes
    }

    pub fn max_bytes(&self) -> usize {
        self.store.read().max_bytes
    }

    pub fn stats_snapshot(&self) -> VfsStatsSnapshot {
        let store = self.store.read();
        VfsStatsSnapshot {
            host_memory_bytes: self.host_memory_bytes,
            enabled: self.enabled,
            max_bytes: store.max_bytes,
            total_bytes: store.total_bytes,
            cached_files: store.files.len(),
            cached_trees: store.trees.len(),
            max_trees: store.max_trees,
            cached_outlines: store.outlines.len(),
            max_outlines: store.max_outlines,
            generation: self.generation.load(Ordering::Acquire),
            file_hits: self.file_hits.load(Ordering::Relaxed),
            file_misses: self.file_misses.load(Ordering::Relaxed),
            tree_hits: self.tree_hits.load(Ordering::Relaxed),
            tree_misses: self.tree_misses.load(Ordering::Relaxed),
            outline_hits: self.outline_hits.load(Ordering::Relaxed),
            outline_misses: self.outline_misses.load(Ordering::Relaxed),
            invalidations: self.invalidations.load(Ordering::Relaxed),
        }
    }

    pub fn ensure_watched(&self, root: &Path) {
        if !self.enabled {
            return;
        }
        let canonical = canonicalize_clean(root).unwrap_or_else(|_| root.to_path_buf());
        {
            let store = self.store.read();
            if store.watched_roots.contains(&canonical) {
                return;
            }
        }
        let mut watcher_guard = self.watcher.lock();
        if let Some(w) = watcher_guard.as_mut() {
            if w.watch(&canonical, RecursiveMode::Recursive).is_ok() {
                self.store.write().watched_roots.insert(canonical);
            }
        }
    }

    fn handle_fs_event(&self, event: &Event) {
        let is_structural = event.kind.is_create() || event.kind.is_remove();
        let mut store = self.store.write();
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
        self.invalidations.fetch_add(1, Ordering::Relaxed);
        let mut store = self.store.write();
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
        let mut store = self.store.write();
        store.trees.clear();
        self.tree_epoch.fetch_add(1, Ordering::AcqRel) + 1
    }

    /// 分级弹性缓存瘦身：支持仅按 LRU 剥离冷文件字节而保留目录树与 AST 符号骨架（L1），
    /// 或进一步卸载 OS 递归文件监听并清空目录树（L2）。当卸载 watcher 时强制同步清空目录树以防失监脏读。
    pub fn trim_cache(
        &self,
        target_file_bytes: usize,
        drop_trees: bool,
        drop_outlines: bool,
        stop_watchers: bool,
    ) -> TrimCacheSummary {
        let mut roots_to_unwatch = Vec::new();
        let summary = {
            let mut store = self.store.write();
            let before_bytes = store.total_bytes;
            if target_file_bytes == 0 {
                store.files.clear();
                store.files.shrink_to_fit();
                store.total_bytes = 0;
            } else if store.total_bytes > target_file_bytes {
                let mut entries_by_age: Vec<(u64, PathBuf)> = store
                    .files
                    .iter()
                    .map(|(k, v)| (v.last_access_tick.load(Ordering::Relaxed), k.clone()))
                    .collect();
                entries_by_age.sort_unstable_by(|a, b| a.0.cmp(&b.0));
                for (_, key) in entries_by_age {
                    if store.total_bytes <= target_file_bytes {
                        break;
                    }
                    if let Some(removed) = store.files.remove(&key) {
                        store.total_bytes = store.total_bytes.saturating_sub(removed.bytes.len());
                    }
                }
                if store.files.capacity() > store.files.len().saturating_mul(2) + 64 {
                    store.files.shrink_to_fit();
                }
            }

            if stop_watchers {
                roots_to_unwatch.extend(store.watched_roots.drain());
            }
            if drop_trees || stop_watchers {
                store.trees.clear();
                store.trees.shrink_to_fit();
                self.tree_epoch.fetch_add(1, Ordering::AcqRel);
            }
            if drop_outlines {
                store.outlines.clear();
                store.outlines.shrink_to_fit();
            }

            let freed_file_bytes = before_bytes.saturating_sub(store.total_bytes);
            let generation = if freed_file_bytes > 0 || drop_trees || stop_watchers || drop_outlines
            {
                self.generation.fetch_add(1, Ordering::AcqRel) + 1
            } else {
                self.generation.load(Ordering::Acquire)
            };
            TrimCacheSummary {
                freed_file_bytes,
                remaining_file_bytes: store.total_bytes,
                remaining_files: store.files.len(),
                remaining_trees: store.trees.len(),
                remaining_outlines: store.outlines.len(),
                active_watchers: store.watched_roots.len(),
                generation,
            }
        };

        if !roots_to_unwatch.is_empty() {
            let mut watcher_guard = self.watcher.lock();
            if let Some(w) = watcher_guard.as_mut() {
                for root in &roots_to_unwatch {
                    let _ = w.unwatch(root);
                }
            }
        }
        if summary.freed_file_bytes > 0 || drop_trees || drop_outlines {
            reclaim_allocator_heap();
        }
        summary
    }

    /// 休眠或退出前释放全部 OS 递归文件监听器，确保后台监听线程即时收口。
    pub fn shutdown_watchers(&self) {
        {
            let mut store = self.store.write();
            store.watched_roots.clear();
            store.trees.clear();
            self.tree_epoch.fetch_add(1, Ordering::AcqRel);
        }
        *self.watcher.lock() = None;
    }

    pub fn read_file_bytes(&self, path: &Path) -> Result<Arc<[u8]>, String> {
        self.read_file_bytes_io(path)
            .map_err(|error| format!("{}: {}", path.display(), error))
    }

    pub fn read_file_bytes_io(&self, path: &Path) -> std::io::Result<Arc<[u8]>> {
        let meta = fs::metadata(path)?;
        if !meta.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "not a regular file",
            ));
        }
        let size = meta.len();
        if !self.enabled || size > MAX_SINGLE_CACHED_FILE_BYTES {
            let data = fs::read(path)?;
            return Ok(Arc::from(data));
        }

        let mtime_ns = file_mtime_ns(&meta);
        // 原因：Windows 上对万级文件逐个调用 fs::canonicalize（CreateFileW + GetFinalPathNameByHandleW）
        // 导致热缓存命中仍耗时 >1s；来自已规范化文件树的路径优先以纯内存词法键在共享读锁下直查，未命中再 canonicalize。
        let lex_key = lexical_normalize(path);
        let mut stale_key: Option<PathBuf> = None;
        {
            let store = self.store.read();
            if let Some(entry) = store.files.get(&lex_key) {
                if entry.size == size && entry.mtime_ns == mtime_ns {
                    let tick = self.access_clock.fetch_add(1, Ordering::Relaxed) + 1;
                    entry.last_access_tick.store(tick, Ordering::Relaxed);
                    self.file_hits.fetch_add(1, Ordering::Relaxed);
                    return Ok(Arc::clone(&entry.bytes));
                }
                stale_key = Some(lex_key.clone());
            }
        }

        let key = if stale_key.is_some() {
            lex_key
        } else {
            let canonical_key = normalize_key_path(path);
            if canonical_key != lex_key {
                let store = self.store.read();
                if let Some(entry) = store.files.get(&canonical_key) {
                    if entry.size == size && entry.mtime_ns == mtime_ns {
                        let tick = self.access_clock.fetch_add(1, Ordering::Relaxed) + 1;
                        entry.last_access_tick.store(tick, Ordering::Relaxed);
                        self.file_hits.fetch_add(1, Ordering::Relaxed);
                        return Ok(Arc::clone(&entry.bytes));
                    }
                    stale_key = Some(canonical_key.clone());
                }
            }
            canonical_key
        };

        if let Some(stale) = stale_key {
            let mut store = self.store.write();
            if let Some(entry) = store.files.get(&stale) {
                if entry.size != size || entry.mtime_ns != mtime_ns {
                    let old_len = entry.bytes.len();
                    store.files.remove(&stale);
                    store.total_bytes = store.total_bytes.saturating_sub(old_len);
                }
            }
        }
        self.file_misses.fetch_add(1, Ordering::Relaxed);

        let raw = fs::read(path)?;
        let arc: Arc<[u8]> = Arc::from(raw);

        if arc.len() <= self.max_bytes() {
            let mut store = self.store.write();
            let tick = self.access_clock.fetch_add(1, Ordering::Relaxed) + 1;
            evict_until_fits(&mut store, arc.len());
            if let Some(prev) = store.files.insert(
                key,
                CachedFileEntry {
                    bytes: Arc::clone(&arc),
                    mtime_ns,
                    size,
                    last_access_tick: AtomicU64::new(tick),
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
        let mut needs_remove = false;
        {
            let store = self.store.read();
            if let Some(entry) = store.outlines.get(key) {
                if entry.size == size && entry.mtime_ns == mtime_ns {
                    let tick = self.access_clock.fetch_add(1, Ordering::Relaxed) + 1;
                    entry.last_access_tick.store(tick, Ordering::Relaxed);
                    self.outline_hits.fetch_add(1, Ordering::Relaxed);
                    return Some(entry.snapshot.clone());
                }
                needs_remove = true;
            }
        }
        if needs_remove {
            let mut store = self.store.write();
            if store
                .outlines
                .get(key)
                .is_some_and(|e| e.size != size || e.mtime_ns != mtime_ns)
            {
                store.outlines.remove(key);
            }
        }
        self.outline_misses.fetch_add(1, Ordering::Relaxed);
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
        let mut store = self.store.write();
        let max_outlines = store.max_outlines;
        if max_outlines == 0 {
            return;
        }
        if store.outlines.len() >= max_outlines && !store.outlines.contains_key(&key) {
            if let Some(oldest_key) = store
                .outlines
                .iter()
                .min_by_key(|(_, entry)| entry.last_access_tick.load(Ordering::Relaxed))
                .map(|(k, _)| k.clone())
            {
                store.outlines.remove(&oldest_key);
            }
        }
        let tick = self.access_clock.fetch_add(1, Ordering::Relaxed) + 1;
        store.outlines.insert(
            key,
            CachedOutlineEntry {
                snapshot,
                mtime_ns,
                size,
                last_access_tick: AtomicU64::new(tick),
            },
        );
    }

    pub fn walk_files(
        &self,
        root: &Path,
        include_hidden: bool,
        respect_ignore: bool,
    ) -> Result<Arc<[PathBuf]>, String> {
        let entry = self.walk_tree_entry(root, include_hidden, respect_ignore)?;
        Ok(entry.files)
    }

    pub fn walk_file_records(
        &self,
        root: &Path,
        include_hidden: bool,
        respect_ignore: bool,
    ) -> Result<Arc<[TreeFileRecord]>, String> {
        let entry = self.walk_tree_entry(root, include_hidden, respect_ignore)?;
        Ok(entry.records)
    }

    pub fn grep_file_records(&self, root: &Path) -> Result<(Arc<[TreeFileRecord]>, bool), String> {
        let entry = self.walk_tree_entry(root, true, true)?;
        Ok((entry.records, entry.partial_io))
    }

    pub fn has_fresh_cached_tree(
        &self,
        root: &Path,
        include_hidden: bool,
        respect_ignore: bool,
    ) -> bool {
        if !self.enabled || !root.is_dir() {
            return false;
        }
        let clean_root = normalize_key_path(root);
        let key = TreeCacheKey {
            root: clean_root,
            include_hidden,
            respect_ignore,
        };
        let epoch_now = self.tree_epoch.load(Ordering::Acquire);
        let store = self.store.read();
        store.trees.get(&key).is_some_and(|cached| {
            cached.generation == epoch_now
                && (cached.watched || cached.cached_at.elapsed() <= UNWATCHED_LARGE_TREE_TTL)
        })
    }

    fn walk_tree_entry(
        &self,
        root: &Path,
        include_hidden: bool,
        respect_ignore: bool,
    ) -> Result<CachedTreeEntry, String> {
        if !root.exists() {
            return Err(format!("{}: No such file or directory", root.display()));
        }
        if root.is_file() {
            let meta = fs::metadata(root).map_err(|e| format!("{}: {}", root.display(), e))?;
            let path = root.to_path_buf();
            return Ok(CachedTreeEntry {
                partial_io: false,
                files: Arc::from(vec![path.clone()]),
                records: Arc::from(vec![TreeFileRecord {
                    path,
                    mtime_ns: file_mtime_ns(&meta),
                    size: meta.len(),
                }]),
                generation: 0,
                watched: false,
                cached_at: Instant::now(),
            });
        }

        let clean_root = normalize_key_path(root);
        let key = TreeCacheKey {
            root: clean_root.clone(),
            include_hidden,
            respect_ignore,
        };
        let epoch_before = self.tree_epoch.load(Ordering::Acquire);

        if self.enabled {
            let store = self.store.read();
            if let Some(cached) = store.trees.get(&key) {
                let fresh = cached.generation == epoch_before
                    && (cached.watched || cached.cached_at.elapsed() <= UNWATCHED_LARGE_TREE_TTL);
                if fresh {
                    self.tree_hits.fetch_add(1, Ordering::Relaxed);
                    return Ok(cached.clone());
                }
            }
        }
        // 根因：子代理并行发起多条冷 Glob 时同一 TreeCacheKey 并发穿透，同时启动多组 8 线程并行遍历争抢 NTFS 元数据锁导致 30s 超时。
        // 修复依据：对相同 TreeCacheKey 的在途冷扫做 single-flight 合并，后续并发请求复用首个遍历结果，异常/panic 由 Drop 守卫保底唤醒。
        let owned_flight = {
            let mut flights = self.in_flight_trees.lock();
            if let Some(existing) = flights.get(&key).cloned() {
                drop(flights);
                let mut slot = existing.result.lock();
                while slot.is_none() {
                    existing.ready.wait(&mut slot);
                }
                return slot
                    .clone()
                    .unwrap_or_else(|| Err("concurrent tree walk aborted".to_string()));
            }
            let created = Arc::new(TreeWalkFlight {
                result: Mutex::new(None),
                ready: Condvar::new(),
            });
            flights.insert(key.clone(), created.clone());
            created
        };
        struct FlightDropGuard<'a> {
            flights: &'a Mutex<HashMap<TreeCacheKey, Arc<TreeWalkFlight>>>,
            key: TreeCacheKey,
            flight: Arc<TreeWalkFlight>,
        }
        impl Drop for FlightDropGuard<'_> {
            fn drop(&mut self) {
                self.flights.lock().remove(&self.key);
                let mut slot = self.flight.result.lock();
                if slot.is_none() {
                    *slot = Some(Err("tree walk panicked".to_string()));
                }
                self.flight.ready.notify_all();
            }
        }
        let flight_guard = FlightDropGuard {
            flights: &self.in_flight_trees,
            key: key.clone(),
            flight: owned_flight,
        };
        self.tree_misses.fetch_add(1, Ordering::Relaxed);

        let walk_threads = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 8))
            .unwrap_or(4);
        let mut builder = WalkBuilder::new(&clean_root);
        builder
            .threads(walk_threads)
            .hidden(!include_hidden)
            .ignore(respect_ignore)
            .git_ignore(respect_ignore)
            .git_global(respect_ignore)
            .git_exclude(respect_ignore)
            .parents(respect_ignore);
        if respect_ignore {
            builder.add_custom_ignore_filename(".lcodeignore");
        }
        if include_hidden {
            // 原因：开启 hidden 时若不在目录入口直接剪枝 .git/.jj 等 VCS 元数据目录，
            // WalkBuilder 会递归遍历 .git/objects 下数十万松散对象文件，在 Chromium 等巨型仓库放大 10x 冷扫耗时。
            builder.filter_entry(|entry| {
                entry.depth() == 0 || !is_vcs_metadata_component(entry.file_name())
            });
        }

        struct WorkerBatch<'a> {
            local: Vec<TreeFileRecord>,
            shared: &'a Mutex<Vec<TreeFileRecord>>,
        }
        impl Drop for WorkerBatch<'_> {
            fn drop(&mut self) {
                if !self.local.is_empty() {
                    self.shared.lock().append(&mut self.local);
                }
            }
        }

        let shared_records: Mutex<Vec<TreeFileRecord>> = Mutex::new(Vec::new());
        let partial_io = AtomicBool::new(false);
        builder.build_parallel().run(|| {
            let partial_io = &partial_io;
            let mut batch = WorkerBatch {
                local: Vec::with_capacity(256),
                shared: &shared_records,
            };
            Box::new(move |entry_res| {
                if let Ok(entry) = entry_res {
                    if entry.file_type().is_some_and(|ft| ft.is_file()) {
                        let (mtime_ns, size) = entry
                            .metadata()
                            .ok()
                            .map(|m| (file_mtime_ns(&m), m.len()))
                            .unwrap_or_else(|| {
                                partial_io.store(true, Ordering::Relaxed);
                                (0, 0)
                            });
                        batch.local.push(TreeFileRecord {
                            path: entry.into_path(),
                            mtime_ns,
                            size,
                        });
                    }
                } else {
                    partial_io.store(true, Ordering::Relaxed);
                }
                WalkState::Continue
            })
        });

        let mut records = shared_records.into_inner();
        records.sort_by(|a, b| a.path.cmp(&b.path));

        let should_watch = self.enabled && records.len() <= MAX_WATCHED_TREE_FILES;
        if should_watch {
            self.ensure_watched(&clean_root);
        }

        let can_cache_tree = self.enabled && records.len() <= MAX_CACHED_TREE_RECORDS;
        let files_vec: Vec<PathBuf> = records.iter().map(|r| r.path.clone()).collect();
        let built = CachedTreeEntry {
            partial_io: partial_io.into_inner(),
            files: Arc::from(files_vec),
            records: Arc::from(records),
            generation: epoch_before,
            watched: should_watch,
            cached_at: Instant::now(),
        };

        // 原因：有遍历错误的树不能被后续查询当成完整快照。
        if can_cache_tree
            && !built.partial_io
            && self.tree_epoch.load(Ordering::Acquire) == epoch_before
        {
            let mut store = self.store.write();
            if store.max_trees > 0 {
                if store.trees.len() >= store.max_trees {
                    store.trees.clear();
                }
                store.trees.insert(key, built.clone());
            }
        }

        *flight_guard.flight.result.lock() = Some(Ok(built.clone()));
        drop(flight_guard);
        Ok(built)
    }
}

fn evict_until_fits(store: &mut CacheStore, needed: usize) {
    while store.total_bytes + needed > store.max_bytes && !store.files.is_empty() {
        let oldest_key = store
            .files
            .iter()
            .min_by_key(|(_, v)| v.last_access_tick.load(Ordering::Relaxed))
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

fn reclaim_allocator_heap() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    unsafe {
        let _ = libc::malloc_trim(0);
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetProcessHeap() -> *mut std::ffi::c_void;
            fn HeapCompact(h_heap: *mut std::ffi::c_void, dw_flags: u32) -> usize;
        }
        // SAFETY: Compacting the default process heap with flags=0 is thread-safe by Win32 contract.
        unsafe {
            let heap = GetProcessHeap();
            if !heap.is_null() {
                let _ = HeapCompact(heap, 0);
            }
        }
    }
}

fn is_vcs_metadata_component(name: &std::ffi::OsStr) -> bool {
    name.eq_ignore_ascii_case(".git")
        || name.eq_ignore_ascii_case(".svn")
        || name.eq_ignore_ascii_case(".hg")
        || name.eq_ignore_ascii_case(".bzr")
        || name.eq_ignore_ascii_case(".jj")
        || name.eq_ignore_ascii_case(".sl")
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

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ScopedReadPath {
    InWorkspace(PathBuf),
    ExtraReadRootFile(PathBuf),
}

/// Resolves a read-only path against `workspace_root` first; when outside `workspace_root`,
/// permits direct uncached regular-file reads strictly inside explicit `extra_read_roots`
/// (e.g. LCode's own persisted `cli/exec` output directory) without allowing directory walks or writes.
pub fn resolve_read_path_with_extra_roots(
    raw: &str,
    cwd: &Path,
    workspace_root: Option<&Path>,
    extra_read_roots: &[PathBuf],
) -> Result<ScopedReadPath, ScopeError> {
    match resolve_scoped_path(raw, cwd, workspace_root, PathAccess::Read) {
        Ok(p) => Ok(ScopedReadPath::InWorkspace(p)),
        Err(ScopeError::OutsideWorkspace(msg)) if !extra_read_roots.is_empty() => {
            let resolved = resolve_unscoped_path(raw, cwd);
            if !is_protected_memory_path(&resolved)
                && resolved.is_file()
                && extra_read_roots.iter().any(|root| {
                    let canonical_root = resolve_with_existing_ancestors(root);
                    is_path_within(&resolved, &canonical_root)
                })
            {
                return Ok(ScopedReadPath::ExtraReadRootFile(resolved));
            }
            Err(ScopeError::OutsideWorkspace(msg))
        }
        Err(err) => Err(err),
    }
}

pub fn decode_bytes_cow<'a>(
    bytes: &'a [u8],
    explicit_encoding: Option<&str>,
) -> Result<Cow<'a, str>, String> {
    if let Some(enc_name) = explicit_encoding {
        let label = enc_name.trim();
        let enc = Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("Unsupported encoding '{}'", label))?;
        let (cow, _, _) = enc.decode(bytes);
        return Ok(cow);
    }

    let stripped = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    if let Ok(s) = std::str::from_utf8(stripped) {
        return Ok(Cow::Borrowed(s));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        let (cow, _, _) = encoding_rs::UTF_16LE.decode(&bytes[2..]);
        return Ok(cow);
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        let (cow, _, _) = encoding_rs::UTF_16BE.decode(&bytes[2..]);
        return Ok(cow);
    }
    let (cow, _, had_err) = encoding_rs::GB18030.decode(bytes);
    if !had_err {
        return Ok(cow);
    }
    Ok(String::from_utf8_lossy(bytes))
}

pub fn decode_bytes_with_encoding(
    bytes: &[u8],
    explicit_encoding: Option<&str>,
) -> Result<String, String> {
    decode_bytes_cow(bytes, explicit_encoding).map(Cow::into_owned)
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

    #[test]
    fn adaptive_cache_budget_scales_by_host_ram_and_env_override() {
        let high = resolve_cache_budget(None, None, 16 * 1024 * 1024 * 1024);
        assert_eq!(high.max_bytes, HIGH_RAM_MAX_CACHE_BYTES);
        assert_eq!(high.max_outlines, 8_192);
        assert_eq!(high.max_trees, 64);
        assert!(high.enabled);

        let mid = resolve_cache_budget(None, None, 6 * 1024 * 1024 * 1024);
        assert_eq!(mid.max_bytes, DEFAULT_MAX_CACHE_BYTES);
        assert_eq!(mid.max_outlines, 4_096);
        assert_eq!(mid.max_trees, 48);

        let low = resolve_cache_budget(None, None, 2 * 1024 * 1024 * 1024);
        assert_eq!(low.max_bytes, LOW_RAM_MAX_CACHE_BYTES);
        assert_eq!(low.max_outlines, 2_048);
        assert_eq!(low.max_trees, 24);

        let custom = resolve_cache_budget(None, Some("256"), 2 * 1024 * 1024 * 1024);
        assert_eq!(custom.max_bytes, 256 * 1024 * 1024);
        assert!(custom.enabled);

        let zero_disabled = resolve_cache_budget(None, Some("0"), 16 * 1024 * 1024 * 1024);
        assert!(!zero_disabled.enabled);

        let flag_disabled = resolve_cache_budget(Some("1"), Some("128"), 16 * 1024 * 1024 * 1024);
        assert!(!flag_disabled.enabled);

        assert!(detect_host_total_memory_bytes() > 0);
    }

    #[test]
    fn vfs_stats_and_vcs_exclusion_track_hits_and_ignore_all_vcs_dirs() {
        let dir = std::env::temp_dir().join(format!("execd_vfs_stats_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join(".git")).unwrap();
        fs::create_dir_all(dir.join(".jj")).unwrap();
        fs::create_dir_all(dir.join("src")).unwrap();
        fs::write(dir.join(".git/secret.ts"), b"git").unwrap();
        fs::write(dir.join(".jj/secret.ts"), b"jj").unwrap();
        let src_file = dir.join("src/main.ts");
        fs::write(&src_file, b"export const x = 1;\n").unwrap();

        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let r1 = cache.walk_file_records(&dir, true, true).unwrap();
        assert_eq!(r1.len(), 1);
        assert!(r1[0].path.ends_with("main.ts"));
        let r2 = cache.walk_file_records(&dir, true, true).unwrap();
        assert_eq!(r2.len(), 1);

        let _ = cache.read_file_bytes(&src_file).unwrap();
        let _ = cache.read_file_bytes(&src_file).unwrap();

        let snap = cache.stats_snapshot();
        assert_eq!(snap.tree_misses, 1);
        assert_eq!(snap.tree_hits, 1);
        assert_eq!(snap.file_misses, 1);
        assert_eq!(snap.file_hits, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn extra_read_roots_allows_existing_regular_files_only() {
        let base = std::env::temp_dir().join(format!("execd_extra_roots_{}", std::process::id()));
        let _ = fs::remove_dir_all(&base);
        let ws = base.join("ws");
        let exec_logs = base.join("exec_logs");
        let other = base.join("other");
        fs::create_dir_all(&ws).unwrap();
        fs::create_dir_all(&exec_logs).unwrap();
        fs::create_dir_all(&other).unwrap();
        let log_file = exec_logs.join("call_1-stdout.log");
        let other_file = other.join("secret.txt");
        fs::write(&log_file, b"ok\n").unwrap();
        fs::write(&other_file, b"nope\n").unwrap();

        let extra = vec![exec_logs.clone()];
        let allowed =
            resolve_read_path_with_extra_roots(&log_file.to_string_lossy(), &ws, Some(&ws), &extra);
        assert!(matches!(allowed, Ok(ScopedReadPath::ExtraReadRootFile(_))));

        // Directories or missing files inside extra_read_roots still fall back
        let dir_req = resolve_read_path_with_extra_roots(
            &exec_logs.to_string_lossy(),
            &ws,
            Some(&ws),
            &extra,
        );
        assert!(matches!(dir_req, Err(ScopeError::OutsideWorkspace(_))));
        let missing = resolve_read_path_with_extra_roots(
            &exec_logs.join("missing.log").to_string_lossy(),
            &ws,
            Some(&ws),
            &extra,
        );
        assert!(matches!(missing, Err(ScopeError::OutsideWorkspace(_))));

        // Unrelated external paths stay blocked
        let blocked = resolve_read_path_with_extra_roots(
            &other_file.to_string_lossy(),
            &ws,
            Some(&ws),
            &extra,
        );
        assert!(matches!(blocked, Err(ScopeError::OutsideWorkspace(_))));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn trim_cache_preserves_trees_and_outlines_in_l1_and_unwatches_in_l2() {
        let dir = std::env::temp_dir().join(format!("execd_vfs_trim_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let f1 = dir.join("old.ts");
        let f2 = dir.join("hot.ts");
        fs::write(&f1, vec![b'a'; 4096]).unwrap();
        fs::write(&f2, vec![b'b'; 4096]).unwrap();

        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let _ = cache.walk_file_records(&dir, true, true).unwrap();
        let _ = cache.read_file_bytes(&f1).unwrap();
        let _ = cache.read_file_bytes(&f2).unwrap();
        let (key, mtime, size) = cache.file_stamp(&f2).unwrap();
        cache.put_outline(
            key.clone(),
            mtime,
            size,
            CachedOutlineSnapshot {
                language: "typescript".to_string(),
                total_lines: 1,
                symbols: Arc::from(Vec::new()),
            },
        );

        // L1 Soft-Trim: trim files down to 4096 bytes -> evicts oldest `old.ts`, keeps `hot.ts`, trees, outlines, and watchers
        let l1 = cache.trim_cache(4096, false, false, false);
        assert_eq!(l1.freed_file_bytes, 4096);
        assert_eq!(l1.remaining_file_bytes, 4096);
        assert_eq!(l1.remaining_files, 1);
        assert_eq!(l1.remaining_trees, 1);
        assert_eq!(l1.remaining_outlines, 1);
        assert!(cache.has_fresh_cached_tree(&dir, true, true));
        assert!(cache.get_outline(&key, mtime, size).is_some());

        // L2 Quiesce: target_file_bytes=0 + stop_watchers=true -> also drops trees so unwatched trees cannot go stale, keeps outlines
        let l2 = cache.trim_cache(0, true, false, true);
        assert_eq!(l2.freed_file_bytes, 4096);
        assert_eq!(l2.remaining_file_bytes, 0);
        assert_eq!(l2.remaining_files, 0);
        assert_eq!(l2.remaining_trees, 0);
        assert_eq!(l2.active_watchers, 0);
        assert_eq!(l2.remaining_outlines, 1);
        assert!(!cache.has_fresh_cached_tree(&dir, true, true));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn concurrent_cold_tree_walks_coalesce_via_singleflight() {
        let dir =
            std::env::temp_dir().join(format!("execd_vfs_singleflight_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("sub")).unwrap();
        for idx in 0..32 {
            fs::write(
                dir.join("sub").join(format!("f_{idx}.ts")),
                b"export const x = 1;\n",
            )
            .unwrap();
        }

        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let barrier = Arc::new(std::sync::Barrier::new(4));
        let mut handles = Vec::new();
        for _ in 0..4 {
            let c = cache.clone();
            let d = dir.clone();
            let b = barrier.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                c.walk_file_records(&d, true, true).unwrap()
            }));
        }
        for h in handles {
            let records = h.join().unwrap();
            assert_eq!(records.len(), 32);
        }
        // 4 concurrent callers share at most 1 cold walk miss once coalesced (or cache hit).
        assert_eq!(cache.stats_snapshot().tree_misses, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn same_mtime_size_growth_invalidates_file_and_outline_cache() {
        let dir =
            std::env::temp_dir().join(format!("execd_vfs_ntfs_append_{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("append.ts");
        fs::write(&file, b"export const a = 1;\n").unwrap();

        let cache = WorkspaceCache::new(8 * 1024 * 1024, true);
        let first = cache.read_file_bytes(&file).unwrap();
        assert_eq!(&*first, b"export const a = 1;\n");
        let (key, mtime_before, size_before) = cache.file_stamp(&file).unwrap();
        cache.put_outline(
            key.clone(),
            mtime_before,
            size_before,
            CachedOutlineSnapshot {
                language: "typescript".to_string(),
                total_lines: 1,
                symbols: Arc::from(Vec::new()),
            },
        );

        // Append extra bytes and pin mtime back to the exact original timestamp to simulate Windows NTFS append mtime freeze.
        let orig_modified = fs::metadata(&file).unwrap().modified().unwrap();
        let updated_bytes = b"export const a = 1;\nexport const b = 2;\n";
        fs::write(&file, updated_bytes).unwrap();
        let handle = fs::OpenOptions::new().write(true).open(&file).unwrap();
        handle.set_modified(orig_modified).unwrap();
        drop(handle);

        let (_key2, mtime_after, size_after) = cache.file_stamp(&file).unwrap();
        assert_eq!(mtime_after, mtime_before);
        assert_ne!(size_after, size_before);
        assert!(cache.get_outline(&key, mtime_after, size_after).is_none());
        let reread = cache.read_file_bytes(&file).unwrap();
        assert_eq!(&*reread, updated_bytes);

        let _ = fs::remove_dir_all(&dir);
    }
}
