/** How many of the newest Code Mode calls in the chat show a formatted JavaScript preview (Gilad, Nov 27). */
export const PREVIEW_CALLS = 256;

type SavedEntry = { type: string; message?: { role?: string; content?: unknown } };
type ToolCallBlock = { type?: unknown; name?: unknown; id?: unknown };

/** The newest Code Mode calls in the chat, in the order Pi draws them: its rebuilt history, then live calls.
 * Only Pi's chat events change the order; rendering only asks. Pi also renders calls outside the chat (export, a replay
 * before session_start), so a call the window has not seen is never a preview and never moves another call. */
export type PreviewWindow = {
  /** Replace the order with a rebuilt chat's Code Mode call IDs, oldest first. Pi redraws the chat afterwards. */
  sync(toolCallIds: Iterable<string>): void;
  /** Append a live call as the newest; invalidate the preview it pushes past the cutoff. */
  add(toolCallId: string): void;
  /** Whether a call is among the newest. The latest invalidation per drawn row (`owner`, Pi's per-row renderer state)
   * is kept, so each row showing the call is redrawn when it leaves. */
  includes(toolCallId: string, owner: object, invalidate: () => void): boolean;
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
  const outside = (toolCallId: string): boolean => !positions.has(toolCallId) || positions.size - positions.get(toolCallId)! > limit;
  return {
    sync(toolCallIds) {
      positions = new Map();
      previews.clear();
      for (const toolCallId of toolCallIds) positions.set(toolCallId, positions.size);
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
      if (outside(toolCallId)) return false;
      previews.set(toolCallId, (previews.get(toolCallId) ?? new Map()).set(owner, invalidate));
      return true;
    },
  };
}
