import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadPatchedVendor } from "./vendor-test-support.ts";
import { readAuthorizationDiagnostic } from "../authorization-diagnostics.ts";
import { readLinuxAgySignIn } from "./agy-linux-signin.mjs";

// 测试可在 Linux 容器或 Windows 运行，不让测试宿主的容器标记改变桌面钥匙环用例。
globalThis.__lcodeReadLinuxAgySignIn = (opts) =>
  readLinuxAgySignIn(opts, {
    readFile: async (file, encoding) =>
      file === "/proc/sys/kernel/osrelease"
        ? "6.1-fixture"
        : (await import("node:fs/promises")).readFile(file, encoding),
    exists: async () => false,
    homedir: () => assert.fail("fixture supplies HOME"),
  });

const fixture = (email = "linux@example.test") =>
  JSON.stringify(
    {
      token: {
        access_token: "fixture",
        refresh_token: "fixture-refresh",
        expiry: "2030-01-01T00:00:00Z",
      },
      auth_method: "consumer",
      id_token_email: email,
    },
    null,
    2,
  );
const item = (raw = fixture()) =>
  `[1]\nlabel = fixture\nsecret = ${raw}\ncreated = 2026-11-18\nmodified = 2026-11-18\n`;
const load = () => loadPatchedVendor("agy-cli/signin.mjs", ["readStoredValue"]);
async function setup(t) {
  const home = await mkdtemp(join(tmpdir(), "agy Linux 登录-"));
  const directory = join(home, ".gemini", "antigravity-cli");
  await mkdir(directory, { recursive: true });
  const file = join(directory, "antigravity-oauth-token");
  t.after(() => rm(home, { recursive: true, force: true }));
  return { home, file, signin: await load() };
}
const noExec = async () => assert.fail("file-backed login must not query the default keyring");

test("Linux default file login shares email, token and expiry facts and rereads account changes", async (t) => {
  const { home, file, signin } = await setup(t);
  await writeFile(file, fixture());
  const opts = { platform: "linux", env: { HOME: home }, home: null, exec: noExec };
  assert.equal(await signin.storedEmail(opts), "linux@example.test");
  assert.equal((await signin.storedToken(opts)).token.refresh_token, "fixture-refresh");
  const state = await signin.readStoredSignIn({ ...opts, now: Date.parse("2031-01-01") });
  assert.equal(state.state, "present");
  assert.equal(state.expired, true);
  assert.equal(state.canRenew, true);
  assert.doesNotMatch(JSON.stringify(state), /fixture|example\.test/);
  await writeFile(file, fixture("changed@example.test"));
  assert.equal(await signin.storedEmail(opts), "changed@example.test");
});

for (const env of [
  { SSH_CONNECTION: "fixture", DBUS_SESSION_BUS_ADDRESS: "fixture" },
  { WSL_DISTRO_NAME: "fixture", DBUS_SESSION_BUS_ADDRESS: "fixture" },
  { container: "podman", DBUS_SESSION_BUS_ADDRESS: "fixture" },
  {},
])
  test(`Linux file selection ${JSON.stringify(Object.keys(env))}`, async (t) => {
    const { home, file, signin } = await setup(t);
    await writeFile(file, fixture());
    assert.equal(
      await signin.storedEmail({
        platform: "linux",
        home: null,
        env: { HOME: home, ...env },
        exec: noExec,
      }),
      "linux@example.test",
    );
    await rm(file);
    assert.equal(
      (
        await signin.readStoredSignIn({
          platform: "linux",
          home: null,
          env: { HOME: home, ...env },
          exec: noExec,
        })
      ).state,
      "missing",
    );
  });

test("Linux unreadable or malformed files do not fall back to another account", async (t) => {
  const { home, file, signin } = await setup(t);
  await mkdir(file);
  const opts = { platform: "linux", env: { HOME: home }, home: null, exec: noExec };
  assert.equal((await signin.readStoredSignIn(opts)).state, "unknown");
  await rm(file, { recursive: true });
  await writeFile(file, "malformed fixture");
  assert.equal((await signin.readStoredSignIn(opts)).state, "unknown");
  assert.equal(await signin.storedEmail(opts), "");
});

test("Linux desktop uses only the unique unlocked Secret Service item, not a stale token file", async (t) => {
  const { home, file, signin } = await setup(t);
  await writeFile(file, fixture("stale@example.test"));
  const calls = [];
  const opts = {
    platform: "linux",
    home: null,
    env: { HOME: home, DBUS_SESSION_BUS_ADDRESS: "fixture" },
    exec: async (file, args) => {
      calls.push({ file, args });
      return { code: 0, stdout: item(), stderr: "attribute.service = gemini" };
    },
  };
  assert.equal(await signin.storedEmail(opts), "linux@example.test");
  assert.equal((await signin.storedToken(opts)).token.access_token, "fixture");
  assert.equal((await signin.readStoredSignIn(opts)).state, "present");
  assert.deepEqual(
    calls,
    Array(3).fill({
      file: "secret-tool",
      args: ["search", "--all", "service", "gemini", "username", "antigravity"],
    }),
  );
});

test("Linux keyring preserves go-keyring encoded values and distinguishes an absent item", async () => {
  const signin = await load();
  const opts = { platform: "linux", home: null, env: { DBUS_SESSION_BUS_ADDRESS: "fixture" } };
  for (const [prefix, encoding] of [
    ["go-keyring-base64:", "base64"],
    ["go-keyring-encoded:", "hex"],
  ]) {
    const exec = async () => ({
      code: 0,
      stdout: item(prefix + Buffer.from(fixture()).toString(encoding)),
    });
    assert.equal(await signin.storedEmail({ ...opts, exec }), "linux@example.test");
  }
  assert.deepEqual(
    await signin.readStoredSignIn({ ...opts, exec: async () => ({ code: 0, stdout: "" }) }),
    { state: "missing" },
  );
});

for (const result of [
  { code: "ENOENT", stdout: "" },
  { code: 1, stdout: "", stderr: "private-fixture-error" },
  { code: -1, stdout: "partial fixture", timedOut: true },
  { code: 0, stdout: "[1]\nlabel = locked\ncreated = fixture\n" },
  { code: 0, stdout: item() + item(fixture("other@example.test")) },
  { code: 0, stdout: "new output format fixture" },
])
  test(`Linux unreadable keyring stays a safe preparation diagnosis (${result.code}/${result.stdout.length})`, async () => {
    const signin = await load();
    const value = await signin.readStoredValue({
      platform: "linux",
      home: null,
      env: { DBUS_SESSION_BUS_ADDRESS: "fixture" },
      exec: async () => result,
    });
    assert.deepEqual(value, { state: "unknown", issue: "OAUTH_AGY_KEYRING_REQUIRED" });
    assert.match(signin.cannotSignIn(value), /keyring/);
    await assert.rejects(
      signin.storedEmail({
        platform: "linux",
        home: null,
        env: { DBUS_SESSION_BUS_ADDRESS: "fixture" },
        exec: async () => result,
      }),
      /^Error: OAUTH_AGY_KEYRING_REQUIRED$/,
    );
    const error = new Error(value.issue);
    assert.equal(readAuthorizationDiagnostic(error, "identity").code, "dependency");
  });

test("Linux kernel/container markers select file storage and HOME fallback is injected without reading host credentials", async () => {
  for (const marker of ["/.dockerenv", "/run/.containerenv", "WSL-kernel"]) {
    const files = [];
    const value = await readLinuxAgySignIn(
      { env: { DBUS_SESSION_BUS_ADDRESS: "fixture" }, exec: noExec },
      {
        exists: async (path) => path === marker,
        homedir: () => "/fixture-home",
        readFile: async (path) => {
          files.push(path);
          return path === "/proc/sys/kernel/osrelease" ? "6.1-microsoft-standard" : fixture();
        },
      },
    );
    assert.equal(value.raw, fixture());
    assert.equal(
      files.at(-1),
      join("/fixture-home", ".gemini", "antigravity-cli", "antigravity-oauth-token"),
    );
  }
});

test("isolated accounts and environment sign-in guards never query the default Linux keyring", async (t) => {
  const { home, file, signin } = await setup(t);
  await writeFile(file, fixture("isolated@example.test"));
  assert.equal(
    await signin.storedEmail({
      platform: "linux",
      home,
      env: { DBUS_SESSION_BUS_ADDRESS: "fixture" },
      exec: noExec,
    }),
    "isolated@example.test",
  );
  for (const guard of [
    "AGY_BRIDGE_STORED_SIGNIN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "AGY_ADC_AUTH",
    "GOOGLE_GENAI_USE_VERTEXAI",
  ]) {
    const env = { HOME: home, [guard]: guard === "AGY_BRIDGE_STORED_SIGNIN" ? "skip" : "fixture" };
    assert.deepEqual(
      await signin.readStoredSignIn({ platform: "linux", home: null, env, exec: noExec }),
      { state: "unknown" },
    );
  }
});

test("macOS and Windows default login retain their native readers", async () => {
  const signin = await load();
  for (const platform of ["darwin", "win32"]) {
    const calls = [];
    const exec = async (file, args) => {
      calls.push({ file, args });
      return {
        code: 0,
        stdout:
          platform === "win32" ? "OK " + Buffer.from(fixture()).toString("base64") : fixture(),
      };
    };
    assert.equal(
      await signin.storedEmail({ platform, home: null, env: {}, exec }),
      "linux@example.test",
    );
    assert.equal(calls[0].file, platform === "win32" ? "powershell.exe" : "/usr/bin/security");
  }
});
