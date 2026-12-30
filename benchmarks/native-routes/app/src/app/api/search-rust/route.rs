// Ranks 2,000 generated names by edit distance to `q`, as a typo-tolerant search does.
use serde::Serialize;
use wstd::http::body::IncomingBody;
use wstd::http::server::{Finished, Responder};
use wstd::http::{IntoBody, Request, Response};

#[derive(Serialize, PartialEq, Eq, PartialOrd, Ord)]
struct Match {
    #[serde(skip)]
    rank: usize,
    name: String,
    distance: usize,
}

fn names() -> Vec<String> {
    let mut seed: u32 = 42;
    let mut next = || {
        seed = (seed * 1_103 + 12_345) % 1_000_003;
        seed
    };
    (0..2_000)
        .map(|_| {
            let length = 5 + next() % 10;
            (0..length).map(|_| char::from(b'a' + (next() % 26) as u8)).collect()
        })
        .collect()
}

fn distance(a: &str, b: &str) -> usize {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut previous: Vec<usize> = (0..=b.len()).collect();
    let mut current = vec![0; b.len() + 1];
    for (i, x) in a.iter().enumerate() {
        current[0] = i + 1;
        for (j, y) in b.iter().enumerate() {
            let cost = usize::from(x != y);
            current[j + 1] = (previous[j + 1] + 1).min(current[j] + 1).min(previous[j] + cost);
        }
        std::mem::swap(&mut previous, &mut current);
    }
    previous[b.len()]
}

#[wstd::http_server]
async fn main(request: Request<IncomingBody>, responder: Responder) -> Finished {
    let query = request.uri().query().unwrap_or_default();
    let q = query.split('&').find_map(|pair| pair.strip_prefix("q=")).unwrap_or_default();
    let mut matches: Vec<Match> = names()
        .into_iter()
        .map(|name| {
            let distance = distance(q, &name);
            Match { rank: distance, name, distance }
        })
        .collect();
    matches.sort_unstable();
    matches.truncate(5);
    let response = Response::builder()
        .header("content-type", "application/json")
        .body(serde_json::to_string(&matches).unwrap().into_body())
        .unwrap();
    responder.respond(response).await
}
