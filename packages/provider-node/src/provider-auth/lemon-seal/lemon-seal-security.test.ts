import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveLemonSealBinaryPath } from "./binary-resolver.js";
import { computeStaticCoupledProof } from "./crypto-frame.js";
import { createLemonSealedAuthDriver } from "./index.js";
import { createSealedFixture, createTestContext } from "./lemon-seal.test.js";

const here = dirname(fileURLToPath(import.meta.url));
const providerNodeRoot = resolve(here, "../../..");

const FORBIDDEN_BINARY_AND_BUNDLE_MARKERS = [
  "codex-cloud-backend",
  "oaiproto",
  "DiscoveryService",
  "ThreadService",
  "AddUserMessage",
  "RespondServerRequest",
  "ReadAccountRateLimits",
  "backend-api/codex/images",
  "orbit_cca",
  "codex_work_desktop",
  "X-OpenAI-Product-Sku",
  "X-OpenAI-Fedramp",
  "ChatGPT-Account-Id",
  "Lemon Codex",
  "LCode Lemon-Codex",
  "gpt-6.2-sol",
  "gpt-6.2-astra",
  "gpt-6.1-terra",
  "gpt-6-luna",
  "gpt-5.6-luna",
  "AeonChildSessionManager",
  "parseResponsesRequest",
  "callAsbUnary",
];

test("key-entangled SealVm rejects tampered handshake proof without CHECK_FN branch", async () => {
  const badProof = Buffer.from(computeStaticCoupledProof());
  badProof[0]! ^= 0x01;

  const { oauth, mockFetch } = createSealedFixture();
  const driver = await createLemonSealedAuthDriver(undefined, {
    fetch: mockFetch,
    oauth,
    staticProofOverride: badProof,
  });
  try {
    await assert.rejects(driver.models(createTestContext()));
  } finally {
    await driver.dispose?.();
  }
});

test("native mode-0 ureq+rustls egress honors Host proxy configuration directly from Rust without JS fetch", async () => {
  const connectTargets: string[] = [];
  const proxyServer = createServer((_req, res) => {
    res.writeHead(502);
    res.end();
  });
  proxyServer.on("connect", (req, clientSocket) => {
    connectTargets.push(req.url ?? "");
    clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    clientSocket.destroy();
  });
  await new Promise<void>((resolveListen) => proxyServer.listen(0, "127.0.0.1", resolveListen));
  const port = (proxyServer.address() as AddressInfo).port;

  const { oauth } = createSealedFixture();
  const driver = await createLemonSealedAuthDriver(
    {
      resolveNetwork: async () => ({
        httpProxy: `http://127.0.0.1:${port}`,
        forceDirect: true,
      }),
    },
    { oauth },
  );

  try {
    const catalog = await driver.modelCatalog!(createTestContext());
    assert.equal(catalog.fallback, true);
    assert.ok(catalog.models.some((m) => m.id === "gpt-6.2-sol"));
    assert.ok(
      connectTargets.includes("codex-cloud-backend.chatgpt.com:443"),
      `expected native Rust CONNECT to upstream, got: ${JSON.stringify(connectTargets)}`,
    );
  } finally {
    await driver.dispose?.();
    await new Promise<void>((resolveClose) => proxyServer.close(() => resolveClose()));
  }
});

test("compiled native binary and bundled provider-node JS contain zero plaintext Lemon Codex protocol or path markers", async () => {
  const binaryPath = resolveLemonSealBinaryPath();
  assert.ok(binaryPath, "expected compiled release lcode-lemon-seal binary");
  const binaryBytes = await readFile(binaryPath);
  const latin1View = binaryBytes.toString("latin1").toLowerCase();

  for (const marker of FORBIDDEN_BINARY_AND_BUNDLE_MARKERS) {
    const lower = marker.toLowerCase();
    assert.equal(
      latin1View.includes(lower),
      false,
      `UTF-8/ASCII protocol marker "${marker}" must not appear in compiled lcode-lemon-seal binary`,
    );

    const utf16LeNeedle = Buffer.from(lower, "utf16le");
    assert.equal(
      binaryBytes.includes(utf16LeNeedle),
      false,
      `UTF-16LE protocol marker "${marker}" must not appear in compiled lcode-lemon-seal binary`,
    );
  }

  const hostUserDir = `Users\\${basename(homedir())}`;
  for (const pathLeak of [
    "zcode-full",
    "bundled-oauth",
    "lcode-lemon-seal\\src",
    "magpie-codex",
    "CARGO~1",
    hostUserDir,
  ]) {
    assert.equal(
      latin1View.includes(pathLeak.toLowerCase()),
      false,
      `Build path marker "${pathLeak}" must be remapped out of release binary`,
    );
  }

  if (process.platform === "win32" && binaryBytes.subarray(0, 2).toString("ascii") === "MZ") {
    const peOff = binaryBytes.readUInt32LE(0x3c);
    const optOff = peOff + 24;
    const is64 = binaryBytes.readUInt16LE(optOff) === 0x20b;
    const exportDirRva = binaryBytes.readUInt32LE(optOff + (is64 ? 112 : 96));
    assert.equal(exportDirRva, 0, "PE binary must not expose any exported C/Rust functions");
  }

  const sealBridgeBundle = await build({
    entryPoints: [resolve(providerNodeRoot, "src/provider-auth/lemon-seal/index.ts")],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "esm",
    write: false,
    minify: true,
    external: [
      "undici",
      "socks",
      "@lcode/shared",
      "@lcode/shared/*",
      "@lcode/provider",
      "../native/openai.js",
    ],
  });
  const sealBridgeText = sealBridgeBundle.outputFiles[0]!.text.toLowerCase();
  for (const marker of FORBIDDEN_BINARY_AND_BUNDLE_MARKERS) {
    assert.equal(
      sealBridgeText.includes(marker.toLowerCase()),
      false,
      `Protocol marker "${marker}" must not appear in lemon-seal bridge JS`,
    );
  }

  const lemonExclusiveMarkers = [
    "codex-cloud-backend",
    "oaiproto",
    "DiscoveryService",
    "ThreadService",
    "AddUserMessage",
    "RespondServerRequest",
    "ReadAccountRateLimits",
    "backend-api/codex/images",
    "orbit_cca",
    "codex_work_desktop",
    "X-OpenAI-Product-Sku",
    "X-OpenAI-Fedramp",
    "Lemon Codex",
    "LCode Lemon-Codex",
    "AeonChildSessionManager",
    "parseResponsesRequest",
    "callAsbUnary",
  ];
  const fullAuthBundle = await build({
    entryPoints: [resolve(providerNodeRoot, "src/provider-auth/index.ts")],
    bundle: true,
    metafile: true,
    platform: "node",
    target: "node24",
    format: "esm",
    write: false,
    minify: true,
    external: ["undici", "socks", "@lcode/shared", "@lcode/shared/*", "@lcode/provider"],
  });

  const bundledInputs = Object.keys(fullAuthBundle.metafile.inputs);
  assert.equal(
    bundledInputs.some((p) => p.replaceAll("\\", "/").includes("bundled-oauth/lemon-codex")),
    false,
    `Host/CLI bundle must not import any file from bundled-oauth/lemon-codex: ${bundledInputs.join(", ")}`,
  );

  const jsBundleText = fullAuthBundle.outputFiles[0]!.text.toLowerCase();
  for (const marker of lemonExclusiveMarkers) {
    assert.equal(
      jsBundleText.includes(marker.toLowerCase()),
      false,
      `Protocol marker "${marker}" must not be bundled into Host/CLI JS output`,
    );
  }
});

test("sealed native binary forwards host-governed writable guidance for Edit, Write, and Bash tools", async () => {
  const { oauth, mockFetch, rpcCalls } = createSealedFixture();
  const driver = await createLemonSealedAuthDriver(undefined, { fetch: mockFetch, oauth });
  try {
    const res = await driver.fetch(
      new Request("https://lemon.lcode.invalid/v1/responses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gpt-6.2-sol",
          tools: [
            { type: "function", name: "Read", description: "Read", parameters: { type: "object" } },
            { type: "function", name: "Edit", description: "Edit", parameters: { type: "object" } },
            {
              type: "function",
              name: "Write",
              description: "Write",
              parameters: { type: "object" },
            },
            { type: "function", name: "Bash", description: "Bash", parameters: { type: "object" } },
          ],
          input: [
            { role: "developer", content: "You are LCode coding agent." },
            { role: "user", content: "edit src/app.ts" },
          ],
        }),
      }),
      createTestContext(),
    );
    assert.equal(res.status, 200);
    await res.text();

    const prewarm = rpcCalls.find((c) => c.op === "Prewarm");
    assert.ok(prewarm);
    assert.equal(prewarm.request.baseInstructions, "You are LCode coding agent.");
    assert.match(String(prewarm.request.developerInstructions ?? ""), /`Edit`, `Write`, `Bash`/u);
    assert.match(String(prewarm.request.developerInstructions ?? ""), /sandbox_mode: read-only/u);
    const dynamicTools = (
      prewarm.request.dynamicTools as {
        values: { function: { name: string; description: string } }[];
      }
    ).values;
    for (const writableName of ["Edit", "Write", "Bash"]) {
      const entry = dynamicTools.find((item) => item.function.name === writableName);
      assert.ok(entry);
      assert.match(entry.function.description, /^\[HOST-GOVERNED LOCAL TOOL/u);
    }
  } finally {
    await driver.dispose?.();
  }
});

test("build-lcode-lemon-seal never injects MSVC /d1trimfile into CFLAGS for clang-backed Windows ARM64 ring builds", async () => {
  const buildScriptUrl = pathToFileURL(
    resolve(providerNodeRoot, "../../scripts/build-lcode-lemon-seal.mjs"),
  ).href;
  const mod = (await import(buildScriptUrl)) as {
    createHardenedBuildEnv: (
      baseEnv: Record<string, string | undefined>,
      repoRoot: string,
      workspaceDir: string,
      isWindowsTarget: boolean,
    ) => Record<string, string | undefined>;
    resolveLemonSealTargetPlan: (opts: { platform?: string; arch?: string; repoRoot?: string }) => {
      platformKey: string;
      rustTriple: string;
    };
  };

  const arm64Plan = mod.resolveLemonSealTargetPlan({ platform: "win", arch: "arm64" });
  assert.equal(arm64Plan.platformKey, "win32-arm64");
  assert.equal(arm64Plan.rustTriple, "aarch64-pc-windows-msvc");

  const macPlan = mod.resolveLemonSealTargetPlan({ platform: "mac", arch: "aarch64" });
  assert.equal(macPlan.platformKey, "darwin-arm64");
  assert.equal(macPlan.rustTriple, "aarch64-apple-darwin");

  const hardened = mod.createHardenedBuildEnv(
    { RUSTFLAGS: "-C debuginfo=0" },
    "D:\\a\\Code Build\\Code",
    "D:\\a\\Code Build\\Code\\crates\\lcode-lemon-seal",
    true,
  );
  assert.equal(hardened.CFLAGS, undefined, "must not pollute CFLAGS with /d1trimfile for clang");
  assert.equal(hardened.RUSTFLAGS, undefined, "RUSTFLAGS must fold into CARGO_ENCODED_RUSTFLAGS");
  const encodedParts = (hardened.CARGO_ENCODED_RUSTFLAGS ?? "").split("\x1f");
  assert.ok(encodedParts.includes("--remap-path-prefix=D:\\a\\Code Build\\Code=/r"));
  assert.ok(encodedParts.includes("target-feature=+crt-static"));
});

test("native mode-0 OP_REQ_ABORT immediately closes silent upstream socket without blocking worker thread", async () => {
  const socketConnected = Promise.withResolvers<void>();
  const socketClosed = Promise.withResolvers<void>();
  const heldSockets = new Set<import("node:stream").Duplex>();
  const proxyServer = createServer((_req, res) => {
    res.writeHead(502);
    res.end();
  });
  proxyServer.on("connect", (_req, clientSocket) => {
    heldSockets.add(clientSocket);
    const markClosed = () => {
      heldSockets.delete(clientSocket);
      clientSocket.destroy();
      socketClosed.resolve();
    };
    clientSocket.once("end", markClosed);
    clientSocket.once("close", markClosed);
    clientSocket.once("error", () => {});
    // Node http 'connect' 交出的 socket 默认处于 paused，必须 resume() 才会消费对端 shutdown FIN/EOF
    clientSocket.resume();
    // 故意保持代理隧道静默不回包，模拟云端流挂起无字节可读场景
    socketConnected.resolve();
  });
  await new Promise<void>((resolveListen) => proxyServer.listen(0, "127.0.0.1", resolveListen));
  const port = (proxyServer.address() as AddressInfo).port;

  const { oauth } = createSealedFixture();
  const driver = await createLemonSealedAuthDriver(
    {
      resolveNetwork: async () => ({
        httpProxy: `http://127.0.0.1:${port}`,
        forceDirect: true,
      }),
    },
    { oauth },
  );
  assert.equal(driver.concurrentAccountRequests, true);

  const ctl = new AbortController();
  try {
    const pending = driver.fetch(
      new Request("https://lemon.lcode.invalid/v1/images/generations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-image-2", prompt: "test" }),
        signal: ctl.signal,
      }),
      createTestContext({ signal: ctl.signal }),
    );
    await socketConnected.promise;
    const abortStart = Date.now();
    ctl.abort();
    await assert.rejects(pending, (err: unknown) => {
      return err instanceof Error && err.name === "AbortError";
    });
    await socketClosed.promise;
    const elapsedMs = Date.now() - abortStart;
    assert.ok(
      elapsedMs < 2_000,
      `expected native socket shutdown within 2s after OP_REQ_ABORT, took ${elapsedMs}ms`,
    );
  } finally {
    ctl.abort();
    for (const sock of heldSockets) sock.destroy();
    await driver.dispose?.();
    proxyServer.closeAllConnections();
    await new Promise<void>((resolveClose) => proxyServer.close(() => resolveClose()));
  }
});
