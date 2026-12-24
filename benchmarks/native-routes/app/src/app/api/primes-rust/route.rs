use wstd::http::body::IncomingBody;
use wstd::http::server::{Finished, Responder};
use wstd::http::{IntoBody, Request, Response};

fn is_prime(candidate: u32) -> bool {
    let mut divisor = 2;
    while divisor * divisor <= candidate {
        if candidate % divisor == 0 {
            return false;
        }
        divisor += 1;
    }
    true
}

#[wstd::http_server]
async fn main(request: Request<IncomingBody>, responder: Responder) -> Finished {
    let query = request.uri().query().unwrap_or_default();
    let limit: u32 = query
        .split('&')
        .find_map(|pair| pair.strip_prefix("limit="))
        .and_then(|value| value.parse().ok())
        .unwrap_or_default();
    let primes = (2..limit).filter(|&candidate| is_prime(candidate)).count();
    let response = Response::builder()
        .header("content-type", "application/json")
        .body(format!(r#"{{"limit":{limit},"primes":{primes}}}"#).into_body())
        .unwrap();
    responder.respond(response).await
}
