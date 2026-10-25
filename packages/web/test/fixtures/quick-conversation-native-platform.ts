import type { IPlatformService } from "@lcode/shared";
import {
  openDesktopQuickConversationWindow,
  registerDesktopQuickConversationTarget,
} from "../../../desktop/src/renderer/src/desktopQuickConversationWindow.js";

/** 使用真实 Desktop adapter/preload；模型与 Controller 沿原可控夹具。 */
export function installNativeQuickConversationPlatform(
  platform: IPlatformService,
): IPlatformService {
  return {
    ...platform,
    openQuickConversationWindow: openDesktopQuickConversationWindow,
    registerQuickConversationTarget: registerDesktopQuickConversationTarget,
    getPathForFile: (file) => window.lcode.getPathForFile?.(file) ?? null,
    ...(new URLSearchParams(location.search).has("petMarket")
      ? {
          searchPetMarket: window.lcode.searchPetMarket,
          listCodexPets: window.lcode.listCodexPets,
          loadPetImage: window.lcode.loadPetImage,
          petLibraryCommand: window.lcode.petLibraryCommand,
          onPetLibraryChanged: window.lcode.onPetLibraryChanged,
        }
      : {}),
  };
}
