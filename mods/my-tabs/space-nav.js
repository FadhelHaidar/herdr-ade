// Space & agent navigation in sidebar order, hosted inside the always-visible top bar
// so shortcuts continue working even when the sidebar is collapsed/hidden.
import { spaces, focused, agents, terminals, run, shared } from "herdr";

const ORDER_KEY = "better-sidebar.space-order";

function spaceOrder() {
  const live = spaces().map((w) => w.id);
  const known = (shared(ORDER_KEY) ?? []).filter((id) => live.includes(id));
  return [...known, ...live.filter((id) => !known.includes(id))];
}

function subTree(all, addr, childrenByParent, seen = new Set([addr])) {
  const kids = childrenByParent.get(addr) ?? [];
  return kids.flatMap((k) => {
    if (seen.has(k.address)) return [];
    seen.add(k.address);
    return [k.address, ...subTree(all, k.address, childrenByParent, seen)];
  });
}

export function stepSpace(dir) {
  const order = spaceOrder();
  const at = order.indexOf(focused()?.space);
  if (at < 0) return run(dir > 0 ? "space.next" : "space.prev", {});
  run("space.select", { id: order[(at + dir + order.length) % order.length] });
}

export function stepAgent(dir) {
  const listed = agents();
  const all = terminals();
  const status = new Map(listed.map((a) => [a.address, a.status]));
  const parentOf = new Map(all.map((k) => [k.address, k.parent]));
  const childrenByParent = new Map();
  for (const k of all) {
    if (k.state !== "live" || !k.parent) continue;
    let kids = childrenByParent.get(k.parent);
    if (!kids) { kids = []; childrenByParent.set(k.parent, kids); }
    kids.push(k);
  }
  const bySpace = new Map();
  for (const a of listed) {
    if (status.has(parentOf.get(a.address))) continue;
    let bucket = bySpace.get(a.space);
    if (!bucket) { bucket = []; bySpace.set(a.space, bucket); }
    bucket.push(a);
  }
  const order = spaceOrder().flatMap((id) =>
    (bySpace.get(id) ?? []).flatMap((a) => [a.address, ...subTree(all, a.address, childrenByParent).filter((x) => status.has(x))]));
  const at = order.indexOf(focused()?.agent);
  if (at < 0) return run(dir > 0 ? "agent.next" : "agent.prev", {});
  run("agent.focus", { terminal: order[(at + dir + order.length) % order.length] });
}
