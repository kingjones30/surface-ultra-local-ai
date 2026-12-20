"""NPU install checks that need no NPU, TensorRT or model weights (GitHub issue #42).
    python -m unittest -v npu.test_install
"""
from __future__ import annotations

import json
import struct
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from npu import build_service_models as bsm  # noqa: E402
from npu.cuda_find import candidate_dirs, dll_arch, find_cudart  # noqa: E402
from npu.dla import weights_dir  # noqa: E402


def fake_dll(path: Path, machine: int) -> Path:
    """A minimal PE header: 'MZ', e_lfanew at 0x3C pointing to 'PE\\0\\0' + machine type."""
    path.parent.mkdir(parents=True, exist_ok=True)
    head = bytearray(64)
    head[:2] = b"MZ"
    struct.pack_into("<I", head, 0x3C, 64)
    path.write_bytes(bytes(head) + b"PE\0\0" + struct.pack("<H", machine) + b"\0" * 16)
    return path


ARM64, X64 = 0xAA64, 0x8664


class CudaRuntimeDiscovery(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.loaded = []

    def load(self, p):
        self.loaded.append(p)

    def env(self, **kw):
        return {"PATH": "", "ProgramFiles": str(self.tmp / "pf"), "USERPROFILE": str(self.tmp / "home"), **kw}

    def test_arm64_subfolder_of_cuda_path(self):
        # the reporter's layout: C:\cuda-13.5\bin\arm64\cudart64_13.dll, nothing in bin\
        cuda = self.tmp / "cuda-13.5"
        want = fake_dll(cuda / "bin" / "arm64" / "cudart64_13.dll", ARM64)
        got, _ = find_cudart(self.env(CUDA_PATH=str(cuda)), "arm64", self.load)
        self.assertEqual(Path(got), want)

    def test_arm64_preferred_over_x64_in_bin(self):
        cuda = self.tmp / "cuda"
        fake_dll(cuda / "bin" / "cudart64_13.dll", X64)
        want = fake_dll(cuda / "bin" / "arm64" / "cudart64_13.dll", ARM64)
        got, _ = find_cudart(self.env(CUDA_PATH=str(cuda)), "arm64", self.load)
        self.assertEqual(Path(got), want)

    def test_wrong_architecture_is_skipped_with_a_reason(self):
        cuda = self.tmp / "cuda"
        fake_dll(cuda / "bin" / "cudart64_13.dll", X64)
        got, tried = find_cudart(self.env(CUDA_PATH=str(cuda)), "arm64", self.load)
        self.assertIsNone(got)
        self.assertEqual(self.loaded, [])
        self.assertTrue(any("x64 build" in t for t in tried), tried)

    def test_found_without_cuda_path_in_the_usual_places(self):
        want = fake_dll(self.tmp / "home" / "cuda-13.5" / "bin" / "arm64" / "cudart64_13.dll", ARM64)
        got, _ = find_cudart(self.env(), "arm64", self.load)
        self.assertEqual(Path(got), want)

    def test_path_folder_and_its_arm64_subfolder(self):
        d = self.tmp / "tools"
        want = fake_dll(d / "arm64" / "cudart64_12.dll", ARM64)
        got, _ = find_cudart(self.env(PATH=str(d)), "arm64", self.load)
        self.assertEqual(Path(got), want)

    def test_a_dll_that_will_not_load_is_skipped(self):
        cuda = self.tmp / "cuda"
        fake_dll(cuda / "bin" / "arm64" / "cudart64_13.dll", ARM64)

        def refuse(p):
            raise OSError("missing dependency")
        got, tried = find_cudart(self.env(CUDA_PATH=str(cuda)), "arm64", refuse)
        self.assertIsNone(got)
        self.assertTrue(any("would not load" in t for t in tried), tried)

    def test_versioned_cuda_path_variables_are_searched(self):
        cuda = self.tmp / "v13"
        want = fake_dll(cuda / "bin" / "arm64" / "cudart64_13.dll", ARM64)
        self.assertIn(cuda / "bin" / "arm64", candidate_dirs(self.env(CUDA_PATH_V13_5=str(cuda)), "arm64"))
        got, _ = find_cudart(self.env(CUDA_PATH_V13_5=str(cuda)), "arm64", self.load)
        self.assertEqual(Path(got), want)

    def test_dll_arch_reads_the_pe_header(self):
        self.assertEqual(dll_arch(fake_dll(self.tmp / "a.dll", ARM64)), "arm64")
        (self.tmp / "b.dll").write_bytes(b"not a dll")
        self.assertIsNone(dll_arch(self.tmp / "b.dll"))


class ModelSelectionAndManifest(unittest.TestCase):
    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.cache = self.tmp / "cache"
        self.cache.mkdir()

    def test_default_build_compiles_only_the_default_models(self):
        names = [m["name"] for m in bsm.select_models([])]
        self.assertEqual(sorted(names), ["bge-reranker-v2-m3", "nemotron-3-embed-1b"])
        self.assertNotIn("qwen3-embedding-0.6b", names)

    def test_default_models_match_what_setup_downloads(self):
        setup = (ROOT / "scripts" / "Setup-NPU.ps1").read_text(encoding="utf-8")
        default_block = setup.split("$weightRepos = @(", 1)[1].split("if ($AllModels)", 1)[0]
        optional_block = setup.split("if ($AllModels)", 1)[1].split("$weightsDir", 1)[0]
        for m in bsm.MODELS:
            slug = Path(m["weights"]).name
            self.assertIn(slug, default_block if m.get("default") else optional_block, m["name"])

    def test_all_and_only(self):
        self.assertEqual(len(bsm.select_models(["--all"])), len(bsm.MODELS))
        self.assertEqual([m["name"] for m in bsm.select_models(["--only", "bge-reranker-v2-m3"])], ["bge-reranker-v2-m3"])
        with self.assertRaises(SystemExit):
            bsm.select_models(["--only", "no-such-model"])

    def test_missing_weights_are_named(self):
        m = {"name": "x", "weights": self.tmp / "w"}
        self.assertEqual(bsm.missing_weights(m), ["config.json", "model.safetensors"])
        (self.tmp / "w").mkdir()
        (self.tmp / "w" / "config.json").write_text("{}")
        self.assertEqual(bsm.missing_weights(m), ["model.safetensors"])

    def model(self, name, kind="embedder"):
        return {"kind": kind, "arch": "llama", "name": name, "weights": self.tmp / "weights" / name, "buckets": (128,)}

    def dla(self, *names):
        for n in names:
            (self.cache / n).write_bytes(b"x")

    def weights(self, *names):
        for n in names:
            d = self.tmp / "weights" / n
            d.mkdir(parents=True, exist_ok=True)
            for f in bsm.RUNTIME_FILES:
                (d / f).write_bytes(b"x")

    def test_sequential_only_runs_keep_earlier_models(self):
        # issue #42 step 5: compile one model, then another with --only; both must stay registered
        path = self.cache / "services.json"
        self.dla("a_T128_L0-4.dla", "b_T128_L0-4.dla")
        self.weights("a", "b")
        m1 = bsm.register(bsm.load_manifest(path), self.model("a", "reranker"), {128: ["a_T128_L0-4.dla"]}, self.cache)
        bsm.save_manifest(path, m1)
        m2 = bsm.register(bsm.load_manifest(path), self.model("b"), {128: ["b_T128_L0-4.dla"]}, self.cache)
        bsm.save_manifest(path, m2)
        final = json.loads(path.read_text())
        self.assertIn("a", final["rerankers"])
        self.assertIn("b", final["embedders"])
        self.assertFalse((self.cache / "services.json.tmp").exists())

    def test_a_model_with_a_missing_dla_file_is_not_registered(self):
        self.weights("a")
        with self.assertRaises(RuntimeError):
            bsm.register({}, self.model("a"), {128: ["gone.dla"]}, self.cache)

    def test_a_model_with_missing_weights_is_not_registered(self):
        self.dla("a1.dla")
        with self.assertRaises(RuntimeError):
            bsm.register({}, self.model("a"), {128: ["a1.dla"]}, self.cache)

    def test_check_needs_every_file(self):
        self.dla("a1.dla")
        self.weights("a")
        manifest = {"embedders": {"a": {"weights": "weights/a", "buckets": {"128": ["a1.dla", "a2.dla"]}}}}
        self.assertFalse(bsm.registered(manifest, self.model("a"), self.cache))
        self.dla("a2.dla")
        self.assertTrue(bsm.registered(manifest, self.model("a"), self.cache))
        self.assertFalse(bsm.registered(manifest, self.model("other"), self.cache))

    def test_check_needs_the_weights(self):
        # --check said "complete" with the weights gone; the service then had nothing to open
        self.dla("a1.dla")
        manifest = {"embedders": {"a": {"weights": "weights/a", "buckets": {"128": ["a1.dla"]}}}}
        self.assertFalse(bsm.registered(manifest, self.model("a"), self.cache))
        self.weights("a")
        self.assertTrue(bsm.registered(manifest, self.model("a"), self.cache))
        (self.tmp / "weights" / "a" / "tokenizer.json").unlink()
        self.assertFalse(bsm.registered(manifest, self.model("a"), self.cache))
        no_weights_key = {"embedders": {"a": {"buckets": {"128": ["a1.dla"]}}}}
        self.assertFalse(bsm.registered(no_weights_key, self.model("a"), self.cache))
        escaping = {"embedders": {"a": {"weights": "../a", "buckets": {"128": ["a1.dla"]}}}}
        self.assertFalse(bsm.registered(escaping, self.model("a"), self.cache))

    def test_weights_are_stored_relative_to_the_services_folder(self):
        self.dla("a1.dla")
        self.weights("a")
        entry = bsm.register({}, self.model("a"), {128: ["a1.dla"]}, self.cache)["embedders"]["a"]
        self.assertEqual(entry["weights"], "weights/a")
        self.assertFalse(Path(entry["weights"]).is_absolute())

    def test_a_moved_services_folder_keeps_working(self):
        # an old manifest written in another services folder: absolute weights paths that no longer exist
        old = Path(tempfile.mkdtemp()) / "old-services" / "weights" / "a"
        path = self.cache / "services.json"
        path.write_text(json.dumps({"embedders": {"a": {"weights": str(old), "buckets": {"128": ["a1.dla"]}}}}))
        self.dla("a1.dla")
        self.weights("a")
        manifest = bsm.load_manifest(path)
        self.assertEqual(manifest["embedders"]["a"]["weights"], "weights/a")
        self.assertTrue(bsm.registered(manifest, self.model("a"), self.cache))
        # the service side maps an old absolute entry the same way, under its own services folder
        self.assertEqual(weights_dir(self.tmp, str(old)), (self.tmp / "weights" / "a").resolve())
        self.assertEqual(weights_dir(self.tmp, "weights/a"), (self.tmp / "weights" / "a").resolve())
        with self.assertRaises(ValueError):
            weights_dir(self.tmp, "../elsewhere")

    def test_an_unreadable_manifest_starts_fresh(self):
        path = self.cache / "services.json"
        path.write_text("{half a file")
        self.assertEqual(bsm.load_manifest(path), {})

    def test_build_stops_before_compiling_when_weights_are_missing(self):
        old_w, old_models = bsm.W, bsm.MODELS
        try:
            bsm.MODELS = [dict(self.model("a"), default=True)]
            self.assertEqual(bsm.main([]), 2)
        finally:
            bsm.W, bsm.MODELS = old_w, old_models


class TensorRtImport(unittest.TestCase):
    def test_both_module_names_are_tried(self):
        src = (ROOT / "npu" / "dla.py").read_text(encoding="utf-8")
        self.assertIn('("tensorrt", "tensorrt_bindings")', src)
        self.assertNotIn("import tensorrt_bindings as trt", src)


if __name__ == "__main__":
    unittest.main()
