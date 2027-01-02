"""POSIX PTY bridge. Keep control records separate from shell input."""
import base64
import errno
import fcntl
import os
import pty
import select
import struct
import sys
import termios


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", int(rows), int(cols), 0, 0))


def write_all(fd, data):
    while data:
        data = data[os.write(fd, data):]


shell, columns, lines = sys.argv[1:]
pid, master = pty.fork()
if pid == 0:
    resize(0, columns, lines)
    os.execl(shell, shell, "-i")

pending = b""
keys = bytearray()
os.set_blocking(master, False)
try:
    while True:
        # Drain echo concurrently with large pastes so neither PTY pipe fills up.
        reads = [master, 0] if len(keys) < 65536 else [master]
        ready, writable, _ = select.select(reads, [master] if keys else [], [])
        if master in ready:
            data = os.read(master, 16384)
            if not data:
                break
            write_all(1, data)
        if master in writable:
            del keys[:os.write(master, keys)]
        if 0 in ready:
            data = os.read(0, 16384)
            if not data:
                break
            *messages, pending = (pending + data).split(b"\n")
            for message in messages:
                if message.startswith(b"r:"):
                    resize(master, *message[2:].split(b","))
                else:
                    keys.extend(base64.b64decode(message))
except OSError as error:
    if error.errno != errno.EIO:  # Linux signals EOF on the PTY this way.
        raise
finally:
    os.close(master)

_, status = os.waitpid(pid, 0)
sys.exit(os.WEXITSTATUS(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))
