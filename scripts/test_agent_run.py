import io
import json
import runpy
import sys
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

ADAPTER = Path(__file__).with_name("agent-run.py")
WRAPPER = runpy.run_path(str(ADAPTER))
read_usage = WRAPPER["read_usage"]
RunReporter = WRAPPER["RunReporter"]
run_agent = WRAPPER["run_agent"]


class AgentRunTests(unittest.TestCase):
    def test_claude_later_result_replaces_cumulative_model_counts(self):
        event = {
            "type": "result",
            "usage": {"input_tokens": 9, "output_tokens": 3},
            "modelUsage": {
                "opus": {
                    "inputTokens": 9,
                    "outputTokens": 3,
                    "cacheReadInputTokens": 4,
                },
                "haiku": {
                    "inputTokens": 2,
                    "outputTokens": 5,
                    "cacheCreationInputTokens": 7,
                },
            },
        }
        usage = read_usage(json.dumps(event), "claude_code", [])
        self.assertEqual(
            usage,
            [
                {
                    "model": "haiku",
                    "inputTokens": 9,
                    "outputTokens": 5,
                    "cacheWriteInputTokens": 7,
                },
                {
                    "model": "opus",
                    "inputTokens": 13,
                    "outputTokens": 3,
                    "cachedInputTokens": 4,
                },
            ],
        )
        event["modelUsage"]["opus"]["outputTokens"] = 8
        updated = read_usage(json.dumps(event), "claude_code", usage)
        self.assertEqual(updated[0], usage[0])
        self.assertEqual(updated[1]["outputTokens"], 8)
        self.assertEqual(updated[1]["inputTokens"], usage[1]["inputTokens"])

    def test_claude_result_with_only_aggregate_usage_keeps_model_unknown(self):
        event = {
            "type": "result",
            "usage": {
                "input_tokens": 6,
                "output_tokens": 4,
                "cache_read_input_tokens": 3,
                "cache_creation_input_tokens": 2,
            },
        }
        self.assertEqual(
            read_usage(json.dumps(event), "claude_code", []),
            [
                {
                    "model": None,
                    "inputTokens": 11,
                    "outputTokens": 4,
                    "cachedInputTokens": 3,
                    "cacheWriteInputTokens": 2,
                },
            ],
        )

    def test_codex_reports_only_turn_usage_and_preserves_failed_process_exit(self):
        events = [
            {"type": "item.completed", "item": {"text": "test response"}},
            {
                "type": "turn.completed",
                "usage": {
                    "input_tokens": 97,
                    "cached_input_tokens": 64,
                    "cache_write_input_tokens": 3,
                    "output_tokens": 15,
                    "reasoning_output_tokens": 5,
                },
            },
        ]
        trace = "\n".join(map(json.dumps, events)) + "\n"
        command = [
            sys.executable,
            "-c",
            f"print({trace!r}, end=''); raise SystemExit(17)",
        ]
        reporter = RunReporter(
            8076,
            "/api/v1/projects/demo/cards/42/runs",
            "fixture-token",
            "codex",
            (1, 2),
        )
        stdout = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        with (
            patch.object(reporter, "post", return_value=None) as post,
            redirect_stdout(stdout),
        ):
            self.assertEqual(run_agent(command, reporter), 17)

        snapshots = [json.loads(call.args[0]) for call in post.call_args_list]
        self.assertEqual(
            [report["state"] for report in snapshots], ["active", "finished"]
        )
        self.assertEqual([report["sequence"] for report in snapshots], [1, 2])
        self.assertEqual(snapshots[0]["runId"], snapshots[1]["runId"])
        self.assertEqual(snapshots[0]["estimateMinutes"], {"min": 1, "max": 2})
        self.assertIsNone(snapshots[1]["estimateMinutes"])
        self.assertEqual(
            snapshots[1]["usage"],
            [
                {
                    "model": None,
                    "inputTokens": 97,
                    "outputTokens": 15,
                    "cachedInputTokens": 64,
                    "cacheWriteInputTokens": 3,
                    "reasoningOutputTokens": 5,
                }
            ],
        )
        self.assertNotIn("test response", str(post.call_args_list))
        self.assertEqual(stdout.buffer.getvalue().decode(), trace)

    def test_finished_report_retries_same_snapshot_after_transient_failure(self):
        reporter = RunReporter(8076, "/example", "fixture-token", "codex", None)
        with patch.object(reporter, "post", side_effect=[503, None]) as post:
            reporter.send("finished")
        first, retry = post.call_args_list
        self.assertEqual(first, retry)
        self.assertEqual(json.loads(first.args[0])["sequence"], 1)


if __name__ == "__main__":
    unittest.main()
