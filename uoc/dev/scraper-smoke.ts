import assert from "node:assert/strict";
import { parseHtmlForBusinessData } from "../../lib/scraper/html-parser";

const parsed = parseHtmlForBusinessData(
  '<html><head><title>Fixture</title><meta name="description" content="Offline fixture"></head>' +
  '<body><article><h2>Jane Doe</h2><small>Director</small>' +
  '<a href="mailto:jane@fixture.invalid">Email</a><a href="/about">About</a></article>' +
  '<script>throw Error("This must not execute")</script><style>hidden</style></body></html>',
  "https://fixture.invalid/"
);
assert.equal(parsed.title, "Fixture");
assert.equal(parsed.description, "Offline fixture");
assert.deepEqual(parsed.contacts, [{ name: "Jane Doe", title: "Director", email: "jane@fixture.invalid", phone: "", linkedin: "" }]);
assert.ok(parsed.internalLinks.includes("https://fixture.invalid/about"));
assert.doesNotMatch(parsed.rawTextExcerpt, /must not execute|hidden/);
console.log("Offline scraper business metadata, contact, link and text fixture passed.");

import { createBaseSubscriptionIntent, chargeBaseSubscription } from "../../lib/base-pay";
import { getSurgeReceipt } from "../../actions/invoice/get-surge-receipt";
async function assertRetiredSettlement() {
  await assert.rejects(createBaseSubscriptionIntent("fixture", {name:"fixture", amountUSDC:1, billingPeriod:"monthly", merchantAddress:"fixture"}), /disabled/);
  await assert.rejects(chargeBaseSubscription("fixture"), /disabled/);
  assert.equal(await getSurgeReceipt("fixture"), null);
  console.log("Legacy settlement entry points fail closed.");
}
assertRetiredSettlement().catch(e => { console.error(e); process.exitCode = 1; });
