import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeJwt, SignJWT } from "jose";
import { createJwtSessions } from "./jwt.ts";

test("JWT sessions verify only for the configured key and expected claims", async () => {
  const secret = "a".repeat(32);
  const sessions = createJwtSessions(secret);
  const { token, expires } = await sessions.issue("user-123");
  const payload = decodeJwt(token);
  assert.equal(await sessions.verify(token), "user-123");
  assert.equal(expires, Number(payload.exp) * 1000);
  assert.equal(await createJwtSessions("b".repeat(32)).verify(token), undefined);
  const wrongAudience = await new SignJWT({ ...payload, aud: "another-app" })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(Buffer.from(secret));
  const expired = await new SignJWT({ ...payload, exp: Math.floor(Date.now() / 1000) - 1 })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .sign(Buffer.from(secret));
  assert.equal(await sessions.verify(wrongAudience), undefined);
  assert.equal(await sessions.verify(expired), undefined);
});
