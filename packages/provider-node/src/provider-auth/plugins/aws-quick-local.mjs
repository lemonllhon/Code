import { access, open, readdir } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { homedir } from "node:os";
import { join, dirname, basename } from "node:path";
import { createHostApiNetworkTransport } from "../../network-transport.ts";
import { readQuickCredentials } from "../vendor/aws-quick/lib/wincred.mjs.source";
import { sessionFromBlob } from "../vendor/aws-quick/lib/credman.mjs.source";
import {
  quickAgentCandidates,
  chooseQuickCredential,
  quickPreparationError as dependency,
} from "./aws-quick-paths.mjs";

async function jsonFile(path) {
  const file = await open(path, "r");
  try {
    if ((await file.stat()).size > 512 * 1024)
      throw new Error("Amazon Quick local metadata exceeds limit");
    const bytes = Buffer.alloc(512 * 1024 + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 512 * 1024) throw new Error("Amazon Quick local metadata exceeds limit");
    return JSON.parse(bytes.subarray(0, bytesRead).toString("utf8"));
  } finally {
    await file.close();
  }
}

export async function readQuickDesktop(input) {
  const signal = input.operationSignal?.();
  signal?.throwIfAborted();
  // 内部夹具不会读取测试主机的系统凭据；UI 不能注入此目录。
  if (input.awsQuickDirectory) {
    try {
      return await jsonFile(join(input.awsQuickDirectory, "aws-quick-session.json"));
    } catch {
      throw dependency();
    }
  }
  if (process.platform === "win32") {
    let credentials;
    try {
      credentials = await readQuickCredentials({ fresh: true });
    } catch {
      throw dependency("OAUTH_AWS_QUICK_KEYRING_REQUIRED");
    }
    let active;
    try {
      active = (await jsonFile(join(homedir(), ".quickwork", "profiles.json"))).last_active;
    } catch (error) {
      if (error.code !== "ENOENT") throw dependency("OAUTH_AWS_QUICK_KEYRING_REQUIRED");
    }
    const chosen = await chooseQuickCredential(credentials, active);
    if (chosen) {
      const session = sessionFromBlob(chosen.data, chosen.target);
      if (session.jwt && session.usable_until > Date.now() / 1000 + 120) return session;
    }
  }
  let executable;
  for (const candidate of quickAgentCandidates()) {
    signal?.throwIfAborted();
    try {
      await access(candidate, constants.X_OK);
      executable = candidate;
      break;
    } catch {}
    // 安装器有时按版本在 agent/ 下再建一层；仅枚举一个已知目录，不搜索任意用户文件。
    const dir = dirname(candidate),
      name = basename(candidate);
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const nested = join(dir, entry.name, name);
      try {
        await access(nested, constants.X_OK);
        executable = nested;
        break;
      } catch {}
    }
    if (executable) break;
  }
  if (!executable) throw dependency();
  signal?.throwIfAborted();
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
  signal?.throwIfAborted();
  const child = spawn(
    executable,
    ["--outpost-only", "--manifest", "desktop", "--port", String(port)],
    {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        QUICKWORK_BUILD_STAGE: "prod",
        QUICKWORK_CLOUD_MODE: "1",
        QUICKWORK_OUTPOST_PORT: String(port),
        QUICKWORK_PROFILE_STAGE: "prod",
        PYTHONUTF8: "1",
      },
    },
  );
  child.stdout.resume();
  child.stderr.resume();
  const exited = new Promise((resolve) => child.once("close", resolve));
  const transport = createHostApiNetworkTransport(async () => ({ forceDirect: true }));
  const token = crypto.randomUUID();
  const waitSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(90000)]);
  const read = async (path) => {
    const response = await transport.fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.any([waitSignal, AbortSignal.timeout(3000)]),
    });
    const text = await response.text();
    if (text.length > 512 * 1024) throw new Error("Amazon Quick local response exceeds limit");
    return { ok: response.ok, status: response.status, data: text ? JSON.parse(text) : {} };
  };
  try {
    await once(child, "spawn");
    child.stdin.end(token + "\n");
    for (;;) {
      waitSignal.throwIfAborted();
      if (child.exitCode !== null || child.signalCode !== null) throw dependency();
      try {
        if ((await read("/health")).ok) break;
      } catch {
        waitSignal.throwIfAborted();
      }
      await delay(200, undefined, { signal: waitSignal });
    }
    const status = await read("/auth/status");
    if (!status.ok || (!status.data.logged_in && !status.data.user))
      throw new Error("Sign in to Amazon Quick desktop on this Host first");
    const result = await read("/auth/sncs-session");
    if (!result.ok || !result.data.id_token)
      throw new Error("Amazon Quick desktop session is unavailable");
    const s = result.data;
    return { ...s, jwt: s.id_token, tokens: {}, email: status.data.user?.email || s.email || "" };
  } finally {
    await transport.disposeAndWait();
    if (child.pid) await input.stopChild(child.pid);
    await exited;
  }
}
