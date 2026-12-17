import { extname, isAbsolute, relative, resolve as resolvePath } from "node:path";

const propertiesByPrefix = {
  bg: "background-color",
  text: "color",
  border: "border-color",
  ring: "--tw-ring-color",
  fill: "fill",
  stroke: "stroke",
  outline: "outline-color",
  p: "padding",
  px: "padding-inline",
  py: "padding-block",
  pt: "padding-top",
  pb: "padding-bottom",
  pl: "padding-left",
  pr: "padding-right",
  ps: "padding-inline-start",
  pe: "padding-inline-end",
  m: "margin",
  mx: "margin-inline",
  my: "margin-block",
  mt: "margin-top",
  mb: "margin-bottom",
  ml: "margin-left",
  mr: "margin-right",
  ms: "margin-inline-start",
  me: "margin-inline-end",
  w: "width",
  h: "height",
  size: "size",
  "min-w": "min-width",
  "max-w": "max-width",
  "min-h": "min-height",
  "max-h": "max-height",
  gap: "gap",
  "gap-x": "column-gap",
  "gap-y": "row-gap",
  top: "top",
  right: "right",
  bottom: "bottom",
  left: "left",
  inset: "inset",
  "inset-x": "inset-inline",
  "inset-y": "inset-block",
  start: "inset-inline-start",
  end: "inset-inline-end",
  rounded: "border-radius",
  shadow: "box-shadow",
  font: "font-family",
  animate: "animation",
  opacity: "opacity",
  z: "z-index",
};

const NEGATIVE_ALLOWED = new Set([
  "m",
  "mx",
  "my",
  "mt",
  "mb",
  "ml",
  "mr",
  "ms",
  "me",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "inset-x",
  "inset-y",
  "start",
  "end",
  "z",
]);

function scaleCandidatesFor(prefix) {
  if (["bg", "text", "border", "ring", "fill", "stroke", "outline"].includes(prefix))
    return ["color"];
  if (
    ["top", "right", "bottom", "left", "inset", "inset-x", "inset-y", "start", "end"].includes(
      prefix,
    )
  )
    return ["inset", "spacing"];
  if (["p", "px", "py", "pt", "pb", "pl", "pr", "ps", "pe"].includes(prefix))
    return ["padding", "spacing"];
  if (["m", "mx", "my", "mt", "mb", "ml", "mr", "ms", "me"].includes(prefix))
    return ["margin", "spacing"];
  if (prefix === "w") return ["width", "spacing"];
  if (prefix === "h") return ["height", "spacing"];
  if (prefix === "size") return ["width", "height", "spacing"];
  if (["min-w", "max-w", "min-h", "max-h"].includes(prefix)) return [prefix, "spacing"];
  if (["gap", "gap-x", "gap-y"].includes(prefix)) return ["gap", "spacing"];
  return [
    {
      rounded: "radius",
      shadow: "shadow",
      font: "font",
      animate: "animate",
      opacity: "opacity",
      z: "z",
    }[prefix] ?? "spacing",
  ];
}

function formatTokenCss(prefix, match, negative, value) {
  const formattedVal = negative ? `calc(${value} * -1)` : value;
  if (!match) return `font-size: ${formattedVal};`;
  if (prefix === "size") return `width: ${formattedVal}; height: ${formattedVal};`;
  return `${propertiesByPrefix[prefix]}: ${formattedVal};`;
}

export function customRule(candidate, tokens) {
  const parts = candidate.split(":");
  const rawName = parts.pop();
  const negative = rawName.startsWith("-");
  const name = negative ? rawName.slice(1) : rawName;
  const firstDash = name.indexOf("-");
  if (firstDash < 0 && !parts.length) return;
  let prefix = "";
  let suffix = "";
  if (firstDash > 0) {
    const secondDash = name.indexOf("-", firstDash + 1);
    if (secondDash > 0 && Object.hasOwn(propertiesByPrefix, name.slice(0, secondDash))) {
      prefix = name.slice(0, secondDash);
      suffix = name.slice(secondDash + 1);
    } else {
      prefix = name.slice(0, firstDash);
      suffix = name.slice(firstDash + 1);
    }
  }
  let match;
  if (
    prefix &&
    Object.hasOwn(propertiesByPrefix, prefix) &&
    (!negative || NEGATIVE_ALLOWED.has(prefix))
  ) {
    for (const scale of scaleCandidatesFor(prefix)) {
      const hit = tokens.get("--" + scale + "-" + suffix);
      if (hit) {
        match = hit;
        break;
      }
    }
  }
  const size = !negative && prefix === "text" && tokens.get("--text-" + suffix);
  const item = match || size;
  const screen = parts.map((part) => tokens.get("--breakpoint-" + part)).find(Boolean);
  if (!item && !screen) return;

  const wrapScreen = (css, scr) =>
    scr && !scr.ambiguous ? `@media (min-width: ${scr.value}) { ${css} }` : css;

  if (item?.ambiguous) {
    const lines = item.candidates.map((entry) => {
      const css = wrapScreen(formatTokenCss(prefix, Boolean(match), negative, entry.value), screen);
      return `- ${css} (${entry.source})`;
    });
    return {
      ambiguous: true,
      css: `Ambiguous Tailwind token across multiple workspace configs:\n${lines.join("\n")}`,
      locations: item.candidates.map((entry) => entry.location),
      location: item.candidates[0]?.location,
    };
  }
  if (!item && screen?.ambiguous) {
    const lines = screen.candidates.map(
      (entry) => `- @media (min-width: ${entry.value}) { ${rawName} } (${entry.source})`,
    );
    return {
      ambiguous: true,
      css: `Ambiguous Tailwind breakpoint across multiple workspace configs:\n${lines.join("\n")}`,
      locations: screen.candidates.map((entry) => entry.location),
      location: screen.candidates[0]?.location,
    };
  }
  const css = item ? formatTokenCss(prefix, Boolean(match), negative, item.value) : rawName;
  return {
    css: wrapScreen(css, screen),
    location: (item || screen).location,
  };
}

export function contentPatternMatchesFile(configDir, rawPattern, docPath) {
  const pattern = rawPattern.trim().replaceAll("\\", "/");
  if (!pattern || pattern.startsWith("!")) return false;
  const globMatch = /[*?{[]/.exec(pattern);
  const globIdx = globMatch ? globMatch.index : -1;
  let staticPrefix = globIdx < 0 ? pattern : pattern.slice(0, globIdx);
  if (globIdx >= 0 && !staticPrefix.endsWith("/")) {
    const lastSlash = staticPrefix.lastIndexOf("/");
    staticPrefix = lastSlash >= 0 ? staticPrefix.slice(0, lastSlash + 1) : "";
  }
  const baseDir = resolvePath(configDir, staticPrefix || ".");
  const rel = relative(baseDir, docPath).replaceAll("\\", "/");
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) return false;
  if (globIdx < 0) return rel === "";
  const docExt = extname(docPath).slice(1).toLowerCase();
  const braceExt = /\.\{([a-z0-9,]+)\}$/iu.exec(pattern);
  if (braceExt) {
    const exts = braceExt[1].split(",").map((s) => s.trim().toLowerCase());
    return exts.includes(docExt);
  }
  const singleExt = /\.([a-z0-9]+)$/iu.exec(pattern);
  if (singleExt) return singleExt[1].toLowerCase() === docExt;
  return true;
}

export function packageDependsOn(pkgText, targetPkgName) {
  if (!targetPkgName) return false;
  try {
    const pkg = JSON.parse(pkgText);
    for (const field of [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]) {
      const deps = pkg?.[field];
      if (deps && typeof deps === "object" && Object.hasOwn(deps, targetPkgName)) return true;
    }
  } catch {
    /* ignore malformed sibling package.json */
  }
  return false;
}

export function mergeLinkedMonorepoThemes(linked) {
  if (linked.length === 1) return linked[0].theme;
  const byKey = new Map();
  for (const item of linked) {
    for (const [k, token] of item.theme) {
      let list = byKey.get(k);
      if (!list) {
        list = [];
        byKey.set(k, list);
      }
      const dedupeKey = `${token.value}\0${token.location.uri}\0${token.location.range.start.line}`;
      if (!list.some((e) => e.dedupeKey === dedupeKey)) {
        list.push({
          dedupeKey,
          value: token.value,
          location: token.location,
          source: item.sourcePath,
        });
      }
    }
  }
  const merged = new Map();
  for (const [k, entries] of byKey) {
    entries.sort(
      (a, b) =>
        (a.value < b.value ? -1 : a.value > b.value ? 1 : 0) ||
        (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
    );
    const distinctValues = new Set(entries.map((e) => e.value));
    if (distinctValues.size === 1) {
      merged.set(k, { value: entries[0].value, location: entries[0].location });
    } else {
      merged.set(k, {
        ambiguous: true,
        candidates: entries.map(({ value, location, source }) => ({ value, location, source })),
      });
    }
  }
  return merged;
}
