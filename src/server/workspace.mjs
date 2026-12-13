import { summarize, relate, redact } from './digest.mjs';

function label(t) {
  return { id:t.id, title:redact(t.title), project:redact(t.project), updatedAt:t.updatedAt };
}

export function createWorkspace({catalog, history, binding}) {
  // Codex keeps a separate browser panel per thread. Keep the desktop history
  // in this account's server, never in a URL, and only within one project.
  let group, visits = [];
  function previous(desktop, find) {
    if (!desktop) return;
    if (group !== desktop.group) {
      group = desktop.group;
      visits = [];
    }
    visits = visits.filter(id => find(id)?.group === group);
    if (desktop.id !== visits.at(-1)) {
      if (desktop.id === visits.at(-2)) visits.pop();
      else visits = [...visits, desktop.id].slice(-64);
    }
    return find(visits.at(-2));
  }
  function canNavigate(target, session) {
    if (!session.seen.has(target) || !session.shown.has(target)) return false;
    const { entries } = catalog.snapshot(binding);
    return entries.some(t => t.id === target && t.group === session.seen.get(target));
  }
  function load(meta) {
    const recent = history.read(meta);
    return { ...meta, ...recent, updatedAt:recent.updatedAt || meta.updatedAt };
  }
  function view({ id, pin, fallback, seen }) {
    const { entries, active } = catalog.snapshot(binding);
    const find = key => key ? entries.find(t => t.id === key) : undefined;
    const launch = find(id || binding.id);
    const desktop = find(active);
    const back = previous(desktop, find);
    // Recheck visibility and project membership every poll. A historical grant
    // cannot follow a conversation that was moved to an unrelated project.
    const known = t => t && seen?.get(t.id) === t.group;
    const target = find(pin);
    const pinned = target && (target.group === launch?.group ||
      target.group === desktop?.group || known(target));
    const last = !desktop && find(fallback);
    const meta = pinned ? target : desktop || (known(last) ? last : launch);
    if (!meta) throw new RangeError('这条对话已归档或无法读取。');
    const t = load(meta);
    const peers = entries.filter(other => other.id !== meta.id && other.group === meta.group).map(load);
    const auto = new Map(relate(t,peers).map(item => [item.id,item]));
    const connections = peers.map(other => {
      const hint = auto.get(other.id);
      const digest = summarize(other);
      return {
        ...label(other), status:other.status, summary:digest.latest || digest.focus || digest.goal,
        hint
      };
    }).sort((a,b) => (b.hint?.score || 0) - (a.hint?.score || 0) || b.updatedAt - a.updatedAt);
    const files = [...new Map(t.files.map(f => [f.path,f])).values()].sort((a,b) => b.at - a.at);
    const result = {
      current: { ...label(t), status:t.status, source:t.source, truncated:t.truncated,
        digest:summarize(t), files:files.slice(0,60).map(f=>({...f,path:redact(f.path)})),
        fileCount:files.length },
      active, connections, ...(pin != null ? { pinned: Boolean(pinned) } : {}),
      ...(back && !pinned ? { back:label(back) } : {})
    };
    if (seen) {
      seen.set(meta.id, meta.group);
      for (const peer of peers) seen.set(peer.id, meta.group);
    }
    return result;
  }
  return { view, canNavigate };
}
