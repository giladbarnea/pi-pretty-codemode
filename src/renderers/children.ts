import { generateDiffString, getLanguageFromPath, highlightCode, renderDiff, type Theme } from "@earendil-works/pi-coding-agent";
import { wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";
import type { CapturedCall } from "../contract.ts";
import { renderBash, type CommandMemo } from "./bash.ts";
import { box, displayText, Lines, numberedRows, styledOutput, textOutput } from "./layout.ts";

type MutationDetails = {
  diff?: string;
  kendexDiff?: { lines: { type: string; content: string; oldNum: number | null; newNum: number | null }[] };
};
const STATUS = { running: ["…", "warning"], ok: ["✓", "success"], error: ["✗", "error"], cancelled: ["⊘", "muted"] } as const;
const LABELS: Readonly<Record<string, string>> = { read: "Read", edit: "Edit", write: "Write" };

/** Use only authoritative diff details, never the current file on disk.
 * @example mutationDiff({diff: '-1 old\n+1 new'}) === '-1 old\n+1 new'
 */
function mutationDiff(details: MutationDetails | undefined): string | undefined {
  if (typeof details?.diff === "string") return details.diff;
  return details?.kendexDiff?.lines.map(line => {
    const prefix = line.type === "del" ? "-" : line.type === "add" ? "+" : " ";
    return `${prefix}${line.type === "del" ? line.oldNum ?? "" : line.newNum ?? line.oldNum ?? ""} ${line.content}`;
  }).join("\n");
}

/** An Edit call's change from its arguments, in Pi's diff format without the line numbers, which only the result has.
 * @example requestedDiff([{ oldText: "a\nb", newText: "a\nc" }]) === "   a\n-  b\n+  c"
 */
function requestedDiff(edits: unknown): string | undefined {
  if (!Array.isArray(edits)) return undefined;
  const lines = (text: string): string => text && !text.endsWith("\n") ? `${text}\n` : text;
  // The record keeps the script's raw values; Pi turned numbers, booleans and null into this text before it edited.
  return (edits as { oldText: unknown; newText: unknown }[])
    .map(edit => generateDiffString(lines(String(edit.oldText)), lines(String(edit.newText))).diff.replace(/^([-+ ]) *\d+ /gm, "$1  "))
    .join("\n   ...\n");
}

/** Draw a child from its recorded arguments, status and, unless Pi's saved record is all there is, its actual result.
 * @example renderChild(recordedRead, theme, true) // No file reads or tool execution.
 */
export function renderChild(call: CapturedCall, theme: Theme, expanded: boolean, commands: CommandMemo): Component {
  if (call.toolName === "bash") return renderBash(call, theme, expanded, commands);
  const [icon, color] = STATUS[call.status];
  const path = displayText(typeof call.args.path === "string" ? call.args.path : "");
  const label = displayText(LABELS[call.toolName] ?? call.toolName);
  const args = path || displayText(JSON.stringify(call.args));
  const timing = call.durationMs === undefined ? "" : theme.fg("dim", ` · ${(call.durationMs / 1000).toFixed(1)}s`);
  const header = `${theme.fg(color, icon)} ${theme.fg("toolTitle", theme.bold(label))} ${theme.fg("accent", args)}${timing}`;
  const error = call.status === "error";
  const resultMissing = call.status === "ok" && !call.result;
  const written = resultMissing && call.toolName === "write";
  const output = displayText(written ? String(call.args.content) : textOutput(call.result)).trimEnd();
  const diff = resultMissing && call.toolName === "edit" ? requestedDiff(call.args.edits)
    : !error && ["edit", "write"].includes(call.toolName) ? mutationDiff(call.result?.details as MutationDetails | undefined) : undefined;
  const isSource = written || (call.toolName === "read" && !error);
  const language = getLanguageFromPath(path);
  const lines = isSource && Buffer.byteLength(output, "utf8") <= 200 * 1024
    ? highlightCode(output, language).join("\n")
    : styledOutput(output, theme, error);
  const rendered = diff === undefined ? lines : renderDiff(displayText(diff));
  const firstLine = typeof call.args.offset === "number" ? call.args.offset : 1;
  const media = call.result?.content.filter(block => block.type === "image").length ?? 0;
  return new Lines(width => {
    const headings = wrapTextWithAnsi(header, width);
    const innerWidth = Math.max(1, width - 4);
    const rows = isSource && output ? numberedRows(rendered.split("\n"), firstLine, innerWidth, theme)
      : rendered ? rendered.split("\n").flatMap(line => wrapTextWithAnsi(line || " ", innerWidth)) : [];
    const shown = expanded ? rows : rows.slice(0, 10);
    const caption = diff === undefined ? theme.fg("muted", `${output ? output.split("\n").length : 0} lines`)
      : [theme.fg("success", `+${diff.split("\n").filter(line => line.startsWith("+")).length}`), theme.fg("error", `-${diff.split("\n").filter(line => line.startsWith("-")).length}`)].join(" ");
    const remaining = rows.length - shown.length;
    const hint = remaining ? wrapTextWithAnsi(theme.fg("muted", `… ${remaining} more rows · expand to view`), innerWidth) : [];
    const empty = call.status === "running" ? "waiting for output" : call.status === "cancelled" ? "cancelled" : resultMissing ? "result not saved" : "no text output";
    const body = rows.length ? box([...shown, ...hint], width, theme, caption) : [theme.fg("muted", empty)];
    const imageNote = media ? wrapTextWithAnsi(theme.fg("muted", `${media} image result${media === 1 ? "" : "s"} · nested image preview unavailable`), width) : [];
    return [...headings, ...body, ...imageNote];
  });
}
