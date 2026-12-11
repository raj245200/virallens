import assert from "node:assert/strict";
import { test } from "node:test";
import { createCanvas, PDFDocument, type SKRSContext2D } from "@napi-rs/canvas";
import { extract } from "./pdf.ts";

test("OCR extracts image-only text and preserves the original page number", async () => {
  const scan = createCanvas(1000, 250);
  const context = scan.getContext("2d");
  context.fillStyle = "white";
  context.fillRect(0, 0, 1000, 250);
  context.fillStyle = "black";
  context.font = "56px sans-serif";
  context.fillText("Warranty lasts 30 days.", 35, 115);

  const pdf = new PDFDocument();
  pdf.beginPage(500, 125);
  pdf.endPage();
  const page = pdf.beginPage(500, 125) as SKRSContext2D;
  page.drawImage(scan, 0, 0, 500, 125);
  pdf.endPage();

  assert.deepEqual(await extract(pdf.close()), [{ page: 2, text: "Warranty lasts 30 days." }]);
});
