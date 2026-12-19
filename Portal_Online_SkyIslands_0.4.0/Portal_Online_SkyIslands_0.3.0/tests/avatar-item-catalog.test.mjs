import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const catalogUrl = new URL('../portal-web/avatar-items.json', import.meta.url);
const catalog = JSON.parse(await readFile(catalogUrl, 'utf8'));
const categories = ['face', 'hair', 'torso', 'pants', 'accessory'];

test('avatar catalogue exposes all five independent customization slots', () => {
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.currency, 'Bytes');
  assert.deepEqual(catalog.categories, categories);
});

test('each avatar item belongs to one valid slot and has a unique ID', () => {
  const ids = catalog.items.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const item of catalog.items) {
    assert.ok(categories.includes(item.category));
    assert.equal(typeof item.name, 'string');
    assert.equal(typeof item.style, 'string');
    assert.ok(['Starter', 'Uncommon', 'Rare', 'Epic'].includes(item.rarity));
    assert.ok(Number.isInteger(item.priceBytes) && item.priceBytes >= 0);
    assert.equal(typeof item.unlockedByDefault, 'boolean');
    assert.match(item.color, /^#[0-9A-Fa-f]{6}$/);
  }
});

test('every slot has a free default item and paid items remain locked', () => {
  for (const category of categories) {
    const items = catalog.items.filter((item) => item.category === category);
    assert.ok(items.some((item) => item.unlockedByDefault && item.priceBytes === 0), 'missing free ' + category + ' item');
  }
  assert.ok(catalog.items.some((item) => !item.unlockedByDefault && item.priceBytes > 0));
});
