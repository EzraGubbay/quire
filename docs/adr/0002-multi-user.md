# ADR 0002: Multi-user Quire: users, ownership, bring-your-own AI

Status: Accepted (2026-12-25). Open signup, no user cap, one owner per project, bring-your-own AI and the
existing owner as first admin are owner decisions. Google as the second sign-in provider, the Claude subscription
default in decision 9 and MCP OAuth for Claude's web and mobile apps are plan defaults the owner may still change.
Supersedes the single-tenant clause of decision 5 of
[ADR 0001](0001-unified-backend.md) ("the data stays single-tenant") and the "Multi-user support" line of its Out of
scope list. Everything else in ADR 0001 stands.
Epic: #185 · Issues: #186–#191

## Context

Quire was built for one person: one GitHub login is allowed in, every row belongs to that person, two
environment API keys reach everything, one settings row holds everyone's preferences, and the AI runs on the
operator's own provider accounts. The owner has decided to open Quire to anyone who wants an account, on the
same single deployment, with each person paying for their own AI.

## Decision

1. **Users and identity.** A `users` table (role `admin` or `user`) and a `user_identities` table keyed on the
   sign-in provider and that provider's stable account id (the GitHub numeric id, the Google subject). Logins
   and emails are display data only, because they can be renamed and reused. GitHub is the first provider;
   Google follows. Accounts are never linked automatically by email; a signed-in user may link another provider.
2. **Open signup.** Anyone with a supported sign-in can create an account. There is no allowlist and no user
   cap. An admin-only switch can pause new signups (a launch and incident control, not an allowlist).
   Per-user and per-IP rate limits and a per-user storage quota protect the deployment.
3. **The existing owner becomes the first user and the admin.** A bootstrap step creates the admin on first
   boot and binds it to the existing GitHub login on first sign-in; a backfill gives every existing row to
   that user. Until the bootstrap admin has signed in, nobody else can sign up.
4. **Ownership.** Every project has exactly one owner (`projects.owner_user_id`); almost every other table
   inherits ownership through its project. The few tables that are not under a project (macros, AI usage,
   client logs, Lemida commands, mobile devices and uploads, jobs) carry a `user_id`. There is no sharing in
   this version; the resolver is written so that project membership can be added later.
5. **Enforcement in the application, at project resolution and at every child id.** Every transport resolves
   the caller to an explicit `Viewer` and resolves projects only through viewer-bound functions. Another
   user's project answers exactly like a missing one (404, `not_found`, "not found"), so no new error value is
   needed anywhere. Any action that takes a child id (a question, a file, an observation, a mapping) checks it
   against the resolved project. Background work runs as an explicit system identity that transports may not
   use, enforced by a guard test. Postgres row-level security and schema-per-tenant were rejected: the app
   connects as the table owner through a small pool, and request-less work (`after()`, jobs) would need its
   own context.
6. **Server Actions** start with `requireViewer()` (or the retained `requireSession()`), and no action is
   moved or renamed, so action ids stay stable.
7. **Sessions can be revoked.** Session tokens carry the user id, role and a session version. Disabling a
   user, deleting a user, or "sign out everywhere" bumps the version, and every surface (web, mobile devices,
   API keys, MCP) re-checks the user within about 30 seconds.
8. **Per-user API keys replace the environment keys.** Keys are random, shown once, stored as a hash, revocable,
   optionally limited to some projects, and carry exactly one scope: course MCP, research MCP, the runs API, or
   the Lemida agent. No key can run a Server Action, and a course key can never open the research MCP or the
   reverse, which keeps the course/research hard decoupling. The environment keys map to the admin during the
   transition and are retired later. Claude connectors belong to one user each: through a personal key in
   Claude Desktop or Claude Code, and through MCP OAuth for Claude's web and mobile apps.
9. **Bring your own AI.** Quire pays for no one's AI. Each user connects their own providers (Anthropic,
   OpenAI, Google, OpenRouter, or an OpenAI-compatible endpoint such as a local Ollama), by pasting an API key
   or, where the provider offers it, by signing in, and picks the models for each task. Credentials are
   encrypted at rest with envelope encryption (a per-credential data key wrapped by a server key ring from the
   environment, rotatable without re-encrypting data), are never logged, and are never shown again after
   saving (only the last four characters). User-supplied endpoints may not reach private networks. Using a
   personal Claude subscription through the Claude CLI stays available to the admin's own profile and is off
   for other users by default, because offering subscription sign-in inside a third-party product needs
   Anthropic's approval. Without a provider, everything except the AI features keeps working; without an
   embeddings provider, chat falls back to text search.
10. **One embedding column.** Embeddings stay in one 1536-dimension column. A user's embedding model must
    produce 1536 dimensions natively, by reduction, or by zero-padding (which leaves cosine distances
    unchanged). Each row records its embedding space, and retrieval only compares vectors from the same space.
    Changing the embedding model re-indexes that user's projects, at that user's cost, after an estimate.
11. **Accounting per user.** Every AI call is recorded against the user who caused it (directly, or through
    the job that carries the requesting user), with the provider and model. There is no platform cap; a user
    may set their own monthly budget.
12. **Settings are split.** A system settings row, written only by an admin (jobs pause, extraction mode,
    debug, signup switch, AI provider policy, price catalogue, default quotas), and a per-user settings table
    (theme, AI configuration, Lemida state, notifications). The admin sees users, storage and usage, never
    another user's content or credentials, in the app.
13. **Background work is owner-aware.** Jobs record the requesting user and are claimed fairly across users;
    push notifications reach only the project owner's devices; MCP upload links belong to the user who made
    them (50 open links per user); the Lemida command channel and the Drive inbox are per user, and a Drive
    folder must be verified before a user can claim it; the mobile change feed only carries the caller's
    projects.
14. **Account lifecycle.** Users can export everything they own as one archive and delete their account. A
    project hard delete exists for this. Deleted data leaves the live system at once and ages out of backups
    with the normal retention.
15. **Migrations.** The new tables and nullable owner columns ship first, in one expand migration. The owner
    columns become NOT NULL in a separate, owner-gated contract migration, only after the multi-user release
    has run for at least one deploy cycle with zero unowned rows.

## Consequences

Positive:
- One rule (resolve through the viewer, check child ids) covers web, mobile, desktop, MCP and the runs API.
- Most tables need no new column, because ownership flows from the project.
- The platform carries no AI cost and no billing.
- The resolver can grow project membership later without a data-model change for ownership.

Negative:
- Each transport must be converted by hand; until the old unscoped functions are deleted, a guard and a
  generated access matrix carry the safety.
- A single deployment's disk is shared by an uncapped number of users, so storage quotas and a free-disk guard
  are mandatory.
- Retrieval filters a shared vector index by project and space, so it relies on iterative index scans to keep
  recall as the index grows.
- Server-side encryption keys become operational state that must be backed up and rotated.

## Rejected options

- Postgres row-level security as the primary mechanism, and schema-per-tenant (see decision 5).
- An implicit "current viewer" read from async context inside lookups: low churn, but it fails open in
  background work.
- Invite-only signup, and a platform-paid AI allowance.
- Keying users on the GitHub login.
- Automatic account linking by email.
- A second vector column or per-user vector tables for different embedding sizes.

## Out of scope

- Sharing projects or courses between users.
- Billing.
- Email sign-in.
- Moving off the single deployment.
