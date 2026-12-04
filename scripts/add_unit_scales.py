"""Copies a GGUF, adding a scalar F32 '<name>.scale' = 1.0 for every NVFP4 weight that has none.

llama.cpp from late November 2026 refuses NVFP4 weights without a scale tensor; older builds used no scale (1.0) for
them. Every weight byte and metadata value is copied unchanged, so the new file computes exactly what the old engine did.
Usage: python add_unit_scales.py <llama.cpp>/gguf-py <in.gguf> <out.gguf>  (gguf-py from llama.cpp b12974 or later; needs numpy)"""
import sys

sys.path.insert(0, sys.argv[1])
import numpy as np  # noqa: E402
import gguf  # noqa: E402

src, dst = sys.argv[2], sys.argv[3]
reader = gguf.GGUFReader(src, "r")
arch = reader.fields[gguf.Keys.General.ARCHITECTURE].contents()
writer = gguf.GGUFWriter(dst, arch=arch, endianess=reader.endianess)
for field in reader.fields.values():
    if field.name == gguf.Keys.General.ARCHITECTURE or field.name.startswith("GGUF."):
        continue
    val_type = field.types[0]
    sub_type = field.types[-1] if val_type == gguf.GGUFValueType.ARRAY else None
    value = field.contents()
    if value is not None:
        writer.add_key_value(field.name, value, val_type, sub_type=sub_type)

names = {t.name for t in reader.tensors}
added = []
for t in reader.tensors:
    writer.add_tensor_info(t.name, t.data.shape, t.data.dtype, t.data.nbytes, t.tensor_type)
    if t.tensor_type == gguf.GGMLQuantizationType.NVFP4:
        base = t.name[:-7] if t.name.endswith(".weight") else t.name
        if base + ".scale" not in names:
            added.append(base + ".scale")
one = np.array([1.0], dtype=np.float32)
for name in added:
    writer.add_tensor_info(name, one.shape, one.dtype, one.nbytes, gguf.GGMLQuantizationType.F32)

writer.write_header_to_file()
writer.write_kv_data_to_file()
writer.write_ti_data_to_file()
for t in reader.tensors:
    writer.write_tensor_data(t.data, tensor_endianess=reader.endianess)
for _ in added:
    writer.write_tensor_data(one, tensor_endianess=reader.endianess)
writer.close()
print(f"{dst}: copied {len(reader.tensors)} tensors, added {len(added)} unit scales")
