import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createAgentSession, DefaultResourceLoader, highlightCode, initTheme, SessionManager, SettingsManager, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import prettyCodemode from "../index.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);

test("a displayed nested Bash child survives resize and invalidation after session shutdown", async context => {
  const directory = mkdtempSync(join(tmpdir(), "codemode-dispose-"));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const settingsManager = SettingsManager.inMemory({ packages: [] });
  const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager,
    noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
    extensionFactories: [prettyCodemode],
  });
  for (let load = 0; load < 3; load++) {
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, [], `Loading the extension again (load ${load + 1}) must not raise errors`);
  }
  const { session } = await createAgentSession({ cwd: directory, resourceLoader: loader, settingsManager, sessionManager: SessionManager.inMemory(directory) });
  context.after(() => session.dispose());
  await session.bindExtensions({ mode: "print" });
  const runner = session.extensionRunner!;
  const command = "cat <<'PY'\nprint(1)\nPY\nprintf done";
  await runner.emit({ type: "tool_execution_start", toolCallId: "root", toolName: "codemode", args: {} });
  await runner.emit({ type: "tool_execution_start", toolCallId: "child", parentToolCallId: "root", toolName: "bash", args: { command } });
  await runner.emit({ type: "tool_execution_end", toolCallId: "child", toolName: "bash", result: { content: [{ type: "text", text: "ok" }], details: undefined }, isError: false });
  const renderers = runner.resolveToolRenderers("codemode", () => codemodeRenderers);
  const component = new ToolExecutionComponent("codemode", "root", { code: "text('done');" }, { showImages: false }, renderers, { requestRender() {} } as TUI, directory);
  component.setArgsComplete();
  component.updateResult({ content: [{ type: "text", text: "done" }], details: undefined, isError: false });
  component.setExpanded(true);
  const before = component.render(100).map(stripVTControlCharacters);
  assert.ok(before.some(row => row.includes("printf done")), "The child must be visible before shutdown");
  assert.ok(component.render(100).some(row => row.includes(highlightCode("print(1)", "python")[0])), "The extension factory must give nested Bash the shared highlighter");

  const numbered = (rows: string[]): string[] => rows.flatMap(row => {
    const match = /│\s+\d+ (.*?)\s*│\s*$/.exec(row);
    return match ? [match[1]] : [];
  });
  assert.equal(numbered(before).length, 4, "The complete heredoc and following command must be visible");
  await runner.emit({ type: "session_shutdown", reason: "reload" });

  for (const width of [90, 100]) {
    let rows: string[] = [];
    assert.doesNotThrow(() => { rows = component.render(width); }, "A cached child must not use freed WebAssembly during resize");
    assert.deepEqual(numbered(rows.map(stripVTControlCharacters)), numbered(before), "The old child must retain the same command display until the chat is rebuilt");
  }
  await runner.emit({ type: "tool_execution_start", toolCallId: "late-root", toolName: "codemode", args: {} });
  await runner.emit({ type: "tool_execution_start", toolCallId: "late-child", parentToolCallId: "late-root", toolName: "bash", args: { command } });
  await runner.emit({ type: "tool_execution_end", toolCallId: "late-child", toolName: "bash", result: { content: [{ type: "text", text: "ok" }], details: undefined }, isError: false });
  const late = new ToolExecutionComponent("codemode", "late-root", { code: "text('done');" }, { showImages: false }, renderers, { requestRender() {} } as TUI, directory);
  late.setArgsComplete();
  late.updateResult({ content: [{ type: "text", text: "done" }], details: undefined, isError: false });
  late.setExpanded(true);
  const body = late.render(100).find(row => stripVTControlCharacters(row).includes("print(1)"));
  assert.ok(body, "A child drawn after shutdown must still show its heredoc body");
  assert.ok(!body.includes(highlightCode("print(1)", "python")[0]), `Session shutdown must dispose the highlighter, so a child drawn after it is not colored: ${JSON.stringify(body)}`);
  await runner.emit({ type: "session_shutdown", reason: "reload" });
  component.invalidate();
  assert.doesNotThrow(() => component.render(80), "Repeated shutdown and invalidation must stay safe");
});
