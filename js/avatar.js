/* HOLOVERSE — VRM avatars (build 1).
   Your imported .vrm IS your body in the verse; no import, you're the orb.

   Storage: IndexedDB 'holoverse'/'avatars', one record per file keyed by
   its full sha-256. The wire only ever carries the first 16 hex chars of
   the hash + the filename (in the wisp payload); peers who lack the file
   pull it once over the data channel (avatarReq/avatarChunk in net.js)
   and cache it here, so the same avatar renders for them forever after.

   Loading mirrors SMASHVR v0.43: VRMUtils.rotateVRM0 compensates 0.x
   files by leaving PI on scene.rotation.y — that base yaw is CAPTURED at
   load and composed into the visual root, never overwritten (overwriting
   it is what made every VRM0 import face backwards in SMASHVR).

   Animation is procedural: VRM humanoid normalized bones get a walk/fly
   swing composed onto their rest quaternions (speed-driven), and
   vrm.update(dt) runs the model's own spring bones (hair/cloth).

   Build 7: the walk's arm swing now rotates about the normalized Y axis
   (about X it only rolled the T-posed arm around its own length — zero
   hand travel, the "no arm animation" bug), and airborne avatars blend
   into a choosable flight pose: hover / swim / superman (FLY_STYLES),
   picked in settings, persisted + broadcast by game.js/net.js.

   Build 8: imports are rest-pose aware. The pose math was tuned on a
   T-pose, but A-pose imports rest with their upper arms already angled
   down ~40 deg — and since every pose composes onto the rest pose, all
   arm angles landed that much too low (idle hang -48.6 deg instead of
   -8.6, hands 33 cm low, walk travel cut by a third). makeAvatarVisual
   now measures each upper arm's rest elevation at load and adds the
   droop back onto the Z (elevation) channel of every arm pose, so the
   RESULTING pose is the intended one on either rest pose. */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';

export const AVATAR_H = 1.7;              // target height, world units
export const AVATAR_MAX_BYTES = 24 * 1024 * 1024;

/* ---------------- identity ---------------- */

export async function hashBuffer(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export const wireHash = (fullHash) => String(fullHash || '').slice(0, 16);

/* ---------------- storage ---------------- */

const DB_NAME = 'holoverse';
const STORE = 'avatars';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: 'h' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idb(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const store = tx.objectStore(STORE);
    let out;
    fn(store, (v) => { out = v; });
    tx.oncomplete = () => resolve(out);
    tx.onerror = () => reject(tx.error);
  });
}

export async function storeAvatar(fullHash, name, buffer) {
  await idb('readwrite', (store) => store.put({ h: fullHash, name: String(name || 'avatar.vrm'), buf: buffer }));
}

export async function fetchAvatarByWire(wireH) {
  const all = await idb('readonly', (store, done) => {
    const req = store.getAll();
    req.onsuccess = () => done(req.result || []);
  });
  const rec = (all || []).find((r) => r && typeof r.h === 'string' && r.h.startsWith(wireH));
  return rec || null;
}

/* own-avatar pointer (tiny -> localStorage; the bytes live in IDB) */
const OWN_KEY = 'holo_avatar';
export function getOwnAvatarMeta() {
  try {
    const raw = localStorage.getItem(OWN_KEY);
    if (!raw) return null;
    const m = JSON.parse(raw);
    return (m && m.h) ? { h16: wireHash(m.h), name: String(m.name || 'avatar.vrm') } : null;
  } catch (e) { return null; }
}
export function setOwnAvatarMeta(fullHash, name) {
  try {
    if (!fullHash) localStorage.removeItem(OWN_KEY);
    else localStorage.setItem(OWN_KEY, JSON.stringify({ h: fullHash, name: String(name || 'avatar.vrm') }));
  } catch (e) { /* ignore */ }
}

/* ---------------- loading ---------------- */

export async function loadVRM(buffer) {
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const url = URL.createObjectURL(new Blob([buffer], { type: 'model/gltf-binary' }));
  try {
    const gltf = await loader.loadAsync(url);
    const vrm = gltf.userData.vrm;
    if (!vrm) throw new Error('no VRM data in this file');
    const vrm0 = !!(vrm.meta && vrm.meta.metaVersion === '0');
    if (vrm0) VRMUtils.rotateVRM0(vrm);
    // rotateVRM0's compensation lives on scene.rotation.y — capture it.
    const baseYaw = vrm.scene.rotation.y || 0;
    vrm.scene.rotation.y = 0; // the visual root owns yaw from here
    return { vrm, vrm0, baseYaw };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ---------------- visual ---------------- */

const SWING_BONES = ['leftUpperArm', 'rightUpperArm', 'leftUpperLeg', 'rightUpperLeg'];
const BEND_BONES = ['leftLowerArm', 'rightLowerArm', 'leftLowerLeg', 'rightLowerLeg'];

/* Flight styles (build 7): how the avatar's body flies when airborne.
   Picked in the settings panel, persisted by game.js, broadcast to peers. */
export const FLY_STYLES = ['hover', 'swim', 'superman'];
export const FLY_STYLE_NAMES = { hover: 'Hover', swim: 'Swim', superman: 'Superman' };

export function makeAvatarVisual(loaded) {
  const { vrm, baseYaw } = loaded;
  const group = new THREE.Group();       // positioned at the wisp point
  const root = new THREE.Group();        // yaw lives here
  root.rotation.y = baseYaw || 0;
  group.add(root);

  // Scale to AVATAR_H, feet at y=0 of root, then sink root so the model's
  // centre sits on the group origin (the wisp point = body centre).
  const box = new THREE.Box3().setFromObject(vrm.scene);
  const size = new THREE.Vector3();
  box.getSize(size);
  const s = size.y > 0 ? AVATAR_H / size.y : 1;
  vrm.scene.scale.setScalar(s);
  vrm.scene.position.y = -box.min.y * s;
  root.add(vrm.scene);
  root.position.y = -AVATAR_H / 2;

  // Capture rest quaternions for the bones we animate.
  const bones = {};
  if (vrm.humanoid) {
    for (const name of [...SWING_BONES, ...BEND_BONES, 'hips', 'spine', 'head']) {
      try {
        const node = vrm.humanoid.getNormalizedBoneNode(name);
        if (node) bones[name] = { node, rest: node.quaternion.clone() };
      } catch (e) { /* bone absent — fine */ }
    }
  }

  /* ---- build 8: rest-pose detection + compensation ----
     Measure each limb's REST direction from the raw skeleton (upper
     joint -> lower joint world positions; world Y is up regardless of
     the model's facing yaw). For the upper arms: elev = elevation of
     the bone direction (0 = horizontal T-pose, negative = A-pose
     droop), hang = angle from straight-down (T ~90 deg, A ~50 deg).
     Every arm pose below funnels through swing3's Z channel, which IS
     the elevation channel (see the swing3 note), and the resulting
     elevation = rest elev + Z delta (mirrored on the right side) — so
     adding the measured droop back per side (left: -elev, right:
     +elev) makes idle droop, walk base and all three flight poses land
     at the same resulting angles on T-pose and A-pose imports alike.
     Each arm is measured independently; asymmetry is compensated per
     side. Legs point straight down in both poses (tilt measured 0 deg
     on T and A test models), but a fore/aft rest tilt beyond ~1.7 deg
     is recentered on the leg swing's X channel the same way. */
  const restPose = { leftArm: null, rightArm: null, leftLeg: null, rightLeg: null };
  const zCorr = { leftUpperArm: 0, rightUpperArm: 0 };
  let legCorrL = 0, legCorrR = 0;
  if (vrm.humanoid) {
    group.updateMatrixWorld(true);
    const _a = new THREE.Vector3(), _b = new THREE.Vector3();
    const measure = (upper, lower) => {
      try {
        const ua = vrm.humanoid.getRawBoneNode(upper);
        const la = vrm.humanoid.getRawBoneNode(lower);
        if (!ua || !la) return null;
        ua.getWorldPosition(_a); la.getWorldPosition(_b);
        const d = _b.sub(_a);
        const len = d.length();
        if (len < 1e-6) return null;
        d.divideScalar(len);
        const elev = Math.asin(THREE.MathUtils.clamp(d.y, -1, 1));
        const hang = Math.acos(THREE.MathUtils.clamp(-d.y, -1, 1));
        const hangDeg = hang * 180 / Math.PI;
        return {
          elev, hang, tilt: Math.atan2(d.z, -d.y),
          elevDeg: +(elev * 180 / Math.PI).toFixed(1),
          hangDeg: +hangDeg.toFixed(1),
          kind: hangDeg >= 75 ? 'T-pose' : hangDeg <= 65 ? 'A-pose' : 'mid-pose',
        };
      } catch (e) { return null; }
    };
    const mL = measure('leftUpperArm', 'leftLowerArm');
    const mR = measure('rightUpperArm', 'rightLowerArm');
    if (mL) { restPose.leftArm = mL; zCorr.leftUpperArm = -mL.elev; }
    if (mR) { restPose.rightArm = mR; zCorr.rightUpperArm = mR.elev; }
    const lL = measure('leftUpperLeg', 'leftLowerLeg');
    const lR = measure('rightUpperLeg', 'rightLowerLeg');
    if (lL) { restPose.leftLeg = lL; if (Math.abs(lL.tilt) > 0.03) legCorrL = -lL.tilt; }
    if (lR) { restPose.rightLeg = lR; if (Math.abs(lR.tilt) > 0.03) legCorrR = -lR.tilt; }
  }

  const _q = new THREE.Quaternion();
  const _x = new THREE.Vector3(1, 0, 0);
  const _y = new THREE.Vector3(0, 1, 0);
  const _z = new THREE.Vector3(0, 0, 1);
  let phase = 0;
  let swimPhase = 0;
  let flyBlend = 0;                    // eased 0 (ground) -> 1 (airborne pose)
  let flyStyle = 'hover';

  function swing(name, axis, angle) {
    const b = bones[name];
    if (!b) return;
    _q.setFromAxisAngle(axis, angle);
    b.node.quaternion.copy(b.rest).multiply(_q);
  }
  /* multi-axis pose for the arm bones, composed rest * qX * qY * qZ
     (qZ lands first on the bone direction). In the normalized rig a
     T-posed upper arm POINTS along X, so: Y sweeps the hand fore/aft,
     Z raises/lowers it (point it up past the head or down along the
     body), X tips a raised/lowered arm forward or back. */
  function swing3(name, xa, ya, za) {
    const b = bones[name];
    if (!b) return;
    const z = za + (zCorr[name] || 0); // build 8: undo the model's rest droop
    _q.setFromAxisAngle(_x, xa);
    b.node.quaternion.copy(b.rest).multiply(_q);
    _q.setFromAxisAngle(_y, ya);
    b.node.quaternion.multiply(_q);
    _q.setFromAxisAngle(_z, z);
    b.node.quaternion.multiply(_q);
  }

  return {
    group,
    height: AVATAR_H,
    restPose, // build 8: per-limb rest measurement (elevDeg/hangDeg/kind)
    setFlyStyle(s) { if (FLY_STYLES.includes(s)) flyStyle = s; },
    getFlyStyle() { return flyStyle; },
    /* speed: horizontal speed (units/s); dt: seconds; t: clock seconds.
       opts (optional): { fly: 0..1 airborne amount, vy: vertical speed,
       sp3: total 3D speed } — game.js derives them from real motion.
       grounded-ish drift reads as a gentle run; flight blends into the
       chosen fly style's pose. */
    update(dt, speed, t, opts) {
      const sp = Math.max(0, speed || 0);
      phase += dt * (2.2 + sp * 1.15);
      const flyTarget = (opts && typeof opts.fly === 'number')
        ? Math.min(1, Math.max(0, opts.fly)) : 0;
      flyBlend += (flyTarget - flyBlend) * Math.min(1, dt * 3.2);
      if (flyTarget === 0 && flyBlend < 0.002) flyBlend = 0;
      const f = flyBlend, w = 1 - f;
      if (f > 0.01) swimPhase += dt * (3.0 + sp * 0.35);
      const L = (a, b) => a + (b - a) * f;

      /* ---- walk / idle (the ground pose) ----
         Build 7 fix: the arm swing used to rotate the upper arms about
         their local X axis — but in the normalized rig a T-posed upper
         arm POINTS along X, so X-rotation only rolls it around its own
         length (measured: 0.00 m of hand travel) and imports showed no
         arm swing at all. The fore/aft sweep is about Y (measured:
         0.26 m of hand travel per 0.5 rad); Z raises/lowers the arm.
         Both arms take the SAME signed Y angle: the mirrored skeleton
         turns it into opposite hand motion, counter-phase to the legs. */
      const amp = Math.min(0.62, 0.14 + sp * 0.085);   // stride amplitude
      const idle = Math.sin(t * 1.6) * 0.03;            // breathing sway
      const sL = Math.sin(phase) * amp * w, sR = -sL;
      const armYaw = -sL + idle * w;
      let uaYL = armYaw, uaYR = armYaw;
      let uaXL = 0, uaXR = 0;
      let uaZL = -0.15, uaZR = 0.15;                    // slight natural droop
      let laYL = -(0.20 + 0.30 * Math.max(0, Math.sin(phase))) * (0.35 + amp);
      let laYR = (0.20 + 0.30 * Math.max(0, -Math.sin(phase))) * (0.35 + amp);
      let ulL = sL, ulR = sR;
      let llL = Math.max(0, -sL) * 0.7, llR = Math.max(0, -sR) * 0.7;
      let spineX = 0;
      let pitch = Math.min(0.38, sp * 0.028) * w;       // lean into fast flight a touch
      let bobY = Math.abs(Math.sin(phase)) * Math.min(0.09, sp * 0.012) * w;

      /* ---- flight poses (blended over the walk by flyBlend) ---- */
      let fUaYL = uaYL, fUaYR = uaYR, fUaZL = uaZL, fUaZR = uaZR;
      let fUaXL = 0, fUaXR = 0;
      let fLaYL = laYL, fLaYR = laYR;
      let fUlL = 0, fUlR = 0, fLlL = 0.06, fLlR = 0.06, fSpineX = 0;
      let fPitch = pitch, fBob = 0;
      if (f > 0.01) {
        if (flyStyle === 'swim') {
          const s1 = Math.sin(swimPhase), s2 = -s1;
          const sX = Math.sin(swimPhase + 0.9);
          fPitch = 0.92 + Math.sin(swimPhase * 0.5) * 0.05;   // prone-ish
          fBob = Math.sin(swimPhase) * 0.03;
          fUaYL = -0.25 - 0.55 * s1; fUaYR = 0.25 - 0.55 * s1; // fore/aft sweep (same signed yaw: the mirrored rig counter-sweeps the hands; the ∓0.25 bias reaches both slightly forward)
          fUaXL = 0.6 * sX; fUaXR = -0.6 * sX;                 // stroke swing on the half-lowered arms
          fUaZL = -0.65 - 0.20 * Math.max(0, s2);
          fUaZR = 0.65 + 0.20 * Math.max(0, s1);
          fLaYL = -(0.15 + 0.55 * Math.max(0, -s1));          // pull-through bend
          fLaYR = (0.15 + 0.55 * Math.max(0, -s2));
          fUlL = 0.24 * s1; fUlR = 0.24 * s2;                 // flutter kick
          fLlL = 0.30 * Math.max(0, -s1) + 0.05;
          fLlR = 0.30 * Math.max(0, -s2) + 0.05;
          fSpineX = 0.12;
        } else if (flyStyle === 'superman') {
          const sp3 = (opts && typeof opts.sp3 === 'number') ? opts.sp3 : sp;
          const vy = (opts && typeof opts.vy === 'number') ? opts.vy : 0;
          const climb = Math.atan2(vy, Math.max(2.5, sp3));
          fPitch = Math.min(1.05, Math.max(-0.5, 0.52 - climb)); // body along velocity
          fUaYR = 0; fUaZR = -1.45; fUaXR = 0.20; fLaYR = 0.03;  // right fist up past the head, tipped forward
          fUaYL = 0; fUaZL = -1.45; fUaXL = -0.12; fLaYL = -0.05; // left arm pinned back along the body
          fUlL = 0.02; fUlR = -0.02; fLlL = 0.10; fLlR = 0.10; // legs straight, together
          fSpineX = 0.08;
        } else { // hover — upright, gentle bob, arms relaxed and slightly out
          fPitch = 0.05 + Math.sin(t * 1.3) * 0.03;
          fBob = Math.sin(t * 2.1) * 0.05;
          fUaYL = 0.10 * Math.sin(t * 1.7); fUaYR = 0.10 * Math.sin(t * 1.7 + 0.6);
          fUaZL = -0.55; fUaZR = 0.55;
          fLaYL = -0.25; fLaYR = 0.25;
          fUlL = -0.18; fUlR = -0.18;
          fLlL = 0.38; fLlR = 0.38;                           // soft dangle
        }
      }

      swing3('leftUpperArm', L(uaXL, fUaXL), L(uaYL, fUaYL), L(uaZL, fUaZL));
      swing3('rightUpperArm', L(uaXR, fUaXR), L(uaYR, fUaYR), L(uaZR, fUaZR));
      swing('leftUpperLeg', _x, L(ulL, fUlL) + legCorrL);
      swing('rightUpperLeg', _x, L(ulR, fUlR) + legCorrR);
      swing('leftLowerLeg', _x, L(llL, fLlL));
      swing('rightLowerLeg', _x, L(llR, fLlR));
      swing('leftLowerArm', _y, L(laYL, fLaYL));
      swing('rightLowerArm', _y, L(laYR, fLaYR));
      if (f > 0.01) swing('spine', _x, L(spineX, fSpineX));
      else if (bones.spine) bones.spine.node.quaternion.copy(bones.spine.rest);
      root.rotation.x = L(pitch, fPitch);
      root.position.y = -AVATAR_H / 2 + bobY + fBob * f;
      try { vrm.update(dt); } catch (e) { /* spring bones are best-effort */ }
    },
    dispose() {
      vrm.scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) {
          const mats = Array.isArray(o.material) ? o.material : [o.material];
          for (const m of mats) {
            for (const k of Object.keys(m)) {
              const v = m[k];
              if (v && v.isTexture) v.dispose();
            }
            m.dispose();
          }
        }
      });
    },
  };
}
