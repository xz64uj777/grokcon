import type { OreId, UpgradeKind, VehicleId } from "@/game/types";
import { MILL, MOUNTAIN_BOUNDS, MOUNTAIN_CLAIM, MOUNTAIN_CLAIM_PRICE, X1, switchbackBlocks } from "@/game/mountain";
import { BRIDGE, RIVER, RIVER_BOUNDS, RIVER_SPAWNS, WASH_PLANT, WEST_BARGE, X0, areaOf } from "@/game/river";

export const HIRE_COST = 800;
/** Share of a hired operator's sale that lands in the company box. The crew keeps the rest. */
export const CREW_KEEP = 0.85;
export const START_CASH = 350;

/** Uniform Ridge-only spacing. Origin is the north yard so the pit grows south,
 *  west, and east, and the fence stays south of the shared haul road. */
export const RIDGE_SCALE = 1.5;
export const RIDGE_OX = 0;
export const RIDGE_OZ = 50;

export function ridgeX(x: number) {
  return RIDGE_OX + (x - RIDGE_OX) * RIDGE_SCALE;
}

export function ridgeZ(z: number) {
  return RIDGE_OZ + (z - RIDGE_OZ) * RIDGE_SCALE;
}

/** Map-range checks that should stay the same relative size on the spaced Ridge layout. */
export function ridgeRange(x: number, meters: number) {
  return areaOf(x) === "ridge" ? meters * RIDGE_SCALE : meters;
}

/** Convert a world distance into the compact Ridge layout's meters for job scoring. */
export function layoutDist(x: number, meters: number) {
  return areaOf(x) === "ridge" ? meters / RIDGE_SCALE : meters;
}

export const BOUNDS = { minX: ridgeX(-96), maxX: ridgeX(96), minZ: ridgeZ(-72), maxZ: ridgeZ(68) };
export const GATE = { x: ridgeX(-8), z: ridgeZ(20) };
export const PIT = { x: ridgeX(-6), z: ridgeZ(-22), rx: 46 * RIDGE_SCALE, rz: 32 * RIDGE_SCALE };

/** Play area for whichever side of the world (ridge or valley) a point is in. */
export function boundsFor(x: number) {
  const a = areaOf(x);
  return a === "mountain" ? MOUNTAIN_BOUNDS : a === "river" ? RIVER_BOUNDS : BOUNDS;
}

export function inPit(x: number, z: number) {
  return x > ridgeX(-52) && x < ridgeX(40) && z > ridgeZ(-52) && z < ridgeZ(5);
}

export type BlockKind = "wall" | "building" | "rock" | "water" | "cliff";

export type Block = {
  id: string;
  x: number;
  z: number;
  sx: number;
  sy: number;
  sz: number;
  kind: BlockKind;
};

export const BLOCKS: Block[] = [
  { id: "wall-n", x: ridgeX(-6), z: ridgeZ(-56), sx: 96 * RIDGE_SCALE, sy: 10, sz: 8 * RIDGE_SCALE, kind: "wall" },
  { id: "wall-w", x: ridgeX(-56), z: ridgeZ(-24), sx: 8 * RIDGE_SCALE, sy: 9, sz: 58 * RIDGE_SCALE, kind: "wall" },
  { id: "wall-e", x: ridgeX(44), z: ridgeZ(-24), sx: 8 * RIDGE_SCALE, sy: 9, sz: 58 * RIDGE_SCALE, kind: "wall" },
  { id: "wall-sw", x: ridgeX(-40), z: ridgeZ(8), sx: 30 * RIDGE_SCALE, sy: 7, sz: 7 * RIDGE_SCALE, kind: "wall" },
  { id: "wall-se", x: ridgeX(26), z: ridgeZ(8), sx: 32 * RIDGE_SCALE, sy: 7, sz: 7 * RIDGE_SCALE, kind: "wall" },
  { id: "office", x: ridgeX(22), z: ridgeZ(54), sx: 14, sy: 4.2, sz: 7, kind: "building" },
  { id: "garage", x: ridgeX(-22), z: ridgeZ(54), sx: 18, sy: 5, sz: 8, kind: "building" },
  { id: "rock-1", x: ridgeX(28), z: ridgeZ(-16), sx: 5, sy: 2.8, sz: 4, kind: "rock" },
  { id: "rock-2", x: ridgeX(-42), z: ridgeZ(-8), sx: 5, sy: 2.4, sz: 4, kind: "rock" },
  { id: "rock-3", x: ridgeX(-28), z: ridgeZ(-44), sx: 4, sy: 2.2, sz: 4, kind: "rock" },
  // ---- River Valley (x around X0) ----
  // The river: water you can't drive into, split by the bridge.
  { id: "river-s", x: RIVER.x, z: (RIVER.minZ + BRIDGE.z - BRIDGE.halfWidth) / 2, sx: RIVER.halfWidth * 2, sy: 0.4, sz: BRIDGE.z - BRIDGE.halfWidth - RIVER.minZ, kind: "water" },
  { id: "river-n", x: RIVER.x, z: (RIVER.maxZ + BRIDGE.z + BRIDGE.halfWidth) / 2, sx: RIVER.halfWidth * 2, sy: 0.4, sz: RIVER.maxZ - BRIDGE.z - BRIDGE.halfWidth, kind: "water" },
  // Valley wall on the west side, with the quarry cut into it.
  { id: "cliff-nw", x: X0 - 84, z: (4 + RIVER_BOUNDS.maxZ) / 2, sx: 10, sy: 14, sz: RIVER_BOUNDS.maxZ - 4, kind: "cliff" },
  { id: "cliff-sw", x: X0 - 84, z: (RIVER_BOUNDS.minZ - 18) / 2, sx: 10, sy: 14, sz: -18 - RIVER_BOUNDS.minZ, kind: "cliff" },
  { id: "rim-wall", x: X0 + 88, z: -22, sx: 6, sy: 10, sz: 22, kind: "cliff" },
  { id: "camp-shed", x: X0 + 70, z: 60, sx: 14, sy: 4.5, sz: 7, kind: "building" },
  { id: "v-rock-1", x: X0 - 48, z: -58, sx: 4, sy: 2.4, sz: 4, kind: "rock" },
  { id: "v-rock-2", x: X0 + 58, z: -58, sx: 5, sy: 2.6, sz: 4, kind: "rock" },
  // ---- High mountain (x around X1): switchback bench walls, camp hut ----
  ...switchbackBlocks(),
  { id: "m-hut", x: X1 - 66, z: 58, sx: 12, sy: 4, sz: 6, kind: "building" },
];

export const PADS = [
  { id: "crusher", name: "Crusher", x: ridgeX(32), z: ridgeZ(30), r: 15, kind: "crusher" as const },
  { id: "reclaim", name: "Reclaim", x: ridgeX(44), z: ridgeZ(46), r: 8, kind: "reclaim" as const },
  { id: "sluice", name: "Sluice", x: ridgeX(-72), z: ridgeZ(50), r: 10, kind: "sluice" as const },
  { id: "loadout", name: "Rail loadout", x: X0 + 108, z: 30, r: 9, kind: "loadout" as const },
  { id: WEST_BARGE.id, name: WEST_BARGE.name, x: WEST_BARGE.x, z: WEST_BARGE.z, r: WEST_BARGE.r, kind: "barge" as const },
  { id: "mill", name: "Summit mill", x: MILL.x, z: MILL.z, r: MILL.r, kind: "mill" as const },
  { id: "wash", name: "Wash plant", x: WASH_PLANT.x, z: WASH_PLANT.z, r: WASH_PLANT.r, kind: "wash" as const },
];

export { RIVER_SPAWNS };

export const SPAWNS = [
  { x: ridgeX(0), z: ridgeZ(44) },
  { x: ridgeX(-8), z: ridgeZ(40) },
  { x: ridgeX(12), z: ridgeZ(42) },
  { x: ridgeX(6), z: ridgeZ(50) },
  { x: ridgeX(-6), z: ridgeZ(50) },
  { x: ridgeX(18), z: ridgeZ(40) },
  { x: ridgeX(-32), z: ridgeZ(42) },
];

export const ORES: Record<
  OreId,
  { name: string; crusher: number; reclaim: number; sluice: number; wash: number; color: number }
> = {
  dirt: { name: "Dirt", crusher: 22, reclaim: 52, sluice: 80, wash: 80, color: 0x8d7044 },
  iron: { name: "Iron", crusher: 74, reclaim: 28, sluice: 74, wash: 0, color: 0xa85a3e },
  copper: { name: "Copper", crusher: 160, reclaim: 55, sluice: 190, wash: 0, color: 0x2f8f78 },
  gold: { name: "Gold gravel", crusher: 140, reclaim: 48, sluice: 300, wash: 300, color: 0xd4a84a },
  // River silver: worth little as plain rock, a lot once it's washed.
  silver: { name: "River silver", crusher: 60, reclaim: 20, sluice: 60, wash: 420, color: 0xb9c3c9 },
};

export const BASE_DEPOSITS = [
  {
    id: "starter",
    kind: "pile" as const,
    ore: "iron" as const,
    tons: 40,
    max: 40,
    x: ridgeX(-18),
    z: ridgeZ(20),
    regen: 1.15,
    claim: 1,
    radius: 6.5,
    sign: "IRON PILE",
    purity: 0.85,
    overburden: 0,
    grade: 0.85,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "dirt",
    kind: "vein" as const,
    ore: "dirt" as const,
    tons: 520,
    max: 520,
    x: ridgeX(16),
    z: ridgeZ(36),
    regen: 2.2,
    claim: 1,
    radius: 8,
    sign: "OVERBURDEN",
    purity: 1,
    overburden: 0,
    grade: 1,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "iron",
    kind: "vein" as const,
    ore: "iron" as const,
    tons: 480,
    max: 480,
    x: ridgeX(11),
    z: ridgeZ(-13),
    regen: 1.35,
    claim: 1,
    radius: 8.5,
    sign: "IRON FACE",
    purity: 1,
    overburden: 24,
    grade: 0.92,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "copper",
    kind: "vein" as const,
    ore: "copper" as const,
    tons: 280,
    max: 280,
    x: ridgeX(-34),
    z: ridgeZ(-24),
    regen: 0.55,
    claim: 2,
    radius: 8,
    sign: "COPPER BENCH",
    purity: 1,
    overburden: 30,
    grade: 0.86,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "gold",
    kind: "vein" as const,
    ore: "gold" as const,
    tons: 170,
    max: 170,
    x: ridgeX(-80),
    z: ridgeZ(16),
    regen: 0.34,
    claim: 3,
    radius: 7.5,
    sign: "GOLD GRAVEL FACE",
    purity: 1,
    overburden: 12,
    grade: 0.8,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "deep-iron",
    kind: "vein" as const,
    ore: "iron" as const,
    tons: 980,
    max: 980,
    x: ridgeX(-8),
    z: ridgeZ(-40),
    regen: 2.5,
    claim: 4,
    radius: 9,
    sign: "DEEP IRON",
    purity: 1,
    overburden: 40,
    grade: 0.95,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "deep-copper",
    kind: "vein" as const,
    ore: "copper" as const,
    tons: 420,
    max: 420,
    x: ridgeX(18),
    z: ridgeZ(-36),
    regen: 0.9,
    claim: 4,
    radius: 8,
    sign: "DEEP COPPER",
    purity: 1,
    overburden: 40,
    grade: 0.9,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  // ---- River Valley ----
  {
    id: "silver-bar",
    kind: "vein" as const,
    ore: "silver" as const,
    tons: 320,
    max: 320,
    x: X0 - 22,
    z: -26,
    regen: 0.6,
    claim: 5,
    radius: 8,
    sign: "RIVER BARS",
    purity: 1,
    overburden: 10,
    grade: 0.9,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "silver-north",
    kind: "vein" as const,
    ore: "silver" as const,
    tons: 240,
    max: 240,
    x: X0 - 22,
    z: 40,
    regen: 0.45,
    claim: 5,
    radius: 7.5,
    sign: "RIVER BARS N",
    purity: 1,
    overburden: 8,
    grade: 0.86,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "bar-gold",
    kind: "vein" as const,
    ore: "gold" as const,
    tons: 160,
    max: 160,
    x: X0 + 22,
    z: -46,
    regen: 0.35,
    claim: 5,
    radius: 7,
    sign: "RIVER BARS · GOLD",
    purity: 1,
    overburden: 6,
    grade: 0.82,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "quarry",
    kind: "vein" as const,
    ore: "copper" as const,
    tons: 620,
    max: 620,
    x: X0 - 72,
    z: 0,
    regen: 1.1,
    claim: 6,
    radius: 9,
    sign: "VALLEY QUARRY",
    purity: 1,
    overburden: 34,
    grade: 0.9,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "east-rim",
    kind: "vein" as const,
    ore: "copper" as const,
    tons: 740,
    max: 740,
    x: X0 + 74,
    z: -22,
    regen: 0.85,
    claim: 7,
    radius: 8,
    sign: "EAST RIM",
    purity: 1,
    overburden: 36,
    grade: 0.92,
    stress: 0,
    bench: 1,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "summit-gold",
    kind: "vein" as const,
    ore: "gold" as const,
    tons: 520,
    max: 520,
    x: X1 - 64,
    z: -76,
    regen: 0.7,
    claim: 8,
    radius: 8,
    sign: "SUMMIT GOLD",
    purity: 1,
    overburden: 30,
    grade: 0.97,
    stress: 0,
    bench: 3,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "ice-copper",
    kind: "vein" as const,
    ore: "copper" as const,
    tons: 900,
    max: 900,
    x: X1 + 25,
    z: -78,
    regen: 0.7,
    claim: 8,
    radius: 8,
    sign: "ICE COPPER",
    purity: 1,
    overburden: 40,
    grade: 0.95,
    stress: 0,
    bench: 3,
    benchProgress: 0,
    hard: true,
    tested: false,
    lastBlastDay: -1,
  },
  {
    id: "scree-iron",
    kind: "vein" as const,
    ore: "iron" as const,
    tons: 700,
    max: 700,
    x: X1 + 52,
    z: -8,
    regen: 0.7,
    claim: 8,
    radius: 8,
    sign: "SCREE IRON",
    purity: 1,
    overburden: 20,
    grade: 0.94,
    stress: 0,
    bench: 2,
    benchProgress: 0,
    hard: false,
    tested: false,
    lastBlastDay: -1,
  },
];

export type VehicleDef = {
  id: VehicleId;
  name: string;
  blurb: string;
  price: number;
  capacity: number;
  maxSpeed: number;
  accel: number;
  turn: number;
  dig: number;
  scoop: number;
  push: number;
  range: number;
  radius: number;
  receives: boolean;
  upgradeScale: number;
  bodyLabel: string;
};

export const VEHICLE_ORDER: VehicleId[] = [
  "pickup",
  "crusher",
  "skid",
  "dozer",
  "loader",
  "hloader",
  "truck",
  "excavator",
  "heavy",
  "light",
];

export const DEFS: Record<VehicleId, VehicleDef> = {
  pickup: {
    id: "pickup",
    name: "Claim truck",
    blurb: "Your first bed. Scoops piles and sells them. Cannot cut a face.",
    price: 0,
    capacity: 2,
    maxSpeed: 18,
    accel: 14,
    turn: 2.35,
    dig: 0,
    scoop: 1.15,
    push: 0,
    range: 7,
    radius: 1.7,
    receives: false,
    upgradeScale: 1,
    bodyLabel: "Bed",
  },
  skid: {
    id: "skid",
    name: "Skid steer",
    blurb: "Cuts veins and scoops. Up to three. Each one costs more.",
    price: 2200,
    capacity: 2.4,
    maxSpeed: 12,
    accel: 11,
    turn: 2.7,
    dig: 1.7,
    scoop: 1.3,
    push: 0,
    range: 7.5,
    radius: 1.55,
    receives: false,
    upgradeScale: 1.15,
    bodyLabel: "Bucket",
  },
  dozer: {
    id: "dozer",
    name: "Bulldozer",
    blurb: "Pushes a face into a pile for the haulers. No bed of its own. Up to two. The second costs more.",
    price: 12500,
    capacity: 0,
    maxSpeed: 10,
    accel: 8,
    turn: 1.55,
    dig: 0,
    scoop: 0,
    push: 3.4,
    range: 9,
    radius: 2.15,
    receives: false,
    upgradeScale: 1.45,
    bodyLabel: "Blade",
  },
  loader: {
    id: "loader",
    name: "Payloader",
    blurb: "Big bucket. Fills dump trucks and the heavy haul, or hauls a pile itself. Up to four. Each one costs more.",
    price: 28000,
    capacity: 8,
    maxSpeed: 13,
    accel: 9,
    turn: 1.7,
    dig: 0,
    scoop: 4.6,
    push: 0,
    range: 8,
    radius: 2.25,
    receives: false,
    upgradeScale: 1.8,
    bodyLabel: "Bucket",
  },
  hloader: {
    id: "hloader",
    name: "Heavy loader",
    blurb: "Sixteen-ton bucket. Built to fill the heavy haul in fewer passes, and it loads a dump truck too. Up to two. The second costs more. Rides the lowboy alone.",
    price: 88000,
    capacity: 16,
    maxSpeed: 11,
    accel: 7,
    turn: 1.35,
    dig: 0,
    scoop: 8.8,
    push: 0,
    range: 10,
    radius: 2.7,
    receives: false,
    upgradeScale: 2.3,
    bodyLabel: "Bucket",
  },
  excavator: {
    id: "excavator",
    name: "Excavator",
    blurb: "Production digger. Park it on a face and fill the truck beside it. Up to two. The second costs more.",
    price: 64000,
    capacity: 3.2,
    maxSpeed: 6.5,
    accel: 5,
    turn: 1.45,
    dig: 5.6,
    scoop: 0,
    push: 0,
    range: 10,
    radius: 2.3,
    receives: false,
    upgradeScale: 2.15,
    bodyLabel: "Bucket",
  },
  truck: {
    id: "truck",
    name: "Dump truck",
    blurb: "Hauls what the payloader and excavator dig. Up to three. Each one costs more.",
    price: 42000,
    capacity: 22,
    maxSpeed: 16,
    accel: 8,
    turn: 1.25,
    dig: 0,
    scoop: 0,
    push: 0,
    range: 8,
    radius: 2.55,
    receives: true,
    upgradeScale: 1.85,
    bodyLabel: "Bed",
  },
  heavy: {
    id: "heavy",
    name: "Heavy haul",
    blurb: "Forty tons a trip, on one bank. Up to two. The second costs more. In the valley it sells at the west barge.",
    price: 125000,
    capacity: 40,
    maxSpeed: 13,
    accel: 6.5,
    turn: 1.05,
    dig: 0,
    scoop: 0,
    push: 0,
    range: 9,
    radius: 3.05,
    receives: true,
    upgradeScale: 2.5,
    bodyLabel: "Bed",
  },
  lowboy: {
    id: "lowboy",
    name: "Lowboy",
    blurb: "Company trailer. Drive it up the north road with one or two machines on the deck. The office jump is the paid shortcut.",
    price: 0,
    capacity: 0,
    maxSpeed: 16,
    accel: 6,
    turn: 1.15,
    dig: 0,
    scoop: 0,
    push: 0,
    range: 8,
    radius: 3.4,
    receives: false,
    upgradeScale: 1,
    bodyLabel: "Deck",
  },
  crusher: {
    id: "crusher",
    name: "Track crusher",
    blurb: "Already yours. Drive the tracks up to the dig. Trucks dump into the hopper beside it.",
    price: 0,
    capacity: 0,
    maxSpeed: 7,
    accel: 3.4,
    turn: 1.05,
    dig: 0,
    scoop: 0,
    push: 0,
    range: 8,
    radius: 3.8,
    receives: false,
    upgradeScale: 1.4,
    bodyLabel: "Jaw",
  },
  light: {
    id: "light",
    name: "Light plant",
    blurb: "Tow it to a face and park it. The lamp bank comes on at night. Up to four. Each one costs more.",
    price: 3200,
    capacity: 0,
    maxSpeed: 9,
    accel: 7,
    turn: 1.7,
    dig: 0,
    scoop: 0,
    push: 0,
    range: 4,
    radius: 1.6,
    receives: false,
    upgradeScale: 1,
    bodyLabel: "Mast",
  },
};

export const SLUICE = {
  id: "sluice",
  name: "Sluice plant",
  price: 18000,
  blurb: "Shaker and trough on the west road. Gold gravel pays out here.",
};

export const CLAIMS = [
  {
    id: 1,
    name: "South yard",
    price: 0,
    blurb: "Iron pile, overburden, and the main iron face inside the gate.",
  },
  {
    id: 2,
    name: "Copper bench",
    price: 9000,
    blurb: "West bench inside the pit. Copper pays more than iron at the crusher.",
  },
  {
    id: 3,
    name: "Gold creek",
    price: 24000,
    blurb: "Gravel bar west of the walls. Run it through the sluice.",
  },
  {
    id: 4,
    name: "Deep bench",
    price: 90000,
    blurb: "Bottom of the ridge. Heavy iron and copper for a full crew.",
  },
  {
    id: 5,
    name: "River bars",
    price: 0,
    blurb: "Silver and gold gravel bars along the river. Comes with River Valley.",
  },
  {
    id: 6,
    name: "Valley quarry",
    price: 30000,
    blurb: "Hard copper in the west wall. Sell it at the west barge, or cross with a dump truck for the better rail price.",
  },
  {
    id: 7,
    name: "East rim",
    price: 80000,
    blurb: "Hard copper on the east bank, past the wash plant. Blast it or strip it, then sell at the rail. The load stays on this side of the river.",
  },
  {
    id: MOUNTAIN_CLAIM,
    name: "High mountain",
    price: MOUNTAIN_CLAIM_PRICE,
    blurb: "Rich gold and copper at the summit, iron on the scree. Cold, steep switchbacks; sell at the Summit mill by camp. Shows in Ground after the Valley quarry or East rim.",
  },
];

export const TIERS = [
  { name: "Prospector", at: 0 },
  { name: "Claim hand", at: 2500 },
  { name: "Pit contractor", at: 20000 },
  { name: "Crew boss", at: 75000 },
  { name: "Plant operator", at: 200000 },
  { name: "Ridge Ore Co.", at: 600000 },
  { name: "Ridge Holdings", at: 1500000 },
];

const UPGRADE_COSTS: Record<UpgradeKind, number[]> = {
  engine: [700, 1900, 4800],
  body: [800, 2200, 5600],
  hydro: [650, 1700, 4200],
};

export function formatMoney(n: number) {
  const v = Math.round(n);
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  return `${sign}$${abs.toLocaleString("en-US")}`;
}

/** World distances are metres. Players see feet, or miles once it is a haul. */
export function usDist(meters: number) {
  const ft = Math.max(0, meters) * 3.2808399;
  if (ft >= 1500) {
    const mi = ft / 5280;
    return `${mi >= 10 ? Math.round(mi) : mi.toFixed(1)} mi`;
  }
  return `${Math.round(ft)} ft`;
}

export function tierInfo(lifetime: number) {
  let idx = 0;
  for (let i = 0; i < TIERS.length; i++) {
    if (lifetime >= TIERS[i].at) idx = i;
  }
  const cur = TIERS[idx];
  const next = TIERS[idx + 1] ?? null;
  const progress = next ? (lifetime - cur.at) / (next.at - cur.at) : 1;
  return { name: cur.name, next: next?.name ?? null, progress: Math.max(0, Math.min(1, progress)), nextAt: next?.at ?? null };
}

export function upgradeCost(defId: VehicleId, kind: UpgradeKind, level: number) {
  if (level >= 3) return null;
  return Math.round(UPGRADE_COSTS[kind][level] * DEFS[defId].upgradeScale);
}

export function isVehicleId(id: string): id is VehicleId {
  return Object.prototype.hasOwnProperty.call(DEFS, id);
}

export function isOreId(id: string): id is OreId {
  return id === "dirt" || id === "iron" || id === "copper" || id === "gold" || id === "silver";
}
