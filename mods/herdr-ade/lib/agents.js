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
