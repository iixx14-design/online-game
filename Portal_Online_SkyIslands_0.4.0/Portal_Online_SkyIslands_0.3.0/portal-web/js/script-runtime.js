export const MAX_LUA_SOURCE_LENGTH = 4000;
const MAX_ACTIVE_LUA_SCRIPTS = 24;
const MAX_LUA_FUNCTION_TIME_MS = 8;
const MAX_FRAME_SCRIPT_BUDGET_MS = 8;

const SAFE_GLOBALS_BOOTSTRAP = [
  'local safe = {',
  '  assert = assert, error = error, ipairs = ipairs, next = next,',
  '  pairs = pairs, pcall = pcall, select = select, tonumber = tonumber,',
  '  tostring = tostring, type = type, xpcall = xpcall,',
  '  math = math, string = string, table = table, utf8 = utf8',
  '}',
  'local bridgePrint = __portal_print',
  'local bridgeWarn = __portal_warn',
  'local bridgeHasProduct = __portal_has_product',
  'local bridgeHasPass = __portal_has_pass',
  'local bridgeHasItem = __portal_has_item',
  'local bridgeSetColor = __portal_set_color',
  'local bridgeMoveTo = __portal_move_to',
  'local bridgeMoveBy = __portal_move_by',
  'local bridgeRotate = __portal_rotate',
  'local bridgeSetSize = __portal_set_size',
  'local bridgeSetVisible = __portal_set_visible',
  'local function stringify(...)',
  '  local output = {}',
  '  for index = 1, select("#", ...) do output[index] = tostring(select(index, ...)) end',
  '  return table.concat(output, "\\t")',
  'end',
  'local part = {}',
  'function part:SetColor(color) return bridgeSetColor(color) end',
  'function part:MoveTo(x, y, z) return bridgeMoveTo(x, y, z) end',
  'function part:MoveBy(x, y, z) return bridgeMoveBy(x, y, z) end',
  'function part:Rotate(x, y, z) return bridgeRotate(x, y, z) end',
  'function part:SetSize(x, y, z) return bridgeSetSize(x, y, z) end',
  'function part:SetVisible(visible) return bridgeSetVisible(visible) end',
  'local experience = {}',
  'function experience:HasProduct(productId) return bridgeHasProduct(productId) end',
  'function experience:HasPass(productId) return bridgeHasPass(productId) end',
  'function experience:HasItem(productId) return bridgeHasItem(productId) end',
  'local environment = {',
  '  print = function(...) return bridgePrint(stringify(...)) end,',
  '  warn = function(...) return bridgeWarn(stringify(...)) end,',
  '  part = part, experience = experience, script = { Parent = part }',
  '}',
  'setmetatable(environment, { __index = safe })',
  'local chunk, compileError = load(__portal_source, "@PortalLua", "t", environment)',
  '__portal_env = environment',
  '__portal_chunk = chunk',
  '__portal_error = compileError'
].join("\n");

function formatError(error) {
  return String(error?.message || error || "Unknown Lua error.").slice(0, 700);
}

function isSafeSource(source) {
  return typeof source === "string"
    && source.length <= MAX_LUA_SOURCE_LENGTH
    && !source.includes("\u0000");
}

// Used by scene import/export and publishing checks. Actual syntax validation
// is performed by validatePortalLua() with the embedded Lua 5.4 parser.
export function validatePortalScript(source) {
  return isSafeSource(source);
}

async function createLuaEngine() {
  const runningInBrowser = typeof window !== "undefined" && typeof document !== "undefined";
  const bindings = runningInBrowser
    ? await import("../vendor/portal-lua.js")
    : await import("wasmoon");

  const wasmLocation = runningInBrowser
    ? new URL("../vendor/glue.wasm", import.meta.url).href
    : undefined;
  const factory = wasmLocation
    ? new bindings.LuaFactory(wasmLocation)
    : new bindings.LuaFactory();

  const engine = await factory.createEngine({
    openStandardLibs: false,
    functionTimeout: MAX_LUA_FUNCTION_TIME_MS
  });

  for (const library of [
    bindings.LuaLibraries.Base,
    bindings.LuaLibraries.Table,
    bindings.LuaLibraries.String,
    bindings.LuaLibraries.Math,
    bindings.LuaLibraries.UTF8
  ]) {
    engine.global.loadLibrary(library);
  }

  return engine;
}

export async function validatePortalLua(source) {
  if (!isSafeSource(source)) {
    return {
      valid: false,
      error: "Lua scripts must be text no longer than "
        + MAX_LUA_SOURCE_LENGTH.toLocaleString() + " characters."
    };
  }
  if (!source.trim()) return { valid: true, error: "" };

  let engine;
  try {
    engine = await createLuaEngine();
    engine.global.set("__portal_source", source);
    await engine.doString(
      'local chunk, compileError = load(__portal_source, "@Studio Lua check", "t", {})\n'
      + '__portal_compile_error = compileError\n'
      + '__portal_compile_ok = chunk ~= nil'
    );
    const valid = engine.global.get("__portal_compile_ok") === true;
    const error = engine.global.get("__portal_compile_error");
    return { valid, error: valid ? "" : formatError(error || "Lua could not compile this script.") };
  } catch (error) {
    return { valid: false, error: formatError(error) };
  } finally {
    try { engine?.global.close(); } catch { /* state may already be closed */ }
  }
}

export class PortalScriptRuntime {
  constructor(scene, { onLog = () => {}, getPlayerInventory = () => [] } = {}) {
    this.scene = scene;
    this.onLog = onLog;
    this.getPlayerInventory = typeof getPlayerInventory === 'function' ? getPlayerInventory : () => [];
    this.engine = null;
    this.instances = [];
    this.stopped = false;
    this.failed = false;
    this.ready = this.initialize();
  }

  log(entity, message, isError = false) {
    this.onLog((entity?.name || "Lua script") + ": " + formatError(message), isError);
  }

  async initialize() {
    const candidates = (this.scene?.entities || []).filter((entity) =>
      entity?.active && String(entity.scriptSource || "").trim()
    );
    if (!candidates.length) return;

    if (candidates.length > MAX_ACTIVE_LUA_SCRIPTS) {
      this.onLog(
        "This world has " + candidates.length + " scripts. Portal currently allows "
          + MAX_ACTIVE_LUA_SCRIPTS + " active Lua scripts per play session.",
        true
      );
    }

    try {
      this.engine = await createLuaEngine();
      if (this.stopped) {
        this.engine.global.close();
        this.engine = null;
        return;
      }

      for (const entity of candidates.slice(0, MAX_ACTIVE_LUA_SCRIPTS)) {
        if (this.stopped) break;
        await this.attach(entity);
      }
    } catch (error) {
      this.failed = true;
      this.onLog("Lua runtime could not start: " + formatError(error), true);
      try { this.engine?.global.close(); } catch { /* failed initialization */ }
      this.engine = null;
      this.instances = [];
    }
  }

  async attach(entity) {
    const source = String(entity.scriptSource || "");
    if (!isSafeSource(source)) {
      this.log(entity, "Lua script is too long or contains invalid text.", true);
      return;
    }

    const global = this.engine.global;
    const finiteNumber = (value) => typeof value === "number"
      && Number.isFinite(value) && Math.abs(value) <= 100000;

    global.set("__portal_source", source);
    global.set("__portal_print", (message) => this.log(entity, message, false));
    global.set("__portal_warn", (message) => this.log(entity, "Warning: " + message, false));
    const findOwnedProduct = (productId, productType = '') => {
      if (typeof productId !== 'string' || productId.length < 1 || productId.length > 64) return false;
      let inventory = [];
      try { inventory = this.getPlayerInventory(); } catch { inventory = []; }
      if (!Array.isArray(inventory)) return false;
      return inventory.some((item) => item && item.id === productId
        && (!productType || item.productType === productType));
    };
    global.set("__portal_has_product", (productId) => findOwnedProduct(productId));
    global.set("__portal_has_pass", (productId) => findOwnedProduct(productId, "pass"));
    global.set("__portal_has_item", (productId) => findOwnedProduct(productId, "item"));
    global.set("__portal_set_color", (color) => {
      if (typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color)) {
        throw new Error('part:SetColor() expects a colour in "#RRGGBB" format.');
      }
      entity.color = color.toLowerCase();
      return true;
    });
    global.set("__portal_move_to", (x, y, z) => {
      if (![x, y, z].every(finiteNumber)) throw new Error("part:MoveTo() expects three finite numbers.");
      entity.position = [x, y, z];
      return true;
    });
    global.set("__portal_move_by", (x, y, z) => {
      if (![x, y, z].every(finiteNumber)) throw new Error("part:MoveBy() expects three finite numbers.");
      entity.position = entity.position.map((value, index) => value + [x, y, z][index]);
      return true;
    });
    global.set("__portal_rotate", (x, y, z) => {
      if (![x, y, z].every(finiteNumber)) throw new Error("part:Rotate() expects three finite radian values.");
      entity.rotation = entity.rotation.map((value, index) => value + [x, y, z][index]);
      return true;
    });
    global.set("__portal_set_size", (x, y, z) => {
      if (![x, y, z].every(finiteNumber)) throw new Error("part:SetSize() expects three finite numbers.");
      entity.scale = [x, y, z].map((value) => Math.max(0.05, Math.min(1000, value)));
      return true;
    });
    global.set("__portal_set_visible", (visible) => {
      if (typeof visible !== "boolean") throw new Error("part:SetVisible() expects true or false.");
      entity.active = visible;
      return true;
    });

    try {
      await this.engine.doString(SAFE_GLOBALS_BOOTSTRAP);
      const compileError = global.get("__portal_error");
      const chunk = global.get("__portal_chunk");

      if (compileError || typeof chunk !== "function") {
        this.log(entity, compileError || "Lua could not compile this script.", true);
        return;
      }

      // The Lua top-level chunk is called through Wasmoon's bounded callback.
      chunk();

      await this.engine.doString(
        '__portal_start = type(__portal_env.onStart) == "function" and __portal_env.onStart or nil\n'
        + '__portal_update = type(__portal_env.onUpdate) == "function" and __portal_env.onUpdate or nil'
      );

      const onStart = global.get("__portal_start");
      const onUpdate = global.get("__portal_update");

      await this.engine.doString([
        "__portal_source = nil",
        "__portal_print = nil",
        "__portal_warn = nil",
        "__portal_has_product = nil",
        "__portal_has_pass = nil",
        "__portal_has_item = nil",
        "__portal_set_color = nil",
        "__portal_move_to = nil",
        "__portal_move_by = nil",
        "__portal_rotate = nil",
        "__portal_set_size = nil",
        "__portal_set_visible = nil",
        "__portal_env = nil",
        "__portal_chunk = nil",
        "__portal_error = nil",
        "__portal_start = nil",
        "__portal_update = nil"
      ].join("\n"));

      const instance = { entity, onUpdate, disabled: false };
      if (typeof onStart === "function") {
        try {
          onStart();
        } catch (error) {
          instance.disabled = true;
          this.log(entity, error, true);
        }
      }
      this.instances.push(instance);
    } catch (error) {
      this.log(entity, error, true);
      try {
        await this.engine.doString([
          "__portal_source = nil",
          "__portal_print = nil",
          "__portal_warn = nil",
          "__portal_set_color = nil",
          "__portal_move_to = nil",
          "__portal_move_by = nil",
          "__portal_rotate = nil",
          "__portal_set_size = nil",
          "__portal_set_visible = nil",
          "__portal_env = nil",
          "__portal_chunk = nil",
          "__portal_error = nil",
          "__portal_start = nil",
          "__portal_update = nil"
        ].join("\n"));
      } catch { /* the Lua state may already have failed */ }
    }
  }

  step(deltaSeconds) {
    if (this.stopped || this.failed || !this.engine || !this.instances.length) return;
    const dt = Math.max(0, Math.min(Number(deltaSeconds) || 0, 0.05));
    const startedAt = globalThis.performance?.now?.() ?? Date.now();

    for (const instance of this.instances) {
      if (instance.disabled || typeof instance.onUpdate !== "function") continue;
      const elapsed = (globalThis.performance?.now?.() ?? Date.now()) - startedAt;
      if (elapsed >= MAX_FRAME_SCRIPT_BUDGET_MS) break;

      try {
        instance.onUpdate(dt);
      } catch (error) {
        instance.disabled = true;
        this.log(instance.entity, error, true);
      }
    }
  }

  stop() {
    this.stopped = true;
    this.instances = [];
    try { this.engine?.global.close(); } catch { /* already closed */ }
    this.engine = null;
  }
}
