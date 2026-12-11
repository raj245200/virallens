# AI development notes

Codex generated the sample from the user’s request to summarize and extract the brief, provide sample code, and review the code against the assignment. The brief served as the source of product requirements.

The application’s model prompt lives in `server/retrieval.ts`. It asks for exact quotes, one-based source references, and an empty result when source evidence is insufficient or conflicting.

Codex initially passed the obsolete `isEvalSupported` option to the installed PDF.js version. TypeScript flagged the option during `npm run check`. Codex removed it and verified that the app could still extract and cite text from a PDF through the upload API.

`server/retrieval.test.ts` also simulates a model response that changes a documented 30-day deadline to 90 days. The test checks that the application rejects the invented quote and a quote attributed to a nonexistent source.
