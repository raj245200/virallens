import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Canvas } from "@napi-rs/canvas";
import type { PDFPageProxy } from "pdfjs-dist";
import type { Worker } from "tesseract.js";

export class PdfInputError extends Error {}

const maxScanPages = 8;
type CanvasFactory = {
  create(width: number, height: number): { canvas: Canvas };
  destroy(surface: { canvas: Canvas }): void;
};

function withDeadline<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new PdfInputError("OCR took too long. Split the scan into smaller PDFs and try again."));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function createOcrWorker() {
  const { createWorker } = await import("tesseract.js");
  const languageDirectory = dirname(fileURLToPath(import.meta.resolve("@tesseract.js-data/eng")));
  return createWorker("eng", undefined, {
    langPath: join(languageDirectory, "4.0.0"),
    cacheMethod: "none",
    // Tesseract rejects the job promise before calling this handler.
    errorHandler: () => {},
  });
}

async function readScannedPage(page: PDFPageProxy, factory: CanvasFactory, worker: Worker, signal: AbortSignal) {
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(2.5, 2_300 / Math.max(natural.width, natural.height));
  const viewport = page.getViewport({ scale });
  const surface = factory.create(Math.ceil(viewport.width), Math.ceil(viewport.height));
  let image: Buffer;
  try {
    const render = page.render({ canvas: surface.canvas as unknown as HTMLCanvasElement, viewport });
    try {
      await withDeadline(render.promise, signal);
      image = surface.canvas.toBuffer("image/png");
    } finally {
      if (signal.aborted) render.cancel();
    }
  } finally {
    factory.destroy(surface);
  }
  const result = await withDeadline(worker.recognize(image), signal);
  return result.data.text.trim();
}

export async function extract(bytes: Buffer) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), useSystemFonts: false });
  let worker: Promise<Worker> | undefined;
  let deadline: AbortSignal | undefined;
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 300) throw new PdfInputError("Use a PDF with up to 300 pages.");
    const passages: { page: number; text: string }[] = [];
    let totalText = 0;
    let scannedPages = 0;
    for (let page = 1; page <= pdf.numPages; page++) {
      const pdfPage = await pdf.getPage(page);
      const content = await pdfPage.getTextContent();
      const lines: string[] = [];
      let line = "";
      let previousY: number | undefined;
      for (const item of content.items) {
        if (!("str" in item)) continue;
        const y = item.transform[5];
        if (previousY !== undefined && Math.abs(y - previousY) > 3 && line.trim()) {
          lines.push(line.trim());
          line = "";
        }
        line += `${item.str} `;
        previousY = y;
        if (item.hasEOL && line.trim()) {
          lines.push(line.trim());
          line = "";
        }
      }
      if (line.trim()) lines.push(line.trim());
      let text = lines.join("\n");
      if (!text && (await pdfPage.getOperatorList()).fnArray.length > 0) {
        if (++scannedPages > maxScanPages) {
          throw new PdfInputError(`This PDF needs OCR on more than ${maxScanPages} pages. Split it into smaller PDFs or upload a searchable copy.`);
        }
        deadline ??= AbortSignal.timeout(22_000);
        worker ??= createOcrWorker();
        const ready = await withDeadline(worker, deadline);
        text = await readScannedPage(pdfPage, pdf.canvasFactory as CanvasFactory, ready, deadline);
      }
      totalText += text.length;
      if (totalText > 1_000_000) throw new PdfInputError("The PDF contains too much text.");
      for (let offset = 0; offset < text.length; offset += 700) {
        passages.push({ page, text: text.slice(offset, offset + 900) });
        if (offset + 900 >= text.length) break;
      }
      pdfPage.cleanup();
    }
    if (!passages.length) throw new PdfInputError("No readable text was found. Try a clearer English scan or a searchable PDF.");
    return passages;
  } finally {
    if (worker) void worker.then((ocr) => ocr.terminate()).catch(() => {});
    await task.destroy();
  }
}
