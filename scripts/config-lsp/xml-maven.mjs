const STANDARD_ENTITIES = new Set(["amp", "lt", "gt", "quot", "apos"]);

export const XML_KIND = {
  Module: 2,
  Package: 4,
  Class: 5,
  Method: 6,
  Property: 7,
  Field: 8,
  Constant: 14,
  Object: 19,
};

export function decodeEntities(raw) {
  return raw
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

export function collectInterpolations(text, baseOffset, lines, out) {
  const re = /\$\{([A-Za-z0-9_.-]+)\}/gu;
  let match;
  while ((match = re.exec(text)) !== null) {
    const start = baseOffset + match.index;
    const end = start + match[0].length;
    out.push({
      name: match[1],
      start,
      end,
      range: lines.rangeAt(start, end),
      keyRange: lines.rangeAt(start + 2, end - 1),
    });
  }
}

export function checkEntities(segment, baseOffset, hasDoctype, lines, diagnostics) {
  for (let i = 0; i < segment.length; i++) {
    if (segment.charCodeAt(i) !== 38) continue;
    const semi = segment.indexOf(";", i + 1);
    const abs = baseOffset + i;
    if (semi < 0 || semi - i > 32 || /\s/u.test(segment.slice(i + 1, semi))) {
      diagnostics.push({
        range: lines.rangeAt(abs, abs + 1),
        severity: 1,
        source: "xml",
        code: "xml_unescaped_ampersand",
        message: "Unescaped '&' or unterminated XML entity reference.",
      });
      continue;
    }
    const entity = segment.slice(i + 1, semi);
    const validNumeric = /^#(?:[0-9]+|x[0-9a-fA-F]+)$/u.test(entity);
    if (!validNumeric && !STANDARD_ENTITIES.has(entity) && !hasDoctype) {
      diagnostics.push({
        range: lines.rangeAt(abs, baseOffset + semi + 1),
        severity: 2,
        source: "xml",
        code: "xml_unknown_entity",
        message: `Unknown XML entity '&${entity};'.`,
      });
    }
    i = semi;
  }
}

export function extractMavenMetadata(allElements, lines, diagnostics) {
  const mavenProperties = new Map();
  const mavenModules = [];
  for (const el of allElements) {
    if (el.parent?.tag === "properties" && el.children.length === 0) {
      mavenProperties.set(el.tag, {
        name: el.tag,
        value: decodeEntities(el.rawText).trim(),
        nameStart: el.nameStart,
        nameEnd: el.nameEnd,
        range: lines.rangeAt(el.nameStart, el.nameEnd),
        fullRange: lines.rangeAt(el.startOffset, el.endOffset),
      });
    } else if (el.tag === "module" && el.parent?.tag === "modules") {
      const modName = decodeEntities(el.rawText).trim();
      if (modName) {
        mavenModules.push({
          name: modName,
          start: el.startOffset,
          end: el.endOffset,
          range:
            el.textStart >= 0
              ? lines.rangeAt(el.textStart, el.textEnd)
              : lines.rangeAt(el.nameStart, el.nameEnd),
        });
      }
    } else if (el.tag === "dependencies") {
      const seenDeps = new Set();
      for (const child of el.children) {
        if (child.tag !== "dependency") continue;
        const g = child.children.find((c) => c.tag === "groupId")?.rawText.trim() ?? "";
        const a = child.children.find((c) => c.tag === "artifactId")?.rawText.trim() ?? "";
        const t = child.children.find((c) => c.tag === "type")?.rawText.trim() ?? "jar";
        const cl = child.children.find((c) => c.tag === "classifier")?.rawText.trim() ?? "";
        if (!g && !a) continue;
        const key = `${g}:${a}:${t}:${cl}`;
        if (seenDeps.has(key)) {
          diagnostics.push({
            range: lines.rangeAt(child.nameStart, child.nameEnd),
            severity: 2,
            source: "xml",
            code: "pom_duplicate_dependency",
            message: `Duplicate Maven dependency '${g}:${a}'.`,
          });
        } else {
          seenDeps.add(key);
        }
      }
    }
  }
  return { mavenProperties, mavenModules };
}
