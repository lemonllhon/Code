import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import {
  OAUTH_PLUGIN_RISK_NOTE_MAX,
  parseOAuthPluginRisk,
  readPackageJsonProviderRisk,
} from "./oauthPluginRisk.js";

const file = z
  .string()
  .max(180)
  .regex(/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.(?:mjs|json)$/u)
  .refine(
    (value) =>
      !value.split("/").some((part) => /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/iu.test(part)),
  );
export const oauthManifest = z
  .strictObject({
    schemaVersion: z.literal(1),
    id: z
      .string()
      .max(64)
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
    name: z
      .string()
      .trim()
      .min(1)
      .max(80)
      .regex(/^[\p{L}\p{N} +_.()-]+$/u),
    version: z
      .string()
      .max(48)
      .regex(/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/u),
    entry: file.refine((path) => path.endsWith(".mjs")),
    files: z.array(file).min(1).max(128),
    risk: z.literal(true).optional(),
    riskNote: z
      .string()
      .min(1)
      .max(OAUTH_PLUGIN_RISK_NOTE_MAX * 2)
      .refine((v) => Array.from(v).length <= OAUTH_PLUGIN_RISK_NOTE_MAX)
      .optional(),
  })
  .refine(
    (m) =>
      m.files.includes(m.entry) &&
      new Set(m.files.map((f) => f.toLowerCase())).size === m.files.length &&
      (!m.riskNote || m.risk === true),
  );
const oauthManifestInput = z.strictObject({
  schemaVersion: z.literal(1),
  id: z
    .string()
    .max(64)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u),
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\p{L}\p{N} +_.()-]+$/u),
  version: z
    .string()
    .max(48)
    .regex(/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/u),
  entry: file.refine((path) => path.endsWith(".mjs")),
  files: z.array(file).min(1).max(128),
  risk: z.unknown().optional(),
});
const payload = z.strictObject({
  nonce: z.string().uuid(),
  created: z.number(),
  manifest: oauthManifest,
  contents: z.array(z.string()).max(128),
});
const ttl = 10 * 60_000;
const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const invalid = () => new Error("OAUTH_PLUGIN_INVALID");
const ticketPattern = /^[0-9a-f]{64}$/u;
async function readSource(root: string, relative: string, limit: number) {
  let path = root;
  for (const part of relative.split("/")) {
    path = join(path, part);
    if ((await lstat(path)).isSymbolicLink()) throw invalid();
  }
  const info = await lstat(path);
  if (!info.isFile() || info.size > limit) throw invalid();
  const data = await readFile(path);
  if (data.length > limit) throw invalid();
  return data;
}

/** Main 只读用户所选目录，在原生确认前不执行模块。ticket 绑定完整快照，Host 不接受外部源路径。 */
export async function stageOAuthPlugin(
  source: string,
  root: string,
  confirm: (info: {
    name: string;
    version: string;
    id: string;
    risk?: boolean;
    riskNote?: string;
  }) => Promise<boolean>,
): Promise<string | null> {
  try {
    const info = await lstat(source);
    if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
    const rawManifest = oauthManifestInput.parse(
      JSON.parse(
        (await readSource(source, "lcode-oauth.json", 65536))
          .toString("utf8")
          .replace(/^\uFEFF/u, ""),
      ),
    );
    let riskInfo = parseOAuthPluginRisk(rawManifest.risk);
    if (!riskInfo.risk && rawManifest.risk === undefined) {
      // 兼容社区插件在 package.json 的 lcode/magpie.providers.<id>.risk 中声明封禁风险。
      const pkgText = await readSource(source, "package.json", 65536)
        .then((buf) => buf.toString("utf8"))
        .catch(() => "");
      if (pkgText) riskInfo = readPackageJsonProviderRisk(pkgText, rawManifest.id);
    }
    const { risk: _rawRisk, ...baseManifest } = rawManifest;
    const manifest = oauthManifest.parse({
      ...baseManifest,
      ...(riskInfo.risk ? { risk: true as const } : {}),
      ...(riskInfo.riskNote ? { riskNote: riskInfo.riskNote } : {}),
    });
    const contents: string[] = [];
    let remaining = 8 * 1024 * 1024;
    for (const name of manifest.files) {
      const data = await readSource(source, name, remaining);
      remaining -= data.length;
      contents.push(data.toString("base64"));
    }
    if (!(await confirm(manifest))) return null;
    const dir = join(root, "pending");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    for (const name of await readdir(dir)) {
      if (!ticketPattern.test(name)) continue;
      const path = join(dir, name);
      const stat = await lstat(path).catch(() => undefined);
      if (stat?.isFile() && stat.mtimeMs < Date.now() - ttl) await rm(path, { force: true });
    }
    const data = JSON.stringify({ nonce: randomUUID(), created: Date.now(), manifest, contents });
    const ticket = hash(data);
    await writeFile(join(dir, ticket), data, { flag: "wx", mode: 0o600 });
    return ticket;
  } catch {
    throw invalid();
  }
}

export async function consumeOAuthPlugin(root: string, ticket: string) {
  if (typeof ticket !== "string" || !ticketPattern.test(ticket)) throw invalid();
  const path = join(root, "pending", ticket);
  try {
    const data = await readSource(root, `pending/${ticket}`, 12 * 1024 * 1024);
    await rm(path);
    if (hash(data) !== ticket) throw invalid();
    const snapshot = payload.parse(JSON.parse(data.toString("utf8")));
    if (
      snapshot.created < Date.now() - ttl ||
      snapshot.contents.length !== snapshot.manifest.files.length
    )
      throw invalid();
    return snapshot;
  } catch {
    throw invalid();
  }
}

export async function writeOAuthPlugin(directory: string, snapshot: z.infer<typeof payload>) {
  await mkdir(directory, { mode: 0o700 });
  for (const [i, path] of snapshot.manifest.files.entries()) {
    const target = join(directory, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, Buffer.from(snapshot.contents[i]!, "base64"), {
      flag: "wx",
      mode: 0o600,
    });
  }
}
