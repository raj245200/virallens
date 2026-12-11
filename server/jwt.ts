import { randomBytes, randomUUID } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";

const issuer = "virallens";
const audience = "virallens-web";
const algorithm = "HS256";
export const sessionSeconds = 7 * 24 * 60 * 60;

export function createJwtSessions(secret?: string) {
  if (secret !== undefined && Buffer.byteLength(secret) < 32) {
    throw new Error("JWT_SECRET must be at least 32 bytes.");
  }
  const key = secret === undefined ? randomBytes(32) : Buffer.from(secret);

  return {
    async issue(owner: string) {
      const issuedAt = Math.floor(Date.now() / 1000);
      const expiresAt = issuedAt + sessionSeconds;
      const token = await new SignJWT({})
        .setProtectedHeader({ alg: algorithm, typ: "JWT" })
        .setIssuer(issuer)
        .setAudience(audience)
        .setSubject(owner)
        .setJti(randomUUID())
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .sign(key);
      return { token, expires: expiresAt * 1000 };
    },
    async verify(token: string) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: [algorithm],
          issuer,
          audience,
          typ: "JWT",
          requiredClaims: ["sub", "jti", "iat", "exp"],
        });
        return payload.sub;
      } catch {
        return undefined;
      }
    },
  };
}
