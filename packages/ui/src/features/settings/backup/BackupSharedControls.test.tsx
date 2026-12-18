import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { BackupSharedControls } from "./BackupSharedControls.js";

function makeBackupStub(proxy?: { mode: "default" | "direct" | "custom"; httpProxy?: string }) {
  return {
    busy: false,
    feedback: null,
    state: null,
    draft: {
      localEnabled: true,
      localDirectory: null,
      retention: { local: 10, oss: null, minio: null },
      ...(proxy ? { proxy } : {}),
      providers: {
        enabled: false,
        intervalMinutes: 60,
        selection: null,
        locations: [],
      },
    },
    setDraft: () => undefined,
    save: async () => undefined,
    resetPolicy: async () => undefined,
    exportKit: async () => undefined,
    importKit: async () => undefined,
  } as unknown as Parameters<typeof BackupSharedControls>[0]["backup"];
}

test("BackupSharedControls hides custom proxy input in default mode and shows it in custom mode", () => {
  const defaultHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <BackupSharedControls
        backup={makeBackupStub({ mode: "default" })}
        onSaved={async () => undefined}
      />
    </LCodeIntlProvider>,
  );
  assert.ok(defaultHtml.includes("云端备份代理"));
  assert.ok(defaultHtml.includes("跟随系统 / 全局"));
  assert.ok(!defaultHtml.includes("http://127.0.0.1:7890"));

  const customHtml = renderToStaticMarkup(
    <LCodeIntlProvider initialLocale="zh-CN">
      <BackupSharedControls
        backup={makeBackupStub({ mode: "custom", httpProxy: "socks5://127.0.0.1:1080" })}
        onSaved={async () => undefined}
      />
    </LCodeIntlProvider>,
  );
  assert.ok(customHtml.includes("socks5://127.0.0.1:1080"));
});
