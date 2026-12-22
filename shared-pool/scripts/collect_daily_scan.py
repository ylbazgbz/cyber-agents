#!/usr/bin/env python3
"""Collect session/task material from every agent over the last N hours and squeeze it into one compact material file for an LLM to distill improvements from.

Usage: python3 collect_daily_scan.py [output path] [hours]
Default output /tmp/daily-scan.md, window 24h.
"""
import json
import re
import sys
import time
from datetime import datetime
from pathlib import Path

AGENTS = Path.home() / '.cyber-agents' / 'agents'
OUT = Path(sys.argv[1] if len(sys.argv) > 1 else '/tmp/daily-scan.md')
HOURS = int(sys.argv[2]) if len(sys.argv) > 2 else 24
CUTOFF = time.time() - HOURS * 3600
MAX_BYTES = 150_000          # total material cap, so it can be read in one pass
PER_SESSION_USER = 2         # how many user messages to take per session at most
SIGNAL = re.compile(r'失败|报错|错误|不对|错了|重来|超时|无法|不能|纠正|不应该|应该|漏|忘了|bug|failed|error|timeout', re.I)


def cut(s, n):
    s = re.sub(r'\s+', ' ', (s or '')).strip()
    return s[:n] + ('…' if len(s) > n else '')


def parse(path):
    try:
        d = json.loads(path.read_text(encoding='utf-8', errors='ignore'))
    except Exception:
        return None
    msgs = d.get('messages') or []
    users, signals = [], []
    for m in msgs:
        role, text = m.get('role'), m.get('text') or ''
        if not text:
            continue
        if role == 'user':
            if len(users) < PER_SESSION_USER:
                users.append(cut(text, 220))
            elif SIGNAL.search(text):
                signals.append(cut(text, 200))
        elif SIGNAL.search(text):
            signals.append(cut(text, 200))
    last_asst = ''
    for m in reversed(msgs):
        if m.get('role') == 'assistant' and (m.get('text') or '').strip():
            last_asst = cut(m['text'], 320)
            break
    return {
        'id': d.get('id', path.stem)[:8],
        'agent': d.get('agent') or path.parent.parent.name,
        'status': d.get('status') or d.get('executionStatus') or '?',
        'ts': d.get('updatedAt') or d.get('createdAt') or '',
        'msgs': len(msgs),
        'users': users,
        'asst': last_asst,
        'signals': signals[:3],
    }


def main():
    lines = [f'# Scan window: last {HOURS}h (as of {datetime.now():%Y-%m-%d %H:%M})', '']
    size = 0
    total_sessions, total_tasks = 0, 0
    if not AGENTS.is_dir():
        lines.append(f'!! agent directory does not exist: {AGENTS}')
    for adir in sorted(AGENTS.iterdir()):
        if not adir.is_dir():
            continue
        sdir = adir / 'sessions'
        rows = []
        if sdir.is_dir():
            for f in sdir.glob('*.json'):
                try:
                    if f.stat().st_mtime < CUTOFF:
                        continue
                except OSError:
                    continue
                r = parse(f)
                if r:
                    rows.append(r)
        rows.sort(key=lambda r: r['ts'])
        tasks = []
        tdir = adir / 'tasks'
        if tdir.is_dir():
            for f in tdir.glob('*.md'):
                try:
                    if f.stat().st_mtime >= CUTOFF:
                        tasks.append(f.name)
                except OSError:
                    pass
        if not rows and not tasks:
            continue
        total_sessions += len(rows)
        total_tasks += len(tasks)
        lines.append(f'## {adir.name} — sessions {len(rows)} · tasks {len(tasks)}')
        if tasks:
            lines.append(f'  task files changed: {", ".join(tasks[:6])}')
        for r in rows:
            lines.append(f'- [{r["id"]}] {r["ts"][:16]} · {r["status"]} · {r["msgs"]} msgs')
            for u in r['users']:
                lines.append(f'  U: {u}')
            if r['asst']:
                lines.append(f'  A: {r["asst"]}')
            for s in r['signals']:
                lines.append(f'  ! {s}')
        lines.append('')
        size = len('\n'.join(lines))
        if size > MAX_BYTES:
            lines.append('(material cap reached, later agents omitted)')
            break
    head = f'Sessions {total_sessions} · task changes {total_tasks}'
    lines.insert(1, head)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text('\n'.join(lines), encoding='utf-8')
    print(f'OK {OUT} {OUT.stat().st_size}B | {head}')


if __name__ == '__main__':
    main()
