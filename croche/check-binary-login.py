"""Offline check of the sign-in and sign-out of the executable. Works on DEV and production builds."""
import json
import os
from pathlib import Path
import pty
import re
import socketserver
import subprocess
import sys
import tempfile
import threading
import unittest

binary = Path(sys.argv.pop(1)).resolve()
stub = Path(__file__).resolve().parent / "fixtures/device-cloud.cjs"
version = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=20).stdout
host = re.search(r"; api\.((?:dev\.)?croche\.ai)\)", version).group(1)


class BinaryLogin(unittest.TestCase):
    def launch(self, *args):
        with tempfile.TemporaryDirectory() as home:
            work = Path(home) / "work"
            work.mkdir()
            (Path(home) / "check.json").write_text(json.dumps({"host": host}))
            env = {"HOME": home, "PATH": "/usr/bin:/bin", "NODE_OPTIONS": f'--require="{stub}"'}
            master, slave = pty.openpty()
            try:
                os.write(master, b"n\n")
                result = subprocess.run([binary, *args], cwd=work, env=env, stdin=slave,
                                        capture_output=True, text=True, timeout=20)
            finally:
                os.close(master)
                os.close(slave)
            self.assertNotIn("requires the Croche login SDK", result.stderr)
            self.assertNotIn("Offline check:", result.stderr)
            # Either the stub grant expired or the user declined.
            self.assertEqual(result.returncode, 1, result.stderr)
            log = Path(home) / ".croche-code/logs/errors.jsonl"
            return result.stderr, log.exists()

    def test_login(self):
        line = f"Open https://studio.{host}/activate and enter TEST-ONLY to sign in to Croche Code."
        output, logged = self.launch("login")
        self.assertIn(line, output.splitlines())
        self.assertTrue(logged)
        print(line)

    def test_plain_start(self):
        prompt = "Sign in to Croche Code using your plan’s weekly development allowance? [y/N]"
        output, logged = self.launch()
        self.assertIn(prompt, output)
        # Answering no ends with one plain line, not with a failure report or a line in the log.
        self.assertFalse(logged)
        self.assertEqual(output.split("[y/N] ")[-1].strip(), "Run croche-code login to sign in.")
        self.assertNotIn("failed", output)
        print(prompt)

    def test_sign_out(self):
        """`logout` of the real program reaches both sign-ins. Offline it removes both and says so."""
        cloud, token = f"https://api.{host}", "cs_" + "b" * 64
        with tempfile.TemporaryDirectory() as home:
            root = Path(home).resolve() / ".croche-code"
            config = "Library/Application Support/croche" if sys.platform == "darwin" else ".config/croche"
            files = {
                root / "credentials/credentials.json": {cloud: {"client_id": "croche-code", "token": token, "session": {}}},
                root / f"app-login-{'1' * 64}" / config / "credentials.json":
                    {"kind": "cli_session", "token": token, "cloud_origin": cloud, "scopes": []}}
            for path, saved in files.items():
                path.parent.mkdir(parents=True)
                path.write_text(json.dumps(saved))
                path.chmod(0o600)
            for folder in [root, *(p for p in root.rglob("*") if p.is_dir())]:
                folder.chmod(0o700)
            env = {"HOME": home, "PATH": "/usr/bin:/bin", "NODE_OPTIONS": f'--require="{stub.with_name("offline.cjs")}"'}
            result = subprocess.run([binary, "logout"], cwd=home, env=env, stdin=subprocess.DEVNULL,
                                    capture_output=True, text=True, timeout=20)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stderr.splitlines()[-1], "Until then, apps that Croche Code set up here keep working.")
            self.assertEqual(result.stderr.splitlines()[-2],
                             "Removed from this computer, but Croche Cloud did not confirm the end of your Croche Code sign-in "
                             "and your app sign-in. End them in Studio under Account, Signed-in devices: "
                             f"https://studio.{host}")
            left = [str(p) for p in Path(home).rglob("*") if p.is_file() and token.encode() in p.read_bytes()]
            self.assertEqual(left, [])
            self.assertNotIn(token, result.stdout + result.stderr)

    def test_proxy(self):
        """HTTPS_PROXY alone is enough, its address is in no message or log, and the user
        reads what cannot be reached."""
        asked, closes = [], False

        class Refuse(socketserver.StreamRequestHandler):
            def handle(self):
                asked.append(self.rfile.readline().decode().split(" HTTP/")[0])
                if closes:
                    return
                while self.rfile.readline().strip():
                    pass
                self.wfile.write(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n")

        api, unusable = f"api.{host}", "is not a proxy address like http://host:port"
        with socketserver.ThreadingTCPServer(("127.0.0.1", 0), Refuse) as proxy:
            threading.Thread(target=proxy.serve_forever, daemon=True).start()
            port = proxy.server_address[1]
            address = f"http://user:s3cret@127.0.0.1:{port}"
            for title, env, tunnels, direct, line in (
                    ("proxy", {"HTTPS_PROXY": address}, [f"CONNECT {api}:443"], False, False),
                    # One try and an end, not a loop: this also happens with http:// for a proxy that speaks TLS.
                    ("closes", {"HTTPS_PROXY": address}, [f"CONNECT {api}:443"], False, False),
                    ("HTTP_PROXY alone", {"HTTP_PROXY": address}, [f"CONNECT {api}:443"], False, False),
                    ("NO_PROXY", {"HTTPS_PROXY": address, "NO_PROXY": api}, [], True, False),
                    ("unusable", {"HTTPS_PROXY": f"http://user:s3cret@:{port}bad"}, [], True, True),
                    ("none", {}, [], True, False)):
                with self.subTest(title), tempfile.TemporaryDirectory() as home:
                    asked.clear()
                    closes = title == "closes"
                    named = " and your proxy settings (HTTPS_PROXY, HTTP_PROXY, NO_PROXY)" if env and not line else ""
                    (Path(home) / "check.json").write_text(json.dumps({"proxyPort": port}))
                    env = {"HOME": home, "PATH": "/usr/bin:/bin", "NODE_OPTIONS": f'--require="{stub.with_name("offline.cjs")}"', **env}
                    result = subprocess.run([binary, "login"], cwd=home, env=env, stdin=subprocess.DEVNULL,
                                            capture_output=True, text=True, timeout=20)
                    logs = "".join(p.read_text() for p in Path(home).rglob("*") if p.is_file())
                    self.assertEqual(result.returncode, 1, result.stderr)
                    self.assertEqual(asked, tunnels, result.stderr)
                    self.assertEqual(f"refused a connection to {api}:443" in result.stderr, direct, result.stderr)
                    self.assertEqual(unusable in result.stderr, line, result.stderr)
                    self.assertEqual(result.stderr.splitlines()[-1],
                                     f"Croche Cloud cannot be reached. Check your internet connection{named}.")
                    self.assertIn("cloud_unreachable", logs)
                    for secret in ("s3cret", "127.0.0.1"):
                        self.assertNotIn(secret, result.stdout + result.stderr + logs)


if __name__ == "__main__":
    unittest.main()
