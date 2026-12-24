"""Reproduce saved Code Mode display in an isolated real Pi CLI. Requires tmux and npm ci.

From the checkout: uv run -p python3 tests/saved-history.py fullscreen
Use regular or fullscreen. --evidence DIR preserves ANSI and plain pane captures.
"""

import argparse
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import time


CHECKOUT = Path(__file__).resolve().parents[1]
ANSI = re.compile(r"\x1b\[[0-9;:]*m")
MARKER = "HISTORY FIXTURE DONE"
CLONED = "Cloned to new session"
PREVIEW = 'text({ savedResult: 42, ok: true });'
JSON_ROW = '"savedResult": 42,'
BLOCKED = "Fixture policy blocked Code Mode"
# What an old row shows of its nested calls. Pi's record has their arguments but not their results.
SAVED_LOOKS = (
    "Bash formatted", "printf -- -result", "output not saved",
    "✓ Write tax.ts", "1 │ export const TAX = 0.18;", '2 │ export const NAME = "vat";',
    "✓ Read tax.ts", "result not saved",
    "✓ Edit tax.ts", "-  TAX = 0.18", "+  TAX = 0.17",
    '✓ write {"path":"large.txt","content":"large large',
)


def reproduce(mode: str, evidence: Path | None) -> None:
    # Keep the private tmux socket under macOS's Unix-socket path limit, regardless of checkout depth.
    with tempfile.TemporaryDirectory(prefix="pcm-history-", dir="/tmp") as directory:
        root = Path(directory)
        sessions = root / "sessions"
        for path in (sessions, root / "home", root / "state", root / "tmp", root / "cwd"):
            path.mkdir()
        environment = {
            "PATH": os.environ["PATH"], "HOME": str(root / "home"),
            "PI_CODING_AGENT_DIR": str(root / "state"), "TMPDIR": str(root / "tmp"),
            "TERM": "xterm-256color", "COLORTERM": "truecolor", "LANG": "en_US.UTF-8",
            "PI_SKIP_VERSION_CHECK": "1", "JITI_TRY_NATIVE": "0", "NODE_DISABLE_COMPILE_CACHE": "1",
        }
        socket = root / "test.sock"
        cli = [
            "node", str(CHECKOUT / "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
            "--tui-mode", mode, "--session-dir", str(sessions), "--no-extensions", "--no-skills",
            "--no-mcp", "--no-context-files", "--no-prompt-templates", "--no-themes", "--no-approve",
            "--provider", "history-fixture", "--model", "scripted", "--tools", "+codemode",
            "-e", str(CHECKOUT / "index.ts"), "-e", str(CHECKOUT / "tests/fixtures/history-provider.ts"),
        ]

        def tmux(*arguments: str, check: bool = True) -> str:
            return subprocess.run(["tmux", "-S", str(socket), "-f", "/dev/null", *arguments], cwd=root,
                                  env=environment, check=check, text=True, capture_output=True).stdout

        def pane() -> str:
            return tmux("capture-pane", "-ept", "fixture:0.0")

        def wait_for(*markers: str) -> str:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                ansi = pane()
                plain = ANSI.sub("", ansi)
                if tmux("display-message", "-pt", "fixture:0.0", "#{pane_dead}").strip() == "1":
                    raise AssertionError(f"Pi {mode} exited while waiting for {markers!r}:\n{plain}")
                if all(marker in plain for marker in markers):
                    return ansi
                time.sleep(0.05)
            raise AssertionError(f"Pi {mode} never showed {markers!r}:\n{ANSI.sub('', pane())}")

        def capture(label: str, *markers: str) -> str:
            ansi = wait_for(*markers)
            plain = ANSI.sub("", ansi)
            if evidence:
                (evidence / f"{mode}-{label}.ansi").write_text(ansi)
                (evidence / f"{mode}-{label}.txt").write_text(plain)
            return plain

        def start(name: str, *arguments: str) -> None:
            tmux("new-session", "-ds", name, "-x", "111", "-y", "600", "-c", str(root / "cwd"),
                 shlex.join([*cli, *arguments]))
            tmux("set-option", "-t", name, "status", "off")
            tmux("set-option", "-t", f"{name}:0", "remain-on-exit", "on")
            tmux("set-option", "-g", "extended-keys", "on")

        try:
            start("fixture", "Run the saved Code Mode fixture.")
            wait_for(MARKER)
            tmux("send-keys", "-t", "fixture", "C-o")
            live = capture("live", "JavaScript formatted", JSON_ROW, "Bash formatted", "child-result", BLOCKED)
            saved_session, = sessions.glob("*.jsonl")
            original_bytes = saved_session.read_bytes()
            messages = [json.loads(line).get("message", {}) for line in original_bytes.splitlines()]
            model_messages = json.loads((root / "cwd/history-model.json").read_bytes())
            expected = {"saved-json": '{"savedResult":42,"ok":true}', "saved-bash": '{"nested":true}', "saved-blocked": BLOCKED}
            for call_id, result_text in expected.items():
                saved_result, = [message for message in messages if message.get("toolCallId") == call_id]
                model_result, = [message for message in model_messages if message.get("toolCallId") == call_id]
                assert saved_result["content"] == model_result["content"], f"{call_id}: saved result differs from what the model received"
                assert saved_result["content"][-1] == {"type": "text", "text": result_text}, f"{call_id}: tool result text changed"
                if call_id == "saved-blocked":
                    assert saved_result["isError"] and saved_result["details"] == {}, f"expected Pi's persisted pre-execution failure: {saved_result!r}"
            # Newer scripts release the first captures; two presses redraw every row.
            tmux("send-keys", "-t", "fixture", "Run newer scripts.", "Enter")
            wait_for("NEWER SCRIPTS DONE")
            tmux("send-keys", "-t", "fixture", "C-o")
            wait_for("Newer script 32", "Tool output: collapsed")
            tmux("send-keys", "-t", "fixture", "C-o")
            pushed_out = capture("pushed-out", "text(32);", MARKER)
            original_bytes = saved_session.read_bytes()
            tmux("send-keys", "-t", "fixture", "/reload", "Enter")
            reloaded = capture("reload", "Reloaded keybindings", "Print a JSON result", MARKER)
            tmux("rename-session", "-t", "fixture", "reloaded")
            start("fixture", "--session", str(saved_session))
            wait_for(MARKER)
            tmux("send-keys", "-t", "fixture", "C-o")
            resumed = capture("resume", "Tool output: expanded", "Print a JSON result", MARKER)
            assert original_bytes == saved_session.read_bytes(), "reload and resume must not rewrite the saved session"
            # /clone draws the copied chat before the extension hears of the session, as /fork and /resume do.
            tmux("send-keys", "-t", "fixture", "/clone", "Enter")
            cloned = capture("clone", CLONED, "Print a JSON result", MARKER)
            tmux("rename-session", "-t", "fixture", "cloned")
            start("fixture", "--fork", str(saved_session))
            wait_for(MARKER)
            tmux("send-keys", "-t", "fixture", "C-o")
            forked = capture("fork", "Tool output: expanded", "Print a JSON result", MARKER)
        finally:
            tmux("kill-server", check=False)

        assert "Script output" in live, "the fixture must show the formatted result while live"
        assert "src/capture.ts:" not in live, "capturing the pre-execution failure must not throw"
        failures: list[str] = []
        for label, screen in (("pushed-out", pushed_out), ("reload", reloaded), ("resume", resumed), ("clone", cloned), ("fork", forked)):
            markers = ("JavaScript formatted", PREVIEW, "Script output", JSON_ROW, '"nested": true', BLOCKED, *SAVED_LOOKS)
            missing = [marker for marker in markers if marker not in screen]
            if missing:
                failures.append(f"{label} lost {missing!r}")
            assert "child-result" not in screen, f"Pi {mode} {label} invented unsaved Bash output"
        assert not failures, f"Pi {mode}: {'; '.join(failures)}"
        print(f"Pi {mode}: formatting, nested looks and blocked-call error survived 32 newer scripts, /reload, --session, /clone and --fork; saved bytes unchanged; all three results matched model input")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("regular", "fullscreen"))
    parser.add_argument("--evidence", type=Path)
    args = parser.parse_args()
    if args.evidence:
        args.evidence.mkdir(parents=True, exist_ok=True)
    reproduce(args.mode, args.evidence)
