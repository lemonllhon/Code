import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { SkillRoiBadge, SkillRoiSummaryBanner } from "./SkillRoiBanner.js";
import { PassiveModelHealthDot } from "@/features/settings/providers/badges/ProviderQuotaBadge.js";

test("U06 SkillRoiSummaryBanner, SkillRoiBadge, and PassiveModelHealthDot render accurately", () => {
  const bannerHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <SkillRoiSummaryBanner
        skills={[
          {
            id: "s1",
            name: "unused-auto",
            description: "Unused skill",
            body: "",
            path: "/skills/unused-auto/SKILL.md",
            scope: "workspace",
            enabled: true,
            mode: "auto",
            roi: {
              explicitCalls: 0,
              inferredReadCalls: 0,
              totalCalls: 0,
              promptTokenCost: 120,
              isZeroUseAuto: true,
              windowDays: 30,
            },
          },
        ]}
        onSetMode={async () => undefined}
      />
    </LCodeIntlProvider>,
  );
  assert.match(bannerHtml, /自动注入提示词开销约 120 tokens/);
  assert.match(bannerHtml, /闲置技能切换为手动/);

  const badgeHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <SkillRoiBadge
        skill={{
          id: "s2",
          name: "used-skill",
          description: "Used",
          body: "",
          path: "/skills/used-skill/SKILL.md",
          scope: "workspace",
          enabled: true,
          mode: "auto",
          roi: {
            explicitCalls: 4,
            inferredReadCalls: 2,
            totalCalls: 6,
            promptTokenCost: 80,
            isZeroUseAuto: false,
            windowDays: 30,
          },
        }}
      />
    </LCodeIntlProvider>,
  );
  assert.match(badgeHtml, /显式 4 · 读取 2/);

  // Passive model health dot: unknown renders NOTHING; degraded renders warning dot
  const unknownHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <PassiveModelHealthDot
        health={{
          status: "unknown",
          requestCount: 0,
          successRate: null,
          rateLimitedCount: 0,
          avgTtftMs: null,
        }}
      />
    </LCodeIntlProvider>,
  );
  assert.equal(unknownHtml, "");

  const degradedHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <PassiveModelHealthDot
        health={{
          status: "degraded",
          requestCount: 5,
          successRate: 0.8,
          rateLimitedCount: 1,
          avgTtftMs: 650,
        }}
        testId="health-dot-test"
      />
    </LCodeIntlProvider>,
  );
  assert.match(degradedHtml, /data-model-health="degraded"/);
  assert.match(degradedHtml, /平均首字 650ms/);
});
