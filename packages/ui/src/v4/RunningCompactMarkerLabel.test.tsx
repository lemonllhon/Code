import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import {
  CompactTimelineMarkerLabel,
  ConversationSessionActivityRow,
} from "./RunningCompactMarkerLabel.js";

function renderInLocale(locale: "zh-CN" | "en-US", element: React.ReactElement): string {
  return renderToStaticMarkup(
    <LCodeIntlProvider initialLocale={locale}>{element}</LCodeIntlProvider>,
  );
}

test("L06: CompactTimelineMarkerLabel renders concise label under 5s and token + elapsed progress after 5s", () => {
  const now = Date.now();
  const baseMarker = {
    type: "compact" as const,
    origin: "auto" as const,
    status: "running" as const,
    tokensBefore: 209_146,
  };

  assert.equal(
    renderInLocale(
      "zh-CN",
      <CompactTimelineMarkerLabel
        marker={baseMarker}
        createdAt={now - 1_000}
        isOfficeMode={false}
      />,
    ),
    "正在压缩上下文",
  );
  assert.equal(
    renderInLocale(
      "en-US",
      <CompactTimelineMarkerLabel
        marker={baseMarker}
        createdAt={now - 1_000}
        isOfficeMode={false}
      />,
    ),
    "Compressing context",
  );

  // >= 5s with tokensBefore: zh-CN & en-US show token count and elapsed duration
  const longZh = renderInLocale(
    "zh-CN",
    <CompactTimelineMarkerLabel
      marker={baseMarker}
      createdAt={now - 220_000}
      isOfficeMode={false}
    />,
  );
  assert.match(longZh, /^正在压缩上下文（约 209k tokens，已等待 3 分 4[0-2] 秒）$/);

  const longEn = renderInLocale(
    "en-US",
    <CompactTimelineMarkerLabel
      marker={baseMarker}
      createdAt={now - 220_000}
      isOfficeMode={false}
    />,
  );
  assert.match(longEn, /^Compressing context \(~209k tokens, 3m 4[0-2]s\)$/);

  // >= 5s without tokensBefore falls back to elapsed duration only
  const noTokensZh = renderInLocale(
    "zh-CN",
    <CompactTimelineMarkerLabel
      marker={{ type: "compact", origin: "manual", status: "running" }}
      createdAt={now - 18_000}
      isOfficeMode={false}
    />,
  );
  assert.match(noTokensZh, /^正在压缩上下文（已等待 1[89] 秒）$/);

  // Office mode automatic optimization hides technical token terminology
  const officeZh = renderInLocale(
    "zh-CN",
    <CompactTimelineMarkerLabel marker={baseMarker} createdAt={now - 45_000} isOfficeMode={true} />,
  );
  assert.match(officeZh, /^正在优化对话（已等待 4[56] 秒）$/);
  assert.doesNotMatch(officeZh, /tokens/);

  // Completed auto marker retains original completedAuto copy
  assert.equal(
    renderInLocale(
      "zh-CN",
      <CompactTimelineMarkerLabel
        marker={{ type: "compact", origin: "auto", status: "success" }}
        createdAt={now - 60_000}
        isOfficeMode={false}
      />,
    ),
    "上下文已自动压缩",
  );
});

test("L06: ConversationSessionActivityRow renders compacting elapsed and token progress after 5s", () => {
  const now = Date.now();
  const zh = renderInLocale(
    "zh-CN",
    <ConversationSessionActivityRow
      activity={{ phase: "compacting", startedAt: now - 65_000, inputTokens: 181_829 }}
    />,
  );
  assert.match(zh, /正在压缩上下文（约 182k tokens，已等待 1 分 [56] 秒）…/);

  const en = renderInLocale(
    "en-US",
    <ConversationSessionActivityRow
      activity={{ phase: "compacting", startedAt: now - 65_000, inputTokens: 181_829 }}
    />,
  );
  assert.match(en, /Compressing context \(~182k tokens, 1m [56]s\)\.\.\./);
});
