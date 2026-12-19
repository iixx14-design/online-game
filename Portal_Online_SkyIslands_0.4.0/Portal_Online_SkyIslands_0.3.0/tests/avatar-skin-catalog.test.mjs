import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const catalogUrl = new URL('../portal-web/avatar-skins.json', import.meta.url);
const catalog = JSON.parse(await readFile(catalogUrl, 'utf8'));

test('avatar skin catalogue has a supported schema and currency', () => {
  assert.equal(catalog.schemaVersion, 1);
  assert.equal(catalog.currency, 'Bytes');
  assert.ok(Array.isArray(catalog.skins));
  assert.ok(catalog.skins.length >= 2);
});

test('every skin has a unique ID, valid price and complete colour palette', () => {
  const ids = catalog.skins.map((skin) => skin.id);
  assert.equal(new Set(ids).size, ids.length);

  for (const skin of catalog.skins) {
    assert.equal(typeof skin.id, 'string');
    assert.ok(skin.id.length > 0);
    assert.equal(typeof skin.name, 'string');
    assert.ok(['Starter', 'Uncommon', 'Rare', 'Epic'].includes(skin.rarity));
    assert.ok(Number.isInteger(skin.priceBytes) && skin.priceBytes >= 0);
    assert.equal(typeof skin.unlockedByDefault, 'boolean');
    assert.ok(['none', 'cap', 'visor', 'halo'].includes(skin.accessory));
    for (const part of ['skin', 'hair', 'top', 'bottom', 'accent']) {
      assert.match(skin.colors?.[part] || '', /^#[0-9A-Fa-f]{6}$/);
    }
  }
});

test('default starter outfits are free and paid outfits remain locked', () => {
  const starters = catalog.skins.filter((skin) => skin.unlockedByDefault);
  const paid = catalog.skins.filter((skin) => !skin.unlockedByDefault);

  assert.ok(starters.length >= 2);
  assert.ok(starters.every((skin) => skin.priceBytes === 0));
  assert.ok(paid.length >= 1);
  assert.ok(paid.every((skin) => skin.priceBytes > 0));
});
