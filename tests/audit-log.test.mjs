import assert from "node:assert/strict";
import test from "node:test";
import { createAuditEntries, withAudit } from "../app/lib/audit-log.mjs";

const context = { actorId: "u1", actorEmail: "owner@example.com", timestamp: "2026-07-15T10:00:00.000Z" };

test("creates readable add, edit and delete audit entries", () => {
  const before = {
      customers: [{ id: "c1", name: "قدیمی", phone: "1" }],
      expenses: [{ id: "e1", title: "پاکت", amount: 2 }],
      settings: { split: 50 },
    },
    after = {
      customers: [{ id: "c1", name: "جدید", phone: "1" }, { id: "c2", name: "تازه" }],
      expenses: [],
      settings: { split: 60 },
    },
    entries = createAuditEntries(before, after, context);
  assert.equal(entries.length, 4);
  assert.match(entries.find((row) => row.collection === "customers" && row.action === "update").summary, /مشتری/);
  assert.deepEqual(entries.find((row) => row.collection === "customers" && row.action === "update").changes[0], {
    field: "name", label: "نام", before: "قدیمی", after: "جدید",
  });
  assert.equal(entries.find((row) => row.collection === "expenses").action, "delete");
  assert.match(entries.find((row) => row.collection === "settings").summary, /درصد سهم کاوه/);
});

test("coalesces rapid edits of the same record into one human-readable event", () => {
  const first = withAudit(
      { customers: [{ id: "c1", name: "الف" }], auditLog: [] },
      { customers: [{ id: "c1", name: "ال" }], auditLog: [] },
      context,
    ),
    second = withAudit(
      first,
      { ...first, customers: [{ id: "c1", name: "الف جدید" }] },
      { ...context, timestamp: "2026-07-15T10:00:03.000Z" },
    );
  assert.equal(second.auditLog.length, 1);
  assert.equal(second.auditLog[0].changes[0].before, "الف");
  assert.equal(second.auditLog[0].changes[0].after, "الف جدید");
});

test("coalescing rapid edits preserves changes made to different fields", () => {
  const first = withAudit(
      { customers: [{ id: "c1", name: "الف", phone: "1" }], auditLog: [] },
      { customers: [{ id: "c1", name: "الف جدید", phone: "1" }], auditLog: [] },
      context,
    ),
    second = withAudit(
      first,
      { ...first, customers: [{ id: "c1", name: "الف جدید", phone: "2" }] },
      { ...context, timestamp: "2026-07-15T10:00:03.000Z" },
    );

  assert.equal(second.auditLog.length, 1);
  assert.deepEqual(
    second.auditLog[0].changes.map((change) => [change.field, change.before, change.after]),
    [["name", "الف", "الف جدید"], ["phone", "1", "2"]],
  );
});

test("preserves existing history when operational data is cleared", () => {
  const before = { sales: [{ id: "s1", customer: "مشتری" }], auditLog: [{ id: "old", timestamp: "2026-01-01" }] },
    result = withAudit(before, { sales: [], auditLog: [] }, context);
  assert.equal(result.auditLog[0].id, "old");
  assert.equal(result.auditLog.at(-1).action, "delete");
});

test("collapses a bulk restore into one readable system event", () => {
  const before = { sales: [{ id: "s1" }], expenses: [{ id: "e1" }], auditLog: [] },
    after = { sales: [], expenses: [], auditLog: [] },
    result = withAudit(before, after, {
      ...context,
      source: "backup_restore",
      summary: "بکاپ فضای کاری بازیابی شد",
      bulkSummaryOnly: true,
      actionOverride: "restore",
    });
  assert.equal(result.auditLog.length, 1);
  assert.equal(result.auditLog[0].collectionLabel, "کل سیستم");
  assert.equal(result.auditLog[0].action, "restore");
  assert.equal(result.auditLog[0].summary, "بکاپ فضای کاری بازیابی شد");
});

test("labels immutable period events as close and reopen", () => {
  const closed = withAudit(
      { periodClosures: [], auditLog: [] },
      { periodClosures: [{ id: "close", periodKey: "1405-04", status: "closed" }], auditLog: [] },
      context,
    ),
    reopened = withAudit(
      closed,
      { ...closed, periodClosures: [...closed.periodClosures, { id: "open", periodKey: "1405-04", status: "reopened" }] },
      { ...context, timestamp: "2026-07-15T10:01:00.000Z" },
    );
  assert.equal(closed.auditLog[0].action, "close");
  assert.equal(reopened.auditLog.at(-1).action, "reopen");
});
