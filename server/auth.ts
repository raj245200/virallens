import { createHash, createHmac, randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Request, Response, Router } from "express";
import { rateLimit } from "express-rate-limit";
import nodemailer from "nodemailer";
import { isDuplicate, type AuthAction, type Challenge, type connectDatabase } from "./db.ts";
import { createJwtSessions, sessionSeconds } from "./jwt.ts";

const derive = promisify(scrypt);
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
const cookieOptions = { httpOnly: true, sameSite: "strict" as const, secure: process.env.APP_ORIGIN?.startsWith("https:") ?? false, path: "/" };
const getToken = (req: Request) => req.headers.cookie?.match(/(?:^|;\s*)session=([\w-]+\.[\w-]+\.[\w-]+)(?:;|$)/)?.[1];
const otpLifetime = 10 * 60_000;
const resendDelay = 60_000;
const maxAttempts = 5;

export function configureAuth(app: Router, { challenges, users, sessions }: Awaited<ReturnType<typeof connectDatabase>>) {
  const secret = process.env.JWT_SECRET;
  if (process.env.NODE_ENV === "production" && !secret) throw new Error("Set JWT_SECRET before running in production.");
  const jwt = createJwtSessions(secret);
  const otpKey = secret ? createHmac("sha256", secret).update("virallens-email-otp-v1").digest() : randomBytes(32);
  const digest = (id: string, code: string) => createHmac("sha256", otpKey).update(`${id}:${code}`).digest("hex");
  const smtpUrl = process.env.SMTP_URL && process.env.SMTP_FROM ? new URL(process.env.SMTP_URL) : null;
  if (smtpUrl) {
    if (!["smtp:", "smtps:"].includes(smtpUrl.protocol)) throw new Error("SMTP_URL must use smtp or smtps.");
    smtpUrl.searchParams.set("connectionTimeout", "10000");
    smtpUrl.searchParams.set("greetingTimeout", "10000");
    smtpUrl.searchParams.set("socketTimeout", "15000");
  }
  const smtp = smtpUrl ? nodemailer.createTransport(smtpUrl.toString()) : null;
  const limit = rateLimit({
    windowMs: 15 * 60_000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Too many attempts. Try again later." },
  });

  async function createSession(req: Request, res: Response, owner: string, email: string) {
    const { token, expires } = await jwt.issue(owner);
    const oldToken = getToken(req);
    await sessions.insertOne({ _id: tokenHash(token), owner, expires: new Date(expires) });
    if (oldToken) await sessions.deleteOne({ _id: tokenHash(oldToken) });
    res.cookie("session", token, { ...cookieOptions, maxAge: sessionSeconds * 1000 }).json({ email });
  }

  for (const action of ["signup", "login"] satisfies AuthAction[]) {
    app.post(`/api/${action}`, limit, async (req, res) => {
      const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const password = req.body?.password;
      if (!/^[^@\s,<>";\\]+@[^@\s,<>";\\]+\.[^@\s,<>";\\]+$/.test(email) || email.length > 254 ||
          typeof password !== "string" || password.length < 12 || password.length > 128) {
        return res.status(400).json({ error: "Enter a valid email and a password of 12–128 characters." });
      }
      if (!smtp) return res.status(503).json({ error: "Verification email is unavailable. Configure SMTP and try again." });

      const user = await users.findOne({ email });
      const salt = user?.salt ?? randomBytes(16).toString("hex");
      const hash = await derive(password, salt, 64) as Buffer;
      if (action === "signup" && user) return res.status(409).json({ error: "An account already uses this email." });
      if (action === "login" && (!user || !timingSafeEqual(hash, Buffer.from(user.password, "hex")))) {
        return res.status(401).json({ error: "Invalid email or password." });
      }

      const now = Date.now();
      const id = randomUUID();
      const code = randomInt(1_000_000).toString().padStart(6, "0");
      const challenge: Challenge = {
        _id: `${action}:${email}`, id, email, action, digest: digest(id, code), attempts: 0, consumed: false,
        resendAt: new Date(now + resendDelay), expires: new Date(now + otpLifetime),
        ...(action === "signup" ? { signup: { salt, password: hash.toString("hex") } } : { owner: user!._id }),
      };
      try {
        await challenges.replaceOne({ _id: challenge._id, resendAt: { $lte: new Date(now) } }, challenge, { upsert: true });
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        return res.status(429).json({ error: "A code was recently sent. Wait one minute before requesting another." });
      }
      try {
        const sent = await smtp.sendMail({
          from: process.env.SMTP_FROM, to: { name: "", address: email },
          subject: action === "signup" ? "ViralLens signup code" : "ViralLens sign-in code",
          text: `Your ViralLens verification code is ${code}. It expires in 10 minutes. If you did not request this code, you can ignore this email.`,
        });
        if (!sent.accepted.length) throw new Error("Recipient rejected");
      } catch {
        await challenges.deleteOne({ _id: challenge._id, id });
        return res.status(502).json({ error: "Could not send the verification email. Try again." });
      }
      res.status(202).json({ challengeId: id, email });
    });
  }

  app.post("/api/verify-otp", limit, async (req, res) => {
    const { challengeId, code } = req.body ?? {};
    if (typeof challengeId !== "string" || !/^[a-f0-9-]{36}$/.test(challengeId) ||
        typeof code !== "string" || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: "Enter the six-digit verification code." });
    }
    const challenge = await challenges.findOneAndUpdate({
      id: challengeId, consumed: false, expires: { $gt: new Date() }, attempts: { $lt: maxAttempts },
    }, [{
      $set: {
        attempts: { $add: ["$attempts", 1] },
        consumed: { $eq: ["$digest", digest(challengeId, code)] },
      },
    }], { returnDocument: "after" });
    if (!challenge?.consumed) {
      return res.status(401).json({ error: "Invalid or expired code. Request a new code if your attempts are exhausted." });
    }

    let owner: string;
    if (challenge.action === "signup" && challenge.signup) {
      owner = randomUUID();
      try {
        await users.insertOne({ _id: owner, email: challenge.email, ...challenge.signup });
      } catch (error) {
        if (!isDuplicate(error)) throw error;
        return res.status(409).json({ error: "This account already exists. Sign in to continue." });
      }
    } else if (challenge.owner) {
      owner = challenge.owner;
    } else {
      return res.status(401).json({ error: "Invalid verification request." });
    }
    await challenges.updateOne({ _id: challenge._id, id: challengeId }, { $unset: { signup: "", digest: "" } });
    await createSession(req, res, owner, challenge.email);
  });

  app.use("/api", async (req, res, next) => {
    const token = getToken(req);
    const owner = token && await jwt.verify(token);
    const session = token && owner && await sessions.findOne({ _id: tokenHash(token), owner, expires: { $gt: new Date() } });
    const user = session && await users.findOne({ _id: session.owner }, { projection: { email: 1 } });
    if (!user) return res.status(401).json({ error: "Sign in to continue." });
    res.locals.user = user;
    next();
  });

  app.get("/api/session", (_req, res) => res.json({ email: res.locals.user.email }));
  app.post("/api/logout", async (req, res) => {
    const token = getToken(req);
    if (token) await sessions.deleteOne({ _id: tokenHash(token) });
    res.clearCookie("session", cookieOptions).status(204).end();
  });
}
