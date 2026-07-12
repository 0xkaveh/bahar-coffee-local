export function enqueueRecoveringOperation(currentTail, task) {
  const operation = Promise.resolve(currentTail)
    .catch(() => {})
    .then(task);
  return {
    operation,
    tail: operation.catch(() => {}),
  };
}
