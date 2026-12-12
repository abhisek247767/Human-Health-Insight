import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyBreathingRate, classifyHeartRate, ruleBasedAdvice, urgencyFor } from "../src/insights/vitalsRules.js";

// These rules decide urgency (the AI only writes wording), so their boundaries must not drift.

test("heart rate is classified at the right boundaries", () => {
  assert.equal(classifyHeartRate(39), "very_low");
  assert.equal(classifyHeartRate(55), "slightly_low");
  assert.equal(classifyHeartRate(60), "normal");
  assert.equal(classifyHeartRate(100), "normal");
  assert.equal(classifyHeartRate(101), "high");
  assert.equal(classifyHeartRate(121), "very_high");
});

test("breathing rate is classified at the right boundaries", () => {
  assert.equal(classifyBreathingRate(7), "very_low");
  assert.equal(classifyBreathingRate(12), "normal");
  assert.equal(classifyBreathingRate(20), "normal");
  assert.equal(classifyBreathingRate(22), "slightly_high");
  assert.equal(classifyBreathingRate(31), "very_high");
});

test("urgency follows the worst reading, and every urgency has built-in advice", () => {
  assert.equal(urgencyFor(["normal", "slightly_low"]), "none");
  assert.equal(urgencyFor(["normal", "high"]), "checkup");
  assert.equal(urgencyFor(["low", "very_high"]), "urgent");
  assert.equal(urgencyFor([]), "none");

  for (const urgency of ["none", "checkup", "urgent"] as const) {
    const advice = ruleBasedAdvice(urgency);
    assert.ok(advice.summary.length > 0);
    assert.ok(advice.tips.length > 0);
  }
});
