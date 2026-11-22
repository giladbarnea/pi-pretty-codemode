import type { ExtensionAPI, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { installCapture } from "./src/capture.ts";
import { createCodemodeRenderers } from "./src/render.ts";
import { INTENT_GUIDELINE } from "./src/intent.ts";

type RenderContext = Parameters<NonNullable<ToolRenderers["renderCall"]>>[2];

export default function (pi: ExtensionAPI): void {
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
  pi.registerToolRenderer((name, next) => {
    const original = next();
    if (name !== "codemode" || !original) return original;
    const renderers = createCodemodeRenderers(rootToolCallId => store.get(rootToolCallId), original);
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
