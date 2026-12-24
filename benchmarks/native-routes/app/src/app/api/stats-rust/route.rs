use serde::Serialize;
use wstd::http::body::IncomingBody;
use wstd::http::server::{Finished, Responder};
use wstd::http::{IntoBody, Request, Response};

#[derive(Serialize)]
struct Stats {
    count: usize,
    sum: i64,
    min: i64,
    max: i64,
    median: i64,
}

#[wstd::http_server]
async fn main(mut request: Request<IncomingBody>, responder: Responder) -> Finished {
    let body = request.body_mut().bytes().await.unwrap();
    let mut numbers: Vec<i64> = serde_json::from_slice(&body).unwrap();
    numbers.sort_unstable();
    let stats = Stats {
        count: numbers.len(),
        sum: numbers.iter().sum(),
        min: numbers[0],
        max: numbers[numbers.len() - 1],
        median: numbers[numbers.len() / 2],
    };
    let response = Response::builder()
        .header("content-type", "application/json")
        .body(serde_json::to_string(&stats).unwrap().into_body())
        .unwrap();
    responder.respond(response).await
}
