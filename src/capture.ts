import type { CodemodeToolDetails } from "@earendil-works/pi-coding-agent";
import type { CapturedCall, CapturedRun, InstallCapture } from "./contract.ts";

type StoredRun = Omit<CapturedRun, "calls"> & { calls: CapturedCall[] };
const MAX_CALLS_PER_RUN = 256;
const MAX_RUNS = 32;

export const installCapture: InstallCapture = (pi, invalidate) => {
  const runs = new Map<string, StoredRun>();
  const roots = new Map<string, string>();
  const clear = (): void => {
    runs.clear();
    roots.clear();
  };
  pi.on("session_start", clear);
  pi.on("session_shutdown", clear);
  pi.on("session_tree", clear);

  const releaseOldestRun = (): void => {
    const oldest = runs.keys().next().value!;
    for (const call of runs.get(oldest)!.calls) roots.delete(call.toolCallId);
    roots.delete(oldest);
    runs.delete(oldest);
    invalidate(oldest);
  };

  pi.on("tool_execution_start", event => {
    if (!event.parentToolCallId && event.toolName === "codemode") {
      while (runs.size >= MAX_RUNS) releaseOldestRun();
      runs.set(event.toolCallId, { calls: [], incomplete: false });
      roots.set(event.toolCallId, event.toolCallId);
      return;
    }
    const root = roots.get(event.parentToolCallId ?? "");
    if (!root) return;
    const run = runs.get(root)!;
    if (run.calls.length === MAX_CALLS_PER_RUN) {
      run.incomplete = true;
      invalidate(root);
      return;
    }
    run.calls.push({
      toolCallId: event.toolCallId,
      parentToolCallId: event.parentToolCallId!,
      toolName: event.toolName,
      args: event.args,
      status: "running",
    });
    roots.set(event.toolCallId, root);
    invalidate(root);
  });

  pi.on("tool_execution_update", event => {
    const root = roots.get(event.toolCallId);
    if (!root) return;
    const call = runs.get(root)!.calls.find(candidate => candidate.toolCallId === event.toolCallId);
    if (!call) return;
    call.result = event.partialResult;
    invalidate(root);
  });

  pi.on("tool_execution_end", event => {
    const root = roots.get(event.toolCallId);
    if (!root) return;
    const run = runs.get(root)!;
    if (event.toolCallId === root) {
      const details = event.result.details as CodemodeToolDetails | undefined;
      const statuses = new Map(details?.calls?.map(call => [call.id, call.status]));
      for (const call of run.calls) {
        call.status = statuses.get(call.toolCallId) ?? (call.status === "running" ? "cancelled" : call.status);
      }
      invalidate(root);
      return;
    }
    const call = run.calls.find(candidate => candidate.toolCallId === event.toolCallId);
    if (!call) return;
    call.result = event.result;
    call.durationMs = event.durationMs;
    if (call.status !== "cancelled") call.status = event.isError ? "error" : "ok";
    invalidate(root);
  });

  return { get: root => runs.get(root), clear };
};
