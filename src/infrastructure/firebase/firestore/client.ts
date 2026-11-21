import type { FirebaseApp } from "firebase/app";
import type { PreflightDocumentWriter, ProjectDocumentDeletion } from "./preflightStores";

export function firestoreDocumentWriter(getApp: () => FirebaseApp | Promise<FirebaseApp>): PreflightDocumentWriter & ProjectDocumentDeletion {
  async function initialize() {
    const sdk = await import("firebase/firestore");
    const db = sdk.initializeFirestore(await getApp(), {
      localCache: sdk.persistentLocalCache({ tabManager: sdk.persistentMultipleTabManager() }),
    });
    return { sdk, db };
  }
  let client: ReturnType<typeof initialize> | undefined;
  function getClient() {
    return client ??= initialize().catch(error => {
      client = undefined;
      throw error;
    });
  }

  return {
    async exists(path) {
      const { sdk, db } = await getClient();
      await sdk.waitForPendingWrites(db);
      return (await sdk.getDocFromServer(sdk.doc(db, path))).exists();
    },
    async write(documents) {
      if (documents.length > 500) throw new RangeError("Firestore batches are limited to 500 documents.");
      const { sdk, db } = await getClient();
      const batch = sdk.writeBatch(db);
      for (const { path, fields } of documents) {
        batch.set(sdk.doc(db, path), { ...fields, createdAt: sdk.serverTimestamp() });
      }
      await batch.commit();
    },
    async list(collectionPath) {
      const { sdk, db } = await getClient();
      // A write queued before a reload must settle before the erasure enumerates server copies.
      await sdk.waitForPendingWrites(db);
      return (await sdk.getDocsFromServer(sdk.collection(db, collectionPath))).docs.map(document => document.ref.path);
    },
    async remove(paths) {
      if (!paths.length) return;
      const { sdk, db } = await getClient();
      for (let start = 0; start < paths.length; start += 500) {
        const batch = sdk.writeBatch(db);
        for (const path of paths.slice(start, start + 500)) batch.delete(sdk.doc(db, path));
        await batch.commit();
      }
    },
  };
}
