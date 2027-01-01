mod http;
use bytes::Bytes;
use http::{Incoming, Outcome, Pages, Routes, finish, fixed, public_path, reply};
use hyper::{Method, StatusCode, header};
use serde::Deserialize;
use std::{env, fs, future::ready, io, sync::Arc};
use tokio::net::TcpListener;

impl Routes for Pages {
    fn serve(
        self: &Arc<Self>,
        request: Incoming,
    ) -> impl Future<Output = Outcome> + Send + 'static + use<> {
        ready(finish(
            request.method() == Method::HEAD,
            fixed(self, &request),
        ))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    kind: Kind,
    body: String,
    #[serde(default)]
    revalidate: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Html,
    Css,
    Js,
    Svg,
}

impl Kind {
    fn mime(&self) -> &'static str {
        match self {
            Self::Html => "text/html; charset=utf-8",
            Self::Css => "text/css; charset=utf-8",
            Self::Js => "text/javascript; charset=utf-8",
            Self::Svg => "image/svg+xml",
        }
    }
}

fn load(bytes: &[u8]) -> io::Result<Pages> {
    let entries: Vec<Entry> = serde_json::from_slice(bytes).map_err(|e| {
        io::Error::other(format!(
            "invalid public export; check the JSON entries: {e}"
        ))
    })?;
    if entries.is_empty() {
        return Err(io::Error::other(
            "empty public export; include at least one entry",
        ));
    }
    let mut pages = Pages::with_capacity(entries.len());
    for entry in entries {
        if !public_path(&entry.path) {
            return Err(io::Error::other(
                "invalid public export path; use a literal path such as /docs/start",
            ));
        }
        let mut response = reply(StatusCode::OK, entry.kind.mime(), Bytes::from(entry.body));
        if entry.revalidate {
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                header::HeaderValue::from_static("public, max-age=0, must-revalidate"),
            );
        }
        if pages.insert(entry.path, response).is_some() {
            return Err(io::Error::other(
                "duplicate public export path; list each URL once",
            ));
        }
    }
    Ok(pages)
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> io::Result<()> {
    let [_, path]: [_; 2] = env::args_os()
        .collect::<Vec<_>>()
        .try_into()
        .map_err(|_| io::Error::other("expected one public export; run mini-static <file.json>"))?;
    let pages = load(&fs::read(path).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("cannot read public export; check the file path: {e}"),
        )
    })?)?;
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    #[cfg(unix)]
    let stop = {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate())?;
        let mut interrupt = signal(SignalKind::interrupt())?;
        async move {
            tokio::select! {
                _ = term.recv() => Ok::<_, io::Error>(()),
                _ = interrupt.recv() => Ok(()),
            }
        }
    };
    #[cfg(not(unix))]
    let stop = tokio::signal::ctrl_c();
    println!("http://{}", listener.local_addr()?);
    http::run(listener, pages, 3, stop).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_literal_paths_are_allowed() {
        for path in ["/", "/docs/get-started", "/v1.2/style.min.css", "/a_b"] {
            assert!(public_path(path));
        }
        for path in [
            "",
            "guide",
            "//",
            "/.",
            "/foo/../bar",
            "/foo/?",
            "/x#id",
            "/page/",
            "/:param",
            "/a%2Fb",
            "/.env",
            "/docs/*",
        ] {
            assert!(!public_path(path), "{path}");
        }
    }
    #[test]
    fn export_is_explicit_and_unambiguous() {
        let json = br#"[{"path":"/","kind":"html","body":"ok"}]"#;
        assert_eq!(load(json).unwrap().len(), 1);
        for json in [
            r#"[]"#,
            r#"[{"path":"/","kind":"html","body":"ok","private":true}]"#,
            r#"[{"path":"/","kind":"pdf","body":"ok"}]"#,
            r#"[{"path":"/","kind":"html","body":1}]"#,
            r#"[{"path":"/","kind":"js","body":""},{"path":"/","kind":"css","body":""}]"#,
        ] {
            assert!(load(json.as_bytes()).is_err());
        }
    }
}
