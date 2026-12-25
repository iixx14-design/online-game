import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { calculateByteSplit } from '../server/accounts.js';

const root = new URL('../', import.meta.url);

test('Bytes spending uses the 80/20 creator and platform split', () => {
  assert.deepEqual(calculateByteSplit(10), { developerAmount: 8, platformAmount: 2 });
  assert.deepEqual(calculateByteSplit(25), { developerAmount: 20, platformAmount: 5 });
  assert.deepEqual(calculateByteSplit(101), { developerAmount: 80, platformAmount: 21 });
  assert.throws(() => calculateByteSplit(0), /positive whole number/);
  assert.throws(() => calculateByteSplit(1.5), /positive whole number/);
});

test('the Portal avatar shop has priced, non-starter items', async () => {
  const catalog = JSON.parse(await readFile(new URL('portal-web/avatar-items.json', root), 'utf8'));
  const paid = catalog.items.filter((item) => !item.unlockedByDefault);
  assert.ok(paid.length > 0);
  for (const item of paid) {
    assert.ok(item.priceBytes > 0, item.id + ' must have a positive price');
    assert.ok(Number.isSafeInteger(item.priceBytes), item.id + ' price must be whole Bytes');
    assert.ok(catalog.categories.includes(item.category));
  }
});

test('avatar checkout uses a server-priced catalogue item and records inventory atomically', async () => {
  const source = await readFile(new URL('server/accounts.js', root), 'utf8');
  assert.ok(source.includes('avatarPurchaseMatch = pathname.match'));
  assert.match(source, /Number\.isSafeInteger\(item\.priceBytes\)/);
  assert.match(source, /portal_avatar_inventory/);
  assert.match(source, /FOR UPDATE/);
  assert.match(source, /calculateByteSplit\(item\.priceBytes\)/);
  assert.match(source, /ON CONFLICT \(request_key\) DO NOTHING/);
  assert.match(source, /'avatar_purchase'/);
});

test('avatar creator loads purchased inventory and calls the authenticated checkout', async () => {
  const source = await readFile(new URL('portal-web/js/avatar-creator.js', root), 'utf8');
  assert.match(source, /data\.ownedItemIds/);
  assert.match(source, /\/api\/bytes\/avatar-items/);
  assert.match(source, /Authorization: `Bearer/);
  assert.match(source, /crypto\.randomUUID\(\)/);
});
