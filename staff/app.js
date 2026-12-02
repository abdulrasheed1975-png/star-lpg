import {
  FIREBASE_CONFIG, FB, SIZES, BRANCHES, DEFAULT_BRANCH_LOC, STATUS,
  shortId, esc, money, fmtTime, toDate, waLink, km, native, notify, toast, priceFor
} from "../config.js";

const { initializeApp } = await import(FB + "firebase-app.js");
const {
  initializeFirestore, persistentLocalCache, collection, doc, setDoc, updateDoc, onSnapshot, query, where, orderBy, limit, serverTimestamp, deleteField
} = await import(FB + "firebase-firestore.js");
const {
  initializeAuth, indexedDBLocalPersistence, browserLocalPersistence, onAuthStateChanged,
  signInWithEmailAndPassword, createUserWithEmailAndPassword, sendPasswordResetEmail, signOut
} = await import(FB + "firebase-auth.js");

const $ = id => document.getElementById(id);
const app = initializeApp(FIREBASE_CONFIG, "staff");   // alag naam: customer app ka anonymous login yahan na aaye
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache() }); } catch (e) { db = initializeFirestore(app, {}); }
const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });

const ACTIVE = ["new", "confirmed", "assigned", "out"];
let me = null, uid = null, unsubs = [], settings = {}, branchLoc = { ...DEFAULT_BRANCH_LOC };
let orders = [], staff = [], riderOrders = [];

function view(v) { document.querySelectorAll("[data-view]").forEach(x => x.classList.toggle("hidden", x.id !== "v-" + v)); window.scrollTo(0, 0); }
function clearSubs() { unsubs.forEach(u => u()); unsubs = []; }
const dot = $("syncDot");
const live = (snap) => { dot.className = "sync" + (snap.metadata?.fromCache ? "" : " ok"); };

/* ============ AUTH ============ */
$("toSignup").onclick = e => { e.preventDefault(); $("loginForm").classList.add("hidden"); $("signupForm").classList.remove("hidden"); };
$("toLogin").onclick = e => { e.preventDefault(); $("signupForm").classList.add("hidden"); $("loginForm").classList.remove("hidden"); };
$("forgot").onclick = async e => {
  e.preventDefault(); const em = $("lEmail").value.trim(); if (!em) return toast("Pehle email likhein");
  try { await sendPasswordResetEmail(auth, em); toast("Reset link email kar diya"); } catch (err) { toast("Error: " + err.code); }
};
$("loginForm").onsubmit = async e => {
  e.preventDefault();
  try { await signInWithEmailAndPassword(auth, $("lEmail").value.trim(), $("lPass").value); }
  catch (err) { toast(err.code === "auth/invalid-credential" ? "Email ya password ghalat" : "Login error: " + err.code); }
};
$("signupForm").onsubmit = async e => {
  e.preventDefault();
  try {
    const c = await createUserWithEmailAndPassword(auth, $("sEmail").value.trim(), $("sPass").value);
    await setDoc(doc(db, "staff", c.user.uid), {
      name: $("sName").value.trim(), phone: $("sPhone").value.trim(), email: $("sEmail").value.trim(),
      role: "pending", active: false, branch: "", online: false, createdAt: serverTimestamp()
    });
  } catch (err) { toast("Signup error: " + err.code); }
};
$("logoutBtn").onclick = async () => {
  if (!confirm("Logout karna hai?")) return;
  await stopGps(true);
  try { if (me?.role === "rider") await updateDoc(doc(db, "staff", uid), { online: false }); } catch (e) {}
  clearSubs(); signOut(auth);
};

onAuthStateChanged(auth, user => {
  clearSubs(); me = null; uid = user?.uid || null;
  $("logoutBtn").classList.toggle("hidden", !user);
  if (!user || user.isAnonymous) { $("roleName").textContent = "Staff"; $("logoutBtn").classList.add("hidden"); view("login"); return; }
  let started = false;
  unsubs.push(onSnapshot(doc(db, "staff", user.uid), s => {
    live(s);
    const d = s.exists() ? s.data() : null;
    const prevRole = me?.role, prevActive = me?.active; me = d;
    if (!d || d.role === "pending" || !d.active) {
      $("pendingMsg").textContent = d && d.role !== "pending" && !d.active ? "Aap ka account abhi band hai. Admin se rabta karein." : "Aap ka account ban gaya hai. Admin role aur branch set karega, phir yeh screen khud badal jayegi.";
      $("roleName").textContent = "Staff"; view("pending"); return;
    }
    if (started && prevRole === d.role && prevActive === d.active) { if (d.role === "rider") renderRider(); return; }
    started = true;
    $("roleName").textContent = { rider: "Rider", manager: "Manager", admin: "Admin" }[d.role] || "Staff";
    if (d.role === "rider") startRider(); else startOps();
    registerPush();
  }, err => { console.error(err); toast("Profile load error: " + err.code); }));
  unsubs.push(onSnapshot(doc(db, "settings", "public"), s => {
    settings = s.exists() ? s.data() : {}; branchLoc = { ...DEFAULT_BRANCH_LOC, ...(settings.branchLoc || {}) };
    fillRates(); renderBranchLoc();
  }));
});

/* ============ GPS (rider) ============ */
let watcherId = null, lastSent = 0, lastPt = null, lastPos = null;
const BG = native("BackgroundGeolocation");
async function startGps() {
  if (watcherId) return;
  try { await native("LocalNotifications")?.requestPermissions(); } catch (e) {} // Android 13+: tracking notification ke liye
  if (BG) {
    watcherId = await BG.addWatcher({
      backgroundTitle: "Star LPG — live tracking ON",
      backgroundMessage: "Delivery ke dauran aap ki location customer ko dikh rahi hai",
      requestPermissions: true, stale: false, distanceFilter: 20
    }, (loc, err) => {
      if (err) {
        if (err.code === "NOT_AUTHORIZED" && confirm("Location permission chahiye. Settings kholen?")) BG.openSettings();
        return;
      }
      onLoc({ lat: loc.latitude, lng: loc.longitude, acc: loc.accuracy, speed: loc.speed, heading: loc.bearing });
    });
  } else if (navigator.geolocation) {
    const wid = navigator.geolocation.watchPosition(
      p => onLoc({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy, speed: p.coords.speed, heading: p.coords.heading }),
      e => {   // GPS fail: watch band karke 15 sec baad dobara koshish
        $("rGps").textContent = e.code === 1 ? "⚠ Location permission band hai" : "⚠ GPS signal nahi — dobara koshish…";
        navigator.geolocation.clearWatch(wid); if (watcherId === "web:" + wid) watcherId = null;
        setTimeout(() => { if (me?.online || riderOrders.some(o => o.status === "out")) startGps(); }, 15000);
      }, { enableHighAccuracy: true, maximumAge: 5000 });
    watcherId = "web:" + wid;
    $("rGps").textContent = "📡 GPS dhoond raha hai…"; return;
  }
  $("rGps").textContent = "📡 GPS ON — location share ho rahi hai";
}
async function stopGps(force) {
  if (!watcherId) return;
  if (!force && (me?.online || riderOrders.some(o => o.status === "out"))) return;
  if (String(watcherId).startsWith("web:")) navigator.geolocation.clearWatch(+String(watcherId).slice(4));
  else if (BG) await BG.removeWatcher({ id: watcherId });
  watcherId = null; $("rGps").textContent = "GPS band";
}
async function onLoc(p) {
  const now = Date.now(), moved = lastPt ? km(lastPt, p) * 1000 : 1e9;
  if (now - lastSent < 10000 && moved < 40) return;     // max ~1 write / 10 s unless moved 40 m
  lastSent = now; lastPt = p;
  lastPos = { lat: +p.lat.toFixed(6), lng: +p.lng.toFixed(6), acc: Math.round(p.acc || 0), speed: p.speed || 0, heading: p.heading || 0, riderUid: uid };
  const pos = { ...lastPos, updatedAt: serverTimestamp() };
  $("rGps").textContent = `📡 GPS ON · ±${pos.acc} m · ${new Date().toLocaleTimeString("en-PK", { hour: "numeric", minute: "2-digit" })}`;
  updateDoc(doc(db, "staff", uid), { lastLoc: pos }).catch(() => {});
  for (const o of riderOrders.filter(o => o.status === "out")) setDoc(doc(db, "tracking", o.id), pos).catch(e => console.warn(e.code));
}

/* ============ RIDER ============ */
let riderFirst = true;
function startRider() {
  view("rider"); riderFirst = true;
  $("onlineSw").checked = !!me.online;
  if (me.online) startGps();
  unsubs.push(onSnapshot(query(collection(db, "orders"), where("riderUid", "==", uid)), snap => {
    live(snap);
    if (!riderFirst) for (const ch of snap.docChanges()) {
      const o = ch.doc.data();
      if (ch.type === "added" && o.status === "assigned") { notify("🛵 Nayi delivery assign", `${o.size} × ${o.qty} — ${o.area || o.address}`); beep(); }
    }
    riderFirst = false;
    riderOrders = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }))
      .sort((a, b) => (toDate(a.assignedAt) || 0) - (toDate(b.assignedAt) || 0));
    if (riderOrders.some(o => o.status === "out")) startGps(); else stopGps();
    renderRider();
  }, err => { $("riderList").innerHTML = `<div class="empty">Load error (${esc(err.code)})</div>`; }));
}
$("onlineSw").onchange = async e => {
  const on = e.target.checked;
  try { await updateDoc(doc(db, "staff", uid), { online: on }); } catch (err) { toast("Error " + err.code); }
  if (on) startGps(); else stopGps();
};
function renderRider() {
  if (!me) return;
  $("rHello").textContent = `Salaam, ${me.name || "Rider"} · ${me.branch || ""}`;
  const today = new Date().toDateString();
  const doneToday = riderOrders.filter(o => o.status === "delivered" && toDate(o.deliveredAt)?.toDateString() === today);
  $("rsAssigned").textContent = riderOrders.filter(o => o.status === "assigned").length;
  $("rsOut").textContent = riderOrders.filter(o => o.status === "out").length;
  $("rsDone").textContent = doneToday.length;
  $("rsCash").textContent = Number(doneToday.reduce((s, o) => s + (+o.cashCollected || 0), 0)).toLocaleString("en-PK");
  const list = riderOrders.filter(o => ["assigned", "out"].includes(o.status));
  if (!list.length) { $("riderList").innerHTML = `<div class="empty">Abhi koi delivery assign nahi.<br>${me.online ? "Aap online hain — nayi delivery aate hi notification aayegi." : "Online switch ON karein."}</div>`; return; }
  $("riderList").innerHTML = list.map(o => {
    const dest = o.location ? `${o.location.lat},${o.location.lng}` : encodeURIComponent(`${o.address}, ${o.area || ""}, Karachi`);
    return `<div class="card order s-${esc(o.status)}">
      <div class="ohead"><h3>${esc(o.size)} × ${esc(o.qty)} — ${esc(o.name)}</h3><span class="badge b-${esc(o.status)}">${esc(STATUS[o.status])}</span></div>
      <div class="meta">
        <div><b>${shortId(o.id)}</b> · ${esc(o.orderType)}${o.regulator ? " + regulator" : ""}${o.business ? " · " + esc(o.business) : ""}</div>
        <div>🏠 ${esc(o.address)}${o.area ? ", " + esc(o.area) : ""}</div>
        ${o.notes ? `<div>📝 ${esc(o.notes)}</div>` : ""}
        <div>💰 <b>${o.total ? money(o.total) : "Rate confirm nahi"}</b> collect karna hai</div>
        ${!o.location ? `<div style="color:var(--red)">⚠ Customer ne pin nahi lagaya — call kar ke rasta poochein</div>` : ""}
      </div>
      <div class="oact">
        <a class="btn btn-ghost btn-sm" href="tel:${esc(o.phone)}">📞 Call</a>
        <a class="btn btn-wa btn-sm" href="${waLink(o.phone, `Assalam o Alaikum, Star LPG rider ${me.name || ""} — aap ka cylinder le kar aa raha hoon.`)}">WhatsApp</a>
        <a class="btn btn-ghost btn-sm" href="https://www.google.com/maps/dir/?api=1&destination=${dest}&travelmode=two-wheeler" target="_blank" rel="noopener">🧭 Navigate</a>
        ${o.status === "assigned" ? `<button class="btn btn-flame btn-sm" data-start="${o.id}">🛵 Delivery shuru</button>` : ""}
        ${o.status === "out" ? `<button class="btn btn-navy btn-sm" data-done="${o.id}">✅ Delivered</button>` : ""}
      </div></div>`;
  }).join("");
}
$("riderList").addEventListener("click", async e => {
  const s = e.target.closest("[data-start]"), d = e.target.closest("[data-done]");
  if (s) {
    s.disabled = true;
    await startGps();
    try {
      await updateDoc(doc(db, "orders", s.dataset.start), { status: "out", outAt: serverTimestamp(), updatedAt: serverTimestamp() });
      if (lastPos) setDoc(doc(db, "tracking", s.dataset.start), { ...lastPos, updatedAt: serverTimestamp() }).catch(() => {}); // foran pehli location
      toast("Customer ko live tracking dikh rahi hai"); lastSent = 0;
    }
    catch (err) { toast("Error " + err.code); s.disabled = false; }
  }
  if (d) deliveredModal(riderOrders.find(o => o.id === d.dataset.done));
});

function deliveredModal(o) {
  if (!o) return;
  openModal(`<h2>Delivered — ${shortId(o.id)}</h2>
    <p class="sub">${esc(o.size)} × ${esc(o.qty)} · ${esc(o.name)}</p>
    <div class="field"><label for="mCash">Cash collect kiya (Rs.)</label><input id="mCash" inputmode="numeric" value="${o.total || ""}"></div>
    <label class="switch" style="margin-bottom:12px"><input type="checkbox" id="mEmpty" ${o.orderType === "Refill" ? "checked" : ""}> Khali cylinder wapas liya</label>
    <div class="field"><label for="mNote">Note (optional)</label><input id="mNote"></div>`,
  "✅ Confirm delivered", async () => {
    await updateDoc(doc(db, "orders", o.id), {
      status: "delivered", deliveredAt: serverTimestamp(), updatedAt: serverTimestamp(),
      cashCollected: parseInt($("mCash").value.replace(/\D/g, "")) || 0, emptyReceived: $("mEmpty").checked, riderNote: $("mNote").value.trim()
    });
    toast("Shabash! Delivery mukammal");
  });
}

/* ============ MANAGER / ADMIN ============ */
let opsTab = "orders", firstOrders = true, ridersMap = null, riderMarkers = {};
function startOps() {
  view("ops");
  const isAdmin = me.role === "admin";
  document.querySelectorAll(".adminOnly").forEach(x => x.classList.toggle("hidden", !isAdmin));
  $("fBranch").innerHTML = `<option value="">Sab branches</option>` + BRANCHES.map(b => `<option>${b}</option>`).join("");
  if (!isAdmin && me.branch) $("fBranch").value = me.branch;
  firstOrders = true;
  unsubs.push(onSnapshot(query(collection(db, "orders"), orderBy("createdAt", "desc"), limit(isAdmin ? 1500 : 500)), snap => {
    live(snap);
    if (!firstOrders) for (const ch of snap.docChanges()) {
      const o = ch.doc.data();
      if (ch.type === "added" && o.status === "new" && (!me.branch || isAdmin || o.branch === me.branch)) {
        notify("🔥 Naya order " + shortId(ch.doc.id), `${o.size} × ${o.qty} — ${o.name}, ${o.area || o.branch}`); beep();
      }
    }
    firstOrders = false;
    orders = snap.docs.map(d => ({ id: d.id, ...d.data({ serverTimestamps: "estimate" }) }));
    renderOrders(); if (opsTab === "reports") renderReports();
  }, err => { $("orderList").innerHTML = `<div class="empty">Orders load nahi hue (${esc(err.code)})</div>`; }));
  unsubs.push(onSnapshot(collection(db, "staff"), snap => {
    staff = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (opsTab === "riders") renderRiders();
    if (opsTab === "staff") renderStaff();
  }));
  askNotif();
}
async function askNotif() {
  const LN = native("LocalNotifications");
  try { if (LN) await LN.requestPermissions(); else if ("Notification" in window && Notification.permission === "default") await Notification.requestPermission(); } catch (e) {}
}
let actx;
function beep() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    [0, .25, .5].forEach(t => { const o = actx.createOscillator(), g = actx.createGain(); o.frequency.value = 880; o.connect(g); g.connect(actx.destination); g.gain.setValueAtTime(.2, actx.currentTime + t); o.start(actx.currentTime + t); o.stop(actx.currentTime + t + .15); });
    navigator.vibrate?.([200, 100, 200]);
  } catch (e) {}
}

$("opsTabs").addEventListener("click", e => {
  const b = e.target.closest("button[data-tab]"); if (!b) return;
  opsTab = b.dataset.tab;
  document.querySelectorAll("#opsTabs button").forEach(x => x.setAttribute("aria-current", String(x === b)));
  ["orders", "riders", "rates", "reports", "staff"].forEach(t => $("t-" + t).classList.toggle("hidden", t !== opsTab));
  window.scrollTo(0, 0);
  if (opsTab === "riders") renderRiders();
  if (opsTab === "reports") renderReports();
  if (opsTab === "staff") renderStaff();
});
["fBranch", "fStatus"].forEach(id => $(id).addEventListener("change", renderOrders));
$("fSearch").addEventListener("input", renderOrders);

function renderOrders() {
  const br = $("fBranch").value, st = $("fStatus").value, q = $("fSearch").value.trim().toLowerCase();
  const inB = orders.filter(o => !br || o.branch === br);
  const today = new Date().toDateString();
  $("stNew").textContent = inB.filter(o => o.status === "new").length;
  $("stConf").textContent = inB.filter(o => o.status === "confirmed").length;
  $("stOut").textContent = inB.filter(o => ["assigned", "out"].includes(o.status)).length;
  $("stToday").textContent = inB.filter(o => o.status === "delivered" && toDate(o.deliveredAt || o.updatedAt)?.toDateString() === today).length;
  const nNew = inB.filter(o => o.status === "new").length;
  $("newDot").textContent = nNew; $("newDot").classList.toggle("hidden", !nNew);

  let list = inB.filter(o => st === "" ? true : st === "active" ? ACTIVE.includes(o.status) : o.status === st);
  if (q) list = list.filter(o => [o.name, o.phone, shortId(o.id), o.area, o.business].join(" ").toLowerCase().includes(q));
  if (!list.length) { $("orderList").innerHTML = `<div class="empty">Yahan koi order nahi.</div>`; return; }
  $("orderList").innerHTML = list.slice(0, 200).map(orderCard).join("");
}
function orderCard(o) {
  const mins = toDate(o.createdAt) ? Math.round((Date.now() - toDate(o.createdAt)) / 60000) : null;
  const late = o.status === "new" && mins > 10;
  const map = o.location ? `https://maps.google.com/?q=${o.location.lat},${o.location.lng}` : "";
  const A = (to, label, cls = "btn-navy") => `<button class="btn ${cls} btn-sm" data-id="${o.id}" data-act="${to}">${label}</button>`;
  const acts = {
    new: A("confirm", "✔ Confirm + rate") + A("cancel", "✖ Cancel", "btn-red"),
    confirmed: A("assign", "🛵 Rider assign") + A("cancel", "✖", "btn-red"),
    assigned: A("out", "🚚 Out") + A("assign", "↺ Rider badlein", "btn-ghost") + A("cancel", "✖", "btn-red"),
    out: A("track", "📍 Live track", "btn-ghost") + A("delivered", "✅ Delivered") + A("cancel", "✖", "btn-red"),
    delivered: "", cancelled: A("reopen", "↺ Reopen", "btn-ghost")
  }[o.status] || "";
  return `<div class="card order s-${esc(o.status)}">
    <div class="ohead"><h3>${esc(o.size)} × ${esc(o.qty)} — ${esc(o.name)}</h3><span class="badge b-${esc(o.status)}">${esc(STATUS[o.status] || o.status)}</span></div>
    <div class="meta">
      <div><b>${shortId(o.id)}</b> · ${esc(fmtTime(o.createdAt))} · ${esc(o.branch)} ${late ? `<b style="color:var(--red)">· ${mins} min se wait</b>` : ""}</div>
      <div>${esc(o.orderType)}${o.regulator ? " + regulator" : ""} · ${esc(o.customerType)}${o.business ? " · " + esc(o.business) : ""} · ${esc(o.source || "")}</div>
      <div>📞 ${esc(o.phone)}</div>
      <div>🏠 ${esc(o.address)}${o.area ? ", " + esc(o.area) : ""}${o.location ? " · 📍pin" : ""}</div>
      ${o.notes ? `<div>📝 ${esc(o.notes)}</div>` : ""}
      ${o.total ? `<div>💰 ${money(o.rate)} × ${esc(o.qty)}${o.extra ? " + " + money(o.extra) : ""} = <b>${money(o.total)}</b>${o.etaMin ? ` · ETA ${o.etaMin} min` : ""}</div>` : o.quotedRate ? `<div>App rate: ${money(o.quotedRate)}</div>` : ""}
      ${o.riderName ? `<div>🛵 ${esc(o.riderName)}</div>` : ""}
      ${o.status === "delivered" ? `<div>✅ ${esc(fmtTime(o.deliveredAt))} · Cash ${money(o.cashCollected)} · ${o.emptyReceived ? "khali liya" : "khali NAHI liya"}${o.rating ? ` · ${"★".repeat(o.rating)}` : ""}</div>` : ""}
      ${o.feedback ? `<div>💬 ${esc(o.feedback)}</div>` : ""}
    </div>
    <div class="oact">
      <a class="btn btn-ghost btn-sm" href="tel:${esc(o.phone)}">Call</a>
      <a class="btn btn-wa btn-sm" href="${waLink(o.phone)}">WA</a>
      ${map ? `<a class="btn btn-ghost btn-sm" href="${map}" target="_blank" rel="noopener">📍</a>` : ""}
      ${acts}
    </div></div>`;
}
$("orderList").addEventListener("click", e => {
  const b = e.target.closest("button[data-act]"); if (!b) return;
  const o = orders.find(x => x.id === b.dataset.id); if (!o) return;
  ({ confirm: confirmModal, assign: assignModal, track: trackModal, delivered: mgrDelivered,
     out: () => setStatus(o, { status: "out", outAt: serverTimestamp() }),
     cancel: () => cancelModal(o), reopen: () => setStatus(o, { status: "new", cancelledAt: deleteField(), cancelReason: deleteField() }) }[b.dataset.act])(o);
});
async function setStatus(o, data) {
  try { await updateDoc(doc(db, "orders", o.id), { ...data, updatedAt: serverTimestamp(), updatedBy: me.name || uid }); }
  catch (err) { toast("Update fail: " + err.code); throw err; }
}

function confirmModal(o) {
  const sz = SIZES.find(s => s.v === o.size);
  const p = priceFor(sz, settings, o.orderType === "New cylinder");
  const rate = o.rate || p?.each || o.quotedRate || "";
  openModal(`<h2>Confirm — ${shortId(o.id)}</h2>
    <p class="sub">${esc(o.size)} × ${esc(o.qty)} · ${esc(o.orderType)}${o.regulator ? " + regulator" : ""} · ${esc(o.name)}</p>
    ${p ? `<p class="sub">Aaj: gas ${money(p.gas)} (${sz.kg} KG × Rs. ${p.rate})${o.orderType === "New cylinder" ? (p.empty === null ? " + khali cylinder ka rate set nahi" : ` + khali cylinder ${money(p.empty)}`) : ""}</p>` : ""}
    <div class="row2">
      <div class="field"><label for="mRate">Rate / cylinder (Rs.)</label><input id="mRate" inputmode="numeric" value="${rate}"></div>
      <div class="field"><label for="mExtra">Extra (regulator + delivery)</label><input id="mExtra" inputmode="numeric" value="${o.extra ?? ((o.regulator ? (+settings.regulatorPrice || 0) : 0) + (o.orderType === "New cylinder" ? 0 : (o.deliveryCharge ?? (+settings.deliveryRefill || 0))) || "")}"></div>
    </div>
    <div class="field"><label for="mEta">Delivery kitne minute mein?</label><input id="mEta" inputmode="numeric" value="${o.etaMin || 45}"></div>
    <div class="notice" id="mTotal"></div>
    <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="mWa" checked> Customer ko WhatsApp par bhi bhejein</label>`,
  "✔ Confirm order", async () => {
    const r = parseInt($("mRate").value.replace(/\D/g, "")) || 0, x = parseInt($("mExtra").value.replace(/\D/g, "")) || 0, eta = parseInt($("mEta").value) || null;
    if (!r) { toast("Rate likhein"); throw new Error("rate"); }
    const total = r * (o.qty || 1) + x;
    await setStatus(o, { status: "confirmed", rate: r, extra: x, total, etaMin: eta, confirmedAt: serverTimestamp() });
    if ($("mWa").checked) window.open(waLink(o.phone, `Assalam o Alaikum ${o.name}, Star LPG se.\nAap ka order ${shortId(o.id)} confirm ho gaya ✅\n${o.size} × ${o.qty}: ${money(r)} × ${o.qty}${x ? " + " + money(x) : ""} = ${money(total)}\nDelivery ~${eta || 45} minute mein. Star LPG app mein rider ko live track karein.`), "_blank");
  });
  const upd = () => { const r = +$("mRate").value.replace(/\D/g, "") || 0, x = +$("mExtra").value.replace(/\D/g, "") || 0; $("mTotal").innerHTML = `Total: <b>${money(r * (o.qty || 1) + x)}</b>`; };
  ["mRate", "mExtra"].forEach(id => $(id).addEventListener("input", upd)); upd();
}

function assignModal(o) {
  const bl = branchLoc[o.branch];
  const riders = staff.filter(s => s.role === "rider" && s.active).map(s => {
    const load = orders.filter(x => x.riderUid === s.id && ["assigned", "out"].includes(x.status)).length;
    const age = toDate(s.lastLoc?.updatedAt) ? (Date.now() - toDate(s.lastLoc.updatedAt)) / 60000 : null;
    const dist = s.lastLoc && (o.location || bl) ? km(s.lastLoc, o.location || bl) : null;
    return { ...s, load, age, dist };
  }).sort((a, b) => (b.branch === o.branch) - (a.branch === o.branch) || (b.online === true) - (a.online === true) || a.load - b.load || (a.dist ?? 99) - (b.dist ?? 99));
  if (!riders.length) { toast("Koi active rider nahi — admin se rider add karwayein"); return; }
  openModal(`<h2>Rider assign — ${shortId(o.id)}</h2><p class="sub">${esc(o.branch)} · ${esc(o.area || o.address)}</p>
    <div style="display:grid;gap:8px">${riders.map((r, i) => `
      <label class="card" style="margin:0;display:flex;gap:10px;align-items:center;cursor:pointer;padding:12px">
        <input type="radio" name="mRider" value="${r.id}" ${i === 0 ? "checked" : ""} style="width:auto">
        <span style="flex:1"><b>${esc(r.name)}</b> <span class="pill ${r.online ? "on" : ""}">${r.online ? "online" : "offline"}</span><br>
        <small class="sub">${esc(r.branch || "-")} · ${r.load} active${r.dist != null ? ` · ~${r.dist.toFixed(1)} km` : ""}${r.age != null ? ` · ${Math.round(r.age)} min pehle` : ""}</small></span></label>`).join("")}</div>`,
  "🛵 Assign", async () => {
    const r = riders.find(x => x.id === document.querySelector("input[name=mRider]:checked")?.value);
    if (!r) throw new Error("none");
    await setStatus(o, { status: "assigned", riderUid: r.id, riderName: r.name || "", riderPhone: r.phone || "", assignedAt: serverTimestamp() });
    toast(`${r.name} ko assign kar diya`);
  });
}
function cancelModal(o) {
  openModal(`<h2>Cancel — ${shortId(o.id)}</h2><div class="field"><label for="mWhy">Wajah</label>
    <select id="mWhy"><option>Customer ne mana kar diya</option><option>Phone nahi utha</option><option>Area delivery range se bahar</option><option>Stock nahi</option><option>Duplicate order</option><option>Other</option></select></div>`,
  "✖ Cancel order", () => setStatus(o, { status: "cancelled", cancelReason: $("mWhy").value, cancelledAt: serverTimestamp(), cancelledBy: "staff" }));
}
function mgrDelivered(o) {
  openModal(`<h2>Delivered — ${shortId(o.id)}</h2>
    <div class="field"><label for="mCash">Cash collect (Rs.)</label><input id="mCash" inputmode="numeric" value="${o.total || ""}"></div>
    <label class="switch" style="margin-bottom:10px"><input type="checkbox" id="mEmpty" checked> Khali cylinder wapas aaya</label>`,
  "✅ Delivered", () => setStatus(o, { status: "delivered", deliveredAt: serverTimestamp(), cashCollected: parseInt($("mCash").value.replace(/\D/g, "")) || 0, emptyReceived: $("mEmpty").checked }));
}
function trackModal(o) {
  openModal(`<h2>Live — ${shortId(o.id)}</h2><p class="sub">${esc(o.riderName || "")} → ${esc(o.area || o.address)}</p><div id="mMap" class="map" style="height:320px"></div><div class="sub" id="mEtaTxt" style="margin-top:8px"></div>`, null);
  const m = L.map("mMap").setView([24.9, 67.08], 13);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(m);
  let rm = null; const pts = [];
  if (o.location) pts.push(L.marker([o.location.lat, o.location.lng]).addTo(m).bindTooltip("Customer").getLatLng());
  const u = onSnapshot(doc(db, "tracking", o.id), s => {
    const p = s.data(); if (!p?.lat) { $("mEtaTxt").textContent = "Rider ki location abhi nahi aayi"; return; }
    if (rm) rm.setLatLng([p.lat, p.lng]); else rm = L.circleMarker([p.lat, p.lng], { radius: 10, color: "#2F6FD6", fillOpacity: .9 }).addTo(m).bindTooltip("Rider");
    m.fitBounds(L.latLngBounds([...pts, rm.getLatLng()]), { padding: [30, 30], maxZoom: 16 });
    const d = o.location ? km(p, o.location) : null;
    $("mEtaTxt").textContent = `Last update ${fmtTime(p.updatedAt)}` + (d != null ? ` · ~${(d * 1.35).toFixed(1)} km baaqi` : "");
  });
  modalCleanup = () => { u(); m.remove(); };
}

/* ---- Riders live map ---- */
function renderRiders() {
  const riders = staff.filter(s => s.role === "rider" && s.active);
  if (!ridersMap) {
    ridersMap = L.map("ridersMap").setView([24.92, 67.09], 12);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap" }).addTo(ridersMap);
    for (const b of BRANCHES) L.circleMarker([branchLoc[b].lat, branchLoc[b].lng], { radius: 7, color: "#0B2545", fillColor: "#F26B1D", fillOpacity: 1 }).addTo(ridersMap).bindTooltip(b);
  }
  setTimeout(() => ridersMap.invalidateSize(), 50);
  const pts = [];
  for (const r of riders) {
    if (!r.lastLoc?.lat) continue;
    const ll = [r.lastLoc.lat, r.lastLoc.lng]; pts.push(ll);
    const label = `${r.name}${r.online ? "" : " (offline)"} · ${fmtTime(r.lastLoc.updatedAt)}`;
    if (riderMarkers[r.id]) riderMarkers[r.id].setLatLng(ll).setTooltipContent(label);
    else riderMarkers[r.id] = L.circleMarker(ll, { radius: 9, color: "#fff", weight: 2, fillColor: r.online ? "#2F6FD6" : "#9AA3B2", fillOpacity: 1 }).addTo(ridersMap).bindTooltip(label);
    riderMarkers[r.id].setStyle({ fillColor: r.online ? "#2F6FD6" : "#9AA3B2" });
  }
  if (pts.length && !ridersMap._fitted) { ridersMap.fitBounds(pts, { padding: [40, 40], maxZoom: 14 }); ridersMap._fitted = true; }
  const today = new Date().toDateString();
  $("ridersList").innerHTML = riders.length ? riders.map(r => {
    const mine = orders.filter(o => o.riderUid === r.id);
    const act = mine.filter(o => ["assigned", "out"].includes(o.status)).length;
    const done = mine.filter(o => o.status === "delivered" && toDate(o.deliveredAt)?.toDateString() === today);
    return `<div class="card"><div class="ohead"><h3>${esc(r.name)}</h3><span class="pill ${r.online ? "on" : ""}">${r.online ? "online" : "offline"}</span></div>
      <div class="meta"><div>${esc(r.branch || "-")} · ${act} active · aaj ${done.length} delivered · cash ${money(done.reduce((s, o) => s + (+o.cashCollected || 0), 0))}</div>
      <div>Last GPS: ${esc(fmtTime(r.lastLoc?.updatedAt)) || "—"}</div></div>
      <div class="oact"><a class="btn btn-ghost btn-sm" href="tel:${esc(r.phone)}">Call</a><a class="btn btn-wa btn-sm" href="${waLink(r.phone)}">WA</a></div></div>`;
  }).join("") : `<div class="empty">Koi active rider nahi.</div>`;
}

/* ---- Rates ---- */
/* ---- Rates (admin) ---- */
$("rateFields").innerHTML = `
  <div class="field"><label for="rt_gas">Gas rate — Rs. per KG</label><input id="rt_gas" inputmode="decimal"></div>
  <div class="field"><label for="rt_reg">Regulator (Rs.)</label><input id="rt_reg" inputmode="numeric"></div>
  <div class="field"><label for="rt_del">Refill delivery charge (Rs.)</label><input id="rt_del" inputmode="numeric"><small class="sub">Naye cylinder par delivery free</small></div>
  <p class="sub" style="grid-column:1/-1;margin:6px 0 4px"><b>Khali cylinder ki qeemat</b> (sirf "New cylinder" order par lagti hai, gas alag)</p>` +
  SIZES.map(s => `<div class="field"><label for="rt_${s.key}">${s.v} ${s.kind}</label><input id="rt_${s.key}" inputmode="numeric"></div>`).join("");
function ratePreview() {
  const pub = { gasRate: +$("rt_gas").value || 0, empty: Object.fromEntries(SIZES.map(s => [s.key, +$("rt_" + s.key).value.replace(/\D/g, "") || 0])) };
  $("ratePreview").innerHTML = pub.gasRate ? `<table><tr><th>Size</th><th class="n">Refill + delivery</th><th class="n">Naya cylinder</th></tr>${SIZES.map(s => {
    const r = priceFor(s, pub, false), n = priceFor(s, pub, true);
    const d = +$("rt_del").value.replace(/\D/g, "") || 0;
    return `<tr><td>${s.v} ${s.kind}</td><td class="n">${money(r.gas + d)}</td><td class="n">${pub.empty[s.key] ? money(n.each) : "—"}</td></tr>`; }).join("")}</table>` : "";
}
function fillRates() {
  if ($("ratesForm").contains(document.activeElement)) return;
  $("rt_gas").value = settings.gasRate ?? "";
  $("rt_reg").value = settings.regulatorPrice ?? "";
  $("rt_del").value = settings.deliveryRefill ?? "";
  SIZES.forEach(s => $("rt_" + s.key).value = settings.empty?.[s.key] ?? "");
  $("notice").value = settings.notice || "";
  $("rateStamp").textContent = settings.ratesUpdatedAt ? `Aakhri update: ${fmtTime(settings.ratesUpdatedAt)}${settings.ratesUpdatedBy ? " · " + settings.ratesUpdatedBy : ""}` : "";
  ratePreview();
}
$("ratesForm").addEventListener("input", ratePreview);
$("ratesForm").onsubmit = async e => {
  e.preventDefault();
  const gas = parseFloat($("rt_gas").value);
  if (!gas || gas < 50 || gas > 2000) { toast("Gas rate per KG sahi likhein (e.g. 440)"); return; }
  const empty = {}; SIZES.forEach(s => { const v = parseInt($("rt_" + s.key).value.replace(/\D/g, "")); if (v) empty[s.key] = v; });
  if (!confirm(`Gas Rs. ${gas}/KG save karein? Customer app mein foran naye rate dikhenge.`)) return;
  try {
    await setDoc(doc(db, "settings", "public"), { gasRate: gas, empty, regulatorPrice: parseInt($("rt_reg").value.replace(/\D/g, "")) || 0, deliveryRefill: parseInt($("rt_del").value.replace(/\D/g, "")) || 0,
      notice: $("notice").value.trim(), ratesUpdatedAt: serverTimestamp(), ratesUpdatedBy: me.name || "" }, { merge: true });
    toast("Rates save ho gaye");
  } catch (err) { toast("Save fail: " + err.code); }
};

/* ---- Reports ---- */
$("rRange").onchange = renderReports;
function renderReports() {
  const days = +$("rRange").value, from = new Date(); from.setHours(0, 0, 0, 0); from.setDate(from.getDate() - (days - 1));
  const br = me.role === "admin" ? "" : me.branch;
  const L = orders.filter(o => toDate(o.createdAt) >= from && (!br || o.branch === br));
  const del = L.filter(o => o.status === "delivered"), can = L.filter(o => o.status === "cancelled");
  const sum = (a, f) => a.reduce((s, o) => s + (+f(o) || 0), 0);
  const durs = del.map(o => (toDate(o.deliveredAt) - toDate(o.createdAt)) / 60000).filter(x => x > 0 && x < 1440);
  const rated = del.filter(o => o.rating);
  const group = (arr, key) => { const m = {}; for (const o of arr) { const k = key(o) || "—"; (m[k] = m[k] || []).push(o); } return m; };
  const tbl = (title, m, cols) => `<div class="card"><h2>${title}</h2><table><tr>${cols.map(c => `<th class="${c[2] || ""}">${c[0]}</th>`).join("")}</tr>${Object.entries(m).sort((a, b) => b[1].length - a[1].length).map(([k, a]) => `<tr>${cols.map(c => `<td class="${c[2] || ""}">${c[1](k, a)}</td>`).join("")}</tr>`).join("")}</table></div>`;
  const revenue = sum(del, o => o.total), cash = sum(del, o => o.cashCollected);
  const kg = sum(del, o => parseFloat(o.size) * (o.qty || 1));
  $("reportBox").innerHTML = `
    <div class="stats">
      <div class="stat"><b>${L.length}</b><span>Orders</span></div>
      <div class="stat"><b>${del.length}</b><span>Delivered</span></div>
      <div class="stat"><b>${can.length}</b><span>Cancelled</span></div>
      <div class="stat"><b>${durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length) : "—"}</b><span>Avg min</span></div>
    </div>
    <div class="card"><div class="meta" style="font-size:1rem;color:var(--ink)">
      <div>💰 Sale (confirmed totals): <b>${money(revenue)}</b></div>
      <div>💵 Cash collect (riders): <b>${money(cash)}</b>${revenue - cash ? ` · farq <b style="color:var(--red)">${money(revenue - cash)}</b>` : ""}</div>
      <div>⚖️ Gas delivered: <b>${kg.toLocaleString("en-PK", { maximumFractionDigits: 1 })} KG</b></div>
      <div>⭐ Avg rating: <b>${rated.length ? (sum(rated, o => o.rating) / rated.length).toFixed(1) : "—"}</b> (${rated.length})</div>
      <div>🔁 Khali cylinder NAHI aaye: <b>${del.filter(o => o.orderType === "Refill" && o.emptyReceived === false).length}</b></div>
    </div><div class="oact"><a class="btn btn-wa btn-sm" id="shareRep" href="#">WhatsApp summary</a></div></div>
    ${tbl("Branch wise", group(L, o => o.branch), [["Branch", k => esc(k)], ["Orders", (k, a) => a.length, "n"], ["Deliv.", (k, a) => a.filter(o => o.status === "delivered").length, "n"], ["Sale", (k, a) => money(sum(a.filter(o => o.status === "delivered"), o => o.total)), "n"]])}
    ${tbl("Rider wise", group(del, o => o.riderName), [["Rider", k => esc(k)], ["Deliv.", (k, a) => a.length, "n"], ["Cash", (k, a) => money(sum(a, o => o.cashCollected)), "n"], ["★", (k, a) => { const r = a.filter(o => o.rating); return r.length ? (sum(r, o => o.rating) / r.length).toFixed(1) : "—"; }, "n"]])}
    ${tbl("Size wise (delivered)", group(del, o => o.size), [["Size", k => esc(k)], ["Orders", (k, a) => a.length, "n"], ["Cyl.", (k, a) => sum(a, o => o.qty), "n"]])}
    ${tbl("Cancel wajah", group(can, o => o.cancelReason || o.cancelledBy), [["Wajah", k => esc(k)], ["", (k, a) => a.length, "n"]])}`;
  $("shareRep").href = waLink("", `Star LPG report — ${$("rRange").selectedOptions[0].text}${br ? " · " + br : ""}\nOrders: ${L.length} | Delivered: ${del.length} | Cancelled: ${can.length}\nSale: ${money(revenue)} | Cash: ${money(cash)}\nGas: ${kg.toFixed(1)} KG`);
}

/* ---- Staff admin ---- */
function renderStaff() {
  if (me.role !== "admin") return;
  const order = { pending: 0, rider: 1, manager: 2, admin: 3 };
  const list = [...staff].sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9) || String(a.name).localeCompare(b.name));
  $("staffList").innerHTML = `<div class="card"><h2>Staff (${list.length})</h2><p class="sub">Naya staff app mein "Account banayein" se signup kare — phir yahan role aur branch set karke Save dabayein.</p></div>` +
    list.map(s => `<div class="card" ${s.role === "pending" ? 'style="border-color:var(--flame);background:#FFF8F2"' : ""}>
      <div class="ohead"><h3>${esc(s.name)}${s.id === uid ? " (aap)" : ""}</h3><span class="pill ${s.active ? "on" : ""}">${s.role === "pending" ? "NAYA" : s.active ? "active" : "band"}</span></div>
      <div class="meta"><div>${esc(s.email)} · ${esc(s.phone)}</div></div>
      <div class="row2" style="margin-top:10px">
        <select data-f="role" data-u="${s.id}">${["pending", "rider", "manager", "admin"].map(r => `<option ${s.role === r ? "selected" : ""}>${r}</option>`).join("")}</select>
        <select data-f="branch" data-u="${s.id}"><option value="">— branch —</option>${BRANCHES.map(b => `<option ${s.branch === b ? "selected" : ""}>${b}</option>`).join("")}</select>
      </div>
      <div class="oact"><label class="switch"><input type="checkbox" data-f="active" data-u="${s.id}" ${s.active ? "checked" : ""} ${s.id === uid ? "disabled" : ""}> Active</label>
        <button class="btn btn-navy btn-sm" data-save="${s.id}" style="margin-left:auto">Save</button></div></div>`).join("");
}
$("staffList").addEventListener("click", async e => {
  const b = e.target.closest("[data-save]"); if (!b) return;
  const id = b.dataset.save, get = f => document.querySelector(`[data-f=${f}][data-u="${id}"]`);
  const role = get("role").value, data = { role, branch: get("branch").value, active: role !== "pending" && get("active").checked };
  if (role !== "pending" && !get("active").checked && !confirm("Active OFF hai — account band rahega. Theek hai?")) return;
  if (role === "rider" && !data.branch) return toast("Rider ki branch select karein");
  try { await updateDoc(doc(db, "staff", id), data); toast("Save ho gaya"); } catch (err) { toast("Error " + err.code); }
});
function renderBranchLoc() {
  if (!$("branchLocBox")) return;
  $("branchLocBox").innerHTML = BRANCHES.map(b => {
    const p = branchLoc[b], set = settings.branchLoc?.[b];
    return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--line)">
      <div><b>${b}</b><div class="sub" style="margin:0">${p.lat.toFixed(4)}, ${p.lng.toFixed(4)} ${set ? "✓" : "(andaza — set karein)"}</div></div>
      <button class="btn btn-ghost btn-sm" data-bloc="${b}">📍 Meri location set</button></div>`;
  }).join("");
}
$("branchLocBox").addEventListener("click", async e => {
  const b = e.target.closest("[data-bloc]"); if (!b) return;
  if (!confirm(`Kya aap abhi ${b.dataset.bloc} shop par hain? Yeh location save hogi.`)) return;
  try {
    const G = native("Geolocation"); let p;
    if (G) { await G.requestPermissions(); p = await G.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000 }); }
    else p = await new Promise((res, rej) => navigator.geolocation.getCurrentPosition(res, rej, { enableHighAccuracy: true, timeout: 20000 }));
    await setDoc(doc(db, "settings", "public"), { branchLoc: { [b.dataset.bloc]: { lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) } } }, { merge: true });
    toast("Branch location save");
  } catch (err) { toast("Location nahi mili: " + (err.code || err.message)); }
});

/* ============ PUSH (optional — google-services.json + @capacitor/push-notifications chahiye) ============ */
let pushDone = false;
async function registerPush() {
  const P = native("PushNotifications"); if (!P || pushDone) return; pushDone = true;
  try {
    if ((await P.requestPermissions()).receive !== "granted") return;
    P.addListener("registration", t => setDoc(doc(db, "pushTokens", uid), { token: t.value, app: "staff", updatedAt: serverTimestamp() }).catch(() => {}));
    await P.register();
  } catch (e) { console.warn("push", e); }
}

/* ============ MODAL ============ */
let modalCleanup = null;
function openModal(html, okLabel, onOk) {
  const f = $("modalForm");
  f.innerHTML = html + `<div class="oact"><button type="button" class="btn btn-ghost" id="mClose" style="flex:1">${okLabel ? "Wapas" : "Band karein"}</button>${okLabel ? `<button class="btn btn-navy" style="flex:1" id="mOk">${okLabel}</button>` : ""}</div>`;
  $("modal").classList.remove("hidden");
  const close = () => { $("modal").classList.add("hidden"); f.innerHTML = ""; if (modalCleanup) { modalCleanup(); modalCleanup = null; } };
  $("mClose").onclick = close;
  f.onsubmit = async e => {
    e.preventDefault(); if (!onOk) return;
    $("mOk").disabled = true;
    try { await onOk(); close(); } catch (err) { console.warn(err); $("mOk").disabled = false; }
  };
}
const App = native("App");
if (App) App.addListener("backButton", () => { if (!$("modal").classList.contains("hidden")) $("mClose").click(); else App.minimizeApp(); });
