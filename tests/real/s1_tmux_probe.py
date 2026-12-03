"""A probe of the tmux option: what an xterm.js window would receive from tmux, measured in a real pty."""
import os, pty, select, subprocess, time, re, sys, fcntl, termios, struct

SOCK = 'anubis-tmux-probe'
def run(args):
    return subprocess.run(['tmux', '-L', SOCK, '-f', '/dev/null'] + args, capture_output=True, text=True).stdout.strip()

env = dict(os.environ, TERM='xterm-256color', COLORTERM='truecolor')
for k in list(env):
    if k.startswith('TMUX'): del env[k]
pid, fd = pty.fork()
if pid == 0:
    os.execvpe('tmux', ['tmux', '-L', SOCK, '-f', '/dev/null', 'new-session', '-A', '-s', 'win1', '-c', '/tmp'], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
out = b''
def pump(t):
    global out
    end = time.time() + t
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try: out += os.read(fd, 65536)
            except OSError: return
pump(1.5)
os.write(fd, b'for i in $(seq 1 200); do echo line-$i; done\r'); pump(1.5)
os.write(fd, b"printf '\\033[38;2;255;100;0mTRUECOLOR\\033[0m\\n'\r"); pump(1)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0)); os.kill(pid, 28); pump(1)
s = out.decode('utf8', 'replace')
print('alt screen entered (?1049h):', '\x1b[?1049h' in s)
print('mouse tracking requested by default (?1000h/?1002h/?1006h):', any(x in s for x in ['\x1b[?1000h', '\x1b[?1002h', '\x1b[?1006h']))
print('truecolor passed through as 38;2:', '38;2;255;100;0' in s, '| downgraded to 256 (38;5):', bool(re.search(r'38;5;\d+mTRUECOLOR', s)))
print('client_termfeatures:', run(['display', '-p', '-t', 'win1', '#{client_termfeatures}']))
print('history_size inside tmux (lines tmux keeps, not xterm):', run(['display', '-p', '-t', 'win1', '#{history_size}']))
print('pane size after resize:', run(['display', '-p', '-t', 'win1', '#{pane_width}x#{pane_height}']))
print('mouse option:', run(['show', '-gv', 'mouse']), '| set-clipboard:', run(['show', '-sv', 'set-clipboard']))
# Detach the client (as the app quitting would, SIGHUP), then check the session survives and reattaches.
os.kill(pid, 1); time.sleep(0.5)
print('session survives client SIGHUP:', run(['has-session', '-t', 'win1']) == '' and subprocess.run(['tmux','-L',SOCK,'has-session','-t','win1']).returncode == 0)
run(['kill-server'])
print('server killed:', subprocess.run(['tmux','-L',SOCK,'has-session'], capture_output=True).returncode != 0)
