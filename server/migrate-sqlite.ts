import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { connectDatabase, type User } from "./db.ts";
import type { Passage } from "./retrieval.ts";

const file = process.argv[2] ?? "data/library.sqlite";
if (!existsSync(file)) throw new Error("SQLite file not found. Pass its path as the first argument.");
const source = new DatabaseSync(file, { readOnly: true });
try {
  const { client, users, documents } = await connectDatabase();
  try {
    const accounts = source.prepare("SELECT id AS _id, email, salt, password FROM users").all() as User[];
    const library = source.prepare("SELECT id AS _id, owner, name, revision FROM documents").all() as
      { _id: string; owner: string; name: string; revision: string }[];
    for (const account of accounts) {
      const existing = await users.findOne({ $or: [{ _id: account._id }, { email: account.email }] });
      if (existing && (existing._id !== account._id || existing.email !== account.email)) {
        throw new Error("An account conflicts with a MongoDB account. Import into an empty database.");
      }
    }
    for (const account of accounts) {
      await users.updateOne({ _id: account._id }, { $setOnInsert: account }, { upsert: true });
    }
    const readPassages = source.prepare("SELECT page, text FROM passages WHERE document = ? ORDER BY rowid");
    for (const document of library) {
      const passages = readPassages.all(document._id) as Pick<Passage, "page" | "text">[];
      await documents.updateOne({ _id: document._id, owner: document.owner }, {
        $setOnInsert: { ...document, passages },
      }, { upsert: true });
    }
    console.log(`Processed ${accounts.length} accounts and ${library.length} documents. Sign in again to create a new session.`);
  } finally {
    await client.close();
  }
} finally {
  source.close();
}
