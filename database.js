/* IndexedDB layer. Database name and existing stores are preserved across upgrades. */
const AcademyDB = (() => {
  const DB_NAME = "KaramatlooVolleyballAcademy";
  const DB_VERSION = 7;
  let dbPromise;

  function makeUid() {
    if (globalThis.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    return "u-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
  }

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      let settled = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        const tx = request.transaction;
        if (!db.objectStoreNames.contains("users")) {
          const users = db.createObjectStore("users", { keyPath: "id", autoIncrement: true });
          users.createIndex("username", "username", { unique: true });
        }
        if (!db.objectStoreNames.contains("settings")) db.createObjectStore("settings", { keyPath: "key" });
        if (!db.objectStoreNames.contains("students")) {
          const students = db.createObjectStore("students", { keyPath: "id", autoIncrement: true });
          students.createIndex("code", "code", { unique: true });
          students.createIndex("familyName", "familyName");
          students.createIndex("phone", "phone");
        }
        if (!db.objectStoreNames.contains("audit")) db.createObjectStore("audit", { keyPath: "id", autoIncrement: true });
        ["courses", "venues", "shifts", "backups"].forEach(name => {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: "id", autoIncrement: true });
        });
        if (!db.objectStoreNames.contains("sessions")) {
          const sessions = db.createObjectStore("sessions", { keyPath: "id", autoIncrement: true });
          sessions.createIndex("shiftId", "shiftId");
          sessions.createIndex("date", "date");
        }
        if (!db.objectStoreNames.contains("attendance")) {
          const attendance = db.createObjectStore("attendance", { keyPath: "id", autoIncrement: true });
          attendance.createIndex("sessionId", "sessionId");
          attendance.createIndex("studentId", "studentId");
          attendance.createIndex("shiftId", "shiftId");
        }
        if (!db.objectStoreNames.contains("enrollments")) {
          const enrollments = db.createObjectStore("enrollments", { keyPath: "id", autoIncrement: true });
          enrollments.createIndex("studentId", "studentId");
          enrollments.createIndex("shiftId", "shiftId");
          enrollments.createIndex("status", "status");
        }
        // Version 5: additive finance stores. Existing stores and records remain untouched.
        if (!db.objectStoreNames.contains("financeCharges")) {
          const charges = db.createObjectStore("financeCharges", { keyPath: "id", autoIncrement: true });
          charges.createIndex("studentId", "studentId");
          charges.createIndex("enrollmentId", "enrollmentId");
          charges.createIndex("month", "month");
        }
        if (!db.objectStoreNames.contains("payments")) {
          const payments = db.createObjectStore("payments", { keyPath: "id", autoIncrement: true });
          payments.createIndex("chargeId", "chargeId");
          payments.createIndex("studentId", "studentId");
          payments.createIndex("date", "date");
        }
        if (!db.objectStoreNames.contains("expenses")) {
          const expenses = db.createObjectStore("expenses", { keyPath: "id", autoIncrement: true });
          expenses.createIndex("date", "date");
          expenses.createIndex("category", "category");
        }
        // Version 7: strengthen legacy identities with the original primary key.
        // This keeps identical-but-distinct rows separate during synchronization.
        Array.from(db.objectStoreNames).filter(name => name !== "backups").forEach(name => {
          const store = tx.objectStore(name);
          const cursorRequest = store.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const value = cursor.value;
            const expectedLegacyUid = legacyUid(name, value);
            if (!value.uid || String(value.uid).startsWith("legacy-")) {
              value.uid = expectedLegacyUid;
              value._syncUpdatedAt = value._syncUpdatedAt || value.updatedAt || value.createdAt || new Date().toISOString();
              cursor.update(value);
            }
            cursor.continue();
          };
        });
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) { db.close(); return; }
        settled = true;
        db.onversionchange = () => { db.close(); dbPromise = null; };
        resolve(db);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true; dbPromise = null; reject(request.error || new Error("بازکردن پایگاه داده ناموفق بود."));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true; dbPromise = null;
        reject(new Error("بازکردن پایگاه داده توسط یک تب یا پنجره دیگر مسدود شده است. برنامه آکادمی را در تب‌های دیگر ببندید و دوباره تلاش کنید."));
      };
    });
    return dbPromise;
  }

  async function request(storeName, mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const store = tx.objectStore(storeName);
      const req = action(store);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error || new Error("عملیات پایگاه داده انجام نشد."));
    });
  }

  async function exportAll() {
    const db = await open();
    const names = Array.from(db.objectStoreNames).filter(n => n !== "backups");
    const result = {};
    for (const name of names) result[name] = await request(name, "readonly", s => s.getAll());
    return { format: "karamatloo-academy-backup", formatVersion: 3, appVersion: globalThis.KARAMATLOO_APP_VERSION || "2.45.0", createdAt: new Date().toISOString(), stores: result };
  }

  async function saveLocalSnapshot() {
    const data = await exportAll();
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("backups", "readwrite");
      const store = tx.objectStore("backups");
      store.add({ createdAt: data.createdAt, data });
      const cursorRequest = store.openCursor();
      const ids = [];
      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (cursor) { ids.push(cursor.primaryKey); cursor.continue(); }
        else if (ids.length > 10) ids.slice(0, ids.length - 10).forEach(id => store.delete(id));
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("تهیه پشتیبان داخلی ناموفق بود."));
    });
  }

  const MERGE_ORDER = ["students", "courses", "venues", "shifts", "sessions", "enrollments", "attendance", "financeCharges", "payments", "expenses", "audit", "settings"];
  const RELATIONS = {
    shifts: { courseId: "courses", venueId: "venues" },
    sessions: { shiftId: "shifts" },
    enrollments: { studentId: "students", shiftId: "shifts", courseId: "courses" },
    financeCharges: { studentId: "students", enrollmentId: "enrollments", courseId: "courses", attendanceId: "attendance" },
    attendance: { sessionId: "sessions", studentId: "students", shiftId: "shifts", enrollmentId: "enrollments" },
    payments: { chargeId: "financeCharges", studentId: "students" }
  };

  function legacyUid(storeName, record) {
    const copy = { ...record };
    const primaryKey = record.id == null ? "no-id" : String(record.id);
    delete copy.id;
    delete copy.uid;
    delete copy._syncUpdatedAt;
    const raw = JSON.stringify(copy);
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i++) { hash ^= raw.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    return `legacy7-${storeName}-${primaryKey}-${(hash >>> 0).toString(16)}`;
  }

  function legacyUidV6(storeName, record) {
    const copy = { ...record };
    delete copy.id; delete copy.uid; delete copy._syncUpdatedAt;
    const raw = JSON.stringify(copy);
    let hash = 2166136261;
    for (let i = 0; i < raw.length; i++) { hash ^= raw.charCodeAt(i); hash = Math.imul(hash, 16777619); }
    return `legacy-${storeName}-${(hash >>> 0).toString(16)}`;
  }

  function norm(v) { return String(v ?? "").trim().toLowerCase().replace(/\s+/g," "); }
  function naturalKey(storeName, r) {
    // Stable business keys let older backups (created before persistent UIDs)
    // merge into existing records instead of duplicating them.
    if (storeName === "settings" && r.key != null) return `settings:${norm(r.key)}`;
    if (storeName === "students") {
      if (r.phone && r.firstName && r.lastName) return `students:person:${norm(r.phone)}:${norm(r.firstName)}:${norm(r.lastName)}`;
      if (r.code) return `students:code:${norm(r.code)}`;
    }
    if (["courses","venues"].includes(storeName) && r.name) {
      if (storeName === "courses") return `courses:${norm(r.name)}:${norm(r.startDate)}:${norm(r.endDate)}`;
      return `venues:${norm(r.name)}:${norm(r.phone)}:${norm(r.address)}`;
    }
    if (storeName === "shifts" && r.name && r.courseId != null && r.venueId != null)
      return `shifts:${norm(r.name)}:${r.courseId}:${r.venueId}:${(Array.isArray(r.days)?r.days:(r.days?[r.days]:[])).map(norm).sort().join(",")}:${norm(r.startTime)}:${norm(r.endTime)}`;
    if (storeName === "enrollments" && r.studentId != null && r.courseId != null)
      return `enrollments:${r.studentId}:${r.courseId}:${(r.shiftIds||[r.shiftId]).filter(x=>x!=null).map(Number).sort((a,b)=>a-b).join(",")}:${norm(r.startDate)}`;
    if (storeName === "sessions" && r.shiftId != null && r.date)
      return `sessions:${r.shiftId}:${norm(r.date)}`;
    if (storeName === "attendance" && r.sessionId != null && r.studentId != null)
      return `attendance:${r.sessionId}:${r.studentId}:${norm(r.type||"enrolled")}`;
    if (storeName === "financeCharges" && r.studentId != null && r.month && r.amount != null)
      return `financeCharges:${r.studentId}:${r.enrollmentId||""}:${r.courseId||""}:${norm(r.month)}:${norm(r.kind)}:${Number(r.amount)}:${norm(r.description)}`;
    return null;
  }

  async function buildMergePlan(backup) {
    if (!backup || backup.format !== "karamatloo-academy-backup" || !backup.stores || !Array.isArray(backup.stores.users) || !Array.isArray(backup.stores.students)) {
      throw new Error("ساختار فایل پشتیبان معتبر نیست یا متعلق به آکادمی کرامتلو نیست.");
    }
    const db = await open();
    const names = Array.from(db.objectStoreNames).filter(n => n !== "backups");
    const local = {};
    for (const name of names) local[name] = await request(name, "readonly", store => store.getAll());
    const nextIds = {};
    for (const name of names) nextIds[name] = Math.max(0, ...local[name].map(x => Number(x.id) || 0)) + 1;
    const idMaps = Object.fromEntries(names.map(n => [n, new Map()]));
    const uidMaps = Object.fromEntries(names.map(n => [n, new Map()]));
    const planned = {};
    const stats = { added: 0, updated: 0, unchanged: 0, userAdded: 0, userConflicts: 0, preservedLocal: 0, addedByStore: {}, addedRecordsByStore: {} };

    // Users are merged by username. Existing credentials and roles on this device are never overwritten.
    const localUsers = local.users || [];
    const usernames = new Map(localUsers.map(u => [String(u.username || "").toLowerCase(), u]));
    planned.users = [];
    for (const source of backup.stores.users || []) {
      const username = String(source.username || "").toLowerCase();
      const existing = usernames.get(username);
      if (existing) {
        if (existing.hash !== source.hash || existing.salt !== source.salt) stats.userConflicts++;
        if (source.id != null) idMaps.users.set(source.id, existing.id);
        if (source.uid) uidMaps.users.set(source.uid, existing.id);
        stats.unchanged++;
      } else if (username) {
        const rec = { ...source, id: nextIds.users++, uid: source.uid || legacyUid("users", source) };
        planned.users.push(rec); usernames.set(username, rec);
        if (source.id != null) idMaps.users.set(source.id, rec.id);
        uidMaps.users.set(rec.uid, rec.id); stats.userAdded++;
      }
    }

    const order = [...MERGE_ORDER, ...names.filter(n => !MERGE_ORDER.includes(n) && n !== "users")];
    for (const name of order) {
      const incoming = Array.isArray(backup.stores[name]) ? backup.stores[name] : [];
      const localRows = local[name] || [];
      const byUid = new Map(localRows.filter(r => r.uid).map(r => [r.uid, r]));
      // Compatibility with v2.22 backups whose legacy UID omitted the primary key.
      const byLegacyV6Uid = new Map(localRows.map(r => [legacyUidV6(name, r), r]));
      const byNatural = new Map();
      for (const row of localRows) { const k = naturalKey(name, row); if (k && !byNatural.has(k)) byNatural.set(k, row); }
      planned[name] = [];
      const seenSource = new Set();
      const seenNatural = new Map();
      for (const source of incoming) {
        const uid = source.uid || legacyUid(name, source);
        if (seenSource.has(uid)) continue;
        seenSource.add(uid);
        let existing = byUid.get(uid);
        if (!existing && String(source.uid || "").startsWith("legacy-")) existing = byLegacyV6Uid.get(source.uid);
        const lookupRecord = { ...source };
        for (const [field, targetStore] of Object.entries(RELATIONS[name] || {})) {
          if (lookupRecord[field] != null && idMaps[targetStore]?.has(lookupRecord[field])) lookupRecord[field] = idMaps[targetStore].get(lookupRecord[field]);
        }
        if (name === "enrollments" && Array.isArray(lookupRecord.shiftIds)) lookupRecord.shiftIds = lookupRecord.shiftIds.map(id => idMaps.shifts.has(id) ? idMaps.shifts.get(id) : id);
        const sourceNatural = naturalKey(name, lookupRecord);
        if (!existing && sourceNatural) existing = byNatural.get(sourceNatural) || (seenNatural.has(sourceNatural) ? { id: seenNatural.get(sourceNatural), _sameImportBatch: true } : null);
        const targetId = existing ? existing.id : nextIds[name]++;
        if (sourceNatural && !seenNatural.has(sourceNatural)) seenNatural.set(sourceNatural, targetId);
        if (source.id != null) idMaps[name].set(source.id, targetId);
        uidMaps[name].set(uid, targetId);
        const rec = { ...source, id: targetId, uid };
        if (existing) {
          const matchedByNaturalKey = !byUid.has(uid) && !(source.uid && String(source.uid).startsWith("legacy-") && byLegacyV6Uid.has(source.uid));
          if (matchedByNaturalKey || existing._sameImportBatch) { stats.unchanged++; continue; }
          const sourceTime = Date.parse(source._syncUpdatedAt || source.updatedAt || source.createdAt || "");
          const localTime = Date.parse(existing._syncUpdatedAt || existing.updatedAt || existing.createdAt || "");
          if (Number.isFinite(localTime) && (!Number.isFinite(sourceTime) || sourceTime <= localTime)) {
            stats.unchanged++;
            continue;
          }
          rec._syncUpdatedAt = source._syncUpdatedAt || source.updatedAt || source.createdAt || existing._syncUpdatedAt || new Date().toISOString();
          stats.updated++;
        } else {
          rec._syncUpdatedAt = source._syncUpdatedAt || source.updatedAt || source.createdAt || new Date().toISOString();
          stats.added++;
          stats.addedByStore[name] = (stats.addedByStore[name] || 0) + 1;
          (stats.addedRecordsByStore[name] ||= []).push(source.name || source.code || source.firstName && `${source.firstName} ${source.lastName||""}`.trim() || `شناسه ${source.id??"جدید"}`);
        }
        planned[name].push(rec);
      }
      stats.preservedLocal += Math.max(0, localRows.length - planned[name].filter(r => localRows.some(x => x.id === r.id)).length);
    }

    // Remap every foreign key to the destination device's local numeric IDs.
    for (const name of order) {
      const relationMap = RELATIONS[name] || {};
      planned[name] = (planned[name] || []).map(record => {
        const rec = { ...record };
        for (const [field, targetStore] of Object.entries(relationMap)) {
          if (rec[field] != null && idMaps[targetStore]?.has(rec[field])) rec[field] = idMaps[targetStore].get(rec[field]);
        }
        if (name === "enrollments" && Array.isArray(rec.shiftIds)) {
          rec.shiftIds = rec.shiftIds.map(id => idMaps.shifts.has(id) ? idMaps.shifts.get(id) : id);
        }
        return rec;
      });
    }
    return { names, planned, stats };
  }

  async function previewImport(backup) {
    const plan = await buildMergePlan(backup);
    return plan.stats;
  }

  async function importAll(backup, onProgress = () => {}) {
    onProgress("مرحله ۲ از ۳: در حال تطبیق رکوردها و شناسه‌های ارتباطی...");
    const plan = await buildMergePlan(backup);
    const totalRows = Object.values(plan.planned).reduce((sum, rows) => sum + (rows?.length || 0), 0);
    onProgress(`مرحله ۲ از ۳: تطبیق انجام شد؛ ${totalRows} رکورد برای ثبت یا به‌روزرسانی آماده است. در حال ثبت امن اطلاعات...`);
    const db = await open();
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(plan.names, "readwrite");
        for (const name of plan.names) {
          const rows = plan.planned[name] || [];
          const store = tx.objectStore(name);
          rows.forEach(record => store.put(record));
        }
      } catch (error) {
        reject(error);
        return;
      }
      const transactionTimeout = setTimeout(() => {
        try { tx.abort(); } catch (_) {}
      }, 60000);
      tx.oncomplete = () => {
        clearTimeout(transactionTimeout);
        onProgress("مرحله ۳ از ۳: ثبت اطلاعات با موفقیت کامل شد.");
        resolve(plan.stats);
      };
      tx.onerror = () => {
        clearTimeout(transactionTimeout);
        reject(tx.error || new Error("خطا هنگام ثبت اطلاعات در پایگاه داده."));
      };
      tx.onabort = () => {
        clearTimeout(transactionTimeout);
        reject(tx.error || new Error("تراکنش ادغام لغو شد؛ تغییرات ناقص ثبت نشدند. اگر عملیات بیش از یک دقیقه طول کشید، برنامه را در یک تب باز نگه دارید و دوباره تلاش کنید."));
      };
    });
  }

  return {
    open,
    getAll: name => request(name, "readonly", s => s.getAll()),
    get: (name, key) => request(name, "readonly", s => s.get(key)),
    put: async (name, value) => {
      const record = { ...value };
      if (!record.uid && record.id != null) { const old = await request(name, "readonly", s => s.get(record.id)); if (old?.uid) record.uid = old.uid; }
      if (!record.uid) record.uid = makeUid();
      record._syncUpdatedAt = new Date().toISOString();
      return request(name, "readwrite", s => s.put(record));
    },
    add: (name, value) => { const record = { ...value, uid: value.uid || makeUid(), _syncUpdatedAt: new Date().toISOString() }; return request(name, "readwrite", s => s.add(record)); },
    delete: (name, key) => request(name, "readwrite", s => s.delete(key)),
    count: name => request(name, "readonly", s => s.count()),
    exportAll,
    importAll,
    previewImport,
    saveLocalSnapshot,
    deleteStudents: async ids => {
      const wanted = new Set(ids.map(Number));
      const [enrollments, attendance, charges, payments] = await Promise.all([
        request("enrollments", "readonly", s => s.getAll()),
        request("attendance", "readonly", s => s.getAll()),
        request("financeCharges", "readonly", s => s.getAll()),
        request("payments", "readonly", s => s.getAll())
      ]);
      const enrollmentIds = new Set(enrollments.filter(x => wanted.has(Number(x.studentId))).map(x => Number(x.id)));
      const chargeIds = new Set(charges.filter(x => wanted.has(Number(x.studentId))).map(x => Number(x.id)));
      const attendanceIds = new Set(attendance.filter(x => wanted.has(Number(x.studentId)) || enrollmentIds.has(Number(x.enrollmentId))).map(x => Number(x.id)));
      const jobs = [
        ["attendance", [...attendanceIds]], ["enrollments", [...enrollmentIds]],
        ["payments", payments.filter(x => wanted.has(Number(x.studentId)) || chargeIds.has(Number(x.chargeId))).map(x => Number(x.id))],
        ["financeCharges", [...chargeIds]], ["students", [...wanted]]
      ];
      for (const [store, keys] of jobs) for (const key of keys) await request(store, "readwrite", s => s.delete(key));
      return wanted.size;
    },
    clearAcademyData: async () => {
      const keep = new Set(["users", "settings", "backups"]);
      const db = await open();
      const stores = Array.from(db.objectStoreNames).filter(n => !keep.has(n));
      await new Promise((resolve, reject) => {
        const tx = db.transaction(stores, "readwrite");
        stores.forEach(name => tx.objectStore(name).clear());
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error || new Error("پاک‌سازی انجام نشد."));
      });
      return stores;
    }
  };
})();
