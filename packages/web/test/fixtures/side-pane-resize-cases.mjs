import { createRequire } from "node:module";
import { createPdf } from "./preview-pdf.ts";

const JSZip = createRequire(import.meta.resolve("docx-preview"))("jszip");

// 仅生成本测试使用的空白文档和静音音频，避免读取本机文件或访问网络。
async function documentBytes() {
  const zip = new JSZip();
  zip.file(
    "_rels/.rels",
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  );
  zip.file(
    "[Content_Types].xml",
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  );
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Resize fixture</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>',
  );
  return zip.generateAsync({ type: "base64" });
}

async function slideBytes() {
  const zip = new JSZip();
  const ppt = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  zip.file(
    "ppt/presentation.xml",
    `<p:presentation xmlns:p="${ppt}" xmlns:r="${rel}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/slide" Target="slides/slide1.xml"/></Relationships>`,
  );
  zip.file("ppt/slides/slide1.xml", `<p:sld xmlns:p="${ppt}"><p:cSld><p:spTree/></p:cSld></p:sld>`);
  return zip.generateAsync({ type: "base64" });
}

async function spreadsheetBytes() {
  const zip = new JSZip();
  const sheets = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const sheetIds = [1, 2];
  zip.file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Default Extension="xml" ContentType="application/xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
      ${sheetIds.map((i) => `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}
    </Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<workbook xmlns="${sheets}" xmlns:r="${rel}"><sheets>${sheetIds.map((i) => `<sheet name="Sheet${i}" sheetId="${i}" r:id="rId${i}"/>`).join("")}</sheets></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetIds.map((i) => `<Relationship Id="rId${i}" Type="${rel}/worksheet" Target="worksheets/sheet${i}.xml"/>`).join("")}</Relationships>`,
  );
  for (const i of sheetIds) {
    zip.file(
      `xl/worksheets/sheet${i}.xml`,
      `<worksheet xmlns="${sheets}"><sheetData><row r="1"><c r="A1"><v>${i}</v></c></row></sheetData></worksheet>`,
    );
  }
  return zip.generateAsync({ type: "base64" });
}

function silentWav() {
  const wav = Buffer.alloc(8044, 128);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(8000, 40);
  return wav.toString("base64");
}

export async function resizeCases() {
  return [
    {
      title: "large.md",
      type: "text",
      language: "markdown",
      content: "一段正文和 `src/long-file.ts`。".repeat(16).concat("\n\n").repeat(600),
      selector: "[data-markdown-preview]",
    },
    {
      title: "sample.ts",
      type: "text",
      language: "typescript",
      content: "export const value = 1;\n".repeat(200),
      selector: '[data-language="typescript"]',
    },
    {
      title: "diff.ts",
      type: "multi-file-diff",
      beforeContent: "const a = 1;",
      afterContent: "const a = 2;",
      selector: "[data-diff-viewer]",
    },
    {
      title: "source.patch",
      type: "patch",
      patch: "--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old\n+new\n",
      selector: "[data-diff-viewer]",
    },
    {
      title: "site.html",
      type: "text",
      language: "html",
      content: "<p>Resize fixture</p>",
      selector: 'iframe[data-testid="visual-artifact-iframe"]',
    },
    {
      title: "sample.png",
      type: "image",
      mediaType: "image/png",
      dataBase64:
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      selector: 'img[src^="data:image/png"]',
    },
    {
      title: "figure.svg",
      type: "text",
      language: "xml",
      content: '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      selector: 'iframe[data-testid="visual-artifact-iframe"]',
    },
    {
      title: "sample.wav",
      type: "media",
      kind: "audio",
      mediaType: "audio/wav",
      dataBase64: silentWav(),
      selector: "audio",
    },
    {
      title: "sample.docx",
      type: "file",
      dataBase64: await documentBytes(),
      selector: "[data-docx-render-root] section",
    },
    {
      title: "sample.pdf",
      type: "pdf",
      mediaType: "application/pdf",
      dataBase64: Buffer.from(createPdf()).toString("base64"),
      selector: ".react-pdf__Page canvas",
    },
    {
      title: "sample.xlsx",
      type: "file",
      dataBase64: await spreadsheetBytes(),
      selector: '[data-office-preview-kind="excel"] [title="Sheet2"]',
    },
    {
      title: "sample.pptx",
      type: "pptx",
      dataBase64: await slideBytes(),
      selector: '[data-lcode-pptx-render-surface="true"] > *',
    },
    { title: "terminal", selector: ".terminal-xterm-shell .xterm" },
    { title: "git", selector: '[data-testid="git-review-side-pane"]' },
    { title: "plan", selector: '[data-plan-detail-tool-call-id="plan-B"]' },
  ];
}
