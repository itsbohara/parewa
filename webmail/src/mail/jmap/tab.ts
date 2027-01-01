/**
 * Duplicating a tab copies its `sessionStorage`, refresh token included. Stalwart replaces
 * that token at each use and ends the whole grant when an old one comes back, so two tabs
 * must not share it. Each tab holds a Web Lock named after an id in its storage: a page
 * that finds the lock taken is a copy.
 */
const TAB = 'parewa.tab';

export async function claimTab(onCopy: () => void, locks: LockManager | undefined = navigator.locks): Promise<void> {
  // Without Web Locks (an old browser, or a page without TLS) copies can't be told apart.
  if (!locks) return;
  let release = () => {};
  const take = (id: string) =>
    new Promise<boolean>((resolve) => {
      locks
        .request(`parewa-tab-${id}`, { ifAvailable: true }, (lock) => {
          resolve(lock !== null);
          return lock ? new Promise<void>((done) => (release = done)) : undefined;
        })
        .catch(() => resolve(true));
    });

  let id = sessionStorage.getItem(TAB);
  if (!id || !(await take(id))) {
    if (id) onCopy();
    id = crypto.randomUUID();
    sessionStorage.setItem(TAB, id);
    await take(id);
  }

  // Let go when the page is left, so a reload is never taken for a copy. A page the
  // browser brings back with Back takes its lock again.
  window.addEventListener('pagehide', () => release());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void take(id).then((ours) => ours || window.location.reload());
  });
}
