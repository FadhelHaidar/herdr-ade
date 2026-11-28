// Which agent a panel acts on, and how a list of them is ordered. The statuses
// are Herdr's own: "blocked" needs the person, "done" finished while nobody was
// looking, "working" is busy, "idle" waits.

// The agent a review or a note goes to: the one with the keyboard if it is still
// running, else the first in the list. Null when nothing is running.
export function pickAgent(list, preferred = null) {
  const running = Array.isArray(list) ? list.filter((agent) => agent && agent.address) : [];
  if (!running.length) return null;
  if (preferred) {
    const kept = running.find((agent) => agent.address === preferred);
    if (kept) return kept.address;
  }
  return (running.find((agent) => agent.focused) ?? running[0]).address;
}

// How a list is shown: the person's attention first, then work in progress.
const ORDER = ["blocked", "working", "done", "idle"];

/**
 * Agents by status, most urgent first; each group keeps Herdr's order and empty
 * groups are left out. An agent with an unfamiliar status counts as idle.
 * @returns {{status: string, agents: object[]}[]}
 */
export function groupAgents(list) {
  const groups = new Map(ORDER.map((status) => [status, []]));
  for (const agent of Array.isArray(list) ? list : []) {
    if (!agent || !agent.address) continue;
    groups.get(groups.has(agent.status) ? agent.status : "idle").push(agent);
  }
  return [...groups].filter(([, agents]) => agents.length).map(([status, agents]) => ({ status, agents }));
}

/** The flat addresses in that order, for `setAgentOrder` (Alt+Up / Alt+Down). */
export function agentOrder(list) {
  return groupAgents(list).flatMap((group) => group.agents.map((agent) => agent.address));
}
