// Vite aliases only the e2e Firestore SDK to this transport. The app's
// Firebase client, document shaping, tripwire and retry queue still run.
const endpoint = "/__e2e/firestore";
type Document = { path: string; fields?: Record<string, unknown> };

async function request<T>(operation: string, data: unknown): Promise<T> {
  const response = await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation, data }),
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error("Fixture Firestore unavailable."), { code: result.code });
  return result as T;
}

export const initializeFirestore = () => ({});
export const persistentLocalCache = () => ({});
export const persistentMultipleTabManager = () => ({});
export const waitForPendingWrites = async () => {};
export const serverTimestamp = () => null;
export const doc = (_db: unknown, path: string) => ({ path });
export const collection = doc;

export async function getDocFromServer({ path }: Document) {
  const present = await request<boolean>("exists", path);
  return { exists: () => present };
}

export async function getDocsFromServer({ path }: Document) {
  const paths = await request<string[]>("list", path);
  return { docs: paths.map(path => ({ ref: { path } })) };
}

export function writeBatch() {
  const documents: Document[] = [];
  return {
    set: ({ path }: Document, fields: Record<string, unknown>) => documents.push({ path, fields }),
    delete: ({ path }: Document) => documents.push({ path }),
    commit: () => request("commit", documents),
  };
}
