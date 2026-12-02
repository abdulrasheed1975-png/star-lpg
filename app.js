import {
  FIREBASE_CONFIG, FB, WA_NUMBER, SIZES, BRANCHES, DEFAULT_BRANCH_LOC, DELIVERY_RADIUS_KM, STATUS, FLOW,
  shortId, esc, money, fmtTime, toDate, km, etaMinutes, native, notify, toast, priceFor
} from "./config.js";

const { initializeApp } = await import(FB + "firebase-app.js");
const {
  initializeFirestore, persistentLocalCache, collection, doc, setDoc, updateDoc, onSnapshot, query, where, serverTimestamp
} = await import(FB + "firebase-firestore.js");
const { initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, signInAnonymously, onAuthStateChanged } = await import(FB + "firebase-auth.js");

const $ = id => document.getElementById(id);
const app = initializeApp(FIREBASE_CONFIG);
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache() }); } catch (e) { db = initializeFirestore(app, {}); }
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });

const LS = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
};

/* ---------------- Tabs ---------------- */
function show(tab) {
  document.querySelectorAll("[data-view]").forEach(v => v.classList.toggle("hidden", v.id !== "v-" + tab));
  document.querySelectorAll("#tabs button").forEach(b => b.setAttribute("aria-current", String(b.dataset.tab === tab)));
  window.scrollTo(0, 0);
  if (tab === "orders" && tracked && map) setTimeout(() => map.invalidateSize(), 60);
}
$("tabs").addEventListener("click", e => { const b = e.target.closest("button[data-tab]"); if (b) show(b.dataset.tab); });
const App = native("App");
if (App) App.addListener("backButton", () => {
  if (!$("v-home").classList.contains("hidden")) App.exitApp(); else show("home");
});

/* ---------------- Settings (rates, notice, branch pins) ---------------- */
const dot = $("syncDot");
let pub = {}, branchLoc = { ...DEFAULT_BRANCH_LOC };
onSnapshot(doc(db, "settings", "public"), { includeMetadataChanges: true }, snap => {
  dot.className = "sync" + (snap.metadata.fromCache ? "" : " ok");
  const d = snap.exists() ? snap.data() : {};
  pub = d;
  branchLoc = { ...DEFAULT_BRANCH_LOC, ...(d.branchLoc || {}) };
  const nb = $("noticeBox");
  if (d.notice) { nb.textContent = d.notice; nb.classList.remove("hidden"); } else nb.classList.add("hidden");
  showRate(); renderBranches();
}, err => { console.error(err); dot.className = "sync err"; });

/* ---------------- Order form ---------------- */
$("sizePick").innerHTML = SIZES.map(s => `<button type="button" class="sz" data-v="${s.v}">${s.img ? `<img src="${s.img}" alt="${s.v} cylinder">` : `<span class="cmm">${s.v.replace(" KG", "")}</span>`}<b>${s.v}</b><small>${s.sub}</small></button>`).join("");
$("branch").innerHTML = BRANCHES.map(b => `<option>${b}</option>`).join("");
let size = "13 KG";
function syncSizes() { document.querySelectorAll(".sz").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === size))); }
$("sizePick").addEventListener("click", e => { const b = e.target.closest(".sz"); if (b) { size = b.dataset.v; syncSizes(); showRate(); } });
syncSizes();
function showRate() {
  const s = SIZES.find(x => x.v === size), isNew = radio("otype") === "New cylinder";
  const q = Math.max(1, parseInt($("qty").value) || 1), p = priceFor(s, pub, isNew), h = $("rateHint");
  if (!p) { h.textContent = "Rate order confirm hone par bataya jayega"; return; }
  const reg = $("reg").checked ? (+pub.regulatorPrice || 0) : 0;
  const del = isNew ? 0 : (+pub.deliveryRefill || 0);
  let t = `Gas aaj Rs. ${p.rate}/KG · ${s.v} gas = ${money(p.gas)}`;
  if (isNew) t += p.empty === null ? " + khali cylinder (rate confirm par)" : ` + khali cylinder ${money(p.empty)}`;
  if (p.each !== null) {
    const sub = p.each * q, extras = reg + del;
    t += `\nTotal: ${money(p.each)}${q > 1 ? ` × ${q} = ${money(sub)}` : ""}`;
    if (reg) t += ` + regulator ${money(reg)}`;
    if (del) t += ` + delivery ${money(del)}`;
    if (extras) t += ` = ${money(sub + extras)}`;
    if (isNew && +pub.deliveryRefill) t += "\nNaye cylinder par delivery FREE 🎉";
  }
  h.style.whiteSpace = "pre-line"; h.textContent = t;
}
$("qty").addEventListener("input", showRate);
document.querySelectorAll("input[name=otype]").forEach(r => r.addEventListener("change", showRate));
$("reg").addEventListener("change", showRate);
const radio = n => document.querySelector(`input[name=${n}]:checked`)?.value || "";
document.querySelectorAll("input[name=ctype]").forEach(r => r.addEventListener("change", () => $("bizRow").classList.toggle("hidden", radio("ctype") !== "Commercial")));

// prefill saved profile
const prof = LS.get("slProfile", null);
if (prof) {
  ["name", "phone", "address", "area", "biz"].forEach(k => { if (prof[k]) $(k).value = prof[k]; });
  if (prof.branch) $("branch").value = prof.branch;
  if (prof.ctype === "Commercial") { $("ct2").checked = true; $("bizRow").classList.remove("hidden"); }
  if (prof.size) { size = prof.size; syncSizes(); }
}

let gps = prof?.location || null;
if (gps) setGpsMsg();
function nearestBranch(p) {
  let best = null;
  for (const b of BRANCHES) { const d = km(p, branchLoc[b]); if (d != null && (!best || d < best.d)) best = { b, d }; }
  return best;
}
function setGpsMsg() {
  const m = $("gpsMsg"), nb = nearestBranch(gps);
  if (nb && nb.d > DELIVERY_RADIUS_KM) {
    m.className = "gps-msg warn";
    m.textContent = `📍 Pin laga — magar aap nazdeek branch se ~${nb.d.toFixed(1)} km door hain. Delivery confirm karne ke liye hum call karenge.`;
  } else {
    m.className = "gps-msg ok";
    m.textContent = `📍 Location lag gayi (±${gps.accuracy || "?"} m)` + (nb ? ` · ${nb.b} se ~${nb.d.toFixed(1)} km` : "");
  }
  if (nb) $("branch").value = nb.b;
}
$("gpsBtn").addEventListener("click", async () => {
  const m = $("gpsMsg"); m.className = "gps-msg"; m.textContent = "Location dhoond rahe hain…";
  try {
    const p = await getPosition();
    gps = { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6), accuracy: Math.round(p.coords.accuracy) };
    setGpsMsg();
  } catch (e) {
    gps = null; m.className = "gps-msg";
    m.textContent = "Location nahi mili — phone ki location ON karein, ya sirf address kaafi hai.";
  }
});
async function getPosition() {
  const G = native("Geolocation");
  if (G) { await G.requestPermissions(); return G.getCurrentPosition({ enableHighAccuracy: true, timeout: 15000 }); }
  return new Promise((res, rej) => navigator.geolocation
    ? navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 })
    : rej(new Error("no geolocation")));
}

function waText(o, id) {
  const L = ["Assalam o Alaikum Star LPG, mera order:", `Order #: ${id}`, `Naam: ${o.name}`, `Phone: ${o.phone}`];
  if (o.business) L.push(`Business: ${o.business}`);
  L.push(`Cylinder: ${o.size} x ${o.qty} (${o.orderType}${o.regulator ? " + regulator" : ""})`);
  L.push(`Area: ${o.area || "-"}`, `Address: ${o.address}`, `Branch: ${o.branch}`);
  if (o.location) L.push(`Map: https://maps.google.com/?q=${o.location.lat},${o.location.lng}`);
  if (o.notes) L.push(`Note: ${o.notes}`);
  return L.join("\n");
}

$("orderForm").addEventListener("submit", async e => {
  e.preventDefault();
  const v = k => ($(k).value || "").trim();
  let ok = true;
  [["name", x => x.length >= 2], ["phone", x => x.replace(/\D/g, "").length >= 10], ["address", x => x.length >= 5]].forEach(([k, t]) => {
    const bad = !t(v(k)); $("e_" + k).style.display = bad ? "block" : "none"; if (bad) ok = false;
  });
  if (!ok) { document.querySelector('.err[style*="block"]')?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
  if (!auth.currentUser) { toast("Connect ho raha hai… dobara try karein"); return; }

  const ctype = radio("ctype");
  const sz = SIZES.find(x => x.v === size);
  const order = {
    customerUid: auth.currentUser.uid,
    customerType: ctype, name: v("name"), phone: v("phone"), business: ctype === "Commercial" ? v("biz") : "",
    size, kind: sz?.kind || "", qty: Math.max(1, parseInt(v("qty")) || 1), orderType: radio("otype"), regulator: $("reg").checked,
    branch: v("branch"), area: v("area"), address: v("address"), notes: v("notes"),
    location: gps, quotedRate: priceFor(sz, pub, radio("otype") === "New cylinder")?.each || null, gasRate: +pub.gasRate || null, deliveryCharge: radio("otype") === "New cylinder" ? 0 : (+pub.deliveryRefill || 0),
    status: "new", source: native("App") ? "android" : "web", createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  if ($("remember").checked) LS.set("slProfile", { name: order.name, phone: order.phone, address: order.address, area: order.area, biz: order.business, branch: order.branch, ctype, size, location: gps });
  else LS.set("slProfile", null);

  const btn = $("submitBtn"); btn.disabled = true; btn.textContent = "Order bhej rahe hain…";
  try {
    const ref = doc(collection(db, "orders"));
    const write = setDoc(ref, order);
    await Promise.race([write, new Promise(r => setTimeout(r, 4000))]); // offline: queued, syncs later
    write.catch(err => toast("Order sync nahi hua (" + err.code + ") — WhatsApp kar dein"));
    LS.set("slLastWa", { id: ref.id, text: waText(order, shortId(ref.id)) });
    $("notes").value = ""; $("qty").value = 1; $("reg").checked = false;
    openTracking(ref.id); show("orders");
    toast("Order mil gaya! " + shortId(ref.id));
    askNotifPermission();
  } catch (err) { console.error(err); toast("Order fail — WhatsApp kar dein"); }
  finally { btn.disabled = false; btn.textContent = "Order place karein"; }
});

async function askNotifPermission() {
  const LN = native("LocalNotifications");
  try { if (LN) await LN.requestPermissions(); else if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission(); } catch (e) {}
}

/* ---------------- My orders (realtime) ---------------- */
let myOrders = [], lastStatus = LS.get("slSeen", {}), tracked = null, firstLoad = true;
onAuthStateChanged(auth, user => {
  if (!user) { signInAnonymously(auth).catch(e => { console.error(e); dot.className = "sync err"; }); return; }
  onSnapshot(query(collection(db, "orders"), where("customerUid", "==", user.uid)), snap => {
    myOrders = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))
      .sort((a, b) => (toDate(b.createdAt) || 0) - (toDate(a.createdAt) || 0));
    // status-change notifications
    for (const o of myOrders) {
      const prev = lastStatus[o.id];
      if (!firstLoad && prev && prev !== o.status) statusNotify(o);
      lastStatus[o.id] = o.status;
    }
    LS.set("slSeen", lastStatus); firstLoad = false;
    renderOrders();
    if (!tracked) { const act = myOrders.find(o => ["new", "confirmed", "assigned", "out"].includes(o.status)); if (act) openTracking(act.id, true); }
    else renderTracking();
  }, err => { console.error(err); $("orderList").innerHTML = `<div class="empty">Orders load nahi hue (${esc(err.code)})</div>`; });
  registerPush(user.uid);
});

function statusNotify(o) {
  const id = shortId(o.id);
  const msg = {
    confirmed: [`✅ Order ${id} confirm`, o.total ? `Total ${money(o.total)}${o.etaMin ? ` · ~${o.etaMin} min mein` : ""}` : "Star LPG ne aap ka order confirm kar diya"],
    assigned: [`🧑‍🔧 Rider assign: ${o.riderName || ""}`, `Order ${id} jaldi nikal raha hai`],
    out: [`🛵 Rider rastay mein hai`, `${o.riderName || "Rider"} aap ka cylinder le kar nikal gaya — live track karein`],
    delivered: [`🎉 Delivered!`, `Order ${id} deliver ho gaya. Shukriya!`],
    cancelled: [`Order ${id} cancel`, `Sawal ho to 0300-8599961 par call karein`]
  }[o.status];
  if (msg) { notify(msg[0], msg[1]); toast(msg[0]); }
  if (o.status === "delivered" && !o.rating) setTimeout(() => openRating(o), 1200);
}

function renderOrders() {
  const active = myOrders.filter(o => ["new", "confirmed", "assigned", "out"].includes(o.status));
  $("ordDot").textContent = active.length; $("ordDot").classList.toggle("hidden", !active.length);
  const ab = $("activeBanner");
  if (active.length) {
    const o = active[0];
    ab.innerHTML = `<b>🛵 ${esc(shortId(o.id))} — ${esc(STATUS[o.status])}</b><div class="sub" style="margin:2px 0 0">Tap karke live track karein</div>`;
    ab.onclick = () => { openTracking(o.id); show("orders"); };
    ab.classList.remove("hidden");
  } else ab.classList.add("hidden");

  const list = myOrders.filter(o => o.id !== tracked);
  if (!myOrders.length) { $("orderList").innerHTML = `<div class="empty">Abhi koi order nahi.<br><br><button class="btn btn-flame" onclick="document.querySelector('[data-tab=home]').click()">Pehla order karein</button></div>`; return; }
  $("orderList").innerHTML = (list.length ? `<h3 style="margin:6px 0 10px;color:var(--muted);font-size:.9rem">PICHLE ORDERS</h3>` : "") + list.map(o => `
    <div class="card order s-${esc(o.status)}">
      <div class="ohead"><h3>${esc(o.size)} × ${esc(o.qty)}</h3><span class="badge b-${esc(o.status)}">${esc(STATUS[o.status] || o.status)}</span></div>
      <div class="meta"><div><b>${shortId(o.id)}</b> · ${esc(fmtTime(o.createdAt))}</div>${o.total ? `<div>${money(o.total)}</div>` : ""}${o.rating ? `<div>${"★".repeat(o.rating)}</div>` : ""}</div>
      <div class="oact">
        ${["new", "confirmed", "assigned", "out"].includes(o.status) ? `<button class="btn btn-navy btn-sm" data-track="${o.id}">Track</button>` : ""}
        <button class="btn btn-ghost btn-sm" data-again="${o.id}">↻ Dobara order</button>
        ${o.status === "delivered" && !o.rating ? `<button class="btn btn-ghost btn-sm" data-rate="${o.id}">★ Rate</button>` : ""}
      </div></div>`).join("");
}
$("orderList").addEventListener("click", e => {
  const t = e.target.closest("[data-track]"), a = e.target.closest("[data-again]"), r = e.target.closest("[data-rate]");
  if (t) { openTracking(t.dataset.track); window.scrollTo(0, 0); }
  if (a) reorder(myOrders.find(o => o.id === a.dataset.again));
  if (r) openRating(myOrders.find(o => o.id === r.dataset.rate));
});
function reorder(o) {
  if (!o) return;
  size = o.size; syncSizes(); $("qty").value = o.qty || 1;
  ["name", "phone", "address", "area"].forEach(k => $(k).value = o[k] || "");
  $("branch").value = o.branch || BRANCHES[0];
  $(o.orderType === "New cylinder" ? "ot2" : "ot1").checked = true;
  $("reg").checked = false; if (o.location) { gps = o.location; setGpsMsg(); }
  showRate(); show("home"); $("orderForm").scrollIntoView({ behavior: "smooth" });
}

/* ---------------- Live tracking ---------------- */
let map = null, mk = {}, unsubTrack = null, riderPos = null;
function openTracking(id) {
  if (tracked !== id) { tracked = id; riderPos = null; if (unsubTrack) { unsubTrack(); unsubTrack = null; } }
  renderTracking(); renderOrders();
}
function ensureTrackSub(o) {
  const want = o && ["assigned", "out"].includes(o.status);
  if (want && !unsubTrack) {
    unsubTrack = onSnapshot(doc(db, "tracking", o.id), s => { riderPos = s.exists() ? s.data() : null; updateMap(); }, e => console.warn("track", e.code));
  } else if (!want && unsubTrack) { unsubTrack(); unsubTrack = null; riderPos = null; }
}
function renderTracking() {
  const box = $("trackBox"), o = myOrders.find(x => x.id === tracked);
  if (!o) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  ensureTrackSub(o);
  const ts = { new: o.createdAt, confirmed: o.confirmedAt, assigned: o.assignedAt, out: o.outAt, delivered: o.deliveredAt };
  const label = {
    new: ["Order mil gaya", "Star LPG ko aap ka order pohanch gaya"],
    confirmed: ["Order confirm", o.total ? `Rate ${money(o.rate)} × ${o.qty} = <b>${money(o.total)}</b>` : "Rate aur time confirm"],
    assigned: ["Rider assign", o.riderName ? esc(o.riderName) : "Rider cylinder tayyar kar raha hai"],
    out: ["Rastay mein", "Rider aap ki taraf aa raha hai"],
    delivered: ["Delivered", "Cylinder pohanch gaya"]
  };
  const idx = FLOW.indexOf(o.status);
  const tl = o.status === "cancelled"
    ? `<ul class="tl"><li class="done">Order mil gaya<small>${esc(fmtTime(o.createdAt))}</small></li><li class="now">Cancelled<small>${esc(o.cancelReason || "")}</small></li></ul>`
    : `<ul class="tl">${FLOW.map((s, i) => `<li class="${i < idx || (s === "delivered" && idx === 4) ? "done" : i === idx ? "now" : ""}">${label[s][0]}<small>${i <= idx ? (fmtTime(ts[s]) ? esc(fmtTime(ts[s])) + " · " : "") + label[s][1] : ""}</small></li>`).join("")}</ul>`;

  const showMap = ["assigned", "out"].includes(o.status);
  box.innerHTML = `<div class="card order s-${esc(o.status)}">
    <div class="ohead"><h3>${esc(o.size)} × ${esc(o.qty)} · ${shortId(o.id)}</h3><span class="badge b-${esc(o.status)}">${esc(STATUS[o.status])}</span></div>
    ${o.status === "confirmed" && o.etaMin ? `<div class="eta"><b>~${o.etaMin}</b><div>minute mein delivery<br>(confirm ke waqt andaza)</div></div>` : ""}
    <div id="etaBox"></div>
    ${showMap ? `<div id="map" class="map"></div>` : ""}
    ${o.riderName ? `<div class="rider"><div class="av">${esc(o.riderName[0] || "R")}</div><div style="flex:1"><b>${esc(o.riderName)}</b><div class="sub" style="margin:0">Star LPG rider</div></div>
      ${o.riderPhone ? `<a class="btn btn-ghost btn-sm" href="tel:${esc(o.riderPhone)}">📞</a>` : ""}</div>` : ""}
    ${tl}
    <div class="meta"><div>🏠 ${esc(o.address)}${o.area ? ", " + esc(o.area) : ""}</div><div>🏬 ${esc(o.branch)}</div></div>
    <div class="oact">
      <a class="btn btn-ghost btn-sm" href="tel:+923008599961">📞 Star LPG</a>
      ${o.status === "new" ? `<button class="btn btn-red btn-sm" id="cancelBtn">Cancel order</button>` : ""}
      ${o.status === "new" ? `<a class="btn btn-wa btn-sm" id="waBtn" href="#">WhatsApp bhi karein</a>` : ""}
      ${["delivered", "cancelled"].includes(o.status) ? `<button class="btn btn-ghost btn-sm" id="closeTrack">Band karein</button>` : ""}
    </div></div>`;

  $("cancelBtn")?.addEventListener("click", async () => {
    if (!confirm("Order cancel karna hai?")) return;
    try { await updateDoc(doc(db, "orders", o.id), { status: "cancelled", cancelledAt: serverTimestamp(), cancelledBy: "customer", updatedAt: serverTimestamp() }); }
    catch (e) { toast("Cancel nahi hua — call karein"); }
  });
  const wa = $("waBtn");
  if (wa) { const last = LS.get("slLastWa", {}); wa.href = `https://wa.me/${WA_NUMBER}?text=` + encodeURIComponent(last.id === o.id ? last.text : `Assalam o Alaikum, mera order ${shortId(o.id)} hai.`); }
  $("closeTrack")?.addEventListener("click", () => { tracked = null; renderTracking(); renderOrders(); });

  if (map) { map.remove(); map = null; mk = {}; }
  if (showMap && window.L) {
    map = L.map("map", { zoomControl: false, attributionControl: true }).setView([24.9, 67.08], 13);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(map);
    const pin = (emoji, bg) => L.divIcon({ className: "", html: `<div style="font-size:22px;width:38px;height:38px;border-radius:50%;background:${bg};display:grid;place-items:center;box-shadow:0 2px 8px rgba(0,0,0,.3);border:3px solid #fff">${emoji}</div>`, iconSize: [38, 38], iconAnchor: [19, 19] });
    mk.icons = { rider: pin("🛵", "#2F6FD6"), home: pin("🏠", "#F26B1D"), shop: pin("🏬", "#0B2545") };
    if (o.location) mk.home = L.marker([o.location.lat, o.location.lng], { icon: mk.icons.home }).addTo(map);
    const bl = branchLoc[o.branch]; if (bl) mk.shop = L.marker([bl.lat, bl.lng], { icon: mk.icons.shop }).addTo(map);
    updateMap(true);
  }
  updateEta();
}
function updateMap(fit) {
  const o = myOrders.find(x => x.id === tracked);
  if (map && riderPos?.lat) {
    const ll = [riderPos.lat, riderPos.lng];
    if (mk.rider) mk.rider.setLatLng(ll); else mk.rider = L.marker(ll, { icon: mk.icons.rider, zIndexOffset: 1000 }).addTo(map);
    fit = fit || !mk.fitted;
  }
  if (map && fit) {
    const pts = [mk.rider, mk.home, mk.shop].filter(Boolean).map(m => m.getLatLng());
    if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 16 });
    else if (pts.length) map.setView(pts[0], 15);
    if (mk.rider) mk.fitted = true;
  }
  updateEta(o);
}
function updateEta(o = myOrders.find(x => x.id === tracked)) {
  const box = $("etaBox"); if (!box || !o) return;
  if (o.status !== "out") { box.innerHTML = ""; return; }
  const age = riderPos?.updatedAt?.toDate ? (Date.now() - riderPos.updatedAt.toDate()) / 60000 : null;
  const e = riderPos?.lat && o.location ? etaMinutes(riderPos, o.location, riderPos.speed) : null;
  box.innerHTML = e
    ? `<div class="eta"><b>~${e.min}</b><div>minute mein pohanch raha hai<br>${e.km.toFixed(1)} km door${age != null && age > 3 ? ` · last update ${Math.round(age)} min pehle` : ""}</div></div>`
    : `<div class="eta"><b>🛵</b><div>Rider rastay mein hai${o.etaMin ? ` · ~${o.etaMin} min` : ""}<br>${riderPos?.lat ? "Live location neeche map par" : "Rider ki location ka intezar…"}</div></div>`;
}
setInterval(() => updateEta(), 30000);

/* ---------------- Rating ---------------- */
let rateOrder = null, stars = 0;
function openRating(o) {
  if (!o || o.rating) return; rateOrder = o; stars = 0;
  $("rateFor").textContent = `${shortId(o.id)} · ${o.size} × ${o.qty}${o.riderName ? " · Rider: " + o.riderName : ""}`;
  drawStars(); $("feedback").value = ""; $("rateModal").classList.remove("hidden");
}
function drawStars() { $("stars").innerHTML = [1, 2, 3, 4, 5].map(i => `<button type="button" data-s="${i}" class="${i <= stars ? "on" : ""}">★</button>`).join(""); }
$("stars").addEventListener("click", e => { const b = e.target.closest("[data-s]"); if (b) { stars = +b.dataset.s; drawStars(); } });
$("rateCancel").addEventListener("click", () => $("rateModal").classList.add("hidden"));
$("rateForm").addEventListener("submit", async e => {
  e.preventDefault(); if (!stars) { toast("Stars select karein"); return; }
  try { await updateDoc(doc(db, "orders", rateOrder.id), { rating: stars, feedback: $("feedback").value.trim(), updatedAt: serverTimestamp() }); toast("Shukriya!"); }
  catch (err) { toast("Save nahi hua"); }
  $("rateModal").classList.add("hidden");
});

/* ---------------- Business quote (WhatsApp) ---------------- */
function bizBuild() {
  const v = id => ($(id).value || "").trim();
  const m = ["Assalam o Alaikum Star LPG,", "Business supply ke liye rate chahiye.",
    `Business: ${v("bname") || "-"} (${v("btype")})`, `Cylinders: ${v("bsize")}, approx ${v("bqty") || "-"} per week`,
    `Area: ${v("barea") || "-"}`, `Contact: ${v("bcontact") || "-"}`].join("\n");
  $("bizMsg").textContent = m; $("bizGo").href = `https://wa.me/${WA_NUMBER}?text=` + encodeURIComponent(m);
}
$("bizForm").addEventListener("input", bizBuild); $("bizForm").addEventListener("change", bizBuild);
$("bizForm").addEventListener("submit", e => e.preventDefault()); bizBuild();

/* ---------------- Branches ---------------- */
function renderBranches() {
  const info = { "Dalmia Road": "Head office: Plot 177/1, Shop No 3, Main National Stadium Road, Dalmia", "Saadi Town": "Saadi Town, Scheme 33 aur aas paas", "SITE / Orangi": "SITE, Orangi Town aur industrial areas" };
  $("branchCards").innerHTML = BRANCHES.map(b => {
    const p = branchLoc[b];
    return `<div class="card"><h2>${b}</h2><p class="sub">${info[b] || ""}</p>
      <a class="btn btn-ghost btn-sm" href="https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}" target="_blank" rel="noopener">📍 Map mein kholein</a></div>`;
  }).join("");
}
renderBranches();

/* ---------------- Push notifications (optional, needs Cloud Functions + google-services.json) ---------------- */
async function registerPush(uid) {
  const P = native("PushNotifications"); if (!P) return;
  try {
    const perm = await P.requestPermissions(); if (perm.receive !== "granted") return;
    P.addListener("registration", t => setDoc(doc(db, "pushTokens", uid), { token: t.value, app: "customer", updatedAt: serverTimestamp() }).catch(() => {}));
    P.addListener("pushNotificationActionPerformed", () => show("orders"));
    await P.register();
  } catch (e) { console.warn("push", e); }
}
