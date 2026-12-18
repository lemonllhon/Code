import assert from "node:assert/strict";
import test from "node:test";
import {
  hasFrontmatterLockedFlag,
  isParaphraseOfRejected,
  normalizeRejectedMemoryText,
  summarizeMemoryRecallEffects,
} from "./projectMemoryGovernance.js";

test("isParaphraseOfRejected blocks close paraphrases in Chinese and English", () => {
  const rejected = [
    "Always format code using tabs instead of spaces in this repo",
    "用户偏好默认自动上传截图到云盘备份",
    "短词测试",
  ];
  assert.equal(
    isParaphraseOfRejected("Always format code using tabs instead of spaces in the repo", rejected),
    true,
  );
  assert.equal(isParaphraseOfRejected("用户偏好默认自动上传截图到云盘进行备份", rejected), true);
  assert.equal(isParaphraseOfRejected("  短词测试 ", rejected), true);
  // Strips YAML frontmatter before comparing candidate content.
  assert.equal(
    isParaphraseOfRejected(
      "---\nname: pref\ntype: user\n---\n用户偏好默认自动上传截图到云盘备份",
      rejected,
    ),
    true,
  );
});

test("isParaphraseOfRejected allows genuine negation, number, opposite-word, and order flips", () => {
  // 1) Negation flip (Chinese & English)
  assert.equal(
    isParaphraseOfRejected("用户偏好默认不要自动上传截图到云盘备份", [
      "用户偏好默认自动上传截图到云盘备份",
    ]),
    false,
  );
  assert.equal(
    isParaphraseOfRejected("Never upload screenshots to the cloud drive automatically", [
      "Always upload screenshots to the cloud drive automatically",
    ]),
    false,
  );
  // 2) Numeric change
  assert.equal(
    isParaphraseOfRejected("Local dev proxy listens on port 9090 by default", [
      "Local dev proxy listens on port 8080 by default",
    ]),
    false,
  );
  // 3) Ordered opposite-word swap
  assert.equal(
    isParaphraseOfRejected("配置规则为禁止上传同时允许下载日志", [
      "配置规则为允许上传同时禁止下载日志",
    ]),
    false,
  );
  assert.equal(
    isParaphraseOfRejected("回复请始终使用英文输出报告", ["回复请始终使用中文输出报告"]),
    false,
  );
  // 4) Reversed ASCII token order
  assert.equal(
    isParaphraseOfRejected("备份脚本默认从E盘复制到D盘目录", ["备份脚本默认从D盘复制到E盘目录"]),
    false,
  );
  assert.equal(
    isParaphraseOfRejected("Prefer spaces over tabs in TypeScript files", [
      "Prefer tabs over spaces in TypeScript files",
    ]),
    false,
  );
});

test("hasFrontmatterLockedFlag and normalizeRejectedMemoryText handle frontmatter cleanly", () => {
  assert.equal(hasFrontmatterLockedFlag("---\nname: a\nlocked: true\n---\nBody"), true);
  assert.equal(hasFrontmatterLockedFlag("---\nname: a\nlocked: false\n---\nBody"), false);
  assert.equal(hasFrontmatterLockedFlag("locked: true\nNo frontmatter"), false);
  assert.equal(
    normalizeRejectedMemoryText("---\nlocked: true\n---\n  Hello   World "),
    "hello world",
  );
});

test("summarizeMemoryRecallEffects computes real 7d/30d recall counts and daily curve", () => {
  const now = Date.UTC(2026, 11, 18, 12, 0, 0);
  const dayMs = 24 * 60 * 60 * 1000;
  const summary = summarizeMemoryRecallEffects(
    {
      turns: [
        {
          observedAt: now - 1 * dayMs,
          verification: "passed",
          entries: [{ fileName: "workflow.md" }, { fileName: "prefs.md" }],
        },
        {
          observedAt: now - 2 * dayMs,
          verification: "failed",
          entries: [{ fileName: "workflow.md" }],
        },
        {
          observedAt: now - 15 * dayMs,
          verification: "passed",
          entries: [{ fileName: "workflow.md" }],
        },
        {
          observedAt: now - 45 * dayMs,
          verification: "passed",
          entries: [{ fileName: "stale.md" }],
        },
      ],
      feedback: [
        { feedback: "relevant", recordedAt: now - 2 * dayMs },
        { feedback: "irrelevant", recordedAt: now - 10 * dayMs },
        { feedback: "correction", recordedAt: now - 40 * dayMs },
      ],
    },
    now,
  );
  assert.equal(summary.recallTurns7d, 2);
  assert.equal(summary.recallTurns30d, 3);
  assert.equal(summary.injectedCount7d, 3);
  assert.equal(summary.injectedCount30d, 4);
  assert.equal(summary.verifiedPassed7d, 1);
  assert.equal(summary.verifiedFailed7d, 1);
  assert.equal(summary.feedbackRelevant30d, 1);
  assert.equal(summary.feedbackNegative30d, 1);
  assert.equal(summary.dailyRecalls7d.length, 7);
  assert.equal(summary.perFile["workflow.md"]?.recalls7d, 2);
  assert.equal(summary.perFile["workflow.md"]?.recalls30d, 3);
  assert.equal(summary.perFile["prefs.md"]?.recalls7d, 1);
  assert.equal(summary.perFile["stale.md"]?.recalls30d, 0);
});
