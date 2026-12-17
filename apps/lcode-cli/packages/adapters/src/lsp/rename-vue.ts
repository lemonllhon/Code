import { resolve } from "node:path";
import {
  mapAfterOffsetToBefore,
  type RenamedFileSnapshot,
  type RenamedSpan,
} from "./rename-ts-host.js";
import {
  getVueAttr,
  isWrappedInBalancedParens,
  parseVueOpenTag,
  parseVueSfc,
  projectVueScript,
  splitForExpression,
  VOID_HTML_TAGS,
  type VueAttr,
  type VueSfcBlock,
} from "./rename-vue-sfc.js";

export { parseVueSfc, projectVueScript, type VueAttr, type VueSfcBlock };

export interface VueVirtualSegment {
  tsStart: number;
  tsEnd: number;
  vueStart: number;
  vueEnd: number;
  isTemplate: boolean;
}

export interface VueVerificationDoc {
  virtualText: string;
  jsx: boolean;
  mapVueSpanToVirtual(vueStart: number, vueEnd: number): { start: number; end: number } | undefined;
  mapVirtualToVue(tsStart: number, tsEnd: number): { start: number; end: number } | undefined;
  isInsideHtmlComment(vueStart: number, vueEnd: number): boolean;
  unmappedTemplateSpan(
    spans: readonly RenamedSpan[],
    side: "before" | "after",
  ): RenamedSpan | undefined;
}

interface TemplateElementFrame {
  vPre: boolean;
  openScopes: number;
}

/**
 * 根因：此前 Vue 仅截取 `<script>` 内位置送入 TS 校验，模板内的 `v-for`/`v-slot` 变量遮蔽会被静默放行。
 * 修复依据：解析 HTML `<template>` 元素的指令作用域并按精确 UTF-16 偏移映射到同一虚拟 TS 编译单元，任何不可映射的模板编辑失败闭合。
 */
export function buildVueVerificationDocument(text: string): {
  doc: VueVerificationDoc;
  hasUnsupportedTemplateError: string | undefined;
} {
  const { blocks, commentRanges: topComments, malformed } = parseVueSfc(text);
  const allComments = [...topComments];
  const segments: VueVirtualSegment[] = [];
  let virtualText = "";
  let jsx = false;
  let templateError: string | undefined = malformed
    ? "Malformed Vue SFC block structure prevents safe rename verification."
    : undefined;

  const appendLiteral = (s: string) => {
    virtualText += s;
  };
  const appendMapped = (vueStart: number, vueEnd: number, isTemplate: boolean) => {
    if (vueEnd < vueStart) return;
    const tsStart = virtualText.length;
    virtualText += text.slice(vueStart, vueEnd);
    const tsEnd = virtualText.length;
    if (tsEnd > tsStart) {
      segments.push({ tsStart, tsEnd, vueStart, vueEnd, isTemplate });
    }
  };

  const inlineScriptRanges: Array<{ start: number; end: number }> = [];
  const supportedLangs = new Set(["js", "ts", "jsx", "tsx", "mjs", "cjs", "mts", "cts"]);

  for (const block of blocks) {
    if (block.tag === "script" && !getVueAttr(block.attrs, "src")) {
      const lang = getVueAttr(block.attrs, "lang")?.value?.toLowerCase();
      if (lang && !supportedLangs.has(lang)) continue;
      if (lang === "jsx" || lang === "tsx") jsx = true;
      inlineScriptRanges.push({ start: block.bodyStart, end: block.bodyEnd });
      appendMapped(block.bodyStart, block.bodyEnd, false);
      appendLiteral("\n");
    }
  }

  const templateBlocks = blocks.filter(
    (b) =>
      b.tag === "template" &&
      !getVueAttr(b.attrs, "src") &&
      (!getVueAttr(b.attrs, "lang") ||
        getVueAttr(b.attrs, "lang")?.value?.toLowerCase() === "html"),
  );

  if (templateBlocks.length > 0) {
    appendLiteral("\n;(() => {\n");
    for (const tpl of templateBlocks) {
      const stack: TemplateElementFrame[] = [];
      let vPreDepth = 0;
      let cur = tpl.bodyStart;
      const limit = tpl.bodyEnd;

      const closeFrame = (frame: TemplateElementFrame) => {
        for (let k = 0; k < frame.openScopes; k++) appendLiteral("});\n");
        if (frame.vPre) vPreDepth = Math.max(0, vPreDepth - 1);
      };

      while (cur < limit) {
        if (text.startsWith("<!--", cur)) {
          const end = text.indexOf("-->", cur + 4);
          const cEnd = end < 0 || end + 3 > limit ? limit : end + 3;
          allComments.push({ start: cur, end: cEnd });
          cur = cEnd;
          continue;
        }
        if (vPreDepth === 0 && text.startsWith("{{", cur)) {
          const end = text.indexOf("}}", cur + 2);
          if (end >= 0 && end + 2 <= limit) {
            appendLiteral("void (");
            appendMapped(cur + 2, end, true);
            appendLiteral(");\n");
            cur = end + 2;
            continue;
          }
        }
        if (text.startsWith("</", cur)) {
          const m = /^<\/([A-Za-z][A-Za-z0-9:-]*)\s*>/u.exec(text.slice(cur, limit));
          if (m) {
            const top = stack.pop();
            if (top) closeFrame(top);
            cur += m[0].length;
            continue;
          }
        }
        if (text[cur] === "<" && /[A-Za-z]/u.test(text[cur + 1] ?? "")) {
          const open = parseVueOpenTag(text.slice(0, limit), cur);
          if (open) {
            const hasVPre = Boolean(getVueAttr(open.attrs, "v-pre"));
            if (hasVPre) vPreDepth++;
            const frame: TemplateElementFrame = { vPre: hasVPre, openScopes: 0 };

            if (vPreDepth === 0) {
              // 根因：此前先投影动态指令参数（@[user]、:[user]）再开启同节点 v-for 作用域，漏检动态参数被循环变量捕获。
              // 修复依据：严格遵循 Vue 3 同节点指令作用域顺序——先在外层投影 v-if 与 v-for 迭代源，开启 v-for 后再投影动态插槽名并开启 v-slot，最后在作用域内投影动态指令参数与指令值。
              const vIfAttr = getVueAttr(open.attrs, "v-if") ?? getVueAttr(open.attrs, "v-else-if");
              if (vIfAttr?.value !== undefined) {
                appendLiteral("void (");
                appendMapped(vIfAttr.valueStart, vIfAttr.valueEnd, true);
                appendLiteral(");\n");
              }

              const vForAttr = getVueAttr(open.attrs, "v-for");
              if (vForAttr?.value !== undefined) {
                const split = splitForExpression(vForAttr.value);
                if (!split) {
                  templateError ??= `Unable to parse v-for expression "${vForAttr.value}".`;
                } else {
                  appendLiteral("void (");
                  appendMapped(vForAttr.valueStart + split.rhsStart, vForAttr.valueEnd, true);
                  appendLiteral(");\n");
                  const lhs = vForAttr.value.slice(0, split.lhsLen);
                  appendLiteral("((__lcode_tpl_fn: (...args: any[]) => void) => {})(");
                  const wrapped = isWrappedInBalancedParens(lhs);
                  if (!wrapped) appendLiteral("(");
                  appendMapped(vForAttr.valueStart, vForAttr.valueStart + split.lhsLen, true);
                  if (!wrapped) appendLiteral(")");
                  appendLiteral(" => {\n");
                  frame.openScopes++;
                }
              }

              const vSlotAttr = open.attrs.find(
                (a) =>
                  a.name === "v-slot" ||
                  a.name.startsWith("v-slot:") ||
                  a.name.startsWith("#") ||
                  a.name === "slot-scope",
              );
              const projectDynArg = (attr: VueAttr) => {
                const dynMatch = /^(?::|@|#|v-[a-z0-9-]+:)\[([^\]]+)\]/iu.exec(attr.name);
                if (dynMatch?.[1]) {
                  const exprOffset = attr.name.indexOf("[") + 1;
                  appendLiteral("void (");
                  appendMapped(
                    attr.nameStart + exprOffset,
                    attr.nameStart + exprOffset + dynMatch[1].length,
                    true,
                  );
                  appendLiteral(");\n");
                }
              };
              if (vSlotAttr) projectDynArg(vSlotAttr);
              if (vSlotAttr?.value !== undefined && vSlotAttr.value.trim().length > 0) {
                appendLiteral("((__lcode_tpl_fn: (...args: any[]) => void) => {})(");
                const wrapped = isWrappedInBalancedParens(vSlotAttr.value);
                if (!wrapped) appendLiteral("(");
                appendMapped(vSlotAttr.valueStart, vSlotAttr.valueEnd, true);
                if (!wrapped) appendLiteral(")");
                appendLiteral(" => {\n");
                frame.openScopes++;
              }

              for (const attr of open.attrs) {
                if (attr === vSlotAttr) continue;
                projectDynArg(attr);
              }

              for (const attr of open.attrs) {
                if (
                  attr === vIfAttr ||
                  attr === vForAttr ||
                  attr === vSlotAttr ||
                  attr.name === "v-pre" ||
                  attr.name === "v-else" ||
                  attr.value === undefined
                ) {
                  continue;
                }
                const isDynamicDirective =
                  attr.name.startsWith(":") ||
                  attr.name.startsWith(".") ||
                  attr.name.startsWith("@") ||
                  attr.name.startsWith("v-");
                if (!isDynamicDirective) continue;
                const isEvent =
                  attr.name.startsWith("@") ||
                  attr.name === "v-on" ||
                  attr.name.startsWith("v-on:");
                if (isEvent) {
                  appendLiteral("(($event: any) => { ");
                  appendMapped(attr.valueStart, attr.valueEnd, true);
                  appendLiteral("; });\n");
                } else {
                  appendLiteral("void (");
                  appendMapped(attr.valueStart, attr.valueEnd, true);
                  appendLiteral(");\n");
                }
              }
            }

            if (open.selfClosing || VOID_HTML_TAGS.has(open.tag)) closeFrame(frame);
            else stack.push(frame);
            cur = open.end;
            continue;
          }
        }
        cur++;
      }
      while (stack.length > 0) closeFrame(stack.pop()!);
    }
    appendLiteral("})();\n");
  }

  const doc: VueVerificationDoc = {
    virtualText,
    jsx,
    mapVueSpanToVirtual(vueStart, vueEnd) {
      for (const seg of segments) {
        if (vueStart >= seg.vueStart && vueEnd <= seg.vueEnd) {
          return {
            start: seg.tsStart + (vueStart - seg.vueStart),
            end: seg.tsStart + (vueEnd - seg.vueStart),
          };
        }
      }
      return undefined;
    },
    mapVirtualToVue(tsStart, tsEnd) {
      for (const seg of segments) {
        if (tsStart >= seg.tsStart && tsEnd <= seg.tsEnd) {
          return {
            start: seg.vueStart + (tsStart - seg.tsStart),
            end: seg.vueStart + (tsEnd - seg.tsStart),
          };
        }
      }
      return undefined;
    },
    isInsideHtmlComment(vueStart, vueEnd) {
      return allComments.some((c) => vueStart >= c.start && vueEnd <= c.end);
    },
    unmappedTemplateSpan(spans, side) {
      for (const span of spans) {
        const s = side === "before" ? span.beforeStart : span.afterStart;
        const e = side === "before" ? span.beforeEnd : span.afterEnd;
        const inInlineScript = inlineScriptRanges.some((r) => s >= r.start && e <= r.end);
        if (inInlineScript) continue;
        if (this.mapVueSpanToVirtual(s, e)) continue;
        if (this.isInsideHtmlComment(s, e)) continue;
        return span;
      }
      return undefined;
    },
  };

  return { doc, hasUnsupportedTemplateError: templateError };
}

export function buildVueRenameEntry(params: {
  item: RenamedFileSnapshot;
  newName: string;
  reject: (reason: string) => never;
}) {
  const { item, newName, reject } = params;
  const beforeVue = buildVueVerificationDocument(item.before);
  const afterVue = buildVueVerificationDocument(item.after);
  if (beforeVue.hasUnsupportedTemplateError || afterVue.hasUnsupportedTemplateError) {
    reject(
      beforeVue.hasUnsupportedTemplateError ??
        afterVue.hasUnsupportedTemplateError ??
        `Rename to "${newName}" cannot verify Vue template structure safely.`,
    );
  }
  if (
    beforeVue.doc.unmappedTemplateSpan(item.spans, "before") ||
    afterVue.doc.unmappedTemplateSpan(item.spans, "after")
  ) {
    reject(
      `Rename to "${newName}" touches an unsupported or unverifiable Vue template/style region.`,
    );
  }
  const mappedSpans: RenamedSpan[] = [];
  for (const span of item.spans) {
    if (
      beforeVue.doc.isInsideHtmlComment(span.beforeStart, span.beforeEnd) &&
      afterVue.doc.isInsideHtmlComment(span.afterStart, span.afterEnd)
    ) {
      continue;
    }
    const bSpan = beforeVue.doc.mapVueSpanToVirtual(span.beforeStart, span.beforeEnd);
    const aSpan = afterVue.doc.mapVueSpanToVirtual(span.afterStart, span.afterEnd);
    if (!bSpan || !aSpan) {
      return reject(`Rename to "${newName}" could not map Vue offsets cleanly for verification.`);
    }
    mappedSpans.push({
      beforeStart: bSpan.start,
      beforeEnd: bSpan.end,
      afterStart: aSpan.start,
      afterEnd: aSpan.end,
    });
  }
  const suffix = beforeVue.doc.jsx || afterVue.doc.jsx ? ".__rename__.tsx" : ".__rename__.ts";
  const virtualPath = resolve(item.filePath + suffix);
  const beforeDoc = beforeVue.doc;
  const afterDoc = afterVue.doc;
  return {
    virtualPath,
    beforeText: beforeDoc.virtualText,
    afterText: afterDoc.virtualText,
    spans: mappedSpans,
    allSpans: item.spans,
    mapAfterToBeforeVirtual: (afterStart: number, afterEnd: number) => {
      const afterVueSpan = afterDoc.mapVirtualToVue(afterStart, afterEnd);
      if (!afterVueSpan) return -1;
      const beforeVueStart = mapAfterOffsetToBefore(afterVueSpan.start, item.spans);
      if (beforeVueStart < 0) return -1;
      const beforeSpan = beforeDoc.mapVueSpanToVirtual(
        beforeVueStart,
        beforeVueStart + (afterVueSpan.end - afterVueSpan.start),
      );
      return beforeSpan ? beforeSpan.start : -1;
    },
  };
}
