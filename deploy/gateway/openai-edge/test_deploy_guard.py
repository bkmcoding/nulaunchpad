"""Regression tests for the account guard in deploy.sh.

The guard exists because wrangler publishes into whichever account the
credential resolves to. This machine's login is the `wab` account, while the
Worker, its `llm-api.bkmcoding.com/*` route and the `bkmcoding.com` zone live in
`ae27c0d0074ef5a23af68a7a48f999e0`; a deploy from the wrong account would publish
a second Worker with no zone to route it and still report success.

Each test runs the real deploy.sh with a stub wrangler (via WRANGLER=). The stub
records every verb it is called with, so "before any upload" is asserted from
what actually ran rather than assumed. No Cloudflare account or network is used;
node and npx must be installed, because the script requires them.

Run from the repository root:

    python3 -m unittest discover -s deploy/gateway/openai-edge -p 'test_*.py' -v
"""

import os
import subprocess
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "deploy.sh"

ACCOUNT = "ae27c0d0074ef5a23af68a7a48f999e0"
OTHER = "d15b0ba40c224e8a9ed5fc4b81ffcac8"

# A wrangler stand-in: note what it was asked to do, answer `whoami` with the
# accounts the credential is meant to hold, and swallow the secret bodies.
STUB = """#!/usr/bin/env bash
printf '%s %s\\n' "$1" "${CLOUDFLARE_ACCOUNT_ID:-}" >>"$STUB_LOG"
case "$1" in
  whoami) printf '%s\\n' "$STUB_WHOAMI" ;;
  secret) cat >/dev/null ;;
esac
exit 0
"""

# Variables the guard reads. They are cleared from the inherited environment so
# a developer's shell cannot decide what the test proves.
CLEARED = (
    "CF_API_TOKEN",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
    "LITELLM_KEY",
    "GATEWAY_SKIP_PROVISION",
)


class AccountGuardTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        tmp = Path(self._tmp.name)
        self.log = tmp / "calls.log"
        self.log.touch()
        self.stub = tmp / "wrangler"
        self.stub.write_text(STUB)
        self.stub.chmod(0o755)
        # deploy.sh sources EDGE_ENV_FILE when it exists; an empty file keeps a
        # developer's .local/openai-edge.env out of the run.
        empty = tmp / "empty.env"
        empty.write_text("")
        self.env = {k: v for k, v in os.environ.items() if k not in CLEARED}
        self.env.update(
            WRANGLER=str(self.stub),
            STUB_LOG=str(self.log),
            EDGE_ENV_FILE=str(empty),
        )

    def tearDown(self):
        self._tmp.cleanup()

    def run_deploy(self, *args, whoami="", **env):
        return subprocess.run(
            ["bash", str(SCRIPT), *args],
            cwd=HERE,
            env=dict(self.env, STUB_WHOAMI=whoami, **env),
            capture_output=True,
            text=True,
            timeout=120,
        )

    def uploads(self):
        """The verbs that would change the account, with the account they saw."""
        return [
            line
            for line in self.log.read_text().splitlines()
            if line.split() and line.split()[0] in {"deploy", "secret"}
        ]

    def test_credential_without_the_account_fails_preflight(self):
        result = self.run_deploy("--check", whoami=f"| wab | {OTHER} |")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("cannot reach account", result.stderr)
        self.assertIn(ACCOUNT, result.stderr)
        self.assertNotIn("preflight ok", result.stdout)

    def test_wrong_account_stops_before_any_upload(self):
        result = self.run_deploy(
            whoami=f"| wab | {OTHER} |",
            GATEWAY_SKIP_PROVISION="1",
            CF_ACCESS_CLIENT_ID="id",
            CF_ACCESS_CLIENT_SECRET="secret",
        )
        self.assertNotEqual(result.returncode, 0)
        # Named, not just non-zero: a crash anywhere in the script would leave no
        # uploads either, and this test has to fail for the guard's reason.
        self.assertIn("cannot reach account", result.stderr)
        self.assertEqual(
            self.uploads(), [], "a deploy or secret upload ran before the guard"
        )

    def test_credential_with_the_account_passes_preflight(self):
        result = self.run_deploy("--check", whoami=f"| gateway | {ACCOUNT} |")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("preflight ok", result.stdout)
        self.assertIn(f"account : {ACCOUNT}", result.stdout)
        self.assertEqual(self.uploads(), [], "--check must not touch the account")

    def test_passing_credential_pins_the_account_for_the_uploads(self):
        result = self.run_deploy(
            whoami=f"| gateway | {ACCOUNT} |",
            GATEWAY_SKIP_PROVISION="1",
            CF_ACCESS_CLIENT_ID="id",
            CF_ACCESS_CLIENT_SECRET="secret",
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        uploads = self.uploads()
        self.assertTrue(uploads, "the guard passed but nothing was uploaded")
        for line in uploads:
            verb, _, seen = line.partition(" ")
            self.assertEqual(seen, ACCOUNT, f"{verb} was handed account {seen}")

    def test_missing_credential_is_not_reported_as_a_wrong_account(self):
        result = self.run_deploy("--check", whoami="")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("no Cloudflare account for this credential", result.stderr)

    def test_explicit_pin_for_another_account_fails(self):
        result = self.run_deploy(
            "--check", whoami=f"| gateway | {ACCOUNT} |", CLOUDFLARE_ACCOUNT_ID=OTHER
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("CLOUDFLARE_ACCOUNT_ID", result.stderr)
        self.assertNotIn("preflight ok", result.stdout)


if __name__ == "__main__":
    unittest.main()
