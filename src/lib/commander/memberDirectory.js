// Both the roster and its export use the members API's counted page contract.
export function readMemberPage(json) {
  const page = json?.data;
  if (json?.success !== true || !Array.isArray(page?.members) ||
      !Number.isSafeInteger(page.total) || page.total < 0 ||
      page.members.some(member => !member?.id)) {
    throw new Error('Invalid Member Directory Response');
  }
  return page;
}

export async function collectMemberExport(fetchPage, limit = 500) {
  const first = await fetchPage(1, limit);
  const members = [];
  const seen = new Set();
  let page = first;
  for (let number = 1; ; number++) {
    const remaining = first.total - members.length;
    if (page.total !== first.total || page.members.length !== Math.min(remaining, limit)) {
      throw new Error('Roster Changed During Export. Please Try Again.');
    }
    for (const member of page.members) {
      if (seen.has(member.id)) throw new Error('Roster Changed During Export. Please Try Again.');
      seen.add(member.id);
      members.push(member);
    }
    if (members.length === first.total) return members;
    page = await fetchPage(number + 1, limit);
  }
}
