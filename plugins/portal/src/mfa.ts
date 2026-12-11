import { signedHeaders, withSourceAuthNonce } from "../../chassis/src/core-client.ts";
import { mintPortalLoginProof } from "../../chassis/src/portal-login-proof.ts";
import { clearCookie, decrypt, encrypt, randomToken, readCookie, setCookie, type SessionClaims } from "./session.ts";

export const MFA_PATH = "/auth/mfa";
const MFA_TTL_MS = 10 * 60_000;

interface Setup {
  secret: string;
  recoveryCodes: string[];
}

interface PendingMfa {
  session: SessionClaims;
  returnTo: string;
  challengeId: string;
  expiresAt: number;
  setup?: Setup;
}

type MfaResponse =
  | { status: "enroll"; setup: Setup; replacement: boolean; qr: string }
  | {
      status: "challenge" | "enrolled" | "verified" | "recovered" | "invalid" | "throttled" | "expired" | "unavailable";
    };

export function createMfaClient(options: {
  core: string;
  signingSecret?: string;
  identitySecret?: string;
  key: Buffer;
  secure: boolean;
}) {
  const { core, signingSecret, identitySecret, key, secure } = options;
  const name = secure ? "__Host-portal_mfa" : "portal_mfa";
  return {
    start(session: SessionClaims, returnTo: string): PendingMfa {
      return {
        session,
        returnTo: Buffer.byteLength(returnTo) <= 1000 ? returnTo : "/",
        challengeId: randomToken(),
        expiresAt: Math.min(Date.now() + MFA_TTL_MS, session.exp * 1000),
      };
    },
    pending(header: string | undefined): PendingMfa | null {
      const value = decrypt(readCookie(header, name), key) as unknown as PendingMfa | null;
      return value && Date.now() < value.expiresAt ? value : null;
    },
    cookie(pending: PendingMfa): string {
      return setCookie(name, encrypt(pending, key), {
        secure,
        maxAge: Math.ceil((pending.expiresAt - Date.now()) / 1000),
      });
    },
    clear(): string {
      return clearCookie(name, "/", secure);
    },
    async request(
      pending: PendingMfa,
      input?: { code: string; recoveryCode?: string },
      recovery?: true,
    ): Promise<MfaResponse> {
      if (!identitySecret || !signingSecret) return { status: "unavailable" };
      const path = withSourceAuthNonce("/v1/internal/auth/mfa", signingSecret);
      const request = {
        purpose: "portal-mfa",
        operation: input === undefined ? "prepare" : "verify",
        principalId: pending.session.sub,
        sessionVersion: pending.session.sv,
        challengeId: pending.challengeId,
        expiresAt: pending.expiresAt,
        setup: pending.setup,
        recovery,
        ...input,
      };
      const body = JSON.stringify({
        ...request,
        portalProof: mintPortalLoginProof(request, identitySecret, Date.now()),
      });
      try {
        const response = await fetch(`${core}${path}`, {
          method: "POST",
          headers: { ...signedHeaders(signingSecret, "POST", path, body), "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(4_000),
        });
        if (response.status === 403 && ((await response.json()) as { error?: string }).error === "inactive_principal")
          return { status: "expired" };
        if (!response.ok) return { status: "unavailable" };
        return (await response.json()) as MfaResponse;
      } catch {
        return { status: "unavailable" };
      }
    },
  };
}
