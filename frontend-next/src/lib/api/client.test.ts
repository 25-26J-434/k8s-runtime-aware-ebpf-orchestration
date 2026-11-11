import { afterEach, describe, expect, it, vi } from "vitest";
import { apiRequest } from "./client";

function respond(body: string, contentType: string, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(new Response(body, { status, headers: { "content-type": contentType } })),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("apiRequest", () => {
  it("parses JSON bodies", async () => {
    respond('{"a":1}', "application/json");
    await expect(apiRequest("x")).resolves.toEqual({ a: 1 });
  });

  it("accepts a plain-text OK acknowledgement for writes", async () => {
    respond("OK", "text/plain; charset=utf-8");
    await expect(apiRequest("comm/broadcast", { method: "POST", body: {} })).resolves.toBe("OK");
  });

  it("stays strict for GET requests with a non-JSON body", async () => {
    respond("OK", "text/plain; charset=utf-8");
    await expect(apiRequest("x")).rejects.toThrow(SyntaxError);
  });

  it("stays strict when a JSON-typed body is malformed", async () => {
    respond("{oops", "application/json");
    await expect(apiRequest("x", { method: "POST", body: {} })).rejects.toThrow(SyntaxError);
  });

  it("treats an empty body as undefined", async () => {
    respond("", "text/plain", 200);
    await expect(apiRequest("x", { method: "POST", body: {} })).resolves.toBeUndefined();
  });
});
