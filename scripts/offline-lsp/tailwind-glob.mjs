import { isAbsolute, relative, resolve as resolvePath } from "node:path";

function expandBraces(pattern, limit = 64) {
  const results = [pattern];
  for (let pass = 0; pass < 4; pass++) {
    let expandedAny = false;
    const next = [];
    for (const item of results) {
      let open = -1;
      let close = -1;
      let depth = 0;
      for (let i = 0; i < item.length; i++) {
        if (item[i] === "{") {
          if (depth === 0) open = i;
          depth++;
        } else if (item[i] === "}") {
          depth--;
          if (depth === 0 && open >= 0) {
            close = i;
            break;
          }
        }
      }
      if (open < 0 || close < 0) {
        next.push(item);
        continue;
      }
      expandedAny = true;
      const prefix = item.slice(0, open);
      const suffix = item.slice(close + 1);
      const body = item.slice(open + 1, close);
      const parts = [];
      let d = 0;
      let start = 0;
      for (let i = 0; i < body.length; i++) {
        if (body[i] === "{") d++;
        else if (body[i] === "}") d--;
        else if (body[i] === "," && d === 0) {
          parts.push(body.slice(start, i));
          start = i + 1;
        }
      }
      parts.push(body.slice(start));
      for (const part of parts) {
        if (next.length >= limit) break;
        next.push(prefix + part + suffix);
      }
    }
    results.length = 0;
    results.push(...next);
    if (!expandedAny || results.length >= limit) break;
  }
  return results;
}

function matchCharClass(pat, startIdx, ch) {
  let i = startIdx + 1;
  let negate = false;
  if (pat[i] === "!" || pat[i] === "^") {
    negate = true;
    i++;
  }
  let matched = false;
  let first = true;
  while (i < pat.length && (first || pat[i] !== "]")) {
    first = false;
    if (pat[i + 1] === "-" && i + 2 < pat.length && pat[i + 2] !== "]") {
      if (ch >= pat[i] && ch <= pat[i + 2]) matched = true;
      i += 3;
    } else {
      if (ch === pat[i]) matched = true;
      i++;
    }
  }
  if (i >= pat.length || pat[i] !== "]") {
    return { valid: false, nextIdx: startIdx + 1, matched: false };
  }
  return { valid: true, nextIdx: i + 1, matched: negate ? !matched : matched };
}

function matchGlobSegment(pat, seg) {
  const memo = new Map();
  const dp = (pi, si) => {
    const key = pi * (seg.length + 1) + si;
    if (memo.has(key)) return memo.get(key);
    let ok = false;
    if (pi === pat.length) {
      ok = si === seg.length;
    } else if (pat[pi] === "*") {
      ok = dp(pi + 1, si) || (si < seg.length && dp(pi, si + 1));
    } else if (pat[pi] === "?") {
      ok = si < seg.length && dp(pi + 1, si + 1);
    } else if (pat[pi] === "[" && si < seg.length) {
      const cls = matchCharClass(pat, pi, seg[si]);
      ok = cls.valid
        ? cls.matched && dp(cls.nextIdx, si + 1)
        : pat[pi] === seg[si] && dp(pi + 1, si + 1);
    } else {
      ok = si < seg.length && pat[pi] === seg[si] && dp(pi + 1, si + 1);
    }
    memo.set(key, ok);
    return ok;
  };
  return dp(0, 0);
}

function matchGlobSegments(patSegs, relSegs) {
  const memo = new Map();
  const dp = (pi, ri) => {
    const key = pi * (relSegs.length + 1) + ri;
    if (memo.has(key)) return memo.get(key);
    let ok = false;
    if (pi === patSegs.length) {
      ok = ri === relSegs.length;
    } else if (patSegs[pi] === "**") {
      ok = dp(pi + 1, ri) || (ri < relSegs.length && dp(pi, ri + 1));
    } else {
      ok = ri < relSegs.length && matchGlobSegment(patSegs[pi], relSegs[ri]) && dp(pi + 1, ri + 1);
    }
    memo.set(key, ok);
    return ok;
  };
  return dp(0, 0);
}

function matchSingleExpandedPattern(configDir, pattern, docPath, matchDirPrefix) {
  const trailingSlash = pattern.endsWith("/");
  const cleaned = trailingSlash ? pattern.slice(0, -1) : pattern;
  if (!cleaned) return false;
  const rawSegs = cleaned.split("/");
  const staticSegs = [];
  let firstGlob = rawSegs.length;
  for (let i = 0; i < rawSegs.length; i++) {
    if (/[*?[]/.test(rawSegs[i])) {
      firstGlob = i;
      break;
    }
    staticSegs.push(rawSegs[i]);
  }
  const baseDir = resolvePath(configDir, staticSegs.join("/") || ".");
  const rel = relative(baseDir, docPath).replaceAll("\\", "/");
  if (isAbsolute(rel) || rel === ".." || rel.startsWith("../")) return false;
  if (firstGlob === rawSegs.length) {
    return trailingSlash || matchDirPrefix ? true : rel === "";
  }
  const patSegs = [];
  for (const seg of rawSegs.slice(firstGlob)) {
    if (!seg || seg === ".") continue;
    if (seg === "**" && patSegs[patSegs.length - 1] === "**") continue;
    patSegs.push(seg);
  }
  const relSegs = rel ? rel.split("/") : [];
  return matchGlobSegments(patSegs, relSegs);
}

/**
 * 根因：此前仅比较静态前缀目录与结尾扩展名，未实现单级 `*` 与递归 `**`、文件名通配（如 `Admin*.vue`）和 `!` 排除语义。
 * 修复依据：展开花括号枚举并按路径段动态规划求值完整 glob，单模式校验精确区分 `*`/`**` 与文件名限制。
 */
export function contentPatternMatchesFile(configDir, rawPattern, docPath, options = {}) {
  let pattern = rawPattern.trim().replaceAll("\\", "/");
  if (!pattern) return false;
  const negated = pattern.startsWith("!");
  if (negated && !options.allowNegated) return false;
  if (negated) pattern = pattern.slice(1).trim();
  if (!pattern) return false;
  for (const expanded of expandBraces(pattern)) {
    if (matchSingleExpandedPattern(configDir, expanded, docPath, Boolean(options.matchDirPrefix))) {
      return true;
    }
  }
  return false;
}

/** 按 Tailwind / fast-glob 语义对整组 `content` 包含与 `!` 排除模式求值。 */
export function contentPatternsMatchFile(configDir, patterns, docPath) {
  if (!Array.isArray(patterns) || !patterns.length) return false;
  let included = false;
  for (const raw of patterns) {
    const trimmed = typeof raw === "string" ? raw.trim() : "";
    if (!trimmed) continue;
    if (trimmed.startsWith("!")) {
      if (
        contentPatternMatchesFile(configDir, trimmed, docPath, {
          allowNegated: true,
          matchDirPrefix: true,
        })
      ) {
        return false;
      }
    } else if (!included && contentPatternMatchesFile(configDir, trimmed, docPath)) {
      included = true;
    }
  }
  return included;
}
