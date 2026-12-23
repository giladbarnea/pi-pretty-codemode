import { highlightCode, type ExtensionAPI, type ExtensionContext, type ToolRenderers } from "@earendil-works/pi-coding-agent";
import { createBashHighlighter } from "@giladbarnea/pi-pretty-bash/highlighting.js";
import { installCapture } from "./src/capture.ts";
import { createCodemodeRenderers } from "./src/render.ts";
import { javascriptPreview } from "./src/renderers/code-preview.ts";
import { INTENT_GUIDELINE } from "./src/intent.ts";
import { codemodeCallIds, createPreviewWindow } from "./src/previews.ts";
import { RENDERERS_CHANNEL, type RenderersRequest } from "./src/renderers/owned.ts";

type RenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

export default async function (pi: ExtensionAPI): Promise<void> {
  const highlighter = await createBashHighlighter(highlightCode);
  pi.on("session_shutdown", highlighter.dispose);
  // Pretty Bash formats direct JavaScript heredocs with this formatter, in its own newest-256 window; its index.ts documents the request.
  pi.events.on("pi-pretty-bash:javascript-formatter", request => {
    Object.assign(request as object, { format: javascriptPreview, createPreviewWindow });
  });
  pi.on("before_agent_start", event => {
    (event.systemPromptOptions.toolGuidelines.codemode ??= []).push(INTENT_GUIDELINE);
  });
  const invalidations = new Map<string, () => void>();
  const store = installCapture(pi, rootToolCallId => invalidations.get(rootToolCallId)?.());
  const remember = (context: RenderContext): void => {
    if (context.isPartial) invalidations.set(context.toolCallId, context.invalidate);
    else invalidations.delete(context.toolCallId);
  };
  const clear = (): void => invalidations.clear();
  pi.on("session_start", clear);
  pi.on("session_tree", clear);
  pi.on("session_shutdown", clear);
  const previews = createPreviewWindow();
  // The extension that registered a nested tool answers synchronously with its definition, so the nested call draws like its direct row.
  const lookupRenderers = (toolName: string): ToolRenderers | undefined => {
    const request: RenderersRequest = { toolName };
    pi.events.emit(RENDERERS_CHANNEL, request);
    return request.renderers;
  };
  const syncPreviews = (_event: unknown, context: ExtensionContext): void => {
    const entries = context.sessionManager.buildContextEntries();
    previews.sync(codemodeCallIds(entries), entries);
  };
  pi.on("session_start", syncPreviews);
  pi.on("session_tree", syncPreviews);
  pi.on("session_compact", syncPreviews);
  pi.on("tool_execution_start", event => {
    if (!event.parentToolCallId && event.toolName === "codemode") previews.add(event.toolCallId);
  });
  // Pi puts the record of a script's nested calls on its result message.
  pi.on("message_end", event => previews.record(event.message));
  pi.registerToolRenderer((name, next) => {
    const original = next();
    if (name !== "codemode" || !original) return original;
    const renderers = createCodemodeRenderers(rootToolCallId => store.get(rootToolCallId), original, highlighter.highlight, previews, lookupRenderers);
    return {
      ...renderers,
      renderCall(args, theme, context) {
        remember(context);
        return renderers.renderCall!(args, theme, context);
      },
      renderResult(result, options, theme, context) {
        remember(context);
        return renderers.renderResult!(result, options, theme, context);
      },
    };
  });
}
