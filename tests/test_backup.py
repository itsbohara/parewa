"""Backup, upload-only credentials and restore, against a real Stalwart and a local S3 stand-in.

Same requirements as test_install.py (STALWART, STALWART_CLI, PEBBLE). The S3
stand-in checks which access key is used, not request signatures.
    python3 tests/test_backup.py
"""
import imaplib, json, os, re, shutil, ssl, subprocess, sys, threading, time, unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from xml.sax.saxutils import escape

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_install
from test_install import CLI, PEBBLE, ROOT, STALWART

sys.path.insert(0, str(ROOT))
import backup
from install import Failure

SECRET = "dummy-upload-secret"


class FakeS3(ThreadingHTTPServer):
    """Key "uploader" may only PUT; key "reader" may also list and download."""
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), S3Request)
        self.objects, self.log = {}, []
        threading.Thread(target=self.serve_forever, daemon=True).start()


class S3Request(BaseHTTPRequestHandler):
    def reply(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("ETag", '"0"')
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        user = re.search(r"Credential=([^/]+)/", self.headers.get("Authorization", ""))
        user = user[1] if user else None
        url = urllib.parse.urlsplit(self.path)
        key = urllib.parse.unquote(url.path).removeprefix("/parewa-test").lstrip("/")
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        self.server.log.append((user, self.command, key))
        if self.command == "PUT" and self.headers.get("Content-Type") == "application/x-www-form-urlencoded":
            self.reply(400)  # moto decodes such a body and stores something else
        elif user == "uploader" and self.command == "PUT":
            self.server.objects[key] = body
            self.reply(200)
        elif user == "reader" and self.command == "GET" and key:
            self.reply(200, self.server.objects[key]) if key in self.server.objects else self.reply(404)
        elif user == "reader" and self.command == "GET":
            prefix = urllib.parse.parse_qs(url.query).get("prefix", [""])[0]
            items = "".join(f"<Contents><Key>{escape(k)}</Key></Contents>"
                            for k in sorted(self.server.objects) if k.startswith(prefix))
            self.reply(200, f"<ListBucketResult>{items}</ListBucketResult>".encode())
        else:
            self.reply(403, b"<Error><Code>AccessDenied</Code></Error>")

    do_GET = do_PUT = do_HEAD = do_DELETE = do_POST = handle_any

    def log_message(self, *args):
        pass


@unittest.skipUnless(STALWART and CLI and PEBBLE, "set STALWART, STALWART_CLI and PEBBLE")
class BackupAndRestore(test_install.Harness):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.s3 = FakeS3()
        with (cls.project / ".env").open("a") as f:
            f.write("BACKUP_BUCKET=parewa-test\nBACKUP_REGION=us-east-1\nBACKUP_ACCESS_KEY_ID=uploader\n"
                    f"BACKUP_ENDPOINT=http://127.0.0.1:{cls.s3.server_address[1]}\n")
        cls.env["BACKUP_SECRET_ACCESS_KEY"] = SECRET

    @classmethod
    def tearDownClass(cls):
        cls.s3.shutdown()
        cls.s3.server_close()
        super().tearDownClass()

    def script(self, name, *args, **env):
        return subprocess.run([sys.executable, str(self.project / name), *args], env=dict(self.env, **env),
                              capture_output=True, text=True, timeout=600, stdin=subprocess.DEVNULL)

    def ok(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def subjects(self):
        with imaplib.IMAP4_SSL("127.0.0.1", 993, ssl_context=ssl._create_unverified_context()) as imap:
            imap.login("admin@example.test", self.admin())
            imap.select("INBOX")
            found = imap.search(None, "ALL")[1][0].split()
            return [imap.fetch(n, "(BODY[HEADER.FIELDS (SUBJECT)])")[1][0][1].decode().strip() for n in found]

    def manifests(self):
        return sorted(k for k in self.s3.objects if k.endswith("/manifest.json"))

    def test_1_install_configures_encrypted_upload_only_backups(self):
        out = self.ok(self.install())
        self.assertIn("OFF THIS SERVER", out)
        self.assertNotIn(SECRET, out + (self.fake / "calls.log").read_text() + (self.project / ".env").read_text())
        self.assertIn("backup.py", (Path(self.tmp) / "parewa-backup.service").read_text())
        self.assertIn("03:30:00 UTC", (Path(self.tmp) / "parewa-backup.timer").read_text())
        retention = json.loads(self.cli("get", "DataRetention", "--json"))
        self.assertEqual(retention["backupTarget"]["@type"], "S3")
        self.assertTrue(retention["backupEncryptionKey"])
        self.ok(self.install("--force"))
        self.assertEqual(len(self.ids("SymmetricKey")), 1)

    def test_2_backup_now_is_encrypted_and_only_uploads(self):
        self.send("admin@example.test")
        self.until(lambda: any("test" in s for s in self.subjects()), "local delivery")
        webmail = self.fake / "var/lib/snappymail/_data_/contacts.txt"
        webmail.write_text("webmail-only-data")
        self.ok(self.script("backup.py", "--now"))
        self.assertTrue(self.manifests())
        self.assertTrue([k for k in self.s3.objects if "/webmail/" in k])
        self.assertEqual({(user, method) for user, method, _ in self.s3.log}, {("uploader", "PUT")})
        everything = b"".join(self.s3.objects.values())
        self.assertNotIn(b"webmail-only-data", everything)

    def test_3_restore_onto_a_clean_server(self):
        type(self).old_key = Path(self.tmp) / "offline_key"
        self.old_key.write_text((self.project / "secrets/backup_key").read_text())
        old_password = self.admin()
        # Lose the server: data, webmail data and every secret.
        self.ok(subprocess.run([sys.executable, str(self.project / "tests/fake_compose.py"), "rm"],
                               env=self.env, capture_output=True, text=True))
        shutil.rmtree(self.fake / "db")
        shutil.rmtree(self.fake / "var")
        shutil.rmtree(self.project / "secrets")
        for directory in ("var/lib/stalwart", "var/lib/snappymail"):
            (self.fake / directory).mkdir(parents=True)
        self.ok(self.install())
        self.assertNotEqual(self.admin(), old_password)
        self.assertEqual(self.subjects(), [])
        # The new server uploads its own, newer backup with another key. Restore must skip it.
        time.sleep(1)
        self.ok(self.script("backup.py", "--now"))
        read = dict(RESTORE_ACCESS_KEY_ID="reader", RESTORE_SECRET_ACCESS_KEY="dummy-read-secret")
        self.assertGreaterEqual(len(self.ok(self.script("restore.py", "--list", **read)).split()), 2)

        wrong = Path(self.tmp) / "wrong_key"
        wrong.write_text("A" * 43 + "=")
        refused = self.script("restore.py", "--key-file", str(wrong), "--yes", **read)
        self.assertNotEqual(refused.returncode, 0)
        self.assertIn("opens none", refused.stderr)
        self.assertEqual((self.fake / "stalwart.mode").read_text(), "normal")

        out = self.ok(self.script("restore.py", "--key-file", str(self.old_key), "--yes", **read))
        self.assertIn("made with another key", out)
        (self.project / "secrets/admin_password").write_text(old_password)
        self.assertEqual(self.subjects(), ["Subject: test"])
        self.assertEqual((self.fake / "var/lib/snappymail/_data_/contacts.txt").read_text(), "webmail-only-data")
        self.assertEqual((self.project / "secrets/backup_key").read_text(), self.old_key.read_text())
        self.assertFalse((self.project / "secrets/restore_key").exists())
        self.assertFalse((self.project / ".cache/restore").exists())

    def test_4_restore_needs_confirmation(self):
        result = self.script("restore.py", "--key-file", str(self.old_key), "--from", self.tmp)
        self.assertIn("not confirmed", result.stderr)

    def test_5_turning_backups_off(self):
        env = self.project / ".env"
        env.write_text(env.read_text().replace("BACKUP_BUCKET=parewa-test", "BACKUP_BUCKET="))
        self.ok(self.install())
        self.assertEqual(json.loads(self.cli("get", "DataRetention", "--json"))["backupTarget"]["@type"], "Disabled")
        self.assertFalse((Path(self.tmp) / "parewa-backup.timer").exists())


class Archive(unittest.TestCase):
    def test_tampering_and_wrong_key_are_refused(self):
        blob = backup.encrypt(b"secret mail" * 100, "key-one")
        self.assertNotIn(b"secret mail", blob)
        self.assertEqual(backup.decrypt(blob, "key-one"), b"secret mail" * 100)
        changed = blob[:40] + bytes([blob[40] ^ 1]) + blob[41:]
        for data, key in ((blob, "key-two"), (changed, "key-one")):
            with self.assertRaises(Failure):
                backup.decrypt(data, key)


if __name__ == "__main__":
    unittest.main()
