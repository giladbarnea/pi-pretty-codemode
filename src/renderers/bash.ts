import { highlightCode, keyHint, truncateToVisualLines, type BashToolDetails, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { BashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import type { CapturedCall } from "../contract.ts";
import { box, displayText, expandTabs, isJson, Lines, sanitizedText, textOutput } from "./layout.ts";

// Adapted from Gilad's MIT-licensed pi-pretty-bash; the POC has no independent timers.

// Every theme color a highlighted command can contain: the shared highlighter's syntax tokens, plus Pi's highlightCode
// colors for heredoc bodies (including its diff grammar's).
const COMMAND_COLORS = [
  "syntaxFunction", "syntaxKeyword", "syntaxType", "syntaxString", "syntaxVariable", "syntaxOperator",
  "syntaxComment", "syntaxNumber", "syntaxPunctuation", "text", "muted", "mdCodeBlock", "toolDiffAdded", "toolDiffRemoved",
] as const;
// Pi registers its eager grammars at startup and all the others in one later step (loadAllHighlightLanguages),
// so whether one deferred grammar, diff, colors this probe tells which grammar set highlighted a heredoc body.
const GRAMMAR_PROBE = "-a\n+b";

type PreparedCommand = { source: string; colors: string; highlight: BashHighlighter["highlight"]; sourceLines: string[]; highlighted: string[]; firstLineColored: string };
/** Highlighted nested commands of one Code Mode call, keyed by child tool call ID, plus what they were highlighted with. */
export type CommandMemo = { entries: Map<string, PreparedCommand>; colors: string; highlight: BashHighlighter["highlight"] };

/** Describe the current colors and grammar set, and reuse a call's entries while they and the highlighter stay the same.
 * @example commandMemo(state.commands ??= new Map(), theme, highlighter.highlight).colors // A theme and grammar fingerprint.
 */
export function commandMemo(entries: Map<string, PreparedCommand>, theme: Theme, highlight: BashHighlighter["highlight"]): CommandMemo {
  const colors = COMMAND_COLORS.map(color => theme.fg(color, "")).join("") + highlightCode(GRAMMAR_PROBE, "diff").join("\n");
  return { entries, colors, highlight };
}

/** Highlight a child's command once per input, colors and highlighter, since Pi redraws every past call on each frame.
 * @example preparedCommand(memo, "call-1", "echo hi", theme).firstLineColored // A syntax-colored "echo hi".
 */
function preparedCommand(memo: CommandMemo, toolCallId: string, source: string, theme: Theme): PreparedCommand {
  const cached = memo.entries.get(toolCallId);
  if (cached?.source === source && cached.colors === memo.colors && cached.highlight === memo.highlight) return cached;
  const sourceLines = expandTabs(source).split("\n");
  const prepared: PreparedCommand = {
    source, colors: memo.colors, highlight: memo.highlight, sourceLines,
    // The highlighter sees tabs, because only leading tabs may precede a <<- terminator.
    highlighted: expandTabs(memo.highlight(source, theme)).split("\n"),
    firstLineColored: memo.highlight(sourceLines[0].trim() || "…", theme),
  };
  memo.entries.set(toolCallId, prepared);
  return prepared;
}

/** Draw a complete command, using numbered boxes for multiline input.
 * @example commandRows(preparedCommand(memo, "call-1", "printf hi", theme), 80, theme, false) // A syntax-colored short command header.
 */
function commandRows(command: PreparedCommand, width: number, theme: Theme, running: boolean): string[] {
  const { sourceLines } = command;
  const prefix = `${theme.fg(running ? "warning" : "accent", "● ")}${theme.bold("Bash ")}`;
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
  const command = preparedCommand(commands, call.toolCallId, sanitizedText(String(call.args.command ?? "")), theme);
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
  const styled = !running && !details?.truncation?.truncated && isJson(parsed.body)
    ? highlightCode(parsed.body, "json").join("\n")
    : parsed.body.split("\n").map(line => theme.fg("toolOutput", line)).join("\n");
  return new Lines(width => {
    const header = commandRows(command, width, theme, running);
    if (!parsed.body.trim()) return [...header, `${caption}${theme.fg("muted", running ? " · waiting for output" : " · no output")}`];
    const innerWidth = Math.max(1, width - 4);
    const { skippedCount, visualLines } = truncateToVisualLines(styled, expanded ? Infinity : 10, innerWidth);
    const hint = skippedCount ? wrapTextWithAnsi(`${theme.fg("muted", `… ${skippedCount} earlier lines · `)}${keyHint("app.tools.expand", "to expand")}`, innerWidth) : [];
    const fullPath = details?.fullOutputPath ? wrapTextWithAnsi(theme.fg("muted", `Full output: ${displayText(details.fullOutputPath)}`), width) : [];
    return [...header, ...box([...hint, ...visualLines], width, theme, caption), ...fullPath];
  });
}
