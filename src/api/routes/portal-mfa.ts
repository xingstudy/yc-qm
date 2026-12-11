import qrcode from "qrcode-generator";
import { newMfaSetup, readMfaSetup } from "../../auth/portal-mfa.ts";
import { verifyPortalLoginProof } from "../../../plugins/chassis/src/portal-login-proof.ts";
import { sendJson } from "../http.ts";
import type { ApiCtx, Route } from "./route.ts";
import { audit, isObj, orgScope } from "./shared.ts";

async function portalMfa(ctx: ApiCtx): Promise<void> {
  const { deps, res } = ctx;
  res.setHeader("cache-control", "no-store");
  const secret = deps.portalIdentitySecret;
  if (!deps.portalMfa || !deps.organization || !secret || secret.length < 32 || secret === ctx.secret) {
    return sendJson(res, 503, { error: "not_configured" });
  }
  const { portalProof, ...request } = isObj(ctx.body) ? ctx.body : {};
  const now = Date.now();
  if (typeof portalProof !== "string" || !verifyPortalLoginProof(portalProof, request, secret, now)) {
    return sendJson(res, 403, { error: "invalid_portal_proof" });
  }
  const { purpose, operation, principalId, sessionVersion, challengeId, expiresAt, code, recovery, recoveryCode } =
    request;
  const setup = readMfaSetup(request.setup);
  if (
    purpose !== "portal-mfa" ||
    (operation !== "prepare" && operation !== "verify") ||
    typeof principalId !== "string" ||
    !principalId ||
    principalId.length > 1024 ||
    typeof sessionVersion !== "number" ||
    !Number.isSafeInteger(sessionVersion) ||
    typeof challengeId !== "string" ||
    !/^[a-f0-9]{64}$/.test(challengeId) ||
    typeof expiresAt !== "number" ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt > now + 10 * 60_000 + 5000 ||
    (request.setup !== undefined && setup === null) ||
    (recovery !== undefined && recovery !== true) ||
    (recoveryCode !== undefined && (typeof recoveryCode !== "string" || recoveryCode.length > 80)) ||
    (operation === "verify" && (typeof code !== "string" || code.length > 80))
  ) {
    return sendJson(res, 400, { error: "invalid_challenge" });
  }
  if (expiresAt <= now) return sendJson(res, 200, { status: "expired" });
  const active = await deps.organization.checkActive(principalId);
  if (active?.status !== "active" || active.sessionVersion !== sessionVersion) {
    return sendJson(res, 403, { error: "inactive_principal" });
  }
  if (operation === "prepare") {
    const status = await deps.portalMfa.challengeStatus(principalId, challengeId);
    if (status === "expired" || (status === "challenge" && recovery !== true)) {
      return sendJson(res, 200, { status });
    }
    const enrollment = setup ?? newMfaSetup();
    const qr = qrcode(0, "M");
    const otp = new URL(`otpauth://totp/QM:${encodeURIComponent(principalId.slice(0, 254))}`);
    otp.searchParams.set("issuer", "QM");
    otp.searchParams.set("secret", enrollment.secret);
    qr.addData(otp.toString());
    qr.make();
    return sendJson(res, 200, {
      status: "enroll",
      setup: enrollment,
      replacement: status === "challenge",
      qr: qr.createDataURL(4),
    });
  }
  if (typeof code !== "string") return sendJson(res, 400, { error: "invalid_challenge" });
  const status = await deps.portalMfa.verify({
    principalId,
    challengeId,
    expiresAt,
    code: code.trim(),
    recoveryCode,
    ...(setup ? { setup } : {}),
  });
  if (status !== "expired" && status !== "throttled") {
    audit(deps, { principalId, action: `auth.mfa.${status}`, resource: principalId, scopeLabel: orgScope() });
  }
  return sendJson(res, 200, { status });
}

export const portalMfaRoutes: ReadonlyArray<Route<ApiCtx>> = [
  { method: "POST", path: "/v1/internal/auth/mfa", auth: "source", handle: portalMfa },
];
