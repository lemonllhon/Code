import { replacePinned } from "./vendor-source-patch.mjs";

export function patchMiMoQuotaBillingPath(source) {
  // 额度与推理必须读取同一个 onPlan/TP_LIFE；App 套餐存在不能证明当前请求仍由 App 计费。
  return replacePinned(
    source,
    "      usage,",
    `      usage: async (getAuth) => {
        const out = await usage(getAuth)
        const a = fromAuth(await getAuth())
        const since = onPlan.get(String(a?.creds.userId ?? ""))
        const tokenRoute = !!since && Date.now() - since < TP_LIFE
        return {
          ...out,
          quotaBillingPath: tokenRoute ? "token-plan" : "app",
          ...(tokenRoute && Array.isArray(out.windows) ? {
            windows: out.windows.map(window => window.name === "7 days"
              ? { ...window, kind: "informational" }
              : window)
          } : {})
        }
      },`,
  );
}
