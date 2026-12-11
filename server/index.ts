import express from "express";
import { randomUUID } from "node:crypto";
import { extract, PdfInputError } from "./pdf.ts";
import { answer } from "./retrieval.ts";
import { findEvidence } from "./semantic.ts";
import { connectDatabase } from "./db.ts";
import { configureAuth } from "./auth.ts";
import { maxPdfBytes, maxPdfMiB } from "../lib/pdf-limits.ts";

const database = await connectDatabase();
const { documents } = database;

const app = express();
const allowedOrigins = new Set(process.env.APP_ORIGIN
  ? [process.env.APP_ORIGIN]
  : ["http://127.0.0.1:3000", "http://localhost:3000"]);
app.disable("x-powered-by");
app.use("/api", (_req, res, next) => {
  res.set("Cache-Control", "no-store");
  next();
});
app.use("/api", (req, res, next) => {
  const origin = req.get("origin");
  if (origin && !allowedOrigins.has(origin)) {
    return res.status(403).json({ error: "Unexpected request origin." });
  }
  next();
});
app.use(express.json({ limit: "8kb" }));

configureAuth(app, database);

app.get("/api/documents", async (_req, res) => {
  const library = await documents.find({ owner: res.locals.user._id }, { projection: { name: 1 } }).sort({ name: 1 }).toArray();
  res.json(library.map(({ _id, name }) => ({ id: _id, name })));
});

app.post("/api/documents", express.raw({ type: "application/pdf", limit: maxPdfBytes, inflate: false }), async (req, res) => {
  const owner = res.locals.user._id;
  const replace = typeof req.query.replace === "string" ? req.query.replace : undefined;
  const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
  if (!name || name.length > 200 || !name.toLowerCase().endsWith(".pdf") ||
      !Buffer.isBuffer(req.body) || req.body.subarray(0, 5).toString() !== "%PDF-") {
    return res.status(400).json({ error: "Choose a PDF file with a valid filename." });
  }
  const revision = randomUUID();
  const original = replace && await documents.findOne({ _id: replace, owner }, { projection: { revision: 1 } });
  if (replace && !original) return res.status(404).json({ error: "Document not found." });
  let passages;
  try {
    passages = await extract(req.body);
  } catch (error) {
    const message = error instanceof PdfInputError
      ? error.message : "Could not read this PDF. Check that it opens without a password.";
    return res.status(422).json({ error: message });
  }
  const document = replace || randomUUID();
  if (original) {
    const updated = await documents.updateOne({ _id: document, owner, revision: original.revision }, {
      $set: { name, revision, passages },
      $unset: { semanticIndex: "" },
    });
    if (!updated.matchedCount) {
      return res.status(409).json({ error: "This document changed while uploading. Refresh and try again." });
    }
  } else {
    await documents.insertOne({ _id: document, owner, name, revision, passages });
  }
  res.status(201).json({ id: document, name });
});

app.delete("/api/documents/:id", async (req, res) => {
  const deleted = await documents.deleteOne({ _id: req.params.id, owner: res.locals.user._id });
  if (!deleted.deletedCount) return res.status(404).json({ error: "Document not found." });
  res.status(204).end();
});

app.post("/api/chat", async (req, res) => {
  const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  if (!question || question.length > 800) return res.status(400).json({ error: "Enter a question of up to 800 characters." });
  const owner = res.locals.user._id;
  const library = await documents.find({ owner }).toArray();
  const { sources: candidates, indexing } = await findEvidence(question, library, documents);
  const result = await answer(question, candidates);
  const revisions = new Map(candidates.map(({ document, revision }) => [document, revision]));
  const current = revisions.size ? await documents.countDocuments({
    owner, $or: [...revisions].map(([_id, revision]) => ({ _id, revision })),
  }) : 0;
  if (current !== revisions.size) {
    return res.status(409).json({ error: "Your documents changed during this request. Ask again." });
  }
  res.json(indexing && !result.sources.length
    ? { ...result, notice: "Still indexing your documents for matching by meaning. Try this question again shortly." }
    : result);
});

const errors: express.ErrorRequestHandler = (error, _req, res, _next) => {
  if (error.status === 413) return void res.status(413).json({ error: `Upload a PDF up to ${maxPdfMiB} MB.` });
  if (error.status >= 400 && error.status < 500) return void res.status(error.status).json({ error: "Invalid request." });
  res.status(500).json({ error: "Something went wrong." });
};
app.use(errors);
app.listen(4000, "127.0.0.1", () => console.log("API listening on http://127.0.0.1:4000"));
