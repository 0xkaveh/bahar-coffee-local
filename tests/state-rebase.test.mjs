import assert from "node:assert/strict";
import test from "node:test";
import {
  rebaseWorkspaceState,
  workspaceStatesEqual,
} from "../app/lib/state-rebase.mjs";

const state = (overrides = {}) => ({
  receipts: [],
  sales: [],
  auditLog: [],
  settings: { reminder: 5, paymentAccounts: [] },
  ...overrides,
});

test("rebases concurrent receipt appends without losing or duplicating either one", () => {
  const base = state(),
    local = state({ receipts: [{ id: "local", amount: 50 }] }),
    remote = state({ receipts: [{ id: "remote", amount: 30 }] }),
    first = rebaseWorkspaceState({ base, local, remote }),
    second = rebaseWorkspaceState({ base: remote, local: first.state, remote });

  assert.deepEqual(first.state.receipts.map((row) => row.id), ["remote", "local"]);
  assert.equal(first.conflicts.length, 0);
  assert.deepEqual(second.state.receipts.map((row) => row.id), ["remote", "local"]);
});

test("preserves a local receipt while applying an unrelated remote setting", () => {
  const base = state(),
    result = rebaseWorkspaceState({
      base,
      local: state({ receipts: [{ id: "r1", amount: 50 }] }),
      remote: state({ settings: { ...base.settings, reminder: 10 } }),
    });

  assert.equal(result.state.receipts[0].id, "r1");
  assert.equal(result.state.settings.reminder, 10);
  assert.equal(result.conflicts.length, 0);
});

test("merges disjoint edits to the same receipt field by field", () => {
  const receipt = { id: "r1", amount: 10, note: "", trackingRef: "" },
    base = state({ receipts: [receipt] }),
    local = state({ receipts: [{ ...receipt, note: "local note" }] }),
    remote = state({ receipts: [{ ...receipt, trackingRef: "remote ref" }] }),
    result = rebaseWorkspaceState({ base, local, remote });

  assert.equal(result.state.receipts[0].note, "local note");
  assert.equal(result.state.receipts[0].trackingRef, "remote ref");
  assert.equal(result.conflicts.length, 0);
});

test("reports a true same-field conflict and retains the local candidate", () => {
  const base = state({ receipts: [{ id: "r1", amount: 10 }] }),
    local = state({ receipts: [{ id: "r1", amount: 20 }] }),
    remote = state({ receipts: [{ id: "r1", amount: 30 }] }),
    result = rebaseWorkspaceState({ base, local, remote });

  assert.equal(result.state.receipts[0].amount, 20);
  assert.equal(result.conflicts.length, 1);
  assert.equal(result.conflicts[0].path, "receipts[id=r1].amount");
  assert.equal(result.conflicts[0].kind, "concurrent-value-edit");
});

test("does not silently lose a record during delete-versus-edit", () => {
  const base = state({ receipts: [{ id: "r1", amount: 10 }] }),
    result = rebaseWorkspaceState({
      base,
      local: state({ receipts: [] }),
      remote: state({ receipts: [{ id: "r1", amount: 20 }] }),
    });

  assert.equal(result.state.receipts[0].amount, 20);
  assert.equal(result.conflicts[0].kind, "delete-vs-edit");
});

test("unions concurrent audit entries and keyed payment accounts", () => {
  const base = state({ settings: { reminder: 5, paymentAccounts: [{ id: "a", bank: "A" }] } }),
    local = state({
      auditLog: [{ id: "log-local", at: "2026-07-15T10:00:00Z" }],
      settings: { reminder: 5, paymentAccounts: [{ id: "a", bank: "A" }, { id: "b", bank: "B" }] },
    }),
    remote = state({
      auditLog: [{ id: "log-remote", at: "2026-07-15T10:01:00Z" }],
      settings: { reminder: 5, paymentAccounts: [{ id: "a", bank: "A edited" }] },
    }),
    result = rebaseWorkspaceState({ base, local, remote });

  assert.deepEqual(result.state.auditLog.map((row) => row.id), ["log-remote", "log-local"]);
  assert.deepEqual(result.state.settings.paymentAccounts.map((row) => row.id), ["a", "b"]);
  assert.equal(result.state.settings.paymentAccounts[0].bank, "A edited");
  assert.equal(result.conflicts.length, 0);
});

test("compares workspace states independently of object key order", () => {
  assert.equal(workspaceStatesEqual(
    { settings: { reminder: 5, split: 50 }, receipts: [] },
    { receipts: [], settings: { split: 50, reminder: 5 } },
  ), true);
});

test("supports a CAS conflict rebase and retry without losing either receipt", () => {
  let store = {
    revision: 2,
    state: state({ receipts: [{ id: "remote", amount: 30 }] }),
  };
  const acknowledged = { revision: 1, state: state() },
    local = state({ receipts: [{ id: "local", amount: 50 }] }),
    firstCasUpdatedRows = acknowledged.revision === store.revision ? 1 : 0;
  assert.equal(firstCasUpdatedRows, 0);

  const rebased = rebaseWorkspaceState({
    base: acknowledged.state,
    local,
    remote: store.state,
  });
  if (store.revision === 2)
    store = { revision: 3, state: rebased.state };

  assert.equal(store.revision, 3);
  assert.deepEqual(store.state.receipts.map((row) => row.id), ["remote", "local"]);
});

test("keeps a second local append dirty after the first candidate is acknowledged", () => {
  const base = state(),
    firstCandidate = state({ receipts: [{ id: "a", amount: 10 }] }),
    latestLocal = state({
      receipts: [{ id: "a", amount: 10 }, { id: "c", amount: 20 }],
    });

  assert.equal(workspaceStatesEqual(firstCandidate, base), false);
  assert.equal(workspaceStatesEqual(latestLocal, firstCandidate), false);
  const secondCandidate = rebaseWorkspaceState({
    base: firstCandidate,
    local: latestLocal,
    remote: firstCandidate,
  }).state;
  assert.deepEqual(secondCandidate.receipts.map((row) => row.id), ["a", "c"]);
});
