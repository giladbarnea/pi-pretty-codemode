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
      code: `// intent: Use every tool whose look needs no result
await tools.write({path:'tax.ts',content:'export const TAX = 0.18;\\nexport const NAME = "vat";\\n'});
await tools.read({path:'tax.ts'});
await tools.edit({path:'tax.ts',edits:[{oldText:'TAX = 0.18',newText:'TAX = 0.17'}]});
await tools.write({path:'large.txt',content:'large '.repeat(2000)});
text({looked:true});`,
    }, { id: "saved-looks" })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxToolCall("codemode", {
      code: "// intent: Attempt the blocked call\ntext({thisMustNotRun:true});",
    }, { id: "saved-blocked" })], { stopReason: "toolUse" }),
    context => {
      writeFileSync("history-model.json", JSON.stringify(context.messages));
      return fauxAssistantMessage("HISTORY FIXTURE DONE");
    },
    // The second prompt: enough newer scripts to push every earlier one out of the live captures.
    ...Array.from({ length: 32 }, (_, index) => fauxAssistantMessage([fauxToolCall("codemode", {
      code: `// intent: Newer script ${index + 1}\ntext(${index + 1});`,
    }, { id: `newer-${index + 1}` })], { stopReason: "toolUse" })),
    fauxAssistantMessage("NEWER SCRIPTS DONE"),
  ]);
  pi.registerProvider("history-fixture", {
    api: provider.api as never, apiKey: "unused", baseUrl: "http://history-fixture.invalid", streamSimple: provider.streamSimple as never,
    models: [{ ...model, name: "scripted", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  });
}
