// Общее хранилище сохранённых страниц Vektor AI (IndexedDB)
// Работает и в Service Worker (importScripts), и на страницах popup.html / saved-pages.html
(function (root) {
  const DB_NAME = "VektorSavedPagesDB";
  const DB_VERSION = 1;
  const STORE_NAME = "pages";

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: "id" });
          store.createIndex("url", "url", { unique: false });
          store.createIndex("savedAt", "savedAt", { unique: false });
          store.createIndex("domain", "domain", { unique: false });
          store.createIndex("batchId", "batchId", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("IndexedDB open error"));
    });
  }

  function normalizeUrlKey(rawUrl) {
    try {
      const u = new URL(String(rawUrl || ""));
      u.hash = "";
      return u.toString();
    } catch (_) {
      return String(rawUrl || "").trim();
    }
  }

  async function findByUrl(rawUrl) {
    const key = normalizeUrlKey(rawUrl);
    if (!key) return null;
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const idx = tx.objectStore(STORE_NAME).index("url");
      const req = idx.get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function putPage(record) {
    const normalizedUrl = normalizeUrlKey(record.url);
    const existing = await findByUrl(normalizedUrl);
    const id = record.id || (existing && existing.id) || `pg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const htmlStr = String(record.html || "");
    const readerStr = String(record.readerHtml || "");
    const plainStr = String(record.plainText || "");
    const sizeBytes = new Blob([htmlStr, readerStr, plainStr]).size;

    const item = {
      id,
      url: normalizedUrl,
      title: String(record.title || normalizedUrl || "Без названия").slice(0, 240),
      domain: String(record.domain || ""),
      favicon: String(record.favicon || ""),
      savedAt: Number(record.savedAt) || Date.now(),
      excerpt: String(record.excerpt || plainStr.slice(0, 280)),
      plainText: plainStr,
      wordCount: Number(record.wordCount) || (plainStr ? plainStr.split(/\s+/).filter(Boolean).length : 0),
      readerHtml: readerStr,
      html: htmlStr,
      sizeBytes,
      batchId: record.batchId || (existing && existing.batchId) || null,
      batchTitle: record.batchTitle || (existing && existing.batchTitle) || null,
      isSibling: Boolean(record.isSibling)
    };

    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(item);
      req.onsuccess = () => resolve({
        id: item.id,
        url: item.url,
        title: item.title,
        domain: item.domain,
        favicon: item.favicon,
        savedAt: item.savedAt,
        excerpt: item.excerpt,
        wordCount: item.wordCount,
        sizeBytes: item.sizeBytes,
        batchId: item.batchId,
        batchTitle: item.batchTitle,
        isSibling: item.isSibling,
        updatedExisting: Boolean(existing)
      });
      req.onerror = () => reject(req.error);
    });
  }

  async function listPagesMeta() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const out = [];
      const req = store.openCursor();
      req.onsuccess = (ev) => {
        const cur = ev.target.result;
        if (!cur) {
          out.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
          resolve(out);
          return;
        }
        const v = cur.value;
        out.push({
          id: v.id,
          url: v.url,
          title: v.title,
          domain: v.domain,
          favicon: v.favicon,
          savedAt: v.savedAt,
          excerpt: v.excerpt || "",
          searchPreview: String(v.plainText || "").slice(0, 6000),
          wordCount: v.wordCount || 0,
          sizeBytes: v.sizeBytes || 0,
          batchId: v.batchId || null,
          batchTitle: v.batchTitle || null,
          isSibling: Boolean(v.isSibling)
        });
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function getCount() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).count();
      req.onsuccess = () => resolve(Number(req.result) || 0);
      req.onerror = () => reject(req.error);
    });
  }

  async function getPage(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function deletePage(id) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).delete(id);
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  async function clearAll() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const req = tx.objectStore(STORE_NAME).clear();
      req.onsuccess = () => resolve(true);
      req.onerror = () => reject(req.error);
    });
  }

  async function getAllUrlSet() {
    const list = await listPagesMeta();
    return new Set(list.map((p) => normalizeUrlKey(p.url)));
  }

  root.VektorSavedDB = {
    normalizeUrlKey,
    findByUrl,
    putPage,
    listPagesMeta,
    getCount,
    getPage,
    deletePage,
    clearAll,
    getAllUrlSet
  };
})(typeof self !== "undefined" ? self : window);
