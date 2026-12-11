"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { maxPdfBytes, maxPdfMiB } from "../lib/pdf-limits";

type Document = { id: string; name: string };
type Source = { document: string; name: string; revision: string; page: number; text: string };
type Result = { mode: "none" | "matches" | "quotes"; sources: Source[]; notice?: string };
type Turn = { question: string; result: Result };
type Operation = "auth" | "verify" | "upload" | "replace" | "delete" | "ask" | "logout";
type Scope = "account" | "library" | "chat";

const prompts = ["Give me an overview", "What are the key details?", "What dates or deadlines are mentioned?"];
const operationScope: Record<Operation, Scope> = {
  auth: "account", verify: "account", logout: "account",
  upload: "library", replace: "library", delete: "library", ask: "chat",
};

class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api/${path}`, options);
  if (response.status === 204) return undefined as T;
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new ApiError(body?.error ?? "The request could not be completed. Try again.", response.status);
  }
  return response.json();
}

function post(data: unknown) {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data) };
}

function FileMark() {
  return <span className="file-mark" aria-hidden="true"><span /><span /><span /></span>;
}

function ErrorNotice({ message }: { message?: string }) {
  return message ? <p className="notice notice-error" role="alert">{message}</p> : null;
}

export default function Home() {
  const [email, setEmail] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [signup, setSignup] = useState(false);
  const [authEmail, setAuthEmail] = useState("");
  const [challenge, setChallenge] = useState<{ challengeId: string; email: string } | null>(null);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [question, setQuestion] = useState("");
  const [operation, setOperation] = useState<Operation | null>(null);
  const [error, setError] = useState<{ scope: Scope; message: string } | null>(null);
  const [libraryMessage, setLibraryMessage] = useState("");
  const [dragging, setDragging] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const questionInput = useRef<HTMLInputElement>(null);
  const stream = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);
  const busy = operation !== null;
  const asking = operation === "ask";
  const libraryBusy = operation && operationScope[operation] === "library";

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const session = await api<{ email: string }>("session");
        if (!active) return;
        setEmail(session.email);
        const library = await api<Document[]>("documents");
        if (active) setDocuments(library);
      } catch (err) {
        if (active && !(err instanceof ApiError && err.status === 401)) {
          setError({ scope: "account", message: "Couldn’t load your workspace. Refresh to try again." });
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (stream.current && (turns.length || asking)) stream.current.scrollTop = stream.current.scrollHeight;
  }, [turns.length, asking]);

  function clearSession() {
    setEmail(null);
    setAuthEmail("");
    setSignup(false);
    setChallenge(null);
    setTurns([]);
    setDocuments([]);
    setQuestion("");
    setLibraryMessage("");
  }

  async function run(next: Operation, action: () => Promise<void>) {
    if (busy) return;
    setOperation(next);
    setError(null);
    try {
      await action();
    } catch (err) {
      if (email && err instanceof ApiError && err.status === 401) {
        clearSession();
        setError({ scope: "account", message: "Your session expired. Sign in to continue." });
      } else {
        setError({
          scope: operationScope[next],
          message: err instanceof ApiError ? err.message : "Couldn’t connect to the app. Try again.",
        });
      }
    } finally {
      setOperation(null);
    }
  }

  function authenticate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setAuthEmail(String(form.get("email") ?? ""));
    void run("auth", async () => {
      const pending = await api<{ challengeId: string; email: string }>(signup ? "signup" : "login", post(Object.fromEntries(form)));
      setChallenge(pending);
    });
  }

  function verifyCode(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!challenge) return;
    const code = new FormData(event.currentTarget).get("code");
    void run("verify", async () => {
      const user = await api<{ email: string }>("verify-otp", post({ challengeId: challenge.challengeId, code }));
      setChallenge(null);
      setEmail(user.email);
      setDocuments(await api<Document[]>("documents"));
    });
  }

  function upload(file: File | undefined, replace?: string) {
    if (busy || !file) return;
    setLibraryMessage("");
    if (!file.name.toLowerCase().endsWith(".pdf")) {
      setError({ scope: "library", message: "Choose a file with a .pdf extension." });
      return;
    }
    if (file.size > maxPdfBytes) {
      setError({
        scope: "library",
        message: `This PDF is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Choose a PDF up to ${maxPdfMiB} MB.`,
      });
      return;
    }
    void run(replace ? "replace" : "upload", async () => {
      const query = new URLSearchParams({ name: file.name });
      if (replace) query.set("replace", replace);
      const saved = await api<Document>(`documents?${query}`, {
        method: "POST", headers: { "Content-Type": "application/pdf" }, body: file,
      });
      setDocuments((previous) => [
        ...previous.filter(({ id }) => id !== saved.id), saved,
      ].sort((a, b) => a.name.localeCompare(b.name)));
      if (replace) setTurns([]);
      setLibraryMessage(replace ? "PDF replaced. You can ask about the new version." : "PDF added. You can ask about it now.");
    });
  }

  function remove(document: Document) {
    if (!window.confirm(`Delete “${document.name}”? This removes it from your library.`)) return;
    setLibraryMessage("");
    void run("delete", async () => {
      await api(`documents/${document.id}`, { method: "DELETE" });
      setTurns([]);
      setDocuments((previous) => previous.filter(({ id }) => id !== document.id));
      setLibraryMessage("PDF deleted.");
    });
  }

  function ask(draft: string) {
    const text = draft.trim();
    if (!text || busy || documents.length === 0) return;
    setQuestion(text);
    void run("ask", async () => {
      const result = await api<Result>("chat", post({ question: text }));
      setTurns((previous) => [...previous, { question: text, result }]);
      setQuestion("");
    }).then(() => questionInput.current?.focus());
  }

  function errorFor(scope: Scope) {
    return error?.scope === scope ? error.message : undefined;
  }

  return (
    <>
      <header className="site-header">
        <div className="workspace-width flex min-h-16 items-center justify-between gap-3">
          <div className="brand"><span className="brand-mark"><FileMark /></span>ViralLens</div>
          {email && <div className="account">
            <span className="account-email" title={email}>{email}</span>
            <button className="button button-secondary" type="button" disabled={busy}
              onClick={() => void run("logout", async () => {
                await api("logout", { method: "POST" });
                clearSession();
              })}>{operation === "logout" ? "Signing out…" : "Sign out"}</button>
          </div>}
        </div>
      </header>

      <main className="workspace-width pb-10">
        {loading ? <p className="loading-panel panel" role="status">Opening your workspace…</p> : !email ? (
          <div className="welcome-layout">
            <div className="welcome-copy">
              <h1>Chat with your documents</h1>
              <p>Upload a PDF, ask a question, and see the pages behind each answer.</p>
            </div>
            <section className="panel auth-panel" aria-labelledby="auth-title">
              <h2 id="auth-title">{challenge ? "Check your email" : signup ? "Create your account" : "Sign in"}</h2>
              <ErrorNotice message={errorFor("account")} />
              {challenge ? <>
                <p className="auth-help">Enter the six-digit code sent to <strong className="break-all">{challenge.email}</strong>. It expires in 10 minutes.</p>
                <form className="auth-form" onSubmit={verifyCode}>
                  <label>Verification code
                    <input className="field otp" name="code" autoFocus autoComplete="one-time-code" inputMode="numeric"
                      pattern="[0-9]{6}" maxLength={6} placeholder="000000" required disabled={busy} />
                  </label>
                  <button className="button button-primary" disabled={busy}>
                    {operation === "verify" ? "Verifying…" : signup ? "Verify and create account" : "Verify and sign in"}
                  </button>
                </form>
                <button className="text-button" type="button" disabled={busy}
                  onClick={() => { setChallenge(null); setError(null); }}>Use a different email or request a new code</button>
              </> : <>
                <form className="auth-form" onSubmit={authenticate}>
                  <label>Email
                    <input className="field" name="email" type="email" autoComplete="email" defaultValue={authEmail}
                      placeholder="you@example.com" required disabled={busy} />
                  </label>
                  <label>Password
                    <input className="field" name="password" type="password" minLength={12} maxLength={128}
                      autoComplete={signup ? "new-password" : "current-password"} required disabled={busy} />
                    {signup && <span className="field-help">Use at least 12 characters.</span>}
                  </label>
                  <button className="button button-primary" disabled={busy}>
                    {operation === "auth" ? "Sending code…" : signup ? "Email me a verification code" : "Email me a sign-in code"}
                  </button>
                </form>
                <div className="auth-switch">
                  {signup ? "Already have an account?" : "New to ViralLens?"}{" "}
                  <button className="text-button" type="button" disabled={busy}
                    onClick={() => { setSignup(!signup); setError(null); }}>{signup ? "Sign in" : "Create an account"}</button>
                </div>
              </>}
            </section>
          </div>
        ) : (
          <>
            <div className="workspace-heading">
              <h1>Chat with your documents</h1>
              <p>Ask about your PDFs and check the cited pages.</p>
            </div>
            <ErrorNotice message={errorFor("account")} />
            <div className="workspace-grid">
              <section className="panel library" aria-labelledby="library-title">
                <div className="panel-heading">
                  <h2 id="library-title">Your documents</h2>
                  <span className="count">{documents.length}</span>
                </div>
                <div className="drop-zone" data-dragging={dragging} onDragEnter={(event) => {
                  if (!event.dataTransfer.types.includes("Files")) return;
                  event.preventDefault();
                  dragDepth.current++;
                  if (!busy) setDragging(true);
                }} onDragOver={(event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = busy ? "none" : "copy";
                }} onDragLeave={() => {
                  dragDepth.current = Math.max(0, dragDepth.current - 1);
                  if (dragDepth.current === 0) setDragging(false);
                }} onDrop={(event) => {
                  event.preventDefault();
                  dragDepth.current = 0;
                  setDragging(false);
                  if (busy) return;
                  if (event.dataTransfer.files.length > 1) {
                    setLibraryMessage("");
                    setError({ scope: "library", message: "Drop one PDF at a time." });
                    return;
                  }
                  upload(event.dataTransfer.files[0]);
                }}>
                  <input ref={uploadInput} type="file" accept=".pdf,application/pdf" hidden disabled={busy}
                    onChange={(event) => { upload(event.target.files?.[0]); event.target.value = ""; }} />
                  <button className="button button-primary" type="button" disabled={busy}
                    onClick={() => uploadInput.current?.click()}>{operation === "upload" ? "Reading PDF…" : "Upload PDF"}</button>
                  <p>or drag and drop a PDF</p>
                  <span>Up to {maxPdfMiB} MB per file</span>
                </div>
                <ErrorNotice message={errorFor("library")} />
                <div aria-live="polite">
                  {libraryBusy && <p className="notice">{operation === "delete" ? "Deleting PDF…" : "Reading your PDF. Scans may take longer."}</p>}
                  {!libraryBusy && libraryMessage && <p className="notice notice-success">{libraryMessage}</p>}
                </div>
                {documents.length > 0 && <ul className="document-list">
                  {documents.map((document) => <li className="document-item" key={document.id}>
                    <span className="document-icon"><FileMark /></span>
                    <div className="document-details">
                      <p title={document.name}>{document.name}</p>
                      <div className="document-actions">
                        <label className="text-button file-action" aria-disabled={busy}>
                          Replace
                          <input aria-label={`Replace ${document.name}`} className="sr-only" type="file"
                            accept=".pdf,application/pdf" disabled={busy}
                            onChange={(event) => { upload(event.target.files?.[0], document.id); event.target.value = ""; }} />
                        </label>
                        <button className="text-button delete-action" type="button" aria-label={`Delete ${document.name}`}
                          disabled={busy} onClick={() => remove(document)}>Delete</button>
                      </div>
                    </div>
                  </li>)}
                </ul>}
              </section>

              <section className="panel conversation" aria-labelledby="conversation-title">
                <div className="panel-heading">
                  <h2 id="conversation-title">Document chat</h2>
                  {turns.length > 0 && <button className="text-button" type="button" disabled={busy}
                    onClick={() => { setTurns([]); setQuestion(""); setError(null); questionInput.current?.focus(); }}>Clear chat</button>}
                </div>
                <div className="conversation-stream" ref={stream} aria-label="Conversation" role="log">
                  {turns.length === 0 && !asking && <div className="chat-empty">
                    <span className="empty-mark" aria-hidden="true"><FileMark /></span>
                    <h3>{documents.length ? "Ask a question about your PDFs" : "Start by uploading a PDF"}</h3>
                    {documents.length ? <div className="prompts" aria-label="Suggested questions">
                      {prompts.map((prompt) => <button key={prompt} className="button button-secondary" type="button"
                        disabled={busy} onClick={() => ask(prompt)}>{prompt}</button>)}
                    </div> : <p>Add a document to start asking questions and get page citations.</p>}
                  </div>}
                  {turns.map(({ question: asked, result }, index) => <article className="turn" key={index}>
                    <h3 className="question-bubble">{asked}</h3>
                    <div className="answer">
                      <p className="answer-label">{result.notice ?? {
                        none: "I couldn’t find a matching passage. Try a different question or ask for an overview.",
                        matches: "Potentially relevant passages",
                        quotes: "Answer excerpts",
                      }[result.mode]}</p>
                      {result.sources.map((source, number) => <figure className="citation" key={number}>
                        <blockquote>{source.text}</blockquote>
                        <figcaption><span>{source.name}</span><span className="page-label">Page {source.page}</span></figcaption>
                      </figure>)}
                    </div>
                  </article>)}
                  {asking && <div className="turn"><p className="question-bubble">{question}</p>
                    <p className="search-progress">Searching your documents…</p></div>}
                </div>
                <div className="composer">
                  <ErrorNotice message={errorFor("chat")} />
                  <form onSubmit={(event) => { event.preventDefault(); ask(question); }}>
                    <input ref={questionInput} className="field" aria-label="Question" value={question}
                      placeholder={documents.length ? "Ask your documents a question…" : "Upload a PDF to get started"}
                      onChange={(event) => setQuestion(event.target.value)} maxLength={800} required
                      disabled={!documents.length} readOnly={busy} />
                    <button className="button button-primary" disabled={!documents.length || busy || !question.trim()}>
                      {asking ? "Searching…" : "Ask"}
                    </button>
                  </form>
                </div>
              </section>
            </div>
          </>
        )}
      </main>
    </>
  );
}
