import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { answer, retrieve, type Passage } from "./retrieval.ts";

const policy: Passage = {
  document: "policy",
  name: "policy.pdf",
  revision: "2",
  page: 3,
  text: "The cancellation policy requires a written request within 30 days.",
};

function setProviders(context: TestContext, ollamaModel?: string, geminiKey?: string) {
  const values = {
    OPENAI_API_KEY: "test-only",
    OLLAMA_MODEL: ollamaModel,
    GEMINI_API_KEY: geminiKey,
    GEMINI_MODEL: undefined,
  };
  const previous = Object.entries(values).map(([name, value]) => {
    const saved = process.env[name];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    return [name, saved] as const;
  });
  context.after(() => {
    for (const [name, value] of previous) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
}

test("retrieval ranks evidence and abstains on an unrelated question", () => {
  assert.deepEqual(retrieve("What is the cancellation policy?", [policy]), [policy]);
  assert.deepEqual(retrieve("Could you explain the cancellation policy in detail and help clarify the available options?", [policy]), [policy]);
  assert.deepEqual(retrieve("What is the warranty period?", [policy]), []);
});

test("overview questions select representative passages across documents and pages", () => {
  const samePage = { ...policy, text: "Additional text on the same page." };
  const laterPage = { ...policy, page: 4 };
  const manual = { ...policy, document: "manual", name: "manual.pdf" };
  for (const question of ["What is this document about?", "Summarize this PDF", "Give me an overview"]) {
    assert.deepEqual(retrieve(question, [policy, samePage, laterPage, manual]), [policy, manual, laterPage]);
  }
});

test("résumé identity questions retrieve the résumé opening without name keywords", () => {
  const resume = { ...policy, document: "candidate", name: "candidate.pdf", page: 1, text: "EXAMPLE CANDIDATE\nEDUCATION\nExample University" };
  const later = { ...resume, page: 2, text: "Professional references" };
  for (const question of ["For which person is this resume shared?", "Whose résumé is this?", "Who is this CV for?", "What is the person name?"]) {
    assert.deepEqual(retrieve(question, [policy, resume, later]), [resume]);
  }
  assert.deepEqual(retrieve("What coding languages are listed on this resume?", [resume]), []);
});

test("the model can only return verbatim quotes from retrieved sources", async (context) => {
  setProviders(context);
  context.mock.method(globalThis, "fetch", async () => Response.json({
    choices: [{ message: { content: JSON.stringify({
      quotes: [
        { source: 1, quote: "within 30 days" },
        { source: 1, quote: "within 90 days" },
        { source: 2, quote: "within 30 days" },
      ],
    }) } }],
  }));
  assert.deepEqual(await answer("What is the deadline?", [policy]), {
    mode: "quotes",
    sources: [{ ...policy, text: "within 30 days" }],
  });
});

test("quotes that flatten PDF line wraps display the original source text", async (context) => {
  setProviders(context, "qwen2.5:3b");
  const scanned = { ...policy, text: policy.text.replace("within 30", "within\n30") };
  context.mock.method(globalThis, "fetch", async () => Response.json({
    message: { content: JSON.stringify({ quotes: [{ source: 1, quote: "within 30 days." }] }) },
  }));
  assert.deepEqual(await answer("What is the cancellation deadline?", [scanned]), {
    mode: "quotes",
    sources: [{ ...scanned, text: "within\n30 days." }],
  });
});

test("exhausted API credits fall back to local passages", async (context) => {
  setProviders(context);
  context.mock.method(console, "warn", () => {});
  context.mock.method(globalThis, "fetch", async () => Response.json({
    error: { code: "credit_balance_exhausted" },
  }, { status: 429 }));
  assert.deepEqual(await answer("What is the deadline?", [policy]), {
    mode: "matches",
    sources: [policy],
    notice: "AI answers are temporarily unavailable. Showing matching passages.",
  });
});

test("Ollama's empty or unusable quotes keep the retrieved citations visible", async (context) => {
  setProviders(context, "qwen2.5:3b");
  const replies = [[], [{ source: 1, quote: "within 90 days" }]];
  context.mock.method(globalThis, "fetch", async () => Response.json({
    message: { content: JSON.stringify({ quotes: replies.shift() }) },
  }));
  for (let index = 0; index < 2; index++) {
    const result = await answer("What is the deadline?", [policy]);
    assert.equal(result.mode, "matches");
    assert.deepEqual(result.sources, [policy]);
  }
});

test("Ollama takes precedence and receives no OpenAI credentials", async (context) => {
  setProviders(context, "qwen2.5:3b");
  const fetchMock = context.mock.method(globalThis, "fetch", async () => Response.json({
    message: { content: JSON.stringify({ quotes: [{ source: 1, quote: "within 30 days" }] }) },
  }));
  assert.deepEqual(await answer("What is the cancellation deadline?", [policy]), {
    mode: "quotes",
    sources: [{ ...policy, text: "within 30 days" }],
  });
  const [url, init] = fetchMock.mock.calls[0].arguments as Parameters<typeof fetch>;
  assert.equal(url, "http://127.0.0.1:11434/api/chat");
  assert.equal(new Headers(init?.headers).has("authorization"), false);
  assert.equal(JSON.parse(String(init?.body)).model, "qwen2.5:3b");
});

test("Gemini is selected explicitly and uses the free-tier default with verified quotes", async (context) => {
  setProviders(context, "qwen2.5:3b", "gemini-test-only");
  const fetchMock = context.mock.method(globalThis, "fetch", async () => Response.json({
    candidates: [{ content: { parts: [{ thought: true, text: "Ignore this thought." }, { text: JSON.stringify({
      quotes: [{ source: 1, quote: "within 30 days" }, { source: 1, quote: "within 60 days" }],
    }) }] } }],
  }));
  assert.deepEqual(await answer("What is the deadline?", [policy]), {
    mode: "quotes", sources: [{ ...policy, text: "within 30 days" }],
  });
  const [url, init] = fetchMock.mock.calls[0].arguments as Parameters<typeof fetch>;
  assert.equal(url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent");
  assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "gemini-test-only");
  assert.equal(new Headers(init?.headers).has("authorization"), false);
  const body = JSON.parse(String(init?.body));
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(body.generationConfig.responseJsonSchema.required, ["quotes"]);
});

test("Gemini quota errors fall back to passages without sending another provider request", async (context) => {
  setProviders(context, "qwen2.5:3b", "gemini-test-only");
  context.mock.method(console, "warn", () => {});
  const fetchMock = context.mock.method(globalThis, "fetch", async () => Response.json({
    error: { code: 429 },
  }, { status: 429 }));
  const reply = await answer("What is the deadline?", [policy]);
  assert.equal(reply.mode, "matches");
  assert.deepEqual(reply.sources, [policy]);
  assert.equal(fetchMock.mock.callCount(), 1);
});
