// Publish each read, then take one follow-up snapshot for events received in flight.
export function createFloorRefresh(read) {
  const controller = new AbortController();
  let active = false;
  let queued = null;

  function start() {
    if (active || !queued || controller.signal.aborted) return;
    const batch = queued;
    queued = null;
    active = true;
    const finish = () => {
      active = false;
      start();
    };
    Promise.resolve()
      .then(() => { if (!controller.signal.aborted) return read(controller.signal); })
      .then(value => {
        batch.resolve(value);
        finish();
      }, error => {
        batch.reject(error);
        finish();
      });
  }

  function refresh() {
    if (controller.signal.aborted) return;
    if (!queued) {
      let resolve;
      let reject;
      const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
      queued = { promise, resolve, reject };
    }
    const { promise } = queued;
    start();
    return promise;
  }

  return { refresh, stop() {
    controller.abort();
    queued?.resolve();
    queued = null;
  } };
}
