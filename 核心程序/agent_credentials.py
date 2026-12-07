"""Store explicitly saved API profiles under the current Windows user."""

import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

APP_STORAGE_DIR = "ResearchAgentWorkbench"
PROVIDER_ID_RE = re.compile(r"^[a-z0-9_-]{1,32}$")


class DataBlob(ctypes.Structure):
    _fields_ = [("size", wintypes.DWORD), ("data", ctypes.c_void_p)]


def available():
    return os.name == "nt" and bool(os.environ.get("LOCALAPPDATA"))


def profile_path(provider):
    if not available():
        raise OSError("Windows user storage is unavailable")
    if not isinstance(provider, str) or not PROVIDER_ID_RE.fullmatch(provider):
        raise ValueError("Invalid provider")
    return Path(os.environ["LOCALAPPDATA"]) / APP_STORAGE_DIR / f"{provider}.dpapi"


def protect(data, encrypt):
    library = ctypes.WinDLL("crypt32", use_last_error=True)
    function = library.CryptProtectData if encrypt else library.CryptUnprotectData
    function.argtypes = [ctypes.POINTER(DataBlob), ctypes.c_void_p, ctypes.c_void_p,
                         ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(DataBlob)]
    function.restype = wintypes.BOOL
    local_free = ctypes.WinDLL("kernel32").LocalFree
    local_free.argtypes = [ctypes.c_void_p]
    local_free.restype = ctypes.c_void_p
    source_buffer = ctypes.create_string_buffer(data)
    source = DataBlob(len(data), ctypes.addressof(source_buffer))
    target = DataBlob()
    if not function(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(target)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(target.data, target.size)
    finally:
        if not encrypt:
            ctypes.memset(target.data, 0, target.size)
        local_free(target.data)


def load(provider):
    if not available():
        return None
    path = profile_path(provider)
    try:
        with path.open("rb") as file:
            encrypted = file.read(16385)
            updated = os.fstat(file.fileno()).st_mtime_ns
    except FileNotFoundError:
        return None
    if not encrypted or len(encrypted) > 16384:
        raise OSError("Invalid credential record size")
    profile = json.loads(protect(encrypted, False))
    if not isinstance(profile, dict) or not all(isinstance(profile.get(name), str) for name in ("key", "model")):
        raise OSError("Invalid credential record")
    if "base_url" in profile and not isinstance(profile["base_url"], str):
        raise OSError("Invalid credential record")
    return {**profile, "updated": updated}


def save(provider, key, model, base_url=""):
    path = profile_path(provider)
    payload = {"key": key, "model": model, "base_url": base_url}
    secret = protect(json.dumps(payload).encode("utf-8"), True)
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(secret)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def forget(provider):
    profile_path(provider).unlink(missing_ok=True)
