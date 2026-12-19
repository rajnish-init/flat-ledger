/**
 * Flat Ledger backend — paste this whole file into Extensions → Apps Script
 * of your Google Sheet, then Deploy (see README.md).
 *
 * FLAT_PIN:  everyone types it once per phone. "" = no PIN.
 * ADMIN_PIN: only you. Needed to delete entries older than 15 minutes
 *            and to remove a flatmate. "" = nobody can do those from the app.
 */
const FLAT_PIN = "";
const ADMIN_PIN = "";

const FREE_DELETE_MS = 15 * 60 * 1000; // anyone may delete their fresh entry within 15 minutes

// pinHash: each person's own PIN (hashed). Clear the cell to reset it.
// left: when they moved out (kept so old entries keep their name). joined: when they were added.
const MEMBER_COLS = ["id", "name", "left", "pinHash", "joined"];
const ENTRY_COLS = ["id", "type", "date", "amount", "desc", "paidBy", "split", "member", "from", "to", "createdAt", "deletedAt", "deletedBy", "status", "addedBy", "book", "shares"];
// book "p": a personal expense or payment between some flatmates (a dinner out, a trip).
// Kept apart from the flat's balances and the kitty; sent to phones as "personal".
const LOG_COLS = ["time", "who", "action", "details", "entryId"];
// "writeoff": the admin removed someone who wasn't settled. amount = their balance (+ owed to them, − they owed),
// member = who left, split = the people who now share it.
const TYPES = ["expense", "advance", "payment", "writeoff"];
const MAX_AMOUNT = 10000000; // ₹1 crore: anything bigger is a typo

// Wrong-PIN limits, so a PIN can't be found by trying every number.
const LIMITS = { flat: [50, 600], admin: [10, 900], me: [10, 900] }; // [wrong tries allowed, seconds locked]

function doGet() {
  return json_({ ok: true, app: "flat-ledger" });
}

// Things read once per request (each Sheet call is slow).
let memo_ = {};

function doPost(e) {
  memo_ = {};
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: "bad_request" }); }
  if (FLAT_PIN) {
    if (locked_("flat")) return json_({ ok: false, error: "locked" });
    if (String(req.pin || "") !== String(FLAT_PIN)) { failed_("flat"); return json_({ ok: false, error: "pin" }); }
  }

  const writes = ["add", "delete", "restore", "confirm", "saveMembers", "member"];
  const isWrite = writes.indexOf(req.action) >= 0;
  let isAdmin = false;
  if (ADMIN_PIN && req.adminPin && (isWrite || req.action === "checkAdmin" || req.action === "resetPin")) {
    if (locked_("admin")) return json_({ ok: false, error: "locked" });
    isAdmin = String(req.adminPin) === String(ADMIN_PIN);
    if (!isAdmin) failed_("admin");
  }
  let by = clean_(req.by, 40);
  if (isWrite && !isAdmin && by && locked_("me:" + by)) return json_({ ok: false, error: "locked" });
  // Who is this, really? A name only counts if that person's own PIN matches.
  const meCheck = by ? checkMe_(by, req.myPin) : "none";
  if (isWrite && !isAdmin && meCheck !== "ok") {
    if (meCheck === "bad" && req.myPin) failed_("me:" + by);
    // Once anyone has a personal PIN, every change must come from someone who typed theirs.
    if (by || pinsInUse_()) return json_({ ok: false, error: "me_pin" });
  }
  if (meCheck !== "ok" && !isAdmin) by = ""; // unverified names aren't recorded

  // Reading needs no lock, so phones syncing in the background never make a change wait.
  const lock = req.action === "get" ? null : LockService.getScriptLock();
  let wrongPin = ""; // counted after the lock is let go
  try {
    if (lock) lock.waitLock(15000);
    let err = null;
    if (req.action === "add") err = addEntries_(req.entries || [], by, isAdmin);
    else if (req.action === "delete") err = deleteEntry_(String(req.id || ""), by, isAdmin);
    else if (req.action === "restore") err = restoreEntry_(String(req.id || ""), by, isAdmin);
    else if (req.action === "confirm") err = confirmPayment_(String(req.id || ""), req.decision === "reject" ? "rejected" : "confirmed", by, isAdmin);
    else if (req.action === "saveMembers") err = saveMembers_(req.members || [], by, isAdmin);
    else if (req.action === "member") err = memberOp_(String(req.op || ""), clean_(req.id, 40), clean_(req.name, 30).trim(), by, isAdmin);
    else if (req.action === "checkAdmin") err = isAdmin ? null : "admin";
    else if (req.action === "claim") {
      err = locked_("me:" + clean_(req.by, 40)) ? "locked" : claimMe_(clean_(req.by, 40), String(req.myPin || ""));
      if (err === "me_pin") wrongPin = "me:" + clean_(req.by, 40);
    }
    else if (req.action === "resetPin") err = isAdmin ? resetPin_(clean_(req.member, 40), clean_(req.by, 40)) : "admin";
    else if (req.action !== "get") err = "bad_action";
    if (err) return json_({ ok: false, error: err });
    return json_({ ok: true, admin: isAdmin, ...readAll_() });
  } catch (ex) {
    return json_({ ok: false, error: "server", message: String(ex) });
  } finally {
    try { if (lock) lock.releaseLock(); } catch (e2) {}
    if (wrongPin) failed_(wrongPin);
  }
}

/** Optional: run once from the editor to create the tabs. */
function setup() { sheet_("Members", MEMBER_COLS); sheet_("Entries", ENTRY_COLS); sheet_("Log", LOG_COLS); }

// ---------- helpers ----------
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sheet_(name, headers) {
  if (memo_["sheet:" + name]) return memo_["sheet:" + name];
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.setFrozenRows(1);
    if (name === "Entries") sh.getRange("C:C").setNumberFormat("@"); // keep dates as plain text
  }
  // Write any missing header cells (also upgrades sheets made by an older version).
  const have = sh.getRange(1, 1, 1, headers.length).getValues()[0];
  if (headers.some(function (h, i) { return have[i] !== h; })) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
  }
  memo_["sheet:" + name] = sh;
  return sh;
}

function rows_(sh, cols) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = memo_.tz || (memo_.tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone());
  return sh.getRange(2, 1, last - 1, cols.length).getValues().map(function (r, i) {
    const o = { _row: i + 2 };
    cols.forEach(function (c, j) {
      let v = r[j];
      if (v instanceof Date) v = c === "date" ? Utilities.formatDate(v, tz, "yyyy-MM-dd") : v.getTime();
      o[c] = v;
    });
    return o;
  });
}

// ---------- wrong-PIN limits ----------
function locked_(key) {
  const n = Number(CacheService.getScriptCache().get("fail:" + key)) || 0;
  return n >= LIMITS[key.split(":")[0]][0];
}
// Counted one at a time, so many guesses sent at once can't slip past the limit.
function failed_(key) {
  const lock = LockService.getScriptLock();
  try { lock.waitLock(10000); } catch (e) {}
  try {
    const c = CacheService.getScriptCache(), k = "fail:" + key;
    c.put(k, String((Number(c.get(k)) || 0) + 1), LIMITS[key.split(":")[0]][1]);
  } finally { try { lock.releaseLock(); } catch (e) {} }
}

// ---------- personal PINs ----------
function hashPin_(id, p) {
  return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, "flat-ledger:" + id + ":" + p));
}
function memberRow_(id) {
  const r = allMembers_().filter(function (m) { return m.id === id && !m.left; })[0];
  return r ? { sh: sheet_("Members", MEMBER_COLS), row: r } : null;
}
// "ok" when the PIN matches; "unset" when this person hasn't made one yet; "bad" otherwise.
function checkMe_(id, p) {
  const f = memberRow_(id);
  if (!f) return "bad";
  if (!f.row.pinHash) return "unset";
  return String(f.row.pinHash) === hashPin_(id, String(p || "")) ? "ok" : "bad";
}
// First time: sets the person's PIN. After that: checks it.
function claimMe_(id, p) {
  const f = memberRow_(id);
  if (!f) return "bad_request";
  if (f.row.pinHash) return String(f.row.pinHash) === hashPin_(id, p) ? null : "me_pin"; // counted by doPost
  if (!/^\d{4,8}$/.test(p)) return "pin_format";
  f.sh.getRange(f.row._row, MEMBER_COLS.indexOf("pinHash") + 1).setValue(hashPin_(id, p));
  memo_.members = null;
  log_(id, "Set personal PIN", nameOf_(allMembers_(), id), "");
  return null;
}
function resetPin_(id, by) {
  const f = memberRow_(id);
  if (!f) return "bad_request";
  f.sh.getRange(f.row._row, MEMBER_COLS.indexOf("pinHash") + 1).setValue("");
  memo_.members = null;
  log_(by, "Reset personal PIN", nameOf_(allMembers_(), id), "");
  return null;
}

function pinsInUse_() { return allMembers_().some(function (m) { return !m.left && m.pinHash; }); }

// Everyone who has ever lived in the flat, including those who moved out.
function allMembers_() {
  if (memo_.members) return memo_.members;
  return memo_.members = rows_(sheet_("Members", MEMBER_COLS), MEMBER_COLS)
    .filter(function (m) { return m.id !== "" && m.id != null; })
    .map(function (m) { return { id: String(m.id), name: String(m.name), left: Number(m.left) || 0, pinHash: String(m.pinHash || ""), joined: Number(m.joined) || 0, _row: m._row }; });
}
// People living in the flat now.
function members_() {
  return allMembers_().filter(function (m) { return !m.left; }).map(function (m) { return { id: m.id, name: m.name, hasPin: !!m.pinHash, joined: m.joined }; });
}

function nameOf_(members, id) {
  if (id === "kitty") return "Kitty";
  for (let i = 0; i < members.length; i++) if (members[i].id === id) return members[i].name;
  return id ? "Unknown" : "";
}

function money_(n) { return "₹" + (Math.round(Number(n) * 100) / 100); }

function describe_(e, members) {
  if (e.book === "p") {
    if (e.type === "expense") {
      const n = (e.split || []).length || 1;
      const head = "Personal · " + (e.desc || "Expense") + " " + money_(e.amount) + " · paid by " + nameOf_(members, e.paidBy) + " · shared by ";
      if ((e.shares || []).length) return head + e.split.map(function (id, i) { return nameOf_(members, id) + " " + money_(e.shares[i]); }).join(", ");
      return head + (e.split || []).map(function (id) { return nameOf_(members, id); }).join(", ") + " (" + money_(e.amount / n) + " each)";
    }
    return "Personal · " + nameOf_(members, e.from) + " paid " + nameOf_(members, e.to) + " " + money_(e.amount);
  }
  if (e.type === "expense") return (e.desc || "Expense") + " " + money_(e.amount) + " · paid by " + nameOf_(members, e.paidBy) + " · " + splitText_(e, members);
  if (e.type === "writeoff") {
    const n = (e.split || []).length || 1, amt = Math.abs(Number(e.amount));
    return nameOf_(members, e.member) + " left " + (e.amount < 0 ? "owing " : "being owed ") + money_(amt) + " · " +
      (e.amount < 0 ? "added to" : "taken off") + " the other " + n + " (" + money_(amt / n) + " each)";
  }
  if (e.type === "advance") return "Advance " + money_(e.amount) + " from " + nameOf_(members, e.member);
  if (e.from === "kitty") return "Kitty gave " + nameOf_(members, e.to) + " " + money_(e.amount);
  if (e.to === "kitty") return nameOf_(members, e.from) + " put " + money_(e.amount) + " into the kitty";
  return nameOf_(members, e.from) + " paid " + nameOf_(members, e.to) + " " + money_(e.amount);
}

// "split among all 6 (₹6 each)" or "split 4 ways (₹9 each) · excluding Amit, Priya"
function splitText_(e, members) {
  const ids = members.map(function (m) { return m.id; });
  const at = Number(e.createdAt) || 0;
  const current = members.filter(function (m) { return !m.left && (!at || (m.joined || 0) <= at); });
  let split = (e.split || []).filter(function (id) { return ids.indexOf(id) >= 0; });
  if (!split.length) split = current.map(function (m) { return m.id; });
  const n = split.length;
  if (!n) return "split among everyone";
  const each = " (" + money_(e.amount / n) + " each)";
  const left = current.filter(function (m) { return split.indexOf(m.id) < 0; }).map(function (m) { return m.name; });
  if (!left.length) return "split among all " + n + each;
  return "split " + n + " way" + (n === 1 ? "" : "s") + each + " · excluding " + left.join(", ");
}

function log_(by, action, details, entryId) {
  const sh = sheet_("Log", LOG_COLS);
  const who = by ? nameOf_(allMembers_(), by) : "Someone";
  sh.appendRow([new Date(), who, action, details, entryId || ""]);
}

function entryFromRow_(e) {
  return {
    id: String(e.id), type: String(e.type), date: String(e.date), amount: Number(e.amount) || 0,
    desc: String(e.desc || ""), paidBy: String(e.paidBy || ""),
    split: String(e.split || "").split(",").filter(String),
    member: String(e.member || ""), from: String(e.from || ""), to: String(e.to || ""),
    createdAt: Number(e.createdAt) || 0,
    deletedAt: Number(e.deletedAt) || 0, deletedBy: String(e.deletedBy || ""),
    status: String(e.status || ""), addedBy: String(e.addedBy || ""),
    book: e.book === "p" ? "p" : "",
    // Personal only: what each person in split owes, in the same order. Empty means equal shares.
    shares: sharesFrom_(e.shares, String(e.split || "").split(",").filter(String).length),
  };
}

function sharesFrom_(v, n) {
  const a = String(v == null ? "" : v).split(",").filter(String).map(Number);
  return a.length === n && a.every(function (x) { return isFinite(x); }) ? a : [];
}

function readAll_() {
  // Personal entries go in their own list, so an older app (which doesn't know about them) never adds them to the flat's balances.
  const entries = [], personal = [], deleted = [];
  rows_(sheet_("Entries", ENTRY_COLS), ENTRY_COLS).forEach(function (r) {
    if (r.id === "" || r.id == null) return;
    const e = entryFromRow_(r);
    (e.deletedAt ? deleted : e.book === "p" ? personal : entries).push(e);
  });
  deleted.sort(function (a, b) { return b.deletedAt - a.deletedAt; });

  const logSh = sheet_("Log", LOG_COLS);
  const last = logSh.getLastRow();
  let log = [];
  if (last > 1) {
    const n = Math.min(100, last - 1);
    log = logSh.getRange(last - n + 1, 1, n, LOG_COLS.length).getValues().reverse().map(function (r) {
      return { time: r[0] instanceof Date ? r[0].getTime() : Number(r[0]) || 0, who: String(r[1]), action: String(r[2]), details: String(r[3]), entryId: String(r[4]) };
    });
  }
  const all = allMembers_();
  const former = all.filter(function (m) { return m.left; }).map(function (m) { return { id: m.id, name: m.name, left: m.left, joined: m.joined }; });
  return { members: members_(), former: former, entries: entries, personal: personal, deleted: deleted.slice(0, 50), log: log, now: Date.now(), freeDeleteMs: FREE_DELETE_MS, features: ["shares"] };
}

function clean_(s, max) { return String(s == null ? "" : s).slice(0, max || 80); }

function findEntry_(id) {
  const sh = sheet_("Entries", ENTRY_COLS);
  const rows = rows_(sh, ENTRY_COLS);
  for (let i = rows.length - 1; i >= 0; i--) if (String(rows[i].id) === id) return { sh: sh, row: rows[i] };
  return null;
}

// Checks one new entry against who lives here now. Returns the cleaned entry, or null if it can't be saved.
function validEntry_(e, active, known) {
  if (!e || TYPES.indexOf(e.type) < 0) return null;
  const amt = Number(e.amount);
  if (!isFinite(amt) || Math.abs(amt) > MAX_AMOUNT) return null;
  if (e.type === "writeoff" ? amt === 0 : !(amt > 0)) return null;
  const isActive = function (id) { return active.indexOf(id) >= 0; };
  const out = {};
  for (const k in e) out[k] = e[k];
  out.book = e.book === "p" ? "p" : "";
  out.shares = []; // set below for a personal expense with unequal shares; never taken as sent
  if (out.book === "p") {
    // Personal: only expenses and payments between people. No kitty, no advances.
    if (e.type !== "expense" && e.type !== "payment") return null;
    if (e.paidBy === "kitty" || e.from === "kitty" || e.to === "kitty") return null;
  }
  // Only people living here now can share a new cost (a phone with an old list may still show someone who left).
  out.split = (Array.isArray(e.split) ? e.split : []).map(function (x) { return clean_(x, 40); })
    .filter(function (id) { return isActive(id) && id !== (e.type === "writeoff" ? e.member : null); });
  if (e.type === "expense") {
    if (e.paidBy !== "kitty" && !isActive(e.paidBy)) return null;
    if (!out.split.length) return null;
    // Personal: the people picked are the ones who owe, so never quietly drop one (the rest would owe more).
    if (out.book === "p" && (out.split.length !== (e.split || []).length || !out.split.some(function (id) { return id !== e.paidBy; }))) return null;
    // Personal, unequal: one amount per person, each above zero, adding up to the total.
    if (out.book === "p" && Array.isArray(e.shares) && e.shares.length) {
      if (e.shares.length !== out.split.length || new Set(out.split).size !== out.split.length) return null;
      out.shares = e.shares.map(function (x) { return Math.round(Number(x) * 100) / 100; });
      if (!out.shares.every(function (x) { return isFinite(x) && x > 0; })) return null;
      const sum = out.shares.reduce(function (a, x) { return a + x; }, 0);
      if (Math.abs(sum - Math.round(amt * 100) / 100) > 0.005) return null;
    }
  } else if (e.type === "advance") {
    if (!isActive(e.member)) return null;
  } else if (e.type === "payment") {
    // Someone who moved out may still settle what they owe, so they're allowed here.
    const ok = function (id) { return id === "kitty" || known.indexOf(id) >= 0; };
    if (!ok(e.from) || !ok(e.to) || e.from === e.to) return null;
  } else if (e.type === "writeoff") {
    if (!isActive(e.member) || !out.split.length) return null;
  }
  return out;
}

function addEntries_(list, by, isAdmin) {
  if (!Array.isArray(list)) return "bad_request";
  if (!isAdmin && list.some(function (e) { return e && e.type === "writeoff"; })) return "admin";
  const now = Date.now();
  const all = allMembers_();
  const active = all.filter(function (m) { return !m.left; }).map(function (m) { return m.id; });
  const known = all.map(function (m) { return m.id; });
  // The same entry sent twice (a retry after a lost reply) is saved once.
  const have = {};
  rows_(sheet_("Entries", ENTRY_COLS), ENTRY_COLS).forEach(function (r) { have[String(r.id)] = true; });
  const fresh = list.slice(0, 100).filter(function (e) { return !(e && e.id && have[clean_(e.id, 40)]); });
  if (!fresh.length) return null;
  const clean = fresh.map(function (e) { return validEntry_(e, active, known); });
  if (clean.some(function (e) { return !e; })) return "stale"; // someone in it moved out, or the amount is wrong
  const rows = clean.map(function (e, i) {
    return [
      clean_(e.id, 40) || Utilities.getUuid(), e.type, clean_(e.date, 10), Math.round(Number(e.amount) * 100) / 100,
      clean_(e.desc), clean_(e.paidBy, 40), e.split.join(","),
      clean_(e.member, 40), clean_(e.from, 40), clean_(e.to, 40), now + i, "", "",
      (e.type === "payment" && e.from && e.to && e.from !== "kitty" && e.to !== "kitty") ? "pending" : "",
      by, e.book, (e.shares || []).join(","),
    ];
  });
  const sh = sheet_("Entries", ENTRY_COLS);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, ENTRY_COLS.length).setValues(rows);
  const members = allMembers_();
  rows.forEach(function (r) {
    const e = entryFromRow_({ id: r[0], type: r[1], amount: r[3], desc: r[4], paidBy: r[5], split: r[6], member: r[7], from: r[8], to: r[9], createdAt: r[10], status: r[13], book: r[15], shares: r[16] });
    let action = e.type === "expense" ? "Expense added" : e.type === "advance" ? "Advance added" : e.type === "writeoff" ? "Balance shared out" : "Marked paid";
    let details = describe_(e, members);
    if (e.status === "pending") details += " · waiting for " + nameOf_(members, e.to) + " to confirm";
    log_(by, action, details, r[0]);
  });
  return null;
}

// Who may delete an entry in its first 15 minutes: whoever added it.
// Rows saved before "addedBy" existed fall back to the payer / advance giver / sender.
function ownerOf_(e) {
  return e.addedBy || (e.type === "expense" ? e.paidBy : e.type === "advance" ? e.member : e.from);
}

function deleteEntry_(id, by, isAdmin) {
  const f = findEntry_(id);
  if (!f || f.row.deletedAt) return null; // already gone: nothing to do
  const age = Date.now() - (Number(f.row.createdAt) || 0);
  if (!isAdmin) {
    if (age > FREE_DELETE_MS) return "admin";
    if (!by || by !== ownerOf_(entryFromRow_(f.row))) return "not_owner";
  }
  const col = ENTRY_COLS.indexOf("deletedAt") + 1;
  f.sh.getRange(f.row._row, col, 1, 2).setValues([[Date.now(), by]]);
  log_(by, "Deleted", describe_(entryFromRow_(f.row), allMembers_()), id);
  return null;
}

function restoreEntry_(id, by, isAdmin) {
  const f = findEntry_(id);
  if (!f || !f.row.deletedAt) return null;
  if (f.row.type === "writeoff" && !isAdmin) return "admin"; // sharing out a balance is the admin's call
  const col = ENTRY_COLS.indexOf("deletedAt") + 1;
  f.sh.getRange(f.row._row, col, 1, 2).setValues([["", ""]]);
  if (f.row.status === "rejected") f.sh.getRange(f.row._row, ENTRY_COLS.indexOf("status") + 1).setValue("pending");
  log_(by, "Restored", describe_(entryFromRow_(f.row), allMembers_()), id);
  return null;
}

// One change at a time (add / rename / remove), so a phone with an out-of-date list
// can never undo someone else's change or bring back a flatmate who moved out.
function memberOp_(op, id, name, by, isAdmin) {
  if (!id) return "bad_request";
  const sh = sheet_("Members", MEMBER_COLS);
  const all = rows_(sh, MEMBER_COLS).filter(function (m) { return m.id !== "" && m.id != null; });
  const row = all.filter(function (m) { return String(m.id) === id; })[0];
  if (op === "add") {
    if (!name) return "bad_request";
    if (row) return null; // already added (e.g. a retried request)
    if (all.some(function (m) { return !m.left && String(m.name).toLowerCase() === name.toLowerCase(); })) return null;
    sh.getRange(sh.getLastRow() + 1, 1, 1, MEMBER_COLS.length).setValues([[id, name, "", "", Date.now()]]);
    memo_.members = null;
    log_(by, "Added flatmate", name, "");
    return null;
  }
  if (!row || row.left) return null; // gone already: nothing to do
  if (op === "rename") {
    if (!name || name === String(row.name)) return null;
    if (all.some(function (m) { return !m.left && String(m.id) !== id && String(m.name).toLowerCase() === name.toLowerCase(); })) return "taken";
    sh.getRange(row._row, MEMBER_COLS.indexOf("name") + 1).setValue(name);
    memo_.members = null;
    log_(by, "Renamed flatmate", row.name + " → " + name, "");
    return null;
  }
  if (op === "remove") {
    if (!isAdmin) return "admin";
    sh.getRange(row._row, MEMBER_COLS.indexOf("left") + 1).setValue(Date.now());
    memo_.members = null;
    log_(by, "Removed flatmate", row.name + " · moved out, past entries kept", "");
    return null;
  }
  return "bad_request";
}

// Older phones still send the whole list. Never let that bring back someone who moved out.
function saveMembers_(list, by, isAdmin) {
  if (!Array.isArray(list)) return "bad_request";
  let next = list.slice(0, 20).filter(function (m) { return m && m.id && m.name; })
    .map(function (m) { return { id: clean_(m.id, 40), name: clean_(m.name, 30) }; });
  const all = allMembers_();
  const leftIds = all.filter(function (m) { return m.left; }).map(function (m) { return m.id; });
  next = next.filter(function (m) { return leftIds.indexOf(m.id) < 0; });
  const prev = all.filter(function (m) { return !m.left; });
  const nextIds = next.map(function (m) { return m.id; });
  const removed = prev.filter(function (m) { return nextIds.indexOf(m.id) < 0; });
  if (removed.length && !isAdmin) return "admin";

  const sh = sheet_("Members", MEMBER_COLS);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, MEMBER_COLS.length).clearContent();
  // Never drop anyone: people who were removed are kept with a "left" date, so old entries keep their name.
  const now = Date.now();
  const removedIds = removed.map(function (m) { return m.id; });
  const keep = all.filter(function (m) { return nextIds.indexOf(m.id) < 0; })
    .map(function (m) { return [m.id, m.name, m.left || (removedIds.indexOf(m.id) >= 0 ? now : ""), m.pinHash, m.joined || ""]; });
  const old = function (id) { return all.filter(function (m) { return m.id === id; })[0]; };
  const rows = next.map(function (m) { const o = old(m.id); return [m.id, m.name, "", o ? o.pinHash : "", o ? (o.joined || "") : now]; }).concat(keep);
  if (rows.length) sh.getRange(2, 1, rows.length, MEMBER_COLS.length).setValues(rows);
  memo_.members = null;

  next.forEach(function (m) {
    const old = prev.filter(function (p) { return p.id === m.id; })[0];
    if (!old) log_(by, "Added flatmate", m.name, "");
    else if (old.name !== m.name) log_(by, "Renamed flatmate", old.name + " → " + m.name, "");
  });
  removed.forEach(function (m) { log_(by, "Removed flatmate", m.name + " · moved out, past entries kept", ""); });
  return null;
}

/** The receiver (or the admin) confirms or rejects a payment someone marked as paid. */
function confirmPayment_(id, decision, by, isAdmin) {
  const f = findEntry_(id);
  if (!f || f.row.type !== "payment" || f.row.status !== "pending" || f.row.deletedAt) return null; // already handled
  if (String(f.row.to) !== by && !isAdmin) return "not_receiver";
  const members = allMembers_();
  const e = entryFromRow_(f.row);
  f.sh.getRange(f.row._row, ENTRY_COLS.indexOf("status") + 1).setValue(decision);
  if (decision === "rejected") {
    f.sh.getRange(f.row._row, ENTRY_COLS.indexOf("deletedAt") + 1, 1, 2).setValues([[Date.now(), by]]);
    log_(by, "Payment rejected", (e.book === "p" ? "Personal · " : "") + nameOf_(members, e.to) + " didn't get " + money_(e.amount) + " from " + nameOf_(members, e.from), id);
  } else {
    log_(by, "Payment confirmed", (e.book === "p" ? "Personal · " : "") + nameOf_(members, e.to) + " got " + money_(e.amount) + " from " + nameOf_(members, e.from), id);
  }
  return null;
}
