/* IndexedDB layer. Database name and existing stores are preserved across upgrades. */
const AcademyDB = (() => {
  const DB_NAME = "KaramatlooVolleyballAcademy";
  const DB_VERSION = 10;
  const DEFAULT_SYNC_ENDPOINT = "https://script.google.com/macros/s/AKfycby0m3545EE6UnXxCX31hkbajmqX5zz2nbEICddtzItELQGueMru0v1T7XVAGvmV_Q1e2Q/exec";
  let dbPromise;
  let volatileManagerSession = null;
  let generationMigrationLock = false;
  let activeSyncPromise = null;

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
        if (!db.objectStoreNames.contains("syncOutbox")) {
          const outbox = db.createObjectStore("syncOutbox", { keyPath: "id", autoIncrement: true });
          outbox.createIndex("eventId", "eventId", { unique: true });
          outbox.createIndex("status", "status");
          outbox.createIndex("storeUid", ["store", "uid"]);
        } else {
          const outbox = tx.objectStore("syncOutbox");
          if (!outbox.indexNames.contains("eventId")) outbox.createIndex("eventId", "eventId", { unique: true });
          if (!outbox.indexNames.contains("status")) outbox.createIndex("status", "status");
          if (!outbox.indexNames.contains("storeUid")) outbox.createIndex("storeUid", ["store", "uid"]);
        }
        if (!db.objectStoreNames.contains("syncMeta")) db.createObjectStore("syncMeta", { keyPath: "key" });
        if (!db.objectStoreNames.contains("syncTrail")) {
          const trail = db.createObjectStore("syncTrail", { keyPath: "id", autoIncrement: true });
          trail.createIndex("eventId", "eventId", { unique: false });
          trail.createIndex("updatedAt", "updatedAt");
        } else {
          const trail = tx.objectStore("syncTrail");
          if (!trail.indexNames.contains("eventId")) trail.createIndex("eventId", "eventId", { unique: false });
          if (!trail.indexNames.contains("updatedAt")) trail.createIndex("updatedAt", "updatedAt");
        }
        if (db.objectStoreNames.contains("syncOutbox")) {
          const outboxCursor = tx.objectStore("syncOutbox").openCursor();
          outboxCursor.onsuccess = () => {
            const cursor = outboxCursor.result;
            if (!cursor) return;
            const row = cursor.value || {};
            if (row.store === "settings" && LOCAL_ONLY_SETTINGS.has(String(row.payload?.key || "")) &&
                ["pending", "retry"].includes(String(row.status || ""))) {
              row.status = "blocked";
              row.lastError = "device_local_setting_not_syncable";
              cursor.update(row);
            }
            cursor.continue();
          };
          outboxCursor.onerror = () => { try { tx.abort(); } catch (_) {} };
        }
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
        if (db.objectStoreNames.contains("_syncOutbox")) {
          const source = tx.objectStore("_syncOutbox");
          const target = tx.objectStore("syncOutbox");
          const cursorRequest = source.openCursor();
          const abortMigration = () => { try { tx.abort(); } catch (_) {} };
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const row = cursor.value || {};
            const eventId = String(row.eventId || cursor.primaryKey || "");
            const uid = String(row.uid || "");
            const payload = row.payload && typeof row.payload === "object" ? { ...row.payload } : null;
            if (!eventId || !uid || !SYNCABLE_STORES.has(row.store) || !["upsert", "delete"].includes(row.operation) ||
                !payload || (payload.uid != null && String(payload.uid) !== uid)) {
              abortMigration(); return;
            }
            payload.uid = uid;
            const lookup = target.index("eventId").get(eventId);
            lookup.onsuccess = () => {
              const existing = lookup.result;
              const finalize = (migrationStatus, migrationError = "") => {
                payload._syncRefs = payload._syncRefs && typeof payload._syncRefs === "object" ? payload._syncRefs : {};
                const migrated = { eventId, store: row.store, uid, operation: row.operation,
                  baseVersion: Number(row.baseVersion) || 0, payload,
                  status: migrationStatus, createdAt: row.createdAt || new Date().toISOString(),
                  attempts: Number(row.attempts) || 0, lastError: row.lastError || migrationError };
                if (existing) {
                  const same = existing.store === migrated.store && String(existing.uid) === migrated.uid &&
                    existing.operation === migrated.operation && Number(existing.baseVersion || 0) === migrated.baseVersion &&
                    JSON.stringify(existing.payload) === JSON.stringify(migrated.payload);
                  if (!same) { abortMigration(); return; }
                } else target.add(migrated);
                cursor.continue();
              };
              if (existing) {
                const originalPayload = row.payload && typeof row.payload === "object" ? row.payload : {};
                if (JSON.stringify(existing.payload) !== JSON.stringify(originalPayload) &&
                    JSON.stringify(existing.payload) !== JSON.stringify(payload)) { abortMigration(); return; }
                finalize(existing.status || "pending");
                return;
              }
              const relationFields = Object.entries(RELATIONS[row.store] || {}).filter(([field]) => payload[field] != null);
              const shiftIds = row.store === "enrollments" && Array.isArray(payload.shiftIds) ? payload.shiftIds : null;
              const totalRefs = relationFields.length + (shiftIds ? shiftIds.length : 0);
              const refs = { ...(payload._syncRefs || {}) };
              if (shiftIds) refs.shiftIds = [];
              let completed = 0;
              let relationFailed = false;
              const finishRefs = () => {
                if (completed !== totalRefs) return;
                payload._syncRefs = refs;
                const oldStatus = String(row.status || "pending");
                const validStatus = ["pending", "retry", "accepted", "conflict", "blocked"].includes(oldStatus);
                const localOnlySetting = row.store === "settings" && LOCAL_ONLY_SETTINGS.has(String(payload.key || ""));
                const status = relationFailed || !validStatus || localOnlySetting ? "blocked" : (oldStatus === "retry" ? "pending" : oldStatus);
                const reason = relationFailed ? "migration_missing_relation_uid" : (localOnlySetting ? "device_local_setting_not_syncable" : (!validStatus ? "migration_unknown_status" : ""));
                finalize(status, reason);
              };
              if (!totalRefs) {
                payload._syncRefs = refs;
                const oldStatus = String(row.status || "pending");
                if (row.store === "settings" && LOCAL_ONLY_SETTINGS.has(String(payload.key || ""))) finalize("blocked", "device_local_setting_not_syncable");
                else if (!["pending", "retry", "accepted", "conflict", "blocked"].includes(oldStatus)) finalize("blocked", "migration_unknown_status");
                else finalize(oldStatus === "retry" ? "pending" : oldStatus);
                return;
              }
              relationFields.forEach(([field, targetStore]) => {
                const req = tx.objectStore(targetStore).get(payload[field]);
                req.onsuccess = () => {
                  if (req.result && req.result.uid) refs[field] = String(req.result.uid);
                  else relationFailed = true;
                  completed++; finishRefs();
                };
                req.onerror = () => { relationFailed = true; completed++; finishRefs(); };
              });
              if (shiftIds) {
                refs.shiftIds = [];
                if (!shiftIds.length) { completed++; finishRefs(); }
                shiftIds.forEach((id, index) => {
                  const req = tx.objectStore("shifts").get(id);
                  req.onsuccess = () => {
                    if (req.result && req.result.uid) refs.shiftIds[index] = String(req.result.uid);
                    else relationFailed = true;
                    completed++; finishRefs();
                  };
                  req.onerror = () => { relationFailed = true; completed++; finishRefs(); };
                });
              }
            };
            lookup.onerror = abortMigration;
          };
          cursorRequest.onerror = abortMigration;
        }
        if (db.objectStoreNames.contains("_syncState")) {
          const source = tx.objectStore("_syncState");
          const target = tx.objectStore("syncMeta");
          const cursorRequest = source.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const row = cursor.value || {};
            if (row.key == null) { try { tx.abort(); } catch (_) {} return; }
            const lookup = target.get(row.key);
            lookup.onsuccess = () => {
              if (!lookup.result) target.put({ key: row.key, value: row.value });
              else if (JSON.stringify(lookup.result.value) !== JSON.stringify(row.value)) { try { tx.abort(); } catch (_) {} return; }
              cursor.continue();
            };
            lookup.onerror = () => { try { tx.abort(); } catch (_) {} };
          };
          cursorRequest.onerror = () => { try { tx.abort(); } catch (_) {} };
        }
        Array.from(db.objectStoreNames).filter(name => !["backups", "syncOutbox", "syncMeta", "_syncOutbox", "_syncState"].includes(name)).forEach(name => {
          const store = tx.objectStore(name);
          const cursorRequest = store.openCursor();
          cursorRequest.onsuccess = () => {
            const cursor = cursorRequest.result;
            if (!cursor) return;
            const value = cursor.value;
            let changed = false;
            const expectedLegacyUid = legacyUid(name, value);
            if (!value.uid || String(value.uid).startsWith("legacy-")) {
              value.uid = expectedLegacyUid;
              value._syncUpdatedAt = value._syncUpdatedAt || value.updatedAt || value.createdAt || new Date().toISOString();
              changed = true;
            }
            if (value._syncServerVersion != null && SYNCABLE_STORES.has(name)) {
              const legacyVersion = Number(value._syncServerVersion);
              if (!Number.isSafeInteger(legacyVersion) || legacyVersion < 0 ||
                  (value._syncVersion != null && Number(value._syncVersion) !== legacyVersion)) {
                try { tx.abort(); } catch (_) {}
                return;
              }
              if (value._syncVersion == null) value._syncVersion = legacyVersion;
              delete value._syncServerVersion;
              changed = true;
            }
            if (changed) cursor.update(value);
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

  const SYNCABLE_STORES = new Set(["students", "courses", "venues", "shifts", "sessions", "enrollments", "attendance", "financeCharges", "payments", "expenses", "audit", "settings"]);
  const LOCAL_ONLY_SETTINGS = new Set(["lastAutomaticBackupDate", "studentWorkspaceMode"]);

  function makeEventId() { return makeUid(); }


  const STORE_LABELS_FA = Object.freeze({
    students: "هنرجو", courses: "دوره", venues: "سالن", shifts: "شیفت", sessions: "جلسه",
    enrollments: "ثبت‌نام", attendance: "حضور و غیاب", financeCharges: "صورتحساب",
    payments: "پرداخت", expenses: "هزینه", audit: "گزارش فعالیت", settings: "تنظیمات"
  });
  function trailSubjectLabel_(store, payload, operation) {
    const p = payload || {};
    const storeFa = STORE_LABELS_FA[store] || store;
    const opFa = operation === "delete" ? "حذف" : "ثبت/ویرایش";
    const name = [p.firstName, p.lastName].filter(Boolean).join(" ") || p.displayName || p.name || p.title || p.code || p.month || (p.amount != null ? String(p.amount) : "") || String(p.uid || "").slice(0, 8);
    return opFa + " " + storeFa + (name ? " · " + name : "");
  }
  function writeTrailInTransaction_(tx, entry) {
    if (!tx.db.objectStoreNames.contains("syncTrail")) return;
    tx.objectStore("syncTrail").add(entry);
  }
  async function upsertSyncTrail(patch) {
    if (!patch || !patch.eventId) return;
    const db = await open();
    if (!db.objectStoreNames.contains("syncTrail")) return;
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["syncTrail"], "readwrite");
      const store = tx.objectStore("syncTrail");
      const req = store.index("eventId").getAll(String(patch.eventId));
      req.onsuccess = () => {
        const rows = req.result || [];
        const now = new Date().toISOString();
        if (rows.length) {
          const row = rows.sort((a, b) => Number(b.id) - Number(a.id))[0];
          store.put(Object.assign({}, row, patch, { stages: Object.assign({}, row.stages || {}, patch.stages || {}), updatedAt: now }));
        } else {
          store.add({
            eventId: String(patch.eventId), store: patch.store || "", uid: patch.uid || "", operation: patch.operation || "",
            label: patch.label || "", direction: patch.direction || "out", stages: patch.stages || {}, status: patch.status || "",
            detail: patch.detail || "", createdAt: now, updatedAt: now
          });
        }
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const all = (allReq.result || []).sort((a, b) => Number(a.id) - Number(b.id));
          const overflow = all.length - 400;
          if (overflow > 0) for (let i = 0; i < overflow; i++) store.delete(all[i].id);
        };
      };
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  async function getSyncTrail(limit = 120) {
    const db = await open();
    if (!db.objectStoreNames.contains("syncTrail")) return [];
    const rows = await request("syncTrail", "readonly", s => s.getAll());
    return (rows || []).sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""))).slice(0, limit);
  }
  async function rebuildSyncTrailFromOutbox() {
    const rows = await request("syncOutbox", "readonly", s => s.getAll());
    const sorted = (rows || []).sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 200);
    for (const row of sorted) {
      const st = String(row.status || "");
      const stages = {
        onDevice: true, queued: true,
        sentToServer: ["accepted", "conflict", "superseded", "resolved"].includes(st) || (st === "pending" && Number(row.attempts) > 0),
        appliedOnServer: st === "accepted", appliedOnThisDevice: true,
        appliedOnOtherDevices: st === "accepted" ? "unknown" : "no"
      };
      if (st === "pending") { stages.sentToServer = Number(row.attempts) > 0; stages.appliedOnServer = false; }
      if (st === "conflict" || st === "blocked" || st === "superseded") { stages.sentToServer = true; stages.appliedOnServer = false; }
      await upsertSyncTrail({
        eventId: row.eventId, store: row.store, uid: row.uid, operation: row.operation,
        label: trailSubjectLabel_(row.store, row.payload, row.operation), direction: "out", stages, status: st,
        detail: row.lastError || row.supersededReason || "", acceptedAt: row.acceptedAt || "", createdAt: row.createdAt || ""
      });
    }
    return sorted.length;
  }

  function enqueueInTransaction(tx, storeName, record, operation) {
    if (generationMigrationLock) return;
    if (!SYNCABLE_STORES.has(storeName) || !record || !record.uid) return;
    if (storeName === "settings" && LOCAL_ONLY_SETTINGS.has(String(record.key || ""))) return;

    // همیشه زمان تازه برای رویداد خروجی؛ مخصوصاً حذف نباید با ساعت قدیمی برود
    // تا سرور اقدام را به‌عنوان تغییر جدید بپذیرد و به بقیه دستگاه‌ها برسد.
    const nowIso = new Date().toISOString();
    const payload = { ...record, _syncUpdatedAt: nowIso };
    if (operation === "delete") {
      payload.deleted = true;
    }
    const relations = RELATIONS[storeName] || {};
    const refFields = Object.entries(relations).filter(([field]) => record[field] != null);
    const shiftIds = storeName === "enrollments" && Array.isArray(record.shiftIds) ? record.shiftIds : null;
    const pending = refFields.length + (shiftIds ? Math.max(1, shiftIds.length) : 0);
    const refs = {};
    let relationFailed = false;

    const finish = () => {
      if (generationMigrationLock) return;

      payload._syncRefs = refs;
      const blocked = relationFailed && operation === "upsert";

      const addEvent = () => {
        if (generationMigrationLock) return;
        const eventId = makeEventId();
        const createdAt = new Date().toISOString();
        tx.objectStore("syncOutbox").add({
          eventId,
          store: storeName,
          uid: String(record.uid),
          operation,
          baseVersion: Number(record._syncVersion) || 0,
          payload,
          status: blocked ? "blocked" : "pending",
          lastError: blocked ? "local_relation_uid_missing" : "",
          createdAt,
          attempts: 0
        });
        try {
          if (tx.db.objectStoreNames.contains("syncTrail")) {
            writeTrailInTransaction_(tx, {
              eventId, store: storeName, uid: String(record.uid), operation,
              label: trailSubjectLabel_(storeName, payload, operation), direction: "out",
              stages: { onDevice: true, queued: true, sentToServer: false, appliedOnServer: false, appliedOnThisDevice: true, appliedOnOtherDevices: "no" },
              status: blocked ? "blocked" : "pending",
              detail: blocked ? "ارجاع محلی ناقص — ارسال متوقف" : "در صف ارسال این دستگاه",
              createdAt, updatedAt: createdAt
            });
          }
        } catch (_) {}
      };

      if (blocked) {
        addEvent();
        return;
      }

      const priorReq = tx.objectStore("syncOutbox")
        .index("storeUid")
        .getAll([storeName, String(record.uid)]);

      priorReq.onsuccess = () => {
        if (generationMigrationLock) return;

        (priorReq.result || []).forEach(row => {
          if (row.status === "blocked") {
            row.status = "superseded";
            row.supersededAt = new Date().toISOString();
            tx.objectStore("syncOutbox").put(row);
          }
        });

        addEvent();
      };

      priorReq.onerror = () => {
        try { tx.abort(); } catch (_) {}
      };
    };

    if (!pending) {
      finish();
      return;
    }

    let completed = 0;

    const done = () => {
      completed++;
      if (completed === pending) finish();
    };

    for (const [field, targetStore] of refFields) {
      const req = tx.objectStore(targetStore).get(record[field]);

      req.onsuccess = () => {
        refs[field] = req.result?.uid ? String(req.result.uid) : null;
        if (!refs[field]) relationFailed = true;
        done();
      };

      req.onerror = () => {
        refs[field] = null;
        relationFailed = true;
        done();
      };
    }

    if (shiftIds) {
      refs.shiftIds = [];

      if (!shiftIds.length) done();

      shiftIds.forEach((id, index) => {
        const req = tx.objectStore("shifts").get(id);

        req.onsuccess = () => {
          refs.shiftIds[index] = req.result?.uid ? String(req.result.uid) : null;
          if (!refs.shiftIds[index]) relationFailed = true;
          done();
        };

        req.onerror = () => {
          refs.shiftIds[index] = null;
          relationFailed = true;
          done();
        };
      });
    }
  }

  function runTransaction(db, stores, mode, work, errorMessage) {
    return new Promise((resolve, reject) => {
      let result;
      let tx;
      try { tx = db.transaction(stores, mode); result = work(tx); }
      catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || new Error(errorMessage || "عملیات پایگاه داده ناموفق بود."));
      tx.onabort = () => reject(tx.error || new Error(errorMessage || "تراکنش پایگاه داده لغو شد."));
    });
  }

  async function exportAll() {
    const db = await open();
    const names = Array.from(db.objectStoreNames).filter(n => !["backups", "syncOutbox", "syncMeta", "_syncOutbox", "_syncState"].includes(n));
    const result = {};
    for (const name of names) {
      const rows = await request(name, "readonly", s => s.getAll());
      result[name] = name === "settings" ? rows.filter(row => !LOCAL_ONLY_SETTINGS.has(String(row.key || ""))) : rows;
    }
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
    payments: { chargeId: "financeCharges", studentId: "students" },
    expenses: { studentId: "students" }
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
    const names = Array.from(db.objectStoreNames).filter(n => !["backups", "syncOutbox", "syncMeta", "_syncOutbox", "_syncState"].includes(n));
    const local = {};
    for (const name of names) local[name] = await request(name, "readonly", store => store.getAll());
    const nextIds = {};
    for (const name of names) nextIds[name] = Math.max(0, ...local[name].map(x => Number(x.id) || 0)) + 1;
    const idMaps = Object.fromEntries(names.map(n => [n, new Map()]));
    const uidMaps = Object.fromEntries(names.map(n => [n, new Map()]));
    const planned = {};
    const stats = { added: 0, updated: 0, unchanged: 0, userAdded: 0, userConflicts: 0, preservedLocal: 0, addedByStore: {}, addedRecordsByStore: {} };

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
      const incomingRows = Array.isArray(backup.stores[name]) ? backup.stores[name] : [];
      const incoming = name === "settings" ? incomingRows.filter(row => !LOCAL_ONLY_SETTINGS.has(String(row.key || ""))) : incomingRows;
      const localRows = local[name] || [];
      const byUid = new Map(localRows.filter(r => r.uid).map(r => [r.uid, r]));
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
    const journalImportedRows = true;
    plan.stats.syncJournalSkipped = !journalImportedRows;
    return new Promise((resolve, reject) => {
      let tx;
      try {
        const txStores = [...new Set(journalImportedRows ? [...plan.names, "syncOutbox"] : plan.names)];
        tx = db.transaction(txStores, "readwrite");
        for (const name of plan.names) {
          const rows = plan.planned[name] || [];
          const store = tx.objectStore(name);
          rows.forEach(record => {
            store.put(record);
            if (journalImportedRows) enqueueInTransaction(tx, name, record, "upsert");
          });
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

  function validateSyncEndpoint(endpoint) {
    const value = String(endpoint || "").trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[^\s]+\/exec(?:\?.*)?$/.test(value)) {
      throw new Error("نشانی اتصال Google Apps Script معتبر نیست.");
    }
    return value;
  }

  async function setSyncEndpoint(endpoint) {
    const value = validateSyncEndpoint(endpoint);
    const db = await open();
    return runTransaction(db, ["syncMeta"], "readwrite", tx => {
      tx.objectStore("syncMeta").put({ key: "endpoint", value });
    });
  }

  async function getSyncEndpoint() {
    const configured = await getSyncMeta("endpoint");
    if (configured) return configured;
    return DEFAULT_SYNC_ENDPOINT;
  }

  async function getPendingSyncBatch(limit = 40) {
    const db = await open();
    const rows = await request("syncOutbox", "readonly", s => s.getAll());
    rows.sort((a, b) => a.id - b.id);
    const seen = new Set();
    const blockedKeys = new Set(rows.filter(row => ["conflict", "blocked"].includes(row.status)).map(row => row.store + "\u001f" + row.uid));
    const batch = [];
    for (const row of rows) {
      if (row.status !== "pending") continue;
      const key = row.store + "\u001f" + row.uid;
      if (blockedKeys.has(key) || seen.has(key)) continue;
      seen.add(key);
      batch.push(row);
      if (batch.length >= Math.max(1, Math.min(10, Number(limit) || 10))) break;
    }
    return batch;
  }

  async function markSyncAccepted(versionRows = []) {
    if (!Array.isArray(versionRows) || !versionRows.length) return 0;
    const db = await open();
    const storeNames = [...new Set(versionRows.map(v => v.store).filter(n => SYNCABLE_STORES.has(n)))];
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["syncOutbox", ...storeNames], "readwrite");
      const outbox = tx.objectStore("syncOutbox");
      let changed = 0;
      for (const version of versionRows) {
        const find = outbox.index("eventId").get(version.eventId);
        find.onsuccess = () => {
          const event = find.result;
          if (!event) return;
          event.status = "accepted";
          event.acceptedVersion = Number(version.recordVersion || version.seq) || 0;
          event.acceptedAt = new Date().toISOString();
          outbox.put(event);
          changed++;
          const allReq = outbox.getAll();
          allReq.onsuccess = () => {
            const next = allReq.result.filter(x => x.store === event.store && x.uid === event.uid && x.status === "pending").sort((a,b) => a.id-b.id)[0];
            if (next) { next.baseVersion = event.acceptedVersion; outbox.put(next); }
          };
          if (SYNCABLE_STORES.has(event.store)) {
            const dataStore = tx.objectStore(event.store);
            const allData = dataStore.getAll();
            allData.onsuccess = () => {
              const current = allData.result.find(x => String(x.uid) === String(event.uid));
              if (current && Number(current._syncVersion || 0) <= event.baseVersion) {
                current._syncVersion = event.acceptedVersion;
                dataStore.put(current);
              }
            };
          }
        };
      }
      tx.oncomplete = () => {
        versionRows.forEach(version => {
          void upsertSyncTrail({
            eventId: version.eventId, store: version.store, uid: version.uid,
            stages: { onDevice: true, queued: true, sentToServer: true, appliedOnServer: true, appliedOnThisDevice: true, appliedOnOtherDevices: "unknown" },
            status: "accepted",
            detail: "روی سرور پذیرفته شد و در change_log ثبت شد. دستگاه‌های دیگر در همگام‌سازی بعدی می‌گیرند.",
            acceptedAt: new Date().toISOString()
          });
        });
        resolve(changed);
      };
      tx.onerror = () => reject(tx.error || new Error("ثبت تأیید سرور ناموفق بود."));
      tx.onabort = () => reject(tx.error || new Error("ثبت تأیید سرور لغو شد."));
    });
  }

  async function markSyncSuperseded(eventIds = [], detailsByEventId = {}) {
    if (!Array.isArray(eventIds) || !eventIds.length) return 0;
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["syncOutbox"], "readwrite");
      const store = tx.objectStore("syncOutbox");
      let changed = 0;
      eventIds.forEach(eventId => {
        const req = store.index("eventId").get(eventId);
        req.onsuccess = () => {
          if (!req.result) return;
          const detail = detailsByEventId[String(eventId)] || null;
          req.result.status = "superseded";
          req.result.supersededAt = new Date().toISOString();
          req.result.supersededReason = detail?.reason || "server_has_newer_record";
          if (detail) {
            req.result.autoResolve = {
              winner: "server",
              reason: detail.reason || "server_time_newer",
              deviceModifiedAt: detail.deviceModifiedAt || "",
              serverModifiedAt: detail.serverModifiedAt || "",
              devicePayload: detail.devicePayload || req.result.payload || null,
              serverPayload: detail.serverPayload || null,
              recordedAt: new Date().toISOString()
            };
          }
          store.put(req.result);
          changed++;
        };
      });
      tx.oncomplete = () => {
        eventIds.forEach(eventId => {
          const detail = detailsByEventId[String(eventId)] || null;
          void upsertSyncTrail({
            eventId,
            stages: { onDevice: true, queued: true, sentToServer: true, appliedOnServer: false, appliedOnThisDevice: true, appliedOnOtherDevices: "no" },
            status: "superseded",
            detail: (detail && detail.reason) || "سرور نسخه جدیدتری داشت؛ این تغییر روی سرور اعمال نشد"
          });
        });
        resolve(changed);
      };
      tx.onerror = () => reject(tx.error || new Error("ثبت تغییر قدیمی در صف ناموفق بود."));
      tx.onabort = () => reject(tx.error || new Error("ثبت تغییر قدیمی لغو شد."));
    });
  }

  async function recordAutoResolvedDecisions(items = []) {
    if (!Array.isArray(items) || !items.length) return 0;
    const existing = (await getSyncMeta("recentAutoResolutions")) || [];
    const list = Array.isArray(existing) ? existing.slice() : [];
    const now = new Date().toISOString();
    items.forEach(item => {
      if (!item || !item.eventId) return;
      list.unshift({
        eventId: String(item.eventId),
        store: String(item.store || ""),
        uid: String(item.uid || ""),
        operation: String(item.operation || "upsert"),
        winner: item.winner === "device" ? "device" : "server",
        reason: String(item.reason || ""),
        deviceModifiedAt: String(item.deviceModifiedAt || ""),
        serverModifiedAt: String(item.serverModifiedAt || ""),
        devicePayload: item.devicePayload && typeof item.devicePayload === "object" ? item.devicePayload : null,
        serverPayload: item.serverPayload && typeof item.serverPayload === "object" ? item.serverPayload : null,
        recordedAt: now
      });
    });
    await setSyncMeta("recentAutoResolutions", list.slice(0, 50));
    return items.length;
  }

  async function getAutoResolvedDecisions() {
    const list = await getSyncMeta("recentAutoResolutions");
    return Array.isArray(list) ? list : [];
  }

  async function clearAutoResolvedDecisions() {
    await setSyncMeta("recentAutoResolutions", []);
    return true;
  }

  /** درخواست حل دسته‌ای همه تعارض‌های باز سرور با قانون زمان (از برنامه). */
  async function bulkResolveConflictsByTimeOnServer() {
    const endpoint = await getSyncEndpoint();
    if (!endpoint) throw new Error("نشانی سرویس همگام‌سازی تنظیم نشده است.");
    const result = await callSyncApi({ action: "syncV2.bulkResolveByTime" }, endpoint);
    if (!result || result.ok !== true) {
      throw new Error(result?.error || result?.message || "حل دسته‌ای روی سرور ناموفق بود.");
    }
    return result;
  }

  /** پس از حل دسته‌ای روی سرور: تعارض‌های محلی حل‌شده را با نسخه نهایی سرور هم‌تراز و از صف conflict خارج می‌کند. */
  async function bulkClearResolvedLocalConflicts() {
    const rows = await getSyncConflictEvents();
    if (!rows.length) return { cleared: 0, stillOpen: 0, applied: 0 };
    const ids = rows.map(r => r.eventId).slice(0, 200);
    let details = [];
    try {
      details = await getSyncConflictDetails(ids);
    } catch (e) {
      throw new Error("دریافت وضعیت تعارض‌ها از سرور ناموفق بود: " + (e && e.message || e));
    }
    const byId = new Map(details.map(d => [String(d.conflictId), d]));
    let cleared = 0, stillOpen = 0, applied = 0;
    for (const row of rows) {
      const detail = byId.get(String(row.eventId));
      if (!detail) { stillOpen++; continue; }
      if (String(detail.status) === "RESOLVED") {
        const latest = detail.latestServerEvent;
        if (latest && latest.payload) {
          await applyResolvedConflictState(
            detail.store,
            detail.uid,
            latest.operation || "upsert",
            latest.payload,
            Number(latest.recordVersion) || Number(detail.latestServerVersion) || 0,
            detail.resolution?.eventId || row.eventId,
            "server"
          );
          applied++;
        } else {
          // فقط وضعیت محلی را ببند
          const db = await open();
          await runTransaction(db, ["syncOutbox"], "readwrite", tx => {
            const store = tx.objectStore("syncOutbox");
            const req = store.index("eventId").get(row.eventId);
            req.onsuccess = () => {
              if (!req.result) return;
              req.result.status = "resolved";
              req.result.resolvedAt = new Date().toISOString();
              req.result.resolvedBy = "bulk_server_time_lww";
              store.put(req.result);
            };
          });
        }
        cleared++;
      } else {
        stillOpen++;
      }
    }
    return { cleared, stillOpen, applied };
  }


  async function markSyncConflicts(eventIds = []) {
    if (!Array.isArray(eventIds) || !eventIds.length) return 0;
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["syncOutbox"], "readwrite");
      const store = tx.objectStore("syncOutbox");
      let changed = 0;
      eventIds.forEach(eventId => {
        const req = store.index("eventId").get(eventId);
        req.onsuccess = () => { if (req.result) { req.result.status = "conflict"; req.result.conflictAt = new Date().toISOString(); store.put(req.result); changed++; } };
      });
      tx.oncomplete = () => {
        eventIds.forEach(eventId => {
          void upsertSyncTrail({
            eventId,
            stages: { onDevice: true, queued: true, sentToServer: true, appliedOnServer: false, appliedOnThisDevice: true, appliedOnOtherDevices: "no" },
            status: "conflict",
            detail: "سرور تعارض ثبت کرد؛ روی سرور اعمال نشد تا حل شود"
          });
        });
        resolve(changed);
      };
      tx.onerror = () => reject(tx.error || new Error("ثبت تعارض ناموفق بود."));
      tx.onabort = () => reject(tx.error || new Error("ثبت تعارض لغو شد."));
    });
  }

  async function applyRemoteEvents(events = [], nextCursor) {
    if (!Array.isArray(events)) throw new Error("فهرست تغییرات دریافتی نامعتبر است.");
    if (!events.length) {
      const currentCursor = Number(await getSyncMeta("pullCursor")) || 0;
      if (nextCursor != null && Number(nextCursor) !== currentCursor) throw new Error("پاسخ خالی سرور نمی‌تواند نشانگر دریافت را جلو ببرد.");
      return { applied: 0, skippedOwn: 0, conflicts: 0, cursor: currentCursor };
    }
    const db = await open();
    const stores = [...SYNCABLE_STORES, "syncOutbox", "syncMeta"];
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(stores, "readwrite"); }
      catch (error) { reject(error); return; }

      let activeEvent = null;
      globalThis.__ACADEMY_SYNC_DIAG__ = [];

      tx.addEventListener("error", (errorEvent) => {
        const failedRequest = errorEvent.target;
        globalThis.__ACADEMY_SYNC_DIAG__.push({
          time: new Date().toISOString(),
          store: activeEvent?.store || null,
          uid: activeEvent?.uid || null,
          seq: activeEvent?.seq || null,
          requestStore: failedRequest?.source?.name || failedRequest?.source?.objectStore?.name || null,
          requestErrorName: failedRequest?.error?.name || null,
          requestErrorMessage: failedRequest?.error?.message || null,
          transactionErrorName: tx.error?.name || null,
          transactionErrorMessage: tx.error?.message || null
        });
      });

      const meta = tx.objectStore("syncMeta");
      const outbox = tx.objectStore("syncOutbox");
      let applied = 0, skippedOwn = 0, conflicts = 0;
      let cursor = 0;
      const cursorReq = meta.get("pullCursor");
      cursorReq.onerror = () => { try { tx.abort(); } catch (_) {} };
      cursorReq.onsuccess = () => {
        cursor = Number(cursorReq.result?.value) || 0;
        let index = 0;
        const abortWith = message => { try { tx.abort(); } catch (_) {} reject(new Error(message)); };
        const next = () => {
          if (index >= events.length) {
            if (!Number.isSafeInteger(nextCursor) || Number(nextCursor) !== cursor) {
              return abortWith("نشانگر پاسخ با آخرین رویداد اعمال‌شده برابر نیست؛ دریافت تأیید نشد.");
            }
            const finalCursor = Number(nextCursor);
            meta.put({ key: "pullCursor", value: finalCursor });
            return;
          }
          const event = events[index++];
          activeEvent = event;
          if (!event || !Number.isSafeInteger(Number(event.seq)) || Number(event.seq) <= cursor ||
              !Number.isSafeInteger(Number(event.recordVersion)) || Number(event.recordVersion) < 0 ||
              !SYNCABLE_STORES.has(event.store) || !event.uid || !["upsert", "delete"].includes(event.operation)) {
            return abortWith("ترتیب یا ساختار تغییر دریافتی معتبر نیست؛ نشانگر دریافت جلو برده نشد.");
          }
          cursor = Number(event.seq);
          if (event.store === "settings" && LOCAL_ONLY_SETTINGS.has(String(event.payload?.key || ""))) { skippedOwn++; return next(); }
          const dataStore = tx.objectStore(event.store);
          const allReq = dataStore.getAll();
          allReq.onerror = () => abortWith("خواندن اطلاعات محلی برای اعمال تغییر ناموفق بود.");
          allReq.onsuccess = () => {
            const rows = allReq.result;
            const current =
              rows.find(row => String(row.uid) === String(event.uid)) ||
              (event.store === "settings" && event.payload?.key != null
                ? rows.find(row => String(row.key) === String(event.payload.key))
                : undefined);
            if (current && Number(current._syncVersion || 0) >= Number(event.recordVersion || 0)) return next();
            const pendingReq = outbox.index("storeUid").getAll([event.store, String(event.uid)]);
            pendingReq.onerror = () => abortWith("خواندن صف تغییرات محلی ناموفق بود.");
            pendingReq.onsuccess = () => {
              const blocked = pendingReq.result.find(x => x.status === "blocked");
              if (blocked) return abortWith("این رکورد یک تغییر محلی متوقف‌شده به‌دلیل ارجاع ناقص دارد؛ ابتدا اطلاعات مرتبط را اصلاح و رکورد را دوباره ذخیره کنید. نشانگر دریافت جلو نرفت.");
              const pending = pendingReq.result.find(x => x.status === "pending");
              if (pending) {
                pending.status = "conflict";
                pending.conflictAt = new Date().toISOString();
                pending.remoteSeq = Number(event.seq);
                pending.remoteVersion = Number(event.recordVersion) || 0;
                outbox.put(pending);
                conflicts++;
                return next();
              }
              if (event.operation === "delete") {
                if (current) dataStore.delete(event.store === "settings" ? current.key : current.id);
                applied++;
                return next();
              }
              const source = event.payload;
              if (!source || String(source.uid) !== String(event.uid)) return abortWith("محتوای تغییر دریافتی با شناسه آن مطابقت ندارد.");
              const record = { ...source };
              const refs = record._syncRefs || {};
              delete record._syncRefs;
              const relationEntries = Object.entries(RELATIONS[event.store] || {});
              let relationIndex = 0;
              const resolveRelations = () => {
                if (relationIndex < relationEntries.length) {
                  const [field, targetName] = relationEntries[relationIndex++];
                  if (source[field] == null) { record[field] = source[field]; return resolveRelations(); }
                  const targetUid = refs[field];
                  if (!targetUid) return abortWith(`ارتباط ${field} برای ${event.store} قابل شناسایی نیست؛ دریافت متوقف شد.`);
                  const targetReq = tx.objectStore(targetName).getAll();
                  targetReq.onerror = () => abortWith("خواندن رکورد مرتبط ناموفق بود.");
                  targetReq.onsuccess = () => {
                    const target = targetReq.result.find(row => String(row.uid) === String(targetUid));
                    if (!target) return abortWith(`رکورد مرتبط ${targetName}/${targetUid} هنوز روی این دستگاه موجود نیست؛ دریافت متوقف شد.`);
                    record[field] = target.id;
                    resolveRelations();
                  };
                  return;
                }
                if (event.store === "enrollments" && Array.isArray(source.shiftIds)) {
                  const shiftUids = refs.shiftIds;
                  if (!Array.isArray(shiftUids) || shiftUids.length !== source.shiftIds.length) return abortWith("ارتباط شیفت‌های ثبت‌نام ناقص است.");
                  const shiftsReq = tx.objectStore("shifts").getAll();
                  shiftsReq.onerror = () => abortWith("خواندن شیفت‌ها ناموفق بود.");
                  shiftsReq.onsuccess = () => {
                    const shifts = shiftsReq.result;
                    const mapped = shiftUids.map(uid => shifts.find(row => String(row.uid) === String(uid)));
                    if (mapped.some(x => !x)) return abortWith("یکی از شیفت‌های مرتبط هنوز دریافت نشده است.");
                    record.shiftIds = mapped.map(x => x.id);
                    persist();
                  };
                  return;
                }
                persist();
              };
              const persist = () => {
                if (event.store === "settings") {
                  if (current) record.key = current.key;
                } else if (current) record.id = current.id;
                else delete record.id;
                record._syncVersion = Number(event.recordVersion) || 0;
                record._syncUpdatedAt = event.modifiedAt || source._syncUpdatedAt || source.updatedAt || source.createdAt || event.serverTime || new Date().toISOString();
                if (event.store === "settings") {
                  console.error("ACADEMY_SETTINGS_CONSTRAINT_DIAG", {
                    seq: event.seq, uid: event.uid, keyPath: dataStore.keyPath, autoIncrement: dataStore.autoIncrement,
                    currentFound: !!current, currentKey: current?.key ?? null,
                    incomingKey: record.key ?? null, incomingValue: record.value,
                    existingValue: rows.find(row => String(row.key) === String(record.key))?.value ?? null,
                    duplicateKey: rows.filter(row => String(row.key) === String(record.key)).map(row => ({
                      key: row.key, uid: row.uid, value: row.value, syncVersion: row._syncVersion, fields: Object.keys(row)
                    })),
                    indexes: Array.from(dataStore.indexNames).map(name => {
                      const idx = dataStore.index(name);
                      return { name: idx.name, keyPath: idx.keyPath, unique: idx.unique };
                    })
                  });
                }
                const putReq = current ? dataStore.put(record) : dataStore.add(record);
                putReq.onsuccess = () => { applied++; next(); };
              };
              resolveRelations();
            };
          };
        };
        next();
      };
      tx.oncomplete = () => {
        (events || []).forEach(event => {
          if (!event || !event.eventId) return;
          void upsertSyncTrail({
            eventId: event.eventId, store: event.store, uid: event.uid, operation: event.operation,
            label: trailSubjectLabel_(event.store, event.payload || event, event.operation),
            direction: "in",
            stages: { onDevice: false, queued: false, sentToServer: true, appliedOnServer: true, appliedOnThisDevice: true, appliedOnOtherDevices: "unknown" },
            status: "pulled",
            detail: "از سرور دریافت و روی این دستگاه اعمال شد",
            serverSeq: event.seq
          });
        });
        resolve({ applied, skippedOwn, conflicts, cursor });
      };
      tx.onerror = (errorEvent) => {
        const failedRequest = errorEvent.target;
        console.error("ACADEMY_IDB_TRANSACTION_ERROR", {
          transactionErrorName: tx.error?.name || null,
          transactionErrorMessage: tx.error?.message || null,
          requestErrorName: failedRequest?.error?.name || null,
          requestErrorMessage: failedRequest?.error?.message || null,
          requestSource: failedRequest?.source?.name || null,
          eventType: errorEvent?.type
        });
        reject(tx.error || failedRequest?.error || new Error("اعمال تغییرات دریافتی ناموفق بود."));
      };
      tx.onabort = () => reject(tx.error || new Error("تراکنش دریافت لغو شد؛ نشانگر دریافت جلو نرفت."));
    });
  }
    function hexToBytes(hex) {
    const value = String(hex || '').toLowerCase();
    if (!/^(?:[0-9a-f]{2})+$/.test(value)) throw new Error("ساختار کلید ورود مدیر معتبر نیست.");
    return Uint8Array.from(value.match(/.{2}/g), pair => parseInt(pair, 16));
  }

  async function getOrCreateManagerDeviceId() {
    let deviceId = await getSyncMeta("managerDeviceId");
    if (deviceId) return String(deviceId);
    if (!globalThis.crypto || !crypto.getRandomValues) throw new Error("مرورگر امکان ساخت شناسه امن دستگاه را ندارد.");
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    deviceId = Array.from(bytes).map(b => b.toString(16).padStart(2, "0")).join("");
    await setSyncMeta("managerDeviceId", deviceId);
    return deviceId;
  }

  async function getManagerSession() {
    const session = volatileManagerSession;
    if (!session || !session.managerId || !session.deviceId || !session.sessionToken) return null;
    if (!Number.isFinite(Number(session.expiresAt)) || Number(session.expiresAt) <= Date.now()) {
      volatileManagerSession = null;
      return null;
    }
    return session;
  }

  async function clearManagerSession() {
    volatileManagerSession = null;
    try { await setSyncMeta("managerSession", null); } catch (_) {}
  }

  async function getManagerAuthStatus(endpointOverride) {
    return callSyncApi({ action: "managerAuth.status" }, endpointOverride);
  }

  /** خواندن salt/hash/uid مدیر از سرور (بدون تغییر پروتکل احراز هویت). */
  async function fetchManagerCredentials(username, endpointOverride) {
    const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
    const uname = String(username || "").trim().toLowerCase();
    if (!uname) throw new Error("نام کاربری نامعتبر است.");
    const creds = await callSyncApi({ action: "managerAuth.getCredentials", username: uname }, endpoint);
    if (!creds || creds.ok !== true) {
      throw new Error(creds?.error || "دریافت اطلاعات ورود مدیر از سرور ناموفق بود.");
    }
    return creds;
  }

  async function putLocalUser(user) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("users", "readwrite");
      const store = tx.objectStore("users");
      const req = store.put(user);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async function managerLogin(user, endpointOverride) {
    if (!user || !user.uid || !user.username || !user.salt || !user.hash) {
      throw new Error("برای ورود مدیر مرکزی، شناسه و اطلاعات هش‌شده حساب محلی لازم است.");
    }

    // اگر نشست معتبر برای همین کاربر در همین تب وجود دارد، دوباره challenge/verify نکن
    const existing = volatileManagerSession;
    if (existing && String(existing.managerId) === String(user.uid) &&
        String(existing.username || "").trim().toLowerCase() === String(user.username).trim().toLowerCase() &&
        Number.isFinite(Number(existing.expiresAt)) && Number(existing.expiresAt) > Date.now() + 60000) {
      return existing;
    }

    const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
    const username = String(user.username).trim().toLowerCase();
    const status = await getManagerAuthStatus(endpoint);
    if (!status.configured) throw new Error("manager_not_configured");
    const managers = Array.isArray(status.managers) ? status.managers : [];
    if (managers.length && !managers.some(m => String(m.username).trim().toLowerCase() === username)) {
      throw new Error("این حساب، مدیر مرکزی ثبت‌شده نیست؛ ورود محلی همچنان فعال است.");
    }

    try {
      const creds = await callSyncApi({ action: "managerAuth.getCredentials", username }, endpoint);
      if (creds && creds.ok && creds.hash && creds.salt && creds.uid) {
        // همیشه شناسه سرور را مبنا قرار بده تا mismatch با حساب سرور پیش نیاید
        let changed = false;
        if (String(creds.hash).toLowerCase() !== String(user.hash).toLowerCase()) {
          user.hash = String(creds.hash);
          user.salt = String(creds.salt);
          changed = true;
        }
        if (String(creds.uid) !== String(user.uid)) {
          user.uid = String(creds.uid);
          changed = true;
        }
        if (changed) await putLocalUser(user);
      }
    } catch (e) {
      console.warn("getCredentials failed, continuing with local hash:", e);
    }

    const deviceId = await getOrCreateManagerDeviceId();
    const challenge = await callSyncApi({ action: "managerAuth.challenge", username, deviceId }, endpoint);
    if (!challenge.challengeId || !challenge.nonce) throw new Error("چالش ورود مدیر از سرور معتبر نیست.");
    const message = ["karamatloo-manager-login-v1", challenge.challengeId, challenge.nonce, username, deviceId].join("|");
    const key = await crypto.subtle.importKey("raw", hexToBytes(user.hash), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
    const proof = Array.from(new Uint8Array(signature)).map(b => b.toString(16).padStart(2, "0")).join("");
    const verified = await callSyncApi({ action: "managerAuth.verify", challengeId: challenge.challengeId,
      username, deviceId, proof }, endpoint);
    if (verified.authenticated !== true || String(verified.managerId || "") !== String(user.uid)) {
      throw new Error("این حساب، مدیر مرکزی ثبت‌شده نیست یا شناسه آن با سرور مطابقت ندارد.");
    }
    const session = { managerId: String(verified.managerId), username, deviceId,
      sessionId: String(verified.sessionId || ""), sessionToken: String(verified.sessionToken || ""),
      syncApiEnabled: status.apiEnabled === true, expiresAt: Number(verified.expiresAt) };
    if (!session.sessionToken || !Number.isFinite(session.expiresAt) || session.expiresAt <= Date.now()) {
      throw new Error("نشست مدیر از سرور معتبر دریافت نشد.");
    }
    volatileManagerSession = session;
    return session;
  }

  async function createOwnerChallenge(action, endpointOverride) {
    if (!["ownerBootstrap", "ownerChange"].includes(action)) throw new Error("عملیات مالک نامعتبر است.");
    const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
    const challenge = await callSyncApi({ action: "managerAuth.ownerChallenge", ownerAction: action }, endpoint);
    if (!challenge.challengeId || !/^[0-9a-f]{64}$/i.test(String(challenge.nonce || ""))) {
      throw new Error("چالش یک‌بارمصرف مالک از سرور معتبر دریافت نشد.");
    }
    return challenge;
  }

  async function ownerRebuildServerFromDrive({ idToken, challengeId, fileId }, endpointOverride) {
    const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
    if (!idToken || !challengeId || !fileId) throw new Error("توکن مالک، چالش یا شناسه فایل ناقص است.");
    const result = await callSyncApi({
      action: "managerAuth.ownerRebuildFromDrive",
      idToken: String(idToken),
      challengeId: String(challengeId),
      fileId: String(fileId).trim()
    }, endpoint);
    if (!result || result.ok !== true) {
      throw new Error(result?.error || result?.message || "بازسازی سرور ناموفق بود.");
    }
    return result;
  }

  async function ownerSetManager(action, idToken, user, challengeId, endpointOverride) {
    if (!["ownerBootstrap", "ownerChange"].includes(action)) throw new Error("عملیات مالک نامعتبر است.");
    if (!idToken || !/^[a-f0-9]{64}$/i.test(String(challengeId || "")) || !user || !user.uid || !user.username || !user.salt || !user.hash) {
      throw new Error("توکن مالک، چالش سرور یا اطلاعات حساب مدیر ناقص است.");
    }
    const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
    const result = await callSyncApi({ action: "managerAuth." + action, idToken, challengeId,
      manager: { uid: String(user.uid), username: String(user.username).trim().toLowerCase(),
        salt: String(user.salt), hash: String(user.hash) } }, endpoint);
    await clearManagerSession();
    return result;
  }

  async function managerLogout(endpointOverride) {
    const session = await getManagerSession();
    if (!session) { await clearManagerSession(); return { revoked: false }; }
    try {
      const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
      const result = await callSyncApi({ action: "managerAuth.logout", managerId: session.managerId,
        deviceId: session.deviceId, sessionToken: session.sessionToken }, endpoint);
      await clearManagerSession();
      return result;
    } catch (error) {
      await clearManagerSession();
      throw error;
    }
  }

  async function callSyncApi(body, endpointOverride) {
    const endpoint = validateSyncEndpoint(endpointOverride || await getSyncEndpoint());
    const clientAppVersion = (typeof window !== "undefined" && window.KARAMATLOO_APP_VERSION) ? String(window.KARAMATLOO_APP_VERSION) : "";
    const clientDataGeneration = (typeof window !== "undefined" && window.KARAMATLOO_DATA_GENERATION != null) ? Number(window.KARAMATLOO_DATA_GENERATION) : null;
    body = { ...body, clientAppVersion, clientDataGeneration };
    if (String(body?.action || "").startsWith("syncV2.")) {
      const session = await getManagerSession();
      if (!session) throw new Error("برای همگام‌سازی باید با حساب مدیر مرکزی وارد شوید.");
      body = { ...body, managerId: session.managerId, deviceId: session.deviceId, sessionToken: session.sessionToken };
    }
    let response;
    try {
      response = await fetch(endpoint, {
        method: "POST", mode: "cors", redirect: "follow",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body)
      });
    } catch (error) {
      throw new Error("ارتباط با Google Apps Script برقرار نشد. ممکن است دسترسی شبکه یا محدودیت CORS مانع شده باشد: " + (error?.message || error));
    }
    let data;
    try { data = await response.json(); }
    catch (_) { throw new Error("پاسخ Google Apps Script قابل خواندن نیست؛ نشانی Web App و انتشار آن را بررسی کنید."); }
    if (!response.ok || data?.ok === false) {
      const errCode = String(data?.error || "");
      if (errCode === "upgrade_required" || errCode === "generation_mismatch") {
        throw new Error(data?.message || "upgrade_required: لطفاً نسخه جدید برنامه را نصب کنید. همگام‌سازی با این نسخه مجاز نیست.");
      }
      throw new Error(data?.error || ("خطای سرور: " + response.status));
    }
    return data;
  }

  async function getSyncConflictEvents() {
    const rows = await request("syncOutbox", "readonly", s => s.getAll());
    return rows.filter(row => row.status === "conflict").sort((a, b) => a.id - b.id);
  }

  async function getSyncConflictDetails(eventIds = []) {
    if (!Array.isArray(eventIds) || !eventIds.length || eventIds.length > 100) throw new Error("برای دریافت جزئیات، یک تا ۱۰۰ شناسه تعارض لازم است.");
    const endpoint = await getSyncEndpoint();
    const result = await callSyncApi({ action: "syncV2.conflictDetails", conflictIds: eventIds }, endpoint);
    if (!Array.isArray(result.conflicts)) throw new Error("ساختار جزئیات تعارض از سرور معتبر نیست.");
    return result.conflicts;
  }

  async function applyResolvedConflictState(storeName, uid, operation, payload, recordVersion, resolutionEventId, choice) {
    if (!SYNCABLE_STORES.has(storeName) || !uid || !["upsert", "delete"].includes(operation)) throw new Error("ساختار نتیجه حل تعارض معتبر نیست.");
    const db = await open();
    const txStores = [...SYNCABLE_STORES, "syncOutbox"];
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(txStores, "readwrite"); }
      catch (error) { reject(error); return; }
      const dataStore = tx.objectStore(storeName);
      const outbox = tx.objectStore("syncOutbox");
      const dataReq = dataStore.getAll();
      const queueReq = outbox.index("storeUid").getAll([storeName, String(uid)]);
      let dataReady = false, queueReady = false, processed = false;
      const abortWith = message => { try { tx.abort(); } catch (_) {} reject(new Error(message)); };
      const finish = () => {
        if (!dataReady || !queueReady || processed) return;
        processed = true;
        const current = dataReq.result.find(row => String(row.uid) === String(uid));
        const markRowsResolved = () => {
          (queueReq.result || []).forEach(row => {
            if (["pending", "conflict", "blocked"].includes(row.status)) {
              row.status = "resolved";
              row.resolvedAt = new Date().toISOString();
              row.resolutionEventId = resolutionEventId || row.resolutionEventId || "";
              row.resolutionChoice = choice || "server";
              outbox.put(row);
            }
          });
        };
        if (operation === "delete") {
          if (current) dataStore.delete(storeName === "settings" ? current.key : current.id);
          markRowsResolved();
          return;
        }
        if (!payload || typeof payload !== "object" || String(payload.uid || "") !== String(uid)) return abortWith("رکورد نهایی با UID تعارض مطابقت ندارد.");
        const record = { ...payload };
        const refs = record._syncRefs || {};
        delete record._syncRefs;
        const relationEntries = Object.entries(RELATIONS[storeName] || {});
        let relationIndex = 0;
        const persist = () => {
          if (storeName === "settings") {
            if (current) record.key = current.key;
          } else if (current) record.id = current.id;
          else delete record.id;
          record._syncVersion = Number(recordVersion) || 0;
          record._syncUpdatedAt = new Date().toISOString();
          const putReq = current ? dataStore.put(record) : dataStore.add(record);
          putReq.onerror = () => abortWith("ثبت نسخه نهایی رکورد پس از حل تعارض ناموفق بود.");
          putReq.onsuccess = markRowsResolved;
        };
        const resolveRelations = () => {
          if (relationIndex < relationEntries.length) {
            const [field, targetName] = relationEntries[relationIndex++];
            if (record[field] == null) return resolveRelations();
            const targetUid = refs[field];
            if (!targetUid) return abortWith(`شناسه پایدار ارتباط ${field} برای ${storeName} موجود نیست.`);
            const targetReq = tx.objectStore(targetName).getAll();
            targetReq.onerror = () => abortWith("خواندن رکورد مرتبط برای حل تعارض ناموفق بود.");
            targetReq.onsuccess = () => {
              const target = targetReq.result.find(row => String(row.uid) === String(targetUid));
              if (!target) return abortWith(`رکورد مرتبط ${targetName}/${targetUid} روی این دستگاه موجود نیست.`);
              record[field] = target.id;
              resolveRelations();
            };
            return;
          }
          if (storeName === "enrollments" && Array.isArray(payload.shiftIds)) {
            const shiftUids = refs.shiftIds;
            if (!Array.isArray(shiftUids) || shiftUids.length !== payload.shiftIds.length) return abortWith("ارتباط شیفت‌های ثبت‌نام برای حل تعارض ناقص است.");
            const shiftsReq = tx.objectStore("shifts").getAll();
            shiftsReq.onerror = () => abortWith("خواندن شیفت‌ها برای حل تعارض ناموفق بود.");
            shiftsReq.onsuccess = () => {
              const shifts = shiftsReq.result;
              const mapped = shiftUids.map(id => shifts.find(row => String(row.uid) === String(id)));
              if (mapped.some(row => !row)) return abortWith("یکی از شیفت‌های مرتبط برای حل تعارض پیدا نشد.");
              record.shiftIds = mapped.map(row => row.id);
              persist();
            };
            return;
          }
          persist();
        };
        resolveRelations();
      };
      dataReq.onsuccess = () => { dataReady = true; finish(); };
      dataReq.onerror = () => abortWith("خواندن اطلاعات محلی برای حل تعارض ناموفق بود.");
      queueReq.onsuccess = () => { queueReady = true; finish(); };
      queueReq.onerror = () => abortWith("خواندن صف محلی تعارض ناموفق بود.");
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error("ثبت نتیجه حل تعارض ناموفق بود."));
      tx.onabort = () => reject(tx.error || new Error("تراکنش حل تعارض لغو شد؛ اطلاعات ناقص ثبت نشدند."));
    });
  }

  async function resolveSyncConflict(conflictEventId, choice) {
    const id = String(conflictEventId || "");
    if (!id) throw new Error("شناسه تعارض الزامی است.");
    const endpoint = await getSyncEndpoint();
    const detailsResult = await callSyncApi({ action: "syncV2.conflictDetails", conflictIds: [id] }, endpoint);
    const detail = Array.isArray(detailsResult.conflicts) ? detailsResult.conflicts.find(row => String(row.conflictId) === id) : null;
    if (!detail) throw new Error("جزئیات این تعارض در سرور پیدا نشد یا متعلق به این دستگاه نیست.");
    const rows = await request("syncOutbox", "readonly", s => s.getAll());
    const conflictRow = rows.find(row => String(row.eventId) === id);
    if (!conflictRow) throw new Error("رویداد محلی مربوط به این تعارض پیدا نشد.");

    if (String(detail.status) === "RESOLVED") {
      const latest = detail.latestServerEvent;
      if (!latest) throw new Error("تعارض در سرور حل‌شده است، اما نسخه نهایی قابل دریافت نیست؛ اطلاعات محلی تغییر نکرد.");
      await applyResolvedConflictState(detail.store, detail.uid, latest.operation, latest.payload,
        latest.recordVersion, detail.resolution?.eventId || "", "server");
      return { resolved: true, alreadyResolved: true };
    }
    if (String(detail.status) !== "OPEN") throw new Error("این تعارض دیگر در وضعیت باز نیست؛ جزئیات را دوباره بررسی کنید.");
    if (!["server", "local"].includes(choice)) throw new Error("انتخاب نسخه سرور یا نسخه این دستگاه الزامی است.");

    const related = rows.filter(row => row.store === detail.store && String(row.uid) === String(detail.uid) && ["pending", "conflict", "blocked"].includes(row.status)).sort((a, b) => a.id - b.id);
    const latestLocal = related[related.length - 1] || conflictRow;
    let operation, payload;
    if (choice === "server") {
      if (!detail.latestServerEvent) throw new Error("برای این رکورد نسخه نهایی قابل بازیابی از سرور وجود ندارد؛ پذیرش نسخه سرور امن نیست.");
      operation = detail.latestServerEvent.operation;
      payload = detail.latestServerEvent.payload;
    } else {
      operation = latestLocal.operation;
      payload = latestLocal.payload;
      const serverTime = Date.parse(String(detail.latestServerEvent?.modifiedAt || ""));
      const resolutionTime = new Date(Math.max(Date.now(), Number.isFinite(serverTime) ? serverTime + 1 : 0)).toISOString();
      payload = { ...payload, _syncUpdatedAt: resolutionTime };
    }
    if (!payload || String(payload.uid || "") !== String(detail.uid)) throw new Error("نسخه انتخاب‌شده برای حل تعارض معتبر نیست.");
    if (operation === "upsert") {
      const refs = payload._syncRefs || {};
      const missingRelation = Object.entries(RELATIONS[detail.store] || {}).some(([field]) => payload[field] != null && !refs[field]);
      const missingShifts = detail.store === "enrollments" && Array.isArray(payload.shiftIds) &&
        (!Array.isArray(refs.shiftIds) || refs.shiftIds.length !== payload.shiftIds.length || refs.shiftIds.some(value => !value));
      if (missingRelation || missingShifts) throw new Error("ارجاع‌های این نسخه کامل نیست؛ برای جلوگیری از ایجاد رکورد ناقص، حل تعارض متوقف شد.");
    }

    let resolutionEventId = conflictRow.resolutionEventId || makeEventId();
    if (conflictRow.resolutionEventId && conflictRow.resolutionChoice && conflictRow.resolutionChoice !== choice) {
      throw new Error("برای این تعارض یک درخواست حل قبلی ثبت شده است؛ ابتدا همان انتخاب را دوباره بررسی کنید.");
    }
    const baseVersion = Number(detail.latestServerVersion) || 0;
    if (!conflictRow.resolutionEventId) {
      const db = await open();
      await runTransaction(db, ["syncOutbox"], "readwrite", tx => {
        const store = tx.objectStore("syncOutbox");
        const req = store.index("eventId").get(id);
        req.onsuccess = () => {
          if (!req.result) { try { tx.abort(); } catch (_) {} return; }
          const row = req.result;
          row.resolutionEventId = resolutionEventId;
          row.resolutionChoice = choice;
          row.resolutionBaseVersion = baseVersion;
          row.resolutionOperation = operation;
          row.resolutionPayload = payload;
          store.put(row);
        };
      });
    } else {
      resolutionEventId = conflictRow.resolutionEventId;
      operation = conflictRow.resolutionOperation;
      payload = conflictRow.resolutionPayload;
    }

    let result;
    try {
      result = await callSyncApi({ action: "syncV2.resolveConflict", conflictId: id, change: {
        eventId: resolutionEventId, store: detail.store, uid: detail.uid,
        operation, baseVersion: conflictRow.resolutionBaseVersion ?? baseVersion, payload
      } }, endpoint);
    } catch (error) {
      if (String(error.message || "").includes("نسخه مبنای تغییر با آخرین نسخه سرور یکسان نیست")) {
        const db = await open();
        await runTransaction(db, ["syncOutbox"], "readwrite", tx => {
          const store = tx.objectStore("syncOutbox");
          const req = store.index("eventId").get(id);
          req.onsuccess = () => {
            if (req.result) {
              delete req.result.resolutionEventId; delete req.result.resolutionChoice;
              delete req.result.resolutionBaseVersion; delete req.result.resolutionOperation; delete req.result.resolutionPayload;
              store.put(req.result);
            }
          };
        });
        throw new Error("نسخه سرور هم‌زمان تغییر کرده است. جزئیات تعارض تازه شد؛ دوباره یکی از دو نسخه را انتخاب کنید.");
      }
      throw error;
    }
    await applyResolvedConflictState(detail.store, detail.uid, operation, payload,
      Number(result.acceptedSeq) || baseVersion, resolutionEventId, choice);
    return { resolved: true, alreadyResolved: !!result.alreadyResolved, resolutionEventId, acceptedSeq: Number(result.acceptedSeq) || 0 };
  }

    async function getFullSnapshot(userParam = null) {
    const endpoint = await getSyncEndpoint();
    if (!endpoint) throw new Error("نشانی سرویس همگام‌سازی تنظیم نشده است.");
    const user = userParam || (typeof getCurrentUser === "function" ? getCurrentUser() : (typeof window !== "undefined" ? window.currentUser : null));
    if (!user || user.role !== "admin") throw new Error("برای دریافت اطلاعات مرجع باید با حساب مدیر وارد شوید.");
    let session = await getManagerSession();
    if (!session || String(session.managerId) !== String(user.uid)) {
      session = await managerLogin(user);
    }
    if (!session || !session.sessionToken) throw new Error("نشست معتبر مدیر مرکزی برقرار نشد.");
    const result = await callSyncApi({ action: "syncV2.getSnapshot" }, endpoint);
    if (!result || result.ok !== true || !result.snapshot) throw new Error("Snapshot کامل از سرور دریافت نشد.");
    return result.snapshot;
  }

  async function installGenerationSnapshot(snapshot, generation) {
    if (!snapshot || !snapshot.stores || typeof snapshot.stores !== "object") throw new Error("ساختار Snapshot معتبر نیست.");
    const cursor = Number(snapshot.cursor);
    if (!Number.isSafeInteger(cursor) || cursor < 0) throw new Error("نشانگر Snapshot معتبر نیست.");
    const names = Array.from(SYNCABLE_STORES);
    for (const name of names) {
      if (!Array.isArray(snapshot.stores[name])) throw new Error("فهرست اطلاعات ناقص است: " + name);
      for (const row of snapshot.stores[name]) {
        if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("رکورد نامعتبر در " + name);
        if (name === "settings") { if (row.key == null) throw new Error("تنظیم بدون کلید دریافت شد."); }
        else if (!row.uid) { throw new Error("رکورد بدون UID در " + name); }
      }
    }
    const db = await open();
    const txNames = [...names, "syncOutbox", "syncMeta"];
    return new Promise((resolve, reject) => {
      let tx;
      try { tx = db.transaction(txNames, "readwrite"); }
      catch (e) { reject(e); return; }
      tx.oncomplete = () => {
        generationMigrationLock = false;
        resolve({ installed: true, cursor, generation: Number(generation) });
      };
      tx.onerror = () => { generationMigrationLock = false; reject(tx.error || new Error("ثبت Snapshot ناموفق بود.")); };
      tx.onabort = () => { generationMigrationLock = false; reject(tx.error || new Error("تراکنش جایگزینی Snapshot لغو شد.")); };
      const settingsStore = tx.objectStore("settings");
      const settingsRequest = settingsStore.getAll();
      settingsRequest.onerror = () => { try { tx.abort(); } catch (_) {} };
      settingsRequest.onsuccess = () => {
        try {
          const localSettings = settingsRequest.result.filter(row => LOCAL_ONLY_SETTINGS.has(String(row.key || "")));
          for (const name of names) {
            const store = tx.objectStore(name);
            store.clear();
            let rows = snapshot.stores[name];
            if (name === "settings") {
              rows = rows.filter(row => !LOCAL_ONLY_SETTINGS.has(String(row.key || "")));
              rows = [...rows, ...localSettings];
            }
            rows.forEach(row => store.put(row));
          }
          tx.objectStore("syncOutbox").clear();
          const meta = tx.objectStore("syncMeta");
          meta.put({ key: "dataGeneration", value: Number(generation) });
          meta.put({ key: "pullCursor", value: cursor });
          meta.put({ key: "lastFullSyncAt", value: new Date().toISOString() });
        } catch (e) {
          try { tx.abort(); } catch (_) {}
        }
      };
    });
  }

  async function syncNow() {
    if (generationMigrationLock) throw new Error("همگام‌سازی تا پایان دریافت اطلاعات مرجع متوقف است.");
    if (activeSyncPromise) return activeSyncPromise;
    const run = syncNowInternal();
    activeSyncPromise = run;
    try { return await run; }
    finally { if (activeSyncPromise === run) activeSyncPromise = null; }
  }

  async function syncNowInternal() {
    if (generationMigrationLock) throw new Error("همگام‌سازی تا پایان دریافت اطلاعات مرجع متوقف است.");
    const endpoint = await getSyncEndpoint();
    if (!endpoint) throw new Error("نشانی سرویس همگام‌سازی تنظیم نشده است.");
    const callApi = body => callSyncApi(body, endpoint);

    let pushed = 0, conflicted = 0, superseded = 0, pulled = 0, pages = 0;

    for (let batchNo = 0; batchNo < 100; batchNo++) {
      if (generationMigrationLock) throw new Error("همگام‌سازی به علت شروع مهاجرت متوقف شد.");
      const batch = await getPendingSyncBatch(10);
      if (generationMigrationLock) throw new Error("همگام‌سازی به علت شروع مهاجرت متوقف شد.");
      if (!batch.length) break;

      const result = await callApi({
        action: "syncV2.push",
        changes: batch.map(row => ({
          eventId: row.eventId, store: row.store, uid: row.uid,
          operation: row.operation, baseVersion: row.baseVersion,
          modifiedAt: row.payload?._syncUpdatedAt || row.payload?.updatedAt || row.payload?.createdAt || row.createdAt,
          payload: row.payload
        }))
      });

      if (generationMigrationLock) throw new Error("مهاجرت آغاز شده است؛ پاسخ ارسال قبلی اعمال نشد.");

      const accepted = [ ...(result.acceptedEventVersions || []), ...(result.duplicateEventVersions || []) ];
      const conflictIds = Array.isArray(result.conflictEventIds) ? result.conflictEventIds : [];
      const supersededIds = Array.isArray(result.supersededEventIds) ? result.supersededEventIds : [];
      const autoResolvedList = Array.isArray(result.autoResolved) ? result.autoResolved : [];
      const autoByEventId = {};
      autoResolvedList.forEach(item => {
        if (item && item.eventId) autoByEventId[String(item.eventId)] = item;
      });

      const acceptedCount = accepted.length ? await markSyncAccepted(accepted) : 0;
      const conflictCount = conflictIds.length ? await markSyncConflicts(conflictIds) : 0;
      const supersededCount = supersededIds.length
        ? await markSyncSuperseded(supersededIds, autoByEventId)
        : 0;
      if (autoResolvedList.length) {
        await recordAutoResolvedDecisions(autoResolvedList);
      }

      if (acceptedCount !== accepted.length || conflictCount !== conflictIds.length || supersededCount !== supersededIds.length) {
        throw new Error("تعداد تأییدهای ثبت‌شده با پاسخ سرور برابر نیست؛ صف محلی برای بررسی حفظ شد.");
      }

      pushed += acceptedCount;
      conflicted += conflictCount;
      superseded += supersededCount;

      const resolvedIds = new Set([...accepted.map(x => String(x.eventId)), ...conflictIds.map(String), ...supersededIds.map(String)]);
      const unaccounted = batch.filter(x => !resolvedIds.has(String(x.eventId)));
      if (unaccounted.length) throw new Error("سرور درباره بعضی تغییرات پاسخ قطعی نداد؛ آن تغییرات در صف محلی باقی ماندند.");
    }

    if (generationMigrationLock) throw new Error("همگام‌سازی به علت شروع مهاجرت متوقف شد.");
    if ((await getPendingSyncBatch(1)).length) throw new Error("تعداد تغییرات ارسالی از سقف هر نوبت بیشتر است؛ همگام‌سازی را دوباره اجرا کنید.");

    let pullCompleted = false;
    let lastServerCursor = 0;
    for (let page = 0; page < 50; page++) {
      if (generationMigrationLock) throw new Error("دریافت تغییرات به علت شروع مهاجرت متوقف شد.");
      const cursor = Number(await getSyncMeta("pullCursor")) || 0;
      if (generationMigrationLock) throw new Error("دریافت تغییرات به علت شروع مهاجرت متوقف شد.");

      const result = await callApi({ action: "syncV2.pull", cursor, limit: 200 });
      if (generationMigrationLock) throw new Error("مهاجرت آغاز شده است؛ پاسخ دریافت قبلی اعمال نشد.");

      if (!Array.isArray(result.events)) throw new Error("ساختار پاسخ دریافت اطلاعات نامعتبر است.");
      if (Number.isSafeInteger(Number(result.serverCursor))) {
        lastServerCursor = Math.max(lastServerCursor, Number(result.serverCursor));
      }
      if (!result.events.length) {
        if (!Number.isSafeInteger(Number(result.cursor)) || Number(result.cursor) !== cursor || result.hasMore === true) {
          throw new Error("پاسخ خالی سرور با نشانگر دریافت محلی سازگار نیست؛ نشانگر تغییر نکرد.");
        }
        pullCompleted = true;
        break;
      }
      const applied = await applyRemoteEvents(result.events, Number(result.cursor));
      pulled += applied.applied;
      pages++;
      if (!result.hasMore) { pullCompleted = true; break; }
    }
    if (!pullCompleted) throw new Error("دریافت تغییرات در چند صفحه کامل نشد؛ برای ادامه دوباره همگام‌سازی را اجرا کنید.");

    const finalCursor = Number(await getSyncMeta("pullCursor")) || 0;
    const finishedAt = new Date().toISOString();
    await setSyncMeta("lastFullSyncAt", finishedAt);
    await setSyncMeta("lastKnownServerCursor", lastServerCursor || finalCursor);
    await setSyncMeta("lastSyncSummary", {
      at: finishedAt,
      pushed,
      pulled,
      conflicted,
      superseded,
      pages,
      pullCursor: finalCursor,
      serverCursor: lastServerCursor || finalCursor
    });

    return {
      pushed,
      pulled,
      conflicted,
      superseded,
      pages,
      pullCursor: finalCursor,
      serverCursor: lastServerCursor || finalCursor,
      syncedAt: finishedAt,
      queue: await getSyncQueueSummary()
    };
  }

  async function clearForNewGeneration() {
    generationMigrationLock = true;
    const runningSync = activeSyncPromise;
    if (runningSync) { try { await runningSync; } catch (error) { console.warn("Sync قبلی متوقف شد:", error); } }

    const keepStores = new Set(["users", "settings", "backups"]);
    const db = await open();
    const operational = Array.from(db.objectStoreNames).filter(name => !keepStores.has(name) && name !== "syncMeta");
    const txStores = [...operational, "syncMeta"];

    await new Promise((resolve, reject) => {
      const tx = db.transaction(txStores, "readwrite");
      operational.forEach(name => { tx.objectStore(name).clear(); });
      const meta = tx.objectStore("syncMeta");
      const req = meta.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return;
        // endpoint/deviceId و پرچم انتخاب منبع داده حفظ می‌شوند
        if (!["endpoint", "deviceId", "dataSourceReady", "clientAppVersion"].includes(String(cursor.key))) cursor.delete();
        cursor.continue();
      };
      req.onerror = () => { try { tx.abort(); } catch (_) {} };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error("پاک‌سازی اطلاعات انجام نشد."));
      tx.onabort = () => reject(tx.error || new Error("پاک‌سازی اطلاعات ناقص ماند."));
    });
    return operational;
  }

  async function getSyncQueueSummary() {
    const rows = await request("syncOutbox", "readonly", s => s.getAll());
    return rows.reduce((a, x) => { a[x.status] = (a[x.status] || 0) + 1; return a; }, { pending: 0, accepted: 0, conflict: 0, blocked: 0, resolved: 0, superseded: 0 });
  }

  async function getSyncMeta(key) {
    const row = await request("syncMeta", "readonly", s => s.get(key));
    return row ? row.value : null;
  }

  async function setSyncMeta(key, value) {
    const db = await open();
    return runTransaction(db, ["syncMeta"], "readwrite", tx => tx.objectStore("syncMeta").put({ key, value }));
  }

  return {
    open,
    setSyncEndpoint,
    getSyncEndpoint,
    getPendingSyncBatch,
    markSyncAccepted,
    markSyncConflicts,
    getSyncQueueSummary,
    getSyncTrail,
    rebuildSyncTrailFromOutbox,
    getSyncConflictEvents,
    getSyncConflictDetails,
    resolveSyncConflict,
    getAutoResolvedDecisions,
    clearAutoResolvedDecisions,
    bulkResolveConflictsByTimeOnServer,
    bulkClearResolvedLocalConflicts,
    syncNow,
    applyRemoteEvents,
    getSyncMeta,
    setSyncMeta,
    getManagerSession,
    clearManagerSession,
    getManagerAuthStatus,
    fetchManagerCredentials,
    managerLogin,
    ownerRebuildServerFromDrive,
    ownerSetManager,
    createOwnerChallenge,
    managerLogout,
    putLocalUser,
    getFullSnapshot,
    installGenerationSnapshot,
    clearForNewGeneration,
    getAll: name => request(name, "readonly", s => s.getAll()),
    get: (name, key) => request(name, "readonly", s => s.get(key)),
    put: async (name, value) => {
      const db = await open();
      const record = { ...value };
      if (!record.uid && record.id != null) { const old = await request(name, "readonly", s => s.get(record.id)); if (old?.uid) record.uid = old.uid; }
      if (!record.uid) record.uid = makeUid();
      record._syncUpdatedAt = new Date().toISOString();
      return runTransaction(db, [...new Set([name, ...SYNCABLE_STORES, "syncOutbox", "syncTrail"])], "readwrite", tx => {
        const req = tx.objectStore(name).put(record);
        req.onsuccess = () => { record.id = req.result; enqueueInTransaction(tx, name, record, "upsert"); };
        return record;
      }).then((id) => {
        try { window.dispatchEvent(new CustomEvent("academy-local-change", { detail: { store: name, operation: "upsert" } })); } catch (_) {}
        return id;
      });
    },
    add: async (name, value) => {
      const db = await open();
      const record = { ...value, uid: value.uid || makeUid(), _syncUpdatedAt: new Date().toISOString() };
      return runTransaction(db, [...new Set([name, ...SYNCABLE_STORES, "syncOutbox", "syncTrail"])], "readwrite", tx => {
        const req = tx.objectStore(name).add(record);
        req.onsuccess = () => { record.id = req.result; enqueueInTransaction(tx, name, record, "upsert"); };
        return record;
      }).then((id) => {
        try { window.dispatchEvent(new CustomEvent("academy-local-change", { detail: { store: name, operation: "upsert" } })); } catch (_) {}
        return id;
      });
    },
    delete: async (name, key) => {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([...new Set([name, ...SYNCABLE_STORES, "syncOutbox", "syncTrail"])], "readwrite");
        const store = tx.objectStore(name);
        const getReq = store.get(key);
        let existed = false;
        getReq.onsuccess = () => {
          const old = getReq.result;
          if (!old) return;
          existed = true;
          enqueueInTransaction(tx, name, old, "delete");
          store.delete(key);
        };
        tx.oncomplete = () => {
          if (existed) {
            try { window.dispatchEvent(new CustomEvent("academy-local-change", { detail: { store: name, operation: "delete" } })); } catch (_) {}
          }
          resolve(existed ? key : undefined);
        };
        tx.onerror = () => reject(tx.error || new Error("حذف رکورد ناموفق بود."));
        tx.onabort = () => reject(tx.error || new Error("حذف رکورد و ثبت رویداد آن هم‌زمان انجام نشد."));
      });
    },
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
        ["attendance", attendance.filter(x => attendanceIds.has(Number(x.id)))],
        ["enrollments", enrollments.filter(x => enrollmentIds.has(Number(x.id)))],
        ["payments", payments.filter(x => wanted.has(Number(x.studentId)) || chargeIds.has(Number(x.chargeId)))],
        ["financeCharges", charges.filter(x => chargeIds.has(Number(x.id)))],
        ["students", (await request("students", "readonly", s => s.getAll())).filter(x => wanted.has(Number(x.id)))]
      ];
      const db = await open();
      const names = [...new Set([...jobs.map(x => x[0]), ...SYNCABLE_STORES, "syncOutbox"])];
      await runTransaction(db, names, "readwrite", tx => {
        for (const [storeName, records] of jobs) {
          const store = tx.objectStore(storeName);
          for (const record of records) {
            enqueueInTransaction(tx, storeName, record, "delete");
            store.delete(record.id);
          }
        }
      }, "حذف گروهی کامل نشد؛ هیچ بخشی از تراکنش ثبت نشده است.");
      return wanted.size;
    },
    clearAcademyData: async () => {
      const keep = new Set(["users", "settings", "backups", "syncOutbox", "syncMeta", "_syncOutbox", "_syncState"]);
      const db = await open();
      const stores = Array.from(db.objectStoreNames).filter(n => !keep.has(n));
      const txStores = [...stores, "syncOutbox"];
      await new Promise((resolve, reject) => {
        const tx = db.transaction(txStores, "readwrite");
        stores.forEach(name => {
          const store = tx.objectStore(name);
          const req = store.getAll();
          req.onsuccess = () => {
            (req.result || []).forEach(record => enqueueInTransaction(tx, name, record, "delete"));
            store.clear();
          };
        });
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error || new Error("پاک‌سازی انجام نشد."));
        tx.onabort = () => reject(tx.error || new Error("پاک‌سازی انجام نشد؛ اطلاعات به‌صورت ناقص حذف نشدند."));
      });
      return stores;
    }
  };
})();