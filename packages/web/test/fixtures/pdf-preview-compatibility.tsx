import { createRoot } from "react-dom/client";
import { useState } from "react";
import { PdfPreviewContent } from "@/features/preview/PreviewPanePdfContent.js";
import { createPdf } from "./preview-pdf.js";

const source = createPdf();
const labels = {
  loading: "Loading",
  loadError: "Could not load PDF",
  noData: "No PDF",
  previousPage: "Previous page",
  nextPage: "Next page",
  pageInput: "Page number",
  zoomIn: "Zoom in",
  zoomOut: "Zoom out",
};

function Fixture() {
  const [open, setOpen] = useState(false);
  return (
    <main style={{ height: "750px" }}>
      <button onClick={() => setOpen(true)}>Open PDF</button>
      {open && <PdfPreviewContent source={source} labels={labels} />}
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Fixture />);
