"""Reproduce saved Code Mode display in an isolated real Pi CLI. Requires tmux and npm ci.

From the checkout: uv run -p python3 tests/saved-history.py fullscreen
Use regular or fullscreen. --evidence DIR preserves ANSI and plain pane captures.
"""

import argparse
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
PREVIEW = 'text({ savedResult: 42, ok: true });'
JSON_ROW = '"savedResult": 42,'


def reproduce(mode: str, evidence: Path | None) -> None:
    with tempfile.TemporaryDirectory(prefix="history-", dir=CHECKOUT / ".git") as directory:
        root = Path(directory)
        sessions = root / "sessions"
        for path in (sessions, root / "home", root / "state", root / "tmp", root / "cwd"):
            path.mkdir()
        environment = {
            "PATH": os.environ["PATH"], "HOME": str(root / "home"),
            "PI_CODING_AGENT_DIR": str(root / "state"), "TMPDIR": str(root / "tmp"),
            "TERM": "xterm-256color", "COLORTERM": "truecolor", "LANG": "en_US.UTF-8",
            "PI_SKIP_VERSION_CHECK": "1", "JITI_TRY_NATIVE": "0",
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
                if all(marker in ANSI.sub("", ansi) for marker in markers):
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
            tmux("new-session", "-ds", name, "-x", "111", "-y", "60", "-c", str(root / "cwd"),
                 shlex.join([*cli, *arguments]))
            tmux("set-option", "-t", name, "status", "off")
            tmux("set-option", "-g", "extended-keys", "on")

        try:
            start("fixture", "Run the saved Code Mode fixture.")
            wait_for(MARKER)
            tmux("send-keys", "-t", "fixture", "C-o")
            live = capture("live", PREVIEW, JSON_ROW, "Bash preview", "child-result")
            saved_session, = sessions.glob("*.jsonl")
            original_bytes = saved_session.read_bytes()
            tmux("send-keys", "-t", "fixture", "/reload", "Enter")
            reloaded = capture("reload", "Reloaded keybindings", "Print a JSON result", MARKER)
            tmux("rename-session", "-t", "fixture", "reloaded")
            start("fixture", "--session", str(saved_session))
            wait_for(MARKER)
            tmux("send-keys", "-t", "fixture", "C-o")
            resumed = capture("resume", "Tool output: expanded", "Print a JSON result", MARKER)
            assert original_bytes == saved_session.read_bytes(), "reload and resume must not rewrite the saved session"
        finally:
            tmux("kill-server", check=False)

        assert "Script output" in live, "the fixture must show the formatted result while live"
        failures: list[str] = []
        for label, screen in (("reload", reloaded), ("resume", resumed)):
            markers = ("JavaScript preview", PREVIEW, "Script output", JSON_ROW, '"nested": true', '✓ bash {"command":')
            missing = [marker for marker in markers if marker not in screen]
            if missing:
                failures.append(f"{label} lost {missing!r}")
            assert "child-result" not in screen, f"Pi {mode} {label} invented unsaved Bash output"
        assert not failures, f"Pi {mode}: {'; '.join(failures)}"
        print(f"Pi {mode}: live formatting survived /reload and --session; nested summary only; saved bytes unchanged")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("regular", "fullscreen"))
    parser.add_argument("--evidence", type=Path)
    args = parser.parse_args()
    if args.evidence:
        args.evidence.mkdir(parents=True, exist_ok=True)
    reproduce(args.mode, args.evidence)
