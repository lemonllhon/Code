import assert from "node:assert/strict";
import test from "node:test";
import { requestRemoteManifest } from "./remoteManifestRequest.js";
import { fetchRemoteAssetManifestRefFromCdn } from "./remoteAssetCache.js";
import { fetchRemoteDownloadManifest } from "./remoteAssetInstaller.js";

const candidates = [
  "https://fixture.invalid/manifest.json",
  "https://fallback.invalid/manifest.json",
];
const read = async (response: Response) => JSON.parse(await response.text());
const quiet = { log() {}, logWarn() {} };

test("manifest retries transient responses and releases their bodies", async () => {
  let calls = 0;
  let canceled = false;
  const result = await requestRemoteManifest({
    candidates,
    read,
    loggers: quiet,
    network: {
      fetch: async () =>
        ++calls === 1
          ? new Response(
              new ReadableStream({
                cancel() {
                  canceled = true;
                },
              }),
              { status: 503 },
            )
          : Response.json({ ok: true }),
    },
  });
  assert.deepEqual(result?.manifest, { ok: true });
  assert.equal(calls, 2);
  assert.equal(canceled, true);
});

test("manifest skips 404 and does not retry authentication or validation errors", async () => {
  const urls: string[] = [];
  const result = await requestRemoteManifest({
    candidates,
    read,
    loggers: quiet,
    network: {
      fetch: async (input) => {
        urls.push(String(input));
        return urls.length === 1
          ? new Response(null, { status: 404 })
          : Response.json({ ok: true });
      },
    },
  });
  assert.equal(result?.url, candidates[1]);
  assert.deepEqual(urls, candidates);
  let calls = 0;
  await assert.rejects(
    requestRemoteManifest({
      candidates: [candidates[0]!],
      read,
      loggers: quiet,
      network: {
        fetch: async () => {
          calls++;
          return new Response(null, { status: 401 });
        },
      },
    }),
    /HTTP 401/,
  );
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(
    requestRemoteManifest({
      candidates,
      read,
      loggers: quiet,
      network: {
        fetch: async () => {
          calls++;
          return new Response("invalid");
        },
      },
    }),
    SyntaxError,
  );
  assert.equal(calls, 1);
});

test("manifest deadlines bound both pending headers and body, preserving safe stage diagnostics", async () => {
  for (const stage of ["headers", "body"] as const) {
    let calls = 0;
    const logs: string[] = [];
    await assert.rejects(
      requestRemoteManifest({
        candidates: [candidates[0]!],
        requestTimeoutMs: 15,
        read,
        loggers: {
          log: (...args) => logs.push(args.join(" ")),
          logWarn: (...args) => logs.push(args.join(" ")),
        },
        network: {
          fetch: async () => {
            calls++;
            if (stage === "headers") return new Promise<Response>(() => {});
            return new Response(
              new ReadableStream({
                start(controller) {
                  controller.enqueue(new TextEncoder().encode("{"));
                },
              }),
            );
          },
        },
      }),
      /timeout/i,
    );
    assert.equal(calls, 2);
    assert.match(logs.join("\n"), new RegExp(`stage=${stage}`));
    assert.doesNotMatch(logs.join("\n"), /fixture\.invalid/);
  }
});

test("network resets retry and total budget stops further dispatch", async () => {
  let calls = 0;
  const result = await requestRemoteManifest({
    candidates,
    read,
    loggers: quiet,
    network: {
      fetch: async () => {
        if (++calls === 1) throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
        return Response.json({ ok: true });
      },
    },
  });
  assert.equal(result?.url, candidates[0]);
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(
    requestRemoteManifest({
      candidates,
      read,
      loggers: quiet,
      totalTimeoutMs: 20,
      network: {
        fetch: async () => {
          calls++;
          return new Promise<Response>(() => {});
        },
      },
    }),
    /timeout/i,
  );
  assert.equal(calls, 1);
});

test("both installers share bounded retries, single-flight and failed task eviction", async () => {
  const manifest = {
    schemaVersion: 1,
    appVersion: "9.8.7",
    platformArch: "linux-x64",
    components: [
      {
        id: "server-bundle",
        version: "fixture",
        sha256: "a".repeat(64),
        artifactPath: "server.tar.gz",
        mount: "server",
      },
    ],
  };
  for (const mode of ["local-upload", "remote-download"] as const) {
    let calls = 0;
    let failing = true;
    const options = {
      version: manifest.appVersion,
      platformArch: manifest.platformArch,
      remoteCdnBaseUrl: `https://${mode}.invalid/api/v1/releases/download/v9.8.7`,
      remoteCacheDir: `fixture-cache-${mode}`,
      remoteAssetNetwork: {
        fetch: async () => {
          calls++;
          await new Promise((resolve) => setTimeout(resolve, 5));
          return failing ? new Response(null, { status: 503 }) : Response.json(manifest);
        },
      },
    };
    const run = () =>
      mode === "local-upload"
        ? fetchRemoteAssetManifestRefFromCdn(options, quiet)
        : fetchRemoteDownloadManifest(options, quiet);
    const failed = await Promise.allSettled([run(), run()]);
    assert.ok(failed.every((result) => result.status === "rejected"));
    assert.equal(calls, 2);
    failing = false;
    const recovered = await run();
    assert.deepEqual(recovered?.manifest, manifest);
    assert.equal(calls, 3);
  }
});
