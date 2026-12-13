//! MangaDex source, built on the documented public API
//! (https://api.mangadex.org/docs/). No authentication is used; only public
//! endpoints are called, with MangaDex's published rate limits respected:
//! ~5 requests/second globally and 40/minute for `/at-home/server`.

use std::sync::RwLock;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use regex::Regex;
use serde_json::{json, Value};

use super::*;
use crate::error::{AppError, AppResult};
use crate::net::{Http, RateLimiter};

pub const MANGADEX_ID: &str = "mangadex";
const API: &str = "https://api.mangadex.org";
const UPLOADS: &str = "https://uploads.mangadex.org";
const SITE: &str = "https://mangadex.org";
const PAGE_SIZE: u32 = 30;
const ALL_RATINGS: [&str; 4] = ["safe", "suggestive", "erotica", "pornographic"];

#[derive(Clone)]
struct Config {
    languages: Vec<String>,
    content_ratings: Vec<String>,
    data_saver: bool,
    cover_quality: String,
    prefer_english_titles: bool,
    report_at_home: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            languages: vec!["en".into()],
            content_ratings: vec!["safe".into(), "suggestive".into()],
            data_saver: false,
            cover_quality: "512".into(),
            prefer_english_titles: true,
            report_at_home: true,
        }
    }
}

pub struct MangaDex {
    http: Http,
    api: RateLimiter,
    at_home: RateLimiter,
    images: RateLimiter,
    cfg: RwLock<Config>,
    tags: tokio::sync::Mutex<Option<Vec<Opt>>>,
    uuid_re: Regex,
}

impl MangaDex {
    pub fn new(http: Http) -> Self {
        Self {
            http,
            // Stay a little under the documented 5 req/s.
            api: RateLimiter::new(4, Duration::from_secs(1)),
            at_home: RateLimiter::new(40, Duration::from_secs(60)),
            images: RateLimiter::new(12, Duration::from_secs(1)),
            cfg: RwLock::new(Config::default()),
            tags: tokio::sync::Mutex::new(None),
            uuid_re: Regex::new(r"(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}").unwrap(),
        }
    }

    fn cfg(&self) -> Config {
        self.cfg.read().unwrap().clone()
    }

    async fn api_get(&self, path: &str, query: &[(String, String)]) -> AppResult<Value> {
        let req = self.http.client().get(format!("{API}{path}")).query(query).build()?;
        let v: Value = self.http.get_json(req, Some(&self.api)).await?;
        if v.get("result").and_then(|r| r.as_str()) == Some("error") {
            let msg = v["errors"][0]["detail"].as_str().unwrap_or("MangaDex returned an error");
            return Err(AppError::msg(msg.to_string()));
        }
        Ok(v)
    }

    fn cover_url(&self, manga_id: &str, file: &str) -> String {
        match self.cfg().cover_quality.as_str() {
            "full" => format!("{UPLOADS}/covers/{manga_id}/{file}"),
            "256" => format!("{UPLOADS}/covers/{manga_id}/{file}.256.jpg"),
            _ => format!("{UPLOADS}/covers/{manga_id}/{file}.512.jpg"),
        }
    }

    fn parse_manga(&self, v: &Value) -> SManga {
        let cfg = self.cfg();
        let id = v["id"].as_str().unwrap_or_default().to_string();
        let a = &v["attributes"];

        let main_title = a["title"]
            .get("en")
            .or_else(|| a["title"].as_object().and_then(|o| o.values().next()))
            .and_then(|t| t.as_str())
            .unwrap_or("Untitled")
            .to_string();
        let alts: Vec<(String, String)> = a["altTitles"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|o| o.as_object())
                    .flat_map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or_default().to_string())))
                    .filter(|(_, v)| !v.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let title = if cfg.prefer_english_titles && a["title"].get("en").is_none() {
            alts.iter().find(|(k, _)| k == "en").map(|(_, v)| v.clone()).unwrap_or_else(|| main_title.clone())
        } else {
            main_title.clone()
        };
        let mut alt_titles: Vec<String> = Vec::new();
        for t in std::iter::once(main_title).chain(alts.into_iter().map(|(_, v)| v)) {
            if t != title && !alt_titles.contains(&t) && alt_titles.len() < 12 {
                alt_titles.push(t);
            }
        }

        let description = a["description"]
            .get("en")
            .or_else(|| a["description"].as_object().and_then(|o| o.values().next()))
            .and_then(|d| d.as_str())
            .map(clean_markdown)
            .filter(|d| !d.is_empty());

        let mut authors = Vec::new();
        let mut artists = Vec::new();
        let mut cover_url = None;
        if let Some(rels) = v["relationships"].as_array() {
            for r in rels {
                let name = r["attributes"]["name"].as_str().map(String::from);
                match r["type"].as_str() {
                    Some("author") => {
                        if let Some(n) = name {
                            if !authors.contains(&n) {
                                authors.push(n)
                            }
                        }
                    }
                    Some("artist") => {
                        if let Some(n) = name {
                            if !artists.contains(&n) {
                                artists.push(n)
                            }
                        }
                    }
                    Some("cover_art") => {
                        if let Some(f) = r["attributes"]["fileName"].as_str() {
                            cover_url = Some(self.cover_url(&id, f));
                        }
                    }
                    _ => {}
                }
            }
        }

        let mut genres: Vec<String> = Vec::new();
        if let Some(d) = a["publicationDemographic"].as_str() {
            genres.push(capitalize(d));
        }
        if let Some(tags) = a["tags"].as_array() {
            let mut names: Vec<(String, String)> = tags
                .iter()
                .filter_map(|t| {
                    Some((
                        t["attributes"]["group"].as_str().unwrap_or("").to_string(),
                        t["attributes"]["name"]["en"].as_str()?.to_string(),
                    ))
                })
                .collect();
            // Format tags (e.g. "Long Strip") first, then genres, then themes.
            names.sort_by_key(|(g, n)| (match g.as_str() { "format" => 0, "genre" => 1, "theme" => 2, _ => 3 }, n.clone()));
            genres.extend(names.into_iter().map(|(_, n)| n));
        }

        let links = parse_links(&a["links"]);
        let anilist_id = a["links"]["al"].as_str().and_then(|s| s.parse::<i64>().ok());

        SManga {
            url: Some(format!("{SITE}/title/{id}")),
            key: id,
            title,
            cover_url,
            alt_titles,
            description,
            authors,
            artists,
            genres,
            status: match a["status"].as_str() {
                Some(s @ ("ongoing" | "completed" | "hiatus" | "cancelled")) => s.to_string(),
                _ => "unknown".into(),
            },
            content_rating: a["contentRating"].as_str().map(String::from),
            links,
            anilist_id,
            year: a["year"].as_i64().map(|y| y as i32),
            original_language: a["originalLanguage"].as_str().map(String::from),
        }
    }

    fn parse_chapter(&self, c: &Value) -> Option<SChapter> {
        let a = &c["attributes"];
        if a["isUnavailable"].as_bool() == Some(true) {
            return None;
        }
        let pages = a["pages"].as_i64().unwrap_or(0);
        let external_url = a["externalUrl"].as_str().filter(|s| !s.is_empty()).map(String::from);
        if pages == 0 && external_url.is_none() {
            return None;
        }
        let chapter = a["chapter"].as_str().filter(|s| !s.is_empty());
        let volume = a["volume"].as_str().filter(|s| !s.is_empty()).map(String::from);
        let title = a["title"].as_str().map(str::trim).filter(|s| !s.is_empty()).map(String::from);

        let mut name = String::new();
        if let Some(v) = &volume {
            name.push_str(&format!("Vol. {v} "));
        }
        match chapter {
            Some(ch) => name.push_str(&format!("Ch. {ch}")),
            None => name.push_str("Oneshot"),
        }
        if let Some(t) = &title {
            name.push_str(&format!(" - {t}"));
        }

        let mut groups = Vec::new();
        let mut uploader = None;
        if let Some(rels) = c["relationships"].as_array() {
            for r in rels {
                match r["type"].as_str() {
                    Some("scanlation_group") => {
                        if let Some(n) = r["attributes"]["name"].as_str() {
                            groups.push(n.to_string());
                        }
                    }
                    Some("user") => uploader = r["attributes"]["username"].as_str().map(String::from),
                    _ => {}
                }
            }
        }
        let scanlator = if !groups.is_empty() {
            Some(groups.join(" & "))
        } else if external_url.is_some() {
            Some("Official".to_string())
        } else {
            uploader
        };

        Some(SChapter {
            key: c["id"].as_str()?.to_string(),
            name,
            number: chapter.and_then(|n| n.parse::<f64>().ok()),
            volume,
            title,
            scanlator,
            language: a["translatedLanguage"].as_str().map(String::from),
            uploaded_at: a["publishAt"].as_str().or(a["readableAt"].as_str()).and_then(parse_date),
            page_count: if pages > 0 { Some(pages) } else { None },
            external_url,
        })
    }

    fn report(&self, url: String, success: bool, bytes: usize, duration: Duration, cached: bool) {
        if !self.cfg().report_at_home || url.contains("uploads.mangadex.org") {
            return;
        }
        let client = self.http.client().clone();
        tauri::async_runtime::spawn(async move {
            let body = json!({
                "url": url,
                "success": success,
                "bytes": bytes,
                "duration": duration.as_millis() as u64,
                "cached": cached,
            });
            let _ = client
                .post("https://api.mangadex.network/report")
                .json(&body)
                .timeout(Duration::from_secs(10))
                .send()
                .await;
        });
    }

    async fn load_tags(&self) -> AppResult<Vec<Opt>> {
        let mut guard = self.tags.lock().await;
        if let Some(t) = guard.as_ref() {
            return Ok(t.clone());
        }
        let v = self.api_get("/manga/tag", &[]).await?;
        let mut tags: Vec<Opt> = v["data"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| {
                        Some(Opt {
                            value: t["id"].as_str()?.to_string(),
                            label: t["attributes"]["name"]["en"].as_str()?.to_string(),
                            group: t["attributes"]["group"].as_str().map(capitalize),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();
        tags.sort_by(|a, b| a.group.cmp(&b.group).then_with(|| a.label.cmp(&b.label)));
        *guard = Some(tags.clone());
        Ok(tags)
    }

    fn extract_id(&self, query: &str) -> Option<String> {
        let q = query.trim();
        let is_bare = q.len() == 36;
        if is_bare || q.contains("mangadex.org/title/") {
            return self.uuid_re.find(q).map(|m| m.as_str().to_lowercase());
        }
        None
    }
}

fn q(k: &str, v: impl ToString) -> (String, String) {
    (k.to_string(), v.to_string())
}

fn capitalize(s: &str) -> String {
    let mut c = s.chars();
    match c.next() {
        Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
        None => String::new(),
    }
}

fn parse_date(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s).ok().map(|d| d.timestamp_millis())
}

/// MangaDex descriptions are Markdown. Keep the text, drop the markup.
fn clean_markdown(s: &str) -> String {
    let link = Regex::new(r"\[([^\]]*)\]\([^)]*\)").unwrap();
    let mut out = link.replace_all(s, "$1").to_string();
    for m in ["***", "**", "__"] {
        out = out.replace(m, "");
    }
    // Single emphasis: *word* and _word_ (underscores only at word edges, so
    // names like spinning_donuts survive).
    let star = Regex::new(r"\*([^*\n]+)\*").unwrap();
    out = star.replace_all(&out, "$1").to_string();
    let under = Regex::new(r"(^|[^\w])_([^_\n]+)_([^\w]|$)").unwrap();
    out = under.replace_all(&out, "$1$2$3").to_string();
    let escaped = Regex::new(r"\\([*_\-#\[\]()>~`])").unwrap();
    out = escaped.replace_all(&out, "$1").to_string();
    let lines: Vec<&str> = out
        .lines()
        .map(|l| l.trim_end())
        .filter(|l| !matches!(l.trim(), "---" | "___" | "***"))
        .collect();
    let joined = lines.join("\n");
    let collapse = Regex::new(r"\n{3,}").unwrap();
    collapse.replace_all(joined.trim(), "\n\n").to_string()
}

fn parse_links(links: &Value) -> Vec<ExternalLink> {
    let Some(obj) = links.as_object() else { return vec![] };
    let mut out = Vec::new();
    let mut push = |name: &str, url: String, kind: &str| out.push(ExternalLink { name: name.into(), url, kind: kind.into() });
    for (k, v) in obj {
        let Some(v) = v.as_str() else { continue };
        let is_url = v.starts_with("http");
        match k.as_str() {
            "engtl" if is_url => push("Official English", v.into(), "official"),
            "raw" if is_url => push("Official Japanese", v.into(), "official"),
            "bw" => push("BookWalker", format!("https://bookwalker.jp/{v}"), "store"),
            "amz" if is_url => push("Amazon", v.into(), "store"),
            "ebj" if is_url => push("eBookJapan", v.into(), "store"),
            "cdj" if is_url => push("CDJapan", v.into(), "store"),
            "al" => push("AniList", format!("https://anilist.co/manga/{v}"), "tracker"),
            "mal" => push("MyAnimeList", format!("https://myanimelist.net/manga/{v}"), "tracker"),
            "mu" => {
                let url = if v.chars().all(|c| c.is_ascii_digit()) {
                    format!("https://www.mangaupdates.com/series.html?id={v}")
                } else {
                    format!("https://www.mangaupdates.com/series/{v}")
                };
                push("MangaUpdates", url, "tracker")
            }
            "ap" => push("Anime-Planet", format!("https://www.anime-planet.com/manga/{v}"), "tracker"),
            "kt" => push("Kitsu", format!("https://kitsu.app/manga/{v}"), "tracker"),
            _ => {}
        }
    }
    let rank = |k: &str| match k {
        "official" => 0,
        "store" => 1,
        _ => 2,
    };
    out.sort_by_key(|l| rank(&l.kind));
    out
}

fn languages() -> Vec<Language> {
    [
        ("en", "English"), ("ja", "Japanese"), ("ko", "Korean"), ("zh", "Chinese (Simplified)"), ("zh-hk", "Chinese (Traditional)"),
        ("es", "Spanish"), ("es-la", "Spanish (Latin America)"), ("pt-br", "Portuguese (Brazil)"), ("pt", "Portuguese"),
        ("fr", "French"), ("de", "German"), ("it", "Italian"), ("ru", "Russian"), ("uk", "Ukrainian"), ("pl", "Polish"),
        ("id", "Indonesian"), ("vi", "Vietnamese"), ("th", "Thai"), ("tr", "Turkish"), ("ar", "Arabic"), ("fa", "Persian"),
        ("he", "Hebrew"), ("hi", "Hindi"), ("bn", "Bengali"), ("ms", "Malay"), ("tl", "Filipino"), ("my", "Burmese"),
        ("mn", "Mongolian"), ("nl", "Dutch"), ("sv", "Swedish"), ("no", "Norwegian"), ("da", "Danish"), ("fi", "Finnish"),
        ("cs", "Czech"), ("sk", "Slovak"), ("hu", "Hungarian"), ("ro", "Romanian"), ("bg", "Bulgarian"), ("el", "Greek"),
        ("sr", "Serbian"), ("hr", "Croatian"), ("lt", "Lithuanian"), ("ca", "Catalan"), ("ja-ro", "Japanese (Romanized)"),
        ("ko-ro", "Korean (Romanized)"), ("zh-ro", "Chinese (Romanized)"),
    ]
    .iter()
    .map(|(c, n)| Language::new(c, n))
    .collect()
}

fn opts(pairs: &[(&str, &str)]) -> Vec<Opt> {
    pairs.iter().map(|(v, l)| Opt::new(v, l)).collect()
}

#[async_trait]
impl Source for MangaDex {
    fn info(&self) -> SourceInfo {
        SourceInfo {
            id: MANGADEX_ID.into(),
            name: "MangaDex".into(),
            description: "Community scanlations and officially linked chapters through the public MangaDex API.".into(),
            version: "1.4.0".into(),
            kind: SourceKind::Remote,
            website: Some(SITE.into()),
            languages: languages(),
            default_languages: vec!["en".into()],
            supports_popular: true,
            supports_latest: true,
            supports_search: true,
            allows_downloads: true,
            may_contain_nsfw: true,
            rate_limit: "4 requests per second, 40 page lookups per minute".into(),
            enabled_by_default: true,
            settings: vec![
                SettingDef::MultiSelect {
                    key: "contentRatings".into(),
                    label: "Content ratings".into(),
                    description: "Which ratings appear in browse and search results.".into(),
                    options: opts(&[("safe", "Safe"), ("suggestive", "Suggestive"), ("erotica", "Erotica"), ("pornographic", "Pornographic")]),
                    default: vec!["safe".into(), "suggestive".into()],
                },
                SettingDef::Toggle {
                    key: "dataSaver".into(),
                    label: "Data saver".into(),
                    description: "Load compressed page images. Faster on slow connections, lower quality.".into(),
                    default: false,
                },
                SettingDef::Select {
                    key: "coverQuality".into(),
                    label: "Cover quality".into(),
                    description: "Size of cover images in grids and on detail pages.".into(),
                    options: opts(&[("256", "Small (256 px)"), ("512", "Medium (512 px)"), ("full", "Original")]),
                    default: "512".into(),
                },
                SettingDef::Toggle {
                    key: "preferEnglishTitles".into(),
                    label: "Prefer English titles".into(),
                    description: "Show the English title when MangaDex lists a romanized one first.".into(),
                    default: true,
                },
                SettingDef::Toggle {
                    key: "reportAtHome".into(),
                    label: "Report image server health".into(),
                    description: "Tell the MangaDex@Home network whether page images loaded, as its API guidelines request.".into(),
                    default: true,
                },
            ],
        }
    }

    fn configure(&self, config: &Value) {
        let mut c = Config::default();
        if let Some(l) = config["languages"].as_array() {
            c.languages = l.iter().filter_map(|x| x.as_str().map(String::from)).collect();
        }
        if let Some(r) = config["contentRatings"].as_array() {
            let r: Vec<String> = r.iter().filter_map(|x| x.as_str().map(String::from)).collect();
            if !r.is_empty() {
                c.content_ratings = r;
            }
        }
        if let Some(b) = config["dataSaver"].as_bool() {
            c.data_saver = b;
        }
        if let Some(s) = config["coverQuality"].as_str() {
            c.cover_quality = s.into();
        }
        if let Some(b) = config["preferEnglishTitles"].as_bool() {
            c.prefer_english_titles = b;
        }
        if let Some(b) = config["reportAtHome"].as_bool() {
            c.report_at_home = b;
        }
        *self.cfg.write().unwrap() = c;
    }

    async fn filters(&self) -> AppResult<Vec<FilterDef>> {
        let cfg = self.cfg();
        let mut f = vec![
            FilterDef::Sort {
                id: "sort".into(),
                label: "Sort by".into(),
                options: opts(&[
                    ("relevance", "Best match"),
                    ("followedCount", "Most followed"),
                    ("trending", "Popular new titles"),
                    ("latestUploadedChapter", "Latest upload"),
                    ("rating", "Highest rated"),
                    ("createdAt", "Recently added"),
                    ("year", "Release year"),
                    ("title", "Title A to Z"),
                ]),
                default: "relevance".into(),
            },
            FilterDef::Multi {
                id: "status".into(),
                label: "Publication status".into(),
                options: opts(&[("ongoing", "Ongoing"), ("completed", "Completed"), ("hiatus", "Hiatus"), ("cancelled", "Cancelled")]),
                default: vec![],
            },
            FilterDef::Multi {
                id: "demographic".into(),
                label: "Demographic".into(),
                options: opts(&[("shounen", "Shounen"), ("shoujo", "Shoujo"), ("seinen", "Seinen"), ("josei", "Josei"), ("none", "None")]),
                default: vec![],
            },
            FilterDef::Multi {
                id: "originalLanguage".into(),
                label: "Original language".into(),
                options: opts(&[("ja", "Japanese (manga)"), ("ko", "Korean (manhwa)"), ("zh", "Chinese (manhua)"), ("zh-hk", "Cantonese"), ("en", "English")]),
                default: vec![],
            },
            FilterDef::Multi {
                id: "contentRating".into(),
                label: "Content rating".into(),
                options: opts(&[("safe", "Safe"), ("suggestive", "Suggestive"), ("erotica", "Erotica"), ("pornographic", "Pornographic")]),
                default: cfg.content_ratings.clone(),
            },
        ];
        match self.load_tags().await {
            Ok(tags) => f.push(FilterDef::TriState { id: "tags".into(), label: "Tags".into(), options: tags }),
            Err(e) => log::warn!("could not load MangaDex tags: {e}"),
        }
        Ok(f)
    }

    async fn list(&self, listing: Listing, query: &str, page: u32, filters: &Filters) -> AppResult<MangaList> {
        if listing == Listing::Search {
            if let Some(id) = self.extract_id(query) {
                let m = self.details(&id).await?;
                return Ok(MangaList { items: vec![m], has_next: false });
            }
        }
        let cfg = self.cfg();
        let page = page.max(1);
        let offset = (page - 1) * PAGE_SIZE;
        if offset >= 10_000 {
            return Ok(MangaList { items: vec![], has_next: false });
        }
        let mut params = vec![
            q("limit", PAGE_SIZE),
            q("offset", offset),
            q("includes[]", "cover_art"),
            q("includes[]", "author"),
            q("includes[]", "artist"),
        ];
        let mut ratings = filter_list(filters, "contentRating");
        if ratings.is_empty() {
            ratings = cfg.content_ratings.clone();
        }
        for r in ratings.iter().filter(|r| ALL_RATINGS.contains(&r.as_str())) {
            params.push(q("contentRating[]", r));
        }
        for l in &cfg.languages {
            params.push(q("availableTranslatedLanguage[]", l));
        }
        let has_query = !query.trim().is_empty();
        if listing != Listing::Search {
            params.push(q("hasAvailableChapters", "true"));
        }
        let default_sort = match listing {
            Listing::Popular => "followedCount",
            Listing::Latest => "latestUploadedChapter",
            Listing::Search if has_query => "relevance",
            Listing::Search => "followedCount",
        };
        let mut sort = filter_str(filters, "sort").unwrap_or(default_sort).to_string();
        if sort == "relevance" && !has_query {
            sort = "followedCount".into();
        }
        if sort == "trending" {
            let since = chrono::Utc::now() - chrono::Duration::days(30);
            params.push(q("createdAtSince", since.format("%Y-%m-%dT%H:%M:%S")));
            sort = "followedCount".into();
        }
        let dir = if sort == "title" { "asc" } else { "desc" };
        params.push(q(&format!("order[{sort}]"), dir));
        if has_query {
            params.push(q("title", query.trim()));
        }
        for s in filter_list(filters, "status") {
            params.push(q("status[]", s));
        }
        for d in filter_list(filters, "demographic") {
            params.push(q("publicationDemographic[]", d));
        }
        for o in filter_list(filters, "originalLanguage") {
            params.push(q("originalLanguage[]", o));
        }
        let (include, exclude) = filter_tristate(filters, "tags");
        for t in include {
            params.push(q("includedTags[]", t));
        }
        for t in exclude {
            params.push(q("excludedTags[]", t));
        }

        let v = self.api_get("/manga", &params).await?;
        let items: Vec<SManga> = v["data"].as_array().map(|a| a.iter().map(|m| self.parse_manga(m)).collect()).unwrap_or_default();
        let total = v["total"].as_u64().unwrap_or(0) as u32;
        let next = offset + PAGE_SIZE;
        Ok(MangaList { items, has_next: next < total && next < 10_000 })
    }

    async fn details(&self, key: &str) -> AppResult<SManga> {
        let params = vec![q("includes[]", "cover_art"), q("includes[]", "author"), q("includes[]", "artist")];
        let v = self.api_get(&format!("/manga/{key}"), &params).await?;
        Ok(self.parse_manga(&v["data"]))
    }

    async fn chapters(&self, key: &str) -> AppResult<Vec<SChapter>> {
        let cfg = self.cfg();
        let mut out = Vec::new();
        let mut offset = 0u64;
        loop {
            let mut params = vec![
                q("limit", 500),
                q("offset", offset),
                q("includes[]", "scanlation_group"),
                q("includes[]", "user"),
                q("order[volume]", "desc"),
                q("order[chapter]", "desc"),
                q("includeFutureUpdates", "0"),
            ];
            for l in &cfg.languages {
                params.push(q("translatedLanguage[]", l));
            }
            for r in ALL_RATINGS {
                params.push(q("contentRating[]", r));
            }
            let v = self.api_get(&format!("/manga/{key}/feed"), &params).await?;
            if let Some(arr) = v["data"].as_array() {
                out.extend(arr.iter().filter_map(|c| self.parse_chapter(c)));
            }
            let total = v["total"].as_u64().unwrap_or(0);
            offset += 500;
            if offset >= total || offset >= 10_000 {
                break;
            }
        }
        // Newest first: by chapter number, then upload date. Unnumbered extras go last.
        out.sort_by(|a, b| {
            let na = a.number.unwrap_or(-1.0);
            let nb = b.number.unwrap_or(-1.0);
            nb.partial_cmp(&na)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| b.uploaded_at.cmp(&a.uploaded_at))
        });
        Ok(out)
    }

    async fn pages(&self, _manga_key: &str, chapter_key: &str) -> AppResult<Vec<PageSource>> {
        let cfg = self.cfg();
        self.at_home.acquire().await;
        let req = self.http.client().get(format!("{API}/at-home/server/{chapter_key}")).build()?;
        let v: Value = self.http.get_json(req, Some(&self.api)).await?;
        let base = v["baseUrl"].as_str().ok_or_else(|| AppError::msg("MangaDex did not return an image server"))?;
        let hash = v["chapter"]["hash"].as_str().unwrap_or_default();
        let (mode, files) = if cfg.data_saver {
            ("data-saver", &v["chapter"]["dataSaver"])
        } else {
            ("data", &v["chapter"]["data"])
        };
        let files: Vec<&str> = files.as_array().map(|a| a.iter().filter_map(|f| f.as_str()).collect()).unwrap_or_default();
        if files.is_empty() {
            return Err(AppError::Unsupported(
                "this chapter is published on an official site and can only be read there".into(),
            ));
        }
        Ok(files.into_iter().map(|f| PageSource::Url(format!("{base}/{mode}/{hash}/{f}"))).collect())
    }

    fn page_list_ttl(&self) -> Duration {
        // At-home server URLs are valid for about 15 minutes.
        Duration::from_secs(10 * 60)
    }

    async fn fetch_image(&self, src: &PageSource) -> AppResult<ImageData> {
        let PageSource::Url(u) = src else {
            return Err(AppError::Unsupported("MangaDex only serves remote images".into()));
        };
        let parsed = url::Url::parse(u).map_err(|_| AppError::msg("invalid image URL"))?;
        let host = parsed.host_str().unwrap_or("");
        if parsed.scheme() != "https" || !(host.ends_with("mangadex.org") || host.ends_with("mangadex.network")) {
            return Err(AppError::msg("refusing to load an image from outside MangaDex"));
        }
        let start = Instant::now();
        let req = self.http.client().get(u).build()?;
        match self.http.execute(req, Some(&self.images)).await {
            Ok(resp) => {
                let cached = resp
                    .headers()
                    .get("x-cache")
                    .and_then(|v| v.to_str().ok())
                    .map(|v| v.starts_with("HIT"))
                    .unwrap_or(false);
                let ct = resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).map(String::from);
                match resp.bytes().await {
                    Ok(b) => {
                        self.report(u.clone(), true, b.len(), start.elapsed(), cached);
                        Ok(ImageData { bytes: b.to_vec(), content_type: ct })
                    }
                    Err(e) => {
                        self.report(u.clone(), false, 0, start.elapsed(), false);
                        Err(e.into())
                    }
                }
            }
            Err(e) => {
                self.report(u.clone(), false, 0, start.elapsed(), false);
                Err(e)
            }
        }
    }

    async fn health(&self) -> HealthReport {
        let start = Instant::now();
        let req = match self.http.client().get(format!("{API}/ping")).timeout(Duration::from_secs(10)).build() {
            Ok(r) => r,
            Err(e) => return HealthReport::down(e.to_string()),
        };
        match self.http.client().execute(req).await {
            Ok(r) if r.status().is_success() => {
                let body = r.text().await.unwrap_or_default();
                if body.trim() == "pong" {
                    HealthReport::from_latency(start.elapsed(), "API is responding")
                } else {
                    HealthReport { status: "degraded".into(), ..HealthReport::from_latency(start.elapsed(), "unexpected ping response") }
                }
            }
            Ok(r) => HealthReport::down(format!("API returned HTTP {}", r.status().as_u16())),
            Err(e) => HealthReport::down(AppError::from(e).to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_is_cleaned() {
        let s = "A **bold** [link](https://x.org) story.\n\n\n\n---\n**Links:**\n- [Official](https://y)";
        assert_eq!(clean_markdown(s), "A bold link story.\n\nLinks:\n- Official");
        assert_eq!(clean_markdown("About *Frieren* by spinning_donuts, _really_ \\- yes"), "About Frieren by spinning_donuts, really - yes");
    }

    #[test]
    fn links_are_mapped_and_ranked() {
        let v = json!({"al": "30013", "engtl": "https://viz.com/x", "mu": "abc12", "bw": "series/1"});
        let links = parse_links(&v);
        assert_eq!(links[0].kind, "official");
        assert!(links.iter().any(|l| l.url == "https://anilist.co/manga/30013"));
        assert!(links.iter().any(|l| l.url == "https://www.mangaupdates.com/series/abc12"));
    }

    // Live API tests. Run with: cargo test -- --ignored
    fn md() -> MangaDex {
        MangaDex::new(Http::new().unwrap())
    }

    #[tokio::test]
    #[ignore]
    async fn live_search_chapters_pages() {
        let src = md();
        let res = src.list(Listing::Search, "Frieren", 1, &Filters::new()).await.unwrap();
        assert!(!res.items.is_empty(), "search returned nothing");
        let m = &res.items[0];
        println!("first result: {} ({}) cover={:?}", m.title, m.key, m.cover_url);
        assert!(m.cover_url.is_some());
        let chapters = src.chapters(&m.key).await.unwrap();
        println!("{} chapters", chapters.len());
        assert!(!chapters.is_empty());
        let readable = chapters.iter().find(|c| c.external_url.is_none()).expect("a readable chapter");
        let pages = src.pages(&m.key, &readable.key).await.unwrap();
        println!("{} pages in {}", pages.len(), readable.name);
        assert!(!pages.is_empty());
        let img = src.fetch_image(&pages[0]).await.unwrap();
        assert!(img.bytes.len() > 1000);
        assert_ne!(sniff_mime(&img.bytes), "application/octet-stream");
    }

    #[tokio::test]
    #[ignore]
    async fn live_popular_latest_filters_health() {
        let src = md();
        let p = src.list(Listing::Popular, "", 1, &Filters::new()).await.unwrap();
        assert_eq!(p.items.len(), PAGE_SIZE as usize);
        assert!(p.has_next);
        let p2 = src.list(Listing::Popular, "", 2, &Filters::new()).await.unwrap();
        assert_ne!(p.items[0].key, p2.items[0].key);
        let l = src.list(Listing::Latest, "", 1, &Filters::new()).await.unwrap();
        assert!(!l.items.is_empty());
        let f = src.filters().await.unwrap();
        assert!(f.iter().any(|f| matches!(f, FilterDef::TriState { options, .. } if options.len() > 30)));
        let h = src.health().await;
        assert_eq!(h.status, "ok", "{}", h.message);
    }
}
