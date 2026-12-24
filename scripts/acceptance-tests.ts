import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const BASE_URL = (process.env.TEST_BASE_URL || "http://localhost:3000").replace(
  /\/+$/,
  ""
);
const MCP_TOKEN =
  process.env.MCP_SECRET_TOKEN || "dev-mcp-secret-token-change-in-production";

function parseToolJson(result: { content: Array<{ type: string; text?: string }> }) {
  const first = result.content.find((c) => c.type === "text");
  assert.ok(first?.text, "Expected text content in MCP tool result");
  try {
    return JSON.parse(first.text);
  } catch (err) {
    console.error("Failed to parse MCP tool response:", first.text);
    throw err;
  }
}

async function runTests() {
  console.log(`\n=== Running Acceptance Tests against ${BASE_URL}/api/mcp ===\n`);

  // Test 9a: Unauthorized access blocked
  const unauthRes = await fetch(`${BASE_URL}/api/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  });
  assert.equal(unauthRes.status, 401, "Unauthenticated MCP call must return 401");
  console.log("[PASS] Security: Unauthorized MCP request blocked (401)");

  // Connect MCP Client (Test 10: ChatGPT Integration)
  const transport = new StreamableHTTPClientTransport(
    new URL(`${BASE_URL}/api/mcp`),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${MCP_TOKEN}`,
        },
      },
    }
  );
  const client = new Client({ name: "acceptance-test-client", version: "1.0.0" });
  await client.connect(transport);

  const toolsList = await client.listTools();
  assert.ok(
    toolsList.tools.length >= 17,
    `Expected >= 17 tools, got ${toolsList.tools.length}`
  );
  for (const t of toolsList.tools) {
    assert.ok(t.description && t.description.length > 10, `Tool ${t.name} missing description`);
  }
  console.log(`[PASS] Test 10: MCP connected & discovered ${toolsList.tools.length} tools`);

  const statusRes = parseToolJson(
    (await client.callTool({ name: "workspace_status", arguments: {} })) as never
  );
  assert.equal(statusRes.health, "healthy", `Workspace not healthy: ${JSON.stringify(statusRes)}`);

  const capRes = parseToolJson(
    (await client.callTool({ name: "workspace_capabilities", arguments: {} })) as never
  );
  assert.ok(capRes.python.available, "Python capability must be available");
  assert.ok(capRes.node.available, "Node capability must be available");
  assert.ok(capRes.ffmpeg.available, "FFmpeg capability must be available");
  console.log("[PASS] Workspace status & capabilities verified");

  // Test 1: PDF Generation & Verification
  const srcTxt = parseToolJson(
    (await client.callTool({
      name: "workspace_create_file",
      arguments: {
        filename: "report_source.txt",
        content: "Quarterly Execution Report\n\nAll systems operational.\nGenerated via MCP.",
      },
    })) as never
  );
  const pdfJob = parseToolJson(
    (await client.callTool({
      name: "workspace_process_file",
      arguments: {
        fileId: srcTxt.fileId,
        operation: "generate_pdf",
        parameters: { title: "MCP Report" },
        outputFilename: "report.pdf",
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(pdfJob.status, "completed");
  const pdfId = pdfJob.generatedArtifacts[0].artifactId;
  const pdfVerify = parseToolJson(
    (await client.callTool({
      name: "workspace_verify_output",
      arguments: { artifactId: pdfId, expectedFormat: "pdf", minPageCount: 1 },
    })) as never
  );
  assert.equal(pdfVerify.verified, true, `PDF verify failed: ${JSON.stringify(pdfVerify)}`);
  console.log("[PASS] Test 1: PDF generated, inspected, and verified");

  // Test 2: SVG Generation & XML Validation
  const svgJob = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "javascript",
        code: `const fs = require("fs"); fs.writeFileSync("logo.svg", '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><circle cx="50" cy="50" r="40" fill="#3b82f6"/></svg>');`,
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(svgJob.status, "completed");
  const svgId = svgJob.generatedFiles[0].artifactId;
  const svgInspect = parseToolJson(
    (await client.callTool({
      name: "workspace_inspect_artifact",
      arguments: { artifactId: svgId },
    })) as never
  );
  assert.equal(svgInspect.inspection.xmlValid, true);
  assert.equal(svgInspect.inspection.viewBox, "0 0 100 100");
  console.log("[PASS] Test 2: SVG generated and XML-validated");

  // Test 3: Python Execution & File Retrieval
  const pyJob = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "python",
        code: `import json\nwith open("py_out.json", "w") as f:\n    json.dump({"ok": True, "val": 42}, f)\nprint("PYTHON_OK")`,
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(pyJob.status, "completed");
  assert.ok(pyJob.stdout.includes("PYTHON_OK"));
  assert.equal(pyJob.generatedFiles[0].filename, "py_out.json");
  console.log("[PASS] Test 3: Python executed with logs & generated file");

  // Test 4: Image Processing (SVG -> PNG -> Resize)
  const pngJob = parseToolJson(
    (await client.callTool({
      name: "workspace_process_file",
      arguments: {
        fileId: svgId,
        operation: "svg_to_png",
        parameters: { width: 200 },
        outputFilename: "logo.png",
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(pngJob.status, "completed");
  const pngId = pngJob.generatedArtifacts[0].artifactId;
  const resizeJob = parseToolJson(
    (await client.callTool({
      name: "workspace_process_file",
      arguments: {
        fileId: pngId,
        operation: "resize_image",
        parameters: { width: 64, height: 64 },
        outputFilename: "logo_64.png",
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(resizeJob.status, "completed");
  const resizedId = resizeJob.generatedArtifacts[0].artifactId;
  const imgVerify = parseToolJson(
    (await client.callTool({
      name: "workspace_verify_output",
      arguments: {
        artifactId: resizedId,
        expectedFormat: "png",
        expectedWidth: 64,
        expectedHeight: 64,
      },
    })) as never
  );
  assert.equal(imgVerify.verified, true);
  console.log("[PASS] Test 4: Image processed & dimensions (64x64) verified");

  // Test 5: Video Rendering with FFmpeg
  const vidJob = parseToolJson(
    (await client.callTool({
      name: "workspace_render_video",
      arguments: {
        width: 320,
        height: 240,
        fps: 24,
        exportFormat: "mp4",
        outputFilename: "test_clip.mp4",
        scenes: [
          { type: "color", color: "#1d4ed8", durationSeconds: 1.5 },
          { type: "image", artifactId: pngId, durationSeconds: 1.5 },
        ],
        waitMs: 15000,
      },
    })) as never
  );
  assert.equal(vidJob.status, "completed", `Video render failed: ${JSON.stringify(vidJob)}`);
  const vidId = vidJob.renderedVideo.artifactId;
  const vidVerify = parseToolJson(
    (await client.callTool({
      name: "workspace_verify_output",
      arguments: {
        artifactId: vidId,
        expectedFormat: "mp4",
        expectedWidth: 320,
        expectedHeight: 240,
        minDurationSeconds: 2.5,
      },
    })) as never
  );
  assert.equal(vidVerify.verified, true, `Video verify failed: ${JSON.stringify(vidVerify)}`);
  console.log("[PASS] Test 5: FFmpeg video rendered & metadata verified");

  // Test 6: Error Recovery
  const errJob = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "python",
        code: `raise RuntimeError("intentional_bug")`,
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(errJob.status, "failed");
  assert.ok(errJob.stderr.includes("intentional_bug"));
  const fixedJob = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "python",
        code: `print("recovered_ok")`,
        waitMs: 12000,
      },
    })) as never
  );
  assert.equal(fixedJob.status, "completed");
  assert.ok(fixedJob.stdout.includes("recovered_ok"));
  console.log("[PASS] Test 6: Error returned cleanly & retry succeeded");

  // Test 7: Asynchronous Job Polling
  const asyncJob = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "python",
        code: `import time\ntime.sleep(2)\nprint("ASYNC_DONE")`,
        waitMs: 200,
      },
    })) as never
  );
  assert.ok(
    asyncJob.status === "queued" || asyncJob.status === "running",
    `Expected async status, got ${asyncJob.status}`
  );
  let polled = asyncJob;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 400));
    polled = parseToolJson(
      (await client.callTool({
        name: "workspace_task_status",
        arguments: { jobId: asyncJob.jobId },
      })) as never
    );
    if (polled.status === "completed" || polled.status === "failed") break;
  }
  assert.equal(polled.status, "completed");
  console.log("[PASS] Test 7: Async job queued, polled, and completed");

  // Test 8: Artifact Delivery via Signed URL
  const artDetail = parseToolJson(
    (await client.callTool({
      name: "workspace_get_artifact",
      arguments: { artifactId: pdfId },
    })) as never
  );
  const dlRes = await fetch(artDetail.downloadUrl);
  assert.equal(dlRes.status, 200);
  const dlBytes = Buffer.from(await dlRes.arrayBuffer());
  assert.ok(dlBytes.subarray(0, 4).toString("utf8") === "%PDF", "Downloaded file must be valid PDF");
  console.log("[PASS] Test 8: Artifact delivered via signed URL and verified");

  // Test 9b: Security checks (path traversal, secret isolation, cancellation)
  const traversalRes = parseToolJson(
    (await client.callTool({
      name: "workspace_create_file",
      arguments: { filename: "../../etc/passwd", content: "bad" },
    })) as never
  );
  assert.ok(traversalRes.error, "Path traversal must be rejected");

  const secretCheck = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "python",
        code: `import os\nprint("HAS_MCP_SECRET=" + str("MCP_SECRET_TOKEN" in os.environ))`,
        waitMs: 10000,
      },
    })) as never
  );
  assert.ok(
    secretCheck.stdout.includes("HAS_MCP_SECRET=False"),
    "Sandbox must NOT have access to MCP_SECRET_TOKEN"
  );

  const cancelTarget = parseToolJson(
    (await client.callTool({
      name: "workspace_execute_code",
      arguments: {
        language: "python",
        code: `import time\ntime.sleep(30)`,
        waitMs: 200,
      },
    })) as never
  );
  const cancelRes = parseToolJson(
    (await client.callTool({
      name: "workspace_cancel_task",
      arguments: { jobId: cancelTarget.jobId },
    })) as never
  );
  assert.equal(cancelRes.cancelled, true);
  console.log("[PASS] Test 9: Path traversal blocked, secrets isolated, task cancelled");

  await transport.close();
  console.log("\n=== ALL 10 ACCEPTANCE TESTS PASSED ===\n");
}

runTests().catch((err) => {
  console.error("\nACCEPTANCE TEST FAILED:", err);
  process.exit(1);
});
