//! AniList metadata and discovery provider (https://docs.anilist.co).
//! Public GraphQL queries only; no account is needed. AniList allows about
//! 30 requests per minute right now, so results are cached in memory.

use std::collections::HashMap;
use std::sync::{Mutex, RwLock};
use std::time::{Duration, Instant};

use regex::Regex;
use serde::Serialize;
use serde_json::{json, Value};

use super::{ExternalLink, HealthReport, ImageData, Opt, SettingDef, SourceInfo, SourceKind};
use crate::error::{AppError, AppResult};
use crate::net::{Http, RateLimiter};

pub const ANILIST_ID: &str = "anilist";
const ENDPOINT: &str = "https://graphql.anilist.co";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AniCard {
    pub id: i64,
    pub title: String,
    pub romaji: Option<String>,
    pub english: Option<String>,
    pub native: Option<String>,
    pub cover: Option<String>,
    pub color: Option<String>,
    pub banner: Option<String>,
    pub score: Option<i64>,
    pub popularity: Option<i64>,
    pub format: Option<String>,
    pub status: Option<String>,
    pub country: Option<String>,
    pub genres: Vec<String>,
    pub chapters: Option<i64>,
    pub year: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AniMedia {
    #[serde(flatten)]
    pub card: AniCard,
    pub synonyms: Vec<String>,
    pub description: Option<String>,
    pub tags: Vec<String>,
    pub volumes: Option<i64>,
    pub favourites: Option<i64>,
    pub site_url: String,
    pub authors: Vec<String>,
    pub artists: Vec<String>,
    pub external_links: Vec<ExternalLink>,
    pub recommendations: Vec<AniCard>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AniPage {
    pub items: Vec<AniCard>,
    pub has_next: bool,
}

const CARD_FIELDS: &str = "id title{romaji english native} coverImage{extraLarge large color} bannerImage averageScore popularity format status countryOfOrigin genres chapters startDate{year}";

pub struct AniList {
    http: Http,
    api: RateLimiter,
    images: RateLimiter,
    cache: Mutex<HashMap<String, (Instant, Value)>>,
    title_pref: RwLock<String>,
}

impl AniList {
    pub fn new(http: Http) -> Self {
        Self {
            http,
            api: RateLimiter::new(25, Duration::from_secs(60)),
            images: RateLimiter::new(20, Duration::from_secs(1)),
            cache: Mutex::new(HashMap::new()),
            title_pref: RwLock::new("english".into()),
        }
    }

    pub fn info(&self) -> SourceInfo {
        SourceInfo {
            id: ANILIST_ID.into(),
            name: "AniList".into(),
            description: "Trending charts, ratings, staff and links to official reading services. Metadata only.".into(),
            version: "1.2.0".into(),
            kind: SourceKind::Metadata,
            website: Some("https://anilist.co".into()),
            languages: vec![],
            default_languages: vec![],
            supports_popular: true,
            supports_latest: false,
            supports_search: true,
            allows_downloads: false,
            may_contain_nsfw: false,
            rate_limit: "25 requests per minute, responses cached for 30 minutes".into(),
            enabled_by_default: true,
            settings: vec![SettingDef::Select {
                key: "titleLanguage".into(),
                label: "Title language".into(),
                description: "Which title AniList entries are shown with.".into(),
                options: vec![Opt::new("english", "English"), Opt::new("romaji", "Romaji"), Opt::new("native", "Native")],
                default: "english".into(),
            }],
        }
    }

    pub fn configure(&self, config: &Value) {
        if let Some(t) = config["titleLanguage"].as_str() {
            *self.title_pref.write().unwrap() = t.to_string();
        }
    }

    async fn query(&self, query: &str, variables: Value, ttl: Duration) -> AppResult<Value> {
        let cache_key = format!("{query}|{variables}");
        if let Some((at, v)) = self.cache.lock().unwrap().get(&cache_key) {
            if at.elapsed() < ttl {
                return Ok(v.clone());
            }
        }
        let req = self
            .http
            .client()
            .post(ENDPOINT)
            .header("Accept", "application/json")
            .json(&json!({ "query": query, "variables": variables }))
            .build()?;
        let v: Value = self.http.get_json(req, Some(&self.api)).await?;
        if let Some(err) = v["errors"].as_array().and_then(|a| a.first()) {
            return Err(AppError::msg(format!("AniList: {}", err["message"].as_str().unwrap_or("request failed"))));
        }
        let data = v["data"].clone();
        let mut cache = self.cache.lock().unwrap();
        if cache.len() > 300 {
            cache.retain(|_, (at, _)| at.elapsed() < Duration::from_secs(1800));
        }
        cache.insert(cache_key, (Instant::now(), data.clone()));
        Ok(data)
    }

    fn pick_title(&self, t: &Value) -> String {
        let pref = self.title_pref.read().unwrap().clone();
        let order: [&str; 3] = match pref.as_str() {
            "romaji" => ["romaji", "english", "native"],
            "native" => ["native", "romaji", "english"],
            _ => ["english", "romaji", "native"],
        };
        order
            .iter()
            .find_map(|k| t[*k].as_str().filter(|s| !s.is_empty()))
            .unwrap_or("Untitled")
            .to_string()
    }

    fn card(&self, m: &Value) -> AniCard {
        let s = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(String::from);
        AniCard {
            id: m["id"].as_i64().unwrap_or_default(),
            title: self.pick_title(&m["title"]),
            romaji: s(&m["title"]["romaji"]),
            english: s(&m["title"]["english"]),
            native: s(&m["title"]["native"]),
            cover: s(&m["coverImage"]["extraLarge"]).or_else(|| s(&m["coverImage"]["large"])),
            color: s(&m["coverImage"]["color"]),
            banner: s(&m["bannerImage"]),
            score: m["averageScore"].as_i64(),
            popularity: m["popularity"].as_i64(),
            format: s(&m["format"]),
            status: s(&m["status"]),
            country: s(&m["countryOfOrigin"]),
            genres: m["genres"].as_array().map(|a| a.iter().filter_map(|g| g.as_str().map(String::from)).collect()).unwrap_or_default(),
            chapters: m["chapters"].as_i64(),
            year: m["startDate"]["year"].as_i64(),
        }
    }

    /// Discovery charts. `sort` is an AniList MediaSort (TRENDING_DESC, POPULARITY_DESC, SCORE_DESC, ...).
    pub async fn discover(
        &self,
        sort: &str,
        page: u32,
        search: Option<&str>,
        genre: Option<&str>,
        country: Option<&str>,
        status: Option<&str>,
    ) -> AppResult<AniPage> {
        let allowed = ["TRENDING_DESC", "POPULARITY_DESC", "SCORE_DESC", "START_DATE_DESC", "FAVOURITES_DESC", "SEARCH_MATCH"];
        let sort = if allowed.contains(&sort) { sort } else { "TRENDING_DESC" };
        let query = format!(
            "query($page:Int,$sort:[MediaSort],$search:String,$genre:String,$country:CountryCode,$status:MediaStatus){{\
             Page(page:$page,perPage:30){{pageInfo{{hasNextPage}} \
             media(type:MANGA,isAdult:false,format_not:NOVEL,sort:$sort,search:$search,genre:$genre,countryOfOrigin:$country,status:$status){{{CARD_FIELDS}}}}}}}"
        );
        let search = search.map(str::trim).filter(|s| !s.is_empty());
        let mut vars = json!({
            "page": page.max(1),
            "sort": [if search.is_some() { "SEARCH_MATCH" } else { sort }],
        });
        // AniList treats an explicit null as a filter value, so unset
        // variables must be left out entirely.
        for (k, v) in [("search", search), ("genre", genre), ("country", country), ("status", status)] {
            if let Some(v) = v.filter(|s| !s.is_empty()) {
                vars[k] = Value::from(v);
            }
        }
        let data = self.query(&query, vars, Duration::from_secs(1800)).await?;
        let items = data["Page"]["media"].as_array().map(|a| a.iter().map(|m| self.card(m)).collect()).unwrap_or_default();
        Ok(AniPage { items, has_next: data["Page"]["pageInfo"]["hasNextPage"].as_bool().unwrap_or(false) })
    }

    pub async fn media(&self, id: i64) -> AppResult<AniMedia> {
        let query = format!(
            "query($id:Int){{Media(id:$id,type:MANGA){{{CARD_FIELDS} synonyms description(asHtml:false) volumes favourites siteUrl \
             tags{{name rank isMediaSpoiler}} \
             staff(perPage:10,sort:[RELEVANCE]){{edges{{role node{{name{{full}}}}}}}} \
             externalLinks{{site url type language}} \
             recommendations(perPage:12,sort:[RATING_DESC]){{nodes{{mediaRecommendation{{{CARD_FIELDS} type}}}}}}}}}}"
        );
        let data = self.query(&query, json!({ "id": id }), Duration::from_secs(6 * 3600)).await?;
        let m = &data["Media"];
        if m.is_null() {
            return Err(AppError::NotFound(format!("AniList entry {id}")));
        }
        let mut authors = Vec::new();
        let mut artists = Vec::new();
        for e in m["staff"]["edges"].as_array().into_iter().flatten() {
            let role = e["role"].as_str().unwrap_or("").to_lowercase();
            let Some(name) = e["node"]["name"]["full"].as_str().map(String::from) else { continue };
            if role.contains("story") && !authors.contains(&name) {
                authors.push(name.clone());
            }
            if role.contains("art") && !artists.contains(&name) {
                artists.push(name);
            }
        }
        let external_links = m["externalLinks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|l| {
                let kind = match l["type"].as_str() {
                    Some("STREAMING") => "official",
                    Some("INFO") => "info",
                    _ => return None,
                };
                let site = l["site"].as_str()?;
                let name = match l["language"].as_str() {
                    Some(lang) if !lang.is_empty() && kind == "official" => format!("{site} ({lang})"),
                    _ => site.to_string(),
                };
                Some(ExternalLink { name, url: l["url"].as_str()?.to_string(), kind: kind.into() })
            })
            .collect();
        let recommendations = m["recommendations"]["nodes"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|n| n["mediaRecommendation"]["type"].as_str() == Some("MANGA"))
            .map(|n| self.card(&n["mediaRecommendation"]))
            .collect();
        let tags = m["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|t| t["isMediaSpoiler"].as_bool() != Some(true) && t["rank"].as_i64().unwrap_or(0) >= 60)
            .filter_map(|t| t["name"].as_str().map(String::from))
            .take(10)
            .collect();
        Ok(AniMedia {
            card: self.card(m),
            synonyms: m["synonyms"].as_array().map(|a| a.iter().filter_map(|s| s.as_str().map(String::from)).collect()).unwrap_or_default(),
            description: m["description"].as_str().map(strip_html).filter(|s| !s.is_empty()),
            tags,
            volumes: m["volumes"].as_i64(),
            favourites: m["favourites"].as_i64(),
            site_url: m["siteUrl"].as_str().unwrap_or_default().to_string(),
            authors,
            artists,
            external_links,
            recommendations,
        })
    }

    /// Find the AniList entry that best matches a title.
    pub async fn find_by_title(&self, title: &str) -> AppResult<Option<i64>> {
        let query = "query($s:String){Page(perPage:5){media(search:$s,type:MANGA,format_not:NOVEL){id title{romaji english native} synonyms}}}";
        let data = self.query(query, json!({ "s": title }), Duration::from_secs(6 * 3600)).await?;
        let norm = |s: &str| s.to_lowercase().chars().filter(|c| c.is_alphanumeric()).collect::<String>();
        let want = norm(title);
        let media = data["Page"]["media"].as_array().cloned().unwrap_or_default();
        // Prefer an exact (normalized) title match, otherwise AniList's best match.
        let exact = media.iter().find(|m| {
            ["romaji", "english", "native"].iter().any(|k| m["title"][*k].as_str().map(norm).as_deref() == Some(want.as_str()))
                || m["synonyms"].as_array().into_iter().flatten().any(|s| s.as_str().map(norm).as_deref() == Some(want.as_str()))
        });
        Ok(exact.or(media.first()).and_then(|m| m["id"].as_i64()))
    }

    pub async fn fetch_image(&self, url: &str) -> AppResult<ImageData> {
        let parsed = url::Url::parse(url).map_err(|_| AppError::msg("invalid image URL"))?;
        let host = parsed.host_str().unwrap_or("");
        if parsed.scheme() != "https" || !(host.ends_with("anilist.co") || host == "img.anili.st") {
            return Err(AppError::msg("refusing to load an image from outside AniList"));
        }
        let req = self.http.client().get(url).build()?;
        let (bytes, content_type) = self.http.get_bytes(req, Some(&self.images)).await?;
        Ok(ImageData { bytes, content_type })
    }

    pub async fn health(&self) -> HealthReport {
        let start = Instant::now();
        let req = match self
            .http
            .client()
            .post(ENDPOINT)
            .json(&json!({ "query": "{Media(id:30013,type:MANGA){id}}" }))
            .timeout(Duration::from_secs(10))
            .build()
        {
            Ok(r) => r,
            Err(e) => return HealthReport::down(e.to_string()),
        };
        match self.http.client().execute(req).await {
            Ok(r) if r.status().is_success() => HealthReport::from_latency(start.elapsed(), "GraphQL API is responding"),
            Ok(r) if r.status().as_u16() == 429 => HealthReport {
                status: "degraded".into(),
                ..HealthReport::from_latency(start.elapsed(), "rate limited right now; requests will be retried")
            },
            Ok(r) => HealthReport::down(format!("API returned HTTP {}", r.status().as_u16())),
            Err(e) => HealthReport::down(AppError::from(e).to_string()),
        }
    }
}

fn strip_html(s: &str) -> String {
    let br = Regex::new(r"(?i)<br\s*/?>").unwrap();
    let tags = Regex::new(r"<[^>]+>").unwrap();
    let spoiler = Regex::new(r"~!.*?!~").unwrap();
    let out = br.replace_all(s, "\n");
    let out = tags.replace_all(&out, "");
    let out = spoiler.replace_all(&out, "");
    let out = out.replace("&amp;", "&").replace("&quot;", "\"").replace("&#039;", "'").replace("&lt;", "<").replace("&gt;", ">");
    let collapse = Regex::new(r"\n{3,}").unwrap();
    collapse.replace_all(out.trim(), "\n\n").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn html_is_stripped() {
        assert_eq!(strip_html("A<br><br><br>B <i>c</i> ~!secret!~"), "A\n\nB c");
    }

    #[tokio::test]
    #[ignore]
    async fn live_discover_and_media() {
        let a = AniList::new(Http::new().unwrap());
        let page = a.discover("TRENDING_DESC", 1, None, None, None, None).await.unwrap();
        assert!(!page.items.is_empty());
        println!("trending #1: {}", page.items[0].title);
        let m = a.media(30013).await.unwrap();
        println!("{} — {} links, {} recs", m.card.title, m.external_links.len(), m.recommendations.len());
        assert!(m.external_links.iter().any(|l| l.kind == "official"));
        let id = a.find_by_title("Sousou no Frieren").await.unwrap();
        assert!(id.is_some());
    }
}
