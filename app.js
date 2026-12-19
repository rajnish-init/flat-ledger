(() => {
  const API = (window.FLAT_LEDGER_API || "").trim();
  const KITTY = "kitty";
  const CACHE_KEY = "flat-ledger-cache-v1";
  const PIN_KEY = "flat-ledger-pin";
  const DEMO_KEY = "flat-ledger-demo-v1";
  const ME_KEY = "flat-ledger-usual-payer"; // remembers who usually pays on this phone
  const ID_KEY = "flat-ledger-me";          // whose phone this is (recorded with every change)
  const ADMIN_KEY = "flat-ledger-admin";    // admin PIN
  const BOOK_KEY = "flat-ledger-book";      // no longer used: the app always opens on Flat
  const POLL_MS = 15000;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const nf = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2, minimumFractionDigits: 0 });
  const r2 = (n) => Math.round(n * 100) / 100;
  const money = (n) => "₹" + nf.format(r2(Math.abs(n)));
  // "1,200" and "1,25,000" are thousands (Indian or western grouping); "12,5" is a decimal comma.
  const MAX_AMOUNT = 10000000;
  function parseAmount(v) {
    let t = String(v || "").replace(/[₹\s]/g, "");
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) || /^\d{1,2}(,\d{2})*,\d{3}(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
    else t = t.replace(",", ".");
    const n = Number(t);
    return t && isFinite(n) ? n : NaN;
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

  const S = {
    mode: API ? "loading" : "demo", // loading | synced | offline | demo
    busy: 0,
    wseq: 0,             // bumps on every change, so an older sync reply can't undo it on screen
    lastSync: 0,
    members: [],
    entries: [],
    deleted: [],
    log: [],
    serverOffset: 0,
    freeMs: 15 * 60 * 1000,
    actTab: "log",
    actOpen: false,
    whoDismissed: false,
    tab: "expense",
    month: "all",
    person: "all",
    former: [],          // flatmates who moved out: kept so old entries keep their name and maths
    formerKnown: false,  // true once the server is new enough to keep moved-out flatmates
    pendingDel: null,
    peopleOpen: false,
    ledgerLimit: 25,
    exp: { paidBy: null, split: null },
    adv: { who: null },
    // Personal book: costs only some flatmates share (a dinner out, a trip). Never touches the flat's balances.
    book: "",
    personalKnown: !API, // true once the server keeps personal entries apart (demo mode always can)
    sharesKnown: !API, // the server keeps unequal personal shares (demo mode always can)
    pexp: { paidBy: null, split: null, exact: false, shares: {} }, // shares: what's typed per person, as text
  };
  let pin = lsGet(PIN_KEY) || "";
  let dateDay = today(); // the day the date fields were last set to
  const ssGet = (k) => { try { return sessionStorage.getItem(k); } catch { return null; } };
  const ssSet = (k, v) => { try { sessionStorage.setItem(k, v); } catch {} };
  const ssDel = (k) => { try { sessionStorage.removeItem(k); } catch {} };
  const lsDel = (k) => { try { localStorage.removeItem(k); } catch {} };
  // The admin PIN is never saved on a phone: it unlocks one admin action, then it's forgotten.
  // (Older versions could remember it, so wipe any copy left behind.)
  lsDel(ADMIN_KEY); ssDel(ADMIN_KEY);
  let adminPin = "";
  let adminTimer = 0;
  let me = lsGet(ID_KEY) || "";
  const MYPIN_KEY = "flat-ledger-mypin";
  let myPin = lsGet(MYPIN_KEY) || "";
  let afterAdmin = null; // action waiting for the admin PIN

  // ---------- backend ----------
  // Give up after a while, so one lost request can't leave the app stuck on "Syncing…".
  const TIMEOUT_MS = window.FLAT_LEDGER_TIMEOUT || 30000;
  async function call(payload) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(API, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" }, // avoids a CORS preflight
        body: JSON.stringify({ by: me, myPin, ...payload, pin, adminPin }),
        redirect: "follow",
        signal: ctl.signal,
      });
    } catch (e) {
      if (e && e.name === "AbortError") { const t = new Error("timeout"); t.timeout = true; throw t; }
      throw e;
    } finally { clearTimeout(timer); }
    if (!res.ok) throw new Error("http " + res.status);
    const data = await res.json();
    if (!data.ok) { const e = new Error(data.error || "server"); e.code = data.error; throw e; }
    return data;
  }
  function apply(data) {
    S.members = data.members || [];
    S.formerKnown = Array.isArray(data.former);
    S.former = data.former || [];
    S.personalKnown = Array.isArray(data.personal);
    S.sharesKnown = (data.features || []).includes("shares");
    S.entries = (data.entries || []).concat((data.personal || []).map((e) => ({ ...e, book: "p" })));
    S.deleted = data.deleted || [];
    S.log = data.log || [];
    if (data.now) S.serverOffset = data.now - Date.now();
    if (data.freeDeleteMs) S.freeMs = data.freeDeleteMs;
    S.lastSync = Date.now();
    S.mode = "synced";
    if ($("banner").dataset.kind === "net") hideBanner();
    lsSet(CACHE_KEY, JSON.stringify({ members: S.members, former: S.former, formerKnown: S.formerKnown, entries: S.entries, personalKnown: S.personalKnown, sharesKnown: S.sharesKnown, deleted: S.deleted, log: S.log, at: S.lastSync }));
  }
  function failed(err, during, retry) {
    if (err && err.code === "pin") { showGate(pin ? "That PIN didn't work. Ask whoever set up the ledger." : ""); return; }
    if (err && err.code === "locked") { showBanner("Too many wrong PINs were tried, so the ledger is locked for a few minutes. Try again in 15 minutes.", "note"); return; }
    if (err && err.code === "taken") { showBanner("Someone else already has that name. Use a different one.", "note"); return; }
    if (err && err.code === "stale") { showBanner("That wasn't saved: someone in it has moved out, or the amount looks wrong. Check it and try again.", "note"); return; }
    if (err && err.code === "not_receiver") {
      showBanner("Only the person who received the money can confirm it. Check that \"You:\" at the top shows the right name.", "note");
      return;
    }
    if (err && err.code === "me_pin") {
      myPin = ""; lsDel(MYPIN_KEY);
      showWho(me, whoMsg());
      return;
    }
    if (err && err.code === "not_owner") {
      showAdmin("Only the person who added this entry can delete it. Anyone else needs the admin PIN.", retry && (async () => { await retry(); if (!afterAdmin) adminDone(); }));
      return;
    }
    if (err && err.code === "admin") {
      const wasWrong = !!adminPin;
      forgetAdmin();
      showAdmin(wasWrong ? "That admin PIN didn't work. Try again." : "This change needs the admin PIN.", retry && (async () => { await retry(); if (!afterAdmin) adminDone(); }));
      return;
    }
    if (err && err.code) {
      showBanner(during === "write" ? "Something went wrong on the server, so that wasn't saved. Try again." : "The ledger couldn't load just now. Showing the last saved copy.", during === "write" ? "note" : "net");
      return;
    }
    S.mode = "offline";
    if (err && err.timeout && during === "write") { showBanner("The ledger didn't answer in time. Check the copy once it syncs before adding it again: it may have saved.", "note"); return; }
    if (during === "read" && !$("banner").hidden && $("banner").dataset.kind === "note") return; // keep the more important note up
    showBanner(during === "write"
      ? "No connection, so that wasn't saved. Nothing else changed. Try again when you're online."
      : "Can't reach the ledger right now. Showing the last saved copy.", "net");
  }
  const whoMsg = () => me && S.members.some((m) => m.id === me)
    ? "Type your PIN to continue. It keeps others from making changes in your name."
    : "Pick your name and type your PIN first. Every change is saved with who made it.";
  // Changes need a name + PIN once the flat uses personal PINs (the server checks too).
  function canWrite() {
    if (S.mode === "demo" || adminPin || !S.members.some((m) => m.hasPin)) return true;
    if (S.members.some((m) => m.id === me) && myPin) return true;
    showWho(me, whoMsg());
    return false;
  }
  async function refresh() {
    if (S.mode === "demo" || S.busy) { render(); return; }
    S.busy++; render();
    const seq = S.wseq;
    try { const data = await call({ action: "get" }); if (seq === S.wseq) apply(data); } catch (e) { failed(e, "read"); }
    S.busy--; render();
  }
  // Optimistic write: change the screen now, then save; the server's reply becomes the truth.
  // If it fails, the screen goes back to how it was, so nothing looks saved that isn't.
  async function write(payload, localChange) {
    if (!canWrite()) return false;
    const before = { entries: S.entries, deleted: S.deleted, members: S.members, former: S.former };
    const my = ++S.wseq;
    localChange();
    if (S.mode === "demo") { lsSet(DEMO_KEY, JSON.stringify({ members: S.members, former: S.former, entries: S.entries, deleted: S.deleted })); render(); return true; }
    S.busy++; render();
    let ok = true, err = null;
    try { const data = await call(payload); if (my === S.wseq) apply(data); }
    catch (e) {
      ok = false; err = e;
      if (my === S.wseq) Object.assign(S, before);
      failed(e, "write", () => write(payload, localChange));
    }
    S.busy--;
    if (!ok && (err.code || err.timeout || my !== S.wseq)) await refresh();
    render();
    return ok;
  }
  const addEntries = (list) => {
    const now = Date.now() + S.serverOffset; // the server stamps the real time; this keeps the 15-minute window right meanwhile
    const withIds = list.map((e, i) => ({ id: uid(), ...e, createdAt: now + i, addedBy: me,
      status: e.type === "payment" && e.from !== KITTY && e.to !== KITTY && S.mode !== "demo" ? "pending" : "" }));
    return write({ action: "add", entries: withIds }, () => { S.entries = S.entries.concat(withIds); });
  };
  const deleteEntry = (id) => write({ action: "delete", id }, () => {
    const e = S.entries.find((x) => x.id === id);
    S.entries = S.entries.filter((x) => x.id !== id);
    if (e) S.deleted = [{ ...e, deletedAt: Date.now() + S.serverOffset, deletedBy: me }, ...S.deleted];
  });
  const restoreEntry = (id) => write({ action: "restore", id }, () => {
    const e = S.deleted.find((x) => x.id === id);
    S.deleted = S.deleted.filter((x) => x.id !== id);
    if (e) S.entries = S.entries.concat([{ ...e, deletedAt: 0, deletedBy: "" }]);
  });
  const confirmPayment = (id, decision) => write({ action: "confirm", id, decision }, () => {
    const e = S.entries.find((x) => x.id === id); if (!e) return;
    if (decision === "reject") {
      S.entries = S.entries.filter((x) => x.id !== id);
      S.deleted = [{ ...e, status: "rejected", deletedAt: Date.now() + S.serverOffset, deletedBy: me }, ...S.deleted];
    } else {
      S.entries = S.entries.map((x) => (x.id === id ? { ...x, status: "confirmed" } : x));
    }
  });
  // One change at a time, so an out-of-date phone can't undo someone else's change.
  const addMember = (name) => { const id = "m" + uid(); return write({ action: "member", op: "add", id, name }, () => { S.members = [...S.members, { id, name, joined: Date.now() + S.serverOffset }]; }); };
  const renameMember = (id, name) => write({ action: "member", op: "rename", id, name }, () => { S.members = S.members.map((m) => (m.id === id ? { ...m, name } : m)); });
  const removeMember = (id) => write({ action: "member", op: "remove", id }, () => {
    S.former = S.former.concat(S.members.filter((m) => m.id === id).map((m) => ({ ...m, left: Date.now() })));
    S.members = S.members.filter((m) => m.id !== id);
  });

  // ---------- admin PIN ----------
  const isOld = (e) => (Date.now() + S.serverOffset) - (Number(e.createdAt) || 0) > S.freeMs;
  const ownerOf = (e) => e.addedBy || (e.type === "expense" ? e.paidBy : e.type === "advance" ? e.member : e.from);
  const isMine = (e) => !!me && ownerOf(e) === me;
  const canFreeDelete = (e) => !isOld(e) && isMine(e);
  const needsAdmin = () => S.mode !== "demo" && !adminPin;
  function forgetAdmin() { clearTimeout(adminTimer); adminTimer = 0; adminPin = ""; lsDel(ADMIN_KEY); ssDel(ADMIN_KEY); }
  // Called when the admin action is finished (done, cancelled or timed out).
  function adminDone() { if (adminPin) { forgetAdmin(); render(); } }
  // If the unlocked action isn't finished within a minute, or the phone is locked / the app is left, lock again.
  function armAdmin() { clearTimeout(adminTimer); adminTimer = setTimeout(adminDone, 60000); }
  document.addEventListener("visibilitychange", () => { if (document.hidden) adminDone(); });
  function showAdmin(msg, then) {
    afterAdmin = then || null;
    $("admin-msg").textContent = msg;
    $("admin-err").textContent = "";
    $("admin-pin").value = "";
    $("admin-gate").hidden = false;
    setTimeout(() => $("admin-pin").focus(), 50);
  }
  $("admin-cancel").addEventListener("click", () => { $("admin-gate").hidden = true; afterAdmin = null; forgetAdmin(); render(); });
  $("admin-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const tryPin = $("admin-pin").value.trim();
    if (!tryPin) return;
    const btn = $("admin-submit"); btn.disabled = true;
    const prev = adminPin; adminPin = tryPin;
    try {
      await call({ action: "checkAdmin" });
      armAdmin();
      $("admin-gate").hidden = true;
      const next = afterAdmin; afterAdmin = null;
      render();
      if (next) next();
    } catch (e) {
      adminPin = prev;
      $("admin-err").textContent = e && e.code === "admin" ? "That admin PIN is wrong."
        : e && e.code === "locked" ? "Too many wrong tries. Wait 15 minutes, then try again."
        : "Couldn't check the PIN. Check your internet and try again.";
    }
    btn.disabled = false;
  });

  // ---------- whose phone ----------
  let whoPick = "";
  function showWho(pick, msg) {
    whoPick = pick && S.members.some((m) => m.id === pick) ? pick : "";
    $("who-chips").innerHTML = S.members.map((m) => `<button type="button" class="chip" data-who="${esc(m.id)}" aria-pressed="${m.id === (whoPick || me)}">${esc(m.name)}</button>`).join("");
    $("who-gate").hidden = false;
    whoStep(msg);
  }
  function whoStep(msg) {
    const m = S.members.find((x) => x.id === whoPick);
    const demo = S.mode === "demo";
    $("who-form").hidden = !m || demo;
    $("who-err").textContent = msg || "";
    if (!m || demo) return;
    $("who-label").textContent = m.hasPin ? `${m.name}'s PIN` : `Create a PIN for ${m.name} (4 to 8 digits). Keep it to yourself.`;
    $("who-forgot").hidden = !m.hasPin;
    $("who-pin").value = "";
    setTimeout(() => $("who-pin").focus(), 50);
  }
  function setMe(id, p) {
    me = id; lsSet(ID_KEY, me);
    myPin = p || ""; if (myPin) lsSet(MYPIN_KEY, myPin); else lsDel(MYPIN_KEY);
    if (!lsGet(ME_KEY)) lsSet(ME_KEY, me);
    S.exp.paidBy = null;
    $("who-gate").hidden = true;
    render();
  }
  $("who-skip").addEventListener("click", () => { S.whoDismissed = true; $("who-gate").hidden = true; });
  $("who-chips").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-who]"); if (!b) return;
    if (S.mode === "demo") { setMe(b.dataset.who, ""); return; }
    whoPick = b.dataset.who;
    document.querySelectorAll("#who-chips [data-who]").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.who === whoPick)));
    whoStep();
  });
  $("who-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const p = $("who-pin").value.trim();
    const m = S.members.find((x) => x.id === whoPick);
    if (!m) return;
    if (!/^\d{4,8}$/.test(p)) { $("who-err").textContent = "Use 4 to 8 digits."; return; }
    const btn = $("who-submit"); btn.disabled = true;
    try {
      apply(await call({ action: "claim", by: m.id, myPin: p }));
      setMe(m.id, p);
      flash(m.hasPin ? `Welcome back, ${m.name}.` : `PIN set. This phone is now ${m.name}'s.`);
    } catch (e) {
      $("who-err").textContent = e && e.code === "me_pin" ? "That PIN is wrong."
        : e && e.code === "locked" ? "Too many wrong tries. Wait 15 minutes, then try again."
        : e && e.code === "bad_action" ? "The Apps Script needs updating before PINs work (see the README)."
        : "Couldn't check the PIN. Check your internet and try again.";
    }
    btn.disabled = false;
  });
  $("who-forgot").addEventListener("click", () => {
    const m = S.members.find((x) => x.id === whoPick); if (!m) return;
    $("who-gate").hidden = true;
    const doReset = async () => {
      try { apply(await call({ action: "resetPin", member: m.id })); flash(`${m.name}'s PIN was cleared. Pick a new one.`); }
      catch (e) { failed(e, "write"); return; }
      finally { if (!afterAdmin) adminDone(); }
      showWho(m.id);
    };
    if (adminPin) doReset(); else showAdmin(`Resetting ${m.name}'s PIN needs the admin PIN.`, doReset);
  });

  // ---------- PIN gate ----------
  function showGate(msg) {
    $("gate").hidden = false;
    $("gate-err").textContent = msg || "";
    $("gate-pin").value = "";
    setTimeout(() => $("gate-pin").focus(), 50);
  }
  $("gate-form").addEventListener("submit", (ev) => {
    ev.preventDefault();
    pin = $("gate-pin").value.trim();
    lsSet(PIN_KEY, pin);
    $("gate").hidden = true;
    refresh();
  });

  // kind "net": cleared by the next good sync. Other notes stay up for a while so they can be read.
  function showBanner(t, kind) {
    const b = $("banner"); b.textContent = t; b.hidden = false; b.dataset.kind = kind || "net";
    clearTimeout(showBanner.t);
    if (b.dataset.kind !== "net") showBanner.t = setTimeout(hideBanner, 12000);
  }
  function hideBanner() { $("banner").hidden = true; }

  // ---------- maths ----------
  const nameOf = (id) => id === KITTY ? "Kitty" : (S.members.find((m) => m.id === id)?.name || S.former.find((m) => m.id === id)?.name || "Removed person");
  const allIds = () => S.members.map((m) => m.id);                       // living here now
  const knownIds = () => allIds().concat(S.former.map((m) => m.id));     // plus those who moved out

  const isPending = (e) => e.type === "payment" && e.status === "pending";
  const isP = (e) => e.book === "p";
  const inBook = (e) => isP(e) === (S.book === "p");
  const personal = () => S.book === "p";
  // What one person owes for a personal expense: their own amount if it was split unequally, else an equal part.
  const unequal = (e) => Array.isArray(e.shares) && e.shares.length > 0 && e.shares.length === (e.split || []).length;
  function shareOf(e, id) {
    const split = e.split || [], i = split.indexOf(id);
    if (i < 0) return 0;
    return unequal(e) ? Number(e.shares[i]) || 0 : (Number(e.amount) || 0) / split.length;
  }

  // Personal book: each pair settles between themselves, so nobody is told to pay someone
  // they never went out with.
  function pcompute(includePending) {
    const b = {}, pair = new Map(); // pair "a|b" (a < b): > 0 means a owes b
    const person = (id) => (b[id] = b[id] || { paid: 0, share: 0, sent: 0, recv: 0 });
    S.members.concat(S.former).forEach((m) => person(m.id));
    const owe = (from, to, amt) => {
      if (!from || !to || from === to || !amt) return;
      const k = from < to ? from + "|" + to : to + "|" + from;
      pair.set(k, (pair.get(k) || 0) + (from < to ? amt : -amt));
    };
    let spent = 0;
    for (const e of S.entries) {
      if (!isP(e)) continue;
      const amt = Number(e.amount) || 0;
      if (e.type === "expense") {
        const split = (e.split || []).filter(Boolean);
        if (!split.length) continue;
        spent += amt;
        person(e.paidBy).paid += amt;
        split.forEach((id) => { const s = shareOf(e, id); person(id).share += s; owe(id, e.paidBy, s); });
      } else if (e.type === "payment") {
        if (isPending(e) && !includePending) continue;
        person(e.from).sent += amt; person(e.to).recv += amt;
        owe(e.to, e.from, amt); // paying back means you now owe that much less
      }
    }
    for (const id in b) { const x = b[id]; x.net = x.paid + x.sent - x.share - x.recv; }
    const debts = [];
    for (const [k, v] of pair) {
      const [x, y] = k.split("|");
      if (Math.abs(v) > 0.009) debts.push(v > 0 ? { from: x, to: y, amount: r2(v) } : { from: y, to: x, amount: r2(-v) });
    }
    return { b, debts, spent };
  }
  function compute(includePending) {
    const b = {};
    S.members.concat(S.former).forEach((m) => (b[m.id] = { adv: 0, paid: 0, share: 0, sent: 0, recv: 0, adj: 0 }));
    let kittyIn = 0, kittyOut = 0, spent = 0;
    for (const e of S.entries) {
      if (isP(e)) continue; // personal entries have their own maths (pcompute)
      const amt = Number(e.amount) || 0;
      if (e.type === "expense") {
        spent += amt;
        if (e.paidBy === KITTY) kittyOut += amt;
        else if (b[e.paidBy]) b[e.paidBy].paid += amt;
        let split = (e.split || []).filter((id) => b[id]);
        if (!split.length) split = allIds();
        if (split.length) split.forEach((id) => (b[id].share += amt / split.length));
      } else if (e.type === "advance") {
        kittyIn += amt;
        if (b[e.member]) b[e.member].adv += amt;
      } else if (e.type === "writeoff") {
        // Someone left with balance `amt` (+ owed to them, − they owed). They go to 0;
        // the people in `split` each take amt / n, so the total across everyone is unchanged.
        const split = (e.split || []).filter((id) => b[id] && id !== e.member);
        if (!split.length) continue;
        if (b[e.member]) b[e.member].adj -= amt;
        split.forEach((id) => (b[id].adj += amt / split.length));
      } else if (e.type === "payment") {
        if (isPending(e) && !includePending) continue;
        if (e.from === KITTY) kittyOut += amt; else if (b[e.from]) b[e.from].sent += amt;
        if (e.to === KITTY) kittyIn += amt; else if (b[e.to]) b[e.to].recv += amt;
      }
    }
    for (const id in b) { const x = b[id]; x.net = x.adv + x.paid + x.sent - x.share - x.recv + x.adj; }
    return { b, kitty: kittyIn - kittyOut, kittyIn, kittyOut, spent };
  }

  function settle(c) {
    const nets = S.members.map((m) => ({ id: m.id, net: c.b[m.id].net }))
      .concat(S.former.filter((m) => Math.abs(c.b[m.id].net) > 0.009).map((m) => ({ id: m.id, net: c.b[m.id].net })));
    nets.push({ id: KITTY, net: -c.kitty });
    const kLast = (a, b) => (a.id === KITTY) - (b.id === KITTY) || b.net - a.net;
    const cred = nets.filter((n) => n.net > 0.009).map((n) => ({ ...n })).sort(kLast);
    const debt = nets.filter((n) => n.net < -0.009).map((n) => ({ id: n.id, net: -n.net })).sort(kLast);
    const out = []; let i = 0, j = 0;
    while (i < debt.length && j < cred.length) {
      const x = Math.min(debt[i].net, cred[j].net);
      if (x > 0.009) out.push({ from: debt[i].id, to: cred[j].id, amount: r2(x) });
      debt[i].net -= x; cred[j].net -= x;
      if (debt[i].net < 0.01) i++;
      if (cred[j].net < 0.01) j++;
    }
    return out;
  }

  // ---------- chips ----------
  function sanitize() {
    const ids = allIds();
    const usual = ids.includes(lsGet(ME_KEY)) ? lsGet(ME_KEY) : me;
    const fix = (o) => {
      if (o.paidBy !== KITTY && !ids.includes(o.paidBy)) o.paidBy = ids.includes(usual) ? usual : (ids[0] || null);
      if (o.split) { o.split = o.split.filter((id) => ids.includes(id)); if (!o.split.length || o.split.length === ids.length) o.split = null; }
    };
    fix(S.exp);
    if (!ids.includes(S.adv.who)) S.adv.who = ids[0] || null;
    // Personal: no kitty, and the split is whoever you pick (it starts with the payer and stays as you left it).
    const p = S.pexp;
    if (!ids.length) return; // not loaded yet: decide the starting split once the names are here
    if (!ids.includes(p.paidBy)) p.paidBy = ids.includes(me) ? me : ids.includes(usual) ? usual : (ids[0] || null);
    p.split = p.split ? p.split.filter((id) => ids.includes(id)) : (p.paidBy ? [p.paidBy] : []);
  }
  const exp = () => (personal() ? S.pexp : S.exp);
  const groups = {
    "exp-paid": { obj: exp, key: "paidBy", multi: false, kitty: true },
    "exp-split": { obj: exp, key: "split", multi: true },
    "adv-who": { obj: () => S.adv, key: "who", multi: false },
  };
  function chipHTML(g) {
    const G = groups[g]; const o = G.obj(); const v = o[G.key];
    const sel = G.multi ? (v || allIds()) : [v];
    let h = S.members.map((m) => `<button type="button" class="chip" data-g="${g}" data-id="${esc(m.id)}" aria-pressed="${sel.includes(m.id)}">${esc(m.name)}</button>`).join("");
    if (G.kitty && h && !personal()) h += `<button type="button" class="chip k" data-g="${g}" data-id="${KITTY}" aria-pressed="${v === KITTY}">Kitty (advance money)</button>`;
    return h || `<span class="hint">Add flatmates first.</span>`;
  }
  function toggleChip(g, id) {
    const G = groups[g]; if (!G) return; const o = G.obj();
    if (!G.multi) { o[G.key] = id; if (g === "exp-paid" && id !== KITTY) lsSet(ME_KEY, id); }
    else if (personal()) { // personal split: any set of people, even none while picking
      const cur = new Set(o[G.key] || []);
      if (id === "__all") allIds().forEach((x) => cur.add(x)); else if (cur.has(id)) cur.delete(id); else cur.add(id);
      o[G.key] = [...cur];
    }
    else if (id === "__all") o[G.key] = null;
    else {
      const cur = new Set(o[G.key] || allIds());
      if (cur.has(id)) { if (cur.size === 1) return; cur.delete(id); } else cur.add(id);
      o[G.key] = cur.size === S.members.length ? null : [...cur];
    }
    render();
  }

  // ---------- render ----------
  function ago(t, server) {
    const s = Math.round((Date.now() + (server ? S.serverOffset : 0) - t) / 1000);
    if (s < 20) return "just now";
    if (s < 90) return "1 min ago";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    if (s < 172800) return "yesterday";
    return new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  }

  const LOCK_SVG = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;
  const ACTION_CLASS = {
    Added: "add", "Expense added": "add", "Advance added": "add", "Added flatmate": "add",
    "Marked paid": "wait", "Payment confirmed": "add", "Payment rejected": "del",
    Deleted: "del", "Removed flatmate": "del", Restored: "res", "Renamed flatmate": "res",
  };

  // Names of flatmates left out of an expense's split ([] when split among everyone).
  function excludedOf(e) {
    if (!e || e.type !== "expense" || isP(e)) return [];
    const known = knownIds();
    const split = (e.split || []).filter((id) => known.includes(id));
    const at = Number(e.createdAt) || 0; // someone who moved in later wasn't left out
    return split.length ? S.members.filter((m) => !split.includes(m.id) && (!at || (Number(m.joined) || 0) <= at)).map((m) => m.name) : [];
  }
  const exclPill = (names) => names.length ? ` <span class="excl">(excl. ${esc(names.join(", "))})</span>` : "";

  // Older log rows may lack an entry id: match "Milk ₹36 · paid by Rajnish" to an expense instead.
  function guessEntry(details) {
    const d = String(details || "");
    return [...S.entries, ...S.deleted].find((e) => e.type === "expense" &&
      d.startsWith(`${e.desc || "Expense"} ₹${Math.round(e.amount * 100) / 100} · paid by ${nameOf(e.paidBy)}`));
  }

  function renderActivity() {
    const card = $("activity");
    const connected = S.mode !== "demo";
    // Flat and Personal each have their own activity: a change belongs to the book of the entry it's about
    // (flatmate and PIN changes go with the flat).
    const byId = new Map([...S.entries, ...S.deleted].map((e) => [e.id, e]));
    const logIsP = (l) => { const e = byId.get(l.entryId); return e ? isP(e) : /^Personal · /.test(l.details || ""); };
    const logs = S.log.filter((l) => logIsP(l) === personal());
    const dels = S.deleted.filter(inBook);
    const showN = S.actOpen ? 30 : 3;
    $("act-tabs").hidden = !S.actOpen;
    $("act-toggle").textContent = S.actOpen ? "Show less" : "See all";
    $("act-toggle").hidden = !S.actOpen && logs.length <= 3 && !dels.length;
    $("act-toggle").setAttribute("aria-expanded", String(S.actOpen));
    document.querySelectorAll("[data-atab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.atab === S.actTab)));
    $("del-count").textContent = dels.length ? ` (${dels.length})` : "";
    $("act-title").textContent = personal() ? "Latest personal activity" : "Latest activity";

    let h = "";
    if (S.actOpen && S.actTab === "deleted") {
      h = dels.length ? dels.slice(0, 30).map((e) => {
        const what = e.type === "expense" ? (e.desc || "Expense") : e.type === "advance" ? `Advance from ${nameOf(e.member)}` : e.type === "writeoff" ? `${nameOf(e.member)} moved out` : `${nameOf(e.from)} → ${nameOf(e.to)}`;
        return `<div class="act-row"><span class="act-tag del">${e.status === "rejected" ? "Rejected" : "Deleted"}</span><span class="act-what"><b>${esc(what)}</b> ${money(Math.abs(Number(e.amount) || 0))}${exclPill(excludedOf(e))}<span class="meta">${e.status === "rejected" ? "not received, says" : "by"} ${esc(e.deletedBy ? nameOf(e.deletedBy) : "someone")} · ${esc(ago(e.deletedAt, true))}</span></span>
          <button type="button" class="btn small ghost" data-act="restore" data-id="${esc(e.id)}">Restore</button></div>`;
      }).join("") : `<p class="empty">Nothing deleted. Deleted entries show up here so they can be restored.</p>`;
    } else if (!connected) {
      h = `<p class="empty">Changes are recorded here once the app is connected to your Google Sheet.</p>`;
    } else if (!logs.length) {
      h = `<p class="empty">${personal() ? "No personal changes yet." : "No changes yet."} Every entry added or removed will show here, with who did it.</p>`;
    } else {
      h = logs.slice(0, showN).map((l) => `<div class="act-row"><span class="act-tag ${ACTION_CLASS[l.action] || ""}">${esc(l.action)}</span><span class="act-what">${esc(String(l.details || "").replace(/^Personal · /, "").replace(/ · excluding .*$/, ""))}${exclPill(excludedOf(byId.get(l.entryId) || guessEntry(l.details)))}<span class="meta">${esc(l.who || "Someone")} · ${esc(ago(l.time, true))}</span></span></div>`).join("");
    }
    card.innerHTML = h;
  }

  // "What was it?" suggestions: past expense items, most-bought first
  let itemsSig = "";
  function renderItems() {
    const seen = new Map(); // lower-case name -> {name, n, last}
    for (const e of S.entries) {
      if (e.type !== "expense" || !inBook(e)) continue;
      const name = String(e.desc || "").trim().replace(/\s+/g, " ");
      if (!name) continue;
      const k = name.toLowerCase();
      const t = Number(e.createdAt) || 0;
      const it = seen.get(k) || { name, n: 0, last: 0 };
      it.n++;
      if (t >= it.last) { it.last = t; it.name = name; } // show the latest spelling
      seen.set(k, it);
    }
    const items = [...seen.values()]
      .sort((a, b) => b.n - a.n || b.last - a.last || a.name.localeCompare(b.name))
      .slice(0, 60).map((it) => it.name);
    const sig = items.join("\n");
    if (sig === itemsSig) return; // don't rebuild while someone may be picking
    itemsSig = sig;
    $("e-items").innerHTML = items.map((x) => `<option value="${esc(x)}"></option>`).join("");
  }

  // Exact amounts (personal): one box per person who shared it. Rebuilt only when that list changes,
  // so a background sync never wipes what someone is typing.
  let sharesSig = null;
  function renderShares(on) {
    const box = $("e-shares");
    box.hidden = !on;
    const ids = on ? S.members.map((m) => m.id).filter((id) => (S.pexp.split || []).includes(id)) : [];
    const sig = S.pexp.paidBy + "/" + ids.map((id) => id + ":" + nameOf(id)).join("|");
    if (sig === sharesSig) return;
    sharesSig = sig;
    box.innerHTML = ids.map((id) => `<label class="share-row"><span>${esc(nameOf(id))}${id === S.pexp.paidBy ? ` <span class="hint">(paid)</span>` : ""}</span>
      <span class="amount-box"><input inputmode="decimal" placeholder="0" data-share="${esc(id)}" value="${esc(S.pexp.shares[id] || "")}" aria-label="${esc(nameOf(id))}'s share"></span></label>`).join("");
  }
  function typedShares() {
    const out = {};
    for (const id of S.pexp.split || []) { const v = parseAmount(S.pexp.shares[id]); out[id] = v > 0 ? v : 0; }
    return out;
  }

  function render() {
    rollDate();
    if (!S.personalKnown) S.book = ""; // the Apps Script must be updated before personal entries can be kept apart
    sanitize();
    const c = compute();
    const P_ = personal();
    const pc = P_ ? pcompute() : null;
    const noPeople = S.members.length === 0;
    const loading = S.mode === "loading" && !S.entries.length && !S.members.length;
    const setup = noPeople && !loading;

    // which book: the flat's shared costs, or personal ones between some of you
    $("book-tabs").hidden = !S.personalKnown || noPeople;
    document.querySelectorAll("[data-book]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.book === S.book)));
    $("book-hint").hidden = !P_;
    $("bal-title").textContent = P_ ? "Personal balances" : "Who owes what";
    $("settle-sub").textContent = P_ ? "Each pair settles between themselves" : "Fewest payments to clear everything";
    $("ledger-title").textContent = P_ ? "Personal copy" : "The copy";
    $("add-tabs").hidden = P_;
    document.body.dataset.ledger = S.book; // colours only; not "data-book", which marks the switch buttons
    $("split-label").textContent = P_ ? "Who shared it?" : "Split between";
    $("e-desc").placeholder = P_ ? "Dinner, movie, cab…" : "Vegetables, milk, gas cylinder…";
    if (P_) S.tab = "expense";

    // layout + flatmates panel (open for first-time setup, folded away after)
    $("grid").classList.toggle("setup", setup);
    const pOpen = setup || S.peopleOpen;
    $("people-body").hidden = !pOpen;
    $("people-card").classList.toggle("open", pOpen);
    $("people-title").textContent = setup ? "Start here: add your flatmates" : "Flatmates";
    $("people-hint").hidden = !setup;
    $("people-toggle").hidden = setup || loading;
    $("people-toggle").textContent = S.peopleOpen ? "Done" : "Edit";
    $("people-toggle").setAttribute("aria-expanded", String(pOpen));

    // status
    const label = S.busy ? "Syncing…" :
      { loading: "Opening…", synced: "Synced " + ago(S.lastSync), offline: "Offline · tap to retry", demo: "Demo · this phone only" }[S.mode];
    $("status").innerHTML = `<span class="dot ${S.mode === "synced" && !S.busy ? "live" : ""}"></span><span></span>`;
    $("status").lastChild.textContent = label;
    $("demo-note").hidden = S.mode !== "demo";

    // whose phone + activity strip
    const meValid = S.members.some((m) => m.id === me);
    $("me-chip").hidden = noPeople;
    $("me-chip").textContent = meValid ? `You: ${nameOf(me)}` : "Who are you?";
    const pinsOn = S.members.some((m) => "hasPin" in m); // the Apps Script supports personal PINs
    if (!noPeople && S.mode === "synced" && !S.whoDismissed && $("who-gate").hidden && $("gate").hidden && $("admin-gate").hidden) {
      if (!meValid) showWho();
      else if (pinsOn && !myPin) { S.whoDismissed = true; showWho(me); }
    }
    renderActivity();
    renderItems();

    const spent = P_ ? pc.spent : c.spent;
    $("totals").textContent = spent ? `Total spent ${money(spent)}` : "";

    // balances
    let bh = "";
    if (loading) bh = `<p class="empty">Loading the ledger…</p>`;
    else if (P_ && !noPeople) {
      const used = S.entries.some(isP);
      if (!used) bh = `<p class="empty">Nothing here yet. When a few of you go out and one person pays, add it here and pick who shared it. It's kept apart from the flat's balances and the kitty.</p>`;
      else {
        const show = S.members.concat(S.former.filter((m) => Math.abs(pc.b[m.id]?.net || 0) > 0.009));
        bh = show.map((m) => {
          const x = pc.b[m.id]; const n = r2(x.net);
          const cls = n > 0.009 ? "pos" : n < -0.009 ? "neg" : "zero";
          const tag = cls === "pos" ? "Gets back" : cls === "neg" ? "Owes" : "All square";
          const parts = [];
          if (x.paid) parts.push(`Paid ${money(x.paid)}`);
          if (x.share) parts.push(`Share ${money(x.share)}`);
          const settled = x.sent - x.recv;
          if (Math.abs(settled) > 0.009) parts.push(`${settled > 0 ? "Settled out" : "Settled in"} ${money(settled)}`);
          return `<div class="bal ${cls}"><span class="who">${esc(m.name)}</span><span class="tag">${tag}</span><span class="net num">${cls === "zero" ? "₹0" : money(n)}</span><span class="brk num">${parts.join(" · ") || "Nothing yet"}</span></div>`;
        }).join("");
      }
    }
    else if (noPeople) bh = `<p class="empty">Start by adding the people in your flat under <b>Flatmates</b>. Then add each expense or advance as it happens, and this box will show who gets money back and who owes.</p>`;
    else {
      bh = S.members.map((m) => {
        const x = c.b[m.id]; const n = r2(x.net);
        const cls = n > 0.009 ? "pos" : n < -0.009 ? "neg" : "zero";
        const tag = cls === "pos" ? "Gets back" : cls === "neg" ? "Owes" : "All square";
        const parts = [];
        if (x.adv) parts.push(`Advance ${money(x.adv)}`);
        if (x.paid) parts.push(`Paid ${money(x.paid)}`);
        parts.push(`Share ${money(x.share)}`);
        const settled = x.sent - x.recv;
        if (Math.abs(settled) > 0.009) parts.push(`${settled > 0 ? "Settled out" : "Settled in"} ${money(settled)}`);
        if (Math.abs(x.adj) > 0.009) parts.push(`Moved-out share ${x.adj > 0 ? "+" : "−"}${money(Math.abs(x.adj))}`);
        return `<div class="bal ${cls}"><span class="who">${esc(m.name)}</span><span class="tag">${tag}</span><span class="net num">${cls === "zero" ? "₹0" : money(n)}</span><span class="brk num">${parts.join(" · ")}</span></div>`;
      }).join("");
      const kshort = c.kitty < -0.009;
      bh += `<div class="bal kitty"><span class="who">Kitty</span><span class="tag" style="color:var(--accent)">${kshort ? "Short by" : "Cash left"}</span><span class="net num">${money(c.kitty)}</span><span class="brk num">In ${money(c.kittyIn)} · Out ${money(c.kittyOut)}</span></div>`;
    }
    $("balances").innerHTML = bh;

    for (const g in groups) { const el = $("c-" + g); if (el) el.innerHTML = chipHTML(g); }
    const amt = parseAmount($("e-amount").value);
    const exact = P_ && S.sharesKnown && S.pexp.exact;
    $("e-mode").hidden = !(P_ && S.sharesKnown);
    document.querySelectorAll("[data-pmode]").forEach((b) => b.setAttribute("aria-selected", String((b.dataset.pmode === "exact") === !!S.pexp.exact)));
    renderShares(exact);
    $("e-amount").required = !exact; // with exact amounts, a blank total means "whatever they add up to"
    if (P_) {
      const sp = S.pexp.split || [], payer = S.pexp.paidBy;
      const owers = sp.filter((id) => id !== payer);
      if (!sp.length) $("e-hint").textContent = "Tap everyone who shared it (include yourself if you did).";
      else if (!owers.length) $("e-hint").textContent = `Tap who ${nameOf(payer)} paid for.`;
      else if (exact) {
        const typed = typedShares();
        const sum = r2(sp.reduce((t, id) => t + (typed[id] || 0), 0));
        const total = amt > 0 ? r2(amt) : sum;
        const owes = owers.filter((id) => typed[id] > 0).map((id) => `${nameOf(id)} owes ${nameOf(payer)} ${money(typed[id])}`);
        $("e-amount").placeholder = !(amt > 0) && sum > 0 ? String(sum) : "0";
        $("e-hint").textContent = !sum ? "Type each person's share. Leave the amount blank to use their total."
          : Math.abs(sum - total) < 0.005 ? `Total ${money(total)}. ${owes.join(", ")}.`
          : sum < total ? `${money(total - sum)} still to share out (${money(sum)} of ${money(total)}).`
          : `${money(sum - total)} too much: the shares add up to ${money(sum)}, but the amount is ${money(total)}.`;
      }
      else $("e-hint").textContent = amt > 0 ? `${money(amt / sp.length)} each. ${owers.map(nameOf).join(", ")} ${owers.length === 1 ? "owes" : "each owe"} ${nameOf(payer)} ${money(amt / sp.length)}.` : "";
      if (!exact) $("e-amount").placeholder = "0";
    } else {
      const splitN = (S.exp.split || allIds()).length;
      $("e-hint").textContent = amt > 0 && splitN ? `${money(amt / splitN)} each for ${splitN} ${splitN === 1 ? "person" : "people"}${S.exp.paidBy === KITTY ? ", paid from the kitty" : ""}.` : "";
    }
    $("e-submit").textContent = P_ ? "Add personal expense" : "Add expense";

    document.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === S.tab)));
    $("f-expense").hidden = S.tab !== "expense";
    $("f-advance").hidden = S.tab !== "advance";

    const lock = noPeople || loading;
    ["e-submit", "a-submit"].forEach((id) => ($(id).disabled = lock));

    // settle
    let tx = noPeople ? [] : P_ ? pcompute(true).debts : settle(compute(true));
    if (P_) tx.sort((a, b) => ((b.from === me || b.to === me) - (a.from === me || a.to === me)) || b.amount - a.amount); // yours first
    S._tx = tx.map((t) => ({ ...t, book: S.book }));
    const pendingAll = S.entries.filter(isPending);
    const pending = pendingAll.filter(inBook);
    const canConfirm = (p) => p.to === me || !!adminPin;
    const pendingHTML = pending.map((p) => `<div class="tx wait"><span class="what"><b>${esc(nameOf(p.from))}</b> paid <b>${esc(nameOf(p.to))}</b> ${money(p.amount)}<br><span class="hint">Waiting for ${esc(nameOf(p.to))} to confirm</span></span>
      <span class="row" style="align-items:center;gap:8px">${canConfirm(p)
        ? `<button class="btn small" type="button" data-act="confirm" data-id="${esc(p.id)}">Got it</button><button class="btn small ghost" type="button" data-act="reject" data-id="${esc(p.id)}">Not received</button>`
        : `<button type="button" class="pill-wait" data-act="unlock-confirm" data-id="${esc(p.id)}" title="Admin: confirm or reject for them">Pending</button>`}</span></div>`).join("");
    $("settle").innerHTML = noPeople ? `<p class="empty">Nothing to settle yet.</p>` : pendingHTML +
      (tx.length ? tx.map((t, i) => {
        const isK = t.from === KITTY || t.to === KITTY;
        let what;
        if (t.from === KITTY) what = `Give <b>${esc(nameOf(t.to))}</b> ${money(t.amount)} from the kitty cash<br><span class="hint">Skip this if the kitty carries over to next month.</span>`;
        else if (t.to === KITTY) what = `<b>${esc(nameOf(t.from))}</b> puts ${money(t.amount)} into the kitty`;
        else what = `<b>${esc(nameOf(t.from))}</b> pays <b>${esc(nameOf(t.to))}</b>`;
        return `<div class="tx ${isK ? "kit" : ""}"><span class="what">${what}</span>
          <span class="row" style="align-items:center;gap:10px">${isK ? "" : `<span class="amt">${money(t.amount)}</span>`}
          <button class="btn small ghost" type="button" data-act="settle" data-i="${i}">Mark paid</button></span></div>`;
      }).join("") : (pending.length ? "" : `<p class="empty">${P_ ? "Nobody owes anyone here." : "Everyone is square. Nothing to pay."}</p>`));

    // payments waiting for THIS phone's owner (from either book): ask at the top of the page
    const mine = pendingAll.filter((p) => p.to === me);
    $("confirm-card").hidden = !mine.length;
    $("confirm-list").innerHTML = mine.map((p) => `<div class="act-row"><span class="act-what"><b>${esc(nameOf(p.from))}</b> marked <b>${money(p.amount)}</b> as paid to you${isP(p) ? " (personal)" : ""}. Did you get it?<span class="meta">${esc(ago(p.createdAt, true))}</span></span>
      <span class="row" style="gap:8px"><button class="btn small" type="button" data-act="confirm" data-id="${esc(p.id)}">Yes, got it</button><button class="btn small ghost" type="button" data-act="reject" data-id="${esc(p.id)}">No</button></span></div>`).join("");

    // month select
    const months = [...new Set(S.entries.filter(inBook).map((e) => (e.date || "").slice(0, 7)).filter(Boolean))].sort().reverse();
    if (S.month !== "all" && !months.includes(S.month)) S.month = "all";
    const mlabel = (ym) => new Date(ym + "-01T00:00:00").toLocaleDateString("en-IN", { month: "long", year: "numeric" });
    const msel = $("month");
    const mhtml = `<option value="all">All months</option>` + months.map((m) => `<option value="${m}">${esc(mlabel(m))}</option>`).join("");
    if (msel.dataset.h !== mhtml) { msel.innerHTML = mhtml; msel.dataset.h = mhtml; }
    msel.value = S.month;

    // person filter: "Everyone", then this phone's owner, then the rest
    if (S.person !== "all" && !S.members.some((m) => m.id === S.person)) S.person = "all";
    const psel = $("person");
    const order = S.members.slice().sort((a, b) => (b.id === me) - (a.id === me));
    const phtml = `<option value="all">Everyone</option>` + order.map((m) => `<option value="${esc(m.id)}">${m.id === me ? "Only me (" + esc(m.name) + ")" : "Only " + esc(m.name)}</option>`).join("");
    if (psel.dataset.h !== phtml) { psel.innerHTML = phtml; psel.dataset.h = phtml; }
    psel.value = S.person;
    const P = S.person === "all" ? null : S.person;
    // Flat: what someone bought. Personal: anything they were part of.
    const bought = (e, id) => isP(e)
      ? e.paidBy === id || e.from === id || e.to === id || (e.type === "expense" && (e.split || []).includes(id))
      : (e.type === "expense" && e.paidBy === id) || (e.type === "advance" && e.member === id);

    // ledger
    const list = S.entries.filter((e) => inBook(e) && (S.month === "all" || (e.date || "").startsWith(S.month)) && (!P || bought(e, P)))
      .slice().sort((a, b) => (b.date || "").localeCompare(a.date || "") || (b.createdAt || 0) - (a.createdAt || 0));
    const exps = list.filter((e) => e.type === "expense");
    if (P && P_) {
      const share = exps.reduce((s, e) => s + shareOf(e, P), 0);
      $("month-total").textContent = list.length ? `${P === me ? "Your" : nameOf(P) + "'s"} share ${money(share)}` : "";
    } else if (P) {
      const paid = exps.reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const adv = list.filter((e) => e.type === "advance").reduce((s, e) => s + (Number(e.amount) || 0), 0);
      $("month-total").textContent = list.length ? `${P === me ? "You" : nameOf(P)} bought ${money(paid)}${adv ? ` · advance ${money(adv)}` : ""}` : "";
    } else {
      const mSpent = exps.reduce((s, e) => s + (Number(e.amount) || 0), 0);
      $("month-total").textContent = list.length ? `Spent ${money(mSpent)}` : "";
    }
    $("ledger-more").hidden = list.length <= S.ledgerLimit;
    $("ledger-more").textContent = `Show older entries (${list.length - S.ledgerLimit} more)`;
    list.length = Math.min(list.length, S.ledgerLimit);
    if (!list.length) {
      $("ledger").innerHTML = `<p class="empty" style="padding:14px 0 4px 56px">${loading ? "Loading…" : P_ ? (P ? `Nothing ${P === me ? "you were" : esc(nameOf(P)) + " was"} part of${S.month === "all" ? "" : " this month"} yet.` : "No personal entries yet.") : P ? `${esc(P === me ? "You haven't" : nameOf(P) + " hasn't")} bought anything${S.month === "all" ? "" : " this month"} yet.` : "No entries yet. Whatever you add shows up here like a page in your notebook."}</p>`;
    } else {
      let h = "", lastDay = null;
      for (const e of list) {
        if (e.date !== lastDay) {
          lastDay = e.date;
          const d = e.date ? new Date(e.date + "T00:00:00").toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" }) : "No date";
          h += `<div class="day">${esc(d)}</div>`;
        }
        let cls = "", badge = "", desc = "", meta = "", tag = "";
        if (e.type === "expense" && isP(e)) {
          const split = e.split || [];
          desc = e.desc || "Expense";
          meta = unequal(e)
            ? `Paid by ${nameOf(e.paidBy)} · ${split.map((id, i) => `${nameOf(id)} ${money(e.shares[i])}`).join(", ")}`
            : `Paid by ${nameOf(e.paidBy)} · shared by ${split.map(nameOf).join(", ")} · ${money(e.amount / (split.length || 1))} each`;
        } else if (e.type === "expense") {
          const known = knownIds();
          let split = (e.split || []).filter((id) => known.includes(id));
          if (!split.length) split = allIds();
          const left = excludedOf(e);
          desc = e.desc || "Expense";
          tag = exclPill(left);
          meta = `Paid by ${nameOf(e.paidBy)} · ${left.length ? `split ${split.length} ways · ${money(e.amount / split.length)} each` : `split among all ${split.length} · ${money(e.amount / (split.length || 1))} each`}`;
        } else if (e.type === "writeoff") {
          const n = (e.split || []).length || 1, a = Math.abs(Number(e.amount) || 0);
          cls = "pay"; badge = "Left";
          desc = `${nameOf(e.member)} moved out`;
          meta = `Left ${e.amount < 0 ? "owing" : "being owed"} ${money(a)} · ${money(a / n)} ${e.amount < 0 ? "added to" : "taken off"} each of the other ${n}`;
        } else if (e.type === "advance") {
          cls = "adv"; badge = "Adv"; desc = e.desc || "Advance"; meta = `${nameOf(e.member)} put into the kitty`;
        } else {
          cls = "pay"; badge = "Paid";
          desc = e.from === KITTY ? `Kitty gave ${nameOf(e.to)}` : e.to === KITTY ? `${nameOf(e.from)} topped up the kitty` : `${nameOf(e.from)} paid ${nameOf(e.to)}`;
          meta = isPending(e) ? `Waiting for ${nameOf(e.to)} to confirm · not counted yet` : "Settlement";
          if (isPending(e)) cls += " pending";
        }
        const conf = S.pendingDel === e.id;
        const locked = !canFreeDelete(e) && needsAdmin();
        const btn = locked
          ? `<button type="button" class="del locked" data-act="del" data-id="${esc(e.id)}" aria-label="Locked. Deleting needs the admin PIN" title="${isOld(e) ? "Older than 15 minutes" : "Added by " + esc(nameOf(ownerOf(e)))}. Needs the admin PIN to delete">${LOCK_SVG}</button>`
          : `<button type="button" class="del ${conf ? "confirm" : ""}" data-act="del" data-id="${esc(e.id)}" aria-label="Delete entry">${conf ? "Delete?" : "✕"}</button>`;
        h += `<div class="ent ${cls}"><span class="badge">${badge}</span><span class="desc">${esc(desc)}${tag}<span class="meta">${esc(meta)}</span></span><span class="amt">${money(Math.abs(Number(e.amount) || 0))}</span>${btn}</div>`;
      }
      $("ledger").innerHTML = h;
    }

    // people
    const pEl = $("people");
    const pHTML = S.members.map((m) => `<div class="person"><input type="text" value="${esc(m.name)}" data-pid="${esc(m.id)}" id="p-${esc(m.id)}" maxlength="30" aria-label="Name"><button type="button" class="del ${S.pendingDel === "m:" + m.id ? "confirm" : ""}" data-act="rm" data-id="${esc(m.id)}">${S.pendingDel === "m:" + m.id ? "Remove?" : "Remove"}</button></div>`).join("");
    // Don't redraw while someone is typing a name (it would wipe their edit); a focused button is fine.
    const typing = document.activeElement && document.activeElement.tagName === "INPUT" && pEl.contains(document.activeElement);
    if (pEl.dataset.h !== pHTML && !typing) { pEl.innerHTML = pHTML; pEl.dataset.h = pHTML; }
    $("people-count").textContent = S.members.length ? `${S.members.length} ${S.members.length === 1 ? "person" : "people"}` : "";
  }

  function setBook(b) {
    S.book = b === "p" ? "p" : "";
    S.month = "all"; S.ledgerLimit = 25; S.pendingDel = null;
    S.person = S.book === "p" && S.members.some((m) => m.id === me) ? me : "all"; // personal starts with what you were part of
    $("e-err").textContent = "";
    render();
  }

  function flash(t) { const el = $("add-ok"); el.textContent = t; el.hidden = false; clearTimeout(flash.t); flash.t = setTimeout(() => (el.hidden = true), 2500); }

  // ---------- events ----------
  document.addEventListener("click", async (ev) => {
    if (ev.target.closest("#status")) { refresh(); return; }
    const tab = ev.target.closest("[data-tab]");
    if (tab) { S.tab = tab.dataset.tab; render(); return; }
    const bk = ev.target.closest("[data-book]");
    if (bk) { setBook(bk.dataset.book); return; }
    const pm = ev.target.closest("[data-pmode]");
    if (pm) { S.pexp.exact = pm.dataset.pmode === "exact"; render(); if (S.pexp.exact) $("e-shares").querySelector("input")?.focus(); return; }
    const chip = ev.target.closest("[data-g]");
    if (chip) { toggleChip(chip.dataset.g, chip.dataset.id); return; }
    if (ev.target.closest("#me-chip")) { showWho(); return; }
    if (ev.target.closest("#act-toggle")) { S.actOpen = !S.actOpen; if (!S.actOpen) S.actTab = "log"; render(); return; }
    const at = ev.target.closest("[data-atab]");
    if (at) { S.actTab = at.dataset.atab; render(); return; }
    const a = ev.target.closest("[data-act]");
    if (!a) return;
    if (a.dataset.act === "confirm" || a.dataset.act === "reject") {
      a.disabled = true;
      const yes = a.dataset.act === "confirm";
      if (await confirmPayment(a.dataset.id, yes ? "confirm" : "reject")) flash(yes ? "Payment confirmed." : "Marked as not received.");
      if (!afterAdmin) adminDone();
      return;
    }
    if (a.dataset.act === "unlock-confirm") {
      const p = S.entries.find((x) => x.id === a.dataset.id); if (!p) return;
      showAdmin(`Only ${nameOf(p.to)} can confirm this payment. With the admin PIN you can confirm or reject it for them.`, render);
      return;
    }
    if (a.dataset.act === "restore") {
      a.disabled = true;
      if (await restoreEntry(a.dataset.id)) flash("Entry restored.");
      return;
    }
    if (a.dataset.act === "del") {
      const id = a.dataset.id;
      const e = S.entries.find((x) => x.id === id);
      if (e && !canFreeDelete(e) && needsAdmin()) {
        const why = !me && !isOld(e)
          ? `This phone hasn't picked a name yet. Tap "You:" at the top and choose yourself to delete your own entries, or use the admin PIN.`
          : !isMine(e)
          ? `Only ${nameOf(ownerOf(e))}, who added this, can delete it in the first 15 minutes. Anyone else needs the admin PIN.`
          : "This entry was added more than 15 minutes ago, so deleting it needs the admin PIN.";
        showAdmin(why, () => { S.pendingDel = id; render(); });
        return;
      }
      if (S.pendingDel === id) { S.pendingDel = null; await deleteEntry(id); if (!afterAdmin) adminDone(); }
      else { S.pendingDel = id; render(); setTimeout(() => { if (S.pendingDel === id) { S.pendingDel = null; render(); } }, 4000); }
    } else if (a.dataset.act === "rm") {
      const id = a.dataset.id;
      const used = S.entries.some((e) => e.paidBy === id || e.member === id || e.from === id || e.to === id || (e.split || []).includes(id));
      const net = used ? r2(compute().b[id]?.net || 0) : 0;
      if (used) {
        if (S.mode !== "demo" && !S.formerKnown) { $("people-err").textContent = `To remove ${nameOf(id)} and keep their past entries, the Apps Script needs updating first (see the README).`; return; }
        const waiting = S.entries.some((e) => isPending(e) && (e.from === id || e.to === id));
        if (waiting) { $("people-err").textContent = `${nameOf(id)} has a payment waiting to be confirmed. Confirm or reject it first.`; return; }
      }
      const key = "m:" + id;
      const others = allIds().filter((x) => x !== id);
      const pd = pcompute(true).debts.filter((t) => t.from === id || t.to === id);
      const pnote = pd.length ? ` Personal: ${pd.map((t) => t.from === id ? `owes ${nameOf(t.to)} ${money(t.amount)}` : `${nameOf(t.from)} owes them ${money(t.amount)}`).join(", ")}. That stays under Personal until it's paid.` : "";
      if (Math.abs(net) > 0.009) {
        // Not settled: the admin can still remove them, and their balance is shared equally by everyone else.
        if (!others.length) return;
        const each = money(Math.abs(net) / others.length);
        const msg = net < 0
          ? `${nameOf(id)} still owes ${money(-net)}. Removing them adds ${each} to what each of the other ${others.length} owes.`
          : `${nameOf(id)} is still owed ${money(net)}. Removing them means they won't get it back: ${each} comes off what each of the other ${others.length} owes.`;
        if (S.pendingDel !== key) {
          $("people-err").textContent = `${msg}${pnote} Tap Remove? again to go ahead (admin PIN needed), or settle up first.`;
          S.pendingDel = key; render();
          setTimeout(() => { if (S.pendingDel === key) { S.pendingDel = null; $("people-err").textContent = ""; render(); } }, 10000);
          return;
        }
        S.pendingDel = null;
        const force = async () => {
          const n = r2(compute().b[id]?.net || 0); // fresh, in case something changed meanwhile
          const rest = allIds().filter((x) => x !== id);
          try {
            if (Math.abs(n) > 0.009 && !(await addEntries([{ type: "writeoff", member: id, amount: n, split: rest, desc: "Moved out", date: today() }]))) return;
            if (await removeMember(id)) { $("people-err").textContent = ""; flash(`${nameOf(id)} removed. Their balance was shared by the other ${rest.length}.`); }
          } finally { if (!afterAdmin) adminDone(); }
        };
        if (needsAdmin()) showAdmin(`${msg}${pnote} This needs the admin PIN.`, force); else force();
        return;
      }
      $("people-err").textContent = pnote.trim();
      if (needsAdmin()) { showAdmin(`Removing ${nameOf(id)} needs the admin PIN.${pnote}`, () => { S.pendingDel = "m:" + id; render(); }); return; }
      if (S.pendingDel === key) { S.pendingDel = null; await removeMember(id); if (!afterAdmin) adminDone(); }
      else { S.pendingDel = key; render(); setTimeout(() => { if (S.pendingDel === key) { S.pendingDel = null; render(); } }, 4000); }
    } else if (a.dataset.act === "settle") {
      const t = S._tx[+a.dataset.i]; if (!t) return;
      a.disabled = true;
      const needsOk = t.from !== KITTY && t.to !== KITTY && S.mode !== "demo";
      if (await addEntries([{ type: "payment", from: t.from, to: t.to, amount: t.amount, desc: "Settled up", date: today(), createdAt: Date.now(), ...(t.book === "p" ? { book: "p" } : {}) }]))
        flash(needsOk ? `Sent to ${nameOf(t.to)} to confirm.` : "Payment recorded.");
    }
  });

  $("e-amount").addEventListener("input", render);
  $("e-shares").addEventListener("input", (ev) => { const id = ev.target.dataset.share; if (id) { S.pexp.shares[id] = ev.target.value; render(); } });
  $("month").addEventListener("change", (e) => { S.month = e.target.value; S.ledgerLimit = 25; render(); });
  $("person").addEventListener("change", (e) => { S.person = e.target.value; S.ledgerLimit = 25; render(); });
  $("ledger-more").addEventListener("click", () => { S.ledgerLimit += 50; render(); });
  $("people-toggle").addEventListener("click", () => { S.peopleOpen = !S.peopleOpen; $("people-err").textContent = ""; render(); if (S.peopleOpen) $("new-person").focus(); });

  let adding = false; // ignore a second tap while the first is saving
  $("f-expense").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (adding) return;
    let amount = parseAmount($("e-amount").value);
    const P_ = personal();
    const o = P_ ? S.pexp : S.exp;
    const exact = P_ && S.sharesKnown && o.exact;
    const err = (t) => { $("e-err").textContent = t; };
    let shares = null;
    if (exact) {
      if (!(o.split || []).some((id) => id !== o.paidBy)) return err(`Tap who shared it with ${nameOf(o.paidBy)}.`);
      const typed = typedShares();
      const missing = o.split.find((id) => !(typed[id] > 0));
      if (missing) return err(`Type ${nameOf(missing)}'s share, or untap ${nameOf(missing)} if they weren't part of it.`);
      shares = o.split.map((id) => r2(typed[id]));
      const sum = r2(shares.reduce((t, x) => t + x, 0));
      if (!$("e-amount").value.trim()) amount = sum;
      else if (amount > 0 && Math.abs(sum - r2(amount)) >= 0.005) return err(`The shares add up to ${money(sum)}, but the amount is ${money(amount)}. Fix one of them.`);
    }
    if (!(amount > 0)) return err("Enter the amount you spent, like 250.");
    if (amount > MAX_AMOUNT) return err("That amount looks too big. Check it.");
    if (!o.paidBy) return err("Choose who paid.");
    if (P_ && !(o.split || []).some((id) => id !== o.paidBy)) return err(`Tap who shared it with ${nameOf(o.paidBy)}.`);
    $("e-err").textContent = "";
    const entry = P_
      ? { type: "expense", book: "p", amount: r2(amount), desc: $("e-desc").value.trim() || "Outing", paidBy: o.paidBy, split: o.split.slice(), ...(shares ? { shares } : {}), date: $("e-date").value || today(), createdAt: Date.now() }
      : { type: "expense", amount: r2(amount), desc: $("e-desc").value.trim() || "Shopping", paidBy: S.exp.paidBy, split: S.exp.split || allIds(), date: $("e-date").value || today(), createdAt: Date.now() };
    const typed = [$("e-amount").value, $("e-desc").value];
    $("e-amount").value = ""; $("e-desc").value = "";
    adding = true;
    const saved = await addEntries([entry]).finally(() => { adding = false; });
    if (saved && shares) { S.pexp.shares = {}; sharesSig = null; render(); }
    if (saved) flash(P_ ? "Personal expense added. The flat's balances didn't change." : "Expense added.");
    else if (!$("e-amount").value && !$("e-desc").value) { [$("e-amount").value, $("e-desc").value] = typed; render(); } // not saved: keep what they typed
  });

  $("f-advance").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (adding) return;
    const amount = parseAmount($("a-amount").value);
    if (!(amount > 0)) { $("a-err").textContent = "Enter the advance amount, like 3000."; return; }
    if (amount > MAX_AMOUNT) { $("a-err").textContent = "That amount looks too big. Check it."; return; }
    if (!S.adv.who) { $("a-err").textContent = "Choose who gave the advance."; return; }
    $("a-err").textContent = "";
    const entry = { type: "advance", amount: r2(amount), member: S.adv.who, desc: $("a-note").value.trim() || "Advance", date: $("a-date").value || today(), createdAt: Date.now() };
    const typed = [$("a-amount").value, $("a-note").value];
    $("a-amount").value = ""; $("a-note").value = "";
    adding = true;
    const saved = await addEntries([entry]).finally(() => { adding = false; });
    if (saved) flash("Advance added to the kitty.");
    else if (!$("a-amount").value && !$("a-note").value) [$("a-amount").value, $("a-note").value] = typed;
  });

  $("f-person").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = $("new-person").value.trim();
    if (!name) return;
    if (S.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) { $("people-err").textContent = `${name} is already in the list.`; return; }
    $("people-err").textContent = "";
    $("new-person").value = "";
    addMember(name);
  });

  $("people").addEventListener("change", (ev) => {
    const inp = ev.target.closest("[data-pid]"); if (!inp) return;
    const name = inp.value.trim();
    if (!name) { inp.value = nameOf(inp.dataset.pid); return; }
    if (name === nameOf(inp.dataset.pid)) return;
    if (S.members.some((m) => m.id !== inp.dataset.pid && m.name.toLowerCase() === name.toLowerCase())) {
      $("people-err").textContent = `${name} is already in the list. Use a different name.`;
      inp.value = nameOf(inp.dataset.pid); return;
    }
    $("people-err").textContent = "";
    renameMember(inp.dataset.pid, name);
  });
  $("people").addEventListener("focusout", () => setTimeout(render, 0));

  // ---------- start ----------
  // Date fields start at today, and move on with the calendar if the app stays open overnight
  // (unless someone picked a date themselves).
  ["e-date", "a-date"].forEach((id) => ($(id).value = dateDay));
  function rollDate() {
    const t = today(); if (t === dateDay) return;
    ["e-date", "a-date"].forEach((id) => { if ($(id).value === dateDay) $(id).value = t; });
    dateDay = t;
  }
  document.addEventListener("visibilitychange", rollDate);
  // The app always opens on Flat. Coming back after more than 5 minutes away counts as opening it again
  // (phones often resume the app instead of reloading it); a quick switch to another app keeps you where you were.
  lsDel(BOOK_KEY); // older versions remembered the last book
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { hiddenAt = Date.now(); return; }
    if (S.book && hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) setBook("");
  });
  if (S.mode === "demo") {
    try { const d = JSON.parse(lsGet(DEMO_KEY)); if (d) { S.members = d.members || []; S.former = d.former || []; S.entries = d.entries || []; S.deleted = d.deleted || []; } } catch {}
    render();
  } else {
    try { const c = JSON.parse(lsGet(CACHE_KEY)); if (c) { S.members = c.members || []; S.former = c.former || []; S.formerKnown = !!c.formerKnown; S.entries = c.entries || []; S.personalKnown = !!c.personalKnown; S.sharesKnown = !!c.sharesKnown; S.deleted = c.deleted || []; S.log = c.log || []; S.lastSync = c.at || 0; } } catch {}
    render();
    refresh();
    setInterval(() => { if (document.visibilityState === "visible" && !S.busy) refresh(); else render(); }, POLL_MS);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") refresh(); });
  }
})();
