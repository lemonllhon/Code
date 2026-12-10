import { ImageDraftAttachmentContext } from "@/features/conversation/markdown-elements/image-draft-attachment-context.js";
import { ImagePreviewDialog } from "@/features/conversation/markdown-elements/image-preview-dialog.js";
import { MarkdownImage } from "@/features/conversation/markdown-elements/markdown-image.js";
import { PlatformProvider } from "@/shared/hooks/usePlatform.js";
import { ServiceProvider } from "@/shared/hooks/useServices.js";
import { LCodeIntlProvider } from "@/shared/i18n/IntlProvider.js";
import { useComposerAttachments } from "@/features/composer/core/useComposerAttachments.js";
import type { IServiceAccessor } from "@lcode/services";
import type { IPlatformService } from "@lcode/shared";
import { useImperativeHandle, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "@lcode/ui/styles.css";

const canvas = document.createElement("canvas");
canvas.width = 640;
canvas.height = 480;
const ctx = canvas.getContext("2d")!;
ctx.fillStyle = "white";
ctx.fillRect(0, 0, canvas.width, canvas.height);
const items = [{ alt: "Fixture", src: canvas.toDataURL() }];
const workspaceImages = new URLSearchParams(location.search).has("workspace-images");
const fileService = {
  ...(new URLSearchParams(location.search).has("binary")
    ? {
        async readImagePreviewBytes({ path }: { path: string }) {
          const { dataBase64 } = await fileService.readMediaPreview({ path });
          return Uint8Array.from(atob(dataBase64), (value) => value.charCodeAt(0));
        },
      }
    : {}),
  async readMediaPreview({ path }: { path: string }) {
    canvas.width = path.endsWith("second.png") ? 3200 : 2400;
    canvas.height = 800;
    const dataBase64 = canvas.toDataURL("image/png").split(",")[1]!;
    return { path, mediaType: "image/png", dataBase64, totalBytes: atob(dataBase64).length };
  },
};

function Fixture() {
  const [open, setOpen] = useState(true);
  const target = useRef<((file: File) => boolean) | null>(null);
  const { attachments, addAttachmentFiles } = useComposerAttachments({
    workspacePath: "/fixture",
    scopeId: "fixture-session",
    attachmentSessionId: "fixture-session",
    attachmentPut: async () => ({ ref: "artifact://fixture-markup" }),
    listenAddToChatEvents: false,
  });
  useImperativeHandle(target, () => (file) => addAttachmentFiles([file]) === 1, [
    addAttachmentFiles,
  ]);
  return (
    <ImageDraftAttachmentContext value={target}>
      <textarea aria-label="Draft" defaultValue="Keep this draft" />
      {attachments.map((attachment) => (
        <img key={attachment.id} alt={attachment.filename} src={attachment.objectUrl} width={80} />
      ))}
      <ImagePreviewDialog open={open} onOpenChange={setOpen} items={items} initialIndex={0} />
    </ImageDraftAttachmentContext>
  );
}

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale="en-US">
    <PlatformProvider platform={{} as IPlatformService}>
      <ServiceProvider services={{ fileService } as unknown as IServiceAccessor}>
        {workspaceImages ? (
          <div data-markdown-image-gallery="">
            <MarkdownImage alt="One" src="./first.png" workspacePath="/fixture" />
            <MarkdownImage alt="Two" src="./second.png" workspacePath="/fixture" />
          </div>
        ) : (
          <Fixture />
        )}
      </ServiceProvider>
    </PlatformProvider>
  </LCodeIntlProvider>,
);
