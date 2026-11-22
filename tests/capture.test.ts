import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test, type TestContext } from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import {
  createAgentSession, createCodemodeExtension, createReadToolDefinition, DefaultResourceLoader, SessionManager, SettingsManager,
  type AgentSession, type ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { installCapture } from "../src/capture.ts";
import type { CaptureStore, CapturedRun } from "../src/contract.ts";

const runtime = fileURLToPath(new URL("../runtime/", import.meta.url));
mkdirSync(runtime, { recursive: true });

type Harness = { session: AgentSession; capture: CaptureStore; snapshots: CapturedRun[] };

async function runScript(context: TestContext, code: string | string[], extra?: ExtensionFactory): Promise<Harness> {
  const directory = mkdtempSync(resolve(runtime, "capture-"));
  writeFileSync(resolve(directory, "fixture.ts"), "export const value = 42;\n");
  const provider = createFauxCore({ api: "capture-test", provider: "capture-test", models: [{ id: "scripted", contextWindow: 200000, maxTokens: 1000 }] });
  provider.setResponses([
    ...(Array.isArray(code) ? code : [code]).map(script => fauxAssistantMessage([fauxToolCall("codemode", { code: script })], { stopReason: "toolUse" })),
    fauxAssistantMessage("done"),
  ]);
  let capture!: CaptureStore;
  const snapshots: CapturedRun[] = [];
  const factory: ExtensionFactory = async pi => {
    capture = installCapture(pi, root => {
      const run = capture.get(root);
      if (run) snapshots.push(structuredClone(run));
    });
    await extra?.(pi);
    pi.registerProvider("capture-test", {
      api: provider.api as never, baseUrl: "http://capture-test.invalid", apiKey: "unused",
      streamSimple: provider.streamSimple as never,
      models: [{ id: "scripted", name: "scripted", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 1000 }],
    });
  };
  const settingsManager = SettingsManager.inMemory({ packages: [], compaction: { enabled: false }, retry: { enabled: false } });
  const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager,
    noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [createCodemodeExtension({ models: false }), factory],
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, [], "The real SDK fixture must load without extension failures");
  const { session } = await createAgentSession({ cwd: directory, resourceLoader: loader, settingsManager, sessionManager: SessionManager.inMemory(directory) });
  context.after(() => session.dispose());
  await session.bindExtensions({ mode: "print" });
  await session.setModel(session.modelRuntime.getModel("capture-test", "scripted")!);
  session.setActiveToolsByName([...session.getActiveToolNames(), "codemode"]);
  await session.prompt("Run the fixed capture fixture.");
  return { session, capture, snapshots };
}

test("parallel nested calls retain their own arguments and results without entering model output", async context => {
  const { session, capture, snapshots } = await runScript(context, `
    await Promise.all([
      tools.bash({ command: "sleep 0.08; printf slow" }),
      tools.read({ path: "fixture.ts" }),
    ]);
    text("only the script summary");
  `);
  const root = session.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
  assert.ok(root?.role === "toolResult", "The fixture must return its Code Mode result");
  assert.equal(root.isError, false, "The fixture must finish successfully");
  const run = capture.get(root.toolCallId);
  assert.ok(run, "The capture store must expose the actual nested run");
  assert.deepEqual(run.calls.map(call => call.toolName), ["bash", "read"], "Call order must follow starts, not completion order");
  assert.ok(run.calls.every(call => call.parentToolCallId === root.toolCallId), "Every child must retain its actual parent ID");
  assert.deepEqual(run.calls.map(call => call.args), [{ command: "sleep 0.08; printf slow" }, { path: "fixture.ts" }]);
  assert.deepEqual(run.calls.map(call => call.status), ["ok", "ok"]);
  assert.match(JSON.stringify(run.calls[0].result?.content), /slow/, "Bash must retain its own output");
  assert.match(JSON.stringify(run.calls[1].result?.content), /export const value = 42/, "Read must retain its own output");
  assert.ok(snapshots.some(snapshot => snapshot.calls[0]?.status === "running" && snapshot.calls[1]?.status === "ok"), "The observer must expose the real out-of-order completion");
  assert.doesNotMatch(JSON.stringify(root.content), /slow|export const value/, "Unprinted nested content must not leak into model output");
  assert.match(JSON.stringify(root.content), /only the script summary/);
});

test("an unfinished child is cancelled when its successful script ends", async context => {
  const { session, capture } = await runScript(context, `
    void tools.bash({ command: "sleep 1" });
    await tools.read({ path: "fixture.ts" });
    text("finished without awaiting Bash");
  `);
  const root = session.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
  assert.ok(root?.role === "toolResult", "The fixture must return its Code Mode result");
  assert.equal(root.isError, false, "Ending a script with an unawaited child is successful");
  const run = capture.get(root.toolCallId);
  assert.ok(run, "The child record must survive script completion");
  assert.equal(run.calls.find(call => call.toolName === "bash")?.status, "cancelled", "A cut-off child must not appear running or falsely failed after the script finishes");
  assert.equal(run.calls.find(call => call.toolName === "read")?.status, "ok", "The completed sibling must retain success");
});

test("handled child failures remain errors and session shutdown releases captured results", async context => {
  const { session, capture } = await runScript(context, `
    await Promise.allSettled([
      tools.read({ path: "missing.ts" }),
      tools.read({ path: "fixture.ts" }),
    ]);
    text("the script handled the failure");
  `);
  const root = session.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
  assert.ok(root?.role === "toolResult", "The fixture must return its Code Mode result");
  assert.equal(root.isError, false, "The script catches its child failure");
  const run = capture.get(root.toolCallId);
  assert.ok(run, "The handled failure must still have a captured run");
  assert.deepEqual(run.calls.map(call => call.status), ["error", "ok"], "A successful parent must not conceal its failed child");
  assert.match(JSON.stringify(run.calls[0].result?.content), /missing\.ts/, "The failed child's actual error details must remain available");
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "reload" });
  assert.equal(capture.get(root.toolCallId), undefined, "Reload must release the POC's in-memory results");
});

test("nested wrappers, live output and mutation details remain available to renderers", async context => {
  const { session, capture, snapshots } = await runScript(context, `
    await tools.wrapped_read({ path: "fixture.ts" });
    await tools.bash({ command: "printf early; sleep 0.08; printf late" });
    await tools.edit({ path: "fixture.ts", edits: [{ oldText: "42", newText: "99" }] });
    text("summary only");
  `, pi => {
    pi.registerTool({
      ...createReadToolDefinition("."), name: "wrapped_read",
      execute: async (_id, args, _signal, _onUpdate, context) => (await context.executeTool("read", args)).result,
    });
  });
  const root = session.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
  assert.ok(root?.role === "toolResult" && !root.isError, "The wrapper fixture must complete successfully");
  const run = capture.get(root.toolCallId);
  assert.ok(run, "The root must retain all of its descendants");
  assert.deepEqual(run.calls.map(call => call.toolName), ["wrapped_read", "read", "bash", "edit"]);
  assert.equal(run.calls[1].parentToolCallId, run.calls[0].toolCallId, "A grandchild must retain its direct parent, not flatten to the root");
  assert.ok(snapshots.some(snapshot => snapshot.calls.some(call => call.toolName === "bash" && call.status === "running" && call.result !== undefined && JSON.stringify(call.result.content).includes("early") && !JSON.stringify(call.result.content).includes("late"))), "Live Bash output must reach the renderer before final output");
  assert.match(JSON.stringify(run.calls.find(call => call.toolName === "edit")?.result?.details), /42.*99/, "The native edit diff must survive capture without flattening to a success message");
  assert.match(JSON.stringify(run.calls.find(call => call.toolName === "read")?.result?.content), /value = 42/, "Later file mutation must not change the captured read");
  assert.equal(session.sessionManager.getEntries().filter(entry => entry.type === "custom").length, 0, "Capture must not persist hidden result snapshots in the POC");
});

test("the UI call limit is explicit and does not stop script execution", async context => {
  const { session, capture } = await runScript(context, `
    for (let index = 0; index < 257; index++) await tools.read({ path: "fixture.ts" });
    text("all 257 reads completed");
  `);
  const root = session.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
  assert.ok(root?.role === "toolResult" && !root.isError, "The full script must complete despite the UI record limit");
  const run = capture.get(root.toolCallId);
  assert.ok(run, "The limited run must remain available");
  assert.equal(run.calls.length, 256, "The POC retains at most 256 nested calls per root");
  assert.equal(run.incomplete, true, "The renderer must be told when the record omits calls");
  assert.match(JSON.stringify(root.content), /all 257 reads completed/, "UI limits must not alter script execution or printed output");
});

test("the POC retains only the latest 32 Code Mode runs", async context => {
  const { session, capture } = await runScript(context, Array.from({ length: 33 }, () => `
    await tools.read({ path: "fixture.ts" });
    text("done");
  `));
  const roots = session.messages.filter(message => message.role === "toolResult").filter(message => message.toolName === "codemode");
  assert.equal(roots.length, 33, "All fixture scripts must execute normally");
  assert.equal(capture.get(roots[0].toolCallId), undefined, "The oldest run's result payload must be released");
  assert.ok(capture.get(roots[1].toolCallId), "The oldest retained run must remain available");
  assert.equal(capture.get(roots[32].toolCallId)?.calls[0].status, "ok", "The latest run must retain its final result");
});
