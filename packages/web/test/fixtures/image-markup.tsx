import { ImagePreviewDialog } from "@/components/ai-elements/image-preview-dialog.js";
import { LCodeIntlProvider } from "@/i18n/IntlProvider.js";
import { createRoot } from "react-dom/client";
import "@lcode/ui/styles.css";

const canvas = document.createElement("canvas");
canvas.width = 640;
canvas.height = 480;
const ctx = canvas.getContext("2d")!;
ctx.fillStyle = "white";
ctx.fillRect(0, 0, canvas.width, canvas.height);

createRoot(document.getElementById("root")!).render(
  <LCodeIntlProvider initialLocale="en-US">
    <ImagePreviewDialog
      open
      onOpenChange={() => {}}
      items={[{ alt: "Fixture", src: canvas.toDataURL() }]}
      initialIndex={0}
    />
  </LCodeIntlProvider>,
);
