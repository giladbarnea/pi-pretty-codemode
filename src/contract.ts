import type { AgentToolResult, ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";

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
) => ToolRenderers;
