import { highlightCode, type CodemodeToolDetails, type ThemeColor, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { Box, getCapabilities, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { CapturedCall, CreateCodemodeRenderers } from "./contract.ts";
import { renderChild } from "./renderers/children.ts";
import { ownedLines, ownedRows } from "./renderers/owned.ts";
import { commandMemo, displayColors, type CommandMemo } from "./renderers/bash.ts";
import { intentFromCode } from "./intent.ts";
import { box, displayText, KeptLines, Lines, styledOutput, textOutput, type RowMemo } from "./renderers/layout.ts";
import { javascriptPreview } from "./renderers/code-preview.ts";
import { jsonPreview, memoizedPreview } from "./renderers/preview.ts";
import { savedCall } from "./saved.ts";

const SCRIPT_HEADER = /^Script (completed|failed)\nWall time [\d.]+ seconds\nOutput:\n$/;
const SCRIPT_ERROR = "Script error:\n";
const SAVED_RESULT_COLORS = ["toolOutput", "dim", "success", "warning", "error"] as const;
const COUNT_COLORS: Record<CapturedCall["status"], ThemeColor> = { ok: "muted", running: "warning", cancelled: "warning", error: "error" };
/** Nested tools Pretty Codemode designs itself; every other nested call may be drawn by the extension that registered it. */
const DESIGNED_HERE = new Set(["read", "edit", "write", "bash"]);
type RenderState = {
  nativeResult?: ReturnType<NonNullable<ToolRenderers["renderResult"]>>;
  startedAt?: number;
  commands?: CommandMemo["entries"];
  scriptOutput?: typeof jsonPreview;
  savedResultRows?: RowMemo;
  javascript?: typeof javascriptPreview;
  javascriptRows?: RowMemo;
  javascriptColors?: { source: string; colors: string; lines: readonly string[] };
  errorLine?: (output: string) => string;
};

/** A failed script's first error line: the first line after Pi's last "Script error:" heading, else of the whole output.
 * @example scriptErrorLine("printed\nScript error:\nTypeError: x is undefined\n    at <eval>") === "TypeError: x is undefined"
 * @example scriptErrorLine("Operation aborted") === "Operation aborted"
 */
function scriptErrorLine(output: string): string {
  const heading = output.lastIndexOf(SCRIPT_ERROR);
  const error = heading === -1 ? output : output.slice(heading + SCRIPT_ERROR.length);
  return displayText(error).split("\n").find(line => line.trim())?.trim() ?? "failed";
}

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

export const createCodemodeRenderers: CreateCodemodeRenderers = (getRun, original, highlightBash, previews, lookupRenderers) => ({
  ...original,
  renderShell: "self",
  renderCall(args, theme, context) {
    const source = (args as { code?: unknown } | undefined)?.code;
    const code = typeof source === "string" ? displayText(source.replace(/\r/g, "")).trimEnd() : "";
    const state = context.state as RenderState;
    if (context.executionStarted) state.startedAt ??= Date.now();
    const intent = intentFromCode(code, context.argsComplete);
    if (!context.expanded && intent) {
      const bullet = theme.fg(context.isPartial ? "warning" : context.isError ? "error" : "accent", "● ");
      const header = `${theme.fg("text", theme.bold("Code Mode"))} ${theme.fg("accent", intent)}`;
      return padded(new Lines(width => wrapTextWithAnsi(header, Math.max(1, width - 2)).map((row, index) => `${index ? "  " : bullet}${row}`)), context.outputPad);
    }
    // A saved result has complete arguments even though Pi only sets argsComplete on live rows.
    const formatted = typeof source === "string" && context.expanded && !context.isPartial && !context.isError
      && previews.includes(context.toolCallId, state, context.invalidate)
      ? (state.javascript ??= memoizedPreview(displayedJavascript))(source)
      : code;
    const caption = `${theme.fg("muted", "JavaScript")}${formatted === code ? "" : ` ${theme.fg("dim", "formatted")}`}`;
    const sourceBox = (highlighted: readonly string[]): Component => padded(new Lines(width => {
      const rows = highlighted.flatMap(line => wrapTextWithAnsi(line || " ", Math.max(1, width - 4)));
      const shown = context.expanded ? rows : rows.slice(0, 8);
      const remaining = rows.length - shown.length;
      const hint = remaining ? wrapTextWithAnsi(theme.fg("muted", `… ${remaining} more source rows · expand to view`), Math.max(1, width - 4)) : [];
      return [theme.fg("toolTitle", theme.bold("Code Mode")), ...box([...shown, ...hint], width, theme, caption)];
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
    const details = result.details as CodemodeToolDetails | undefined;
    const state = context.state as RenderState;
    const source = (context.args as { code?: unknown } | undefined)?.code;
    const intent = intentFromCode(typeof source === "string" ? source : "", context.argsComplete);
    if (!options.expanded && intent) {
      const calls = details?.calls ?? run?.calls ?? [];
      const counts = new Map<CapturedCall["status"], number>();
      for (const call of calls) counts.set(call.status, (counts.get(call.status) ?? 0) + 1);
      const startedAt = state.startedAt;
      const timing = options.isPartial
        ? startedAt === undefined ? "running" : `running ${Math.round((Date.now() - startedAt) / 1000)}s`
        : context.durationMs === undefined ? "done" : `took ${(context.durationMs / 1000).toFixed(1)}s`;
      const dot = theme.fg("dim", " · ");
      // A failed script's error leads the summary line, so it survives narrow widths where that line is clipped.
      const summary = [
        ...context.isError ? [theme.fg("error", (state.errorLine ??= memoizedPreview(scriptErrorLine))(textOutput(result)))] : [],
        theme.fg("muted", `${calls.length} tool calls`),
        ...Array.from(counts, ([status, count]) => theme.fg(COUNT_COLORS[status], `${count} ${status}`)),
        theme.fg("muted", timing),
      ].join(dot);
      const fullOutput = details?.fullOutputPath ? [`  ${theme.fg("muted", `Full output: ${displayText(details.fullOutputPath)}`)}`] : [];
      return padded(new Lines(() => [`  ${summary}`, ...fullOutput]), context.outputPad);
    }
    if (!run) state.commands = undefined;
    if (!run && (!options.expanded || options.isPartial) && original.renderResult) {
      const component = original.renderResult(result, options, theme, { ...context, lastComponent: state.nativeResult });
      state.nativeResult = component;
      return padded(component, context.outputPad);
    }
    const completed = options.expanded && !options.isPartial && !context.isError;
    const newest = options.expanded && !options.isPartial && previews.includes(context.toolCallId, state, context.invalidate);
    // Looked up again on every draw: a live row's record arrives after its result, and is needed once its capture is released.
    const nestedRecord = () => newest ? previews.recorded(context.toolCallId) : undefined;
    const fullOutputPath = details?.fullOutputPath;
    // A displayed core child must still survive a resize while the old transcript is being torn down.
    let displayedCoreCalls: readonly CapturedCall[] = [];
    const draw = new Lines(width => {
      const captured = getRun(context.toolCallId);
      if (captured) displayedCoreCalls = captured.calls.filter(call => DESIGNED_HERE.has(call.toolName));
      const liveCalls = captured?.calls ?? (details?.calls === undefined && displayedCoreCalls.length ? displayedCoreCalls : undefined);
      const calls = liveCalls ?? details?.calls ?? [];
      const failures = calls.filter(call => call.status === "error").length;
      const summary = `${calls.length} call${calls.length === 1 ? "" : "s"}${failures ? ` · ${failures} failed` : ""}`;
      const rows: string[] = ["", theme.fg("muted", theme.bold(`Nested tools · ${summary}`))];
      if (liveCalls) {
        const commands = commandMemo(state.commands ??= new Map(), theme, highlightBash, completed);
        const owned = captured && { rows: ownedRows(captured, state), colors: theme.colors, now: Date.now(), invalidate: context.invalidate, cwd: context.cwd };
        for (const call of liveCalls) {
          const renderers = DESIGNED_HERE.has(call.toolName) ? undefined : lookupRenderers(call.toolName);
          rows.push(...(owned && renderers && ownedLines(call, renderers, options.expanded, owned, width)) || ["", ...renderChild(call, theme, options.expanded, commands).render(width)]);
        }
      } else {
        // Reuse Pi's saved summaries and image indicators, but not its script output or timer.
        const summarize = (summarized: CodemodeToolDetails["calls"], content: typeof result.content): void => {
          const summaries = original.renderResult?.({ content, details: { calls: summarized.map(call => ({
            ...call, name: displayText(call.name), args: displayText(call.args), error: call.error && displayText(call.error),
          })) } }, options, theme, { ...context, durationMs: undefined, state: {}, lastComponent: undefined });
          if (summaries) rows.push(...summaries.render(width));
        };
        const recorded = nestedRecord();
        const records = new Map(recorded?.calls.map(record => [record.id, record]));
        const commands = recorded && commandMemo(state.commands ??= new Map(), theme, highlightBash, completed);
        const drawn = (id: string): readonly string[] | undefined => {
          const record = records.get(id);
          const call = record && savedCall(record, context.toolCallId);
          if (!call || !commands) return undefined;
          if (DESIGNED_HERE.has(call.toolName)) return ["", ...renderChild(call, theme, true, commands).render(width)];
          const renderers = lookupRenderers(call.toolName);
          // The rows are kept with the drawn result, so the owner's component is not.
          return renderers && ownedLines({ ...call, result: call.result ?? { content: [], details: undefined } }, renderers, true,
            { rows: new Map(), colors: theme.colors, now: Date.now(), invalidate: context.invalidate, cwd: context.cwd }, width);
        };
        let summarized: CodemodeToolDetails["calls"] = [];
        for (const call of calls as CodemodeToolDetails["calls"]) {
          const lines = drawn(call.id);
          if (!lines) {
            summarized.push(call);
            continue;
          }
          if (summarized.length) summarize(summarized, []);
          summarized = [];
          rows.push(...lines);
        }
        summarize(summarized, result.content.filter(block => block.type === "image"));
      }
      const [first, ...rest] = result.content;
      const content = first?.type === "text" && SCRIPT_HEADER.test(first.text) ? rest : result.content;
      const sourceOutput = textOutput({ ...result, content });
      const output = displayText(sourceOutput.replace(/\r/g, "")).trimEnd();
      const preview = completed && !fullOutputPath
        ? (state.scriptOutput ??= memoizedPreview(jsonPreview))(sourceOutput)
        : undefined;
      const styled = preview
        ? preview.map((part, index) => {
          const text = displayText(part.text.replace(/\r/g, ""));
          return part.json ? highlightCode(text, "json").join("\n") : styledOutput(index === preview.length - 1 ? text.trimEnd() : text, theme);
        }).join("\n")
        : styledOutput(output, theme, context.isError);
      if (captured?.incomplete) rows.push(...wrapTextWithAnsi(theme.fg("warning", "Nested call capture is incomplete or truncated"), width));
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
    });
    if (run) return padded(draw, context.outputPad);
    const colors = displayColors(theme) + SAVED_RESULT_COLORS.map(color => theme.fg(color, "")).join("");
    const keys = [result.content, details, nestedRecord(), theme.colors, colors, options.expanded, options.isPartial, context.isError, context.durationMs, context.showImages, getCapabilities().images];
    return padded(new KeptLines(state.savedResultRows ??= {}, keys, width => draw.render(width)), context.outputPad);
  },
});
