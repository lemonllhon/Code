import { basename } from "node:path";
import type { ModelMessageContent, ReadPartsOutput, ReadPdfOutput } from "@lcode/contracts";

export function formatReadPdfOutput(output: ReadPdfOutput): ModelMessageContent {
  return [
    {
      type: "text",
      text: `PDF file read: ${output.filePath} (${formatFileSize(output.originalSize)})`,
    },
    {
      type: "file",
      mediaType: "application/pdf",
      name: basename(output.filePath),
      dataUrl: `data:application/pdf;base64,${output.base64}`,
      source: {
        id: "read-pdf",
        kind: "inline",
        mimeType: "application/pdf",
        placeholder: basename(output.filePath),
        sizeBytes: output.originalSize,
      },
    },
  ];
}

export function formatReadPdfPagesOutput(output: ReadPartsOutput): ModelMessageContent {
  return [
    {
      type: "text",
      text: `PDF pages extracted: ${output.numParts} page(s) from ${output.filePath} (${formatFileSize(output.originalSize)})`,
    },
    ...output.pages.map((page) => ({
      type: "image" as const,
      mediaType: page.mimeType,
      dataUrl: `data:${page.mimeType};base64,${page.base64}`,
      source: {
        id: `read-pdf-page-${page.pageNumber}`,
        kind: "inline" as const,
        mimeType: page.mimeType,
        placeholder: `PDF page ${page.pageNumber}`,
        sizeBytes: page.transformedSize ?? page.originalSize,
      },
    })),
  ];
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${oneDecimal(bytes / 1024)}KB`;
  if (bytes < 1024 * 1024 * 1024) return `${oneDecimal(bytes / (1024 * 1024))}MB`;
  return `${oneDecimal(bytes / (1024 * 1024 * 1024))}GB`;
}

function oneDecimal(value: number): string {
  return value.toFixed(1).replace(/\.0$/u, "");
}
