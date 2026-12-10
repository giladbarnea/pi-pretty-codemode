import type { AgentToolResult, ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { BashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import type { PreviewWindow } from "./previews.ts";

export type CapturedCall = {
  toolCallId: string;
  parentToolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
  status: "running" | "ok" | "error" | "cancelled";
  result?: AgentToolResult<unknown>;
  durationMs?: number;
};

export type CapturedRun = {
  calls: readonly CapturedCall[];
  incomplete: boolean;
};

export type CaptureStore = {
  get(rootToolCallId: string): CapturedRun | undefined;
  clear(): void;
};

export type InstallCapture = (
  pi: ExtensionAPI,
  invalidate: (rootToolCallId: string) => void,
) => CaptureStore;

export type CreateCodemodeRenderers = (
  getRun: CaptureStore["get"],
  original: ToolRenderers,
  highlightBash: BashHighlighter["highlight"],
  previews: PreviewWindow,
  lookupRenderers: (toolName: string) => ToolRenderers | undefined,
) => ToolRenderers;
