import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import { offlineShell } from "../../scripts/offline-shell";

it("precaches the production shell and serves an offline Coding reload while ignoring inference requests", async () => {
  const emitFile = vi.fn<(file: { source: string }) => void>();
  const hook = offlineShell().generateBundle;
  if (typeof hook !== "object") throw new Error("Offline shell build hook missing.");
  const files = ["assets/index-1.js", "assets/index-1.css", "assets/CodingPage-1.js", "demo/responses.csv"];
  const bundle = Object.fromEntries(files.map(fileName => [fileName, {
    type: "asset" as const, fileName, source: "", names: [], originalFileNames: [],
  }]));
  hook.handler.call({ emitFile } as unknown as ThisParameterType<typeof hook.handler>,
    {} as Parameters<typeof hook.handler>[0], bundle as unknown as Parameters<typeof hook.handler>[1], true);
  const [[{ source }]] = emitFile.mock.calls;

  let lifetime: Promise<unknown>;
  let response: Promise<unknown> | undefined;
  const origin = "https://workspace.example";
  const events = new Map<string, (event: unknown) => void>();
  const cache = new Map<string, string>();
  const addAll = vi.fn(async (files: Request[]) => {
    for (const { url } of files) cache.set(url, url.endsWith("index.html") ? "Coding app shell" : "Static asset");
  });
  const skipWaiting = vi.fn();
  const claim = vi.fn();
  const fetch = vi.fn(async () => { throw new Error("Offline."); });
  runInNewContext(source, {
    URL, Request, fetch,
    self: {
      registration: { scope: origin + "/" }, location: { origin }, skipWaiting, clients: { claim },
      addEventListener: (name: string, handler: (event: unknown) => void) => events.set(name, handler),
    },
    caches: {
      open: async () => ({ addAll, match: (request: string | Request) => cache.get(typeof request === "string" ? request : request.url) }),
      keys: async () => [],
    },
  });
  const waitUntil = (promise: Promise<unknown>) => { lifetime = promise; };
  events.get("install")?.({ waitUntil });
  await lifetime!;
  events.get("activate")?.({ waitUntil });
  await lifetime!;
  expect([...cache.keys()]).toEqual([
    origin + "/index.html", origin + "/assets/CodingPage-1.js", origin + "/assets/index-1.css", origin + "/assets/index-1.js",
  ]);
  expect(skipWaiting).toHaveBeenCalledOnce();
  expect(claim).toHaveBeenCalledOnce();

  function request(url: string, mode: string) {
    response = undefined;
    events.get("fetch")?.({
      request: { url, mode, method: "GET" },
      respondWith: (value: Promise<unknown>) => { response = value; },
    });
    return response;
  }
  await expect(request(origin + "/coding", "navigate")).resolves.toBe("Coding app shell");
  await expect(request(origin + "/assets/CodingPage-1.js", "cors")).resolves.toBe("Static asset");
  expect(request("https://firebasevertexai.googleapis.com/v1beta/models", "cors")).toBeUndefined();
  expect(fetch).toHaveBeenCalledOnce();
});
