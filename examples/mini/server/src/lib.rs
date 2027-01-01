#![cfg(feature = "live")]

mod http;

use bytes::Bytes;
use http::{Incoming, Outcome, Pages, Reply, Routes, finish, fixed, public_path, reply};
use http_body_util::Full;
use hyper::{Method, Response, StatusCode, header, http::request::Parts};
use napi::{
    Env, Error, Result, Status,
    bindgen_prelude::{Buffer, External, FnArgs, Object, Uint8ArraySlice},
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
};
use napi_derive::napi;
use std::{collections::HashSet, net::TcpListener, sync::Arc, time::Duration};
use tokio::{
    runtime::Builder,
    sync::{OwnedSemaphorePermit, Semaphore, oneshot, watch},
    time::timeout,
};

type Headers = Vec<(String, String)>;
type File = (String, u16, Headers, Buffer);
type Args = FnArgs<(External<Option<Pending>>, String, bool, Headers)>;
type Render = ThreadsafeFunction<Args, (), Args, Status, false>;

pub struct Pending {
    tx: oneshot::Sender<Reply>,
    _permit: OwnedSemaphorePermit,
}

struct App {
    files: Pages,
    paths: Option<HashSet<String>>,
    render: Render,
    slots: Arc<Semaphore>,
}

fn error(status: StatusCode) -> Reply {
    reply(
        status,
        "text/plain",
        Bytes::from_static(status.canonical_reason().unwrap_or("Error").as_bytes()),
    )
}

impl Routes for App {
    fn serve(
        self: &Arc<Self>,
        request: Incoming,
    ) -> impl Future<Output = Outcome> + Send + 'static + use<> {
        let app = self.clone();
        async move {
            let head = request.method() == Method::HEAD;
            if let Some(response) = fixed(&app.files, &request) {
                return finish(head, Some(response));
            }
            let (parts, _) = request.into_parts();
            finish(head, app.render(parts).await)
        }
    }
}

impl App {
    async fn render(&self, parts: Parts) -> Option<Reply> {
        let path = parts.uri.path();
        if self
            .paths
            .as_ref()
            .is_some_and(|paths| !paths.contains(path))
        {
            return None;
        }
        let target = parts.uri.path_and_query()?.as_str().to_owned();
        if !target.starts_with('/') {
            return Some(error(StatusCode::BAD_REQUEST));
        }
        let Ok(permit) = self.slots.clone().try_acquire_owned() else {
            return Some(error(StatusCode::SERVICE_UNAVAILABLE));
        };
        let headers = parts
            .headers
            .iter()
            .map(|(name, value)| {
                (
                    name.as_str().to_owned(),
                    value.as_bytes().iter().copied().map(char::from).collect(),
                )
            })
            .collect();
        let (tx, rx) = oneshot::channel();
        let pending = External::new(Some(Pending {
            tx,
            _permit: permit,
        }));
        let args = (pending, target, parts.method == Method::HEAD, headers).into();
        if self
            .render
            .call(args, ThreadsafeFunctionCallMode::NonBlocking)
            != Status::Ok
        {
            return Some(error(StatusCode::SERVICE_UNAVAILABLE));
        }
        Some(match timeout(Duration::from_secs(30), rx).await {
            Ok(Ok(response)) => response,
            Ok(Err(_)) => error(StatusCode::INTERNAL_SERVER_ERROR),
            Err(_) => error(StatusCode::GATEWAY_TIMEOUT),
        })
    }
}

fn buffered(status: u16, headers: Headers, body: &[u8]) -> Result<Reply> {
    let mut builder = Response::builder().status(status);
    for (name, value) in headers {
        let name = header::HeaderName::try_from(name)
            .map_err(|_| Error::from_reason("invalid header name; check the response headers"))?;
        match name.as_str() {
            "content-length" => continue,
            "connection" | "keep-alive" | "proxy-connection" | "transfer-encoding" | "upgrade"
            | "te" | "trailer" => {
                return Err(Error::from_reason(
                    "invalid response header; leave connection handling to the server",
                ));
            }
            _ => (),
        }
        let value = value
            .chars()
            .map(u8::try_from)
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(|_| Error::from_reason("invalid header value; use a byte string"))?;
        builder = builder.header(name, value);
    }
    if !matches!(status, 204 | 304) {
        builder = builder.header(header::CONTENT_LENGTH, body.len());
    }
    builder
        .body(Full::new(Bytes::copy_from_slice(body)))
        .map_err(|_| Error::from_reason("invalid response; check the status and headers"))
}

// Copy the view on the JS thread. The renderer may reuse its storage as soon as this returns.
#[napi]
pub fn respond(
    pending: &mut External<Option<Pending>>,
    status: u16,
    body: Uint8ArraySlice,
    headers: Option<Headers>,
) -> Result<()> {
    let response = match headers {
        Some(headers) => buffered(status, headers, &body)?,
        None if status == 200 => reply(
            StatusCode::OK,
            "text/html; charset=utf-8",
            Bytes::copy_from_slice(&body),
        ),
        None if status == 404 => error(StatusCode::NOT_FOUND),
        None => error(StatusCode::INTERNAL_SERVER_ERROR),
    };
    if let Some(pending) = pending.take() {
        // A client can disconnect or time out while its render is still in progress.
        let _ = pending.tx.send(response);
    }
    Ok(())
}

#[napi]
pub fn listen<'a>(
    env: &'a Env,
    port: u16,
    files: Vec<File>,
    paths: Option<Vec<String>>,
    render: Render,
) -> Result<Object<'a>> {
    let mut pages = Pages::new();
    for (path, status, headers, body) in files {
        if !public_path(&path)
            || pages
                .insert(path, buffered(status, headers, &body)?)
                .is_some()
        {
            return Err(Error::from_reason(
                "invalid public path; use a unique literal path such as /docs/start",
            ));
        }
    }
    let paths = paths.map(|entries| entries.into_iter().collect::<HashSet<_>>());
    if paths.as_ref().is_some_and(|paths| {
        paths
            .iter()
            .any(|path| !public_path(path) || pages.contains_key(path))
    }) {
        return Err(Error::from_reason(
            "invalid live path; use a literal path outside the public files",
        ));
    }
    let app = App {
        files: pages,
        paths,
        render,
        slots: Arc::new(Semaphore::new(256)),
    };
    let socket = TcpListener::bind(("127.0.0.1", port))?;
    socket.set_nonblocking(true)?;
    let runtime = Builder::new_current_thread().enable_all().build()?;
    let listener = {
        let _guard = runtime.enter();
        tokio::net::TcpListener::from_std(socket)?
    };
    let (stop, mut stopped) = watch::channel(false);
    let mut server = Object::new(env)?;
    server.set("port", listener.local_addr()?.port())?;
    server.set(
        "stop",
        env.create_function_from_closure::<(), (), _>("stop", move |_| {
            stop.send_replace(true);
            Ok(())
        })?,
    )?;
    let (closed, promise) = env.create_deferred()?;
    server.set("closed", promise)?;
    std::thread::Builder::new()
        .name("mini-http".into())
        .spawn(move || {
            // All live renders go to one JS environment, so keep HTTP on this thread.
            let result = runtime.block_on(http::run(listener, app, 1, async {
                let _ = stopped.changed().await;
                Ok(())
            }));
            match result {
                Ok(()) => closed.resolve(|_| Ok(())),
                Err(e) => closed.reject(e.into()),
            }
        })?;
    Ok(server)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_listener_owns_response_framing() {
        let headers = vec![
            ("Content-Length".to_string(), "1".to_string()),
            ("set-cookie".to_string(), "a=1".to_string()),
            ("set-cookie".to_string(), "b=2".to_string()),
        ];
        let response = buffered(200, headers, "雪".as_bytes()).unwrap();
        let lengths = response.headers().get_all(header::CONTENT_LENGTH);
        assert_eq!(lengths.iter().count(), 1);
        assert_eq!(response.headers()[header::CONTENT_LENGTH], "3");
        assert_eq!(
            response
                .headers()
                .get_all(header::SET_COOKIE)
                .iter()
                .count(),
            2
        );
        for name in ["Connection", "Transfer-Encoding", "upgrade", "Trailer"] {
            assert!(buffered(200, vec![(name.into(), "value".into())], &[]).is_err());
        }
        for status in [204, 304] {
            let response = buffered(status, vec![], &[]).unwrap();
            assert!(!response.headers().contains_key(header::CONTENT_LENGTH));
        }
    }
}
