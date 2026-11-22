import { highlightCode, keyHint, truncateToVisualLines, type BashToolDetails, type Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import { highlight } from "cli-highlight";
import type { CapturedCall } from "../contract.ts";
import { box, displayText, isJson, Lines, textOutput } from "./layout.ts";

// Adapted from Gilad's MIT-licensed pi-pretty-bash; the POC has no independent timers.

/** Apply the selected old Bash token palette.
 * @example bashColors('printf "$HOME"', theme) // Built-ins use syntaxFunction, not syntaxType.
 */
function bashColors(command: string, theme: Theme): string {
  const colors = {
    attr: "syntaxVariable", built_in: "syntaxFunction", comment: "syntaxComment",
    function: "syntaxFunction", keyword: "syntaxKeyword", literal: "syntaxNumber",
    meta: "muted", number: "syntaxNumber", operator: "syntaxOperator",
    params: "syntaxVariable", property: "syntaxVariable", punctuation: "syntaxPunctuation",
    string: "syntaxString", subst: "syntaxOperator", symbol: "syntaxVariable",
    title: "syntaxFunction", type: "syntaxType", variable: "syntaxVariable",
  } as const;
  const formatters = Object.fromEntries(Object.entries(colors).map(([scope, token]) => [scope, (text: string) => theme.fg(token, text)]));
  return highlight(command, { language: "bash", ignoreIllegals: true, theme: { ...formatters, default: (text: string) => text } });
}

/** Draw a complete command, using numbered boxes for multiline input.
 * @example commandRows('printf hi', 80, theme, false) // A syntax-colored short command header.
 */
function commandRows(command: string, width: number, theme: Theme, running: boolean): string[] {
  const sourceLines = command.split("\n");
  const prefix = `${theme.fg(running ? "warning" : "accent", "● ")}${theme.bold("Bash ")}`;
  const first = bashColors(sourceLines[0].trim() || "…", theme);
  const header = `${prefix}${first}`;
  if (sourceLines.length === 1 && visibleWidth(header) <= width) return [header];
  const numberWidth = sourceLines.length > 1 ? Math.max(2, String(sourceLines.length).length) : 0;
  const codeWidth = Math.max(1, width - 4 - (numberWidth ? numberWidth + 1 : 0));
  const rows = bashColors(command, theme).split("\n").flatMap((line, index) => wrapTextWithAnsi(line || " ", codeWidth).map((segment, segmentIndex) => {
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

export function renderBash(call: CapturedCall, theme: Theme, expanded: boolean): Component {
  const command = displayText(String(call.args.command ?? ""));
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
