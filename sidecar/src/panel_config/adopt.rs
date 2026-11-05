//! Adopt and Edit as YAML: moving one entry between the custom text and the
//! form-managed rows without touching any other line of the text.

use saphyr::{LoadableYamlNode, YamlOwned};
use serde_json::Value;

use super::managed::{render_item, yaml_to_json};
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
    let docs = YamlOwned::load_from_str(text).map_err(|e| refuse(e.to_string()))?;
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
    if bom && !out.is_empty() {
        out.insert(0, '\u{feff}');
    }
    Ok((out, value))
}

/// Appends `render_item(entry)` to the custom text, after a newline if the
/// text doesn't end with one.
pub fn append_item(custom: &str, entry: &Value) -> String {
    let mut out = custom.to_owned();
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(&render_item(entry));
    out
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
