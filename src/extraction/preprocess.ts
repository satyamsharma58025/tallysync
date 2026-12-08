import { PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import sharp from "sharp";
import type {
  DocumentInput,
  LayoutEvidence,
  PreprocessedDocument,
  ProviderContentBlock,
} from "./types";

const MAX_PDF_PAGES = 100;

interface PdfTextItem {
  str?: unknown;
  transform?: unknown;
  width?: unknown;
  height?: unknown;
}

function normalizedCoordinate(value: number, dimension: number) {
  return Math.max(0, Math.min(1, value / dimension));
}

function makeBbox(
  x: number,
  y: number,
  width: number,
  height: number,
  pageWidth: number,
  pageHeight: number,
): [number, number, number, number] {
  return [
    normalizedCoordinate(x, pageWidth),
    normalizedCoordinate(y, pageHeight),
    normalizedCoordinate(x + width, pageWidth),
    normalizedCoordinate(y + height, pageHeight),
  ];
}

async function preprocessPdf(bytes: Uint8Array): Promise<PreprocessedDocument> {
  const source = await PDFDocument.load(bytes);
  const pageCount = source.getPageCount();
  if (pageCount > MAX_PDF_PAGES) {
    throw new Error(`PDFs with more than ${MAX_PDF_PAGES} pages are not supported.`);
  }

  const loadingTask = getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
  });
  try {
    const parsed = await loadingTask.promise;
    const content: ProviderContentBlock[] = [];
    const layout: LayoutEvidence[] = [];
    const ocrFallbackPages: number[] = [];

    for (let pageIndex = 0; pageIndex < pageCount; pageIndex += 1) {
      const pageNumber = pageIndex + 1;
      const page = await parsed.getPage(pageNumber);
      const viewport = page.getViewport({ scale: 1 });
      const textContent = await page.getTextContent();
      const pageEvidence: LayoutEvidence[] = [];

      for (const rawItem of textContent.items) {
        const item = rawItem as PdfTextItem;
        if (typeof item.str !== "string" || !item.str.trim()) continue;
        if (!Array.isArray(item.transform) || item.transform.length < 6) continue;

        const x = Number(item.transform[4]);
        const y = viewport.height - Number(item.transform[5]);
        const width = typeof item.width === "number" ? item.width : 0;
        const height = typeof item.height === "number" ? item.height : 0;
        if (![x, y, width, height].every(Number.isFinite)) continue;

        pageEvidence.push({
          page: pageNumber,
          text: item.str.trim(),
          bbox: makeBbox(x, y, width, height, viewport.width, viewport.height),
        });
      }

      if (pageEvidence.length) {
        layout.push(...pageEvidence);
        const text = pageEvidence
          .map(({ text, bbox }) => `${text}\t${bbox.map((point) => point.toFixed(4)).join(",")}`)
          .join("\n");
        content.push({
          type: "text",
          text: `Page ${pageNumber} embedded text and normalized bounding boxes:\n${text}`,
        });
      } else {
        const singlePage = await PDFDocument.create();
        const [copiedPage] = await singlePage.copyPages(source, [pageIndex]);
        if (!copiedPage) throw new Error(`Unable to split PDF page ${pageNumber}.`);
        singlePage.addPage(copiedPage);
        const pagePdf = await singlePage.save();
        content.push({
          type: "text",
          text: `Page ${pageNumber} has no embedded text. Read the page visually and use OCR-style text recognition.`,
        });
        content.push({
          type: "document",
          source: {
            type: "base64",
            media_type: "application/pdf",
            data: Buffer.from(pagePdf).toString("base64"),
          },
        });
        ocrFallbackPages.push(pageNumber);
      }
      page.cleanup();
    }
    return { content, layout, pageCount, ocrFallbackPages };
  } finally {
    await loadingTask.destroy();
  }
}

export async function preprocessDocument(input: DocumentInput): Promise<PreprocessedDocument> {
  if (!input.bytes.byteLength) throw new Error("Cannot preprocess an empty document.");

  if (input.contentType === "application/pdf") {
    return preprocessPdf(input.bytes);
  }

  if (input.contentType === "image/jpeg" || input.contentType === "image/png") {
    return {
      content: [
        { type: "text", text: "Page 1: read this image and use OCR-style text recognition." },
        {
          type: "image",
          source: {
            type: "base64",
            media_type: input.contentType,
            data: Buffer.from(input.bytes).toString("base64"),
          },
        },
      ],
      layout: [],
      pageCount: 1,
      ocrFallbackPages: [1],
    };
  }

  if (input.contentType === "image/tiff") {
    const png = await sharp(input.bytes).png().toBuffer();
    return preprocessDocument({ bytes: png, contentType: "image/png" });
  }

  if (input.contentType === "text/csv") {
    return {
      content: [{ type: "text", text: `CSV document:\n${Buffer.from(input.bytes).toString("utf8")}` }],
      layout: [],
      pageCount: 1,
      ocrFallbackPages: [],
    };
  }

  throw new Error(`Document content type ${input.contentType} is not supported for extraction.`);
}
