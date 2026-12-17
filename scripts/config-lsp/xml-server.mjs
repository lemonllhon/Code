import { basename, dirname, join, relative } from "node:path";
import {
  safeSymbolName,
  startStdioLspServer,
  uriToPath,
  walkWorkspaceFiles,
} from "./stdio-rpc.mjs";
import { parseXmlDocument, XML_KIND } from "./xml-parser.mjs";

const XML_EXTENSIONS = new Set([".xml", ".xsd", ".xsl", ".xslt", ".pom"]);
const POM_EXTENSIONS = new Set([".xml", ".pom"]);
const MAX_SYMBOL_DEPTH = 14;

function childText(el, tagName) {
  const found = el.children.find((c) => c.tag === tagName);
  return found ? found.rawText.trim() : "";
}

function describeElement(el) {
  if (el.tag === "dependency" || el.tag === "plugin") {
    const g = childText(el, "groupId");
    const a = childText(el, "artifactId");
    const v = childText(el, "version");
    const label = g && a ? `${g}:${a}` : a || g || el.tag;
    return {
      name: safeSymbolName(label, el.tag),
      detail: v || undefined,
      kind: XML_KIND.Package,
    };
  }
  if (el.tag === "module" && el.parent?.tag === "modules") {
    const mod = el.rawText.trim();
    return {
      name: safeSymbolName(mod || "module", "module"),
      detail: "module",
      kind: XML_KIND.Module,
    };
  }
  if (el.parent?.tag === "properties" && el.children.length === 0) {
    return {
      name: safeSymbolName(el.tag, "property"),
      detail: el.rawText.trim().slice(0, 48) || undefined,
      kind: XML_KIND.Property,
    };
  }
  const idAttr =
    el.attrs.get("id")?.value ||
    el.attrs.get("name")?.value ||
    el.attrs.get("namespace")?.value ||
    el.attrs.get("key")?.value;
  if (idAttr) {
    return {
      name: safeSymbolName(`${el.tag}#${idAttr}`, el.tag),
      detail: el.attrs.get("resultType")?.value || el.attrs.get("class")?.value || undefined,
      kind:
        el.tag === "select" || el.tag === "insert" || el.tag === "update" || el.tag === "delete"
          ? XML_KIND.Method
          : XML_KIND.Class,
    };
  }
  if (el.tag === "project" && childText(el, "artifactId")) {
    const g = childText(el, "groupId") || "";
    const a = childText(el, "artifactId");
    return {
      name: safeSymbolName(g ? `project (${g}:${a})` : `project (${a})`, "project"),
      detail: childText(el, "packaging") || undefined,
      kind: XML_KIND.Module,
    };
  }
  const textPreview =
    el.children.length === 0 && el.rawText.trim() ? el.rawText.trim().slice(0, 48) : undefined;
  return {
    name: safeSymbolName(el.tag, "element"),
    detail: textPreview,
    kind: el.children.length > 0 ? XML_KIND.Object : XML_KIND.Field,
  };
}

function toDocumentSymbols(elements, lines, depth = 0) {
  if (depth > MAX_SYMBOL_DEPTH) return [];
  const out = [];
  for (const el of elements) {
    const info = describeElement(el);
    const children = toDocumentSymbols(el.children, lines, depth + 1);
    out.push({
      name: info.name,
      ...(info.detail ? { detail: info.detail } : {}),
      kind: info.kind,
      range: lines.rangeAt(el.startOffset, el.endOffset),
      selectionRange: lines.rangeAt(el.nameStart, el.nameEnd),
      ...(children.length > 0 ? { children } : {}),
    });
  }
  return out;
}

const parseCache = new Map();
let workspacePomCache;

function getParsed(doc) {
  const hit = parseCache.get(doc.uri);
  if (hit && hit.text === doc.text) return hit.parsed;
  const parsed = parseXmlDocument(doc.text);
  if (parseCache.size > 64) parseCache.clear();
  parseCache.set(doc.uri, { text: doc.text, parsed });
  return parsed;
}

function getWorkspacePoms(ctx) {
  if (!ctx.workspaceRoot) return [];
  if (!workspacePomCache || workspacePomCache.root !== ctx.workspaceRoot) {
    const files = walkWorkspaceFiles(ctx.workspaceRoot, POM_EXTENSIONS).filter(
      (f) => basename(f.filePath).toLowerCase() === "pom.xml" || f.filePath.endsWith(".pom"),
    );
    workspacePomCache = { root: ctx.workspaceRoot, files };
  }
  return workspacePomCache.files.map((file) => {
    const activeText = ctx.openDocs.get(file.uri)?.text ?? file.text;
    return {
      ...file,
      parsed: getParsed({ uri: file.uri, text: activeText }),
    };
  });
}

function sameXmlPath(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  const norm = (p) =>
    process.platform === "darwin"
      ? p.normalize("NFC").replace(/^\/(var|tmp|etc)(?=\/|$)/u, "/private/$1")
      : process.platform === "win32"
        ? p.toLowerCase()
        : p;
  return norm(a) === norm(b);
}

// 仅在授权目录已枚举的 POM 中追溯父链，避免同名兄弟模块和越界 relativePath。
function propertyOwner(doc, name, poms) {
  let current = doc;
  const visited = new Set();
  while (current && !visited.has(current.uri)) {
    visited.add(current.uri);
    const prop = current.parsed.mavenProperties.get(name);
    if (prop) return { ...current, prop };
    const parent = current.parsed.roots[0]?.children.find((el) => el.tag === "parent");
    const rel =
      parent?.children.find((el) => el.tag === "relativePath")?.rawText.trim() ?? "../pom.xml";
    if (!rel) return;
    const path = join(dirname(current.filePath), rel);
    const candidate = poms.find(
      (p) => sameXmlPath(p.filePath, path) || sameXmlPath(p.filePath, join(path, "pom.xml")),
    );
    if (!candidate) return;
    const root = candidate.parsed.roots[0];
    if (!root) return;
    if (parent) {
      if (
        ["artifactId", "groupId", "version"].some(
          (key) =>
            childText(parent, key) &&
            childText(root, key) &&
            childText(root, key) !== childText(parent, key),
        )
      )
        return;
    } else if (
      !candidate.parsed.mavenModules.some((mod) =>
        sameXmlPath(join(dirname(candidate.filePath), mod.name, "pom.xml"), current.filePath),
      )
    )
      return;
    current = candidate;
  }
}

// MyBatis 跨文件引用使用完整命名空间；普通 XML 的 id 仍在单文件内解析。
function idLocations(doc, parsed, target, ctx, refs) {
  const namespace = (p) => p.roots[0]?.tag === "mapper" && p.roots[0].attrs.get("namespace")?.value;
  const qualify = (ns, id) => (ns && !id.includes(".") ? ns + "." + id : id);
  const ns = namespace(parsed);
  const wanted = qualify(ns, target);
  const files = ns
    ? walkWorkspaceFiles(ctx.workspaceRoot, XML_EXTENSIONS).filter((f) => f.uri !== doc.uri)
    : [];
  const out = [];
  for (const file of [doc, ...files]) {
    const p = file === doc ? parsed : getParsed(ctx.openDocs.get(file.uri) ?? file);
    const owner = namespace(p);
    if (ns && !owner) continue;
    for (const [key, def] of p.idDefs)
      if (qualify(owner, key) === wanted) out.push({ uri: file.uri, range: def.range });
    if (refs)
      for (const ref of p.idRefs)
        if (qualify(owner, ref.target) === wanted) out.push({ uri: file.uri, range: ref.range });
  }
  return out;
}

function findPropertyAt(parsed, offset) {
  for (const interp of parsed.interpolations) {
    if (offset >= interp.start && offset <= interp.end) return interp.name;
  }
  for (const [name, prop] of parsed.mavenProperties) {
    if (offset >= prop.nameStart && offset <= prop.nameEnd) return name;
  }
  return undefined;
}

function findIdTargetAt(parsed, offset) {
  for (const ref of parsed.idRefs) {
    if (offset >= ref.start && offset <= ref.end) return ref.target;
  }
  for (const [id, def] of parsed.idDefs) {
    const s = parsed.lines.offsetAt(def.range.start);
    const e = parsed.lines.offsetAt(def.range.end);
    if (offset >= s && offset <= e) return id;
  }
  return undefined;
}

startStdioLspServer({
  onDocumentChanged(uri) {
    parseCache.delete(uri);
  },
  onDocumentClose(uri) {
    parseCache.delete(uri);
  },
  onWatchedFilesChanged() {
    parseCache.clear();
    workspacePomCache = undefined;
  },
  diagnostics(doc) {
    return getParsed(doc).diagnostics;
  },
  documentSymbols(doc) {
    const parsed = getParsed(doc);
    return toDocumentSymbols(parsed.roots, parsed.lines);
  },
  hover(doc, position, ctx) {
    const parsed = getParsed(doc);
    const offset = parsed.lines.offsetAt(position);
    const propName = findPropertyAt(parsed, offset);
    if (propName) {
      const local = parsed.mavenProperties.get(propName);
      if (local) {
        return {
          contents: {
            kind: "markdown",
            value: `Maven property \`${propName}\` = \`${local.value}\``,
          },
        };
      }
      const pom = propertyOwner(
        { ...doc, parsed, filePath: uriToPath(doc.uri) },
        propName,
        getWorkspacePoms(ctx),
      );
      if (pom) {
        const hit = pom.prop;
        if (hit) {
          const rel = ctx.workspaceRoot
            ? relative(ctx.workspaceRoot, pom.filePath).replaceAll("\\", "/")
            : "pom.xml";
          return {
            contents: {
              kind: "markdown",
              value: `Maven property \`${propName}\` = \`${hit.value}\` *(defined in ${rel})*`,
            },
          };
        }
      }
    }
    let deepest;
    for (const el of parsed.allElements) {
      if (offset >= el.startOffset && offset <= el.endOffset) {
        if (!deepest || el.endOffset - el.startOffset <= deepest.endOffset - deepest.startOffset) {
          deepest = el;
        }
      }
    }
    if (!deepest) return null;
    const info = describeElement(deepest);
    const pathStr = deepest.path.join(" > ");
    const detail = info.detail ? `\n\nValue: \`${info.detail}\`` : "";
    return {
      contents: { kind: "markdown", value: `\`<${deepest.tag}>\` (${pathStr})${detail}` },
    };
  },
  definition(doc, position, ctx) {
    const parsed = getParsed(doc);
    const offset = parsed.lines.offsetAt(position);
    const propName = findPropertyAt(parsed, offset);
    if (propName) {
      if (parsed.mavenProperties.has(propName)) {
        return [{ uri: doc.uri, range: parsed.mavenProperties.get(propName).range }];
      }
      const owner = propertyOwner(
        { ...doc, parsed, filePath: uriToPath(doc.uri) },
        propName,
        getWorkspacePoms(ctx),
      );
      return owner ? [{ uri: owner.uri, range: owner.prop.range }] : [];
    }
    for (const mod of parsed.mavenModules) {
      if (offset >= mod.start && offset <= mod.end) {
        const curPath = uriToPath(doc.uri);
        if (!curPath) break;
        const targetPom = join(dirname(curPath), mod.name, "pom.xml");
        const targetEntry = getWorkspacePoms(ctx).find((p) => sameXmlPath(p.filePath, targetPom));
        const targetParsed = targetEntry?.parsed;
        if (targetParsed) {
          const rootEl = targetParsed.roots[0];
          const range = rootEl
            ? targetParsed.lines.rangeAt(rootEl.nameStart, rootEl.nameEnd)
            : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
          return [{ uri: targetEntry.uri, range }];
        }
      }
    }
    const idTarget = findIdTargetAt(parsed, offset);
    if (idTarget) return idLocations(doc, parsed, idTarget, ctx, false);
    return [];
  },
  references(doc, position, ctx) {
    const parsed = getParsed(doc);
    const offset = parsed.lines.offsetAt(position);
    const propName = findPropertyAt(parsed, offset);
    if (propName) {
      const out = [];
      const poms = getWorkspacePoms(ctx);
      const seenUris = new Set(poms.map((p) => p.uri));
      const current = { uri: doc.uri, parsed, filePath: uriToPath(doc.uri) };
      const owner = propertyOwner(current, propName, poms);
      if (!owner) return [];
      const targets = seenUris.has(doc.uri) ? poms : [current, ...poms];
      for (const item of targets) {
        if (propertyOwner(item, propName, poms)?.uri !== owner.uri) continue;
        if (item.parsed.mavenProperties.has(propName)) {
          out.push({ uri: item.uri, range: item.parsed.mavenProperties.get(propName).range });
        }
        for (const interp of item.parsed.interpolations) {
          if (interp.name === propName) out.push({ uri: item.uri, range: interp.keyRange });
        }
      }
      return out;
    }
    const idTarget = findIdTargetAt(parsed, offset);
    if (idTarget) return idLocations(doc, parsed, idTarget, ctx, true);
    return [];
  },
  workspaceSymbols(query, ctx) {
    const needle = query.trim().toLowerCase();
    if (!needle || !ctx.workspaceRoot) return [];
    const files = walkWorkspaceFiles(ctx.workspaceRoot, XML_EXTENSIONS);
    const matches = [];
    for (const file of files) {
      const activeText = ctx.openDocs.get(file.uri)?.text ?? file.text;
      const parsed = getParsed({ uri: file.uri, text: activeText });
      for (const el of parsed.allElements) {
        const info = describeElement(el);
        if (
          info.name.toLowerCase().includes(needle) ||
          (info.detail && info.detail.toLowerCase().includes(needle))
        ) {
          matches.push({
            name: info.name,
            kind: info.kind,
            location: { uri: file.uri, range: parsed.lines.rangeAt(el.nameStart, el.nameEnd) },
          });
          if (matches.length >= 100) return matches;
        }
      }
    }
    return matches;
  },
});
