/* Star LPG — shared config (same file in customer/www and staff/www) */
export const FIREBASE_CONFIG = {
  apiKey: "AIzaSyC6qaa58nu-xDdpF1RcRm98z9DE41chDSI",
  authDomain: "star-lpg-karachi.firebaseapp.com",
  projectId: "star-lpg-karachi",
  storageBucket: "star-lpg-karachi.firebasestorage.app",
  messagingSenderId: "328210989772",
  appId: "1:328210989772:web:9f55d41229c2e7f44f7869"
};
export const FB = "https://www.gstatic.com/firebasejs/10.12.2/";   // web: CDN (Android app: ./vendor/)
export const WA_NUMBER = "923008599961";
export const PHONE = "0300-8599961";
export const ADDRESS = "Plot 177/1, Shop No 3, Main National Stadium Road, Dalmia, Karachi";

export const SIZES = [
  { v: "5 KG",    kg: 5,    kind: "Fiber", key: "r5",   img: "hd-5kg-yellow.webp",  sub: "Chhota ghar" },
  { v: "10 KG",   kg: 10,   kind: "Fiber", key: "r10",  img: "hd-10kg-orange.webp", sub: "Family" },
  { v: "13 KG",   kg: 13,   kind: "Fiber", key: "r13",  img: "hd-13kg-red.webp",    sub: "Bari family" },
  { v: "11.8 KG", kg: 11.8, kind: "Steel", key: "r118", img: "",                    sub: "Steel ghar" },
  { v: "45.4 KG", kg: 45.4, kind: "Steel", key: "r45",  img: "45kg-red.webp",       sub: "Commercial" }
];
/* Qeemat: gas = KG × aaj ka gas rate; naya cylinder = gas + khali cylinder ki qeemat.
   Sab rates admin app (Rates tab) se settings/public mein badalte hain. */
export function priceFor(sz, pub, isNew) {
  const rate = +(pub?.gasRate) || 0;
  if (!sz || !rate) return null;
  const gas = Math.round(sz.kg * rate);
  const empty = isNew ? (+(pub?.empty?.[sz.key]) || null) : 0;
  return { rate, gas, empty, each: empty === null ? null : gas + empty };
}

export const BRANCHES = ["Dalmia Road", "Saadi Town", "SITE / Orangi"];
/* Approximate pins — admin app se "Set to my location" daba kar exact kar dein */
export const DEFAULT_BRANCH_LOC = {
  "Dalmia Road":   { lat: 24.9010, lng: 67.0870 },
  "Saadi Town":    { lat: 24.9530, lng: 67.1880 },
  "SITE / Orangi": { lat: 24.9300, lng: 67.0150 }
};
export const DELIVERY_RADIUS_KM = 10;

export const STATUS = {
  new: "Order mil gaya", confirmed: "Confirmed", assigned: "Rider assign",
  out: "Rastay mein", delivered: "Delivered", cancelled: "Cancelled"
};
export const FLOW = ["new", "confirmed", "assigned", "out", "delivered"];

export const shortId = id => "SL-" + String(id).slice(0, 6).toUpperCase();
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const money = n => "Rs. " + Number(n || 0).toLocaleString("en-PK");
export const toDate = ts => ts?.toDate ? ts.toDate() : (ts instanceof Date ? ts : null);
export const fmtTime = ts => { const d = toDate(ts); return d ? d.toLocaleString("en-PK", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : ""; };
export const waLink = (phone, text) => {
  const n = String(phone || "").replace(/\D/g, "").replace(/^0/, "92");
  return `https://wa.me/${n}` + (text ? "?text=" + encodeURIComponent(text) : "");
};

export function km(a, b) {
  if (!a || !b) return null;
  const R = 6371, r = x => x * Math.PI / 180;
  const dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/* Road distance ≈ straight line × 1.35; Karachi bike avg ~20 km/h; +2 min handover */
export function etaMinutes(rider, dest, speedMs) {
  const d = km(rider, dest); if (d == null) return null;
  const road = d * 1.35;
  const kmh = Math.max(15, Math.min(35, (speedMs || 0) * 3.6 || 20));
  return { km: road, min: Math.max(1, Math.round(road / kmh * 60 + 2)) };
}

/* Native plugins when running inside the Android app, null in a browser */
export const native = name => {
  const C = window.Capacitor;
  if (!C || !C.isNativePlatform || !C.isNativePlatform()) return null;
  try { return C.registerPlugin(name); } catch (e) { return null; }
};
export async function notify(title, body) {
  const LN = native("LocalNotifications");
  try {
    if (LN) {
      const p = await LN.requestPermissions();
      if (p.display !== "granted") return;
      await LN.schedule({ notifications: [{ id: Math.floor(Math.random() * 2e9), title, body }] });
    } else if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, icon: "icon-192.png" });
    }
  } catch (e) { console.warn("notify", e); }
}
export function toast(msg) {
  const t = document.createElement("div"); t.className = "toast"; t.textContent = msg;
  document.body.appendChild(t); setTimeout(() => t.remove(), 2800);
}
