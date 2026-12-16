// Return lifecycle: sellers may decide pending requests; only approved returns can complete.
const ALLOWED_TRANSITIONS = {
  pending: ['approved', 'rejected'],
  approved: ['completed'],
  rejected: [],
  completed: [],
};
function isReturnTransitionAllowed(currentStatus, nextStatus) {
  return Boolean(ALLOWED_TRANSITIONS[currentStatus]?.includes(nextStatus));
}
module.exports = { isReturnTransitionAllowed };
