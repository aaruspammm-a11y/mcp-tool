import fs from "node:fs/promises";
import path from "node:path";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";

export interface GoogleDriveConfig {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
  email?: string;
  connectedAt?: string;
}

const LOCAL_CONFIG_PATH = path.resolve(process.cwd(), ".data/google_drive.json");

export async function getGoogleDriveConfig(): Promise<GoogleDriveConfig | null> {
  if (isFirestoreEnabled()) {
    const db = getFirestoreDb();
    const snap = await db.collection("integrations").doc("google_drive").get();
    if (snap.exists) {
      return snap.data() as GoogleDriveConfig;
    }
  } else {
    try {
      const raw = await fs.readFile(LOCAL_CONFIG_PATH, "utf8");
      return JSON.parse(raw) as GoogleDriveConfig;
    } catch {
      // fall through to env
    }
  }

  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET) {
    return {
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      refreshToken: process.env.GOOGLE_REFRESH_TOKEN,
    };
  }
  return null;
}

export async function saveGoogleDriveConfig(
  update: Partial<GoogleDriveConfig>
): Promise<GoogleDriveConfig> {
  const existing = (await getGoogleDriveConfig()) || {
    clientId: "",
    clientSecret: "",
  };
  const merged: GoogleDriveConfig = { ...existing, ...update };

  if (isFirestoreEnabled()) {
    const db = getFirestoreDb();
    await db.collection("integrations").doc("google_drive").set(merged, { merge: true });
  } else {
    await fs.mkdir(path.dirname(LOCAL_CONFIG_PATH), { recursive: true });
    await fs.writeFile(LOCAL_CONFIG_PATH, JSON.stringify(merged, null, 2), "utf8");
  }
  return merged;
}

export async function disconnectGoogleDrive(): Promise<void> {
  const existing = await getGoogleDriveConfig();
  if (!existing) return;
  const cleared: GoogleDriveConfig = {
    clientId: existing.clientId,
    clientSecret: existing.clientSecret,
  };
  if (isFirestoreEnabled()) {
    const db = getFirestoreDb();
    await db.collection("integrations").doc("google_drive").set(cleared);
  } else {
    await fs.mkdir(path.dirname(LOCAL_CONFIG_PATH), { recursive: true });
    await fs.writeFile(LOCAL_CONFIG_PATH, JSON.stringify(cleared, null, 2), "utf8");
  }
}

export async function getGoogleAccessToken(): Promise<string> {
  const cfg = await getGoogleDriveConfig();
  if (!cfg?.clientId || !cfg?.clientSecret || !cfg?.refreshToken) {
    throw new Error(
      "Google Drive is not connected. Open the dashboard Settings tab to connect Google Drive."
    );
  }

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: "refresh_token",
    }),
  });

  const data = (await res.json()) as {
    access_token?: string;
    error_description?: string;
  };
  if (!res.ok || !data.access_token) {
    throw new Error(
      `Failed to refresh Google Drive token: ${data.error_description || res.status}`
    );
  }
  return data.access_token;
}

export async function listDriveFiles(params: {
  query?: string;
  folderId?: string;
  pageSize?: number;
}) {
  const token = await getGoogleAccessToken();
  const qParts = ["trashed = false"];
  if (params.folderId) {
    qParts.push(`'${params.folderId.replace(/'/g, "\\'")}' in parents`);
  }
  if (params.query) {
    qParts.push(`name contains '${params.query.replace(/'/g, "\\'")}'`);
  }

  const url = new URL("https://www.googleapis.com/drive/v3/files");
  url.searchParams.set("q", qParts.join(" and "));
  url.searchParams.set("pageSize", String(Math.min(100, params.pageSize ?? 25)));
  url.searchParams.set(
    "fields",
    "files(id,name,mimeType,size,modifiedTime,webViewLink,parents)"
  );
  url.searchParams.set("orderBy", "modifiedTime desc");

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`Google Drive list failed: ${JSON.stringify(json)}`);
  }
  return json.files || [];
}

export async function createDriveFolder(params: {
  name: string;
  parentId?: string;
}) {
  const token = await getGoogleAccessToken();
  const metadata: Record<string, unknown> = {
    name: params.name,
    mimeType: "application/vnd.google-apps.folder",
  };
  if (params.parentId) metadata.parents = [params.parentId];

  const res = await fetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(metadata),
    }
  );
  const json = await res.json();
  if (!res.ok) {
    throw new Error(`Google Drive create folder failed: ${JSON.stringify(json)}`);
  }
  return json;
}

export async function downloadDriveFile(fileId: string): Promise<{
  filename: string;
  mimeType: string;
  bytes: Buffer;
}> {
  const token = await getGoogleAccessToken();
  const metaRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  const meta = (await metaRes.json()) as {
    name?: string;
    mimeType?: string;
    error?: unknown;
  };
  if (!metaRes.ok || !meta.name) {
    throw new Error(`Failed to fetch Drive file metadata: ${JSON.stringify(meta)}`);
  }

  const dlRes = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!dlRes.ok) {
    throw new Error(`Failed to download Drive file: HTTP ${dlRes.status}`);
  }
  const bytes = Buffer.from(await dlRes.arrayBuffer());
  return {
    filename: meta.name,
    mimeType: meta.mimeType || "application/octet-stream",
    bytes,
  };
}

export async function uploadDriveFile(params: {
  filename: string;
  mimeType: string;
  bytes: Buffer;
  parentId?: string;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const token = await getGoogleAccessToken();
  const metadata: Record<string, unknown> = { name: params.filename };
  if (params.parentId) metadata.parents = [params.parentId];

  const initRes = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": params.mimeType,
        "X-Upload-Content-Length": String(params.bytes.length),
      },
      body: JSON.stringify(metadata),
    }
  );
  const uploadUrl = initRes.headers.get("location");
  if (!initRes.ok || !uploadUrl) {
    throw new Error(`Failed to initiate Drive upload: HTTP ${initRes.status}`);
  }

  const putRes = await fetch(uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": params.mimeType,
      "Content-Length": String(params.bytes.length),
    },
    body: new Uint8Array(params.bytes),
  });
  const json = await putRes.json();
  if (!putRes.ok) {
    throw new Error(`Failed to upload bytes to Drive: ${JSON.stringify(json)}`);
  }
  return json;
}
