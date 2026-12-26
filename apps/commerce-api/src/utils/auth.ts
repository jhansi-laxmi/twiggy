import crypto from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { User, toPublicUser, type DietPreference, type PublicUser } from "../models/User";

type JoseModule = typeof import("jose", { with: { "resolution-mode": "import" } });
let josePromise: Promise<JoseModule> | null = null;
function loadJose(): Promise<JoseModule> {
  if (!josePromise) {
    josePromise = import("jose");
  }
  return josePromise;
}

const JWT_ISSUER = "twiggy-commerce-api";
const JWT_AUDIENCE = "twiggy-api";
const MIN_SECRET_LENGTH = 32;
const SCRYPT_KEY_LENGTH = 64;

function getJwtSecretBytes(): Uint8Array {
  const raw = process.env.JWT_SECRET;
  if (!raw || raw.length < MIN_SECRET_LENGTH) {
    throw new Error(
      `JWT_SECRET must be set and at least ${MIN_SECRET_LENGTH} characters long.`
    );
  }
  return new TextEncoder().encode(raw);
}

export function getJwtExpiresInSeconds(): number {
  const raw = Number(process.env.JWT_EXPIRES_IN_SECONDS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.floor(raw);
  }
  return 24 * 60 * 60; // 24 hours
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, SCRYPT_KEY_LENGTH, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export async function verifyPassword(
  password: string,
  storedHash: string
): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") {
    return false;
  }
  const saltHex = parts[1];
  const expectedHex = parts[2];
  if (!/^[0-9a-f]+$/i.test(saltHex) || !/^[0-9a-f]+$/i.test(expectedHex)) {
    return false;
  }
  const salt = Buffer.from(saltHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  const derived = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, expected.length, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface SignedTokenClaims {
  userId: string;
  diet: DietPreference;
  isEval: boolean;
  expiresInSeconds?: number;
}

export async function signAccessToken(claims: SignedTokenClaims): Promise<string> {
  const { SignJWT } = await loadJose();
  const ttl =
    typeof claims.expiresInSeconds === "number" && claims.expiresInSeconds > 0
      ? Math.floor(claims.expiresInSeconds)
      : getJwtExpiresInSeconds();
  const nowSec = Math.floor(Date.now() / 1000);
  return new SignJWT({
    diet: claims.diet,
    is_eval: claims.isEval
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(claims.userId)
    .setIssuer(JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + ttl)
    .sign(getJwtSecretBytes());
}

export interface VerifiedTokenPayload {
  userId: string;
  diet?: string;
  isEval: boolean;
}

export async function verifyAccessToken(token: string): Promise<VerifiedTokenPayload> {
  const { jwtVerify } = await loadJose();
  const { payload } = await jwtVerify(token, getJwtSecretBytes(), {
    algorithms: ["HS256"],
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE
  });
  const sub = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!mongoose.Types.ObjectId.isValid(sub)) {
    throw new Error("Invalid token subject");
  }
  return {
    userId: sub,
    diet: typeof payload.diet === "string" ? payload.diet : undefined,
    isEval: payload.is_eval === true
  };
}

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== "string") return null;
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const token = extractBearerToken(req);
    if (!token) {
      res.status(401).json({
        success: false,
        message: "Authentication required. Provide a valid Bearer token."
      });
      return;
    }

    const verified = await verifyAccessToken(token);
    const userDoc = await User.findById(verified.userId).lean();
    if (!userDoc) {
      res.status(401).json({
        success: false,
        message: "Invalid or expired authentication token."
      });
      return;
    }

    req.user = toPublicUser(userDoc);
    next();
  } catch (err) {
    const isSecretMisconfig =
      err instanceof Error && err.message.startsWith("JWT_SECRET must be set");
    res.status(isSecretMisconfig ? 500 : 401).json({
      success: false,
      message: isSecretMisconfig
        ? "Server authentication configuration error."
        : "Invalid or expired authentication token."
    });
  }
}

/**
 * Always resolves identity from the authenticated JWT (`req.user.id`).
 * If a caller explicitly passes a mismatched or non-string `user_id`, fails loudly
 * with 403 rather than silently accepting or trusting arbitrary user IDs.
 */
export function resolveAuthorizedUserId(
  req: AuthenticatedRequest,
  suppliedUserId?: unknown
): { ok: true; userId: string } | { ok: false; status: number; message: string } {
  const authUser = req.user;
  if (!authUser?.id) {
    return { ok: false, status: 401, message: "Authentication required." };
  }
  if (suppliedUserId !== undefined && suppliedUserId !== null && suppliedUserId !== "") {
    if (typeof suppliedUserId !== "string") {
      return { ok: false, status: 400, message: "user_id must be a string." };
    }
    if (suppliedUserId.trim() !== authUser.id) {
      return {
        ok: false,
        status: 403,
        message: "Forbidden: user_id does not match the authenticated user."
      };
    }
  }
  return { ok: true, userId: authUser.id };
}
