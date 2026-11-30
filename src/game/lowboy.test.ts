import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ridgeZ } from "@/game/catalog";
import { blockRoadGate, deckFit, deckSpots, hillBlocksRoad, inDropYard, passPeaks, onHaulRoad, onMountainRoad, areaIn, spotsUsed, stepHitch, MOUNTAIN_GATE_X, MOUNTAIN_LINK, MOUNTAIN_ROAD } from "./lowboy.ts";
import { RIVER, X0 } from "./river.ts";
import { X1 } from "./mountain.ts";
import { ensureLowboy, freshGame, step, toggleCrew } from "./sim.ts";

describe("lowboy deck space", () => {
  it("gives small machines one spot and big machines the whole deck", () => {
    assert.equal(deckSpots("skid"), 1);
    assert.equal(deckSpots("pickup"), 1);
    assert.equal(deckSpots("dozer"), 2);
    assert.equal(deckSpots("loader"), 2);
    assert.equal(deckSpots("truck"), 3);
    assert.equal(deckSpots("excavator"), 3);
    assert.equal(deckSpots("heavy"), 3);
    assert.equal(deckSpots("hloader"), 3);
    assert.equal(deckSpots("crusher"), null);
    assert.equal(deckSpots("lowboy"), null);
  });

  it("fits two small machines, or a dozer and a skid, and nothing beside a heavy haul", () => {
    assert.equal(deckFit([], "skid"), "");
    assert.equal(deckFit(["skid"], "pickup"), "");
    assert.equal(deckFit(["skid"], "dozer"), "");
    assert.equal(deckFit(["dozer"], "loader"), "Not enough deck left for that machine.");
    assert.equal(deckFit(["heavy"], "skid"), "Not enough deck left for that machine.");
    assert.equal(deckFit(["hloader"], "skid"), "Not enough deck left for that machine.");
    assert.equal(deckFit(["skid", "pickup"], "skid"), "The deck already has two machines.");
    assert.equal(deckFit([], "crusher"), "That machine does not fit on the lowboy.");
    assert.equal(spotsUsed(["skid", "dozer"]), 3);
  });
});

describe("north road", () => {
  it("is north of both yards and does not cross the river", () => {
    assert.equal(onHaulRoad(400, 96), true);
    assert.equal(onHaulRoad(0, 40), false);
    assert.equal(onHaulRoad(1000, 8), false);
    assert.equal(inDropYard(-8, 44), true);
    assert.equal(inDropYard(400, 96), false);
  });

  it("treats a hill sitting on the marked gravel as blocking it", () => {
    assert.equal(hillBlocksRoad(80, 140, 70, 50), true);
    assert.equal(hillBlocksRoad(0, 150, 40, 50), true);
    assert.equal(hillBlocksRoad(400, 200, 40, 30), false);
    assert.equal(hillBlocksRoad(40, 20, 20, 20), false);
  });

  it("puts mountains on both sides of the gravel and keeps the gravel clear", () => {
    const peaks = passPeaks();
    assert.ok(peaks.some((p) => p.z > 108));
    assert.ok(peaks.some((p) => p.z < 86));
    assert.ok(peaks.length > 20);
    for (const p of peaks) assert.equal(hillBlocksRoad(p.x, p.z, p.r * 0.85, p.r * 0.85), false);
    const river = peaks.filter((p) => Math.abs(p.x - RIVER.x) < p.r + RIVER.halfWidth + 8 && p.z < RIVER.maxZ && p.z > RIVER.minZ);
    assert.equal(river.length, 0, "a pass mountain is sitting in the river");
  });

  it("stops every machine but the lowboy at the gate", () => {
    assert.equal(blockRoadGate("pickup", 0, ridgeZ(70)), true);
    assert.equal(blockRoadGate("truck", 400, 96), true);
    assert.equal(blockRoadGate("lowboy", 400, 96), false);
    assert.equal(blockRoadGate("pickup", 0, ridgeZ(50)), false);
    assert.equal(blockRoadGate("skid", 1600, 96), false);
    assert.equal(blockRoadGate("pickup", X0 + 90, 96), true);
    assert.equal(blockRoadGate("lowboy", 1600, 96), false);
  });

  it("continues east to the mountain quarry once you are on that gravel", () => {
    assert.equal(onMountainRoad(X0 + 90, 96), true);
    assert.equal(onMountainRoad(1600, 96), true);
    assert.equal(onMountainRoad(X1 - 40, 80), true);
    assert.equal(onHaulRoad(1600, 96), true);
    assert.equal(onMountainRoad(X0 + 40, 44), false);
    assert.equal(areaIn(1200, 96), "river");
    assert.equal(areaIn(1600, 96), "mountain");
    assert.equal(areaIn(X1 - 40, 55), "mountain");
  });

  it("leaves a gap at the summit gate instead of a mountain on the gravel", () => {
    const roadZ = (MOUNTAIN_ROAD.minZ + MOUNTAIN_ROAD.maxZ) / 2;
    const peaks = [
      { x: MOUNTAIN_GATE_X - 6, z: roadZ + 40, r: 16 },
      { x: MOUNTAIN_GATE_X + 14, z: roadZ - 42, r: 18 },
      { x: MOUNTAIN_ROAD.maxX - 24, z: roadZ + 46, r: 20 },
      { x: X1 + 28, z: 16, r: 14 },
    ];
    for (const peak of peaks) assert.equal(hillBlocksRoad(peak.x, peak.z, peak.r, peak.r), false);
    assert.equal(hillBlocksRoad(MOUNTAIN_GATE_X, roadZ, 14, 14), true);
    assert.equal(hillBlocksRoad(MOUNTAIN_LINK.minX + 10, 60, 12, 12), true);
  });

  it("drives to the selected map with an empty deck", () => {
    const s = freshGame("Empty");
    s.cash = 5000;
    s.claims.push(4, 5, 6, 8);
    s.watching = true;
    ensureLowboy(s);
    const rig = s.vehicles.find((v) => v.defId === "lowboy")!;
    toggleCrew(s, s.vehicles.indexOf(rig));
    rig.workFace = "map:ridge";
    rig.x = X1 - 30;
    rig.z = 52;
    for (let i = 0; i < 30 * 15; i++) step(s, { throttle: 0, steer: 0, action: false }, 1 / 30, false);
    assert.ok(rig.z > 78, `stopped at the mountain edge z=${rig.z.toFixed(1)} ${rig.status}`);
    assert.match(rig.status, /Ridge/);
  });
});

describe("fifth wheel", () => {
  it("keeps the trailer straight when the tractor drives straight", () => {
    let x = 0;
    let z = 0;
    const yaw = 0;
    let trailerYaw = 0;
    let axleX: number | undefined;
    let axleZ: number | undefined;
    for (let i = 0; i < 12; i++) {
      x += -Math.sin(yaw) * 1.4;
      z += -Math.cos(yaw) * 1.4;
      const next = stepHitch(x, z, yaw, axleX, axleZ);
      trailerYaw = next.trailerYaw;
      axleX = next.axleX;
      axleZ = next.axleZ;
    }
    assert.ok(Math.abs(trailerYaw) < 0.05);
  });

  it("lets the deck yaw behind the cab in a turn", () => {
    let x = 0;
    let z = 0;
    let yaw = 0;
    let trailerYaw = 0;
    let axleX: number | undefined;
    let axleZ: number | undefined;
    for (let i = 0; i < 18; i++) {
      yaw += 0.09;
      x += -Math.sin(yaw) * 1.3;
      z += -Math.cos(yaw) * 1.3;
      const next = stepHitch(x, z, yaw, axleX, axleZ);
      trailerYaw = next.trailerYaw;
      axleX = next.axleX;
      axleZ = next.axleZ;
    }
    const gap = Math.atan2(Math.sin(yaw - trailerYaw), Math.cos(yaw - trailerYaw));
    assert.ok(Math.abs(gap) > 0.2, `trailer should lag the cab, gap was ${gap}`);
  });
});
