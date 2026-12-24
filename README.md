<div align="center">

# Pretty Codemode

> **Read the intent. Expand for every result.**

[![Pi extension](https://shieldcn.dev/badge/pi-extension.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![npm version](https://shieldcn.dev/npm/%40giladbarnea%2Fpi-pretty-codemode.svg?variant=secondary)](https://www.npmjs.com/package/@giladbarnea/pi-pretty-codemode)
[![CI tests](https://shieldcn.dev/github/ci/giladbarnea/pi-pretty-codemode.svg?workflow=test.yml&branch=main&variant=secondary)](https://github.com/giladbarnea/pi-pretty-codemode/actions/workflows/test.yml)
[![Pi 1.10 and 1.11](https://shieldcn.dev/badge/Pi-1.10_%7C_1.11.svg?variant=secondary)](https://github.com/earendil-works/pi)
[![TypeScript](https://shieldcn.dev/badge/typescript.svg?logo=typescript&variant=secondary)](https://www.typescriptlang.org/)
[![MIT license](https://shieldcn.dev/github/license/giladbarnea/pi-pretty-codemode.svg?variant=secondary)](https://github.com/giladbarnea/pi-pretty-codemode/blob/main/LICENSE)

Pretty Codemode shows the agent's intent, and on expand, the formatted script and what each call returned.

</div>

---

## Install

```sh
pi install npm:@giladbarnea/pi-pretty-codemode
```

Pi 1.10 & 1.11 · Node 24+ · zero config.

---

## One line per script

The agent opens each script with an intent comment, right after `// @options:` when present:

```js
// intent: Inspect configuration and check service health
await Promise.allSettled([
  tools.read({ path: "settings.ts" }),
  tools.bash({ command: "npm test" }),
]);
```

Collapsed, the call is two lines:

```text
● Code Mode Inspect configuration and check service health
2 tool calls · 2 ok · took 1.4s
```

- **The agent learns it from Pi:** the extension adds the convention to Code Mode's tool guidelines.
- **Shows while streaming:** the intent appears as soon as its comment line is complete.
- **Failures stand out:** a failed script gets a red dot and shows its first error line, with the rest under Ctrl+O.

---

## Expand to see everything

`Ctrl+O`, Pi's expand key by default, opens the whole call:

- **The script, formatted:** laid out for display only, once the script succeeds. A failed script or invalid JavaScript stays as written.
- **Every nested call:** taken from Pi's own nested execution events, never guessed from the output. Reads get source colors and line numbers; edits show the diff Pi reports, and writes show one when a renderer such as Kendex supplies it; never a diff read from disk.
- **Other extensions' tools:** nested calls of tools whose extensions share their renderers draw like direct calls while the session is live.
- **The script's output, apart:** complete JSON is indented and colored, also when the script printed several `text()` items.

---

## Nested Bash, drawn by Pretty Bash

- **The same highlighter:** nested Bash commands use [Pretty Bash](https://github.com/giladbarnea/pi-pretty-bash)'s tree-sitter highlighter, pinned to an exact Pretty Bash release. No separate install, and labeled heredocs get their language's colors.
- **Laid out on success:** in an expanded script that succeeded, each command that succeeded is formatted with `shfmt`, and captioned `Bash formatted` if that changed it. A non-zero exit stays as written.
- **Honest status:** `✓`, or `✗ exit 1`, `✗ timeout` or `✗ aborted` for a call that failed. JSON and JSON Lines output gets JSON colors.
- **And back:** with Pretty Bash installed, closed `'JS'` heredocs in direct Bash calls are formatted by this package's JavaScript formatter.

---

## Under the hood

- **Renderer only:** it wraps Code Mode's renderer with `registerToolRenderer()`. Apart from the one guideline line, tool definitions, execution and results sent to the model are untouched.
- **Terminal-safe:** escape codes and control characters from sources and output are stripped before its own colors apply.
- **Newest 256:** expanded scripts are formatted only for the newest 256 Code Mode calls in the chat, saved ones included; older ones show the JavaScript as written. Saved `'JS'` heredocs in Pretty Bash get the same cutoff, among the newest 256 Bash calls.
- **Live captures:** nested results are kept in memory for the latest 32 scripts, up to 256 nested calls each, and cleared on reload, session change or tree navigation. Pi doesn't save nested results, so older scripts among the newest 256 keep the look of Read, Edit, Write, Bash and [Simple Team](https://github.com/giladbarnea/pi-simple-team)'s Team Send without the result. Every other call is one line.
- **Cutoffs:** formatting skips source over 16 KiB; JSON colors stop at 200 KiB.
- **Limits:** nested images show a placeholder, and expanding applies to the whole call, not to one nested call.

### Works well with

- [`@giladbarnea/pi-pretty-bash`](https://github.com/giladbarnea/pi-pretty-bash): lends the highlighter for nested Bash, and borrows the JavaScript formatter for `'JS'` heredocs.
- [`@giladbarnea/side`](https://github.com/giladbarnea/pi-side-chat): a live side chat draws its Code Mode rows with this renderer.

---

## Development

```sh
npm ci --ignore-scripts
npm run check
```

`check` runs the Bun tests, which drive real Code Mode execution through Pi's SDK, and the type check. For reload and resume in a real Pi, run `uv run -p python3 tests/saved-history.py regular`, then `fullscreen`: a private tmux server and an offline fixture provider.
