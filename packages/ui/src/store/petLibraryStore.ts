import { create } from "zustand";
import {
  petLibrarySchema,
  type IPlatformService,
  type PetLibrary,
  type PetLibraryCommand,
} from "@lcode/shared";

interface State {
  library: PetLibrary;
  busy: boolean;
  error: boolean;
  attach(platform: IPlatformService): () => void;
  refresh(): Promise<void>;
  execute(command: PetLibraryCommand): Promise<boolean>;
}
/** 仅投影本机素材库；安装事实与唯一写入路径在 Desktop，renderer 不写索引。 */
export function createPetLibraryStore() {
  let platform: IPlatformService | undefined;
  let refs = 0;
  let unsubscribe: (() => void) | undefined;
  let generation = 0;
  let pending = 0;
  return create<State>((set, get) => ({
    library: { items: [], activeId: null },
    busy: false,
    error: false,
    attach(next) {
      if (!next.petLibraryCommand) return () => {};
      if (platform !== next) {
        unsubscribe?.();
        platform = next;
        generation++;
        refs = 0;
        unsubscribe = next.onPetLibraryChanged?.(() => {
          void get().refresh();
        });
        void get().refresh();
      } else if (refs === 0) {
        unsubscribe = next.onPetLibraryChanged?.(() => {
          void get().refresh();
        });
        void get().refresh();
      }
      refs++;
      return () => {
        if (platform !== next) return;
        refs--;
        if (refs === 0) {
          unsubscribe?.();
          unsubscribe = undefined;
          generation++;
        }
      };
    },
    async refresh() {
      const target = platform;
      const token = ++generation;
      if (!target?.petLibraryCommand) return;
      try {
        const library = petLibrarySchema.parse(await target.petLibraryCommand({ action: "list" }));
        if (token === generation) set({ library, error: false });
      } catch {
        if (token === generation) set({ error: true });
      }
    },
    async execute(command) {
      const target = platform;
      if (!target?.petLibraryCommand) return false;
      pending++;
      set({ busy: true, error: false });
      try {
        await target.petLibraryCommand(command);
        await get().refresh();
        return true;
      } catch {
        set({ error: true });
        return false;
      } finally {
        pending--;
        set({ busy: pending > 0 });
      }
    },
  }));
}
export const usePetLibraryStore = createPetLibraryStore();
