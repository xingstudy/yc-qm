import assert from "node:assert/strict";
import { test } from "node:test";
import { createPortalMfa, newMfaSetup, type MfaState } from "../src/auth/portal-mfa.ts";
import { deriveConnectorKey } from "../src/connectors/connector-client-store.ts";
import { createMemoryMap, createPostgresMapFactory } from "../src/persistence/durable-map.ts";
import { isolatedPgTestDatabase } from "./support/isolated-pg-test-database.ts";

const databaseUrl = await isolatedPgTestDatabase(process.env.DATABASE_URL);
const orgId = "acme";
const principalId = "person@acme.test";
const encryptionKey = deriveConnectorKey("test-mfa-secret-key", "portal-mfa");
const setup = { ...newMfaSetup(), secret: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ" };
const replacement = { ...newMfaSetup(), secret: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA" };

test("MFA enrolls with a standard TOTP and rejects reused counters and challenges", async () => {
  let clock = 59_000;
  const store = createMemoryMap<MfaState>();
  const service = createPortalMfa({ orgId, store, encryptionKey, now: () => clock });
  const attempt = { principalId, challengeId: "first", expiresAt: 600_000, code: "287082", setup };
  assert.equal(await service.verify({ ...attempt, code: "bad" }), "invalid");
  assert.equal(await service.challengeStatus(principalId, attempt.challengeId), "enroll");
  assert.equal(await service.verify(attempt), "enrolled");
  const stored = JSON.stringify(await store.all());
  assert.doesNotMatch(stored, new RegExp(setup.secret));
  assert.ok(setup.recoveryCodes.every((code) => !stored.includes(code)));
  assert.equal(await service.verify({ ...attempt, challengeId: "another-login" }), "invalid");
  clock = 1_111_111_109_000;
  assert.equal(await service.verify({ ...attempt, challengeId: "expired" }), "expired");
  assert.equal(
    await service.verify({ ...attempt, challengeId: "new", expiresAt: clock + 1000, code: "081804" }),
    "verified",
  );
  assert.equal(
    await service.verify({ ...attempt, challengeId: "new", expiresAt: clock + 1000, code: "081804" }),
    "expired",
  );
});

test("MFA shares per-account attempt limits across challenges", async () => {
  let clock = 59_000;
  const service = createPortalMfa({ orgId, store: createMemoryMap(), encryptionKey, now: () => clock });
  const attempt = { principalId, challengeId: "first", expiresAt: 600_000, code: "invalid", setup };
  for (let index = 0; index < 5; index++) {
    assert.equal(await service.verify({ ...attempt, challengeId: `attempt-${index}` }), "invalid");
  }
  assert.equal(await service.verify({ ...attempt, code: "287082" }), "throttled");
  clock += 300_000;
  assert.equal(await service.verify(attempt), "invalid");
});

test(
  "MFA allows only one recovery across Core instances and persistently replaces the factor",
  { skip: !databaseUrl },
  async () => {
    const first = createPostgresMapFactory(databaseUrl!);
    const second = createPostgresMapFactory(databaseUrl!);
    try {
      const now = () => 59_000;
      const services = [first, second].map((factory) =>
        createPortalMfa({ orgId, store: factory.map("portal_mfa"), encryptionKey, now }),
      );
      const one = services[0]!;
      const two = services[1]!;
      const attempt = { principalId, challengeId: "initial", expiresAt: 600_000, code: "287082", setup };
      assert.equal(await one.verify(attempt), "enrolled");
      assert.equal(await two.challengeStatus(principalId, "new-challenge"), "challenge");
      assert.equal(await two.challengeStatus(principalId, attempt.challengeId), "expired");
      const recovery = { ...attempt, recoveryCode: setup.recoveryCodes[0]!, setup: replacement, code: "812658" };
      assert.equal(await one.verify({ ...recovery, challengeId: "wrong-new-code", code: "invalid" }), "invalid");
      const results = await Promise.all([
        one.verify({ ...recovery, challengeId: "recovery-one" }),
        two.verify({ ...recovery, challengeId: "recovery-two" }),
      ]);
      assert.deepEqual(results.sort(), ["invalid", "recovered"]);
      assert.equal(await two.verify({ ...attempt, challengeId: "previous-factor" }), "invalid");
      assert.equal(await one.verify({ ...recovery, challengeId: "spent-recovery" }), "invalid");
    } finally {
      await Promise.all([first.pool.close(), second.pool.close()]);
    }
  },
);
