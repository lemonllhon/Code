import { parse } from "smol-toml";
import { createLineIndex } from "../config-lsp/stdio-rpc.mjs";

function fields(doc) {
  const { rangeAt, starts } = createLineIndex(doc.text);
  const symbols = [];
  let table;
  let quote;
  for (const [line, text] of doc.text.split(/\r?\n/).entries()) {
    const multiline = quote;
    for (const match of text.matchAll(/"""|'''|"(?:\\.|[^"\\])*"|'[^']*'|#/g)) {
      if (quote) {
        if (match[0] === quote) quote = undefined;
      } else if (match[0] === "#") break;
      else if (match[0] === '"""' || match[0] === "'''") quote = match[0];
    }
    if (multiline) continue;
    const header = /^\s*\[{1,2}(.+?)\]{1,2}\s*(?:#.*)?$/.exec(text);
    const key = /^\s*((?:"[^"]*"|'[^']*'|[\w-]+)(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[\w-]+))*)\s*=/.exec(
      text,
    );
    const name = (header || key)?.[1];
    if (!name) continue;
    const start = starts[line] + text.indexOf(name);
    const symbol = {
      name,
      kind: header ? 3 : 20,
      range: rangeAt(starts[line], starts[line] + text.length),
      selectionRange: rangeAt(start, start + name.length),
    };
    if (header) {
      table = symbol;
      table.children = [];
      symbols.push(table);
    } else if (table) {
      table.children.push(symbol);
      table.range.end = symbol.range.end;
    } else symbols.push(symbol);
  }
  return symbols;
}
function isTable(value) {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date)
  );
}
function cargoIssues(data, doc) {
  const symbols = fields(doc);
  const issues = [];
  function report(section, key, type) {
    const table = symbols.find((s) => s.name === section);
    const path = key ? section + "." + key : section;
    const field =
      table?.children?.find((s) => s.name === key || s.name.startsWith(key + ".")) ??
      symbols.find((s) => s.name === path) ??
      table;
    issues.push({
      range: field?.selectionRange ?? createLineIndex(doc.text).rangeAt(0),
      severity: 1,
      source: "cargo",
      message: path + " must be " + type,
    });
  }
  for (const [section, pkg] of [
    ["package", data.package],
    ["workspace.package", data.workspace?.package],
  ]) {
    if (pkg === undefined) continue;
    if (!isTable(pkg)) {
      report(section, "", "a table");
      continue;
    }
    for (const key of [
      "name",
      "version",
      "edition",
      "rust-version",
      "license",
      "description",
      "repository",
      "homepage",
    ]) {
      const value = pkg[key];
      if (value === undefined || typeof value === "string") continue;
      if (section === "package" && key !== "name" && value?.workspace === true) continue;
      report(section, key, "a string");
    }
  }
  for (const section of [
    "dependencies",
    "dev-dependencies",
    "build-dependencies",
    "workspace.dependencies",
  ]) {
    const deps =
      section === "workspace.dependencies" ? data.workspace?.dependencies : data[section];
    if (deps === undefined) continue;
    if (!isTable(deps)) {
      report(section, "", "a table");
      continue;
    }
    for (const [name, spec] of Object.entries(deps)) {
      if (typeof spec === "string") continue;
      if (!isTable(spec)) {
        report(section, name, "a version string or table");
        continue;
      }
      for (const key of [
        "version",
        "path",
        "git",
        "package",
        "branch",
        "tag",
        "rev",
        "workspace",
        "optional",
        "default-features",
      ]) {
        const type = ["workspace", "optional", "default-features"].includes(key)
          ? "boolean"
          : "string";
        if (key in spec && typeof spec[key] !== type)
          report(section, name, "a dependency with " + type + " " + key);
      }
    }
  }
  return issues;
}
export default {
  documentSymbols: fields,
  diagnostics(doc) {
    let data;
    try {
      data = parse(doc.text);
    } catch (error) {
      const { starts, rangeAt } = createLineIndex(doc.text);
      const offset = (starts[error.line - 1] ?? 0) + (error.column ?? 1) - 1;
      return [
        { range: rangeAt(offset, offset + 1), severity: 1, source: "toml", message: error.message },
      ];
    }
    return /\/Cargo\.toml$/i.test(doc.uri) ? cargoIssues(data, doc) : [];
  },
};
