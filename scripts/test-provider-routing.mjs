import { readdir } from "node:fs/promises";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { providerRoutingTestGroups } from "./provider-routing-test-groups.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const groups = [
  [
    "packages/provider/test",
    /^(?:routing-.*|model-membership.*|model-interaction-protocol|provider-api-keys|provider-network|rate-limit|quota-reset)\.test\.ts$/u,
  ],
  [
    "packages/services/src/domains/providers/model-provider",
    /^(?:providerAccounts?.*|providerAccountKiroBonus|providerApiKeyQuotas|providerNativeIdentity|providerProxy(?:Persistence|HotUpdate)|providerRuntimeLargeKeys|providerSettingsLargeKeys)\.test\.ts$/u,
  ],
  ["apps/lcode-cli/packages/adapters/src/model", /^api-key-.*\.test\.ts$/u],
  ["apps/lcode-cli/packages/bootstrap/src", /^model-config-routing\.test\.ts$/u],
  [
    "packages/ui/src/features/settings/providers/section",
    /^providerApiKey(?:s|Import)\.test\.ts$/u,
  ],
  [
    "packages/provider-node/src/provider-auth/native",
    /^(?:model-request-portability|network-hot-update|local-native-identity|routing-single-attempt|copilot-auto.*|copilot-manual|copilot-signin-facts|google-(?:refresh|catalog-consistency|upstream-\d{8})|retired-channel|catalog-capabilities|openai-(?:refresh|device|catalog-version)|account-refresh|common-cancellation|absorption-20261024)\.test\.ts$/u,
  ],
  [
    "packages/services/src/domains/session/agent-host",
    /^(?:providerConnectivityStartup|mcpStatusIsolation)\.test\.ts$/u,
  ],
  ["apps/lcode-cli/packages/adapters/src/mcp", /^settings-session-isolation\.test\.ts$/u],
  ["packages/services/src/domains/extensions/plugins", /^pluginManagementService\.test\.ts$/u],
  [
    "packages/provider-node/src/provider-auth/plugins",
    /^(?:network-epochs|cursor-tool-continuation(?:-worker)?|catalog-initialization|model-catalog-consistency|authorization-(?:progress|method-contract)|single-attempt.*|backport-(?:.*-)?fixtures|zcode-start-fixtures|zcode-pending-plan|zcode-gift-identity|workbuddy-identity|oauth-upgrade|oauth-\d{8}(?:-dumate)?-fixtures|dumate-local|agy-cli-(?:tool-continuation|startup(?:-worker)?|worker|install(?:-contract|-worker|-platform)?|linux-signin|mcp-launcher|efficiency|auth-stability)|remaining-providers|vendor-upstream-\d{8}|vendor-cache-usage|kiro-image|checkin-reply|quota-.*|transport-(?:children|close|preload))\.test\.(?:ts|mjs)$/u,
  ],
  ["packages/provider-node/src", /^process-tree\.test\.ts$/u],
  [
    "packages/provider-node/src/provider-auth/plugins",
    /^aws-quick-(?:worker|auth|network|stream|local|upgrade)\.test\.(?:ts|mjs)$/u,
  ],
  [
    "packages/provider-node/src/provider-auth/native",
    /^(?:authorization-diagnostics|claude-network-(?:hot-update|revocation)|claude-routing|claude-relay-lifecycle|claude-quota.*)\.test\.ts$/u,
  ],
  [
    "apps/lcode-cli/packages/bootstrap/src/lcode-protocol",
    /^(?:provider-runtime-headers|connectivity-network|session-resume-transaction)\.test\.ts$/u,
  ],
];
const files = process.argv.includes("--ui")
  ? [
      "packages/web/test/provider-routing.test.mjs",
      "packages/web/test/provider-authorization-diagnostics.test.mjs",
      "packages/web/test/provider-authorization-readiness.test.mjs",
      "packages/web/test/provider-retired-history.test.mjs",
      "packages/web/test/remote-provider-models.test.mjs",
      "packages/web/test/provider-dumate.test.mjs",
      "packages/web/test/provider-aws-quick.test.mjs",
      "packages/web/test/oauth-billing-checkin.test.mjs",
      "packages/web/test/provider-codex-device.test.mjs",
      "packages/web/test/routing-recovery-error.test.mjs",
      "packages/web/test/routing-retry-sessions.test.mjs",
      "packages/web/test/model-speed.test.mjs",
      "packages/web/test/subagent-speed.test.mjs",
    ]
  : (
      await Promise.all(
        groups.map(async ([directory, pattern]) =>
          (await readdir(new URL(`../${directory}/`, import.meta.url)))
            .filter((name) => pattern.test(name))
            .map((name) => `${directory}/${name}`),
        ),
      )
    )
      .flat()
      .concat(
        "packages/provider/test/model-antigravity-cli-rename.test.ts",
        "packages/provider-node/src/provider-auth-config-migration.test.ts",
        "packages/provider/test/model-inherited-speed.test.ts",
        "packages/ui/src/features/composer/core/composerSubmissionConfig.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/model-selection-speed.test.ts",
        "packages/provider-node/src/provider-auth/model-options.test.ts",
        "packages/services/src/domains/extensions/subagents/subagentSpeed.test.ts",
        "apps/lcode-cli/packages/core/src/runtime/methods/subagent-speed.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/model-speed-request.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/model-speed-wire.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/model-speed-observation.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/runner-speed-observation.test.ts",
        "packages/provider-node/src/provider-auth/plugins/vendor-compatibility.test.mjs",
        "packages/provider-node/src/provider-auth/plugins/vendor-backports-20261022.test.mjs",
        "packages/provider-node/src/provider-auth/plugins/vendor-followup.test.mjs",
        "packages/provider-node/src/provider-auth/plugins/vendor-stream-followup.test.mjs",
        "apps/lcode-cli/packages/adapters/src/model/content-refusal.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/oauth-acp-startup-error.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/oauth-quota-recovery-runner.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/oauth-codex-credit-runner.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/oauth-routing-http-production.test.ts",
        "apps/lcode-cli/packages/adapters/src/model/oauth-ticket-recovery.test.ts",
        "scripts/provider-oauth-ticket-integration.test.mjs",
        "scripts/workbuddy-quota-routing.test.mjs",
        "scripts/provider-dumate-host.test.mjs",
        "scripts/provider-aws-quick-host.test.mjs",
        "scripts/provider-oauth-upgrade.test.mjs",
        "scripts/provider-oauth-20261030.test.mjs",
        "scripts/provider-routing-test-groups.test.mjs",
        "packages/ui/src/features/settings/providers/section/providerAuthorizationCopy.test.mjs",
        "packages/ui/src/features/settings/providers/section/providerAccountErrors.test.mjs",
        "scripts/skill-generated-directories.test.mjs",
        "apps/lcode-cli/packages/adapters/src/plugins/atomic-upgrade.test.ts",
        "scripts/provider-quota-completeness.test.mjs",
        "scripts/provider-quota-scopes.test.mjs",
        "scripts/provider-quota-components.test.mjs",
        "scripts/provider-quota-native.test.mjs",
        "scripts/provider-quota-asides.test.mjs",
        "scripts/provider-quota-mimo.test.mjs",
        "apps/lcode-cli/packages/core/src/errors/error-routing-attribution.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/app/routing-session-retry.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection-retry-isolation.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/product-projection-stop-feedback.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/model-output-statistics.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/v4-gateway-contract.test.ts",
        "apps/lcode-cli/packages/bootstrap/src/lcode-protocol-v4/commands/handlers/queue-handoff.test.ts",
        "apps/lcode-cli/packages/core/src/runtime/methods/streaming-tool-coordinator.test.ts",
        "packages/shared/src/lcode-protocol-v4/routing-recovery-error.test.ts",
      )
      .sort();
for (const group of providerRoutingTestGroups(files, process.argv.includes("--serial"))) {
  process.stdout.write(`Provider routing ${group.label}: ${group.files.length} files\n`);
  const code = await new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--test", `--test-concurrency=${group.concurrency}`, ...group.files],
      { cwd: root, windowsHide: true, stdio: "inherit" },
    );
    child.once("error", reject);
    child.once("exit", (result) => resolve(result ?? 1));
  });
  if (code) {
    process.exitCode = code;
  }
}
