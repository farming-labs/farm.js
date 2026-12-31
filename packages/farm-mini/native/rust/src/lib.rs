use napi::{Env, JsString, JsValue, Result, bindgen_prelude::Buffer, check_status, sys};
use napi_derive::napi;

fn entity(byte: u8) -> Option<&'static [u8]> {
    Some(match byte {
        b'&' => b"&amp;",
        b'<' => b"&lt;",
        b'>' => b"&gt;",
        b'"' => b"&quot;",
        b'\'' => b"&#39;",
        _ => return None,
    })
}

fn escape(out: &mut Vec<u8>, bytes: &[u8]) {
    let mut start = 0;
    for (i, &byte) in bytes.iter().enumerate() {
        let Some(escaped) = entity(byte) else {
            continue;
        };
        out.extend_from_slice(&bytes[start..i]);
        out.extend_from_slice(escaped);
        start = i + 1;
    }
    out.extend_from_slice(&bytes[start..]);
}

const END: &[u8] = b"</body></html>";

fn too_large() -> napi::Error {
    napi::Error::from_reason("document too large; reduce the page size")
}

fn append_body(env: Env, body: JsString<'_>, out: &mut Vec<u8>, trusted: bool) -> Result<()> {
    // One UTF-16 code unit needs at most three UTF-8 bytes. A surrogate
    // pair needs four bytes in total. Node-API also writes a trailing NUL.
    let units = body.utf16_len()?;
    let space = units
        .checked_mul(3)
        .and_then(|n| n.checked_add(1))
        .ok_or_else(too_large)?;
    let start = out.len();
    out.try_reserve_exact(space.checked_add(END.len()).ok_or_else(too_large)?)
        .map_err(|_| too_large())?;
    out.resize(start + space, 0);
    let output = &mut out[start..];
    let mut written = 0;
    // SAFETY: the string and environment belong to this call. Node-API
    // writes synchronously within the supplied slice and retains no pointer.
    check_status!(unsafe {
        sys::napi_get_value_string_utf8(
            env.raw(),
            body.raw(),
            output.as_mut_ptr().cast(),
            output.len(),
            &mut written,
        )
    })?;
    if written < units || written >= space {
        return Err(napi::Error::from_reason(
            "invalid UTF-8 byte count; check the Node-API runtime",
        ));
    }
    out.truncate(start + written);
    if !trusted && let Some(index) = out[start..].iter().position(|&b| entity(b).is_some()) {
        let tail = out.split_off(start + index);
        escape(out, &tail);
    }
    Ok(())
}

#[napi]
pub fn render(
    env: Env,
    lang: String,
    title: String,
    description: Option<String>,
    head: String,
    body: JsString<'_>,
    trusted: bool,
) -> Result<Buffer> {
    let header = 192
        + lang.len()
        + title.len()
        + description.as_ref().map_or(0, |s| s.len() + 36)
        + head.len();
    let mut out = Vec::with_capacity(header);
    out.extend_from_slice(b"<!doctype html><html lang=\"");
    escape(&mut out, lang.as_bytes());
    out.extend_from_slice(b"\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>");
    escape(&mut out, title.as_bytes());
    out.extend_from_slice(b"</title>");
    if let Some(description) = description {
        out.extend_from_slice(b"<meta name=\"description\" content=\"");
        escape(&mut out, description.as_bytes());
        out.extend_from_slice(b"\">");
    }
    out.extend_from_slice(head.as_bytes());
    out.extend_from_slice(b"</head><body>");
    append_body(env, body, &mut out, trusted)?;
    out.extend_from_slice(END);
    out.shrink_to_fit();
    Ok(out.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_adjacent_entities_and_preserves_utf8() {
        let mut out = Vec::new();
        escape(&mut out, "雪 <&>\"' 🌱".as_bytes());
        assert_eq!(out, "雪 &lt;&amp;&gt;&quot;&#39; 🌱".as_bytes());
    }
}
