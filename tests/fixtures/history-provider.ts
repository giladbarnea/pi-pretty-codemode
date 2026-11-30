import { writeFileSync } from "node:fs";
import { createCodemodeExtension, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";

export default async function (pi: ExtensionAPI): Promise<void> {
  await createCodemodeExtension({ models: false })(pi);
  pi.on("tool_call", event => {
    if (event.toolCallId === "saved-blocked") return { block: true, reason: "Fixture policy blocked Code Mode" };
  });
  const model = { id: "scripted", contextWindow: 100_000, maxTokens: 2_000 };
  const provider = createFauxCore({ api: "history-fixture", provider: "history-fixture", models: [model] });
  provider.setResponses([
    fauxAssistantMessage([fauxToolCall("codemode", {
      code: "// intent: Print a JSON result\ntext({savedResult:42,ok:true});",
    }, { id: "saved-json" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("codemode", {
      code: "// intent: Run a Bash command and print a summary\nawait tools.bash({command:'printf child; printf -- -result'});text({nested:true});",
    }, { id: "saved-bash" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("codemode", {
      code: "// intent: Attempt the blocked call\ntext({thisMustNotRun:true});",
    }, { id: "saved-blocked" })], { stopReason: "toolUse" }),
    context => {
      writeFileSync("history-model.json", JSON.stringify(context.messages));
      return fauxAssistantMessage("HISTORY FIXTURE DONE");
    },
  ]);
  pi.registerProvider("history-fixture", {
    api: provider.api as never, apiKey: "unused", baseUrl: "http://history-fixture.invalid", streamSimple: provider.streamSimple as never,
    models: [{ ...model, name: "scripted", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
}
