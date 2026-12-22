#!/usr/bin/env python3
"""Send mail over QQ Mail's SMTP. Credentials are read from .secrets/mail.json (host/port/user/password/to).

Usage: python3 send_mail.py --subject "Subject" --body-file /tmp/x.md [--to a@b.com]
       python3 send_mail.py --subject "Subject" --body "body text"
"""
import argparse
import json
import smtplib
import ssl
import sys
from email.message import EmailMessage
from pathlib import Path

CFG = Path(__file__).resolve().parent.parent / '.secrets' / 'mail.json'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--subject', required=True)
    ap.add_argument('--body')
    ap.add_argument('--body-file')
    ap.add_argument('--to')
    a = ap.parse_args()

    if not CFG.is_file():
        sys.exit(f'ERROR: missing credentials file {CFG} (needs host/port/user/password/to)')
    cfg = json.loads(CFG.read_text(encoding='utf-8'))
    for k in ('host', 'user', 'password'):
        if not cfg.get(k):
            sys.exit(f'ERROR: credentials missing field {k} ({CFG})')

    body = a.body
    if a.body_file:
        body = Path(a.body_file).read_text(encoding='utf-8')
    if not body:
        sys.exit('ERROR: --body or --body-file is required')
    to = a.to or cfg.get('to')
    if not to:
        sys.exit('ERROR: no recipient (--to or the to field in mail.json)')

    msg = EmailMessage()
    msg['Subject'] = a.subject
    msg['From'] = cfg['user']
    msg['To'] = to
    msg.set_content(body)

    host = cfg.get('host', 'smtp.qq.com')
    port = int(cfg.get('port', 465))
    try:
        with smtplib.SMTP_SSL(host, port, context=ssl.create_default_context(), timeout=30) as s:
            s.login(cfg['user'], cfg['password'])
            s.send_message(msg)
    except Exception as e:
        sys.exit(f'ERROR: send failed {type(e).__name__}: {e}')
    print(f'OK sent -> {to}')


if __name__ == '__main__':
    main()
