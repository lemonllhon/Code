import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { LCodeMcpServer, SkillSummary } from "@lcode/shared";
import { TooltipProvider } from "@/components/ui/tooltip.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { McpServerList } from "./McpServerList.js";
import { SkillConflictBanner } from "./SkillConflictBanner.js";

test("X10 SkillConflictBanner and McpServerList render conflict resolution controls and per-server hot-reconnect button", () => {
  const skills: SkillSummary[] = [
    {
      id: "1",
      name: "deploy",
      description: "ws",
      body: "",
      path: "/repo/.lcode/skills/deploy/SKILL.md",
      scope: "workspace",
      enabled: true,
    },
    {
      id: "2",
      name: "deploy",
      description: "user",
      body: "",
      path: "/home/u/.lcode/skills/deploy/SKILL.md",
      scope: "user",
      enabled: true,
    },
  ];
  const servers: LCodeMcpServer[] = [
    {
      id: "srv-1",
      name: "local-tools",
      source: "zcodeagentmcp",
      scope: "user",
      enabled: true,
      status: "connected",
      toolCount: 2,
      toolNames: ["ping", "search"],
      config: { url: "http://127.0.0.1:4101/mcp" },
    },
  ];

  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <TooltipProvider>
        <div>
          <SkillConflictBanner skills={skills} onSavePolicy={async () => {}} />
          <McpServerList
            servers={servers}
            onCreate={() => {}}
            onEdit={() => {}}
            onToggle={() => {}}
            onReconnectServer={() => {}}
            emptyTitle="Empty"
            emptyDescription="Empty"
          />
        </div>
      </TooltipProvider>
    </LCodeIntlProvider>,
  );

  assert.ok(html.includes('data-testid="skills-conflict-banner"'));
  assert.ok(html.includes("检测到 1 组同名技能冲突"));
  assert.ok(html.includes("工作区优先"));
  assert.ok(html.includes("当前生效"));
  assert.ok(html.includes('data-testid="mcp-server-reconnect-local-tools"'));
});
