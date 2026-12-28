import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import test from "node:test";
import type { ProjectMemoryPort } from "@lcode/contracts";
import { ProjectMemoryRecallIndex } from "./project-memory-recall.js";
import { createRecallHarness, hashContent } from "./recall.test-support.js";

function corpus(paged: boolean, files: Record<string, string>, negative?: string) {
  const rootDir = resolve("fixture-memory");
  const { fileSystem } = createRecallHarness(
    new Map(Object.entries(files).map(([name, content]) => [join(rootDir, name), { content }])),
  );
  if (paged) {
    const readContentPage: NonNullable<ProjectMemoryPort["readContentPage"]> = async ({
      fileName,
      offset = 0,
      maxBytes,
      expectedHash,
    }) => {
      const bytes = Buffer.from(files[fileName]!);
      const hash = hashContent(bytes);
      if (offset) assert.equal(expectedHash, hash);
      let end = Math.min(bytes.length, offset + maxBytes);
      while (end < bytes.length && (bytes[end]! & 192) === 128) end--;
      return {
        content: bytes.subarray(offset, end).toString(),
        bytesRead: end - offset,
        sizeBytes: bytes.length,
        hash,
        offset,
        ...(end < bytes.length ? { nextOffset: end } : {}),
      };
    };
    Object.assign(fileSystem, { projectMemory: { readContentPage } });
  }
  if (negative) {
    const rankingSignals: NonNullable<ProjectMemoryPort["effects"]>["rankingSignals"] = async ({
      entries,
    }) =>
      entries.map((entry) => ({
        ...entry,
        eligible: true,
        negative: entry.fileName === negative ? 5 : 0,
        relevant: 0,
      }));
    Object.assign(fileSystem, {
      projectMemory: { ...fileSystem.projectMemory, effects: { rankingSignals } },
    });
  }
  const index = new ProjectMemoryRecallIndex();
  return (query: string, muted: string[] = []) =>
    index.recall({
      fileSystem,
      rootDir,
      query,
      mutedFilenames: new Set(muted),
      ...(negative ? { rankingExperiment: { workspaceKey: "fixture" } } : {}),
    });
}

const topics = {
  "one.md": "---\ndescription: Ship a version\n---\nOrbitLab 发布标签前先校验变更。",
  "two.md": "OrbitLab 收集反馈时只附上脱敏报告。",
  "three.md": "OrbitLab decommission an extension after its subscriptions are closed.",
  "four.md": "OrbitLab 现在怎么导出主题。",
  "five.md": "OrbitLab how to arrange panels in the client.",
};
for (const paged of [false, true]) {
  test(`specific evidence beats shared identifiers and common phrasing, paged=${paged}`, async () => {
    const recall = corpus(paged, topics);
    for (const [query, name] of [
      ["OrbitLab 现在怎么发布标签", "one.md"],
      ["OrbitLab 反馈报告", "two.md"],
      ["How to decommission an extension in OrbitLab", "three.md"],
      ["How can I ship a version of OrbitLab?", "one.md"],
      ["反馈", "two.md"],
    ] as const) {
      const result = await recall(query);
      assert.deepEqual(
        result.results.map((row) => row.filename),
        [name],
        query,
      );
    }
    assert.equal((await recall("OrbitLab unrelated zzz")).results.length, 0);
  });

  test(`one stray word in a long request is not a topic, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      ...topics,
      "events.md": "Check migration status periodically.",
    });
    assert.equal((await recall("以冬天为主题写一段散文")).attachment, undefined);
    assert.equal(
      (await recall("Explain conservation status of rare animals")).attachment,
      undefined,
    );
    assert.equal((await recall("主题")).results[0]?.filename, "four.md");
    assert.equal((await recall("status")).results[0]?.filename, "events.md");
  });

  test(`preferences, direct file references and short queries remain available, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      ...topics,
      "style.md": "---\ntype: user\n---\nOrbitLab 发布标签偏好简洁答复。",
      "rules.md": "---\ntype: feedback\n---\nOrbitLab 发布标签按用户确认范围修改。",
      "unrelated.md": "---\ntype: user\n---\nOrbitLab 按钮需要留白。",
    });
    const result = await recall("OrbitLab 发布标签，另参照 five.md");
    assert.equal(result.results[0]?.filename, "five.md");
    assert.deepEqual(result.results.map((row) => row.filename).sort(), [
      "five.md",
      "one.md",
      "rules.md",
      "style.md",
    ]);
    assert.equal((await recall("OrbitLab")).results.length, 4);
    assert.deepEqual(
      (await recall("five.md")).results.map((row) => row.filename),
      ["five.md"],
    );
    assert.deepEqual(
      (await recall("OrbitLab 按钮留白")).results.map((row) => row.filename),
      ["unrelated.md"],
    );
  });

  test(`evidence in another clause survives a much stronger primary topic, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      ...topics,
      "feedback.md": "OrbitLab 排查反馈工单的诊断日志上传及附件展示。",
    });
    const result = await recall("OrbitLab 发布标签，同时排查反馈工单的诊断日志上传及附件展示。");
    assert.ok(result.results.some((row) => row.filename === "one.md"));
    assert.ok(result.results.some((row) => row.filename === "feedback.md"));
  });

  test(`version digits are not independent topics, direct version and error code queries work, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      ...topics,
      "scope.md": "OrbitLab 查看文档第 7 页第 5 行。",
      "manual.md": "Compatibility v4.3.1, error 421.",
    });
    for (const version of ["v8.7.5", "v8.7.7"]) {
      assert.deepEqual(
        (await recall(`OrbitLab 发布标签，校验版本 ${version}`)).results.map((row) => row.filename),
        ["one.md"],
      );
    }
    for (const query of ["v4.3.1", "421"])
      assert.equal((await recall(query)).results[0]?.filename, "manual.md");
  });

  test(`a shared identifier and incidental words are insufficient beside focused evidence, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      "a.md": "OrbitLab 送出预览，送出签名，核对时间和关联流水。",
      "b.md": "OrbitLab 送出预览后，核对时间。",
      "c.md": "OrbitLab 编辑主题预览，核对时间和关联流水。",
      "d.md": "连接服务前需核对时间。",
      "e.md": "Unrelated observations.",
      "f.md": "More examples.",
      "g.md": "Architecture notes.",
      "h.md": "Privacy notes.",
      "i.md": "Text formatting.",
    });
    const result = await recall("OrbitLab 送出预览，再送出签名，核对时间和关联流水");
    assert.deepEqual(
      result.results.map((row) => row.filename),
      ["a.md", "b.md"],
    );
  });

  test(`identical complete copies leave room for a different fact, muted copies stay muted, paged=${paged}`, async () => {
    const copies = Object.fromEntries(
      Array.from({ length: 10 }, (_, i) => ["copy" + i + ".md", "preview preview enabled."]),
    );
    const recall = corpus(paged, {
      ...copies,
      "other.md": "preview disabled on mobile.",
      "guide.md": "preview requires approval before distribution.",
    });
    const normal = await recall("preview");
    assert.deepEqual(
      normal.results.map((row) => row.filename),
      ["copy0.md", "other.md", "guide.md"],
    );
    const blocked = await recall("preview", ["copy9.md"]);
    assert.deepEqual(
      blocked.results.map((row) => row.filename),
      ["other.md", "guide.md"],
    );
    assert.ok(blocked.candidateResults?.some((row) => row.filename === "copy9.md"));
    const named = await recall("preview copy5.md");
    assert.equal(named.results[0]?.filename, "copy5.md");
  });

  test(`rank the chosen revision once even with a neutral duplicate, paged=${paged}`, async () => {
    const guide = "---\ntype: reference\n---\npreview first.";
    const recall = corpus(
      paged,
      { "a.md": guide, "b.md": "---\ntype: reference\n---\npreview second.", "z.md": guide },
      "a.md",
    );
    assert.deepEqual(
      (await recall("preview")).results.map((row) => row.filename),
      ["b.md", "a.md"],
    );
    assert.equal((await recall("preview a.md")).results[0]?.filename, "a.md");
  });

  test(`dense Markdown without blank lines keeps the late section and adjacent restriction, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      ...topics,
      "long.md":
        "---\ntype: reference\n---\n# OrbitLab\n" +
        "- OrbitLab general notice\n".repeat(paged ? 3200 : 100) +
        "## 验收\n- 不适用于本地草稿。\n- 校验签名和产物。\n- 例外须单独确认。\n" +
        "- unrelated\n".repeat(150),
    });
    const answer = await recall("OrbitLab 校验签名和产物");
    const excerpt = answer.results.find((row) => row.filename === "long.md")?.content ?? "";
    assert.match(
      excerpt,
      /## 验收[\s\S]*不适用于本地草稿[\s\S]*校验签名和产物[\s\S]*例外须单独确认/u,
    );
    assert.ok(excerpt.length <= 1200);
    const single = await recall("OrbitLab 签名");
    assert.match(
      single.results.find((row) => row.filename === "long.md")?.content ?? "",
      /## 验收\n- 不适用于本地草稿。\n- 校验签名和产物。\n- 例外须单独确认。/u,
    );
  });
}
