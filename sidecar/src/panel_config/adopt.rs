//! Adopt and Edit as YAML: moving one entry between the custom text and the
//! form-managed rows without touching any other line of the text.

use saphyr::YamlOwned;
use serde_json::Value;

use super::managed::{load_yaml, render_item, yaml_to_json};
use super::render::validate_custom;
use super::{Problem, ProblemSource};

fn refuse(message: String) -> Vec<Problem> {
    vec![Problem {
        source: ProblemSource::Rules,
        line: None,
        entry: None,
        message,
    }]
}

/// Removes custom item `index` and returns the new text and the item as JSON.
///
/// Removed: from the item's first line back over the comment and blank lines
/// directly above it (up to the previous item's last content line), down to
/// its last content line. Comment lines after its last content line belong
/// to the next item and stay. Every other line is kept byte for byte.
pub fn take_item(custom: &str, index: usize) -> Result<(String, Value), Vec<Problem>> {
    let bom = custom.starts_with('\u{feff}');
    let text = custom.strip_prefix('\u{feff}').unwrap_or(custom);
    let info = validate_custom(text)?;
    let (Some(&dash), Some(&last)) = (info.item_lines.get(index), info.item_ends.get(index)) else {
        return Err(refuse(format!("There is no custom entry {index}")));
    };
    let docs = load_yaml(text).map_err(|e| refuse(e.to_string()))?;
    let item = match docs.first() {
        Some(YamlOwned::Sequence(items)) => items.get(index),
        _ => None,
    }
    .ok_or_else(|| refuse(format!("There is no custom entry {index}")))?;
    let value = yaml_to_json(item).map_err(|e| {
        let mut p = refuse(format!("Custom entry {index} can't be adopted: {e}"));
        p[0].line = Some(dash);
        p[0].entry = Some(index as u32);
        p
    })?;
    // 1-indexed, inclusive.
    let from = match index {
        0 => 1,
        _ => info.item_ends[index - 1] + 1,
    };
    let mut out = String::with_capacity(text.len());
    for (i, line) in text.split_inclusive('\n').enumerate() {
        let n = i as u32 + 1;
        if n < from || n > last {
            out.push_str(line);
        }
    }
    // Every other item must read back exactly as it was.
    let mut expected = original_items(&docs);
    expected.remove(index);
    if items_of(&out).as_ref() != Some(&expected) {
        let removed: String = text
            .split_inclusive('\n')
            .enumerate()
            .filter(|(i, _)| (from..=last).contains(&(*i as u32 + 1)))
            .map(|(_, l)| l)
            .collect();
        let used = names(&out, '*');
        let message = match names(&removed, '&').into_iter().find(|a| used.contains(a)) {
            Some(anchor) => format!(
                "Custom entry {index} defines an anchor (&{anchor}) that other entries use; remove the alias first"
            ),
            None => format!(
                "Custom entry {index} couldn't be removed cleanly; move it in the YAML editor instead"
            ),
        };
        let mut p = refuse(message);
        p[0].line = Some(dash);
        p[0].entry = Some(index as u32);
        return Err(p);
    }
    if bom && !out.is_empty() {
        out.insert(0, '\u{feff}');
    }
    Ok((out, value))
}

fn original_items(docs: &[YamlOwned]) -> Vec<YamlOwned> {
    match docs.first() {
        Some(YamlOwned::Sequence(items)) => items.clone(),
        _ => Vec::new(),
    }
}

/// The top-level items of a text, `None` when it doesn't load as one list.
fn items_of(text: &str) -> Option<Vec<YamlOwned>> {
    let docs = load_yaml(text).ok()?;
    match docs.as_slice() {
        [] => Some(Vec::new()),
        [doc] if yaml_to_json(doc).is_ok_and(|v| v.is_null()) => Some(Vec::new()),
        [YamlOwned::Sequence(items)] => Some(items.clone()),
        _ => None,
    }
}

/// Anchor (`&`) or alias (`*`) names in the text, found lexically: outside
/// comments and quotes, where a token starts.
fn names(text: &str, sigil: char) -> Vec<String> {
    let mut found = Vec::new();
    for line in text.lines() {
        let mut quote: Option<char> = None;
        let mut prev = ' ';
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            if let Some(q) = quote {
                if c == q {
                    quote = None;
                }
                prev = c;
                continue;
            }
            let at_start = prev.is_whitespace() || "[{,".contains(prev);
            match c {
                '#' if prev.is_whitespace() => break,
                '"' | '\'' if at_start || prev == ':' => quote = Some(c),
                c if c == sigil && at_start => {
                    let mut name = String::new();
                    while let Some(&n) = chars.peek() {
                        if n.is_whitespace() || ",[]{}".contains(n) {
                            break;
                        }
                        name.push(n);
                        chars.next();
                    }
                    if !name.is_empty() {
                        found.push(name);
                    }
                }
                _ => {}
            }
            prev = c;
        }
    }
    found
}

/// Appends `render_item(entry)` to the custom text, after a newline if the
/// text doesn't end with one. A trailing `...` document-end line (with only
/// comments and blank lines after it) is dropped first, or the item would
/// start a second document; the comments after it stay.
pub fn append_item(custom: &str, entry: &Value) -> String {
    let mut out = without_document_end(custom);
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(&render_item(entry));
    out
}

/// The text without a trailing column-0 `...` marker line; comments and blank
/// lines after it stay.
fn without_document_end(text: &str) -> String {
    let mut end = text.len();
    for line in text.split_inclusive('\n').rev() {
        let start = end - line.len();
        let bare = line.trim_end();
        if bare == "..." || (bare.starts_with("...") && bare[3..].trim_start().starts_with('#')) {
            // Only a column-0 `...` ends a document; inside a block scalar
            // it is indented.
            return format!("{}{}", &text[..start], &text[end..]);
        }
        let t = bare.trim_start();
        if !(t.is_empty() || t.starts_with('#')) {
            break;
        }
        end = start;
    }
    text.to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn socks(port: u16) -> String {
        format!("- address: 127.0.0.1:{port}\n  protocol:\n    type: socks\n")
    }

    fn entry(port: u16) -> Value {
        json!({ "address": format!("127.0.0.1:{port}"), "protocol": { "type": "socks" } })
    }

    #[test]
    fn take_item_middle() {
        let text = format!("{}{}{}", socks(1), socks(2), socks(3));
        let (rest, value) = take_item(&text, 1).unwrap();
        assert_eq!(rest, format!("{}{}", socks(1), socks(3)));
        assert_eq!(value, entry(2));
    }

    #[test]
    fn adopt_keeps_neighbours_comments() {
        let text = format!(
            "# header\n{}\n# about two\n# more\n{}  # inside two, after its keys\n\n# about three\n{}# trailing\n",
            socks(1),
            socks(2),
            socks(3)
        );
        let (rest, value) = take_item(&text, 1).unwrap();
        assert_eq!(value, entry(2));
        // The block above item 1 and its own lines go; the comment after its
        // last key reads as the next item's, so it stays with item 2.
        assert_eq!(
            rest,
            format!(
                "# header\n{}  # inside two, after its keys\n\n# about three\n{}# trailing\n",
                socks(1),
                socks(3)
            )
        );
    }

    #[test]
    fn take_last_item() {
        let text = format!("{}# about two\n{}# end\n", socks(1), socks(2));
        let (rest, value) = take_item(&text, 1).unwrap();
        assert_eq!(value, entry(2));
        assert_eq!(rest, format!("{}# end\n", socks(1)));
    }

    #[test]
    fn take_only_item_leaves_empty() {
        let (rest, value) = take_item(&format!("# about it\n{}", socks(1)), 0).unwrap();
        assert_eq!(rest, "");
        assert_eq!(value, entry(1));
    }

    #[test]
    fn take_item_with_block_scalar() {
        // A `#` line inside a literal block is content, and a column-0
        // comment after it is the next item's.
        let text = "- name: a\n  note: |\n    line\n\n    # content\n\n# about b\n- name: b\n";
        let (rest, value) = take_item(text, 0).unwrap();
        assert_eq!(value, json!({ "name": "a", "note": "line\n\n# content\n" }));
        assert_eq!(rest, "\n# about b\n- name: b\n");
        let (rest, _) = take_item(text, 1).unwrap();
        assert_eq!(rest, "- name: a\n  note: |\n    line\n\n    # content\n");
    }

    #[test]
    fn take_item_keeps_crlf_and_flow_values() {
        let text = "- a: [1, 2]\r\n- b: {c: 1}\r\n- d: 3\r\n";
        let (rest, value) = take_item(text, 1).unwrap();
        assert_eq!(value, json!({ "b": { "c": 1 } }));
        assert_eq!(rest, "- a: [1, 2]\r\n- d: 3\r\n");
    }

    #[test]
    fn take_item_out_of_range_or_invalid() {
        assert!(take_item(&socks(1), 1).is_err());
        assert!(take_item("- a: [\n", 0).is_err());
        assert!(take_item("", 0).is_err());
    }

    #[test]
    fn take_item_after_keep_chomped_scalar() {
        // Blank lines a keep-chomped block scalar ends with are its value.
        for (text, rest) in [
            ("- a: |+\n    x\n\n\n- b: 1\n", "- a: |+\n    x\n\n\n"),
            ("- a: >+\n    x\n\n- b: 1\n", "- a: >+\n    x\n\n"),
            ("- a: |+\n    x\n\n# c\n- b: 1\n", "- a: |+\n    x\n\n"),
        ] {
            let (out, value) = take_item(text, 1).unwrap_or_else(|p| panic!("{text:?}: {p:?}"));
            assert_eq!(value, json!({ "b": 1 }), "{text:?}");
            assert_eq!(out, rest, "{text:?}");
            let before = take_item(text, 0).unwrap().1;
            let after = take_item(&format!("{out}- z: 0\n"), 0).unwrap().1;
            assert_eq!(before, after, "{text:?}");
        }
    }

    #[test]
    fn take_item_refuses_an_anchor_others_use() {
        let p = take_item("- &x {p: 1}\n- c: *x\n", 0).unwrap_err();
        assert!(
            p[0].message
                .contains("defines an anchor (&x) that other entries use"),
            "{p:?}"
        );
        // Using another item's anchor is fine: the value is resolved.
        let (rest, value) = take_item("- &x {p: 1}\n- c: *x\n", 1).unwrap();
        assert_eq!(rest, "- &x {p: 1}\n");
        assert_eq!(value, json!({ "c": { "p": 1 } }));
    }

    #[test]
    fn append_item_after_document_end() {
        assert_eq!(
            append_item("- a: 1\n...\n", &entry(2)),
            format!("- a: 1\n{}", socks(2))
        );
        assert_eq!(
            append_item("- a: 1\n... # end\n\n# trailing\n", &entry(2)),
            format!("- a: 1\n\n# trailing\n{}", socks(2))
        );
        // A `...` inside a block scalar is text, not a marker.
        let text = "- a: |\n    ...\n";
        assert_eq!(append_item(text, &entry(2)), format!("{text}{}", socks(2)));
    }

    #[test]
    fn adopt_keeps_leading_zero_strings() {
        let text = "- password: 0123456\n  short_ids: [00112233, 0b11]\n";
        let (_, value) = take_item(text, 0).unwrap();
        // shoes' serde_yaml reads digits with a leading zero as a string.
        assert_eq!(
            value,
            json!({ "password": "0123456", "short_ids": ["00112233", 3] })
        );
        let back = append_item("", &value);
        assert_eq!(
            back,
            "- password: \"0123456\"\n  short_ids:\n    - \"00112233\"\n    - 3\n"
        );
    }

    #[test]
    fn adopt_then_to_yaml_keeps_shoes_values() {
        let text = "- name: edge\n  password: 0123\n  n: 0x1F\n  big: 18446744073709551615\n  f: 5.\n  b: True\n  s: yes\n  z: ~\n  q: '007'\n";
        let (rest, value) = take_item(text, 0).unwrap();
        assert_eq!(rest, "");
        assert_eq!(value["password"], "0123");
        assert_eq!(value["big"], json!(u64::MAX));
        let back = append_item(&rest, &value);
        let (_, again) = take_item(&back, 0).unwrap();
        assert_eq!(again, value, "{back}");
    }

    #[test]
    fn append_item_after_text_without_trailing_newline() {
        let text = "- a: 1 # note";
        assert_eq!(
            append_item(text, &entry(2)),
            format!("- a: 1 # note\n{}", socks(2))
        );
        assert_eq!(append_item("", &entry(2)), socks(2));
        assert_eq!(
            append_item("# only\n", &entry(2)),
            format!("# only\n{}", socks(2))
        );
    }

    #[test]
    fn adopt_then_to_yaml_round_trips() {
        let text = format!(
            "{}- name: edge\n  address: \"0.0.0.0:443\"\n  protocol:\n    type: vless\n    user_id: \"0123\"\n    flags: {{a: yes, b: [x, \"y\"]}}\n  tls_targets: {{}}\n{}",
            socks(1),
            socks(3)
        );
        let (rest, value) = take_item(&text, 1).unwrap();
        let back = append_item(&rest, &value);
        let (_, again) = take_item(&back, 2).unwrap();
        assert_eq!(again, value);
        assert_eq!(value["protocol"]["user_id"], "0123");
        // YAML 1.2, as shoes reads it: `yes` is a string.
        assert_eq!(value["protocol"]["flags"]["a"], "yes");
    }
}
