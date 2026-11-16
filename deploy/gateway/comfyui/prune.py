#!/usr/bin/env python3
"""Prune ComfyUI output and temp files by age and total size.

Runs as the dedicated ComfyUI service user, so it can only reach the private
output and temp trees. Symlinks are never followed or deleted.
"""

from __future__ import annotations

import argparse
import os
import stat
import sys
import time
from dataclasses import dataclass


@dataclass(frozen=True)
class FileInfo:
    path: str
    size: int
    mtime: float


def collect_files(root: str) -> list[FileInfo]:
    files: list[FileInfo] = []
    if not os.path.isdir(root):
        return files
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = [
            name
            for name in dirnames
            if not os.path.islink(os.path.join(dirpath, name))
        ]
        for name in filenames:
            path = os.path.join(dirpath, name)
            try:
                info = os.lstat(path)
            except OSError as exc:
                print(f"skip {path}: {exc}", file=sys.stderr, flush=True)
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            files.append(FileInfo(path, info.st_size, info.st_mtime))
    return files


def remove_empty_dirs(root: str) -> int:
    removed = 0
    if not os.path.isdir(root):
        return removed
    for dirpath, dirnames, filenames in os.walk(root, topdown=False, followlinks=False):
        if os.path.abspath(dirpath) == os.path.abspath(root):
            continue
        try:
            if not os.listdir(dirpath):
                os.rmdir(dirpath)
                removed += 1
        except OSError:
            pass
    return removed


def prune(
    root: str,
    label: str,
    max_age_days: float,
    max_bytes: int,
    dry_run: bool,
) -> dict[str, int]:
    now = time.time()
    files = collect_files(root)
    deleted_files = 0
    deleted_bytes = 0

    if max_age_days > 0:
        cutoff = now - max_age_days * 86400
        for item in files:
            if item.mtime < cutoff:
                if not dry_run:
                    try:
                        os.unlink(item.path)
                    except OSError as exc:
                        print(f"delete failed {item.path}: {exc}", file=sys.stderr, flush=True)
                        continue
                deleted_files += 1
                deleted_bytes += item.size

    remaining = collect_files(root)
    total = sum(item.size for item in remaining)
    if max_bytes > 0 and total > max_bytes:
        for item in sorted(remaining, key=lambda value: (value.mtime, value.path)):
            if total <= max_bytes:
                break
            if not dry_run:
                try:
                    os.unlink(item.path)
                except OSError as exc:
                    print(f"delete failed {item.path}: {exc}", file=sys.stderr, flush=True)
                    continue
            total -= item.size
            deleted_files += 1
            deleted_bytes += item.size

    empty_dirs = 0 if dry_run else remove_empty_dirs(root)
    print(
        f"{label}: deleted_files={deleted_files} deleted_bytes={deleted_bytes} "
        f"remaining_bytes={max(total, 0)} empty_dirs={empty_dirs} "
        f"max_age_days={max_age_days} max_bytes={max_bytes} dry_run={dry_run}",
        flush=True,
    )
    return {
        "deleted_files": deleted_files,
        "deleted_bytes": deleted_bytes,
        "remaining_bytes": max(total, 0),
        "empty_dirs": empty_dirs,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", required=True)
    parser.add_argument("--temp-dir", required=True)
    parser.add_argument("--max-age-days", type=float, default=7)
    parser.add_argument("--temp-max-age-days", type=float, default=1)
    parser.add_argument("--max-output-gb", type=float, default=20)
    parser.add_argument("--max-temp-gb", type=float, default=2)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.max_age_days < 0 or args.temp_max_age_days < 0:
        parser.error("age limits cannot be negative")
    if args.max_output_gb < 0 or args.max_temp_gb < 0:
        parser.error("size limits cannot be negative")
    return args


def main() -> int:
    args = parse_args()
    gib = 1024**3
    prune(
        args.output_dir,
        "output",
        args.max_age_days,
        int(args.max_output_gb * gib),
        args.dry_run,
    )
    prune(
        args.temp_dir,
        "temp",
        args.temp_max_age_days,
        int(args.max_temp_gb * gib),
        args.dry_run,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
