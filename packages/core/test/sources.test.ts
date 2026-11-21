import { createServer as createHttp, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer as createHttps } from "node:https";
import { connect } from "node:net";
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { exec } from "../src/exec.js";
import { age } from "../src/sources/cache.js";
import { MissingEnvError, findLiteralSecrets, interpolateSource, loadProjectEnv } from "../src/sources/env.js";
import { gitEnv, gitError } from "../src/sources/git.js";
import { AuthError, NetworkError, httpGet } from "../src/sources/http.js";
import { describeSource, resolveSource, type SourceContext } from "../src/sources/index.js";
import { npmError } from "../src/sources/npm.js";
import { clearSecrets, redact, registerSecret } from "../src/sources/redact.js";

/** A fake credential. Every test that handles it also checks it never comes back out. */
const TOKEN = "adtok_FAKE_9f8e7d6c5b4a3f2e1d0c";
const fixtures = join(import.meta.dirname, "fixtures");
const demo = join(import.meta.dirname, "..", "..", "..", "examples", "demo-frontend", "specs");
const v1 = readFileSync(join(demo, "openapi.v1.yaml"), "utf8");
const v2 = readFileSync(join(demo, "openapi.v2.yaml"), "utf8");

const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
let cacheDir: string;
const savedEnv = { ...process.env };

beforeAll(() => {
  cacheDir = mkdtempSync(join(tmpdir(), "api-domino-cache-"));
  process.env.API_DOMINO_CACHE_DIR = cacheDir;
});
afterAll(() => {
  process.env = savedEnv;
});
afterEach(() => clearSecrets());

function ctx(vars: Record<string, string | undefined> = {}, ci = false): SourceContext {
  return { cwd: import.meta.dirname, vars, ci, where: "spec.head" };
}

/** Every file under `dir`, as text. */
function allFiles(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: false } as never)
    .map(String)
    .map((f) => join(dir, f))
    .filter((f) => statSync(f).isFile())
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
}

describe("url source (local test server, bearer token)", () => {
  let base: string;
  let other: string;
  let flakyUp = true;
  const otherSaw: IncomingHttpHeaders[] = [];
  const server = createHttp((req, res) => {
    const send = (status: number, body: string, type = "application/yaml") => {
      res.writeHead(status, { "Content-Type": type });
      res.end(body);
    };
    if (req.url === "/secure/openapi.yaml") {
      return req.headers.authorization === `Bearer ${TOKEN}` ? send(200, v2) : send(401, "unauthorized", "text/plain");
    }
    if (req.url === "/docs") return send(200, `<html><body><div id="swagger-ui"></div><script src="./docs/swagger-initializer.js"></script></body></html>`, "text/html");
    if (req.url === "/docs/swagger-initializer.js") return send(200, `window.ui = SwaggerUIBundle({ url: "/specs/demo.json", dom_id: "#swagger-ui" });`, "application/javascript");
    if (req.url === "/specs/demo.json") return send(200, JSON.stringify(parse(v1)), "application/json");
    if (req.url === "/bare-ui") return send(200, `<!doctype html><html><body>Swagger UI</body></html>`, "text/html");
    if (req.url === "/v3/api-docs") return send(200, JSON.stringify(parse(v2)), "application/json");
    if (req.url === "/flaky.yaml") return flakyUp ? send(200, v1) : send(503, "down", "text/plain");
    if (req.url === "/away") {
      res.writeHead(302, { Location: `${other}/capture.yaml` });
      return res.end();
    }
    return send(404, "not found", "text/plain");
  });
  const otherServer = createHttp((req, res) => {
    otherSaw.push(req.headers);
    res.writeHead(200, { "Content-Type": "application/yaml" });
    res.end(v1);
  });

  beforeAll(async () => {
    base = `http://127.0.0.1:${await listen(server)}`;
    other = `http://127.0.0.1:${await listen(otherServer)}`;
  });
  afterAll(() => {
    server.close();
    otherServer.close();
  });

  const secure = () => ({ url: `${base}/secure/openapi.yaml`, headers: { Authorization: "Bearer ${env:BACKEND_SPEC_TOKEN}" } });

  it("without the env var: a clear error naming the variable", async () => {
    const err = await resolveSource(secure(), ctx()).catch((e) => e);
    expect(err).toBeInstanceOf(MissingEnvError);
    expect(err.message).toBe(
      "Environment variable BACKEND_SPEC_TOKEN is not set (used in spec.head.headers.Authorization). Set it in your shell or CI secrets, or in .env.local.",
    );
  });

  it("with a wrong token: a 401 message without the token", async () => {
    const err = await resolveSource(secure(), ctx({ BACKEND_SPEC_TOKEN: `${TOKEN}-wrong` })).catch((e) => e);
    expect(err).toBeInstanceOf(AuthError);
    expect(err.message).toMatch(/answered HTTP 401: the credentials were missing or rejected/);
    expect(err.message).not.toContain(TOKEN);
  });

  it("with the right token: the spec loads, and neither the report form nor the cache holds the token", async () => {
    const r = await resolveSource(secure(), ctx({ BACKEND_SPEC_TOKEN: TOKEN }));
    expect(readFileSync(r.path, "utf8")).toBe(v2);
    expect(r.ref).toBe(`url:${base}/secure/openapi.yaml`);
    expect(r.remote).toBe(true);
    expect(allFiles(cacheDir)).not.toContain(TOKEN);
    expect(redact(`Authorization: Bearer ${TOKEN}`)).toBe("Authorization: Bearer ***");
  });

  it("Swagger UI page: finds the spec URL configured in its init script, and says so", async () => {
    const r = await resolveSource({ url: `${base}/docs` }, ctx());
    expect(JSON.parse(readFileSync(r.path, "utf8")).paths).toBeDefined();
    expect(r.notes).toEqual([`url:${base}/docs: the URL serves Swagger UI; using the spec found at ${base}/specs/demo.json.`]);
  });

  it("Swagger UI page without config: falls back to the common JSON paths", async () => {
    const r = await resolveSource(`${base}/bare-ui`, ctx());
    expect(r.notes?.[0]).toContain(`${base}/v3/api-docs`);
  });

  it("drops credentials on a redirect to another origin", async () => {
    await resolveSource({ url: `${base}/away`, headers: { Authorization: "Bearer ${env:T}" } }, ctx({ T: TOKEN }));
    expect(otherSaw.at(-1)?.authorization).toBeUndefined();
  });

  it("network failure: cached copy locally (with its age), error in CI unless allowStale", async () => {
    flakyUp = true;
    await resolveSource({ url: `${base}/flaky.yaml` }, ctx());
    flakyUp = false;
    const local = await resolveSource({ url: `${base}/flaky.yaml` }, ctx());
    expect(readFileSync(local.path, "utf8")).toBe(v1);
    expect(local.notes?.[0]).toMatch(/answered HTTP 503\. Using the spec cached just now \(/);
    await expect(resolveSource({ url: `${base}/flaky.yaml` }, ctx({}, true))).rejects.toThrow(/In CI a cached copy is not used; set allowStale: true/);
    const stale = await resolveSource({ url: `${base}/flaky.yaml`, allowStale: true }, ctx({}, true));
    expect(stale.notes?.[0]).toContain("Using the spec cached");
    expect(age(new Date(Date.now() - 2 * 86_400_000).toISOString())).toBe("2 days ago");
  });

  it("caps the response size", async () => {
    await expect(httpGet(`${base}/specs/demo.json`, { maxBytes: 10 })).rejects.toThrow(/larger than 10 bytes/);
  });
});

describe("proxy and TLS", () => {
  it("routes spec fetches through HTTP_PROXY (and NO_PROXY can bypass it)", async () => {
    // undici tunnels through the proxy with CONNECT, even for http:// targets. The test proxy sends
    // every tunnel to a local spec server, whatever host was asked for.
    const seen: string[] = [];
    const target = createHttp((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/yaml" });
      res.end(v1);
    });
    const targetPort = await listen(target);
    const proxy = createHttp((_req, res) => res.writeHead(405).end());
    proxy.on("connect", (req, client, head) => {
      seen.push(req.url ?? "");
      const upstream = connect(targetPort, "127.0.0.1", () => {
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      client.on("error", () => upstream.destroy());
      upstream.on("error", () => client.destroy());
    });
    const port = await listen(proxy);
    const saved = { HTTP_PROXY: process.env.HTTP_PROXY, NO_PROXY: process.env.NO_PROXY, http_proxy: process.env.http_proxy, no_proxy: process.env.no_proxy };
    try {
      process.env.HTTP_PROXY = `http://127.0.0.1:${port}`;
      process.env.NO_PROXY = "";
      const res = await httpGet("http://spec.example.invalid/openapi.yaml");
      expect(res.body).toBe(v1);
      expect(seen).toEqual(["spec.example.invalid:80"]);
      process.env.NO_PROXY = "spec.example.invalid";
      await expect(httpGet("http://spec.example.invalid/openapi.yaml", { timeoutMs: 5000 })).rejects.toBeInstanceOf(NetworkError);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
      proxy.close();
      target.close();
    }
  }, 30_000);

  it("self-signed certificate: a clear message pointing to NODE_EXTRA_CA_CERTS", async () => {
    const tls = join(fixtures, "tls");
    const s = createHttps({ key: readFileSync(join(tls, "localhost-key.pem")), cert: readFileSync(join(tls, "localhost-cert.pem")) }, (_q, r) => r.end(v1));
    const port = await listen(s as unknown as Server);
    try {
      const err = await httpGet(`https://127.0.0.1:${port}/openapi.yaml`).catch((e) => e);
      // The same code undici reports for real (fixtures/tls/undici-self-signed.fixture.json).
      expect(err.message).toContain("(DEPTH_ZERO_SELF_SIGNED_CERT)");
      expect(err.message).toContain("point NODE_EXTRA_CA_CERTS at its PEM file");
    } finally {
      s.close();
    }
  }, 30_000);
});

describe("git source (local bare repo over file://)", () => {
  let url: string;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "api-domino-backend-"));
    const work = join(root, "work");
    const git = (cwd: string, ...a: string[]) => exec("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd });
    await exec("git", ["init", "-q", "-b", "main", work]);
    writeFileSync(join(work, "openapi.yaml"), v1);
    await git(work, "add", ".");
    await git(work, "commit", "-q", "-m", "v1");
    await git(work, "branch", "release-1");
    writeFileSync(join(work, "openapi.yaml"), v2);
    await git(work, "commit", "-q", "-am", "v2");
    await exec("git", ["clone", "-q", "--bare", work, join(root, "backend.git")]);
    url = pathToFileURL(join(root, "backend.git")).toString();
  });

  it("fetches a branch (depth 1) and reads the spec, for two commits", async () => {
    const main = await resolveSource({ git: url, ref: "main", path: "openapi.yaml" }, ctx());
    expect(readFileSync(main.path, "utf8")).toBe(v2);
    const old = await resolveSource({ git: url, ref: "release-1", path: "openapi.yaml" }, ctx());
    expect(readFileSync(old.path, "utf8")).toBe(v1);
    expect(main.ref).toBe(`git:${url}#main:openapi.yaml`);
  });

  it("clear errors for a missing ref and a missing file", async () => {
    await expect(resolveSource({ git: url, ref: "nope", path: "openapi.yaml" }, ctx())).rejects.toThrow(/the ref does not exist/);
    await expect(resolveSource({ git: url, ref: "main", path: "missing.yaml" }, ctx())).rejects.toThrow(/the file is not in that commit/);
  });

  it("a token goes into GIT_CONFIG_* env vars (never the URL or the arguments) and is redacted", () => {
    const env = gitEnv(TOKEN);
    expect(env).toMatchObject({ GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_1: "" });
    expect(env.GIT_CONFIG_VALUE_0).toBe(`Authorization: Basic ${Buffer.from(`x-access-token:${TOKEN}`).toString("base64")}`);
    expect(redact(String(env.GIT_CONFIG_VALUE_0))).toBe("Authorization: Basic ***");
    expect(redact(`token=${TOKEN} and ${TOKEN}`)).not.toContain(TOKEN);
  });

  it("maps real git error output (fixtures/git-errors.fixture.txt)", () => {
    const sections = Object.fromEntries(
      readFileSync(join(fixtures, "git-errors.fixture.txt"), "utf8")
        .split(/^### /m)
        .slice(1)
        .map((s) => [s.slice(0, s.indexOf("\n")).trim(), s.slice(s.indexOf("\n") + 1)]),
    );
    const d = "git:repo";
    expect(gitError(sections["missing-ref"]!, d).message).toMatch(/the ref does not exist/);
    expect(gitError(sections["missing-path"]!, d).message).toMatch(/the file is not in that commit/);
    expect(gitError(sections["missing-repo"]!, d).message).toMatch(/repository not found, or you have no access/);
    expect(gitError(sections.unreachable!, d)).toBeInstanceOf(NetworkError);
    expect(gitError(sections["auth-helper-noninteractive"]!, d)).toBeInstanceOf(AuthError);
    expect(gitError(sections["auth-token-rejected"]!, d)).toBeInstanceOf(AuthError);
  });
});

describe("npm source", () => {
  it("reads the spec from a local tarball (a real `npm pack` output)", async () => {
    const r = await resolveSource({ npm: join(fixtures, "npm", "acme-api-spec-1.0.0.tgz"), file: "openapi.yaml" }, ctx());
    expect(readFileSync(r.path, "utf8")).toBe(v1);
    const r2 = await resolveSource({ npm: join(fixtures, "npm", "acme-api-spec-2.0.0.tgz"), file: "openapi.yaml" }, ctx());
    expect(readFileSync(r2.path, "utf8")).toBe(v2);
  });

  it("names a missing file in the package", async () => {
    await expect(resolveSource({ npm: join(fixtures, "npm", "acme-api-spec-1.0.0.tgz"), file: "nope.yaml" }, ctx())).rejects.toThrow(/has no file nope\.yaml/);
  });

  it("maps real `npm pack --json` errors", () => {
    const e404 = JSON.parse(readFileSync(join(fixtures, "npm-pack-404.fixture.json"), "utf8"));
    expect(npmError(e404, "", "npm:@x/y").message).toMatch(/package not found, or you have no access/);
    expect(npmError({ error: { code: "E401", summary: "Unable to authenticate" } }, "", "npm:@x/y")).toBeInstanceOf(AuthError);
    expect(npmError({ error: { code: "ENOTFOUND", summary: "getaddrinfo" } }, "", "npm:@x/y")).toBeInstanceOf(NetworkError);
    const ok = JSON.parse(readFileSync(join(fixtures, "npm-pack-ok.fixture.json"), "utf8"));
    expect(ok[0].filename).toBe("acme-api-spec-1.0.0.tgz");
  });
});

describe("credentials in the config", () => {
  it("refuses literal secrets and accepts ${env:...}", () => {
    expect(findLiteralSecrets({ url: "https://x", headers: { Authorization: `Bearer ${TOKEN}` } }, "spec.head")).toEqual(["spec.head.headers.Authorization"]);
    expect(findLiteralSecrets({ git: "https://x", path: "a", token: TOKEN }, "spec.head")).toEqual(["spec.head.token"]);
    expect(findLiteralSecrets("https://bob:hunter2hunter2@example.com/spec.yaml", "spec.head")).toEqual(["spec.head"]);
    expect(findLiteralSecrets("https://example.com/spec.yaml?api_key=abcdef123456", "spec.head")).toEqual(["spec.head"]);
    expect(findLiteralSecrets({ url: "https://x", headers: { Authorization: "Bearer ${env:T}" } }, "spec.head")).toEqual([]);
    expect(findLiteralSecrets({ git: "https://x", path: "a", token: "${env:GIT_TOKEN}" }, "spec.head")).toEqual([]);
  });

  it("resolveSource refuses a literal secret without showing it", async () => {
    const err = await resolveSource({ url: "https://x/y", headers: { Authorization: `Bearer ${TOKEN}` } }, ctx()).catch((e) => e);
    expect(err.message).toMatch(/^Refusing to run: spec\.head\.headers\.Authorization looks like a literal secret/);
    expect(err.message).not.toContain(TOKEN);
  });

  it("interpolation registers header values as secrets", () => {
    const out = interpolateSource({ url: "https://x", headers: { Authorization: "Bearer ${env:T}" } }, { T: TOKEN }, "spec.head");
    expect(out.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(redact(`header was ${TOKEN}`)).toBe("header was ***");
  });

  it(".env and .env.local, and a warning when .env is tracked by git", async () => {
    const dir = mkdtempSync(join(tmpdir(), "api-domino-env-"));
    writeFileSync(join(dir, ".env"), "A=from-env\nB=from-env\n");
    writeFileSync(join(dir, ".env.local"), "B=from-local\nC=from-local\n");
    const env = loadProjectEnv(dir, { C: "from-process" });
    expect(env.vars).toMatchObject({ A: "from-env", B: "from-local", C: "from-process" });
    expect(env.notes).toEqual([]);
    await exec("git", ["init", "-q"], { cwd: dir });
    await exec("git", ["add", ".env"], { cwd: dir });
    expect(loadProjectEnv(dir, {}).notes[0]).toMatch(/^\.env is tracked by git/);
    expect(process.env.A).toBeUndefined(); // never leaks into the process environment (or test runs)
  });

  it("redact() patterns", () => {
    registerSecret("s3cr3t-value");
    expect(redact("https://user:pw123@host/x")).toBe("https://user:***@host/x");
    expect(redact("https://h/s.yaml?access_token=abc123&x=1")).toBe("https://h/s.yaml?access_token=***&x=1");
    expect(redact("got s3cr3t-value and czNjcjN0LXZhbHVl")).toBe("got *** and ***");
    expect(describeSource({ url: "https://h/s?token=abc123def", headers: { A: "b" } })).toBe("url:https://h/s?token=***");
  });
});
