"""Run the pinned ACP TCK fixture agents over stdio and audit the resulting trace."""

import argparse
import hashlib
import json
import os
from pathlib import Path
from queue import Empty, Queue
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread


FIXTURE_BLOBS = {
    "_base.py": "0b3d8b6b8fdab36edde7df03be0b349d8a2b9d2a",
    "conforming.py": "def84bb39ded453b878abe642f1cc3c8864fe731",
    "exposes_subagent.py": "7befd52d07b616f7eff66e43972e94c27771adea",
    "replays_subagent_history.py": "2102bbfeb00a14dceea09dad27552f23ec76b578",
    "child_missing_replay_complete.py": "47fada9813445896d0421ca7923e869ce64d0d9e",
    "replays_unannounced_child.py": "7886904492f829ff512a0836b67b4570c7c9e014",
}
CLI = Path(__file__).resolve().parents[1] / "src" / "cli.mjs"
FIXTURE_ENV = {
    key: os.environ[key] for key in ("SystemRoot", "WINDIR", "TEMP", "TMP")
    if key in os.environ
}


def verify_fixtures(directory):
    for name, expected in FIXTURE_BLOBS.items():
        data = (directory / name).read_bytes().replace(b"\r\n", b"\n")
        blob_id = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
        if blob_id != expected:
            raise ValueError(f"{name} does not match the pinned TCK fixture")


class Fixture:
    def __init__(self, command, workspace, label, trace):
        self.label = label
        self.trace = trace
        self.index = 0
        self.rows = Queue()
        self.process = subprocess.Popen(
            [sys.executable, "-B", *command], cwd=workspace, env=FIXTURE_ENV,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8",
        )
        self.reader = Thread(target=self.read_frames, daemon=True)
        self.reader.start()

    def read_frames(self):
        for line in self.process.stdout:
            self.rows.put(line)
        self.rows.put(None)

    def exchange(self, method, params, wait_for_idle=False):
        self.index += 1
        request = {"jsonrpc": "2.0", "id": self.index, "method": method, "params": params}
        self.trace.append({"connection": self.label, "from": "client", "message": request})
        self.process.stdin.write(json.dumps(request) + "\n")
        self.process.stdin.flush()
        response = None
        idle = not wait_for_idle
        while response is None or not idle:
            try:
                raw = self.rows.get(timeout=5)
            except Empty as error:
                raise TimeoutError(f"Timed out waiting for {method}") from error
            if raw is None:
                raise ValueError(f"Fixture exited before responding to {method}")
            frame = json.loads(raw)
            self.trace.append({"connection": self.label, "from": "agent", "message": frame})
            if frame.get("id") == self.index and ("result" in frame or "error" in frame):
                if "error" in frame:
                    raise ValueError(f"{method} failed with {frame['error']['code']}")
                response = frame["result"]
            update = frame.get("params", {}).get("update", {})
            if frame.get("method") == "session/update" and frame["params"].get("sessionId") == params.get("sessionId"):
                idle = idle or (update.get("sessionUpdate") == "state_update" and update.get("state") == "idle")
        return response

    def __enter__(self):
        try:
            result = self.exchange("initialize", {
                "protocolVersion": 2, "capabilities": {},
                "info": {"name": "reconnect-lab-test", "version": "0.1.1"},
            })
            if result["protocolVersion"] != 2:
                raise ValueError("The fixture did not negotiate protocol v2")
            return self
        except BaseException:
            self.close()
            raise

    def close(self):
        try:
            self.process.stdin.close()
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        finally:
            self.reader.join(timeout=5)
            self.process.stdout.close()
            while not self.rows.empty():
                raw = self.rows.get_nowait()
                if raw is not None:
                    self.trace.append({"connection": self.label, "from": "agent", "message": json.loads(raw)})
            self.trace.append({"connection": self.label, "event": "disconnect"})

    def __exit__(self, *_error):
        self.close()


def capture(directory, workspace, filename, reconnect):
    trace = []
    setup = {"cwd": str(workspace), "mcpServers": []}
    command = [str(directory / filename)]
    if reconnect:
        # Use the upstream fixture's documented persistence option in an isolated directory.
        launcher = "\n".join([
            "import sys",
            "sys.path.insert(0, sys.argv[1])",
            "from _base import ConformingAgent",
            "ConformingAgent(capabilities={'session': {}}, persist_sessions=True).run()",
        ])
        command = ["-c", launcher, str(directory)]
    with Fixture(command, workspace, "first", trace) as fixture:
        session = fixture.exchange("session/new", setup)["sessionId"]
        prompt = {"sessionId": session, "idempotencyKey": "retained", "prompt": [{"type": "text", "text": "Fixture prompt"}]}
        message_id = fixture.exchange("session/prompt", prompt, wait_for_idle=True)["messageId"]
        resume = {**setup, "sessionId": session, "replayFrom": {"type": "start"}}
        if not reconnect:
            fixture.exchange("session/resume", resume)
    if reconnect:
        with Fixture(command, workspace, "reconnected", trace) as fixture:
            fixture.exchange("session/resume", resume)
            retried = fixture.exchange("session/prompt", prompt)["messageId"]
            if retried != message_id:
                raise ValueError("The fixture returned a different message ID after reconnect")
    return trace


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture_dir", type=Path, help="ACP TCK tests/fixtures/agents/v2 at the pinned commit")
    args = parser.parse_args()
    directory = args.fixture_dir.resolve()
    verify_fixtures(directory)
    cases = [
        ("persisted reconnect and keyed retry", "conforming.py", True, []),
        ("conforming parent and child replay", "replays_subagent_history.py", False, []),
        ("missing child marker", "child_missing_replay_complete.py", False, ["REPLAY_MARKER_MISSING"]),
        ("unannounced child", "replays_unannounced_child.py", False, ["UNANNOUNCED_SESSION_UPDATE"]),
    ]
    for name, filename, reconnect, expected in cases:
        with TemporaryDirectory(prefix="acp-reconnect-tck-") as folder:
            raw = capture(directory, Path(folder), filename, reconnect)
            checked = subprocess.run(
                ["node", str(CLI), "check", "-"], timeout=10, check=False, capture_output=True,
                input="\n".join(map(json.dumps, raw)) + "\n", text=True, encoding="utf-8",
            )
        result = json.loads(checked.stdout)
        actual = [item["code"] for item in result["diagnostics"]]
        if actual != expected or checked.returncode != (1 if expected else 0):
            raise SystemExit(f"{name}: expected {expected}, saw {actual}\n{checked.stdout}")
        if len(result["resumes"]) != 1 or result["resumes"][0]["resumeStatus"] != ("invalid" if expected else "succeeded"):
            raise SystemExit(f"{name}: unexpected resume verdict\n{checked.stdout}")
        findings = ", ".join(f"{item['code']} at line {item['line']}" for item in result["diagnostics"])
        print(f"{name}: {result['frames']} wire frames, exit {checked.returncode}" + (f", {findings}" if findings else ""))


if __name__ == "__main__":
    main()
