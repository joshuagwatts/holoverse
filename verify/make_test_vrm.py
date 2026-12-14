#!/usr/bin/env python3
"""Generate minimal synthetic VRM files (1.0 and 0.x) with a full humanoid
skeleton in T-pose, for the HOLOVERSE avatar arm-swing harness.

The models are skeletons + one bounds box (no skin): enough for the real
GLTFLoader + VRMLoaderPlugin path in js/avatar.js to load them, build the
normalized rig, and be posed procedurally. Front = +Z for the 1.0 file;
the 0.x file is authored facing -Z (toes at -Z) like real 0.x exports.
"""
import json, struct, sys

# name, parent, translation
NODES = [
    ("hips",          None, (0, 1.02, 0)),
    ("spine",         0,    (0, 0.14, 0)),
    ("chest",         1,    (0, 0.16, 0)),
    ("neck",          2,    (0, 0.22, 0)),
    ("head",          3,    (0, 0.14, 0)),
    ("leftShoulder",  2,    (0.09, 0.16, 0)),
    ("leftUpperArm",  5,    (0.16, 0, 0)),
    ("leftLowerArm",  6,    (0.28, 0, 0)),
    ("leftHand",      7,    (0.27, 0, 0)),
    ("rightShoulder", 2,    (-0.09, 0.16, 0)),
    ("rightUpperArm", 9,    (-0.16, 0, 0)),
    ("rightLowerArm", 10,   (-0.28, 0, 0)),
    ("rightHand",     11,   (-0.27, 0, 0)),
    ("leftUpperLeg",  0,    (0.11, -0.06, 0)),
    ("leftLowerLeg",  13,   (0, -0.46, 0)),
    ("leftFoot",      14,   (0, -0.46, 0)),
    ("leftToes",      15,   (0, -0.06, 0.14)),
    ("rightUpperLeg", 0,    (-0.11, -0.06, 0)),
    ("rightLowerLeg", 17,   (0, -0.46, 0)),
    ("rightFoot",     18,   (0, -0.46, 0)),
    ("rightToes",     19,   (0, -0.06, 0.14)),
]
BONE_IDX = {name: i for i, (name, _, _) in enumerate(NODES)}


def box_geometry():
    # unit box 0.5 x 1.7 x 0.3 centred at origin; positions + indices
    hx, hy, hz = 0.25, 0.85, 0.15
    faces = [
        # +x, -x, +y, -y, +z, -z (4 verts each)
        [( hx, -hy, -hz), ( hx, -hy,  hz), ( hx,  hy,  hz), ( hx,  hy, -hz)],
        [(-hx, -hy,  hz), (-hx, -hy, -hz), (-hx,  hy, -hz), (-hx,  hy,  hz)],
        [(-hx,  hy, -hz), ( hx,  hy, -hz), ( hx,  hy,  hz), (-hx,  hy,  hz)],
        [(-hx, -hy,  hz), ( hx, -hy,  hz), ( hx, -hy, -hz), (-hx, -hy, -hz)],
        [(-hx, -hy,  hz), (-hx,  hy,  hz), ( hx,  hy,  hz), ( hx, -hy,  hz)],
        [( hx, -hy, -hz), ( hx,  hy, -hz), (-hx,  hy, -hz), (-hx, -hy, -hz)],
    ]
    pos, idx = [], []
    for f in faces:
        base = len(pos)
        pos.extend(f)
        idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])
    return pos, idx


import math

# A-pose: upper arms rotated down 40 deg about Z at rest (rotation-authored,
# the way Blender/Mixamo A-pose exports carry it). Left arm (+X side) takes
# -40 deg, right arm -40 deg the other way so both hang down-and-out.
APOSE_DEG = 40.0
_s = math.sin(math.radians(APOSE_DEG) / 2)
_c = math.cos(math.radians(APOSE_DEG) / 2)
APOSE_ROT = {"leftUpperArm": [0, 0, -_s, _c], "rightUpperArm": [0, 0, _s, _c]}


def build(zflip=False, apose=False):
    pos, idx = box_geometry()
    bin_parts = []
    pos_bytes = b"".join(struct.pack("<3f", *p) for p in pos)
    idx_bytes = b"".join(struct.pack("<H", i) for i in idx)
    bin_parts.append(pos_bytes)
    off_idx = len(pos_bytes)
    bin_parts.append(idx_bytes)
    bin_data = b"".join(bin_parts)
    bin_data += b"\x00" * ((4 - len(bin_data) % 4) % 4)

    nodes = []
    for name, parent, t in NODES:
        tt = (t[0], t[1], -t[2]) if zflip else t
        node = {"name": name, "translation": list(tt)}
        if apose and name in APOSE_ROT:
            node["rotation"] = APOSE_ROT[name]
        nodes.append(node)
    for i, (name, parent, _) in enumerate(NODES):
        if parent is not None:
            nodes[parent].setdefault("children", []).append(i)
    box_node = {"name": "bounds", "translation": [0, 0.86, 0], "mesh": 0}
    nodes.append(box_node)

    gltf = {
        "asset": {"version": "2.0", "generator": "holoverse-armtest"},
        "scene": 0,
        "scenes": [{"nodes": [0, len(nodes) - 1]}],
        "nodes": nodes,
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1,
                                    "material": 0}]}],
        "materials": [{"pbrMetallicRoughness": {"baseColorFactor": [0.7, 0.8, 1, 1],
                                                "metallicFactor": 0, "roughnessFactor": 1}}],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(pos), "type": "VEC3",
             "min": [-0.25, -0.85, -0.15], "max": [0.25, 0.85, 0.15]},
            {"bufferView": 1, "componentType": 5123, "count": len(idx), "type": "SCALAR"},
        ],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_bytes)},
            {"buffer": 0, "byteOffset": off_idx, "byteLength": len(idx_bytes)},
        ],
        "buffers": [{"byteLength": len(bin_data)}],
    }
    return gltf, bin_data


def write_glb(path, gltf, bin_data):
    js = json.dumps(gltf, separators=(",", ":")).encode()
    js += b" " * ((4 - len(js) % 4) % 4)
    total = 12 + 8 + len(js) + 8 + len(bin_data)
    out = [struct.pack("<III", 0x46546C67, 2, total),
           struct.pack("<II", len(js), 0x4E4F534A), js,
           struct.pack("<II", len(bin_data), 0x004E4942), bin_data]
    with open(path, "wb") as f:
        f.write(b"".join(out))
    print("wrote", path, total, "bytes")


def emit(out1, out0, apose):
    # ---- VRM 1.0 ----
    gltf, bin_data = build(zflip=False, apose=apose)
    hb = {name: {"node": i} for name, i in BONE_IDX.items()}
    gltf["extensionsUsed"] = ["VRMC_vrm"]
    gltf["extensions"] = {"VRMC_vrm": {
        "specVersion": "1.0",
        "meta": {"name": "ArmTest1", "version": "1.0", "authors": ["holoverse-test"],
                 "licenseUrl": "https://vrm.dev/licenses/1.0/",
                 "avatarPermission": "onlyAuthor",
                 "allowExcessivelyViolentUsage": False,
                 "allowExcessivelySexualUsage": False,
                 "commercialUsage": "personalNonProfit",
                 "allowPoliticalOrReligiousUsage": False,
                 "allowAntisocialOrHateUsage": False,
                 "creditNotation": "required", "allowRedistribution": False,
                 "modification": "prohibited"},
        "humanoid": {"humanBones": hb},
    }}
    write_glb(out1, gltf, bin_data)

    # ---- VRM 0.x (authored facing -Z) ----
    gltf, bin_data = build(zflip=True, apose=apose)
    hb0 = [{"bone": name, "node": i, "useDefaultValues": True}
           for name, i in BONE_IDX.items()]
    gltf["extensionsUsed"] = ["VRM"]
    gltf["extensions"] = {"VRM": {
        "exporterVersion": "armtest-0", "specVersion": "0.0",
        "meta": {"title": "ArmTest0", "author": "holoverse-test"},
        "humanoid": {"humanBones": hb0},
        "firstPerson": {"firstPersonBone": BONE_IDX["head"],
                        "lookAtTypeName": "Bone",
                        "lookAtHorizontalInner": {}, "lookAtHorizontalOuter": {},
                        "lookAtVerticalDown": {}, "lookAtVerticalUp": {}},
        "blendShapeMaster": {"blendShapeGroups": []},
        "secondaryAnimation": {"boneGroups": [], "colliderGroups": []},
        "materialProperties": [],
    }}
    write_glb(out0, gltf, bin_data)


def main():
    # args: T-pose 1.0, T-pose 0.x, A-pose 1.0, A-pose 0.x
    out1, out0, out1a, out0a = sys.argv[1:5]
    emit(out1, out0, apose=False)
    emit(out1a, out0a, apose=True)


if __name__ == "__main__":
    main()
