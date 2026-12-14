#!/usr/bin/env python3
"""
FEAT-21.4: Zero-dependency POSIX PTY helper for Teleharness Web Terminal.
Protocol (JSON lines over stdio, base64 payloads for binary safety):
  stdin  -> {"t":"i","d":"<b64>"}           write bytes to PTY master
            {"t":"r","c":80,"r":24}         resize PTY (TIOCSWINSZ)
            {"t":"k","s":"SIGINT|SIGTERM|SIGKILL"} send signal to child pgrp
            {"t":"p"}                       probe foreground process name
  stdout <- {"t":"o","d":"<b64>"}           raw bytes read from PTY master
            {"t":"s","fg":"<name>|null"}    foreground process status
            {"t":"e","code":0}              child exited
Never writes terminal I/O to disk or stderr.
"""
import argparse
import base64
import binascii
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time

MAX_WRITE_BUF = 1024 * 1024  # 1 MiB cap for pending PTY input


def emit(obj):
    try:
        sys.stdout.write(json.dumps(obj, separators=(",", ":")) + "\n")
        sys.stdout.flush()
    except BrokenPipeError:
        pass


def set_winsize(fd, rows, cols):
    rows = max(4, min(200, int(rows)))
    cols = max(16, min(400, int(cols)))
    winsize = struct.pack("HHHH", rows, cols, 0, 0)
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def read_fg_proc(master_fd, shell_pid):
    try:
        fg_pgid = os.tcgetpgrp(master_fd)
    except OSError:
        return None
    if fg_pgid <= 0 or fg_pgid == shell_pid:
        return None
    try:
        with open(f"/proc/{fg_pgid}/comm", "r", encoding="utf-8", errors="ignore") as f:
            name = f.read().strip()
            return name or str(fg_pgid)
    except OSError:
        return str(fg_pgid)


def _collect_descendants(root_pid):
    """Walk /proc to find all descendant PIDs and their PGIDs (even after setsid/setpgid)."""
    children = {}
    pgids = {}
    try:
        entries = os.listdir("/proc")
    except OSError:
        return [], set()
    for name in entries:
        if not name.isdigit():
            continue
        pid = int(name)
        try:
            with open(f"/proc/{pid}/stat", "r", encoding="utf-8", errors="ignore") as f:
                raw = f.read()
            rparen = raw.rfind(")")
            if rparen == -1:
                continue
            fields = raw[rparen + 2:].split()
            if len(fields) < 3:
                continue
            ppid = int(fields[1])
            pgid = int(fields[2])
            children.setdefault(ppid, []).append(pid)
            pgids[pid] = pgid
        except (OSError, ValueError):
            continue
    desc_pids = []
    desc_pgids = set()
    stack = [root_pid]
    seen = {root_pid}
    while stack:
        cur = stack.pop()
        for ch in children.get(cur, ()):
            if ch in seen:
                continue
            seen.add(ch)
            desc_pids.append(ch)
            pg = pgids.get(ch)
            if pg and pg > 0:
                desc_pgids.add(pg)
            stack.append(ch)
    return desc_pids, desc_pgids


def kill_pgrp(child_pid, sig):
    my_pid = os.getpid()
    try:
        my_pgid = os.getpgrp()
    except OSError:
        my_pgid = -1
    desc_pids, desc_pgids = _collect_descendants(child_pid)
    # Signal descendant process groups first (including setsid/setpgid subtrees)
    for pgid in desc_pgids:
        if pgid in (my_pgid, child_pid) or pgid <= 0:
            continue
        try:
            os.killpg(pgid, sig)
        except OSError:
            pass
    try:
        os.killpg(child_pid, sig)
    except ProcessLookupError:
        pass
    except OSError:
        try:
            os.kill(child_pid, sig)
        except OSError:
            pass
    for pid in desc_pids:
        if pid == my_pid or pid <= 0:
            continue
        try:
            os.kill(pid, sig)
        except OSError:
            pass


def terminate_child(child_pid):
    kill_pgrp(child_pid, signal.SIGTERM)
    deadline = time.monotonic() + 1.0
    while time.monotonic() < deadline:
        try:
            pid, _ = os.waitpid(child_pid, os.WNOHANG)
            if pid == child_pid:
                return
        except ChildProcessError:
            return
        time.sleep(0.05)
    kill_pgrp(child_pid, signal.SIGKILL)
    try:
        os.waitpid(child_pid, 0)
    except ChildProcessError:
        pass


def flush_write_buf(master_fd, write_buf):
    while write_buf:
        try:
            written = os.write(master_fd, bytes(write_buf[:16384]))
            if written > 0:
                del write_buf[:written]
            else:
                break
        except OSError as exc:
            if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                break
            write_buf.clear()
            break


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cwd", required=True)
    ap.add_argument("--cols", type=int, default=80)
    ap.add_argument("--rows", type=int, default=24)
    ap.add_argument("--shell", default="")
    args = ap.parse_args()

    shell = args.shell or os.environ.get("SHELL") or "/bin/bash"
    if not os.path.exists(shell):
        shell = "/bin/sh"

    child_pid, master_fd = pty.fork()
    if child_pid == 0:
        # Child process (already in new session via pty.fork -> setsid)
        try:
            os.chdir(args.cwd)
        except OSError:
            pass
        os.environ["TERM"] = "xterm-256color"
        os.environ["COLORTERM"] = "truecolor"
        os.environ["LANG"] = os.environ.get("LANG", "C.UTF-8")
        try:
            os.execv(shell, [shell])
        except OSError:
            os._exit(127)

    # Parent bridge loop
    set_winsize(master_fd, args.rows, args.cols)
    stdin_fd = sys.stdin.fileno()

    # Non-blocking reads/writes on master_fd and stdin_fd
    for fd in (master_fd, stdin_fd):
        flags = fcntl.fcntl(fd, fcntl.F_GETFL)
        fcntl.fcntl(fd, fcntl.F_SETFL, flags | os.O_NONBLOCK)

    stopping = False

    def on_signal(_signum, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, on_signal)
    signal.signal(signal.SIGINT, on_signal)

    stdin_buf = b""
    write_buf = bytearray()
    exit_code = None
    last_fg = None
    last_fg_check = 0.0

    try:
        while not stopping:
            now = time.monotonic()
            if now - last_fg_check >= 1.0:
                last_fg_check = now
                fg = read_fg_proc(master_fd, child_pid)
                if fg != last_fg:
                    last_fg = fg
                    emit({"t": "s", "fg": fg})

            wlist_in = [master_fd] if write_buf else []
            try:
                rlist, wlist, _ = select.select([master_fd, stdin_fd], wlist_in, [], 0.25)
            except (InterruptedError, OSError):
                continue

            if master_fd in wlist and write_buf:
                flush_write_buf(master_fd, write_buf)

            if master_fd in rlist:
                try:
                    chunk = os.read(master_fd, 16384)
                except OSError as exc:
                    if exc.errno in (errno.EIO, errno.EBADF):
                        chunk = b""
                    elif exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                        chunk = None
                    else:
                        chunk = b""
                if chunk == b"":
                    break
                if chunk:
                    emit({"t": "o", "d": base64.b64encode(chunk).decode("ascii")})

            if stdin_fd in rlist:
                try:
                    data = os.read(stdin_fd, 16384)
                except OSError as exc:
                    if exc.errno in (errno.EAGAIN, errno.EWOULDBLOCK):
                        data = None
                    else:
                        data = b""
                if data == b"":
                    # Parent Node process closed stdin -> terminate child cleanly
                    stopping = True
                    break
                if data:
                    stdin_buf += data
                    while b"\n" in stdin_buf:
                        line, stdin_buf = stdin_buf.split(b"\n", 1)
                        if not line.strip():
                            continue
                        try:
                            msg = json.loads(line.decode("utf-8"))
                        except Exception:
                            continue
                        if not isinstance(msg, dict):
                            continue
                        t = msg.get("t")
                        if t == "i":
                            d_val = msg.get("d", "")
                            if not isinstance(d_val, str):
                                continue
                            try:
                                raw = base64.b64decode(d_val, validate=True)
                            except (ValueError, TypeError, binascii.Error):
                                continue
                            if raw and len(write_buf) + len(raw) <= MAX_WRITE_BUF:
                                write_buf.extend(raw)
                                flush_write_buf(master_fd, write_buf)
                        elif t == "r":
                            set_winsize(master_fd, msg.get("r", 24), msg.get("c", 80))
                            kill_pgrp(child_pid, signal.SIGWINCH)
                        elif t == "k":
                            sig_name = msg.get("s", "SIGTERM")
                            sig = getattr(signal, sig_name, signal.SIGTERM) if isinstance(sig_name, str) else signal.SIGTERM
                            kill_pgrp(child_pid, sig)
                        elif t == "p":
                            fg = read_fg_proc(master_fd, child_pid)
                            last_fg = fg
                            emit({"t": "s", "fg": fg})

            # Check if child already exited
            try:
                pid, status = os.waitpid(child_pid, os.WNOHANG)
                if pid == child_pid:
                    exit_code = os.waitstatus_to_exitcode(status) if hasattr(os, "waitstatus_to_exitcode") else (status >> 8)
                    # Drain any remaining bytes from master_fd
                    for _ in range(32):
                        try:
                            rem = os.read(master_fd, 16384)
                            if not rem:
                                break
                            emit({"t": "o", "d": base64.b64encode(rem).decode("ascii")})
                        except OSError:
                            break
                    break
            except ChildProcessError:
                exit_code = 0
                break
    finally:
        try:
            os.close(master_fd)
        except OSError:
            pass
        if exit_code is None:
            terminate_child(child_pid)
            exit_code = 0
        emit({"t": "e", "code": exit_code})


if __name__ == "__main__":
    main()
