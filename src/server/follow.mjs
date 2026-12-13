// Several accounts can leave saved routes. Never pick an arbitrary account
// on startup. Wait for an unambiguous navigation when there are several.
export function desktopSelection(catalog) {
  let last, scope;
  return () => {
    const routes = catalog.routes();
    if (routes.length === 1) scope = routes[0].scope;
    else if (last) {
      const changes = routes.filter(r => last.get(r.scope) !== r.id);
      if (changes.length) scope = changes.length === 1 ? changes[0].scope : undefined;
    }
    last = new Map(routes.map(r => [r.scope,r.id]));
    const id = last.get(scope);
    if (!id) return null;
    try {
      const binding = catalog.bind(id);
      return binding.scope === scope ? binding : null;
    } catch { return null; } // A new conversation may not be indexed yet.
  };
}

// One launch per stable visit. A hidden tab must not prevent activation.
// If the user closes a panel, respect that until the next navigation.
export function createFollower({ select, presence, ticket, open, now = Date.now }) {
  let visit;
  function matches(a,b) {
    return a && b && a.id === b.id && a.profile === b.profile && a.scope === b.scope;
  }
  async function tick() {
    const target = select();
    if (!target) { visit = undefined; return 'waiting'; }
    if (!matches(visit?.target, target)) {
      visit = { target, since:now(), attempts:0, next:now()+800 };
    }
    const current = visit;
    if (current.done) return current.done;
    if (now() < current.next) return current.attempts ? 'opening' : 'pending';
    const visibleAt = await presence(target);
    if (current !== visit || !matches(select(), target)) return 'waiting';
    if (visibleAt && visibleAt >= current.since - 2500 && now() - visibleAt < 4500) {
      return current.done = 'visible';
    }
    if (now() < current.checkUntil) return 'opening';
    if (current.attempts >= 2) return current.done = 'unconfirmed';
    current.attempts++;
    current.next = now()+6000;
    try {
      const url = await ticket(target);
      // The server may have been cold. Re-read the desktop before opening,
      // so a slow ticket can never send the user back to a superseded thread.
      if (current !== visit || !matches(select(), target)) return 'waiting';
      await open(target.id, url);
      current.next = now()+900;
      current.checkUntil = now()+6000;
      return 'opening';
    } catch { return 'retrying'; }
  }
  return { tick, reset() { visit = undefined; } };
}
