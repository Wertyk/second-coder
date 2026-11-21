import { Buffer } from "node:buffer";
import { Readable } from "node:stream";
import { expect, it } from "vitest";
import { DEMO_FILES, MAX_DEMO_BYTES, readDemoBody, validateDemoPayload } from "../../scripts/save-demo-plugin";

const files = Object.fromEntries(DEMO_FILES.map(name => [name, "Fictional fixture"]));

it("accepts the exact set of required output files", () => {
  expect(validateDemoPayload({ files })).toEqual(files);
});

it.each(["../responses.csv", "/tmp/responses.csv", "other/responses.csv", "..\\responses.csv", "__proto__", "gold.csv"])(
  "rejects an unapproved filename %s", name => expect(() => validateDemoPayload({ files: { ...files, [name]: "invalid" } })).toThrow(),
);

it("rejects extra fields, missing files and non-string contents", () => {
  expect(() => validateDemoPayload({ directory: "../", files })).toThrow();
  expect(() => validateDemoPayload({ files: { "responses.csv": "fictional" } })).toThrow();
  expect(() => validateDemoPayload({ files: { ...files, "responses.csv": [] } })).toThrow();
});

it("checks UTF-8 byte limits for both declared and streamed sizes", async () => {
  const body = JSON.stringify({ files });
  await expect(readDemoBody(Readable.from([Buffer.from(body)]), String(Buffer.byteLength(body)))).resolves.toEqual(body);
  await expect(readDemoBody(Readable.from([]), String(MAX_DEMO_BYTES + 1))).rejects.toThrow();
  await expect(readDemoBody(Readable.from([Buffer.alloc(MAX_DEMO_BYTES), Buffer.from("é")]), undefined)).rejects.toThrow();
  expect(() => validateDemoPayload({ files: { ...files, "responses.csv": "é".repeat(MAX_DEMO_BYTES / 2 + 1) } })).toThrow();
});

it("requires the exact advertised origin for a browser save", async () => {
  const { mkdtemp, readFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { request } = await import("node:http");
  const { createServer } = await import("vite");
  const { saveDemoPlugin } = await import("../../scripts/save-demo-plugin");
  const root = await mkdtemp(join(process.cwd(), "node_modules", "demo-origin-"));
  const server = await createServer({
    configFile: false, root, plugins: [saveDemoPlugin()],
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
  });

  try {
    await server.listen();
    const origin = new URL(server.resolvedUrls!.local[0]).origin;
    const endpoint = new URL("/__dev/save-demo", origin);
    const post = (originHeader?: string, host?: string) => new Promise<number | undefined>((resolve, reject) => {
      const req = request(endpoint, { method: "POST", headers: {
        "Content-Type": "application/json",
        ...(originHeader && { Origin: originHeader }),
        ...(host && { Host: host }),
      } }, response => { response.resume(); response.once("end", () => resolve(response.statusCode)); });
      req.once("error", reject);
      req.end(JSON.stringify({ files }));
    });
    const wrongPort = endpoint.port === "62001" ? "62002" : "62001";
    expect(await post()).toBe(400);
    expect(await post(origin.replace("http:", "https:"))).toBe(400);
    expect(await post(`http://${endpoint.hostname}:${wrongPort}`, `${endpoint.hostname}:${wrongPort}`)).toBe(400);
    expect(await post(origin)).toBe(200);
    expect(await readFile(join(root, "public/demo/remote-work-wellbeing/responses.csv"), "utf8")).toBe(files["responses.csv"]);
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
