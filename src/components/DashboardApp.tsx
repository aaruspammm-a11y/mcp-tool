"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Terminal,
  ListChecks,
  FolderArchive,
  Wrench,
  Server,
  Settings,
  Play,
  Square,
  RefreshCw,
  Trash2,
  Download,
  Eye,
  CheckCircle2,
  XCircle,
  Clock,
  Sun,
  Moon,
  Upload,
  ShieldCheck,
} from "lucide-react";

type TabId =
  | "overview"
  | "console"
  | "tasks"
  | "artifacts"
  | "tools"
  | "workers"
  | "settings";

interface WorkspaceStatus {
  health: string;
  serviceVersion: string;
  storageBackend: string;
  workers: {
    total: number;
    online: number;
    cloudOnline: number;
    localMacOnline: number;
  };
  queue: { queued: number; running: number };
  enabledToolCategories: string[];
  availableRuntimes: string[];
  limits: {
    defaultTimeoutMs: number;
    maxTimeoutMs: number;
    maxArtifactSizeBytes: number;
  };
}

interface TaskItem {
  id: string;
  type: string;
  environment: string;
  status: string;
  stage: string;
  progress: number;
  description: string | null;
  exitCode: number | null;
  durationMs: number | null;
  errorMessage: string | null;
  createdAt: string;
}

interface ArtifactItem {
  id: string;
  taskId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  verificationStatus: string;
  createdAt: string;
}

interface WorkerItem {
  id: string;
  name: string;
  workerType: string;
  status: string;
  hostname: string | null;
  platform: string | null;
  currentTaskId: string | null;
  lastHeartbeatAt: string;
  capabilities: Record<string, unknown>;
}

interface ToolItem {
  name: string;
  category: string;
  description: string;
  enabled: boolean;
  environment: string;
}

const SAMPLE_CODE: Record<string, string> = {
  python: `import json, math\n\ndata = {"points": [{"x": i, "y": round(math.sin(i * 0.5), 3)} for i in range(10)]}\nwith open("sine_wave.json", "w") as f:\n    json.dump(data, f, indent=2)\nprint("Generated sine_wave.json with", len(data["points"]), "points")`,
  javascript: `import fs from "node:fs";\nconst svg = \`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 120" width="240" height="120">\n  <rect width="240" height="120" rx="12" fill="#0f172a"/>\n  <circle cx="60" cy="60" r="32" fill="#3b82f6"/>\n  <text x="110" y="66" fill="#f8fafc" font-family="sans-serif" font-size="18">MCP SVG</text>\n</svg>\`;\nfs.writeFileSync("badge.svg", svg);\nconsole.log("Created badge.svg");`,
  typescript: `import fs from "node:fs";\nconst summary: { status: string; timestamp: string } = {\n  status: "ok",\n  timestamp: new Date().toISOString(),\n};\nfs.writeFileSync("ts_output.json", JSON.stringify(summary, null, 2));\nconsole.log("TypeScript executed:", summary.timestamp);`,
  bash: `echo "Sandbox directory: $(pwd)"\nls -la\necho "hello from sandbox" > hello.txt`,
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function StatusBadge({ status }: { status: string }) {
  const styles: Record<string, string> = {
    completed: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    passed: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    online: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    healthy: "bg-emerald-500/15 text-emerald-400 border-emerald-500/30",
    running: "bg-blue-500/15 text-blue-400 border-blue-500/30",
    busy: "bg-blue-500/15 text-blue-400 border-blue-500/30",
    queued: "bg-amber-500/15 text-amber-400 border-amber-500/30",
    failed: "bg-rose-500/15 text-rose-400 border-rose-500/30",
    cancelled: "bg-zinc-500/15 text-zinc-400 border-zinc-500/30",
    offline: "bg-zinc-500/15 text-zinc-400 border-zinc-500/30",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full border ${
        styles[status] || "bg-zinc-500/15 text-zinc-400 border-zinc-500/30"
      }`}
    >
      {status}
    </span>
  );
}

export default function DashboardApp() {
  const [tab, setTab] = useState<TabId>("overview");
  const [dark, setDark] = useState(true);
  const [status, setStatus] = useState<WorkspaceStatus | null>(null);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [artifacts, setArtifacts] = useState<ArtifactItem[]>([]);
  const [workers, setWorkers] = useState<WorkerItem[]>([]);
  const [tools, setTools] = useState<ToolItem[]>([]);
  const [loading, setLoading] = useState(false);

  // Console state
  const [language, setLanguage] = useState<string>("python");
  const [code, setCode] = useState<string>(SAMPLE_CODE.python);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
  const [activeLogs, setActiveLogs] = useState<
    Array<{ id: string; stream: string; message: string; createdAt: string }>
  >([]);
  const [selectedTaskLogs, setSelectedTaskLogs] = useState<{
    taskId: string;
    logs: Array<{ id: string; stream: string; message: string; createdAt: string }>;
  } | null>(null);
  const [inspectModal, setInspectModal] = useState<{
    artifact: ArtifactItem;
    inspection?: Record<string, unknown>;
    downloadUrl?: string;
  } | null>(null);
  const [googleStatus, setGoogleStatus] = useState<{
    configured: boolean;
    connected: boolean;
    email: string | null;
    clientId: string;
    rootFolderId?: string | null;
    rootFolderName?: string | null;
    rootFolderUrl?: string | null;
  } | null>(null);
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleClientSecret, setGoogleClientSecret] = useState("");
  const [uploadState, setUploadState] = useState<{
    active: boolean;
    filename: string;
    progress: number;
    error: string | null;
    doneMessage: string | null;
  } | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const refreshAll = useCallback(async () => {
    setLoading(true);
    try {
      const [st, tk, ar, wk, tl, gd] = await Promise.all([
        fetch("/api/workspace/status").then((r) => r.json()),
        fetch("/api/tasks?limit=50").then((r) => r.json()),
        fetch("/api/artifacts?limit=50").then((r) => r.json()),
        fetch("/api/workers").then((r) => r.json()),
        fetch("/api/tools").then((r) => r.json()),
        fetch("/api/integrations/google/status").then((r) => r.json()),
      ]);
      if (st && !st.error) setStatus(st);
      if (tk?.tasks) setTasks(tk.tasks);
      if (ar?.artifacts) setArtifacts(ar.artifacts);
      if (wk?.workers) setWorkers(wk.workers);
      if (tl?.tools) setTools(tl.tools);
      if (gd && !gd.error) {
        setGoogleStatus(gd);
        if (gd.clientId && !googleClientId) setGoogleClientId(gd.clientId);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    const interval = setInterval(() => void refreshAll(), 5000);
    return () => clearInterval(interval);
  }, [refreshAll]);

  useEffect(() => {
    if (!activeTaskId) return;
    const poll = setInterval(async () => {
      const [tRes, lRes] = await Promise.all([
        fetch(`/api/tasks/${activeTaskId}`).then((r) => r.json()),
        fetch(`/api/tasks/${activeTaskId}/logs`).then((r) => r.json()),
      ]);
      if (lRes?.logs) setActiveLogs(lRes.logs);
      if (
        tRes?.task &&
        ["completed", "failed", "cancelled"].includes(tRes.task.status)
      ) {
        clearInterval(poll);
        void refreshAll();
      }
    }, 600);
    return () => clearInterval(poll);
  }, [activeTaskId, refreshAll]);

  async function runConsoleTask() {
    const env =
      language === "python" ? "python" : language === "bash" ? "bash" : "node";
    const res = await fetch("/api/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "execute_code",
        environment: env,
        description: `Console ${language} execution`,
        payload: { language, code, timeoutMs: 30000 },
      }),
    });
    const json = await res.json();
    if (json.task) {
      setActiveTaskId(json.task.id);
      setActiveLogs([]);
      void refreshAll();
    }
  }

  async function handleCancelTask(taskId: string) {
    await fetch(`/api/tasks/${taskId}/cancel`, { method: "POST" });
    void refreshAll();
  }

  function arrayBufferToBase64(buf: ArrayBuffer): string {
    const bytes = new Uint8Array(buf);
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  async function handleUploadFile(e: React.ChangeEvent<HTMLInputElement>) {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    inputEl.value = "";

    setUploadState({
      active: true,
      filename: file.name,
      progress: 0,
      error: null,
      doneMessage: null,
    });

    try {
      const CHUNK_SIZE = 500 * 1024;
      if (file.size <= 1024 * 1024) {
        const form = new FormData();
        form.append("file", file);
        const res = await fetch("/api/artifacts", { method: "POST", body: form });
        if (!res.ok) {
          const errText = await res.text();
          throw new Error(`Upload failed (HTTP ${res.status}): ${errText}`);
        }
        setUploadState({
          active: false,
          filename: file.name,
          progress: 100,
          error: null,
          doneMessage: `Uploaded ${file.name} (${formatBytes(file.size)})`,
        });
      } else {
        const artifactId = `art_${crypto.randomUUID()}`;
        const totalChunks = Math.ceil(file.size / CHUNK_SIZE);

        for (let i = 0; i < totalChunks; i++) {
          const slice = file.slice(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE);
          const dataBase64 = arrayBufferToBase64(await slice.arrayBuffer());
          const chunkRes = await fetch("/api/artifacts/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "chunk",
              artifactId,
              chunkIndex: i,
              dataBase64,
            }),
          });
          if (!chunkRes.ok) {
            const errText = await chunkRes.text();
            throw new Error(
              `Chunk ${i + 1}/${totalChunks} failed (HTTP ${chunkRes.status}): ${errText}`
            );
          }
          setUploadState({
            active: true,
            filename: file.name,
            progress: Math.round(((i + 1) / totalChunks) * 100),
            error: null,
            doneMessage: null,
          });
        }

        const finRes = await fetch("/api/artifacts/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "finalize",
            artifactId,
            filename: file.name,
            mimeType: file.type || undefined,
            totalChunks,
            sizeBytes: file.size,
          }),
        });
        if (!finRes.ok) {
          const errText = await finRes.text();
          throw new Error(`Finalize failed (HTTP ${finRes.status}): ${errText}`);
        }
        setUploadState({
          active: false,
          filename: file.name,
          progress: 100,
          error: null,
          doneMessage: `Uploaded ${file.name} (${formatBytes(file.size)}) — Artifact ID: ${artifactId}`,
        });
      }
      await refreshAll();
    } catch (err) {
      setUploadState({
        active: false,
        filename: file.name,
        progress: 0,
        error: err instanceof Error ? err.message : String(err),
        doneMessage: null,
      });
    }
  }

  async function handleInspectArtifact(art: ArtifactItem) {
    const [detail, insp] = await Promise.all([
      fetch(`/api/artifacts/${art.id}`).then((r) => r.json()),
      fetch(`/api/artifacts/${art.id}/inspect`).then((r) => r.json()),
    ]);
    setInspectModal({
      artifact: art,
      inspection: insp.inspection,
      downloadUrl: detail.downloadUrl,
    });
  }

  async function handleDeleteArtifact(id: string) {
    await fetch(`/api/artifacts/${id}`, { method: "DELETE" });
    void refreshAll();
  }

  async function handleToggleTool(name: string, enabled: boolean) {
    await fetch("/api/tools", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, enabled }),
    });
    void refreshAll();
  }

  const navItems: Array<{ id: TabId; label: string; icon: React.ReactNode }> = [
    { id: "overview", label: "Overview", icon: <Activity className="w-4 h-4" /> },
    { id: "console", label: "Execution Console", icon: <Terminal className="w-4 h-4" /> },
    { id: "tasks", label: "Tasks", icon: <ListChecks className="w-4 h-4" /> },
    { id: "artifacts", label: "Artifacts", icon: <FolderArchive className="w-4 h-4" /> },
    { id: "tools", label: "Tool Registry", icon: <Wrench className="w-4 h-4" /> },
    { id: "workers", label: "Workers", icon: <Server className="w-4 h-4" /> },
    { id: "settings", label: "Settings & MCP", icon: <Settings className="w-4 h-4" /> },
  ];

  const completedCount = tasks.filter((t) => t.status === "completed").length;
  const failedCount = tasks.filter((t) => t.status === "failed").length;
  const runningCount = tasks.filter(
    (t) => t.status === "running" || t.status === "queued"
  ).length;

  return (
    <div className="min-h-screen flex bg-[var(--bg)] text-[var(--text)]">
      {/* Sidebar */}
      <aside className="w-64 border-r border-[var(--border)] bg-[var(--surface)] flex flex-col shrink-0">
        <div className="p-5 border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-blue-600 flex items-center justify-center text-white font-bold text-sm">
              M
            </div>
            <div>
              <h1 className="text-sm font-semibold tracking-tight">
                MCP Workspace
              </h1>
              <p className="text-xs text-[var(--text-muted)]">
                ChatGPT Execution Engine
              </p>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setTab(item.id)}
              className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                tab === item.id
                  ? "bg-blue-600/10 text-blue-500"
                  : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
              }`}
            >
              {item.icon}
              {item.label}
            </button>
          ))}
        </nav>

        <div className="p-4 border-t border-[var(--border)] flex items-center justify-between">
          <div className="flex items-center gap-2 text-xs">
            <span
              className={`w-2 h-2 rounded-full ${
                (status?.workers.online ?? 0) > 0
                  ? "bg-emerald-500"
                  : "bg-amber-500"
              }`}
            />
            <span className="text-[var(--text-muted)]">
              {status?.workers.online ?? 0} worker(s) online
            </span>
          </div>
          <button
            onClick={() => setDark((d) => !d)}
            className="p-1.5 rounded-md hover:bg-[var(--surface-muted)] text-[var(--text-muted)]"
            title="Toggle theme"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </aside>

      {/* Main Content */}
      <main className="flex-1 overflow-auto">
        <header className="h-14 border-b border-[var(--border)] bg-[var(--surface)] px-6 flex items-center justify-between sticky top-0 z-10">
          <h2 className="text-sm font-semibold capitalize">
            {navItems.find((n) => n.id === tab)?.label}
          </h2>
          <div className="flex items-center gap-3">
            {status && <StatusBadge status={status.health} />}
            <button
              onClick={() => void refreshAll()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[var(--border)] hover:bg-[var(--surface-muted)]"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              />
              Refresh
            </button>
          </div>
        </header>

        <div className="p-6 max-w-7xl mx-auto space-y-6">
          {tab === "overview" && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
                <div className="p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  <div className="text-xs text-[var(--text-muted)]">
                    Active Workers
                  </div>
                  <div className="text-2xl font-semibold mt-1">
                    {status?.workers.online ?? 0}
                    <span className="text-xs font-normal text-[var(--text-muted)] ml-2">
                      ({status?.workers.cloudOnline ?? 0} cloud,{" "}
                      {status?.workers.localMacOnline ?? 0} Mac)
                    </span>
                  </div>
                </div>
                <div className="p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  <div className="text-xs text-[var(--text-muted)]">
                    Running / Queued
                  </div>
                  <div className="text-2xl font-semibold mt-1 flex items-center gap-2">
                    {runningCount}
                    <Clock className="w-4 h-4 text-blue-500" />
                  </div>
                </div>
                <div className="p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  <div className="text-xs text-[var(--text-muted)]">
                    Completed Tasks
                  </div>
                  <div className="text-2xl font-semibold mt-1 flex items-center gap-2">
                    {completedCount}
                    <CheckCircle2 className="w-4 h-4 text-emerald-500" />
                  </div>
                </div>
                <div className="p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                  <div className="text-xs text-[var(--text-muted)]">
                    Failed Tasks
                  </div>
                  <div className="text-2xl font-semibold mt-1 flex items-center gap-2">
                    {failedCount}
                    <XCircle className="w-4 h-4 text-rose-500" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
                  <h3 className="text-sm font-semibold mb-3">
                    Available Runtimes & Capabilities
                  </h3>
                  <div className="flex flex-wrap gap-2">
                    {(status?.availableRuntimes ?? []).length > 0 ? (
                      status!.availableRuntimes.map((rt) => (
                        <span
                          key={rt}
                          className="px-2.5 py-1 rounded-md bg-[var(--surface-muted)] border border-[var(--border)] text-xs font-mono"
                        >
                          {rt}
                        </span>
                      ))
                    ) : (
                      <p className="text-xs text-[var(--text-muted)]">
                        No active workers connected. Start the worker with{" "}
                        <code>npm run worker</code>.
                      </p>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
                  <h3 className="text-sm font-semibold mb-3">
                    Recent Artifacts ({artifacts.length})
                  </h3>
                  <div className="space-y-2">
                    {artifacts.slice(0, 5).map((a) => (
                      <div
                        key={a.id}
                        className="flex items-center justify-between text-xs py-1.5 border-b border-[var(--border)] last:border-0"
                      >
                        <span className="font-mono truncate max-w-[220px]">
                          {a.filename}
                        </span>
                        <span className="text-[var(--text-muted)]">
                          {formatBytes(a.sizeBytes)}
                        </span>
                      </div>
                    ))}
                    {artifacts.length === 0 && (
                      <p className="text-xs text-[var(--text-muted)]">
                        No artifacts generated yet.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {tab === "console" && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <select
                      value={language}
                      onChange={(e) => {
                        setLanguage(e.target.value);
                        setCode(SAMPLE_CODE[e.target.value] || "");
                      }}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] text-xs font-medium"
                    >
                      <option value="python">Python 3</option>
                      <option value="javascript">Node.js (JavaScript)</option>
                      <option value="typescript">TypeScript (tsx)</option>
                      <option value="bash">Bash (Sandboxed)</option>
                    </select>
                  </div>
                  <div className="flex items-center gap-2">
                    {activeTaskId && (
                      <button
                        onClick={() => void handleCancelTask(activeTaskId)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-500/40 text-rose-400 text-xs font-medium hover:bg-rose-500/10"
                      >
                        <Square className="w-3.5 h-3.5" />
                        Stop
                      </button>
                    )}
                    <button
                      onClick={() => void runConsoleTask()}
                      className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-500"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Execute
                    </button>
                  </div>
                </div>

                <textarea
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  rows={16}
                  className="w-full p-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] font-mono text-xs focus:outline-none focus:ring-1 focus:ring-blue-500"
                />
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 flex flex-col">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold">Execution Output</h3>
                  {activeTaskId && (
                    <span className="font-mono text-xs text-[var(--text-muted)]">
                      {activeTaskId}
                    </span>
                  )}
                </div>
                <div className="flex-1 min-h-[320px] rounded-lg border border-[var(--border)] bg-[#0c0c0e] p-3 font-mono text-xs overflow-auto space-y-1">
                  {activeLogs.map((l) => (
                    <div
                      key={l.id}
                      className={
                        l.stream === "stderr"
                          ? "text-rose-400"
                          : l.stream === "system"
                          ? "text-zinc-500"
                          : "text-emerald-300"
                      }
                    >
                      <span className="opacity-50 mr-2">[{l.stream}]</span>
                      {l.message}
                    </div>
                  ))}
                  {activeLogs.length === 0 && (
                    <div className="text-zinc-500">
                      Run a script to stream sandbox logs here...
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {tab === "tasks" && (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]">
                  <tr>
                    <th className="p-3 font-medium">Task ID</th>
                    <th className="p-3 font-medium">Type / Env</th>
                    <th className="p-3 font-medium">Status</th>
                    <th className="p-3 font-medium">Duration</th>
                    <th className="p-3 font-medium">Created</th>
                    <th className="p-3 font-medium text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {tasks.map((t) => (
                    <tr key={t.id} className="hover:bg-[var(--surface-muted)]/50">
                      <td className="p-3 font-mono">{t.id}</td>
                      <td className="p-3">
                        <span className="font-medium">{t.type}</span>
                        <span className="text-[var(--text-muted)] ml-1.5">
                          ({t.environment})
                        </span>
                      </td>
                      <td className="p-3">
                        <StatusBadge status={t.status} />
                      </td>
                      <td className="p-3">
                        {t.durationMs !== null ? `${t.durationMs}ms` : "-"}
                      </td>
                      <td className="p-3 text-[var(--text-muted)]">
                        {new Date(t.createdAt).toLocaleTimeString()}
                      </td>
                      <td className="p-3 text-right space-x-2">
                        <button
                          onClick={async () => {
                            const res = await fetch(`/api/tasks/${t.id}/logs`).then(
                              (r) => r.json()
                            );
                            setSelectedTaskLogs({
                              taskId: t.id,
                              logs: res.logs || [],
                            });
                          }}
                          className="text-blue-400 hover:underline"
                        >
                          Logs
                        </button>
                        {(t.status === "queued" || t.status === "running") && (
                          <button
                            onClick={() => void handleCancelTask(t.id)}
                            className="text-rose-400 hover:underline"
                          >
                            Cancel
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {tab === "artifacts" && (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <p className="text-xs text-[var(--text-muted)]">
                  Generated & uploaded workspace artifacts
                </p>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium cursor-pointer hover:bg-blue-500">
                  <Upload className="w-3.5 h-3.5" />
                  {uploadState?.active ? "Uploading..." : "Upload File"}
                  <input
                    type="file"
                    className="hidden"
                    disabled={Boolean(uploadState?.active)}
                    onChange={(e) => void handleUploadFile(e)}
                  />
                </label>
              </div>

              {uploadState && (
                <div
                  className={`p-3 rounded-lg border text-xs space-y-1.5 ${
                    uploadState.error
                      ? "bg-rose-500/10 border-rose-500/30 text-rose-300"
                      : uploadState.doneMessage
                      ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                      : "bg-blue-500/10 border-blue-500/30 text-blue-200"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-medium truncate">
                      {uploadState.error
                        ? `Upload failed: ${uploadState.filename}`
                        : uploadState.doneMessage
                        ? uploadState.doneMessage
                        : `Uploading ${uploadState.filename}...`}
                    </span>
                    {!uploadState.error && !uploadState.doneMessage && (
                      <span className="font-mono">{uploadState.progress}%</span>
                    )}
                  </div>
                  {uploadState.error && (
                    <div className="text-[11px] opacity-90">{uploadState.error}</div>
                  )}
                  {uploadState.active && (
                    <div className="w-full h-1.5 rounded-full bg-black/30 overflow-hidden">
                      <div
                        className="h-full bg-blue-500 transition-all duration-150"
                        style={{ width: `${uploadState.progress}%` }}
                      />
                    </div>
                  )}
                </div>
              )}

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-muted)]">
                    <tr>
                      <th className="p-3 font-medium">Filename</th>
                      <th className="p-3 font-medium">MIME Type</th>
                      <th className="p-3 font-medium">Size</th>
                      <th className="p-3 font-medium">Verification</th>
                      <th className="p-3 font-medium text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {artifacts.map((a) => (
                      <tr key={a.id} className="hover:bg-[var(--surface-muted)]/50">
                        <td className="p-3 font-mono">{a.filename}</td>
                        <td className="p-3 text-[var(--text-muted)]">
                          {a.mimeType}
                        </td>
                        <td className="p-3">{formatBytes(a.sizeBytes)}</td>
                        <td className="p-3">
                          <StatusBadge status={a.verificationStatus} />
                        </td>
                        <td className="p-3 text-right space-x-2">
                          <button
                            onClick={() => void handleInspectArtifact(a)}
                            className="inline-flex items-center gap-1 text-blue-400 hover:underline"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Inspect
                          </button>
                          <a
                            href={`/api/artifacts/${a.id}/download`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-emerald-400 hover:underline"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Download
                          </a>
                          <button
                            onClick={() => void handleDeleteArtifact(a.id)}
                            className="inline-flex items-center gap-1 text-rose-400 hover:underline"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === "tools" && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {tools.map((tool) => (
                <div
                  key={tool.name}
                  className="p-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] flex flex-col justify-between gap-3"
                >
                  <div>
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-sm font-semibold">
                        {tool.name}
                      </span>
                      <span className="text-xs px-2 py-0.5 rounded bg-[var(--surface-muted)] text-[var(--text-muted)]">
                        {tool.category}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-muted)] mt-2">
                      {tool.description}
                    </p>
                  </div>
                  <div className="flex items-center justify-between pt-2 border-t border-[var(--border)]">
                    <span className="text-xs text-[var(--text-muted)]">
                      Env: {tool.environment}
                    </span>
                    <button
                      onClick={() => void handleToggleTool(tool.name, !tool.enabled)}
                      className={`px-2.5 py-1 rounded text-xs font-medium ${
                        tool.enabled
                          ? "bg-emerald-500/15 text-emerald-400"
                          : "bg-zinc-500/15 text-zinc-400"
                      }`}
                    >
                      {tool.enabled ? "Enabled" : "Disabled"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {tab === "workers" && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {workers.map((w) => (
                <div
                  key={w.id}
                  className="p-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold">{w.name}</div>
                      <div className="text-xs font-mono text-[var(--text-muted)]">
                        {w.id}
                      </div>
                    </div>
                    <StatusBadge status={w.status} />
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-xs text-[var(--text-muted)]">
                    <div>Type: {w.workerType}</div>
                    <div>Platform: {w.platform || "unknown"}</div>
                    <div>
                      Heartbeat:{" "}
                      {new Date(w.lastHeartbeatAt).toLocaleTimeString()}
                    </div>
                    <div>Current Job: {w.currentTaskId || "idle"}</div>
                  </div>
                </div>
              ))}
              {workers.length === 0 && (
                <div className="p-6 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--text-muted)]">
                  No workers registered yet. Run <code>npm run worker</code> or{" "}
                  <code>npm run agent:mac</code>.
                </div>
              )}
            </div>
          )}

          {tab === "settings" && (
            <div className="space-y-4 max-w-3xl">
              <div className="p-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] space-y-3">
                <div className="flex items-center gap-2 text-sm font-semibold">
                  <ShieldCheck className="w-4 h-4 text-blue-500" />
                  ChatGPT Remote MCP Connection
                </div>
                <div className="text-xs space-y-2 text-[var(--text-muted)]">
                  <p>
                    <strong>MCP Endpoint URL:</strong>{" "}
                    <code className="px-1.5 py-0.5 rounded bg-[var(--surface-muted)]">
                      {typeof window !== "undefined"
                        ? `${window.location.origin}/api/mcp`
                        : "/api/mcp"}
                    </code>
                  </p>
                  <p>
                    <strong>Transport:</strong> Streamable HTTP (Stateless JSON-RPC
                    over HTTPS)
                  </p>
                  <p>
                    <strong>Authentication:</strong>{" "}
                    <code>Authorization: Bearer &lt;MCP_SECRET_TOKEN&gt;</code>
                  </p>
                </div>
              </div>

              <div className="p-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] space-y-2 text-xs">
                <h3 className="text-sm font-semibold">
                  Runtime & Security Configuration
                </h3>
                <p className="text-[var(--text-muted)]">
                  Storage Backend:{" "}
                  <span className="font-mono">{status?.storageBackend}</span>
                </p>
                <p className="text-[var(--text-muted)]">
                  Default Timeout:{" "}
                  <span className="font-mono">
                    {status?.limits.defaultTimeoutMs}ms
                  </span>
                </p>
                <p className="text-[var(--text-muted)]">
                  Max Artifact Size:{" "}
                  <span className="font-mono">
                    {status ? formatBytes(status.limits.maxArtifactSizeBytes) : "-"}
                  </span>
                </p>
              </div>

              <div className="p-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold">
                      Google Drive Integration
                    </h3>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Let ChatGPT import large videos/files from Google Drive and export finished renders back to Drive.
                    </p>
                  </div>
                  <StatusBadge
                    status={googleStatus?.connected ? "online" : "offline"}
                  />
                </div>

                {googleStatus?.connected && (
                  <div className="p-3 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span>
                        Connected as <strong>{googleStatus.email || "Google Account"}</strong>
                      </span>
                      <button
                        onClick={async () => {
                          await fetch("/api/integrations/google/status", {
                            method: "DELETE",
                          });
                          void refreshAll();
                        }}
                        className="text-rose-400 hover:underline"
                      >
                        Disconnect
                      </button>
                    </div>
                    {googleStatus.rootFolderId && (
                      <div className="text-[var(--text-muted)]">
                        Locked Folder:{" "}
                        <strong className="text-[var(--text)]">
                          {googleStatus.rootFolderName || "MCP"}
                        </strong>{" "}
                        (<code className="font-mono">{googleStatus.rootFolderId}</code>)
                        {googleStatus.rootFolderUrl && (
                          <>
                            {" "}·{" "}
                            <a
                              href={googleStatus.rootFolderUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-400 hover:underline"
                            >
                              Open folder in Drive
                            </a>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      Google OAuth Client ID
                    </label>
                    <input
                      type="text"
                      value={googleClientId}
                      onChange={(e) => setGoogleClientId(e.target.value)}
                      placeholder="xxx.apps.googleusercontent.com"
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[var(--text-muted)] mb-1">
                      Google OAuth Client Secret
                    </label>
                    <input
                      type="password"
                      value={googleClientSecret}
                      onChange={(e) => setGoogleClientSecret(e.target.value)}
                      placeholder="GOCSPX-..."
                      className="w-full px-3 py-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] font-mono"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs">
                  <button
                    onClick={async () => {
                      await fetch("/api/integrations/google/config", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          clientId: googleClientId,
                          clientSecret: googleClientSecret,
                        }),
                      });
                      void refreshAll();
                    }}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-muted)] font-medium"
                  >
                    Save Credentials
                  </button>
                  <a
                    href="/api/integrations/google/connect"
                    className="px-3.5 py-1.5 rounded-lg bg-blue-600 text-white hover:bg-blue-500 font-medium"
                  >
                    Connect Google Drive
                  </a>
                  <span className="text-[var(--text-muted)]">
                    Redirect URI:{" "}
                    <code>
                      {typeof window !== "undefined"
                        ? `${window.location.origin}/api/integrations/google/callback`
                        : "/api/integrations/google/callback"}
                    </code>
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Task Logs Modal */}
      {selectedTaskLogs && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl max-w-2xl w-full p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold font-mono">
                Logs: {selectedTaskLogs.taskId}
              </h3>
              <button
                onClick={() => setSelectedTaskLogs(null)}
                className="text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                Close
              </button>
            </div>
            <div className="max-h-96 overflow-auto rounded-lg bg-[#0c0c0e] p-3 font-mono text-xs space-y-1">
              {selectedTaskLogs.logs.map((l) => (
                <div
                  key={l.id}
                  className={
                    l.stream === "stderr"
                      ? "text-rose-400"
                      : l.stream === "system"
                      ? "text-zinc-500"
                      : "text-emerald-300"
                  }
                >
                  [{l.stream}] {l.message}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Inspect Artifact Modal */}
      {inspectModal && (
        <div className="fixed inset-0 bg-black/60 flex items-center justify-center p-4 z-50">
          <div className="bg-[var(--surface)] border border-[var(--border)] rounded-xl max-w-2xl w-full p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold font-mono">
                {inspectModal.artifact.filename}
              </h3>
              <button
                onClick={() => setInspectModal(null)}
                className="text-xs text-[var(--text-muted)] hover:text-[var(--text)]"
              >
                Close
              </button>
            </div>
            {inspectModal.artifact.mimeType.startsWith("image/") &&
              inspectModal.downloadUrl && (
                <div className="rounded-lg border border-[var(--border)] p-2 bg-black/20 flex justify-center">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={inspectModal.downloadUrl}
                    alt={inspectModal.artifact.filename}
                    className="max-h-64 object-contain"
                  />
                </div>
              )}
            <pre className="max-h-72 overflow-auto rounded-lg bg-[#0c0c0e] p-3 font-mono text-xs text-zinc-200">
              {JSON.stringify(inspectModal.inspection, null, 2)}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
