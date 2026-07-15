import { DatabaseSync, backup } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
const requiredCollections = [
  "purchases",
  "roasts",
  "products",
  "mixes",
  "customers",
  "sales",
  "receipts",
  "checks",
  "expenses",
];
const optionalCollections = [
  "priceHistory", "supplierSources", "supplierQuotes", "partnerSettlements",
  "investors", "investorPayments", "supplierBills", "supplierPayments",
  "accountTransactions", "accountTransfers", "periodClosures", "auditLog",
  "auditNotes", "trash", "adjustments",
];
const collections = [...requiredCollections, ...optionalCollections];
export const CURRENT_SCHEMA_VERSION = 3;
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");
export const isValidState = (s) =>
  s &&
  typeof s === "object" &&
  requiredCollections.every((k) => Array.isArray(s[k])) &&
  optionalCollections.every((k) => s[k] == null || Array.isArray(s[k])) &&
  s.settings &&
  typeof s.settings === "object";
export const normalizeStateCollections = (state) => {
  if (!state || typeof state !== "object") return state;
  const normalized = { ...state };
  for (const key of optionalCollections)
    normalized[key] = Array.isArray(state[key]) ? state[key] : [];
  return normalized;
};
export class DesktopDatabase {
  constructor(userData) {
    this.dataDir = path.join(userData, "data");
    this.backupDir = path.join(userData, "backups");
    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.backupDir, { recursive: true });
    this.dbPath = path.join(this.dataDir, "bahar-coffee.sqlite");
    this.open();
  }
  open() {
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;");
    this.schema();
  }
  schema() {
    this.db.exec(
      `CREATE TABLE IF NOT EXISTS app_state(id INTEGER PRIMARY KEY CHECK(id=1),schema_version INTEGER NOT NULL,revision INTEGER NOT NULL,state_json TEXT NOT NULL,hash TEXT NOT NULL,updated_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS state_history(revision INTEGER PRIMARY KEY,state_json TEXT NOT NULL,hash TEXT NOT NULL,created_at TEXT NOT NULL);CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT,revision INTEGER,action TEXT,before_hash TEXT,after_hash TEXT,changed_collections TEXT,created_at TEXT);CREATE TABLE IF NOT EXISTS migration_history(version INTEGER PRIMARY KEY,applied_at TEXT);CREATE TABLE IF NOT EXISTS backup_history(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT,hash TEXT,created_at TEXT,kind TEXT,status TEXT);`,
    );
    for (const t of collections)
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS ${t}(id TEXT PRIMARY KEY,date TEXT,name TEXT,amount REAL,kg REAL,data_json TEXT NOT NULL)`,
      );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS settings(id TEXT PRIMARY KEY,data_json TEXT NOT NULL)",
    );
    this.db
      .prepare("INSERT OR IGNORE INTO migration_history VALUES(1,?)")
      .run(new Date().toISOString());
  }
  loadState() {
    const r = this.db
      .prepare("SELECT schema_version,state_json,revision,hash FROM app_state WHERE id=1")
      .get();
    if(!r)return null;const version=Number(r.schema_version);if(version<1||version>CURRENT_SCHEMA_VERSION)throw Error("UNSUPPORTED_SCHEMA");if(hash(r.state_json)!==r.hash)throw Error("STATE_HASH_MISMATCH");const state=JSON.parse(r.state_json);if(!isValidState(state))throw Error("INVALID_STATE");return{state:normalizeStateCollections(state),revision:r.revision,hash:r.hash,schemaVersion:version};
  }
  saveState(inputState, expectedRevision = 0, action = "save") {
    if (!isValidState(inputState)) throw Error("INVALID_STATE");
    const state = normalizeStateCollections(inputState);
    const json = JSON.stringify(state),
      after = hash(json),
      now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const old = this.db.prepare("SELECT * FROM app_state WHERE id=1").get(),
        rev = old ? old.revision : 0;
      if (rev !== expectedRevision) throw Error(`REVISION_CONFLICT:${rev}`);
      const changed = collections
        .concat("settings")
        .filter(
          (k) =>
            JSON.stringify(old ? JSON.parse(old.state_json)[k] : null) !==
            JSON.stringify(state[k]),
        );
      if (old)
        this.db
          .prepare("INSERT OR REPLACE INTO state_history VALUES(?,?,?,?)")
          .run(old.revision, old.state_json, old.hash, now);
      for (const t of collections) {
        this.db.exec(`DELETE FROM ${t}`);
        const q = this.db.prepare(
          `INSERT INTO ${t}(id,date,name,amount,kg,data_json) VALUES(?,?,?,?,?,?)`,
        );
        for (const x of state[t])
          q.run(
            String(x.id ?? crypto.randomUUID()),
            x.date ?? x.due ?? null,
            x.name ?? x.title ?? x.product ?? x.bean ?? null,
            x.amount ?? x.total ?? null,
            x.kg ?? x.input ?? null,
            JSON.stringify(x),
          );
      }
      this.db.exec("DELETE FROM settings");
      this.db
        .prepare("INSERT INTO settings VALUES(?,?)")
        .run("main", JSON.stringify(state.settings));
      const next = rev + 1;
      this.db
        .prepare("INSERT OR REPLACE INTO app_state VALUES(1,?,?,?,?,?)")
        .run(CURRENT_SCHEMA_VERSION, next, json, after, now);
      this.db
        .prepare("INSERT OR IGNORE INTO migration_history VALUES(?,?)")
        .run(CURRENT_SCHEMA_VERSION, now);
      this.db
        .prepare(
          "INSERT INTO audit_log(revision,action,before_hash,after_hash,changed_collections,created_at) VALUES(?,?,?,?,?,?)",
        )
        .run(
          next,
          action,
          old?.hash ?? null,
          after,
          JSON.stringify(changed),
          now,
        );
      this.db
        .prepare(
          "DELETE FROM state_history WHERE revision NOT IN(SELECT revision FROM state_history ORDER BY revision DESC LIMIT 200)",
        )
        .run();
      this.db.exec("COMMIT");
      return { revision: next, hash: after };
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async backupNow(kind = "manual") {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-"),
      p = path.join(this.backupDir, `${kind}-${stamp}.sqlite`),
      createdAt = new Date().toISOString();
    await backup(this.db, p);
    const h = hash(fs.readFileSync(p));
    this.db
      .prepare(
        "INSERT INTO backup_history(path,hash,created_at,kind,status) VALUES(?,?,?,?,?)",
      )
      .run(p, h, createdAt, kind, "ok");
    this.rotate(kind);
    return { path: p, hash: h, createdAt, kind };
  }
  async startupBackup() {
    const day = new Date().toISOString().slice(0, 10),
      last = this.db
        .prepare(
          "SELECT created_at FROM backup_history WHERE kind='daily' ORDER BY id DESC LIMIT 1",
        )
        .get();
    if (!last || !last.created_at.startsWith(day))
      await this.backupNow("daily");
  }
  rotate(kind) {
    const keep = kind === "daily" ? 14 : 8,
      rows = this.db
        .prepare(
          "SELECT id,path FROM backup_history WHERE kind=? ORDER BY id DESC",
        )
        .all(kind);
    for (const r of rows.slice(keep)) {
      try {
        fs.unlinkSync(r.path);
      } catch {}
      this.db.prepare("DELETE FROM backup_history WHERE id=?").run(r.id);
    }
  }
  listBackups() {
    return this.db
      .prepare("SELECT * FROM backup_history ORDER BY id DESC")
      .all();
  }
  async restoreBackup(p) {
    const rel=path.relative(path.resolve(this.backupDir),path.resolve(p)),allowed=rel&&!rel.startsWith("..")&&!path.isAbsolute(rel);
    if (!allowed || !fs.existsSync(p)) throw Error("INVALID_BACKUP");
    const preRestore=await this.backupNow("pre-restore");
    const test=new DatabaseSync(p,{readOnly:true}),ok=test.prepare("PRAGMA quick_check").all(),row=test.prepare("SELECT schema_version,state_json,hash FROM app_state WHERE id=1").get(),backupState=row?.state_json?JSON.parse(row.state_json):null,compatibleVersion=Number(row?.schema_version)>=1&&Number(row?.schema_version)<=CURRENT_SCHEMA_VERSION;if(ok[0]?.quick_check!=="ok"||!compatibleVersion||hash(row.state_json)!==row.hash||!isValidState(backupState)){test.close();throw Error("CORRUPT_BACKUP")}test.close();
    const rollback=`${this.dbPath}.restore-rollback`,temp=`${this.dbPath}.restore-new`;fs.copyFileSync(p,temp);this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");this.close();try{if(fs.existsSync(this.dbPath))fs.copyFileSync(this.dbPath,rollback);for(const side of ["-wal","-shm"])try{fs.unlinkSync(this.dbPath+side)}catch{}fs.renameSync(temp,this.dbPath);this.open();const loaded=this.loadState();this.db.prepare("INSERT INTO backup_history(path,hash,created_at,kind,status) VALUES(?,?,?,?,?)").run(preRestore.path,preRestore.hash,preRestore.createdAt,"pre-restore","ok");try{fs.unlinkSync(rollback)}catch{}return loaded}catch(e){try{if(fs.existsSync(rollback))fs.copyFileSync(rollback,this.dbPath)}finally{try{fs.unlinkSync(temp)}catch{}this.open()}throw e}
  }
  health() {
    return {
      quickCheck: this.db.prepare("PRAGMA quick_check").all(),
      foreignKeyCheck: this.db.prepare("PRAGMA foreign_key_check").all(),
    };
  }
  info() {
    return { dbPath: this.dbPath, backupDir: this.backupDir, schemaVersion: CURRENT_SCHEMA_VERSION };
  }
  close() {
    try {
      this.db.close();
    } catch {}
  }
}
