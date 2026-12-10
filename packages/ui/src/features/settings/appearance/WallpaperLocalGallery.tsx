import { Check, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useWallpaper } from "@/features/app-shell/wallpaper/hooks/useWallpaper.js";
import { useWallpaperMedia } from "@/features/app-shell/wallpaper/hooks/useWallpaperMedia.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import type { WallpaperImage } from "@/features/app-shell/wallpaper/store/wallpaperStorage.js";

function LocalImage({
  image,
  selected,
  disabled,
  choose,
  remove,
}: {
  image: WallpaperImage;
  selected: boolean;
  disabled: boolean;
  choose: () => void;
  remove: () => void;
}) {
  const url = useWallpaperMedia(image);
  const { intl } = useLCodeIntl();
  const name =
    image.name ?? image.marketId ?? intl.formatMessage({ id: "settings.wallpaper.custom" });
  return (
    <div className="min-w-0 space-y-1" data-testid="wallpaper-library-image">
      <Button
        variant="ghost"
        className="relative h-auto w-full overflow-hidden rounded-lg border border-border p-0"
        disabled={disabled}
        aria-label={intl.formatMessage({ id: "settings.wallpaper.useImage" }, { name })}
        aria-pressed={selected}
        onClick={choose}
      >
        <img src={url} alt={name} className="aspect-video w-full object-cover" />
        {selected ? (
          <span className="absolute right-1 top-1 rounded-md bg-background p-1">
            <Check className="size-4" />
          </span>
        ) : null}
      </Button>
      <div className="flex min-w-0 items-center gap-1">
        <span
          className="min-w-0 flex-1 truncate text-ui-caption text-foreground-subtle"
          title={name}
        >
          {name}
        </span>
        <Button
          size="icon-xs"
          variant="ghost"
          disabled={disabled}
          aria-label={intl.formatMessage({ id: "settings.wallpaper.removeImage" }, { name })}
          onClick={remove}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function WallpaperLocalGallery() {
  const { record, busy, selectImage, removeImage } = useWallpaper();
  const { intl } = useLCodeIntl();
  if (!record.images.length)
    return (
      <p className="py-10 text-center text-ui-caption text-foreground-subtle">
        {intl.formatMessage({ id: "settings.wallpaper.emptyLibrary" })}
      </p>
    );
  return (
    <div className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3">
      {record.images.map((image) => (
        <LocalImage
          key={image.id}
          image={image}
          selected={record.selectedImageId === image.id}
          disabled={busy}
          choose={() => void selectImage(image.id)}
          remove={() => void removeImage(image.id)}
        />
      ))}
    </div>
  );
}
