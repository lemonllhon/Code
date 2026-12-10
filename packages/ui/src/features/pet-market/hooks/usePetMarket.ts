import { useEffect, useState, useCallback } from "react";
import {
  petPageSchema,
  petImageSchema,
  petItemSchema,
  type PetMarketSearch,
  type PetImage,
  type PetMarketItem,
} from "@lcode/shared";
import { useOptionalPlatform } from "@/shared/hooks/usePlatform.js";
import { usePetLibraryStore } from "@/features/pet-market/store/petLibraryStore.js";

export function usePetMarket() {
  const platform = useOptionalPlatform();
  const library = usePetLibraryStore((state) => state.library);
  const busy = usePetLibraryStore((state) => state.busy);
  const error = usePetLibraryStore((state) => state.error);
  const execute = usePetLibraryStore((state) => state.execute);
  const refresh = usePetLibraryStore((state) => state.refresh);
  useEffect(
    () => (platform ? usePetLibraryStore.getState().attach(platform) : undefined),
    [platform],
  );
  const search = useCallback(
    async (request: PetMarketSearch) => {
      if (!platform?.searchPetMarket) throw Error("Pet market unavailable");
      return petPageSchema.parse(await platform.searchPetMarket(request));
    },
    [platform],
  );
  const openSource = useCallback(
    (item: PetMarketItem) => (item.sourceUrl ? platform?.openExternal(item.sourceUrl) : undefined),
    [platform],
  );
  const listCodexPets = useCallback(async () => {
    if (!platform?.listCodexPets) throw Error("Codex pet import unavailable");
    return petItemSchema
      .array()
      .max(100)
      .parse(await platform.listCodexPets());
  }, [platform]);
  return {
    library,
    busy,
    error,
    execute,
    refresh,
    search,
    openSource,
    listCodexPets,
    canImportCodex: Boolean(platform?.listCodexPets),
    supported: Boolean(
      platform?.searchPetMarket && platform.loadPetImage && platform.petLibraryCommand,
    ),
  };
}

/** URL 不进入持久化；同一 id 的晚到结果不能覆盖更换后的宠物。 */
export function usePetImage(id: string | undefined, installed: boolean) {
  const platform = useOptionalPlatform();
  const [result, setResult] = useState<
    | {
        id: string;
        installed: boolean;
        url: string;
        image: Pick<PetImage, "width" | "height" | "version" | "item">;
      }
    | undefined
  >();
  const [failed, setFailed] = useState<string>();
  useEffect(() => {
    if (!id || !platform?.loadPetImage) return;
    let disposed = false;
    let url: string | undefined;
    void platform
      .loadPetImage({ id, installed })
      .then((raw) => {
        if (disposed) return;
        const image = petImageSchema.parse(raw);
        url = URL.createObjectURL(new Blob([new Uint8Array(image.bytes)], { type: image.mime }));
        setResult({
          id,
          installed,
          url,
          image: {
            width: image.width,
            height: image.height,
            version: image.version,
            item: image.item,
          },
        });
        setFailed(undefined);
      })
      .catch(() => {
        if (!disposed) setFailed(id);
      });
    return () => {
      disposed = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [platform, id, installed]);
  return {
    media: result && result.id === id && result.installed === installed ? result : undefined,
    failed: failed === id,
  };
}
