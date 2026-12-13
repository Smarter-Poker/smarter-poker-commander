// Both the dealer tablet and the Waitlist Desk append to this same venue queue.
const MAX_STORED_REQUESTS = 200;

export const TABLE_CHANGE_BOARD_FULL = {
  success: false,
  code: 'TABLE_CHANGE_BOARD_FULL',
  error: 'The Table Change Board Is Full. Complete Or Cancel A Request Before Adding Another.',
};

export function tableChangeStatus(request) {
  return String(request?.status || 'waiting').trim().toLowerCase();
}

export function appendTableChange(requests, entry) {
  let toRemove = Math.max(0, requests.length + 1 - MAX_STORED_REQUESTS);
  const retained = requests.filter(request => {
    const status = tableChangeStatus(request);
    if (toRemove && (status === 'completed' || status === 'cancelled')) {
      toRemove--;
      return false;
    }
    return true;
  });
  return toRemove ? null : [...retained, entry];
}
