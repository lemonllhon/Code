import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES } from "@lcode/shared";
import {
  formatSlashCommandHelp,
  parseSlashCommand,
  listSlashCommandSuggestions,
} from "./slash-commands.js";

test("every builtin has Chinese help and keeps its executable usage and aliases", () => {
  for (const entry of BUILTIN_LCODE_SLASH_COMMAND_HELP_ENTRIES) {
    const help = formatSlashCommandHelp(entry.name, undefined, "zh-CN");
    assert.ok(help.startsWith(entry.usage));
    assert.match(help, /\p{Script=Han}/u);
    assert.ok(!help.includes(entry.summary));
    assert.ok(formatSlashCommandHelp(entry.name, undefined, "en-US").includes(entry.summary));
    for (const alias of entry.aliases ?? [])
      assert.equal(formatSlashCommandHelp(alias, undefined, "zh-CN"), help);
    assert.ok(listSlashCommandSuggestions().find((cmd) => cmd.name === entry.name)?.summaryZh);
  }
  assert.deepEqual(parseSlashCommand("/learn 仅 CLI：\n发布前核对清单"), {
    type: "known",
    name: "learn",
    rawName: "learn",
    args: "仅 CLI：\n发布前核对清单",
  });
});

test("the learn memory suggestion still dispatches learn with the original arguments", () => {
  const entries = listSlashCommandSuggestions();
  const index = entries.findIndex((item) => item.name === "learn");
  const preset = entries[index + 1]!;
  assert.equal(preset.name, "learn --memory");
  assert.match(preset.summary, /rules and memory/);
  assert.match(preset.summaryZh!, /规则和记忆/);
  assert.deepEqual(parseSlashCommand(`/${preset.name} 发布流程`), {
    type: "known",
    name: "learn",
    rawName: "learn",
    args: "--memory 发布流程",
  });
});

test("memory accepts an optional multiline focus and is discoverable in both locales", () => {
  for (const args of ["", "发布流程\n和验证步骤"]) {
    assert.deepEqual(parseSlashCommand(`/memory ${args}`), {
      type: "known",
      name: "memory",
      rawName: "memory",
      args,
    });
  }
  const zh = formatSlashCommandHelp("memory", undefined, "zh-CN");
  const en = formatSlashCommandHelp("memory", undefined, "en-US");
  for (const help of [zh, en]) assert.ok(help.startsWith("/memory [topic]\n"));
  assert.match(zh, /合并项目记忆文件.*MEMORY\.md 索引/);
  assert.match(zh, /同一主题.*重复.*核对索引/);
  assert.match(zh, /可用的召回统计/);
  assert.match(zh, /\/memory 发布流程/);
  assert.match(en, /merge Project Memory files.*MEMORY\.md index/);
  assert.match(en, /duplicates.*same topic.*check the index/);
  assert.match(en, /available recall statistics/);
  assert.match(en, /\/memory release process/);
});
