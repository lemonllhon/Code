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
  return (query: string, muted: string[] = [], recentUserQueries: string[] = []) =>
    index.recall({
      fileSystem,
      rootDir,
      query,
      recentUserQueries,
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
  test(`one shared word in a product query needs topic evidence, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      "delivery.md": "OrbitCode 发布前先核实构建产物，再推送标签。",
      "gateway.md": "---\ndescription: OrbitCode 网关\n---\nOrbitCode 反馈工单添加标签。",
      "other.md": "Boot settings",
      "setup.md": "Installation",
      "notes.md": "Storage and backup",
      "versions.md": "---\ndescription: 发布流程\n---\nOrbitCode 的校验步骤。",
    });
    assert.deepEqual((await recall("OrbitCode 发布标签")).results.map((r) => r.filename).sort(), [
      "delivery.md",
      "versions.md",
    ]);
  });

  test(`a shared product name cannot displace the actual task, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      "tags.md": "三路发布标签之前核实构建产物。",
      "gateway.md": "---\ndescription: OrbitCode 网关\n---\nOrbitCode 接收反馈，不上传记忆。",
      "extension.md": "---\ndescription: OrbitCode 扩展\n---\nOrbitCode 扩展插件管理及权限问题。",
      "other.md": "Fresh installation.",
    });
    assert.deepEqual(
      (await recall("OrbitCode 进行三路发布")).results.map((r) => r.filename),
      ["tags.md"],
    );
    assert.deepEqual((await recall("OrbitCode 记忆召回问题")).results, []);
    assert.ok((await recall("OrbitCode")).results.length > 0);
    assert.equal((await recall("OrbitCode 网关")).results[0]?.filename, "gateway.md");
  });

  test(`subject changes, missing acronyms and alternate names remain independent, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      "sse.md": "SSE 代码测试报告，核对服务性能和失败列表。",
      "database.md": "数据库迁移测试报告和数据库索引性能。核对数据库测试报告。",
      "other.md": "Unrelated notes.",
    });
    const recent = ["核对 SSE 测试报告"];
    for (const query of ["核对数据库测试报告", "修订数据库测试报告"]) {
      assert.deepEqual(await recall(query, [], recent), await recall(query));
      assert.ok((await recall(query)).results.some((r) => r.filename === "database.md"));
    }
    assert.equal((await recall("核对 FTP 测试报告", [], recent)).results.length, 0);
    assert.equal((await recall("对照 FTP 测试报告", [], recent)).results.length, 0);
    const aliases = corpus(paged, {
      "qxr.md": "QXR 服务组件与部署步骤。",
      "guide.md": "---\ndescription: 目录服务部署步骤\n---\n目录服务需要本机组件。",
      "other.md": "其他服务的部署步骤，只有附录提过 QXR。",
    });
    const result = await aliases("检查目录服务 QXR 部署");
    assert.deepEqual(result.results.map((r) => r.filename).sort(), ["guide.md", "qxr.md"]);
  });

  test(`follow-ups require current evidence within the recent topic before candidate trimming, paged=${paged}`, async () => {
    const focus = "审查 Atlas 2.0.1 QXR 缺陷报告";
    const revise = "按审查结果修订报告摘要，区分测试失败和未执行的条目。";
    const verify = "把修订后的摘要和测试结果列出，核对计数。";
    const recall = corpus(paged, {
      ...Object.fromEntries(
        Array.from({ length: 12 }, (_, i) => [
          "archive-" + i + ".md",
          "发布 " +
            i +
            " 记录 QXR 的路径。审查缺陷报告摘要，区分测试结果、失败和未执行的条目，核对计数。",
        ]),
      ),
      "qxr-check.md": "缺陷报告列出测试结果，说明失败原因。",
      "protocol.md": "---\ndescription: QXR usage\n---\n服务地址格式。",
    });
    for (const [query, recent] of [
      [focus, []],
      [revise, [focus]],
      [verify, [revise, focus]],
    ] as const) {
      const result = await recall(query, [], [...recent]);
      assert.deepEqual(
        result.results.map((r) => r.filename),
        ["qxr-check.md"],
      );
      assert.doesNotMatch(result.attachment!, /发布/u);
    }
    assert.equal((await recall(revise, ["qxr-check.md"], [focus])).attachment, undefined);
    assert.equal(
      (await recall("后续需要进行修改代码还是说其他的", [], [verify, revise])).attachment,
      undefined,
    );
  });

  test(`focus is not a substitute for intent and cannot leak across topic changes, paged=${paged}`, async () => {
    const recall = corpus(paged, {
      "sse-guide.md": "Summarize test failures and compatibility notes. 追踪报告结果。",
      "ftp.md": "Summarize transfer failures in the audit report. 核对下载报告和失败结果。",
      "noise.md":
        "Summarize the failures in the test report and check the report. 其他代码修改后续。",
    });
    const prior = "Review the SSE test report";
    assert.deepEqual(
      (await recall("Summarize the failures in that test report", [], [prior])).results.map(
        (r) => r.filename,
      ),
      ["sse-guide.md"],
    );
    assert.deepEqual(
      (await recall("Review FTP transfer failures", [], [prior])).results.map((r) => r.filename),
      ["ftp.md"],
    );
    assert.equal((await recall("noise.md", [], [prior])).results[0]?.filename, "noise.md");
    assert.ok(
      (await recall("另一个问题，核对下载报告和失败结果", [], ["审查 SSE 报告结果"])).results.some(
        (r) => r.filename === "ftp.md",
      ),
    );
    assert.equal((await recall("后续需要修改代码还是其他的", [], [prior])).results.length, 0);
    assert.equal((await recall("继续", [], [prior])).results.length, 0);
    assert.ok(
      (await recall("SSE test failures and FTP transfer failures")).results.some(
        (r) => r.filename === "ftp.md",
      ),
    );
  });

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
