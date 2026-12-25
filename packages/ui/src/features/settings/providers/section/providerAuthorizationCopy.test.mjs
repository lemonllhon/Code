import assert from "node:assert/strict";
import test from "node:test";
import { createAuthDriver } from "../../../../../../provider-node/src/index.ts";
import { PROVIDER_AUTH_CHANNELS } from "../../../../../../services/src/domains/providers/model-provider/providerAccountStoreSchema.ts";
import zhCN from "../../../../shared/i18n/locales/zh-CN.ts";
import enUS from "../../../../shared/i18n/locales/en-US.ts";
import {
  extractAuthorizationDeviceCode,
  localizeAuthorizationChannel,
  localizeAuthorizationInstructions,
} from "./providerAuthorizationCopy.ts";

const intl = (messages) => ({
  formatMessage({ id }, values) {
    return (messages[id] ?? id).replace(/\{(\w+)\}/gu, (whole, key) =>
      String(values?.[key] ?? whole),
    );
  },
});
const chinese = /[\u3400-\u9fff]/u;

test("Antigravity CLI copy uses the renamed channel and preserves real agy method contracts", () => {
  const channel = {
    id: "antigravity-cli",
    name: "Antigravity CLI",
    methods: [
      { id: "0", label: "Import current agy sign-in", kind: "local", type: "oauth" },
      { id: "1", label: "Sign in to agy with Google", kind: "browser", type: "oauth" },
      { id: "2", label: "Add another Google account", kind: "browser", type: "oauth" },
    ],
  };
  const localized = localizeAuthorizationChannel(channel, "zh-CN", intl(zhCN));
  assert.equal(localized.id, "antigravity-cli");
  assert.equal(localized.name, "Antigravity CLI");
  assert.deepEqual(
    localized.methods.map(({ id, kind, type }) => ({ id, kind, type })),
    channel.methods.map(({ id, kind, type }) => ({ id, kind, type })),
  );
  assert.deepEqual(
    localized.methods.map(({ label }) => label),
    ["读取当前 agy 登录态", "使用 Google 登录 agy", "添加另一个 Google 账号"],
  );
  for (const method of localized.methods)
    assert.match(method.description, /Antigravity CLI（agy）/u);
  assert.equal(localizeAuthorizationChannel(channel, "en-US", intl(enUS)), channel);
});

for (const id of ["bigmodel", "zai", "grok", "qoder", "qoder-cn", "trae-cn", "trae-global"])
  test(`${id} actual method labels distinguish the real authorization contracts`, async () => {
    const driver = await createAuthDriver(id);
    try {
      const source = { id, name: id, methods: await driver.methods() };
      const localized = localizeAuthorizationChannel(source, "zh-CN", intl(zhCN));
      if (["bigmodel", "zai"].includes(id))
        assert.match(
          source.methods.find((method) => method.id === "4").label,
          /team/i,
          "the canonical team ID must still refer to the upstream team method",
        );
      assert.equal(new Set(localized.methods.map((m) => m.label)).size, source.methods.length);
      if (id.startsWith("trae-")) {
        assert.match(localized.methods.find((method) => method.id === "0").label, /个人/);
        assert.match(localized.methods.find((method) => method.id === "1").label, /企业/);
        assert.deepEqual(
          localized.methods.map(({ id }) => id),
          ["0", "1"],
        );
      }
      for (const method of localized.methods) {
        const keys = method.fields?.map((f) => f.key) ?? [];
        if (keys.includes("pat")) {
          assert.match(method.label, /PAT/);
          assert.equal(method.kind, "credentials");
        }
        if (keys.includes("vpc")) assert.match(method.label, /VPC/);
        if (keys.includes("dedicated")) assert.match(method.label, /专属域/);
        if (id === "grok" && keys.includes("path")) {
          assert.match(source.methods.find((raw) => raw.id === method.id).label, /CPA/);
          assert.match(method.label, /CPA/);
          assert.doesNotMatch(method.label, /设备码/);
          assert.equal(method.kind, "credentials");
        }
        if (id === "grok") assert.match(method.description, /Grok Build CLI/);
        if (["bigmodel", "zai"].includes(id) && method.id === "4")
          assert.match(method.label, /团队/);
      }
    } finally {
      await driver.dispose?.();
    }
  });

test("Codex device method has distinct Chinese copy and preserves the displayed code", () => {
  const channel = {
    id: "codex",
    name: "Codex",
    methods: [
      { id: "browser", type: "oauth", kind: "browser", label: "Browser" },
      { id: "device", type: "oauth", kind: "browser", label: "Device" },
    ],
  };
  const result = localizeAuthorizationChannel(channel, "zh-CN", intl(zhCN));
  assert.notEqual(result.methods[0].label, result.methods[1].label);
  assert.match(
    localizeAuthorizationInstructions(
      "codex",
      channel.methods[1],
      "Enter code: ABCD-EFGH",
      "zh-CN",
      intl(zhCN),
    ),
    /ABCD-EFGH/,
  );
  assert.match(
    localizeAuthorizationInstructions(
      "codex",
      channel.methods[1],
      "Enter code: ABCD-EFGH",
      "zh-CN",
      intl(zhCN),
    ),
    chinese,
  );
});

test("all registered methods have Chinese copy without changing submission contracts", async () => {
  assert.equal(PROVIDER_AUTH_CHANNELS.length, 29);
  assert.equal(
    PROVIDER_AUTH_CHANNELS.some((channel) => channel.id === "antigravity"),
    false,
  );
  for (const source of PROVIDER_AUTH_CHANNELS) {
    const driver = await createAuthDriver(source.id);
    try {
      const channel = { ...source, methods: await driver.methods() };
      const localized = localizeAuthorizationChannel(channel, "zh-CN", intl(zhCN));
      assert.equal(localized.methods.length, channel.methods.length);
      for (const [index, method] of localized.methods.entries()) {
        const original = channel.methods[index];
        assert.match(method.label, chinese, `${source.id}/${method.id}`);
        if (original.description) assert.match(method.description, chinese);
        assert.equal(method.id, original.id);
        assert.equal(method.kind, original.kind);
        assert.equal(method.type, original.type);
        for (const [fieldIndex, field] of (method.fields ?? []).entries()) {
          const raw = original.fields[fieldIndex];
          assert.match(field.label, chinese);
          const { label: _label, placeholder: _placeholder, ...contract } = field;
          const { label: _rawLabel, placeholder: _rawPlaceholder, ...rawContract } = raw;
          // Qoder 的积分选项也有本地化文案，逐项核对中文标签及原有提交值。
          if (field.key === "qoderPaidCredits") {
            rawContract.options = raw.options.map((option) => ({
              ...option,
              label: option.value === "on" ? "允许此账号消耗 Qoder 积分" : "停止请求",
            }));
          }
          assert.deepEqual(contract, rawContract);
        }
      }
      assert.equal(localizeAuthorizationChannel(channel, "en-US", intl(enUS)), channel);
    } finally {
      await driver.dispose?.();
    }
  }
});

test("WorkBuddy descriptions distinguish browser storage from the external client", () => {
  const channel = localizeAuthorizationChannel(
    {
      id: "workbuddy-ai",
      name: "WorkBuddy AI",
      methods: [
        { id: "0", label: "browser", type: "oauth", kind: "browser" },
        { id: "1", label: "local", type: "oauth", kind: "local" },
      ],
    },
    "zh-CN",
    intl(zhCN),
  );
  assert.match(channel.methods[0].description, /无需安装/u);
  assert.match(channel.methods[1].description, /客户端.*保持登录/u);
  assert.match(channel.methods[1].description, /不会读取.*已保存/u);
});

test("device instructions preserve codes and unknown instruction formats", () => {
  const rows = [
    ["plugin-lemon-codex", "Enter code: ABCD-1234"],
    ["copilot", "Enter code: ABCD-1234"],
    ["factory", "Confirm the code ABCD-1234 on Factory's page"],
    ["cline", "Approve the sign-in in the browser — the code is ABCD-1234."],
    [
      "minimax-code",
      "Sign in to MiniMax Code in the browser and confirm the code ABCD-1234; this finishes by itself.",
    ],
    [
      "minimax-code-global",
      "Sign in to MiniMax Code (Global) in the browser and confirm the code ABCD-1234; this finishes by itself.",
    ],
  ];
  for (const [channel, instructions] of rows) {
    const localized = localizeAuthorizationInstructions(
      channel,
      undefined,
      instructions,
      "zh-CN",
      intl(zhCN),
    );
    assert.match(localized, chinese);
    assert.ok(localized.includes("ABCD-1234"));
    assert.equal(extractAuthorizationDeviceCode(channel, instructions), "ABCD-1234");
    assert.equal(
      localizeAuthorizationInstructions(channel, undefined, instructions, "en-US", intl(enUS)),
      instructions,
    );
  }
  assert.match(
    localizeAuthorizationInstructions(
      "antigravity-cli",
      undefined,
      "Open or copy the link to sign in with Google, then paste the authorization code (or callback URL) shown on the page.",
      "zh-CN",
      intl(zhCN),
    ),
    /复制授权链接.*Google/u,
  );
  assert.match(
    localizeAuthorizationInstructions(
      "kiro",
      undefined,
      "Complete AWS sign-in. If magpie runs on another computer, paste the complete address of the final localhost page back here.",
      "zh-CN",
      intl(zhCN),
    ),
    /localhost 回调地址/u,
  );
  assert.equal(
    localizeAuthorizationInstructions(
      "factory",
      undefined,
      "New dynamic step: CODE",
      "zh-CN",
      intl(zhCN),
    ),
    "New dynamic step: CODE",
  );
  const unknown = {
    id: "fixture",
    name: "Fixture",
    methods: [{ id: "custom", label: "Custom", type: "oauth" }],
  };
  assert.equal(localizeAuthorizationChannel(unknown, "zh-CN", intl(zhCN)), unknown);
  const local = {
    id: "1",
    label: "Client",
    kind: "local",
    type: "oauth",
    description: "客户端说明",
  };
  assert.ok(
    localizeAuthorizationInstructions(
      "commandcode-plan",
      local,
      "Uses the account in C:\\fixture\\auth.json.",
      "zh-CN",
      intl(zhCN),
    ).includes("C:\\fixture\\auth.json"),
  );
  assert.equal(
    localizeAuthorizationInstructions(
      "cursor",
      local,
      "New dynamic step: CODE",
      "zh-CN",
      intl(zhCN),
    ),
    "New dynamic step: CODE",
  );
});
