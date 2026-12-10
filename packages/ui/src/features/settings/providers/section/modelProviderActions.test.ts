import assert from "node:assert/strict";
import test from "node:test";
import type { ConfirmDialogRequest } from "@/shared/store/confirmDialogStore.js";
import type { ProviderSettingsFormProvider } from "@/features/settings/providers/model/providerSettingsFormTypes.js";
import type { IntlInstance } from "@/shared/i18n/IntlProvider.js";
import {
  canDeleteModelProvider,
  confirmAndDeleteModelProvider,
  runProviderDeleteWithDraftCleanupGuard,
} from "./modelProviderActions.js";

const mockIntl = {
  formatMessage: (descriptor: { id: string }, values?: Record<string, unknown>) =>
    values ? `${descriptor.id}:${JSON.stringify(values)}` : descriptor.id,
} as unknown as IntlInstance;

function createProvider(
  overrides: Partial<ProviderSettingsFormProvider> = {},
): ProviderSettingsFormProvider {
  return {
    providerId: "custom-api",
    providerName: "Custom API",
    enabled: true,
    executable: true,
    hasPersonalConfig: true,
    personalConfig: { access: { type: "api-key", apiKey: "fixture" } },
    config: {
      group: "standard-personal",
      access: { type: "api-key", apiKey: "fixture" },
      api: { type: "openai-chat-completions", baseUrl: "https://fixture.invalid/v1" },
    },
    models: [],
    ...overrides,
  };
}

test("canDeleteModelProvider blocks built-in family providers and allows API and OAuth providers", () => {
  assert.equal(canDeleteModelProvider(createProvider({ config: { group: "zai-family" } })), false);
  assert.equal(
    canDeleteModelProvider(createProvider({ config: { group: "bigmodel-family" } })),
    false,
  );
  assert.equal(canDeleteModelProvider(createProvider()), true);
  assert.equal(
    canDeleteModelProvider(
      createProvider({
        providerId: "oauth:codex",
        config: {
          group: "standard-personal",
          access: { type: "oauth-account", channelId: "codex" },
        },
      }),
    ),
    true,
  );
});

test("confirmAndDeleteModelProvider passes destructive confirm, OAuth copy, order guarantees, and surfaces errors", async () => {
  const oauthProvider = createProvider({
    providerId: "oauth:codex",
    providerName: "OpenAI Codex",
    config: {
      group: "standard-personal",
      access: { type: "oauth-account", channelId: "codex" },
    },
  });

  // 取消时不触发 onBeforeDelete 或 deleteProvider。
  let beforeCalled = 0;
  let deleteCalled = 0;
  let capturedDialog: ConfirmDialogRequest | undefined;
  const cancelled = await confirmAndDeleteModelProvider({
    provider: oauthProvider,
    intl: mockIntl,
    confirmDialog: async (payload) => {
      capturedDialog = payload;
      return false;
    },
    onBeforeDelete: () => {
      beforeCalled++;
    },
    deleteProvider: async () => {
      deleteCalled++;
    },
  });
  assert.equal(cancelled, false);
  assert.equal(beforeCalled, 0);
  assert.equal(deleteCalled, 0);
  assert.equal(capturedDialog?.confirmVariant, "destructive");
  assert.equal(capturedDialog?.description, "settings.modelProvider.deleteOAuthConfirmDescription");

  // 确认成功后按序执行 onBeforeDelete -> deleteProvider 并返回 true。
  const order: string[] = [];
  const succeeded = await confirmAndDeleteModelProvider({
    provider: createProvider(),
    intl: mockIntl,
    confirmDialog: async (payload) => {
      capturedDialog = payload;
      order.push("confirm");
      return true;
    },
    onBeforeDelete: () => {
      order.push("before");
    },
    deleteProvider: async (id) => {
      order.push(`delete:${id}`);
    },
  });
  assert.equal(succeeded, true);
  assert.deepEqual(order, ["confirm", "before", "delete:custom-api"]);
  assert.equal(capturedDialog?.description, "settings.modelProvider.deleteConfirmDescription");

  // 删除失败时调用 onError 而非静默吞错，并返回 false。
  const seenErrors: unknown[] = [];
  const failed = await confirmAndDeleteModelProvider({
    provider: createProvider(),
    intl: mockIntl,
    confirmDialog: async () => true,
    deleteProvider: async () => {
      throw new Error("disk full");
    },
    onError: (error) => {
      seenErrors.push(error);
    },
  });
  assert.equal(failed, false);
  assert.equal(seenErrors.length, 1);
  assert.match(String(seenErrors[0]), /disk full/);
});

test("runProviderDeleteWithDraftCleanupGuard stays latched on success and resets on cancel or error", async () => {
  const ref = { current: false };
  runProviderDeleteWithDraftCleanupGuard({
    deleteRequestedRef: ref,
    onDelete: async () => true,
  });
  assert.equal(ref.current, true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(
    ref.current,
    true,
    "guard must remain latched after successful delete until component unmount cleanup runs",
  );

  const cancelRef = { current: false };
  runProviderDeleteWithDraftCleanupGuard({
    deleteRequestedRef: cancelRef,
    onDelete: async () => false,
  });
  assert.equal(cancelRef.current, true);
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(cancelRef.current, false, "guard resets when user cancels or deletion fails");

  const errorRef = { current: false };
  runProviderDeleteWithDraftCleanupGuard({
    deleteRequestedRef: errorRef,
    onDelete: async () => {
      throw new Error("boom");
    },
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(errorRef.current, false, "guard resets when async delete rejects");
});
