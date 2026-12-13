//! Reading comic archives: CBZ/ZIP through the `zip` crate and CBR/RAR
//! through `unrar`. All functions are blocking; call them from
//! `spawn_blocking`.

use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};

use super::{is_image_name, natural_cmp};
use crate::error::{AppError, AppResult};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ArchiveKind {
    Zip,
    Rar,
}

pub const ARCHIVE_EXTENSIONS: &[&str] = &["cbz", "zip", "cbr", "rar"];

pub fn is_archive_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    ARCHIVE_EXTENSIONS.iter().any(|e| lower.ends_with(&format!(".{e}")))
}

/// Detect the real archive format from magic bytes. Many `.cbr` files are
/// actually ZIP files (and vice versa), so the extension is only a fallback.
pub fn detect(path: &Path) -> AppResult<ArchiveKind> {
    let mut head = [0u8; 8];
    let n = File::open(path)?.read(&mut head)?;
    let head = &head[..n];
    if head.starts_with(b"PK\x03\x04") || head.starts_with(b"PK\x05\x06") {
        return Ok(ArchiveKind::Zip);
    }
    if head.starts_with(b"Rar!\x1a\x07") {
        return Ok(ArchiveKind::Rar);
    }
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "cbz" | "zip" => Ok(ArchiveKind::Zip),
        "cbr" | "rar" => Ok(ArchiveKind::Rar),
        _ => Err(AppError::Archive(format!("{} is not a ZIP or RAR archive", path.display()))),
    }
}

fn keep_entry(name: &str) -> bool {
    let lower = name.replace('\\', "/").to_ascii_lowercase();
    is_image_name(&lower)
        && !lower.starts_with("__macosx/")
        && !lower.contains("/__macosx/")
        && !lower.rsplit('/').next().unwrap_or("").starts_with('.')
}

fn sort_entries(v: &mut [String]) {
    v.sort_by(|a, b| natural_cmp(a, b));
}

/// Image entries of an archive, in natural reading order.
pub fn list_images(path: &Path) -> AppResult<Vec<String>> {
    let mut names = match detect(path)? {
        ArchiveKind::Zip => {
            let zip = zip::ZipArchive::new(BufReader::new(File::open(path)?))?;
            zip.file_names().filter_map(|n| n.ok()).map(|n| n.to_string()).filter(|n| keep_entry(n)).collect::<Vec<_>>()
        }
        ArchiveKind::Rar => {
            let mut out = Vec::new();
            let listing = unrar::Archive::new(path)
                .open_for_listing()
                .map_err(|e| AppError::Archive(format!("cannot open RAR archive: {e}")))?;
            for entry in listing {
                let entry = entry.map_err(|e| AppError::Archive(format!("damaged RAR archive: {e}")))?;
                if entry.is_file() {
                    let name = entry.filename.to_string_lossy().replace('\\', "/");
                    if keep_entry(&name) {
                        out.push(name);
                    }
                }
            }
            out
        }
    };
    sort_entries(&mut names);
    Ok(names)
}

/// Read one entry from a ZIP archive.
pub fn read_zip_entry(path: &Path, entry: &str) -> AppResult<Vec<u8>> {
    let mut zip = zip::ZipArchive::new(BufReader::new(File::open(path)?))?;
    let mut file = zip.by_name(entry)?;
    let mut buf = Vec::with_capacity(file.size() as usize);
    file.read_to_end(&mut buf)?;
    Ok(buf)
}

/// Extract every image of a RAR archive into `dest`, keeping entry paths.
/// RAR archives are often solid (no random access), so extracting all pages
/// in one pass is far cheaper than seeking for each page.
pub fn extract_rar_images(path: &Path, dest: &Path) -> AppResult<()> {
    std::fs::create_dir_all(dest)?;
    let mut archive = unrar::Archive::new(path)
        .open_for_processing()
        .map_err(|e| AppError::Archive(format!("cannot open RAR archive: {e}")))?;
    loop {
        let header = archive.read_header().map_err(|e| AppError::Archive(format!("damaged RAR archive: {e}")))?;
        let Some(header) = header else { break };
        let name = header.entry().filename.to_string_lossy().replace('\\', "/");
        archive = if header.entry().is_file() && keep_entry(&name) {
            let target = safe_join(dest, &name).ok_or_else(|| AppError::Archive(format!("unsafe entry name {name}")))?;
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let (data, next) = header.read().map_err(|e| AppError::Archive(format!("cannot read {name}: {e}")))?;
            std::fs::write(&target, data)?;
            next
        } else {
            header.skip().map_err(|e| AppError::Archive(format!("damaged RAR archive: {e}")))?
        };
    }
    Ok(())
}

/// Join an archive entry name onto `base`, refusing absolute paths and `..`.
pub fn safe_join(base: &Path, entry: &str) -> Option<PathBuf> {
    let mut out = base.to_path_buf();
    for part in entry.split(['/', '\\']) {
        match part {
            "" | "." => continue,
            ".." => return None,
            p if p.contains(':') => return None,
            p => out.push(p),
        }
    }
    Some(out)
}

/// Read `ComicInfo.xml` from a ZIP archive, if present.
pub fn read_comic_info(path: &Path) -> Option<String> {
    if detect(path).ok()? != ArchiveKind::Zip {
        return None;
    }
    let mut zip = zip::ZipArchive::new(BufReader::new(File::open(path).ok()?)).ok()?;
    let name = zip
        .file_names()
        .filter_map(|n| n.ok())
        .find(|n| n.eq_ignore_ascii_case("comicinfo.xml"))?
        .to_string();
    let mut f = zip.by_name(&name).ok()?;
    let mut s = String::new();
    f.read_to_string(&mut s).ok()?;
    Some(s)
}

/// Very small XML helper for the flat ComicInfo schema.
pub fn xml_tag(xml: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find(&close)? + start;
    let raw = xml[start..end].trim();
    if raw.is_empty() {
        return None;
    }
    Some(
        raw.replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&amp;", "&"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_join_blocks_traversal() {
        let base = Path::new(r"C:\cache");
        assert!(safe_join(base, "../evil.jpg").is_none());
        assert!(safe_join(base, "C:/Windows/x.jpg").is_none());
        assert_eq!(safe_join(base, "a/b.jpg").unwrap(), Path::new(r"C:\cache\a\b.jpg"));
    }

    #[test]
    fn comic_info_tags() {
        let xml = "<ComicInfo><Series>Tom &amp; Jerry</Series><Number>3</Number></ComicInfo>";
        assert_eq!(xml_tag(xml, "Series").as_deref(), Some("Tom & Jerry"));
        assert_eq!(xml_tag(xml, "Number").as_deref(), Some("3"));
        assert_eq!(xml_tag(xml, "Summary"), None);
    }
}
