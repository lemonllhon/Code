import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

const REQUIRED_AREAS = ["packages/", "apps/", "scripts/"];
const SOURCE_EXTENSIONS = /\.(?:[cm]?[jt]s|[jt]sx)$/u;

const EXCLUDED_PREFIXES = [
  "packages/provider-node/src/provider-auth/vendor/",
  "packages/provider-node/src/provider-auth/plugins/worker-source.ts",
  "packages/formal-proof/",
  "cfworker-remote/",
  ".artifacts/",
  "dist-release/",
  ".agents/",
];

export function isInventorySource(file) {
  return (
    SOURCE_EXTENSIONS.test(file) &&
    !file.endsWith(".d.ts") &&
    !file.endsWith(".d.mts") &&
    !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)) &&
    !file.includes("/dist/") &&
    !file.includes("/node_modules/")
  );
}

export function isProductionSource(file) {
  return (
    isInventorySource(file) &&
    (file.startsWith("packages/") || file.startsWith("apps/lcode-cli/packages/")) &&
    file.includes("/src/") &&
    !/\.(?:test|spec|e2e)\.[cm]?[jt]sx?$/u.test(file) &&
    !file.includes("/test/") &&
    !file.includes("/tests/") &&
    !file.includes("/fixtures/")
  );
}

/**
 * 对 TypeScript AST 节点的纯语法 Token 计算 SHA-256 指纹（完全忽略注释与空白排版），
 * 使格式化或补充中文注释不会破坏历史基线，而任何实质语法新增都会触发红灯。
 */
export function syntaxFingerprint(node, source) {
  const tokens = [];
  const visit = (child) => {
    if (ts.isJSDoc(child)) return;
    if (ts.isToken(child)) tokens.push(child.getText(source));
    else child.getChildren(source).forEach(visit);
  };
  visit(node);
  return createHash("sha256").update(JSON.stringify(tokens)).digest("hex");
}

export function stringFingerprint(...parts) {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function listTrackedFiles(repoRoot) {
  return [
    ...new Set(
      execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], {
        cwd: repoRoot,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      })
        .split("\0")
        .filter(Boolean)
        .map((file) => file.replaceAll("\\", "/")),
    ),
  ].sort();
}

export function listInventorySources(repoRoot, gateName, filter = isInventorySource) {
  const all = listTrackedFiles(repoRoot).filter(filter);
  const present = all.filter((file) => {
    const stat = lstatSync(resolve(repoRoot, file), { throwIfNoEntry: false });
    return stat?.isFile() === true && !stat.isSymbolicLink();
  });
  if (filter === isInventorySource) {
    for (const area of REQUIRED_AREAS) {
      if (!present.some((file) => file.startsWith(area))) {
        throw new Error(`${gateName}: source discovery omitted ${area}`);
      }
    }
  }
  return present;
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function countInventory(findings) {
  const baseline = {};
  for (const { file, fingerprint } of findings) {
    const counts = (baseline[file] ??= {});
    counts[fingerprint] = (counts[fingerprint] ?? 0) + 1;
  }
  return Object.fromEntries(
    Object.entries(baseline)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([file, counts]) => [
        file,
        Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))),
      ]),
  );
}

export function readInventoryBaseline(gate, repoRoot) {
  const fullPath = resolve(repoRoot, gate.baselinePath);
  const value = JSON.parse(readFileSync(fullPath, "utf8"));
  if (!isRecord(value)) {
    throw new Error(`${gate.name}: baseline must be a file-to-counts object`);
  }
  const baseline = {};
  for (const [file, counts] of Object.entries(value)) {
    if (
      file.startsWith("/") ||
      file.includes("\\") ||
      file.split("/").includes("..") ||
      !isRecord(counts) ||
      Object.keys(counts).length === 0
    ) {
      throw new Error(`${gate.name}: invalid baseline file: ${file}`);
    }
    const parsed = {};
    for (const [fingerprint, count] of Object.entries(counts)) {
      if (
        !/^[a-f0-9]{64}$/u.test(fingerprint) ||
        typeof count !== "number" ||
        !Number.isSafeInteger(count) ||
        count <= 0
      ) {
        throw new Error(`${gate.name}: invalid baseline count: ${file}:${fingerprint}`);
      }
      parsed[fingerprint] = count;
    }
    baseline[file] = parsed;
  }
  return baseline;
}

export function verifyInventory(gate, repoRoot, options = {}) {
  const prune = options.prune === true;
  const fullBaselinePath = resolve(repoRoot, gate.baselinePath);
  const findings = gate.scan(repoRoot);

  const baseline = readInventoryBaseline(gate, repoRoot);
  const remaining = structuredClone(baseline);
  const added = [];

  for (const finding of findings) {
    const counts = remaining[finding.file];
    const allowance = counts?.[finding.fingerprint] ?? 0;
    if (counts !== undefined && allowance > 0) {
      counts[finding.fingerprint] = allowance - 1;
    } else {
      added.push(finding);
    }
  }

  if (added.length > 0) {
    throw new Error(
      `${gate.name}: ${gate.rejection}\n` +
        added
          .slice(0, 40)
          .map((finding) => `  ${gate.describe(finding)}`)
          .join("\n") +
        (added.length > 40 ? `\n  ... (+${added.length - 40} more)` : ""),
    );
  }

  const stale = Object.entries(remaining).flatMap(([file, counts]) =>
    Object.entries(counts)
      .filter(([, count]) => count > 0)
      .map(([fingerprint]) => `  ${file} (${fingerprint.slice(0, 12)})`),
  );

  if (stale.length > 0) {
    if (!prune) {
      throw new Error(
        `${gate.name}: detected ${stale.length} retired baseline entry/entries; shrink baseline with: node ${gate.scriptPath} --prune\n` +
          stale.slice(0, 25).join("\n"),
      );
    }
    writeFileSync(fullBaselinePath, `${JSON.stringify(countInventory(findings), null, 2)}\n`);
  }

  return findings.length;
}

export function runInventoryGateCli(gate, repoRoot) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === "--prune") {
      console.log(gate.success(verifyInventory(gate, repoRoot, { prune: true })));
    } else if (args.length === 0) {
      console.log(gate.success(verifyInventory(gate, repoRoot)));
    } else {
      throw new Error(`Usage: node ${gate.scriptPath} [--prune]`);
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
