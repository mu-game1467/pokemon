// Saved-party sync merge rules, shared by the Vercel API and the local server.
//
// A stale tab must never overwrite the saved-party list with its old copy:
// - Lists are union-merged by stable ID (savedAt), never replaced wholesale.
// - Deletions travel as tombstones (deletedParties: [{id, deletedAt}]).
// - On ID conflict the entry with the newer updatedAt wins; ties keep the
//   existing (server) entry so a stale copy cannot revert a rename.
function partyKey(entry) {
  return String((entry && (entry.savedAt || entry.name)) || '');
}
function entryStamp(entry) {
  return String((entry && (entry.updatedAt || entry.savedAt)) || '');
}
function mergeDeletedParties(existing, incoming) {
  const map = new Map();
  for (const d of [...(existing || []), ...(incoming || [])]) {
    if (!d || !d.id) continue;
    const prev = map.get(String(d.id));
    if (!prev || String(d.deletedAt || '') > String(prev.deletedAt || '')) {
      map.set(String(d.id), { id: String(d.id), deletedAt: d.deletedAt || '' });
    }
  }
  return [...map.values()]
    .sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)))
    .slice(0, 1000);
}
function mergeSavedParties(existing, incoming, deletedParties) {
  const deleted = new Set((deletedParties || []).map(d => String(d && d.id)));
  const map = new Map();
  for (const entry of existing || []) {
    if (entry && partyKey(entry)) map.set(partyKey(entry), entry);
  }
  for (const entry of incoming || []) {
    if (!entry || !partyKey(entry)) continue;
    const prev = map.get(partyKey(entry));
    if (!prev || entryStamp(entry) > entryStamp(prev)) map.set(partyKey(entry), entry);
  }
  return [...map.values()]
    .filter(entry => !deleted.has(String(entry.savedAt || '')))
    .sort((a, b) => String(b.savedAt || '').localeCompare(String(a.savedAt || '')))
    .slice(0, 500);
}
module.exports = { partyKey, entryStamp, mergeDeletedParties, mergeSavedParties };
