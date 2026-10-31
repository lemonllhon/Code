import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";
import { createSettingService } from "./settingService.js";

test("global masking switch and independent context/privacy patches share the existing write queue", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-global-policy-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    const target = resolve(dir);
    assert.ok(
      target.startsWith(resolve(tmpdir()) + sep) && target.includes("lcode-global-policy-"),
    );
    await rm(target, { recursive: true, force: true });
  });
  const service = createSettingService();
  assert.notEqual((await service.get()).privacyProtectionEnabled, true);
  await Promise.all([
    service.update({
      providerExecutionPolicy: { context: { mode: "custom", targetTokens: 96000 } },
    }),
    service.update({ providerExecutionPolicy: { privacy: { emails: true, words: ["fixture"] } } }),
    service.update({ privacyProtectionEnabled: true }),
  ]);
  const recovered = await createSettingService().get();
  assert.equal(recovered.privacyProtectionEnabled, true);
  assert.equal(recovered.providerExecutionPolicy?.context?.targetTokens, 96000);
  assert.deepEqual(recovered.providerExecutionPolicy?.privacy, {
    emails: true,
    words: ["fixture"],
  });
  await service.update({ providerExecutionPolicy: { context: { enabled: false } } });
  assert.equal((await service.get()).providerExecutionPolicy?.context?.targetTokens, 96000);
  await assert.rejects(
    service.update({ providerExecutionPolicy: { context: { targetTokens: 0 } } }),
  );
  assert.equal((await service.get()).providerExecutionPolicy?.context?.targetTokens, 96000);
});

test("provider overrides merge by provider and restore without touching the global groups", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "lcode-provider-policy-"));
  const previous = process.env.LCODE_DESKTOP_HOME_DIR;
  process.env.LCODE_DESKTOP_HOME_DIR = dir;
  t.after(async () => {
    if (previous === undefined) delete process.env.LCODE_DESKTOP_HOME_DIR;
    else process.env.LCODE_DESKTOP_HOME_DIR = previous;
    const target = resolve(dir);
    assert.ok(
      target.startsWith(resolve(tmpdir()) + sep) && target.includes("lcode-provider-policy-"),
    );
    await rm(target, { recursive: true, force: true });
  });
  const service = createSettingService();
  await service.update({
    providerExecutionPolicy: { context: { mode: "custom", targetTokens: 96000 } },
  });
  await Promise.all([
    service.update({
      providerExecutionPolicy: {
        providers: { "provider-a": { context: { mode: "custom", targetTokens: 64000 } } },
      },
    }),
    service.update({
      providerExecutionPolicy: { providers: { "provider-b": { privacy: { emails: true } } } },
    }),
  ]);
  const recovered = await createSettingService().get();
  assert.equal(recovered.providerExecutionPolicy?.context?.targetTokens, 96000);
  assert.equal(
    recovered.providerExecutionPolicy?.providers?.["provider-a"]?.context?.targetTokens,
    64000,
  );
  assert.equal(recovered.providerExecutionPolicy?.providers?.["provider-b"]?.privacy?.emails, true);

  await service.update({
    providerExecutionPolicy: { providers: { "provider-a": { privacy: { phones: true } } } },
  });
  const merged = (await service.get()).providerExecutionPolicy;
  assert.equal(merged?.providers?.["provider-a"]?.context, undefined);
  assert.equal(merged?.providers?.["provider-a"]?.privacy?.phones, true);
  assert.equal(merged?.providers?.["provider-b"]?.privacy?.emails, true);

  await service.update({ providerExecutionPolicy: { providers: { "provider-a": {} } } });
  const restored = (await service.get()).providerExecutionPolicy;
  assert.equal(restored?.providers?.["provider-a"], undefined);
  assert.equal(restored?.providers?.["provider-b"]?.privacy?.emails, true);
  assert.equal(restored?.context?.targetTokens, 96000);
});
