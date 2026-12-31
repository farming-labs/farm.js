use bytes::Bytes;
use http_body_util::Full;
use hyper::{
    Method, Request, Response, StatusCode, header, server::conn::http1, service::service_fn,
};
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    server::graceful::GracefulShutdown,
};

use std::{
    collections::HashMap, convert::Infallible, future::Future, io, sync::Arc, time::Duration,
};
use tokio::{
    net::{TcpListener, TcpStream},
    runtime::Builder,
    sync::{OwnedSemaphorePermit, Semaphore, mpsc},
    task::JoinSet,
    time::timeout,
};

pub type Reply = Response<Full<Bytes>>;
pub type Pages = HashMap<String, Reply>;
type Connection = (std::net::TcpStream, OwnedSemaphorePermit);

pub fn public_path(path: &str) -> bool {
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

pub fn reply(status: StatusCode, mime: &'static str, body: Bytes) -> Reply {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, body.len())
        .header(header::CACHE_CONTROL, "private, no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .body(Full::new(body))
        .expect("only static headers and byte lengths are used")
}

pub type Incoming = Request<hyper::body::Incoming>;
pub type Outcome = Result<Reply, Infallible>;

pub trait Routes: Send + Sync + 'static {
    fn serve(
        self: &Arc<Self>,
        request: Incoming,
    ) -> impl Future<Output = Outcome> + Send + 'static + use<Self>;
}

pub fn fixed(pages: &Pages, request: &Incoming) -> Option<Reply> {
    let method = request.method();
    if method != Method::GET && method != Method::HEAD {
        let mut denied = reply(
            StatusCode::METHOD_NOT_ALLOWED,
            "text/plain",
            Bytes::from_static(b"Method Not Allowed"),
        );
        denied
            .headers_mut()
            .insert(header::ALLOW, header::HeaderValue::from_static("GET, HEAD"));
        return Some(denied);
    }

    pages.get(request.uri().path()).cloned()
}

pub fn finish(head: bool, response: Option<Reply>) -> Outcome {
    let mut response = response.unwrap_or_else(|| {
        reply(
            StatusCode::NOT_FOUND,
            "text/plain",
            Bytes::from_static(b"Not Found"),
        )
    });
    if head {
        *response.body_mut() = Full::default();
    }
    Ok(response)
}

async fn worker(
    routes: Arc<impl Routes>,
    mut incoming: mpsc::Receiver<Connection>,
) -> io::Result<()> {
    let drain = GracefulShutdown::new();
    let mut http = http1::Builder::new();
    http.timer(TokioTimer::new())
        .header_read_timeout(Duration::from_secs(30));
    while let Some((socket, permit)) = incoming.recv().await {
        let stream = TcpStream::from_std(socket)?;

        let routes = routes.clone();
        let service = service_fn(move |req| routes.serve(req));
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

pub async fn run(
    listener: TcpListener,
    routes: impl Routes,
    max_workers: usize,
    stop: impl Future<Output = io::Result<()>>,
) -> io::Result<()> {
    let routes = Arc::new(routes);
    tokio::pin!(stop);

    // Hand off each connection once. Its keep-alive requests stay on the same runtime.
    let mut workers = JoinSet::new();
    let mut queues = Vec::new();
    let count = std::thread::available_parallelism()?.get().min(max_workers);
    for _ in 0..count {
        let (tx, rx) = mpsc::channel(64);
        let task = worker(routes.clone(), rx);
        if count == 1 {
            workers.spawn(task);
        } else {
            let runtime = Builder::new_current_thread().enable_all().build()?;
            workers.spawn_blocking(move || runtime.block_on(task));
        }
        queues.push(tx);
    }
    let slots = Arc::new(Semaphore::new(256));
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
