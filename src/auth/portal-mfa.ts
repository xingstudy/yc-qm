import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret, type SecretKey } from "../connectors/connector-client-store.ts";
import type { DurableMap } from "../persistence/durable-map.ts";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const STEP_MS = 30_000;
const ATTEMPT_WINDOW_MS = 5 * 60_000;
const MAX_ATTEMPTS = 5;
const RECOVERY_COUNT = 8;
const RECOVERY_CODE = /^[A-F0-9]{20}$/;

export interface MfaSetup {
  secret: string;
  recoveryCodes: string[];
}

function base32(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      result += BASE32[(value >>> bits) & 31];
    }
  }
  return result;
}

function decodeBase32(secret: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of secret) {
    value = (value << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >>> bits) & 255);
    }
  }
  return Buffer.from(bytes);
}

export function newMfaSetup(): MfaSetup {
  return {
    secret: base32(randomBytes(20)),
    recoveryCodes: Array.from({ length: RECOVERY_COUNT }, () =>
      randomBytes(10).toString("hex").toUpperCase().match(/.{5}/g)!.join("-"),
    ),
  };
}

function normalizeRecoveryCode(value: string): string {
  return value.replace(/[\s-]/g, "").toUpperCase();
}

export function readMfaSetup(value: unknown): MfaSetup | null {
  if (!value || typeof value !== "object") return null;
  const { secret, recoveryCodes } = value as Partial<MfaSetup>;
  if (
    typeof secret !== "string" ||
    !/^[A-Z2-7]{32}$/.test(secret) ||
    !Array.isArray(recoveryCodes) ||
    recoveryCodes.length !== RECOVERY_COUNT ||
    !recoveryCodes.every((code) => typeof code === "string" && /^[A-F0-9]{5}(?:-[A-F0-9]{5}){3}$/.test(code)) ||
    new Set(recoveryCodes).size !== RECOVERY_COUNT
  ) {
    return null;
  }
  return { secret, recoveryCodes };
}

function totpCounter(secret: string, code: string, now: number): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const counter = Math.floor(now / STEP_MS);
  const key = decodeBase32(secret);
  const message = Buffer.alloc(8);
  for (const candidate of [counter, counter - 1, counter + 1]) {
    if (candidate < 0) continue;
    message.writeBigUInt64BE(BigInt(candidate));
    const digest = createHmac("sha1", key).update(message).digest();
    const offset = digest[digest.length - 1]! & 15;
    const expected = ((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
    if (timingSafeEqual(Buffer.from(code), Buffer.from(expected))) return candidate;
  }
  return null;
}

function recoveryHash(code: string): string {
  return createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}

export interface MfaState {
  factor?: { encryptedSecret: string; recoveryHashes: string[]; lastCounter: number };
  attempts: number;
  windowEnd: number;
  consumed: Record<string, number>;
}

export type MfaVerification = "enrolled" | "verified" | "recovered" | "invalid" | "throttled" | "expired";

interface MfaAttempt {
  principalId: string;
  challengeId: string;
  expiresAt: number;
  code: string;
  recoveryCode?: string;
  setup?: MfaSetup;
}

export interface PortalMfa {
  challengeStatus(principalId: string, challengeId: string): Promise<"enroll" | "challenge" | "expired">;
  verify(attempt: MfaAttempt): Promise<MfaVerification>;
}

export function createPortalMfa(input: {
  orgId: string;
  store: DurableMap<MfaState>;
  encryptionKey: SecretKey;
  now?: () => number;
}): PortalMfa {
  const { orgId, store, encryptionKey, now = Date.now } = input;
  if (!store.update) throw new Error("Portal MFA requires atomic storage updates");
  const update = store.update.bind(store);
  const key = (principalId: string) => JSON.stringify([orgId, principalId]);
  return {
    async challengeStatus(principalId, challengeId) {
      const state = await store.get(key(principalId));
      if ((state?.consumed[challengeId] ?? 0) > now()) return "expired";
      return state?.factor ? "challenge" : "enroll";
    },
    async verify({ principalId, challengeId, expiresAt, code, recoveryCode, setup }) {
      const initial: MfaState = { attempts: 0, windowEnd: 0, consumed: {} };
      const ownerKey = key(principalId);
      if (!(await store.get(ownerKey))) await store.putIfAbsent(ownerKey, initial);
      let result: MfaVerification = "invalid";
      await update(ownerKey, (state) => {
        const at = now();
        if (expiresAt <= at || (state.consumed[challengeId] ?? 0) > at) {
          result = "expired";
          return state;
        }
        const inWindow = at < state.windowEnd;
        if (inWindow && state.attempts >= MAX_ATTEMPTS) {
          result = "throttled";
          return state;
        }
        let factor = state.factor;
        if (factor && recoveryCode === undefined) {
          const [owner, secret] = JSON.parse(decryptSecret(factor.encryptedSecret, encryptionKey)) as [string, string];
          if (owner !== ownerKey) throw new Error("MFA factor owner mismatch");
          const counter = totpCounter(secret, code, at);
          if (counter !== null && counter > factor.lastCounter) {
            factor = { ...factor, lastCounter: counter };
            result = "verified";
          }
        } else if (
          setup &&
          (!factor ||
            (recoveryCode !== undefined &&
              RECOVERY_CODE.test(normalizeRecoveryCode(recoveryCode)) &&
              factor.recoveryHashes.includes(recoveryHash(recoveryCode))))
        ) {
          const counter = totpCounter(setup.secret, code, at);
          if (counter !== null) {
            result = factor ? "recovered" : "enrolled";
            factor = {
              encryptedSecret: encryptSecret(JSON.stringify([ownerKey, setup.secret]), encryptionKey),
              recoveryHashes: setup.recoveryCodes.map(recoveryHash),
              lastCounter: counter,
            };
          }
        }
        if (result === "invalid") {
          return {
            ...state,
            attempts: inWindow ? state.attempts + 1 : 1,
            windowEnd: inWindow ? state.windowEnd : at + ATTEMPT_WINDOW_MS,
          };
        }
        const consumed = Object.fromEntries(Object.entries(state.consumed).filter(([, expiry]) => expiry > at));
        return { factor, attempts: 0, windowEnd: 0, consumed: { ...consumed, [challengeId]: expiresAt } };
      });
      return result;
    },
  };
}
