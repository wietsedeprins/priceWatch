import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeApiKey, makeApp, makeUser, PASSWORD, prisma, resetDatabase } from "./helpers.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await makeApp();
});
beforeEach(resetDatabase);
afterAll(async () => {
  await app.close();
  await prisma.$disconnect();
});

describe("login / logout", () => {
  it("logs in with valid credentials and returns a session token", async () => {
    const user = await makeUser();
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: user.email.toUpperCase(), password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    const { token, expiresAt } = res.json();
    expect(token).toMatch(/^pws_/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json()).toMatchObject({ id: user.id, email: user.email, auth: { kind: "session" } });
    expect(me.json()).not.toHaveProperty("passwordHash");
  });

  it("rejects a wrong password and an unknown e-mail with the same response", async () => {
    const user = await makeUser();
    const wrong = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: user.email, password: "wrong password!!" },
    });
    const unknown = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "nobody@example.test", password: "wrong password!!" },
    });
    expect(wrong.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
    expect(wrong.json().error.message).toBe(unknown.json().error.message);
    expect(
      await prisma.auditLog.count({ where: { action: "auth.login_failed", userId: user.id } }),
    ).toBe(1);
  });

  it("rejects inactive users", async () => {
    const user = await makeUser();
    await prisma.user.update({ where: { id: user.id }, data: { active: false } });
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: user.email, password: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
    // Existing sessions stop working too.
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: user.headers })).statusCode,
    ).toBe(401);
  });

  it("revokes the session on logout", async () => {
    const user = await makeUser();
    const out = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      headers: user.headers,
    });
    expect(out.statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: user.headers })).statusCode,
    ).toBe(401);
  });

  it("rejects expired sessions", async () => {
    const user = await makeUser();
    await prisma.session.updateMany({
      where: { userId: user.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(
      (await app.inject({ method: "GET", url: "/api/auth/me", headers: user.headers })).statusCode,
    ).toBe(401);
  });

  it("validates the login body", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      payload: { email: "not-an-email" },
    });
    expect(res.statusCode).toBe(400);
  });
});

describe("authentication on protected routes", () => {
  it.each([
    ["no header", undefined],
    ["wrong scheme", "Basic dXNlcjpwYXNz"],
    ["malformed token", "Bearer abc"],
    ["unknown token", `Bearer pwk_${"A".repeat(43)}`],
  ])("returns 401 for %s", async (_label, authorization) => {
    const res = await app.inject({
      method: "GET",
      url: "/api/products",
      headers: authorization ? { authorization } : {},
    });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe("UNAUTHORIZED");
  });

  it("keeps health endpoints public", async () => {
    expect((await app.inject({ method: "GET", url: "/api/health/live" })).statusCode).toBe(200);
  });
});

describe("API keys and scopes", () => {
  it("creates a key once, lists it without the secret, and authenticates with it", async () => {
    const user = await makeUser();
    const created = await app.inject({
      method: "POST",
      url: "/api/api-keys",
      headers: user.headers,
      payload: { name: "mcp", scopes: ["read", "write"] },
    });
    expect(created.statusCode).toBe(201);
    const { key, id, prefix } = created.json();
    expect(key).toMatch(/^pwk_/);
    expect(key.startsWith(prefix)).toBe(true);

    const list = await app.inject({ method: "GET", url: "/api/api-keys", headers: user.headers });
    expect(list.json().data).toHaveLength(1);
    expect(JSON.stringify(list.json())).not.toContain(key);
    // Only the hash is stored.
    const row = await prisma.apiKey.findUniqueOrThrow({ where: { id } });
    expect(row.keyHash).not.toContain(key.slice(4));

    const me = await app.inject({
      method: "GET",
      url: "/api/auth/me",
      headers: { authorization: `Bearer ${key}` },
    });
    expect(me.json().auth).toEqual({ kind: "api_key", scopes: ["read", "write"] });
  });

  it("enforces read/write/admin scopes", async () => {
    const user = await makeUser();
    const readOnly = await makeApiKey(user, ["read"]);
    expect(
      (await app.inject({ method: "GET", url: "/api/products", headers: readOnly.headers }))
        .statusCode,
    ).toBe(200);
    const post = await app.inject({
      method: "POST",
      url: "/api/products",
      headers: readOnly.headers,
      payload: { name: "Test" },
    });
    expect(post.statusCode).toBe(403);
    expect(post.json().error.code).toBe("FORBIDDEN");

    const writer = await makeApiKey(user, ["read", "write"]);
    expect(
      (await app.inject({ method: "GET", url: "/api/api-keys", headers: writer.headers }))
        .statusCode,
    ).toBe(403);
  });

  it("rejects revoked and expired keys", async () => {
    const user = await makeUser();
    const key = await makeApiKey(user, ["read"]);
    const revoke = await app.inject({
      method: "DELETE",
      url: `/api/api-keys/${key.id}`,
      headers: user.headers,
    });
    expect(revoke.statusCode).toBe(204);
    expect(
      (await app.inject({ method: "GET", url: "/api/products", headers: key.headers })).statusCode,
    ).toBe(401);

    const expiring = await makeApiKey(user, ["read"]);
    await prisma.apiKey.update({
      where: { id: expiring.id },
      data: { expiresAt: new Date(Date.now() - 1) },
    });
    expect(
      (await app.inject({ method: "GET", url: "/api/products", headers: expiring.headers }))
        .statusCode,
    ).toBe(401);
  });

  it("does not let a user revoke another user's key", async () => {
    const a = await makeUser("a");
    const b = await makeUser("b");
    const key = await makeApiKey(a, ["read"]);
    const res = await app.inject({
      method: "DELETE",
      url: `/api/api-keys/${key.id}`,
      headers: b.headers,
    });
    expect(res.statusCode).toBe(404);
    expect((await prisma.apiKey.findUniqueOrThrow({ where: { id: key.id } })).revokedAt).toBeNull();
  });

  it("writes audit logs for key creation and revocation", async () => {
    const user = await makeUser();
    const created = await app.inject({
      method: "POST",
      url: "/api/api-keys",
      headers: user.headers,
      payload: { name: "x" },
    });
    await app.inject({
      method: "DELETE",
      url: `/api/api-keys/${created.json().id}`,
      headers: user.headers,
    });
    const actions = (
      await prisma.auditLog.findMany({ where: { userId: user.id }, orderBy: { createdAt: "asc" } })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining(["api_key.create", "api_key.revoke", "auth.login"]),
    );
  });
});
