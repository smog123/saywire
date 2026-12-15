import assert from "node:assert/strict";
import { test } from "node:test";
import { nowSecs, Store } from "../src/store.ts";

test("stores people, transfers and messages", async () => {
  // TEST_DATABASE_URL runs the same checks against a real Postgres server.
  const store = await Store.open(process.env.TEST_DATABASE_URL ?? "", "memory://");
  const id = `test:${Date.now()}`;
  const user = await store.user(id, "Ada");
  assert.deepEqual(await store.user(id, "Other"), user); // returning people keep their setup link

  const draft = await store.createTransfer(id, 2000, "Mum", "medicine");
  assert.deepEqual([draft.status, draft.cents, draft.escrow_id], ["draft", 2000, null]);

  // Two approvals at once: only one may win.
  const wins = await Promise.all([1, 2].map(() => store.advance(draft.id, "draft", "sending")));
  assert.deepEqual(wins.sort(), [false, true]);
  assert.equal(await store.cancelDrafts(id), false);

  await store.advance(draft.id, "sending", "pending", { send_hash: "h", escrow_id: 7, expires_at: nowSecs() - 60 });
  assert.equal((await store.transferByClaimId(draft.claim_id))!.escrow_id, 7);
  assert.ok((await store.expiredTransfers()).some((t) => t.id === draft.id));
  await store.advance(draft.id, "pending", "refunded", { settle_hash: null });
  assert.equal((await store.recentTransfers(id))[0]!.status, "refunded");

  await store.addMessage(id, "user", "hi");
  await store.addMessage(id, "bot", "hello", { label: "Open", url: "/x" });
  const [first, second] = await store.messages(id, 0);
  assert.equal(second!.link_label, "Open");
  assert.equal((await store.messages(id, first!.id)).length, 1);
});
