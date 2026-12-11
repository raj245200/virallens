# ViralLens document Q&A

This is a local TypeScript reference implementation for the ViralLens take-home. It uses Next.js and Tailwind CSS for the interface, Express for the API, MongoDB for persistence, and PDF.js for PDF extraction.

## Run locally

Start with the [evaluator instructions](INSTRUCTIONS.md) for fresh setup, sample PDFs, and expected behavior. After configuring `.env` from [the template](.env.example) and running `npm ci`, one command starts Docker services and the app:

```sh
npm run dev:local
```

Open http://localhost:3000. Read your account verification code in [Mailpit](http://127.0.0.1:8025). [Watch the demo](demo/virallens-demo.mp4) or read the [AI setup notes](AI_NOTES.md).

### Bring your own database or SMTP service

Install Node.js 24 or later and start MongoDB or use an Atlas connection string. Create a local `.env` with your MongoDB and SMTP settings:

```dotenv
MONGODB_URI=mongodb://127.0.0.1:27017
MONGODB_DATABASE=viralens_db
SMTP_URL=smtps://username:encoded-password@smtp.example.com:465
SMTP_FROM=ViralLens <verified-sender@example.com>
```

Use the SMTP connection details and verified sender from your mail provider. URL-encode special characters in SMTP credentials. For a provider using STARTTLS on port 587, use `smtp://…:587?requireTLS=true`. [Nodemailer SMTP configuration](https://nodemailer.com/smtp)

### Run MongoDB with Docker

Start Docker Desktop. Add the following MongoDB settings to `.env`, keeping your existing SMTP settings:

```dotenv
MONGODB_ROOT_PASSWORD=<admin-password>
MONGODB_APP_PASSWORD=<app-password>
MONGODB_DATABASE=viralens_db
MONGODB_URI=mongodb://viralens_app:<app-password>@127.0.0.1:27018/viralens_db?authSource=viralens_db
```

Generate two different passwords with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`. Use the same app password in `MONGODB_APP_PASSWORD` and `MONGODB_URI`. Base64url passwords work directly in the URI.

From the project directory run:

```sh
docker compose up -d --wait mongo
```

The app connects through loopback port 27018 as `viralens_app`, which has read/write access to `viralens_db`. The separate `viralens_admin` account is created in `admin`. Docker initializes both users on a new volume. If you reuse a volume, keep its existing credentials or update the database users before changing the Compose passwords. The volume persists across `docker compose down` and subsequent starts. [Docker Official Image for MongoDB](https://github.com/docker-library/docs/blob/master/mongo/README.md)

### Test OTP emails with Mailpit

Start the local SMTP service with `docker compose up -d mailpit`. Add these settings to `.env`:

```dotenv
SMTP_URL=smtp://127.0.0.1:1025
SMTP_FROM=ViralLens <no-reply@example.test>
```

Restart the app, request a signup or sign-in code, and open the Mailpit inbox at http://127.0.0.1:8025. Mailpit captures messages locally. To deliver codes to real inboxes, use your SMTP provider's URL and verified sender in place of the Mailpit settings. [Mailpit Docker documentation](https://mailpit.axllent.org/docs/install/docker/)

### Run the app

From the project directory run:

```sh
npm ci
npm run dev
```

`npm run dev` starts the frontend and API. Open http://localhost:3000 or http://127.0.0.1:3000 and use the same address throughout signup and sign-in. Both addresses are allowed by default. Set `APP_ORIGIN` to the exact browser origin when serving the app at a custom address. Create an account, verify the emailed code, upload a searchable PDF, and ask a question containing terms used in the document.

For sessions and pending codes that survive API restarts, add `JWT_SECRET` to your local `.env`. Generate a value with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Development generates fresh keys at startup when the secret is unset. Production mode requires `JWT_SECRET`.

If you have data from the SQLite version, stop the app and run `npm run migrate:sqlite` once before using the MongoDB version. It reads `data/library.sqlite` and copies accounts, password hashes, documents, and extracted text into the configured MongoDB database. Use an empty target for the initial import. Imported users sign in with their existing credentials and confirm a new email code.

For Gemini answers, create a key in [Google AI Studio](https://aistudio.google.com/apikey) and set `GEMINI_API_KEY` in `.env`. The default model is `gemini-4-hydrogen`, which is available within Gemini's free-tier quotas. Set `GEMINI_MODEL` to override it. The app sends the question and up to six retrieved excerpts to Google for answer generation. Google may use free-tier inputs and outputs to improve its products, so use synthetic or non-sensitive documents for free-tier testing. [Gemini model and pricing](https://aistudio.google.com/docs/models/gemini-4-hydrogen) · [Gemini API terms](https://aistudio.google.com/docs/terms)

For local model-assisted answers, leave `GEMINI_API_KEY` unset, start Ollama, download a model with `ollama pull qwen2.5:3b`, and set `OLLAMA_MODEL=qwen2.5:3b` in `.env`. The backend calls Ollama on `127.0.0.1:11434`. [Ollama chat API](https://docs.ollama.com/api/chat)

For Gemini search by meaning, set `GEMINI_EMBEDDING_MODEL=gemini-embedding-2` and `GEMINI_API_KEY`. Gemini embeds the question and the document passages, including passages that are never used in the final answer. [Gemini embeddings documentation](https://aistudio.google.com/docs/embeddings)

For local embeddings, leave `GEMINI_EMBEDDING_MODEL` unset, run `ollama pull nomic-embed-text`, and set `OLLAMA_EMBEDDING_MODEL=nomic-embed-text`. Existing PDFs are indexed on demand after switching models, so the first semantic search can take longer. Embeddings are stored in MongoDB with their document revision. Replacing or deleting a document removes its old embeddings. [Ollama embedding API](https://docs.ollama.com/api/embed)

To use OpenAI, unset `GEMINI_API_KEY` and `OLLAMA_MODEL`, then set `OPENAI_API_KEY` and optionally `OPENAI_MODEL` (default `gpt-4o-mini`). This mode sends the question and at most six retrieved excerpts to OpenAI. Use example documents you can share with the provider when trying this mode. [OpenAI Chat Completions reference](https://developers.openai.com/api/reference/typescript/resources/chat/subresources/completions/methods/create)

Restart the app after editing `.env`. The API verifies each model quote before displaying it. If no model is configured or the selected provider fails, the app shows matching passages and their page numbers.

```sh
npm test
npm run check
```

## How it works

1. Signup stores a pending scrypt password hash and sends a six-digit verification code. The account is created after code verification. Login checks the password before sending the code, then opens the session only after verification. Each code expires after 10 minutes, has five guesses, and can be replaced after one minute. MongoDB stores a keyed code digest and expires pending challenges with a TTL index.
2. After verification, the API issues a seven-day HS256 JWT in an HTTP-only, SameSite Strict cookie. MongoDB stores the token hash for immediate revocation on logout. [jose JWT verification reference](https://github.com/panva/jose/blob/main/docs/jwt/verify/functions/jwtVerify.md)
3. The API extracts text page by page. It uses local English OCR for up to eight image-only pages per PDF and keeps their original page numbers. MongoDB stores overlapping passages and metadata. Original PDF bytes are processed in memory.
4. The API searches passages belonging to the signed-in account using keyword overlap and optional Gemini or Ollama embeddings. The response contains a filename, PDF page number, and passage or verified quote. When search finds no suitable passages, the API returns an insufficient-evidence message.
5. Upload a newer file using **Replace**. Extraction finishes before an atomic MongoDB update swaps the old passages for the new ones. A failed replacement leaves the current revision searchable. A chat request checks its source revisions again before responding.
6. **Delete** removes the document and its passages from the active database. The browser clears its in-memory transcript after replacement or deletion in that tab. The app stores no server-side chat history.

## Scope and trade-offs

| Area | What the sample demonstrates | Remaining limitation |
| --- | --- | --- |
| Grounding | Filename and page citations, semantic search, and optional verified quotes | Retrieval can still miss evidence, and a real quote can be misleading out of context. Each question is standalone. |
| Account privacy | Ownership filters on library reads, retrieval, replacement, and deletion | Local development setup. A public deployment needs HTTPS, abuse controls, upload isolation and resource limits, and a data-retention review. |
| Document versions | Explicit replacement with atomic passage updates | A separate upload of the same filename creates a new document. |
| Long PDFs and tables | Page-based extraction with a 20 MB, 300-page, and one-million-character ceiling. Local OCR supports short English scans. | Split longer scans or upload a searchable copy. OCR can misread faint text or numbers, and table text may lose row and column relationships. |
| Untrusted text | Document text goes to the model as data. The model has no tools. The server accepts only quotes from retrieved sources. | Embedded instructions can still bias which quote the model selects. |
| Deletion | Removes the document and its embedded passages from the active MongoDB collection | Browser tabs can retain passages already displayed. Provider retention, backups, and filesystem copies require separate handling. |

## The decision I would defend

Model-assisted answers are **verified excerpts with page citations**. The model proposes a quote and a source number. The server checks that the quote occurs in that retrieved passage, allowing whitespace changes such as flattened PDF line breaks. This makes the result easier to audit when people use it for real decisions. The trade-off is less fluent synthesis, and a verified quote can still be irrelevant or taken out of context.

OCR is limited to short English scans and preserves page numbers. Layout-aware table parsing, cross-turn chat history, and a production deployment are outside this local version. See the [AI setup notes](AI_NOTES.md) for the development workflow and a correction caught during verification.
