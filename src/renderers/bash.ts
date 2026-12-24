import { highlightCode, keyHint, truncateToVisualLines, type BashToolDetails, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { BashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import type { CapturedCall } from "../contract.ts";
import { box, displayText, expandTabs, isJson, isJsonLines, Lines, sanitizedText, textOutput } from "./layout.ts";
import { bashPreview } from "./code-preview.ts";
import { memoizedPreview } from "./preview.ts";

// Adapted from Gilad's MIT-licensed pi-pretty-bash; the POC has no independent timers.

// Every theme color highlighted code can contain: the shared highlighter's syntax tokens, plus Pi's highlightCode
// colors (including its diff grammar's), plus the borders and titles drawn around code.
const DISPLAY_COLORS = [
  "syntaxFunction", "syntaxKeyword", "syntaxType", "syntaxString", "syntaxVariable", "syntaxOperator",
  "syntaxComment", "syntaxNumber", "syntaxPunctuation", "text", "muted", "mdCodeBlock", "toolDiffAdded", "toolDiffRemoved",
  "borderMuted", "toolTitle", "dim",
] as const;
// Pi registers its eager grammars at startup and all the others in one later step (loadAllHighlightLanguages),
// so whether one deferred grammar, diff, colors this probe tells which grammar set highlighted the code.
const GRAMMAR_PROBE = "-a\n+b";

/** Fingerprint the current colors and grammar set, since renderers cannot tell a theme change from any other redraw.
 * @example displayColors(theme) === displayColors(theme)
 */
export function displayColors(theme: Theme): string {
  return DISPLAY_COLORS.map(color => theme.fg(color, "")).join("") + highlightCode(GRAMMAR_PROBE, "diff").join("\n");
}

type PreparedCommand = { source: string; colors: string; highlight: BashHighlighter["highlight"]; sourceLines: string[]; highlighted: string[]; firstLineColored: string };
type CommandEntry = { preview?: typeof bashPreview; visual?: PreparedCommand; jsonLines?: { body: string; colors: string; styled?: string } };
/** One Code Mode call's prepared nested command displays, keyed by child tool call ID. */
export type CommandMemo = { entries: Map<string, CommandEntry>; colors: string; highlight: BashHighlighter["highlight"]; showPreviews: boolean };

/** Describe the current colors and grammar set, and reuse a call's entries while they and the highlighter stay the same.
 * @example commandMemo(new Map(), theme, highlighter.highlight, false).colors // A theme and grammar fingerprint.
 */
export function commandMemo(entries: CommandMemo["entries"], theme: Theme, highlight: BashHighlighter["highlight"], showPreviews: boolean): CommandMemo {
  return { entries, colors: displayColors(theme), highlight, showPreviews };
}

/** Highlight a child's command once per input, colors and highlighter, since Pi redraws every past call on each frame.
 * @example preparedCommand(memo, {}, "echo hi", theme).firstLineColored // A syntax-colored "echo hi".
 */
function preparedCommand(memo: CommandMemo, entry: CommandEntry, source: string, theme: Theme): PreparedCommand {
  const cached = entry.visual;
  if (cached?.source === source && cached.colors === memo.colors && cached.highlight === memo.highlight) return cached;
  const sourceLines = expandTabs(source).split("\n");
  const prepared: PreparedCommand = {
    source, colors: memo.colors, highlight: memo.highlight, sourceLines,
    // The highlighter sees tabs, because only leading tabs may precede a <<- terminator.
    highlighted: expandTabs(memo.highlight(source, theme)).split("\n"),
    firstLineColored: memo.highlight(sourceLines[0].trim() || "…", theme),
  };
  entry.visual = prepared;
  return prepared;
}

/** Color each line of a JSON Lines result on its own, as written, once per body and colors, since Pi redraws every past call
 * on each frame; undefined for any other body.
 * @example styledJsonLines({}, '{"id":1}\n{"id":2}', memo.colors) // Two JSON-colored lines.
 */
function styledJsonLines(entry: CommandEntry, body: string, colors: string): string | undefined {
  if (entry.jsonLines?.body !== body || entry.jsonLines.colors !== colors) {
    entry.jsonLines = { body, colors, styled: isJsonLines(body) ? body.split("\n").map(line => highlightCode(line, "json").join("\n")).join("\n") : undefined };
  }
  return entry.jsonLines.styled;
}

/** Draw a complete command, using numbered boxes for multiline input.
 * @example commandRows(command, 80, theme, false, false) // A syntax-colored short command header.
 */
function commandRows(command: PreparedCommand, width: number, theme: Theme, running: boolean, preview: boolean): string[] {
  const { sourceLines } = command;
  const prefix = `${theme.fg(running ? "warning" : "accent", "● ")}${theme.bold("Bash")} ${preview ? `${theme.fg("dim", "formatted")} ` : ""}`;
  const header = `${prefix}${command.firstLineColored}`;
  if (sourceLines.length === 1 && visibleWidth(header) <= width) return [header];
  const numberWidth = sourceLines.length > 1 ? Math.max(2, String(sourceLines.length).length) : 0;
  const codeWidth = Math.max(1, width - 4 - (numberWidth ? numberWidth + 1 : 0));
  const rows = command.highlighted.flatMap((line, index) => wrapTextWithAnsi(line || " ", codeWidth).map((segment, segmentIndex) => {
    const number = segmentIndex === 0 ? theme.fg("muted", String(index + 1).padStart(numberWidth)) : " ".repeat(numberWidth);
    return numberWidth ? `${number} ${segment}` : segment;
  }));
  return [prefix.trimEnd(), ...box(rows, width, theme)];
}

/** Interpret a producer exit footer only for failed calls.
 * @example parseOutput('Command exited with code 99', 'ok').body === 'Command exited with code 99'
 */
function parseOutput(output: string, status: CapturedCall["status"]): { body: string; caption: string } {
  const body = displayText(output).trimEnd();
  if (status === "running") return { body, caption: "running" };
  if (status === "cancelled") return { body, caption: "⊘ cancelled" };
  if (status === "ok") return { body, caption: "✓" };
  const match = /(?:^|\n)(Command exited with code (\d+)|Command aborted|Command timed out after (\d+) seconds(?:\. [^\n]*)?)\s*$/.exec(body);
  if (!match) return { body, caption: "✗ failed" };
  const caption = match[2] ? `✗ exit ${match[2]}` : match[3] ? `✗ timeout ${match[3]}s` : "✗ aborted";
  return { body: body.slice(0, match.index).trimEnd(), caption };
}

export function renderBash(call: CapturedCall, theme: Theme, expanded: boolean, commands: CommandMemo): Component {
  const source = call.args.command;
  const raw = sanitizedText(String(source ?? ""));
  let entry = commands.entries.get(call.toolCallId);
  if (!entry) commands.entries.set(call.toolCallId, entry = {});
  const formatted = commands.showPreviews && call.status === "ok" && typeof source === "string"
    ? (entry.preview ??= memoizedPreview(bashPreview))(source)
    : source;
  const displayed = formatted !== source && typeof formatted === "string"
    ? sanitizedText(formatted).replace(/\n$/, "")
    : raw;
  const command = preparedCommand(commands, entry, displayed === raw.replace(/\n$/, "") ? raw : displayed, theme);
  const details = call.result?.details as BashToolDetails | undefined;
  const parsed = parseOutput(textOutput(call.result), call.status);
  if (details?.truncation?.truncated) parsed.body = parsed.body.replace(/\n*\[Showing [^\]]*\]\s*$/, "");
  const running = call.status === "running";
  const color = running ? "warning" : call.status === "error" ? "error" : call.status === "cancelled" ? "muted" : "success";
  const count = parsed.body ? parsed.body.split("\n").length : 0;
  const caption = [
    theme.fg(color, parsed.caption),
    ...(call.durationMs === undefined ? [] : [theme.fg("muted", `${(call.durationMs / 1000).toFixed(1)}s`)]),
    ...(count ? [theme.fg("muted", `${count} line${count === 1 ? "" : "s"}`)] : []),
    ...(details?.truncation?.truncated ? [theme.fg("warning", "truncated")] : []),
  ].join(theme.fg("dim", " · "));
  const highlightable = !running && !details?.truncation?.truncated;
  const highlighted = highlightable && isJson(parsed.body);
  const jsonLines = highlightable && !highlighted ? styledJsonLines(entry, parsed.body, commands.colors) : undefined;
  const styled = highlighted
    ? highlightCode(parsed.body, "json").join("\n")
    : jsonLines ?? parsed.body.split("\n").map(line => theme.fg("toolOutput", line)).join("\n");
  return new Lines(width => {
    const header = commandRows(command, width, theme, running, command.source !== raw);
    if (!parsed.body.trim()) return [...header, `${caption}${theme.fg("muted", running ? " · waiting for output" : call.result || call.status !== "ok" ? " · no output" : " · output not saved")}`];
    const innerWidth = Math.max(1, width - 4);
    const { skippedCount, visualLines } = truncateToVisualLines(styled, expanded ? Infinity : 10, innerWidth);
    const hint = skippedCount ? wrapTextWithAnsi(`${theme.fg("muted", `… ${skippedCount} earlier lines · `)}${keyHint("app.tools.expand", "to expand")}`, innerWidth) : [];
    const fullPath = details?.fullOutputPath ? wrapTextWithAnsi(theme.fg("muted", `Full output: ${displayText(details.fullOutputPath)}`), width) : [];
    return [...header, ...box([...hint, ...visualLines], width, theme, caption), ...fullPath];
  });
}
