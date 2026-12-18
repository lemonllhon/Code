import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { MemoryBreakdownPanel } from "./MemoryBreakdownPanel.js";

const MIB = 1024 * 1024;

test("U07 MemoryBreakdownPanel renders full-stack roles, per-language LSP, and soft ceiling banner", () => {
  const html = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <MemoryBreakdownPanel
        initialSnapshot={{
          sampledAt: Date.UTC(2026, 11, 18, 12, 0, 0),
          logicalCpuCount: 8,
          system: {
            cpuPercent: 10,
            memoryTotalBytes: 2048 * MIB,
            memoryUsedBytes: 1024 * MIB,
          },
          app: {
            cpuPercent: 5,
            memoryBytes: 640 * MIB,
          },
          processes: [
            {
              pid: 1,
              name: "lcode-main",
              category: "base",
              groupKey: "main",
              groupLabel: "Main",
              cpuPercent: 1,
              memoryBytes: 200 * MIB,
              sampled: true,
            },
            {
              pid: 2,
              name: "lcode-execd",
              category: "base",
              groupKey: "utility",
              groupLabel: "execd",
              cpuPercent: 0.1,
              memoryBytes: 20 * MIB,
              sampled: true,
            },
            {
              pid: 3,
              name: "pyright-langserver",
              category: "base",
              groupKey: "lsp",
              groupLabel: "LSP",
              cpuPercent: 1,
              memoryBytes: 420 * MIB,
              sampled: true,
            },
          ],
        }}
        onRestartIdleLsp={async () => undefined}
      />
    </LCodeIntlProvider>,
  );

  assert.match(html, /全栈进程内存拆解（按需采样）/);
  assert.match(html, /超出软上限/);
  assert.match(html, /lcode-execd 原生守护进程/);
  assert.match(html, /按语言 LSP 内存明细/);
  assert.match(html, /Python/);
  assert.match(html, /重启闲置 LSP/);
  assert.match(html, /导出脱敏 JSON/);
});
