import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { PortalScriptRuntime, validatePortalLua, validatePortalScript } from '../portal-web/js/script-runtime.js';

test('Portal Lua validation accepts real Lua 5.4 and reports syntax errors', async () => {
  const valid = await validatePortalLua([
    'local total = 0',
    'for index = 1, 4 do',
    '  total = total + index',
    'end',
    'function onStart()',
    '  print("total", total)',
    'end'
  ].join('\n'));
  assert.equal(valid.valid, true);
  assert.equal(valid.error, '');

  const invalid = await validatePortalLua('function onStart(\n  print("missing end")\n');
  assert.equal(invalid.valid, false);
  assert.match(invalid.error, /syntax|expected|end/i);
  assert.equal(await validatePortalLua('const total = 1;').then((result) => result.valid), false);
  assert.equal(validatePortalScript('x'.repeat(4001)), false);
  assert.equal(validatePortalScript('function onStart() print("ok") end'), true);
});

test('Portal Lua runs locals, functions, loops, math and object methods in Playtest', async () => {
  const logs = [];
  const entity = {
    id: 1, active: true, name: 'Rotor', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: [
      'local startX = 1',
      'for index = 1, 3 do',
      '  startX = startX + 1',
      'end',
      'local spinSpeed = math.rad(90)',
      'function onStart()',
      '  print("booted", startX)',
      '  part:SetColor("#f4b942")',
      '  part:MoveTo(startX, 2, 3)',
      '  part:SetSize(2, 2, 2)',
      'end',
      'function onUpdate(dt)',
      '  part:MoveBy(dt, 0, 0)',
      '  part:Rotate(0, spinSpeed * dt, 0)',
      'end'
    ].join('\n')
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] }, {
    onLog: (message, isError) => logs.push({ message, isError })
  });
  await runtime.ready;

  assert.equal(entity.color, '#f4b942');
  assert.deepEqual(entity.position, [4, 2, 3]);
  assert.deepEqual(entity.scale, [2, 2, 2]);
  assert.ok(logs.some((entry) => entry.message.includes('booted') && !entry.isError));

  runtime.step(0.05);
  assert.ok(Math.abs(entity.position[0] - 4.05) < 1e-8);
  assert.ok(Math.abs(entity.rotation[1] - Math.PI / 40) < 1e-8);
  runtime.stop();
});

test('Portal Lua only exposes the safe game API and not browser or system libraries', async () => {
  const logs = [];
  const entity = {
    id: 2, active: true, name: 'Sandbox check', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: [
      'function onStart()',
      '  assert(os == nil)',
      '  assert(io == nil)',
      '  assert(debug == nil)',
      '  assert(require == nil)',
      '  assert(_G == nil)',
      '  assert(window == nil)',
      '  assert(fetch == nil)',
      '  print("sandbox ok")',
      'end'
    ].join('\n')
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] }, {
    onLog: (message, isError) => logs.push({ message, isError })
  });
  await runtime.ready;

  assert.equal(runtime.instances.length, 1);
  assert.ok(logs.some((entry) => entry.message.includes('sandbox ok') && !entry.isError));
  assert.equal(logs.some((entry) => entry.isError), false);
  runtime.stop();
});

test('Portal Lua catches runtime errors and disables only the failing script', async () => {
  const logs = [];
  const entity = {
    id: 3, active: true, name: 'Broken script', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: 'function onStart()\n  error("intentional test error")\nend'
  };
  const workingEntity = {
    id: 4, active: true, name: 'Working script', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: 'function onStart()\n  part:SetColor("#33aa77")\nend'
  };
  const runtime = new PortalScriptRuntime({ entities: [entity, workingEntity] }, {
    onLog: (message, isError) => logs.push({ message, isError })
  });
  await runtime.ready;

  assert.equal(runtime.instances.length, 2);
  assert.equal(runtime.instances[0].disabled, true);
  assert.equal(workingEntity.color, '#33aa77');
  assert.ok(logs.some((entry) => entry.isError && entry.message.includes('intentional test error')));
  runtime.stop();
});

test('Portal Lua interrupts a script that loops forever', async () => {
  const logs = [];
  const entity = {
    id: 5, active: true, name: 'Loop script', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: 'function onStart()\n  while true do end\nend'
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] }, {
    onLog: (message, isError) => logs.push({ message, isError })
  });
  await runtime.ready;

  assert.equal(runtime.instances.length, 1);
  assert.equal(runtime.instances[0].disabled, true);
  assert.ok(logs.some((entry) => entry.isError));
  runtime.stop();
});

test('Portal Lua WebAssembly bundle and engine binary are generated locally for offline use', async () => {
  const bundle = await readFile(new URL('../portal-web/vendor/portal-lua.js', import.meta.url), 'utf8');
  const wasm = await stat(new URL('../portal-web/vendor/glue.wasm', import.meta.url));
  assert.ok(bundle.length > 10000);
  assert.ok(wasm.size > 100000);
});


test('Portal Lua exposes only the current player inventory for product, pass and item checks', async () => {
  const logs = [];
  const entity = {
    id: 8, active: true, name: 'Experience entitlement check', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: [
      'function onStart()',
      '  assert(experience:HasProduct("pass-uuid"))',
      '  assert(experience:HasPass("pass-uuid"))',
      '  assert(experience:HasProduct("item-uuid"))',
      '  assert(experience:HasItem("item-uuid"))',
      '  assert(not experience:HasPass("item-uuid"))',
      '  assert(not experience:HasItem("pass-uuid"))',
      '  assert(not experience:HasProduct("not-owned"))',
      '  assert(not experience:HasPass("bad"))',
      '  print("experience inventory ok")',
      'end'
    ].join('\n')
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] }, {
    getPlayerInventory: () => [
      { id: 'pass-uuid', productType: 'pass' },
      { id: 'item-uuid', productType: 'item' }
    ],
    onLog: (message, isError) => logs.push({ message, isError })
  });
  await runtime.ready;

  assert.equal(runtime.instances.length, 1, JSON.stringify(logs));
  assert.ok(logs.some((entry) => entry.message.includes('experience inventory ok') && !entry.isError));
  assert.equal(logs.some((entry) => entry.isError), false);
  runtime.stop();
});
