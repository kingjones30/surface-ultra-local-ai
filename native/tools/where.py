"""Which function and line a crash address belongs to: python tools/where.py PROGRAM.exe OFFSET (from the event log)."""
import ctypes as c, os, sys
from ctypes import wintypes as w

class Symbol(c.Structure):
    _fields_ = [('SizeOfStruct', w.ULONG), ('TypeIndex', w.ULONG), ('Reserved', c.c_ulonglong * 2), ('Index', w.ULONG),
                ('Size', w.ULONG), ('ModBase', c.c_ulonglong), ('Flags', w.ULONG), ('Value', c.c_ulonglong),
                ('Address', c.c_ulonglong), ('Register', w.ULONG), ('Scope', w.ULONG), ('Tag', w.ULONG),
                ('NameLen', w.ULONG), ('MaxNameLen', w.ULONG), ('Name', c.c_char * 1024)]

class Line(c.Structure):
    _fields_ = [('SizeOfStruct', w.DWORD), ('Key', c.c_void_p), ('LineNumber', w.DWORD), ('FileName', c.c_char_p),
                ('Address', c.c_ulonglong)]

program, offset = os.path.abspath(sys.argv[1]), int(sys.argv[2], 16)
d, me, base = c.WinDLL('dbghelp', use_last_error=True), w.HANDLE(1), 0x140000000
d.SymLoadModuleEx.restype = c.c_ulonglong
d.SymLoadModuleEx.argtypes = [w.HANDLE, w.HANDLE, c.c_char_p, c.c_char_p, c.c_ulonglong, w.DWORD, c.c_void_p, w.DWORD]
d.SymFromAddr.argtypes = [w.HANDLE, c.c_ulonglong, c.POINTER(c.c_ulonglong), c.POINTER(Symbol)]
d.SymGetLineFromAddr64.argtypes = [w.HANDLE, c.c_ulonglong, c.POINTER(w.DWORD), c.POINTER(Line)]
d.SymSetOptions(0x10 | 0x2)
if not d.SymInitialize(me, os.path.dirname(program).encode(), False) or not d.SymLoadModuleEx(me, None, program.encode(), None, base, os.path.getsize(program), None, 0):
    sys.exit(f'no symbols: {c.get_last_error()}')
s, line, more, col = Symbol(SizeOfStruct=88, MaxNameLen=1023), Line(SizeOfStruct=c.sizeof(Line)), c.c_ulonglong(), w.DWORD()
print(s.Name.decode() if d.SymFromAddr(me, base + offset, more, s) else 'unknown function')
if d.SymGetLineFromAddr64(me, base + offset, col, line):
    print(f'{line.FileName.decode()}:{line.LineNumber}')
