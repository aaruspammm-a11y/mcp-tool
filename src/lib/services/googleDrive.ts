import fs from "node:fs/promises";
import path from "node:path";
import { ensureTursoSchema, getTursoClient, isTursoEnabled } from "@/lib/db/turso";
import { getFirestoreDb, isFirestoreEnabled } from "@/lib/firebase";

export interface GoogleDriveConfig {
  clientId: string;
  clientSecret: string;
  refreshToken?: string;
  email?: string;
  connectedAt?: string;
  rootFolderId?: string;
  rootFolderName?: string;
}

const LOCAL_CONFIG_PATH = path.resolve(process.cwd(), ".data/google_drive.json");
const DEFAULT_ROOT_FOLDER_NAME = "MCP";

export async function getGoogleDriveConfig(): Promise<GoogleDriveConfig | null> {
  if (isTursoEnabled()) {
    await ensureTursoSchema();
    const client = getTursoClient();
    const res = await client.execute({
      sql: "SELECT value_json FROM integrations WHERE key = ? LIMIT 1",
      args: ["google_drive"],
    });
    if (res.rows.length > 0) {
      return JSON.parse(String(res.rows[0].value_json)) as GoogleDriveConfig;
    }
  } else if (isFirestoreEnabled()) {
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

  if (isTursoEnabled()) {
    await ensureTursoSchema();
    const client = getTursoClient();
    await client.execute({
      sql: "INSERT OR REPLACE INTO integrations (key, value_json, updated_at) VALUES (?, ?, ?)",
      args: ["google_drive", JSON.stringify(merged), Date.now()],
    });
  } else if (isFirestoreEnabled()) {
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
  if (isTursoEnabled()) {
    await ensureTursoSchema();
    const client = getTursoClient();
    await client.execute({
      sql: "INSERT OR REPLACE INTO integrations (key, value_json, updated_at) VALUES (?, ?, ?)",
      args: ["google_drive", JSON.stringify(cleared), Date.now()],
    });
  } else if (isFirestoreEnabled()) {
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

export async function ensureRootFolder(token?: string): Promise<{
  id: string;
  name: string;
  webViewLink: string;
}> {
  const accessToken = token || (await getGoogleAccessToken());
  const cfg = await getGoogleDriveConfig();

  if (cfg?.rootFolderId) {
    const checkRes = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        cfg.rootFolderId
      )}?fields=id,name,trashed,webViewLink`,
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );
    if (checkRes.ok) {
      const existing = (await checkRes.json()) as {
        id: string;
        name: string;
        trashed?: boolean;
        webViewLink?: string;
      };
      if (!existing.trashed) {
        return {
          id: existing.id,
          name: existing.name,
          webViewLink:
            existing.webViewLink ||
            `https://drive.google.com/drive/folders/${existing.id}`,
        };
      }
    }
  }

  const folderName = cfg?.rootFolderName || DEFAULT_ROOT_FOLDER_NAME;
  const searchUrl = new URL("https://www.googleapis.com/drive/v3/files");
  searchUrl.searchParams.set(
    "q",
    `trashed = false and name = '${folderName.replace(
      /'/g,
      "\\'"
    )}' and mimeType = 'application/vnd.google-apps.folder' and 'root' in parents`
  );
  searchUrl.searchParams.set("fields", "files(id,name,webViewLink)");
  searchUrl.searchParams.set("pageSize", "1");

  const searchRes = await fetch(searchUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const searchJson = (await searchRes.json()) as {
    files?: Array<{ id: string; name: string; webViewLink?: string }>;
  };

  if (searchJson.files && searchJson.files.length > 0) {
    const found = searchJson.files[0];
    await saveGoogleDriveConfig({
      rootFolderId: found.id,
      rootFolderName: found.name,
    });
    return {
      id: found.id,
      name: found.name,
      webViewLink:
        found.webViewLink || `https://drive.google.com/drive/folders/${found.id}`,
    };
  }

  const createRes = await fetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: folderName,
        mimeType: "application/vnd.google-apps.folder",
      }),
    }
  );
  const created = (await createRes.json()) as {
    id?: string;
    name?: string;
    webViewLink?: string;
  };
  if (!createRes.ok || !created.id) {
    throw new Error(
      `Failed to create dedicated MCP root folder: ${JSON.stringify(created)}`
    );
  }

  await saveGoogleDriveConfig({
    rootFolderId: created.id,
    rootFolderName: created.name || folderName,
  });

  return {
    id: created.id,
    name: created.name || folderName,
    webViewLink:
      created.webViewLink ||
      `https://drive.google.com/drive/folders/${created.id}`,
  };
}

export async function assertInsideRootFolder(
  token: string,
  itemId: string,
  rootFolderId: string
): Promise<void> {
  if (itemId === rootFolderId) return;

  const visited = new Set<string>();
  let queue: string[] = [itemId];

  for (let depth = 0; depth < 12 && queue.length > 0; depth++) {
    const nextQueue: string[] = [];
    for (const id of queue) {
      if (visited.has(id)) continue;
      visited.add(id);

      const res = await fetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          id
        )}?fields=id,parents`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      if (!res.ok) continue;
      const meta = (await res.json()) as { parents?: string[] };
      const parents = meta.parents || [];
      if (parents.includes(rootFolderId)) {
        return;
      }
      for (const p of parents) {
        if (!visited.has(p)) nextQueue.push(p);
      }
    }
    queue = nextQueue;
  }

  throw new Error(
    "Access denied: item is outside the dedicated MCP folder. Only files and subfolders inside the MCP folder are permitted."
  );
}

export async function listDriveFiles(params: {
  query?: string;
  folderId?: string;
  pageSize?: number;
}) {
  const token = await getGoogleAccessToken();
  const root = await ensureRootFolder(token);
  const targetFolder = params.folderId || root.id;

  if (targetFolder !== root.id) {
    await assertInsideRootFolder(token, targetFolder, root.id);
  }

  const qParts = [
    "trashed = false",
    `'${targetFolder.replace(/'/g, "\\'")}' in parents`,
  ];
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
  return {
    rootFolderId: root.id,
    rootFolderName: root.name,
    currentFolderId: targetFolder,
    files: json.files || [],
  };
}

export async function createDriveFolder(params: {
  name: string;
  parentId?: string;
}) {
  const token = await getGoogleAccessToken();
  const root = await ensureRootFolder(token);
  const targetParent = params.parentId || root.id;

  if (targetParent !== root.id) {
    await assertInsideRootFolder(token, targetParent, root.id);
  }

  const res = await fetch(
    "https://www.googleapis.com/drive/v3/files?fields=id,name,webViewLink,parents",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: params.name,
        mimeType: "application/vnd.google-apps.folder",
        parents: [targetParent],
      }),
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
  const root = await ensureRootFolder(token);
  await assertInsideRootFolder(token, fileId, root.id);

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
  const root = await ensureRootFolder(token);
  const targetParent = params.parentId || root.id;

  if (targetParent !== root.id) {
    await assertInsideRootFolder(token, targetParent, root.id);
  }

  const initRes = await fetch(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,webViewLink,parents",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": params.mimeType,
        "X-Upload-Content-Length": String(params.bytes.length),
      },
      body: JSON.stringify({
        name: params.filename,
        parents: [targetParent],
      }),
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
