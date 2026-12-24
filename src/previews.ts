import type { NestedToolCalls } from "@earendil-works/pi-ai";

/** How many of the newest Code Mode calls in the chat show a formatted JavaScript preview (Gilad, Nov 27). */
export const PREVIEW_CALLS = 256;

type SavedMessage = { role?: string; content?: unknown; toolCallId?: string; toolName?: string; nestedCalls?: NestedToolCalls };
type SavedEntry = { type: string; message?: SavedMessage };
type ToolCallBlock = { type?: unknown; name?: unknown; id?: unknown };

/** The newest Code Mode calls in the chat, in the order Pi draws them: its rebuilt history, then live calls; and Pi's record of what each called.
 * Only Pi's chat events change the order; rendering only asks. A call outside the window never moves another call. */
export type PreviewWindow = {
  /** Replace the order with a rebuilt chat's call IDs, oldest first, and Pi's records with those in its entries. Pi redraws the chat afterwards.
   * Pretty Bash borrows a window for its own calls and gives only their IDs. */
  sync(toolCallIds: Iterable<string>, entries?: Iterable<SavedEntry>): void;
  /** Append a live call as the newest; invalidate the preview it pushes past the cutoff. */
  add(toolCallId: string): void;
  /** Whether a call is among the newest. The latest invalidation per drawn row (`owner`, Pi's per-row renderer state)
   * is kept, so each row showing the call is redrawn when it leaves. */
  includes(toolCallId: string, owner: object, invalidate: () => void): boolean;
  /** Keep Pi's record from a finished call's message. */
  record(message: SavedMessage): void;
  /** Pi's record of a call's nested calls. */
  recorded(toolCallId: string): NestedToolCalls | undefined;
};

/** Code Mode call IDs in the entries Pi rebuilds the chat from, oldest first.
 * @example codemodeCallIds([{ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "codemode", id: "a" }] } }]) // ["a"]
 */
export function codemodeCallIds(entries: Iterable<SavedEntry>): string[] {
  const ids: string[] = [];
  for (const entry of entries) {
    if (entry.type !== "message" || entry.message?.role !== "assistant" || !Array.isArray(entry.message.content)) continue;
    for (const block of entry.message.content as ToolCallBlock[]) {
      if (block.type === "toolCall" && block.name === "codemode" && typeof block.id === "string") ids.push(block.id);
    }
  }
  return ids;
}

/** Track the newest `limit` Code Mode calls and invalidate a preview once newer calls push it out.
 * @example (w => (w.add("a"), w.includes("a", {}, () => {})))(createPreviewWindow(1)) === true
 */
export function createPreviewWindow(limit = PREVIEW_CALLS): PreviewWindow {
  let positions = new Map<string, number>();
  const previews = new Map<string, Map<object, () => void>>();
  const records = new Map<string, NestedToolCalls>();
  let beforeFirstSync: Map<object, { toolCallId: string; invalidate: () => void }> | undefined = new Map();
  const outside = (toolCallId: string): boolean => !positions.has(toolCallId) || positions.size - positions.get(toolCallId)! > limit;
  const record = (message: SavedMessage | undefined): void => {
    if (message?.role === "toolResult" && message.toolName === "codemode" && message.nestedCalls) records.set(message.toolCallId!, message.nestedCalls);
  };
  return {
    record,
    recorded: toolCallId => records.get(toolCallId),
    sync(toolCallIds, entries = []) {
      positions = new Map();
      previews.clear();
      records.clear();
      for (const toolCallId of toolCallIds) positions.set(toolCallId, positions.size);
      for (const entry of entries) record(entry.message);
      const waiting = beforeFirstSync;
      beforeFirstSync = undefined;
      for (const { toolCallId, invalidate } of waiting?.values() ?? []) {
        if (!outside(toolCallId)) invalidate();
      }
    },
    add(toolCallId) {
      if (positions.has(toolCallId)) return;
      positions.set(toolCallId, positions.size);
      for (const [shown, invalidations] of previews) {
        if (!outside(shown)) continue;
        previews.delete(shown);
        for (const invalidate of invalidations.values()) invalidate();
      }
    },
    includes(toolCallId, owner, invalidate) {
      if (outside(toolCallId)) {
        // In-process reload draws expanded saved rows before session_start supplies their chat order.
        beforeFirstSync?.set(owner, { toolCallId, invalidate });
        return false;
      }
      previews.set(toolCallId, (previews.get(toolCallId) ?? new Map()).set(owner, invalidate));
      return true;
    },
  };
}
