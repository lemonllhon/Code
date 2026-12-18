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

  // 根因：此前工具类无歧义而断点有歧义时，`wrapScreen` 直接丢弃断点条件并只返回首个配置位置。
  // 修复依据：只要工具类或断点任一方跨多应用存在歧义，即按应用来源成对组合样式值与对应媒体条件并保留全部来源位置。
  if (!item?.ambiguous && !screen?.ambiguous) {
    const css = item ? formatTokenCss(prefix, Boolean(match), negative, item.value) : rawName;
    return {
      css: screen ? `@media (min-width: ${screen.value}) { ${css} }` : css,
      location: (item || screen).location,
    };
  }

  const toEntries = (token) =>
    token
      ? (token.entries ??
        token.candidates ?? [{ value: token.value, location: token.location, source: "" }])
      : [];
  const itemEntries = toEntries(item);
  const screenEntries = toEntries(screen);
  const rows = [];

  if (item && screen) {
    const itemBySource = new Map(itemEntries.map((e) => [e.source, e]));
    const screenBySource = new Map(screenEntries.map((e) => [e.source, e]));
    const sources = new Set([...itemBySource.keys(), ...screenBySource.keys()]);
    for (const source of sources) {
      const it =
        itemBySource.get(source) ??
        (itemEntries.length === 1 && !itemEntries[0].source ? itemEntries[0] : undefined);
      const sc =
        screenBySource.get(source) ??
        (screenEntries.length === 1 && !screenEntries[0].source ? screenEntries[0] : undefined);
      if (!it || !sc) continue;
      const baseCss = formatTokenCss(prefix, Boolean(match), negative, it.value);
      rows.push({
        css: `@media (min-width: ${sc.value}) { ${baseCss} }`,
        source: source || it.source || sc.source,
        locations: [it.location, sc.location],
      });
    }
  } else if (item) {
    for (const it of itemEntries) {
      rows.push({
        css: formatTokenCss(prefix, Boolean(match), negative, it.value),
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
  if (rows.length === 1) {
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
  const byKey = new Map();
  for (const item of linked) {
    for (const [k, token] of item.theme) {
      let list = byKey.get(k);
      if (!list) {
        list = [];
        byKey.set(k, list);
      }
      const dedupeKey = `${token.value}\0${token.location.uri}\0${token.location.range.start.line}\0${item.sourcePath}`;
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
    const mapped = entries.map(({ value, location, source }) => ({ value, location, source }));
    const distinctValues = new Set(entries.map((e) => e.value));
    if (distinctValues.size === 1) {
      merged.set(k, { value: entries[0].value, location: entries[0].location, entries: mapped });
    } else {
      merged.set(k, { ambiguous: true, candidates: mapped, entries: mapped });
    }
  }
  return merged;
}
