import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import prettyCodemode from "../index.ts";
import { createPreviewWindow, type PreviewWindow } from "../src/previews.ts";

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
    let lentWindow: (() => PreviewWindow) | undefined;
    const prettyBash = (pi: ExtensionAPI): void => {
      pi.on("session_start", () => {
        const request: { format?: Format; createPreviewWindow?: () => PreviewWindow } = {};
        pi.events.emit(CHANNEL, request);
        offered = request.format;
        lentWindow = request.createPreviewWindow;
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
    assert.equal(lentWindow, createPreviewWindow, "Pretty Bash's saved calls get the same newest-256 window as the previews");
  });
}

test("the lent window keeps exactly the newest 256 calls", () => {
  const window = createPreviewWindow();
  const ids = (count: number): string[] => Array.from({ length: count }, (_, index) => `call-${index}`);
  window.sync(ids(256));
  assert.ok(window.includes("call-0", {}, () => {}), "The oldest of 256 calls is among the newest 256");
  window.sync(ids(257));
  assert.ok(!window.includes("call-0", {}, () => {}), "The 257th-newest call is outside");
  assert.ok(window.includes("call-1", {}, () => {}), "The 256th-newest call is inside");
});
