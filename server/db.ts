import { MongoClient, MongoServerError } from "mongodb";

export type User = { _id: string; email: string; salt: string; password: string };
export type AuthAction = "signup" | "login";
export type Challenge = {
  _id: string;
  id: string;
  email: string;
  action: AuthAction;
  digest: string;
  attempts: number;
  resendAt: Date;
  expires: Date;
  consumed: boolean;
  signup?: Pick<User, "salt" | "password">;
  owner?: string;
};
type Session = { _id: string; owner: string; expires: Date };
export type SemanticIndex = { model: string; vectors: number[][] };
export type LibraryDocument = {
  _id: string;
  owner: string;
  name: string;
  revision: string;
  passages: { page: number; text: string }[];
  semanticIndex?: SemanticIndex;
};

export const isDuplicate = (error: unknown) => error instanceof MongoServerError && error.code === 11000;

export async function connectDatabase() {
  const client = new MongoClient(process.env.MONGODB_URI || "mongodb://127.0.0.1:27017", {
    serverSelectionTimeoutMS: 5_000,
  });
  try {
    await client.connect();
    const db = client.db(process.env.MONGODB_DATABASE || "viralens_db");
    const users = db.collection<User>("users");
    const sessions = db.collection<Session>("sessions");
    const documents = db.collection<LibraryDocument>("documents");
    const challenges = db.collection<Challenge>("auth_challenges");
    await Promise.all([
      users.createIndex({ email: 1 }, { unique: true }),
      sessions.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
      documents.createIndex({ owner: 1, name: 1 }),
      challenges.createIndex({ expires: 1 }, { expireAfterSeconds: 0 }),
      challenges.createIndex({ id: 1 }, { unique: true }),
    ]);
    return { client, users, sessions, documents, challenges };
  } catch (error) {
    await client.close();
    throw error;
  }
}
