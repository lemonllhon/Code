export type VisualArtifactKind = "html" | "svg";

export interface ArtifactVersionEntry {
  version: number;
  hash: string;
  content: string;
}

export interface ArtifactElementAnchor {
  selector: string;
  tagName: string;
  textSnippet: string;
}

export const ARTIFACT_ANCHOR_MESSAGE_TYPE = "lcode:artifact-anchor" as const;
export const ARTIFACT_MAX_VERSIONS = 10;
export const ARTIFACT_SANDBOX_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data: blob:; script-src 'unsafe-inline'; font-src data:;";

const VISUAL_ARTIFACT_PATH_RE = /\.(?:svg|html?|xhtml)$/iu;
const SVG_PATH_RE = /\.svg$/iu;
const BASE_TAG_RE = /<base\b[^>]*>/giu;
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069]/gu;

function stripControlAndBidiChars(input: string): string {
  let out = "";
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
      out += " ";
    } else {
      out += input[i];
    }
  }
  return out.replace(BIDI_CONTROL_RE, " ");
}

export function isVisualArtifactPath(path?: string): boolean {
  return VISUAL_ARTIFACT_PATH_RE.test(path ?? "");
}

export function isVisualArtifactSource(path?: string, language?: string): boolean {
  if (isVisualArtifactPath(path)) return true;
  const normalizedLang = language?.trim().toLowerCase();
  return normalizedLang === "html" || normalizedLang === "svg";
}

export function resolveVisualArtifactKind(
  path?: string,
  language?: string,
  content?: string,
): VisualArtifactKind {
  if (SVG_PATH_RE.test(path ?? "")) return "svg";
  const normalizedLang = language?.trim().toLowerCase();
  if (normalizedLang === "svg") return "svg";
  if (normalizedLang === "html" || /\.(?:html?|xhtml)$/iu.test(path ?? "")) return "html";
  if (content && /^\s*(?:<\?xml[\s\S]*?\?>\s*)?<svg\b/iu.test(content)) return "svg";
  return "html";
}

/**
 * 快速确定性内容摘要（FNV-1a 32-bit + 长度），仅用于前端预览会话内的版本去重。
 */
export function hashArtifactContent(content: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < content.length; i += 1) {
    hash ^= content.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16).padStart(8, "0")}-${content.length}`;
}

export function recordArtifactVersion(
  history: readonly ArtifactVersionEntry[],
  content: string,
  maxVersions: number = ARTIFACT_MAX_VERSIONS,
): ArtifactVersionEntry[] {
  const hash = hashArtifactContent(content);
  const latest = history.at(-1);
  if (latest && latest.hash === hash && latest.content === content) {
    return [...history];
  }
  const nextVersion = latest ? latest.version + 1 : 1;
  const next = [...history, { version: nextVersion, hash, content }];
  return next.length > maxVersions ? next.slice(next.length - maxVersions) : next;
}

function buildAnnotatorScript(nonce: string): string {
  // 仅在沙箱 iframe 内运行的轻量元素高亮与点击锚点脚本：无外链、无持久化、不访问宿主 DOM。
  return `<script data-lcode-annotator="1">
(function(){
  var NONCE = ${JSON.stringify(nonce)};
  var activeEl = null;
  var box = document.createElement("div");
  box.setAttribute("data-lcode-overlay", "1");
  box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:4px;display:none;box-sizing:border-box;";
  document.documentElement.appendChild(box);
  function cssEscape(str){ return String(str || "").replace(/[^a-zA-Z0-9_-]/g, ""); }
  function buildSelector(el){
    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4) {
      var tag = (cur.tagName || "el").toLowerCase();
      if (tag === "html" || tag === "body") break;
      var seg = tag;
      if (cur.id) {
        seg += "#" + cssEscape(cur.id);
        parts.unshift(seg);
        break;
      }
      var cls = typeof cur.getAttribute === "function" ? (cur.getAttribute("class") || "").trim() : "";
      if (cls) {
        var first = cssEscape(cls.split(/\\s+/)[0]);
        if (first) seg += "." + first;
      }
      if (cur.parentElement) {
        var siblings = Array.prototype.filter.call(cur.parentElement.children, function(c){ return c.tagName === cur.tagName; });
        if (siblings.length > 1) {
          var idx = siblings.indexOf(cur) + 1;
          if (idx > 0) seg += ":nth-of-type(" + idx + ")";
        }
      }
      parts.unshift(seg);
      cur = cur.parentElement;
      depth += 1;
    }
    return parts.join(" > ") || ((el.tagName || "element").toLowerCase());
  }
  function updateBox(el){
    if (!el || el === box || el === document.documentElement || el === document.body) {
      box.style.display = "none";
      return;
    }
    var r = el.getBoundingClientRect();
    box.style.display = "block";
    box.style.left = r.left + "px";
    box.style.top = r.top + "px";
    box.style.width = Math.max(r.width, 4) + "px";
    box.style.height = Math.max(r.height, 4) + "px";
  }
  document.addEventListener("pointermove", function(e){
    var target = e.target;
    if (target && target.nodeType === 1 && target !== box) {
      activeEl = target;
      updateBox(target);
    }
  }, true);
  document.addEventListener("click", function(e){
    var target = e.target;
    if (!target || target.nodeType !== 1 || target === box) return;
    e.preventDefault();
    e.stopPropagation();
    var text = (target.textContent || target.getAttribute("aria-label") || target.getAttribute("alt") || "").replace(/\\s+/g, " ").trim().slice(0, 120);
    window.parent.postMessage({
      type: ${JSON.stringify(ARTIFACT_ANCHOR_MESSAGE_TYPE)},
      nonce: NONCE,
      selector: buildSelector(target),
      tagName: (target.tagName || "element").toLowerCase(),
      textSnippet: text
    }, "*");
  }, true);
  window.addEventListener("scroll", function(){ if (activeEl) updateBox(activeEl); }, true);
})();
</script>`;
}

export function buildSandboxedArtifactSrcDoc(options: {
  content: string;
  kind: VisualArtifactKind;
  annotateMode: boolean;
  nonce: string;
}): string {
  const cspMeta = `<meta http-equiv="Content-Security-Policy" content="${ARTIFACT_SANDBOX_CSP}">`;
  const annotator = options.annotateMode ? buildAnnotatorScript(options.nonce) : "";

  if (options.kind === "svg") {
    const cleanedSvg = options.content.replace(BASE_TAG_RE, "");
    return [
      "<!DOCTYPE html>",
      '<html><head><meta charset="utf-8">',
      cspMeta,
      "<style>html,body{margin:0;padding:0;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:auto;background-color:#f8fafc;background-image:linear-gradient(45deg,#e2e8f0 25%,transparent 25%),linear-gradient(-45deg,#e2e8f0 25%,transparent 25%),linear-gradient(45deg,transparent 75%,#e2e8f0 75%),linear-gradient(-45deg,transparent 75%,#e2e8f0 75%);background-position:0 0,0 4px,4px -4px,-4px 0;background-size:8px 8px;}svg{max-width:100%;max-height:100%;height:auto;}</style>",
      "</head><body>",
      cleanedSvg,
      annotator,
      "</body></html>",
    ].join("");
  }

  // HTML 产物：剥离 <base> 防路径劫持，向 <head> 注入严格 CSP，并在点选模式下挂载批注脚本。
  const cleanedHtml = options.content.replace(BASE_TAG_RE, "");
  let doc = cleanedHtml;
  if (/<head\b[^>]*>/iu.test(doc)) {
    doc = doc.replace(/<head\b[^>]*>/iu, (match) => `${match}${cspMeta}`);
  } else if (/<html\b[^>]*>/iu.test(doc)) {
    doc = doc.replace(/<html\b[^>]*>/iu, (match) => `${match}<head>${cspMeta}</head>`);
  } else {
    doc = `<!DOCTYPE html><html><head><meta charset="utf-8">${cspMeta}</head><body>${doc}</body></html>`;
  }

  if (annotator) {
    if (/<\/body>/iu.test(doc)) {
      doc = doc.replace(/<\/body>/iu, `${annotator}</body>`);
    } else {
      doc = `${doc}${annotator}`;
    }
  }

  return doc;
}

function sanitizeText(value: unknown, maxLength: number): string {
  if (typeof value !== "string") return "";
  return stripControlAndBidiChars(value).replace(/\s+/gu, " ").trim().slice(0, maxLength);
}

export function parseArtifactAnchorMessage(
  data: unknown,
  expectedNonce: string,
): ArtifactElementAnchor | null {
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  if (record.type !== ARTIFACT_ANCHOR_MESSAGE_TYPE) return null;
  if (typeof record.nonce !== "string" || record.nonce !== expectedNonce) return null;
  const selector = sanitizeText(record.selector, 160);
  const tagName = sanitizeText(record.tagName, 40).toLowerCase() || "element";
  if (!selector) return null;
  const textSnippet = sanitizeText(record.textSnippet, 140);
  return { selector, tagName, textSnippet };
}

export function formatArtifactAnchorSelection(anchor: ArtifactElementAnchor): string {
  if (anchor.textSnippet) {
    return `[DOM: ${anchor.selector}] "${anchor.textSnippet}"`;
  }
  return `[DOM: ${anchor.selector}]`;
}
