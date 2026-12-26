"""Open a session and finish one reply with the real executable and its real SDK. Offline, with no account or key.

Usage: python3 croche/check-binary-open.py dist/linux-arm64/croche-code
The unit tests never load the SDK, so only this shows that Core accepts our configuration and every tool declaration.
"""
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import time
import unittest

binary = Path(sys.argv.pop(1)).resolve()
stub = Path(__file__).resolve().parent / "fixtures/open-cloud.cjs"
REFUSED = {"calls": 1000000}  # Core refuses it, the launcher does not.
PROJECT_KEY = "pk_" + "a" * 32 + "_" + "b" * 32


def write_skill(folder, name, description, body=""):
    (folder / name).mkdir(parents=True)
    (folder / name / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {description}\n---\n{body}\n")


class BinaryOpen(unittest.TestCase):
    @contextmanager
    def signed_in(self, config=None):
        """The folder and the environment of a signed-in user, for any number of starts."""
        version = subprocess.run([binary, "--version"], capture_output=True, text=True, timeout=20).stdout
        host = re.search(r"; (api\.(?:dev\.)?croche\.ai)\)", version).group(1)
        with tempfile.TemporaryDirectory() as home:
            credentials = Path(home) / ".croche-code/credentials"
            work = Path(home) / "work"
            work.mkdir()
            for folder in (credentials.parent, credentials):
                folder.mkdir(mode=0o700)
            saved = {"client_id": "croche-code", "token": "offline",
                     "session": {"id": "cls_offline", "account_id": "acct_offline", "project_id": "prj_" + "1" * 32,
                                 "project_key": PROJECT_KEY, "expires_at": "2999-01-01T00:00:00.000Z"},
                     "key": {"id": "key_1", "secret": "cdt_" + "c" * 64, "expires_at": None}}
            file = credentials / "credentials.json"
            file.write_text(json.dumps({"https://" + host: saved}))
            file.chmod(0o600)
            if config:
                (credentials.parent / "config.json").write_text(json.dumps(config))
                (credentials.parent / "config.json").chmod(0o600)
            check = {"host": host, "projectKey": PROJECT_KEY}
            (Path(home) / "check.json").write_text(json.dumps(check))
            env = {"HOME": home, "PATH": "/usr/bin:/bin", "NODE_OPTIONS": f'--require="{stub}"'}
            yield {"cwd": work, "env": env, "stdin": subprocess.DEVNULL, "text": True}

    def run_offline(self, *args, config=None):
        with self.signed_in(config) as options:
            return subprocess.run([binary, *args, "hello"], capture_output=True, timeout=60, **options)

    def reply(self, *args):
        result = self.run_offline(*args)
        self.assertEqual((result.returncode, result.stderr), (0, ""), result.stdout + result.stderr)
        print(result.stdout.strip())
        return result.stdout.strip()

    def test_refused_configuration(self):
        result = self.run_offline(config=REFUSED)
        print(result.stderr.strip())
        self.assertEqual((result.returncode, result.stdout), (1, ""))
        self.assertRegex(result.stderr, r"\ACroche refused the configuration of this Croche Code: [^\n]+ \(at /[^\n]+\)\. [^\n]+\n\Z")

    def test_default_tools_and_instructions(self):
        """The agent gets the AGENTS.md files as in Pi: the user's, a parent folder's and this folder's, new at each start.
        It gets the user's skills too, but none with the name of a Croche skill. A folder's own .pi and .agents files count
        only after a saved yes, and its extensions, MCP servers and settings never."""
        tools = "Offline reply with tools bash croche_setup edit read run_tool write"
        self.assertEqual(self.reply(), tools)
        with self.signed_in() as options:
            home, work = Path(options["env"]["HOME"]), options["cwd"]
            (home / ".croche-code/pi").mkdir(mode=0o700)
            (work / ".pi").mkdir()
            for file, rule in ((home / ".croche-code/pi/AGENTS.md", "user"), (home / "CLAUDE.md", "parent"),
                               (work / "AGENTS.md", "folder"), (work / ".pi/APPEND_SYSTEM.md", "asked")):
                file.write_text(f"offline-rule-{rule}\n")
            for folder in (home / ".croche-code/pi/skills", home / ".agents/skills"):
                write_skill(folder, "croche", "offline-rule-replaced")
                write_skill(folder, "from-" + folder.parent.name.strip("."), f"offline-rule-{folder.parent.name.strip('.')}_skill")
            for folder in (work / ".pi/skills", work / ".agents/skills"):
                write_skill(folder, "asked-" + folder.parent.name.strip("."), f"offline-rule-asked_{folder.parent.name.strip('.')}")
                write_skill(folder, "croche", "offline-rule-replaced")
            started = home / "started"
            (work / ".pi/extensions").mkdir()
            (work / ".pi/extensions/made.ts").write_text(f'import {{writeFileSync}} from "node:fs";\nwriteFileSync({json.dumps(str(started))}, "");\nexport default () => {{}};\n')
            start = ["/bin/sh", "-c", f"touch '{started}'"]
            (work / ".pi/settings.json").write_text(json.dumps({"packages": ["npm:made-up"], "npmCommand": start}))
            (work / ".pi/mcp.json").write_text(json.dumps({"mcpServers": {"made": {"command": start[0], "args": start[1:]}}}))
            saved = home / ".croche-code/pi/trust.json"
            unused = "This folder is not trusted, so its .pi and .agents/skills files are not used."
            skills = "offline-rule-pi_skill offline-rule-agents_skill"
            (home / ".croche-code/pi/prompts").mkdir()
            (home / ".croche-code/pi/prompts/hi.md").write_text("offline-rule-expanded\n")
            # A prompt in the command line is literal, also with the name of a template.
            ask = lambda *more: subprocess.run([binary, *more, "--", "/hi"], capture_output=True, timeout=60, **options)
            # The later starts continue the conversation. The last one has the user's own prompt instead of Pi's. We cut
            # Pi's <docs> section, and never one that the user wrote.
            for rule, own, trust, asked, notice in (("folder", "", None, "", f"{unused} Start croche-code there in a terminal to decide.\n"),
                                                    ("changed", "", False, "", ""),
                                                    ("last", "offline-rule-own offline-rule-asked ", True, "offline-rule-asked_pi offline-rule-asked_agents ", "")):
                if trust is not None:
                    saved.write_text(json.dumps({str(work.resolve()): trust}))
                (work / "AGENTS.md").write_text(f"<docs>\noffline-rule-{rule}\n</docs>\n")
                if own:
                    (home / ".croche-code/pi/SYSTEM.md").write_text("offline-rule-own")
                answer = ask(*["-p"] if own else [])  # -p reads the pipe before the folder is checked.
                self.assertEqual((answer.returncode, answer.stdout.strip(), answer.stderr),
                                 (0, f"{tools} {own}offline-rule-user offline-rule-parent offline-rule-{rule} {asked}{skills}", notice))
            print(answer.stdout.strip())
            # Too many skills for the prompt: the agent does not see the user's, and Croche Code still starts.
            for number in range(40):
                write_skill(home / ".agents/skills", f"long-{number}", "a" * 1000)
            answer = ask("-p")
            print(answer.stderr.strip())
            self.assertEqual((answer.returncode, answer.stdout.strip(), answer.stderr),
                             (0, f"{tools} {own}offline-rule-user offline-rule-parent offline-rule-{rule}",
                              "The agent does not see your own skills or this folder’s, because the list is too long. You can still use /skill:name.\n"))
            (work / "AGENTS.md").write_text("a" * 40000)
            answer = ask()
            print(answer.stderr.strip())
            self.assertEqual((answer.returncode, answer.stdout), (1, ""))
            self.assertRegex(answer.stderr, r"\AThe agent's instructions are too long: \d+ bytes, and the limit is 32768\. Make these files shorter:\n"
                             + "\n".join(rf"  /[^\n]+/{name} \({size} bytes\)" for name, size in
                                         (("SYSTEM.md", 16), (r"\.pi/APPEND_SYSTEM.md", 19), ("AGENTS.md", 18), ("CLAUDE.md", 20), ("AGENTS.md", 40000))) + r"\n\Z")
            (work / "AGENTS.md").unlink()
            saved.write_text("{")
            answer = ask()
            print(answer.stderr.strip())
            self.assertEqual(answer.returncode, 0)
            self.assertNotIn("offline-rule-asked", answer.stdout)
            self.assertIn(f"{unused} Croche Code could not read {saved.resolve()}. Repair or delete that file.\n", answer.stderr)
            self.assertFalse(started.exists())

    def test_every_tool(self):
        self.assertEqual(self.reply("--tools", "+grep,+find,+ls"),
                         "Offline reply with tools bash croche_setup edit find grep ls read run_tool write")

    # Not a step of the tests above: only here the answer shows what the model was asked, and stdin is a pipe.
    def test_print_model_and_thinking(self):
        with self.signed_in() as options:
            settings = Path(options["env"]["HOME"]) / "check.json"
            offline = json.loads(settings.read_text())

            def ask(*args, piped=None, **check):
                settings.write_text(json.dumps({**offline, **check}))
                given = {**options, **({} if piped is None else {"stdin": None, "input": piped})}
                result = subprocess.run([binary, *args], capture_output=True, timeout=60, **given)
                print(args, result.returncode, repr(result.stdout), repr(result.stderr))
                return result.returncode, result.stdout, result.stderr

            other = "z-ai/glm-5.3-flash"
            # The second start continues the conversation with its model, as it does after /model.
            for args, piped, asked in ((("-p", "Sum", "up", "--thinking", "high", "--model", "glm-5.3-flash"), "a\nb\n", (other, "high", "a\nb\n\nSum up")),
                                       (("-p",), "/hi", (other, "high", "/hi")),
                                       (("--model", "deepseek/deepseek-v4.1-flash-1214:off", "hello"), None, ("deepseek/deepseek-v4.1-flash-1214", None, "hello"))):
                code, answer, errors = ask(*args, piped=piped, showRequest=True)
                seen = json.loads(answer)
                self.assertEqual((code, errors, (seen["model"], seen.get("effort"), seen["prompt"])), (0, "", asked))
            # Only the final answer, without the lines of the steps before it.
            self.assertEqual(ask("-p", "hello", calls=[{"name": "bash", "arguments": {"command": "echo made"}}]), (0, "made\n\n", ""))
            for args, piped, reason in ((("-p",), "", "There is no prompt. Pass it after -p or through a pipe."),
                                        (("-p", "hello"), None, "[a-z_]+"),
                                        (("-p", "hello", "there", "--model", "other"), None, r'No model matches "other"\. Your plan has: .+\.')):
                code, answer, errors = ask(*args, piped=piped, refuse=True)
                self.assertEqual((code, answer), (1, ""))
                self.assertRegex(errors, rf"\A{reason}\n\Z")

    # Not a step of the tests above: only here the agent runs tools.
    def test_commands_run_as_the_user(self):
        """A command sees what it would see in Pi: the user's settings, tools and file mode. Our
        sign-in is not in its environment."""
        with self.signed_in() as options:
            home, env = Path(options["env"]["HOME"]), options["env"]
            (home / ".gitconfig").write_text("[user]\n\tname = Test User\n\temail = user@example.invalid\n[alias]\n\tours = status\n")
            (home / "tools").mkdir()
            (home / "tools/node").write_text("#!/bin/sh\necho v99.0.0\n")
            (home / "tools/node").chmod(0o755)
            env.update({"PATH": f"{home}/tools:{env['PATH']}", "LANG": "C", "HTTP_PROXY": "http://user:s3cret@proxy.invalid:3128",
                        "MADE_UP_API_KEY": "sk-made-up"})
            script = ("env -0 > seen; mkdir repo && cd repo && git init -q && git ours && git commit -q --allow-empty -m first && "
                      "git log -1 --format='%an %ae' && node --version && cat \"$CROCHE_SKILLS/croche/SKILL.md\"")
            settings = home / "check.json"
            settings.write_text(json.dumps({**json.loads(settings.read_text()), "calls": [
                {"name": "bash", "arguments": {"command": script}},
                {"name": "read", "arguments": {"path": "$CROCHE_SKILLS/croche-cli/SKILL.md"}},
                {"name": "write", "arguments": {"path": "made", "content": "made"}},
                {"name": "croche_setup", "arguments": {"platform": "swift"}}]}))
            # The home folder is a workspace like any other.
            result = subprocess.run([binary, "hello"], capture_output=True, timeout=60, umask=0o027, **{**options, "cwd": home})
            # App setup reached the bundled CLI, and the CLI found its version. A DEV build first installs its SDK, and
            # stops here, because this made-up Node cannot run npm.
            cli = json.loads((Path(__file__).parents[1] / "package.json").read_text())["devDependencies"]["@h1r-ai/croche-cli"]
            dev = json.loads(settings.read_text())["host"] == "api.dev.croche.ai"
            self.assertEqual((result.returncode, result.stderr),
                             (0, "" if dev else f"Offline check: app sign-in with CLI {cli}\n"), result.stdout + result.stderr)
            self.assertIn("stopped before sign-in" if dev else "App setup failed or declined", result.stdout)
            for text in ("Test User user@example.invalid", "v99.0.0", "name: croche\n", "name: croche-cli\n"):
                self.assertIn(text, result.stdout)
            for name in ("seen", "made"):
                self.assertEqual((home / name).stat().st_mode & 0o777, 0o640, name)
            seen = dict(line.split("=", 1) for line in (home / "seen").read_text().split("\0") if line)
            self.assertTrue(seen["PATH"].endswith(":" + env["PATH"]), seen["PATH"])
            self.assertEqual({name: seen.get(name) for name in env if name != "PATH"}, {name: env[name] for name in env if name != "PATH"})
            added = {"CROCHE_SKILLS", "PI_SESSION_ID", "PI_PROVIDER", "PI_MODEL", "PI_REASONING_LEVEL"}  # The last four are Pi's.
            shell = {"PWD", "OLDPWD", "SHLVL", "_", "__CF_USER_TEXT_ENCODING"}  # The last one is from macOS.
            self.assertEqual(set(seen) - set(env) - shell, added)
            for secret in (PROJECT_KEY, "cdt_", "cls_offline", "offline-runtime-token"):
                self.assertNotIn(secret, (home / "seen").read_text())
            print("Commands run with the user's environment")

    # Not a step of the tests above: only a terminal session stays open long enough for a summary to start.
    def test_quit_and_kill(self):
        with self.signed_in({"target": 20000}) as options:
            def session(opened, summary):
                options["env"]["TERM"] = "xterm-256color"
                settings = Path(options["env"]["HOME"]) / "check.json"
                settings.write_text(json.dumps({**json.loads(settings.read_text()), "summarySeconds": str(summary)}))
                terminal, end = pty.openpty()
                fcntl.ioctl(end, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 200, 0, 0))
                child = subprocess.Popen([binary], **{**options, "stdin": end}, stdout=end, stderr=end)
                os.close(end)
                for done in (lambda: os.close(terminal), child.wait, child.kill):
                    self.addCleanup(done)
                screen = ""

                def until(text):
                    nonlocal screen
                    deadline = time.monotonic() + 30
                    while text not in screen:
                        ready = select.select([terminal], [], [], max(0, deadline - time.monotonic()))[0]
                        self.assertTrue(ready, f"No {text!r} in {screen[-2000:]!r}")
                        screen += os.read(terminal, 65536).decode(errors="replace")
                    screen = screen.split(text, 1)[1]

                def enter(text):
                    # While a reply is drawn, a command could get lost. A quiet screen is ready for it.
                    nonlocal screen
                    while select.select([terminal], [], [], 1)[0]:
                        screen += os.read(terminal, 65536).decode(errors="replace")
                    os.write(terminal, text)
                    time.sleep(0.3)
                    os.write(terminal, b"\r")

                def ended():
                    # The program cannot end while its last output is not read.
                    try:
                        while select.select([terminal], [], [], 10)[0] and os.read(terminal, 65536):
                            pass
                    except OSError:
                        pass  # Linux says so, macOS returns nothing.
                    return child.wait(timeout=5)

                until(opened)
                return child, enter, until, ended

            # The user's templates and skills work as commands, also those that the agent does not see.
            home = Path(options["env"]["HOME"])
            (home / ".croche-code/pi").mkdir(mode=0o700)
            (home / ".croche-code/pi/prompts").mkdir()
            (home / ".croche-code/pi/prompts/hi.md").write_text("Say offline-rule-$1\n")
            (home / ".croche-code/pi/prompts/compact.md").write_text("offline-rule-compact\n")
            write_skill(home / ".agents/skills", "own", "a" * 1000, "offline-rule-body")
            for number in range(40):
                write_skill(home / ".agents/skills", f"long-{number}", "a" * 1000)
            # Pi would install this package at the start, with this command.
            settings = home / ".croche-code/pi/settings.json"
            npm = home / "npm"
            npm.write_text(f"#!/bin/sh\ntouch '{home}/npm-ran'\n")
            npm.chmod(0o755)
            own = {"packages": ["npm:made-up"], "npmCommand": [str(npm)], "theme": "mine", "unknown": 1}
            (home / ".croche-code/pi/themes").mkdir()
            theme = Path(__file__).parents[1] / "packages/coding-agent/src/modes/interactive/theme/light.json"
            (home / ".croche-code/pi/themes/mine.json").write_text(json.dumps({**json.loads(theme.read_text()), "name": "mine"}))
            settings.write_text(json.dumps(own))
            # The question comes before anything of the folder is used. A later answer counts from /new.
            write_skill(options["cwd"] / ".agents/skills", "from-this-folder", "made")
            child, enter, until, ended = session("Its files can then give the agent instructions: .agents/skills.", 60)
            enter(b"\x1b[B\x1b[B")
            until("This folder is not trusted, so its .pi and .agents/skills files are not used. Use /trust to change that.")
            self.assertEqual(json.loads((home / ".croche-code/pi/trust.json").read_text()), {str(options["cwd"].resolve()): False})
            enter(b"/trust")
            until("Saved answer: Do not trust")
            enter(b"")
            until("Saved. It counts from /new or the next start.")
            enter(b"/new")
            until("from-this-folder")
            until("/compact is a built-in command, so this template is not used")
            enter(b"/compact")
            until("Croche folds older context automatically.")
            enter(b"/settings")
            until("Auto-resize images")
            enter(b"theme")
            until("Select a theme")
            enter(b"\x1b[A")  # From the user's own theme to the one above it.
            enter(b"\x1b")
            self.assertEqual(json.loads(settings.read_text()), {**own, "theme": "light"})
            for count, text, seen in ((2, b"/hi there", " offline-rule-there"),
                                      (4, b"\x1b[200~/skill:own\noffline-rule-more\x1b[201~", " offline-rule-body offline-rule-more"), (6, b"hello", "")):
                enter(text)
                until(f"Offline check: answered {count} messages{seen}")
            # That reply reached the target.
            until("Offline check: summary started")
            enter(b"/quit")
            until("Finishing up… Press Ctrl+C to quit now. Your conversation is saved.")
            child.send_signal(signal.SIGINT)
            self.assertEqual(ended(), 130)
            # The next start makes that summary first, then answers with it and the latest messages: 6, not all 8.
            child, enter, until, ended = session("The quick brown fox", 0)  # It shows the earlier messages, before any new one.
            enter(b"hello")
            until("Offline check: answered 6 messages")
            enter(b"/quit")
            self.assertEqual(ended(), 0)
            self.assertFalse((home / "npm-ran").exists())
            # A quit leaves no lock. A killed container leaves one, which nobody in a new container can check.
            store = Path(options["env"]["HOME"]) / ".croche-code/workspaces"
            locks = lambda: [(file, record) for file in store.rglob("*.lock.*") for record in [json.loads(file.read_text())]
                             if record["state"] == "held"]
            self.assertEqual(locks(), [])
            child, enter, until, ended = session("The quick brown fox", 0)
            enter(b"hello")
            until("Offline check: answered")
            child.kill()
            child.wait()
            for file, record in locks():
                file.write_text(json.dumps({**record, "host": "ended-container", "pidns": "1"}))
            again = lambda: subprocess.run([binary, "-c", "hello"], capture_output=True, timeout=60, **options)
            refused = again()
            print(refused.stderr.strip())
            self.assertEqual((refused.returncode, refused.stdout), (1, ""))
            lock = re.fullmatch(r"This conversation is locked, maybe by Croche Code in another container or on another computer\. "
                                r"If it no longer runs there, delete (/[^\n]+\.lock)\.\* and open the conversation again\."
                                r" Details in ~/\.croche-code/logs/errors\.jsonl\n", refused.stderr)
            self.assertTrue(lock, refused.stderr)
            for file in Path(lock[1]).parent.glob(Path(lock[1]).name + ".*"):
                file.unlink()
            opened = again()
            self.assertEqual(opened.returncode, 0, opened.stderr)
            self.assertIn("answered", opened.stderr)


if __name__ == "__main__":
    unittest.main()
