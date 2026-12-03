import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";

const piVersion = "1.5.2";
const piCodingAgentTarball = `https://registry.npmjs.org/@earendil-works/pi-coding-agent/-/pi-coding-agent-${piVersion}.tgz`;
const piLicensePath = "licenses/earendil-works-pi-coding-agent.LICENSE";

function installedVersion(path: string): string {
  const manifestUrl = new URL(`../node_modules/${path}/package.json`, import.meta.url);
  const manifest = JSON.parse(readFileSync(manifestUrl, "utf8")) as { version?: unknown };
  if (typeof manifest.version !== "string") throw new Error(`${path} has no package version`);
  return manifest.version;
}

function dependencyManifest(parentManifest: URL | string, dependency: string): string {
  return createRequire(parentManifest).resolve(`${dependency}/package.json`);
}

function dependencyVersion(parentManifest: URL | string, dependency: string): string {
  const manifest = JSON.parse(readFileSync(dependencyManifest(parentManifest, dependency), "utf8")) as {
    version?: unknown;
  };
  if (typeof manifest.version !== "string") throw new Error(`${dependency} has no package version`);
  return manifest.version;
}

function lockedVersions(packages: Record<string, { version?: unknown }>, dependency: string): unknown[] {
  return [
    ...new Set(
      Object.entries(packages)
        .filter(([path]) => path === `node_modules/${dependency}` || path.endsWith(`/node_modules/${dependency}`))
        .map(([, manifest]) => manifest.version),
    ),
  ];
}

test("Pi and MCP security overrides are materialized by the root lockfile", () => {
  const lock = JSON.parse(readFileSync(new URL("../package-lock.json", import.meta.url), "utf8")) as {
    packages?: Record<string, { resolved?: unknown; version?: unknown; hasShrinkwrap?: unknown; license?: unknown }>;
  };
  const webUiLock = JSON.parse(
    readFileSync(new URL("../plugins/web-ui/package-lock.json", import.meta.url), "utf8"),
  ) as {
    packages?: Record<string, { version?: unknown }>;
  };
  const packages = lock.packages ?? {};
  const pi = packages["node_modules/@earendil-works/pi-coding-agent"];
  const piManifest = new URL("../node_modules/@earendil-works/pi-coding-agent/package.json", import.meta.url);
  const minimatchManifest = createRequire(piManifest).resolve("minimatch/package.json");

  assert.equal(pi?.resolved, piCodingAgentTarball);
  assert.notEqual(pi?.hasShrinkwrap, true);
  assert.equal(pi?.license, "MIT");

  for (const name of ["pi-ai", "pi-agent-core", "pi-schema", "pi-telemetry"]) {
    assert.deepEqual(lockedVersions(packages, `@earendil-works/${name}`), [piVersion]);
    assert.deepEqual(lockedVersions(webUiLock.packages ?? {}, `@earendil-works/${name}`), [piVersion]);
  }
  for (const name of ["pi-coding-agent", "pi-codemode", "pi-mcp", "pi-tui"]) {
    assert.deepEqual(lockedVersions(packages, `@earendil-works/${name}`), [piVersion]);
  }

  assert.deepEqual(lockedVersions(packages, "brace-expansion"), ["5.0.12"]);
  assert.deepEqual(lockedVersions(packages, "fast-uri").sort(), ["3.1.9", "4.2.3"]);
  assert.deepEqual(lockedVersions(packages, "hono"), ["4.13.16"]);
  assert.deepEqual(lockedVersions(packages, "protobufjs"), ["7.6.5"]);
  assert.deepEqual(lockedVersions(packages, "undici"), ["8.12.3"]);
  assert.deepEqual(lockedVersions(packages, "undici8"), ["8.12.3"]);
  assert.deepEqual(lockedVersions(packages, "@grpc/grpc-js"), ["1.14.5"]);
  assert.deepEqual(lockedVersions(packages, "@modelcontextprotocol/sdk"), ["1.32.2"]);
  assert.deepEqual(lockedVersions(packages, "axios"), ["1.20.0"]);
  assert.deepEqual(lockedVersions(packages, "ip-address"), ["10.7.5"]);
  assert.deepEqual(lockedVersions(packages, "proxy-addr"), ["2.0.8"]);
  assert.deepEqual(lockedVersions(packages, "smol-toml"), ["1.9.0"]);
  assert.deepEqual(lockedVersions(packages, "toml"), ["5.0.1"]);
  assert.deepEqual(lockedVersions(packages, "zod"), ["4.6.7"]);
  assert.deepEqual(lockedVersions(packages, "body-parser"), ["2.4.0"]);
  assert.deepEqual(lockedVersions(packages, "follow-redirects"), ["1.16.2"]);
  assert.deepEqual(lockedVersions(webUiLock.packages ?? {}, "follow-redirects"), ["1.16.2"]);
  assert.deepEqual(lockedVersions(packages, "cross-spawn"), ["7.1.2"]);
  assert.deepEqual(lockedVersions(packages, "tar"), ["8.0.2"]);
  assert.deepEqual(lockedVersions(packages, "ws"), ["8.23.1"]);
  assert.deepEqual(lockedVersions(webUiLock.packages ?? {}, "ws"), ["8.23.1"]);
  assert.deepEqual(lockedVersions(packages, "glob"), ["14.0.7"]);
  assert.deepEqual(lockedVersions(packages, "minimatch"), ["11.0.10"]);
  assert.match(
    readFileSync(new URL(`../${piLicensePath}`, import.meta.url), "utf8"),
    /Copyright \(c\) 2025 Mario Zechner/,
  );
  for (const dockerfile of ["deploy/core/Dockerfile", "deploy/egress-proxy/Dockerfile"]) {
    assert.match(
      readFileSync(new URL(`../${dockerfile}`, import.meta.url), "utf8"),
      new RegExp(`COPY ${piLicensePath}`),
    );
  }
  assert.deepEqual(lockedVersions(packages, "brace-expansion"), ["5.0.12"]);
  assert.deepEqual(lockedVersions(packages, "fast-uri").sort(), ["3.1.9", "4.2.3"]);
  assert.deepEqual(lockedVersions(packages, "fastify"), ["5.12.7"]);
  assert.deepEqual(lockedVersions(packages, "protobufjs"), ["7.6.5"]);
  assert.deepEqual(lockedVersions(packages, "qs"), ["6.17.1"]);
  assert.deepEqual(lockedVersions(webUiLock.packages ?? {}, "qs"), ["6.17.1"]);
  assert.deepEqual(lockedVersions(packages, "@hono/node-server"), ["2.1.6"]);
  assert.equal(dependencyVersion(minimatchManifest, "brace-expansion"), "5.0.12");
  assert.equal(dependencyVersion(piManifest, "undici"), "8.12.3");
  assert.equal(dependencyVersion(piManifest, "protobufjs"), "7.6.5");
  assert.equal(installedVersion("@hono/node-server"), "2.1.6");
  assert.equal(installedVersion("hono"), "4.13.16");
});

test("OpenCode tool validation and Effect TOML parsing work with patched dependencies", async () => {
  const { tool } = await import("@opencode-ai/plugin");
  const schema = tool.schema.object({ name: tool.schema.string(), count: tool.schema.number().int().positive() });
  assert.deepEqual(schema.parse({ name: "example", count: 2 }), { name: "example", count: 2 });
  assert.equal(schema.safeParse({ name: "example", count: -1 }).success, false);

  const pluginManifest = new URL("../node_modules/@opencode-ai/plugin/package.json", import.meta.url);
  assert.equal(dependencyVersion(pluginManifest, "effect"), "4.0.0-beta.103");
  const effectManifest = dependencyManifest(pluginManifest, "effect");
  assert.equal(dependencyVersion(effectManifest, "toml"), "5.0.1");
  const toml = createRequire(effectManifest)("toml") as { parse: (source: string) => unknown };
  const parsed = toml.parse('[server]\nport = 8080\n[[models]]\nname = "example"\n');
  assert.equal(Object.getPrototypeOf(parsed), null);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed)), {
    server: { port: 8080 },
    models: [{ name: "example" }],
  });
  assert.throws(() => toml.parse("port = ["));
});

test("patched model globs preserve matching and file traversal respects cancellation", async () => {
  const piManifest = new URL("../node_modules/@earendil-works/pi-coding-agent/package.json", import.meta.url);
  const { minimatch } = createRequire(piManifest)("minimatch") as {
    minimatch: (value: string, pattern: string) => boolean;
  };
  assert.equal(minimatch("openai/gpt-5", "openai/*"), true);
  assert.equal(minimatch("anthropic/claude", "openai/*"), false);
  assert.equal(minimatch("openai/gpt-5", "{openai,anthropic}/*"), true);

  const e2bManifest = new URL("../node_modules/e2b/package.json", import.meta.url);
  const { glob } = createRequire(e2bManifest)("glob") as {
    glob: (pattern: string, options: { cwd: string; signal?: AbortSignal }) => Promise<string[]>;
  };
  const cwd = fileURLToPath(new URL("../licenses", import.meta.url));
  assert.ok((await glob("*.LICENSE", { cwd })).includes("earendil-works-pi-coding-agent.LICENSE"));
  await assert.rejects(glob("**/*", { cwd, signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("the bundled connector SDK resolves patched HTTP and schema dependencies", () => {
  const lock = JSON.parse(
    readFileSync(new URL("../deploy/connector-sdk/package-lock.json", import.meta.url), "utf8"),
  ) as { packages: Record<string, { version?: unknown }> };
  assert.deepEqual(lockedVersions(lock.packages, "undici"), ["7.30.1"]);
  assert.deepEqual(lockedVersions(lock.packages, "zod"), ["4.6.7"]);
});

test("MCP Streamable HTTP works through the patched Hono major", async (t) => {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await transport.start();
  const server = createServer((request, response) => {
    void transport.handleRequest(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  t.after(async () => {
    await transport.close();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  });

  const address = server.address();
  assert(address && typeof address !== "string");
  const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
    method: "POST",
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: "{}",
  });
  const body = (await response.json()) as { error?: { code?: number } };
  assert.equal(response.status, 400);
  assert.equal(body.error?.code, -32700);
});

test("Fastify rejects malformed URLs before invoking a protected not-found handler", async (t) => {
  const app = Fastify();
  t.after(async () => app.close());
  app.register(
    async (api) => {
      api.setNotFoundHandler(async () => ({ error: "not_found" }));
    },
    { prefix: "/public" },
  );
  app.register(
    async (api) => {
      api.setNotFoundHandler(
        {
          preHandler: async (_request: FastifyRequest, reply: FastifyReply) => {
            reply.code(401).send({ error: "unauthorized" });
          },
        },
        async () => ({ secret: "private" }),
      );
    },
    { prefix: "/private" },
  );

  const unauthorized = await app.inject({ method: "GET", url: "/private/missing" });
  assert.equal(unauthorized.statusCode, 401);
  const malformed = await app.inject({ method: "GET", url: "/public/%zz" });
  assert.equal(malformed.statusCode, 400);
  assert.equal(malformed.body.includes("private"), false);
});

test("proxy trust cannot admit public IPv4 addresses through an IPv6 subnet", () => {
  const proxyAddress = createRequire(import.meta.url)("proxy-addr") as {
    compile(subnets: string[]): (address: string) => boolean;
  };
  const malformed = proxyAddress.compile(["::ffff:10.0.0.0/8"]);
  assert.equal(malformed("203.0.113.1"), false);
  const trusted = proxyAddress.compile(["::ffff:10.0.0.0/104"]);
  assert.equal(trusted("10.0.0.1"), true);
  assert.equal(trusted("203.0.113.1"), false);
});

test("package lockfiles use portable public tarball URLs without private registry credentials", () => {
  for (const path of [
    "package-lock.json",
    "cli/package-lock.json",
    "plugins/admin/package-lock.json",
    "plugins/auth/package-lock.json",
    "plugins/portal/package-lock.json",
    "plugins/web-ui/package-lock.json",
  ]) {
    const lock = JSON.parse(readFileSync(new URL(`../${path}`, import.meta.url), "utf8")) as {
      packages: Record<string, { resolved?: string }>;
    };
    for (const [name, entry] of Object.entries(lock.packages)) {
      if (!entry.resolved?.startsWith("http")) continue;
      const url = new URL(entry.resolved);
      const origin =
        path === "plugins/web-ui/package-lock.json" && name === "node_modules/xlsx"
          ? "https://cdn.sheetjs.com"
          : "https://registry.npmjs.org";
      assert.equal(url.origin, origin, `${path}: ${name}`);
      assert.equal(url.username, "");
      assert.equal(url.password, "");
    }
  }
});

test("the Web UI keeps browser-only SDKs out of the production dependency graph", () => {
  const { packages } = JSON.parse(
    readFileSync(new URL("../plugins/web-ui/package-lock.json", import.meta.url), "utf8"),
  ) as {
    packages: Record<string, { version?: string; dev?: boolean }>;
  };
  assert.equal(packages["node_modules/@earendil-works/pi-web-ui"]?.dev, true);
  assert.equal(packages["node_modules/@lmstudio/sdk"]?.dev, true);
  const zod = Object.entries(packages).filter(([path, info]) => path.endsWith("node_modules/zod") && !info.dev);
  assert.ok(zod.length > 0);
  for (const [, info] of zod) assert.equal(info.version, "4.6.7");
  assert.equal(packages["node_modules/dompurify"]?.version, "3.4.17");
});
