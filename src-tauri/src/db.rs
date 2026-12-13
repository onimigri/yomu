//! SQLite persistence. One connection behind a mutex, WAL mode; every query
//! here is short, so callers can use it from async code directly.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::Value;

use crate::error::{AppError, AppResult};
use crate::net::now_ms;
use crate::sources::{ExternalLink, SChapter, SManga};

const MIGRATIONS: &[&str] = &[
    // v1
    r#"
    CREATE TABLE manga (
      id INTEGER PRIMARY KEY,
      source_id TEXT NOT NULL,
      key TEXT NOT NULL,
      title TEXT NOT NULL,
      cover_url TEXT,
      alt_titles TEXT NOT NULL DEFAULT '[]',
      description TEXT,
      authors TEXT NOT NULL DEFAULT '[]',
      artists TEXT NOT NULL DEFAULT '[]',
      genres TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'unknown',
      url TEXT,
      content_rating TEXT,
      links TEXT NOT NULL DEFAULT '[]',
      anilist_id INTEGER,
      year INTEGER,
      original_language TEXT,
      in_library INTEGER NOT NULL DEFAULT 0,
      added_at INTEGER,
      last_read_at INTEGER,
      details_fetched_at INTEGER,
      chapters_fetched_at INTEGER,
      reader_settings TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(source_id, key)
    );
    CREATE INDEX idx_manga_library ON manga(in_library);

    CREATE TABLE chapter (
      id INTEGER PRIMARY KEY,
      manga_id INTEGER NOT NULL REFERENCES manga(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      name TEXT NOT NULL,
      number REAL,
      volume TEXT,
      title TEXT,
      scanlator TEXT,
      language TEXT,
      uploaded_at INTEGER,
      page_count INTEGER,
      external_url TEXT,
      read INTEGER NOT NULL DEFAULT 0,
      bookmark INTEGER NOT NULL DEFAULT 0,
      last_page INTEGER NOT NULL DEFAULT 0,
      source_order INTEGER NOT NULL DEFAULT 0,
      fetched_at INTEGER NOT NULL,
      is_new INTEGER NOT NULL DEFAULT 0,
      discovered INTEGER NOT NULL DEFAULT 0,
      UNIQUE(manga_id, key)
    );
    CREATE INDEX idx_chapter_manga ON chapter(manga_id, source_order);
    CREATE INDEX idx_chapter_discovered ON chapter(discovered, fetched_at);

    CREATE TABLE category (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE manga_category (
      manga_id INTEGER NOT NULL REFERENCES manga(id) ON DELETE CASCADE,
      category_id INTEGER NOT NULL REFERENCES category(id) ON DELETE CASCADE,
      PRIMARY KEY (manga_id, category_id)
    );

    CREATE TABLE history (
      chapter_id INTEGER PRIMARY KEY REFERENCES chapter(id) ON DELETE CASCADE,
      manga_id INTEGER NOT NULL REFERENCES manga(id) ON DELETE CASCADE,
      read_at INTEGER NOT NULL,
      page INTEGER NOT NULL DEFAULT 0,
      page_count INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX idx_history_manga ON history(manga_id, read_at);
    CREATE INDEX idx_history_time ON history(read_at);

    CREATE TABLE download (
      id INTEGER PRIMARY KEY,
      chapter_id INTEGER NOT NULL UNIQUE REFERENCES chapter(id) ON DELETE CASCADE,
      manga_id INTEGER NOT NULL REFERENCES manga(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      progress INTEGER NOT NULL DEFAULT 0,
      total INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      path TEXT,
      created_at INTEGER NOT NULL,
      completed_at INTEGER
    );
    CREATE INDEX idx_download_manga ON download(manga_id);
    CREATE INDEX idx_download_status ON download(status, created_at);

    CREATE TABLE source_settings (
      source_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      config TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    "#,
];

pub struct Db {
    conn: Mutex<Connection>,
}

impl Db {
    pub fn open(path: &Path) -> AppResult<Self> {
        let conn = Connection::open(path)?;
        Self::init(conn)
    }

    #[cfg(test)]
    pub fn memory() -> AppResult<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(mut conn: Connection) -> AppResult<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "temp_store", "MEMORY")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version as usize) {
            let tx = conn.transaction()?;
            tx.execute_batch(sql)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)?;
            tx.commit()?;
        }
        Ok(Self { conn: Mutex::new(conn) })
    }

    pub fn call<T>(&self, f: impl FnOnce(&mut Connection) -> AppResult<T>) -> AppResult<T> {
        let mut c = self.conn.lock().map_err(|_| AppError::msg("database lock poisoned"))?;
        f(&mut c)
    }
}

// ---------------------------------------------------------------------------
// Row types sent to the frontend
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MangaRow {
    pub id: i64,
    pub source_id: String,
    pub key: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub alt_titles: Vec<String>,
    pub description: Option<String>,
    pub authors: Vec<String>,
    pub artists: Vec<String>,
    pub genres: Vec<String>,
    pub status: String,
    pub url: Option<String>,
    pub content_rating: Option<String>,
    pub links: Vec<ExternalLink>,
    pub anilist_id: Option<i64>,
    pub year: Option<i64>,
    pub original_language: Option<String>,
    pub in_library: bool,
    pub added_at: Option<i64>,
    pub last_read_at: Option<i64>,
    pub details_fetched_at: Option<i64>,
    pub chapters_fetched_at: Option<i64>,
    pub reader_settings: Option<Value>,
    pub categories: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRow {
    pub id: i64,
    pub manga_id: i64,
    pub key: String,
    pub name: String,
    pub number: Option<f64>,
    pub volume: Option<String>,
    pub title: Option<String>,
    pub scanlator: Option<String>,
    pub language: Option<String>,
    pub uploaded_at: Option<i64>,
    pub page_count: Option<i64>,
    pub external_url: Option<String>,
    pub read: bool,
    pub bookmark: bool,
    pub last_page: i64,
    pub source_order: i64,
    pub fetched_at: i64,
    pub is_new: bool,
    pub download_status: Option<String>,
    pub download_progress: Option<i64>,
    pub download_total: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryItem {
    pub id: i64,
    pub source_id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub status: String,
    pub authors: Vec<String>,
    pub added_at: Option<i64>,
    pub last_read_at: Option<i64>,
    pub unread: i64,
    pub total: i64,
    pub downloaded: i64,
    pub new_count: i64,
    pub latest_upload: Option<i64>,
    pub chapters_fetched_at: Option<i64>,
    pub categories: Vec<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Category {
    pub id: i64,
    pub name: String,
    pub sort: i64,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub chapter_id: i64,
    pub manga_id: i64,
    pub read_at: i64,
    pub page: i64,
    pub page_count: i64,
    pub chapter_name: String,
    pub chapter_number: Option<f64>,
    pub chapter_read: bool,
    pub manga_title: String,
    pub cover_url: Option<String>,
    pub source_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContinueItem {
    pub manga_id: i64,
    pub manga_title: String,
    pub cover_url: Option<String>,
    pub source_id: String,
    pub chapter_id: i64,
    pub chapter_name: String,
    pub page: i64,
    pub page_count: i64,
    pub read_at: i64,
    /// True when the last chapter was finished and `chapter_id` is the next one.
    pub up_next: bool,
    pub unread: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateEntry {
    pub chapter_id: i64,
    pub manga_id: i64,
    pub chapter_name: String,
    pub scanlator: Option<String>,
    pub fetched_at: i64,
    pub uploaded_at: Option<i64>,
    pub read: bool,
    pub is_new: bool,
    pub last_page: i64,
    pub manga_title: String,
    pub cover_url: Option<String>,
    pub source_id: String,
    pub download_status: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadRow {
    pub id: i64,
    pub chapter_id: i64,
    pub manga_id: i64,
    pub status: String,
    pub progress: i64,
    pub total: i64,
    pub error: Option<String>,
    pub path: Option<String>,
    pub created_at: i64,
    pub completed_at: Option<i64>,
    pub chapter_name: String,
    pub manga_title: String,
    pub cover_url: Option<String>,
    pub source_id: String,
}

fn json_vec<T: serde::de::DeserializeOwned>(s: Option<String>) -> Vec<T> {
    s.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

fn to_json<T: Serialize>(v: &T) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "[]".into())
}

const MANGA_COLS: &str = "m.id, m.source_id, m.key, m.title, m.cover_url, m.alt_titles, m.description, m.authors, m.artists, m.genres, m.status, m.url, m.content_rating, m.links, m.anilist_id, m.year, m.original_language, m.in_library, m.added_at, m.last_read_at, m.details_fetched_at, m.chapters_fetched_at, m.reader_settings";

fn manga_from_row(r: &Row) -> rusqlite::Result<MangaRow> {
    Ok(MangaRow {
        id: r.get(0)?,
        source_id: r.get(1)?,
        key: r.get(2)?,
        title: r.get(3)?,
        cover_url: r.get(4)?,
        alt_titles: json_vec(r.get(5)?),
        description: r.get(6)?,
        authors: json_vec(r.get(7)?),
        artists: json_vec(r.get(8)?),
        genres: json_vec(r.get(9)?),
        status: r.get(10)?,
        url: r.get(11)?,
        content_rating: r.get(12)?,
        links: json_vec(r.get(13)?),
        anilist_id: r.get(14)?,
        year: r.get(15)?,
        original_language: r.get(16)?,
        in_library: r.get::<_, i64>(17)? != 0,
        added_at: r.get(18)?,
        last_read_at: r.get(19)?,
        details_fetched_at: r.get(20)?,
        chapters_fetched_at: r.get(21)?,
        reader_settings: r.get::<_, Option<String>>(22)?.and_then(|s| serde_json::from_str(&s).ok()),
        categories: vec![],
    })
}

const CHAPTER_COLS: &str = "c.id, c.manga_id, c.key, c.name, c.number, c.volume, c.title, c.scanlator, c.language, c.uploaded_at, c.page_count, c.external_url, c.read, c.bookmark, c.last_page, c.source_order, c.fetched_at, c.is_new, d.status, d.progress, d.total";

fn chapter_from_row(r: &Row) -> rusqlite::Result<ChapterRow> {
    Ok(ChapterRow {
        id: r.get(0)?,
        manga_id: r.get(1)?,
        key: r.get(2)?,
        name: r.get(3)?,
        number: r.get(4)?,
        volume: r.get(5)?,
        title: r.get(6)?,
        scanlator: r.get(7)?,
        language: r.get(8)?,
        uploaded_at: r.get(9)?,
        page_count: r.get(10)?,
        external_url: r.get(11)?,
        read: r.get::<_, i64>(12)? != 0,
        bookmark: r.get::<_, i64>(13)? != 0,
        last_page: r.get(14)?,
        source_order: r.get(15)?,
        fetched_at: r.get(16)?,
        is_new: r.get::<_, i64>(17)? != 0,
        download_status: r.get(18)?,
        download_progress: r.get(19)?,
        download_total: r.get(20)?,
    })
}

// ---------------------------------------------------------------------------
// Manga
// ---------------------------------------------------------------------------

/// Insert or refresh a manga seen while browsing. Only the title and cover
/// are refreshed so full details fetched earlier are kept.
pub fn upsert_browse_manga(c: &Connection, source_id: &str, m: &SManga) -> AppResult<i64> {
    let id: i64 = c.query_row(
        "INSERT INTO manga (source_id, key, title, cover_url, status, genres, authors, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(source_id, key) DO UPDATE SET
           title = excluded.title,
           cover_url = COALESCE(excluded.cover_url, manga.cover_url)
         RETURNING id",
        params![source_id, m.key, m.title, m.cover_url, m.status, to_json(&m.genres), to_json(&m.authors), now_ms()],
        |r| r.get(0),
    )?;
    Ok(id)
}

pub fn update_manga_details(c: &Connection, id: i64, m: &SManga) -> AppResult<()> {
    c.execute(
        "UPDATE manga SET title=?2, cover_url=COALESCE(?3, cover_url), alt_titles=?4, description=?5, authors=?6, artists=?7,
           genres=?8, status=?9, url=?10, content_rating=?11, links=?12, anilist_id=COALESCE(?13, anilist_id), year=?14,
           original_language=?15, details_fetched_at=?16
         WHERE id=?1",
        params![
            id,
            m.title,
            m.cover_url,
            to_json(&m.alt_titles),
            m.description,
            to_json(&m.authors),
            to_json(&m.artists),
            to_json(&m.genres),
            m.status,
            m.url,
            m.content_rating,
            to_json(&m.links),
            m.anilist_id,
            m.year,
            m.original_language,
            now_ms()
        ],
    )?;
    Ok(())
}

pub fn get_manga(c: &Connection, id: i64) -> AppResult<MangaRow> {
    let mut m = c
        .query_row(&format!("SELECT {MANGA_COLS} FROM manga m WHERE m.id=?1"), [id], manga_from_row)
        .optional()?
        .ok_or_else(|| AppError::NotFound(format!("manga {id}")))?;
    let mut stmt = c.prepare_cached("SELECT category_id FROM manga_category WHERE manga_id=?1")?;
    m.categories = stmt.query_map([id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    Ok(m)
}


pub fn library_flags(c: &Connection, ids: &[i64]) -> AppResult<HashSet<i64>> {
    let mut stmt = c.prepare_cached("SELECT in_library FROM manga WHERE id=?1")?;
    let mut out = HashSet::new();
    for id in ids {
        let lib: Option<i64> = stmt.query_row([id], |r| r.get(0)).optional()?;
        if lib == Some(1) {
            out.insert(*id);
        }
    }
    Ok(out)
}

pub fn set_in_library(c: &Connection, id: i64, on: bool) -> AppResult<()> {
    if on {
        c.execute("UPDATE manga SET in_library=1, added_at=COALESCE(added_at, ?2) WHERE id=?1", params![id, now_ms()])?;
    } else {
        c.execute("UPDATE manga SET in_library=0, added_at=NULL WHERE id=?1", [id])?;
        c.execute("DELETE FROM manga_category WHERE manga_id=?1", [id])?;
    }
    Ok(())
}

pub fn set_reader_settings(c: &Connection, id: i64, v: Option<&Value>) -> AppResult<()> {
    c.execute("UPDATE manga SET reader_settings=?2 WHERE id=?1", params![id, v.map(|v| v.to_string())])?;
    Ok(())
}

pub fn library(c: &Connection) -> AppResult<Vec<LibraryItem>> {
    let mut cats: HashMap<i64, Vec<i64>> = HashMap::new();
    {
        let mut stmt = c.prepare("SELECT manga_id, category_id FROM manga_category")?;
        for row in stmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? {
            let (m, cat) = row?;
            cats.entry(m).or_default().push(cat);
        }
    }
    let mut stmt = c.prepare(
        "SELECT m.id, m.source_id, m.title, m.cover_url, m.status, m.authors, m.added_at, m.last_read_at, m.chapters_fetched_at,
           COALESCE(s.unread, 0), COALESCE(s.total, 0), COALESCE(s.new_count, 0), s.latest,
           (SELECT COUNT(*) FROM download d WHERE d.manga_id = m.id AND d.status = 'done')
         FROM manga m
         LEFT JOIN (
           SELECT manga_id, SUM(read = 0) AS unread, COUNT(*) AS total, SUM(is_new) AS new_count, MAX(uploaded_at) AS latest
           FROM chapter GROUP BY manga_id
         ) s ON s.manga_id = m.id
         WHERE m.in_library = 1",
    )?;
    let rows = stmt.query_map([], |r| {
        let id: i64 = r.get(0)?;
        Ok(LibraryItem {
            id,
            source_id: r.get(1)?,
            title: r.get(2)?,
            cover_url: r.get(3)?,
            status: r.get(4)?,
            authors: json_vec(r.get(5)?),
            added_at: r.get(6)?,
            last_read_at: r.get(7)?,
            chapters_fetched_at: r.get(8)?,
            unread: r.get(9)?,
            total: r.get(10)?,
            new_count: r.get(11)?,
            latest_upload: r.get(12)?,
            downloaded: r.get(13)?,
            categories: vec![],
        })
    })?;
    let mut out: Vec<LibraryItem> = rows.collect::<Result<_, _>>()?;
    for item in &mut out {
        item.categories = cats.remove(&item.id).unwrap_or_default();
    }
    Ok(out)
}

pub fn library_ids(c: &Connection, category: Option<i64>) -> AppResult<Vec<(i64, String, String, String)>> {
    let sql = match category {
        Some(_) => "SELECT m.id, m.source_id, m.key, m.title FROM manga m JOIN manga_category mc ON mc.manga_id = m.id WHERE m.in_library = 1 AND mc.category_id = ?1",
        None => "SELECT m.id, m.source_id, m.key, m.title FROM manga m WHERE m.in_library = 1 AND ?1 IS NULL",
    };
    let mut stmt = c.prepare(sql)?;
    let rows = stmt.query_map([category], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Move a library entry to another source: categories, library flag and
/// read progress (matched by chapter number) are carried over.
pub fn migrate(c: &mut Connection, from: i64, to: i64, keep_old: bool) -> AppResult<()> {
    let tx = c.transaction()?;
    tx.execute("UPDATE manga SET in_library=1, added_at=COALESCE((SELECT added_at FROM manga WHERE id=?1), ?3) WHERE id=?2", params![from, to, now_ms()])?;
    tx.execute("INSERT OR IGNORE INTO manga_category (manga_id, category_id) SELECT ?2, category_id FROM manga_category WHERE manga_id=?1", params![from, to])?;
    // Chapters read in the old entry are read in the new one.
    tx.execute(
        "UPDATE chapter SET read=1 WHERE manga_id=?2 AND number IS NOT NULL AND number IN
           (SELECT number FROM chapter WHERE manga_id=?1 AND read=1 AND number IS NOT NULL)",
        params![from, to],
    )?;
    if !keep_old {
        tx.execute("UPDATE manga SET in_library=0, added_at=NULL WHERE id=?1", [from])?;
        tx.execute("DELETE FROM manga_category WHERE manga_id=?1", [from])?;
    }
    tx.commit()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Chapters
// ---------------------------------------------------------------------------

/// Store the chapter list from a source. Returns ids of chapters that were
/// not known before. `mark_new` flags them for the updates feed.
pub fn sync_chapters(c: &mut Connection, manga_id: i64, list: &[SChapter], mark_new: bool) -> AppResult<Vec<i64>> {
    let tx = c.transaction()?;
    let now = now_ms();
    let mut existing: HashMap<String, (i64, bool, Option<f64>)> = HashMap::new();
    {
        let mut stmt = tx.prepare("SELECT id, key, read, number FROM chapter WHERE manga_id=?1")?;
        for row in stmt.query_map([manga_id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)? != 0, r.get::<_, Option<f64>>(3)?)))? {
            let (id, key, read, number) = row?;
            existing.insert(key, (id, read, number));
        }
    }
    let had_chapters = !existing.is_empty();
    let read_numbers: HashSet<u64> = existing.values().filter(|(_, read, n)| *read && n.is_some()).map(|(_, _, n)| n.unwrap().to_bits()).collect();
    let downloaded: HashSet<i64> = {
        let mut stmt = tx.prepare("SELECT chapter_id FROM download WHERE manga_id=?1 AND status='done'")?;
        let rows = stmt.query_map([manga_id], |r| r.get(0))?;
        rows.collect::<Result<_, _>>()?
    };

    let mut new_ids = Vec::new();
    let mut seen = HashSet::new();
    {
        let mut update = tx.prepare(
            "UPDATE chapter SET name=?2, number=?3, volume=?4, title=?5, scanlator=?6, language=?7, uploaded_at=?8,
               page_count=COALESCE(?9, page_count), external_url=?10, source_order=?11 WHERE id=?1",
        )?;
        let mut insert = tx.prepare(
            "INSERT INTO chapter (manga_id, key, name, number, volume, title, scanlator, language, uploaded_at, page_count,
               external_url, source_order, fetched_at, is_new, discovered, read)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?14, ?15)",
        )?;
        for (i, ch) in list.iter().enumerate() {
            if !seen.insert(ch.key.clone()) {
                continue;
            }
            if let Some((id, _, _)) = existing.get(&ch.key) {
                update.execute(params![
                    id, ch.name, ch.number, ch.volume, ch.title, ch.scanlator, ch.language, ch.uploaded_at, ch.page_count, ch.external_url, i as i64
                ])?;
            } else {
                let flagged = mark_new && had_chapters;
                let was_read = ch.number.map(|n| read_numbers.contains(&n.to_bits())).unwrap_or(false);
                insert.execute(params![
                    manga_id,
                    ch.key,
                    ch.name,
                    ch.number,
                    ch.volume,
                    ch.title,
                    ch.scanlator,
                    ch.language,
                    ch.uploaded_at,
                    ch.page_count,
                    ch.external_url,
                    i as i64,
                    now,
                    (flagged && !was_read) as i64,
                    was_read as i64
                ])?;
                new_ids.push(tx.last_insert_rowid());
            }
        }
    }
    // Chapters the source no longer lists are removed unless downloaded.
    for (key, (id, _, _)) in &existing {
        if !seen.contains(key) && !downloaded.contains(id) {
            tx.execute("DELETE FROM chapter WHERE id=?1", [id])?;
        }
    }
    tx.execute("UPDATE manga SET chapters_fetched_at=?2 WHERE id=?1", params![manga_id, now])?;
    tx.commit()?;
    Ok(new_ids)
}

pub fn chapters(c: &Connection, manga_id: i64) -> AppResult<Vec<ChapterRow>> {
    let mut stmt = c.prepare_cached(&format!(
        "SELECT {CHAPTER_COLS} FROM chapter c LEFT JOIN download d ON d.chapter_id = c.id WHERE c.manga_id=?1 ORDER BY c.source_order ASC"
    ))?;
    let rows = stmt.query_map([manga_id], chapter_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn chapter(c: &Connection, id: i64) -> AppResult<ChapterRow> {
    c.query_row(
        &format!("SELECT {CHAPTER_COLS} FROM chapter c LEFT JOIN download d ON d.chapter_id = c.id WHERE c.id=?1"),
        [id],
        chapter_from_row,
    )
    .optional()?
    .ok_or_else(|| AppError::NotFound(format!("chapter {id}")))
}

pub fn set_read(c: &mut Connection, ids: &[i64], read: bool) -> AppResult<()> {
    let tx = c.transaction()?;
    for id in ids {
        if read {
            tx.execute("UPDATE chapter SET read=1, is_new=0 WHERE id=?1", [id])?;
        } else {
            tx.execute("UPDATE chapter SET read=0, last_page=0 WHERE id=?1", [id])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub fn mark_previous_read(c: &Connection, chapter_id: i64) -> AppResult<()> {
    c.execute(
        "UPDATE chapter SET read=1, is_new=0 WHERE manga_id=(SELECT manga_id FROM chapter WHERE id=?1)
           AND source_order > (SELECT source_order FROM chapter WHERE id=?1)",
        [chapter_id],
    )?;
    Ok(())
}

pub fn set_bookmark(c: &mut Connection, ids: &[i64], on: bool) -> AppResult<()> {
    let tx = c.transaction()?;
    for id in ids {
        tx.execute("UPDATE chapter SET bookmark=?2 WHERE id=?1", params![id, on as i64])?;
    }
    tx.commit()?;
    Ok(())
}

pub fn save_progress(c: &mut Connection, chapter_id: i64, page: i64, page_count: i64, finished: bool) -> AppResult<()> {
    let tx = c.transaction()?;
    let now = now_ms();
    let manga_id: i64 = tx.query_row("SELECT manga_id FROM chapter WHERE id=?1", [chapter_id], |r| r.get(0))?;
    tx.execute(
        "UPDATE chapter SET last_page=?2, page_count=CASE WHEN ?3 > 0 THEN ?3 ELSE page_count END,
           read = CASE WHEN ?4 THEN 1 ELSE read END, is_new=0 WHERE id=?1",
        params![chapter_id, page, page_count, finished],
    )?;
    tx.execute(
        "INSERT INTO history (chapter_id, manga_id, read_at, page, page_count) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(chapter_id) DO UPDATE SET read_at=excluded.read_at, page=excluded.page, page_count=excluded.page_count",
        params![chapter_id, manga_id, now, page, page_count],
    )?;
    tx.execute("UPDATE manga SET last_read_at=?2 WHERE id=?1", params![manga_id, now])?;
    tx.commit()?;
    Ok(())
}

pub fn clear_new(c: &Connection, manga_id: Option<i64>) -> AppResult<()> {
    match manga_id {
        Some(id) => c.execute("UPDATE chapter SET is_new=0 WHERE manga_id=?1 AND is_new=1", [id])?,
        None => c.execute("UPDATE chapter SET is_new=0 WHERE is_new=1", [])?,
    };
    Ok(())
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

pub fn categories(c: &Connection) -> AppResult<Vec<Category>> {
    let mut stmt = c.prepare(
        "SELECT cat.id, cat.name, cat.sort,
           (SELECT COUNT(*) FROM manga_category mc JOIN manga m ON m.id = mc.manga_id WHERE mc.category_id = cat.id AND m.in_library = 1)
         FROM category cat ORDER BY cat.sort, cat.id",
    )?;
    let rows = stmt.query_map([], |r| Ok(Category { id: r.get(0)?, name: r.get(1)?, sort: r.get(2)?, count: r.get(3)? }))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn create_category(c: &Connection, name: &str) -> AppResult<i64> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("Category name cannot be empty"));
    }
    let exists: Option<i64> = c.query_row("SELECT id FROM category WHERE name = ?1 COLLATE NOCASE", [name], |r| r.get(0)).optional()?;
    if exists.is_some() {
        return Err(AppError::msg(format!("A category named \"{name}\" already exists")));
    }
    c.execute("INSERT INTO category (name, sort) VALUES (?1, (SELECT COALESCE(MAX(sort), 0) + 1 FROM category))", [name])?;
    Ok(c.last_insert_rowid())
}

pub fn rename_category(c: &Connection, id: i64, name: &str) -> AppResult<()> {
    let name = name.trim();
    if name.is_empty() {
        return Err(AppError::msg("Category name cannot be empty"));
    }
    c.execute("UPDATE category SET name=?2 WHERE id=?1", params![id, name])?;
    Ok(())
}

pub fn delete_category(c: &Connection, id: i64) -> AppResult<()> {
    c.execute("DELETE FROM category WHERE id=?1", [id])?;
    Ok(())
}

pub fn reorder_categories(c: &mut Connection, ids: &[i64]) -> AppResult<()> {
    let tx = c.transaction()?;
    for (i, id) in ids.iter().enumerate() {
        tx.execute("UPDATE category SET sort=?2 WHERE id=?1", params![id, i as i64])?;
    }
    tx.commit()?;
    Ok(())
}

pub fn set_manga_categories(c: &mut Connection, manga_ids: &[i64], category_ids: &[i64]) -> AppResult<()> {
    let tx = c.transaction()?;
    for m in manga_ids {
        tx.execute("DELETE FROM manga_category WHERE manga_id=?1", [m])?;
        for cat in category_ids {
            tx.execute("INSERT OR IGNORE INTO manga_category (manga_id, category_id) VALUES (?1, ?2)", params![m, cat])?;
        }
    }
    tx.commit()?;
    Ok(())
}

// ---------------------------------------------------------------------------
// History, continue reading, updates
// ---------------------------------------------------------------------------

pub fn history(c: &Connection, limit: i64, offset: i64, query: &str) -> AppResult<Vec<HistoryEntry>> {
    let mut stmt = c.prepare(
        "SELECT h.chapter_id, h.manga_id, h.read_at, h.page, h.page_count, ch.name, ch.number, ch.read, m.title, m.cover_url, m.source_id
         FROM history h
         JOIN chapter ch ON ch.id = h.chapter_id
         JOIN manga m ON m.id = h.manga_id
         WHERE h.read_at = (SELECT MAX(h2.read_at) FROM history h2 WHERE h2.manga_id = h.manga_id)
           AND (?3 = '' OR m.title LIKE '%' || ?3 || '%')
         ORDER BY h.read_at DESC LIMIT ?1 OFFSET ?2",
    )?;
    let rows = stmt.query_map(params![limit, offset, query.trim()], |r| {
        Ok(HistoryEntry {
            chapter_id: r.get(0)?,
            manga_id: r.get(1)?,
            read_at: r.get(2)?,
            page: r.get(3)?,
            page_count: r.get(4)?,
            chapter_name: r.get(5)?,
            chapter_number: r.get(6)?,
            chapter_read: r.get::<_, i64>(7)? != 0,
            manga_title: r.get(8)?,
            cover_url: r.get(9)?,
            source_id: r.get(10)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn delete_history_for_manga(c: &Connection, manga_id: i64) -> AppResult<()> {
    c.execute("DELETE FROM history WHERE manga_id=?1", [manga_id])?;
    c.execute("UPDATE manga SET last_read_at=NULL WHERE id=?1", [manga_id])?;
    Ok(())
}

pub fn clear_history(c: &Connection) -> AppResult<()> {
    c.execute("DELETE FROM history", [])?;
    c.execute("UPDATE manga SET last_read_at=NULL", [])?;
    Ok(())
}

/// Next chapter in reading order (older to newer) after `chapter_id`.
/// Prefers the next distinct chapter number and the same scanlator.
pub fn adjacent_chapter(c: &Connection, chapter_id: i64, forward: bool) -> AppResult<Option<i64>> {
    let cur = chapter(c, chapter_id)?;
    let list = chapters(c, cur.manga_id)?;
    // Reading order: oldest first.
    let mut ordered: Vec<&ChapterRow> = list.iter().rev().collect();
    if !forward {
        ordered.reverse();
    }
    let pos = ordered.iter().position(|ch| ch.id == chapter_id).unwrap_or(0);
    let rest = &ordered[pos + 1..];
    if let Some(n) = cur.number {
        let candidates: Vec<&&ChapterRow> = rest
            .iter()
            .filter(|ch| ch.number.map(|x| if forward { x > n } else { x < n }).unwrap_or(false))
            .collect();
        if let Some(first) = candidates.first() {
            let target = first.number;
            let same_number: Vec<&&&ChapterRow> = candidates.iter().filter(|ch| ch.number == target).collect();
            if let Some(same_group) = same_number.iter().find(|ch| ch.scanlator.is_some() && ch.scanlator == cur.scanlator) {
                return Ok(Some(same_group.id));
            }
            return Ok(Some(first.id));
        }
        // Unnumbered chapters after this one keep their source position.
        return Ok(rest.iter().find(|ch| ch.number.is_none()).map(|ch| ch.id));
    }
    Ok(rest.first().map(|ch| ch.id))
}

pub fn continue_reading(c: &Connection, limit: i64) -> AppResult<Vec<ContinueItem>> {
    let entries = history(c, limit, 0, "")?;
    let mut out = Vec::new();
    for e in entries {
        let unread: i64 = c.query_row("SELECT COUNT(*) FROM chapter WHERE manga_id=?1 AND read=0", [e.manga_id], |r| r.get(0))?;
        let finished = e.chapter_read && (e.page_count == 0 || e.page + 1 >= e.page_count);
        if finished {
            // Find the next chapter to read; skip manga that are fully caught up.
            if let Some(next_id) = adjacent_chapter(c, e.chapter_id, true)? {
                let next = chapter(c, next_id)?;
                if next.read {
                    continue;
                }
                out.push(ContinueItem {
                    manga_id: e.manga_id,
                    manga_title: e.manga_title,
                    cover_url: e.cover_url,
                    source_id: e.source_id,
                    chapter_id: next.id,
                    chapter_name: next.name,
                    page: next.last_page,
                    page_count: next.page_count.unwrap_or(0),
                    read_at: e.read_at,
                    up_next: true,
                    unread,
                });
            }
        } else {
            out.push(ContinueItem {
                manga_id: e.manga_id,
                manga_title: e.manga_title,
                cover_url: e.cover_url,
                source_id: e.source_id,
                chapter_id: e.chapter_id,
                chapter_name: e.chapter_name,
                page: e.page,
                page_count: e.page_count,
                read_at: e.read_at,
                up_next: false,
                unread,
            });
        }
    }
    Ok(out)
}

pub fn updates(c: &Connection, limit: i64) -> AppResult<Vec<UpdateEntry>> {
    let mut stmt = c.prepare(
        "SELECT ch.id, ch.manga_id, ch.name, ch.scanlator, ch.fetched_at, ch.uploaded_at, ch.read, ch.is_new, ch.last_page,
           m.title, m.cover_url, m.source_id, d.status
         FROM chapter ch
         JOIN manga m ON m.id = ch.manga_id
         LEFT JOIN download d ON d.chapter_id = ch.id
         WHERE ch.discovered = 1 AND m.in_library = 1
         ORDER BY ch.fetched_at DESC, ch.source_order ASC LIMIT ?1",
    )?;
    let rows = stmt.query_map([limit], |r| {
        Ok(UpdateEntry {
            chapter_id: r.get(0)?,
            manga_id: r.get(1)?,
            chapter_name: r.get(2)?,
            scanlator: r.get(3)?,
            fetched_at: r.get(4)?,
            uploaded_at: r.get(5)?,
            read: r.get::<_, i64>(6)? != 0,
            is_new: r.get::<_, i64>(7)? != 0,
            last_page: r.get(8)?,
            manga_title: r.get(9)?,
            cover_url: r.get(10)?,
            source_id: r.get(11)?,
            download_status: r.get(12)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

pub fn enqueue_download(c: &Connection, chapter_id: i64) -> AppResult<bool> {
    let manga_id: i64 = c.query_row("SELECT manga_id FROM chapter WHERE id=?1", [chapter_id], |r| r.get(0))?;
    let changed = c.execute(
        "INSERT INTO download (chapter_id, manga_id, status, created_at) VALUES (?1, ?2, 'queued', ?3)
         ON CONFLICT(chapter_id) DO UPDATE SET status='queued', error=NULL, progress=0, created_at=excluded.created_at
           WHERE download.status IN ('error', 'paused')",
        params![chapter_id, manga_id, now_ms()],
    )?;
    Ok(changed > 0)
}

const DOWNLOAD_SELECT: &str = "SELECT d.id, d.chapter_id, d.manga_id, d.status, d.progress, d.total, d.error, d.path, d.created_at, d.completed_at,
       ch.name, m.title, m.cover_url, m.source_id
     FROM download d JOIN chapter ch ON ch.id = d.chapter_id JOIN manga m ON m.id = d.manga_id";

fn download_from_row(r: &Row) -> rusqlite::Result<DownloadRow> {
    Ok(DownloadRow {
        id: r.get(0)?,
        chapter_id: r.get(1)?,
        manga_id: r.get(2)?,
        status: r.get(3)?,
        progress: r.get(4)?,
        total: r.get(5)?,
        error: r.get(6)?,
        path: r.get(7)?,
        created_at: r.get(8)?,
        completed_at: r.get(9)?,
        chapter_name: r.get(10)?,
        manga_title: r.get(11)?,
        cover_url: r.get(12)?,
        source_id: r.get(13)?,
    })
}

pub fn downloads(c: &Connection) -> AppResult<Vec<DownloadRow>> {
    let mut stmt = c.prepare(&format!(
        "{DOWNLOAD_SELECT} ORDER BY CASE d.status WHEN 'downloading' THEN 0 WHEN 'queued' THEN 1 WHEN 'paused' THEN 2 WHEN 'error' THEN 3 ELSE 4 END,
           CASE WHEN d.status = 'done' THEN -d.completed_at ELSE d.created_at END, ch.source_order DESC"
    ))?;
    let rows = stmt.query_map([], download_from_row)?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn next_queued_download(c: &Connection) -> AppResult<Option<DownloadRow>> {
    Ok(c
        .query_row(
            &format!("{DOWNLOAD_SELECT} WHERE d.status='queued' ORDER BY d.created_at, ch.source_order DESC LIMIT 1"),
            [],
            download_from_row,
        )
        .optional()?)
}

pub fn download_for_chapter(c: &Connection, chapter_id: i64) -> AppResult<Option<DownloadRow>> {
    Ok(c.query_row(&format!("{DOWNLOAD_SELECT} WHERE d.chapter_id=?1"), [chapter_id], download_from_row).optional()?)
}

pub fn update_download(c: &Connection, id: i64, status: &str, progress: i64, total: i64, error: Option<&str>, path: Option<&str>) -> AppResult<()> {
    let completed = if status == "done" { Some(now_ms()) } else { None };
    c.execute(
        "UPDATE download SET status=?2, progress=?3, total=?4, error=?5, path=COALESCE(?6, path), completed_at=COALESCE(?7, completed_at) WHERE id=?1",
        params![id, status, progress, total, error, path, completed],
    )?;
    Ok(())
}

pub fn delete_download(c: &Connection, chapter_id: i64) -> AppResult<Option<String>> {
    let path: Option<String> = c.query_row("SELECT path FROM download WHERE chapter_id=?1", [chapter_id], |r| r.get(0)).optional()?.flatten();
    c.execute("DELETE FROM download WHERE chapter_id=?1", [chapter_id])?;
    Ok(path)
}

/// Downloads interrupted by closing the app go back to the queue.
pub fn reset_interrupted_downloads(c: &Connection) -> AppResult<()> {
    c.execute("UPDATE download SET status='queued' WHERE status='downloading'", [])?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

pub fn source_settings(c: &Connection) -> AppResult<Vec<(String, bool, Value)>> {
    let mut stmt = c.prepare("SELECT source_id, enabled, config FROM source_settings")?;
    let rows = stmt.query_map([], |r| {
        let cfg: String = r.get(2)?;
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0, serde_json::from_str(&cfg).unwrap_or(Value::Null)))
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

pub fn save_source_settings(c: &Connection, id: &str, enabled: bool, config: &Value) -> AppResult<()> {
    c.execute(
        "INSERT INTO source_settings (source_id, enabled, config) VALUES (?1, ?2, ?3)
         ON CONFLICT(source_id) DO UPDATE SET enabled=excluded.enabled, config=excluded.config",
        params![id, enabled as i64, config.to_string()],
    )?;
    Ok(())
}

pub fn get_setting(c: &Connection, key: &str) -> AppResult<Option<Value>> {
    let s: Option<String> = c.query_row("SELECT value FROM settings WHERE key=?1", [key], |r| r.get(0)).optional()?;
    Ok(s.and_then(|s| serde_json::from_str(&s).ok()))
}

pub fn set_setting(c: &Connection, key: &str, v: &Value) -> AppResult<()> {
    c.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        params![key, v.to_string()],
    )?;
    Ok(())
}

/// Remove browsed-but-never-used manga so the database does not grow forever.
pub fn prune(c: &Connection) -> AppResult<usize> {
    let cutoff = now_ms() - 14 * 24 * 3600 * 1000;
    Ok(c.execute(
        "DELETE FROM manga WHERE in_library = 0 AND created_at < ?1
           AND NOT EXISTS (SELECT 1 FROM history h WHERE h.manga_id = manga.id)
           AND NOT EXISTS (SELECT 1 FROM download d WHERE d.manga_id = manga.id)",
        [cutoff],
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ch(key: &str, n: f64) -> SChapter {
        SChapter { key: key.into(), name: format!("Ch. {n}"), number: Some(n), ..Default::default() }
    }

    #[test]
    fn chapters_sync_progress_and_navigation() {
        let db = Db::memory().unwrap();
        db.call(|c| {
            let m = SManga { key: "k".into(), title: "T".into(), status: "ongoing".into(), ..Default::default() };
            let id = upsert_browse_manga(c, "src", &m)?;
            assert_eq!(upsert_browse_manga(c, "src", &m)?, id);
            set_in_library(c, id, true)?;

            // Newest first, as sources return them.
            let first = sync_chapters(c, id, &[ch("c3", 3.0), ch("c2", 2.0), ch("c1", 1.0)], true)?;
            assert_eq!(first.len(), 3);
            let list = chapters(c, id)?;
            assert!(list.iter().all(|c| !c.is_new), "initial fetch is not 'new'");
            let c1 = list.iter().find(|c| c.key == "c1").unwrap().id;
            let c2 = list.iter().find(|c| c.key == "c2").unwrap().id;

            save_progress(c, c1, 4, 20, false)?;
            let cont = continue_reading(c, 10)?;
            assert_eq!(cont[0].chapter_id, c1);
            assert_eq!(cont[0].page, 4);
            assert!(!cont[0].up_next);

            save_progress(c, c1, 19, 20, true)?;
            let cont = continue_reading(c, 10)?;
            assert_eq!(cont[0].chapter_id, c2, "resume moves to the next chapter");
            assert!(cont[0].up_next);

            assert_eq!(adjacent_chapter(c, c2, true)?, list.iter().find(|c| c.key == "c3").map(|c| c.id));
            assert_eq!(adjacent_chapter(c, c2, false)?, Some(c1));

            // A later update finds chapter 4: it is flagged as new.
            let new = sync_chapters(c, id, &[ch("c4", 4.0), ch("c3", 3.0), ch("c2", 2.0), ch("c1", 1.0)], true)?;
            assert_eq!(new.len(), 1);
            let lib = library(c)?;
            assert_eq!(lib[0].new_count, 1);
            assert_eq!(lib[0].unread, 3);
            assert_eq!(updates(c, 10)?.len(), 1);

            // Re-keyed chapter with the same number keeps its read state.
            sync_chapters(c, id, &[ch("c4", 4.0), ch("c3", 3.0), ch("c2", 2.0), ch("c1-v2", 1.0)], true)?;
            let list = chapters(c, id)?;
            assert!(list.iter().find(|c| c.key == "c1-v2").unwrap().read);

            let cat = create_category(c, "Reading")?;
            assert!(create_category(c, "reading").is_err());
            set_manga_categories(c, &[id], &[cat])?;
            assert_eq!(categories(c)?[0].count, 1);
            Ok(())
        })
        .unwrap();
    }
}
