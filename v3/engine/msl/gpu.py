"""NVIDIA GPU support for interpreting lyrics: NVIDIA's CUDA libraries (cuBLAS and cuDNN), downloaded once.

CTranslate2 (which runs the Whisper models) loads cublas64_12.dll and cudnn64_9.dll when it first uses the GPU;
they aren't part of the app (about 1.2 GB) or of NVIDIA's driver. They come from NVIDIA's own wheels on PyPI
(checked against PyPI's SHA-256), and only the DLLs are kept, in the cache folder.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import threading
import urllib.request
import zipfile

from . import cache_root, user_agent

# NVIDIA's wheels: (package, version, folder in the wheel with the DLLs). CUDA 12 / cuDNN 9, as CTranslate2 4.x needs.
WHEELS = (
    ("nvidia-cublas-cu12", "12.9.1.4", "nvidia/cublas/bin/"),
    ("nvidia-cudnn-cu12", "9.29.0.40", "nvidia/cudnn/bin/"),
)
NEEDED = ("cublas64_12.dll", "cublasLt64_12.dll", "cudnn64_9.dll", "cudnn_ops64_9.dll", "cudnn_cnn64_9.dll")
SKIP = ("nvblas",)                                   # not used
PRELOAD = ("cublasLt64_12.dll", "cublas64_12.dll", "cudnn_graph64_9.dll", "cudnn64_9.dll", "cudnn_ops64_9.dll",
           "cudnn_cnn64_9.dll", "cudnn_adv64_9.dll", "cudnn_engines_precompiled64_9.dll")
SIZE_MB = 1200                                       # the two downloads, roughly
_lock = threading.Lock()
_active = False
_keep = []                                           # loaded DLLs and DLL directories stay for the process


class Cancelled(Exception):
    pass


def lib_dir() -> str:
    return os.path.join(cache_root(), "gpu")


def ready() -> bool:
    """NVIDIA's libraries are downloaded (Windows; elsewhere they come with the system's CUDA)."""
    if sys.platform != "win32":
        return True
    d = lib_dir()
    return all(os.path.isfile(os.path.join(d, n)) for n in NEEDED)


def devices() -> int:
    """How many NVIDIA GPUs CTranslate2 sees (0 without a GPU or driver)."""
    try:
        import ctranslate2
        return int(ctranslate2.get_cuda_device_count())
    except Exception:
        return 0


def activate() -> bool:
    """Make the downloaded libraries findable (and load them now, so CTranslate2 finds them by name)."""
    global _active
    if sys.platform != "win32" or _active:
        return _active or sys.platform != "win32"
    if not ready():
        return False
    d = lib_dir()
    os.environ["PATH"] = d + os.pathsep + os.environ.get("PATH", "")
    try:
        _keep.append(os.add_dll_directory(d))
    except (AttributeError, OSError):
        pass
    import ctypes
    for name in PRELOAD:
        p = os.path.join(d, name)
        if os.path.isfile(p):
            try:
                _keep.append(ctypes.WinDLL(p))
            except OSError:
                pass                                 # loaded later by name, if it's needed at all
    _active = True
    return True


def _wheel_url(package: str, version: str) -> tuple[str, str, int]:
    req = urllib.request.Request(f"https://pypi.org/pypi/{package}/{version}/json",
                                 headers={"User-Agent": user_agent()})
    with urllib.request.urlopen(req, timeout=60) as r:
        info = json.load(r)
    for f in info.get("urls", []):
        if f["filename"].endswith("win_amd64.whl"):
            return f["url"], f["digests"]["sha256"], int(f["size"])
    raise RuntimeError(f"No Windows download of {package} {version}")


def install(progress=None, note=None, cancel: threading.Event | None = None) -> str:
    """Download NVIDIA's libraries (once). progress(fraction, text) in MB over both downloads."""
    with _lock:
        if ready():
            return lib_dir()
        say = note or (lambda _t: None)
        d = lib_dir()
        os.makedirs(d, exist_ok=True)
        files = [(pkg, ver, inner, *_wheel_url(pkg, ver)) for pkg, ver, inner in WHEELS]
        total = sum(f[5] for f in files) or 1
        total_mb = total / 1e6
        say(f"GPU libraries {total_mb:.0f} MB")
        done = 0
        for pkg, ver, inner, url, sha, size in files:
            tmp = os.path.join(d, f"{pkg}-{ver}.whl.part")
            h = hashlib.sha256()
            req = urllib.request.Request(url, headers={"User-Agent": user_agent()})
            with urllib.request.urlopen(req, timeout=60) as r, open(tmp, "wb") as fh:
                while True:
                    if cancel is not None and cancel.is_set():
                        fh.close()
                        os.remove(tmp)
                        raise Cancelled()
                    chunk = r.read(1 << 20)
                    if not chunk:
                        break
                    fh.write(chunk)
                    h.update(chunk)
                    done += len(chunk)
                    if progress:
                        progress(min(0.99, done / total), f"GPU libraries {done / 1e6:.0f}/{total_mb:.0f} MB")
            if h.hexdigest() != sha:
                os.remove(tmp)
                raise RuntimeError(f"The download of {pkg} didn't match PyPI's checksum")
            say("Unpacking GPU libraries")
            with zipfile.ZipFile(tmp) as z:
                for m in z.infolist():
                    name = m.filename.rsplit("/", 1)[-1]
                    if (m.filename.startswith(inner) and name.lower().endswith(".dll")
                            and not name.lower().startswith(SKIP)):
                        with z.open(m) as src, open(os.path.join(d, name + ".part"), "wb") as dst:
                            shutil.copyfileobj(src, dst, 1 << 20)
                        os.replace(os.path.join(d, name + ".part"), os.path.join(d, name))
            os.remove(tmp)
        if not ready():
            raise RuntimeError("NVIDIA's libraries were downloaded but some are missing")
        say("GPU libraries ready")
        return d


def remove() -> None:
    shutil.rmtree(lib_dir(), ignore_errors=True)
