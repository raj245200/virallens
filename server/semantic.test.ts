import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Collection } from "mongodb";
import type { LibraryDocument } from "./db.ts";
import { findEvidence } from "./semantic.ts";

function setEmbeddingEnvironment(context: TestContext, settings: Record<string, string | undefined>) {
  const previous = Object.entries(settings).map(([key, value]) => {
    const saved = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    return [key, saved] as const;
  });
  context.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

test("semantic search finds paraphrased questions and stores vectors for the current revision", async (context) => {
  setEmbeddingEnvironment(context, { OLLAMA_EMBEDDING_MODEL: "nomic-embed-text", GEMINI_EMBEDDING_MODEL: undefined });
  const document: LibraryDocument = {
    _id: "resume", owner: "owner", name: "resume.pdf", revision: "current",
    passages: [{ page: 1, text: "Bachelor of Technology" }, { page: 2, text: "Cycling club" }],
  };
  const expectedFilter = { _id: "resume", owner: "owner", revision: "current" };
  const store = {
    async findOne(filter: unknown) {
      assert.deepEqual(filter, expectedFilter);
      return document;
    },
    async updateOne(filter: unknown, update: { $set: { semanticIndex: LibraryDocument["semanticIndex"] } }) {
      assert.deepEqual(filter, expectedFilter);
      document.semanticIndex = update.$set.semanticIndex;
      return { matchedCount: 1 };
    },
  } as unknown as Collection<LibraryDocument>;
  const fetchMock = context.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    const { input } = JSON.parse(String(init.body)) as { input: string[] };
    return Response.json({
      embeddings: input.map((text) => {
        const vector = Array<number>(256).fill(0);
        vector[text.includes("Cycling") ? 1 : 0] = 1;
        return vector;
      }),
    });
  });
  const first = await findEvidence("What qualifications does this person have?", [document], store);
  assert.deepEqual(first.sources.map(({ page }) => page), [1]);
  assert.equal(document.semanticIndex?.vectors.length, 2);
  const second = await findEvidence("What training did they complete?", [document], store);
  assert.deepEqual(second.sources.map(({ page }) => page), [1]);
  assert.equal(fetchMock.mock.callCount(), 3);
});

test("Gemini replaces vectors from another model and embeds queries and passages separately", async (context) => {
  setEmbeddingEnvironment(context, {
    OLLAMA_EMBEDDING_MODEL: "nomic-embed-text",
    GEMINI_EMBEDDING_MODEL: "gemini-embedding-2",
    GEMINI_API_KEY: "test-only",
  });
  const vector = [1, ...Array<number>(255).fill(0)];
  const document: LibraryDocument = {
    _id: "warranty", owner: "owner", name: "manual.pdf", revision: "current",
    passages: [{ page: 4, text: "Warranty lasts thirty days." }],
    semanticIndex: { model: "nomic-embed-text", vectors: [vector] },
  };
  const store = {
    async findOne() { return document; },
    async updateOne(_filter: unknown, update: { $set: { semanticIndex: LibraryDocument["semanticIndex"] } }) {
      document.semanticIndex = update.$set.semanticIndex;
      return { matchedCount: 1 };
    },
  } as unknown as Collection<LibraryDocument>;
  const fetchMock = context.mock.method(globalThis, "fetch", async () => Response.json({
    embeddings: [{ values: vector }],
  }));
  const result = await findEvidence("How long does protection last?", [document], store);
  assert.deepEqual(result.sources.map(({ page }) => page), [4]);
  assert.equal(document.semanticIndex?.model, "gemini:gemini-embedding-2:qa:256");
  const requests = fetchMock.mock.calls.map(({ arguments: args }) => {
    const [url, init] = args as Parameters<typeof fetch>;
    assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:batchEmbedContents");
    assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test-only");
    const { requests } = JSON.parse(String(init?.body));
    assert.equal(requests[0].outputDimensionality, 256);
    return requests[0].content.parts[0].text;
  });
  assert.deepEqual(requests.sort(), [
    "task: question answering | query: How long does protection last?",
    "title: none | text: Warranty lasts thirty days.",
  ]);
  await findEvidence("How long does protection last?", [document], store);
  assert.equal(fetchMock.mock.callCount(), 3);
});
