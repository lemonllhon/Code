import { createRoot } from "react-dom/client";
import { useState } from "react";
import { PdfPreviewContent } from "@/features/preview/PreviewPanePdfContent.js";

function createPdf() {
  const content = "0 0 100 100 re f\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += "xref\n0 5\n0000000000 65535 f \n";
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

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
