import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePortalScript, validatePortalScript, PortalScriptRuntime } from '../portal-web/js/script-runtime.js';

test('PortalScript parses the safe onStart and onUpdate event blocks', () => {
  const parsed = parsePortalScript('onStart {\n  log("hello, world");\n  setColor("#b36cff");\n}\n\nonUpdate {\n  spin(0, 45, 0);\n}');
  assert.equal(parsed.onStart.length, 2);
  assert.equal(parsed.onUpdate.length, 1);
  assert.equal(parsed.onStart[0].name, 'log');
  assert.equal(parsed.onStart[0].args[0], 'hello, world');
});

test('PortalScript runtime executes safe commands on the object it is attached to', () => {
  const logs = [];
  const entity = {
    id: 1, active: true, name: 'Rotor', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: 'onStart {\n  log("booted");\n  setColor("#f4b942");\n  moveTo(1, 2, 3);\n  setScale(2, 2, 2);\n}\n\nonUpdate {\n  moveBy(1, 0, 0);\n  spin(0, 90, 0);\n}'
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] }, { onLog: (message, isError) => logs.push({ message, isError }) });
  assert.equal(entity.color, '#f4b942');
  assert.deepEqual(entity.position, [1, 2, 3]);
  assert.deepEqual(entity.scale, [2, 2, 2]);
  assert.deepEqual(logs, [{ message: 'Rotor: booted', isError: false }]);
  runtime.step(0.05);
  assert.ok(Math.abs(entity.position[0] - 1.05) < 1e-8);
  assert.ok(Math.abs(entity.rotation[1] - Math.PI / 40) < 1e-8);
});

test('PortalScript can change visibility without stopping the attached script', () => {
  const entity = {
    id: 1, active: true, name: 'Toggle', color: '#ffffff',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: 'onUpdate {\n  setVisible(false);\n}'
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] });
  runtime.step(0.016);
  assert.equal(entity.active, false);
  entity.active = true;
  runtime.step(0.016);
  assert.equal(entity.active, false);
});

test('PortalScript rejects arbitrary JavaScript, unknown commands and malformed event blocks', () => {
  assert.equal(validatePortalScript('onStart {\n  log("safe");\n}'), true);
  assert.equal(validatePortalScript('onStart {\n  eval("alert(1)");\n}'), false);
  assert.equal(validatePortalScript('onStart {\n  globalThis.secret = 1;\n}'), false);
  assert.equal(validatePortalScript('onUpdate {\n  log("wrong event");\n}'), false);
  assert.equal(validatePortalScript('onStart {\n  setColor("red");\n}'), false);
  assert.equal(validatePortalScript('onStart {\n  spin(0, 0, 0);\n}'), false);
  assert.equal(validatePortalScript('onStart {\n  log("missing close");\n'), false);
  assert.equal(validatePortalScript('x'.repeat(4001)), false);
});

test('PortalScript rejects invalid script sources when starting runtime', () => {
  const logs = [];
  const entity = {
    id: 3, active: true, name: 'Bad script', color: 'auto',
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
    scriptSource: 'onStart {\n  launchRocket();\n}'
  };
  const runtime = new PortalScriptRuntime({ entities: [entity] }, { onLog: (message, isError) => logs.push({ message, isError }) });
  runtime.step(0.016);
  assert.equal(runtime.scripts.length, 0);
  assert.equal(logs.length, 1);
  assert.equal(logs[0].isError, true);
});
