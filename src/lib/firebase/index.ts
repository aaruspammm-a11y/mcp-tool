import fs from "node:fs";
import path from "node:path";
import { initializeApp, cert, getApps, App } from "firebase-admin/app";
import { getFirestore, Firestore } from "firebase-admin/firestore";

const globalForFirebase = globalThis as unknown as {
  __firebaseApp?: App;
  __firestore?: Firestore;
};

function loadServiceAccountJson(): Record<string, unknown> | null {
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      return JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
    } catch {
      return null;
    }
  }
  if (!process.env.VERCEL) {
    try {
      const files = fs.readdirSync(process.cwd());
      const match = files.find(
        (f) => f.includes("firebase-adminsdk") && f.endsWith(".json")
      );
      if (match) {
        return JSON.parse(
          fs.readFileSync(path.join(process.cwd(), match), "utf8")
        );
      }
    } catch {
      return null;
    }
  }
  return null;
}

import { isTursoEnabled } from "@/lib/db/turso";

export function isFirestoreEnabled(): boolean {
  if (isTursoEnabled()) return false;
  return Boolean(loadServiceAccountJson());
}

export function getFirestoreDb(): Firestore {
  if (globalForFirebase.__firestore) {
    return globalForFirebase.__firestore;
  }
  const sa = loadServiceAccountJson();
  if (!sa) {
    throw new Error("Firebase service account is not configured");
  }
  const app =
    getApps().length > 0
      ? getApps()[0]
      : initializeApp({
          credential: cert(sa as unknown as string),
        });
  const db = getFirestore(app);
  db.settings({ ignoreUndefinedProperties: true });
  globalForFirebase.__firebaseApp = app;
  globalForFirebase.__firestore = db;
  return db;
}
