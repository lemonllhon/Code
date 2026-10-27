import assert from "node:assert/strict";
import test from "node:test";
import { once } from "node:events";
import { createSecureServer, type ServerHttp2Stream } from "node:http2";
import { createRequire } from "node:module";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createProviderNetworkObservation,
  createProviderNetworkTransport,
  type ProviderNetworkMilestone,
} from "./network.js";

test("H2 multiplexed requests each report their own real send without changing payloads", async () => {
  const forge = createRequire(new URL("../../services/package.json", import.meta.url))(
    "node-forge",
  );
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const name = [{ name: "commonName", value: "Timing Fixture" }];
  cert.setSubject(name);
  cert.setIssuer(name);
  cert.setExtensions([
    { name: "basicConstraints", cA: true },
    { name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }] },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  const directory = await mkdtemp(join(tmpdir(), "lcode-timing-h2-"));
  const caCertPath = join(directory, "ca.pem");
  await writeFile(caCertPath, forge.pki.certificateToPem(cert));
  const server = createSecureServer({
    cert: forge.pki.certificateToPem(cert),
    key: forge.pki.privateKeyToPem(keys.privateKey),
  });
  const bodies: string[] = [];
  server.on("stream", (stream: ServerHttp2Stream) => {
    let body = "";
    stream.on("data", (chunk) => {
      body += chunk;
    });
    stream.on("end", () => {
      bodies.push(body);
      stream.respond({ ":status": 200 });
      stream.end("ok");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const transport = createProviderNetworkTransport(async () => ({
    caCertPath,
    http2: "negotiate",
  }));
  const events: ProviderNetworkMilestone[][] = [[], []];
  const scopes = events.map((record, i) =>
    createProviderNetworkObservation(`h2-fixture-${i}`, (event) => record.push(event)),
  );
  try {
    await Promise.all(
      scopes.map((scope, i) =>
        scope.run(async () => {
          assert.equal(
            await (
              await transport.fetch(`https://127.0.0.1:${address.port}`, {
                method: "POST",
                body: `fixture-${i}`,
                headers: { "x-request-id": `h2-fixture-${i}` },
              })
            ).text(),
            "ok",
          );
        }),
      ),
    );
    assert.deepEqual(bodies.sort(), ["fixture-0", "fixture-1"]);
    for (const record of events)
      assert.deepEqual(record, ["network_prepare", "transport_dispatch", "http_send"]);
  } finally {
    scopes.forEach((scope) => scope.finish());
    await transport.disposeAndWait();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await unlink(caCertPath);
    await rmdir(directory);
  }
});
