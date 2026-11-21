import { createHash } from "node:crypto";
import type { Plugin } from "vite";

export function offlineShell(): Plugin {
  return {
    name: "second-coder-offline-shell",
    apply: "build",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        const files = ["index.html", ...Object.keys(bundle).filter(name => name.startsWith("assets/")).sort()];
        const index = bundle["index.html"];
        const version = createHash("sha256").update(JSON.stringify(files))
          .update(index?.type === "asset" ? index.source : "").digest("hex").slice(0, 12);
        this.emitFile({
          type: "asset", fileName: "coding-offline.js", source: `
const prefix = "second-coder-shell-";
const cacheName = prefix + ${JSON.stringify(version)};
const scope = self.registration.scope;
const files = ${JSON.stringify(files)}.map(file => new URL(file, scope).href);
const workspace = new Set(["", "data", "codebook", "pre-flight", "preflight", "coding", "reliability", "ledger", "export"]
  .map(path => new URL(path, scope).pathname));

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(files.map(url => new Request(url, { cache: "reload" }))
  )).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names
    .filter(name => name.startsWith(prefix) && name !== cacheName)
    .map(name => caches.delete(name)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate" && workspace.has(url.pathname)) {
    event.respondWith(fetch(request).catch(() => caches.open(cacheName).then(cache => cache.match(files[0]))));
  } else if (files.includes(url.href)) {
    event.respondWith(caches.open(cacheName).then(cache => cache.match(request)).then(cached => cached || fetch(request)));
  }
});
`,
        });
      },
    },
  };
}
