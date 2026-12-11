# Evaluator instructions

## Start the app

1. Install Node.js 24 or later and start Docker Desktop or another Docker Engine with Compose.
2. In a fresh checkout, copy `.env.example` to `.env`. On Windows, run `Copy-Item .env.example .env` in PowerShell. Skip the copy if you already configured `.env`. For a new setup, run the following command twice to generate different admin and app passwords. Replace the placeholders in `.env` and use the app password in both `MONGODB_APP_PASSWORD` and `MONGODB_URI`.

   ```sh
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

3. Run `npm ci` once, then run `npm run dev:local`. The launch command starts authenticated MongoDB, Mailpit, Express, and Next.js. Open http://localhost:3000 and keep that origin throughout sign-up and sign-in.
4. Create an account using an address such as `reviewer@example.test`. Use a password of at least 12 characters. Get the six-digit code from the [local Mailpit inbox](http://127.0.0.1:8025).

An AI key is optional. With the template settings, document search returns matching text with page citations. To exercise the model-assisted path without a cloud key, run `ollama pull qwen2.5:3b` and `ollama pull nomic-embed-text`, start Ollama, uncomment both Ollama settings in `.env`, and restart the app.

## Try the submission

| Action | What to check |
| --- | --- |
| Upload [Booking policy v1](demo/booking-policy-v1.pdf) and ask **What is the cancellation policy?** | The passage or answer cites page 1 and says customers must cancel at least 30 days before the appointment. |
| Ask **What is the capital of France?** in the default search mode | The app reports that it found no matching passage. A model-assisted setup can show clearly labeled potential matches when it cannot verify an answer. |
| Select **Replace** on the original PDF and choose [Booking policy v2](demo/booking-policy-v2.pdf) | Ask the cancellation-policy question again. The cited page now says 14 days. |
| Create a second account with a different email | The first account’s PDF does not appear in the second account’s library. |
| Sign in to the first account and delete the PDF | The document and its indexed passages are removed from the active library. |

Use your own sample PDFs to explore other questions. The upload limit is 20 MB, and OCR supports up to eight image-only English pages per PDF.

## Verification and shutdown

`npm run check` runs TypeScript checking. `npm test` runs the local tests without API keys or a running database.

Stop Next.js and Express with Ctrl+C. Run `docker compose down` if you also want to stop MongoDB and Mailpit. MongoDB data stays in the named Docker volume.

[Watch the demo](demo/virallens-demo.mp4) · [Architecture and trade-offs](README.md) · [AI setup](AI_NOTES.md)
