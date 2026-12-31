"""Mail checks used by CI, standard library only. Passwords come from the environment.

  mailtest.py send FROM TO SUBJECT     submit over 465, certificate verified
  mailtest.py wait USER SUBJECT [FOLDER]
                                       read over 993 until SUBJECT is there (INBOX), as plain text
  mailtest.py refused USER             a wrong password is refused over 993
  mailtest.py webmail URL USER TO SUBJECT READ
                                       sign in to SnappyMail, open the message READ, send SUBJECT
  mailtest.py webmail-refused URL USER a wrong password is refused by SnappyMail

MAIL_HOST is the server name; its certificate is verified against the system store.
Each user's password is in PASSWORD_<local part, upper case>.
"""

import http.cookiejar
import imaplib
import json
import os
import smtplib
import ssl
import sys
import time
import urllib.request
from email.message import EmailMessage

BODY = "parewa-ci plain text body"


def password(user):
    return os.environ["PASSWORD_" + user.split("@")[0].upper()]


def imap(user, secret=None):
    client = imaplib.IMAP4_SSL(os.environ["MAIL_HOST"], 993, ssl_context=ssl.create_default_context(), timeout=30)
    client.login(user, secret or password(user))
    return client


def send(sender, recipient, subject):
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = sender, recipient, subject
    message.set_content(BODY)
    with smtplib.SMTP_SSL(os.environ["MAIL_HOST"], 465, context=ssl.create_default_context(), timeout=30) as smtp:
        smtp.login(sender, password(sender))
        smtp.send_message(message)
    print(f"sent {subject!r} from {sender} to {recipient}")


def wait(user, subject, folder="INBOX"):
    for _ in range(60):
        client = imap(user)
        if client.select(f'"{folder}"', readonly=True)[0] != "OK":
            sys.exit(f"{user} has no folder {folder!r}: {client.list()[1]}")
        found = client.search(None, "SUBJECT", f'"{subject}"')[1][0].split()
        if found:
            raw = client.fetch(found[-1], "(BODY.PEEK[])")[1][0][1]
            client.logout()
            if BODY.encode() not in raw or b"multipart/encrypted" in raw or b"pkcs7-mime" in raw:
                sys.exit(f"{subject!r} is not stored as readable text")
            print(f"{user} received {subject!r} as plain text")
            return
        client.logout()
        time.sleep(1)
    sys.exit(f"{subject!r} did not reach {folder!r} of {user}")


def refused(user):
    try:
        imap(user, "wrong-" + password(user))
    except imaplib.IMAP4.error:
        print("IMAP refused a wrong password")
        return
    sys.exit("IMAP accepted a wrong password")


class Webmail:
    """The JSON calls SnappyMail's own page makes."""

    def __init__(self, url):
        self.url = url.rstrip("/")
        self.opener = urllib.request.build_opener(
            urllib.request.ProxyHandler({}),
            urllib.request.HTTPSHandler(context=ssl.create_default_context()),
            urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
        self.token = self.app_data()["System"]["token"]

    def app_data(self):
        with self.opener.open(f"{self.url}/?/AppData/0/{time.time_ns()}/", timeout=30) as response:
            return json.load(response)

    def call(self, action, **values):
        request = urllib.request.Request(
            f"{self.url}/?/Json/&q[]=/0/", data=json.dumps({"Action": action, **values}).encode(),
            headers={"Content-Type": "application/json", "X-SM-Token": self.token})
        with self.opener.open(request, timeout=60) as response:
            return json.load(response)

    def sign_in(self, user, secret):
        reply = self.call("Login", Email=user, Password=secret)
        result = reply.get("Result")
        if isinstance(result, dict) and result.get("Auth"):
            self.token = result["System"]["token"]
            return True
        print("sign-in reply:", {k: reply.get(k) for k in ("code", "message", "messageAdditional")})
        return False


def webmail(url, user, recipient, subject, read):
    client = Webmail(url)
    if not client.sign_in(user, password(user)):
        sys.exit("SnappyMail sign-in failed")
    print(f"{user} signed in to SnappyMail")
    listed = client.call("MessageList", folder="INBOX", offset=0, limit=50)
    try:
        uid = next(m["uid"] for m in listed["Result"]["@Collection"] if m["subject"] == read)
    except (KeyError, TypeError, StopIteration):
        sys.exit(f"SnappyMail's INBOX does not show {read!r}: {json.dumps(listed)[:800]}")
    opened = client.call("Message", folder="INBOX", uid=uid)
    if BODY not in str((opened.get("Result") or {}).get("plain")):
        sys.exit(f"SnappyMail does not show the text of {read!r}: {json.dumps(opened)[:800]}")
    print(f"SnappyMail shows the text of {read!r}")
    sent = client.call("SendMessage", **{"from": user, "to": recipient, "subject": subject,
                                         "plain": BODY, "saveFolder": "Sent Items"})
    if sent.get("Result") is not True:
        sys.exit(f"SnappyMail did not send: {json.dumps(sent)[:500]}")
    print(f"SnappyMail sent {subject!r} to {recipient}")


def webmail_refused(url, user):
    if Webmail(url).sign_in(user, "wrong-" + password(user)):
        sys.exit("SnappyMail accepted a wrong password")
    print("SnappyMail refused a wrong password")


COMMANDS = {"send": send, "wait": wait, "refused": refused, "webmail": webmail, "webmail-refused": webmail_refused}

if __name__ == "__main__":
    COMMANDS[sys.argv[1]](*sys.argv[2:])
