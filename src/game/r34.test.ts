import { test } from "node:test";
import assert from "node:assert/strict";
import type { Deposit, VehicleId } from "@/game/types";
import { HAUL_ROAD, RIDGE_SPUR, RIDGE_YARD } from "@/game/lowboy";
import { MOUNTAIN_BOUNDS, X1 } from "@/game/mountain";
import { areaOf, RIVER_BOUNDS, X0 } from "@/game/river";
import { BASE_DEPOSITS, BLOCKS, BOUNDS, PADS, PIT, RIDGE_SCALE, SPAWNS, ridgeX, ridgeZ } from "@/game/catalog";
import { buyVehicle, freshGame, lotBuy, lotButtons, sellVehicle, step } from "@/game/sim";
import { exportSave, readSaveText, SAVE_VERSION } from "@/game/save";
import { ops } from "@/game/ops";
import { addPile } from "@/game/sim/feed";
import { pointBlocked } from "@/game/sim/motion";
import { assignCrew, crewAssignment, setCrewSource } from "@/game/sim/crew";
import { acceptsJob, crewDigPosition, pileApproach, pileInReach } from "@/game/sim/jobs";
import { idleFor, holdForTruck } from "@/game/sim/haulers";
import { makeVehicle, nearestPad, vehicleStats } from "@/game/sim/world";
import { pileFootprint } from "@/game/piles";
import { sticksToCommand } from "@/game/controls";

test("selling or trading a loaded machine drops the ore on the ground", () => {
  const sold = freshGame("Sell");
  sold.cash = 1e6;
  ops(sold).story = 99;
  assert.equal(buyVehicle(sold, "truck"), "");
  const truck = sold.vehicles.find((v) => v.defId === "truck")!;
  truck.x = 10;
  truck.z = 40;
  truck.cargo = 9;
  truck.cargoOre = "iron";
  const before = sold.deposits.filter((d) => d.ore === "iron").reduce((n, d) => n + d.tons, 0);
  assert.equal(sellVehicle(sold, sold.vehicles.indexOf(truck)), "");
  const after = sold.deposits.filter((d) => d.ore === "iron").reduce((n, d) => n + d.tons, 0);
  assert.ok(after >= before + 8, `ore disappeared: ${before} -> ${after}`);
  assert.ok(sold.deposits.some((d) => d.kind === "pile" && d.ore === "iron" && Math.hypot(d.x - 10, d.z - 40) < 8));

  const traded = freshGame("Trade");
  traded.cash = 1e6;
  traded.tutorial.bought = true;
  ops(traded).story = 99;
  assert.equal(buyVehicle(traded, "truck"), "");
  const mine = traded.vehicles.find((v) => v.defId === "truck")!;
  traded.active = traded.vehicles.indexOf(mine);
  mine.cargo = 6;
  mine.cargoOre = "copper";
  mine.x = 4;
  mine.z = 42;
  const copper0 = traded.deposits.filter((d) => d.ore === "copper").reduce((n, d) => n + d.tons, 0);
  let tradedAway = false;
  for (let day = 0; day < 14 && !tradedAway; day++) {
    traded.market.day = day;
    ops(traded).lotTaken = { day, ids: [] };
    const btn = lotButtons(traded).find((b) => b.id.startsWith("lottrade:") && b.enabled && !b.id.endsWith(":truck"));
    if (!btn) continue;
    assert.equal(lotBuy(traded, btn.id.slice("lottrade:".length) as VehicleId, true), "");
    tradedAway = true;
  }
  assert.equal(tradedAway, true);
  const copper1 = traded.deposits.filter((d) => d.ore === "copper").reduce((n, d) => n + d.tons, 0);
  assert.ok(copper1 >= copper0 + 5, `trade ate the load: ${copper0} -> ${copper1}`);
  assert.ok(traded.deposits.some((d) => d.kind === "pile" && d.ore === "copper" && Math.hypot(d.x - 4, d.z - 42) < 8));
});

test("a plant pile that was already paid does not pay again after reload", () => {
  const s = freshGame("Paid");
  s.cash = 1e6;
  s.claims.push(4, 5, 6, 8);
  ops(s).story = 99;
  assert.equal(buyVehicle(s, "truck"), "");
  const t = s.vehicles.find((v) => v.defId === "truck")!;
  s.active = s.vehicles.indexOf(t);
  const mill = PADS.find((pad) => pad.kind === "mill")!;
  t.x = mill.x;
  t.z = mill.z;
  t.cargo = 8;
  t.cargoOre = "gold";
  t.cargoPurity = 1;
  s.cash = 0;
  for (let i = 0; i < 20; i++) step(s, { throttle: 0, steer: 0, action: true }, 1 / 30, true);
  assert.ok(t.cargo < 0.05, "truck did not dump");
  assert.ok(s.cash > 1000, `dump was not paid: ${s.cash}`);
  const pile = s.deposits.find((d) => d.id.startsWith("feed-") && d.ore === "gold");
  assert.ok(pile && (pile.paidTons ?? 0) > 1, "paid tons were not stored on the pile");
  const back = readSaveText(exportSave(s))!;
  ops(back).story = 99;
  const paid = back.deposits.find((d) => d.id.startsWith("feed-") && d.ore === "gold");
  assert.ok(paid && (paid.paidTons ?? 0) > 1, "paid tons did not survive the save");
  const c0 = back.cash;
  for (let i = 0; i < 30 * 12; i++) step(back, { throttle: 0, steer: 0, action: false }, 1 / 30, false);
  assert.ok(back.cash - c0 < 40, `feeder paid again: ${back.cash - c0}`);
});


test("regression: many dirt piles never teleport into a distant heap", () => {
  const state = freshGame("Local dirt");
  for (const x of [-65, -40, -15, 10]) {
    for (const z of [-65, -40, -15, 10]) addPile(state, "dirt", 2, x, z, 1);
  }
  const old = state.deposits.find((d) => d.kind === "pile" && d.ore === "dirt" && d.x === -65 && d.z === -65)!;
  assert.ok(old);
  const before = state.deposits.filter((d) => d.kind === "pile" && d.ore === "dirt").length;
  addPile(state, "dirt", 3, 70, 70, 1);
  assert.equal(state.deposits.filter((d) => d.kind === "pile" && d.ore === "dirt").length, before + 1);
  assert.equal(old.x, -65);
  assert.equal(old.z, -65);
});

test("regression: seated driver may scoop despite a hired crew work source", () => {
  const state = freshGame("Hand controls");
  const v = state.vehicles[state.active];
  const pile = state.deposits.find((d) => d.id === "starter")!;
  assert.ok(pile);
  v.workClaim = 3;
  assert.equal(acceptsJob(state, v, pile), true);
  state.watching = true;
  assert.equal(acceptsJob(state, v, pile), false);
});

test("regression: crew loader reaches pile from outside its physical footprint", () => {
  const state = freshGame("Pile approach");
  const v = makeVehicle("hloader", 3);
  const pile = state.deposits.find((d) => d.id === "starter")!;
  assert.ok(pile);
  state.vehicles.push(v);
  state.active = state.vehicles.indexOf(v);
  v.x = pile.x + 20;
  v.z = pile.z + 4;
  const stand = pileApproach(state, v, pile);
  const foot = pileFootprint(pile.tons);
  const body = vehicleStats(v).radius * 0.45;
  const norm = ((stand.x - pile.x) / (foot.rx + body)) ** 2 +
    ((stand.z - pile.z) / (foot.rz + body)) ** 2;
  assert.ok(norm > 1, "loader approach point is inside the solid pile");
  v.x = stand.x;
  v.z = stand.z;
  assert.equal(pileInReach(state, v)?.id, pile.id, "loader cannot scoop at approach point");
});

test("regression: waiting digger keeps its cargo instead of inventing dirt piles", () => {
  const state = freshGame("Hold load");
  const v = makeVehicle("loader", 3);
  v.cargo = 3;
  v.cargoOre = "dirt";
  state.vehicles.push(v);
  idleFor(state, v);
  state.seconds = 45;
  const count = state.deposits.length;
  holdForTruck(state, v);
  assert.equal(v.cargo, 3);
  assert.equal(v.cargoOre, "dirt");
  assert.equal(state.deposits.length, count);
});


test("regression: manual Work button scoops a loose pile even without a curl gesture", () => {
  const state = freshGame("Hand scoop");
  const v = makeVehicle("loader", 3);
  const pile = state.deposits.find((d) => d.id === "starter")!;
  state.vehicles.push(v);
  state.active = state.vehicles.indexOf(v);
  state.controlMode = "real";
  v.x = pile.x + 5.5;
  v.z = pile.z;
  const cmd = sticksToCommand("loader", { x: 0, y: 0 }, { x: 0, y: 0 });
  for (let i = 0; i < 90; i++) step(state, { throttle: 0, steer: 0, action: true, cmd }, 1 / 60, true);
  assert.ok(v.cargo > 0, "holding Work did not scoop the iron pile");
  assert.equal(v.cargoOre, "iron");
});

test("new spills and old saved stockpiles in the river are reachable from the bank", () => {
  const state = freshGame("River spill");
  const x = 1000.8;
  const z = 36;
  addPile(state, "dirt", 6.2, x, z, 5);
  const pile = state.deposits.at(-1)!;
  assert.ok(pile.x >= 1007);
  const draft = JSON.parse(exportSave(state));
  Object.assign(draft.deposits.at(-1), { x, z });
  const restored = readSaveText(JSON.stringify(draft))!;
  const saved = restored.deposits.find((d) => d.id === pile.id)!;
  assert.equal(saved.x, pile.x);
  assert.equal(saved.tons, 6.2);
  assert.equal(saved.claim, 5);
  const loader = makeVehicle("loader", 0);
  Object.assign(loader, { x: 1012, z });
  assert.equal(pileInReach(restored, loader)?.id, saved.id);
});

test("a South Yard claim order allows a hired skid to scoop the starter pile", () => {
  const state = freshGame("South Yard iron");
  state.watching = true;
  const skid = makeVehicle("skid", 3);
  skid.hired = skid.operator = true;
  skid.workClaim = 1;
  state.vehicles.push(skid);
  assert.equal(acceptsJob(state, skid, state.deposits.find((d) => d.id === "starter")!), true);
});

test("two skids reserve separate clear spots on the same loose iron pile", () => {
  const state = freshGame("Shared iron approach");
  const pile = state.deposits.find((d) => d.id === "starter")!;
  const a = makeVehicle("skid", 2);
  const b = { ...a, uid: "S" };
  for (const skid of [a, b]) {
    Object.assign(skid, { x: pile.x + 12, z: pile.z, hired: true, operator: true });
    state.vehicles.push(skid);
  }
  const first = pileApproach(state, a, pile);
  const second = pileApproach(state, b, pile);
  assert.ok(Math.hypot(first.x - second.x, first.z - second.z) >= vehicleStats(a).radius + vehicleStats(b).radius);
});

test("a reloaded two-skid South Yard crew scoops iron and sells it at the crusher", () => {
  const state = freshGame("South Yard reload");
  state.watching = true;
  const pile = state.deposits.find((d) => d.id === "starter")!;
  const skids = [makeVehicle("skid", 3), makeVehicle("skid", 4)];
  const truck = makeVehicle("truck", 5);
  for (const [i, machine] of [...skids, truck].entries()) {
    Object.assign(machine, { x: pile.x + 10 + 3 * i, z: pile.z + 4, hired: true, operator: true, workClaim: 1 });
    state.vehicles.push(machine);
    assert.equal(assignCrew(state, state.vehicles.indexOf(machine), i === 0 ? "new" : "1"), "");
  }
  assert.equal(setCrewSource(state, 1, "starter"), "");
  const restored = readSaveText(exportSave(state))!;
  assert.equal(restored.watching, true);
  for (const machine of restored.vehicles.slice(-3)) {
    const job = crewAssignment(restored, machine);
    assert.equal(job?.sourceId, "starter");
    assert.equal(job?.ore, "iron");
    assert.equal(job?.destKind, "crusher");
  }
  const restoredSkids = restored.vehicles.slice(-3, -1);
  const scooped = new Set<string>();
  const sales: string[] = [];
  for (let i = 0; i < 30 * 85 && (scooped.size < 2 || sales.length < 2); i++) {
    const fx = step(restored, { throttle: 0, steer: 0, action: false }, 1 / 30, false);
    for (const skid of restoredSkids) if (skid.cargoOre === "iron") scooped.add(skid.uid);
    sales.push(...fx.sales.map((sale) => `${nearestPad(restored, sale.x, sale.z)?.kind}: ${sale.text}`));
  }
  assert.equal(scooped.size, 2, JSON.stringify(restoredSkids.map(({ x, z, status, cargo }) => ({ x, z, status, cargo }))));
  assert.ok(sales.length >= 2, JSON.stringify(sales));
  assert.ok(sales.every((sale) => /^crusher: .*iron/i.test(sale)), JSON.stringify(sales));
});

test("two skids on the same South Yard face have separate clear digging positions", () => {
  const state = freshGame("Shared South Yard face");
  state.watching = true;
  const skids = [makeVehicle("skid", 3), makeVehicle("skid", 4)];
  const face = state.deposits.find((d) => d.kind === "vein" && d.ore === "dirt" && d.claim === 1)!;
  for (const [i, skid] of skids.entries()) {
    Object.assign(skid, { x: face.x + 16, z: face.z + 8, hired: true, operator: true });
    state.vehicles.push(skid);
    assert.equal(assignCrew(state, state.vehicles.indexOf(skid), i === 0 ? "new" : "1"), "");
  }
  assert.equal(setCrewSource(state, 1, face.id), "");
  const first = crewDigPosition(state, skids[0], face);
  const second = crewDigPosition(state, skids[1], face);
  assert.ok(first && second);
  assert.equal(pointBlocked(first.x, first.z, vehicleStats(skids[0]).radius), false);
  assert.equal(pointBlocked(second.x, second.z, vehicleStats(skids[1]).radius), false);
  assert.ok(Math.hypot(first.x - second.x, first.z - second.z) >= vehicleStats(skids[0]).radius + vehicleStats(skids[1]).radius);
});


test("Copper Bench skids deliver copper while the South Yard loader is busy with iron", () => {
  const state = freshGame("Separate copper and iron crews");
  state.watching = true;
  state.claims = [1, 2];
  const copper = state.deposits.find((d) => d.id === "copper")!;
  copper.overburden = 0;
  const starter = state.deposits.find((d) => d.id === "starter")!;
  const loader = makeVehicle("loader", 3);
  Object.assign(loader, { uid: "iron-test-loader", x: starter.x - 6, z: starter.z + 5, hired: true, operator: true });
  state.vehicles.push(loader);
  assert.equal(assignCrew(state, state.vehicles.length - 1, "new"), "");
  assert.equal(setCrewSource(state, 1, "starter"), "");
  for (let i = 0; i < 2; i++) {
    const skid = makeVehicle("skid", i + 4);
    Object.assign(skid, { uid: `copper-test-skid-${i}`, x: ridgeX(-21 + 4 * i), z: ridgeZ(-8), hired: true, operator: true });
    state.vehicles.push(skid);
    assert.equal(assignCrew(state, state.vehicles.length - 1, i === 0 ? "new" : "2"), "");
  }
  assert.equal(setCrewSource(state, 2, "copper"), "");
  const restored = readSaveText(exportSave(state));
  assert.ok(restored);
  const delivered = new Set<string>();
  const skids = restored.vehicles.filter((v) => v.crewId === 2);
  for (let i = 0; i < 30 * 240 && delivered.size < 2; i++) {
    const hadCopper = skids.filter((v) => v.cargoOre === "copper" && v.cargo > 0.04);
    const fx = step(restored, { throttle: 0, steer: 0, action: false }, 1 / 30, false);
    for (const skid of hadCopper) {
      if (skid.cargo <= 0.04 && fx.sales.some((sale) => sale.text.includes("Copper") &&
          Math.hypot(sale.x - skid.x, sale.z - skid.z) < 1 &&
          nearestPad(restored, sale.x, sale.z)?.kind === "crusher")) delivered.add(skid.uid);
    }
  }
  assert.equal(delivered.size, 2, JSON.stringify(skids.map(({ status, x, z, cargo }) => ({ status, x, z, cargo }))));
});

test("Ridge is about 1.5× roomier and stays south of the shared north road", () => {
  assert.equal(RIDGE_SCALE, 1.5);
  assert.ok(BOUNDS.maxX - BOUNDS.minX > 192 * 1.4, "ridge width did not grow");
  assert.ok(BOUNDS.maxZ - BOUNDS.minZ > 140 * 1.4, "ridge depth did not grow");
  assert.ok(BOUNDS.maxZ < HAUL_ROAD.minZ - 4, `ridge fence ${BOUNDS.maxZ} would overlap the haul road at ${HAUL_ROAD.minZ}`);
  assert.ok(BOUNDS.maxX < 500, "ridge spilled toward the valley");
});

test("the Valley and Mountain have wider work areas clear of the shared north road", () => {
  assert.equal(RIVER_BOUNDS.maxX - RIVER_BOUNDS.minX, 276);
  assert.equal(MOUNTAIN_BOUNDS.maxX - MOUNTAIN_BOUNDS.minX, 240);
  assert.ok(RIVER_BOUNDS.minZ < -112 && MOUNTAIN_BOUNDS.minZ < -68);
  assert.ok(RIVER_BOUNDS.maxZ < HAUL_ROAD.minZ && MOUNTAIN_BOUNDS.maxZ < HAUL_ROAD.minZ);
  for (const site of [...BASE_DEPOSITS, ...PADS]) {
    if (areaOf(site.x) === "ridge") continue;
    const bounds = areaOf(site.x) === "river" ? RIVER_BOUNDS : MOUNTAIN_BOUNDS;
    assert.ok(site.x > bounds.minX && site.x < bounds.maxX && site.z > bounds.minZ && site.z < bounds.maxZ, site.id);
  }
});

test("version 5 books relocate regional sites once and preserve machines, cargo, and paid mill stock", () => {
  const state = freshGame("Expanded regions");
  state.claims = [1, 4, 5, 8];
  const truck = makeVehicle("truck", 7);
  Object.assign(truck, { x: X1 + 64, z: 31, cargo: 12, cargoOre: "gold", workFace: "summit-gold" });
  state.vehicles.push(truck);
  const old = JSON.parse(exportSave(state));
  old.version = 5;
  const legacySites = {
    "summit-gold": [X1 - 40, -50],
    "ice-copper": [X1 + 10, -52],
    "scree-iron": [X1 + 30, -8],
  };
  for (const [id, [x, z]] of Object.entries(legacySites)) {
    const site = old.deposits.find((deposit: { id: string }) => deposit.id === id);
    Object.assign(site, { x, z, tons: 123, overburden: 4 });
  }
  old.deposits.push({ id: "feed-mill", kind: "pile", ore: "gold", x: X1 + 52, z: 50, tons: 8, paidTons: 8, claim: 8 });
  const restored = readSaveText(JSON.stringify(old));
  assert.ok(restored);
  for (const id of Object.keys(legacySites)) {
    const site: Deposit = restored.deposits.find((deposit) => deposit.id === id)!;
    const current = BASE_DEPOSITS.find((deposit) => deposit.id === id)!;
    assert.deepEqual([site.x, site.z, site.tons, site.overburden], [current.x, current.z, 123, 4]);
  }
  const savedTruck = restored.vehicles.find((vehicle) => vehicle.uid === truck.uid)!;
  assert.deepEqual([savedTruck.x, savedTruck.z, savedTruck.cargo, savedTruck.workFace], [truck.x, truck.z, 12, "summit-gold"]);
  const stock = restored.deposits.find((deposit) => deposit.id === "feed-mill")!;
  const mill = PADS.find((pad) => pad.kind === "mill")!;
  assert.deepEqual([stock.x, stock.z, stock.tons, stock.paidTons], [mill.x, mill.z, 8, 8]);
  assert.deepEqual(readSaveText(exportSave(restored))?.deposits, restored.deposits);
});

test("Ridge faces, pads, and walls keep their spacing and do not overlap badly", () => {
  const faces = BASE_DEPOSITS.filter((d) => areaOf(d.x) === "ridge");
  const iron = faces.find((d) => d.id === "iron")!;
  const copper = faces.find((d) => d.id === "copper")!;
  const old = Math.hypot(11 - -34, -13 - -24);
  const now = Math.hypot(iron.x - copper.x, iron.z - copper.z);
  assert.ok(Math.abs(now / old - RIDGE_SCALE) < 0.05, `iron-to-copper was ${now}, expected about ${old * RIDGE_SCALE}`);

  const pads = PADS.filter((p) => areaOf(p.x) === "ridge");
  for (let i = 0; i < pads.length; i++) {
    for (let j = i + 1; j < pads.length; j++) {
      const gap = Math.hypot(pads[i].x - pads[j].x, pads[i].z - pads[j].z);
      assert.ok(gap > 8, `${pads[i].id} sits on ${pads[j].id}`);
    }
  }

  const walls = BLOCKS.filter((b) => b.kind === "wall" && areaOf(b.x) === "ridge");
  for (const d of faces) {
    assert.ok(d.x > BOUNDS.minX + 4 && d.x < BOUNDS.maxX - 4 && d.z > BOUNDS.minZ + 4 && d.z < BOUNDS.maxZ - 4, `${d.id} is outside the fence`);
    for (const w of walls) {
      const overlap = Math.abs(d.x - w.x) < w.sx / 2 + 2 && Math.abs(d.z - w.z) < w.sz / 2 + 2;
      assert.ok(!overlap, `${d.id} overlaps ${w.id}`);
    }
  }
  for (const s of SPAWNS) {
    assert.ok(s.x > BOUNDS.minX && s.x < BOUNDS.maxX && s.z > BOUNDS.minZ && s.z < BOUNDS.maxZ);
  }
  assert.ok(PIT.rx === 46 * RIDGE_SCALE && PIT.rz === 32 * RIDGE_SCALE);
  assert.ok(RIDGE_SPUR.maxZ >= HAUL_ROAD.minZ);
  assert.ok(RIDGE_SPUR.minX <= HAUL_ROAD.minX + 0.01);
  assert.ok(RIDGE_YARD.maxZ < HAUL_ROAD.minZ);
});

test("an old compact Ridge save is stretched once, and a current save is not stretched again", () => {
  const compact = freshGame("Compact ridge");
  const gold = compact.deposits.find((d) => d.id === "gold")!;
  const starter = compact.deposits.find((d) => d.id === "starter")!;
  const pickup = compact.vehicles[0];
  gold.x = -80;
  gold.z = 16;
  starter.x = -18;
  starter.z = 20;
  pickup.x = 0;
  pickup.z = 44;
  const raw = JSON.parse(exportSave(compact));
  raw.version = 4;
  raw.deposits = compact.deposits;
  raw.vehicles = compact.vehicles;

  const restored = readSaveText(JSON.stringify(raw))!;
  const movedGold = restored.deposits.find((d) => d.id === "gold")!;
  const movedStarter = restored.deposits.find((d) => d.id === "starter")!;
  const movedPickup = restored.vehicles.find((v) => v.uid === pickup.uid)!;
  assert.equal(movedGold.x, ridgeX(-80));
  assert.equal(movedGold.z, ridgeZ(16));
  assert.equal(movedStarter.x, ridgeX(-18));
  assert.equal(movedStarter.z, ridgeZ(20));
  assert.equal(movedPickup.x, ridgeX(0));
  assert.equal(movedPickup.z, ridgeZ(44));

  const today = freshGame("Spaced ridge");
  assert.equal(today.version, SAVE_VERSION);
  const again = readSaveText(exportSave(today))!;
  const goldNow = today.deposits.find((d) => d.id === "gold")!;
  const goldBack = again.deposits.find((d) => d.id === "gold")!;
  assert.equal(goldBack.x, goldNow.x);
  assert.equal(goldBack.z, goldNow.z);
  assert.ok(areaOf(X0) !== "ridge");
});
