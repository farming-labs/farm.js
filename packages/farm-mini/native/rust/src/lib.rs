use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

fn escape(out: &mut Vec<u8>, text: &str) {
    let bytes = text.as_bytes();
    let mut start = 0;
    for (i, byte) in bytes.iter().enumerate() {
        let entity: &[u8] = match byte {
            b'&' => b"&amp;",
            b'<' => b"&lt;",
            b'>' => b"&gt;",
            b'"' => b"&quot;",
            b'\'' => b"&#39;",
            _ => continue,
        };
        out.extend_from_slice(&bytes[start..i]);
        out.extend_from_slice(entity);
        start = i + 1;
    }
    out.extend_from_slice(&bytes[start..]);
}

#[napi]
pub fn render(
    lang: String,
    title: String,
    description: Option<String>,
    head: String,
    body: String,
    trusted: bool,
) -> Buffer {
    let mut out = Vec::with_capacity(192 + lang.len() + title.len() + head.len() + body.len());
    out.extend_from_slice(b"<!doctype html><html lang=\"");
    escape(&mut out, &lang);
    out.extend_from_slice(b"\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>");
    escape(&mut out, &title);
    out.extend_from_slice(b"</title>");
    if let Some(description) = description {
        out.extend_from_slice(b"<meta name=\"description\" content=\"");
        escape(&mut out, &description);
        out.extend_from_slice(b"\">");
    }
    out.extend_from_slice(head.as_bytes());
    out.extend_from_slice(b"</head><body>");
    if trusted {
        out.extend_from_slice(body.as_bytes());
    } else {
        escape(&mut out, &body);
    }
    out.extend_from_slice(b"</body></html>");
    out.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_adjacent_entities_and_preserves_utf8() {
        let mut out = Vec::new();
        escape(&mut out, "雪 <&>\"' 🌱");
        assert_eq!(out, "雪 &lt;&amp;&gt;&quot;&#39; 🌱".as_bytes());
    }
}
