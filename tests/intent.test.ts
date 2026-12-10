import assert from "node:assert/strict";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { highlightCode, initTheme, ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import type { TUI } from "@earendil-works/pi-tui";
import { createCodemodeRenderers } from "../src/render.ts";
import { createPreviewWindow } from "../src/previews.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);
const highlighter = await createBashHighlighter(highlightCode);
after(highlighter.dispose);
const result = {
  content: [{ type: "text" as const, text: "SCRIPT_RESULT" }],
  details: { calls: [
    { id: "intent/1", name: "read", args: "{}", status: "ok" },
    { id: "intent/2", name: "bash", args: "{}", status: "error" },
  ] },
  isError: false, durationMs: 1200,
};

function component(code: string, complete = true): ToolExecutionComponent {
  const previews = createPreviewWindow();
  previews.add("intent");
  const renderers = createCodemodeRenderers(() => undefined, codemodeRenderers, highlighter.highlight, previews, () => undefined);
  const view = new ToolExecutionComponent("codemode", "intent", { code }, { showImages: false }, renderers, { requestRender() {} } as TUI, "/tmp");
  if (complete) view.setArgsComplete();
  return view;
}

function text(view: ToolExecutionComponent): string {
  return stripVTControlCharacters(view.render(100).join("\n"));
}

test("intent summarizes a collapsed call while expansion retains source and output", () => {
  const view = component('// intent: Inspect the service configuration\ntext("SCRIPT_BODY");');
  view.updateResult(result);
  assert.match(text(view), /Code Mode.*Inspect the service configuration/, "The collapsed header must show the declared intent");
  assert.match(text(view), /2 tool calls.*1 ok.*1 error/, "The compact result must retain each child status");
  assert.doesNotMatch(text(view), /SCRIPT_BODY|SCRIPT_RESULT/, "Collapsed intent must replace the dense source and output, not precede them");
  view.setExpanded(true);
  assert.match(text(view), /SCRIPT_BODY[\s\S]*SCRIPT_RESULT/, "Expansion must retain complete source and output");
});

test("failed scripts retain visible error output despite an intent", () => {
  const view = component('// intent: Check the service\ntext("SCRIPT_BODY");');
  view.updateResult({ ...result, isError: true });
  assert.match(text(view), /SCRIPT_RESULT/, "An intent summary must not hide the script failure");
});

test("streamed comments wait for a newline and options with CRLF are supported", () => {
  const view = component('// intent: Inspect config', false);
  assert.match(text(view), /\/\/ intent:/, "An unfinished streaming comment stays in the source preview");
  view.updateArgs({ code: '// intent: Inspect config\ntext("SCRIPT_BODY");' });
  assert.match(text(view), /Code Mode.*Inspect config/);
  assert.doesNotMatch(text(view), /SCRIPT_BODY|\/\/ intent:/);
  const options = component('// @options: {"timeout_ms":1000}\r\n// intent: Review settings\r\ntext("SCRIPT_BODY");');
  assert.match(text(options), /Code Mode.*Review settings/);
  assert.doesNotMatch(text(options), /SCRIPT_BODY/);
});

test("scripts without an opening intent keep their existing previews", () => {
  const view = component('text("SCRIPT_BODY");\n// intent: Not an opening intent');
  view.updateResult(result);
  assert.match(text(view), /SCRIPT_BODY[\s\S]*SCRIPT_RESULT/);
});
