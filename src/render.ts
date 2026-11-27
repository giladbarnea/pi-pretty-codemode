import { highlightCode, type CodemodeToolDetails, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Box, Text, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { CreateCodemodeRenderers } from "./contract.ts";
import { renderChild } from "./renderers/children.ts";
import { commandMemo, displayColors, type CommandMemo } from "./renderers/bash.ts";
import { intentFromCode } from "./intent.ts";
import { box, displayText, KeptLines, Lines, styledOutput, textOutput, type RowMemo } from "./renderers/layout.ts";
import { javascriptPreview } from "./renderers/code-preview.ts";
import { jsonPreview, memoizedPreview } from "./renderers/preview.ts";

const SCRIPT_HEADER = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/;
type RenderState = {
  nativeResult?: ReturnType<NonNullable<ToolRenderers["renderResult"]>>;
  startedAt?: number;
  commands?: CommandMemo["entries"];
  scriptOutput?: typeof jsonPreview;
  javascript?: typeof javascriptPreview;
  javascriptRows?: RowMemo;
  javascriptColors?: { source: string; colors: string; lines: readonly string[] };
};

/** The JavaScript preview as displayed: formatted, then sanitized like the original source.
 * @example displayedJavascript("text({a:1})") === 'text({ a: 1 });'
 */
function displayedJavascript(source: string): string {
  return displayText(javascriptPreview(source).replace(/\r/g, "")).trimEnd();
}

/** Apply the public self-renderer padding contract to both root surfaces.
 * @example padded(component, 1) // One terminal column on each side.
 */
function padded(component: Component, outputPad: number): Component {
  const container = new Box(outputPad, 0);
  container.addChild(component);
  return container;
}

export const createCodemodeRenderers: CreateCodemodeRenderers = (getRun, original, highlightBash, previews) => ({
  ...original,
  renderShell: "self",
  renderCall(args, theme, context) {
    const source = (args as { code?: unknown } | undefined)?.code;
    const code = typeof source === "string" ? displayText(source.replace(/\r/g, "")).trimEnd() : "";
    const state = context.state as RenderState;
    if (context.executionStarted) state.startedAt ??= Date.now();
    const intent = intentFromCode(code, context.argsComplete);
    if (!context.expanded && intent) {
      return padded(new Text(`${theme.fg("toolTitle", theme.bold("Code Mode"))} ${theme.fg("accent", intent)}`, 0, 0), context.outputPad);
    }
    // Asked last, so only a row that shows a preview is kept for a redraw when its call leaves the newest 256.
    const formatted = typeof source === "string" && context.expanded && context.argsComplete && !context.isPartial && !context.isError
      && previews.includes(context.toolCallId, state, context.invalidate)
      ? (state.javascript ??= memoizedPreview(displayedJavascript))(source)
      : code;
    const caption = formatted === code ? "JavaScript" : "JavaScript preview";
    const sourceBox = (highlighted: readonly string[]): Component => padded(new Lines(width => {
      const rows = highlighted.flatMap(line => wrapTextWithAnsi(line || " ", Math.max(1, width - 4)));
      const shown = context.expanded ? rows : rows.slice(0, 8);
      const remaining = rows.length - shown.length;
      const hint = remaining ? wrapTextWithAnsi(theme.fg("muted", `… ${remaining} more source rows · expand to view`), Math.max(1, width - 4)) : [];
      return [theme.fg("toolTitle", theme.bold("Code Mode")), ...box([...shown, ...hint], width, theme, theme.fg("muted", caption))];
    }), context.outputPad);
    if (formatted === code) return sourceBox(highlightCode(formatted, "javascript"));
    // Pi redraws every past call on each invalidation; a finished preview only changes with colors, padding or width.
    // Highlighting is kept separately, so a resize only wraps the preview again.
    const colors = displayColors(theme);
    const highlighted = (): readonly string[] => {
      const kept = state.javascriptColors;
      if (kept?.source === formatted && kept.colors === colors) return kept.lines;
      state.javascriptColors = { source: formatted, colors, lines: highlightCode(formatted, "javascript") };
      return state.javascriptColors.lines;
    };
    return new KeptLines(state.javascriptRows ??= {}, [formatted, context.outputPad, colors], width => [...sourceBox(highlighted()).render(width)]);
  },
  renderResult(result, options, theme, context) {
    const run = getRun(context.toolCallId);
    const source = (context.args as { code?: unknown } | undefined)?.code;
    const intent = intentFromCode(typeof source === "string" ? source : "", context.argsComplete);
    if (!options.expanded && !context.isError && intent) {
      const details = result.details as CodemodeToolDetails | undefined;
      const calls = details?.calls ?? run?.calls ?? [];
      const counts = new Map<string, number>();
      for (const call of calls) counts.set(call.status, (counts.get(call.status) ?? 0) + 1);
      const startedAt = (context.state as RenderState).startedAt;
      const timing = options.isPartial
        ? startedAt === undefined ? "running" : `running ${Math.round((Date.now() - startedAt) / 1000)}s`
        : context.durationMs === undefined ? "done" : `took ${(context.durationMs / 1000).toFixed(1)}s`;
      const summary = [`${calls.length} tool calls`, ...Array.from(counts, ([status, count]) => `${count} ${status}`), timing].join(" · ");
      const text = details?.fullOutputPath ? `${summary}\nFull output: ${details.fullOutputPath}` : summary;
      return padded(new Text(theme.fg("muted", displayText(text)), 0, 0), context.outputPad);
    }
    if (!run && original.renderResult) {
      const state = context.state as RenderState;
      state.commands = undefined;
      state.scriptOutput = undefined;
      const component = original.renderResult(result, options, theme, { ...context, lastComponent: state.nativeResult });
      state.nativeResult = component;
      return padded(component, context.outputPad);
    }
    const calls = run?.calls ?? [];
    const completed = options.expanded && !options.isPartial && !context.isError;
    const state = context.state as RenderState;
    const commands = commandMemo(state.commands ??= new Map(), theme, highlightBash, completed);
    const children = calls.map(call => renderChild(call, theme, options.expanded, commands));
    const [first, ...rest] = result.content;
    const content = first?.type === "text" && SCRIPT_HEADER.test(first.text) ? rest : result.content;
    const sourceOutput = textOutput({ ...result, content });
    const output = displayText(sourceOutput.replace(/\r/g, "")).trimEnd();
    const fullOutputPath = (result.details as CodemodeToolDetails | undefined)?.fullOutputPath;
    const preview = completed && !fullOutputPath
      ? (state.scriptOutput ??= memoizedPreview(jsonPreview))(sourceOutput)
      : undefined;
    const styled = preview
      ? preview.map((part, index) => {
        const text = displayText(part.text.replace(/\r/g, ""));
        return part.json ? highlightCode(text, "json").join("\n") : styledOutput(index === preview.length - 1 ? text.trimEnd() : text, theme);
      }).join("\n")
      : styledOutput(output, theme, context.isError);
    const failures = calls.filter(call => call.status === "error").length;
    const summary = `${calls.length} call${calls.length === 1 ? "" : "s"}${failures ? ` · ${failures} failed` : ""}`;
    return padded(new Lines(width => {
      const rows: string[] = ["", theme.fg("muted", theme.bold(`Nested tools · ${summary}`))];
      for (const child of children) rows.push("", ...child.render(width));
      if (run?.incomplete) rows.push(...wrapTextWithAnsi(theme.fg("warning", "Nested call capture is incomplete or truncated"), width));
      rows.push("", theme.fg("muted", theme.bold("Script output")));
      const innerWidth = Math.max(1, width - 4);
      const outputRows = styled.split("\n").flatMap(line => wrapTextWithAnsi(line || " ", innerWidth));
      const shown = options.expanded ? outputRows : outputRows.slice(0, 10);
      const remaining = outputRows.length - shown.length;
      const hint = remaining ? wrapTextWithAnsi(theme.fg("muted", `… ${remaining} more rows · expand to view`), innerWidth) : [];
      rows.push(...(output ? box([...shown, ...hint], width, theme) : [theme.fg("muted", options.isPartial ? "waiting for script output" : "no text output")]));
      if (fullOutputPath) rows.push(...wrapTextWithAnsi(theme.fg("muted", `Full output: ${displayText(fullOutputPath)}`), width));
      if (context.durationMs !== undefined) rows.push(theme.fg("muted", `Took ${(context.durationMs / 1000).toFixed(1)}s`));
      return rows;
    }), context.outputPad);
  },
});
