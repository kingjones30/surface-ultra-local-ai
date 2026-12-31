"""What a crash dump says: the error, where, and the calls that led there.  python -B tools/crash.py FILE.dmp ..."""
import struct
import sys


def streams(b):
    count, at = struct.unpack_from('<II', b, 8)
    return {k: (size, rva) for k, size, rva in (struct.unpack_from('<III', b, at + 12 * i) for i in range(count))}


def name(b, rva):
    size = struct.unpack_from('<I', b, rva)[0]
    return b[rva + 4:rva + 4 + size].decode('utf-16le', 'replace')


def modules(b, s):
    at = s[4][1]
    out = []
    for i in range(struct.unpack_from('<I', b, at)[0]):
        base, size, _, stamp, file = struct.unpack_from('<QIIII', b, at + 4 + 108 * i)
        out.append((base, size, stamp, name(b, file)))
    return out


def where(mods, a):
    for base, size, _, file in mods:
        if base <= a < base + size:
            return f"{file.rsplit(chr(92), 1)[-1]}+0x{a - base:x}"
    return None


def show(path):
    b = open(path, 'rb').read()
    s = streams(b)
    mods = modules(b, s)
    print(f'\n{path}\n  program {mods[0][3]}, built {mods[0][2]:#x}')
    if 6 not in s:
        return print('  no error recorded')
    at = s[6][1]
    thread, _, code, flags, _, address, n = struct.unpack_from('<IIIIQQI', b, at)
    params = struct.unpack_from('<%dQ' % min(n, 15), b, at + 40)
    print(f'  error {code:#x} flags {flags:#x} at {where(mods, address)} params {[hex(p) for p in params]}')
    ctx = struct.unpack_from('<II', b, at + 160)[1]
    x = struct.unpack_from('<33Q', b, ctx + 8)  # ARM64: x0-x28, fp, lr, sp, pc
    print(f'  pc {where(mods, x[32])}  lr {where(mods, x[30])}')
    at = s[3][1]
    for i in range(struct.unpack_from('<I', b, at)[0]):
        t = struct.unpack_from('<IIIIQQIIII', b, at + 4 + 48 * i)
        if t[0] != thread:
            continue
        start, size, rva = t[5], t[6], t[7]
        fp, calls = x[29], []
        while start <= fp < start + size - 16 and len(calls) < 40:
            nxt, ret = struct.unpack_from('<QQ', b, rva + fp - start)
            calls.append(where(mods, ret & 0x7fffffffffff) or hex(ret))
            if nxt <= fp:
                break
            fp = nxt
        print('  calls ' + '\n        '.join(calls))


for f in sys.argv[1:]:
    show(f)
