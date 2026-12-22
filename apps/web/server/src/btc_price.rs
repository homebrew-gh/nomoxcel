//! Live BTC/USD spot price with a short TTL cache (CoinGecko, Binance fallback).
//! Chart history merges the bundled daily baseline (same as Android), on-disk cache,
//! and network backfill (Bitbo when configured, Binance pages, CoinGecko ≤365d).

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde::Serialize;
use tokio::sync::Mutex;
use tracing::warn;

const BITBO_PRICE_YOY_URL: &str = "https://charts.bitbo.io/api/v1/price-yoy/";
const BASELINE_JSON: &str = include_str!("../assets/btc_usd_history_baseline.json");
const HISTORY_FILE_NAME: &str = "btc_usd_history.json";

const CACHE_TTL: Duration = Duration::from_secs(30);
const HTTP_TIMEOUT: Duration = Duration::from_secs(20);
const HISTORY_CACHE_TTL: Duration = Duration::from_secs(3600);
const DAY_MS: i64 = 86_400_000;
/// Match Android chart density; only applied after collapsing to one sample per UTC day.
const MAX_HISTORY_POINTS: usize = 1600;
const MAX_STORED_POINTS: usize = 40_000;

#[derive(Clone, Serialize)]
pub struct BtcUsdHistoryPoint {
    pub timestamp_millis: i64,
    pub price_usd_per_btc: f64,
}

struct HistoryCacheEntry {
    /// Daily-collapsed merged series (not chart-downsampled).
    points: Vec<BtcUsdHistoryPoint>,
    fetched_at: Instant,
}

/// CoinGecko simple price response: `{"bitcoin":{"usd":12345.67}}`
#[derive(Deserialize)]
struct CoinGeckoPrice {
    bitcoin: HashMap<String, f64>,
}

/// Binance ticker fallback: `{"symbol":"BTCUSDT","price":"97234.50"}`
#[derive(Deserialize)]
struct BinanceTicker {
    price: String,
}

struct CacheEntry {
    usd: Option<f64>,
    fetched_at: Instant,
}

pub struct BtcPriceService {
    cache: Mutex<CacheEntry>,
    history_cache: Mutex<Option<HistoryCacheEntry>>,
    baseline: Vec<BtcUsdHistoryPoint>,
    history_file: PathBuf,
    bitbo_api_key: Option<String>,
    client: reqwest::Client,
}

impl BtcPriceService {
    pub fn new(bitbo_api_key: Option<String>, data_dir: PathBuf) -> anyhow::Result<Self> {
        let client = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .user_agent("nomoxcel-utxo-web/0.1.0")
            .build()?;
        Ok(Self {
            cache: Mutex::new(CacheEntry {
                usd: None,
                fetched_at: Instant::now() - CACHE_TTL,
            }),
            history_cache: Mutex::new(None),
            baseline: parse_stored_history_json(BASELINE_JSON),
            history_file: data_dir.join(HISTORY_FILE_NAME),
            bitbo_api_key,
            client,
        })
    }

    pub async fn spot_usd(&self) -> Option<f64> {
        {
            let cache = self.cache.lock().await;
            if cache.fetched_at.elapsed() < CACHE_TTL {
                return cache.usd;
            }
        }

        let usd = fetch_btc_usd(&self.client).await;
        let mut cache = self.cache.lock().await;
        cache.usd = usd;
        cache.fetched_at = Instant::now();
        usd
    }

    /// BTC/USD history from [min_start_ms] through now (baseline + disk cache + network).
    pub async fn market_history_from(&self, min_start_ms: i64) -> Option<Vec<BtcUsdHistoryPoint>> {
        let min_start = min_start_ms.max(0);

        let daily = {
            let cache = self.history_cache.lock().await;
            if let Some(entry) = cache.as_ref() {
                if entry.fetched_at.elapsed() < HISTORY_CACHE_TTL {
                    let oldest = entry.points.first().map(|p| p.timestamp_millis).unwrap_or(0);
                    if oldest <= min_start {
                        Some(entry.points.clone())
                    } else {
                        None
                    }
                } else {
                    None
                }
            } else {
                None
            }
        };

        let daily = if let Some(cached) = daily {
            cached
        } else {
            let merged = self.fetch_merged_history(min_start).await?;
            let collapsed = collapse_to_daily(merged);
            let mut cache = self.history_cache.lock().await;
            *cache = Some(HistoryCacheEntry {
                points: collapsed.clone(),
                fetched_at: Instant::now(),
            });
            collapsed
        };

        let windowed: Vec<_> = daily
            .into_iter()
            .filter(|p| p.timestamp_millis >= min_start)
            .collect();
        if windowed.len() < 2 {
            warn!(
                min_start_ms = min_start,
                "BTC history window had fewer than 2 points after filtering"
            );
            return None;
        }
        Some(prepare_chart_history(windowed, MAX_HISTORY_POINTS))
    }

    async fn fetch_merged_history(&self, min_start_ms: i64) -> Option<Vec<BtcUsdHistoryPoint>> {
        let now = chrono_now_ms();
        let disk = load_disk_history(&self.history_file).await;
        let mut merged = merge_points(vec![self.baseline.clone(), disk]);

        if let Some(key) = self.bitbo_api_key.as_deref() {
            if let Some(points) = fetch_bitbo_price_yoy(&self.client, key, min_start_ms, now).await {
                merged = merge_points(vec![merged, points]);
            }
        }

        let fresh = fetch_fresh_network_points(&self.client).await;
        merged = merge_points(vec![merged, fresh]);

        let target_oldest = (min_start_ms - DAY_MS).max(0);
        let mut backfill_passes = 0;
        while backfill_passes < 12 {
            let oldest_present = merged.first().map(|p| p.timestamp_millis).unwrap_or(now);
            if oldest_present <= target_oldest {
                break;
            }
            let end_from = oldest_present - 1;
            let more =
                fetch_binance_pages_older_than(&self.client, end_from, target_oldest).await;
            if more.is_empty() {
                break;
            }
            merged = merge_points(vec![merged, more]);
            backfill_passes += 1;
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        if !merged.is_empty() {
            save_disk_history(&self.history_file, &merged).await;
        }

        if merged.len() >= 2 {
            Some(merged)
        } else {
            warn!(min_start_ms, "no BTC history points after merge");
            None
        }
    }
}

async fn fetch_btc_usd(client: &reqwest::Client) -> Option<f64> {
    if let Some(price) = fetch_from_coingecko(client).await {
        return Some(price);
    }
    fetch_from_binance(client).await
}

async fn fetch_from_coingecko(client: &reqwest::Client) -> Option<f64> {
    let url = "https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=usd";
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data = resp.json::<CoinGeckoPrice>().await.ok()?;
    data.bitcoin.get("usd").copied().filter(|p| *p > 0.0 && p.is_finite())
}

async fn fetch_from_binance(client: &reqwest::Client) -> Option<f64> {
    let url = "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT";
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data = resp.json::<BinanceTicker>().await.ok()?;
    data.price.parse().ok().filter(|p: &f64| *p > 0.0 && p.is_finite())
}

fn chrono_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn prepare_chart_history(points: Vec<BtcUsdHistoryPoint>, max_points: usize) -> Vec<BtcUsdHistoryPoint> {
    let daily = collapse_to_daily(points);
    if daily.len() <= max_points {
        return daily;
    }
    downsample_time_uniform(daily, max_points)
}

/// One USD/BTC close per UTC day (last sample wins). Normalizes dense CoinGecko data.
fn collapse_to_daily(points: Vec<BtcUsdHistoryPoint>) -> Vec<BtcUsdHistoryPoint> {
    let mut by_day = BTreeMap::new();
    for p in points {
        let day = (p.timestamp_millis / DAY_MS) * DAY_MS;
        by_day.insert(day, p.price_usd_per_btc);
    }
    by_day
        .into_iter()
        .map(|(timestamp_millis, price_usd_per_btc)| BtcUsdHistoryPoint {
            timestamp_millis,
            price_usd_per_btc,
        })
        .collect()
}

/// Evenly spaced in time (not by array index), so older years keep fair resolution.
fn downsample_time_uniform(
    points: Vec<BtcUsdHistoryPoint>,
    max_points: usize,
) -> Vec<BtcUsdHistoryPoint> {
    if points.len() <= max_points {
        return points;
    }
    let min_t = points.first().map(|p| p.timestamp_millis).unwrap_or(0);
    let max_t = points.last().map(|p| p.timestamp_millis).unwrap_or(min_t);
    let span = max_t - min_t;
    if span <= 0 {
        return points.into_iter().take(max_points).collect();
    }
    let mut out = Vec::with_capacity(max_points);
    let mut idx = 0usize;
    for k in 0..max_points {
        let bucket_end = min_t + (span * (k as i64 + 1) / max_points as i64);
        while idx + 1 < points.len() && points[idx + 1].timestamp_millis <= bucket_end {
            idx += 1;
        }
        out.push(points[idx].clone());
    }
    out
}

fn downsample_history(points: Vec<BtcUsdHistoryPoint>, max_points: usize) -> Vec<BtcUsdHistoryPoint> {
    if points.len() <= max_points {
        return points;
    }
    let step = points.len() as f64 / max_points as f64;
    (0..max_points)
        .map(|k| {
            let idx = ((k as f64 * step) as usize).min(points.len() - 1);
            points[idx].clone()
        })
        .collect()
}

fn merge_points(lists: Vec<Vec<BtcUsdHistoryPoint>>) -> Vec<BtcUsdHistoryPoint> {
    let mut map = BTreeMap::new();
    for list in lists {
        for p in list {
            map.insert(p.timestamp_millis, p.price_usd_per_btc);
        }
    }
    map.into_iter()
        .map(|(timestamp_millis, price_usd_per_btc)| BtcUsdHistoryPoint {
            timestamp_millis,
            price_usd_per_btc,
        })
        .collect()
}

fn parse_stored_history_json(text: &str) -> Vec<BtcUsdHistoryPoint> {
    let rows: Vec<Vec<serde_json::Value>> = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    let mut out = Vec::new();
    for row in rows {
        let t = row.first().and_then(|v| v.as_i64()).unwrap_or(-1);
        let p = row.get(1).and_then(parse_json_number);
        if t >= 0 {
            if let Some(price) = p {
                if price.is_finite() && price > 0.0 {
                    out.push(BtcUsdHistoryPoint {
                        timestamp_millis: t,
                        price_usd_per_btc: price,
                    });
                }
            }
        }
    }
    out.sort_by_key(|p| p.timestamp_millis);
    out
}

async fn load_disk_history(path: &Path) -> Vec<BtcUsdHistoryPoint> {
    match tokio::fs::read_to_string(path).await {
        Ok(text) => parse_stored_history_json(&text),
        Err(_) => Vec::new(),
    }
}

async fn save_disk_history(path: &Path, points: &[BtcUsdHistoryPoint]) {
    let trimmed = if points.len() > MAX_STORED_POINTS {
        downsample_history(points.to_vec(), MAX_STORED_POINTS)
    } else {
        points.to_vec()
    };
    let json_rows: Vec<(i64, f64)> = trimmed
        .iter()
        .map(|p| (p.timestamp_millis, p.price_usd_per_btc))
        .collect();
    let Ok(text) = serde_json::to_string(&json_rows) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if tokio::fs::write(&tmp, text).await.is_ok() {
        let _ = tokio::fs::rename(tmp, path).await;
    }
}

async fn fetch_fresh_network_points(client: &reqwest::Client) -> Vec<BtcUsdHistoryPoint> {
    let mut lists = Vec::new();
    for days in ["365", "180", "90"] {
        if let Some(points) = fetch_market_chart_from_coingecko(client, days).await {
            lists.push(points);
        }
    }
    if let Some(points) = fetch_binance_daily_page(client, chrono_now_ms()).await {
        lists.push(points);
    }
    merge_points(lists)
}

async fn fetch_bitbo_price_yoy(
    client: &reqwest::Client,
    api_key: &str,
    start_ms: i64,
    end_ms: i64,
) -> Option<Vec<BtcUsdHistoryPoint>> {
    let start_date = utc_date_string(start_ms);
    let end_date = utc_date_string(end_ms);
    let url = format!(
        "{BITBO_PRICE_YOY_URL}?start_date={start_date}&end_date={end_date}&api_key={api_key}"
    );
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        warn!(
            status = %resp.status(),
            "Bitbo price-yoy request failed"
        );
        return None;
    }
    #[derive(Deserialize)]
    struct BitboBody {
        data: Vec<Vec<serde_json::Value>>,
    }
    let body = resp.json::<BitboBody>().await.ok()?;
    let mut out = Vec::new();
    for row in body.data {
        let date = row.first()?.as_str()?;
        let close = parse_json_number(row.get(1)?)?;
        let t = date_string_to_ms(date)?;
        if t > 0 && close.is_finite() && close > 0.0 {
            out.push(BtcUsdHistoryPoint {
                timestamp_millis: t,
                price_usd_per_btc: close,
            });
        }
    }
    if out.len() >= 2 { Some(out) } else { None }
}

fn utc_date_string(ms: i64) -> String {
    use chrono::{TimeZone, Utc};
    Utc.timestamp_millis_opt(ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_string())
}

fn date_string_to_ms(date: &str) -> Option<i64> {
    use chrono::NaiveDate;
    let parsed = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()?;
    parsed.and_hms_opt(0, 0, 0).map(|dt| dt.and_utc().timestamp_millis())
}

async fn fetch_binance_pages_older_than(
    client: &reqwest::Client,
    initial_end_time: i64,
    stop_when_open_time_at_or_before: i64,
) -> Vec<BtcUsdHistoryPoint> {
    if initial_end_time <= stop_when_open_time_at_or_before {
        return Vec::new();
    }
    let mut merged = BTreeMap::new();
    let mut end_time = initial_end_time;
    let mut last_oldest_open = i64::MAX;

    for _ in 0..24 {
        if end_time <= stop_when_open_time_at_or_before {
            break;
        }
        if merged
            .keys()
            .next()
            .is_some_and(|t| *t <= stop_when_open_time_at_or_before)
        {
            break;
        }

        let Some(batch) = fetch_binance_daily_page(client, end_time).await else {
            break;
        };
        if batch.is_empty() {
            break;
        }
        for p in &batch {
            merged.insert(p.timestamp_millis, p.price_usd_per_btc);
        }
        let oldest_open = batch.iter().map(|p| p.timestamp_millis).min().unwrap_or(end_time);
        if oldest_open <= stop_when_open_time_at_or_before {
            break;
        }
        if oldest_open >= last_oldest_open {
            break;
        }
        last_oldest_open = oldest_open;
        end_time = oldest_open - 1;
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    merged
        .into_iter()
        .map(|(timestamp_millis, price_usd_per_btc)| BtcUsdHistoryPoint {
            timestamp_millis,
            price_usd_per_btc,
        })
        .collect()
}

async fn fetch_binance_daily_page(
    client: &reqwest::Client,
    end_time_ms: i64,
) -> Option<Vec<BtcUsdHistoryPoint>> {
    let url = format!(
        "https://api.binance.com/api/v3/klines?symbol=BTCUSDT&interval=1d&endTime={end_time_ms}&limit=1000"
    );
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let rows: Vec<Vec<serde_json::Value>> = resp.json().await.ok()?;
    let mut out = Vec::new();
    for row in rows {
        let t = row.first()?.as_i64()?;
        let close = parse_json_number(row.get(4)?)?;
        if t > 0 && close.is_finite() && close > 0.0 {
            out.push(BtcUsdHistoryPoint {
                timestamp_millis: t,
                price_usd_per_btc: close,
            });
        }
    }
    if out.is_empty() { None } else { Some(out) }
}

fn parse_json_number(value: &serde_json::Value) -> Option<f64> {
    if let Some(s) = value.as_str() {
        s.parse().ok()
    } else {
        value.as_f64()
    }
}

async fn fetch_market_chart_from_coingecko(
    client: &reqwest::Client,
    days: &str,
) -> Option<Vec<BtcUsdHistoryPoint>> {
    let url = format!(
        "https://api.coingecko.com/api/v3/coins/bitcoin/market_chart?vs_currency=usd&days={days}"
    );
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    #[derive(Deserialize)]
    struct ChartBody {
        prices: Vec<[f64; 2]>,
    }
    let body = resp.json::<ChartBody>().await.ok()?;
    parse_price_pairs(body.prices)
}

fn parse_price_pairs(pairs: Vec<[f64; 2]>) -> Option<Vec<BtcUsdHistoryPoint>> {
    let mut out = Vec::new();
    for pair in pairs {
        let t = pair[0] as i64;
        let p = pair[1];
        if t > 0 && p.is_finite() && p > 0.0 {
            out.push(BtcUsdHistoryPoint {
                timestamp_millis: t,
                price_usd_per_btc: p,
            });
        }
    }
    if out.len() >= 2 { Some(out) } else { None }
}
