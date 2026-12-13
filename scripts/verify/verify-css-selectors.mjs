import { lstatSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  listTrackedFiles,
  runInventoryGateCli,
  stringFingerprint,
  verifyInventory,
} from "./baseline-inventory.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");

const FRAMEWORK_STYLESHEET_PREFIXES = [
  "packages/ui/src/styles/",
  "packages/desktop/src/renderer/src/startup/",
  "packages/formal-proof/",
];

const EXCEPTION_MARKER = "css-selector-gate:";

function isTrackedStylesheet(file) {
  return (
    file.endsWith(".css") &&
    !file.includes("/test/") &&
    !file.includes("/tests/") &&
    !file.includes("/fixtures/") &&
    !file.includes("/dist/") &&
    !file.includes("/node_modules/")
  );
}

function isFrameworkStylesheet(file) {
  return FRAMEWORK_STYLESHEET_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function splitTopLevel(text, delimiterChar) {
  const parts = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = "";

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < text.length) {
        current += text[++i];
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;

    if (parenDepth === 0 && bracketDepth === 0 && ch === delimiterChar) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function splitSelectorCompounds(selector) {
  const compounds = [];
  let current = "";
  let parenDepth = 0;
  let bracketDepth = 0;
  let quote = "";

  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      current += ch;
      if (ch === "\\" && i + 1 < selector.length) current += selector[++i];
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")" && parenDepth > 0) parenDepth -= 1;
    else if (ch === "[") bracketDepth += 1;
    else if (ch === "]" && bracketDepth > 0) bracketDepth -= 1;

    const isCombinator =
      parenDepth === 0 &&
      bracketDepth === 0 &&
      (ch === ">" || ch === "+" || ch === "~" || /\s/u.test(ch));

    if (isCombinator) {
      if (current.trim()) {
        compounds.push(current.trim());
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current.trim()) compounds.push(current.trim());
  return compounds;
}

/** Strip parenthesized arguments so `.row:not(.other)` inspects outer compound `.row:not()`. */
function stripParenBodies(compound) {
  let out = "";
  let depth = 0;
  for (let i = 0; i < compound.length; i++) {
    const ch = compound[i];
    if (ch === "(") {
      if (depth === 0) out += "()";
      depth += 1;
    } else if (ch === ")") {
      if (depth > 0) depth -= 1;
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

function hasBlinkBucketKey(compound) {
  const beforePseudoElement = stripParenBodies(compound).split("::")[0] ?? "";
  // Class `.foo`, ID `#foo`, attribute `[foo]`, element tag `div`, or bucketed `:root`/`:host`/`:focus`
  if (/[.#[]/u.test(beforePseudoElement)) return true;
  if (/^[a-zA-Z][a-zA-Z0-9-]*/u.test(beforePseudoElement)) return true;
  if (/:(?:root|host|focus|focus-visible|link|visited|any-link)\b/u.test(beforePseudoElement)) {
    return true;
  }
  return false;
}

export function findCostlyCssSelectorsInSource(file, cssText) {
  const normalized = file.replaceAll("\\", "/");
  const framework = isFrameworkStylesheet(normalized);
  const findings = [];

  let i = 0;
  let line = 1;
  let lastCommentText = "";
  let lastCommentEndLine = -1;
  const keyframesStack = [];
  let blockDepth = 0;

  while (i < cssText.length) {
    const ch = cssText[i];
    if (ch === "\n") {
      line += 1;
      i += 1;
      continue;
    }
    if (/\s/u.test(ch)) {
      i += 1;
      continue;
    }
    // Block comment
    if (ch === "/" && cssText[i + 1] === "*") {
      const start = i + 2;
      let end = cssText.indexOf("*/", start);
      if (end === -1) end = cssText.length;
      const body = cssText.slice(start, end);
      for (const c of body) {
        if (c === "\n") line += 1;
      }
      lastCommentText = body.trim();
      lastCommentEndLine = line;
      i = Math.min(cssText.length, end + 2);
      continue;
    }
    if (ch === "}") {
      if (keyframesStack.length > 0 && keyframesStack[keyframesStack.length - 1] === blockDepth) {
        keyframesStack.pop();
      }
      if (blockDepth > 0) blockDepth -= 1;
      i += 1;
      continue;
    }

    // Read header up to `{` or `;`
    const headerStartLine = line;
    let header = "";
    let quote = "";
    while (i < cssText.length) {
      const c = cssText[i];
      if (c === "\n") line += 1;
      if (quote) {
        header += c;
        if (c === "\\" && i + 1 < cssText.length) {
          const next = cssText[++i];
          if (next === "\n") line += 1;
          header += next;
        } else if (c === quote) {
          quote = "";
        }
        i += 1;
        continue;
      }
      if (c === '"' || c === "'") {
        quote = c;
        header += c;
        i += 1;
        continue;
      }
      if (c === "/" && cssText[i + 1] === "*") {
        const end = cssText.indexOf("*/", i + 2);
        const stop = end === -1 ? cssText.length : end + 2;
        for (const cc of cssText.slice(i, stop)) {
          if (cc === "\n") line += 1;
        }
        i = stop;
        continue;
      }
      if (c === "{" || c === ";" || c === "}") break;
      header += c;
      i += 1;
    }

    const terminator = cssText[i];
    const trimmedHeader = header.replace(/\s+/gu, " ").trim();

    if (terminator === ";") {
      i += 1;
      continue;
    }
    if (terminator !== "{") {
      continue;
    }

    blockDepth += 1;
    i += 1;

    if (trimmedHeader.startsWith("@")) {
      if (/^@(?:-[a-z]+-)?keyframes\b/iu.test(trimmedHeader)) {
        keyframesStack.push(blockDepth);
      }
      continue;
    }
    if (keyframesStack.length > 0 || !trimmedHeader) {
      continue;
    }
    const exempted =
      lastCommentText.startsWith(EXCEPTION_MARKER) &&
      lastCommentEndLine >= headerStartLine - 1;

    if (exempted) continue;

    for (const selector of splitTopLevel(trimmedHeader, ",")) {
      if (!selector || selector.startsWith("@") || selector.includes("&")) continue;
      const parts = splitSelectorCompounds(selector);
      if (parts.length === 0) continue;

      const subjectCompound = parts[parts.length - 1];
      const ancestors = parts.slice(0, -1);

      if (ancestors.some((anc) => anc.includes(":has("))) {
        findings.push({
          defect: "has-outside-subject",
          file: normalized,
          fingerprint: stringFingerprint("has-outside-subject", selector),
          line: headerStartLine,
          selector,
        });
      }

      if (!framework && !hasBlinkBucketKey(subjectCompound)) {
        const outerSubject = stripParenBodies(subjectCompound);
        if (
          outerSubject.includes(":not()") ||
          outerSubject.includes(":has()") ||
          outerSubject.includes(":empty")
        ) {
          findings.push({
            defect: "unkeyed-costly-subject",
            file: normalized,
            fingerprint: stringFingerprint("unkeyed-costly-subject", selector),
            line: headerStartLine,
            selector,
          });
        } else if (!/[.#[]/u.test(selector)) {
          findings.push({
            defect: "global-universal",
            file: normalized,
            fingerprint: stringFingerprint("global-universal", selector),
            line: headerStartLine,
            selector,
          });
        }
      }
    }
  }

  return findings;
}

export const cssSelectorsGate = {
  baselinePath: "scripts/verify/css-selectors.baseline.json",
  describe: (finding) => `${finding.file}:${finding.line} [${finding.defect}] \`${finding.selector}\``,
  name: "verify-css-selectors",
  rejection:
    "costly CSS selectors (`:has()` outside rightmost subject, or unkeyed `:has()`/`:not()`/`:empty` universal rules) cause multi-second Blink main-thread restyle stalls in long chat sessions. Key the rightmost subject with a class/tag or document `/* css-selector-gate: <reason> */`.",
  scan: (root) =>
    listTrackedFiles(root)
      .filter(isTrackedStylesheet)
      .filter((file) => {
        const stat = lstatSync(resolve(root, file), { throwIfNoEntry: false });
        return stat?.isFile() === true && !stat.isSymbolicLink();
      })
      .flatMap((file) =>
        findCostlyCssSelectorsInSource(file, readFileSync(resolve(root, file), "utf8")),
      ),
  scriptPath: "scripts/verify/verify-css-selectors.mjs",
  success: (count) =>
    `verify-css-selectors: OK (0 new universal restyle selectors; ${count} baselined).`,
};

export function verifyCssSelectors(root = repoRoot, options = {}) {
  return verifyInventory(cssSelectorsGate, root, options);
}

if (import.meta.filename === resolve(process.argv[1] ?? "")) {
  runInventoryGateCli(cssSelectorsGate, repoRoot);
}
