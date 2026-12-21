export { contentPatternMatchesFile, contentPatternsMatchFile } from "./tailwind-glob.mjs";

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
  if (prefix === "size") return ["size", "spacing"];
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

function formatTokenCss(prefix, match, negative, value, lineHeight) {
  const formattedVal = negative ? `calc(${value} * -1)` : value;
  if (!match) {
    const fontSize = `font-size: ${formattedVal};`;
    return lineHeight === undefined
      ? fontSize
      : `${fontSize}\nline-height: var(--tw-leading, ${lineHeight});`;
  }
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

  const toEntries = (token) => token?.entries ?? (token ? [{ ...token, source: "" }] : []);
  // 即便多个应用的值相同，断点也未必都存在。组合时只采纳同一应用内的值、条件及其定义。
  const itemEntries = toEntries(item);
  const screenEntries = toEntries(screen);
  const rows = [];

  if (item && screen) {
    const screenBySource = new Map(screenEntries.map((e) => [e.source, e]));
    for (const it of itemEntries) {
      const sc = screenBySource.get(it.source);
      if (!sc) continue;
      const baseCss = formatTokenCss(prefix, Boolean(match), negative, it.value, it.lineHeight);
      rows.push({
        css: `@media (min-width: ${sc.value}) { ${baseCss} }`,
        source: it.source,
        locations: [it.location, sc.location],
      });
    }
  } else if (item) {
    for (const it of itemEntries) {
      rows.push({
        css: formatTokenCss(prefix, Boolean(match), negative, it.value, it.lineHeight),
        source: it.source,
        locations: [it.location],
      });
    }
  } else {
    for (const sc of screenEntries) {
      rows.push({
        css: `@media (min-width: ${sc.value}) { ${rawName} }`,
        source: sc.source,
        locations: [sc.location],
      });
    }
  }
  if (!rows.length) return;

  rows.sort(
    (a, b) =>
      (a.css < b.css ? -1 : a.css > b.css ? 1 : 0) ||
      (a.source < b.source ? -1 : a.source > b.source ? 1 : 0),
  );
  const locations = [];
  const seenLoc = new Set();
  for (const row of rows) {
    for (const loc of row.locations) {
      if (!loc) continue;
      const key = `${loc.uri}\0${loc.range?.start?.line ?? 0}\0${loc.range?.start?.character ?? 0}`;
      if (!seenLoc.has(key)) {
        seenLoc.add(key);
        locations.push(loc);
      }
    }
  }
  if (rows.every((row) => row.css === rows[0].css)) {
    return { css: rows[0].css, locations, location: locations[0] };
  }
  const kind = item ? "token" : "breakpoint";
  const lines = rows.map((row) => `- ${row.css} (${row.source})`);
  return {
    ambiguous: true,
    css: `Ambiguous Tailwind ${kind} across multiple workspace configs:\n${lines.join("\n")}`,
    locations,
    location: locations[0],
  };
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
  const merged = new Map();
  for (const { theme, sourcePath } of linked) {
    // 每个主题已按应用和键去重。保留行高等额外信息，按实际 CSS 判定歧义。
    for (const [k, token] of theme) {
      if (!merged.has(k)) merged.set(k, { entries: [] });
      merged.get(k).entries.push({ ...token, source: sourcePath });
    }
    for (const key of theme.disabled ?? []) (merged.disabled ??= new Set()).add(key);
  }
  return merged;
}
