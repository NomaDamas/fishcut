"""One CozyClay studio per Mac: the lock the 프리비즈 job holds from before `studio.sh start` until after `studio.sh stop`.

The studio's live hub is fixed to 127.0.0.1:5184, so two jobs (a remake Proof and a direct `reference previz`, in any data
dir) cannot share it. The job takes this lock itself; callers never wrap it. It is an exclusive `flock` on one file
(`$COZYCLAY_STUDIO_LOCK`, default `$HOME/.cache/fishcut-cozyclay-studio.lock`, not under a data dir, so every run on the Mac
meets it). The kernel drops a flock when its process dies, so a crashed owner never blocks anyone; the owner's pid and
command are written into the file only to name the owner in the wait message and the timeout error. A pid that is gone is
reported as a stale lock when a waiter takes it over. The waiting time is capped by `COZYCLAY_STUDIO_LOCK_TIMEOUT` seconds
(default 3600; a long job holds the studio for minutes).
"""

from __future__ import annotations

import fcntl
import os
import sys
import time
from pathlib import Path


class StudioLockTimeout(RuntimeError):
    pass


def lock_path() -> Path:
    env = os.environ.get("COZYCLAY_STUDIO_LOCK")
    return Path(env) if env else Path(os.environ.get("HOME", "~")).expanduser() / ".cache" / "fishcut-cozyclay-studio.lock"


def _owner(fd: int) -> tuple[int | None, str]:
    try:
        text = os.pread(fd, 4096, 0).decode(errors="replace")
    except OSError:
        return None, ""
    pid_s, _, cmd = text.partition("\n")
    return (int(pid_s) if pid_s.strip().isdigit() else None), cmd.strip()


def _alive(pid: int | None) -> bool:
    if pid is None:
        return False
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


class StudioLock:
    """`with StudioLock(): ...` or acquire()/release(). Re-entrant use is not supported."""

    def __init__(self, timeout: float | None = None, poll: float = 1.0, path: Path | None = None, log=None) -> None:
        env = os.environ.get("COZYCLAY_STUDIO_LOCK_TIMEOUT")
        self.timeout = timeout if timeout is not None else (float(env) if env else 3600.0)
        self.poll = poll
        self.path = path or lock_path()
        self.log = log or (lambda m: print(m, file=sys.stderr, flush=True))
        self.fd: int | None = None
        self.waited = 0.0

    def acquire(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(self.path, os.O_RDWR | os.O_CREAT, 0o644)  # non-inheritable: the studio daemons never keep the lock
        start = time.monotonic()
        announced = False
        while True:
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                pid, cmd = _owner(fd)
                if not announced:
                    self.log(f"cozyclay studio lock: waiting for {self.path} (pid {pid}: {cmd})")
                    announced = True
                if time.monotonic() - start >= self.timeout:
                    os.close(fd)
                    raise StudioLockTimeout(
                        f"cozyclay studio lock {self.path} still held by pid {pid} ({cmd}) after {self.timeout:.0f}s; "
                        "only one CozyClay studio runs per Mac (port 5184). Stop that job or raise COZYCLAY_STUDIO_LOCK_TIMEOUT")
                time.sleep(self.poll)
        self.waited = time.monotonic() - start
        prev_pid, prev_cmd = _owner(fd)
        if prev_pid is not None and prev_pid != os.getpid() and not _alive(prev_pid):
            self.log(f"cozyclay studio lock: took over the stale lock of pid {prev_pid} ({prev_cmd})")
        os.ftruncate(fd, 0)
        os.pwrite(fd, f"{os.getpid()}\n{' '.join(sys.argv)}\n".encode(), 0)
        self.fd = fd
        if announced:
            self.log(f"cozyclay studio lock: acquired after {self.waited:.0f}s")

    def release(self) -> None:
        if self.fd is None:
            return
        try:
            os.ftruncate(self.fd, 0)
            fcntl.flock(self.fd, fcntl.LOCK_UN)
        finally:
            os.close(self.fd)
            self.fd = None

    def __enter__(self) -> "StudioLock":
        self.acquire()
        return self

    def __exit__(self, *_exc) -> None:
        self.release()
