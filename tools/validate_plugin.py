#!/usr/bin/env python3
"""Author-side validator and packer for a single-payload CrossPoint plugin.

Usage:
  validate_plugin.py [--repository .] [--tag vX.Y.Z] [--output dist]
Without --output it only validates. With --output it also writes
<id>-<version>.crosspoint-plugin.zip (never overwrites).
"""
import argparse, json, re, sys, zipfile
from pathlib import Path, PurePosixPath

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]*$")
VER_RE = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
SUFFIX = ".crosspoint-plugin"
FORBIDDEN = {"token.json"}


class ValidationError(Exception):
    pass


def find_payload(repo: Path) -> Path:
    dirs = [p for p in repo.iterdir() if p.is_dir() and p.name.endswith(SUFFIX)]
    if len(dirs) != 1:
        raise ValidationError(f"expected exactly one direct-child *{SUFFIX} dir, found {len(dirs)}")
    return dirs[0]


def safe_path(rel: str) -> None:
    if not isinstance(rel, str) or not rel:
        raise ValidationError(f"bad files entry: {rel!r}")
    if rel.startswith("/") or "\\" in rel or ".." in PurePosixPath(rel).parts:
        raise ValidationError(f"unsafe path: {rel}")
    if rel.endswith(SUFFIX) or rel.startswith("./"):
        raise ValidationError(f"path must be payload-relative: {rel}")


def validate(repo: Path, tag: str | None = None) -> tuple[Path, dict]:
    payload = find_payload(repo)
    pid = payload.name[: -len(SUFFIX)]
    mpath = payload / "manifest.json"
    if not mpath.is_file():
        raise ValidationError("manifest.json missing")
    m = json.loads(mpath.read_text(encoding="utf-8"))
    if m.get("name") != pid:
        raise ValidationError(f"manifest name {m.get('name')!r} != directory stem {pid!r}")
    if not ID_RE.match(pid):
        raise ValidationError(f"unsafe plugin id {pid!r}")
    if not VER_RE.match(str(m.get("version", ""))):
        raise ValidationError(f"version must be MAJOR.MINOR.PATCH: {m.get('version')!r}")
    files = m.get("files")
    if not isinstance(files, list) or not files or len(set(files)) != len(files):
        raise ValidationError("files must be a non-empty list of unique paths")
    lowered = [f.lower() for f in files]
    if len(set(lowered)) != len(lowered):
        raise ValidationError("case-insensitive path collision in files")
    for f in files:
        safe_path(f)
        if PurePosixPath(f).name in FORBIDDEN:
            raise ValidationError(f"forbidden file: {f}")
        if not (payload / f).is_file() or (payload / f).is_symlink():
            raise ValidationError(f"declared file missing or symlink: {f}")
    if "manifest.json" not in files:
        raise ValidationError("files must include manifest.json")
    if not ({"device.json", "plugin.js"} & set(files)):
        raise ValidationError("need device.json or plugin.js in files")
    actual = {p.relative_to(payload).as_posix() for p in payload.rglob("*") if p.is_file()}
    if actual != set(files):
        raise ValidationError(f"payload/files mismatch: undeclared={sorted(actual - set(files))}")
    if "variants" in m:
        raise ValidationError("this repo ships no variants; remove 'variants' or add variant payloads")
    for f in files:
        if f.endswith((".md", ".json", ".js")):
            (payload / f).read_text(encoding="utf-8")  # valid UTF-8
    if "README.md" in files:
        raw = (payload / "README.md").read_bytes()
        if len(raw) > 2048:
            raise ValidationError("README.md must be at most 2 KiB")
        if not re.fullmatch(rb"[\x20-\x7E\n]*", raw) or re.search(rb"(?m)^#", raw):
            raise ValidationError("README.md must be printable ASCII with no heading markers")
    if "device.json" in files:
        d =json.loads((payload / "device.json").read_text(encoding="utf-8"))
        if (payload / "device.json").stat().st_size >= 8192:
            raise ValidationError("device.json must be < 8 KB")
        if "version" in d and d["version"] != m["version"]:
            raise ValidationError("device.json version != manifest version")
    if tag is not None and tag.lstrip("v") != m["version"]:
        raise ValidationError(f"tag {tag} does not match manifest version {m['version']}")
    return payload, m


def package(payload: Path, m: dict, out: Path) -> Path:
    out.mkdir(parents=True, exist_ok=True)
    zpath = out / f"{m['name']}-{m['version']}.crosspoint-plugin.zip"
    if zpath.exists():
        raise ValidationError(f"refusing to overwrite {zpath}")
    root = payload.name
    with zipfile.ZipFile(zpath, "w", zipfile.ZIP_DEFLATED) as z:
        for f in m["files"]:
            info = zipfile.ZipInfo(f"{root}/{f}", date_time=(2020, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, (payload / f).read_bytes())
    with zipfile.ZipFile(zpath) as z:
        names = sorted(z.namelist())
        if names != sorted(f"{root}/{f}" for f in m["files"]):
            raise ValidationError("ZIP members do not match declared files")
    return zpath


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--repository", default=".")
    ap.add_argument("--tag")
    ap.add_argument("--output")
    a = ap.parse_args(argv)
    try:
        payload, m = validate(Path(a.repository), a.tag)
        print(f"OK {m['name']} {m['version']} ({len(m['files'])} files)")
        if a.output:
            print("wrote", package(payload, m, Path(a.output)))
    except (ValidationError, json.JSONDecodeError, UnicodeDecodeError) as e:
        print("FAIL:", e, file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
