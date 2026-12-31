"""Run a local coding agent and report measured usage to a Nagare card."""

import argparse
import http.client
import json
import os
import re
import signal
import subprocess
import sys
import threading
import time
import uuid

HEARTBEAT_SECONDS = 30
MAX_TOKENS = 10**12


def token_usage(raw, model, *, claude=False, model_breakdown=False):
    if not isinstance(raw, dict):
        return None

    if model_breakdown:
        keys = (
            "inputTokens",
            "outputTokens",
            "cacheReadInputTokens",
            "cacheCreationInputTokens",
            None,
        )
    elif claude:
        keys = (
            "input_tokens",
            "output_tokens",
            "cache_read_input_tokens",
            "cache_creation_input_tokens",
            None,
        )
    else:
        keys = (
            "input_tokens",
            "output_tokens",
            "cached_input_tokens",
            "cache_write_input_tokens",
            "reasoning_output_tokens",
        )

    inputs, outputs, cache_read, cache_write, reasoning = (raw.get(key) for key in keys)
    if inputs is None or outputs is None:
        return None
    counters = (inputs, outputs, cache_read, cache_write, reasoning)
    if any(
        n is not None and (type(n) is not int or not 0 <= n <= MAX_TOKENS)
        for n in counters
    ):
        return None
    cache_tokens = (cache_read or 0) + (cache_write or 0)
    if claude:
        inputs += cache_tokens
    if inputs > MAX_TOKENS or cache_tokens > inputs or (reasoning or 0) > outputs:
        return None

    result = {"model": model, "inputTokens": inputs, "outputTokens": outputs}
    for key, count in zip(
        ("cachedInputTokens", "cacheWriteInputTokens", "reasoningOutputTokens"),
        counters[2:],
    ):
        if count is not None:
            result[key] = count
    return result


def valid_model(name):
    return (
        bool(name) and len(name) <= 200 and name.strip() == name and name.isprintable()
    )


def read_usage(line, client, previous):
    try:
        event = json.loads(line)
    except (ValueError, RecursionError):
        return previous
    if not isinstance(event, dict):
        return previous

    if client == "codex" and event.get("type") == "turn.completed":
        usage = token_usage(event.get("usage"), None)
        return [usage] if usage else previous

    if client == "claude_code" and event.get("type") == "result":
        models = event.get("modelUsage")
        if (
            isinstance(models, dict)
            and 0 < len(models) <= 32
            and all(map(valid_model, models))
        ):
            usage = [
                token_usage(raw, model, claude=True, model_breakdown=True)
                for model, raw in sorted(models.items())
            ]
            # Named results are cumulative, but a crash can emit zero counts.
            if all(usage) and (
                not previous
                or any(row["inputTokens"] or row["outputTokens"] for row in usage)
            ):
                return usage
        if not previous or previous[0]["model"] is None:
            usage = token_usage(event.get("usage"), None, claude=True)
            return [usage] if usage else previous

    return previous


class RunReporter:
    def __init__(self, port, path, token, client, estimate):
        self.port = port
        self.path = path
        self.token = token
        self.client = client
        self.estimate = estimate
        self.run_id = str(uuid.uuid4())
        self.sequence = 0
        self.started = time.monotonic()
        self.usage = []
        self.error = None

    def remaining_estimate(self):
        if self.estimate is None:
            return None
        earliest, latest = self.estimate
        elapsed = int((time.monotonic() - self.started) // 60)
        if elapsed > latest:
            return None
        return {"min": max(0, earliest - elapsed), "max": latest - elapsed}

    def send(self, state):
        self.sequence += 1
        data = json.dumps(
            {
                "runId": self.run_id,
                "client": self.client,
                "sequence": self.sequence,
                "state": state,
                "estimateMinutes": self.remaining_estimate()
                if state == "active"
                else None,
                "usage": self.usage,
            }
        )
        error = self.post(data)
        if state == "finished" and error is not None and (error == 0 or error >= 500):
            error = self.post(data)
        if error is not None and (state == "finished" or error != self.error):
            reason = f"HTTP {error}" if error else "could not reach the local gateway"
            print(f"Nagare: {state} run report failed ({reason}).", file=sys.stderr)
        self.error = error

    def post(self, data):
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
        try:
            connection.request(
                "POST",
                self.path,
                data,
                headers={
                    "Authorization": f"Bearer {self.token}",
                    "Content-Type": "application/json",
                },
            )
            with connection.getresponse() as response:
                return None if 200 <= response.status < 300 else response.status
        except (OSError, http.client.HTTPException):
            return 0
        finally:
            connection.close()


def run_agent(command, reporter):
    # A separate process group lets the wrapper pass on SIGINT and SIGTERM exactly once.
    process = subprocess.Popen(command, stdout=subprocess.PIPE, start_new_session=True)

    def forward_signal(signum, _frame):
        try:
            os.killpg(process.pid, signum)
        except ProcessLookupError:
            pass

    previous_handlers = {
        sig: signal.signal(sig, forward_signal)
        for sig in (signal.SIGINT, signal.SIGTERM)
    }
    stopped = threading.Event()

    def heartbeats():
        reporter.send("active")
        while not stopped.wait(HEARTBEAT_SECONDS):
            reporter.send("active")

    worker = threading.Thread(target=heartbeats)
    worker.start()
    echo = True
    try:
        with process.stdout:
            for line in process.stdout:
                reporter.usage = read_usage(line, reporter.client, reporter.usage)
                if echo:
                    try:
                        sys.stdout.buffer.write(line)
                        sys.stdout.buffer.flush()
                    except BrokenPipeError:
                        echo = False
                        with open(os.devnull, "wb") as sink:
                            os.dup2(sink.fileno(), sys.stdout.fileno())
        status = process.wait()
    finally:
        if process.poll() is None:
            forward_signal(signal.SIGTERM, None)
            process.wait()
        stopped.set()
        worker.join()
        reporter.send("finished")
        for sig, handler in previous_handlers.items():
            signal.signal(sig, handler)

    return status if status >= 0 else 128 - status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project", required=True, help="Nagare project slug")
    parser.add_argument("--card", required=True, help="Nagare card ID")
    parser.add_argument(
        "--estimate",
        nargs=2,
        type=int,
        metavar=("MIN", "MAX"),
        help="estimated minutes remaining at launch",
    )
    parser.add_argument("client", choices=("claude", "codex"))
    parser.add_argument("prompt", help="the prompt, or '-' to read from stdin")
    parser.add_argument(
        "client_args",
        nargs=argparse.REMAINDER,
        help="additional flags accepted by the client",
    )
    args = parser.parse_args()
    if len(args.project) > 48 or not re.fullmatch(
        r"[a-z0-9]+(?:-[a-z0-9]+)*", args.project
    ):
        parser.error("--project must be a Nagare project slug")
    if not re.fullmatch(r"[1-9][0-9]{0,18}", args.card) or int(args.card) > 2**63 - 1:
        parser.error("--card must be a positive numeric card ID")
    if args.estimate and not 0 <= args.estimate[0] <= args.estimate[1] <= 10080:
        parser.error("--estimate requires 0 <= MIN <= MAX <= 10080")
    if args.prompt == "-" and sys.stdin.isatty():
        parser.error("pipe or redirect stdin when the prompt is '-'")

    token = os.environ.get("NAGARE_MCP_TOKEN") or os.environ.get("NAGARE_AGENT_TOKEN")
    if not token or not re.fullmatch(r"[!-~]+", token):
        parser.error(
            "load a project agent token in NAGARE_MCP_TOKEN or NAGARE_AGENT_TOKEN"
        )
    port = os.environ.get("NAGARE_PORT", "8076")
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        parser.error("NAGARE_PORT must be a valid port number")

    flags = {arg.partition("=")[0] for arg in args.client_args}
    if args.client == "claude":
        unsupported = {
            "--resume",
            "--continue",
            "--from-pr",
            "--fork-session",
            "--teleport",
            "--cloud",
            "--bg",
            "--background",
            "--remote-control",
            "--input-format",
            "--output-format",
            "--",
        }
        if unsupported & flags or any(re.match(r"^-[cr]", flag) for flag in flags):
            parser.error(
                "Claude tracking requires a fresh local print run and sets the stream formats itself"
            )
        client = "claude_code"
        command = ["claude", "-p", "--output-format", "stream-json", "--verbose"]
    else:
        if {"--remote", "--cloud", "--", "resume", "fork"} & flags:
            parser.error("Codex tracking requires a fresh local exec run")
        client = "codex"
        command = ["codex", "exec", "--json"]

    prompt = ["--", args.prompt] if args.prompt != "-" else []
    path = f"/api/v1/projects/{args.project}/cards/{args.card}/runs"
    reporter = RunReporter(int(port), path, token, client, args.estimate)
    try:
        return run_agent(command + args.client_args + prompt, reporter)
    except FileNotFoundError:
        print(f"Nagare: {args.client} was not found on PATH.", file=sys.stderr)
        return 127


if __name__ == "__main__":
    sys.exit(main())
