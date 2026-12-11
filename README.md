# qm

[简体中文](./README.zh-CN.md)

> This repository is a downstream build of
> [yc-software/qm](https://github.com/yc-software/qm), focused on simpler deployment
> and day-to-day operations.

A multiplayer agent harness for work. In Slack and on the web.

![The QM web UI: a conversation about Victor Hugo, with personal sessions and workspace tools in the sidebar](./docs/screenshots/web-ui-hero.png)

## Setup

Tell your coding agent of choice `Let's deploy https://github.com/yc-software/qm`. From here, it should follow the deployment guide in this repo.

You can also try out a 3rd-party hosted version of QM [here](https://www.agent37.com/qm).

If you're an infra provider interested in offering a hosted version of QM, feel free to reach out.

## What is QM?

Most agents are designed like personal assistants. You can make one work for a whole
company, but it quickly gets complex. QM is designed for startups. Employees each get
their own isolated workspace and work independently without affecting each other, and
they can also collaborate with the agent in channels, group messages, and projects.

Each person and each room has its own scoped memory, files, keychain view, permissions,
crons, web apps, and durable sandbox.

It's built with open source in mind. Pick your own harness and model and switch between
them — Pi, OpenCode, Codex, and Claude Code all drive the same core, so a deployment
isn't tied to any single vendor.

## Features

- **Personal and shared scopes.** People customize the agent to be _theirs_, and still
  work with it collaboratively in Slack channels and projects.
- **Slack and web.** The same identity and configuration carries between Slack and the
  web app.
- **Admin control.** Set org-level configuration, security and sharing postures, and which
  harnesses and models are available.
- **Web apps.** Spin up custom internal apps and publish them to the right people.
- **Shared skills.** Skills are scope-owned and shareable by grant, with admin-gated
  promotion to the whole org and skill packs imported from git repositories.
- **Background work.** Crons, watches, and inbound webhooks run work while nobody's
  watching.

## What you can do with it

- Search internal notes, email, documents, databases, and the web together
- Build internal apps, publish them to the right people, and keep their data current
- Learn your writing voice from past sends, then triage your inbox on a schedule —
  labels and reply drafts included
- Work in an existing repository: run tests, open PRs, monitor CI, check system logs
- Track a project in a shared channel and post updates and follow-ups

## Architecture

```mermaid
flowchart LR
  DB[("Postgres<br/>sessions · memory · queue")]

  subgraph CORE["Headless core"]
    API["API · identity · policy · scheduler"]
    LOOP["Agent loop<br/>(Pi, OpenCode, Claude Code)"]
    API <--> LOOP
  end

  SBX["Per-scope sandbox<br/>files · tools · logged-in services"]

  DB <--> API
  LOOP <--> SBX
```

For durability, set `DATABASE_URL` and `SESSION_STORE=postgres` — without it, sessions
live in process memory and vanish on restart. To exercise a branch end to end — core,
Slack, web, admin, portal, against a real model and real Postgres — run
`npm run dev-instance`.

## Architecture

Every turn runs through a central core, which can use a variety of models and harnesses
to generate the response. A Postgres persistence layer holds user data, session history,
and other durable state. The agent has a small, fixed tool surface; one of those tools is
`execute`, which runs commands in the scope's own isolated sandbox — its durable computer,
where installed tools stay installed. The web UI and admin panel share one service; the portal and optional built-in
auth broker share another. These modules communicate with core over its HTTP API.
See [combined services](docs/combined-services.md) for configuration and migration;
Slack is an optional in-process plugin that core starts
and supervises through a direct service client.

The core runs TypeScript directly on Node and uses Fastify for HTTP. The Slack plugin
uses Bolt; the web UI builds with Vite and renders with Lit.

The core itself is generic. Everything specific to one company — org config, custom tools
and skills, sandbox image, infrastructure — lives in a **deployment directory** that the
[`qm` CLI](./cli/README.md) validates and deploys. Every substrate (harness, session
store, sandbox, memory) sits behind an interface. Memory can also be routed by scope to
[external providers](./docs/memory-providers.md) while retaining the built-in notebook.

## Security and secrets

QM's approach follows local coding agents like OpenCode, Codex, and Claude Code: the
agent acts as the person it's working for, with their credentials and permissions, and
everything it does is audited. An org picks one security posture, which narrower scopes
can only tighten:

- **Strict** — every harness tool call pauses for human approval, except the two
  no-effect turn enders.
- **Auto** (default) — a classifier screens provenance-labelled external data and tool
  results before they reach the model; a deployment can point that at its own screening
  proxy.
- **Dangerous** — no content screening, no pauses between tool calls.

The predeclared command policy — approval rules and hard denials for things like
recursive deletes or destructive SQL — applies in every posture, Dangerous included.

Sharing posture is independent:

- **Isolated** (default) — resources stay in their scope unless explicitly shared.
- **Open** — on a live authenticated internal human turn, the speaker's opted-in personal
  files, artifacts, skills, and memory may be read in an opted-in shared room. In the
  speaker's DM, files and skills from up to 25 recent shared contexts where they are still
  a member are available. Included memories are loaded into the prompt in full with source-scope
  labels and are also searchable; relevance ranking is not applied.
  The candidate window is limited to 100 recent sessions and file discovery to 200 files.
  Binary files still require explicit sharing before entering another conversation's computer.
  Cross-context memory search is available only through the active turn's memory tool;
  reusable sandbox API tokens retain their original memory scope.

The organization value is a ceiling, and personal and room scopes can opt out; Isolated
wins. “Follow organization” removes a personal or room override. Disabled memory recall
and writable-only recall still apply. Open does not mount a personal workspace into a room, carry credentials or message
history, widen writes, run in automation or ambient turns, cross organizations, add a
teammate's entitlement, or weaken screening, command approvals, or egress. It can still
reveal private information in a shared reply, so cross-context reads are provenance-labelled
and audited.

[`SECURITY.md`](./SECURITY.md) has the threat model, the operator assumptions, and the
known limitations.

## Deploy with Docker Compose

### Pull-only production deployment

[`compose.production.yaml`](./compose.production.yaml) is the single-host production
package. It runs the same QM services, including the required built-in `auth` email
sign-in broker, from Docker Hub images. A production host needs Docker Engine, Docker
Compose 2.20 or newer, `curl`, `cosign`, and a TLS-terminating reverse proxy or load balancer; it
does **not** need a source checkout, Node.js, npm, or a local image build.

The long-lived `.env.production` selects the release with one
`QM_RELEASE_TAG=prod-vMAJOR.MINOR.PATCH` value. The deployment script treats that tag only
as a GitHub Release selector: it verifies the signed checksum bundle and all image
signatures, stores the exact `@sha256` image set under `.releases/<tag>/`, and gives that
lock file to Compose. Docker never runs an unbound tag. `QM_POSTGRES_VOLUME` and
`QM_CORE_VOLUME` are literal Docker volume names, so changing the deployment directory or
Compose project cannot silently redirect durable data. Production images support Linux
`amd64`/`x86_64` hosts only.

The separate `release-production-images.yml` workflow publishes a production release
from `main` when its input uses `prod-vMAJOR.MINOR.PATCH`; the
existing Release and CLI workflows do not publish this production image set. Before
publishing, protect Git tags matching `prod-v*` from updates and deletion, enable Docker
Hub immutable tags for the same pattern on every target repository, and configure an
exclusive, least-privilege `DOCKERHUB_TOKEN` as an Environment secret, not a repository
secret. The `production-images` GitHub Environment must require release approval, allow
deployments only from `main`, and limit who may approve. Create
`lijixing/qm-production-staging` as a private repository; candidates are scanned there
before promotion, and its expired build tags should be removed after the 30-day recovery
window. Staging images must not be deployed. If promotion stops after writing any version
tag, dispatch the workflow with the failed run's `resume_run_id` so it reuses the
original 30-day signed digest artifacts instead of rebuilding. Treat the generated
digest manifest as the immutable release record used for deployment and rollback.

All keys in [`.env.production.example`](./.env.production.example) deliberately have
anonymous, syntactically usable example values, including secrets and the private JWK.
Those values are only documentation fixtures and must never be deployed. Create the real
file with the initializer; it generates distinct replacement secrets, a private JWK, and
the Docker socket group ID without printing secret values. This is a one-time installation
step; never run the initializer over an existing production configuration.

```bash
QM_RELEASE=prod-vX.Y.Z
mkdir qm-production && cd qm-production
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/compose.production.yaml"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/default.env.production.example"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/release.production.tag"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/images.production.env"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/images.production.json"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/SHA256SUMS"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/SHA256SUMS.bundle"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/init-production-env.sh"
curl -fsSLO "https://github.com/xingstudy/yc-qm/releases/download/${QM_RELEASE}/deploy-production-release.sh"
cosign verify-blob \
  --bundle SHA256SUMS.bundle \
  --certificate-identity='https://github.com/xingstudy/yc-qm/.github/workflows/release-production-images.yml@refs/heads/main' \
  --certificate-oidc-issuer=https://token.actions.githubusercontent.com \
  SHA256SUMS
sha256sum -c SHA256SUMS
mkdir -p scripts
install -m 700 init-production-env.sh scripts/init-production-env.sh
install -m 700 deploy-production-release.sh scripts/deploy-production-release.sh
./scripts/init-production-env.sh .env.production "$QM_RELEASE"
```

Do not substitute `prod-v0.7.1` in this procedure. That published bundle predates the
versioned deployer and contains an inconsistent hidden-template asset name. Publish and
use a later production release created by the updated workflow.

Before the first start, edit `.env.production`. Replace the operational example values
for the public HTTPS URL, organization ID, administrator grant, allowed email domain or
emails, mail sender and SMTP credentials, and a model-provider credential. Keep the
generated values backed up in a secret manager. The built-in broker also requires its
mail transport settings; its issuer, callback, and private endpoints must remain aligned
with the public URL and `auth` service settings in the template. Public release images do
not require `docker login`; authenticate with a deployment-only, read-only pull token only
for a private repository, registry policy, or Docker Hub rate limit.

The production template sets `ORG_ADMISSION=invite_only`. On a fresh database, set
`ORG_BOOTSTRAP_USERS` to the initial administrator email from `ADMIN_GRANTS` so that
administrator can sign in and invite members. On an existing deployment, set
`ORG_ADMISSION=invite_only` explicitly to stop new email-based self-registration.
In this mode, the production stack requires a verified address in
`AUTH_ALLOWED_EMAIL_DOMAIN`. To allow multiple corporate domains, set
`ORG_INVITE_EMAIL_DOMAINS` to their comma-separated list and admit them in the
applicable identity provider.
Review previously auto-joined users and any directory sources configured to provision users.

Set `PORTAL_MFA_REQUIRED=1` to require an authenticator code after sign-in. Users
set up their authenticator on their first sign-in and receive eight one-time recovery
codes. Portal sessions issued before MFA was enabled require a fresh sign-in.
See [Portal MFA](./plugins/portal/README.md#portal-mfa).

The production stack supports `QM_DATABASE_MODE=bundled` and `external`. Bundled mode
starts the packaged PostgreSQL service and requires a `POSTGRES_PASSWORD` of at least
eight characters; ordinary password characters are supported. Quote values containing
`$`, `#`, or whitespace according to Compose env-file syntax. External mode does not
start that service and instead requires the provider's complete, percent-encoded
`DATABASE_URL`. It does not impose a separate password length or format policy. The
operator must declare `QM_DATABASE_TRANSPORT=tls` or `private-network`; TLS mode is
verified against the live PostgreSQL session. The preflight waits for the selected
database and verifies session-level advisory locks plus `LISTEN`/`UNLISTEN` before core
starts. See the
[Docker Compose operations guide](./docs/docker-compose.md#production-database-modes)
before switching an existing deployment between modes.

After signature verification and configuration, deploy the selected release. The script
downloads the matching Compose and image manifest, verifies their signed checksums and all
seven image digests, writes the versioned release lock atomically, and then runs Compose
with both the long-lived configuration and verified lock. The Compose stack explicitly
pulls the matching `sandbox-local` image before core starts.

```bash
./scripts/deploy-production-release.sh
curl -fsS http://127.0.0.1:8088/healthz
```

`--wait` and `/healthz` only prove service liveness. Complete a browser sign-in using the
configured initial administrator grant, run a real non-mock Agent turn, confirm that a
`qm-sandbox-local` container is created, and verify the model provider and required
connectors before accepting the installation.

Back up and restore-test Postgres, `core-data`, and every `qm-home-*` volume before an
upgrade. Preserve the generated encryption and signing values with that backup. Losing
`CONNECTOR_SECRET_KEY` or `WEB_UI_IM_CREDENTIALS_KEY` can make stored connector or IM Bot credentials unreadable. Never use
`docker compose down -v` as a routine stop or upgrade command.

An existing deployment that already saved IM Bot credentials with `CONNECTOR_SECRET_KEY`
must derive the new scoped key before selecting the release that introduces
`WEB_UI_IM_CREDENTIALS_KEY`. The verified release deployer performs this migration
automatically. For a source-build stack, the following handles an unquoted existing connector
key while preserving the existing ciphertext without exposing the connector root to web-ui:

```bash
(
  set -euo pipefail
  if grep -q '^WEB_UI_IM_CREDENTIALS_KEY=' .env.production; then
    echo 'WEB_UI_IM_CREDENTIALS_KEY is already configured' >&2
    exit 1
  fi
  if [[ "$(awk -F= '$1 == "CONNECTOR_SECRET_KEY" { count++ } END { print count + 0 }' .env.production)" != 1 ]]; then
    echo 'CONNECTOR_SECRET_KEY must occur exactly once' >&2
    exit 1
  fi
  connector_secret="$(sed -n 's/^CONNECTOR_SECRET_KEY=//p' .env.production)"
  connector_secret="${connector_secret#"${connector_secret%%[![:space:]]*}"}"
  connector_secret="${connector_secret%"${connector_secret##*[![:space:]]}"}"
  if (( ${#connector_secret} < 32 )); then
    echo 'CONNECTOR_SECRET_KEY must be an unquoted value of at least 32 characters' >&2
    exit 1
  fi
  web_ui_im_key="$(printf '%s\0%s' 'web-ui-im-resource-v2' "$connector_secret" | sha256sum | awk '{print $1}')"
  printf 'WEB_UI_IM_CREDENTIALS_KEY=%s\n' "$web_ui_im_key" >> .env.production
  chmod 600 .env.production
)
```

Do not generate a random replacement during this upgrade: it would make existing IM Bot
credentials unreadable. New installations receive an independent random key from the
initializer. If the old connector value is quoted or uses dotenv escapes, normalize it to the
effective value first instead of running the source-build snippet directly. The verified
deployer also fails closed on quoted, interpolated, or inline-commented legacy values instead
of deriving a key from the wrong bytes.

For a routine release, keep the existing `.env.production`, change only
`QM_RELEASE_TAG`, and rerun `./scripts/deploy-production-release.sh`. Do not rerun the
initializer or replace database, encryption, signing, session, token, JWK, project, or
volume values. The deployer downloads and verifies the release-specific deployer before
re-executing it, then loads that release's Compose file and exact digest
lock and removes services no longer present in that release, so topology and images cannot
drift across releases. When release notes add required configuration, compare the new
template and add only those keys before deploying. For a data-compatible rollback, restore
the prior tag and rerun the deployer; otherwise restore the matching database and volume
backup as well. Keep the versioned `.releases/` directories as deployment and rollback
evidence. Deployers installed from `prod-v0.7.2` or earlier need the one-time signed
upgrade procedure in the
[Docker Compose operations guide](./docs/docker-compose.md#production-deployer-upgrades)
before selecting a newer tag.

For migration from the source-build stack, volume reuse checks, and source-build rollback,
follow [the Docker Compose operations guide](./docs/docker-compose.md#migrating-the-source-build-stack).

This remains a single-host deployment, not a high-availability or zero-downtime
platform. `QM_EDGE_PROXY_MODE=same-host` keeps the built-in HTTP edge on
`QM_BIND_ADDRESS=127.0.0.1`. When the TLS proxy is on another trusted machine, use
`QM_EDGE_PROXY_MODE=remote-proxy` and bind an address reachable from that proxy;
`0.0.0.0` is accepted, but the firewall or security group must admit the edge port only
from the proxy. The proxy-to-edge hop is HTTP, so keep it on a private network, VPN, or
tunnel, and make the proxy overwrite forwarded-address headers. Never expose the edge
directly to the Internet. Set `PORTAL_XFF_TRUSTED_HOPS` to the real trusted proxy chain;
one external proxy plus the built-in edge is two hops. Keep Postgres and all direct
application ports private. Firewall core's host-networked port 8080. Core mounts
`/var/run/docker.sock` and can create containers,
which is near-root control of the host: use a trusted, single-tenant Linux host, not a
shared machine. Configure host firewall rules, backups with restore drills, monitoring,
alerting, log rotation, resource limits, and an isolated sandbox boundary before treating
this as an Internet-facing production service.

If any credential was ever pasted into chat, a ticket, a shell history, or an earlier
environment file, rotate it before deployment. Rotate database and mail credentials,
OAuth/OIDC client credentials and private JWKs, all signing/session/token secrets, and
provider keys. A database password change after initialization also requires changing the
database role; changing encryption keys requires a planned credential migration.

### Source-build development and reference stack

The root [`docker-compose.yaml`](./docker-compose.yaml) builds and runs Postgres, core,
Web UI, Admin, Portal, and Nginx from this source checkout. The optional `auth` profile
adds qm's email sign-in broker.

This is a local-development, evaluation, and single-host reference stack. It does not
provide TLS, high availability, rolling releases, backups, monitoring, resource limits,
or a production-grade sandbox boundary. Core uses host networking and mounts the Docker
socket, so run the stack only on a trusted, single-tenant Linux host. For a hosted
production deployment, use the source-tree CLI described under
[Hosted deployment](#hosted-deployment).

The root Compose stack is different from the Docker target created by `qm init`: their
topologies, ports, configuration, and lifecycle commands are not interchangeable.

The local Docker sandbox releases its dedicated network when parked, retaining both
the stopped container and its home volume. Restart reconnects the container to a
fresh network, including when an operator deleted the previous network. The idle
sweeper also releases networks belonging to old stopped sandboxes in the current
organization without deleting their containers or volumes. Docker Engine 29+ uses
dynamically allocated `/29` sandbox subnets; older engines retain daemon-default
allocation. On older engines, size `default-address-pools` for expected concurrent
sandboxes using ranges that do not overlap host, LAN, or VPN routes. Changing daemon
pool settings requires an operator-managed Docker restart and does not resize
existing networks. Do not delete active sandbox networks or prune volumes to
recover address space.

### Prerequisites

- Linux or WSL2 with a running Docker Engine and Docker Compose v2
- Node.js 24.15+ and npm 11.10+ to build the local sandbox image
- `openssl` and `curl`
- Free local ports `5432`, `8080`, `8088`, `8090`, `8096`, and `8097`, plus
  `8099` when the `auth` profile is enabled

### Create `.env`

Copy the template, record the Docker socket group, and generate a different random value
for every secret. Keep `.env` out of Git and back up the values needed to decrypt durable
data.

```bash
cp .env.example .env

qm_socket_gid="$(stat -c %g /var/run/docker.sock)"
sed -i "s/^DOCKER_GID=.*/DOCKER_GID=${qm_socket_gid}/" .env

for qm_secret_name in \
  POSTGRES_PASSWORD \
  CONNECTOR_SECRET_KEY \
  WEB_UI_IM_CREDENTIALS_KEY \
  CORE_SIGNING_SECRET \
  CAPABILITY_SECRET \
  PORTAL_IDENTITY_SECRET \
  PORTAL_SESSION_SECRET \
  SKILL_SIGNING_SECRET
do
  qm_secret_value="$(openssl rand -hex 32)"
  sed -i "s/^${qm_secret_name}=.*/${qm_secret_name}=${qm_secret_value}/" .env
done
```

When upgrading an existing source-build stack that already has saved IM Bot credentials,
derive `WEB_UI_IM_CREDENTIALS_KEY` with the production upgrade procedure above, replacing
`.env.production` with `.env`; do not run this new-install random-key loop over the existing file.

On the first boot of a new local database, grant the default development principal
access to Admin:

```bash
sed -i 's/^ADMIN_GRANTS=.*/ADMIN_GRANTS=dev-admin:org_admin/' .env
```

`ADMIN_GRANTS` seeds an empty database once. Later admin changes are durable and are
managed from Admin rather than by editing `.env`.

### Key `.env` settings

Values marked “required” have no safe default. The generated signing and encryption
secrets must be distinct.

| Variable                                                                      | Default or requirement                  | Purpose                                                                                                                                         |
| ----------------------------------------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                                                           | Required                                | Password used by Compose to initialize and connect to Postgres. Changing it after the volume exists does not rotate the database role password. |
| `DOCKER_GID`                                                                  | Required                                | Numeric group ID of `/var/run/docker.sock`, allowing the unprivileged core process to create sandbox containers.                                |
| `CONNECTOR_SECRET_KEY`                                                        | Required                                | Encrypts connector credentials and other durable secret material. Losing it can make stored credentials unreadable.                             |
| `WEB_UI_IM_CREDENTIALS_KEY`                                                   | Required                                | Dedicated high-entropy secret of at least 32 characters for durable IM Bot credentials; a 32-byte hexadecimal key is accepted directly.         |
| `CORE_SIGNING_SECRET`                                                         | Required                                | Authenticates requests between core and trusted services.                                                                                       |
| `CAPABILITY_SECRET`                                                           | Required                                | Signs scoped capability tokens used by sandbox, blob, and egress paths.                                                                         |
| `PORTAL_IDENTITY_SECRET`                                                      | Required                                | Signs the browser identity that Portal forwards to private services and core.                                                                   |
| `PORTAL_SESSION_SECRET`                                                       | Required                                | Signs browser sessions. It must differ from `CORE_SIGNING_SECRET`.                                                                              |
| `SKILL_SIGNING_SECRET`                                                        | Required in production                  | Signs durable skill artifacts. Set it during initial setup even when using the development defaults.                                            |
| `ORG_ID`                                                                      | `acme`                                  | Stable organization identifier. Do not change it after storing organization-scoped data.                                                        |
| `HARNESS`                                                                     | `pi` in `.env.example`; `mock` if unset | Agent harness. `mock` returns canned responses and does not call a model.                                                                       |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`                   | Optional `.env` fallbacks               | Model-provider credentials. Real `pi` turns need at least one credential, set here or later in Admin.                                           |
| `HARNESS_SECURITY_POSTURE`                                                    | `auto`                                  | `strict`, `auto`, or `dangerous`; see [Security and secrets](#security-and-secrets).                                                            |
| `ADMIN_GRANTS`                                                                | Empty                                   | One-time seed in the form `<principal>:org_admin`; local bypass uses `dev-admin`.                                                               |
| `WEB_UI_PRINCIPALS`                                                           | Empty                                   | Optional comma-separated principal allowlist. Empty allows any principal verified by Portal; set it when only a subset should have access.      |
| `QM_BIND_ADDRESS`, `QM_HTTP_PORT`                                             | `127.0.0.1`, `8088`                     | Nginx browser entry point.                                                                                                                      |
| `QM_INTERNAL_BIND_ADDRESS`                                                    | `127.0.0.1`                             | Bind address for Postgres and direct Web UI, Admin, Portal, and auth diagnostic ports. It does not restrict core's host-networked port `8080`.  |
| `PORTAL_PUBLIC_URL`                                                           | `http://localhost:8088`                 | Browser-visible origin; use the externally reachable HTTPS URL in production.                                                                   |
| `PORTAL_LOCAL_AUTH_BYPASS`                                                    | `1`                                     | Development-only login as `PORTAL_DEV_PRINCIPAL`. Set to `0` before any non-local exposure.                                                     |
| `PORTAL_DEPLOYMENTS_ENABLED`                                                  | `1`                                     | Enables deployment routes. Set to `0` to disable them, including for Playground mode.                                                           |
| `PORTAL_XFF_TRUSTED_HOPS`                                                     | `1`                                     | Number of trusted reverse proxies used to derive client addresses. Match the real proxy chain.                                                  |
| `OIDC_ALLOWED_EMAIL_DOMAIN`, `OIDC_ALLOWED_EMAILS`, `PORTAL_EXPECTED_TEAM_ID` | At least one in production              | Limits sign-in to an email domain, explicit email list, or Slack workspace.                                                                     |
| `RATE_LIMIT_PER_WINDOW`, `RATE_LIMIT_WINDOW_MS`                               | `60`, `60000`                           | Per-principal request limit and window in milliseconds.                                                                                         |
| `BUDGET_USD_PER_WINDOW`, `ORG_BUDGET_USD_PER_WINDOW`, `BUDGET_WINDOW_MS`      | `25`, `100`, `86400000`                 | Per-principal and organization model-spend budgets and their window.                                                                            |

For production OIDC, set `NODE_ENV=production`, `PORTAL_LOCAL_AUTH_BYPASS=0`, an
HTTPS `PORTAL_PUBLIC_URL`, all `OIDC_*` endpoint and client settings, and at least one
identity boundary: `OIDC_ALLOWED_EMAIL_DOMAIN`, `OIDC_ALLOWED_EMAILS`, or
`PORTAL_EXPECTED_TEAM_ID`. The optional built-in broker additionally requires the
`AUTH_*` signing/client settings, an email allowlist, and either Resend or SMTP
credentials; start it with `--profile auth`. See
[`docs/docker-compose.md`](./docs/docker-compose.md),
[`plugins/portal/README.md`](./plugins/portal/README.md), and
[`plugins/auth/README.md`](./plugins/auth/README.md) for the complete contracts.

### Build, start, and verify

Install dependencies, build the sandbox image used for real agent turns, validate the
resolved Compose configuration, and start the stack:

```bash
npm ci
npm run sandbox:local:build
docker compose config --quiet
docker compose up -d --build --wait
```

The default stack omits the optional email broker. Include it when its `AUTH_*`
configuration is ready:

```bash
docker compose --profile auth up -d --build --wait
```

Check process liveness, then open the browser surfaces:

```bash
curl -fsS http://127.0.0.1:8080/healthz
curl -fsS http://127.0.0.1:8088/healthz
```

- Web UI: <http://localhost:8088/>
- Admin: <http://localhost:8088/admin/>

`--wait` and `/healthz` prove only that the processes are alive. Before relying on the
deployment, sign in, run a real agent turn, confirm that a sandbox is created, and verify
the model and any required connectors.

### Operate and upgrade

```bash
docker compose ps
docker compose logs -f --tail=200 core portal nginx
docker compose down
```

`postgres-data` and `core-data` survive `docker compose down`. Per-scope sandbox homes
live in separate `qm-home-*` Docker volumes. `docker compose down -v` deletes the two
Compose-managed volumes but does not remove those sandbox volumes; never use it as an
ordinary stop command.

After checking out an approved revision, rebuild the sandbox and application images:

```bash
npm ci
npm run sandbox:local:build
docker compose up -d --build --wait
```

Take and test a backup before upgrading. A complete recovery plan covers Postgres,
`core-data`, every `qm-home-*` volume, and the secrets needed to decrypt or verify them.
Compose does not provide database rollback, high availability, or zero-downtime rollout.

### Security boundary

- Never expose the stack through a proxy, tunnel, port forward, or non-loopback bind while
  `PORTAL_LOCAL_AUTH_BYPASS=1`.
- Expose only a TLS-terminating edge. Keep Postgres and the direct core, Web UI, Admin,
  Portal, and auth ports private. Core port `8080` uses host networking and must also be
  blocked by the host firewall.
- Mounting `/var/run/docker.sock` gives core near-root control of the host. Do not run this
  stack on a shared or untrusted machine.
- Add external secret management, database backups with restore drills, monitoring,
  alerting, log rotation, resource limits, and an isolated sandbox before treating the
  reference stack as a production service.

### Hosted deployment

Fly.io and AWS deployments use the current source tree and an organization layer. Do not
initialize this private fork from the public `@yc-software/qm` package because that would
omit downstream changes.

```bash
npm ci
node cli/bin/qm.ts init deploy/layers/<org> --org <slug> --target <fly-or-aws>
node cli/bin/qm.ts check --config deploy/layers/<org>/qm.config.jsonc
```

Then follow the [source deployment skill](./.codex/skills/deploy-qm/SKILL.md) for
the layer paths and source-build commands, including `up --build-from=.` on every
deployment. Plain `up` can select package images that omit this fork's changes.
The skill applies the acceptance checks from [`deployment.md`](./deployment.md)
and the generated layer runbook. These hosted targets use their own managed edge
and do not use the root Compose stack.

Local development and focused validation commands: [AGENTS.md](./AGENTS.md).

## Contributing

We take contributions as _human-written_ text, not code — see
[`CONTRIBUTING.md`](./CONTRIBUTING.md). Describe the change you'd like informally in a
`.txt` or `.md` file in [`adrs/`](./adrs/), and if we're aligned we'll handle the
implementation. Report vulnerabilities privately — see [`SECURITY.md`](./SECURITY.md),
not a public issue.

## Customize your instance

The deployment repository above carries config and a sandbox layer, and never needs a
source checkout. Some organizations want the opposite trade: the whole codebase in one
place, so engineers and coding agents read core and customizations together, while the
customizations themselves stay private. This repository follows that **private
downstream** model: its history begins as a clone of qm, while deployment-focused
improvements and other local changes may intentionally diverge from upstream.

Populate it once, then clone it to work in:

```bash
gh repo create <org>/qm-private --private

git clone --bare git@github.com:yc-software/qm qm-seed.git
git -C qm-seed.git push --mirror git@github.com:<org>/qm-private
rm -rf qm-seed.git

git clone git@github.com:<org>/qm-private
git -C qm-private remote add upstream git@github.com:yc-software/qm
```

Create the private fork with a plain clone, as shown above, and never with GitHub's fork
feature. The word "fork" here names the concept — a downstream copy that diverges
deliberately and merges from upstream — not GitHub's Fork button. A GitHub fork inherits
the visibility of the repository it came from, so a fork of a public repository cannot be
made private. A GitHub fork also shares one object network with the repository it came
from, so commits pushed to the fork stay fetchable by SHA from the public side. Many
organizations disallow forking private repositories as well. A plain clone has none of
these problems, and it costs one thing: the clone is an ordinary repository, so upstream's
CI workflows run live in your own account. Expect to supply the secrets those workflows
need, or disable the ones you do not want running.

Everything specific to your organization goes in `deploy/layers/<org>/` — config, sandbox
tools and skills, plugin images, infrastructure — in the same shape `qm init` produces. See
[`deploy/layers/README.md`](./deploy/layers/README.md). Keeping organization-specific data
inside that boundary still makes upstream merges easier even when shared code diverges.

Use `update-qm` when deliberately merging upstream qm into this repository. Upstream updates
are merged rather than rebased, and downstream changes remain in this repository.

## Going deeper

- [`docs/getting-started.md`](./docs/getting-started.md) — first run, end to end
- [`cli/README.md`](./cli/README.md) — the `qm` CLI and the deployment directory contract
- [`docs/deploy-directory.md`](./docs/deploy-directory.md) — the deployment directory in full
- [`docs/porter.md`](./docs/porter.md) — running qm on Porter
- [`.env.example`](./.env.example) — every knob, documented in place
- [`plugins/`](./plugins) — the surfaces (Slack, web UI, admin, portal)

## License

Except where otherwise noted, QM is available under the [MIT License](./LICENSE).
