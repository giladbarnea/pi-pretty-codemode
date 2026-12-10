import { ToolExecutionComponent, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi, type Component, type TUI } from "@earendil-works/pi-tui";
import type { CapturedCall, CapturedRun } from "../contract.ts";

/** The channel on Pi's shared event bus where the extension that registered a tool answers with that tool's definition. */
export const RENDERERS_CHANNEL = "pi-tool-renderers:lookup";
export type RenderersRequest = { toolName: string; renderers?: ToolRenderers };

/** Toggles keep the owner's one-line collapsed header above its expanded body and faint rule. */
const TOGGLES = new Set(["context_outline", "context_read", "edit_context", "context_meter"]);
const CLOCK_SENSITIVE = new Set(["team_status", "team_list", "team_log"]);

type Header = { width: number; line: string; expandedLineCount: number };
type OwnedRow = {
  component?: ToolExecutionComponent;
  result?: unknown;
  expanded?: boolean;
  quiet: boolean;
  failed: boolean;
  colors?: Theme["colors"];
  now?: number;
  header?: Header;
};
type OwnedRows = Map<string, OwnedRow>;
type Draw = { rows: OwnedRows; colors: Theme["colors"]; now: number; invalidate: () => void; cwd: string };
const rowsByCapture = new WeakMap<CapturedRun, WeakMap<object, OwnedRows>>();

/** A transcript row reuses its owned components, but only while the capture still exists. */
export function ownedRows(run: CapturedRun, state: object): OwnedRows {
  const byRow = rowsByCapture.get(run) ?? new WeakMap<object, OwnedRows>();
  rowsByCapture.set(run, byRow);
  const rows = byRow.get(state) ?? new Map<string, OwnedRow>();
  byRow.set(state, rows);
  return rows;
}

/** The owner's renderers, marking the row fallen back when one throws; Pi would otherwise swallow the throw and draw its own fallback. */
function guarded(renderers: ToolRenderers, row: OwnedRow): ToolRenderers {
  const guard = <Arguments extends unknown[]>(render: ((...args: Arguments) => Component) | undefined) => render && ((...args: Arguments): Component => {
    try {
      return render(...args);
    } catch (error) {
      row.failed = true;
      throw error;
    }
  });
  return { ...renderers, renderCall: guard(renderers.renderCall), renderResult: guard(renderers.renderResult) };
}

/** One captured call through Pi's own tool row with its owner's renderers, kept per key so redraws reuse it.
 * Undefined for a call the owner cannot draw truthfully (cancelled, or finished without a captured result) and for a row that fell back. */
function ownedChild(call: CapturedCall, renderers: ToolRenderers, expanded: boolean, { rows, colors, now, invalidate, cwd }: Draw, key: string): OwnedRow | undefined {
  if (call.status === "cancelled" || (call.status !== "running" && !call.result)) return undefined;
  const clock = CLOCK_SENSITIVE.has(call.toolName) ? now : undefined;
  let row = rows.get(key);
  if (!row) {
    const created: OwnedRow = { quiet: true, failed: false, colors, now: clock };
    // Pi's setters ask for a repaint; forward only the owner's later requests or the row would invalidate itself while drawing.
    const ui = { requestRender: () => {
      created.header = undefined;
      if (!created.quiet) invalidate();
    } } as unknown as TUI;
    rows.set(key, created);
    created.component = new ToolExecutionComponent(call.toolName, call.toolCallId, call.args, { showImages: false, outputPad: 0 }, guarded(renderers, created), ui, cwd);
    created.component.setArgsComplete();
    created.component.markExecutionStarted();
    row = created;
  }
  if (row.failed) return undefined;
  row.quiet = true;
  if (row.colors !== colors || row.now !== clock) {
    row.colors = colors;
    row.now = clock;
    row.header = undefined;
    row.component!.invalidate();
  }
  if (call.result && row.result !== call.result) {
    row.header = undefined;
    row.component!.updateResult({ ...call.result, isError: call.status === "error", durationMs: call.durationMs }, call.status === "running");
    row.result = call.result;
  }
  if (row.expanded !== expanded) {
    row.component!.setExpanded(expanded);
    row.expanded = expanded;
  }
  row.quiet = false;
  return row.failed ? undefined : row;
}

function collapsedHeader(row: OwnedRow, width: number, expandedLines: readonly string[]): Header {
  if (row.header?.width === width) return row.header;
  const line = row.component!.render(width).find(line => line.trim()) ?? "";
  // Only a clipped header needs a second width: bound the unwrapped text by the rows it already fits into.
  const full = line && line !== expandedLines[1]
    ? row.component!.render((width + 1) * expandedLines.length).find(line => line.trim()) ?? ""
    : line;
  return row.header = { width, line, expandedLineCount: full === line ? 1 : wrapTextWithAnsi(full, width).length };
}

/** Draw the owner's rows, clipping toggle headers while keeping the expanded body. A throwing owner falls back once. */
export function ownedLines(call: CapturedCall, renderers: ToolRenderers, expanded: boolean, draw: Draw, width: number): readonly string[] | undefined {
  if (renderers.renderShell !== "self") return undefined;
  try {
    const lines = ownedChild(call, renderers, expanded, draw, call.toolCallId)?.component?.render(width);
    if (!lines || !TOGGLES.has(call.toolName)) return lines;
    if (!expanded) return ["", lines.find(line => line.trim()) ?? ""];
    if (lines.length <= 2) return lines;
    const headerRow = ownedChild(call, renderers, false, draw, `${call.toolCallId}#header`);
    if (!headerRow) throw new Error("Owned toggle header renderer failed");
    const header = collapsedHeader(headerRow, width, lines);
    if (!header.line || header.line === lines[1]) return lines;
    return ["", header.line, ...lines.slice(1 + header.expandedLineCount)];
  } catch {
    draw.rows.set(call.toolCallId, { quiet: false, failed: true });
    return undefined;
  }
}
