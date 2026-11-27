import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionFactory, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";

const desk = resolve(import.meta.dir, "..");
const runtime = resolve(desk, "runtime");
mkdirSync(runtime, { recursive: true });
const prettyBash = resolve(desk, "node_modules/@giladbarnea/pi-pretty-bash");
const kendex = resolve(desk, "node_modules/@vanillagreen/pi-tool-renderer");
const kendexSkip = existsSync(kendex) ? false : "Kendex (@vanillagreen/pi-tool-renderer) is not installed in node_modules";
if (kendexSkip) console.warn(`Skipping the installed-Kendex integration case: ${kendexSkip}`);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(resolve(runtime, "integration-agent-"));
process.env.JITI_TRY_NATIVE = "0";
Object.defineProperty(process.stdout, "columns", { value: 100, configurable: true });
const sdk = await import("@earendil-works/pi-coding-agent");
const { createFauxCore, fauxAssistantMessage, fauxToolCall } = await import("@earendil-works/pi-ai");
const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);

const command = "cat <<'PY'\nimport json\nPY\nprintf '{\\\"ok\\\":'; sleep 0.1; printf 'true}'";
const script = `// intent: Inspect files and verify changes with parallel checks
await Promise.allSettled([
  tools.read({path: "read-fixture.ts"}),
  tools.bash({command:${JSON.stringify(command)}})
]);
await tools.edit({path: "mutation-fixture.ts", edits: [{oldText: "42", newText: "99"}]});
await tools.write({path: "mutation-fixture.ts", content: "export const replacement = true;\\n"});
text({printed: "SCRIPT_OUTPUT_ONLY"});`;

async function runIntegration(label: string, packages: string[], assertRendered: (rendered: { expanded: string }) => void): Promise<void> {
  const directory = mkdtempSync(resolve(runtime, `integration-${label}-`));
  process.env.PI_CODING_AGENT_DIR = directory;
  writeFileSync(resolve(directory, "read-fixture.ts"), ["export const message = 'CAPTURED_BODY_ONLY';", ...Array.from({ length: 15 }, (_, index) => `export const setting${index} = ${index};`), ""].join("\n"));
  writeFileSync(resolve(directory, "mutation-fixture.ts"), "export const value = 42;\nexport const keep = true;\n");
  writeFileSync(resolve(directory, "settings.json"), JSON.stringify({ kendex: { extensionManager: { config: { "@vanillagreen/pi-tool-renderer": { registerBatchTool: false, renderMutationTools: true, stackToolCalls: false } } } } }));
  const provider = createFauxCore({ api: "codemode-poc-test", provider: "codemode-poc-test", models: [{ id: "scripted", contextWindow: 200000, maxTokens: 2000 }] });
  let receivedPrompt = "";
  let receivedContent: string | undefined;
  provider.setResponses([
    context => {
      receivedPrompt = JSON.stringify(context.messages);
      return fauxAssistantMessage([fauxToolCall("codemode", { code: script })], { stopReason: "toolUse" });
    },
    context => {
      const result = context.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
      if (result?.role === "toolResult") receivedContent = JSON.stringify(result.content);
      return fauxAssistantMessage("done");
    },
  ]);
  const registerProvider: ExtensionFactory = pi => pi.registerProvider("codemode-poc-test", {
    api: provider.api as never, baseUrl: "http://codemode-poc-test.invalid", apiKey: "unused", streamSimple: provider.streamSimple as never,
    models: [{ id: "scripted", name: "scripted", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 200000, maxTokens: 2000 }],
  });
  const settingsManager = sdk.SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false }, packages: [desk, prettyBash, ...packages] });
  const loader = new sdk.DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager,
    noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [sdk.createCodemodeExtension({ models: false }), registerProvider],
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, [], "The combined POC stack must load successfully");
  const loaded = loader.getExtensions().extensions.map(extension => extension.resolvedPath);
  for (const root of [desk, prettyBash, ...packages]) assert.ok(loaded.some(path => path.startsWith(`${root}/`)), `Package ${root} must load an extension; loaded: ${loaded.join(", ")}`);
  const manager = sdk.SessionManager.inMemory(directory);
  const { session } = await sdk.createAgentSession({ cwd: directory, settingsManager, resourceLoader: loader, sessionManager: manager });
  sdk.initTheme("dark", false);
  let component: ToolExecutionComponent | undefined;
  const frames: string[][] = [];
  const ui = { requestRender() { if (component) frames.push(component.render(100)); } } as TUI;
  try {
    await session.bindExtensions({ mode: "tui", uiContext: { ...session.extensionRunner.createContext().ui, theme } });
    await session.setModel(session.modelRuntime.getModel("codemode-poc-test", "scripted")!);
    session.setActiveToolsByName(["codemode", "read", "bash", "edit", "write"]);
    session.subscribe(event => {
      if (event.type === "tool_execution_start" && event.toolName === "codemode" && !event.parentToolCallId) {
        const renderers = session.extensionRunner.resolveToolRenderers("codemode", () => session.getToolDefinition("codemode"));
        component = new sdk.ToolExecutionComponent("codemode", event.toolCallId, event.args, { showImages: false }, renderers, ui, directory);
        component.setArgsComplete();
        component.setExpanded(true);
        component.markExecutionStarted();
      }
      if (event.type === "tool_execution_update" && event.toolName === "codemode") component?.updateResult(event.partialResult, true);
      if (event.type === "tool_execution_end" && event.toolName === "codemode") component?.updateResult({ ...event.result, isError: event.isError, durationMs: event.durationMs });
    });
    await session.prompt("Run the fixed Code Mode POC integration fixture.");
    const root = session.messages.find(message => message.role === "toolResult" && message.toolName === "codemode");
    assert.ok(root?.role === "toolResult" && component, "A real Code Mode call must finish");
    assert.equal(root.isError, false, "The script must complete without a fixture error");
    assert.match(receivedPrompt, /Start every codemode script with a \/\/ intent:/, "The single extension must supply the intent guideline");
    const modelText = root.content.filter(block => block.type === "text").map(block => block.text).join("\n");
    assert.match(modelText, /\{"printed":"SCRIPT_OUTPUT_ONLY"\}/);
    assert.equal(receivedContent, JSON.stringify(root.content), "The next model turn must see the same unformatted result bytes");
    assert.doesNotMatch(modelText, /CAPTURED_BODY_ONLY/, "Capturing child output must not expose unprinted data to the model");
    const narrow = component.render(82).map(stripVTControlCharacters);
    assert.ok(!narrow.some(line => /^[┐┘│]$/.test(line.trim())), "The POC must not wrap a box border onto its own row at the real 82-column viewport");
    const expanded = component.render(100);
    const plain = stripVTControlCharacters(expanded.join("\n"));
    assert.match(plain, /CAPTURED_BODY_ONLY/, "The POC must show the real nested read result, not only the script and native call summaries");
    assert.match(plain, /value = 99/, "The nested edit must retain its actual diff");
    assertRendered({ expanded: plain });
    assert.match(plain, /"ok"\s*:\s*true/, "The nested Bash result must be visible even though the script did not print it");
    assert.ok(expanded.some(row => row.includes(sdk.highlightCode("import json", "python")[0])), "The actual extension factory must pass its host highlighter to nested Bash");
    assert.match(plain, /SCRIPT_OUTPUT_ONLY/, "The actual script output remains independently accessible");
    assert.ok(frames.some(rows => stripVTControlCharacters(rows.join("\n")).includes("CAPTURED_BODY_ONLY")), "Live invalidation must display child output before the final manual render");
    component.setExpanded(false);
    const collapsed = component.render(100);
    assert.ok(collapsed.length < expanded.length, "Global collapse must reduce the POC view");
    const entries = manager.getBranch();
    const saved = entries.flatMap(entry => entry.type === "message" ? [entry.message] : []);
    const savedArgs = saved.flatMap(message => message.role === "assistant" ? message.content : [])
      .find(block => block.type === "toolCall" && block.name === "codemode");
    assert.ok(savedArgs?.type === "toolCall");
    assert.equal(savedArgs.arguments.code, script, "The saved JavaScript must include the exact original Bash string");
    const savedResult = saved.find(message => message.role === "toolResult" && message.toolName === "codemode");
    assert.ok(savedResult?.role === "toolResult");
    assert.equal(JSON.stringify(savedResult.content), receivedContent, "The saved result must match the bytes received by the next model turn");
    assert.equal(savedResult.nestedCalls?.calls.find(call => call.name === "bash")?.arguments?.command, command, "Bash execution/capture must keep the original command bytes");
    assert.equal(entries.some(entry => entry.type === "custom" && entry.customType.includes("nested")), false, "The POC must not add a nested-result persistence feature");
    writeFileSync(resolve(runtime, `integration-${label}.json`), JSON.stringify({ root, expanded, collapsed, frames: frames.length }, null, 2) + "\n");
  } finally {
    session.dispose();
  }
}

test("real nested results are visible without adding unprinted content to the model result", async () => {
  await runIntegration("without-kendex", [], ({ expanded }) => {
    assert.match(expanded, /Write mutation-fixture\.ts[^\n]*\n[^\n]*\n[^\n]*Successfully wrote to mutation-fixture\.ts/, "Without mutation details, the actual write result must remain visible");
  });
});

test("installed Kendex supplies the nested write diff", { skip: kendexSkip }, async () => {
  await runIntegration("with-kendex", [kendex], ({ expanded }) => {
    assert.match(expanded, /Write mutation-fixture\.ts[^\n]*\n[^\n]*\+1 -2[^\n]*\n[^\n]*-1 export const value = 99;[^\n]*\n[^\n]*-2 export const keep = true;[^\n]*\n[^\n]*\+1 export const replacement = true;/, "The nested write must show Kendex's diff of the overwritten content and its replacement");
  });
});
