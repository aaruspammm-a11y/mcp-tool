# ChatGPT Execution Workspace

A production-oriented, MCP-connected execution workspace and creative automation environment designed as an external execution extension for ChatGPT.

---

## Architecture Overview

The system cleanly separates short-lived web/MCP orchestration (Vercel-compatible) from heavy/persistent sandboxed execution (Docker worker or Local Mac Agent):

1. **Web Application & Dashboard (`src/app/`, `src/components/DashboardApp.tsx`)**: Next.js App Router + React + TypeScript + Tailwind CSS UI for monitoring workers, running scripts in the Execution Console, inspecting tasks/logs, previewing/verifying artifacts, managing the Tool Registry, and viewing MCP settings.
2. **Remote MCP Server (`src/app/api/mcp/route.ts`, `src/lib/mcp/server.ts`)**: Stateless Streamable HTTP MCP endpoint (`WebStandardStreamableHTTPServerTransport`) built with `@modelcontextprotocol/sdk` and `zod`, secured with Bearer token auth (`MCP_SECRET_TOKEN`), exposing 17 typed tools.
3. **Unified Service Layer (`src/lib/services/`)**: Shared business logic used by both the REST API and MCP server (`tasks.ts`, `artifacts.ts`, `workers.ts`, `audit.ts`).
4. **Database (`src/lib/db/`)**: Drizzle ORM supporting PostgreSQL (`schema.pg.ts`) for production on Vercel and SQLite (`schema.sqlite.ts`) for zero-setup local development.
5. **Artifact Storage (`src/lib/storage/index.ts`)**: S3/R2-compatible object storage with presigned URLs in production, and local filesystem storage (`.data/artifacts/`) with HMAC-SHA256 signed download/upload URLs in local dev.
6. **Execution Worker (`worker/`)**: Standalone Node.js + TypeScript worker (`worker/Dockerfile` included) that polls for tasks, executes Python/Node/TypeScript/Bash/FFmpeg/Sharp/PDF/SVG jobs inside isolated temporary sandboxes with stripped environment variables, and uploads outputs.
7. **Optional Local Mac Agent (`agent-mac/index.ts`)**: Outbound-only authenticated polling worker for macOS with configurable folder and app allowlists (`MAC_AGENT_ALLOWED_FOLDERS`, `MAC_AGENT_ALLOWED_APPS`).

---

## MCP Tool Inventory (17 Tools)

- `workspace_status` — Workspace health, active workers, queue counts, storage backend, enabled categories, and limits.
- `workspace_capabilities` — Live capabilities reported by online workers (Python, Node, FFmpeg, PDF, Sharp, SVG, Audio, Video, Archive, Browser).
- `workspace_create_file` — Create UTF-8 or base64 files in the workspace with path-traversal protection.
- `workspace_upload_file` — Generate signed upload URLs or import files from HTTPS URLs.
- `workspace_execute_code` — Execute `python`, `javascript`, `typescript`, or controlled `bash` in an isolated sandbox.
- `workspace_run_command` — Execute registered utilities (`ffmpeg`, `ffprobe`, `svgo`, `python3`, `node`) with validated arguments.
- `workspace_process_file` — Resize/compress/convert images (`sharp`), `svg_to_png` (`@resvg/resvg-js`), `png_to_svg` (explicitly marked as raster-embedded), `optimize_svg` (`svgo`), `generate_pdf` / `merge_pdfs` / `split_pdf` (`pdf-lib`), `extract_audio` / `extract_frames` / `transcode_media` (`ffmpeg`), and `create_zip` (`archiver`).
- `workspace_render_html` — Bundle HTML/CSS/JS projects into standalone HTML artifacts.
- `workspace_render_video` — Render MP4/WebM/GIF videos with FFmpeg from color slides, image/video assets, and audio.
- `workspace_task_status` — Poll async task status, progress, stage, logs, and artifacts.
- `workspace_get_logs` — Paginated `stdout`, `stderr`, and `system` logs.
- `workspace_list_artifacts` — List workspace or task artifacts with signed URLs.
- `workspace_get_artifact` — Retrieve artifact metadata, signed download/preview URLs, and optional inline content.
- `workspace_inspect_artifact` — Extract real metadata (image dimensions/format, FFprobe video/audio streams, PDF page count/dimensions, SVG XML validity/viewBox/element count, text/JSON checks).
- `workspace_verify_output` — Run objective checks (non-empty, format, dimensions, duration, PDF/SVG validity).
- `workspace_cancel_task` — Cancel queued or running tasks.
- `workspace_delete_artifact` — Permanently delete an artifact (requires `confirm: true`).

---

## Environment Variables

Copy `.env.example` to `.env` and configure:

| Variable | Purpose |
| --- | --- |
| `APP_URL` / `NEXT_PUBLIC_APP_URL` | Public base URL used for signed download/upload URLs |
| `DATABASE_URL` | `file:.data/workspace.db` (local SQLite) or `postgresql://...` (production Postgres) |
| `MCP_SECRET_TOKEN` | Bearer token required by `/api/mcp` and external API clients |
| `WORKER_AUTH_TOKEN` | Bearer token required by `/api/workers/*` |
| `ARTIFACT_SIGNING_SECRET` | HMAC-SHA256 secret for signed artifact URLs |
| `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3 / Cloudflare R2 object storage credentials (optional locally) |
| `WORKSPACE_API_URL` | Backend URL polled by `worker/index.ts` and `agent-mac/index.ts` |
| `MAC_AGENT_ALLOWED_FOLDERS`, `MAC_AGENT_ALLOWED_APPS` | Comma-separated allowlists for the optional Mac agent |

---

## Local Development

```bash
npm install
cp .env.example .env

# Terminal 1: Web app + MCP server
npm run dev

# Terminal 2: Execution worker
npm run worker

# Optional Terminal 3: Local Mac agent
npm run agent:mac
```

Open `http://localhost:3000` for the dashboard.

---

## Production Deployment (Vercel + Worker)

1. **Database**: Provision a managed PostgreSQL database (Neon, Supabase, or Vercel Postgres) and set `DATABASE_URL`. Push schema with:
   ```bash
   npm run db:push:pg
   ```
2. **Object Storage**: Provision an S3 or Cloudflare R2 bucket and set `S3_BUCKET`, `S3_REGION`, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`.
3. **Web + MCP Server (Vercel)**:
   - Connect the repository to Vercel and set all production environment variables (`APP_URL`, `DATABASE_URL`, `MCP_SECRET_TOKEN`, `WORKER_AUTH_TOKEN`, `ARTIFACT_SIGNING_SECRET`, S3 credentials).
   - Deploy (`next build`).
4. **Execution Worker (Docker)**:
   - Deploy `worker/Dockerfile` to Railway, Fly.io, Render, or ECS with `WORKSPACE_API_URL=https://<your-vercel-domain>` and `WORKER_AUTH_TOKEN=<same-token>`.

---

## Connecting ChatGPT to the Remote MCP Server

- **MCP Endpoint URL**: `https://<your-vercel-domain>/api/mcp`
- **Transport**: Streamable HTTP (stateless JSON-RPC over HTTPS)
- **Authorization Header**: `Authorization: Bearer <MCP_SECRET_TOKEN>`

### Verifying the Connection

1. Confirm health: `GET https://<your-vercel-domain>/api/health`
2. In ChatGPT MCP settings, add the remote server URL and Bearer token.
3. Ask ChatGPT to call `workspace_status` and `workspace_capabilities` to verify tool discovery and worker connectivity.

---

## Running Acceptance Tests

Build the app and run the 10-part end-to-end MCP acceptance suite (`scripts/acceptance-tests.ts`):

```bash
npm run build
# With server & worker running:
npm run test:e2e
```

### Verified Features & Known Limitations

- **Verified via E2E MCP suite**: MCP tool discovery (17 tools), PDF generation & verification, SVG generation & XML validation, Python execution & file retrieval, image processing (`sharp` + `@resvg/resvg-js`), FFmpeg video rendering & `ffprobe` inspection, error recovery & retry, async job polling, signed URL artifact delivery, unauthorized access blocking (401), path traversal rejection, secret isolation, and task cancellation.
- **Known Limitations**:
  - Headless browser rendering (`exportFormat: "png"` / `"pdf"` in `workspace_render_html`) requires adding Playwright/Chromium to the worker image and currently reports `browser.available: false` rather than faking screenshots.
  - `png_to_svg` embeds the raster PNG inside an `<svg>` container and explicitly reports `isTrueVector: false` rather than claiming true vector path tracing.
