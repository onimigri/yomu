//! Local source: manga stored on this computer.
//!
//! Layout inside each library folder:
//! ```text
//! <library folder>/
//!   Series A/                 one series
//!     cover.jpg               optional cover
//!     details.json            optional metadata (Mihon format)
//!     Ch. 001.cbz             one chapter per archive (cbz, zip, cbr, rar)
//!     Ch. 002/                or one chapter per folder of images
//!   Series B.cbz              a single archive is a one-chapter series
//!   Series C/                 images directly inside: a one-chapter series
//! ```

use std::path::{Path, PathBuf};
use std::sync::RwLock;
use std::time::{Duration, Instant, UNIX_EPOCH};

use async_trait::async_trait;
use regex::Regex;
use serde_json::Value;

use super::archive::{self, ArchiveKind};
use super::*;
use crate::error::{AppError, AppResult};

pub const LOCAL_ID: &str = "local";
const PAGE_SIZE: usize = 60;

pub struct LocalSource {
    default_root: PathBuf,
    roots: RwLock<Vec<PathBuf>>,
    rar_cache: PathBuf,
    rar_lock: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone)]
struct SeriesEntry {
    path: PathBuf,
    title: String,
    modified: i64,
}

fn modified_ms(p: &Path) -> i64 {
    std::fs::metadata(p)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_hidden(name: &str) -> bool {
    name.starts_with('.') || name.starts_with('$') || name.eq_ignore_ascii_case("desktop.ini") || name.eq_ignore_ascii_case("thumbs.db")
}

fn file_stem(p: &Path) -> String {
    p.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

/// Images directly inside a folder (and one level of sub-folders for
/// archives extracted with a wrapping directory), in natural order.
fn images_in_dir(dir: &Path, depth: u8) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let mut subdirs = Vec::new();
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            let name = file_name(&p);
            if is_hidden(&name) {
                continue;
            }
            if p.is_dir() {
                subdirs.push(p);
            } else if is_image_name(&name) {
                files.push(p);
            }
        }
    }
    if files.is_empty() && depth > 0 {
        subdirs.sort_by(|a, b| natural_cmp(&file_name(a), &file_name(b)));
        for d in subdirs {
            files.extend(images_in_dir(&d, depth - 1));
        }
        return files;
    }
    files.sort_by(|a, b| natural_cmp(&file_name(a), &file_name(b)));
    files
}

fn dir_has_images(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .map(|rd| rd.flatten().any(|e| e.path().is_file() && is_image_name(&e.file_name().to_string_lossy())))
        .unwrap_or(false)
}

pub struct ParsedNumbers {
    pub number: Option<f64>,
    pub volume: Option<String>,
}

/// Recognize chapter and volume numbers in a file name.
pub fn parse_numbers(name: &str, series_title: &str) -> ParsedNumbers {
    let mut s = name.to_string();
    if !series_title.is_empty() {
        let lower = s.to_lowercase();
        // Byte offsets only line up when lowercasing kept the length.
        if lower.len() == s.len() {
            if let Some(i) = lower.find(&series_title.to_lowercase()) {
                let end = i + series_title.to_lowercase().len();
                if s.is_char_boundary(i) && s.is_char_boundary(end) {
                    s.replace_range(i..end, " ");
                }
            }
        }
    }
    let vol_re = Regex::new(r"(?i)(?:^|[^a-z])(?:vol(?:ume)?|v)\.?\s*(\d+(?:\.\d+)?)").unwrap();
    let ch_re = Regex::new(r"(?i)(?:^|[^a-z])(?:chapter|chap|ch|c|#|第)\.?\s*(\d+(?:\.\d+)?)").unwrap();
    let num_re = Regex::new(r"(\d+(?:\.\d+)?)").unwrap();
    let volume = vol_re.captures(&s).map(|c| c[1].trim_start_matches('0').to_string()).map(|v| if v.is_empty() { "0".into() } else { v });
    let mut number = ch_re.captures(&s).and_then(|c| c[1].parse::<f64>().ok());
    if number.is_none() {
        let without_vol = vol_re.replace_all(&s, " ");
        number = num_re.find_iter(&without_vol).last().and_then(|m| m.as_str().parse::<f64>().ok());
    }
    if number.is_none() {
        number = volume.as_deref().and_then(|v| v.parse::<f64>().ok());
    }
    ParsedNumbers { number, volume }
}

impl LocalSource {
    pub fn new(default_root: PathBuf, cache_dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&default_root);
        Self {
            roots: RwLock::new(vec![default_root.clone()]),
            default_root,
            rar_cache: cache_dir.join("rar"),
            rar_lock: tokio::sync::Mutex::new(()),
        }
    }

    pub fn roots(&self) -> Vec<PathBuf> {
        self.roots.read().unwrap().clone()
    }

    /// Folder that imports are copied into.
    pub fn primary_root(&self) -> PathBuf {
        self.roots().into_iter().next().unwrap_or_else(|| self.default_root.clone())
    }

    fn allowed(&self, p: &Path) -> bool {
        let Ok(canon) = dunce_canonicalize(p) else { return false };
        self.roots()
            .iter()
            .chain(std::iter::once(&self.rar_cache))
            .filter_map(|r| dunce_canonicalize(r).ok())
            .any(|r| canon.starts_with(&r))
    }

    fn check(&self, p: &Path) -> AppResult<()> {
        if self.allowed(p) {
            Ok(())
        } else {
            Err(AppError::msg(format!("{} is not inside a local library folder", p.display())))
        }
    }

    fn scan(roots: Vec<PathBuf>) -> Vec<SeriesEntry> {
        let mut out = Vec::new();
        for root in roots {
            let Ok(rd) = std::fs::read_dir(&root) else { continue };
            for e in rd.flatten() {
                let p = e.path();
                let name = file_name(&p);
                if is_hidden(&name) {
                    continue;
                }
                if p.is_dir() {
                    out.push(SeriesEntry { title: name, modified: modified_ms(&p), path: p });
                } else if archive::is_archive_name(&name) {
                    out.push(SeriesEntry { title: file_stem(&p), modified: modified_ms(&p), path: p });
                }
            }
        }
        out
    }

    fn series_title(path: &Path) -> String {
        if path.is_dir() {
            file_name(path)
        } else {
            file_stem(path)
        }
    }

    fn chapter_entries(path: &Path) -> Vec<(String, PathBuf)> {
        // (chapter key, chapter path)
        if path.is_file() {
            return vec![(String::new(), path.to_path_buf())];
        }
        let mut out = Vec::new();
        if let Ok(rd) = std::fs::read_dir(path) {
            for e in rd.flatten() {
                let p = e.path();
                let name = file_name(&p);
                if is_hidden(&name) {
                    continue;
                }
                if p.is_file() && archive::is_archive_name(&name) {
                    out.push((name, p));
                } else if p.is_dir() && !images_in_dir(&p, 1).is_empty() {
                    out.push((name, p));
                }
            }
        }
        if dir_has_images(path) {
            out.push((".".into(), path.to_path_buf()));
        }
        // Order by recognised chapter number, then by name. Entries without a
        // number keep their natural name order after the numbered ones.
        let title = LocalSource::series_title(path);
        let number = |(k, p): &(String, PathBuf)| {
            let name = if p.is_file() { file_stem(p) } else { k.clone() };
            parse_numbers(&name, &title).number
        };
        let mut keyed: Vec<(Option<f64>, (String, PathBuf))> = out.into_iter().map(|e| (number(&e), e)).collect();
        keyed.sort_by(|(na, a), (nb, b)| {
            na.is_none()
                .cmp(&nb.is_none())
                .then_with(|| na.unwrap_or(0.0).total_cmp(&nb.unwrap_or(0.0)))
                .then_with(|| natural_cmp(&a.0, &b.0))
        });
        keyed.into_iter().map(|(_, e)| e).collect()
    }

    fn resolve_chapter(&self, manga_key: &str, chapter_key: &str) -> AppResult<PathBuf> {
        let base = PathBuf::from(manga_key);
        let p = match chapter_key {
            "" | "." => base,
            k if k.contains(['/', '\\']) || k == ".." => return Err(AppError::msg("invalid chapter")),
            k => base.join(k),
        };
        self.check(&p)?;
        if !p.exists() {
            return Err(AppError::NotFound(format!("{} no longer exists", p.display())));
        }
        Ok(p)
    }

    fn rar_dir(&self, archive_path: &Path) -> PathBuf {
        let meta = std::fs::metadata(archive_path).ok();
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let key = format!("{}|{}|{}", archive_path.display(), size, modified_ms(archive_path));
        self.rar_cache.join(format!("{:016x}", xxhash_rust::xxh3::xxh3_64(key.as_bytes())))
    }

    /// Extract a RAR archive once; later pages are read from the extracted files.
    async fn ensure_rar_extracted(&self, archive_path: &Path) -> AppResult<PathBuf> {
        let dir = self.rar_dir(archive_path);
        let done = dir.join(".complete");
        if done.exists() {
            return Ok(dir);
        }
        let _guard = self.rar_lock.lock().await;
        if done.exists() {
            return Ok(dir);
        }
        let (src, dest) = (archive_path.to_path_buf(), dir.clone());
        tokio::task::spawn_blocking(move || -> AppResult<()> {
            let _ = std::fs::remove_dir_all(&dest);
            archive::extract_rar_images(&src, &dest)?;
            std::fs::write(dest.join(".complete"), b"")?;
            Ok(())
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))??;
        Ok(dir)
    }

    async fn chapter_pages(&self, chapter_path: &Path) -> AppResult<Vec<PageSource>> {
        if chapter_path.is_dir() {
            let p = chapter_path.to_path_buf();
            let files = tokio::task::spawn_blocking(move || images_in_dir(&p, 1)).await.map_err(|e| AppError::msg(e.to_string()))?;
            return Ok(files.into_iter().map(PageSource::File).collect());
        }
        let p = chapter_path.to_path_buf();
        let kind = archive::detect(&p)?;
        match kind {
            ArchiveKind::Zip => {
                let entries = tokio::task::spawn_blocking(move || archive::list_images(&p))
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))??;
                Ok(entries.into_iter().map(|entry| PageSource::Archive { path: chapter_path.to_path_buf(), entry }).collect())
            }
            ArchiveKind::Rar => {
                let dir = self.ensure_rar_extracted(&p).await?;
                let files = tokio::task::spawn_blocking(move || {
                    let mut v = Vec::new();
                    collect_images_recursive(&dir, &dir, &mut v);
                    v.sort_by(|a, b| natural_cmp(&a.0, &b.0));
                    v.into_iter().map(|(_, p)| p).collect::<Vec<_>>()
                })
                .await
                .map_err(|e| AppError::msg(e.to_string()))?;
                Ok(files.into_iter().map(PageSource::File).collect())
            }
        }
    }

    pub fn clear_rar_cache(&self) {
        let _ = std::fs::remove_dir_all(&self.rar_cache);
    }
}

fn collect_images_recursive(base: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    if let Ok(rd) = std::fs::read_dir(dir) {
        for e in rd.flatten() {
            let p = e.path();
            if p.is_dir() {
                collect_images_recursive(base, &p, out);
            } else if is_image_name(&file_name(&p)) {
                let rel = p.strip_prefix(base).unwrap_or(&p).to_string_lossy().replace('\\', "/");
                out.push((rel, p));
            }
        }
    }
}

/// `canonicalize` without the `\\?\` prefix mismatch problems: both sides of
/// every comparison go through this function, so the prefix is consistent.
fn dunce_canonicalize(p: &Path) -> std::io::Result<PathBuf> {
    std::fs::canonicalize(p)
}

fn read_details_json(dir: &Path) -> Option<Value> {
    let s = std::fs::read_to_string(dir.join("details.json")).ok()?;
    serde_json::from_str(&s).ok()
}

#[async_trait]
impl Source for LocalSource {
    fn info(&self) -> SourceInfo {
        SourceInfo {
            id: LOCAL_ID.into(),
            name: "Local library".into(),
            description: "CBZ, CBR, ZIP and RAR archives and folders of images on this computer.".into(),
            version: "1.1.0".into(),
            kind: SourceKind::Local,
            website: None,
            languages: vec![],
            default_languages: vec![],
            supports_popular: true,
            supports_latest: true,
            supports_search: true,
            allows_downloads: false,
            may_contain_nsfw: false,
            rate_limit: "No limit".into(),
            enabled_by_default: true,
            settings: vec![SettingDef::FolderList {
                key: "folders".into(),
                label: "Library folders".into(),
                description: "Each folder inside these is a series. Imports are copied into the first folder.".into(),
            }],
        }
    }

    fn configure(&self, config: &Value) {
        let folders: Vec<PathBuf> = config["folders"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str()).filter(|s| !s.is_empty()).map(PathBuf::from).collect())
            .unwrap_or_default();
        let roots = if folders.is_empty() { vec![self.default_root.clone()] } else { folders };
        for r in &roots {
            let _ = std::fs::create_dir_all(r);
        }
        *self.roots.write().unwrap() = roots;
    }

    async fn filters(&self) -> AppResult<Vec<FilterDef>> {
        Ok(vec![FilterDef::Sort {
            id: "sort".into(),
            label: "Sort by".into(),
            options: vec![Opt::new("title", "Title"), Opt::new("modified", "Recently changed")],
            default: "title".into(),
        }])
    }

    async fn list(&self, listing: Listing, query: &str, page: u32, filters: &Filters) -> AppResult<MangaList> {
        let roots = self.roots();
        let mut series = tokio::task::spawn_blocking(move || LocalSource::scan(roots))
            .await
            .map_err(|e| AppError::msg(e.to_string()))?;
        let q = query.trim().to_lowercase();
        if !q.is_empty() {
            series.retain(|s| s.title.to_lowercase().contains(&q));
        }
        let by_modified = match filter_str(filters, "sort") {
            Some("modified") => true,
            Some(_) => false,
            None => listing == Listing::Latest,
        };
        if by_modified {
            series.sort_by(|a, b| b.modified.cmp(&a.modified));
        } else {
            series.sort_by(|a, b| natural_cmp(&a.title, &b.title));
        }
        let start = (page.max(1) as usize - 1) * PAGE_SIZE;
        let has_next = series.len() > start + PAGE_SIZE;
        let items = series
            .into_iter()
            .skip(start)
            .take(PAGE_SIZE)
            .map(|s| SManga {
                key: s.path.to_string_lossy().to_string(),
                cover_url: Some(PageSource::LocalCover(s.path.clone()).encode()),
                title: s.title,
                status: "unknown".into(),
                ..Default::default()
            })
            .collect();
        Ok(MangaList { items, has_next })
    }

    async fn details(&self, key: &str) -> AppResult<SManga> {
        let path = PathBuf::from(key);
        self.check(&path)?;
        if !path.exists() {
            return Err(AppError::NotFound(format!("{} no longer exists", path.display())));
        }
        let p = path.clone();
        tokio::task::spawn_blocking(move || {
            let mut m = SManga {
                key: p.to_string_lossy().to_string(),
                title: LocalSource::series_title(&p),
                cover_url: Some(PageSource::LocalCover(p.clone()).encode()),
                status: "unknown".into(),
                ..Default::default()
            };
            // ComicInfo.xml from the first archive.
            let first_archive = LocalSource::chapter_entries(&p).into_iter().map(|(_, c)| c).find(|c| c.is_file());
            if let Some(xml) = first_archive.as_deref().and_then(archive::read_comic_info) {
                if let Some(s) = archive::xml_tag(&xml, "Series") {
                    m.title = s;
                }
                m.description = archive::xml_tag(&xml, "Summary");
                m.authors = archive::xml_tag(&xml, "Writer").map(|w| w.split(',').map(|s| s.trim().to_string()).collect()).unwrap_or_default();
                m.artists = archive::xml_tag(&xml, "Penciller").map(|w| w.split(',').map(|s| s.trim().to_string()).collect()).unwrap_or_default();
                m.genres = archive::xml_tag(&xml, "Genre").map(|w| w.split(',').map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).collect()).unwrap_or_default();
                if archive::xml_tag(&xml, "Manga").as_deref() == Some("YesAndRightToLeft") && !m.genres.iter().any(|g| g == "Manga") {
                    m.genres.push("Manga".into());
                }
                m.year = archive::xml_tag(&xml, "Year").and_then(|y| y.parse().ok());
            }
            // details.json (Mihon local source format) wins over ComicInfo.
            if let Some(d) = if p.is_dir() { read_details_json(&p) } else { None } {
                let s = |k: &str| d[k].as_str().filter(|s| !s.is_empty()).map(String::from);
                if let Some(t) = s("title") {
                    m.title = t;
                }
                if let Some(a) = s("author") {
                    m.authors = a.split(',').map(|x| x.trim().to_string()).collect();
                }
                if let Some(a) = s("artist") {
                    m.artists = a.split(',').map(|x| x.trim().to_string()).collect();
                }
                if let Some(desc) = s("description") {
                    m.description = Some(desc);
                }
                if let Some(g) = d["genre"].as_array() {
                    m.genres = g.iter().filter_map(|x| x.as_str().map(String::from)).collect();
                }
                // Mihon status codes, given as a number or a numeric string.
                let code = d["status"].as_i64().or_else(|| d["status"].as_str().and_then(|s| s.trim().parse().ok()));
                m.status = match code {
                    Some(1) => "ongoing",
                    Some(2) => "completed",
                    Some(5) => "cancelled",
                    Some(6) => "hiatus",
                    _ => "unknown",
                }
                .into();
            }
            Ok(m)
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))?
    }

    async fn chapters(&self, key: &str) -> AppResult<Vec<SChapter>> {
        let path = PathBuf::from(key);
        self.check(&path)?;
        let p = path.clone();
        let chapters = tokio::task::spawn_blocking(move || {
            let title = LocalSource::series_title(&p);
            let mut list: Vec<SChapter> = LocalSource::chapter_entries(&p)
                .into_iter()
                .map(|(ckey, cpath)| {
                    let name = if ckey == "." || ckey.is_empty() {
                        title.clone()
                    } else if cpath.is_file() {
                        file_stem(&cpath)
                    } else {
                        ckey.clone()
                    };
                    let nums = parse_numbers(&name, &title);
                    SChapter {
                        key: ckey,
                        name,
                        number: nums.number,
                        volume: nums.volume,
                        uploaded_at: Some(modified_ms(&cpath)),
                        ..Default::default()
                    }
                })
                .collect();
            list.reverse(); // newest first, like remote sources
            list
        })
        .await
        .map_err(|e| AppError::msg(e.to_string()))?;
        Ok(chapters)
    }

    async fn pages(&self, manga_key: &str, chapter_key: &str) -> AppResult<Vec<PageSource>> {
        let chapter_path = self.resolve_chapter(manga_key, chapter_key)?;
        let pages = self.chapter_pages(&chapter_path).await?;
        if pages.is_empty() {
            return Err(AppError::msg("this chapter has no images"));
        }
        Ok(pages)
    }

    fn page_list_ttl(&self) -> Duration {
        Duration::from_secs(5 * 60)
    }

    async fn fetch_image(&self, src: &PageSource) -> AppResult<ImageData> {
        match src {
            PageSource::File(p) => {
                self.check(p)?;
                let bytes = tokio::fs::read(p).await?;
                Ok(ImageData { bytes, content_type: None })
            }
            PageSource::Archive { path, entry } => {
                self.check(path)?;
                match archive::detect(path)? {
                    ArchiveKind::Zip => {
                        let (p, e) = (path.clone(), entry.clone());
                        let bytes = tokio::task::spawn_blocking(move || archive::read_zip_entry(&p, &e))
                            .await
                            .map_err(|e| AppError::msg(e.to_string()))??;
                        Ok(ImageData { bytes, content_type: None })
                    }
                    ArchiveKind::Rar => {
                        let dir = self.ensure_rar_extracted(path).await?;
                        let file = archive::safe_join(&dir, entry).ok_or_else(|| AppError::msg("invalid archive entry"))?;
                        Ok(ImageData { bytes: tokio::fs::read(file).await?, content_type: None })
                    }
                }
            }
            PageSource::LocalCover(series) => {
                self.check(series)?;
                if series.is_dir() {
                    for name in ["cover.jpg", "cover.jpeg", "cover.png", "cover.webp", "folder.jpg"] {
                        let c = series.join(name);
                        if c.is_file() {
                            return Ok(ImageData { bytes: tokio::fs::read(c).await?, content_type: None });
                        }
                    }
                }
                // Fall back to the first page of the first chapter.
                let s = series.clone();
                let first = tokio::task::spawn_blocking(move || LocalSource::chapter_entries(&s).into_iter().next())
                    .await
                    .map_err(|e| AppError::msg(e.to_string()))?
                    .ok_or_else(|| AppError::NotFound("no chapters to take a cover from".into()))?;
                let pages = self.chapter_pages(&first.1).await?;
                let page = pages.into_iter().next().ok_or_else(|| AppError::NotFound("no cover image".into()))?;
                Box::pin(self.fetch_image(&page)).await
            }
            PageSource::Url(_) => Err(AppError::Unsupported("the local source cannot load web images".into())),
        }
    }

    async fn health(&self) -> HealthReport {
        let start = Instant::now();
        let roots = self.roots();
        let missing: Vec<String> = roots.iter().filter(|r| !r.is_dir()).map(|r| r.display().to_string()).collect();
        if !missing.is_empty() {
            return HealthReport::down(format!("missing folder: {}", missing.join(", ")));
        }
        let count = roots
            .iter()
            .filter_map(|r| std::fs::read_dir(r).ok())
            .map(|rd| rd.flatten().filter(|e| !is_hidden(&e.file_name().to_string_lossy())).count())
            .sum::<usize>();
        let folders = if roots.len() == 1 { "1 folder".to_string() } else { format!("{} folders", roots.len()) };
        HealthReport::from_latency(start.elapsed(), format!("{count} series in {folders}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn numbers_are_recognized() {
        let n = parse_numbers("Kaiju No. 8 - Ch. 012.5", "Kaiju No. 8");
        assert_eq!(n.number, Some(12.5));
        let n = parse_numbers("Berserk v03", "Berserk");
        assert_eq!(n.volume.as_deref(), Some("3"));
        assert_eq!(n.number, Some(3.0));
        let n = parse_numbers("Vol.02 Chapter 15", "");
        assert_eq!(n.number, Some(15.0));
        assert_eq!(n.volume.as_deref(), Some("2"));
        let n = parse_numbers("045", "");
        assert_eq!(n.number, Some(45.0));
        // Non-ASCII titles whose lowercase changes byte length must not panic.
        let n = parse_numbers("İstanbul Ch. 3", "İstanbul");
        assert_eq!(n.number, Some(3.0));
    }

    #[test]
    fn chapters_order_by_number_not_name() {
        let base = std::env::temp_dir().join(format!("yomu-order-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let series = base.join("Shadow");
        for d in ["Chapter 2", "Chapter 10", "Extras"] {
            std::fs::create_dir_all(series.join(d)).unwrap();
            std::fs::write(series.join(d).join("1.png"), png_bytes()).unwrap();
        }
        std::fs::write(series.join("Shadow Ch. 1.cbz"), b"PK\x03\x04").unwrap();
        let keys: Vec<String> = LocalSource::chapter_entries(&series).into_iter().map(|e| e.0).collect();
        assert_eq!(keys, vec!["Shadow Ch. 1.cbz", "Chapter 2", "Chapter 10", "Extras"]);
        let _ = std::fs::remove_dir_all(&base);
    }

    fn png_bytes() -> Vec<u8> {
        let img = image::RgbImage::from_pixel(4, 6, image::Rgb([200, 30, 30]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, image::ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[tokio::test]
    async fn reads_cbz_and_folders() {
        let base = std::env::temp_dir().join(format!("yomu-local-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let root = base.join("lib");
        let series = root.join("Test Series");
        std::fs::create_dir_all(series.join("Ch. 2")).unwrap();
        // Chapter 1 as CBZ with pages out of order and junk entries.
        {
            let f = std::fs::File::create(series.join("Ch. 1.cbz")).unwrap();
            let mut z = zip::ZipWriter::new(f);
            let opt = zip::write::SimpleFileOptions::default();
            for name in ["10.png", "2.png", "1.png", "__MACOSX/._1.png", "notes.txt"] {
                z.start_file(name, opt).unwrap();
                z.write_all(&png_bytes()).unwrap();
            }
            z.finish().unwrap();
        }
        for name in ["b.png", "a.png"] {
            std::fs::write(series.join("Ch. 2").join(name), png_bytes()).unwrap();
        }

        let src = LocalSource::new(root.clone(), base.join("cache"));
        let list = src.list(Listing::Popular, "", 1, &Filters::new()).await.unwrap();
        assert_eq!(list.items.len(), 1);
        let key = &list.items[0].key;
        let chapters = src.chapters(key).await.unwrap();
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].number, Some(2.0)); // newest first

        let pages = src.pages(key, &chapters[1].key).await.unwrap();
        let names: Vec<String> = pages.iter().map(|p| p.encode().rsplit("::").next().unwrap().to_string()).collect();
        assert_eq!(names, vec!["1.png", "2.png", "10.png"]);
        let img = src.fetch_image(&pages[0]).await.unwrap();
        assert_eq!(sniff_mime(&img.bytes), "image/png");

        let pages2 = src.pages(key, &chapters[0].key).await.unwrap();
        assert_eq!(pages2.len(), 2);

        let cover = src.fetch_image(&PageSource::decode(list.items[0].cover_url.as_ref().unwrap())).await.unwrap();
        assert_eq!(sniff_mime(&cover.bytes), "image/png");

        // Paths outside the library are refused.
        let outside = PageSource::File(base.join("outside.png"));
        std::fs::write(base.join("outside.png"), png_bytes()).unwrap();
        assert!(src.fetch_image(&outside).await.is_err());

        assert_eq!(src.health().await.status, "ok");
        let _ = std::fs::remove_dir_all(&base);
    }
}
