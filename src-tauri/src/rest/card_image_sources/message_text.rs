//! The destinations a signed message proves for its own images.
//!
//! Mattermost fills `metadata.images` from Markdown images in the message, the
//! image link preview, Open Graph images and message attachments alike
//! (`getImagesForPost`, server/channels/app/post_metadata.go at v10.10.1). A
//! key there proves that the server read the image, not where the post shows
//! it. Only the message text says that, and only an image it shows itself may
//! animate.
//!
//! This is not a Markdown parser. It reads the plainest forms of an inline image
//! and of a bare link, skips indented code and refuses the whole message as soon
//! as the text could mean something else, such as code, an escape, a link, a
//! title or a nested bracket. A destination it misses only keeps its image still.
//! It must never report one that Mattermost does not render as a message image
//! or a link.

use std::collections::HashSet;

#[derive(Debug, Default)]
pub(super) struct MessageDestinations<'a> {
    /// Destinations of `![alt](destination)` exactly as the message spells them.
    /// With the image proxy on, the server rewrites them before building
    /// `metadata.images`, so they match its keys without normalization.
    pub(super) images: HashSet<&'a str>,
    /// Whitespace-separated words outside any Markdown construct, which
    /// Mattermost can read as a bare link.
    pub(super) links: HashSet<&'a str>,
}

impl<'a> MessageDestinations<'a> {
    pub(super) fn read(message: &'a str) -> Self {
        let mut found = Self::default();
        // Code spans and fenced blocks show Markdown literally.
        if message.contains('`') || message.contains("~~~") {
            return found;
        }
        // A link title or a reference definition can continue on the next line,
        // so a line that cannot be read refuses the whole message.
        for line in message.lines() {
            if let Some(content) = content(line)
                && !found.read_line(content)
            {
                return Self::default();
            }
        }
        found
    }

    /// Add the destinations of one line, or return `false` to refuse it.
    fn read_line(&mut self, line: &'a str) -> bool {
        // A reference definition names a destination without showing it.
        if line.starts_with('[') {
            return false;
        }
        let mut images = Vec::new();
        // Text between the images, with whether it starts right after one.
        let mut between = Vec::new();
        let mut at = 0;
        while let Some(offset) = line[at..].find("![") {
            let start = at + offset;
            // An escape, a word or a bare link can absorb the image syntax.
            let opens = line[..start]
                .bytes()
                .next_back()
                .is_none_or(|byte| byte.is_ascii_whitespace());
            let Some((destination, length)) = opens.then(|| inline_image(&line[start..])).flatten()
            else {
                return false;
            };
            between.push((&line[at..start], at > 0));
            images.push(destination);
            at = start + length;
        }
        between.push((&line[at..], at > 0));
        // A link, its title or an angle-bracket form could hold image syntax or a
        // URL that Mattermost does not show as one.
        if between
            .iter()
            .any(|(text, _)| text.contains("](") || text.contains('<'))
        {
            return false;
        }
        self.images.extend(images);
        for (text, after_image) in between {
            let mut words = text.split_ascii_whitespace();
            // A word attached to the end of an image is not a bare link.
            if after_image && !text.starts_with(|c: char| c.is_ascii_whitespace()) {
                words.next();
            }
            self.links.extend(words);
        }
        true
    }
}

/// The content of a line after quote and list markers, or `None` when it can be
/// indented code.
fn content(mut line: &str) -> Option<&str> {
    loop {
        let indent = line.len() - line.trim_start_matches(' ').len();
        let rest = &line[indent..];
        if indent >= 4 || rest.starts_with('\t') {
            return None;
        }
        if let Some(inner) = rest.strip_prefix('>') {
            line = inner.strip_prefix(' ').unwrap_or(inner);
        } else if let Some(inner) = list_item(rest) {
            line = inner;
        } else {
            return Some(rest);
        }
    }
}

/// The text after a list marker and one space. A tab stays for `content` to refuse.
fn list_item(line: &str) -> Option<&str> {
    let digits = line.bytes().take_while(u8::is_ascii_digit).count();
    let marker = match (digits, line.as_bytes().get(digits)) {
        (0, Some(b'-' | b'*' | b'+')) => 1,
        (1..=9, Some(b'.' | b')')) => digits + 1,
        _ => return None,
    };
    let rest = &line[marker..];
    if let Some(inner) = rest.strip_prefix(' ') {
        Some(inner)
    } else {
        rest.starts_with('\t').then_some(rest)
    }
}

/// Read `![alt](destination)` or `![alt](destination "title")` at the start of
/// `text`. Return the destination and the length of the image.
fn inline_image(text: &str) -> Option<(&str, usize)> {
    let bytes = text.as_bytes();
    let mut at = 2;
    // Alt text: escapes are skipped, a nested bracket refuses the image.
    loop {
        match bytes.get(at)? {
            b'\\' => at += 2,
            b'[' => return None,
            b']' => break,
            _ => at += 1,
        }
    }
    at += 1;
    if bytes.get(at) != Some(&b'(') {
        return None;
    }
    at += 1;
    let start = at;
    while let Some(&byte) = bytes.get(at) {
        if byte == b')' || byte.is_ascii_whitespace() {
            break;
        }
        // Mattermost would unescape, balance or bracket these; skip the image.
        if matches!(byte, b'(' | b'<' | b'\\') || byte.is_ascii_control() {
            return None;
        }
        at += 1;
    }
    let destination = &text[start..at];
    if destination.is_empty() || has_entity(destination) {
        return None;
    }
    if bytes.get(at) == Some(&b' ') {
        while bytes.get(at) == Some(&b' ') {
            at += 1;
        }
        if bytes.get(at) == Some(&b'"') {
            at += 1;
            loop {
                match bytes.get(at)? {
                    b'"' => break,
                    b'\\' => return None,
                    _ => at += 1,
                }
            }
            at += 1;
            while bytes.get(at) == Some(&b' ') {
                at += 1;
            }
        }
    }
    (bytes.get(at) == Some(&b')')).then_some((destination, at + 1))
}

/// Whether the text contains something an HTML entity reference could decode.
fn has_entity(text: &str) -> bool {
    text.match_indices('&').any(|(at, _)| {
        let name = text[at + 1..]
            .bytes()
            .take_while(|byte| byte.is_ascii_alphanumeric() || *byte == b'#')
            .count();
        name > 0 && text.as_bytes().get(at + 1 + name) == Some(&b';')
    })
}

#[cfg(test)]
mod tests {
    use super::MessageDestinations;

    fn images(message: &str) -> Vec<&str> {
        let mut found: Vec<_> = MessageDestinations::read(message)
            .images
            .into_iter()
            .collect();
        found.sort_unstable();
        found
    }

    fn links(message: &str) -> Vec<&str> {
        let mut found: Vec<_> = MessageDestinations::read(message)
            .links
            .into_iter()
            .collect();
        found.sort_unstable();
        found
    }

    const GIF: &str = "https://media2.giphy.com/media/a1/200.gif?cid=a&rid=200.gif&ct=g";

    #[test]
    fn reads_the_inline_images_the_picker_and_people_write() {
        assert_eq!(images(&format!("![Happy \\[cat\\]]({GIF})")), [GIF]);
        assert_eq!(
            images(
                "look ![a](https://x.test/a.gif) and ![b](https://x.test/b.gif \"Title\")\n\
                 > ![q](https://x.test/q.gif)\n- ![l](https://x.test/l.gif)\n\
                 1. ![n](https://x.test/n.gif)!"
            ),
            [
                "https://x.test/a.gif",
                "https://x.test/b.gif",
                "https://x.test/l.gif",
                "https://x.test/n.gif",
                "https://x.test/q.gif",
            ]
        );
        assert_eq!(images("![](/static/a.gif)"), ["/static/a.gif"]);
    }

    #[test]
    fn refuses_image_syntax_that_mattermost_may_not_render_as_an_image() {
        for message in [
            // Code.
            "`![a](https://x.test/a.gif)`",
            "```\n![a](https://x.test/a.gif)\n```",
            "~~~\n![a](https://x.test/a.gif)\n~~~",
            "    ![a](https://x.test/a.gif)",
            "\t![a](https://x.test/a.gif)",
            "-     ![a](https://x.test/a.gif)",
            ">     ![a](https://x.test/a.gif)",
            // Escapes and words that absorb the syntax.
            "\\![a](https://x.test/a.gif)",
            "https://x.test/![a](https://x.test/a.gif)",
            "word![a](https://x.test/a.gif)",
            // Inside another image's alt text or a link title.
            "![a ![b](https://x.test/b.gif)](https://x.test/a.gif)",
            "[t](https://x.test \"x ![b](https://x.test/b.gif)\")",
            "[t](<https://x.test>) ![b](https://x.test/b.gif)",
            // Destinations Mattermost would rewrite before matching.
            "![a](<https://x.test/a.gif>)",
            "![a](https://x.test/a\\_b.gif)",
            "![a](https://x.test/(a).gif)",
            "![a](https://x.test/a.gif?a&amp;b)",
            "![a](https://x.test/a.gif?a&#38;b)",
            "![a](https://x.test/a.gif 'title')",
            "![a](https://x.test/a.gif \"ti\\\"tle\")",
            "![a](https://x.test/a.gif \"open",
            "![a]",
            "![a](",
            "![a]()",
            "![a\\",
            "![a][ref]\n\n[ref]: https://x.test/a.gif",
        ] {
            assert!(images(message).is_empty(), "{message:?}");
        }
        // A title or definition can span lines, so any refused line refuses
        // the whole message.
        for message in [
            "[t](https://x.test)\n![b](https://x.test/b.gif)",
            "[t](https://x.test \"a\n![b](https://x.test/b.gif) c\")",
            "![a](https://x.test/a.gif \"a\n![b](https://x.test/b.gif) c\")",
            "[ref]: https://x.test/a.gif\n'x ![b](https://x.test/b.gif)'",
        ] {
            assert!(images(message).is_empty(), "{message:?}");
        }
        // Indented code is skipped without refusing its neighbors.
        assert_eq!(
            images("    code\n\n![b](https://x.test/b.gif)"),
            ["https://x.test/b.gif"]
        );
        // Ampersands in a query remain part of an exact destination.
        assert_eq!(
            images("![a](https://x.test/a.gif?a=1&b=2)"),
            ["https://x.test/a.gif?a=1&b=2"]
        );
    }

    #[test]
    fn reads_bare_links_outside_any_construct() {
        assert_eq!(links(GIF), [GIF]);
        assert_eq!(links(&format!("see {GIF}\n> {GIF}")), [GIF, "see"]);
        // Image destinations, their titles and words glued to an image are not links.
        assert_eq!(
            links("![a](https://x.test/a.gif \"https://x.test/t.gif\")https://x.test/b.gif"),
            Vec::<&str>::new()
        );
        assert_eq!(
            links("![a](https://x.test/a.gif) https://x.test/b.gif"),
            ["https://x.test/b.gif"]
        );
        for message in [
            "`https://x.test/a.gif`",
            "    https://x.test/a.gif",
            "<https://x.test/a.gif>",
            "[t](https://x.test/a.gif)",
            "[t](https://x.test \"x https://x.test/a.gif y\")",
            "[ref]: https://x.test/a.gif",
        ] {
            assert!(
                !links(message).contains(&"https://x.test/a.gif"),
                "{message:?}"
            );
        }
    }
}
