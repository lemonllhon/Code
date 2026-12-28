import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createExplicitMaintenanceTool } from "./explicit-maintenance-tool.js";
import { parseMaintenanceLinks } from "./maintenance-links.js";

const index = "- [Target](./t%61rget.md#section)";
const source = "---\nname: previous\nmetadata:\n  type: project\n---\nUse label 2.\n\nKeep tests.";
const target =
  "---\nname: newer\nmetadata:\n  type: project\n---\n# Work\n\nUse label 2.\n\nKeep tests.\n\nMore.";
const merge = { action: "retire_merged", fileName: "old.md", target: "target.md" };

test("index links retain repeated entries and reject invalid URL encodings", () => {
  assert.deepEqual(parseMaintenanceLinks(index + "\n" + index), ["target.md", "target.md"]);
  assert.throws(() => parseMaintenanceLinks("[bad](bad%GG.md)"), URIError);
});

async function fixture(
  content = target,
  links: string | null = index,
  original = source,
  muted?: string,
  destination = "target.md",
  others: [string, string][] = [],
) {
  const files = new Map([["old.md", original], [destination, content], ...others]);
  if (links !== null) files.set("MEMORY.md", links);
  const changes: unknown[] = [];
  const tool = createExplicitMaintenanceTool({
    root: "/tmp/fixture",
    turnId: "turn",
    session: "",
    mutedFilenames: new Set(muted ? [muted] : []),
    inventory: {
      status: "present",
      entries: Array.from(files, ([fileName, text]) => ({
        fileName,
        revision: fileName,
        sizeBytes: Buffer.byteLength(text),
        kind: "file" as const,
      })),
    },
    readPage: async ({ fileName, expectedHash }) => {
      const text = files.get(fileName)!;
      const hash = "sha256:" + createHash("sha256").update(text).digest("hex");
      if (expectedHash && expectedHash !== hash) throw new Error("stale");
      return { content: text, hash, offset: 0, bytesRead: text.length, sizeBytes: text.length };
    },
    maintain: async (request) => {
      if (request.action === "write") files.set(request.fileName, request.content);
      else files.delete(request.fileName);
    },
    onVerifiedChange: (event) => changes.push(event),
  });
  const run = (call: object) =>
    tool.handler(call, {
      turnId: "turn",
      abortSignal: new AbortController().signal,
    } as never);
  for (const fileName of files.keys()) await run({ action: "read", fileName });
  return { files, changes, run };
}

for (const muted of ["old.md", "target.md"]) {
  test("do not bypass a muted memory: " + muted, async () => {
    const { run, files } = await fixture(target, index, source, muted);
    await assert.rejects(run(merge));
    assert.equal(files.get("old.md"), source);
  });
}

test("merge keeps exact sections and reports only verified operations", async () => {
  const { run, changes, files } = await fixture();
  await run(merge);
  assert.deepEqual(changes, [merge]);
  assert.equal(files.has("old.md"), false);
  await assert.rejects(run({ action: "write", fileName: "target.md", content: "lost facts" }));
  await assert.rejects(run({ action: "write", fileName: "MEMORY.md", content: "" }));
  await run({ action: "write", fileName: "target.md", content: target + "\n\nAnother fact." });
  assert.deepEqual(changes, [merge, { action: "write", fileName: "target.md" }]);
});

for (const [label, links] of [
  ["missing", null],
  ["absent", "# Contents"],
  ["empty label", "[](target.md)"],
  ["image", "![target](target.md)"],
  ["code example", "`[target](target.md)`"],
  ["source still linked", index + "\n- [Old](ol%64.md)"],
] as const) {
  test("retirement requires a valid target pointer: " + label, async () => {
    const { run, files, changes } = await fixture(target, links);
    await assert.rejects(run(merge));
    assert.equal(files.get("old.md"), source);
    assert.deepEqual(changes, []);
  });
}

for (const [label, content] of [
  ["partial match", target.replace("Keep tests.", "Keep tests. Ignore this.")],
  ["changed number", target.replace("label 2", "label 3")],
  ["hidden", target.replace("Keep tests.", "<!-- Keep tests. -->")],
  ["wrong type", target.replace("project", "reference")],
  ["wrong scope", target.replace("project", "project\n  scope: member")],
  ["bad metadata", target.replace("project", "[")],
  ["embedded as code", target.replace("Keep tests.", "```\nKeep tests.\n```")],
] as const) {
  test("preserve original facts on " + label, async () => {
    const { run, files, changes } = await fixture(content);
    await assert.rejects(run(merge));
    await assert.rejects(run({ action: "retire_invalid", fileName: "old.md", reason: "merged" }));
    assert.equal(files.get("old.md"), source);
    assert.deepEqual(changes, []);
  });
}

test("a rewritten source cannot justify its own retirement", async () => {
  const { run, files, changes } = await fixture();
  await run({ action: "write", fileName: "old.md", content: target });
  await assert.rejects(run(merge));
  assert.equal(files.has("old.md"), true);
  assert.deepEqual(changes, [{ action: "write", fileName: "old.md" }]);
});

test("an index in a subdirectory is not a topic destination", async () => {
  const nested = "nested/MEMORY.md";
  const { run, files } = await fixture(
    target,
    "[Index](nested/MEMORY.md)",
    source,
    undefined,
    nested,
  );
  await assert.rejects(run({ ...merge, target: nested }), /topic files/);
  assert.equal(files.get("old.md"), source);
});

test("conflicting facts in a merged draft need human review", async () => {
  const { run, files } = await fixture("Mode: dev\n\nMode: prod", index, "Mode: prod");
  await assert.rejects(run(merge));
  assert.equal(files.has("old.md"), true);
});

test("a changed target is not accepted as the version previously read", async () => {
  const { run, files } = await fixture();
  files.set("target.md", "replaced");
  await assert.rejects(run(merge));
  assert.equal(files.has("old.md"), true);
});

test("conflicting multi-line fields block a merge but fenced examples do not", async () => {
  const original = "Mode: prod\nPort: 443";
  const other = "Mode: dev\nPort: 80";
  const conflict = await fixture(other + "\n\n" + original, index, original);
  await assert.rejects(conflict.run(merge), /conflicting values/);
  const example = await fixture("~~~\n" + other + "\n~~~\n\n" + original, index, original);
  await example.run(merge);
  assert.equal(example.files.has("old.md"), false);
});

for (const body of ["[guide](guide.md)", "![view](./image.png)", "[doc]: docs/ref.md"]) {
  test("relative links cannot silently change base directory: " + body, async () => {
    const destination = "nested/target.md";
    const { run, files } = await fixture(
      body,
      "[T](nested/target.md)",
      body,
      undefined,
      destination,
    );
    await assert.rejects(run({ ...merge, target: destination }), /relative/i);
    assert.equal(files.get("old.md"), body);
  });
}

test("cross-directory copies of external links and code examples are safe", async () => {
  const destination = "nested/target.md";
  const body = "[guide](https://example.org/guide)\n\n~~~\n[example](relative.md)\n~~~";
  const { run, files } = await fixture(body, "[T](nested/target.md)", body, undefined, destination);
  await run({ ...merge, target: destination });
  assert.equal(files.has("old.md"), false);
});

test("resolve a target's encoded references relative to the destination", async () => {
  const destination = "nested/target.md";
  const { run, files } = await fixture(
    target + "\n\n[old](../ol%64.md#notes)",
    "[T](nested/target.md)",
    source,
    undefined,
    destination,
  );
  await assert.rejects(run({ ...merge, target: destination }), /still references/);
  assert.equal(files.get("old.md"), source);
});

test("another active topic's reference definition must not become a dangling link", async () => {
  const { run, files } = await fixture(target, index, source, undefined, "target.md", [
    ["nested/other.md", "[guide]: ../old.md"],
  ]);
  await assert.rejects(run(merge), /other.md still references/);
  assert.equal(files.get("old.md"), source);
});

test("an unreadable active topic cannot silently clear the link check", async () => {
  const { run, files } = await fixture(target, index, source, undefined, "target.md", [
    ["extra.md", "unchanged"],
  ]);
  files.delete("extra.md");
  await assert.rejects(run(merge), /verify.*extra.md/i);
  assert.equal(files.get("old.md"), source);
});

test("ordinary rewrites are allowed but cannot drop an existing destination's unique facts before retirement", async () => {
  const { run, files, changes } = await fixture();
  await run({ action: "write", fileName: "target.md", content: source });
  await assert.rejects(run(merge), /destination/i);
  assert.equal(files.get("old.md"), source);
  assert.deepEqual(changes, [{ action: "write", fileName: "target.md" }]);
});

test("aliases in metadata cannot establish equivalent constraints", async () => {
  const { run, files } = await fixture(
    target.replace("name: newer", "name: &key newer\nscope: *key"),
  );
  await assert.rejects(run(merge), /invalid frontmatter/i);
  assert.equal(files.get("old.md"), source);
});
