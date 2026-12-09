import { stripVTControlCharacters } from "node:util";
import { highlightCode, type AgentToolResult, type Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi, type Component } from "@earendil-works/pi-tui";

export class Lines implements Component {
  private width?: number;
  private rows?: string[];

  constructor(private draw: (width: number) => string[]) {}

  invalidate(): void { this.rows = undefined; }

  render(width: number): string[] {
    if (this.rows && this.width === width) return this.rows;
    this.width = width;
    // Truncation walks every grapheme of a styled row; a row that already fits skips it.
    this.rows = this.draw(Math.max(1, width)).map(row => visibleWidth(row) <= width ? row : truncateToWidth(row, Math.max(1, width)));
    return this.rows;
  }
}

/** The last rows a renderer drew for one surface, kept in Pi's per-row renderer state. */
export type RowMemo = { keys?: readonly unknown[]; width?: number; rows?: string[] };

/** Reuse drawn rows across Pi's transcript invalidation while their keys and the width stay the same.
 * Pi invalidates every past tool row on theme changes and full redraws; the keys must name everything the rows show.
 * @example new KeptLines(state.rows ??= {}, [source, colors], width => [source]).render(80)
 */
export class KeptLines implements Component {
  constructor(private memo: RowMemo, private keys: readonly unknown[], private draw: (width: number) => string[]) {}

  invalidate(): void {}

  render(width: number): string[] {
    const memo = this.memo;
    const same = memo.rows && memo.width === width && memo.keys!.length === this.keys.length && memo.keys!.every((key, index) => key === this.keys[index]);
    if (same) return memo.rows!;
    Object.assign(memo, { keys: this.keys, width, rows: this.draw(width) });
    return memo.rows!;
  }
}

/** Remove untrusted terminal instructions before applying renderer-owned styling.
 * @example displayText('\x1b[31mhello\x1b[0m\x07') // "hello"
 */
export function displayText(text: string): string {
  return expandTabs(sanitizedText(text));
}

/** Remove untrusted terminal instructions, keeping tabs.
 * @example sanitizedText('\x1b[31m\tok\x07') // "\tok"
 */
export function sanitizedText(text: string): string {
  return stripVTControlCharacters(text).replace(/\r\n|\r/g, "\n").replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

/** @example expandTabs('\tok') // "   ok" */
export function expandTabs(text: string): string {
  return text.replace(/\t/g, "   ");
}

/** Return text blocks without changing their contents.
 * @example textOutput({content: [{type: "text", text: "hello"}], details: undefined}) === "hello"
 */
export function textOutput(result: AgentToolResult<unknown> | undefined): string {
  return result?.content.filter(block => block.type === "text").map(block => block.text).join("\n") ?? "";
}

/** Draw the same compact bordered surface used by rich Bash.
 * @example box(["hello"], 20, theme).length === 3
 */
export function box(rows: string[], width: number, theme: Theme, caption = ""): string[] {
  const border = (text: string): string => theme.fg("borderMuted", text);
  const innerWidth = Math.max(1, width - 4);
  const title = truncateToWidth(caption, Math.max(1, width - 6));
  const top = title
    ? `${border("┌─")} ${title} ${border("─".repeat(Math.max(1, width - 5 - visibleWidth(title))) + "┐")}`
    : border(`┌${"─".repeat(Math.max(1, width - 2))}┐`);
  return [
    top,
    ...rows.map(row => `${border("│")} ${row}${" ".repeat(Math.max(0, innerWidth - visibleWidth(row)))}\x1b[0m ${border("│")}`),
    border(`└${"─".repeat(Math.max(1, width - 2))}┘`),
  ];
}

/** Recognize complete JSON within the existing Bash highlighting budget.
 * @example isJson('{"ok":true}') === true
 */
export function isJson(text: string): boolean {
  if (Buffer.byteLength(text, "utf8") > 200 * 1024) return false;
  try { JSON.parse(text); return true; } catch { return false; }
}

/** Recognize JSON Lines within the same budget: every non-empty line, as written, is one JSON object or array.
 * @example isJsonLines('{"id":1}\n\n[2]') === true
 * @example isJsonLines('1\n2') === false
 */
export function isJsonLines(text: string): boolean {
  if (Buffer.byteLength(text, "utf8") > 200 * 1024) return false;
  const lines = text.split("\n").filter(line => line.trim());
  return lines.length > 0 && lines.every(line => {
    try {
      const value: unknown = JSON.parse(line);
      return typeof value === "object" && value !== null;
    } catch {
      return false;
    }
  });
}

/** Highlight JSON without attributing it to any tool or reformatting it.
 * @example styledOutput('{"ok":true}', theme) // Theme-colored JSON with unchanged visible text.
 */
export function styledOutput(text: string, theme: Theme, error = false): string {
  if (!error && isJson(text)) return highlightCode(text, "json").join("\n");
  const withinBudget = !error && Buffer.byteLength(text, "utf8") <= 200 * 1024;
  return text.split("\n").map(line => withinBudget && isJson(line)
    ? highlightCode(line, "json").join("\n")
    : theme.fg(error ? "error" : "toolOutput", line)).join("\n");
}

/** Wrap numbered source while retaining continuation indentation.
 * @example numberedRows(["abc"], 1, 20, theme).length === 1
 */
export function numberedRows(lines: string[], start: number, width: number, theme: Theme): string[] {
  const gutterWidth = String(start + lines.length - 1).length;
  const codeWidth = Math.max(1, width - gutterWidth - 3);
  return lines.flatMap((line, index) => wrapTextWithAnsi(line || " ", codeWidth).map((segment, segmentIndex) => {
    const number = segmentIndex === 0 ? String(start + index).padStart(gutterWidth) : " ".repeat(gutterWidth);
    return `${theme.fg("muted", number)} ${theme.fg("borderMuted", "│")} ${segment}`;
  }));
}
