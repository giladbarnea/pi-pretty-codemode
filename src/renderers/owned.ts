import { stripVTControlCharacters } from "node:util";
import { ToolExecutionComponent, type Theme, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import type { CapturedCall } from "../contract.ts";

/** The channel on Pi's shared event bus where the extension that registered a tool answers with that tool's definition. */
export const RENDERERS_CHANNEL = "pi-tool-renderers:lookup";
export type RenderersRequest = { toolName: string; renderers?: ToolRenderers };

/** Tools drawn as a toggle: the owner's one-line header, and when expanded its body under a faint rule (Gilad, Dec 9). */
const TOGGLES = new Set(["context_outline", "context_read", "edit_context", "context_meter"]);
const INDENT = 2;
/** Wide enough that an owner's header is never clipped, so its text tells how many body rows its wrapped copy spans. */
const UNCLIPPED = 1000;

type OwnedRow = { component?: ToolExecutionComponent; result?: unknown; expanded?: boolean; quiet: boolean; failed: boolean };
/** Owned rows of one Code Mode row, per nested call (and per toggle header), kept in that row's renderer state. */
export type OwnedRows = Map<string, OwnedRow>;
type Draw = { rows: OwnedRows; invalidate: () => void; cwd: string; theme: Theme };

/** How many leading rows of an expanded render carry the header's text, counted without styling, spaces or a trailing "…".
 * The owner draws its header first in both states; a narrower form of the header (Context Meter's) still spans the rows its text fills.
 * @example headerRowCount("● Edit Context · dry run · 6 entries…", ["● Edit Context · dry run ·", "6 entries changed", "change  count"]) === 2
 * @example headerRowCount("● Context Meter  2% used", ["● Context Meter ━━━━  2% used · 267k left"]) === 1
 */
export function headerRowCount(header: string, rows: readonly string[]): number {
  const visible = (text: string): string => stripVTControlCharacters(text).replace(/…\s*$/, "").replace(/\s/g, "");
  const target = visible(header).length;
  let covered = 0;
  let count = 0;
  while (count < rows.length && covered < target) covered += visible(rows[count++]!).length;
  return count;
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
function ownedChild(call: CapturedCall, renderers: ToolRenderers, expanded: boolean, draw: Draw, key: string): ToolExecutionComponent | undefined {
  if (call.status === "cancelled" || (call.status !== "running" && !call.result)) return undefined;
  let row = draw.rows.get(key);
  if (!row) {
    const created: OwnedRow = { quiet: true, failed: false };
    // Pi's tool row asks for a repaint from its own setters; forward only the owner's later requests (timers, partial results),
    // or every first draw would invalidate the Code Mode row it is drawing.
    const ui = { requestRender: () => { if (!created.quiet) draw.invalidate(); } } as unknown as TUI;
    draw.rows.set(key, created);
    created.component = new ToolExecutionComponent(call.toolName, call.toolCallId, call.args, { showImages: false, outputPad: 0 }, guarded(renderers, created), ui, draw.cwd);
    created.component.setArgsComplete();
    created.component.markExecutionStarted();
    row = created;
  }
  if (row.failed) return undefined;
  row.quiet = true;
  if (call.result && row.result !== call.result) {
    row.component!.updateResult({ ...call.result, isError: call.status === "error", durationMs: call.durationMs }, call.status === "running");
    row.result = call.result;
  }
  if (row.expanded !== expanded) {
    row.component!.setExpanded(expanded);
    row.expanded = expanded;
  }
  row.quiet = false;
  return row.failed ? undefined : row.component;
}

/** A nested call's rows drawn by its owner: Team rows as their direct rows, toggles as the header and, expanded, the body behind a faint rule.
 * Undefined when the call keeps today's row; a throwing owner falls back once and is not retried. Never throws. */
export function ownedLines(call: CapturedCall, renderers: ToolRenderers, expanded: boolean, draw: Draw, width: number): string[] | undefined {
  if (renderers.renderShell !== "self") return undefined;
  try {
    if (!TOGGLES.has(call.toolName)) return ownedChild(call, renderers, expanded, draw, call.toolCallId)?.render(width);
    const headerRow = ownedChild(call, renderers, false, draw, `${call.toolCallId}#header`);
    if (!headerRow) return undefined;
    const header = headerRow.render(width).find(line => line.trim()) ?? "";
    if (!expanded) return ["", header];
    // A clipped header hides how many rows its wrapped copy fills; only then is the unclipped header drawn, once, in its own row.
    const clipped = stripVTControlCharacters(header).trimEnd().endsWith("…");
    const fullHeader = clipped ? ownedChild(call, renderers, false, draw, `${call.toolCallId}#unclipped`)?.render(UNCLIPPED).find(line => line.trim()) ?? header : header;
    const bodyRow = ownedChild(call, renderers, true, draw, call.toolCallId);
    if (!bodyRow) return undefined;
    const rows = bodyRow.render(Math.max(1, width - INDENT));
    const first = rows.findIndex(line => line.trim());
    const content = first === -1 ? [] : rows.slice(first);
    const rule = draw.theme.fg("borderMuted", "│") + " ";
    return ["", header, ...content.slice(headerRowCount(fullHeader, content)).map(line => rule + line)];
  } catch {
    for (const key of [call.toolCallId, `${call.toolCallId}#header`, `${call.toolCallId}#unclipped`]) draw.rows.set(key, { quiet: false, failed: true });
    return undefined;
  }
}

/** Pi re-runs a row's renderers on invalidation (theme change, full redraw); owned rows must redraw with it, not keep old colors. */
export function refreshOwned(rows: OwnedRows | undefined): void {
  for (const row of rows?.values() ?? []) {
    if (!row.component || row.failed) continue;
    row.quiet = true;
    row.component.invalidate();
    row.quiet = false;
  }
}
