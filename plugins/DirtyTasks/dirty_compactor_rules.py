"""Rule validation, file identity, and resize calculations for DirtyCompactor."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path

# Quality tables are generated from schemas/dirtyCompactor.settings.json and shared with the browser.
from dirty_tasks_metadata import CONSTANTS as ALL_CONSTANTS
CONSTANTS = ALL_CONSTANTS["encoding"]
PERFORMANCE = CONSTANTS["performance"]

ENCODERS = {"h264": {"cpu": "libx264", "nvenc": "h264_nvenc", "qsv": "h264_qsv", "amf": "h264_amf"},
            "hevc": {"cpu": "libx265", "nvenc": "hevc_nvenc", "qsv": "hevc_qsv", "amf": "hevc_amf"}}
# Typical video Mbps of each constant-quality preset for a 1080p, 30 fps
# output. Presets encode by quality, not bitrate; these figures only estimate
# savings and skip files that are already this small. Other outputs scale by
# pixel count (sub-linearly) and frame rate.
QUALITY_MBPS_1080P = CONSTANTS["qualityMbps1080p"]
# "visual" searches a constant-quality value per file for a VMAF target.
# "source" keeps each file's video bitrate: a codec/container conversion that
# is not required to shrink the file.
QUALITIES = tuple(item["value"] for item in CONSTANTS["qualities"])
VMAF_TARGETS = tuple(sorted(item["value"] for item in CONSTANTS["vmafTargets"]))
# Reencode only: "aac" converts WMA audio (the default, stored as no value), "keep" copies every
# audio stream and "only" converts WMA audio while copying the video.
AUDIO_MODES = ("aac", "keep", "only")


def fit_rule(rule):
    """The audio action and the All scenes switch became a Reencode audio choice and an empty filter."""
    if not isinstance(rule, dict):
        return rule
    rule = dict(rule)
    if rule.get("action") == "audio":
        rule.update(action="reencode", audio="only")
    if isinstance(rule.get("condition"), dict) and "all" in rule["condition"]:
        rule["condition"] = {key: value for key, value in rule["condition"].items() if key != "all"}
    if rule.get("action") != "reencode" or rule.get("audio") == "aac":
        rule.pop("audio", None)
    return rule


def audio_only(rule):
    """Rules that only convert WMA audio copy the video. Earlier previews and runs store a separate action."""
    return rule["action"] == "audio" or (rule["action"] == "reencode" and rule.get("audio") == "only")


def visual_preset(vmaf):
    """The constant-quality preset whose typical bitrate matches a VMAF target."""
    return "high" if int(vmaf) >= 96 else "balanced" if int(vmaf) >= 94 else "small"


class PluginError(RuntimeError):
    pass


class Cancelled(PluginError):
    pass


class Paused(Cancelled):
    """The run stops now and continues later; unfinished outputs are discarded."""


class Skipped(PluginError):
    """A run decided not to change this file; the original is untouched."""


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def file_hash(path, progress=None):
    result = hashlib.sha256()
    with open(path, "rb") as source:
        size = os.fstat(source.fileno()).st_size if progress else 0
        done = 0
        for block in iter(lambda: source.read(4 * 1024 * 1024), b""):
            result.update(block)
            if progress:
                done += len(block)
                progress(min(1, done / max(size, 1)))
    return result.hexdigest()


def quick_hash(path, chunk=1024 * 1024):
    """Fast fingerprint: size plus the first and last MiB.

    Used with identity() (size, mtime, device, inode) to notice a file that
    changed between Preview and a run without reading multi-gigabyte files.
    The full SHA-256 is taken when a run starts and guards replacement.
    """
    result = hashlib.sha256()
    with open(path, "rb") as source:
        size = source.seek(0, 2)
        result.update(str(size).encode())
        source.seek(0)
        result.update(source.read(chunk))
        if size > chunk:
            source.seek(max(chunk, size - chunk))
            result.update(source.read(chunk))
    return result.hexdigest()


def container_video_bitrate(streams, format_rate):
    """Video bitrate as container bitrate minus audio, or 0 when unknown.

    Avoids reading every packet of files whose video stream reports no usable
    bitrate (for example WMV). Needs every audio stream's bitrate.
    """
    try:
        total = float(format_rate or 0)
        audio = [s for s in streams if s.get("codec_type") == "audio"]
        if not total or any(not s.get("bit_rate") for s in audio):
            return 0
        rate = total - sum(float(s["bit_rate"]) for s in audio)
    except (TypeError, ValueError):
        return 0
    return rate if rate >= 10_000 else 0


def identity(path):
    path = Path(path)
    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents):
        raise PluginError("Symbolic links are not supported")
    info = path.stat()
    if not path.is_file() or info.st_nlink != 1:
        raise PluginError("Only unshared regular files are supported")
    return {"size": info.st_size, "mtime": info.st_mtime_ns, "device": info.st_dev, "inode": info.st_ino}


def limit(key, number):
    field = PERFORMANCE["fields"][key]
    if type(number) is not int or not field["min"] <= number <= field["max"]:
        raise PluginError(f'{field["label"]} must be a whole number from {field["min"]} to {field["max"]}')
    return number


def performance_settings(value):
    if not isinstance(value, dict):
        raise PluginError("Invalid performance settings")
    profile = value.get("profile", PERFORMANCE["defaultProfile"])
    if profile != "custom" and not any(p["value"] == profile for p in PERFORMANCE["profiles"]):
        raise PluginError("Choose a performance profile")
    result = {"profile": profile}
    for key in PERFORMANCE["fields"]:
        if key in value:
            result[key] = limit(key, value[key])
    for key in ("priority", "fallback"):
        if key in value:
            options = PERFORMANCE["priorities" if key == "priority" else "fallbacks"]
            if not any(item["value"] == value[key] for item in options):
                raise PluginError("Invalid " + key)
            result[key] = value[key]
    if "waitForSpace" in value:
        if not isinstance(value["waitForSpace"], bool):
            raise PluginError("Invalid free space policy")
        result["waitForSpace"] = value["waitForSpace"]
    folders = value.get("folders", [])
    if not isinstance(folders, list) or len(folders) > PERFORMANCE["maxFolders"]:
        raise PluginError("Invalid folder limits")
    seen = set()
    for folder in folders:
        path = folder.get("path") if isinstance(folder, dict) else None
        if not isinstance(path, str) or not Path(path).is_absolute() or "\x00" in path or ".." in Path(path).parts:
            raise PluginError("Choose a full folder path")
        if Path(path) in seen:
            raise PluginError("Choose each folder only once")
        seen.add(Path(path))
        result.setdefault("folders", []).append({"path": path, "files": limit("files", folder.get("files"))})
    return result


def validate_settings(value):
    if not isinstance(value, dict) or not isinstance(value.get("rules", []), list):
        raise PluginError("Rules must be a list")
    if value.get("schemaVersion", 1) != 1:
        raise PluginError("Unsupported rule schema version")
    ids = set()
    rules = []
    for rule in map(fit_rule, value.get("rules", [])):
        if not isinstance(rule, dict) or not rule.get("id") or rule["id"] in ids:
            raise PluginError("Each rule needs a unique ID")
        ids.add(rule["id"])
        if "maxFiles" in rule:
            limit("files", rule["maxFiles"])
        if rule.get("action") not in ("resize", "reencode"):
            raise PluginError("Invalid rule action")
        if rule.get("audio", "aac") not in AUDIO_MODES:
            raise PluginError("Invalid audio choice")
        condition = rule.get("condition") or {}
        if not isinstance(condition.get("scene", {}), dict) or not isinstance(condition.get("find", {}), dict):
            raise PluginError("Invalid native scene filter")
        # An empty filter takes every scene.
        if rule.get("enabled") and not str(rule.get("name", "")).strip():
            raise PluginError("Enabled rules need a name")
        if rule.get("codec") not in ENCODERS or rule.get("encoder") not in ("auto", "cpu", "nvenc", "qsv", "amf"):
            raise PluginError("Invalid codec or encoder")
        if rule.get("format") not in ("keep", "allow"):
            raise PluginError("Invalid format policy")
        if rule.get("quality", "custom") not in QUALITIES:
            raise PluginError("Invalid quality preset")
        # Converting only the audio copies the video, so its video settings are not used.
        video = not audio_only(rule)
        if video and rule.get("quality") == "visual" and rule.get("vmaf") not in VMAF_TARGETS:
            raise PluginError("Choose a visual quality target")
        if rule["action"] == "resize" and rule.get("quality") == "source":
            # Size is roughly bitrate × duration: a smaller picture at the
            # same bitrate saves nothing.
            raise PluginError("Same bitrate works with Reencode only; choose a quality for Resize")
        try:
            rate = float(rule.get("mbps", 0)) if video and rule.get("quality", "custom") == "custom" else 1
            sizes = [float(rule.get(key, 0)) for key in ("width", "height")] if rule["action"] == "resize" else [2, 2]
        except (ValueError, TypeError):
            raise PluginError("Enter valid bitrate and dimensions")
        if not math.isfinite(rate) or not 0.05 <= rate <= 1000 or any(not math.isfinite(v) or not 2 <= v <= 16384 or v != int(v) for v in sizes):
            raise PluginError("Bitrate must be 0.05–1000 Mbps; dimensions must be 2–16384")
        rules.append(rule)
    return {"schemaVersion": 1, "rules": rules, "automationPaused": bool(value.get("automationPaused", True)),
            "performance": performance_settings(value.get("performance", {}))}


def dimensions(width, height, rule):
    if rule["action"] != "resize":
        return width, height
    bw, bh = int(rule["width"]), int(rule["height"])
    if height > width and bw > bh:
        bw, bh = bh, bw
    factor = min(1, bw / width, bh / height)
    if factor == 1:
        return width, height
    return max(2, int(width * factor) // 2 * 2), max(2, int(height * factor) // 2 * 2)


def target_mbps(rule, width, height, fps=None, source_bitrate=None):
    """Return the video bitrate for one output; rules without a preset use their custom Mbps."""
    quality = rule.get("quality", "custom")
    if quality == "custom":
        return float(rule["mbps"])
    if quality == "source":
        if not source_bitrate:
            raise PluginError("Video bitrate is unknown; cannot keep the source bitrate")
        return round(source_bitrate / 1e6, 3)
    if quality == "visual":
        quality = visual_preset(rule["vmaf"])
    pixels = max(1, width * height) / (1920 * 1080)
    motion = max(1, min(float(fps or 30), 120) / 30) ** 0.5
    return round(max(0.2, QUALITY_MBPS_1080P[rule["codec"]][quality] * pixels ** 0.75 * motion), 2)
