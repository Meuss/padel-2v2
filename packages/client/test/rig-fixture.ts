/** The player skeleton without its mesh: the shipped model's joints at their rest positions, axes unrotated. */
import * as THREE from "three";

const R: Record<string, [parent: string | null, x: number, y: number, z: number]> = {
  "DEF-hips": [null, 0, 0.895, 0],
  "DEF-spine.001": ["DEF-hips", 0, 1.015, -0.002],
  "DEF-spine.002": ["DEF-spine.001", 0, 1.168, -0.009],
  "DEF-spine.003": ["DEF-spine.002", 0, 1.321, -0.02],
  "DEF-neck": ["DEF-spine.003", 0, 1.521, -0.012],
  "DEF-head": ["DEF-neck", 0, 1.587, 0.008],
  "DEF-shoulder": ["DEF-spine.003", 0.073, 1.459, -0.024],
  "DEF-upper_arm": ["DEF-shoulder", 0.21, 1.428, -0.025],
  "DEF-forearm": ["DEF-upper_arm", 0.416, 1.23, -0.019],
  "DEF-hand": ["DEF-forearm", 0.588, 1.046, 0.081],
  "DEF-f_index.01": ["DEF-hand", 0.638, 0.981, 0.133],
  "DEF-f_middle.01": ["DEF-hand", 0.646, 0.977, 0.111],
  "DEF-f_pinky.01": ["DEF-hand", 0.64, 0.973, 0.068],
  "DEF-thigh": ["DEF-hips", 0.088, 0.895, 0],
  "DEF-shin": ["DEF-thigh", 0.109, 0.497, 0.016],
  "DEF-foot": ["DEF-shin", 0.117, 0.102, -0.015],
  "DEF-toe": ["DEF-foot", 0.151, 0.002, 0.119],
};

export function skeletonFixture(): THREE.Group {
  const body = new THREE.Group();
  const at = new Map<string, { bone: THREE.Bone; p: THREE.Vector3 }>();
  const add = (name: string, parent: string | null, p: THREE.Vector3): void => {
    const bone = new THREE.Bone();
    bone.name = name;
    const up = parent ? at.get(parent)! : null;
    bone.position.copy(p).sub(up ? up.p : new THREE.Vector3());
    (up ? up.bone : body).add(bone);
    at.set(name, { bone, p });
  };
  for (const [name, [parent, x, y, z]] of Object.entries(R)) {
    if (x === 0) add(name, parent, new THREE.Vector3(0, y, z));
    else {
      for (const [side, s] of [["L", 1], ["R", -1]] as const) {
        const up = parent && R[parent]![1] !== 0 ? `${parent}.${side}` : parent;
        add(`${name}.${side}`, up, new THREE.Vector3(s * x, y, z));
      }
    }
  }
  return body;
}
