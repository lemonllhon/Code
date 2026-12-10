import type { IPlatformService } from "@lcode/shared";
import {
  openDesktopQuickConversationWindow,
  registerDesktopQuickConversationTarget,
} from "../../../desktop/src/renderer/src/platform/desktopQuickConversationWindow.js";

function petFixture() {
  return (
    globalThis as unknown as {
      __sendFixture: {
        holdPetImage: boolean;
        petImageRequests: number;
        releasePetImage(): void;
        holdPetTarget: boolean;
        petTargetId: string;
        releasePetTarget(): void;
      };
    }
  ).__sendFixture;
}

/** 使用真实 Desktop adapter/preload；模型与 Controller 沿原可控夹具。 */
export function installNativeQuickConversationPlatform(
  platform: IPlatformService,
): IPlatformService {
  return {
    ...platform,
    openQuickConversationWindow: openDesktopQuickConversationWindow,
    registerQuickConversationTarget(id, onRequest, petWindowId) {
      const registration = registerDesktopQuickConversationTarget(id, onRequest, petWindowId);
      if (!petWindowId) return registration;
      return {
        ...registration,
        ready: registration.ready.then(() => {
          const fixture = petFixture();
          fixture.petTargetId = id;
          if (fixture.holdPetTarget) {
            return new Promise<void>((resolve) => {
              fixture.releasePetTarget = resolve;
            });
          }
        }),
      };
    },
    getPathForFile: (file) => window.lcode.getPathForFile?.(file) ?? null,
    ...(new URLSearchParams(location.search).has("petMarket")
      ? {
          searchPetMarket: window.lcode.searchPetMarket,
          listCodexPets: window.lcode.listCodexPets,
          async loadPetImage(request) {
            const fixture = petFixture();
            fixture.petImageRequests++;
            if (fixture.holdPetImage) {
              await new Promise<void>((resolve) => {
                fixture.releasePetImage = resolve;
              });
            }
            return window.lcode.loadPetImage(request);
          },
          petLibraryCommand: window.lcode.petLibraryCommand,
          onPetLibraryChanged: window.lcode.onPetLibraryChanged,
        }
      : {}),
  };
}
