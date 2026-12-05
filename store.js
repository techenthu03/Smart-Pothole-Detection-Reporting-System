// Data layer. Both pages use this and don't care where the data comes from.
//  - if the Flask server is running, it talks to /api/potholes
//  - otherwise it falls back to the dummy data in seed.js (kept in localStorage,
//    so a status change on the dashboard shows up in the driver app too)
const Store = (() => {
  const KEY = "smarthole_demo_v1";
  const STATUSES = ["reported", "confirmed", "under_repair", "rectified"];
  const STATUS_LABEL = {
    reported: "Reported", confirmed: "Confirmed",
    under_repair: "Under repair", rectified: "Rectified"
  };
  const SEV_COLOR = { minor: "#3e9b5a", moderate: "#e0a100", severe: "#c93a2c" };
  const SEV_RANK = { minor: 1, moderate: 2, severe: 3 };

  let mode = "local";
  let items = [];
  const listeners = [];

  const emit = () => listeners.forEach(fn => fn(items));
  const clone = o => JSON.parse(JSON.stringify(o));

  function readLocal() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* storage blocked, use seed */ }
    return clone(window.SEED_POTHOLES || []);
  }
  function writeLocal() {
    try { localStorage.setItem(KEY, JSON.stringify(items)); } catch (e) {}
  }

  async function pull() {
    if (mode === "api") {
      try {
        const r = await fetch("/api/potholes", { cache: "no-store" });
        if (r.ok) items = await r.json();
      } catch (e) { return; }
    } else {
      items = readLocal();
    }
    emit();
  }

  async function init() {
    try {
      const r = await fetch("/api/potholes", { cache: "no-store" });
      if (r.ok) { items = await r.json(); mode = "api"; }
    } catch (e) { /* no server, stay in local mode */ }
    if (mode === "local") items = readLocal();
    emit();
    setInterval(pull, 3000);
    window.addEventListener("storage", e => {
      if (e.key === KEY && mode === "local") { items = readLocal(); emit(); }
    });
  }

  async function setStatus(id, status, by) {
    by = by || "Control room";
    if (mode === "api") {
      const r = await fetch("/api/potholes/" + id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status })
      });
      if (r.status === 401) { location.href = "/login"; return; }
      return pull();
    }
    const p = items.find(x => x.id === id);
    if (!p || p.status === status) return;
    p.status = status;
    p.history.push({ status, at: new Date().toISOString(), by });
    writeLocal(); emit();
  }

  // same rule as server.py: a report within 15 m of an open pothole is the same pothole
  function addEvent(ev) {
    if (mode === "api") {
      return fetch("/api/potholes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(ev)
      }).then(r => r.json()).then(res => { pull(); return res; });
    }
    const now = new Date().toISOString();
    const near = items.find(p => p.status !== "rectified" &&
      Geo.dist({ lat: p.latitude, lon: p.longitude }, { lat: ev.latitude, lon: ev.longitude }) <= 15);
    if (near) {
      near.detections += 1;
      near.last_seen = now;
      near.confidence = Math.max(near.confidence, ev.confidence);
      if (SEV_RANK[ev.severity] > SEV_RANK[near.severity]) near.severity = ev.severity;
      writeLocal(); emit();
      return Promise.resolve({ merged: true, id: near.id });
    }
    const n = items.reduce((m, p) => Math.max(m, parseInt(p.id.slice(3), 10)), 0) + 1;
    const rec = {
      id: "PH-" + String(n).padStart(3, "0"),
      latitude: ev.latitude, longitude: ev.longitude,
      road: ev.road || "Unnamed road",
      severity: ev.severity, confidence: ev.confidence,
      imu_confirmed: !!ev.imu_confirmed, imu_peak_g: ev.imu_peak_g || 0,
      status: "reported", detections: 1,
      first_seen: now, last_seen: now,
      history: [{ status: "reported", at: now, by: ev.rover_id || "rover-01" }]
    };
    items.push(rec);
    writeLocal(); emit();
    return Promise.resolve({ merged: false, id: rec.id });
  }

  async function reset() {
    if (mode === "api") {
      await fetch("/api/reset", { method: "POST" });
      return pull();
    }
    try { localStorage.removeItem(KEY); } catch (e) {}
    items = clone(window.SEED_POTHOLES || []);
    emit();
  }

  return {
    init, setStatus, addEvent, reset,
    onChange: fn => listeners.push(fn),
    all: () => items,
    mode: () => mode,
    STATUSES, STATUS_LABEL, SEV_COLOR, SEV_RANK
  };
})();
