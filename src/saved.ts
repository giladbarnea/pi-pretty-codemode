import type { NestedToolCallRecord } from "@earendil-works/pi-ai";
import type { CapturedCall } from "./contract.ts";

/** Nested tools whose look can be drawn from their arguments alone. */
const DRAWN_FROM_ARGUMENTS = new Set(["read", "edit", "write", "bash", "team_send_message", "send_main_message"]);
/** Pi keeps this much of a failed call's error text. */
const PI_ERROR_CHARS = 500;

/** A call as Pi's session record keeps it: everything but a successful result. Undefined when the record is too thin for the usual look.
 * @example savedCall({ id: "a/1", name: "read", arguments: { path: "a.ts" }, status: "ok" }, "a")?.result === undefined
 */
export function savedCall(record: NestedToolCallRecord, parentToolCallId: string): CapturedCall | undefined {
  const error = record.error ?? "";
  if (!DRAWN_FROM_ARGUMENTS.has(record.name) || !record.arguments || record.status === "unfinished" || error.length >= PI_ERROR_CHARS) return undefined;
  return {
    toolCallId: record.id, parentToolCallId, toolName: record.name, args: record.arguments, status: record.status, durationMs: record.durationMs,
    ...(record.status === "error" ? { result: { content: [{ type: "text", text: error }], details: undefined } } : {}),
  };
}
