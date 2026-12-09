use execd_protocol::OutlineSymbol;
use tree_sitter::{Language, Node, Parser};

const MAX_SIG_CHARS: usize = 160;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum TsDialect {
    TypeScript,
    Tsx,
}

pub fn try_extract_treesitter_outline(
    source: &str,
    language: &str,
    ts_dialect: Option<TsDialect>,
    cap: usize,
) -> Option<Vec<OutlineSymbol>> {
    match language {
        "typescript" | "javascript" => extract_ts_js_outline(source, ts_dialect, cap),
        "rust" => extract_with_lang(source, tree_sitter_rust::LANGUAGE.into(), |root| {
            let mut out = Vec::new();
            collect_rust_items(source, root, None, cap, &mut out);
            out
        }),
        "python" => extract_with_lang(source, tree_sitter_python::LANGUAGE.into(), |root| {
            let mut out = Vec::new();
            collect_python_items(source, root, None, cap, &mut out);
            out
        }),
        "go" => extract_with_lang(source, tree_sitter_go::LANGUAGE.into(), |root| {
            let mut out = Vec::new();
            collect_go_items(source, root, cap, &mut out);
            out
        }),
        _ => None,
    }
}

fn extract_with_lang<F>(source: &str, lang: Language, build: F) -> Option<Vec<OutlineSymbol>>
where
    F: FnOnce(Node<'_>) -> Vec<OutlineSymbol>,
{
    let mut parser = Parser::new();
    parser.set_language(&lang).ok()?;
    let tree = parser.parse(source, None)?;
    Some(build(tree.root_node()))
}

fn extract_ts_js_outline(
    source: &str,
    dialect: Option<TsDialect>,
    cap: usize,
) -> Option<Vec<OutlineSymbol>> {
    let mut parser = Parser::new();
    match dialect {
        Some(TsDialect::Tsx) => {
            let lang: Language = tree_sitter_typescript::LANGUAGE_TSX.into();
            parser.set_language(&lang).ok()?;
            let tree = parser.parse(source, None)?;
            let mut out = Vec::new();
            collect_ts_items(source, tree.root_node(), cap, &mut out);
            Some(out)
        }
        Some(TsDialect::TypeScript) => {
            let lang: Language = tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into();
            parser.set_language(&lang).ok()?;
            let tree = parser.parse(source, None)?;
            let mut out = Vec::new();
            collect_ts_items(source, tree.root_node(), cap, &mut out);
            Some(out)
        }
        None => {
            // 未提供文件后缀（例如直接调用 extract_outline_from_str）时优先按标准 TS 解析，
            // 若根语法树出现 JSX 错误再自动切换到 TSX 语法重解析，兼顾 `<T>(x: T) => x` 与 JSX。
            let ts_lang: Language = tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into();
            parser.set_language(&ts_lang).ok()?;
            let ts_tree = parser.parse(source, None)?;
            if ts_tree.root_node().has_error() {
                let tsx_lang: Language = tree_sitter_typescript::LANGUAGE_TSX.into();
                if parser.set_language(&tsx_lang).is_ok() {
                    if let Some(tsx_tree) = parser.parse(source, None) {
                        if !tsx_tree.root_node().has_error() {
                            let mut out = Vec::new();
                            collect_ts_items(source, tsx_tree.root_node(), cap, &mut out);
                            return Some(out);
                        }
                    }
                }
            }
            let mut out = Vec::new();
            collect_ts_items(source, ts_tree.root_node(), cap, &mut out);
            Some(out)
        }
    }
}

fn collect_ts_items(source: &str, root: Node<'_>, cap: usize, out: &mut Vec<OutlineSymbol>) {
    let mut cursor = root.walk();
    for child in root.named_children(&mut cursor) {
        if out.len() >= cap {
            break;
        }
        visit_ts_top_node(source, child, None, cap, out);
    }
}

fn visit_ts_top_node(
    source: &str,
    node: Node<'_>,
    outer: Option<Node<'_>>,
    cap: usize,
    out: &mut Vec<OutlineSymbol>,
) {
    if out.len() >= cap {
        return;
    }
    let span_node = outer.unwrap_or(node);
    match node.kind() {
        "export_statement" => {
            if let Some(decl) = node.child_by_field_name("declaration") {
                visit_ts_top_node(source, decl, Some(span_node), cap, out);
            } else if let Some(val) = node.child_by_field_name("value") {
                if matches!(
                    val.kind(),
                    "function_expression" | "arrow_function" | "class"
                ) {
                    push_symbol(
                        out,
                        "default",
                        "default".to_string(),
                        signature_until_body(source, span_node, val.child_by_field_name("body")),
                        span_node,
                    );
                }
            }
        }
        "ambient_declaration" => {
            let mut cursor = node.walk();
            for sub in node.named_children(&mut cursor) {
                visit_ts_top_node(source, sub, Some(span_node), cap, out);
            }
        }
        "function_declaration" | "generator_function_declaration" | "function_signature" => {
            if let Some(name) = field_text(source, node, "name") {
                let sig = signature_until_body(source, span_node, node.child_by_field_name("body"));
                push_symbol(out, "function", name, sig, span_node);
            }
        }
        "class_declaration" | "abstract_class_declaration" => {
            if let Some(class_name) = field_text(source, node, "name") {
                let body = node.child_by_field_name("body");
                let sig = signature_until_body(source, span_node, body);
                push_symbol(out, "class", class_name.clone(), sig, span_node);
                if let Some(body_node) = body {
                    collect_ts_class_members(source, body_node, &class_name, cap, out);
                }
            }
        }
        "interface_declaration" => {
            if let Some(name) = field_text(source, node, "name") {
                let sig = signature_until_body(source, span_node, node.child_by_field_name("body"));
                push_symbol(out, "interface", name, sig, span_node);
            }
        }
        "type_alias_declaration" => {
            if let Some(name) = field_text(source, node, "name") {
                let sig = normalize_signature(node_slice(source, span_node));
                push_symbol(out, "type", name, sig, span_node);
            }
        }
        "enum_declaration" => {
            if let Some(name) = field_text(source, node, "name") {
                let sig = signature_until_body(source, span_node, node.child_by_field_name("body"));
                push_symbol(out, "enum", name, sig, span_node);
            }
        }
        "internal_module" | "module" => {
            if let Some(name) = field_text(source, node, "name") {
                let body = node.child_by_field_name("body");
                let sig = signature_until_body(source, span_node, body);
                push_symbol(out, "namespace", name, sig, span_node);
            }
        }
        "lexical_declaration" | "variable_declaration" => {
            let mut cursor = node.walk();
            for decl in node.named_children(&mut cursor) {
                if out.len() >= cap {
                    break;
                }
                if decl.kind() != "variable_declarator" {
                    continue;
                }
                let Some(name_node) = decl.child_by_field_name("name") else {
                    continue;
                };
                if name_node.kind() != "identifier" {
                    continue;
                }
                let name = node_slice(source, name_node).trim().to_string();
                if name.is_empty() {
                    continue;
                }
                let val = decl.child_by_field_name("value");
                let (kind, body) = match val.map(|v| v.kind()) {
                    Some("arrow_function" | "function_expression" | "generator_function") => {
                        ("function", val.and_then(|v| v.child_by_field_name("body")))
                    }
                    _ => ("const", None),
                };
                let sig = if let Some(b) = body {
                    signature_until_byte(source, span_node.start_byte(), b.start_byte())
                } else if let Some(v) = val {
                    signature_until_byte(source, span_node.start_byte(), v.start_byte())
                } else {
                    normalize_signature(node_slice(source, span_node))
                };
                push_symbol(out, kind, name, sig, span_node);
            }
        }
        _ => {}
    }
}

fn collect_ts_class_members(
    source: &str,
    class_body: Node<'_>,
    class_name: &str,
    cap: usize,
    out: &mut Vec<OutlineSymbol>,
) {
    let mut cursor = class_body.walk();
    for member in class_body.named_children(&mut cursor) {
        if out.len() >= cap {
            break;
        }
        match member.kind() {
            "method_definition" | "abstract_method_signature" | "method_signature" => {
                if let Some(mname) = field_text(source, member, "name") {
                    let sig =
                        signature_until_body(source, member, member.child_by_field_name("body"));
                    push_symbol(
                        out,
                        "method",
                        format!("{}.{}", class_name, mname),
                        sig,
                        member,
                    );
                }
            }
            "public_field_definition" | "field_definition" => {
                let Some(val) = member.child_by_field_name("value") else {
                    continue;
                };
                if !matches!(val.kind(), "arrow_function" | "function_expression") {
                    continue;
                }
                if let Some(fname) = field_text(source, member, "name") {
                    let sig = signature_until_body(source, member, val.child_by_field_name("body"));
                    push_symbol(
                        out,
                        "method",
                        format!("{}.{}", class_name, fname),
                        sig,
                        member,
                    );
                }
            }
            _ => {}
        }
    }
}

fn collect_rust_items(
    source: &str,
    container: Node<'_>,
    owner_type: Option<&str>,
    cap: usize,
    out: &mut Vec<OutlineSymbol>,
) {
    let mut cursor = container.walk();
    for item in container.named_children(&mut cursor) {
        if out.len() >= cap {
            break;
        }
        match item.kind() {
            "function_item" | "function_signature_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let (kind, full_name) = if let Some(owner) = owner_type {
                        ("method", format!("{}::{}", owner, name))
                    } else {
                        ("fn", name)
                    };
                    let sig = signature_until_body(source, item, item.child_by_field_name("body"));
                    push_symbol(out, kind, full_name, sig, item);
                }
            }
            "struct_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = signature_until_body(source, item, item.child_by_field_name("body"));
                    push_symbol(out, "struct", name, sig, item);
                }
            }
            "enum_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = signature_until_body(source, item, item.child_by_field_name("body"));
                    push_symbol(out, "enum", name, sig, item);
                }
            }
            "trait_item" => {
                if let Some(trait_name) = field_text(source, item, "name") {
                    let body = item.child_by_field_name("body");
                    let sig = signature_until_body(source, item, body);
                    push_symbol(out, "trait", trait_name.clone(), sig, item);
                    if let Some(body_node) = body {
                        collect_rust_items(source, body_node, Some(&trait_name), cap, out);
                    }
                }
            }
            "impl_item" => {
                let Some(ty_node) = item.child_by_field_name("type") else {
                    continue;
                };
                let raw_type = collapse_ws(node_slice(source, ty_node));
                let impl_label = if let Some(tr_node) = item.child_by_field_name("trait") {
                    format!(
                        "{} for {}",
                        collapse_ws(node_slice(source, tr_node)),
                        raw_type
                    )
                } else {
                    raw_type.clone()
                };
                let body = item.child_by_field_name("body");
                let sig = signature_until_body(source, item, body);
                push_symbol(out, "impl", impl_label, sig, item);
                if let Some(body_node) = body {
                    let short_owner = strip_generic_args(&raw_type);
                    collect_rust_items(source, body_node, Some(&short_owner), cap, out);
                }
            }
            "type_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = normalize_signature(node_slice(source, item));
                    push_symbol(out, "type", name, sig, item);
                }
            }
            "const_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = signature_until_body(source, item, item.child_by_field_name("value"));
                    push_symbol(out, "const", name, sig, item);
                }
            }
            "static_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = signature_until_body(source, item, item.child_by_field_name("value"));
                    push_symbol(out, "static", name, sig, item);
                }
            }
            "mod_item" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = signature_until_body(source, item, item.child_by_field_name("body"));
                    push_symbol(out, "mod", name, sig, item);
                }
            }
            "macro_definition" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = format!("macro_rules! {}", name);
                    push_symbol(out, "macro", name, sig, item);
                }
            }
            _ => {}
        }
    }
}

fn collect_python_items(
    source: &str,
    container: Node<'_>,
    owner_class: Option<&str>,
    cap: usize,
    out: &mut Vec<OutlineSymbol>,
) {
    let mut cursor = container.walk();
    for child in container.named_children(&mut cursor) {
        if out.len() >= cap {
            break;
        }
        let (span_node, def_node) = if child.kind() == "decorated_definition" {
            match child.child_by_field_name("definition") {
                Some(d) => (child, d),
                None => continue,
            }
        } else {
            (child, child)
        };

        match def_node.kind() {
            "function_definition" => {
                let Some(name) = field_text(source, def_node, "name") else {
                    continue;
                };
                let raw_def = node_slice(source, def_node).trim_start();
                let is_async = raw_def.starts_with("async ");
                let (kind, full_name) = if let Some(cls) = owner_class {
                    ("method", format!("{}.{}", cls, name))
                } else if is_async {
                    ("async_function", name)
                } else {
                    ("function", name)
                };
                let sig =
                    signature_until_body(source, span_node, def_node.child_by_field_name("body"));
                push_symbol(out, kind, full_name, sig, span_node);
            }
            "class_definition" => {
                let Some(cls_name) = field_text(source, def_node, "name") else {
                    continue;
                };
                let qualified_cls = if let Some(parent) = owner_class {
                    format!("{}.{}", parent, cls_name)
                } else {
                    cls_name
                };
                let body = def_node.child_by_field_name("body");
                let sig = signature_until_body(source, span_node, body);
                push_symbol(out, "class", qualified_cls.clone(), sig, span_node);
                if let Some(body_node) = body {
                    collect_python_items(source, body_node, Some(&qualified_cls), cap, out);
                }
            }
            _ => {}
        }
    }
}

fn collect_go_items(source: &str, root: Node<'_>, cap: usize, out: &mut Vec<OutlineSymbol>) {
    let mut cursor = root.walk();
    for item in root.named_children(&mut cursor) {
        if out.len() >= cap {
            break;
        }
        match item.kind() {
            "function_declaration" => {
                if let Some(name) = field_text(source, item, "name") {
                    let sig = signature_until_body(source, item, item.child_by_field_name("body"));
                    push_symbol(out, "func", name, sig, item);
                }
            }
            "method_declaration" => {
                if let Some(name) = field_text(source, item, "name") {
                    let recv = item
                        .child_by_field_name("receiver")
                        .and_then(|r| extract_go_receiver_type(source, r));
                    let full_name = match recv {
                        Some(r) if !r.is_empty() => format!("{}.{}", r, name),
                        _ => name,
                    };
                    let sig = signature_until_body(source, item, item.child_by_field_name("body"));
                    push_symbol(out, "method", full_name, sig, item);
                }
            }
            "type_declaration" => {
                let mut tc = item.walk();
                for spec in item.named_children(&mut tc) {
                    if out.len() >= cap {
                        break;
                    }
                    if !matches!(spec.kind(), "type_spec" | "type_alias") {
                        continue;
                    }
                    let Some(name) = field_text(source, spec, "name") else {
                        continue;
                    };
                    let ty = spec.child_by_field_name("type");
                    let kind = match ty.map(|t| t.kind()) {
                        Some("struct_type") => "struct",
                        Some("interface_type") => "interface",
                        _ => "type",
                    };
                    let sig = match ty {
                        Some(t) if matches!(t.kind(), "struct_type" | "interface_type") => {
                            format!("type {} {}", name, kind)
                        }
                        _ => normalize_signature(&format!("type {}", node_slice(source, spec))),
                    };
                    push_symbol(out, kind, name, sig, spec);
                }
            }
            _ => {}
        }
    }
}

fn extract_go_receiver_type(source: &str, receiver: Node<'_>) -> Option<String> {
    let mut cursor = receiver.walk();
    for param in receiver.named_children(&mut cursor) {
        if let Some(ty) = param.child_by_field_name("type") {
            let raw = node_slice(source, ty).trim().trim_start_matches('*').trim();
            return Some(strip_generic_args(raw));
        }
    }
    None
}

fn strip_generic_args(raw: &str) -> String {
    let before_generic = raw
        .split(['<', '['])
        .next()
        .unwrap_or(raw)
        .trim()
        .trim_start_matches('&')
        .trim_start_matches("mut ")
        .trim();
    before_generic
        .rsplit("::")
        .next()
        .unwrap_or(before_generic)
        .trim()
        .to_string()
}

fn field_text(source: &str, node: Node<'_>, field: &str) -> Option<String> {
    let child = node.child_by_field_name(field)?;
    let s = node_slice(source, child).trim();
    if s.is_empty() {
        None
    } else {
        Some(s.to_string())
    }
}

fn node_slice<'a>(source: &'a str, node: Node<'_>) -> &'a str {
    source.get(node.start_byte()..node.end_byte()).unwrap_or("")
}

fn signature_until_body(source: &str, span_node: Node<'_>, body: Option<Node<'_>>) -> String {
    let end = body
        .map(|b| b.start_byte().max(span_node.start_byte()))
        .unwrap_or_else(|| span_node.end_byte());
    signature_until_byte(source, span_node.start_byte(), end)
}

fn signature_until_byte(source: &str, start_byte: usize, end_byte: usize) -> String {
    let slice = source
        .get(start_byte..end_byte.max(start_byte))
        .unwrap_or("");
    normalize_signature(slice)
}

fn collapse_ws(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_signature(raw: &str) -> String {
    let collapsed = collapse_ws(raw);
    let trimmed = collapsed
        .trim_end_matches(['{', ';', '=', ':'])
        .trim_end_matches("=>")
        .trim();
    if trimmed.chars().count() <= MAX_SIG_CHARS {
        trimmed.to_string()
    } else {
        let mut out: String = trimmed.chars().take(MAX_SIG_CHARS - 3).collect();
        out.push_str("...");
        out
    }
}

fn push_symbol(
    out: &mut Vec<OutlineSymbol>,
    kind: &str,
    name: String,
    signature: String,
    node: Node<'_>,
) {
    let start_line = node.start_position().row + 1;
    let mut end_row = node.end_position().row;
    if node.end_position().column == 0 && end_row > node.start_position().row {
        end_row -= 1;
    }
    let end_line = (end_row + 1).max(start_line);
    out.push(OutlineSymbol {
        kind: kind.to_string(),
        name,
        signature,
        start_line,
        end_line,
    });
}
