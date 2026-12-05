import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import prettyCodemode from "../index.ts";

type Format = (source: string) => string;

// Pretty Bash's request at session start, played by a stand-in (pi-pretty-bash#15).
const CHANNEL = "pi-pretty-bash:javascript-formatter";
const MINI = "const specimens=[{id:1,name:'Orchid'},{id:2,name:'Cedar'}];for(const item of specimens){if(item.id>0){console.log('BENCH_RESULT',item.name,item.id)}}\n";
// The same body as the JavaScript preview formats it (desks/2026-12-02-pretty-bash-js-heredoc-format/BENCHMARK.md).
const MINI_FORMATTED = `const specimens = [{ id: 1, name: "Orchid" }, { id: 2, name: "Cedar" }];
for (const item of specimens) {
  if (item.id > 0) console.log("BENCH_RESULT", item.name, item.id);
}
`;

for (const bashFirst of [false, true]) {
  test(`Pretty Bash's session-start request receives the JavaScript preview formatter (bashFirst=${bashFirst})`, async context => {
    const directory = mkdtempSync(join(tmpdir(), "codemode-bash-formatter-"));
    context.after(() => rmSync(directory, { recursive: true, force: true }));
    let offered: Format | undefined;
    const prettyBash = (pi: ExtensionAPI): void => {
      pi.on("session_start", () => {
        const request: { format?: Format } = {};
        pi.events.emit(CHANNEL, request);
        offered = request.format;
      });
    };
    const settingsManager = SettingsManager.inMemory({ packages: [] });
    const loader = new DefaultResourceLoader({ cwd: directory, agentDir: directory, settingsManager,
      noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
      extensionFactories: bashFirst ? [prettyBash, prettyCodemode] : [prettyCodemode, prettyBash],
    });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    const { session } = await createAgentSession({ cwd: directory, resourceLoader: loader, settingsManager, sessionManager: SessionManager.inMemory(directory) });
    context.after(() => session.dispose());
    await session.bindExtensions({ mode: "print" });
    assert.ok(offered, "Pretty Codemode must answer Pretty Bash's request with a formatter");
    assert.equal(offered(MINI), MINI_FORMATTED, "The offered formatter is the JavaScript preview's");
    assert.equal(offered("const = !;\n"), "const = !;\n", "Invalid JavaScript comes back unchanged");
  });
}
