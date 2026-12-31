use bytes::Bytes;
use http_body_util::Full;
use hyper::{
    Method, Request, Response, StatusCode, header, server::conn::http1, service::service_fn,
};
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    server::graceful::GracefulShutdown,
};
use serde::Deserialize;
use std::{
    collections::HashMap, convert::Infallible, env, fs, future::ready, io, sync::Arc,
    time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    runtime::Builder,
    sync::{OwnedSemaphorePermit, Semaphore, mpsc},
    task::JoinSet,
    time::timeout,
};

type Reply = Response<Full<Bytes>>;
type Pages = HashMap<String, Reply>;
type Connection = (std::net::TcpStream, OwnedSemaphorePermit);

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

fn public_path(path: &str) -> bool {
    path == "/"
        || path.strip_prefix('/').is_some_and(|rest| {
            rest.split(['/', '.']).all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
            })
        })
}

fn reply(status: StatusCode, mime: &'static str, body: Bytes) -> Reply {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, body.len())
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Full::new(body))
        .expect("only static headers and byte lengths are used")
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

fn serve(pages: &Pages, method: &Method, path: &str) -> Reply {
    if method != Method::GET && method != Method::HEAD {
        let mut denied = reply(
            StatusCode::METHOD_NOT_ALLOWED,
            "text/plain",
            Bytes::from_static(b"Method Not Allowed"),
        );
        denied
            .headers_mut()
            .insert(header::ALLOW, header::HeaderValue::from_static("GET, HEAD"));
        return denied;
    }
    let mut response = pages.get(path).cloned().unwrap_or_else(|| {
        reply(
            StatusCode::NOT_FOUND,
            "text/plain",
            Bytes::from_static(b"Not Found"),
        )
    });
    if method == Method::HEAD {
        *response.body_mut() = Full::default();
    }
    response
}

async fn worker(pages: Arc<Pages>, mut incoming: mpsc::Receiver<Connection>) -> io::Result<()> {
    let drain = GracefulShutdown::new();
    let mut http = http1::Builder::new();
    http.timer(TokioTimer::new())
        .header_read_timeout(Duration::from_secs(30));
    while let Some((socket, permit)) = incoming.recv().await {
        let stream = TcpStream::from_std(socket)?;
        let files = pages.clone();
        let service = service_fn(move |req: Request<hyper::body::Incoming>| {
            ready(Ok::<_, Infallible>(serve(
                &files,
                req.method(),
                req.uri().path(),
            )))
        });
        let connection = drain.watch(http.serve_connection(TokioIo::new(stream), service));
        tokio::spawn(async move {
            let _permit = permit;
            if let Err(error) = connection.await {
                eprintln!("connection failed: {error}")
            }
        });
    }
    timeout(Duration::from_secs(5), drain.shutdown()).await?;
    Ok(())
}

async fn dispatch(
    listener: &TcpListener,
    queue: &mpsc::Sender<Connection>,
    slots: Arc<Semaphore>,
) -> io::Result<()> {
    let permit = slots
        .acquire_owned()
        .await
        .expect("the listener owns the semaphore");
    let (socket, _) = listener.accept().await?;
    socket.set_nodelay(true)?;
    queue
        .send((socket.into_std()?, permit))
        .await
        .map_err(|_| io::Error::other("worker stopped; restart the listener"))
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> io::Result<()> {
    let [_, path]: [_; 2] = env::args_os()
        .collect::<Vec<_>>()
        .try_into()
        .map_err(|_| io::Error::other("expected one public export; run mini-static <file.json>"))?;
    let pages = Arc::new(load(&fs::read(path).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("cannot read public export; check the file path: {e}"),
        )
    })?)?);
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
    tokio::pin!(stop);

    // Hand off each connection once. Its keep-alive requests stay on the same runtime.
    let mut workers = JoinSet::new();
    let mut queues = Vec::new();
    for _ in 0..std::thread::available_parallelism()?.get().min(3) {
        let (tx, rx) = mpsc::channel(64);
        let runtime = Builder::new_current_thread().enable_all().build()?;
        let files = pages.clone();
        workers.spawn_blocking(move || runtime.block_on(worker(files, rx)));
        queues.push(tx);
    }
    let slots = Arc::new(Semaphore::new(256));
    println!("http://{}", listener.local_addr()?);
    for queue in queues.iter().cycle() {
        tokio::select! {
            stopped = &mut stop => {
                stopped?;
                break;
            }
            result = dispatch(&listener, queue, slots.clone()) => result?,
            Some(outcome) = workers.join_next() => {
                outcome??;
                return Err(io::Error::other("unexpected worker exit; restart the listener"));
            }
        }
    }
    drop(listener);
    drop(queues);
    while let Some(outcome) = workers.join_next().await {
        outcome??;
    }
    Ok(())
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
