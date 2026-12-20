"""Talks to the NVIDIA NPU (DLA) through the driver's cuDLA entry points in nvcudla.dll.

The driver exports cudlaDrv* functions; their arguments are assumed to match the public cuDLA API (cudla.h):
  cudlaGetVersion(uint64_t*), cudlaDeviceGetCount(uint64_t*), cudlaCreateDevice(uint64_t, cudlaDevHandle*, uint32_t),
  cudlaDeviceGetAttribute(cudlaDevHandle, int, cudlaDevAttribute*), cudlaDestroyDevice(cudlaDevHandle).
Each call returns cudlaStatus (0 = success). Pass the nvcudla.dll path as the first argument to override the
driver-store search. Needs a CUDA runtime DLL (cudart64_*.dll from a CUDA toolkit install) because hybrid mode
submits through CUDA; npu.cuda_find looks in CUDA_PATH (bin\\arm64 first), on PATH and in the usual install places.
    python npu\\cudla_probe.py
"""
import ctypes
import glob
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from npu.cuda_find import explain_missing, find_cudart  # noqa: E402

STORE = r"C:\Windows\System32\DriverStore\FileRepository"
cands = sorted(glob.glob(os.path.join(STORE, "nv_*", "nvcudla.dll")), key=os.path.getmtime)
if len(sys.argv) > 1:
    dll_path = sys.argv[1]
elif cands:
    dll_path = cands[-1]
else:
    sys.exit("nvcudla.dll not found in the driver store; is the NVIDIA driver installed?")
print("loading", dll_path)
os.add_dll_directory(os.path.dirname(dll_path))
dla = ctypes.CDLL(dll_path)

u64, u32, vp = ctypes.c_uint64, ctypes.c_uint32, ctypes.c_void_p

# Hybrid mode (CUDLA_CUDA_DLA) submits through CUDA streams, so the process needs a CUDA context first.
# The display driver's nvcuda.dll is used first, exactly as the services do (npu.dla.Cuda): no CUDA toolkit needed.
# A toolkit runtime (cudart64_*.dll, found by npu.cuda_find) is only the fallback when the driver call fails.
def _driver_context() -> bool:
    try:
        drv = ctypes.CDLL("nvcuda.dll")
    except OSError as e:
        print("nvcuda.dll (NVIDIA display driver) would not load:", e)
        return False
    for fn in ("cuInit", "cuDeviceGet", "cuDevicePrimaryCtxRetain", "cuCtxSetCurrent"):
        getattr(drv, fn).restype = ctypes.c_int
    dev, ctx = ctypes.c_int(), vp(0)
    rcs = [drv.cuInit(0), drv.cuDeviceGet(ctypes.byref(dev), 0)]
    if rcs == [0, 0]:
        rcs += [drv.cuDevicePrimaryCtxRetain(ctypes.byref(ctx), dev), drv.cuCtxSetCurrent(ctx)]
    print("CUDA driver context (nvcuda.dll):", "ok" if rcs == [0, 0, 0, 0] else f"failed {rcs}")
    return rcs == [0, 0, 0, 0]


if not _driver_context():
    _cudart, _tried = find_cudart()
    if not _cudart:
        sys.exit(explain_missing(_tried))
    print("CUDA runtime:", _cudart)
    cuda = ctypes.CDLL(_cudart)
    cuda.cudaSetDevice.restype = ctypes.c_int
    cuda.cudaFree.restype = ctypes.c_int
    print("cudaSetDevice(0) ->", cuda.cudaSetDevice(0), " cudaFree(0) ->", cuda.cudaFree(vp(0)))


def call(name, *args):
    fn = getattr(dla, name)
    fn.restype = ctypes.c_int
    rc = fn(*args)
    print(f"  {name} -> {rc}")
    return rc


v = u64(0)
if call("cudlaDrvGetVersion", ctypes.byref(v)) == 0:
    print(f"  cuDLA version: {v.value} (raw)")
n = u64(0)
if call("cudlaDrvDeviceGetCount", ctypes.byref(n)) == 0:
    print(f"  DLA devices: {n.value}")

for dev in range(n.value):
    for flags, label in ((1, "CUDLA_STANDALONE"), (0, "CUDLA_CUDA_DLA")):
        h = vp(0)
        print(f"device {dev}, {label}:")
        if call("cudlaDrvCreateDevice", u64(dev), ctypes.byref(h), u32(flags)) != 0:
            continue

        class Attr(ctypes.Union):
            _fields_ = [("unified", ctypes.c_uint8), ("version", ctypes.c_uint32), ("pad", ctypes.c_uint64)]

        for attr_id, attr_name in ((0, "UNIFIED_ADDRESSING"), (1, "DEVICE_VERSION")):
            a = Attr()
            if call("cudlaDrvDeviceGetAttribute", h, ctypes.c_int(attr_id), ctypes.byref(a)) == 0:
                print(f"    {attr_name}: unified={a.unified} version={a.version} raw={a.pad:#x}")
        call("cudlaDrvDestroyDevice", h)
