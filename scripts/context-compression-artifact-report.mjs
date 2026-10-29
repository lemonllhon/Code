import { createHash } from "node:crypto";
import { open, stat } from "node:fs/promises";
import { agentBuildProvenance, readAgentBuildMarker } from "./agent-build-provenance.mjs";

const sameFile = (a, b) =>
  a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;

export async function inspectContextArtifact(root, path) {
  const expected = await agentBuildProvenance(root);
  let handle;
  try {
    handle = await open(path, "r");
    const before = await handle.stat();
    if (!before.isFile()) return { status: "not_regular_file", expected };
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    let actual;
    try {
      actual = readAgentBuildMarker(head.subarray(0, bytesRead));
    } catch {
      return {
        status: head.subarray(0, bytesRead).includes(Buffer.from("LCODE_AGENT_BUILD:"))
          ? "invalid_marker"
          : "missing_marker",
        expected,
      };
    }
    const hash = createHash("sha256");
    for await (const chunk of handle.createReadStream({ start: 0, autoClose: false }))
      hash.update(chunk);
    // 原因：安装器可能在检查期间替换文件；同一句柄与当前路径均须保持身份和版本。
    if (!sameFile(before, await handle.stat()) || !sameFile(before, await stat(path))) {
      return { status: "changed_during_check", expected };
    }
    return {
      status:
        actual.contextSourceFingerprint === expected.contextSourceFingerprint
          ? "matched"
          : "source_mismatch",
      expected,
      actual: {
        contextRevision: actual.contextRevision,
        contextSourceFingerprint: actual.contextSourceFingerprint,
      },
      bundleSha256: hash.digest("hex"),
      bytes: before.size,
      runningProcess: "not_observed",
      comparison: "Exact source bytes; different commits or checkout line endings can differ.",
    };
  } catch {
    return { status: "unreadable", expected };
  } finally {
    await handle?.close();
  }
}
