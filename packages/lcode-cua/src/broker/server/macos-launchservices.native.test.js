import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { launchManagedMacHelper } from "./macos-managed-launch.js";
import { HELPER_CONTROL_PROTOCOL } from "../../contracts/broker-helper-constants.js";

const exec = promisify(execFile);

test(
  "Launch Services returns the same PID as the kernel on a real app connection",
  {
    skip: process.platform !== "darwin",
  },
  async (t) => {
    const root = await realpath(await mkdtemp("/tmp/lcode-ls-test-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const appPath = join(root, "Test Helper.app");
    const bin = join(appPath, "Contents/MacOS");
    const executablePath = join(bin, "probe");
    const bundleId = "dev.lcode.tests.launchservices";
    await mkdir(bin, { recursive: true });
    await writeFile(
      join(appPath, "Contents/Info.plist"),
      `<plist version="1.0"><dict>
    <key>CFBundleIdentifier</key><string>${bundleId}</string>
    <key>CFBundleExecutable</key><string>probe</string>
    <key>CFBundlePackageType</key><string>APPL</string><key>LSUIElement</key><true/>
    </dict></plist>`,
    );
    const source = join(root, "probe.c");
    await writeFile(
      source,
      `#include <sys/socket.h>
    #include <sys/un.h>
    #include <unistd.h>
    #include <stdio.h>
    #include <string.h>
    int main(int argc, char **argv) {
      if (argc < 3) return 1;
      struct sockaddr_un addr = {.sun_family = AF_UNIX};
      strlcpy(addr.sun_path, argv[argc-1], sizeof(addr.sun_path));
      int fd = socket(AF_UNIX, SOCK_STREAM, 0);
      if (connect(fd, (struct sockaddr*)&addr, sizeof(addr)) < 0) return 2;
      dprintf(fd, "{\\"protocol\\":\\"${HELPER_CONTROL_PROTOCOL}\\",\\"type\\":\\"bootstrap_request\\",\\"pid\\":%d,\\"nonce\\":\\"native-fixture\\"}\\n", getpid());
      char buf[2048];
      if (read(fd, buf, sizeof(buf)) <= 0) return 3;
      close(fd);
      return 0;
    }`,
    );
    await exec("/usr/bin/xcrun", ["clang", source, "-o", executablePath]);
    await exec("/usr/bin/codesign", ["--force", "--sign", "-", appPath]);
    const launched = await launchManagedMacHelper({
      identity: { bundleId, executablePath, appPath },
      credential: { generation: 0, capability: "fixture-only" },
      args: [],
      timeoutMs: 15000,
    });
    assert.ok(launched.pid > 0);
  },
);
