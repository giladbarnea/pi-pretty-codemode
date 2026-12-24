import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { highlightCode, initTheme, ToolExecutionComponent, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import { visibleWidth, type TUI } from "@earendil-works/pi-tui";
import type { CapturedCall, CapturedRun } from "../src/contract.ts";
import { createCodemodeRenderers } from "../src/render.ts";
import { createPreviewWindow } from "../src/previews.ts";

const packageRoot = new URL("./", import.meta.resolve("@earendil-works/pi-coding-agent"));
const { codemodeRenderers } = await import(new URL("extensions/codemode/renderer.js", packageRoot).href);
initTheme("dark", false);
const { theme }: { theme: Theme } = await import(new URL("modes/interactive/theme/theme.js", packageRoot).href);
const highlighter = await createBashHighlighter(highlightCode);
after(highlighter.dispose);
type Result = Parameters<NonNullable<ToolRenderers["renderResult"]>>[0];
type Fixture = {
  script: string;
  starts: { toolCallId: string; args: Record<string, unknown> }[];
  nested: { toolCallId: string; parentToolCallId: string; toolName: string; result: Result; isError: boolean; durationMs: number }[];
  root: Result & { toolCallId: string; isError: boolean; durationMs?: number };
};
const fixture: Fixture = JSON.parse(readFileSync(new URL("./fixtures/codemode-reuse.json", import.meta.url), "utf8"));
const calls: CapturedCall[] = fixture.nested.map(event => ({
  toolCallId: event.toolCallId,
  parentToolCallId: event.parentToolCallId,
  toolName: event.toolName,
  args: fixture.starts.find(start => start.toolCallId === event.toolCallId)!.args,
  status: event.isError ? "error" : "ok",
  result: event.result,
  durationMs: event.durationMs,
}));

function view(run: CapturedRun | undefined | (() => CapturedRun | undefined), result = fixture.root, expanded = true): ToolExecutionComponent {
  const previews = createPreviewWindow();
  previews.add(result.toolCallId);
  const renderers = createCodemodeRenderers(typeof run === "function" ? run : () => run, codemodeRenderers, highlighter.highlight, previews, () => undefined);
  const component = new ToolExecutionComponent("codemode", result.toolCallId, { code: fixture.script.replace(/^\/\/ intent:.*\n/, "") }, { showImages: false }, renderers, { requestRender() {} } as TUI, "/tmp");
  component.setArgsComplete();
  component.updateResult(result);
  component.setExpanded(expanded);
  return component;
}

function plain(component: ToolExecutionComponent, width = 100): string {
  return stripVTControlCharacters(component.render(width).join("\n"));
}

test("real nested read output is distinct from the script-produced summary", () => {
  const component = view({ calls: [calls[0]], incomplete: false });
  const output = plain(component);
  assert.match(output, /Nested tools/, "the child section must identify actual tool results");
  assert.match(output, /export const value = 42;/, "the captured pre-edit file contents must be displayed");
  assert.match(output, /Script output[\s\S]*"originalLines": 2,[\s\S]*"exitCode": 0/, "the derived script summary must remain separate");
  assert.ok(output.indexOf("export const value = 42;") < output.indexOf("Script output"), "the captured read must not be presented as a printed script item");
});

test("the four captured tools retain file colors, rich Bash and real mutation diffs", () => {
  const component = view({ calls, incomplete: false });
  const rows = component.render(100);
  const output = stripVTControlCharacters(rows.join("\n"));
  assert.match(output, /Bash[\s\S]*printf[\s\S]*┌[\s\S]*"ok":true/, "Bash must show its command and boxed result");
  assert.match(output, /-\s*1\s+export const value = 42;/, "the edit must show the removed source");
  assert.match(output, /\+\s*1\s+export const value = 99;/, "the edit must show the added source");
  assert.match(output, /-\s*1\s+export const value = 99;/, "the write must show the overwritten source, not just additions");
  assert.match(output, /\+\s*1\s+export const replacement = true;/, "the write must show the replacement");
  const sourceRow = rows.find(row => stripVTControlCharacters(row).includes("export const value = 42;") && !stripVTControlCharacters(row).trimStart().startsWith("-"))!;
  const colors = new Set(sourceRow.match(/\x1b\[38;[\d;]*m/g));
  assert.ok(colors.size >= 3, `read source must use multiple syntax colors, saw ${colors.size}`);
});

/** Render one finished nested Bash child and return its rows. */
function bashRows(command: string, width = 100): string[] {
  return view({ calls: [{ ...calls[3], args: { command } }], incomplete: false }).render(width);
}

/** Return the styled code of every numbered command row, without its gutter and box padding. */
function codeCells(rows: string[]): string[] {
  return rows.flatMap(row => {
    const match = /│\x1b\[39m \x1b\[[0-9;]*m *\d+\x1b\[39m (.*?) *\x1b\[0m \x1b\[[0-9;]*m│/.exec(row);
    return match ? [match[1]] : [];
  });
}

test("completed expanded Bash previews split statements but not quoted jq separators", () => {
  const command = `printf 'one'; jq -r '.[] | join(";")' input.json; printf 'two'`;
  const run = { calls: [{ ...calls[3], args: { command } }], incomplete: false };
  const original = JSON.stringify(run);
  const component = view(run, fixture.root, false);
  const collapsed = component.render(120);
  assert.match(collapsed.map(stripVTControlCharacters).join("\n"), /printf 'one'; jq/);
  component.setExpanded(true);
  const output = plain(component, 120);
  assert.match(output, /Bash formatted[\s\S]*1 printf 'one'[^\n]*\n[^\n]*2 jq -r '\.\[\] \| join\(";"\)' input\.json[^\n]*\n[^\n]*3 printf 'two'/);
  assert.equal(JSON.stringify(run), original, "preview must preserve the captured Bash argument and result bytes");
  component.setExpanded(false);
  assert.deepEqual(component.render(120), collapsed);
});

test("nested Bash colors external commands and flags like direct Bash", () => {
  const header = bashRows("git log --oneline -5 | head").find(row => stripVTControlCharacters(row).includes("git log"))!;
  for (const [token, color] of [["git", "syntaxFunction"], ["head", "syntaxFunction"], ["--oneline", "syntaxType"]] as const) {
    assert.ok(header.includes(theme.fg(color, token)), `${token} must use ${color}: ${JSON.stringify(header)}`);
  }
});

test("nested Bash colors a labelled heredoc body in its language and an unlabelled one as a string", () => {
  const python = bashRows("python3 - <<'PY'\nprint(1)\nPY").find(row => stripVTControlCharacters(row).includes("print(1)"))!;
  assert.ok(python.includes(highlightCode("print(1)", "python")[0]), `The PY body must use Pi's Python colors: ${JSON.stringify(python)}`);
  assert.equal(codeCells(bashRows("cat <<'EOF'\nx\nEOF"))[1], theme.fg("syntaxString", "x"), "An unlabelled heredoc body is a plain string");
});

test("nested Bash recognizes a tab-indented <<- terminator and shows tabs as three spaces", () => {
  const rows = bashRows("cat <<-'PY'\n\tprint(1)\n\tPY\necho done");
  const echo = rows.find(row => stripVTControlCharacters(row).includes("echo done"))!;
  assert.ok(echo.includes(theme.fg("syntaxFunction", "echo")), `The command after the terminator must be Bash again: ${JSON.stringify(echo)}`);
  const body = rows.find(row => stripVTControlCharacters(row).includes("print(1)"))!;
  assert.ok(body.includes(highlightCode("print(1)", "python")[0]), `The <<- body must use Pi's Python colors: ${JSON.stringify(body)}`);
  assert.match(stripVTControlCharacters(body), /│\s+2 {4}print\(1\)/, "A tab displays as three spaces");
});

test("a hostile 20,000-character nested command shows its complete source without coloring work", () => {
  const command = Array.from({ length: 1000 }, (_, index) => `echo "$(cat <<'X'\t${index}`).join("\n").padEnd(20_000, "(").slice(0, 20_000);
  let rows: string[] = [];
  assert.doesNotThrow(() => { rows = bashRows(command); });
  assert.equal(codeCells(rows).join("\n"), command.replace(/\t/g, "   "), "Visible source must equal the tab-expanded command, uncolored past the budget");
});

test("nested Bash renders each labelled heredoc prefix without changing captured data", () => {
  const header = "cat <<-'PY'\n";
  const body = '\timport json\n\tprint("hello")\n';
  const command = header + body + "\tPY\nprintf after";
  for (let length = 0; length <= command.length; length++) {
    const prefix = command.slice(0, length);
    const run: CapturedRun = { calls: [{ ...calls[3], args: { command: prefix }, status: "running" }], incomplete: false };
    const before = structuredClone(run);
    const rows = view(run).render(100);
    assert.deepEqual(run, before, "Rendering must preserve captured arguments and results");
    assert.ok(rows.every(row => visibleWidth(row) <= 100));
    if (length < header.length + "\timport json".length) continue;
    assert.ok(rows.some(row => row.includes(highlightCode("import json", "python")[0])), `Nested Bash lost Python colors at prefix ${length}`);
  }
  const final: CapturedRun = { calls: [{ ...calls[3], args: { command } }], incomplete: false };
  assert.match(plain(view(final)), /2 {4}import json/, "The existing three-space tab expansion stays visible");
  assert.match(plain(view(final)), /5 printf after/);
});

for (const [name, command] of Object.entries({
  "substitution argument": "cat <<'PY' \"$(cat <<'JSON'\n{\"a\": 1}\nJSON\n)\"\nprint(1)\nPY\nprintf after",
  "joined by &&": "cat <<'PY' && cat <<'JSON'\nprint(1)\nPY\n{\"b\": 2}\nJSON\nprintf after",
  "joined by pipe": "cat <<'PY' | python3 - <<'JS'\nprint(1)\nPY\nconsole.log(1)\nJS\nprintf after",
})) {
  test(`nested Bash displays overlapping heredocs exactly once: ${name}`, () => {
    for (let length = command.length; length > command.indexOf("\n"); length--) {
      const prefix = command.slice(0, length);
      const run: CapturedRun = { calls: [{ ...calls[3], args: { command: prefix }, status: "running" }], incomplete: false };
      const rows = view(run).render(120).map(stripVTControlCharacters);
      const numbered = rows.flatMap(row => {
        const match = /│\s+\d+ (.*?)\s*│\s*$/.exec(row);
        return match ? [match[1]] : [];
      });
      assert.deepEqual(numbered, prefix.split("\n").map(line => line.trimEnd()), `Displayed source differs at prefix ${length}:\n${rows.join("\n")}`);
      assert.equal(run.calls[0].args.command, prefix, "Rendering must not change the captured command");
    }
  });
}

test("nested Bash preserves complete source and data when coloring is declined", () => {
  const command = "cat <<'PY'\n" + "print(True)\n".repeat(400) + "PY\nprintf END";
  const run: CapturedRun = { calls: [{ ...calls[3], args: { command } }], incomplete: false };
  const before = structuredClone(run);
  const rows = view(run).render(60);
  const output = stripVTControlCharacters(rows.join("\n"));
  const bodyRows = rows.filter(row => /│\s+\d+ print\(True\)/.test(stripVTControlCharacters(row)));
  assert.equal(bodyRows.length, 400, "Every nested body line must remain inspectable");
  assert.ok(bodyRows.every(row => row.includes("print(True)")), "Declined body text must not still invoke embedded syntax coloring");
  assert.match(output, /402 PY/);
  assert.match(output, /403 printf END/);
  assert.ok(rows.every(row => visibleWidth(row) <= 60));
  assert.deepEqual(run, before, "The rendering budget must not change captured tool data");
});

/** A finished nested Bash child that printed `text`, with any overrides. */
function bashOutputRun(text: string, overrides: Partial<CapturedCall> = {}): CapturedRun {
  return { calls: [{ ...calls[3], args: { command: "jsonl" }, result: { content: [{ type: "text", text }], details: undefined }, ...overrides }], incomplete: false };
}

/** The nested Bash output box's rows, after asserting each shows exactly its output line followed only by padding. */
function bashOutputBox(rows: string[], output: string): string[] {
  const plainRows = rows.map(stripVTControlCharacters);
  const top = plainRows.findIndex((row, index) => index > plainRows.findIndex(header => header.includes("● Bash jsonl")) && row.trimStart().startsWith("┌"));
  const bottom = plainRows.findIndex((row, index) => index > top && row.trimStart().startsWith("└"));
  const box = rows.slice(top + 1, bottom);
  const expected = output.split("\n");
  assert.equal(box.length, expected.length, "Every output line must be one row: no lines joined or split");
  box.forEach((row, index) => {
    const shown = /^\s*│ (.*) │\s*$/.exec(stripVTControlCharacters(row))![1];
    assert.ok(shown.startsWith(expected[index]) && !shown.slice(expected[index].length).trim(), `Row ${index} must show its line byte for byte: ${JSON.stringify(shown)} vs ${JSON.stringify(expected[index])}`);
  });
  return box;
}

const JSON_LINES: Record<string, string> = {
  "gh api --jq": '{"number":12,"title":"Fix <JSON> & \\"lines\\" \\u00e9","state":"open"}\n{"number":13,"title":"Keep  spacing","draft":false}',
  "jq -c": '{"name":"a","tags":["x","y"]}\n[1, 2,  3]\n  {"nested":{"ok":true,"none":null,"n":-0.5e3}}',
  "--format json logs with blank lines": '{"level":"info","msg":"start"}\n\n{"level":"warn","ms":1200}\n   \n{"level":"info","msg":"done"}',
};

for (const [name, output] of Object.entries(JSON_LINES)) {
  test(`nested Bash colors JSON Lines line by line as written: ${name}`, () => {
    const run = bashOutputRun(output);
    const before = structuredClone(run);
    const box = bashOutputBox(view(run).render(160), output);
    output.split("\n").forEach((line, index) => {
      if (!line.trim()) return;
      assert.ok(box[index].includes(highlightCode(line, "json")[0]), `Line ${index} must carry its own JSON colors: ${JSON.stringify(box[index])}`);
      assert.ok(!box[index].includes(theme.fg("toolOutput", line)), `Line ${index} must not be plain output`);
    });
    assert.deepEqual(run, before, "Rendering must not change captured tool data");
  });
}

for (const [name, output, overrides] of [
  ["one non-JSON line", '{"id":1}\nnot json\n{"id":2}'],
  ["seq 10", Array.from({ length: 10 }, (_, index) => String(index + 1)).join("\n")],
  ["a list of strings", '"alpha"\n"beta"\n"gamma"'],
  ["a column of booleans", "true\nfalse\nnull"],
  ["a running child", JSON_LINES["jq -c"], { status: "running" }],
  ["a truncated child", JSON_LINES["jq -c"], { result: { content: [{ type: "text", text: JSON_LINES["jq -c"] }], details: { truncation: { truncated: true } } } }],
] as [string, string, Partial<CapturedCall>?][]) {
  test(`nested Bash output that is not finished JSON Lines stays plain: ${name}`, () => {
    const box = bashOutputBox(view(bashOutputRun(output, overrides)).render(160), output);
    output.split("\n").forEach((line, index) => assert.ok(box[index].includes(theme.fg("toolOutput", line)), `Line ${index} must stay plain output: ${JSON.stringify(box[index])}`));
  });
}

test("nested Bash keeps whole-value colors for one JSON value", () => {
  const output = '{"a": 1,\n "b": [true, null]}';
  const box = bashOutputBox(view(bashOutputRun(output)).render(160), output);
  highlightCode(output, "json").forEach((line, index) => assert.ok(box[index].includes(line), `Row ${index} must keep the whole value's colors`));
});

test("nested Bash colors JSON Lines only within the 200 KiB budget", () => {
  const last = '{"last":true}';
  const sized = (bytes: number): string => `{"pad":"${"x".repeat(bytes - '{"pad":""}\n'.length - last.length)}"}\n${last}`;
  assert.equal(Buffer.byteLength(sized(200 * 1024)), 200 * 1024);
  const row = (output: string): string => view(bashOutputRun(output)).render(160).find(line => stripVTControlCharacters(line).includes(last))!;
  assert.ok(row(sized(200 * 1024)).includes(highlightCode(last, "json")[0]), "JSON Lines exactly at 200 KiB must still get colors");
  assert.ok(row(sized(200 * 1024 + 1)).includes(theme.fg("toolOutput", last)), "JSON Lines one byte over 200 KiB must stay plain");
});

test("redrawing nested JSON Lines does not parse or recolor their lines again, but a theme change recolors them", () => {
  const output = JSON_LINES["jq -c"];
  const lines = output.split("\n");
  const component = view(bashOutputRun(output));
  const dark = component.render(160);
  const parse = JSON.parse;
  const parsed: string[] = [];
  JSON.parse = ((text: string, reviver?: Parameters<typeof JSON.parse>[1]) => { parsed.push(text); return parse(text, reviver); }) as typeof JSON.parse;
  try {
    component.invalidate();
    component.render(160);
  } finally {
    JSON.parse = parse;
  }
  assert.deepEqual(parsed.filter(text => lines.includes(text)), [], "A redraw must reuse the JSON Lines classification");
  try {
    initTheme("light", false);
    component.invalidate();
    const light = component.render(160);
    assert.notDeepEqual(light, dark, "The fixture's themes must draw differently");
    assert.deepEqual(light, view(bashOutputRun(output)).render(160), "After a theme change, a redraw must match a fresh render");
  } finally {
    initTheme("dark", false);
  }
});

test("child status and fresh partial output do not depend on the script outcome", () => {
  let run: CapturedRun = { calls: [{ ...calls[3], status: "running", result: { content: [{ type: "text", text: "STARTING" }], details: undefined } }], incomplete: false };
  const component = view(() => run);
  component.updateResult({ ...fixture.root, content: [] }, true);
  assert.match(plain(component), /running[\s\S]*STARTING/);
  run = { calls: [{ ...calls[3], status: "error", result: { content: [{ type: "text", text: "FAILED\nCommand exited with code 9" }], details: undefined } }], incomplete: false };
  component.updateResult(fixture.root);
  assert.match(plain(component), /1 failed[\s\S]*exit 9[\s\S]*FAILED/, "a handled child failure must stay failed under a successful script");
  assert.doesNotMatch(plain(component), /STARTING/, "the old partial output must not remain after completion");
  run = { calls: [{ ...calls[3], status: "cancelled", result: { content: [{ type: "text", text: "partial bytes" }], details: undefined } }], incomplete: true };
  component.updateResult(fixture.root);
  assert.match(plain(component), /cancelled[\s\S]*partial bytes[\s\S]*incomplete or truncated/);
});

test("timed-out children show the timeout once, with or without Pi 1.5.1's background-writer sentence", () => {
  for (const footer of [
    "Command timed out after 1 seconds",
    "Command timed out after 1 seconds. The shell exited with code 0 after 0.1 seconds, but background processes it started kept writing output until the timeout.",
  ]) {
    const run: CapturedRun = { calls: [{ ...calls[3], status: "error", result: { content: [{ type: "text", text: `tick\ntick\n\n${footer}` }], details: undefined } }], incomplete: false };
    const output = plain(view(run));
    assert.match(output, /✗ timeout 1s[\s\S]*tick/, `the caption must name the timeout for: ${footer}`);
    assert.doesNotMatch(output, /Command timed out|✗ failed/, `the footer must leave the body for: ${footer}`);
  }
});

test("nested Bash strips terminal instructions without changing captured data", () => {
  const controls = "\x1b[2J\x1b[5A\x1b]0;evil-title\x07\x00\x07\x08\x7f\x9b2J";
  const call: CapturedCall = {
    ...calls[3], args: { command: `printf 'hello${controls} world'\necho END` },
    result: { content: [{ type: "text", text: `before${controls}\x1b[31mred\x1b[0mafter` }], details: { fullOutputPath: `/tmp/${controls}result.txt` } },
  };
  for (const status of ["running", "ok"] as const) {
    const run: CapturedRun = { calls: [{ ...call, status }], incomplete: false };
    const before = structuredClone(run);
    const component = view(run);
    for (const width of [20, 100]) {
      const rows = component.render(width);
      const withoutStyles = rows.join("\n").replace(/\x1b\[[\d;]*m/g, "");
      assert.doesNotMatch(withoutStyles, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Only renderer-owned styles may reach terminal rows");
      assert.ok(!rows.join("\n").includes("\x1b[31m"), "Source-provided styling must be removed");
      assert.ok(rows.every(row => visibleWidth(row) <= width));
    }
    assert.deepEqual(run, before, "Display sanitization must not alter captured arguments, output or details");
  }
});

test("script, read, diff and metadata surfaces reject terminal controls", () => {
  const controls = "\x1b[2J\x1b[5A\x1b]52;c;YWJj\x07\x00\x07\x08\x7f\x9b2J";
  const run: CapturedRun = {
    calls: [
      { ...calls[0], args: { path: `/tmp/${controls}source.ts` }, result: { content: [{ type: "text", text: `const value = '${controls}visible';` }], details: undefined } },
      { ...calls[1], result: { content: [], details: { diff: `-1 old${controls}\n+1 new${controls}` } } },
      { ...calls[2], result: { content: [], details: { kendexDiff: { lines: [{ type: "add", content: `added${controls}`, oldNum: null, newNum: 1 }] } } } },
      { ...calls[0], toolName: `custom${controls}`, args: {}, result: { content: [{ type: "text", text: `custom${controls}output` }], details: undefined } },
    ], incomplete: false,
  };
  const result = { ...fixture.root, content: [{ type: "text" as const, text: `script${controls}output` }], details: { calls: [], fullOutputPath: `/tmp/${controls}full.txt` } };
  // A thrown error is untrusted too: collapsed, its first line becomes the row's red error line.
  const failed = { ...fixture.root, isError: true, details: { calls: [] }, content: [
    { type: "text" as const, text: "Script failed\nWall time 0.1 seconds\nOutput:\n" },
    { type: "text" as const, text: `Script error:\nError: boom${controls}\n    at <eval>:1:7` },
  ] };
  const before = structuredClone({ run, result, failed });
  for (const shown of [result, failed]) {
    for (const expanded of [false, true]) {
      for (const code of [`// intent: Inspect ${controls}files\ntext('hello');`, `text('source${controls}visible');`]) {
        const component = view(run, shown, expanded);
        component.updateArgs({ code });
        for (const width of [20, 100]) {
          const rows = component.render(width);
          assert.doesNotMatch(rows.join("\n").replace(/\x1b\[[\d;]*m/g, ""), /[\x00-\x08\x0b-\x1f\x7f-\x9f]/, "Every owned surface must sanitize before adding theme styles");
          assert.ok(rows.every(row => visibleWidth(row) <= width));
        }
      }
    }
  }
  const collapsedFailure = view(run, failed, false);
  collapsedFailure.updateArgs({ code: "// intent: Fail\ntext('hello');" });
  assert.match(stripVTControlCharacters(collapsedFailure.render(100)[2]), /^ +Error: boom/, "The fixture must reach the collapsed error line");
  assert.deepEqual({ run, result, failed }, before, "Only display copies may be sanitized");
});

test("successful output resembling an exit footer stays visible and successful", () => {
  const run: CapturedRun = { calls: [{ ...calls[3], result: { content: [{ type: "text", text: "Command exited with code 99" }], details: undefined } }], incomplete: false };
  const output = plain(view(run));
  assert.match(output, /Command exited with code 99/);
  assert.doesNotMatch(output, /✗ exit 99|1 failed/);
});

test("rendered rows fit narrow widths and expansion restores complete child content", () => {
  const text = Array.from({ length: 30 }, (_, index) => `const label${index} = "שלום 🚀 café";`).join("\n");
  const run: CapturedRun = { calls: [{ ...calls[0], result: { content: [{ type: "text", text }], details: undefined } }], incomplete: false };
  const component = view(run, fixture.root, false);
  assert.doesNotMatch(plain(component), /label29/, "the collapsed read must have a bounded preview");
  assert.match(plain(component), /more rows/);
  component.setExpanded(true);
  assert.match(plain(component, 44), /label29/, "expansion must restore the final line");
  for (const width of [100, 44, 20, 8]) {
    assert.ok(component.render(width).every(row => visibleWidth(row) <= width), `a rendered row exceeded width ${width}`);
  }
});

test("completed expanded JavaScript is labeled as a preview but not written back to args", () => {
  const code = 'const answer={value:42};text(answer);';
  const args = Object.freeze({ code });
  const component = view({ calls: [], incomplete: false }, fixture.root, false);
  component.updateArgs(args);
  const collapsed = component.render(100);
  assert.match(collapsed.map(stripVTControlCharacters).join("\n"), /const answer=\{value:42\};text\(answer\);/);
  component.setExpanded(true);
  const rendered = plain(component);
  assert.match(rendered, /JavaScript formatted[\s\S]*const answer = \{ value: 42 \};[^\n]*\n[^\n]*text\(answer\);/);
  assert.deepEqual(args, { code });
  component.setExpanded(false);
  assert.deepEqual(component.render(100), collapsed);
});

test("expanded Script output indents complete JSON without changing any token", () => {
  const raw = '{"id":9007199254740993,"id":-0,"escaped":"a\\u007Cb","nested":[{},[1e+03]]}';
  const result = { ...fixture.root, content: [{ type: "text" as const, text: raw }] };
  const run = { calls: [], incomplete: false };
  const snapshot = JSON.stringify(result);
  const component = view(run, result, false);
  const collapsed = component.render(100);
  assert.ok(collapsed.map(stripVTControlCharacters).some(row => row.includes(raw)), "collapse must retain the compact serialized text");
  component.setExpanded(true);
  const rendered = plain(component).split("Script output")[1];
  const cells = rendered.split("\n").flatMap(row => /│ (.*?) *│/.exec(row)?.slice(1) ?? []);
  assert.equal(cells.join("\n"), '{\n  "id": 9007199254740993,\n  "id": -0,\n  "escaped": "a\\u007Cb",\n  "nested": [\n    {},\n    [\n      1e+03\n    ]\n  ]\n}');
  assert.equal(JSON.stringify(result), snapshot, "model-facing result must stay byte-identical");
  component.setExpanded(false);
  assert.deepEqual(component.render(100), collapsed, "expanding must not alter the collapsed view");
});

test("the captions on formatted code say so in dim, after an unchanged name", () => {
  const run = { calls: [{ ...calls[3], args: { command: "echo one; echo two" } }], incomplete: false };
  const component = view(run, fixture.root);
  component.updateArgs({ code: "const answer={value:42};text(answer);" });
  const rows = component.render(100).join("\n");
  const word = theme.fg("dim", "formatted");
  assert.ok(rows.includes(`${theme.fg("muted", "JavaScript")} ${word}`), JSON.stringify(rows));
  assert.ok(rows.includes(`${theme.bold("Bash")} ${word}`), JSON.stringify(rows));
  assert.doesNotMatch(stripVTControlCharacters(rows), /preview/);
});

test("pending, failed and unsupported inputs retain their ordinary expanded displays", () => {
  const raw = '{"not":"formatted","id":1}';
  const command = "echo one; echo two";
  const code = "const answer={value:42};text(answer);";
  const result = { ...fixture.root, content: [{ type: "text" as const, text: raw }] };
  const run = { calls: [{ ...calls[3], args: { command } }], incomplete: false };
  for (const [isPartial, isError] of [[true, false], [false, true]]) {
    const initial = { ...result, isError };
    const component = view(run, initial);
    component.updateArgs({ code });
    component.updateResult(initial, isPartial);
    const rows = plain(component);
    assert.doesNotMatch(rows, /JavaScript formatted|Bash formatted/);
    for (const text of [raw, command, code]) assert.ok(rows.includes(text), `expected original ${text}`);
  }

  const broken = 'text({answer:';
  const shell = 'printf "%s';
  const invalidJson = '{"not":"formatted",';
  const malformed = view({ ...run, calls: [{ ...calls[3], args: { command: shell } }] }, {
    ...result, content: [{ type: "text", text: invalidJson }],
  });
  malformed.updateArgs({ code: broken });
  const rows = plain(malformed);
  assert.doesNotMatch(rows, /JavaScript formatted|Bash formatted/);
  for (const text of [broken, shell, invalidJson]) assert.ok(rows.includes(text), `expected malformed source ${text}`);
});

test("expanded Script output retains untrusted, oversized, deeply nested and incomplete content", () => {
  for (const text of [
    '\x1b[31m{"not":"formatted","id":1}',
    '{"not":"formatted","oversized":"' + "x".repeat(16 * 1024) + '"}',
    '{"not":"formatted","deep":' + "[".repeat(33) + "0" + "]".repeat(33) + "}",
    '==> text 1/3 <==\n{"not":"formatted","id":1}\n==> text 2/3 <==\nhello',
    'plain log line\n{"not":"formatted","id":1}',
  ]) {
    const result = { ...fixture.root, content: [{ type: "text" as const, text }] };
    assert.match(plain(view({ calls: [], incomplete: false }, result)), /"not":"formatted"/);
  }
  const result = { ...fixture.root, content: [{ type: "text" as const, text: '{"not":"formatted","id":1}' }],
    details: { calls: [], fullOutputPath: "/tmp/full-output.txt" } };
  assert.match(plain(view({ calls: [], incomplete: false }, result)), /"not":"formatted"/);
});

test("script JSON remains un-attributed even when it resembles a file result", () => {
  const result = { ...fixture.root, content: [{ type: "text" as const, text: '{"path":"fixture.ts","content":"invented"}' }] };
  const output = plain(view({ calls: [calls[0]], incomplete: false }, result));
  const [children, scriptOutput] = output.split("Script output");
  assert.doesNotMatch(children, /invented/, "printed metadata must not redirect an actual child result");
  assert.match(scriptOutput, /"content": "invented"/);
});

test("collapsed truncated script output keeps the complete-output path visible", () => {
  const result = { ...fixture.root, content: [{ type: "text" as const, text: Array.from({ length: 30 }, (_, index) => `row ${index}`).join("\n") }], details: { calls: [], fullOutputPath: "/tmp/complete-script-output.txt" } };
  const output = plain(view({ calls: [], incomplete: false }, result, false));
  assert.match(output, /Full output: \/tmp\/complete-script-output.txt/, "the bounded preview must not hide the producer's recovery path");
});

test("numbered JSON script items receive syntax colors without tool attribution", () => {
  const output = '==> text 1/2 <==\n{"ready":true,"count":2}\n==> text 2/2 <==\nhello';
  const result = { ...fixture.root, content: [{ type: "text" as const, text: output }] };
  const rows = view({ calls: [], incomplete: false }, result).render(100);
  const json = rows.find(row => stripVTControlCharacters(row).includes('"ready": true'))!;
  assert.ok(new Set(json.match(/\x1b\[38;[\d;]*m/g)).size >= 3, "JSON item keys and values must have syntax colors");
  assert.match(stripVTControlCharacters(rows.join("\n")), /Script output[\s\S]*==> text 1\/2 <==[\s\S]*==> text 2\/2 <==[\s\S]*hello/);
});

test("read line numbers honor the range independently of the output budget", () => {
  for (const outputSizeLimitKb of [8, "unlimited"]) {
    const run: CapturedRun = { calls: [{ ...calls[0], args: { ...calls[0].args, offset: 50, outputSizeLimitKb } }], incomplete: false };
    assert.match(plain(view(run)), /50\s+│ export const value = 42;/, "numeric and unlimited budgets must retain the selected first line");
  }
});

test("self-rendered source and results reserve the configured output padding", () => {
  for (const padding of [1, 3]) {
    for (const run of [{ calls, incomplete: false }, undefined]) {
      const component = view(run);
      component.setOutputPad(padding);
      const rows = component.render(82).map(stripVTControlCharacters).filter(row => row.trim());
      assert.ok(rows.every(row => row.startsWith(" ".repeat(padding))), `source or result ignored left padding ${padding}`);
      assert.ok(rows.every(row => visibleWidth(row.trimEnd()) <= 82 - padding), `source or result consumed right padding ${padding}`);
      assert.ok(rows.some(row => row.includes("Code Mode")), "source must remain present");
      assert.ok(rows.some(row => row.includes('"originalLines"')), "result must remain present");
    }
  }
});

test("the saved script output with no nested calls looks exactly like the live output", () => {
  const result = { ...fixture.root, details: { calls: [] } };
  assert.deepEqual(view(undefined, result).render(100), view({ calls: [], incomplete: false }, result).render(100));
});

test("missing capture keeps saved nested summaries, not unsaved child output", () => {
  const result = {
    ...fixture.root,
    details: { calls: [
      { id: "1", name: "read", args: '{"path":"fixture.ts"}', durationMs: 4, status: "ok" },
      { id: "2", name: "bash", args: '{"command":"printf too long...', durationMs: 17, status: "error", error: "failed\x1b[2J\nwith details", cost: 0.005 },
    ] },
  };
  const snapshot = JSON.stringify(result);
  const rows = view(undefined, result).render(100).join("\n");
  const output = stripVTControlCharacters(rows);
  assert.match(output, /Nested tools · 2 calls · 1 failed[\s\S]*✓ read \{"path":"fixture.ts"\} 4ms/);
  assert.match(output, /✗ bash \{"command":"printf too long\.\.\. 17ms \$0\.0050\s+failed\s+with details/);
  assert.match(output, /Script output[\s\S]*"originalLines": 2,[\s\S]*"exitCode": 0/);
  assert.doesNotMatch(output, /Bash formatted|export const value = 42;|· no output/);
  assert.ok(!rows.includes("\x1b[2J"), "saved summary text must not carry terminal instructions");
  assert.equal(JSON.stringify(result), snapshot, "saved arguments and results must not be rewritten");
});
