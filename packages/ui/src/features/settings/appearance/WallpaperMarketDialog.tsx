import { useRef } from "react";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog.js";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs.js";
import { useWallpaper } from "@/features/app-shell/wallpaper/hooks/useWallpaper.js";
import { useWallpaperMarket } from "@/features/app-shell/wallpaper/hooks/useWallpaperMarket.js";
import { useLCodeIntl } from "@/shared/i18n/IntlProvider.js";
import { WallpaperMarketBrowser } from "./WallpaperMarketBrowser.js";
import { WallpaperLocalGallery } from "./WallpaperLocalGallery.js";

/** 在线下载与本地导入共用一个图片集合和同一串行提交入口。 */
export function WallpaperMarketDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const { busy, failed, importImages } = useWallpaper();
  const { supported } = useWallpaperMarket();
  const { intl } = useLCodeIntl();
  const text = (key: string) => intl.formatMessage({ id: `settings.wallpaper.${key}` });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex flex-col overflow-hidden sm:max-w-3xl"
        data-testid="wallpaper-market"
      >
        <DialogHeader>
          <DialogTitle>{text("libraryTitle")}</DialogTitle>
          <DialogDescription>{text("libraryNote")}</DialogDescription>
        </DialogHeader>
        <Tabs
          defaultValue={supported ? "online" : "local"}
          className="min-h-0 min-w-0 flex-1 gap-3 overflow-hidden"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList aria-label={text("imageSource")}>
              {supported ? <TabsTrigger value="online">{text("online")}</TabsTrigger> : null}
              <TabsTrigger value="local">{text("local")}</TabsTrigger>
            </TabsList>
            <Input
              ref={input}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/avif,image/gif"
              className="hidden"
              aria-label={text("localImport")}
              disabled={busy}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                if (files.length)
                  void importImages(files.map((image) => ({ image, name: image.name })));
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => input.current?.click()}
            >
              <Upload className="size-3.5" />
              {text("localImport")}
            </Button>
          </div>
          <DialogBody className="min-h-40">
            {supported ? (
              <TabsContent value="online">
                <WallpaperMarketBrowser open={open} />
              </TabsContent>
            ) : null}
            <TabsContent value="local">
              <WallpaperLocalGallery />
            </TabsContent>
          </DialogBody>
        </Tabs>
        <DialogFooter className="items-center">
          {failed ? (
            <p role="alert" className="min-w-0 flex-1 text-ui-caption text-destructive">
              {text("failed")}
            </p>
          ) : null}
          <Button size="sm" variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "common.close" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
