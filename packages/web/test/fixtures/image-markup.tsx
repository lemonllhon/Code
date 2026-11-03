import { ImageDraftAttachmentContext } from "@/components/ai-elements/image-draft-attachment-context.js";
import { ImagePreviewDialog } from "@/components/ai-elements/image-preview-dialog.js";
import { PlatformProvider } from "@/hooks/usePlatform.js";
import { ServiceProvider } from "@/hooks/useServices.js";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { useComposerAttachments } from "@/v4/composer/useComposerAttachments.js";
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
      <ServiceProvider services={{} as IServiceAccessor}>
        <Fixture />
      </ServiceProvider>
    </PlatformProvider>
  </LCodeIntlProvider>,
);
