//! The methods' JSON Schemas as TypeScript, which is how an agent's code sees
//! them (spec 34). It covers what schemars writes for the methods' own types;
//! anything else is `unknown`.

use rmcp::model::Tool;
use serde_json::{Map, Value};

/// `add_client(args: { id: number, name: string, … })`: the name and the
/// arguments on one line, without their descriptions.
pub(super) fn signature(tool: &Tool) -> String {
    format!("{}({})", tool.name, arguments(tool, None))
}

/// The method with every description, and what it resolves to.
pub(super) fn declaration(tool: &Tool) -> String {
    let returns = tool.output_schema.as_ref().map_or_else(
        || "unknown".to_owned(),
        |s| Types::of(s, false).object(s, Some(0)),
    );
    format!(
        "/** {} */\nhub.{}({}): Promise<{returns}>",
        tool.description.as_deref().unwrap_or_default(),
        tool.name,
        arguments(tool, Some(0))
    )
}

/// The names of a method's arguments.
pub(super) fn argument_names(tool: &Tool) -> Vec<&str> {
    properties(&tool.input_schema)
        .map(|(name, _)| name.as_str())
        .collect()
}

fn arguments(tool: &Tool, documented: Option<usize>) -> String {
    let schema = &tool.input_schema;
    if properties(schema).next().is_none() {
        return String::new();
    }
    let optional = if required(schema).next().is_none() {
        "?"
    } else {
        ""
    };
    let types = Types::of(schema, true);
    format!("args{optional}: {}", types.object(schema, documented))
}

fn properties(schema: &Map<String, Value>) -> impl Iterator<Item = (&String, &Value)> {
    schema
        .get("properties")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
}

fn required(schema: &Map<String, Value>) -> impl Iterator<Item = &str> {
    schema
        .get("required")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
}

struct Types<'a> {
    defs: Option<&'a Map<String, Value>>,
    /// Arguments may be left out, so their `null` says nothing more.
    input: bool,
}

impl<'a> Types<'a> {
    fn of(schema: &'a Map<String, Value>, input: bool) -> Self {
        Types {
            defs: schema.get("$defs").and_then(Value::as_object),
            input,
        }
    }

    /// An object's fields: on one line, or (`Some(indent)`) one a line with
    /// their descriptions.
    fn object(&self, schema: &Map<String, Value>, documented: Option<usize>) -> String {
        let required: Vec<&str> = required(schema).collect();
        let fields = properties(schema).map(|(name, field)| {
            let inner = documented.map(|indent| indent + 2);
            let mut ty = self.ty(field, inner);
            let mut mark = "";
            if !required.contains(&name.as_str()) {
                mark = "?";
                if self.input {
                    ty = ty.trim_end_matches(" | null").to_owned();
                }
            }
            (field.get("description"), format!("{name}{mark}: {ty}"))
        });
        let Some(indent) = documented else {
            let fields: Vec<String> = fields.map(|(_, f)| f).collect();
            return format!("{{ {} }}", fields.join(", "));
        };
        let pad = " ".repeat(indent + 2);
        let mut out = String::from("{\n");
        for (description, field) in fields {
            if let Some(d) = description.and_then(Value::as_str) {
                out += &format!("{pad}/** {d} */\n");
            }
            out += &format!("{pad}{field},\n");
        }
        out + &" ".repeat(indent) + "}"
    }

    fn ty(&self, schema: &Value, documented: Option<usize>) -> String {
        let Some(s) = schema.as_object() else {
            return "unknown".into();
        };
        if let Some(name) = s.get("$ref").and_then(Value::as_str) {
            return name
                .strip_prefix("#/$defs/")
                .and_then(|name| self.defs?.get(name))
                .map_or_else(|| "unknown".into(), |def| self.ty(def, documented));
        }
        if let Some(values) = s.get("enum").and_then(Value::as_array) {
            return union(values.iter().map(Value::to_string));
        }
        if let Some(value) = s.get("const") {
            return value.to_string();
        }
        if let Some(any) = s.get("anyOf").or_else(|| s.get("oneOf"))
            && let Some(any) = any.as_array()
        {
            return union(any.iter().map(|s| self.ty(s, documented)));
        }
        match s.get("type") {
            Some(Value::String(t)) => self.named(t, s, documented),
            Some(Value::Array(types)) => union(
                types
                    .iter()
                    .filter_map(Value::as_str)
                    .map(|t| self.named(t, s, documented)),
            ),
            _ => "unknown".into(),
        }
    }

    fn named(&self, t: &str, s: &Map<String, Value>, documented: Option<usize>) -> String {
        match t {
            "integer" | "number" => "number".into(),
            "string" | "boolean" | "null" => t.into(),
            "array" => {
                let item = s
                    .get("items")
                    .map_or_else(|| "unknown".into(), |items| self.ty(items, documented));
                if item.contains(" | ") && !item.starts_with('{') {
                    format!("({item})[]")
                } else {
                    format!("{item}[]")
                }
            }
            "object" if s.contains_key("properties") => self.object(s, documented),
            "object" => "Record<string, unknown>".into(),
            _ => "unknown".into(),
        }
    }
}

/// The types, each once, `null` last.
fn union(types: impl Iterator<Item = String>) -> String {
    let mut all: Vec<String> = Vec::new();
    for t in types {
        if !all.contains(&t) {
            all.push(t);
        }
    }
    all.sort_by_key(|t| t == "null");
    all.join(" | ")
}

#[cfg(test)]
mod tests {
    use super::super::HubMcp;
    use super::*;

    fn method(name: &str) -> Tool {
        HubMcp::methods().get(name).unwrap().clone()
    }

    #[test]
    fn signatures() {
        assert_eq!(signature(&method("get_status")), "get_status()");
        assert_eq!(
            signature(&method("get_logs")),
            "get_logs(args?: { limit?: number, contains?: string, hide_client_closes?: boolean })"
        );
        assert_eq!(
            signature(&method("change_users")),
            "change_users(args: { ids: string[], add_days?: number, add_quota_bytes?: number, restart_quota?: boolean, delete?: boolean })"
        );
        let add = signature(&method("add_user"));
        assert!(
            add.contains(r#"quota_reset?: "never" | "daily" | "weekly" | "monthly" }"#),
            "{add}"
        );
    }

    #[test]
    fn declarations_describe_fields_and_results() {
        let d = declaration(&method("get_logs"));
        assert!(d.starts_with("/** shoes' recent output"), "{d}");
        assert!(
            d.contains("\n  /** How many of the newest lines to return (1–500; 100 by default). */\n  limit?: number,\n"),
            "{d}"
        );
        assert!(d.contains("): Promise<{\n"), "{d}");
        assert!(d.contains("\n  lines: string[],\n"), "{d}");
        let d = declaration(&method("get_status"));
        assert!(d.contains("\n  shoes_version: string | null,\n"), "{d}");
    }

    /// `unknown` is for entries and rows, whose shapes their descriptions
    /// and `spec.config` give, and not for a schema this module can't read.
    #[test]
    fn every_argument_but_an_entry_has_a_type() {
        for tool in HubMcp::methods().list_all() {
            let s = signature(&tool).replace("entry: unknown", "");
            assert!(!s.contains("unknown"), "{s}");
        }
    }
}
