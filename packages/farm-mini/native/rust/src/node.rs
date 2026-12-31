use napi::{JsString, JsValue, Result, bindgen_prelude::Buffer, check_status, sys};
use napi_derive::napi;

use super::{entity, escape};

const END: &[u8] = b"</body></html>";

fn too_large() -> napi::Error {
    napi::Error::from_reason("document too large; reduce the page size")
}

fn append_body(
    body: JsString<'_>,
    out: &mut Vec<u8>,
    trusted: bool,
    trailing: usize,
) -> Result<()> {
    // One UTF-16 code unit needs at most three UTF-8 bytes. A surrogate
    // pair needs four bytes in total. Node-API also writes a trailing NUL.
    let units = body.utf16_len()?;
    let space = units
        .checked_mul(3)
        .and_then(|n| n.checked_add(1))
        .ok_or_else(too_large)?;
    let start = out.len();
    out.try_reserve_exact(space.checked_add(trailing).ok_or_else(too_large)?)
        .map_err(|_| too_large())?;
    let output = &mut out.spare_capacity_mut()[..space];
    let source = body.value();
    let mut written = 0;
    // SAFETY: the string and environment belong to this call. Node-API
    // initializes the output synchronously and retains no pointer.
    check_status!(unsafe {
        sys::napi_get_value_string_utf8(
            source.env,
            source.value,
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
    // SAFETY: the successful call initialized exactly these bytes plus a NUL.
    // The length check above excludes the terminator and any unused capacity.
    unsafe { out.set_len(start + written) };
    if !trusted && let Some(index) = out[start..].iter().position(|&b| entity(b).is_some()) {
        let tail = out.split_off(start + index);
        escape(out, &tail);
    }
    Ok(())
}

#[napi]
pub fn render(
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
    append_body(body, &mut out, trusted, END.len())?;
    out.extend_from_slice(END);
    out.shrink_to_fit();
    Ok(out.into())
}

#[napi]
pub fn render_shell(
    title: String,
    description: String,
    literals: &[u8],
    layout: &[u32],
    head: String,
    body: JsString<'_>,
    trusted: bool,
) -> Result<Buffer> {
    write_shell(
        &title,
        &description,
        literals,
        layout,
        &head,
        |out, trailing| append_body(body, out, trusted, trailing),
    )
}

fn write_shell(
    title: &str,
    description: &str,
    literals: &[u8],
    layout: &[u32],
    head: &str,
    mut body: impl FnMut(&mut Vec<u8>, usize) -> Result<()>,
) -> Result<Buffer> {
    let invalid = || napi::Error::from_reason("invalid shell layout; rebuild the Mini writer");
    let mut out = Vec::with_capacity(literals.len() + title.len() + description.len() + head.len());
    let mut start = 0;
    for pair in layout.chunks(2) {
        let &[end, field] = pair else {
            return Err(invalid());
        };
        let end = end as usize;
        out.extend_from_slice(literals.get(start..end).ok_or_else(invalid)?);
        match field {
            0 => out.extend_from_slice(title.as_bytes()),
            1 => out.extend_from_slice(description.as_bytes()),
            2 => out.extend_from_slice(head.as_bytes()),
            3 => body(&mut out, literals.len() - end)?,
            _ => return Err(invalid()),
        }
        start = end;
    }
    out.extend_from_slice(&literals[start..]);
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

    #[test]
    fn shell_accepts_adjacent_slots_and_rejects_invalid_byte_offsets() {
        let write = |layout: &[u32]| {
            write_shell("t", "", "雪!".as_bytes(), layout, "", |out, trailing| {
                assert_eq!(trailing, 1);
                escape(out, b"<");
                Ok(())
            })
        };
        assert_eq!(&*write(&[3, 0, 3, 3]).unwrap(), "雪t&lt;!".as_bytes());
        for layout in [&[5, 3][..], &[2], &[0, 4], &[3, 0, 1, 3]] {
            assert!(write(layout).is_err());
        }
    }
}
