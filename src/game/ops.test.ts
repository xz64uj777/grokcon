import { test } from "node:test";
import assert from "node:assert/strict";
import { ridgeX, ridgeZ } from "@/game/catalog";
import * as O from "@/game/ops";
import { freshGame, step, opsAction } from "@/game/sim";
import { bookWorth, exportSave, readSaveText } from "@/game/save";
import type { VehicleState } from "@/game/types";

const truck = (cargo: number, speed: number) => ({ defId: "truck", cargo, speed } as unknown as VehicleState);

test("R1 a loaded truck does not roll, even in a hard fast turn", () => {
  assert.equal(O.wouldTip(truck(10, 15), 0.6, 12, false), false);
  assert.equal(O.wouldTip(truck(10, 15), 2, 12, false), false);
  assert.equal(O.wouldTip({ ...truck(10, 15), defId: "loader" } as VehicleState, 2, 12, false), false);
});

test("R2 nuggets only in gold/silver and are deterministic", () => {
  assert.equal(O.nuggetValue(1, 1, "a", "iron"), 0);
  let hits = 0;
  for (let d = 0; d < 200; d++) {
    const v = O.nuggetValue(7, d, "g1", "gold");
    assert.equal(v, O.nuggetValue(7, d, "g1", "gold"));
    if (v) { hits++; assert.ok(v >= 1200 && v <= 3000); }
  }
  assert.ok(hits > 20 && hits < 65);
});

test("R2/R3 scanner and ripper are bought, then usable once", () => {
  const s = freshGame("T");
  s.cash = 50000;
  assert.match(opsAction(s, "buy:scanner"), /Bought/);
  assert.equal(s.cash, 50000 - O.PRICES.scanner);
  assert.equal(opsAction(s, "buy:scanner"), "");
  const hard = s.deposits.find((d) => d.hard)!;
  O.ops(s).ripper = true;
  O.act(s, "rip", { nearFace: { id: hard.id, ore: hard.ore, hard: true, tested: false }, nearIds: [] });
  assert.equal(hard.hard, false);
  assert.ok(O.ops(s).ripped.includes(hard.id));
});

test("R4 reputation raises contract and sale pay", () => {
  const s = freshGame("T");
  assert.equal(O.contractMult(s), 1);
  for (let i = 0; i < 7; i++) O.onContractFilled(s);
  assert.equal(O.repLevel(O.ops(s).rep), 2);
  assert.ok(Math.abs(O.contractMult(s) - 1.2) < 1e-9);
  assert.ok(O.saleMult(s, "iron", "crusher") > 1);
});

test("R5 events: flood closes bridge only that day; double pays 2x", () => {
  const s = freshGame("T");
  O.ops(s).event = { kind: "flood", day: s.market.day };
  assert.equal(O.bridgeClosed(s), true);
  s.seconds = 90;
  assert.equal(O.bridgeClock(s), "Bridge closed 1:30 · opens in 3:30");
  O.ops(s).event = { kind: "flood", day: s.market.day - 1 };
  assert.equal(O.bridgeClosed(s), false);
  assert.equal(O.bridgeClock(s), "");
  O.ops(s).event = { kind: "double", day: s.market.day, ore: "gold" };
  assert.equal(O.saleMult(s, "gold", "sluice"), 2);
  assert.equal(O.saleMult(s, "iron", "crusher"), 1);
  const kinds = new Set<string>();
  for (let d = 0; d < 300; d++) kinds.add(O.rollEvent(3, d, true, ["u"])?.kind ?? "none");
  assert.deepEqual([...kinds].sort(), ["breakdown", "double", "flood", "none"]);
  for (let d = 0; d < 300; d++) assert.notEqual(O.rollEvent(3, d, false, [])?.kind, "flood");
});

test("R6 screening deck needs the wash plant and pays 12% at the wash", () => {
  const s = freshGame("T");
  s.cash = 1e6;
  assert.ok(!O.shopButtons(s).some((b) => b.id === "buy:screen"));
  s.washPlant = true;
  assert.ok(O.shopButtons(s).some((b) => b.id === "buy:screen"));
  O.ops(s).screen = true;
  assert.ok(Math.abs(O.saleMult(s, "gold", "wash") - 1.12) < 1e-9);
});

test("R7 tires wear with distance and only go flat when worn", () => {
  assert.ok(Math.abs(O.wear(1, 12500) - 0.5) < 1e-9);
  assert.equal(O.flatChance(0.5, 100), 0);
  assert.ok(O.flatChance(0.1, 100) > 0);
});

test("R8 night is the last part of the day", () => {
  assert.equal(O.nightness(10), 0);
  assert.equal(O.nightness(O.DAY * 0.85), 1);
  assert.equal(O.nightness(O.DAY * 1.1), 0);
});

test("R8/R9 hired crew keeps working in the dark, and stops when the tank is empty", () => {
  const s = freshGame("T");
  const v = s.vehicles[0];
  s.active = 1;
  v.hired = true;
  s.seconds = O.DAY * 0.85;
  const prev = O.before(s);
  v.x += 2;
  O.tick(s, prev, 0.016, () => 2, () => {});
  assert.equal(v.x, prev.get(v.uid)!.x + 2);
  assert.notEqual(v.status, "Too dark to work (no lights)");
  O.ops(s).fuel[v.uid] = 0;
  const keep = s.cash;
  s.cash = 0; // No cash for the tow to the pumps, so it stays put.
  const dry = O.before(s);
  v.x += 2;
  O.tick(s, dry, 0.016, () => 2, () => {});
  assert.equal(v.status, "Out of fuel");
  assert.equal(v.x, dry.get(v.uid)!.x);
  s.cash = keep;
  s.cash = 1000;
  s.active = 0;
  assert.match(opsAction(s, "fuel"), /Tank filled/);
  assert.equal(O.ops(s).fuel[v.uid], 1);
  assert.equal(s.cash, 1000 - Math.round(O.tankGallons(v) * O.PRICES.diesel + O.PRICES.callout));
});

test("the yard pump sells gas and diesel cheaper than a delivery", () => {
  assert.equal(O.fuelKind("skid"), "diesel");
  assert.equal(O.fuelKind("pickup"), "gas");
  assert.ok(O.PRICES.dieselPump < O.PRICES.diesel);
  const s = freshGame("Pump");
  s.cash = 5000;
  const v = s.vehicles[0];
  O.ops(s).fuel[v.uid] = 0.5;
  v.x = O.FUEL_BAYS[0].x;
  v.z = O.FUEL_BAYS[0].z;
  v.speed = 0;
  O.tick(s, O.before(s), 1, () => 2, () => {});
  const filled = O.ops(s).fuel[v.uid] - 0.5;
  assert.ok(filled > 0.4, `only filled ${filled}`);
  const spent = 5000 - s.cash;
  assert.ok(Math.abs(spent - filled * O.tankGallons(v) * O.PRICES.gas) < 0.05, `spent ${spent}`);
  assert.equal(v.status, "At the gas pump");
});

test("a hired machine low on fuel drives to the pumps", () => {
  const s = freshGame("Pump");
  const v = s.vehicles[0];
  s.watching = true;
  s.active = 1;
  v.hired = true;
  v.operator = true;
  v.x = -8;
  v.z = 20;
  v.speed = 0;
  O.ops(s).fuel[v.uid] = 0.2;
  const start = Math.hypot(v.x - O.FUEL_BAYS[0].x, v.z - O.FUEL_BAYS[0].z);
  for (let i = 0; i < 30 * 6; i++) step(s, { throttle: 0, steer: 0, action: false }, 1 / 30, false);
  const now = Math.hypot(v.x - O.FUEL_BAYS[0].x, v.z - O.FUEL_BAYS[0].z);
  assert.ok(now < start - 4, `${v.status} dist ${now.toFixed(1)} from ${start.toFixed(1)}`);
});

test("R11 inspector fines a beat-up site and rewards a clean one", () => {
  const s = freshGame("T");
  s.cash = 10000;
  O.inspect(s);
  assert.equal(s.cash, 10000);
  assert.equal(O.ops(s).rep, 5);
  s.vehicles[0].damage = 0.9;
  O.inspect(s);
  assert.equal(s.cash, 10000 - O.PRICES.fine);
  assert.ok(O.ops(s).nextInspect > s.market.day);
});

test("ops survive save/load and old saves get defaults; buying never lowers book worth", () => {
  const s = freshGame("T");
  s.cash = 20000;
  const w0 = bookWorth(s);
  opsAction(s, "buy:lights");
  assert.ok(bookWorth(s) >= w0);
  const r = O.readOps(JSON.parse(JSON.stringify(s.ops)));
  assert.equal(r.lights, true);
  assert.deepEqual(O.readOps(undefined), O.freshOps());
  assert.equal(O.readOps({ photo: true }).photo, false);
});

test("sim step runs with ops for a few seconds", () => {
  const s = freshGame("T");
  for (let i = 0; i < 300; i++) step(s, { throttle: 1, steer: 0.3, action: false }, 1 / 30, true);
  assert.ok((O.ops(s).fuel[s.vehicles[0].uid] ?? 1) < 1);
});

test("fix: tire purchase counts in save score so reload keeps it", () => {
  const s = freshGame("T");
  s.cash = 10000;
  O.ops(s).flat = [s.vehicles[0].uid];
  const w0 = bookWorth(s);
  assert.match(opsAction(s, "tires"), /New tires/);
  assert.ok(bookWorth(s) >= w0);
  const r = O.readOps(JSON.parse(JSON.stringify(s.ops)));
  assert.deepEqual(r.flat, []);
  assert.equal(r.upkeep, 900);
});

test("fix: broke player out of fuel gets towed with fuel on credit, repaid from sales", () => {
  const s = freshGame("T");
  const v = s.vehicles[0];
  s.cash = 0;
  v.x = 50;
  O.ops(s).fuel[v.uid] = 0;
  O.tick(s, O.before(s), 0.016, () => 2, () => {}, () => ({ x: 0, z: 44 }));
  assert.equal(v.x, 0);
  assert.equal(O.ops(s).fuel[v.uid], 0.25);
  assert.notEqual(v.status, "Out of fuel");
  const debt = O.ops(s).debt;
  assert.ok(debt > 0);
  s.cash = 100;
  O.onSale(s, 100, 1);
  assert.equal(O.ops(s).debt, Math.max(0, debt - 100));
});

test("fix: refuelling clears Out of fuel at once", () => {
  const s = freshGame("T");
  const v = s.vehicles[0];
  s.cash = 1000;
  O.ops(s).fuel[v.uid] = 0;
  v.status = "Out of fuel";
  opsAction(s, "fuel");
  assert.equal(v.status, "");
});

test("graded haul ramp cuts fuel use on a loaded machine", () => {
  const s = freshGame("T");
  const v = s.vehicles[0];
  v.cargo = 2;
  v.speed = 3;
  const burnFor = (ramp: boolean) => {
    O.ops(s).ramp = ramp;
    O.ops(s).fuel[v.uid] = 1;
    O.tick(s, O.before(s), 30, () => 8, () => {});
    return 1 - O.ops(s).fuel[v.uid];
  };
  const plain = burnFor(false);
  const graded = burnFor(true);
  assert.ok(plain > 0.01);
  assert.ok(graded < plain * 0.75, `graded ${graded} plain ${plain}`);
});

test("roadAt names the ridge pit, north road, and mountain road", () => {
  assert.equal(O.roadAt(ridgeX(0), ridgeZ(34)), "ridge");
  assert.equal(O.roadAt(0, 96), "north");
  assert.equal(O.roadAt(1100, 96), "mountain");
  assert.equal(O.roadAt(ridgeX(0), ridgeZ(0)), null);
});

test("grading a haul road is saved, speeds a truck, and burns less fuel", () => {
  const s = freshGame("Road");
  s.cash = 20000;
  s.market.day = 0;
  const shop = O.shopButtons(s).map((b) => b.id);
  assert.ok(shop.includes("buy:road:ridge"));
  assert.ok(shop.includes("buy:road:north"));
  assert.ok(!shop.includes("buy:road:mountain"));
  assert.match(opsAction(s, "buy:road:north"), /Graded the north road/);
  assert.equal(s.cash, 8000);
  assert.ok(O.roadGraded(s, "north"));
  const back = readSaveText(exportSave(s))!;
  assert.ok(O.ops(back).roads.includes("north"));

  const run = (graded: boolean) => {
    const g = freshGame("Road");
    const v = g.vehicles[0]!;
    v.x = 0;
    v.z = 96;
    v.speed = 6;
    v.cargo = 0;
    O.ops(g).fuel[v.uid] = 1;
    O.ops(g).roads = graded ? ["north"] : [];
    const prev = O.before(g);
    v.x += 10;
    O.tick(g, prev, 1, () => 8, () => {});
    return { moved: v.x, used: 1 - O.ops(g).fuel[v.uid] };
  };
  const plain = run(false);
  const graded = run(true);
  assert.ok(graded.moved - 0 > (plain.moved - 0) * 1.1, `speed plain ${plain.moved} graded ${graded.moved}`);
  assert.ok(graded.used < plain.used * 0.85, `fuel plain ${plain.used} graded ${graded.used}`);
});

test("the mountain road can be graded once that lease is yours", () => {
  const s = freshGame("Peak");
  s.cash = 20000;
  s.claims.push(8);
  assert.ok(O.shopButtons(s).some((b) => b.id === "buy:road:mountain"));
  assert.match(opsAction(s, "buy:road:mountain"), /mountain road/);
  assert.ok(O.roadGraded(s, "mountain"));
});
