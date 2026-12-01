import { FUEL_BAYS, nightness, on as onRound } from "@/game/ops";
import { BORE_SECONDS, DRILL_SECONDS } from "@/game/mining";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { buildBackdrop, buildPass, buildPitWalls, buildPuddles, buildRoads, buildScatter, dirtTexture, gravelTexture, puffTexture, qualityTier } from "@/game/scenery";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { createAdaptiveResolution } from "@/game/frame-quality";
import { terrainMeshSegments } from "@/game/terrain-detail";
import * as THREE from "three";
import { BLOCKS, BOUNDS, DEFS, GATE, ORES, PADS, PIT, RIDGE_SCALE, ridgeX, ridgeZ, type BlockKind } from "@/game/catalog";
import { DECK_Y, HAUL_ROAD, HITCH_Z, MOUNTAIN_GATE_X, MOUNTAIN_LINK, MOUNTAIN_ROAD, MOUNTAIN_SPUR, PASS_SUMMIT_X, RIDGE_SPUR, VALLEY_GATE_X, VALLEY_SPUR, hillBlocksRoad } from "@/game/lowboy";
import { MILL, X1 } from "@/game/mountain";
import { X0, areaOf, bridgeDeckY, rainAt } from "@/game/river";
import { buildValley, type Valley } from "@/game/valley";
import { needsDistantScenery } from "@/game/region-scenery";
import { buildMountain } from "@/game/mountain-scene";
import { pileShape } from "@/game/piles";
import { drapeMesh, heightAt, gradeAt } from "@/game/terrain";
import type { Deposit, GameState, VehicleId } from "@/game/types";
import { faceOf, mountainOpen, mountainUnlockable, vehicleStats } from "@/game/sim";

const CAMS = [14, 20, 28];

type Rig = {
  root: THREE.Group;
  wheels: THREE.Object3D[];
  spin: number;
  bucket: THREE.Object3D | null;
  boom: THREE.Object3D | null;
  house: THREE.Object3D | null;
  bed: THREE.Object3D | null;
  blade: THREE.Object3D | null;
  load: THREE.Object3D | null;
  dump: number;
  uid: string;
  flywheel: THREE.Object3D | null;
  flyHub: THREE.Object3D | null;
  beltCleats: THREE.Object3D[];
  beaconMat: THREE.MeshStandardMaterial | null;
  conveyor: THREE.Object3D | null;
  stick: THREE.Object3D | null;
  bucketY: number;
  /** Fifth-wheel pivot. The trailer hangs off this and yaws in a turn. */
  hitch: THREE.Group | null;
  deckPivot: THREE.Group | null;
  beams: THREE.SpotLight[];
  glow: THREE.PointLight | null;
};

type DepositView = {
  group: THREE.Group;
  lease: boolean;
  sign: THREE.Sprite;
  ownedTex: THREE.Texture;
  leaseTex: THREE.Texture;
  cut: THREE.Mesh | null;
  lastDug: number;
  lastOwned?: boolean;
  lastOre?: string;
};

const _look = new THREE.Vector3();
const _desired = new THREE.Vector3();
const _proj = new THREE.Vector3();

export type World = {
  sync: (state: GameState, dt: number, follow: boolean) => void;
  orbit: (dt: number) => void;
  kick: (n: number) => void;
  snap: () => void;
  cycleCam: () => void;
  cameraDrag: (deltaX: number) => void;
  zoom: (factor: number) => void;
  project: (x: number, y: number, z: number, w: number, h: number) => { x: number; y: number } | null;
  chip: (ore: string, x: number, z: number, tx: number, tz: number) => void;
  blast: (x: number, z: number) => void;
  resize: () => void;
  /** Draw calls and triangles of the last frame (QA/perf only). */
  stats: () => { calls: number; triangles: number; dpr: number; geometries: number; textures: number; resources: number; cam: [number, number]; regions: { river: boolean; mountain: boolean }; initMs: number };
  dispose: () => void;
};

export function createWorld(host: HTMLElement): World {
  const initStartedAt = performance.now();
  const canvas = document.createElement("canvas");
  canvas.className = "absolute inset-0 h-full w-full";
  canvas.style.touchAction = "none";
  host.appendChild(canvas);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: "high-performance" });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true;
  const quality = qualityTier();
  const terrainSegments = terrainMeshSegments(quality.rich);
  const resolution = createAdaptiveResolution();
  renderer.shadowMap.type = quality.rich ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
  renderer.setClearColor(0xe2bd9a, 1);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const environmentTarget = pmrem.fromScene(room, 0.04);
  scene.environment = environmentTarget.texture;
  // fromScene keeps the resulting render target alive; PMREMGenerator.dispose
  // only releases its internal shader/geometry resources.
  room.dispose();
  pmrem.dispose();
  scene.environmentIntensity = 0.42;
  scene.background = new THREE.Color(0xe2bd9a);
  // Warm dusty haze; the hills sit inside it so they fade out softly.
  scene.fog = new THREE.Fog(0xdcb594, 130, 400);

  const camera = new THREE.PerspectiveCamera(55, 1, 0.2, 560);
  camera.position.set(ridgeX(30), 24 * RIDGE_SCALE, ridgeZ(70));

  const hemi = new THREE.HemisphereLight(0xffe6cc, 0x5a4434, 1.25);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffcf9e, 2.35);
  sun.position.set(ridgeX(48), 72, ridgeZ(26));
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality.shadowMap, quality.shadowMap);
  sun.shadow.normalBias = 0.04;
  sun.shadow.camera.left = -135;
  sun.shadow.camera.right = 135;
  sun.shadow.camera.top = 135;
  sun.shadow.camera.bottom = -135;
  sun.shadow.camera.near = 8;
  sun.shadow.camera.far = 240;
  sun.shadow.bias = -0.0004;
  scene.add(sun);
  const fill = new THREE.DirectionalLight(0xa9c2d4, 0.45);
  fill.position.set(ridgeX(-40), 30, ridgeZ(-20));
  scene.add(fill);

  type Resource = { dispose: () => void };
  const disposables = new Set<Resource>();
  let activeResources: Set<Resource> | null = null;
  const track = <T extends Resource>(resource: T): T => {
    disposables.add(resource);
    activeResources?.add(resource);
    return resource;
  };
  const release = (resource: Resource) => {
    if (disposables.delete(resource)) resource.dispose();
  };
  const releaseAll = (resources: Set<Resource> | undefined) => {
    if (!resources) return;
    for (const resource of resources) release(resource);
    resources.clear();
  };
  // Track allocations made by each vehicle/deposit separately, so selling a
  // machine or consuming a pile returns GPU memory without waiting for unmount.
  function captureResources<T>(create: () => T): { value: T; resources: Set<Resource> } {
    const previous = activeResources;
    const resources = new Set<Resource>();
    activeResources = resources;
    try {
      return { value: create(), resources };
    } catch (error) {
      releaseAll(resources);
      throw error;
    } finally {
      activeResources = previous;
    }
  }

  const std = (color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.82, metalness: 0.04, ...opts });
    track(m);
    return m;
  };

  const paint = std(0xe6b325, { roughness: 0.5, metalness: 0.12 });
  const paintDark = std(0xb68416, { roughness: 0.55, metalness: 0.1 });
  const cabMat = std(0x221f1c, { roughness: 0.4, metalness: 0.25 });
  const glass = std(0xb7d7e2, { roughness: 0.12, metalness: 0.15, transparent: true, opacity: 0.55 });
  const tire = std(0x1a1917, { roughness: 0.95, metalness: 0.02 });
  const steel = std(0x8d949b, { roughness: 0.32, metalness: 0.72 });
  const rust = std(0x8d4d34, { roughness: 0.72, metalness: 0.12 });
  const cream = std(0xd7cdc0, { roughness: 0.6, metalness: 0.05 });
  const lowboyPaint = std(0xb8c0c5, { roughness: 0.48, metalness: 0.18 });
  const white = std(0xe7e2d8, { roughness: 0.46, metalness: 0.08 });
  const orange = std(0xe26a2c, { roughness: 0.5, metalness: 0.1 });
  const beaconMat = std(0xe26a2c, { emissive: 0xe26a2c, emissiveIntensity: 0.7, roughness: 0.4 });
  const brassMat = std(0xe6b325, { emissive: 0xe6b325, emissiveIntensity: 0.45, roughness: 0.4 });

  const blockMat: Record<BlockKind, THREE.MeshStandardMaterial> = {
    wall: std(0x6e5842, { roughness: 0.95 }),
    building: std(0x4a514f, { roughness: 0.7, metalness: 0.18 }),
    rock: std(0x5a554e, { roughness: 0.95 }),
    water: std(0x4c7a86, { roughness: 0.2 }),
    cliff: std(0x6e5842, { roughness: 0.95 }),
  };

  const buckets = new Map<BlockKind, THREE.BufferGeometry[]>();
  for (const b of BLOCKS) {
    // Walls and cliffs are drawn as terraced rock; the river draws its own water.
    if (b.kind === "wall" || b.kind === "cliff" || b.kind === "water") continue;
    const g = new THREE.BoxGeometry(b.sx, b.sy, b.sz);
    g.translate(b.x, b.sy / 2, b.z);
    const list = buckets.get(b.kind) ?? [];
    list.push(g);
    buckets.set(b.kind, list);
  }
  for (const [kind, geos] of buckets) {
    const merged = mergeGeometries(geos, false);
    geos.forEach((g) => g.dispose());
    if (!merged) continue;
    track(merged);
    const mesh = new THREE.Mesh(merged, blockMat[kind]);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    scene.add(mesh);
  }

  const groundTex = track(dirtTexture());
  groundTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  buildPitWalls(scene, track);
  const roadMat = std(0x6d6458, { roughness: 1 });
  const haulRoad = new THREE.Mesh(
    track(new THREE.PlaneGeometry(HAUL_ROAD.maxX - HAUL_ROAD.minX, HAUL_ROAD.maxZ - HAUL_ROAD.minZ)),
    roadMat,
  );
  haulRoad.rotation.x = -Math.PI / 2;
  haulRoad.position.set((HAUL_ROAD.minX + HAUL_ROAD.maxX) / 2, 0.04, (HAUL_ROAD.minZ + HAUL_ROAD.maxZ) / 2);
  haulRoad.receiveShadow = true;
  scene.add(haulRoad);
  const shoulder = new THREE.Mesh(
    track(new THREE.PlaneGeometry(HAUL_ROAD.maxX - HAUL_ROAD.minX, 96)),
    std(0x8d7044, { roughness: 1 }),
  );
  shoulder.rotation.x = -Math.PI / 2;
  shoulder.position.set((HAUL_ROAD.minX + HAUL_ROAD.maxX) / 2, 0.02, (HAUL_ROAD.minZ + HAUL_ROAD.maxZ) / 2);
  shoulder.receiveShadow = true;
  scene.add(shoulder);
  buildPass(scene, track);
  for (const spur of [RIDGE_SPUR, VALLEY_SPUR]) {
    const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(spur.maxX - spur.minX, spur.maxZ - spur.minZ)), roadMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set((spur.minX + spur.maxX) / 2, 0.045, (spur.minZ + spur.maxZ) / 2);
    mesh.receiveShadow = true;
    scene.add(mesh);
  }
  const roadSign = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: track(textTexture("NORTH ROAD", "#e6b325")), transparent: true, depthWrite: false, fog: false })));
  roadSign.position.set(ridgeX(0), 5, ridgeZ(62));
  roadSign.scale.set(8, 3, 1);
  scene.add(roadSign);
  const summitSign = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: track(textTexture("PASS SUMMIT", "#e6b325")), transparent: true, depthWrite: false, fog: false })));
  summitSign.position.set(PASS_SUMMIT_X, 5, 114);
  summitSign.scale.set(9, 3.2, 1);
  scene.add(summitSign);
  const gateSign = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: track(textTexture("RIVER VALLEY", "#e6b325")), transparent: true, depthWrite: false, fog: false })));
  gateSign.position.set(VALLEY_GATE_X, 5, 118);
  gateSign.scale.set(9, 3.2, 1);
  scene.add(gateSign);
  const mountainLink = new THREE.Group();
  mountainLink.visible = false;
  scene.add(mountainLink);
  const linkShoulder = {
    minX: MOUNTAIN_ROAD.minX,
    maxX: MOUNTAIN_ROAD.maxX,
    minZ: MOUNTAIN_ROAD.minZ - 70,
    maxZ: MOUNTAIN_ROAD.maxZ + 70,
  };
  const linkCamp = { minX: X1 - 40, maxX: MILL.x + 4, minZ: 46, maxZ: 56 };
  const dirtMat = std(0x9a907c, { roughness: 1 });
  const snowMat = std(0xe7eef2, { roughness: 0.9, flatShading: true });
  const pineMat = std(0x2c4a38, { roughness: 1, flatShading: true });
  const rockMat = std(0x6e6a66, { roughness: 1, flatShading: true });
  for (const slab of [linkShoulder, MOUNTAIN_ROAD, MOUNTAIN_SPUR, MOUNTAIN_LINK, linkCamp]) {
    const mesh = new THREE.Mesh(track(new THREE.PlaneGeometry(slab.maxX - slab.minX, slab.maxZ - slab.minZ)), slab === linkShoulder ? dirtMat : roadMat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set((slab.minX + slab.maxX) / 2, slab === linkShoulder ? 0.02 : 0.046, (slab.minZ + slab.maxZ) / 2);
    mesh.receiveShadow = true;
    mountainLink.add(mesh);
  }
  const roadZ = (MOUNTAIN_ROAD.minZ + MOUNTAIN_ROAD.maxZ) / 2;
  const pineGeo = track(new THREE.ConeGeometry(1.7, 7, 6));
  const rockGeo = track(new THREE.DodecahedronGeometry(1, 0));
  for (let i = 0, x = MOUNTAIN_ROAD.minX + 20; x < MOUNTAIN_ROAD.maxX - 16; i++, x += 26) {
    const side = i % 2 === 0 ? 1 : -1;
    const z = roadZ + side * (28 + (i % 5) * 4);
    if (!hillBlocksRoad(x, z, 2.2, 2.2)) {
      const tree = new THREE.Mesh(pineGeo, pineMat);
      tree.position.set(x, 3.5, z);
      tree.castShadow = true;
      mountainLink.add(tree);
    }
    if (i % 3 === 0) {
      const rz = roadZ + side * (46 + (i % 4) * 5);
      if (!hillBlocksRoad(x, rz, 5, 5)) {
        const rock = new THREE.Mesh(rockGeo, rockMat);
        rock.scale.set(3.2, 2.2, 2.6);
        rock.position.set(x + 6, 1.3, rz);
        rock.castShadow = true;
        mountainLink.add(rock);
      }
    }
    if (i % 4 === 0) {
      const sz = roadZ - side * 34;
      if (!hillBlocksRoad(x, sz, 4, 3)) {
        const drift = new THREE.Mesh(track(new THREE.CircleGeometry(3.2, 6)), snowMat);
        drift.rotation.x = -Math.PI / 2;
        drift.position.set(x, 0.05, sz);
        mountainLink.add(drift);
      }
    }
  }
  // The road runs between these. Their feet stay off the gravel, so the summit is a gap, not a mountain you drive through.
  const gatePeaks = [
    { x: MOUNTAIN_GATE_X - 6, z: roadZ + 40, r: 16, h: 36 },
    { x: MOUNTAIN_GATE_X + 14, z: roadZ - 42, r: 18, h: 42 },
    { x: MOUNTAIN_ROAD.maxX - 24, z: roadZ + 46, r: 20, h: 48 },
    { x: X1 + 28, z: 16, r: 14, h: 32 },
  ];
  for (const peak of gatePeaks) {
    if (hillBlocksRoad(peak.x, peak.z, peak.r, peak.r)) continue;
    const g = new THREE.Group();
    const base = new THREE.Mesh(track(new THREE.ConeGeometry(peak.r, peak.h, 6)), rockMat);
    base.position.y = peak.h / 2;
    const cap = new THREE.Mesh(track(new THREE.ConeGeometry(peak.r * 0.42, peak.h * 0.36, 6)), snowMat);
    cap.position.y = peak.h * 0.78;
    g.add(base, cap);
    g.position.set(peak.x, 0, peak.z);
    mountainLink.add(g);
  }
  const addSign = (text: string, x: number, z: number) => {
    const sprite = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: track(textTexture(text, "#e6b325")), transparent: true, depthWrite: false, fog: false })));
    sprite.position.set(x, 6, z);
    sprite.scale.set(11, 3.6, 1);
    mountainLink.add(sprite);
  };
  addSign("HIGH MOUNTAIN", X0 + 96, 100);
  addSign("SUMMIT GATE", MOUNTAIN_GATE_X, 116);
  addSign("QUARRY ROAD", X1 - 38, 58);
  // Gravel pull-out at the summit, so the waypoint reads as a place and not just a sign.
  const pullout = new THREE.Mesh(track(new THREE.PlaneGeometry(18, 11)), std(0x7b6a57, { roughness: 1 }));
  pullout.rotation.x = -Math.PI / 2;
  pullout.position.set(PASS_SUMMIT_X, 0.042, 112);
  pullout.receiveShadow = true;
  scene.add(pullout);
  const ground = new THREE.Mesh(track(new THREE.PlaneGeometry(420, 420, ...terrainSegments.ridge)), std(0xffffff, { map: groundTex, roughness: 1 }));
  ground.rotation.x = -Math.PI / 2;
  ground.receiveShadow = true;
  drapeMesh(ground, 0);
  scene.add(ground);

  const pitMat = std(0xb8aa9a, { roughness: 1, map: track(gravelTexture()) });
  const pit = new THREE.Mesh(track(new THREE.RingGeometry(0.001, 1, 48, 16)), pitMat);
  pit.rotation.x = -Math.PI / 2;
  pit.position.set(PIT.x, 0, PIT.z);
  pit.scale.set(PIT.rx, PIT.rz, 1);
  drapeMesh(pit, 0.03);
  pit.receiveShadow = true;
  scene.add(pit);
  const bench = new THREE.Mesh(track(new THREE.RingGeometry(0.62, 0.78, 72, 6)), std(0x5c4b3a, { roughness: 1 }));
  bench.rotation.x = -Math.PI / 2;
  bench.position.set(PIT.x, 0, PIT.z);
  bench.scale.set(PIT.rx, PIT.rz, 1);
  drapeMesh(bench, 0.08);
  bench.receiveShadow = true;
  scene.add(bench);

  buildRoads(scene, track, ROADS);
  buildPuddles(scene, track);
  buildScatter(scene, track, ROADS, quality.rich);
  const sky = buildBackdrop(scene, track) as THREE.Mesh;
  const skyColor = new THREE.Color();
  const nightSky = new THREE.Color(0x121a2e);

  const wheelGeo = track(new THREE.CylinderGeometry(0.46, 0.46, 0.38, 12));
  const hubGeo = track(new THREE.CylinderGeometry(0.16, 0.16, 0.42, 8));

  function addWheel(parent: THREE.Object3D, x: number, y: number, z: number) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    const mesh = new THREE.Mesh(wheelGeo, tire);
    mesh.rotation.z = Math.PI / 2;
    g.add(mesh);
    const hub = new THREE.Mesh(hubGeo, steel);
    hub.rotation.z = Math.PI / 2;
    g.add(hub);
    parent.add(g);
    return g;
  }

  function box(parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, shadow = true) {
    const mesh = new THREE.Mesh(track(new THREE.BoxGeometry(w, h, d)), mat);
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  const rigs = new Map<string, Rig>();
  const rigResources = new Map<string, Set<Resource>>();
  const depositViews = new Map<string, DepositView>();
  const depositResources = new Map<string, Set<Resource>>();
  let companyTex: THREE.Texture | null = null;
  let companySign: THREE.Sprite | null = null;
  let lastCompany = "";

  function buildRig(id: VehicleId, uid: string): Rig {
    const root = new THREE.Group();
    const wheels: THREE.Object3D[] = [];
    let bucket: THREE.Object3D | null = null;
    let boom: THREE.Object3D | null = null;
    let house: THREE.Object3D | null = null;
    let bed: THREE.Object3D | null = null;
    let blade: THREE.Object3D | null = null;
    let load: THREE.Object3D | null = null;
    let flywheel: THREE.Object3D | null = null;
    let flyHub: THREE.Object3D | null = null;
    let beltCleats: THREE.Object3D[] = [];
    let beaconMat: THREE.MeshStandardMaterial | null = null;
    let conveyor: THREE.Object3D | null = null;
    let stickArm: THREE.Object3D | null = null;
    const deckPivot: THREE.Group | null = null;
    let hitch: THREE.Group | null = null;
    const rigBeams: THREE.SpotLight[] = [];
    let glow: THREE.PointLight | null = null;
    const addLamps = (parent: THREE.Object3D, y: number, z: number, half: number) => {
      mountLamps(parent, y, z, half);
    };
    const body = id === "pickup" ? rust : id === "truck" ? white : id === "heavy" ? orange : id === "lowboy" ? lowboyPaint : paint;
    const trim = id === "pickup" ? cream : id === "truck" ? orange : id === "lowboy" ? steel : paintDark;

    if (id === "crusher") {
      const parts = buildCrusherDressing(root, track, box, steel, orange);
      wheels.push(...parts.rollers);
      flywheel = parts.flywheel;
      flyHub = parts.flyHub;
      beltCleats = parts.beltCleats;
      beaconMat = parts.beaconMat;
      conveyor = parts.conveyor;
      addLamps(root, 3.05, -2.45, 0.9);
      addLamps(root, 2.45, 2.05, 0.5);
      root.scale.setScalar(1.45);
    } else if (id === "pickup") {
      box(root, 1.55, 0.32, 3.5, 0, 0.7, 0.1, body);
      box(root, 1.4, 0.85, 1.25, 0, 1.25, -0.55, cream);
      box(root, 1.15, 0.55, 1.05, 0, 1.35, -0.55, glass, false);
      box(root, 1.35, 0.28, 0.85, 0, 0.9, -1.55, body);
      box(root, 1.5, 0.4, 1.55, 0, 0.95, 1.05, trim);
      load = makeCargoLoad(root, 1.3, 0.35, 1.3, 0, 1.25, 1.05);
      wheels.push(addWheel(root, -0.85, 0.46, -1.15), addWheel(root, 0.85, 0.46, -1.15));
      wheels.push(addWheel(root, -0.85, 0.46, 1.05), addWheel(root, 0.85, 0.46, 1.05));
    } else if (id === "skid") {
      box(root, 1.35, 0.55, 1.7, 0, 0.7, 0.1, body);
      box(root, 1.15, 0.7, 0.9, 0, 1.25, 0.25, cabMat);
      box(root, 0.9, 0.4, 0.7, 0, 1.35, 0.2, glass, false);
      box(root, 0.12, 0.12, 1.5, -0.55, 1.15, -0.55, steel);
      box(root, 0.12, 0.12, 1.5, 0.55, 1.15, -0.55, steel);
      bucket = new THREE.Group();
      bucket.position.set(0, 0.55, -1.35);
      box(bucket, 1.4, 0.42, 0.48, 0, 0.15, 0, steel);
      // Short cutting edge and individual teeth, rather than a smooth toy-like bucket.
      box(bucket, 1.44, 0.1, 0.12, 0, -0.06, -0.28, paintDark);
      for (let i = 0; i < 5; i++) {
        const tooth = new THREE.Mesh(track(new THREE.ConeGeometry(0.075, 0.24, 5)), steel);
        tooth.rotation.x = -Math.PI / 2;
        tooth.position.set(-0.56 + i * 0.28, -0.08, -0.39);
        bucket.add(tooth);
      }
      root.add(bucket);
      load = makeCargoLoad(bucket, 1.1, 0.22, 0.28, 0, 0.28, 0.05);
      box(root, 0.28, 0.32, 1.5, -0.72, 0.4, 0, cabMat);
      box(root, 0.28, 0.32, 1.5, 0.72, 0.4, 0, cabMat);
    } else if (id === "dozer") {
      box(root, 0.42, 0.45, 2.5, -0.85, 0.45, 0, cabMat);
      box(root, 0.42, 0.45, 2.5, 0.85, 0.45, 0, cabMat);      box(root, 1.5, 0.7, 2.3, 0, 0.95, 0.15, body);
      box(root, 1.25, 0.75, 1.05, 0, 1.6, 0.15, cabMat);
      box(root, 1.05, 0.45, 0.85, 0, 1.7, 0.1, glass, false);
      blade = new THREE.Group();
      blade.position.set(0, 0.55, -1.7);
      box(blade, 2.15, 0.85, 0.22, 0, 0.35, 0, steel);
      root.add(blade);
      // Rear ripper: a single shank on a frame, hidden until the ripper is bought.
      const ripper = new THREE.Group();
      ripper.name = "ripper";
      ripper.position.set(0, 0.9, 1.75);
      box(ripper, 1.2, 0.25, 0.4, 0, 0, 0.2, steel);
      box(ripper, 0.18, 1.3, 0.22, 0, -0.55, 0.45, steel);
      ripper.visible = false;
      root.add(ripper);
      box(root, 0.45, 0.35, 0.7, 0, 0.7, 1.45, trim);
    } else if (id === "loader" || id === "hloader") {
      const big = id === "hloader";
      const sc = big ? 1.22 : 1;
      const paintBody = big ? orange : body;
      wheels.push(addWheel(root, -0.95 * sc, 0.62 * sc, -1.15 * sc), addWheel(root, 0.95 * sc, 0.62 * sc, -1.15 * sc));
      wheels.push(addWheel(root, -0.95 * sc, 0.62 * sc, 1.25 * sc), addWheel(root, 0.95 * sc, 0.62 * sc, 1.25 * sc));
      if (big) wheels.push(addWheel(root, -0.95 * sc, 0.62 * sc, 2.05 * sc), addWheel(root, 0.95 * sc, 0.62 * sc, 2.05 * sc));
      box(root, 1.7 * sc, 0.7 * sc, (big ? 3.5 : 2.8) * sc, 0, 1.15 * sc, 0.2 * sc, paintBody);
      box(root, 1.4 * sc, 0.9 * sc, 1.2 * sc, 0, 1.85 * sc, (big ? 0.85 : 0.55) * sc, cabMat);
      box(root, 1.15 * sc, 0.5 * sc, 1.0 * sc, 0, 1.95 * sc, (big ? 0.8 : 0.5) * sc, glass, false);
      box(root, 0.16 * sc, 0.16 * sc, 2.1 * sc, -0.45 * sc, 1.55 * sc, -1.15 * sc, steel);
      box(root, 0.16 * sc, 0.16 * sc, 2.1 * sc, 0.45 * sc, 1.55 * sc, -1.15 * sc, steel);
      bucket = new THREE.Group();
      bucket.position.set(0, 0.7 * sc, -2.15 * sc);
      box(bucket, (big ? 2.45 : 2.05) * sc, 0.7 * sc, 0.7 * sc, 0, 0.25 * sc, 0, steel);
      box(bucket, (big ? 2.48 : 2.08) * sc, 0.12 * sc, 0.16 * sc, 0, -0.08 * sc, -0.38 * sc, paintDark);
      const teeth = big ? 8 : 7;
      const span = big ? 1.05 : 0.82;
      for (let i = 0; i < teeth; i++) {
        const tooth = new THREE.Mesh(track(new THREE.ConeGeometry(0.09 * sc, 0.28 * sc, 5)), steel);
        tooth.rotation.x = -Math.PI / 2;
        tooth.position.set((-span + (i * (span * 2)) / (teeth - 1)) * sc, -0.11 * sc, -0.49 * sc);
        bucket.add(tooth);
      }
      root.add(bucket);
      load = makeCargoLoad(bucket, 1.7 * sc, (big ? 0.5 : 0.35) * sc, 0.45 * sc, 0, 0.55 * sc, 0.05);
    } else if (id === "excavator") {
      box(root, 0.45, 0.4, 2.6, -0.7, 0.4, 0.1, cabMat);
      box(root, 0.45, 0.4, 2.6, 0.7, 0.4, 0.1, cabMat);
      house = new THREE.Group();
      house.position.set(0, 0.85, 0.2);
      box(house, 1.7, 0.7, 2.0, 0, 0.45, 0, body);
      box(house, 1.2, 0.7, 1.15, 0, 1.1, 0.15, cabMat);
      box(house, 1.05, 0.45, 1.0, 0, 1.15, 0.1, glass, false);
      box(house, 0.8, 0.45, 0.7, 0, 0.7, 1.15, trim);
      boom = new THREE.Group();
      boom.position.set(0, 0.9, -0.7);
      box(boom, 0.28, 0.28, 1.7, 0, 0.55, -0.7, paintDark);
      const stick = new THREE.Group();
      stickArm = stick;
      stick.position.set(0, 0.7, -1.45);
      box(stick, 0.22, 0.22, 1.25, 0, -0.25, -0.45, steel);
      bucket = new THREE.Group();
      bucket.position.set(0, -0.45, -1.05);
      box(bucket, 0.85, 0.45, 0.5, 0, -0.05, 0, steel);
      for (let i = 0; i < 4; i++) {
        const tooth = new THREE.Mesh(track(new THREE.ConeGeometry(0.06, 0.18, 5)), steel);
        tooth.rotation.x = -Math.PI / 2;
        tooth.position.set(-0.3 + i * 0.2, -0.2, -0.3);
        bucket.add(tooth);
      }
      load = makeCargoLoad(bucket, 0.65, 0.22, 0.32, 0, 0.12, 0.02);
      stick.add(bucket);
      boom.add(stick);
      house.add(boom);
      root.add(house);
    } else if (id === "lowboy") {
      // Distinct highway semi tractor with a long bonnet, tall sleeper cab and tandem drives.
      // The lowboy remains behind the tractor; the yellow cab/hood are intentionally much larger
      // than the previous compact utility-truck silhouette.
      box(root, 2.65, 0.78, 2.85, 0, 1.38, -3.55, body);
      box(root, 2.18, 0.98, 1.18, 0, 1.48, -4.62, body);
      // Sloped hood crown and distinct front fenders give the tractor a semi profile instead of a box van.
      const hoodCrown = box(root, 2.02, 0.18, 1.55, 0, 1.92, -3.93, body);
      hoodCrown.rotation.x = -0.12;
      box(root, 0.2, 0.34, 1.45, -1.28, 1.24, -3.85, steel);
      box(root, 0.2, 0.34, 1.45, 1.28, 1.24, -3.85, steel);
      box(root, 2.32, 0.16, 0.18, 0, 0.91, -4.96, cabMat);
      // Tall sleeper cab, roof cap, windshield, side windows and rear sleeper panel.
      box(root, 2.18, 1.95, 2.0, 0, 2.16, -3.15, body);
      box(root, 2.22, 0.16, 1.95, 0, 3.19, -3.15, body);
      box(root, 1.9, 0.12, 1.78, 0, 3.29, -3.15, steel);
      box(root, 1.82, 1.08, 0.12, 0, 2.43, -4.17, glass, false);
      box(root, 0.12, 0.98, 1.28, -1.1, 2.42, -3.18, body);
      box(root, 0.12, 0.98, 1.28, 1.1, 2.42, -3.18, body);
      box(root, 0.055, 0.82, 1.02, -1.17, 2.47, -3.18, glass, false);
      box(root, 0.055, 0.82, 1.02, 1.17, 2.47, -3.18, glass, false);
      // Sleeper door seams and grab handles break up the single-block cab silhouette.
      box(root, 0.035, 0.78, 0.035, -1.18, 2.08, -2.72, steel, false);
      box(root, 0.035, 0.78, 0.035, 1.18, 2.08, -2.72, steel, false);
      box(root, 0.045, 0.055, 0.18, -1.2, 2.02, -2.82, cabMat, false);
      box(root, 0.045, 0.055, 0.18, 1.2, 2.02, -2.82, cabMat, false);
      box(root, 1.55, 0.14, 0.14, 0, 1.55, -4.78, steel);
      box(root, 1.12, 0.36, 0.16, 0, 1.04, -4.78, steel);
      // Front-end details: recessed dark grille with vertical chrome bars, paired lamps,
      // bumper corners and amber markers so the tractor reads as a highway semi at a glance.
      box(root, 0.72, 0.56, 0.055, 0, 1.39, -4.91, cabMat, false);
      for (let i = 0; i < 7; i++) {
        box(root, 0.035, 0.45, 0.035, -0.27 + i * 0.09, 1.39, -4.95, steel, false);
      }
      box(root, 0.28, 0.2, 0.08, -0.83, 1.38, -4.91, cream, false);
      box(root, 0.28, 0.2, 0.08, 0.83, 1.38, -4.91, cream, false);
      box(root, 0.12, 0.12, 0.07, -1.05, 1.12, -4.9, orange, false);
      box(root, 0.12, 0.12, 0.07, 1.05, 1.12, -4.9, orange, false);
      box(root, 2.38, 0.18, 0.28, 0, 0.93, -4.82, steel);
      // Big mirrors, paired vertical exhaust stacks, and visible side fuel tanks.
      box(root, 0.09, 0.52, 0.1, -1.12, 2.25, -4.0, steel);
      box(root, 0.09, 0.52, 0.1, 1.12, 2.25, -4.0, steel);
      box(root, 0.15, 0.95, 0.15, -0.88, 2.0, -2.42, steel);
      box(root, 0.15, 0.95, 0.15, 0.88, 2.0, -2.42, steel);
      box(root, 0.32, 0.4, 1.05, -1.12, 1.0, -2.5, steel);
      box(root, 0.32, 0.4, 1.05, 1.12, 1.0, -2.5, steel);
      // Fuel-tank steps and cab access ladder are visible below the sleeper door.
      box(root, 0.52, 0.12, 0.34, -1.12, 0.72, -3.05, steel);
      box(root, 0.52, 0.12, 0.34, 1.12, 0.72, -3.05, steel);
      box(root, 0.07, 0.46, 0.08, -1.22, 1.12, -3.1, cabMat);
      box(root, 0.07, 0.46, 0.08, 1.22, 1.12, -3.1, cabMat);
      // Tractor frame stops at the fifth wheel. The trailer hangs off that hitch and yaws in a turn.
      box(root, 1.55, 0.28, 3.4, 0, 0.78, -2.7, cabMat);
      box(root, 1.35, 0.1, 0.7, 0, 1.12, HITCH_Z, steel);
      const fifth = new THREE.Mesh(track(new THREE.CylinderGeometry(0.42, 0.46, 0.1, 16)), steel);
      fifth.position.set(0, 1.2, HITCH_Z);
      fifth.castShadow = true;
      root.add(fifth);
      hitch = new THREE.Group();
      hitch.position.set(0, 0, HITCH_Z);
      root.add(hitch);
      const pin = new THREE.Mesh(track(new THREE.CylinderGeometry(0.1, 0.1, 0.34, 10)), paintDark);
      pin.position.set(0, 1.22, 0);
      pin.castShadow = true;
      hitch.add(pin);
      const neckProfile = new THREE.Shape();
      neckProfile.moveTo(0, 1.22);
      neckProfile.lineTo(1.15, 1.2);
      neckProfile.lineTo(2.15, 0.78);
      neckProfile.lineTo(8.6, 0.62);
      neckProfile.lineTo(8.6, 0.4);
      neckProfile.lineTo(2.15, 0.46);
      neckProfile.lineTo(1.2, 0.78);
      neckProfile.lineTo(0.15, 1.02);
      neckProfile.closePath();
      const neckPlateGeo = track(new THREE.ExtrudeGeometry(neckProfile, { depth: 0.12, bevelEnabled: true, bevelSegments: 1, steps: 1, bevelSize: 0.02, bevelThickness: 0.02 }));
      for (const side of [-1, 1]) {
        const neckPlate = new THREE.Mesh(neckPlateGeo, lowboyPaint);
        neckPlate.rotation.y = -Math.PI / 2;
        neckPlate.position.set(side * 1.18, 0, 0);
        neckPlate.castShadow = true;
        neckPlate.receiveShadow = true;
        hitch.add(neckPlate);
      }
      box(hitch, 2.6, 0.18, 6.4, 0, 0.58, 4.7, steel);
      for (let i = 0; i < 10; i++) {
        box(hitch, 0.2, 0.04, 6.1, -1.0 + i * 0.22, 0.7, 4.65, i % 2 === 0 ? lowboyPaint : steel, false);
      }
      box(hitch, 0.1, 0.16, 6.5, -1.32, 0.78, 4.7, cabMat, false);
      box(hitch, 0.1, 0.16, 6.5, 1.32, 0.78, 4.7, cabMat, false);
      for (const z of [2.4, 4.0, 5.6]) box(hitch, 2.4, 0.08, 0.12, 0, 0.42, z, steel, false);
      for (const x of [-0.72, 0.72]) {
        const ramp = box(hitch, 0.7, 0.08, 1.7, x, 0.42, 8.7, steel);
        ramp.rotation.x = 0.48;
      }
      box(hitch, 0.16, 0.1, 0.2, -1.15, 0.82, 8.15, orange, false);
      box(hitch, 0.16, 0.1, 0.2, 1.15, 0.82, 8.15, orange, false);
      wheels.push(addWheel(root, -1.18, 0.64, -4.05), addWheel(root, 1.18, 0.64, -4.05));
      wheels.push(addWheel(root, -1.18, 0.64, -2.35), addWheel(root, 1.18, 0.64, -2.35));
      wheels.push(addWheel(root, -1.18, 0.64, -1.45), addWheel(root, 1.18, 0.64, -1.45));
      wheels.slice(0, 6).forEach((wheel) => wheel.scale.set(1.75, 1.75, 1.75));
      for (const z of [-2.35, -1.45]) {
        box(root, 0.18, 0.16, 1.15, -1.18, 1.28, z, cabMat);
        box(root, 0.18, 0.16, 1.15, 1.18, 1.28, z, cabMat);
      }
      for (const z of [6.5, 7.4, 8.3]) {
        wheels.push(addWheel(hitch, -1.05, 0.48, z), addWheel(hitch, 1.05, 0.48, z));
        wheels.push(addWheel(hitch, -1.5, 0.48, z), addWheel(hitch, 1.5, 0.48, z));
        box(hitch, 0.16, 0.1, 1.15, -1.05, 0.92, z, paintDark);
        box(hitch, 0.16, 0.1, 1.15, 1.05, 0.92, z, paintDark);
      }
    } else if (id === "light") {
      box(root, 1.6, 0.42, 2.6, 0, 0.55, 0.2, paintDark);
      box(root, 0.9, 0.45, 0.8, 0, 0.95, -0.7, cabMat);
      box(root, 0.14, 5.4, 0.14, 0, 3.4, 0.45, steel);
      const head = new THREE.Group();
      head.position.set(0, 6.2, 0.45);
      for (const side of [-1, 1]) {
        const bank = new THREE.Mesh(lampGeo, lampMat);
        bank.scale.set(2.2, 1.6, 1.4);
        bank.position.set(side * 0.42, 0, 0);
        bank.castShadow = false;
        head.add(bank);
      }
      root.add(head);
      downBeam(root, 6.2, 0.45);
      glow = new THREE.PointLight(0xfff1d0, 55, 58, 1.5);
      glow.position.set(0, 6, 0.4);
      root.add(glow);
      wheels.push(addWheel(root, -0.7, 0.4, -0.7), addWheel(root, 0.7, 0.4, -0.7));
      wheels.push(addWheel(root, -0.7, 0.4, 0.9), addWheel(root, 0.7, 0.4, 0.9));
    } else {
      const len = id === "heavy" ? 1.25 : 1;
      box(root, 1.7 * len, 0.45, 2.1, 0, 1.05, -1.7 * len, body);
      box(root, 1.55 * len, 1.15, 1.5, 0, 1.7, -2.15 * len, cabMat);
      box(root, 1.3 * len, 0.6, 1.25, 0, 1.85, -2.15 * len, glass, false);
      bed = new THREE.Group();
      bed.position.set(0, 1.15, 1.55 * len);
      box(bed, 1.9 * len, 0.85, 3.3 * len, 0, 0.45, -1.3 * len, trim);
      box(bed, 1.7 * len, 0.12, 3.0 * len, 0, 0.12, -1.3 * len, steel, false);
      load = makeCargoLoad(bed, 1.6 * len, 0.55, 2.6 * len, 0, 0.5, -1.3 * len);
      root.add(bed);
      const wx = 0.95 * len;
      wheels.push(addWheel(root, -wx, 0.52, -2.2 * len), addWheel(root, wx, 0.52, -2.2 * len));
      wheels.push(addWheel(root, -wx, 0.55, 0.35 * len), addWheel(root, wx, 0.55, 0.35 * len));
      wheels.push(addWheel(root, -wx, 0.55, 1.45 * len), addWheel(root, wx, 0.55, 1.45 * len));
      addLamps(root, 1.35, -2.15 * len - 1.2, 0.55 * len);
    }

    if (id === "pickup") addLamps(root, 1.02, -2.22, 0.58);
    else if (id === "skid") addLamps(root, 1.72, -0.22, 0.42);
    else if (id === "dozer") addLamps(root, 2.08, -0.42, 0.46);
    else if (id === "loader" || id === "hloader") addLamps(root, id === "hloader" ? 2.85 : 2.42, 0.05, id === "hloader" ? 0.7 : 0.5);
    else if (id === "excavator" && house) addLamps(house, 1.85, -1.08, 0.42);
    else if (id === "lowboy") addLamps(root, 1.5, -5.2, 0.95);

    const beams = rigBeams;

    const shadow = new THREE.Mesh(track(new THREE.CircleGeometry(DEFS[id].radius * 0.95, 14)), std(0x000000, { transparent: true, opacity: 0.28, roughness: 1 }));
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.y = 0.04;
    root.add(shadow);
    scene.add(root);
    return {
      root, wheels, spin: 0, bucket, boom, house, bed, blade, load, dump: 0, uid, flywheel, flyHub, beltCleats, beaconMat, conveyor,
      stick: stickArm,
      bucketY: bucket ? bucket.position.y : 0,
      hitch,
      deckPivot,
      beams,
      glow,
    };
  }

  const rockGeometries = [
    track(new THREE.DodecahedronGeometry(1, 0)),
    track(new THREE.IcosahedronGeometry(1, 0)),
    track(new THREE.TetrahedronGeometry(1, 0)),
  ];
  function oreMat(ore: number) {
    return std(ore, { roughness: 0.96, flatShading: true });
  }
  const oreMaterials: Record<string, THREE.MeshStandardMaterial> = {
    dirt: oreMat(ORES.dirt.color),
    iron: oreMat(ORES.iron.color),
    copper: oreMat(ORES.copper.color),
    gold: oreMat(ORES.gold.color),
    silver: oreMat(ORES.silver.color),
  };
  const pileMaterials: Record<string, THREE.MeshStandardMaterial> = {
    dirt: track(oreMaterials.dirt.clone()),
    iron: track(oreMaterials.iron.clone()),
    copper: track(oreMaterials.copper.clone()),
    gold: track(oreMaterials.gold.clone()),
    silver: track(oreMaterials.silver.clone()),
  };
  for (const m of Object.values(pileMaterials)) m.side = THREE.DoubleSide;
  function makeCargoLoad(parent: THREE.Object3D, width: number, height: number, depth: number, x: number, y: number, z: number): THREE.Group {
    const pile = new THREE.Group();
    pile.position.set(x, y, z);
    const count = Math.max(7, Math.min(24, Math.round(width * depth * 5)));
    for (let i = 0; i < count; i++) {
      const size = 0.11 + ((i * 7) % 5) * 0.025;
      const rock = new THREE.Mesh(rockGeometries[i % rockGeometries.length], oreMaterials.iron);
      const angle = i * 2.399963229728653;
      const radius = Math.sqrt((i + 0.5) / count);
      rock.position.set(
        Math.cos(angle) * radius * width * 0.43,
        (0.22 + ((i * 3) % 5) * 0.12) * height,
        Math.sin(angle) * radius * depth * 0.43,
      );
      rock.rotation.set(i * 0.61, angle, i * 0.37);
      rock.scale.set(size * 1.15, size * 0.8, size);
      rock.castShadow = true;
      rock.receiveShadow = true;
      pile.add(rock);
    }
    parent.add(pile);
    return pile;
  }

  const lockedMat = std(0x4a463f, { roughness: 1, flatShading: true });
  const cutMat = std(0xffffff, { roughness: 0.96, metalness: 0, flatShading: true, vertexColors: true, side: THREE.DoubleSide });
  function carveFace(d: Deposit, dug: number) {
    const radius = d.radius;
    const geo = new THREE.PlaneGeometry(radius * 1.9, radius * 2.4, 18, 22);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);
    const ore = new THREE.Color(ORES[d.ore].color);
    const dirt = new THREE.Color(0x6d5644);    const floorC = new THREE.Color(0x3a322b);
    const tint = new THREE.Color();
    const cutZ = radius * (0.58 - dug * 1.4);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const edge = Math.max(0, 1 - (x / (radius * 0.98)) ** 2);
      const back = Math.max(0, -z / (radius * 1.15));
      const hill = edge * (1.7 + back * 2.6);
      const into = cutZ - z;
      let h = 0.04;
      let kind: "ore" | "dirt" | "floor" = "floor";
      if (into > 1.4) {
        h = hill;
        kind = "dirt";
      } else if (into > -0.2) {
        const t = Math.max(0, Math.min(1, (into + 0.2) / 1.6));
        h = 0.06 + hill * t * t;
        kind = t > 0.22 && t < 0.9 ? "ore" : t >= 0.9 ? "dirt" : "floor";
      } else {
        h = 0.05 + Math.abs(Math.sin(x * 1.4 + z * 0.85)) * 0.1 * edge;
      }
      pos.setY(i, h);
      tint.copy(kind === "ore" ? ore : kind === "floor" ? floorC : dirt);
      colors[i * 3] = tint.r;
      colors[i * 3 + 1] = tint.g;
      colors[i * 3 + 2] = tint.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    return geo;
  }
  function makeDeposit(d: Deposit): DepositView {
    const group = new THREE.Group();
    let cut: THREE.Mesh | null = null;
    if (d.kind === "vein") {
      const skin = cutMat.clone();
      track(skin);
      cut = new THREE.Mesh(track(carveFace(d, 0)), skin);
      cut.castShadow = true;
      cut.receiveShadow = true;
      group.add(cut);
      group.rotation.y = faceOf(d).yaw;
    } else {
      const scrape = new THREE.Mesh(track(new THREE.CircleGeometry(1.25, 16)), std(0x3a322b, { roughness: 1 }));
      scrape.rotation.x = -Math.PI / 2;
      scrape.position.y = 0.03;
      scrape.receiveShadow = true;
      group.add(scrape);
      // Closed heap. The base is buried so the back does not read as an open shell.
      const heapGeo = new THREE.ConeGeometry(1, 1, 22, 3, false);
      const hp = heapGeo.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < hp.count; k++) {
        const y = hp.getY(k);
        if (y < -0.2 || y > 0.42) continue;
        const n = Math.sin(hp.getX(k) * 9.1 + hp.getZ(k) * 5.3) * 0.07;
        hp.setXYZ(k, hp.getX(k) * (1 + n), y, hp.getZ(k) * (1 + n * 0.6));
      }
      heapGeo.translate(0, 0.38, 0);
      heapGeo.computeVertexNormals();
      const heap = new THREE.Mesh(track(heapGeo), pileMaterials.iron);
      heap.userData.ore = true;
      heap.userData.heap = true;
      heap.castShadow = true;
      heap.receiveShadow = true;
      group.add(heap);
      const count = 14;
      for (let i = 0; i < count; i++) {
        const mesh = new THREE.Mesh(rockGeometries[i % rockGeometries.length], pileMaterials.iron);
        mesh.userData.ore = true;
        mesh.userData.heap = true;
        const size = 0.14 + ((i * 5) % 7) * 0.028;
        const angle = i * 2.399963229728653;
        const up = i % 3 === 0;
        const ring = up ? 0.42 + ((i * 3) % 3) * 0.08 : 0.78 + ((i * 3) % 4) * 0.05;
        mesh.userData.toe = !up;
        mesh.position.set(Math.cos(angle) * ring, up ? 0.38 : 0.1, Math.sin(angle) * ring);
        mesh.rotation.set((i * 0.71) % 1.8, angle, (i * 0.43) % 1.2);
        mesh.scale.set(size, size * 0.7, size * 0.9);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        group.add(mesh);
      }
    }
    group.position.set(d.x, 0, d.z);
    scene.add(group);
    const ownedTex = track(textTexture(d.sign, "#e6b325"));
    const leaseTex = track(textTexture(`${d.sign}  LEASE`, "#e26a2c"));
    const sign = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: ownedTex, transparent: true, depthWrite: false, fog: false })));
    sign.position.set(d.x, 5.2, d.z);
    sign.scale.set(7.2, 3.4, 1);
    scene.add(sign);
    return { group, lease: false, sign, ownedTex, leaseTex, cut, lastDug: 0 };
  }

  // Plant models and signs share their unloading pad and purchase state.
  const sluiceGroup = new THREE.Group();
  sluiceGroup.visible = false;
  scene.add(sluiceGroup);
  const washGroup = new THREE.Group();
  washGroup.visible = false;
  scene.add(washGroup);
  for (const pad of PADS) {
    if (pad.kind === "crusher") continue;
    const into: THREE.Object3D = pad.kind === "sluice" ? sluiceGroup : pad.kind === "wash" ? washGroup : scene;
    if (pad.kind === "sluice") buildSluice(sluiceGroup, pad, track, box, steel, std);
    const ring = new THREE.Mesh(
      track(new THREE.TorusGeometry(pad.r * 0.72, 0.14, 6, 28)),
      pad.kind === "sluice" ? brassMat : beaconMat,
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(pad.x, 0.08, pad.z);
    into.add(ring);
    const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.08, 0.08, 4.5, 6)), steel);
    // Keep the sluice beacon clear of the trough and its dump approach.
    const beaconX = pad.kind === "sluice" ? pad.x + pad.r * 0.72 : pad.x;
    pole.position.set(beaconX, 2.3, pad.z);
    into.add(pole);
    const lamp = new THREE.Mesh(track(new THREE.SphereGeometry(0.28, 10, 8)), pad.kind === "reclaim" ? brassMat : beaconMat);
    lamp.position.set(beaconX, 4.6, pad.z);
    into.add(lamp);
    const sign = new THREE.Sprite(
      track(new THREE.SpriteMaterial({ map: track(textTexture(pad.name.toUpperCase(), "#f4efe6")), transparent: true, depthWrite: false, fog: false })),
    );
    sign.position.set(beaconX, 6.2, pad.z);
    sign.scale.set(7.5, 3.2, 1);
    into.add(sign);
  }

  const pumpBody = std(0xe7e1d6, { roughness: 0.6 });
  const canopy = std(0xc4552a, { roughness: 0.55 });
  for (const bay of FUEL_BAYS) {
    const g = new THREE.Group();
    g.position.set(bay.x, 0, bay.z);
    box(g, 7.2, 0.1, 3.6, 0, 0.06, 0, std(0x3c403c, { roughness: 1 }));
    for (const x of [-2.8, 2.8]) {
      for (const z of [-1.3, 1.3]) box(g, 0.16, 3.1, 0.16, x, 1.6, z, steel);
    }
    box(g, 6.6, 0.14, 3.5, 0, 3.2, 0, canopy);
    box(g, 0.5, 1.25, 0.32, -1.15, 0.72, 0, pumpBody);
    box(g, 0.5, 1.25, 0.32, 1.15, 0.72, 0, pumpBody);
    box(g, 0.08, 0.08, 0.08, -1.15, 1.45, 0.2, std(0x2f8f78));
    box(g, 0.08, 0.08, 0.08, 1.15, 1.45, 0.2, std(0xc4552a));
    scene.add(g);
    const sign = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: track(textTexture("DIESEL  ·  GAS", "#e6b325")), transparent: true, depthWrite: false, fog: false })));
    sign.position.set(bay.x, 4.2, bay.z);
    sign.scale.set(8, 2.6, 1);
    scene.add(sign);
  }

  const gatePost = new THREE.Mesh(track(new THREE.CylinderGeometry(0.12, 0.12, 3.2, 6)), beaconMat);
  gatePost.position.set(GATE.x, 1.6, GATE.z);
  scene.add(gatePost);

  let valley: Valley | null = null;
  let mountainReady = false;

  // River Valley and High Mountain are more than a kilometre from the
  // starting ridge. Don't allocate their meshes, textures and GPU buffers
  // until the player unlocks or already occupies the area.
  function ensureDistantScenery(state: GameState) {
    if (!valley && needsDistantScenery(state, "river")) {
      valley = buildValley(scene, track, std, quality.rich, (t, a) => track(textTexture(t, a)));
    }
    if (!mountainReady && needsDistantScenery(state, "mountain")) {
      buildMountain(scene, track, std, terrainSegments.mountain);
      mountainReady = true;
    }
  }

  // Rain: a pool of streaks that follows the camera. Only drawn while it rains.
  const rainCount = quality.rich ? 900 : 450;
  const rainPos = new Float32Array(rainCount * 6);
  const rainGeo = track(new THREE.BufferGeometry());
  rainGeo.setAttribute("position", new THREE.BufferAttribute(rainPos, 3));
  for (let i = 0; i < rainCount; i++) {
    const x = (Math.random() - 0.5) * 50;
    const y = Math.random() * 30;
    const z = (Math.random() - 0.5) * 50;
    rainPos.set([x, y, z, x + 0.15, y + 0.9, z], i * 6);
  }
  const rainMat = track(new THREE.LineBasicMaterial({ color: 0xc9d4dc, transparent: true, opacity: 0, depthWrite: false }));
  const rain = new THREE.LineSegments(rainGeo, rainMat);
  rain.frustumCulled = false;
  rain.visible = false;
  scene.add(rain);
  const dryFog = new THREE.Color(0xdcb594);
  const wetFog = new THREE.Color(0x9ea4a6);
  const dryBg = new THREE.Color(0xe2bd9a);
  const wetBg = new THREE.Color(0x9aa3a8);
  const tmpColor = new THREE.Color();
  const nightBg = new THREE.Color(0x1b2233);
  const lightRig = new THREE.PointLight(0xfff1d0, 0, 70, 1.6);
  lightRig.position.set(0, 14, 0);
  scene.add(lightRig);
  const lampMat = track(new THREE.MeshBasicMaterial({ color: 0xfff6df }));
  const lampGeo = track(new THREE.BoxGeometry(0.42, 0.26, 0.14));
  const glowCanvas = document.createElement("canvas");
  glowCanvas.width = 128;
  glowCanvas.height = 128;
  {
    const g = glowCanvas.getContext("2d");
    if (g) {
      const grad = g.createRadialGradient(64, 64, 6, 64, 64, 64);
      grad.addColorStop(0, "rgba(255,246,214,0.9)");
      grad.addColorStop(0.4, "rgba(255,228,160,0.28)");
      grad.addColorStop(1, "rgba(255,220,140,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, 128, 128);
    }
  }
  const glowTex = track(new THREE.CanvasTexture(glowCanvas));
  const beamMat = track(new THREE.MeshBasicMaterial({
    map: glowTex,
    color: 0xfff3c4,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: true,
  }));
  const beamGeo = track(new THREE.PlaneGeometry(1, 1));
  function mountLamps(parent: THREE.Object3D, y: number, z: number, half: number) {
    for (const x of [-half, half]) {
      const lamp = new THREE.Mesh(lampGeo, lampMat);
      lamp.position.set(x, y, z);
      lamp.castShadow = false;
      parent.add(lamp);
    }
    // A flat wash on the ground ahead, not a cone sticking out of the nose.
    const pool = new THREE.Mesh(beamGeo, beamMat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0, 0.25, z - 3.4);
    pool.scale.set(2.4, 6.2, 1);
    pool.frustumCulled = false;
    pool.renderOrder = 2;
    parent.add(pool);
  }
  function downBeam(parent: THREE.Object3D, _y: number, z: number) {
    const pool = new THREE.Mesh(beamGeo, beamMat);
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(0, 0.2, z);
    pool.scale.set(14, 14, 1);
    pool.frustumCulled = false;
    pool.renderOrder = 2;
    parent.add(pool);
  }
  /** Portable light plant: trailer, mast, and a pool of light that comes on at night. */
  const towerLights: THREE.PointLight[] = [];
  function addLightPlant(x: number, z: number) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    box(g, 1.5, 0.45, 2.4, 0, 0.55, 0, paintDark);
    box(g, 0.7, 0.4, 0.8, 0, 0.85, -0.7, cabMat);
    box(g, 0.12, 6.2, 0.12, 0, 3.6, 0.3, steel);
    const head = new THREE.Group();
    head.position.set(0, 6.6, 0.3);
    for (const side of [-1, 1]) {
      const bank = new THREE.Mesh(track(new THREE.BoxGeometry(0.7, 0.28, 0.16)), lampMat);
      bank.position.set(side * 0.55, 0, 0);
      bank.rotation.x = 0.5;
      head.add(bank);
    }
    g.add(head);
    downBeam(g, 6.6, 0.3);
    const glow = new THREE.PointLight(0xfff1d0, 40, 48, 1.7);
    glow.position.set(0, 6.4, 0);
    g.add(glow);
    towerLights.push(glow);
    scene.add(g);
  }
  addLightPlant(6, 52);
  addLightPlant(40, 22);
  addLightPlant(-6, 8);
  addLightPlant(X0 + 34, 40);
  addLightPlant(X0 + 70, 22);
  addLightPlant(X0 - 34, -8);
  addLightPlant(X1 - 22, 46);
  /** Night falls over the last part of each day. Work lights (if bought) light the active machine's area. */
  function applyNight(state: GameState) {
    if (!onRound(8)) return;
    const k = nightness(state.seconds);
    beamMat.opacity = k * 0.7;
    for (const glow of towerLights) glow.intensity = 40 + k * 110;
    drillLight.intensity = drillRig.visible ? k * 55 : 0;
    const skyMat = sky.material as THREE.MeshBasicMaterial;
    if (k <= 0) {
      lightRig.intensity = 0;
      skyMat.color.set(0xffffff);
      return;
    }
    hemi.intensity *= 1 - k * 0.78;
    sun.intensity *= 1 - k * 0.9;
    (scene.background as THREE.Color).lerp(nightBg, k * 0.85);
    (scene.fog as THREE.Fog).color.lerp(nightBg, k * 0.85);
    skyMat.color.copy(skyColor.set(0xffffff).lerp(nightSky, k * 0.92));
    const v = state.vehicles[state.active];
    const lit = state.ops?.lights;
    lightRig.distance = lit ? 70 : 34;
    lightRig.intensity = v ? k * (lit ? 900 : 260) : 0;
    if (v) lightRig.position.set(v.x, heightAt(v.x, v.z) + 6, v.z);
  }
  // Blast drill rig: a crawler with a mast that bores a row of holes, then the holes get charged.
  const drillRig = new THREE.Group();
  {
    const yellow = std(0xd9a21b, { roughness: 0.6, metalness: 0.2 });
    const dark = std(0x2b2a28, { roughness: 0.9 });
    const tracksL = new THREE.Mesh(track(new THREE.BoxGeometry(0.7, 0.7, 4.2)), dark);
    tracksL.position.set(-1.1, 0.35, 0);
    const tracksR = tracksL.clone();
    tracksR.position.x = 1.1;
    const body = new THREE.Mesh(track(new THREE.BoxGeometry(2.2, 1.3, 2.8)), yellow);
    body.position.set(0, 1.25, 0.5);
    const mast = new THREE.Mesh(track(new THREE.BoxGeometry(0.4, 7.5, 0.4)), yellow);
    mast.position.set(0, 4.2, -1.6);
    const rod = new THREE.Mesh(track(new THREE.CylinderGeometry(0.09, 0.09, 6, 6)), steel);
    rod.name = "rod";
    rod.position.set(0, 3.4, -1.95);
    for (const m of [tracksL, tracksR, body, mast, rod]) {
      m.castShadow = true;
      drillRig.add(m);
    }
    mountLamps(drillRig, 1.9, -1.7, 0.7);
  }
  const drillLight = new THREE.PointLight(0xfff1d0, 0, 28, 1.6);
  drillLight.position.set(0, 3.2, -1.2);
  drillRig.add(drillLight);
  drillRig.visible = false;
  scene.add(drillRig);
  const holeMat = std(0x161412, { roughness: 1 });
  const primerMat = std(0xe26a2c, { roughness: 0.5, emissive: 0x5a1a00 });
  const holes: THREE.Mesh[] = [];
  for (let i = 0; i < 6; i++) {
    const h = new THREE.Mesh(track(new THREE.CylinderGeometry(0.16, 0.16, 0.06, 8)), holeMat);
    h.visible = false;
    scene.add(h);
    holes.push(h);
  }
  function updateDrill(state: GameState) {
    const b = state.blast;
    if (!b || b.phase !== "drill") {
      drillRig.visible = false;
      for (const h of holes) h.visible = false;
      return;
    }
    const d = state.deposits.find((o) => o.id === b.deposit);
    const yaw = d ? faceOf(d).yaw : 0;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    const rx = -fz;
    const rz = fx;
    const boring = b.t < BORE_SECONDS;
    const done = Math.min(6, Math.floor((b.t / BORE_SECONDS) * 6));
    // Rig steps along the row of holes; parks beside it while charging.
    const slot = boring ? done - 2.5 : 4;
    const cx = b.x - fx * 3 + rx * slot * 1.4;
    const cz = b.z - fz * 3 + rz * slot * 1.4;
    drillRig.visible = true;
    drillRig.position.set(cx, heightAt(cx, cz), cz);
    drillRig.rotation.y = yaw;
    const rod = drillRig.getObjectByName("rod");
    if (rod) {
      rod.rotation.y += boring ? 0.6 : 0;
      const k = ((b.t / BORE_SECONDS) * 6) % 1;
      rod.position.y = boring ? 3.4 - k * 2.6 : 3.4;
    }
    for (let i = 0; i < holes.length; i++) {
      const hx = b.x - fx * 3 + rx * (i - 2.5) * 1.4 - fx * 2.2;
      const hz = b.z - fz * 3 + rz * (i - 2.5) * 1.4 - fz * 2.2;
      holes[i].visible = i < done || !boring;
      holes[i].position.set(hx, heightAt(hx, hz) + 0.04, hz);
      holes[i].material = !boring && (b.t - BORE_SECONDS) / (DRILL_SECONDS - BORE_SECONDS) > i / 6 ? primerMat : holeMat;
    }
  }
  function updateWeather(intensity: number, dt: number) {
    const k = Math.max(0, Math.min(1, intensity));
    hemi.intensity = 1.25 - k * 0.45;
    sun.intensity = 2.35 - k * 1.5;
    const fog = scene.fog as THREE.Fog;
    fog.color.copy(dryFog).lerp(wetFog, k);
    fog.near = 130 - k * 55;
    fog.far = 400 - k * 150;
    (scene.background as THREE.Color).copy(tmpColor.copy(dryBg).lerp(wetBg, k));
    rain.visible = k > 0.02;
    if (!rain.visible) return;
    rainMat.opacity = 0.25 + k * 0.4;
    rain.position.set(camera.position.x, 0, camera.position.z);
    const fall = (22 + k * 10) * dt;
    for (let i = 0; i < rainCount; i++) {
      const o = i * 6;
      let y = rainPos[o + 1] - fall;
      if (y < 0) y += 30;
      rainPos[o + 1] = y;
      rainPos[o + 4] = y + 0.9;
    }
    (rainGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
  }
  buildFence(scene, track, std);

  const dustCount = quality.dust;
  const dustPos = new Float32Array(dustCount * 3);
  const dustLife = new Float32Array(dustCount);
  const dustGeo = track(new THREE.BufferGeometry());
  dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
  const dust = new THREE.Points(
    dustGeo,
    track(new THREE.PointsMaterial({ color: 0xd8c6ad, size: 1.1, map: track(puffTexture()), transparent: true, opacity: 0.5, depthWrite: false })),
  );
  scene.add(dust);

  type Chip = { mesh: THREE.Mesh; life: number; x0: number; z0: number; x1: number; z1: number };
  const chips: Chip[] = [];
  for (let i = 0; i < 24; i++) {
    const mesh = new THREE.Mesh(rockGeometries[i % rockGeometries.length], oreMaterials.iron);
    mesh.visible = false;
    mesh.castShadow = true;
    mesh.scale.setScalar(0.28);
    scene.add(mesh);
    chips.push({ mesh, life: 0, x0: 0, z0: 0, x1: 0, z1: 0 });
  }
  function chip(ore: string, x: number, z: number, tx: number, tz: number) {
    const slot = chips.find((c) => c.life <= 0) ?? chips[0];
    slot.mesh.material = ore in oreMaterials ? oreMaterials[ore as keyof typeof oreMaterials] : oreMaterials.iron;
    slot.mesh.visible = true;
    slot.life = 0.46;
    slot.x0 = x;
    slot.z0 = z;
    slot.x1 = tx;
    slot.z1 = tz;
    slot.mesh.position.set(x, 1.05, z);
  }

  let camIdx = 1;
  let camZoom = 1;
  let orbitOffset = 0;
  let orbitAng = 0.4;
  let shake = 0;
  let crushLeft = 0;
  let beltTravel = 0;
  let chipCool = 0;
  let snapNext = false;
  let bound: GameState | null = null;
  const clock = { t: 0 };

  const rigKind = new Map<string, string>();
  function removeRig(uid: string, rig: Rig) {
    scene.remove(rig.root);
    releaseAll(rigResources.get(uid));
    rigResources.delete(uid);
    rigKind.delete(uid);
    rigs.delete(uid);
  }
  function removeDeposit(id: string, view: DepositView) {
    scene.remove(view.group);
    scene.remove(view.sign);
    // Current vein geometry may have been replaced since initial creation.
    if (view.cut) release(view.cut.geometry);
    releaseAll(depositResources.get(id));
    depositResources.delete(id);
    depositViews.delete(id);
  }
  function ensure(state: GameState) {
    const live = new Set(state.vehicles.map((v) => v.uid));
    for (const [uid, rig] of rigs) {
      if (!live.has(uid)) removeRig(uid, rig);
    }
    for (const v of state.vehicles) {
      // Rebuild if this id now belongs to a different kind of machine (guards against reused ids).
      const have = rigs.get(v.uid);
      if (have && rigKind.get(v.uid) !== v.defId) removeRig(v.uid, have);
      if (!rigs.has(v.uid)) {
        const built = captureResources(() => buildRig(v.defId, v.uid));
        rigs.set(v.uid, built.value);
        rigResources.set(v.uid, built.resources);
        rigKind.set(v.uid, v.defId);
      }
    }
    const dlive = new Set(state.deposits.map((d) => d.id));
    for (const [id, view] of depositViews) {
      if (!dlive.has(id)) removeDeposit(id, view);
    }
    for (const d of state.deposits) {
      // Pre-existing deposits in locked areas remain in state and saves, but
      // do not need render resources until their region is initialized.
      if (areaOf(d.x) === "river" && !valley) continue;
      if (areaOf(d.x) === "mountain" && !mountainReady) continue;
      if (!depositViews.has(d.id)) {
        const built = captureResources(() => makeDeposit(d));
        depositViews.set(d.id, built.value);
        depositResources.set(d.id, built.resources);
      }
    }
    if (state.company !== lastCompany) {
      lastCompany = state.company;
      if (companySign) {
        scene.remove(companySign);
        release(companySign.material);
      }
      if (companyTex) release(companyTex);
      companyTex = track(textTexture(state.company.toUpperCase(), "#f4efe6"));
      companySign = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: companyTex, transparent: true, depthWrite: false, fog: false })));
      companySign.position.set(ridgeX(22), 6.4, ridgeZ(54));
      companySign.scale.set(8, 3.2, 1);
      scene.add(companySign);
    }
  }

  function frameCamera(state: GameState, dt: number, follow: boolean) {
    if (!follow) {
      orbitAng += dt * 0.08;
      const r = 68 * RIDGE_SCALE;
      _desired.set(PIT.x + Math.sin(orbitAng) * r, 32 * RIDGE_SCALE, PIT.z + Math.cos(orbitAng) * 52 * RIDGE_SCALE);
      camera.position.lerp(_desired, 1 - Math.exp(-1.5 * dt));
      camera.lookAt(PIT.x, 1, PIT.z);
      return;
    }
    const v = state.vehicles[state.active];
    if (!v) return;
    // Bigger machines get the camera further back; squat/wide screens (unfolded Fold)
    // need it a bit higher so the ground right behind the machine doesn't fill the view.
    const size = Math.min(1.35, Math.max(1, DEFS[v.defId].radius / 1.8));
    const dist = CAMS[camIdx] * camZoom * size;
    const tall = camera.aspect < 0.75 ? 1 : 1.18;
    const yaw = v.yaw + orbitOffset;
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    // Follow the ground: the camera rides at the higher of the machine's and its own spot's height.
    const groundY = Math.max(heightAt(v.x, v.z), heightAt(v.x - fx * dist, v.z - fz * dist));
    _desired.set(v.x - fx * dist, groundY + 3 + dist * 0.5 * tall, v.z - fz * dist);
    // Never park the camera inside a wall or cliff: lift it over the top instead.
    for (const b of BLOCKS) {
      if (b.kind !== "wall" && b.kind !== "cliff") continue;
      if (Math.abs(_desired.x - b.x) < b.sx / 2 + 2 && Math.abs(_desired.z - b.z) < b.sz / 2 + 2) _desired.y = Math.max(_desired.y, b.sy + 3);
    }
    if (snapNext) {
      camera.position.copy(_desired);
      snapNext = false;
    } else {
      camera.position.lerp(_desired, 1 - Math.exp(-3.4 * dt));
    }
    _look.set(v.x + fx * (8 + dist * 0.35), heightAt(v.x, v.z) + 1.2, v.z + fz * (8 + dist * 0.35));
    camera.lookAt(_look);
    if (shake > 0) {
      camera.position.x += (Math.random() - 0.5) * shake;
      camera.position.y += (Math.random() - 0.5) * shake * 0.6;
      shake = Math.max(0, shake - dt * 1.4);
    }
  }

  function sync(state: GameState, dt: number, follow: boolean) {
    clock.t += dt;
    if (bound !== state) bound = state;
    ensureDistantScenery(state);
    ensure(state);
    const night = onRound(8) ? nightness(state.seconds) : 0;
    const beamOrder: { d: number; beams: THREE.SpotLight[] }[] = [];
    for (const v of state.vehicles) {
      const rig = rigs.get(v.uid);
      if (!rig) continue;
      const hauled = (state.deck ?? []).includes(v.uid);
      rig.root.position.set(v.x, hauled ? DECK_Y : bridgeDeckY(v.x, v.z) + heightAt(v.x, v.z), v.z);
      // Sit on the slope: nose up on a climb, lean on a side slope.
      rig.root.rotation.order = "YXZ";
      rig.root.rotation.y = v.yaw;
      const g = hauled ? { along: 0, side: 0 } : gradeAt(v.x, v.z, v.yaw);
      rig.root.rotation.z = Math.atan(g.side);
      if (v.defId === "dozer") {
        rig.root.rotation.x = Math.atan(g.along) + (v.busy ? Math.sin(clock.t * 11) * 0.05 : 0);
      } else {
        rig.root.rotation.x = Math.atan(g.along);
      }
      if (rig.glow) rig.glow.intensity = 55 + night * 130;
      beamOrder.push({ d: Math.hypot(v.x - camera.position.x, v.z - camera.position.z), beams: rig.beams });
      if (rig.hitch && v.defId === "lowboy") {
        const art = (v.trailerYaw ?? v.yaw) - v.yaw;
        rig.hitch.rotation.y = Math.atan2(Math.sin(art), Math.cos(art));
      }
      rig.spin += v.speed * dt * 1.7;
      for (const w of rig.wheels) w.rotation.x = rig.spin;
      if (rig.flywheel) {
        const dumped = v.busy;
        if (dumped) crushLeft = 0.9;        crushLeft = Math.max(0, crushLeft - dt);
        const rate = 1.6 + crushLeft * 7;
        rig.flywheel.rotation.x += dt * rate;
        if (rig.flyHub) rig.flyHub.rotation.x = rig.flywheel.rotation.x;
        if (rig.conveyor) {
          const raised = Math.abs(v.speed) > 0.4 ? 0.42 : -0.3;
          rig.conveyor.rotation.x += (raised - rig.conveyor.rotation.x) * (1 - Math.exp(-1.4 * dt));
        }
        if (rig.beaconMat) rig.beaconMat.emissiveIntensity = 0.15 + Math.min(1.2, crushLeft);
        if (crushLeft > 0.2 || Math.abs(v.speed) > 0.3) {
          beltTravel = (beltTravel + dt * (0.45 + crushLeft)) % 5.1;
          rig.beltCleats.forEach((cleat, i) => {
            cleat.position.z = 0.45 - ((i * 0.68 + beltTravel) % 5.1);
          });
        }
        const beltDown = !rig.conveyor || rig.conveyor.rotation.x < -0.05;
        if (crushLeft > 0.2 && beltDown && Math.abs(v.speed) < 0.8) {
          chipCool -= dt;
          if (chipCool <= 0) {
            chipCool = 0.16;
            const fx = -Math.sin(v.yaw);
            const fz = -Math.cos(v.yaw);
            const ore = state.vehicles.find((o) => o !== v && o.cargoOre)?.cargoOre ?? "iron";
            chip(ore, v.x + fx * 4.6, v.z + fz * 4.6, v.x + fx * 6.4, v.z + fz * 6.4);
          }
        }
      }
      const k = 1 - Math.exp(-8 * dt);
      if (v.manual && v.tool) {
        // Realistic controls: show exactly what the operator's sticks are doing.
        const t = v.tool;
        const kk = 1 - Math.exp(-14 * dt);
        if (rig.house) rig.house.rotation.y += (t.swing - rig.house.rotation.y) * kk;
        if (rig.boom) {
          rig.boom.rotation.x += (0.35 + t.lift * 0.9 - rig.boom.rotation.x) * kk;
          if (rig.stick) rig.stick.rotation.x += (0.9 - t.reach * 1.4 - rig.stick.rotation.x) * kk;
          // Negative tilt rotation curls the mouth up toward the cab. Positive dumps.
          if (rig.bucket) rig.bucket.rotation.x += (-t.tilt * 1.1 - rig.bucket.rotation.x) * kk;
        } else if (rig.bucket) {
          const y = rig.bucketY + t.lift * 1.7;
          rig.bucket.position.y += (y - rig.bucket.position.y) * kk;
          rig.bucket.rotation.x += (t.tilt * 0.9 - rig.bucket.rotation.x) * kk;
        }
        if (rig.blade) {
          rig.blade.position.y += (0.2 + t.lift * 0.9 - rig.blade.position.y) * kk;
          rig.blade.rotation.y += (t.tilt * 0.5 - rig.blade.rotation.y) * kk;
        }
        if (rig.bed) {
          rig.dump += (t.lift * 0.9 - rig.dump) * kk;
          rig.bed.rotation.x = rig.dump;
        }
      } else if (rig.bucket) {
        rig.bucket.position.y += (rig.bucketY - rig.bucket.position.y) * k;
        const target = v.busy ? 0.7 : 0.05;
        rig.bucket.rotation.x += (target - rig.bucket.rotation.x) * k;
      }
      if (!v.manual && rig.boom) {
        if (rig.stick) rig.stick.rotation.x += (0 - rig.stick.rotation.x) * k;
        const target = -0.35 + (v.busy ? Math.sin(clock.t * 3.2) * 0.45 : 0);
        rig.boom.rotation.x += (target - rig.boom.rotation.x) * k;
      }
      if (!v.manual && rig.house) {
        const target = v.busy ? Math.sin(clock.t * 1.5) * 0.45 : 0;
        rig.house.rotation.y += (target - rig.house.rotation.y) * k;
      }
      if (!v.manual && rig.blade) {
        const down = v.busy;
        const bob = down ? Math.sin(clock.t * 11) * 0.05 : 0;
        const targetY = (down ? 0.08 : 0.62) + bob;
        rig.blade.position.y += (targetY - rig.blade.position.y) * k;
        rig.blade.rotation.x += ((down ? 0.28 : 0) - rig.blade.rotation.x) * k;
        rig.blade.rotation.y += (0 - rig.blade.rotation.y) * k;
      }
      if (!v.manual && rig.bed) {
        const target = v.busy && DEFS[v.defId].receives ? 0.62 : 0;
        rig.dump += (target - rig.dump) * k;
        rig.bed.rotation.x = rig.dump;
      }
      if (rig.load) {
        const cap = vehicleStats(v).capacity;
        const f = cap > 0 ? v.cargo / cap : 0;
        rig.load.visible = f > 0.04;
        // Scale the visible pile in all three dimensions so a small scoop looks
        // like a small load instead of a nearly full bucket of floating rocks.
        const fill = Math.sqrt(Math.max(0, Math.min(1, f)));
        const footprint = 0.35 + 0.65 * fill;
        rig.load.scale.set(footprint, Math.max(0.12, fill), footprint);
        const material = oreMaterials[v.cargoOre ?? "iron"];
        rig.load.traverse((part) => {
          if (part instanceof THREE.Mesh) part.material = material;
        });
      }
    }
    beamOrder.sort((a, b) => a.d - b.d);
    beamOrder.forEach((item, i) => {
      const beam = i < 3 ? night * 48 : 0;
      for (const spot of item.beams) spot.intensity = beam;
    });
    for (const v of state.vehicles) {
      if (v.defId !== "dozer") continue;
      const shank = rigs.get(v.uid)?.root.getObjectByName("ripper");
      if (!shank) continue;
      shank.visible = !!state.ops?.ripper;
      shank.position.y += (0.9 - (v.ripper ?? 0) * 0.75 - shank.position.y) * 0.25;
    }
    const player = state.vehicles[state.active];
    for (const d of state.deposits) {
      const view = depositViews.get(d.id);
      if (!view) continue;
      const owned = state.claims.includes(d.claim);
      view.group.position.set(d.x, heightAt(d.x, d.z), d.z);
      const fullness = d.max > 0 ? Math.max(0, Math.min(1, d.tons / d.max)) : 0;
      view.group.visible = d.tons > 0.15 || d.regen > 0 || d.overburden > 0.2;
      if (d.kind === "vein" && view.cut) {
        const oreDug = 1 - fullness;
        const cover = d.overburden > 0.2 ? Math.min(1, d.overburden / 36) : 0;
        const dug = Math.min(1, oreDug * 0.85 + (1 - cover) * 0.45);
        view.group.position.set(d.x, heightAt(d.x, d.z), d.z);
        view.group.rotation.y = faceOf(d).yaw;
        view.group.scale.set(1, 1, 1);
        if (Math.abs(dug - view.lastDug) > 0.012) {
          const next = track(carveFace(d, dug));
          release(view.cut.geometry);
          view.cut.geometry = next;
          view.lastDug = dug;
        }
        (view.cut.material as THREE.MeshStandardMaterial).color.set(owned ? 0xffffff : 0x8d8680);
      } else {
        view.group.position.set(d.x, heightAt(d.x, d.z), d.z);
        view.group.rotation.y = 0;
        // Loose material piles must scale with actual tonnage, not fullness.
        // New piles have max === tons, so fullness is always 1 and made every
        // dump look like the same tiny pile regardless of how much was unloaded.
        // Heaped, cone or long windrow, sized from the tonnage (bulk density and angle of repose).
        // Plant inventory is already inside the hopper/stock queue, not a
        // scoopable heap. Keep its visual marker small even if several trucks
        // tip before the belt catches up; never obstruct the work area visually.
        const displayTons = d.kind === "pile" && d.id.startsWith("feed-")
          ? Math.min(d.tons, 12)
          : d.kind === "pile" ? d.tons : Math.max(4, d.tons * 0.25);
        const shape = pileShape(displayTons);
        view.group.scale.set(shape.radius, shape.height, shape.radius * shape.stretch);
        view.group.children.forEach((child) => {
          child.visible = true;
        });
      }
      // Ore meshes are static between ownership/grade changes. Avoid walking
      // the entire pile and rewriting materials on every animation frame.
      if (view.lastOwned !== owned || view.lastOre !== d.ore) {
        for (const child of view.group.children) {
          child.traverse((part) => {
            const mesh = part as THREE.Mesh;
            if (!(mesh instanceof THREE.Mesh) || !mesh.userData.ore) return;
            const piles = pileMaterials[d.ore] ?? pileMaterials.iron;
            mesh.material = mesh.userData.heap ? (owned ? piles : lockedMat) : owned ? oreMaterials[d.ore] : lockedMat;
          });
        }
        view.lastOwned = owned;
        view.lastOre = d.ore;
      }
      if (view.lease !== !owned) {
        view.lease = !owned;
        (view.sign.material as THREE.SpriteMaterial).map = owned ? view.ownedTex : view.leaseTex;
      }
      const dist = player ? Math.hypot(player.x - d.x, player.z - d.z) : 999;
      const fade = Math.min(1, Math.max(0, (dist - d.radius - 3) / 12));
      const loose = d.id.startsWith("pile-");
      // Hide signs that would be cut off at the screen edge.
      _proj.set(d.x, 3.4 + fullness * 2.4, d.z).project(camera);
      const onScreen = Math.abs(_proj.x) < 0.78 && _proj.z < 1;
      view.sign.visible = !loose && onScreen && fade > 0.04 && view.group.visible;
      view.sign.scale.set(7.2 * fade, 3.4 * fade, 1);
      view.sign.position.set(d.x, heightAt(d.x, d.z) + 3.4 + fullness * 2.4, d.z);
    }
    // Dust trails behind every moving machine (pooled; the player kicks up the most).
    state.vehicles.forEach((v, vi) => {
      const sp = Math.abs(v.speed);
      const digging = v.busy && (v.defId === "dozer" || v.defId === "excavator" || v.defId === "skid" || v.defId === "loader" || v.defId === "hloader");
      if (sp < 2.2 && !digging) return;
      const fx = -Math.sin(v.yaw);
      const fz = -Math.cos(v.yaw);
      const n = v === player ? 3 : 1;
      const back = DEFS[v.defId].radius * 1.1;
      for (let i = 0; i < n; i++) {
        const idx = (Math.floor(clock.t * 40) * 3 + vi * 5 + i) % dustCount;
        if (dustLife[idx] > 0) continue;
        dustPos[idx * 3] = v.x - fx * back * Math.sign(v.speed) + (Math.random() - 0.5) * 1.4;
        dustPos[idx * 3 + 1] = 0.3 + Math.random() * 0.3;
        dustPos[idx * 3 + 2] = v.z - fz * back * Math.sign(v.speed) + (Math.random() - 0.5) * 1.4;
        dustLife[idx] = 0.7 + Math.min(0.6, sp * 0.04);
      }
    });

    // Give active digging and scooping visible ground-contact feedback without
    // changing the mining simulation or adding work to the save data.
    state.vehicles.forEach((v, vehicleIndex) => {
      const def = DEFS[v.defId];
      if (!v.busy || (def.dig <= 0 && def.scoop <= 0)) return;
      const fx = -Math.sin(v.yaw);
      const fz = -Math.cos(v.yaw);
      for (let i = 0; i < 3; i++) {
        const idx = (Math.floor(clock.t * 48) + vehicleIndex * 11 + i * 7) % dustCount;
        if (dustLife[idx] > 0) continue;
        dustPos[idx * 3] = v.x + fx * 2.1 + (Math.random() - 0.5) * 1.8;
        dustPos[idx * 3 + 1] = 0.22 + Math.random() * 0.18;
        dustPos[idx * 3 + 2] = v.z + fz * 2.1 + (Math.random() - 0.5) * 1.8;
        dustLife[idx] = 0.42 + Math.random() * 0.2;
      }
    });
    for (let i = 0; i < dustCount; i++) {
      if (dustLife[i] <= 0) {
        dustPos[i * 3 + 1] = -10;
        continue;
      }
      dustLife[i] -= dt;
      dustPos[i * 3 + 1] += dt * 0.8;
    }
    (dustGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
    for (const c of chips) {
      if (c.life <= 0) continue;
      c.life -= dt;
      const k = 1 - Math.max(0, c.life) / 0.46;
      c.mesh.position.set(
        c.x0 + (c.x1 - c.x0) * k,
        0.35 + Math.sin(Math.min(1, k) * Math.PI) * 0.45,
        c.z0 + (c.z1 - c.z0) * k,
      );
      c.mesh.rotation.y += dt * 7;
      if (c.life <= 0) c.mesh.visible = false;
    }
    frameCamera(state, dt, follow);
    // Keep the one shadow light over whichever area the camera is in.
    const inPass = camera.position.z > 70 && camera.position.x > 40 && camera.position.x < X0 - 40;
    const onLink = camera.position.z > 70 && camera.position.x > X0 + 60 && camera.position.x < X1 - 20;
    const cx = inPass || onLink ? camera.position.x : areaOf(camera.position.x) === "mountain" ? 2000 : areaOf(camera.position.x) === "river" ? X0 : 0;
    if (sun.target.position.x !== cx) {
      sun.position.set(cx + 48, 72, 26);
      sun.target.position.set(cx, 0, 0);
      sun.target.updateMatrixWorld();
    }
    valley?.update(dt, state.wet ?? 0, !!state.washPlant);
    mountainLink.visible = mountainUnlockable(state) || mountainOpen(state);
    sluiceGroup.visible = state.sluice;
    washGroup.visible = state.washPlant;
    updateWeather(rainAt(state.market.seed, state.seconds), dt);
    applyNight(state);
    updateDrill(state);
    sky.position.set(camera.position.x, 0, camera.position.z);
    // Lower the render scale on sustained slow frames, then restore detail
    // gradually when the phone can sustain smooth animation again.
    if (!document.hidden && resolution.sample(dt)) {
      renderer.setPixelRatio(baseDpr * resolution.scale);
    }
    renderer.render(scene, camera);
  }

  let baseDpr = 1;
  function resize() {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    baseDpr = Math.min(window.devicePixelRatio || 1, w > 1400 ? 1.25 : Math.min(w, h) >= 600 ? Math.min(quality.dprCap, 1.75) : quality.dprCap);
    renderer.setPixelRatio(baseDpr * resolution.scale);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }

  resize();
  const initMs = Math.round(performance.now() - initStartedAt);

  return {
    stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, dpr: renderer.getPixelRatio(), geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, resources: disposables.size, cam: [camera.position.x, camera.position.z] as [number, number], regions: { river: valley !== null, mountain: mountainReady }, initMs }),
    sync,
    orbit(dt: number) {
      if (bound) sync(bound, dt, false);
    },
    kick(n) {
      shake = Math.min(0.6, shake + n);
    },
    snap() {
      orbitOffset = 0;
      camZoom = 1;
      camIdx = 1;
      snapNext = true;
    },
    cycleCam() {
      camIdx = (camIdx + 1) % CAMS.length;
    },
    cameraDrag(deltaX: number) {
      orbitOffset = Math.max(-Math.PI * 0.82, Math.min(Math.PI * 0.82, orbitOffset - deltaX * 0.008));
    },
    zoom(factor: number) {
      if (!Number.isFinite(factor) || factor <= 0) return;
      camZoom = Math.max(0.5, Math.min(2.1, camZoom / factor));
    },
    project(x, y, z, w, h) {
      _proj.set(x, y, z).project(camera);
      if (_proj.z > 1) return null;
      return { x: (_proj.x * 0.5 + 0.5) * w, y: (-_proj.y * 0.5 + 0.5) * h };
    },
    chip,
    blast(x: number, z: number) {
      shake = Math.min(1.2, shake + 1.1);
      const ores = ["dirt", "iron", "dirt", "copper"];
      for (let i = 0; i < chips.length; i++) {
        const a = (i / chips.length) * Math.PI * 2;
        const r = 6 + (i % 5) * 2.2;
        chip(ores[i % ores.length], x, z, x + Math.cos(a) * r, z + Math.sin(a) * r);
      }
      for (let i = 0; i < dustCount; i++) {
        dustPos[i * 3] = x + (Math.random() - 0.5) * 14;
        dustPos[i * 3 + 1] = 0.4 + Math.random() * 3;
        dustPos[i * 3 + 2] = z + (Math.random() - 0.5) * 14;
        dustLife[i] = 0.8 + Math.random() * 0.9;
      }
    },
    resize,
    dispose() {
      for (const resource of disposables) resource.dispose();
      disposables.clear();
      environmentTarget.dispose();
      renderer.dispose();
      canvas.remove();
    },
  };
}

const ROADS = [
  { w: 7 * RIDGE_SCALE, h: 34 * RIDGE_SCALE, x: ridgeX(-1), z: ridgeZ(34) },
  { w: 28 * RIDGE_SCALE, h: 12 * RIDGE_SCALE, x: ridgeX(22), z: ridgeZ(30) },
  { w: 78 * RIDGE_SCALE, h: 8 * RIDGE_SCALE, x: ridgeX(-40), z: ridgeZ(22) },
];

function textTexture(text: string, accent: string) {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 220;
  const g = c.getContext("2d");
  if (!g) {
    const tex = new THREE.CanvasTexture(c);
    return tex;
  }
  g.fillStyle = "rgba(20,18,16,0.88)";
  g.fillRect(0, 0, 512, 220);  g.strokeStyle = accent;
  g.lineWidth = 10;
  g.strokeRect(8, 8, 496, 204);
  g.fillStyle = "#f4efe6";
  g.textAlign = "center";
  g.textBaseline = "middle";
  // "NAME  LEASE" draws as the name with a small LEASE tag underneath.
  const [name, tag] = text.split(/\s{2,}/);
  let px = 64;
  g.font = `700 ${px}px sans-serif`;
  while (px > 30 && g.measureText(name).width > 460) {
    px -= 2;
    g.font = `700 ${px}px sans-serif`;
  }
  g.fillText(name, 256, tag ? 88 : 110);
  if (tag) {
    g.fillStyle = accent;
    g.font = "700 40px sans-serif";
    g.fillText(tag, 256, 160);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildSluice(
  parent: THREE.Object3D,
  pad: { x: number; z: number },
  track: <T extends { dispose: () => void }>(g: T) => T,
  box: (parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, shadow?: boolean) => THREE.Mesh,
  steel: THREE.Material,
  std: (color: number, opts?: Partial<THREE.MeshStandardMaterialParameters>) => THREE.MeshStandardMaterial,
) {
  const root = new THREE.Group();
  // Face the feed hopper toward the road and leave the eastern approach open.
  root.position.set(pad.x - 3, heightAt(pad.x - 3, pad.z), pad.z);
  root.rotation.y = -Math.PI / 2;
  const yellow = std(0xdba129, { roughness: 0.62, metalness: 0.25 });
  const lining = std(0x303d3e, { roughness: 0.9 });
  const stone = std(0x918269, { roughness: 1 });
  const blue = std(0x36748f, { roughness: 0.58, metalness: 0.22 });
  const water = std(0x509da8, { roughness: 0.24, metalness: 0.18 });

  // Skid base, hopper supports and an open, tapered feed bin.
  for (const x of [-1.72, 1.72]) {
    box(root, 0.32, 0.24, 9, x, 0.14, -0.7, steel);
    box(root, 0.24, 2.75, 0.24, x, 1.5, -3.8, steel);
    box(root, 0.24, 2.75, 0.24, x, 1.5, -1.8, steel);
    const wall = box(root, 0.16, 1.55, 2.9, x * 0.83, 2.86, -2.9, yellow);
    wall.rotation.z = -Math.sign(x) * 0.38;
    box(root, 0.22, 0.18, 3, x, 3.62, -2.9, steel);
  }
  for (const z of [-4.07, -1.73]) {
    const wall = box(root, 3.42, 1.45, 0.14, 0, 2.85, z, yellow);
    wall.rotation.x = Math.sign(z + 2.9) * 0.32;
  }
  box(root, 2.35, 0.13, 2.1, 0, 2.16, -2.9, lining);
  for (let i = 0; i < 7; i++) {
    box(root, 0.09, 0.11, 2.55, (i - 3) * 0.42, 3.38, -2.9, steel);
  }
  box(root, 1.66, 0.35, 1.2, 0, 2.03, -1.31, lining);

  // The wash deck slopes downhill from the hopper, exposing water and riffles.
  const deck = new THREE.Group();
  deck.position.set(0, 1.36, 1.55);
  deck.rotation.x = 0.15;
  root.add(deck);
  box(deck, 2.32, 0.25, 6.45, 0, 0, 0, steel);
  box(deck, 1.94, 0.08, 6.24, 0, 0.15, 0, water);
  for (const x of [-1.08, 1.08]) {
    box(deck, 0.17, 0.42, 6.45, x, 0.3, 0, yellow);
  }
  for (let i = 0; i < 10; i++) {
    box(deck, 1.92, 0.08, 0.1, 0, 0.22, -2.65 + i * 0.56, steel);
  }
  for (const x of [-1.03, 1.03]) {
    box(root, 0.22, 1.45, 0.22, x, 0.84, 0, steel);
    box(root, 0.22, 0.87, 0.22, x, 0.55, 3.6, steel);
  }

  // Pump skid and supply header across the top of the wash deck.
  box(root, 1.18, 0.16, 1.6, -2.62, 0.16, -0.5, steel);
  box(root, 0.82, 0.68, 1.12, -2.62, 0.57, -0.5, blue);
  const pipe = track(new THREE.CylinderGeometry(0.11, 0.11, 1, 10));
  const riser = new THREE.Mesh(pipe, blue);
  riser.position.set(-2.62, 1.62, -0.5);
  riser.scale.y = 1.52;
  root.add(riser);
  const header = new THREE.Mesh(pipe, blue);
  header.position.set(-0.77, 2.36, -0.5);
  header.rotation.z = Math.PI / 2;
  header.scale.y = 3.8;
  root.add(header);
  for (const x of [-0.72, 0, 0.72]) {
    box(root, 0.12, 0.34, 0.12, x, 2.18, -0.5, blue);
    box(root, 0.045, 0.35, 0.045, x, 1.88, -0.5, water);
  }

  // Catch tank and discharge chute with a small mound of spent gravel.
  box(root, 2.85, 0.11, 1.85, 0, 0.14, 5.45, lining);
  box(root, 2.76, 0.07, 1.77, 0, 0.23, 5.45, water);
  for (const x of [-1.43, 1.43]) box(root, 0.16, 0.48, 1.94, x, 0.28, 5.45, steel);
  box(root, 2.94, 0.48, 0.16, 0, 0.28, 6.38, steel);
  const chute = box(root, 1.26, 0.12, 1.84, 0.3, 0.57, 6.44, steel);
  chute.rotation.x = 0.28;
  const tailings = new THREE.Mesh(track(new THREE.DodecahedronGeometry(1, 0)), stone);
  tailings.scale.set(1.05, 0.22, 0.73);
  tailings.position.set(0.3, 0.17, 7.56);
  root.add(tailings);
  parent.add(root);
}

function buildCrusherDressing(
  root: THREE.Group,
  track: <T extends { dispose: () => void }>(g: T) => T,
  box: (parent: THREE.Object3D, w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, shadow?: boolean) => THREE.Mesh,
  steel: THREE.Material,
  orange: THREE.Material,
) {
  const rollers: THREE.Object3D[] = [];
  const rubber = track(new THREE.MeshStandardMaterial({ color: 0x252523, roughness: 0.98 }));
  const darkSteel = track(new THREE.MeshStandardMaterial({ color: 0x383b3b, roughness: 0.78, metalness: 0.25 }));
  const yellow = orange;
  const belt = track(new THREE.MeshStandardMaterial({ color: 0x252729, roughness: 0.92 }));
  const glass = track(new THREE.MeshStandardMaterial({ color: 0x526b70, roughness: 0.32, metalness: 0.15 }));

  for (const x of [-1.55, 1.55]) {
    box(root, 0.62, 0.62, 5.2, x, 0.48, 0.25, rubber);
    box(root, 0.67, 0.12, 4.35, x, 0.78, 0.25, darkSteel);
    for (let i = 0; i < 5; i++) {
      const g = new THREE.Group();
      g.position.set(x, 0.43, -1.55 + i * 0.9);
      const roller = new THREE.Mesh(track(new THREE.CylinderGeometry(0.22, 0.22, 0.16, 10)), steel);
      roller.rotation.z = Math.PI / 2;
      roller.castShadow = true;
      g.add(roller);
      root.add(g);
      rollers.push(g);
    }
  }
  box(root, 3.5, 0.38, 4.7, 0, 1.02, 0.2, darkSteel);
  box(root, 2.25, 0.82, 1.8, 0.2, 1.62, 1.12, yellow);
  box(root, 1.85, 0.48, 1.45, 0.2, 2.18, 1.12, darkSteel);
  box(root, 1.42, 0.34, 0.08, 0.2, 2.18, 0.36, glass, false);
  // Engine cover and service details.
  box(root, 1.55, 1.1, 1.45, -1.02, 1.8, 1.25, yellow);
  box(root, 1.18, 0.12, 1.1, -1.02, 2.38, 1.25, darkSteel);
  for (let i = 0; i < 4; i++) box(root, 0.06, 0.5, 0.72, -1.64 + i * 0.22, 1.78, 1.25, darkSteel, false);
  // Feed hopper: broad rim, sloped sides and deep dark throat.
  box(root, 2.45, 0.18, 2.1, 0.2, 2.88, -1.25, steel);
  box(root, 2.05, 0.16, 1.72, 0.2, 2.7, -1.25, darkSteel);
  const hopperSideA = box(root, 0.16, 0.78, 1.9, -0.93, 2.48, -1.25, yellow);
  hopperSideA.rotation.z = -0.22;
  const hopperSideB = box(root, 0.16, 0.78, 1.9, 1.33, 2.48, -1.25, yellow);
  hopperSideB.rotation.z = 0.22;
  box(root, 2.2, 0.68, 0.16, 0.2, 2.43, -2.18, yellow);
  // Jaw chamber and guarded side panels.
  box(root, 2.05, 1.7, 1.45, 0.2, 1.95, -0.12, yellow);
  box(root, 1.42, 1.25, 0.12, 0.2, 1.92, -0.9, darkSteel);
  box(root, 0.16, 1.0, 0.18, -0.45, 1.9, -0.98, steel);
  box(root, 0.16, 1.0, 0.18, 0.85, 1.9, -0.98, steel);
  // Exposed drive flywheel makes the crusher read as working plant, not a static prop.
  const flywheel = new THREE.Mesh(track(new THREE.CylinderGeometry(0.56, 0.56, 0.16, 20)), darkSteel);
  flywheel.rotation.z = Math.PI / 2;
  flywheel.position.set(1.36, 1.95, -0.1);
  flywheel.castShadow = true;
  root.add(flywheel);
  const flywheelHub = new THREE.Mesh(track(new THREE.CylinderGeometry(0.16, 0.16, 0.2, 12)), steel);
  flywheelHub.rotation.z = Math.PI / 2;
  flywheelHub.position.copy(flywheel.position);
  root.add(flywheelHub);
  // Amber beacon pulses slowly while the flywheel turns.
  const beaconMat = new THREE.MeshStandardMaterial({ color: 0xffa21a, emissive: 0xff7a00, emissiveIntensity: 0.4, roughness: 0.35 });
  track(beaconMat);
  const beacon = new THREE.Mesh(track(new THREE.CylinderGeometry(0.15, 0.18, 0.22, 10)), beaconMat);
  beacon.position.set(-1.02, 2.52, 1.25);
  root.add(beacon);
  const conveyor = new THREE.Group();
  conveyor.position.set(0.25, 1.15, -0.7);
  conveyor.rotation.x = -0.3;
  box(conveyor, 1.35, 0.18, 5.6, 0, 0.7, -2.25, darkSteel);
  box(conveyor, 1.04, 0.06, 5.25, 0, 0.82, -2.25, belt, false);
  box(conveyor, 0.1, 0.28, 5.3, -0.62, 0.84, -2.25, yellow);
  box(conveyor, 0.1, 0.28, 5.3, 0.62, 0.84, -2.25, yellow);
  // Cleats ride up the belt and off the raised tip.
  const beltCleats: THREE.Mesh[] = [];
  for (let i = 0; i < 8; i++) {
    const cleat = box(conveyor, 0.92, 0.045, 0.07, 0, 0.87, -4.65 + i * 0.68, steel, false);
    beltCleats.push(cleat);
  }
  root.add(conveyor);
  // Hydraulic support, access ladder and operator/service platform.
  const supportA = box(root, 0.13, 1.4, 0.13, -0.5, 1.1, -2.5, steel);
  supportA.rotation.x = -0.22;
  const supportB = box(root, 0.13, 1.4, 0.13, 0.75, 1.1, -2.5, steel);
  supportB.rotation.x = -0.22;
  box(root, 1.7, 0.1, 0.75, 0.2, 2.15, 0.95, steel);
  box(root, 0.08, 0.55, 0.08, -0.6, 2.45, 0.95, steel);
  box(root, 0.08, 0.55, 0.08, 1.0, 2.45, 0.95, steel);
  box(root, 1.55, 0.08, 0.08, 0.2, 2.7, 0.95, steel, false);
  // A short feed chute and discharge pile anchor the machine to the site.
  const feed = box(root, 1.5, 0.16, 1.25, 0.2, 1.25, -1.5, steel);
  feed.rotation.x = -0.18;
  root.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return { rollers, flywheel, flyHub: flywheelHub, beltCleats, beaconMat, conveyor };
}

function buildFence(scene: THREE.Scene, track: <T extends { dispose: () => void }>(g: T) => T, std: (color: number, opts?: Partial<THREE.MeshStandardMaterialParameters>) => THREE.MeshStandardMaterial, B: { minX: number; maxX: number; minZ: number; maxZ: number } = BOUNDS) {
  const geo = track(new THREE.BoxGeometry(0.18, 1.3, 0.18));
  const mat = std(0x6a5b48, { roughness: 0.9 });
  const posts: THREE.Matrix4[] = [];
  const step = 10;
  const m = new THREE.Matrix4();
  for (let x = B.minX; x <= B.maxX; x += step) {
    posts.push(m.clone().setPosition(x, 0.65, B.minZ));
    posts.push(m.clone().setPosition(x, 0.65, B.maxZ));
  }
  for (let z = B.minZ + step; z < B.maxZ; z += step) {
    posts.push(m.clone().setPosition(B.minX, 0.65, z));
    posts.push(m.clone().setPosition(B.maxX, 0.65, z));
  }
  const mesh = new THREE.InstancedMesh(geo, mat, posts.length);
  posts.forEach((p, i) => mesh.setMatrixAt(i, p));
  mesh.instanceMatrix.needsUpdate = true;
  scene.add(mesh);
}
