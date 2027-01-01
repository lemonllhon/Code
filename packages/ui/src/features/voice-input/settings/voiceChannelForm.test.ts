import assert from "node:assert/strict";
import { it } from "node:test";
import { buildVoiceChannelFromDraft } from "../model/voiceInputChannelBuilder.js";
import {
  getChannelRecipientLabel,
  sanitizePersistedVoiceConfig,
} from "../model/voiceInputDefaults.js";
import type { VoiceChannelConfig } from "../model/voiceInputTypes.js";
import {
  editFunAsrUrl,
  validateAndBuildVoiceChannelDraft,
  type VoiceChannelFormValues,
} from "./voiceChannelForm.js";

const url = "wss://voice.example.test/asr";
const saved: VoiceChannelConfig = {
  id: "test",
  name: "Office",
  kind: "funasr",
  enabled: true,
  allowAsFallback: true,
  remoteConsentAccepted: true,
  configRevision: 3,
  funasr: { url, credentialConfigured: true, credentialVersion: 2 },
  probe: { status: "passed", testedRevision: 3 },
};
const form: VoiceChannelFormValues = {
  ...saved,
  funasr: { url, token: "" },
  localModelId: "",
  aiMode: "standalone",
  providerId: "",
  apiBaseUrl: "https://example.test",
  apiKey: "separate-ai-key",
  transcriptionModel: "test",
};
function submit(funasr: VoiceChannelFormValues["funasr"]) {
  return validateAndBuildVoiceChannelDraft({ ...form, funasr }, saved, (id) => id);
}

it("separates a pasted WSS token once and invalidates the old probe without leaking the token", () => {
  const fields = editFunAsrUrl(url + "?token=sample%2B%252F%3D", form.funasr);
  assert.equal(fields.url, url);
  assert.equal(fields.token, "sample+%2F=");
  const { draft } = submit(fields);
  assert.ok(draft);
  assert.equal(draft.pendingApiKey, fields.token);
  const updated = buildVoiceChannelFromDraft(draft, saved);
  assert.equal(updated.probe.status, "untested");
  assert.equal(updated.configRevision, 4);
  assert.equal(getChannelRecipientLabel(updated), url);
  assert.doesNotMatch(JSON.stringify(updated), /sample|separate-ai-key/);
});

it("accepts a Markdown-escaped WSS scheme and preserves literal and encoded plus signs", () => {
  const fields = editFunAsrUrl("wss\\://voice.example.test/asr?token=+sample%2B+", form.funasr);
  assert.equal(fields.url, url);
  assert.equal(submit(fields).draft?.pendingApiKey, "+sample++");
  assert.equal(editFunAsrUrl(url + "?token=a+b", form.funasr).token, "a+b");
});

it("rejects unsafe pasted links without echoing credentials or silently dropping invalid queries", () => {
  for (const raw of [
    url + "?token=",
    url + "?token=%20",
    url + "?token=sample&token=other",
    url + "?key=sample",
    url + "?token=sample&other=a",
    url + "?token=sample#",
    url + "#sample",
    url + "?token=sample%0Avalue",
    url + "?token=sample%zz",
    "wss://u:sample@voice.example.test/asr",
    "ws://127.0.0.1?token=sample",
    "https://voice.example.test/asr?token=sample",
  ]) {
    const fields = editFunAsrUrl(raw, { url, token: "previous" });
    assert.doesNotMatch(JSON.stringify(fields), /sample|previous/);
    assert.ok(submit(fields).errors?.url);
  }
  assert.ok(submit({ url: "ws://127.0.0.1", token: "sample" }).errors?.url);
  assert.ok(submit({ url: "ws://127.0.0.1", token: "" }).draft);
});

it("keeps saved same-address metadata on rename, clears explicitly, and forgets drafts on target change", () => {
  const { draft } = submit(form.funasr);
  assert.ok(draft);
  assert.equal(draft.pendingApiKey, undefined);
  const renamed = buildVoiceChannelFromDraft({ ...draft, name: "New" }, saved);
  assert.deepEqual(renamed.funasr, saved.funasr);
  assert.deepEqual(renamed.probe, saved.probe);
  const removed = submit({ url, token: "", clear: true }).draft;
  assert.ok(removed);
  assert.equal(removed.pendingApiKey, undefined);
  const cleared = buildVoiceChannelFromDraft(removed, saved);
  assert.equal(cleared.funasr?.credentialConfigured, false);
  assert.equal(cleared.probe.status, "untested");
  const moved = submit(editFunAsrUrl(url + "/new", { url, token: "previous" })).draft;
  assert.ok(moved);
  assert.equal(moved.pendingApiKey, undefined);
  assert.equal(moved.funasr?.credentialConfigured, false);
  assert.equal(moved.funasr?.credentialVersion, 0);
});

it("retains existing credentials for equivalent root URLs with legacy metadata omitted", () => {
  const base = "wss://voice.example.test";
  const existing = { ...saved, funasr: { ...saved.funasr, url: base + "/" } };
  const updated = buildVoiceChannelFromDraft({ ...saved, funasr: { url: base } }, existing);
  assert.equal(updated.funasr?.credentialConfigured, true);
  assert.equal(updated.funasr?.credentialVersion, 2);
  assert.equal(updated.configRevision, saved.configRevision);
  assert.equal(updated.probe.status, "passed");
});

it("isolates a FunASR token when switching the form to an AI provider or a local model", () => {
  const fields = { ...form, funasr: { url, token: "sample" } };
  for (const kind of ["aiProvider", "local"] as const) {
    const { draft } = validateAndBuildVoiceChannelDraft({ ...fields, kind }, saved, (id) => id);
    assert.ok(draft);
    assert.equal(draft.funasr, undefined);
    assert.equal(draft.pendingApiKey, kind === "aiProvider" ? form.apiKey : undefined);
    assert.doesNotMatch(JSON.stringify(draft), /sample/);
  }
});

it("drops untrusted query-bearing channels and unknown credential fields from cached metadata", () => {
  const unsafe = { ...saved, funasr: { url: url + "?token=sample" } };
  const sanitized = sanitizePersistedVoiceConfig({
    channels: [unsafe, { ...saved, funasr: { ...saved.funasr, token: "sample" } }],
  });
  assert.equal(sanitized.channels.length, 1);
  assert.deepEqual(sanitized.channels[0]?.funasr, saved.funasr);
  assert.doesNotMatch(getChannelRecipientLabel(unsafe), /sample/);
  assert.doesNotMatch(JSON.stringify(sanitized), /sample/);
});
