use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use md5::Md5;
use reqwest::blocking::{Client, Response};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn md5_path(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("read {}: {error}", path.display()))?;
    let mut digest = Md5::new();
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(hex(&digest.finalize()))
}

fn sha256_path(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("read {}: {error}", path.display()))?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 1024 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("read {}: {error}", path.display()))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(hex(&digest.finalize()))
}

fn expected_md5(etag: Option<&str>, goog_hash_headers: &[String]) -> Option<String> {
    if let Some(value) = etag.map(|etag| etag.trim().trim_matches('"'))
        && value.len() == 32
        && value.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        return Some(value.to_ascii_lowercase());
    }
    for header in goog_hash_headers {
        for part in header.split(',') {
            if let Some(encoded) = part.trim().strip_prefix("md5=")
                && let Ok(bytes) = STANDARD.decode(encoded)
                && bytes.len() == 16
            {
                return Some(hex(&bytes));
            }
        }
    }
    None
}

fn expected_size(response: &Response) -> Option<u64> {
    response
        .headers()
        .get("x-goog-stored-content-length")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|size| *size > 0)
        .or_else(|| {
            response
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|value| value.to_str().ok())
                .and_then(|value| value.parse::<u64>().ok())
                .filter(|size| *size > 0)
        })
}

fn get_error(response: Response, url: &str) -> Result<Response, String> {
    let status = response.status();
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err(format!("HTTP 404: object not found at {url}"));
    }
    response
        .error_for_status()
        .map_err(|error| format!("HTTP error for {url}: {error}"))
}

fn content_range(value: Option<&str>) -> Option<(u64, u64, Option<u64>)> {
    let value = value?.strip_prefix("bytes ")?;
    let (range, total) = value.split_once('/')?;
    let (start, end) = range.split_once('-')?;
    Some((
        start.parse().ok()?,
        end.parse().ok()?,
        if total == "*" {
            None
        } else {
            total.parse().ok()
        },
    ))
}

fn partial_identity(
    url: &str,
    etag: Option<&str>,
    generation: Option<&str>,
    size: Option<u64>,
) -> String {
    serde_json::json!({"url":url, "etag":etag, "generation":generation, "expected_size":size})
        .to_string()
}

fn remove_partial(partial: &Path, identity: &Path) {
    let _ = fs::remove_file(partial);
    let _ = fs::remove_file(identity);
}

fn install_partial(partial: &Path, identity: &Path, destination: &Path) -> Result<(), String> {
    fs::hard_link(partial, destination).map_err(|error| {
        format!(
            "install {} without replacing an existing raw object: {error}",
            destination.display()
        )
    })?;
    fs::remove_file(partial)
        .map_err(|error| format!("remove staging file {}: {error}", partial.display()))?;
    let _ = fs::remove_file(identity);
    Ok(())
}

/// Download one PG-19 public-bucket object through a verified temporary file.
pub fn download_object(
    url: &str,
    destination: &Path,
    retries: usize,
) -> Result<serde_json::Value, String> {
    if retries == 0 || retries > 10 {
        return Err("retries must be between 1 and 10".to_owned());
    }
    let parsed = reqwest::Url::parse(url).map_err(|error| format!("invalid URL: {error}"))?;
    if parsed.scheme() != "https"
        || parsed.host_str() != Some("storage.googleapis.com")
        || !parsed.path().starts_with("/deepmind-gutenberg/")
    {
        return Err("downloads are restricted to HTTPS objects under storage.googleapis.com/deepmind-gutenberg/".to_owned());
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(600))
        .user_agent("LexiconAtlas/0.1 (PG-19 corpus ingestion)")
        .build()
        .map_err(|error| format!("create HTTP client: {error}"))?;
    download_from_url(url, destination, retries, &client)
}

fn download_from_url(
    url: &str,
    destination: &Path,
    retries: usize,
    client: &Client,
) -> Result<serde_json::Value, String> {
    let head = get_error(
        client
            .head(url)
            .send()
            .map_err(|error| format!("HEAD {url}: {error}"))?,
        url,
    )?;
    let expected_size = expected_size(&head);
    let etag = head
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);
    let goog_hash_headers: Vec<String> = head
        .headers()
        .get_all("x-goog-hash")
        .iter()
        .filter_map(|value| value.to_str().ok().map(str::to_owned))
        .collect();
    let remote_md5 = expected_md5(etag.as_deref(), &goog_hash_headers);
    let generation = head
        .headers()
        .get("x-goog-generation")
        .and_then(|value| value.to_str().ok());
    let metageneration = head
        .headers()
        .get("x-goog-metageneration")
        .and_then(|value| value.to_str().ok());
    let identity = partial_identity(url, etag.as_deref(), generation, expected_size);

    if destination.is_file() {
        let local_size = destination
            .metadata()
            .map_err(|error| format!("stat {}: {error}", destination.display()))?
            .len();
        let size_matches = expected_size.is_none_or(|expected| expected == local_size);
        let digest_matches = match remote_md5.as_deref() {
            Some(expected) => md5_path(destination)?.eq_ignore_ascii_case(expected),
            None => true,
        };
        if local_size > 0 && size_matches && digest_matches {
            let partial = PathBuf::from(format!("{}.part", destination.display()));
            let identity_path = PathBuf::from(format!("{}.meta", partial.display()));
            remove_partial(&partial, &identity_path);
            return Ok(
                serde_json::json!({"status":"reused", "url":url, "path":destination.display().to_string(), "bytes":local_size, "etag":etag, "generation":generation, "metageneration":metageneration, "md5_verified":remote_md5.is_some(), "sha256":sha256_path(destination)?}),
            );
        }
        return Err(format!(
            "existing raw object {} does not match the current GCS metadata and was preserved; remove it explicitly to fetch this upstream revision",
            destination.display()
        ));
    }
    if destination.exists() {
        return Err(format!(
            "destination {} exists and is not a regular file",
            destination.display()
        ));
    }

    if let Some(parent) = destination.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("create {}: {error}", parent.display()))?;
    }
    let temporary = PathBuf::from(format!("{}.part", destination.display()));
    let identity_path = PathBuf::from(format!("{}.meta", temporary.display()));
    let has_resume_validator = etag.is_some() || generation.is_some();
    let existing_identity = fs::read_to_string(&identity_path).ok();
    if !has_resume_validator || existing_identity.as_deref() != Some(identity.as_str()) {
        remove_partial(&temporary, &identity_path);
    }
    if has_resume_validator && !temporary.exists() {
        let identity_tmp = PathBuf::from(format!("{}.tmp", identity_path.display()));
        fs::write(&identity_tmp, &identity)
            .map_err(|error| format!("write {}: {error}", identity_tmp.display()))?;
        fs::rename(&identity_tmp, &identity_path)
            .map_err(|error| format!("install {}: {error}", identity_path.display()))?;
    }
    let partial_bytes = temporary
        .metadata()
        .map(|metadata| metadata.len())
        .unwrap_or(0);
    if partial_bytes == 0 || expected_size.is_some_and(|size| partial_bytes > size) {
        remove_partial(&temporary, &identity_path);
    } else if expected_size == Some(partial_bytes) {
        if let Some(expected) = remote_md5.as_deref()
            && md5_path(&temporary)?.eq_ignore_ascii_case(expected)
        {
            install_partial(&temporary, &identity_path, destination)?;
            return Ok(
                serde_json::json!({"status":"resumed", "url":url, "path":destination.display().to_string(), "bytes":partial_bytes, "etag":etag, "generation":generation, "metageneration":metageneration, "attempts":0, "md5_verified":true, "sha256":sha256_path(destination)?}),
            );
        }
        remove_partial(&temporary, &identity_path);
    }
    let mut last_error = String::new();
    for attempt in 0..retries {
        let result = (|| {
            let resume_from = if has_resume_validator {
                temporary
                    .metadata()
                    .map(|metadata| metadata.len())
                    .unwrap_or(0)
            } else {
                0
            };
            let mut request = client.get(url);
            if resume_from > 0 {
                request = request.header(reqwest::header::RANGE, format!("bytes={resume_from}-"));
                if let Some(etag) = etag.as_deref() {
                    request = request.header(reqwest::header::IF_RANGE, etag);
                }
            }
            let response = get_error(
                request
                    .send()
                    .map_err(|error| format!("GET {url}: {error}"))?,
                url,
            )?;
            let response_etag = response
                .headers()
                .get(reqwest::header::ETAG)
                .and_then(|value| value.to_str().ok());
            if etag
                .as_deref()
                .is_some_and(|expected| response_etag.is_some_and(|actual| actual != expected))
            {
                remove_partial(&temporary, &identity_path);
                return Err(
                    "source ETag changed between HEAD and GET; partial object discarded".to_owned(),
                );
            }
            let response_generation = response
                .headers()
                .get("x-goog-generation")
                .and_then(|value| value.to_str().ok());
            if generation.is_some_and(|expected| {
                response_generation.is_some_and(|actual| actual != expected)
            }) {
                remove_partial(&temporary, &identity_path);
                return Err(
                    "source generation changed between HEAD and GET; partial object discarded"
                        .to_owned(),
                );
            }
            let append = if response.status() == reqwest::StatusCode::PARTIAL_CONTENT {
                let range = response
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|value| value.to_str().ok());
                let Some((start, _end, total)) = content_range(range) else {
                    remove_partial(&temporary, &identity_path);
                    return Err(
                        "server returned an invalid Content-Range; partial object discarded"
                            .to_owned(),
                    );
                };
                if start != resume_from
                    || expected_size.is_some_and(|expected| total != Some(expected))
                {
                    remove_partial(&temporary, &identity_path);
                    return Err(
                        "server returned a mismatched Content-Range; partial object discarded"
                            .to_owned(),
                    );
                }
                true
            } else {
                false
            };
            let mut options = OpenOptions::new();
            options.write(true).create(true);
            if append {
                options.append(true);
            } else {
                options.truncate(true);
            }
            let mut output = options
                .open(&temporary)
                .map_err(|error| format!("open {}: {error}", temporary.display()))?;
            let mut response = response;
            std::io::copy(&mut response, &mut output)
                .map_err(|error| format!("stream {url}: {error}"))?;
            output
                .flush()
                .map_err(|error| format!("flush {}: {error}", temporary.display()))?;
            output
                .sync_all()
                .map_err(|error| format!("sync {}: {error}", temporary.display()))?;
            let bytes = output
                .metadata()
                .map_err(|error| format!("stat {}: {error}", temporary.display()))?
                .len();
            drop(output);
            if bytes == 0 {
                return Err("downloaded object is empty".to_owned());
            }
            if expected_size.is_some_and(|expected| expected != bytes) {
                return Err(format!(
                    "incomplete object: expected {} bytes, received {bytes}",
                    expected_size.unwrap()
                ));
            }
            if let Some(expected) = remote_md5.as_deref() {
                let actual = md5_path(&temporary)?;
                if !actual.eq_ignore_ascii_case(expected) {
                    remove_partial(&temporary, &identity_path);
                    return Err(format!(
                        "download MD5 {actual} does not match GCS checksum {expected}; partial object discarded"
                    ));
                }
            }
            install_partial(&temporary, &identity_path, destination)?;
            Ok(bytes)
        })();
        match result {
            Ok(bytes) => {
                return Ok(
                    serde_json::json!({"status":"downloaded", "url":url, "path":destination.display().to_string(), "bytes":bytes, "etag":etag, "generation":generation, "metageneration":metageneration, "attempts":attempt + 1, "md5_verified":remote_md5.is_some(), "sha256":sha256_path(destination)?}),
                );
            }
            Err(error) => {
                if error.starts_with("HTTP 404:") {
                    remove_partial(&temporary, &identity_path);
                    return Err(error);
                }
                last_error = error;
                if attempt + 1 < retries {
                    thread::sleep(Duration::from_secs(1_u64 << attempt));
                }
            }
        }
    }
    Err(format!(
        "download failed after {retries} attempts: {last_error}"
    ))
}

#[cfg(test)]
mod tests {
    use super::{download_from_url, expected_md5, hex, partial_identity};
    use md5::{Digest, Md5};
    use reqwest::blocking::Client;
    use std::fs;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::time::{SystemTime, UNIX_EPOCH};

    static NEXT_TEST_ID: AtomicU64 = AtomicU64::new(0);

    fn read_request(stream: &mut TcpStream) -> String {
        let mut request = Vec::new();
        let mut buffer = [0_u8; 1024];
        loop {
            let read = stream.read(&mut buffer).unwrap();
            if read == 0 {
                break;
            }
            request.extend_from_slice(&buffer[..read]);
            if request.windows(4).any(|window| window == b"\r\n\r\n") {
                break;
            }
        }
        String::from_utf8_lossy(&request).into_owned()
    }

    fn test_dir() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!(
            "lexicon-download-{}-{nonce}-{}",
            std::process::id(),
            NEXT_TEST_ID.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn only_treats_a_hex_gcs_etag_as_an_md5_checksum() {
        assert_eq!(
            expected_md5(Some("\"d41d8cd98f00b204e9800998ecf8427e\""), &[]),
            Some("d41d8cd98f00b204e9800998ecf8427e".to_owned())
        );
        assert_eq!(expected_md5(Some("W/\"composite-etag\""), &[]), None);
        assert_eq!(expected_md5(None, &[]), None);
        assert_eq!(
            expected_md5(
                None,
                &[
                    "crc32c=Pum1rQ==".to_owned(),
                    "md5=1ZNxzsGTH0YzpQanZrk4LQ==".to_owned()
                ]
            ),
            Some("d59371cec1931f4633a506a766b9382d".to_owned())
        );
    }

    #[test]
    fn resumes_a_matching_partial_with_http_range_and_installs_it() {
        let content = b"PG-19 historical corpus bytes";
        let checksum = hex(&Md5::digest(content));
        let etag = format!("\"{checksum}\"");
        let generation = "1568720035675954";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let resume_from = 9;
        let server_etag = etag.clone();
        let server = std::thread::spawn(move || {
            let (mut head_stream, _) = listener.accept().unwrap();
            let head_request = read_request(&mut head_stream);
            assert!(head_request.starts_with("HEAD /object HTTP/1.1"));
            write!(head_stream, "HTTP/1.1 200 OK\r\nContent-Length: 0\r\nx-goog-stored-content-length: {}\r\nETag: {}\r\nx-goog-generation: {}\r\nConnection: close\r\n\r\n", content.len(), server_etag, generation).unwrap();

            let (mut get_stream, _) = listener.accept().unwrap();
            let get_request = read_request(&mut get_stream);
            let get_request = get_request.to_ascii_lowercase();
            assert!(get_request.contains(&format!("range: bytes={resume_from}-")));
            assert!(
                get_request.contains(&format!("if-range: {}", server_etag.to_ascii_lowercase()))
            );
            let remainder = &content[resume_from..];
            write!(get_stream, "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nETag: {}\r\nx-goog-generation: {}\r\nConnection: close\r\n\r\n", remainder.len(), resume_from, content.len() - 1, content.len(), server_etag, generation).unwrap();
            get_stream.write_all(remainder).unwrap();
        });

        let directory = test_dir();
        let destination = directory.join("book.txt");
        let partial = PathBuf::from(format!("{}.part", destination.display()));
        let identity_path = PathBuf::from(format!("{}.meta", partial.display()));
        fs::write(&partial, &content[..resume_from]).unwrap();
        let url = format!("http://{address}/object");
        fs::write(
            &identity_path,
            partial_identity(
                &url,
                Some(&etag),
                Some(generation),
                Some(content.len() as u64),
            ),
        )
        .unwrap();

        let client = Client::builder().no_proxy().build().unwrap();
        let report = download_from_url(&url, &destination, 1, &client).unwrap();
        server.join().unwrap();
        assert_eq!(fs::read(&destination).unwrap(), content);
        assert!(!partial.exists());
        assert!(!identity_path.exists());
        assert_eq!(report["status"], "downloaded");
        assert_eq!(report["bytes"], content.len());
        fs::remove_dir_all(directory).unwrap();
    }
}
