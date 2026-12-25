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


test('avatar uploads require a configurable Bytes fee only at moderation submission', () => {
  assert.equal(catalog.uploadPolicy.currency, 'Bytes');
  assert.deepEqual(catalog.uploadPolicy.feesByCategory, {
    face: 10,
    hair: 10,
    torso: 25,
    pants: 25,
    accessory: 25
  });
  assert.equal(catalog.uploadPolicy.chargePoint, 'submit_for_moderation');
  assert.equal(catalog.uploadPolicy.draftUploadsFree, true);
  assert.equal(catalog.uploadPolicy.previewFree, true);
  assert.equal(catalog.uploadPolicy.insufficientBalance, 'reject_submission');
  assert.equal(catalog.uploadPolicy.pendingSubmission, 'reserve_fee');
  assert.equal(catalog.uploadPolicy.onApproval, 'capture_reserved_fee');
  assert.equal(catalog.uploadPolicy.onRejection, 'release_reserved_fee');
  assert.equal(catalog.uploadPolicy.onCancellationBeforeReview, 'release_reserved_fee');
});

test('every character slot has multiple free starter choices', () => {
  for (const category of categories) {
    const freeItems = catalog.items.filter((item) => item.category === category && item.unlockedByDefault);
    assert.ok(freeItems.length >= 2, 'expected at least two free starter choices for ' + category);
  }
});


const accountServer = await readFile(new URL('../server/accounts.js', import.meta.url), 'utf8');
const workshop = await readFile(new URL('../portal-web/js/avatar-item-workshop.js', import.meta.url), 'utf8');
const avatarRenderer = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
const avatarShop = await readFile(new URL('../portal-web/js/avatar-creator.js', import.meta.url), 'utf8');
const creatorPage = await readFile(new URL('../portal-web/index.html', import.meta.url), 'utf8');

test('creator avatar items have private drafts, moderated publishing and reserved review fees', () => {
  assert.match(accountServer,/CREATE TABLE IF NOT EXISTS portal_avatar_item_submissions/);
  assert.match(accountServer,/\/api\/creator\/avatar-items/);
  assert.match(accountServer,/\/api\/creator\/moderation\/avatar-items/);
  assert.match(accountServer,/fee_state === 'reserved'/);
  assert.match(accountServer,/avatar_item_refund/);
  assert.match(accountServer,/status='approved'/);
});

test('approved community avatar items appear in the shop and can be bought for their creator', () => {
  assert.match(accountServer,/\/api\/avatars\/catalog/);
  assert.match(accountServer,/account_id AS "creatorAccountId"/);
  assert.match(accountServer,/const \{ developerAmount, platformAmount \} = calculateByteSplit\(item\.priceBytes\)/);
  assert.match(avatarShop,/fetch\('\/api\/avatars\/catalog'/);
});

test('community item IDs carry safe styles and colours into the live R15 renderer', () => {
  assert.match(workshop,/const STYLES = Object\.freeze/);
  assert.match(workshop,/renderAvatarPreview/);
  assert.match(avatarRenderer,/ugc_\(face\|hair\|torso\|pants\|accessory\)/);
  assert.match(avatarRenderer,/const customParts =/);
  assert.match(creatorPage,/id="avatarItemPreviewCanvas"/);
  assert.match(creatorPage,/id="myAvatarItems"/);
  assert.match(creatorPage,/id="avatarItemModerationQueue"/);
});


const rendererSource = await readFile(new URL('../portal-web/js/renderer.js', import.meta.url), 'utf8');
const serviceWorkerSource = await readFile(new URL('../portal-web/service-worker.js', import.meta.url), 'utf8');

test('avatar items can be built from bounded custom 3D geometry rather than preset styles alone', () => {
  assert.match(accountServer,/function validateAvatarGeometry\(value\)/);
  assert.match(accountServer,/AVATAR_GEOMETRY_LIMIT = 24/);
  assert.match(accountServer,/AVATAR_GEOMETRY_TYPES = new Set\(\['box','sphere','cylinder','wedge'\]\)/);
  assert.match(accountServer,/custom_geometry JSONB NOT NULL DEFAULT/);
  assert.match(accountServer,/ADD COLUMN IF NOT EXISTS custom_geometry/);
  assert.match(accountServer,/custom_geometry=\$11/);
  assert.match(accountServer,/draft\.custom_geometry\.length < 1/);
  assert.match(accountServer,/r\.custom_geometry AS "customGeometry"/);
});

test('the 3D workshop edits individual model pieces and persists their transforms and materials', () => {
  for (const id of ['avatarItemPartsList','avatarPartPosX','avatarPartRotY','avatarPartSizeZ','avatarPartColor','avatarPartMaterial']) {
    assert.ok(creatorPage.includes('id="' + id + '"'), 'missing 3D editor control ' + id);
  }
  assert.match(workshop,/data-add-shape/);
  assert.match(workshop,/function updatePartVector/);
  assert.match(workshop,/dragMode === 'move'/);
  assert.match(workshop,/customGeometry:customGeometry\.map/);
  assert.match(workshop,/Add at least one 3D shape before submitting/);
  assert.match(rendererSource,/drawCustomGeometry\('hair'/);
  assert.match(rendererSource,/setAvatarItemCatalog\(items\)/);
  assert.match(rendererSource,/this\.avatarItemById\.get\(itemId\)/);
  assert.match(serviceWorkerSource,/portal-online-play-1\.0\.9/);
});


test('avatar workshop supports touch-friendly move and rotate modes without a Shift-key dependency', () => {
  assert.match(creatorPage,/data-avatar-edit-mode="move"/);
  assert.match(creatorPage,/data-avatar-edit-mode="rotate"/);
  assert.match(creatorPage,/id="avatarItemResetViewButton"/);
  assert.match(workshop,/function setEditMode\(mode\)/);
  assert.match(workshop,/dragMode = editMode/);
  assert.match(workshop,/part\.rotation\[1\].*dx/);
  assert.match(workshop,/pointerdown/);
  assert.match(serviceWorkerSource,/portal-online-play-1\.0\.9/);
});

test('custom geometry is additive and preserves the complete built-in R15 character', () => {
  assert.doesNotMatch(rendererSource,/hasCustomGeometry/);
  assert.match(rendererSource,/hairCap\(\[0,1\.015,-\.012\]/);
  assert.match(rendererSource,/const eyeY = \.805/);
  assert.match(rendererSource,/Accessories are mounted above the fitted hair/);
  assert.match(rendererSource,/Creator-made geometry is additive/);
  assert.match(rendererSource,/drawCustomGeometry\('face'/);
  assert.match(rendererSource,/drawCustomGeometry\('hair'/);
  assert.match(rendererSource,/drawCustomGeometry\('torso'/);
  assert.match(rendererSource,/drawCustomGeometry\('pants'/);
  assert.match(rendererSource,/drawCustomGeometry\('accessory'/);
});


test('avatar workshop provides simple beginner controls with advanced transforms tucked away', () => {
  for (const id of ['avatarQuickX','avatarQuickY','avatarQuickZ','avatarQuickSize']) {
    assert.ok(creatorPage.includes('id="' + id + '"'), 'missing simple control ' + id);
  }
  assert.match(creatorPage,/<details class="avatar-advanced-controls">/);
  assert.match(creatorPage,/Add a shape\. 2\. Move it on the preview\. 3\. Pick a colour\./);
  assert.match(workshop,/updatePartVector\('position',index,event\.target\.value,false\)/);
  assert.match(workshop,/part\.scale = \[size,size,size\]/);
  assert.match(serviceWorkerSource,/portal-online-play-1\.0\.9/);
});
