import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Session, WebContents } from "electron";

type Owner = Pick<WebContents, "id" | "getURL">;
type Windows = Pick<ReadonlyMap<number, unknown>, "has">;

function isApplicationDocument(entry: string, url: string) {
  try {
    const document = new URL(url);
    const expected = new URL(entry);
    document.search = document.hash = expected.search = expected.hash = "";
    return document.href === expected.href;
  } catch {
    return false;
  }
}

export function isVoiceRenderer(
  windows: Windows,
  entry: string,
  sender: Owner | null,
  mainFrame: boolean,
  requested?: string,
): boolean {
  if (!mainFrame || !sender || !windows.has(sender.id)) return false;
  return (
    isApplicationDocument(entry, sender.getURL()) &&
    (!requested || isApplicationDocument(entry, requested))
  );
}

/** 只处理应用 Session 的麦克风请求。其他权限沿用 Electron 原有默认行为，不干预浏览器独立分区。 */
export function installVoicePermission(
  session: Session,
  windows: Windows,
  app: { isPackaged: boolean; commandLine: { hasSwitch(name: string): boolean } },
) {
  const entry =
    (!app.isPackaged && process.env["ELECTRON_RENDERER_URL"]) ||
    pathToFileURL(join(import.meta.dirname, "../renderer/index.html")).href;
  // Electron 41 安装 handler 后不再执行默认拒绝分支。保留同步读取剪贴板及
  // --disable-geolocation 的限制，未知权限不因麦克风接入自动放行。
  const defaultDecision = (permission: string) =>
    permission !== "unknown" &&
    permission !== "deprecated-sync-clipboard-read" &&
    !(permission === "geolocation" && app.commandLine.hasSwitch("disable-geolocation"));
  session.setPermissionCheckHandler((sender, permission, _origin, details) => {
    if (permission !== "media") return defaultDecision(permission);
    return (
      details.mediaType === "audio" &&
      isVoiceRenderer(windows, entry, sender, details.isMainFrame, details.requestingUrl)
    );
  });
  session.setPermissionRequestHandler((sender, permission, respond, details) => {
    if (permission !== "media") return respond(defaultDecision(permission));
    const types = "mediaTypes" in details ? details.mediaTypes : undefined;
    respond(
      types?.length === 1 &&
        types[0] === "audio" &&
        isVoiceRenderer(windows, entry, sender, details.isMainFrame, details.requestingUrl),
    );
  });
}
