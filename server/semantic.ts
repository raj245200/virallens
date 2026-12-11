import type { Collection } from "mongodb";
import type { LibraryDocument, SemanticIndex } from "./db.ts";
import { retrieve, usesOpeningPassages, type Passage } from "./retrieval.ts";

const dimensions = 256;
const batchSize = 32;
const pending = new Map<string, Promise<SemanticIndex | undefined>>();

type EmbeddingProvider =
  | { name: "Gemini"; model: string; apiKey: string }
  | { name: "Ollama"; model: string };

function configuredProvider(): EmbeddingProvider | undefined {
  const geminiModel = process.env.GEMINI_EMBEDDING_MODEL?.trim();
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (geminiModel) return apiKey ? { name: "Gemini", model: geminiModel, apiKey } : undefined;
  const localModel = process.env.OLLAMA_EMBEDDING_MODEL?.trim();
  if (localModel) return { name: "Ollama", model: localModel };
}

async function embed(provider: EmbeddingProvider, inputs: string[], kind: "query" | "document", timeout: number) {
  const { model } = provider;
  const gemini = provider.name === "Gemini";
  const endpoint = gemini
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`
    : "http://127.0.0.1:11434/api/embed";
  const headers = new Headers({ "Content-Type": "application/json" });
  if (gemini) headers.set("x-goog-api-key", provider.apiKey);
  const response = await fetch(endpoint, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify(gemini ? {
      requests: inputs.map((input) => ({
        model: `models/${model}`,
        outputDimensionality: dimensions,
        content: {
          parts: [{ text: kind === "query" ? `task: question answering | query: ${input}` : `title: none | text: ${input}` }],
        },
      })),
    } : {
      model, dimensions,
      input: model.startsWith("nomic-embed-text") ? inputs.map((input) => `search_${kind}: ${input}`) : inputs,
    }),
  });
  if (!response.ok) throw new Error(`${provider.name} embedding status ${response.status}`);
  const { embeddings } = await response.json();
  if (!Array.isArray(embeddings) || embeddings.length !== inputs.length) throw new Error("Invalid embedding batch");
  return embeddings.map((embedding): number[] => {
    const vector: unknown = gemini ? embedding?.values : embedding;
    if (!Array.isArray(vector) || vector.length !== dimensions || !vector.every((value) => Number.isFinite(value))) {
      throw new Error("Invalid embedding vector");
    }
    const norm = Math.hypot(...vector);
    if (!norm) throw new Error("Empty embedding vector");
    return vector.map((value) => value / norm);
  });
}

function indexDocument(store: Collection<LibraryDocument>, document: LibraryDocument, provider: EmbeddingProvider, indexModel: string) {
  const { _id, owner, revision } = document;
  const key = `${indexModel}:${_id}:${revision}`;
  const existing = pending.get(key);
  if (existing) return existing;
  const filter = { _id, owner, revision };
  const indexing = (async () => {
    const vectors: number[][] = [];
    for (let offset = 0; offset < document.passages.length; offset += batchSize) {
      if (!await store.findOne(filter, { projection: { _id: 1 } })) return;
      const input = document.passages.slice(offset, offset + batchSize).map(({ text }) => text);
      vectors.push(...await embed(provider, input, "document", 20_000));
    }
    const semanticIndex = { model: indexModel, vectors };
    const update = await store.updateOne(filter, { $set: { semanticIndex } });
    if (update.matchedCount) return semanticIndex;
  })().catch(() => {
    console.warn(`${provider.name} document embedding failed. Keyword search is still available.`);
    return undefined;
  }).finally(() => pending.delete(key));
  pending.set(key, indexing);
  return indexing;
}

function rankSemantic(query: number[], candidates: { passage: Passage; vector: number[] }[], lexical: Passage[], minimumSimilarity: number) {
  const ranked = candidates
    .filter(({ vector }) => vector.length === query.length)
    .map(({ passage, vector }) => ({
      passage, score: query.reduce((sum, value, index) => sum + value * vector[index], 0),
    }))
    .sort((a, b) => b.score - a.score);
  const cutoff = Math.max(minimumSimilarity, (ranked[0]?.score ?? 0) - 0.16);
  const semantic = ranked.filter(({ score }) => score >= cutoff).map(({ passage }) => passage);
  return [...new Set([...lexical.slice(0, 2), ...semantic.slice(0, 5), ...lexical])].slice(0, 6);
}

export async function findEvidence(question: string, library: LibraryDocument[], store: Collection<LibraryDocument>) {
  const searchDocuments = library.map((document) => ({
    document,
    passages: document.passages.map((passage) => ({
      document: document._id, name: document.name, revision: document.revision, ...passage,
    })),
  }));
  const allPassages = searchDocuments.flatMap(({ passages }) => passages);
  const lexical = retrieve(question, allPassages);
  const provider = configuredProvider();
  if (!provider || !allPassages.length || usesOpeningPassages(question)) return { sources: lexical };
  const indexModel = provider.name === "Gemini" ? `gemini:${provider.model}:qa:${dimensions}` : provider.model;

  const indexes = new Map<string, SemanticIndex>();
  const unindexed = library.filter(({ _id, semanticIndex, passages }) => {
    if (semanticIndex?.model !== indexModel || semanticIndex.vectors.length !== passages.length) return passages.length > 0;
    indexes.set(_id, semanticIndex);
    return false;
  });
  let remaining = unindexed.length;
  const jobs = unindexed.slice(0, 4).map(async (document) => {
    const index = await indexDocument(store, document, provider, indexModel);
    if (index) indexes.set(document._id, index);
    remaining--;
  });
  const indexWait = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 7_000);
    void Promise.all(jobs).then(() => { clearTimeout(timer); resolve(); });
  });
  const [query] = await Promise.all([
    embed(provider, [question], "query", 7_000).then(([vector]) => vector).catch(() => undefined),
    indexWait,
  ]);
  if (!query) return { sources: lexical, indexing: remaining > 0 };

  const candidates = searchDocuments.flatMap(({ document, passages }) => {
    const index = indexes.get(document._id);
    return index ? passages.map((passage, offset) => ({ passage, vector: index.vectors[offset] })) : [];
  });
  const minimumSimilarity = provider.name === "Gemini" ? 0.51 : 0.53;
  return { sources: rankSemantic(query, candidates, lexical, minimumSimilarity), indexing: remaining > 0 };
}
