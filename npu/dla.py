"""Compile ONNX models for the RTX Spark N1X NPU (an NVIDIA DLA v2) and run them from Python on Windows on ARM.

    from npu.dla import compile_loadable, DlaDevice
    loadable = compile_loadable(onnx_bytes)          # TensorRT 11.5 + nvdla_compiler.dll (DLA_STANDALONE loadable)
    with DlaDevice() as dev:                         # cuDLA hybrid mode: tasks run on a CUDA stream
        mod = dev.load(loadable)
        mod.write(0, x); mod.run(); y = mod.read(0)

Stack: TensorRT's DLA backend compiles; cudla.dll (CUDA redist "libcudla") runs, forwarding to the driver's nvcudla.dll.
Standalone cuDLA mode is unsupported on Windows (returns cudlaErrorUnsupportedOperation), so buffers come from the
CUDA driver API and are registered with cuDLA. I/O tensors use FP16 in DLA_LINEAR layout (rows padded to 64 bytes).
Approach and layout details follow github.com/roberthendriksen/rtx-spark-npu (MIT); struct layouts are from NVIDIA's
cudla.h (libcudla 13.5.25).
"""
from __future__ import annotations

import ctypes as C
import os
from dataclasses import dataclass
from pathlib import Path

import numpy as np

# Folder layout: weights, compiled loadables and logs live under the services folder
# (SURFACE_ULTRA_SERVICESDIR, default %USERPROFILE%\models\surface-ultra\services, with weights\, cache\ and
# logs\ below it). TensorRT and cuDLA live in the repo under bin\tensorrt\ and bin\cudla\ (see Setup-NPU.ps1).
# NPU_CUDLA_BIN / NPU_TRT_BIN override those two folders; NPU_LAB is kept as an alias for the services folder.
REPO_ROOT = Path(__file__).resolve().parent.parent
_default_services = Path.home() / "models" / "surface-ultra" / "services"
SERVICES_DIR = Path(os.path.expandvars(
    os.environ.get("SURFACE_ULTRA_SERVICESDIR") or os.environ.get("NPU_LAB") or str(_default_services)))
LAB = SERVICES_DIR  # name kept for the modules that build paths from it (cache\ and weights\ below)


def confine(root: Path, candidate: str | Path) -> Path:
    """Resolve candidate under root. Absolute paths are allowed only when they stay inside root."""
    root_r = root.resolve()
    raw = Path(candidate)
    if not str(candidate) or "\x00" in str(candidate) or any(part == ".." for part in raw.parts):
        raise ValueError("path escapes the services folder")
    full = raw if raw.is_absolute() else root_r / raw
    full_r = full.resolve()
    if full_r != root_r and root_r not in full_r.parents:
        raise ValueError("path escapes the services folder")
    return full_r


def weights_value(weights: str | Path) -> str:
    """What services.json stores for a weights folder: weights/<folder name>, relative to the services folder, so the
    manifest keeps working when the services folder moves. Older manifests stored the absolute path; those map to
    the same folder name under the current services folder."""
    return f"weights/{Path(weights).name}"


def weights_dir(root: Path, value: str | Path) -> Path:
    """A manifest's weights entry (relative, or an old absolute path) resolved under root."""
    return confine(root, weights_value(value) if Path(value).is_absolute() else value)


def _first_existing(*candidates):
    for c in candidates:
        if c is not None and Path(c).exists():
            return Path(c)
    return candidates[-1] if candidates else None


CUDLA_BIN = Path(os.environ["NPU_CUDLA_BIN"]) if os.environ.get("NPU_CUDLA_BIN") else _first_existing(
    REPO_ROOT / "bin" / "cudla" / "bin" / "arm64", REPO_ROOT / "bin" / "cudla")
TRT_BIN = Path(os.environ["NPU_TRT_BIN"]) if os.environ.get("NPU_TRT_BIN") else _first_existing(
    REPO_ROOT / "bin" / "tensorrt")

STATUS = {0: "cudlaSuccess", 1: "cudlaErrorInvalidParam", 2: "cudlaErrorOutOfResources", 3: "cudlaErrorCreationFailed",
          4: "cudlaErrorInvalidAddress", 5: "cudlaErrorOs", 6: "cudlaErrorCuda", 7: "cudlaErrorUmd",
          8: "cudlaErrorInvalidDevice", 9: "cudlaErrorInvalidAttribute", 10: "cudlaErrorIncompatibleDlaSWVersion",
          11: "cudlaErrorMemoryRegistered", 12: "cudlaErrorInvalidModule", 13: "cudlaErrorUnsupportedOperation",
          14: "cudlaErrorNvSci", 15: "cudlaErrorDriverNotFound", 0x40000001: "cudlaErrorDlaErrInvalidInput",
          0x40000003: "cudlaErrorDlaErrNoMem", 0x40000004: "cudlaErrorDlaErrProcessorBusy",
          0x40000006: "cudlaErrorDlaErrEngineTimeout", 0x40000007: "cudlaErrorDlaErrDataMismatch"}
CUDLA_CUDA_DLA = 0
NUM_IN, NUM_OUT, IN_DESC, OUT_DESC = 0, 1, 2, 3


class TensorDesc(C.Structure):  # cudlaModuleTensorDescriptor
    _fields_ = [("name", C.c_char * 81), ("size", C.c_uint64), ("n", C.c_uint64), ("c", C.c_uint64),
                ("h", C.c_uint64), ("w", C.c_uint64), ("dataFormat", C.c_uint8), ("dataType", C.c_uint8),
                ("dataCategory", C.c_uint8), ("pixelFormat", C.c_uint8), ("pixelMapping", C.c_uint8),
                ("stride", C.c_uint32 * 8)]


class Task(C.Structure):  # cudlaTask
    _fields_ = [("moduleHandle", C.c_void_p), ("outputTensor", C.POINTER(C.c_void_p)), ("numOutputTensors", C.c_uint32),
                ("numInputTensors", C.c_uint32), ("inputTensor", C.POINTER(C.c_void_p)),
                ("waitEvents", C.c_void_p), ("signalEvents", C.c_void_p)]


# Keep the PC out of Modern Standby while the NPU works. With the default power plan the laptop enters standby after
# 5 minutes without input (3 on battery), and an NPU task in flight then stalls (once for 41 minutes, with nvlddmkm
# event 153 errors). On Modern Standby only a display-required request blocks the idle transition, so each NPU run
# asks for system + display; the request is released when the run ends. NPU_KEEP_AWAKE=0 turns this off.
_ES_CONTINUOUS, _ES_SYSTEM, _ES_DISPLAY = 0x80000000, 0x00000001, 0x00000002
_KEEP_AWAKE = os.environ.get("NPU_KEEP_AWAKE", "1") == "1"


class keep_awake:
    """Context manager (also used for whole batch jobs): holds a system + display power request on this thread."""

    def __enter__(self):
        if _KEEP_AWAKE:
            C.windll.kernel32.SetThreadExecutionState(_ES_CONTINUOUS | _ES_SYSTEM | _ES_DISPLAY)
        return self

    def __exit__(self, *exc):
        if _KEEP_AWAKE:
            C.windll.kernel32.SetThreadExecutionState(_ES_CONTINUOUS)


def _dll_dirs() -> None:
    for d in (CUDLA_BIN, TRT_BIN):
        if d and d.exists() and str(d) not in os.environ["PATH"]:
            os.add_dll_directory(str(d))
            os.environ["PATH"] = str(d) + os.pathsep + os.environ["PATH"]


# ----------------------------------------------------------------------------------------------- compile (TensorRT)
_trt = None


def tensorrt():
    """The TensorRT Python module with the builder. TensorRT zips ship it as the full `tensorrt` wheel (Enterprise
    11.5) or as `tensorrt_bindings` (tensorrt-cu13-bindings); the dispatch and lean wheels have no builder."""
    global _trt
    if _trt is None:
        _dll_dirs()
        errors = []
        for name in ("tensorrt", "tensorrt_bindings"):
            try:
                trt = __import__(name)
            except ImportError as e:
                errors.append(f"{name}: {e}")
                continue
            if all(hasattr(trt, a) for a in ("Builder", "Logger", "OnnxParser")):
                _trt = trt
                break
            errors.append(f"{name}: no Builder/OnnxParser (a dispatch or lean wheel)")
        if _trt is None:
            raise ImportError("TensorRT with the builder is not installed in this Python (" + "; ".join(errors)
                              + "). Run scripts\\Setup-NPU.ps1 -TensorRtZip <zip> to install the full TensorRT wheel.")
    return _trt


class DlaBuildError(RuntimeError):
    pass


_logger = None


def _get_logger():
    """TensorRT keeps the first logger it is given for the whole process, so use one and reset its buffer per build."""
    global _logger
    if _logger is None:
        trt = tensorrt()

        class Logger(trt.ILogger):
            def __init__(self):
                super().__init__()
                self.messages, self.verbose = [], False

            def log(self, severity, msg):
                if severity <= trt.Logger.WARNING and "logger passed into createInferBuilder" not in msg:
                    self.messages.append(msg)
                if self.verbose:
                    print("[TRT]", msg)

        _logger = Logger()
    return _logger


def compile_loadable(onnx_bytes: bytes, verbose: bool = False, workspace_mb: int = 1024) -> bytes:
    """ONNX (static shapes, batch 1, FP16 tensors) -> raw DLA loadable. Every layer must be DLA-capable."""
    trt = tensorrt()
    logger = _get_logger()
    logger.messages.clear()
    logger.verbose = verbose
    log = logger.messages
    builder = trt.Builder(logger)
    if builder.num_DLA_cores < 1:
        raise DlaBuildError("TensorRT sees no DLA core: nvdla_compiler.dll and cudla.dll must be on the DLL path")
    network = builder.create_network(0)
    config = builder.create_builder_config()
    config.default_device_type = trt.DeviceType.DLA
    config.DLA_core = 0
    config.engine_capability = trt.EngineCapability.DLA_STANDALONE
    config.set_memory_pool_limit(trt.MemoryPoolType.WORKSPACE, workspace_mb << 20)
    parser = trt.OnnxParser(network, logger)
    if hasattr(trt.OnnxParserFlag, "ADJUST_FOR_DLA"):
        parser.set_flag(trt.OnnxParserFlag.ADJUST_FOR_DLA)  # reshapes tensors to the 4-D layouts the DLA needs
    if not parser.parse(onnx_bytes):
        raise DlaBuildError("; ".join(str(parser.get_error(i)) for i in range(parser.num_errors)))
    fmt = 1 << int(trt.TensorFormat.DLA_LINEAR)
    for t in [network.get_input(i) for i in range(network.num_inputs)] + [network.get_output(i) for i in range(network.num_outputs)]:
        t.allowed_formats = fmt
    blob = builder.build_serialized_network(network, config)
    if blob is None:
        raise DlaBuildError(" | ".join(m[:300] for m in log[-5:]) or "build failed")
    return bytes(blob)


def dla_capability_report(onnx_bytes: bytes) -> list[tuple[str, str, bool]]:
    """Which layers TensorRT would place on the DLA (name, type, ok) - useful before a full build."""
    trt = tensorrt()
    logger = _get_logger()
    builder = trt.Builder(logger)
    network = builder.create_network(0)
    config = builder.create_builder_config()
    config.default_device_type = trt.DeviceType.DLA
    config.DLA_core = 0
    parser = trt.OnnxParser(network, logger)
    if hasattr(trt.OnnxParserFlag, "ADJUST_FOR_DLA"):
        parser.set_flag(trt.OnnxParserFlag.ADJUST_FOR_DLA)
    if not parser.parse(onnx_bytes):
        raise DlaBuildError("; ".join(str(parser.get_error(i)) for i in range(parser.num_errors)))
    out = []
    for i in range(network.num_layers):
        layer = network.get_layer(i)
        out.append((layer.name, str(layer.type).split(".")[-1], bool(config.can_run_on_DLA(layer))))
    return out


# ----------------------------------------------------------------------------------------------- run (cuDLA + CUDA)
class Cuda:
    """CUDA driver API (nvcuda.dll from the display driver): primary context on GPU 0, buffers, a stream."""

    def __init__(self) -> None:
        L = self.lib = C.CDLL("nvcuda.dll")
        sig = {"cuInit": [C.c_uint], "cuDeviceGet": [C.POINTER(C.c_int), C.c_int],
               "cuDevicePrimaryCtxRetain": [C.POINTER(C.c_void_p), C.c_int], "cuCtxSetCurrent": [C.c_void_p],
               "cuCtxSynchronize": [], "cuMemAlloc_v2": [C.POINTER(C.c_void_p), C.c_size_t],
               "cuMemFree_v2": [C.c_void_p], "cuMemcpyHtoD_v2": [C.c_void_p, C.c_void_p, C.c_size_t],
               "cuMemcpyDtoH_v2": [C.c_void_p, C.c_void_p, C.c_size_t], "cuMemsetD8_v2": [C.c_void_p, C.c_ubyte, C.c_size_t],
               "cuStreamCreate": [C.POINTER(C.c_void_p), C.c_uint], "cuStreamSynchronize": [C.c_void_p],
               "cuStreamDestroy_v2": [C.c_void_p]}
        for name, args in sig.items():
            getattr(L, name).argtypes = args
            getattr(L, name).restype = C.c_int
        self.check(L.cuInit(0), "cuInit")
        self.dev = C.c_int()
        self.check(L.cuDeviceGet(C.byref(self.dev), 0), "cuDeviceGet")
        self.ctx = C.c_void_p()
        self.check(L.cuDevicePrimaryCtxRetain(C.byref(self.ctx), self.dev), "cuDevicePrimaryCtxRetain")
        self.check(L.cuCtxSetCurrent(self.ctx), "cuCtxSetCurrent")

    @staticmethod
    def check(rc: int, what: str) -> None:
        if rc:
            raise RuntimeError(f"{what} failed with CUDA error {rc}")

    def bind(self) -> None:
        """Make the context current on the calling thread (CUDA contexts are per thread; web servers use thread pools)."""
        self.check(self.lib.cuCtxSetCurrent(self.ctx), "cuCtxSetCurrent")

    def alloc(self, n: int) -> C.c_void_p:
        p = C.c_void_p()
        self.check(self.lib.cuMemAlloc_v2(C.byref(p), n), "cuMemAlloc")
        self.check(self.lib.cuMemsetD8_v2(p, 0, n), "cuMemsetD8")
        return p

    def free(self, p) -> None:
        self.lib.cuMemFree_v2(p)

    def htod(self, p, data: bytes) -> None:
        self.check(self.lib.cuMemcpyHtoD_v2(p, data, len(data)), "cuMemcpyHtoD")

    def dtoh(self, p, n: int) -> bytes:
        buf = C.create_string_buffer(n)
        self.check(self.lib.cuMemcpyDtoH_v2(buf, p, n), "cuMemcpyDtoH")
        return buf.raw

    def stream(self) -> C.c_void_p:
        s = C.c_void_p()
        self.check(self.lib.cuStreamCreate(C.byref(s), 0), "cuStreamCreate")
        return s

    def destroy_stream(self, stream) -> None:
        self.lib.cuStreamDestroy_v2(stream)

    def sync(self, stream=None) -> None:
        self.check(self.lib.cuStreamSynchronize(stream) if stream else self.lib.cuCtxSynchronize(), "synchronize")


def _load_cudla() -> C.CDLL:
    _dll_dirs()
    L = C.CDLL(str(CUDLA_BIN / "cudla.dll"))
    sig = {"cudlaGetVersion": [C.POINTER(C.c_uint64)], "cudlaDeviceGetCount": [C.POINTER(C.c_uint64)],
           "cudlaCreateDevice": [C.c_uint64, C.POINTER(C.c_void_p), C.c_uint32], "cudlaDestroyDevice": [C.c_void_p],
           "cudlaGetLastError": [C.c_void_p],
           "cudlaMemRegister": [C.c_void_p, C.c_void_p, C.c_size_t, C.POINTER(C.c_void_p), C.c_uint32],
           "cudlaMemUnregister": [C.c_void_p, C.c_void_p],
           "cudlaModuleLoadFromMemory": [C.c_void_p, C.c_void_p, C.c_size_t, C.POINTER(C.c_void_p), C.c_uint32],
           "cudlaModuleGetAttributes": [C.c_void_p, C.c_int, C.c_void_p], "cudlaModuleUnload": [C.c_void_p, C.c_uint32],
           "cudlaSubmitTask": [C.c_void_p, C.POINTER(Task), C.c_uint32, C.c_void_p, C.c_uint32],
           "cudlaSetTaskTimeoutInMs": [C.c_void_p, C.c_uint32]}
    for name, args in sig.items():
        getattr(L, name).argtypes = args
        getattr(L, name).restype = C.c_uint32
    return L


@dataclass
class Tensor:
    name: str
    shape: tuple  # N, C, H, W
    nbytes: int
    row: int      # elements per padded row (DLA_LINEAR pads W to a 64-byte multiple)
    ptr: C.c_void_p
    reg: C.c_void_p
    owned: bool = True  # False when the buffer belongs to another module (chained loadables)


class DlaModule:
    """One loadable. `share` maps an input name to a Tensor of an earlier module (its output, or a shared input such
    as an attention mask), so chained loadables pass data on the device without host copies."""

    def __init__(self, dev: "DlaDevice", loadable: bytes, share: dict | None = None, stream=None) -> None:
        self.dev = dev
        self.handle = C.c_void_p()
        dev.check(dev.cudla.cudlaModuleLoadFromMemory(dev.handle, loadable, len(loadable), C.byref(self.handle), 0),
                  "cudlaModuleLoadFromMemory")
        self.inputs = self._tensors(NUM_IN, IN_DESC, share or {})
        self.outputs = self._tensors(NUM_OUT, OUT_DESC, {})
        self._in = (C.c_void_p * len(self.inputs))(*[t.reg for t in self.inputs])
        self._out = (C.c_void_p * len(self.outputs))(*[t.reg for t in self.outputs])
        self.task = Task(self.handle, C.cast(self._out, C.POINTER(C.c_void_p)), len(self.outputs), len(self.inputs),
                         C.cast(self._in, C.POINTER(C.c_void_p)), None, None)
        self._own_stream = not stream  # a stream passed in belongs to the caller (a chain or bucket), which destroys it
        self.stream = stream or dev.cuda.stream()

    def _tensors(self, count_attr: int, desc_attr: int, share: dict) -> list[Tensor]:
        dev = self.dev
        n = C.c_uint64(0)
        dev.check(dev.cudla.cudlaModuleGetAttributes(self.handle, count_attr, C.byref(n)), "cudlaModuleGetAttributes")
        arr = (TensorDesc * (n.value & 0xFFFFFFFF))()
        holder = C.c_void_p(C.addressof(arr))
        dev.check(dev.cudla.cudlaModuleGetAttributes(self.handle, desc_attr, C.byref(holder)), "cudlaModuleGetAttributes")
        out = []
        for d in arr:
            name = d.name.decode()
            row = d.stride[1] // d.stride[0] if d.stride[0] else d.w
            if name in share:
                s = share[name]
                if s.nbytes != d.size:
                    raise RuntimeError(f"cannot share {name!r}: {s.nbytes} bytes vs {d.size} expected")
                out.append(Tensor(name, (d.n, d.c, d.h, d.w), d.size, row, s.ptr, s.reg, owned=False))
                continue
            ptr = dev.cuda.alloc(d.size)
            reg = C.c_void_p()
            dev.check(dev.cudla.cudlaMemRegister(dev.handle, ptr, d.size, C.byref(reg), 0), "cudlaMemRegister")
            out.append(Tensor(name, (d.n, d.c, d.h, d.w), d.size, row, ptr, reg))
        return out

    def submit(self) -> None:
        self.dev.check(self.dev.cudla.cudlaSubmitTask(self.dev.handle, C.byref(self.task), 1, self.stream, 0), "cudlaSubmitTask")

    def input(self, name: str) -> Tensor:
        return next(t for t in self.inputs if t.name == name)

    def write(self, i, array: np.ndarray) -> None:
        t = self.input(i) if isinstance(i, str) else self.inputs[i]
        a = np.asarray(array, dtype=np.float16).reshape(t.shape)
        if t.row != t.shape[3]:
            p = np.zeros((*t.shape[:3], t.row), dtype=np.float16)
            p[..., : t.shape[3]] = a
            a = p
        self.dev.cuda.htod(t.ptr, np.ascontiguousarray(a).tobytes())
        self.dev.cuda.sync()  # the copy must finish before the DLA task starts

    def read(self, i: int = 0) -> np.ndarray:
        t = self.outputs[i]
        raw = np.frombuffer(self.dev.cuda.dtoh(t.ptr, t.nbytes), dtype=np.float16)
        return raw.reshape(*t.shape[:3], t.row)[..., : t.shape[3]].copy()

    def run(self) -> None:
        with keep_awake():
            self.submit()
            self.dev.cuda.sync(self.stream)

    def close(self) -> None:
        self.dev.cuda.sync(self.stream)
        for t in self.inputs + self.outputs:
            if t.owned:
                self.dev.cudla.cudlaMemUnregister(self.dev.handle, t.ptr)
                self.dev.cuda.free(t.ptr)
        self.dev.cudla.cudlaModuleUnload(self.handle, 0)
        if self._own_stream:  # every reload of a bucket used to leak its stream
            self.dev.cuda.destroy_stream(self.stream)


class DlaChain:
    """Several loadables run back to back on one CUDA stream. Module k's input named like `chain_input` is bound to
    module k-1's first output; inputs listed in `shared` (e.g. an attention mask) are bound to module 0's buffer."""

    def __init__(self, dev: "DlaDevice", loadables: list[bytes], chain_input: str = "x", shared: tuple = ()) -> None:
        dev.cuda.bind()  # may be created lazily on a server worker thread that has no current CUDA context
        self.dev, self.stream, self.modules = dev, dev.cuda.stream(), []
        for blob in loadables:
            share = {}
            if self.modules:
                share[chain_input] = self.modules[-1].outputs[0]
                share.update({n: self.modules[0].input(n) for n in shared})
            self.modules.append(DlaModule(dev, blob, share, self.stream))

    def write(self, name: str, array: np.ndarray) -> None:
        self.dev.cuda.bind()
        self.modules[0].write(name, array)

    def run(self) -> np.ndarray:
        self.dev.cuda.bind()
        with keep_awake():
            for m in self.modules:
                m.submit()
            self.dev.cuda.sync(self.stream)
        return self.modules[-1].read(0)

    def close(self) -> None:
        for m in reversed(self.modules):
            m.close()
        self.dev.cuda.destroy_stream(self.stream)  # created in __init__; the modules only borrowed it


class DlaDevice:
    def __init__(self) -> None:
        self.cuda = Cuda()  # hybrid mode needs a current CUDA context before cudlaCreateDevice
        self.cudla = _load_cudla()
        self.handle = C.c_void_p()
        self.check(self.cudla.cudlaCreateDevice(0, C.byref(self.handle), CUDLA_CUDA_DLA), "cudlaCreateDevice")
        # A DLA task that never completes would otherwise block forever (seen once during a long Llama-Nemotron run);
        # with a timeout it surfaces as an error instead. NPU_TASK_TIMEOUT_MS=0 leaves the driver default.
        timeout = int(os.environ.get("NPU_TASK_TIMEOUT_MS", "30000"))
        if timeout > 0:
            self.check(self.cudla.cudlaSetTaskTimeoutInMs(self.handle, timeout), "cudlaSetTaskTimeoutInMs")

    @staticmethod
    def check(rc: int, what: str) -> None:
        if rc:
            raise RuntimeError(f"{what} failed: {STATUS.get(rc & 0xFFFFFFFF, hex(rc))}")

    def load(self, loadable: bytes) -> DlaModule:
        return DlaModule(self, loadable)

    def close(self) -> None:
        self.cudla.cudlaDestroyDevice(self.handle)

    def __enter__(self) -> "DlaDevice":
        return self

    def __exit__(self, *exc) -> None:
        self.close()
