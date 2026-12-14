#!/usr/bin/env python3
"""Builds assets/data/printer-profiles.json (printer profiles of the 3MF
Converter at `/conversor-3mf/`) from the official OrcaSlicer system profiles.

Each entry of scripts/printer-map.json names one printer and the OrcaSlicer
machine profile it comes from. `base` is the merge of that machine profile, its
default process profile and its default filament profile, with every
`inherits` chain resolved. The editorial fields (nome, marca, livre, forma,
maxCores, origem) are kept in the map.

USAGE:
    git clone --depth 1 --filter=blob:none --sparse https://github.com/SoftFever/OrcaSlicer.git /tmp/orca
    git -C /tmp/orca sparse-checkout set resources/profiles
    python3 scripts/extract-printer-profiles.py /tmp/orca/resources/profiles

To add a printer, add an entry to scripts/printer-map.json and run it again.
An entry with "fonte": null (printer missing from OrcaSlicer) keeps the `base`
already present in the output file.
"""

import json
import os
import sys

MAP_PATH = "scripts/printer-map.json"
OUTPUT_PATH = "assets/data/printer-profiles.json"

META_KEYS = {
    "type", "name", "inherits", "from", "setting_id", "instantiation",
    "description", "renamed_from",
}


class Vendor:
    def __init__(self, root, name):
        self.root = os.path.join(root, name)
        with open(os.path.join(root, name + ".json"), encoding="utf-8") as f:
            self.index = json.load(f)
        self.paths = {}
        for kind in ("machine", "process", "filament"):
            for entry in self.index.get(kind + "_list", []):
                self.paths[(kind, entry["name"])] = entry["sub_path"]

    def load(self, kind, name):
        sub_path = self.paths.get((kind, name))
        if sub_path is None:
            raise KeyError(f"{kind} profile {name!r} not found in {self.root}")
        with open(os.path.join(self.root, sub_path), encoding="utf-8") as f:
            return json.load(f)

    def resolve(self, kind, name):
        data = self.load(kind, name)
        parent_name = data.get("inherits")
        merged = self.resolve(kind, parent_name) if parent_name else {}
        merged.update({k: v for k, v in data.items() if k not in META_KEYS})
        return merged


def first(value):
    return value[0] if isinstance(value, list) else value


def build_base(vendor, machine_name):
    machine = vendor.resolve("machine", machine_name)
    base = {}
    filament_name = first(machine.get("default_filament_profile", ""))
    if filament_name and ("filament", filament_name) in vendor.paths:
        base.update(vendor.resolve("filament", filament_name))
    process_name = first(machine.get("default_print_profile", ""))
    if process_name and ("process", process_name) in vendor.paths:
        base.update(vendor.resolve("process", process_name))
    base.update(machine)
    base.setdefault("version", vendor.index.get("version", ""))
    return base


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    root = sys.argv[1]
    with open(MAP_PATH, encoding="utf-8") as f:
        printer_map = json.load(f)

    previous = {}
    if os.path.exists(OUTPUT_PATH):
        with open(OUTPUT_PATH, encoding="utf-8") as f:
            previous = json.load(f)

    vendors = {}
    output = {}
    failures = []
    for key, entry in printer_map.items():
        source = entry["fonte"]
        if source is None:
            if key not in previous:
                failures.append(f"{key}: no source and no previous profile")
                continue
            base = previous[key]["base"]
        else:
            try:
                if source["vendor"] not in vendors:
                    vendors[source["vendor"]] = Vendor(root, source["vendor"])
                base = build_base(vendors[source["vendor"]], source["machine"])
            except (KeyError, OSError) as error:
                failures.append(f"{key}: {error}")
                continue
        output[key] = {
            "nome": entry["nome"],
            "origem": entry["origem"],
            "livre": entry["livre"],
            "marca": entry["marca"],
            "forma": entry["forma"],
            "maxCores": entry["maxCores"],
            "base": dict(sorted(base.items())),
        }

    if failures:
        sys.exit("Unresolved printers:\n  " + "\n  ".join(failures))

    with open(OUTPUT_PATH, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, separators=(",", ":"))
    print(f"{len(output)} profiles written to {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
