const assert = require("node:assert/strict");
const path = require("path");
const portalViews = require(path.join(__dirname, "..", "src", "portalViews"));

const userId = "user-1";
const sharedTitle = "NBA-Clips";

const hostsView = portalViews.normalizeHostsViewPayload({ title: sharedTitle }, userId, null);
const servicesView = portalViews.normalizeServicesViewPayload({ title: sharedTitle }, userId, null);

assert.equal(hostsView.id, "nba-clips");
assert.equal(servicesView.id, "nba-clips");
assert.equal(hostsView.pageType, "hosts");
assert.equal(servicesView.pageType, "services");

const saved = [hostsView];

assert.ok(portalViews.findSavedView(saved, userId, "nba-clips", "hosts"));
assert.equal(portalViews.findSavedView(saved, userId, "nba-clips", "services"), null);
assert.equal(portalViews.findSavedViewIndex(saved, userId, "nba-clips", "services"), -1);
assert.equal(portalViews.findSavedViewIndex(saved, userId, "nba-clips", "hosts"), 0);

saved.push(servicesView);
assert.ok(portalViews.findSavedView(saved, userId, "nba-clips", "hosts"));
assert.ok(portalViews.findSavedView(saved, userId, "nba-clips", "services"));
assert.notEqual(
  portalViews.findSavedView(saved, userId, "nba-clips", "hosts"),
  portalViews.findSavedView(saved, userId, "nba-clips", "services"),
);

console.log("portalViews.test.js: ok");
