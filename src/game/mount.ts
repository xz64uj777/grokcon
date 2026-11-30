import { createAudio } from "@/game/audio";
import { CLAIMS, ORES, PADS, boundsFor, isVehicleId } from "@/game/catalog";
import { BRIDGE, RIVER, X0, areaOf } from "@/game/river";
import { PASS_SUMMIT_X, VALLEY_GATE_X, areaIn, onHaulRoad } from "@/game/lowboy";
import { createWorld } from "@/game/render";
import { createFrameRecorder } from "@/game/performance-metrics";
import { exportSave, loadGame, loadGameBackup, readSaveText, saveGame } from "@/game/save";
import { sticksToCommand, type Stick } from "@/game/controls";
import {
  buildHud,
  buyClaim,
  buySluicePlant,
  buyWashPlant,
  currentArea,
  gateFor,
  goOtherArea,
  haulMachine,
  padOpen,
  buyUpgrade,
  buyVehicle,
  drillTestHole,
  freshGame,
  loadTruck,
  repairVehicle,
  overhaulVehicle,
  opsAction,
  sellVehicle,
  setActive,
  setControlMode,
  shiftGear,
  startBlast,
  step,
  toggleCrew,
  assignCrew as assignVehicleCrew,
  setCrewSource as assignCrewSource,
  setCrewDest as assignCrewDest,
  setFeeder as assignFeeder,
  toggleDeck,
  valleyOpen,
  mountainOpen,
  areaName,
} from "@/game/sim";
import type { GameApi, GameState, Input, VehicleId, ViewModel } from "@/game/types";

const PRACTICE_FLEET: VehicleId[] = ["skid", "loader", "excavator", "dozer", "truck"];

/** A throwaway yard with one of every machine. Nothing here is saved. */
function practiceYard(real: GameState): GameState {
  const yard = freshGame("Practice yard");
  yard.cash = 0;
  yard.controlMode = real.controlMode;
  yard.muted = real.muted;
  yard.claims = [1, 2, 3, 4];
  yard.tutorial = { loaded: true, dumped: true, bought: true };
  yard.explosives = 3;
  for (const id of PRACTICE_FLEET) {
    yard.cash += 1_000_000;
    buyVehicle(yard, id);
  }
  yard.cash = 0;
  yard.active = yard.vehicles.findIndex((v) => v.defId === "skid");
  yard.log = ["Practice yard. Try every machine. Nothing here counts or saves."];
  return yard;
}

type Floater = { x: number; y: number; z: number; text: string; life: number };

type Hooks = {
  onHud: (view: ViewModel) => void;
  onApi: (api: GameApi) => void;
  onTogglePanel: () => void;
  onClosePanel: () => void;
};

export function mountGame(host: HTMLElement, hooks: Hooks) {
  const loaded = loadGame();
  let hadSave = loaded != null;
  // Check both storage backends before allowing a save to be continued or replaced.
  let booksReady = false;
  let booksBusy = false;
  let saveIssue: ViewModel["saveIssue"] = null;
  let state = loaded ?? freshGame("Ridge Ore Co.");
  let running = false;
  let panelOpen = false;
  let dead = false;
  let backupRestoreAllowed = true;
  const keys = new Set<string>();
  let injected: Set<string> | null = null;
  let steerOverride: number | null = null;
  const stick = { steer: 0, throttle: 0 };
  const cameraPointers = new Map<number, { x: number; y: number }>();
  let pinchDistance = 0;
  let lastCameraTap = { time: 0, x: 0, y: 0 };
  let actionBtn = false;
  const sticks: { left: Stick; right: Stick } = { left: { x: 0, y: 0 }, right: { x: 0, y: 0 } };
  let parked = false;
  /** While practicing, the real books wait here untouched. */
  let practiceBack: GameState | null = null;
  const books = () => practiceBack ?? state;

  const world = createWorld(host);
  const audio = createAudio();
  const overlay = document.createElement("canvas");
  overlay.className = "pointer-events-none absolute inset-0 h-full w-full";
  host.appendChild(overlay);
  const ctx = overlay.getContext("2d");

  const floaters: Floater[] = [];
  let last = performance.now();
  let acc = 0;
  let hudT = 0;
  let saveT = 0;
  let digCool = 0;
  let raf = 0;

  function push() {
    if (dead) return;
    hooks.onHud({ ...buildHud(state, hadSave, parked), practice: practiceBack != null, mode: running ? "play" : "title", booksReady, booksBusy, saveIssue, excDrive: parked });
  }

  async function persistBooks() {
    const current = books();
    const result = await saveGame(current);
    if (dead || books() !== current) return;
    const issue = result === "saved" ? null : result;
    if (saveIssue === issue) return;
    saveIssue = issue;
    push();
  }

  async function replaceBooks(next: GameState, resetHistory: boolean) {
    booksBusy = true;
    push();
    const result = await saveGame(next, resetHistory, books());
    if (dead) return result;
    booksBusy = false;
    saveIssue = result === "saved" ? null : result;
    if (result === "saved") {
      backupRestoreAllowed = false;
      practiceBack = null;
      state = next;
      hadSave = true;
      running = false;
      world.snap();
    }
    push();
    return result;
  }

  function held(code: string) {
    if (injected) return injected.has(code);
    return keys.has(code);
  }

  function readInput(): Input {
    let throttle = stick.throttle;
    let steer = stick.steer;
    if (held("KeyW") || held("ArrowUp")) throttle += 1;
    if (held("KeyS") || held("ArrowDown")) throttle -= 1;
    if (held("KeyA") || held("ArrowLeft")) steer += 1;
    if (held("KeyD") || held("ArrowRight")) steer -= 1;
    if (steerOverride != null) steer = steerOverride;
    throttle = Math.max(-1, Math.min(1, throttle));
    steer = Math.max(-1, Math.min(1, steer));
    const v = state.vehicles[state.active];
    const realMode = state.controlMode === "real";
    // E is the excavator's swing key in realistic mode, so it only works the tool in simple mode.
    const action = held("Space") || (!realMode && held("KeyE")) || actionBtn;
    if (!realMode || !v) return { throttle, steer, action };
    // Phone only: realistic controls come from the two on-screen sticks.
    const cmd = sticksToCommand(v.defId, sticks.left, sticks.right, parked);
    if (steerOverride != null && cmd.drive.kind === "car") cmd.drive.steer = steerOverride;
    // The twin-stick command owns steering in realistic mode. The legacy single-stick
    // variable above is not updated by TwinStick, so returning it here silently
    // discarded the left joystick's horizontal input for skid steers and loaders.
    const realisticSteer = cmd.drive.kind === "car" ? cmd.drive.steer : steer;
    return { throttle: cmd.drive.kind === "car" ? cmd.drive.throttle : (cmd.drive.left + cmd.drive.right) / 2, steer: realisticSteer, action, cmd };
  }

  const api: GameApi = {
    async start(mode, company) {
      if (!booksReady || booksBusy) return;
      backupRestoreAllowed = false;
      audio.unlock();
      const name = company.trim().slice(0, 24) || "Ridge Ore Co.";
      if (mode === "fresh") {
        if (await replaceBooks(freshGame(name), true) !== "saved" || dead) return;
      } else {
        state = hadSave ? books() : freshGame(name);
        practiceBack = null;
        state.company = name;
        hadSave = true;
        void persistBooks();
      }
      running = true;
      keys.clear();
      world.snap();
      push();
    },
    setPanel(open) {
      panelOpen = open;
    },
    buy(id) {
      if (id === "sluice" || id === "wash") {
        const msg = id === "sluice" ? buySluicePlant(state) : buyWashPlant(state);
        if (msg) state.log.unshift(msg);
      } else if (isVehicleId(id)) buyVehicle(state, id);
      void persistBooks();
      push();
    },
    buyGround(id) {
      const msg = buyClaim(state, id);
      if (msg) state.log.unshift(msg);
      void persistBooks();
      push();
    },
    upgrade(index, kind) {
      buyUpgrade(state, index, kind);
      void persistBooks();
      push();
    },
    crew(index) {
      toggleCrew(state, index);
      void persistBooks();
      push();
    },
    assignSource(index, source) {
      const v = state.vehicles[index];
      if (!v || (index !== state.active && !v.operator)) return;
      if (source == null || source === "any") {
        v.workClaim = null;
        v.workFace = null;
        v.status = v.defId === "lowboy" ? "No haul set." : "Assigned to any leased source";
      } else if (source.startsWith("map:")) {
        const map = source.slice(4);
        if (v.defId !== "lowboy") return;
        if (map !== "ridge" && map !== "river" && map !== "mountain") return;
        if (map === "river" && !valleyOpen(state)) return;
        if (map === "mountain" && !mountainOpen(state)) return;
        v.workFace = source;
        v.workClaim = null;
        v.status = `Hauling to ${areaName(map)}`;
      } else if (source.startsWith("face:")) {
        const face = state.deposits.find((d) => d.id === source.slice(5));
        if (!face || !state.claims.includes(face.claim)) return;
        if (face.kind === "pile") {
          if (v.crewId != null) assignVehicleCrew(state, index, "auto");
          v.feederPad = null;
        }
        v.workFace = face.id;
        v.workClaim = face.kind === "vein" ? face.claim : null;
        v.status = `Assigned to ${face.sign}`;
      } else {
        const claim = Number(source);
        if (!state.claims.includes(claim)) return;
        v.workFace = null;
        v.workClaim = claim;
        v.status = `Assigned to ${CLAIMS.find((c) => c.id === claim)?.name ?? "source"}`;
      }
      void persistBooks();
      push();
    },
    assignCrew(index, crew) {
      const msg = assignVehicleCrew(state, index, crew);
      if (msg) {
        state.log.unshift(msg);
        if (state.log.length > 5) state.log.length = 5;
      }
      void persistBooks();
      push();
    },
    setCrewSource(crewId, sourceId) {
      const msg = assignCrewSource(state, crewId, sourceId);
      if (msg) {
        state.log.unshift(msg);
        if (state.log.length > 5) state.log.length = 5;
      }
      void persistBooks();
      push();
    },
    setCrewDest(crewId, destKind) {
      const msg = assignCrewDest(state, crewId, destKind);
      if (msg) {
        state.log.unshift(msg);
        if (state.log.length > 5) state.log.length = 5;
      }
      void persistBooks();
      push();
    },
    setFeeder(index, pad) {
      const msg = assignFeeder(state, index, pad);
      if (msg) {
        state.log.unshift(msg);
        if (state.log.length > 5) state.log.length = 5;
      }
      void persistBooks();
      push();
    },
    setFeedLimit(limit) {
      state.feedLimit = limit;
      state.log.unshift(limit === "all" ? "Every free loader can feed a plant." : `${limit} ${limit === 1 ? "machine feeds" : "machines feed"} a plant. The rest stay on the dig.`);
      if (state.log.length > 5) state.log.length = 5;
      void persistBooks();
      push();
    },
    setHaulSluice(on) {
      state.preferSluice = on && state.sluice;
      state.log.unshift(on ? "Copper, gold, and overburden haul to the sluice." : "Crew may sell at the crusher or reclaim.");
      if (state.log.length > 5) state.log.length = 5;
      void persistBooks();
      push();
    },
    drive(index) {
      state.watching = false;
      setActive(state, index);
      world.snap();
      push();
    },
    sell(index) {
      const wasActive = index === state.active;
      sellVehicle(state, index);
      if (wasActive) world.snap();
      void persistBooks();
      push();
    },
    setStick(steer, throttle) {
      stick.steer = steer;
      stick.throttle = throttle;
      // The single drive stick also feeds realistic mode for the claim truck and crusher.
      sticks.left = { x: -steer, y: throttle };
      sticks.right = { x: 0, y: 0 };
    },
    setAction(down) {
      actionBtn = down;
    },
    releaseInput() {
      // Screen changed shape (fold/unfold/rotate): let go of everything cleanly.
      // A drill in progress keeps going as long as the machine sits still.
      stick.steer = 0;
      stick.throttle = 0;
      sticks.left = { x: 0, y: 0 };
      sticks.right = { x: 0, y: 0 };
      actionBtn = false;
    },
    setSticks(left, right) {
      sticks.left = left;
      sticks.right = right;
    },
    shift(dir) {
      const msg = shiftGear(state, dir);
      if (msg) state.log.unshift(msg);
      if (state.log.length > 5) state.log.length = 5;
      push();
    },
    setControlMode(mode) {
      setControlMode(state, mode);
      if (practiceBack) practiceBack.controlMode = mode;
      void persistBooks();
      push();
    },
    toggleExcDrive() {
      parked = !parked;
      state.log.unshift(parked ? "Parking brake on. Left stick slews and works the dipper." : "Parking brake off. Left stick drives.");
      if (state.log.length > 5) state.log.length = 5;
      push();
    },
    testHole() {
      const msg = drillTestHole(state);
      if (msg) state.log.unshift(msg);
      if (state.log.length > 5) state.log.length = 5;
      void persistBooks();
      push();
    },
    blast() {
      const msg = startBlast(state);
      if (msg) state.log.unshift(msg);
      if (state.log.length > 5) state.log.length = 5;
      push();
    },
    setRipper(depth) {
      const v = state.vehicles[state.active];
      if (v && v.defId === "dozer") v.ripper = Math.max(0, Math.min(1, depth));
      push();
    },
    ops(id) {
      const msg = opsAction(state, id);
      if (msg) state.log.unshift(msg);
      if (state.log.length > 5) state.log.length = 5;
      if (id !== "photo") void persistBooks();
      push();
    },
    repair(index) {
      repairVehicle(state, index);
      void persistBooks();
      push();
    },
    overhaul(index) {
      overhaulVehicle(state, index);
      void persistBooks();
      push();
    },
    practice(on) {
      if (on && !practiceBack) {
        void persistBooks();
        practiceBack = state;
        state = practiceYard(state);
      } else if (!on && practiceBack) {
        state = practiceBack;
        practiceBack = null;
      }
      world.snap();
      push();
    },
    watch(on) {
      state.watching = on;
      stick.steer = 0;
      stick.throttle = 0;
      sticks.left = { x: 0, y: 0 };
      sticks.right = { x: 0, y: 0 };
      actionBtn = false;
      state.log.unshift(on ? "You stepped out. On-duty operators keep working." : "Back in the seat.");
      if (state.log.length > 5) state.log.length = 5;
      push();
    },
    look(index) {
      if (!state.vehicles[index]) return;
      state.watching = true;
      stick.steer = 0;
      stick.throttle = 0;
      sticks.left = { x: 0, y: 0 };
      sticks.right = { x: 0, y: 0 };
      actionBtn = false;
      setActive(state, index);
      world.snap();
      push();
    },
    loadTruck() {
      const seated = state.vehicles[state.active];
      const msg = seated?.defId === "lowboy" ? toggleDeck(state) : loadTruck(state);
      if (msg) state.log.unshift(msg);
      if (state.log.length > 5) state.log.length = 5;
      void persistBooks();
      push();
    },
    toggleMute() {
      state.muted = !state.muted;
      audio.setMuted(state.muted);
      push();
    },
    haul(to) {
      const msg = haulMachine(state, to);
      if (msg) state.log.unshift(msg);
      if (state.log.length > 5) state.log.length = 5;
      world.snap();
      void persistBooks();
      push();
    },
    goOther() {
      const msg = goOtherArea(state);
      if (msg) state.log.unshift(msg);
      world.snap();
      void persistBooks();
      push();
    },
    cycle(dir) {
      if (!state.vehicles.length) return;
      // Next only switches between machines in the area you're in.
      const here = currentArea(state);
      const n = state.vehicles.length;
      let next = state.active;
      for (let k = 1; k <= n; k++) {
        const i = (state.active + dir * k + n * k) % n;
        if (areaIn(state.vehicles[i].x, state.vehicles[i].z) === here && !state.deck?.includes(state.vehicles[i].uid)) {
          next = i;
          break;
        }
      }
      setActive(state, next);
      world.snap();
      push();
    },
    downloadBooks() {
      const file = new Blob([exportSave(books())], { type: "application/json" });
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "ridge-ore-books.json";
      link.click();
      URL.revokeObjectURL(url);
    },
    inspectBooks(text) {
      return readSaveText(text)?.company ?? null;
    },
    async importBooks(text) {
      if (!booksReady || booksBusy) return "unavailable";
      const next = readSaveText(text);
      return next ? replaceBooks(next, false) : "invalid";
    },
  };

  const params = new URLSearchParams(window.location.search);
  const qa = import.meta.env.DEV || params.has("qa");
  const showPerf = params.has("perf");
  // No collection or extra rendering work unless explicitly requested.
  const frameRecorder = qa || showPerf ? createFrameRecorder() : null;
  const performanceReport = () => ({
    app: "Ridge Ore",
    recordedAt: new Date().toISOString(),
    navigationElapsedMs: Math.round(performance.now()),
    device: {
      userAgent: navigator.userAgent,
      viewport: [window.innerWidth, window.innerHeight],
      devicePixelRatio: window.devicePixelRatio,
      hardwareConcurrency: navigator.hardwareConcurrency ?? null,
      deviceMemoryGiB: (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? null,
    },
    frame: frameRecorder?.summary() ?? null,
    graphics: world.stats(),
    playing: running,
  });

  let perfPanel: HTMLDetailsElement | null = null;
  let perfText: HTMLElement | null = null;
  let perfDisplayAt = 0;
  if (showPerf) {
    // Small, opt-in debug UI. No network calls or automatic upload of device data.
    perfPanel = document.createElement("details");
    perfPanel.open = true;
    perfPanel.setAttribute("data-ridge-perf", "");
    perfPanel.style.cssText =
      "position:fixed;right:8px;top:8px;z-index:80;width:260px;max-width:calc(100vw - 16px);" +
      "padding:8px 10px;background:#15130fee;color:#f5eedf;border:1px solid #d1a656;" +
      "font:12px/1.5 system-ui,sans-serif;pointer-events:auto";
    const summary = document.createElement("summary");
    summary.textContent = "Performance (local only)";
    summary.style.cssText = "cursor:pointer;font-weight:700";
    perfPanel.appendChild(summary);
    perfText = document.createElement("div");
    perfText.textContent = "Gathering frame samples…";
    perfText.style.cssText = "margin:8px 0;white-space:pre-line";
    perfPanel.appendChild(perfText);
    const download = document.createElement("button");
    download.type = "button";
    download.textContent = "Download FPS report";
    download.style.cssText =
      "cursor:pointer;border:1px solid #d1a656;background:#32291e;color:#fff;padding:8px";
    download.addEventListener("click", () => {
      const text = JSON.stringify(performanceReport(), null, 2);
      const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = "ridge-ore-performance.json";
      a.click();
      URL.revokeObjectURL(url);
    });
    perfPanel.appendChild(download);
    host.appendChild(perfPanel);
    window.__ridgePerfReport = performanceReport;
  }

  if (qa) {
    window.__controlsTest = {
      getYaw: () => state.vehicles[state.active]?.yaw ?? 0,
      getSpeed: () => state.vehicles[state.active]?.speed ?? 0,
      getState: () => state,
      renderStats: () => world.stats(),
      performanceReport: () => performanceReport(),
      setSticks(left: Stick, right: Stick) {
        sticks.left = left;
        sticks.right = right;
      },
      setSteer(v: number) {
        steerOverride = v;
      },
      setKeys(codes: string[]) {
        injected = new Set(codes);
      },
    };
  }

  function onCameraPointerDown(e: PointerEvent) {
    if (!running || !(e.target instanceof HTMLCanvasElement)) return;
    const now = performance.now();
    const tapGap = now - lastCameraTap.time;
    const tapDistance = Math.hypot(e.clientX - lastCameraTap.x, e.clientY - lastCameraTap.y);
    if (cameraPointers.size === 0 && tapGap > 0 && tapGap < 320 && tapDistance < 28) {
      world.snap();
      lastCameraTap = { time: 0, x: 0, y: 0 };
    } else if (cameraPointers.size === 0) {
      lastCameraTap = { time: now, x: e.clientX, y: e.clientY };
    }
    cameraPointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (cameraPointers.size === 2) {
      const pts = [...cameraPointers.values()];
      pinchDistance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
    }
  }
  function onCameraPointerMove(e: PointerEvent) {
    const prev = cameraPointers.get(e.pointerId);
    if (!prev || !(e.target instanceof HTMLCanvasElement)) return;
    const next = { x: e.clientX, y: e.clientY };
    cameraPointers.set(e.pointerId, next);
    if (cameraPointers.size >= 2) {
      const pts = [...cameraPointers.values()];
      const distance = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (pinchDistance > 0 && distance > 0) world.zoom(distance / pinchDistance);
      pinchDistance = distance;
    } else {
      world.cameraDrag(next.x - prev.x);
    }
  }
  function onCameraPointerEnd(e: PointerEvent) {
    cameraPointers.delete(e.pointerId);
    if (cameraPointers.size < 2) pinchDistance = 0;
  }

  function onKeyDown(e: KeyboardEvent) {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (e.code === "Space" || e.code.startsWith("Arrow") || e.code === "Tab") e.preventDefault();
    if (e.repeat) return;
    keys.add(e.code);
    if (!running) return;
    if (e.code === "Tab") hooks.onTogglePanel();
    if (e.code === "Escape") hooks.onClosePanel();
    if (e.code === "KeyV") api.cycle(1);
    if (e.code === "KeyC") world.cycleCam();
    if (e.code === "KeyM") api.toggleMute();
    if (e.code === "KeyL") api.loadTruck();

  }
  function onKeyUp(e: KeyboardEvent) {
    keys.delete(e.code);
  }
  function onBlur() {
    keys.clear();
    actionBtn = false;
    stick.steer = 0;
    stick.throttle = 0;
    sticks.left = { x: 0, y: 0 };
    sticks.right = { x: 0, y: 0 };
  }
  function onHide() {
    onBlur();
    last = performance.now();
    acc = 0;
    if (document.hidden) {
      if (running) void persistBooks();
      audio.setMuted(true);
    } else {
      for (const v of state.vehicles) {
        v.stuck = 0;
        v.unstick = 0;
        v.busy = false;
      }
      if (!state.muted) audio.setMuted(false);
    }
  }
  function onPageHide() {
    if (running) void persistBooks();
  }

  host.addEventListener("pointerdown", onCameraPointerDown, { passive: false });
  host.addEventListener("pointermove", onCameraPointerMove, { passive: false });
  host.addEventListener("pointerup", onCameraPointerEnd);
  host.addEventListener("pointercancel", onCameraPointerEnd);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onPageHide);
  void navigator.storage?.persist?.();
  void loadGameBackup().then((backup) => {
    if (dead) return;
    if (backupRestoreAllowed && backup && (!hadSave || (backup.saveRevision ?? 0) > (state.saveRevision ?? 0))) {
      // Never roll back a started game for a more valuable but older backup.
      state = backup;
      hadSave = true;
      world.snap();
    }
    booksReady = true;
    push();
  });
  window.setTimeout(() => {
    if (dead || booksReady) return;
    booksReady = true;
    push();
  }, 1600);
  const resize = () => {
    world.resize();
    sizeOverlay();
  };
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", resize);
  window.visualViewport?.addEventListener("resize", resize);
  const observer = new ResizeObserver(resize);
  observer.observe(host);

  function sizeOverlay() {
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    overlay.width = Math.floor(w * dpr);
    overlay.height = Math.floor(h * dpr);
    overlay.style.width = `${w}px`;
    overlay.style.height = `${h}px`;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  sizeOverlay();

  function drawOverlay(dt: number) {
    if (!ctx) return;
    const w = host.clientWidth || 1;
    const h = host.clientHeight || 1;
    ctx.clearRect(0, 0, w, h);
    const m = w < 700 ? 96 : 118;
    const x0 = w - m - 12;
    const y0 = 12;
    ctx.fillStyle = "rgba(20,18,16,0.82)";
    ctx.fillRect(x0, y0, m, m);
    ctx.strokeStyle = "#3f382f";
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, m - 1, m - 1);
    const me = state.vehicles[state.active];
    if (me && onHaulRoad(me.x, me.z) && me.x > 40 && me.x < VALLEY_GATE_X - 10) {
      // On the pass the yard maps are useless; show the whole road as one strip.
      const left = x0 + 10;
      const right = x0 + m - 10;
      const mid = y0 + m - 30;
      const at = (x: number) => left + (Math.max(0, Math.min(VALLEY_GATE_X, x)) / VALLEY_GATE_X) * (right - left);
      ctx.fillStyle = "#6d6458";
      ctx.fillRect(left, mid - 2, right - left, 4);
      ctx.fillStyle = "#a39888";
      ctx.font = "9px sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("RIDGE", left, mid - 10);
      ctx.textAlign = "right";
      ctx.fillText("VALLEY", right, mid - 10);
      ctx.textAlign = "center";
      ctx.fillText("SUMMIT", at(PASS_SUMMIT_X), mid + 18);
      ctx.fillStyle = "#e6b325";
      for (const x of [0, PASS_SUMMIT_X, VALLEY_GATE_X]) ctx.fillRect(at(x) - 1.5, mid - 6, 3, 12);
      ctx.fillStyle = "#f4efe6";
      ctx.beginPath();
      ctx.arc(at(me.x), mid, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.textAlign = "start";
    } else {
    const area = currentArea(state);
    const B = boundsFor(area === "mountain" ? 2000 : area === "river" ? X0 : 0);
    const here = (x: number) => areaOf(x) === area;
    const sx = (x: number) => x0 + ((x - B.minX) / (B.maxX - B.minX)) * m;
    const sz = (z: number) => y0 + ((z - B.minZ) / (B.maxZ - B.minZ)) * m;
    if (area === "river") {
      // River and bridge.
      ctx.fillStyle = "#3d6b80";
      ctx.fillRect(sx(RIVER.x - RIVER.halfWidth), sz(RIVER.minZ), Math.max(2, sx(RIVER.x + RIVER.halfWidth) - sx(RIVER.x - RIVER.halfWidth)), sz(RIVER.maxZ) - sz(RIVER.minZ));
      ctx.fillStyle = "#c9b79a";
      ctx.fillRect(sx(BRIDGE.x - BRIDGE.halfLength), sz(BRIDGE.z) - 1.5, sx(BRIDGE.x + BRIDGE.halfLength) - sx(BRIDGE.x - BRIDGE.halfLength), 3);
    }
    const gate = gateFor(me ? me.x : 0);
    ctx.fillStyle = "#e26a2c";
    if (area === "ridge") ctx.fillRect(sx(gate.x) - 2, sz(gate.z) - 2, 4, 4);
    for (const pad of PADS) {
      if (!padOpen(state, pad.kind) || !here(pad.x)) continue;
      if (pad.kind === "crusher" || pad.kind === "sluice") continue;
      ctx.fillStyle = pad.kind === "reclaim" ? "#e6b325" : "#e26a2c";
      ctx.beginPath();
      ctx.arc(sx(pad.x), sz(pad.z), 3, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const d of state.deposits) {
      if (d.tons < 0.2 && d.regen <= 0) continue;
      if (!here(d.x)) continue;
      ctx.fillStyle = state.claims.includes(d.claim) ? oreHex(d.ore) : "#4a463f";
      ctx.fillRect(sx(d.x) - 2, sz(d.z) - 2, 4, 4);
    }
    for (let i = 0; i < state.vehicles.length; i++) {
      const v = state.vehicles[i];
      if (!here(v.x)) continue;
      ctx.fillStyle = i === state.active ? "#f4efe6" : "#a39888";
      ctx.beginPath();
      ctx.arc(sx(v.x), sz(v.z), i === state.active ? 3.5 : 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    const p = state.vehicles[state.active];
    if (p) {
      const fx = -Math.sin(p.yaw);
      const fz = -Math.cos(p.yaw);
      ctx.strokeStyle = "#f4efe6";
      ctx.beginPath();
      ctx.moveTo(sx(p.x), sz(p.z));
      ctx.lineTo(sx(p.x + fx * 8), sz(p.z + fz * 8));
      ctx.stroke();
    }
    const sluicePad = state.sluice && area === "ridge" ? PADS.find((pad) => pad.kind === "sluice") : null;
    if (sluicePad) {
      const x = sx(sluicePad.x);
      const z = sz(sluicePad.z);
      ctx.save();
      ctx.fillStyle = "#e6b325";
      ctx.fillRect(x - 5, z - 5, 10, 10);
      ctx.fillStyle = "#141210";
      ctx.font = "bold 8px sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("S", x, z);
      ctx.restore();
    }
    }
    for (let i = floaters.length - 1; i >= 0; i--) {
      const f = floaters[i];
      f.life -= dt;
      f.y += dt * 1.4;
      if (f.life <= 0) {
        floaters.splice(i, 1);
        continue;
      }
      const pt = world.project(f.x, f.y, f.z, w, h);
      if (!pt) continue;
      ctx.globalAlpha = Math.min(1, f.life);
      ctx.font = "600 16px Barlow, sans-serif";
      ctx.fillStyle = "#e6b325";
      ctx.fillText(f.text, pt.x, pt.y);
      ctx.globalAlpha = 1;
    }
  }

  function loop(now: number) {
    if (dead) return;
    if (document.hidden) {
      last = now;
      acc = 0;
      raf = requestAnimationFrame(loop);
      return;
    }
    const workStarted = frameRecorder ? performance.now() : 0;
    const frameMs = now - last;
    const dt = Math.min(0.05, frameMs / 1000);
    last = now;
    let digPulse = false;
    let sold = false;
    if (running) {
      acc += dt;
      let guard = 0;
      const input = readInput();
      while (acc >= 1 / 60 && guard < 5) {
        const fx = step(state, input, 1 / 60, !panelOpen);
        for (const s of fx.sales) {
          floaters.push({ x: s.x, y: 3.4, z: s.z, text: s.text, life: 1.35 });
          if (floaters.length > 8) floaters.shift();
          if (s.player || state.watching) audio.sell();
          if (s.player) world.kick(0.16);
        }
        if (fx.sales.length) sold = true;
        for (const b of fx.breaks) world.chip(b.ore, b.x, b.z, b.tx, b.tz);
        for (const b of fx.blasts) {
          world.blast(b.x, b.z);
          audio.dig();
          sold = true;
        }
        if (fx.dig) digPulse = true;
        acc -= 1 / 60;
        guard++;
      }
      if (digPulse && digCool <= 0) {
        audio.dig();
        digCool = 0.16;
      }
      if (sold) void persistBooks();
      digCool = Math.max(0, digCool - dt);
      const v = state.vehicles[state.active];
      const soundKind = (id: string | undefined) => id === "skid" || id === "loader" || id === "hloader" || id === "excavator" || id === "dozer" || id === "truck" || id === "heavy" ? (id === "heavy" ? "truck" : id === "hloader" ? "loader" : id) : "other";
      audio.engine(v?.speed ?? 0, panelOpen || state.watching ? 0 : input.throttle, soundKind(v?.defId));
      if (!panelOpen && !state.watching && input.cmd) audio.hydraulics(soundKind(v?.defId), input.cmd.axes.lift, input.cmd.axes.tilt);
      saveT += dt;
      if (saveT > 4) {
        void persistBooks();
        saveT = 0;
      }
    }
    world.sync(state, dt, running);
    drawOverlay(dt);
    hudT += dt;
    if (hudT > 0.12) {
      push();
      hudT = 0;
    }
    if (frameRecorder) {
      frameRecorder.sample(frameMs, performance.now() - workStarted, document.hidden);
      if (perfText && now - perfDisplayAt >= 1000) {
        const metrics = frameRecorder.summary();
        const gfx = world.stats();
        perfText.textContent =
          `FPS: ${metrics.fps}  |  1% low: ${metrics.onePercentLowFps}\n` +
          `p95 frame: ${metrics.p95FrameMs} ms  |  slow: ${metrics.slowFramePercent}%\n` +
          `p95 work: ${metrics.p95WorkMs} ms  |  DPR: ${gfx.dpr}\n` +
          `Frames: ${metrics.samples} (last ${metrics.durationSeconds}s)`;
        perfDisplayAt = now;
      }
    }
    raf = requestAnimationFrame(loop);
  }

  hooks.onApi(api);
  push();
  raf = requestAnimationFrame(loop);

  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    if (running) void persistBooks();
    host.removeEventListener("pointerdown", onCameraPointerDown);
    host.removeEventListener("pointermove", onCameraPointerMove);
    host.removeEventListener("pointerup", onCameraPointerEnd);
    host.removeEventListener("pointercancel", onCameraPointerEnd);
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("resize", resize);
    window.removeEventListener("orientationchange", resize);
    window.visualViewport?.removeEventListener("resize", resize);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", onPageHide);
    observer.disconnect();
    audio.stop();
    world.dispose();
    overlay.remove();
    perfPanel?.remove();
    if (showPerf) delete window.__ridgePerfReport;
    if (qa) delete window.__controlsTest;
  };
}

function oreHex(ore: keyof typeof ORES) {
  const n = ORES[ore].color;
  return `#${n.toString(16).padStart(6, "0")}`;
}

declare global {
  interface Window {
    __ridgePerfReport?: () => unknown;
    __controlsTest?: {
      getYaw: () => number;
      getSpeed: () => number;
      getState?: () => GameState;
      renderStats?: () => { calls: number; triangles: number; dpr: number; geometries: number; textures: number; resources: number; cam: [number, number]; regions: { river: boolean; mountain: boolean }; initMs: number };
      performanceReport?: () => unknown;
      setSticks?: (left: Stick, right: Stick) => void;
      setSteer?: (v: number) => void;
      setKeys?: (codes: string[]) => void;
    };
  }
}
