const test=require('node:test');
const assert=require('node:assert/strict');
const {isReturnTransitionAllowed}=require('../utils/returnStatusPolicy');

test('pending returns can be approved or rejected',()=>{
  assert.equal(isReturnTransitionAllowed('pending','approved'),true);
  assert.equal(isReturnTransitionAllowed('pending','rejected'),true);
});
test('approved returns can be completed after receipt',()=>{
  assert.equal(isReturnTransitionAllowed('approved','completed'),true);
});
test('returns cannot skip decisions or move backwards',()=>{
  for(const [from,to] of [
    ['pending','completed'],['approved','rejected'],['rejected','approved'],
    ['rejected','completed'],['completed','approved'],['completed','pending']
  ]) assert.equal(isReturnTransitionAllowed(from,to),false,from+' -> '+to+' must be rejected');
});
test('unknown statuses and transitions are rejected',()=>{
  assert.equal(isReturnTransitionAllowed('unknown','approved'),false);
  assert.equal(isReturnTransitionAllowed('pending','unknown'),false);
});
