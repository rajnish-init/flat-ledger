/**
 * Flat Ledger backend — paste this whole file into Extensions → Apps Script
 * of your Google Sheet, then Deploy → New deployment → Web app
 * (Execute as: Me, Who has access: Anyone).
 *
 * Optional: set a flat PIN below. Everyone types it once on their phone.
 * Leave it as "" for no PIN.
 */
const FLAT_PIN = "";

const MEMBER_COLS = ["id", "name"];
const ENTRY_COLS = ["id", "type", "date", "amount", "desc", "paidBy", "split", "member", "from", "to", "createdAt"];
const TYPES = ["expense", "advance", "payment"];

function doGet() {
  return json_({ ok: true, app: "flat-ledger" });
}

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: "bad_request" }); }
  if (FLAT_PIN && String(req.pin || "") !== String(FLAT_PIN)) return json_({ ok: false, error: "pin" });

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(15000);
    if (req.action === "add") addEntries_(req.entries || []);
    else if (req.action === "delete") deleteEntry_(String(req.id || ""));
    else if (req.action === "saveMembers") saveMembers_(req.members || []);
    else if (req.action !== "get") return json_({ ok: false, error: "bad_action" });
    return json_({ ok: true, ...readAll_() });
  } catch (err) {
    return json_({ ok: false, error: "server", message: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/** Optional: run once from the editor to create the two tabs. */
function setup() { sheet_("Members", MEMBER_COLS); sheet_("Entries", ENTRY_COLS); }

// ---------- helpers ----------
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function sheet_(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sh.setFrozenRows(1);
    if (name === "Entries") sh.getRange("C:C").setNumberFormat("@"); // keep dates as plain text
  }
  return sh;
}

function rows_(sh, cols) {
  const last = sh.getLastRow();
  if (last < 2) return [];
  const tz = SpreadsheetApp.getActiveSpreadsheet().getSpreadsheetTimeZone();
  return sh.getRange(2, 1, last - 1, cols.length).getValues().map(function (r) {
    const o = {};
    cols.forEach(function (c, i) {
      let v = r[i];
      if (v instanceof Date) v = Utilities.formatDate(v, tz, "yyyy-MM-dd");
      o[c] = v;
    });
    return o;
  }).filter(function (o) { return o.id !== "" && o.id != null; });
}

function readAll_() {
  const members = rows_(sheet_("Members", MEMBER_COLS), MEMBER_COLS).map(function (m) {
    return { id: String(m.id), name: String(m.name) };
  });
  const entries = rows_(sheet_("Entries", ENTRY_COLS), ENTRY_COLS).map(function (e) {
    return {
      id: String(e.id), type: String(e.type), date: String(e.date), amount: Number(e.amount) || 0,
      desc: String(e.desc || ""), paidBy: String(e.paidBy || ""),
      split: String(e.split || "").split(",").filter(String),
      member: String(e.member || ""), from: String(e.from || ""), to: String(e.to || ""),
      createdAt: Number(e.createdAt) || 0,
    };
  });
  return { members: members, entries: entries };
}

function clean_(s, max) { return String(s == null ? "" : s).slice(0, max || 80); }

function addEntries_(list) {
  if (!Array.isArray(list)) return;
  const rows = list.slice(0, 100).filter(function (e) {
    return e && TYPES.indexOf(e.type) >= 0 && Number(e.amount) > 0;
  }).map(function (e) {
    return [
      clean_(e.id, 40) || Utilities.getUuid(), e.type, clean_(e.date, 10), Math.round(Number(e.amount) * 100) / 100,
      clean_(e.desc), clean_(e.paidBy, 40), (Array.isArray(e.split) ? e.split : []).map(function (x) { return clean_(x, 40); }).join(","),
      clean_(e.member, 40), clean_(e.from, 40), clean_(e.to, 40), Number(e.createdAt) || Date.now(),
    ];
  });
  if (!rows.length) return;
  const sh = sheet_("Entries", ENTRY_COLS);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, ENTRY_COLS.length).setValues(rows);
}

function deleteEntry_(id) {
  if (!id) return;
  const sh = sheet_("Entries", ENTRY_COLS);
  const last = sh.getLastRow();
  if (last < 2) return;
  const ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (let i = ids.length - 1; i >= 0; i--) {
    if (String(ids[i][0]) === id) sh.deleteRow(i + 2);
  }
}

function saveMembers_(list) {
  if (!Array.isArray(list)) return;
  const rows = list.slice(0, 20).filter(function (m) { return m && m.id && m.name; })
    .map(function (m) { return [clean_(m.id, 40), clean_(m.name, 30)]; });
  const sh = sheet_("Members", MEMBER_COLS);
  const last = sh.getLastRow();
  if (last > 1) sh.getRange(2, 1, last - 1, MEMBER_COLS.length).clearContent();
  if (rows.length) sh.getRange(2, 1, rows.length, MEMBER_COLS.length).setValues(rows);
}
