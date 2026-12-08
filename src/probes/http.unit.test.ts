import { describe, it, expect } from "vitest";
import { interpretHttp, assertBody, assertBytes, redirectTarget, describeFailure, probeHttp } from "./http";
import { vi, afterEach } from "vitest";
import type { ComponentDef } from "../config";

describe("interpretHttp, existing keys", () => {
  it("web is up on any 2xx or 3xx", () => {
    expect(interpretHttp("web", { status: 200 })).toBe("up");
    expect(interpretHttp("web", { status: 302 })).toBe("up");
    expect(interpretHttp("web", { status: 500 })).toBe("down");
    expect(interpretHttp("web", { status: 404 })).toBe("down");
  });
  it("docs degrades when it reports itself unhealthy", () => {
    expect(interpretHttp("docs", { status: 200, healthOk: true })).toBe("up");
    expect(interpretHttp("docs", { status: 200, healthOk: false })).toBe("degraded");
    expect(interpretHttp("docs", { status: 200, healthOk: null })).toBe("degraded");
    expect(interpretHttp("docs", { status: 302 })).toBe("down");
    expect(interpretHttp("docs", { status: 502 })).toBe("down");
  });
  it("api degrades on 503 and needs ok:true on 200", () => {
    expect(interpretHttp("api", { status: 200, healthOk: true })).toBe("up");
    expect(interpretHttp("api", { status: 200, healthOk: false })).toBe("down");
    expect(interpretHttp("api", { status: 503 })).toBe("degraded");
    expect(interpretHttp("api", { status: 500 })).toBe("down");
  });
  it("rest accepts 401, 200, or 403 as up", () => {
    expect(interpretHttp("rest", { status: 401 })).toBe("up");
    expect(interpretHttp("rest", { status: 200 })).toBe("up");
    expect(interpretHttp("rest", { status: 403 })).toBe("up");
    expect(interpretHttp("rest", { status: 500 })).toBe("down");
  });
  it("webdav needs 200 with the DAV header", () => {
    expect(interpretHttp("webdav", { status: 200, davHeaderPresent: true })).toBe("up");
    expect(interpretHttp("webdav", { status: 200, davHeaderPresent: false })).toBe("down");
    expect(interpretHttp("webdav", { status: 401, davHeaderPresent: true })).toBe("down");
  });
  it("s3 accepts 200, 400, or 403 as up", () => {
    expect(interpretHttp("s3", { status: 403 })).toBe("up");
    expect(interpretHttp("s3", { status: 400 })).toBe("up");
    expect(interpretHttp("s3", { status: 200 })).toBe("up");
    expect(interpretHttp("s3", { status: 500 })).toBe("down");
  });
  it("a null status is always down", () => {
    expect(interpretHttp("web", { status: null })).toBe("down");
    expect(interpretHttp("api", { status: null })).toBe("down");
    expect(interpretHttp("s3", { status: null })).toBe("down");
  });
});

describe("interpretHttp, authenticated keys", () => {
  it("files needs 200 AND a successful body", () => {
    expect(interpretHttp("files", { status: 200, bodyOk: true })).toBe("up");
    expect(interpretHttp("files", { status: 200, bodyOk: false })).toBe("down");
    expect(interpretHttp("files", { status: 200, bodyOk: null })).toBe("down");
  });
  it("files is down on a revoked or expired credential", () => {
    expect(interpretHttp("files", { status: 401, bodyOk: null })).toBe("down");
    expect(interpretHttp("files", { status: 403, bodyOk: null })).toBe("down");
  });
  it("files is down on the rate limiter", () => {
    expect(interpretHttp("files", { status: 429, bodyOk: null })).toBe("down");
  });
  it("dav needs exactly 207", () => {
    expect(interpretHttp("dav", { status: 207 })).toBe("up");
    expect(interpretHttp("dav", { status: 200 })).toBe("down");
    expect(interpretHttp("dav", { status: 401 })).toBe("down");
    expect(interpretHttp("dav", { status: 400 })).toBe("down");
  });
  it("s3auth needs 200 AND a ListBucketResult body", () => {
    expect(interpretHttp("s3auth", { status: 200, bodyOk: true })).toBe("up");
    expect(interpretHttp("s3auth", { status: 200, bodyOk: false })).toBe("down");
    expect(interpretHttp("s3auth", { status: 403, bodyOk: null })).toBe("down");
  });
});

describe("interpretHttp, unknown key", () => {
  it("fails closed", () => {
    expect(interpretHttp("typo", { status: 200 })).toBe("down");
    expect(interpretHttp("typo", { status: 401 })).toBe("down");
  });
});

describe("assertBody", () => {
  it("filesOk requires ok:true", () => {
    expect(assertBody("filesOk", '{"ok":true,"files":[]}')).toBe(true);
    expect(assertBody("filesOk", '{"ok":false,"error":"Not found"}')).toBe(false);
  });
  it("filesOk rejects an HTML error page served with 200", () => {
    expect(assertBody("filesOk", "<!DOCTYPE html><title>404</title>")).toBe(false);
    expect(assertBody("filesOk", "")).toBe(false);
  });
  it("listBucketResult looks for the S3 listing element", () => {
    expect(assertBody("listBucketResult", "<ListBucketResult><Name>x</Name></ListBucketResult>")).toBe(true);
    expect(assertBody("listBucketResult", "<Error><Code>AccessDenied</Code></Error>")).toBe(false);
  });
  it("passes when no assertion is configured", () => {
    expect(assertBody(undefined, "anything")).toBe(true);
  });
});

describe("download keys", () => {
  it("need 200 AND the exact byte count", () => {
    for (const k of ["restdl", "davdl", "s3dl"]) {
      expect(interpretHttp(k, { status: 200, bodyOk: true }), k).toBe("up");
      expect(interpretHttp(k, { status: 200, bodyOk: false }), k).toBe("down");
      expect(interpretHttp(k, { status: 206, bodyOk: true }), k).toBe("down");
      expect(interpretHttp(k, { status: 302, bodyOk: null }), k).toBe("down");
      expect(interpretHttp(k, { status: 401, bodyOk: null }), k).toBe("down");
      expect(interpretHttp(k, { status: 403, bodyOk: null }), k).toBe("down");
    }
  });
  it("assertBytes matches only the configured length", () => {
    expect(assertBytes(36, 36)).toBe(true);
    expect(assertBytes(36, 0)).toBe(false);
    expect(assertBytes(36, 1200)).toBe(false);
    expect(assertBytes(undefined, 36)).toBe(false);
  });
  it("assertBody never passes exactBytes on text", () => {
    expect(assertBody("exactBytes", "x".repeat(36))).toBe(false);
  });
  it("redirectTarget follows only real redirects", () => {
    expect(redirectTarget(302, "https://r2.example/obj?X-Amz-Signature=a", "https://api.example/x")).toBe(
      "https://r2.example/obj?X-Amz-Signature=a",
    );
    expect(redirectTarget(302, "/elsewhere", "https://api.example/x")).toBe("https://api.example/elsewhere");
    expect(redirectTarget(200, "https://r2.example/obj", "https://api.example/x")).toBeNull();
    expect(redirectTarget(304, "https://r2.example/obj", "https://api.example/x")).toBeNull();
    expect(redirectTarget(302, null, "https://api.example/x")).toBeNull();
  });
  it("describeFailure names the storage hop and a bad body", () => {
    expect(describeFailure(401, null, true)).toBe("storage HTTP 401");
    expect(describeFailure(403, null, false)).toBe("HTTP 403");
    expect(describeFailure(200, false, false)).toBe("HTTP 200, unexpected body");
  });
});

describe("probeHttp, REST download through the presigned redirect", () => {
  afterEach(() => vi.unstubAllGlobals());
  const def: ComponentDef = {
    key: "restdl",
    label: "File Download",
    kind: "http",
    method: "GET",
    url: "https://api.example/api/files/file_X/download",
    auth: "bearer",
    followRedirect: true,
    bodyAssert: "exactBytes",
    expectedBytes: 5,
    credentials: { apiKey: "dos_secret" },
  };
  const presigned = "https://storage.example/obj?X-Amz-Signature=abc";

  function stub(storage: Response) {
    const calls: Array<{ url: string; auth: string | null }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        const auth = new Headers(init.headers).get("authorization");
        calls.push({ url, auth });
        if (url === def.url) return new Response(null, { status: 302, headers: { location: presigned } });
        return storage;
      }),
    );
    return calls;
  }

  it("is up when storage returns the exact bytes, and never sends the API key to storage", async () => {
    const calls = stub(new Response("hello", { status: 200 }));
    const r = await probeHttp(def, 5000);
    expect(r.state).toBe("up");
    expect(r.status_code).toBe(200);
    expect(calls).toEqual([
      { url: def.url, auth: "Bearer dos_secret" },
      { url: presigned, auth: null },
    ]);
  });

  it("is down, naming storage, when the presigned URL is refused (the revoked R2 key)", async () => {
    stub(new Response("<Error><Code>Unauthorized</Code></Error>", { status: 401 }));
    const r = await probeHttp(def, 5000);
    expect(r.state).toBe("down");
    expect(r.status_code).toBe(401);
    expect(r.error).toBe("storage HTTP 401");
  });

  it("is down when storage answers 200 with the wrong length", async () => {
    stub(new Response("hello world", { status: 200 }));
    const r = await probeHttp(def, 5000);
    expect(r.state).toBe("down");
    expect(r.error).toBe("storage HTTP 200, unexpected body");
  });

  it("is down when the API itself refuses, without contacting storage", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        return new Response('{"ok":false}', { status: 403 });
      }),
    );
    const r = await probeHttp(def, 5000);
    expect(r.state).toBe("down");
    expect(r.error).toBe("HTTP 403");
    expect(calls).toEqual([def.url]);
  });
});
