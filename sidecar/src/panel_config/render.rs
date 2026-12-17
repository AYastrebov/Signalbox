//! Validation of the editor's custom text and rendering of `panel.shoes.yaml`.

use std::fmt::Write as _;

use saphyr::{LoadableYamlNode, MarkedYamlOwned, YamlDataOwned};
use sha2::{Digest, Sha256};

use super::{Problem, ProblemSource};

pub const HEADER: &str =
    "# Written by signalbox from its database. Do not edit: changes here are reported as drift.";
pub const MARKER: &str = "# --- custom entries (YAML editor) ---";

const MAX_ALIASES: usize = 64;

/// Facts about a valid custom text that later stages need.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CustomInfo {
    /// 1-indexed start line of each top-level item.
    pub item_lines: Vec<u32>,
    /// 1-indexed last content line of each top-level item: comment and blank
    /// lines after it belong to the next item (or trail the text).
    pub item_ends: Vec<u32>,
}

fn problem(source: ProblemSource, line: Option<u32>, message: &str) -> Vec<Problem> {
    vec![Problem {
        source,
        line,
        entry: None,
        message: message.to_string(),
    }]
}

fn line_of(node: &MarkedYamlOwned) -> u32 {
    node.span.start.line() as u32
}

/// Count alias tokens (`*name`) in the text.
///
/// saphyr resolves aliases while loading (cloning the anchored subtree, within
/// a node budget), so the loaded tree no longer shows them. This is a lexical
/// scan instead: it skips comments and quoted text, and counts a `*` that
/// starts a token and is followed by a name character.
fn count_aliases(text: &str) -> usize {
    let mut count = 0;
    for line in text.lines() {
        let mut quote: Option<char> = None;
        let mut prev = ' ';
        let mut chars = line.chars().peekable();
        while let Some(c) = chars.next() {
            match quote {
                Some(q) => {
                    if c == q {
                        quote = None;
                    }
                }
                None => match c {
                    '#' if prev.is_whitespace() => break,
                    '"' | '\'' if prev.is_whitespace() || "[{,:-".contains(prev) => quote = Some(c),
                    '*' if (prev.is_whitespace() || "[{,".contains(prev))
                        && chars.peek().is_some_and(|n| !n.is_whitespace()) =>
                    {
                        count += 1
                    }
                    _ => {}
                },
            }
            prev = c;
        }
    }
    count
}

/// The first line holding something other than blanks, comments and `---`,
/// with its first character and column.
fn first_content(text: &str) -> Option<(u32, usize, char)> {
    for (i, line) in text.lines().enumerate() {
        let trimmed = line.trim_start();
        if trimmed.is_empty() || trimmed.starts_with('#') || line.trim_end() == "---" {
            continue;
        }
        let col = line.chars().count() - trimmed.chars().count();
        return Some((i as u32 + 1, col, trimmed.chars().next()?));
    }
    None
}

/// The line of a leading `---` document marker or `%` directive, if any:
/// once managed entries precede the custom text, either would split the file
/// into documents.
fn leading_document_line(text: &str) -> Option<u32> {
    for (i, line) in text.lines().enumerate() {
        let trimmed = line.trim_end();
        if trimmed == "---" || line.starts_with("--- ") || line.starts_with('%') {
            return Some(i as u32 + 1);
        }
        let rest = line.trim_start();
        if !(rest.is_empty() || rest.starts_with('#')) {
            return None;
        }
    }
    None
}

/// The line of the `-` that starts a top-level item. saphyr places an item
/// written as `-` followed by its keys on the next lines at its first key.
fn dash_line(lines: &[&str], node_line: u32) -> u32 {
    let mut i = node_line as usize;
    while i > 1 && !lines.get(i - 1).is_some_and(|l| l.starts_with('-')) {
        i -= 1;
    }
    i as u32
}

fn is_blank_or_comment(line: &str) -> bool {
    let t = line.trim_start();
    t.is_empty() || t.starts_with('#')
}

fn indent_of(line: &str) -> usize {
    line.len() - line.trim_start_matches(' ').len()
}

/// The column where a leaf's text starts. saphyr places a block scalar at its
/// `|` or `>`, and its text is indented on its own.
fn text_column(node: &MarkedYamlOwned, lines: &[&str]) -> usize {
    let start = &node.span.start;
    let rest: String = lines
        .get(start.line().saturating_sub(1))
        .map(|l| l.chars().skip(start.col()).collect())
        .unwrap_or_default();
    // Past an anchor or a tag.
    let mut words = rest.split_whitespace();
    let header = words.find(|w| !w.starts_with(['&', '!'])).unwrap_or("");
    if !header.starts_with(['|', '>']) {
        return start.col();
    }
    // All of its lines are blank, or the next ones are comments.
    if let YamlDataOwned::Value(saphyr::ScalarOwned::String(v)) = &node.data
        && v.trim_matches('\n').is_empty()
    {
        return usize::MAX;
    }
    // With the indent given (`|2`), a line of text can start with spaces.
    if header.contains(|c: char| c.is_ascii_digit()) {
        return 1;
    }
    lines
        .iter()
        .skip(start.line())
        .find(|l| !l.trim().is_empty())
        .map_or(0, |l| indent_of(l))
}

/// The last line holding a value of `node`'s subtree. saphyr ends a block
/// scalar (and sometimes an empty value) where the next token starts, so a
/// leaf's end is walked back over blank lines, and over comment lines
/// indented less than the leaf (a `#` line inside a block scalar is text),
/// then forward again over the blank lines a keep-chomped scalar holds.
fn last_value_line(node: &MarkedYamlOwned, lines: &[&str]) -> u32 {
    match &node.data {
        YamlDataOwned::Sequence(items) => items
            .iter()
            .map(|i| last_value_line(i, lines))
            .max()
            .unwrap_or(line_of(node)),
        YamlDataOwned::Mapping(map) => map
            .iter()
            .map(|(k, v)| last_value_line(k, lines).max(last_value_line(v, lines)))
            .max()
            .unwrap_or(line_of(node)),
        _ => {
            let start = node.span.start.line() as u32;
            let col = text_column(node, lines);
            let end = &node.span.end;
            let mut last = end.line() as u32;
            if end.col() == 0 && last > start {
                last -= 1;
            }
            while last > start
                && lines.get(last as usize - 1).is_none_or(|l| {
                    l.trim().is_empty() || (l.trim_start().starts_with('#') && indent_of(l) < col)
                })
            {
                last -= 1;
            }
            // A keep-chomped block scalar (`|+`, `>+`) keeps its trailing
            // blank lines as value: one per newline after the first. Only a
            // block scalar ends at column 0 (a quoted one ends at its quote).
            if end.col() == 0
                && let YamlDataOwned::Value(saphyr::ScalarOwned::String(v)) = &node.data
            {
                let newlines = v.len() - v.trim_end_matches('\n').len();
                last += newlines.saturating_sub(1) as u32;
            }
            last
        }
    }
}

/// Check the custom text against the panel's rules.
///
/// Everything else (unknown keys, references) is left to `shoes check`.
pub fn validate_custom(text: &str) -> Result<CustomInfo, Vec<Problem>> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if let Some(line) = leading_document_line(text) {
        return Err(problem(
            ProblemSource::Rules,
            Some(line),
            "Remove the '---' / '%' line; the editor holds a single YAML list",
        ));
    }
    let docs = MarkedYamlOwned::load_from_str(text).map_err(|e| {
        problem(
            ProblemSource::Yaml,
            Some(e.marker().line() as u32),
            e.info(),
        )
    })?;
    if docs.len() > 1 {
        return Err(problem(
            ProblemSource::Rules,
            docs.get(1).map(line_of),
            "Only one YAML document is allowed",
        ));
    }
    let Some(doc) = docs.first() else {
        return Ok(CustomInfo::default());
    };
    if matches!(doc.data, YamlDataOwned::Value(saphyr::ScalarOwned::Null)) {
        return Ok(CustomInfo::default());
    }
    if count_aliases(text) > MAX_ALIASES {
        return Err(problem(
            ProblemSource::Rules,
            None,
            "Too many YAML aliases (limit 64)",
        ));
    }
    let Some((first_line, col, first_char)) = first_content(text) else {
        return Ok(CustomInfo::default());
    };
    if first_char == '[' {
        return Err(problem(
            ProblemSource::Rules,
            Some(first_line),
            "Write entries as a block list, one '- ' item per entry, not [ … ]",
        ));
    }
    let YamlDataOwned::Sequence(items) = &doc.data else {
        return Err(problem(
            ProblemSource::Rules,
            Some(first_line),
            "The top level must be a list of entries",
        ));
    };
    if col != 0 {
        return Err(problem(
            ProblemSource::Rules,
            Some(first_line),
            "Top-level entries must start at column 1",
        ));
    }

    let lines: Vec<&str> = text.lines().collect();
    let mut problems = Vec::new();
    let mut item_lines = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let item_line = dash_line(&lines, line_of(item));
        item_lines.push(item_line);
        let YamlDataOwned::Mapping(map) = &item.data else {
            problems.push(Problem {
                source: ProblemSource::Rules,
                line: Some(item_line),
                entry: Some(idx as u32),
                message: "Each entry must be a mapping".to_string(),
            });
            continue;
        };
        for key in map.keys() {
            if key.data.as_str() == Some("clash_api_address") {
                problems.push(Problem {
                    source: ProblemSource::Rules,
                    line: Some(line_of(key)),
                    entry: Some(idx as u32),
                    message: "The controller is defined in main.yaml; remove clash_api_address"
                        .to_string(),
                });
            }
        }
    }
    // Each item ends at its last value line, but never past the line before
    // the next item's dash; anything between is comments and blanks.
    let mut item_ends = Vec::with_capacity(items.len());
    for (idx, item) in items.iter().enumerate() {
        let limit = item_lines
            .get(idx + 1)
            .map_or(lines.len() as u32, |next| next - 1);
        let first = item_lines[idx];
        let mut end = last_value_line(item, &lines).max(first);
        if end > limit {
            // Overshot into the next item's leading comments.
            end = limit.max(first);
            while end > first
                && lines
                    .get(end as usize - 1)
                    .is_none_or(|l| is_blank_or_comment(l))
            {
                end -= 1;
            }
        }
        item_ends.push(end);
    }
    if problems.is_empty() {
        Ok(CustomInfo {
            item_lines,
            item_ends,
        })
    } else {
        Err(problems)
    }
}

/// Build the file text: header, managed entries, marker, custom text.
///
/// `custom` is the editor's text; only its leading BOM is dropped, and CRLF
/// endings are kept (YAML accepts them). Text with no top-level items (empty,
/// or only comments) renders like empty; its comments live in the stored text.
pub fn render(managed: &str, custom: &str) -> String {
    let custom = custom.strip_prefix('\u{feff}').unwrap_or(custom);
    let has_custom = MarkedYamlOwned::load_from_str(custom)
        .map(|docs| docs.iter().any(|d| !d.data.is_null()))
        // Unparseable text is refused earlier; render it verbatim so the
        // error comes from `shoes check`, not from a swallowed edit.
        .unwrap_or(true);
    let has_managed = !managed.trim().is_empty();

    let mut out = String::from(HEADER);
    out.push('\n');
    if !has_managed && !has_custom {
        out.push_str("[]\n");
        return out;
    }
    if has_managed {
        out.push_str(managed);
        ensure_newline(&mut out);
    }
    if has_custom {
        out.push_str(MARKER);
        out.push('\n');
        out.push_str(custom);
        ensure_newline(&mut out);
    }
    out
}

fn ensure_newline(s: &mut String) {
    if !s.ends_with('\n') {
        s.push('\n');
    }
}

/// Replace the controller secret in `main.yaml` text with `••••••`.
pub fn redact_main_yaml(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let body = line.trim_end_matches(['\n', '\r']);
        let eol = &line[body.len()..];
        let trimmed = body.trim_start();
        let rest = trimmed.strip_prefix("- ").map(str::trim_start);
        let candidate = rest.unwrap_or(trimmed);
        if candidate.starts_with("secret:") {
            let prefix_len = body.len() - candidate.len();
            let _ = write!(out, "{}secret: \"••••••\"{eol}", &body[..prefix_len]);
        } else {
            out.push_str(line);
        }
    }
    out
}

/// Turn a `shoes check` stderr into a problem, mapping `config[N]` to the
/// custom item's start line when N falls in the custom part.
pub fn map_shoes_error(
    stderr: &str,
    candidate_path: &str,
    managed_items: u32,
    info: &CustomInfo,
) -> Problem {
    let message = stderr.trim().replace(candidate_path, "panel.shoes.yaml");
    let index = message.find("config[").and_then(|at| {
        let rest = &message[at + "config[".len()..];
        rest[..rest.find(']')?].parse::<u32>().ok()
    });
    let line = index
        .and_then(|n| n.checked_sub(managed_items))
        .and_then(|n| info.item_lines.get(n as usize).copied());
    Problem {
        source: ProblemSource::Shoes,
        line,
        entry: index,
        message,
    }
}

/// SHA-256 of the rendered file, hex encoded.
pub fn rendered_hash(text: &str) -> String {
    hex::encode(Sha256::digest(text.as_bytes()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rules_err(text: &str) -> Vec<Problem> {
        validate_custom(text).expect_err("should be refused")
    }

    #[test]
    fn empty_custom_renders_empty_list() {
        assert_eq!(render("", ""), format!("{HEADER}\n[]\n"));
    }

    #[test]
    fn comment_only_custom_renders_like_empty() {
        assert_eq!(render("", "# only a comment\n"), render("", ""));
    }

    #[test]
    fn custom_only_keeps_comments_verbatim() {
        let text = "# hi\n- address: 127.0.0.1:1080 # inline\n  protocol: {type: socks}\n";
        assert_eq!(render("", text), format!("{HEADER}\n{MARKER}\n{text}"));
    }

    #[test]
    fn managed_then_custom_order() {
        let out = render("- address: m:1\n", "- address: c:1\n");
        let m = out.find("m:1").unwrap();
        let marker = out.find(MARKER).unwrap();
        let c = out.find("c:1").unwrap();
        assert!(m < marker && marker < c);
    }

    #[test]
    fn crlf_bom_no_trailing_newline() {
        let out = render("", "\u{feff}- address: a:1\r\n  protocol: {type: socks}");
        assert!(!out.contains('\u{feff}'));
        assert!(out.ends_with('\n'));
        let docs = MarkedYamlOwned::load_from_str(&out).unwrap();
        match &docs[0].data {
            YamlDataOwned::Sequence(items) => assert_eq!(items.len(), 1),
            other => panic!("not a sequence: {other:?}"),
        }
    }

    #[test]
    fn empty_and_comment_only_are_valid() {
        for text in ["", "# only a comment\n"] {
            assert_eq!(validate_custom(text).unwrap().item_lines.len(), 0);
        }
    }

    #[test]
    fn flow_list_refused() {
        let p = rules_err("[1, 2]");
        assert_eq!(
            p[0].message,
            "Write entries as a block list, one '- ' item per entry, not [ … ]"
        );
        assert_eq!(p[0].line, Some(1));
        assert_eq!(p[0].source, ProblemSource::Rules);
    }

    #[test]
    fn bare_mapping_refused() {
        let p = rules_err("address: a:1\n");
        assert_eq!(p[0].message, "The top level must be a list of entries");
        assert_eq!(p[0].line, Some(1));
    }

    #[test]
    fn clash_api_address_refused() {
        let p = rules_err("- clash_api_address: 127.0.0.1:9\n");
        assert_eq!(
            p[0].message,
            "The controller is defined in main.yaml; remove clash_api_address"
        );
        assert_eq!(p[0].line, Some(1));
        assert_eq!(p[0].source, ProblemSource::Rules);
    }

    #[test]
    fn indented_list_refused() {
        let p = rules_err("  - address: a:1\n");
        assert_eq!(p[0].message, "Top-level entries must start at column 1");
        assert_eq!(p[0].line, Some(1));
    }

    #[test]
    fn parse_error_has_yaml_source_and_line() {
        let p = rules_err("- a: 1\n- b: [\n");
        assert_eq!(p[0].source, ProblemSource::Yaml);
        assert!(p[0].line.is_some_and(|l| l >= 2));
    }

    #[test]
    fn alias_bomb_refused() {
        let mut text = String::from("- &a x\n");
        for _ in 0..65 {
            text.push_str("- *a\n");
        }
        let p = rules_err(&text);
        assert_eq!(p[0].message, "Too many YAML aliases (limit 64)");
    }

    #[test]
    fn multi_document_refused() {
        let p = rules_err("- a: 1\n---\n- b: 2\n");
        assert_eq!(p[0].message, "Only one YAML document is allowed");
        assert_eq!(p[0].line, Some(3));
    }

    #[test]
    fn item_lines() {
        let info = validate_custom("- a: 1\n\n# c\n- b: 2\n").unwrap();
        assert_eq!(info.item_lines, vec![1, 4]);
    }

    #[test]
    fn item_ends_stop_at_the_last_value() {
        let text = "# top\n- a: |\n    line\n\n    # text\n\n# about b\n- b: 1\n  c: [1,\n    2]\n  # after c\n- d:\n# about e\n- e: >\n    folded\n# about f\n-\n  f: x\n\n# end\n";
        let info = validate_custom(text).unwrap();
        assert_eq!(info.item_lines, vec![2, 8, 12, 14, 17]);
        assert_eq!(info.item_ends, vec![5, 10, 12, 15, 18]);
    }

    #[test]
    fn item_ends_of_block_scalars() {
        for (item, end) in [
            // Its text is left of its `|`, and ends with a `#` line.
            ("- a_long_name: |\n    x\n    # text\n", 3),
            ("- a:\n    - b: >-\n        x\n        # text\n", 4),
            ("- a: &x |\n    x\n    # text\n", 3),
            ("- a: !!str |\n    x\n    # text\n", 3),
            // The indent given: its first line starts with spaces of its own.
            ("- a: |2\n      x\n    # text\n", 3),
            ("- a: |-2\n      x\n    # text\n", 3),
            // A comment, indented less.
            ("- a: |\n    x\n  # comment\n", 2),
            // No text.
            ("- a: |\n", 1),
            ("- a: |\n  # comment\n", 1),
            // Not block scalars.
            ("- a: \"|\"\n", 1),
            ("- a: x|y\n", 1),
            // Text that comes after something wider than a byte.
            ("- \"\u{444}\u{444}\": |\n    x\n    # text\n", 3),
        ] {
            let info = validate_custom(&format!("{item}# about b\n- b: 1\n")).unwrap();
            assert_eq!(info.item_ends[0], end, "{item:?}");
        }
    }

    #[test]
    fn item_lines_point_at_the_dash() {
        let info = validate_custom("-\n  a: 1\n-\n\n  b: 2\n- c: 3\n").unwrap();
        assert_eq!(info.item_lines, vec![1, 3, 6]);
    }

    #[test]
    fn leading_document_marker_refused() {
        for (text, line) in [
            ("---\n- a: 1\n", 1),
            ("# c\n--- \n- a: 1\n", 2),
            ("--- # doc\n- a: 1\n", 1),
        ] {
            let p = rules_err(text);
            assert_eq!(
                p[0].message,
                "Remove the '---' / '%' line; the editor holds a single YAML list"
            );
            assert_eq!(p[0].line, Some(line), "{text:?}");
        }
    }

    #[test]
    fn directive_refused() {
        let p = rules_err("%YAML 1.2\n---\n- a: 1\n");
        assert_eq!(
            p[0].message,
            "Remove the '---' / '%' line; the editor holds a single YAML list"
        );
        assert_eq!(p[0].line, Some(1));
    }

    #[test]
    fn non_mapping_item_refused() {
        let p = rules_err("- a: 1\n- scalar\n");
        assert_eq!(p[0].message, "Each entry must be a mapping");
        assert_eq!(p[0].line, Some(2));
    }

    #[test]
    fn redaction() {
        let out = redact_main_yaml("- clash_api_address: \"127.0.0.1:19090\"\n  secret: \"abc\"\n");
        assert!(out.contains("secret: \"••••••\""));
        assert!(!out.contains("abc"));
        assert!(out.contains("127.0.0.1:19090"));
    }

    #[test]
    fn map_error_into_custom() {
        let info = CustomInfo {
            item_lines: vec![1, 4],
            item_ends: vec![2, 4],
        };
        let stderr = "shoes: /etc/signalbox/.panel.shoes.yaml.candidate-x: config[1]: unknown field `adress`";
        let p = map_shoes_error(
            stderr,
            "/etc/signalbox/.panel.shoes.yaml.candidate-x",
            0,
            &info,
        );
        assert_eq!(p.source, ProblemSource::Shoes);
        assert_eq!(p.entry, Some(1));
        assert_eq!(p.line, Some(4));
        assert!(p.message.contains("panel.shoes.yaml: config[1]"));
        assert!(!p.message.contains("candidate"));
    }

    #[test]
    fn map_error_in_managed_part_has_no_line() {
        let info = CustomInfo {
            item_lines: vec![1],
            item_ends: vec![1],
        };
        let p = map_shoes_error("shoes: /cand: config[0]: bad", "/cand", 1, &info);
        assert_eq!(p.line, None);
        assert_eq!(p.entry, Some(0));
    }

    #[test]
    fn map_error_without_index() {
        let info = CustomInfo {
            item_lines: vec![1],
            item_ends: vec![1],
        };
        let p = map_shoes_error("shoes: boom\n", "/x", 0, &info);
        assert_eq!((p.line, p.entry), (None, None));
    }

    #[test]
    fn hash_is_sha256_hex() {
        assert_eq!(
            rendered_hash(""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
    }
}
