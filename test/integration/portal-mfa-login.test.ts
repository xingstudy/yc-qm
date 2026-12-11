import "../support/auto-fake-sprites.ts";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { startHarness, CLIENT_ID, CLIENT_SECRET } from "../../plugins/auth/test/helpers.ts";
import { signedHeaders, withSourceAuthNonce } from "../../plugins/chassis/src/core-client.ts";
import { deriveKey, seal } from "../../plugins/portal/src/session.ts";
import { createServer } from "../../src/api/server.ts";
import { createPortalMfa } from "../../src/auth/portal-mfa.ts";
import { createMemoryPortalLoginTransactionStore } from "../../src/auth/portal-login-transactions.ts";
import { createMemoryReplayDedupe } from "../../src/auth/replay-dedupe.ts";
import { deriveConnectorKey } from "../../src/connectors/connector-client-store.ts";
import { createMemoryMap } from "../../src/persistence/durable-map.ts";
import { buildApp } from "../../src/wiring.ts";
import { testConfig } from "../support/test-config.ts";

const sourceSecret = "test-core-source-secret-for-portal-mfa";
const identitySecret = "test-portal-identity-secret-for-mfa";
const sessionSecret = "test-portal-session-secret-for-mfa";
const origin = "http://portal.mfa.test";
const corporateEmail = "invited@corp.test";

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function cookie(response: Response, name: string): string {
  return (
    response.headers
      .getSetCookie()
      .find((value) => value.startsWith(`${name}=`))
      ?.split(";")[0] ?? ""
  );
}

function redirection(response: Response): string {
  const value = response.headers.get("location");
  assert.ok(value);
  const url = new URL(value, origin);
  return `${url.pathname}${url.search}`;
}

function authenticatorCode(secret: string, at: number): string {
  const base32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const binary = [...secret].map((char) => base32.indexOf(char).toString(2).padStart(5, "0")).join("");
  const key = Buffer.from(binary.match(/.{8}/g)!.map((part) => Number.parseInt(part, 2)));
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const hash = createHmac("sha1", key).update(time).digest();
  return ((hash.readUInt32BE(hash[19]! & 15) & 0x7fffffff) % 1_000_000).toString().padStart(6, "0");
}

test("email sign-in requires corporate admission and Portal MFA before a session is issued", async (t) => {
  const config = testConfig({
    orgId: "acme",
    orgAdmission: "invite_only",
    orgInviteEmailDomains: ["corp.test"],
    orgBootstrapUsers: [],
  });
  const built = buildApp(config);
  for (const email of [corporateEmail, "external@partner.test"]) {
    await built.organization.invite({ principalId: email, email, displayName: email, actor: "test-admin" });
  }
  const mfa = createPortalMfa({
    orgId: config.orgId,
    store: createMemoryMap(),
    encryptionKey: deriveConnectorKey("test-mfa-encryption", "portal-mfa"),
  });
  const core = createServer(built.app, {
    signingSecret: sourceSecret,
    portalIdentitySecret: identitySecret,
    capabilitySecret: config.capabilitySecret,
    requireSignedPortalIdentity: true,
    organization: built.organization,
    portalMfa: mfa,
    replayDedupe: { ...createMemoryReplayDedupe(), durable: true },
    portalLoginTransactions: { ...createMemoryPortalLoginTransactionStore(), durable: true },
  });
  const coreBase = await listen(core);
  t.after(() => core.close());
  const web = createHttpServer((req, res) => {
    if (req.url === "/api/whoami") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ isAdmin: true }));
    }
    return res.end("signed in");
  });
  const webBase = await listen(web);
  t.after(() => web.close());
  const broker = await startHarness({
    env: {
      AUTH_ISSUER: `${origin}/idp`,
      AUTH_REDIRECT_URI: `${origin}/auth/callback`,
      AUTH_ALLOWED_EMAILS: "external@partner.test",
      AUTH_ALLOWED_EMAIL_DOMAIN: "corp.test",
    },
  });
  t.after(() => broker.close());
  Object.assign(process.env, {
    CORE_API_URL: coreBase,
    CORE_ORG_ID: config.orgId,
    CORE_SIGNING_SECRET: sourceSecret,
    PORTAL_IDENTITY_SECRET: identitySecret,
    PORTAL_MFA_REQUIRED: "1",
    PORTAL_LOCAL_AUTH_BYPASS: "0",
    PORTAL_SESSION_SECRET: sessionSecret,
    PORTAL_PUBLIC_URL: origin,
    WEB_UI_UPSTREAM: webBase,
    ADMIN_UPSTREAM: webBase,
    AUTH_BROKER_UPSTREAM: broker.base,
    OIDC_ISSUER: `${origin}/idp`,
    OIDC_AUTH_ENDPOINT: `${origin}/idp/authorize`,
    OIDC_TOKEN_ENDPOINT: `${broker.base}/token`,
    OIDC_USERINFO_ENDPOINT: `${broker.base}/userinfo`,
    OIDC_JWKS_URI: `${broker.base}/.well-known/jwks.json`,
    OIDC_CLIENT_ID: CLIENT_ID,
    OIDC_CLIENT_SECRET: CLIENT_SECRET,
  });
  const { server: portal, bootChecks } = await import("../../plugins/portal/src/index.ts");
  bootChecks();
  const portalBase = await listen(portal);
  t.after(() => portal.close());

  function post(
    path: string,
    body: Record<string, string>,
    sentCookie = "",
    requestOrigin = origin,
  ): Promise<Response> {
    return fetch(`${portalBase}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: requestOrigin, cookie: sentCookie },
      body: new URLSearchParams(body),
    });
  }

  async function signIn(email: string): Promise<Response> {
    const login = await fetch(`${portalBase}/auth/login?returnTo=%2Fapi%2Fmfa-test`, { redirect: "manual" });
    const authPath = redirection(login);
    assert.equal(new URL(authPath, origin).searchParams.get("prompt"), "login");
    const page = await fetch(`${portalBase}${authPath}`);
    const request = /name="request" value="([^"]+)"/.exec(await page.text())?.[1];
    assert.ok(request);
    assert.equal((await post("/idp/authorize", { email, request })).status, 200);
    await broker.settle();
    const link = /https?:\/\/\S+\/idp\/verify#token=([^\s]+)/.exec(broker.mailer.sent.at(-1)?.text ?? "")?.[1];
    assert.ok(link);
    const verified = await post("/idp/verify", { token: decodeURIComponent(link) });
    assert.equal(verified.status, 302);
    const cookies = [cookie(login, "portal_oidc_tmp"), cookie(verified, "portal_oidc_handoff")]
      .filter(Boolean)
      .join("; ");
    return fetch(`${portalBase}${redirection(verified)}`, { headers: { cookie: cookies }, redirect: "manual" });
  }

  const directPath = withSourceAuthNonce("/v1/internal/auth/mfa", sourceSecret);
  const body = "{}";
  const unproved = await fetch(`${coreBase}${directPath}`, {
    method: "POST",
    headers: { ...signedHeaders(sourceSecret, "POST", directPath, body), "content-type": "application/json" },
    body,
  });
  assert.equal(unproved.status, 403);
  assert.equal((await signIn("unknown@corp.test")).status, 403);
  const external = await signIn("external@partner.test");
  assert.equal(external.status, 403);
  assert.match(await external.text(), /a verified corporate email is required/);

  const iat = Math.floor(Date.now() / 1000);
  const legacy = seal(
    { k: "session", sub: corporateEmail, org: config.orgId, iat, exp: iat + 900 },
    deriveKey(sessionSecret, "portal.session.v1"),
  );
  const oldCookie = `portal_session=${legacy}`;
  const protectedUrl = `${portalBase}/api/mfa-test`;
  assert.equal((await fetch(protectedUrl, { headers: { cookie: oldCookie } })).status, 401);

  const first = await signIn(corporateEmail);
  assert.equal(first.status, 303, await first.text());
  assert.equal(first.headers.get("location"), "/auth/mfa");
  assert.equal(cookie(first, "portal_session"), "");
  const pending = cookie(first, "portal_mfa");
  assert.ok(pending);
  assert.equal((await fetch(protectedUrl, { headers: { cookie: pending } })).status, 401);
  const enrollment = await fetch(`${portalBase}/auth/mfa`, { headers: { cookie: pending } });
  assert.equal(enrollment.status, 200);
  assert.match(enrollment.headers.get("cache-control") ?? "", /no-store/);
  const enrollmentHtml = await enrollment.text();
  assert.match(enrollmentHtml, /<img src="data:image\/gif;base64,/);
  const setupKey = /<code>([A-Z2-7]{32})<\/code>/.exec(enrollmentHtml)?.[1];
  assert.ok(setupKey);
  const recoveryCode = /<pre class="mfa-recovery-codes">([A-F0-9-]{23})\n/.exec(enrollmentHtml)?.[1];
  assert.ok(recoveryCode);
  assert.equal((await post("/auth/mfa", { code: "bad" }, pending, "http://other.test")).status, 403);
  assert.equal((await post("/auth/mfa", { code: "bad" }, pending)).status, 401);
  const code = authenticatorCode(setupKey, Date.now());
  const completed = await post("/auth/mfa", { code }, pending);
  assert.equal(completed.status, 303);
  assert.equal(completed.headers.get("location"), "/api/mfa-test");
  const session = cookie(completed, "portal_session");
  assert.ok(session);
  assert.equal(await (await fetch(protectedUrl, { headers: { cookie: session } })).text(), "signed in");
  assert.equal((await post("/auth/mfa", { code }, pending)).status, 400);
  const expiredSetup = await fetch(`${portalBase}/auth/mfa?recover=1`, { headers: { cookie: pending } });
  assert.equal(expiredSetup.status, 400);
  assert.doesNotMatch(await expiredSetup.text(), /Authenticator setup QR code/);

  const again = await signIn(corporateEmail);
  assert.equal(again.status, 303);
  const another = cookie(again, "portal_mfa");
  const challenge = await fetch(`${portalBase}/auth/mfa`, { headers: { cookie: another } });
  const challengeHtml = await challenge.text();
  assert.match(challengeHtml, /Verify your sign-in/);
  assert.equal((await post("/auth/mfa", { code }, another)).status, 401);

  const recovery = await fetch(`${portalBase}/auth/mfa?recover=1`, { headers: { cookie: another } });
  const recoveryHtml = await recovery.text();
  assert.match(recoveryHtml, /Replace your authenticator/);
  const newSetupKey = /<code>([A-Z2-7]{32})<\/code>/.exec(recoveryHtml)?.[1];
  assert.ok(newSetupKey && newSetupKey !== setupKey);
  const replacement = await post(
    "/auth/mfa?recover=1",
    {
      code: authenticatorCode(newSetupKey, Date.now()),
      recoveryCode,
    },
    cookie(recovery, "portal_mfa"),
  );
  assert.equal(replacement.status, 303);
  assert.ok(cookie(replacement, "portal_session"));

  const adminToken = seal(
    {
      k: "admin-login",
      sub: corporateEmail,
      aud: origin,
      iat,
      exp: iat + 120,
      jti: randomBytes(18).toString("base64url"),
    },
    deriveKey(sessionSecret, "portal.admin-login.v1"),
  );
  const admin = await post("/auth/admin-login", { token: adminToken });
  assert.equal(admin.status, 303);
  assert.equal(admin.headers.get("location"), "/auth/mfa");
  assert.equal(cookie(admin, "portal_session"), "");
});
