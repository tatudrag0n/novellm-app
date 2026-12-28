use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::{redirect, Client, Method, Url};
use serde::Serialize;
use serde_json::Value;
use std::time::Duration;

#[derive(Serialize)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

pub struct HttpState {
    client: Client,
}

pub fn safe_redirect_policy() -> redirect::Policy {
    redirect::Policy::custom(|attempt| {
        let scheme = attempt.url().scheme();
        if scheme != "http" && scheme != "https" {
            return attempt.error("disallowed redirect scheme");
        }
        if attempt.previous().len() >= 10 {
            return attempt.error("too many redirects");
        }
        attempt.follow()
    })
}

impl HttpState {
    pub fn new() -> Result<Self, String> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(20))
            .timeout(Duration::from_secs(300))
            .redirect(safe_redirect_policy())
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {}", e))?;
        Ok(Self { client })
    }
}

fn parse_headers(headers_json: &str) -> Result<HeaderMap, String> {
    let mut map = HeaderMap::new();
    let trimmed = headers_json.trim();
    if trimmed.is_empty() {
        return Ok(map);
    }

    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|_| "Invalid headersJson: expected JSON object".to_string())?;
    let obj = parsed
        .as_object()
        .ok_or_else(|| "Invalid headersJson: expected JSON object".to_string())?;

    for (key, value) in obj {
        let lower = key.trim().to_ascii_lowercase();
        // Let reqwest manage Host and Content-Length to avoid redirect/framing errors.
        if lower == "host" || lower == "content-length" {
            continue;
        }
        let name = HeaderName::from_bytes(key.trim().as_bytes())
            .map_err(|_| format!("Invalid header name: {}", key.trim()))?;
        let val_str = match value {
            Value::String(s) => s.clone(),
            Value::Null => continue,
            other => other.to_string(),
        };
        // Do not include header values in error messages to avoid leaking credentials.
        let header_val = HeaderValue::from_str(&val_str)
            .map_err(|_| format!("Invalid header value for '{}'", key.trim()))?;
        map.append(name, header_val);
    }
    Ok(map)
}

#[tauri::command]
pub async fn http_request(
    state: tauri::State<'_, HttpState>,
    method: String,
    url: String,
    headers_json: String,
    body: Option<String>,
) -> Result<HttpResponse, String> {
    let parsed_url = match Url::parse(url.trim()) {
        Ok(u) => u,
        Err(_) => {
            return Ok(HttpResponse {
                status: 0,
                body: "Invalid URL".to_string(),
            });
        }
    };

    if parsed_url.scheme() != "http" && parsed_url.scheme() != "https" {
        return Ok(HttpResponse {
            status: 0,
            body: format!("Disallowed URL scheme: {}", parsed_url.scheme()),
        });
    }

    let method_upper = method.trim().to_ascii_uppercase();
    let req_method = match Method::from_bytes(method_upper.as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            return Ok(HttpResponse {
                status: 0,
                body: format!("Invalid HTTP method: {}", method),
            });
        }
    };

    let headers = match parse_headers(&headers_json) {
        Ok(h) => h,
        Err(msg) => {
            return Ok(HttpResponse {
                status: 0,
                body: msg,
            });
        }
    };

    let mut req = state.client.request(req_method, parsed_url).headers(headers);
    if let Some(b) = body {
        req = req.body(b);
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(e) => {
            // Strip URL so query parameters (e.g. API keys) are never leaked in error text.
            return Ok(HttpResponse {
                status: 0,
                body: e.without_url().to_string(),
            });
        }
    };

    let status = resp.status().as_u16();
    let text = match resp.text().await {
        Ok(t) => t,
        Err(e) => {
            return Ok(HttpResponse {
                status: 0,
                body: e.without_url().to_string(),
            });
        }
    };

    Ok(HttpResponse { status, body: text })
}
