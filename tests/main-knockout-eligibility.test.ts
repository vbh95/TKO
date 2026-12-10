import assert from "node:assert/strict";
import test from "node:test";
import { getMainKnockoutQualifierCount } from "../shared/main-knockout-eligibility";

test("standalone knockout eligibility follows the real entrant count", () => {
  assert.equal(getMainKnockoutQualifierCount("KNOCKOUT", 3), 3);
  assert.equal(getMainKnockoutQualifierCount("KNOCKOUT", 4), 4);
  assert.equal(getMainKnockoutQualifierCount("KNOCKOUT", 5), 5);
});

test("multi-stage eligibility counts actual top-two qualifiers across groups", () => {
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 3, 2), 3);
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 4, 2), 4);
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 4, 3), 4);
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 4, 4), 4);
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 6, 3), 6);
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 7, 3), 5);
});

test("only formats with a main knockout can qualify for Bronze", () => {
  assert.equal(getMainKnockoutQualifierCount("ROUND_ROBIN", 8, 4), 0);
  assert.equal(getMainKnockoutQualifierCount("DOUBLE_ELIMINATION", 8, 0), 0);
  assert.equal(getMainKnockoutQualifierCount("MULTI_STAGE", 8, 4, 1), 4);
});
