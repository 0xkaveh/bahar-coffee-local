const isObject = (value) =>
  value != null && typeof value === "object" && !Array.isArray(value);

export function workspaceStatesEqual(left, right) {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length)
      return false;
    return left.every((value, index) => workspaceStatesEqual(value, right[index]));
  }
  if (!isObject(left) || !isObject(right)) return false;
  const leftKeys = Object.keys(left).sort(),
    rightKeys = Object.keys(right).sort();
  return leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) =>
      key === rightKeys[index] && workspaceStatesEqual(left[key], right[key]),
    );
}

const slotEqual = (leftPresent, left, rightPresent, right) =>
  leftPresent === rightPresent &&
  (!leftPresent || workspaceStatesEqual(left, right));

const keyedArray = (value) =>
  Array.isArray(value) && value.every(
    (row) => isObject(row) && row.id != null && String(row.id).trim() !== "",
  );

const recordConflict = (conflicts, path, kind, base, local, remote) => {
  conflicts.push({ path, kind, base, local, remote });
};

function mergeNode(
  basePresent,
  base,
  localPresent,
  local,
  remotePresent,
  remote,
  path,
  conflicts,
) {
  if (slotEqual(localPresent, local, basePresent, base))
    return { present: remotePresent, value: remote };
  if (slotEqual(remotePresent, remote, basePresent, base))
    return { present: localPresent, value: local };
  if (slotEqual(localPresent, local, remotePresent, remote))
    return { present: localPresent, value: local };

  if (!localPresent || !remotePresent) {
    recordConflict(conflicts, path, "delete-vs-edit", base, local, remote);
    return localPresent
      ? { present: true, value: local }
      : { present: true, value: remote };
  }

  if (Array.isArray(local) && Array.isArray(remote) &&
      (!basePresent || Array.isArray(base))) {
    if (keyedArray(local) && keyedArray(remote) &&
        (!basePresent || keyedArray(base))) {
      const baseRows = new Map((base || []).map((row) => [String(row.id), row])),
        localRows = new Map(local.map((row) => [String(row.id), row])),
        remoteRows = new Map(remote.map((row) => [String(row.id), row])),
        order = [
          ...remote.map((row) => String(row.id)),
          ...local.map((row) => String(row.id)),
          ...(base || []).map((row) => String(row.id)),
        ].filter((id, index, values) => values.indexOf(id) === index),
        merged = [];
      for (const id of order) {
        const result = mergeNode(
          baseRows.has(id), baseRows.get(id),
          localRows.has(id), localRows.get(id),
          remoteRows.has(id), remoteRows.get(id),
          `${path}[id=${id}]`, conflicts,
        );
        if (result.present) merged.push(result.value);
      }
      return { present: true, value: merged };
    }
    recordConflict(conflicts, path, "concurrent-array-edit", base, local, remote);
    return { present: true, value: local };
  }

  if (isObject(local) && isObject(remote) &&
      (!basePresent || isObject(base))) {
    const keys = [...new Set([
        ...Object.keys(base || {}),
        ...Object.keys(remote),
        ...Object.keys(local),
      ])],
      merged = {};
    for (const key of keys) {
      const result = mergeNode(
        basePresent && Object.prototype.hasOwnProperty.call(base, key), base?.[key],
        Object.prototype.hasOwnProperty.call(local, key), local[key],
        Object.prototype.hasOwnProperty.call(remote, key), remote[key],
        path ? `${path}.${key}` : key,
        conflicts,
      );
      if (result.present) merged[key] = result.value;
    }
    return { present: true, value: merged };
  }

  recordConflict(conflicts, path, "concurrent-value-edit", base, local, remote);
  return { present: true, value: local };
}

/**
 * Three-way rebase for the single-row Supabase workspace state.
 * Stable-id arrays are merged record by record, so concurrent appends survive.
 * In a true same-field conflict the local value is retained and reported.
 */
export function rebaseWorkspaceState({ base = {}, local = {}, remote = {} } = {}) {
  const conflicts = [],
    result = mergeNode(true, base, true, local, true, remote, "", conflicts);
  return {
    state: result.value,
    conflicts,
    localChanged: !workspaceStatesEqual(local, base),
    remoteChanged: !workspaceStatesEqual(remote, base),
  };
}
