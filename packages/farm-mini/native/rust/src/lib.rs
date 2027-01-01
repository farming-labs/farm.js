#[cfg(feature = "node")]
pub mod node;

use std::io;

/// A buffered HTML document. Only pass application-owned markup to `trusted`.
#[derive(Default, Debug)]
pub struct Html(Vec<u8>);

impl Html {
    pub fn with_capacity(bytes: usize) -> Self {
        Self(Vec::with_capacity(bytes))
    }

    /// Escape text or a quoted attribute value. This does not validate URLs.
    pub fn text(&mut self, value: &str) {
        escape(&mut self.0, value.as_bytes());
    }

    pub fn trusted(&mut self, markup: &str) {
        self.0.extend_from_slice(markup.as_bytes());
    }

    pub fn into_bytes(self) -> io::Result<Vec<u8>> {
        if self.0.contains(&0) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "invalid HTML document; remove NUL from the renderer output",
            ));
        }
        Ok(self.0)
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_escaped_once_and_trusted_markup_is_preserved() {
        let mut html = Html::default();
        html.trusted("<p>");
        html.text("雪 &<>\"' &lt; 🌱");
        html.trusted("</p>");
        assert_eq!(
            html.into_bytes().unwrap(),
            "<p>雪 &amp;&lt;&gt;&quot;&#39; &amp;lt; 🌱</p>".as_bytes()
        );
    }

    #[test]
    fn reject_nul_in_text_or_markup() {
        for append in [Html::text, Html::trusted] {
            let mut html = Html::default();
            append(&mut html, "before\0after");
            assert_eq!(
                html.into_bytes().unwrap_err().kind(),
                io::ErrorKind::InvalidData
            );
        }
    }
}
