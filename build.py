#!/usr/bin/env python3
"""把 src/ 打包成安装文件。

    python3 build.py                  只打包
    python3 build.py 用户名/仓库名      同时写好自动更新地址（仓库必须是公开的）

macOS 和 Windows 用的是同一套代码，两个安装文件内容相同，分开放只是方便下载。
"""
import hashlib
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC = ROOT / "src"
PLATFORMS = ["macOS", "Windows"]


def package(target):
    with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED) as z:
        for path in sorted(SRC.rglob("*")):
            if path.is_file() and not path.name.startswith("."):
                # 固定时间戳，这样同样的代码总是打出同样的文件
                info = zipfile.ZipInfo(path.relative_to(SRC).as_posix(), (2026, 1, 1, 0, 0, 0))
                info.compress_type = zipfile.ZIP_DEFLATED
                info.external_attr = 0o644 << 16
                z.writestr(info, path.read_bytes())


def main():
    manifest_file = SRC / "manifest.json"
    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    app = manifest["applications"]["zotero"]
    repo = sys.argv[1] if len(sys.argv) > 1 else None
    raw = f"https://raw.githubusercontent.com/{repo}/main" if repo else None
    if repo:
        app["update_url"] = f"{raw}/updates.json"
        manifest["homepage_url"] = f"https://github.com/{repo}"
        manifest_file.write_text(json.dumps(manifest, ensure_ascii=False, indent="\t") + "\n", encoding="utf-8")

    for platform in PLATFORMS:
        folder = ROOT / platform
        folder.mkdir(exist_ok=True)
        target = folder / f"litnotes-{platform}.xpi"
        package(target)
        print(target.relative_to(ROOT), target.stat().st_size, "bytes")

    if repo:
        digest = hashlib.sha256(target.read_bytes()).hexdigest()
        updates = {"addons": {app["id"]: {"updates": [{
            "version": manifest["version"],
            "update_link": f"{raw}/{PLATFORMS[0]}/litnotes-{PLATFORMS[0]}.xpi",
            "update_hash": f"sha256:{digest}",
            "applications": {"zotero": {
                "strict_min_version": app["strict_min_version"],
                "strict_max_version": app["strict_max_version"],
            }},
        }]}}}
        (ROOT / "updates.json").write_text(json.dumps(updates, indent="\t") + "\n", encoding="utf-8")
        print("updates.json", manifest["version"])


main()
