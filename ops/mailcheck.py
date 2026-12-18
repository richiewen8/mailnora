"""Deliver one uniquely tagged message to a dedicated test mailbox and read it back."""
import argparse
from email.message import EmailMessage
from email.parser import BytesHeaderParser
from email.utils import formatdate, make_msgid
import getpass
import imaplib
import os
import smtplib
import ssl
import time


def check(host, mailbox, password, timeout, context, existing_id=None):
    message = EmailMessage()
    message["From"] = message["To"] = mailbox
    message["Date"] = formatdate(localtime=True)
    message["Message-ID"] = existing_id or make_msgid(domain=mailbox.rsplit("@", 1)[1])
    message["Subject"] = "TrustForge delivery check"
    message.set_content("Automated mailbox delivery check. Safe to delete.")
    with imaplib.IMAP4_SSL(host, 993, ssl_context=context, timeout=15) as inbox:
        inbox.login(mailbox, password)
        if inbox.select("INBOX", readonly=True)[0] != "OK":
            raise RuntimeError("Cannot open INBOX")
        if existing_id is None:
            with smtplib.SMTP_SSL(host, 465, context=context, timeout=15) as smtp:
                smtp.login(mailbox, password)
                smtp.send_message(message)
        start = time.monotonic()
        while True:
            status, counts = inbox.select("INBOX", readonly=True)
            if status != "OK":
                raise RuntimeError("IMAP select failed")
            count = int(counts[0])
            if count:
                status, rows = inbox.fetch(f"{max(1, count - 49)}:*",
                                           "(BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])")
                if status != "OK":
                    raise RuntimeError("IMAP header fetch failed")
                for row in rows:
                    if isinstance(row, tuple):
                        headers = BytesHeaderParser().parsebytes(row[1])
                        if headers.get("Message-ID") == message["Message-ID"]:
                            return str(message["Message-ID"])
            if time.monotonic() - start >= timeout:
                raise TimeoutError("SMTP accepted the message but it was not found in INBOX")
            time.sleep(2)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("host")
    parser.add_argument("mailbox")
    parser.add_argument("--timeout", type=int, default=90)
    parser.add_argument("--ca-file")
    args = parser.parse_args()
    if args.mailbox.count("@") != 1 or any(c in args.mailbox for c in "\r\n, <>"):
        parser.error("Provide a single test mailbox address")
    secret = os.environ.pop("MAILCHECK_PASSWORD", None) or getpass.getpass("Mailbox password: ")
    check(args.host, args.mailbox, secret, args.timeout, ssl.create_default_context(cafile=args.ca_file))
    print("SMTP to IMAP delivery confirmed")
