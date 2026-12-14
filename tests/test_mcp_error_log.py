"""Allowlisted private diagnostics for remote NDA Harness MCP servers."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from nda_harness.mcp_error_log import HINDSIGHT, record_failure


class McpErrorLogTests(unittest.TestCase):
    def test_records_only_allowlisted_remote_server_events(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            state, package = root / 'state', root / 'package'
            state.mkdir(mode=0o700)
            (state / 'logs').mkdir(mode=0o700)
            package.mkdir()
            (package / 'nda-plugin.json').write_text(json.dumps({'version': '1.2.3'}))
            rows = []
            with patch('nda_harness.mcp_error_log._append', side_effect=lambda _state, line: rows.append(json.loads(line))):
                self.assertEqual(record_failure(state, package, 'codex', HINDSIGHT, 'recall', 'timeout'), 'recorded')
                self.assertEqual(record_failure(state, package, 'codex', 'nda-harness-nda-rag', 'search_docs', 'transport_error'), 'invalid_event')
                self.assertEqual(record_failure(state, package, 'codex', 'nda-harness-jev', 'select_skills', 'timeout'), 'invalid_event')
            self.assertEqual([row['server'] for row in rows], [HINDSIGHT])


if __name__ == '__main__':
    unittest.main()
