import { Buffer } from "node:buffer";
import { lstat, mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import type { Readable } from "node:stream";
import type { Plugin } from "vite";

const savePath = "/__dev/save-demo";
export const MAX_DEMO_BYTES = 2_000_000;
export const DEMO_FILES = ["responses.csv", "intended.csv", "codebook.json", "generation.json", "DATA_CARD.md"] as const;
type FileName = (typeof DEMO_FILES)[number];
type DemoFiles = Record<FileName, string>;

class InvalidDemoRequest extends Error {}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function validateDemoPayload(payload: unknown): DemoFiles {
  if (!isRecord(payload) || Object.keys(payload).length !== 1 || !isRecord(payload.files)) {
    throw new InvalidDemoRequest("Send a JSON object containing only the files field.");
  }
  const { files } = payload;
  const keys = Object.keys(files);
  if (keys.length !== DEMO_FILES.length || !DEMO_FILES.every(name => Object.hasOwn(files, name))) {
    throw new InvalidDemoRequest("Send the five approved demo filenames only.");
  }
  const result = {} as DemoFiles;
  for (const name of DEMO_FILES) {
    const content = files[name];
    if (typeof content !== "string" || Buffer.byteLength(content) > MAX_DEMO_BYTES) {
      throw new InvalidDemoRequest("Each file must contain text of at most 2 MB.");
    }
    result[name] = content;
  }
  return result;
}

export async function readDemoBody(request: Readable, contentLength: string | undefined): Promise<string> {
  if (contentLength !== undefined && (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_DEMO_BYTES)) {
    throw new InvalidDemoRequest("The request body must be at most 2 MB.");
  }
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const value of request.iterator({ destroyOnReturn: false })) {
    const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += bytes.length;
    if (size > MAX_DEMO_BYTES) throw new InvalidDemoRequest("The request body must be at most 2 MB.");
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}

function isMissing(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

async function destination(root: string): Promise<string> {
  let directory = await realpath(root);
  for (const part of ["public", "demo", "remote-work-wellbeing"]) {
    directory = join(directory, part);
    await mkdir(directory).catch(error => {
      if (!isRecord(error) || error.code !== "EEXIST") throw error;
    });
    // Refuse symlinks and non-directories before touching their children.
    if (!(await lstat(directory)).isDirectory()) throw new InvalidDemoRequest("The demo output directory is invalid.");
  }
  return directory;
}

async function storeFiles(root: string, files: DemoFiles) {
  const directory = await destination(root);
  for (const name of DEMO_FILES) {
    const existing = await lstat(join(directory, name)).catch(error => {
      if (!isMissing(error)) throw error;
    });
    if (existing && !existing.isFile()) throw new InvalidDemoRequest("The demo output must be a regular file.");
  }

  const staged = await mkdtemp(join(directory, ".save-"));
  try {
    await Promise.all(DEMO_FILES.map(name => writeFile(join(staged, name), files[name], { flag: "wx" })));
    for (const name of DEMO_FILES) await rename(join(staged, name), join(directory, name));
  } finally {
    await rm(staged, { recursive: true, force: true });
  }
}

function send(response: ServerResponse, status: number, message: string) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify({ message }));
}

function validateRequest(request: IncomingMessage, serverUrls: readonly string[]) {
  if (request.url !== savePath || request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw new InvalidDemoRequest("Send JSON to the demo save path without any additional path or query.");
  }
  const { origin } = request.headers;
  if (!origin || !serverUrls.some(url => new URL(url).origin === origin)) {
    throw new InvalidDemoRequest("Demo files must be saved from the development server origin.");
  }
}

export function saveDemoPlugin(): Plugin {
  return {
    name: "second-coder-dev-save-demo",
    apply: "serve",
    configureServer(server) {
      let saving = false;

      async function save(request: IncomingMessage, response: ServerResponse) {
        if (request.method !== "POST") {
          response.setHeader("Allow", "POST");
          send(response, 405, "Use POST to save demo files.");
          return;
        }

        const urls = server.resolvedUrls;
        validateRequest(request, urls ? [...urls.local, ...urls.network] : []);
        const body = await readDemoBody(request, request.headers["content-length"]);
        let payload: unknown;
        try { payload = JSON.parse(body); }
        catch { throw new InvalidDemoRequest("The request body must be valid JSON."); }
        const files = validateDemoPayload(payload);
        if (saving) {
          send(response, 409, "A demo save is already in progress.");
          return;
        }
        saving = true;
        try {
          await storeFiles(server.config.root, files);
          send(response, 200, "Saved the five demo files.");
        } finally {
          saving = false;
        }
      }

      server.middlewares.use((request, response, next) => {
        if (!request.url || !/^\/__dev\/save-demo(?:$|[/?])/.test(request.url)) return next();
        void save(request, response).catch(error => {
          request.resume();
          if (error instanceof InvalidDemoRequest) send(response, 400, error.message);
          else send(response, 500, "The demo files could not be saved.");
        });
      });
    },
  };
}
