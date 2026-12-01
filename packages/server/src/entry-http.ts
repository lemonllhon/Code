import { takeRpcHostSecret } from "@lcode/shared/node";
import { createLocalServices, getAppConfigDir } from "@lcode/services/node";
import {
  materializeBundledLCodeBuiltinProviderConfig,
  readBundledLCodeBuiltinProviderConfig,
} from "./bundledLCodeBuiltinProviderConfig.js";
import { createHttpServer } from "./http.js";
import {
  resolveServerHost,
  resolveServerPort,
  assertRuntimeDevelopmentDataRoot,
} from "../../../scripts/runtime-development-env.mjs";

async function main(): Promise<void> {
  const hostSecret = takeRpcHostSecret(process.env);
  assertRuntimeDevelopmentDataRoot(process.env);
  const port = resolveServerPort(process.env);
  const host = resolveServerHost(process.env);
  const lcodeBuiltinProviderConfigFilePath = await materializeBundledLCodeBuiltinProviderConfig({
    environmentConfigRoot: getAppConfigDir(),
    content: readBundledLCodeBuiltinProviderConfig(),
  });
  const staticRoot = process.env["LCODE_WEB_STATIC_ROOT"]?.trim() || undefined;
  const authToken = process.env["LCODE_SERVER_AUTH_TOKEN"]?.trim() || undefined;
  const services = createLocalServices({
    lcodeBuiltinProviderConfigFilePath,
    providerProvisioningTargetEnabled: Boolean(authToken),
  });

  createHttpServer(services, port, {
    ...(hostSecret ? { hostSecret } : {}),
    ...(host ? { host } : {}),
    ...(staticRoot ? { staticRoot, spaFallback: true } : {}),
    ...(authToken ? { authToken } : {}),
  });
}

void main().catch((error: unknown) => {
  console.error("[lcode-server:http] startup failed", error);
  process.exitCode = 1;
});
