import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadPatchedVendor } from "./vendor-test-support.ts";
import { readLinuxAgySignIn } from "./agy-linux-signin.mjs";

const tokenJson = (email) =>
  JSON.stringify({
    token: {
      access_token: "tok-" + email,
      refresh_token: "ref-" + email,
      expiry: "2030-01-01T00:00:00Z",
    },
    auth_method: "consumer",
    id_token_email: email,
  });

const secretToolItem = (email) =>
  `[1]\nlabel = fixture\nsecret = ${tokenJson(email)}\ncreated = 2026-12-15\nmodified = 2026-12-15\n`;

test("P01: isolated account home follows antigravity-oauth-token-unified-session flag order and fallback", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lcode-agy-unified-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, ".gemini", "antigravity-cli");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "antigravity-oauth-token"), tokenJson("legacy@example.test"));
  await writeFile(join(dir, "antigravity-oauth-token-unified"), tokenJson("unified@example.test"));

  const signin = await loadPatchedVendor("agy-cli/signin.mjs", ["readStoredValue"]);
  // 无 unified 标记时优先读旧文件。
  assert.equal(
    await signin.storedEmail({ platform: "darwin", home, env: {} }),
    "legacy@example.test",
  );
  // 有 unified 标记时优先读 unified 文件。
  await writeFile(join(dir, "antigravity-oauth-token-unified-session"), "1");
  assert.equal(
    await signin.storedEmail({ platform: "darwin", home, env: {} }),
    "unified@example.test",
  );
  // 只有 unified 文件（即使标记缺失）也能回退读到。
  await rm(join(dir, "antigravity-oauth-token"));
  await rm(join(dir, "antigravity-oauth-token-unified-session"));
  assert.equal(
    await signin.storedEmail({ platform: "darwin", home, env: {} }),
    "unified@example.test",
  );
});

test("P01: macOS and Windows keyring readers honor ~/.gemini/antigravity-unified-session order and stop on non-missing error", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lcode-agy-keyring-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(join(home, ".gemini"), { recursive: true });
  await writeFile(join(home, ".gemini", "antigravity-unified-session"), "1");

  const signin = await loadPatchedVendor("agy-cli/signin.mjs", ["readStoredValue"]);
  const macCalls = [];
  const macEmail = await signin.storedEmail({
    platform: "darwin",
    home: null,
    env: { HOME: home },
    exec: async (_file, args) => {
      macCalls.push(args);
      if (args.includes("antigravity-unified")) return { code: 44, stdout: "" };
      return { code: 0, stdout: tokenJson("mac-legacy@example.test") };
    },
  });
  assert.equal(macEmail, "mac-legacy@example.test");
  assert.deepEqual(
    macCalls.map((a) => a[a.indexOf("-a") + 1]),
    ["antigravity-unified", "antigravity"],
  );

  // macOS 非 44 错误立即停止返回 unknown，不回退另一个槽位。
  const macErrCalls = [];
  const macErr = await signin.readStoredSignIn({
    platform: "darwin",
    home: null,
    env: { HOME: home },
    exec: async (_file, args) => {
      macErrCalls.push(args);
      return { code: 36, stdout: "" };
    },
  });
  assert.equal(macErr.state, "unknown");
  assert.equal(macErrCalls.length, 1);

  // Windows PowerShell 脚本按 unified 优先顺序尝试两个目标。
  let psScript = "";
  const winEmail = await signin.storedEmail({
    platform: "win32",
    home: null,
    env: { HOME: home, USERPROFILE: home },
    exec: async (_file, args) => {
      psScript = String(args.at(-1) ?? "");
      return {
        code: 0,
        stdout: "OK " + Buffer.from(tokenJson("win-unified@example.test")).toString("base64"),
      };
    },
  });
  assert.equal(winEmail, "win-unified@example.test");
  const idxUnified = psScript.indexOf("gemini:antigravity-unified");
  const idxLegacy = psScript.indexOf("gemini:antigravity'");
  assert.ok(idxUnified >= 0 && idxLegacy > idxUnified);
});

test("P01: Linux file-backed and secret-tool readers support unified track and never fall back on keyring errors", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "lcode-agy-linux-unified-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, ".gemini", "antigravity-cli");
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "antigravity-oauth-token"), tokenJson("old@example.test"));
  await writeFile(join(dir, "antigravity-oauth-token-unified"), tokenJson("new@example.test"));
  await writeFile(join(dir, "antigravity-oauth-token-unified-session"), "1");

  const fileRes = await readLinuxAgySignIn({
    env: { HOME: home },
    exec: async () => assert.fail("must not call secret-tool"),
  });
  assert.match(fileRes.raw ?? "", /new@example\.test/);

  // Desktop Secret Service with ~/.gemini/antigravity-unified-session present
  await writeFile(join(home, ".gemini", "antigravity-unified-session"), "1");
  const secretCalls = [];
  const keyringRes = await readLinuxAgySignIn(
    {
      env: { HOME: home, DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus" },
      exec: async (_file, args) => {
        secretCalls.push(args);
        if (args.includes("antigravity-unified")) return { code: 0, stdout: "" };
        return { code: 0, stdout: secretToolItem("linux-fallback@example.test") };
      },
    },
    {
      readFile: async (p, enc) =>
        p === "/proc/sys/kernel/osrelease"
          ? "6.1-fixture"
          : (await import("node:fs/promises")).readFile(p, enc),
      exists: async () => false,
      stat: (p) => import("node:fs/promises").then((fs) => fs.stat(p)),
      homedir: () => home,
    },
  );
  assert.match(keyringRes.raw ?? "", /linux-fallback@example\.test/);
  assert.deepEqual(
    secretCalls.map((a) => a.at(-1)),
    ["antigravity-unified", "antigravity"],
  );
});

test("P01: agy-cli Turn holds split N-hour third-party usage limit banner and classifies it as quota reached", async () => {
  const { quotaReached, Turn } = await loadPatchedVendor("agy-cli/index.mjs", [
    "quotaReached",
    "Turn",
  ]);
  const banner = "⚠ 5-hour third-party usage limit reached. Resets in 4h46m34s.";
  assert.equal(quotaReached(banner), true);
  assert.equal(quotaReached("normal answer"), false);

  const turn = new Turn({}, []);
  const emitted = [];
  turn.emitText = (chunk) => {
    if (chunk) emitted.push(chunk);
  };
  for (const piece of ["⚠ 5-hour ", "third-party usage ", "limit reached. Resets in 4h46m34s."]) {
    turn.pushText(piece);
  }
  assert.equal(emitted.join(""), "");
  assert.ok(turn.quotaEnding(turn.heldText) >= 0);
});
