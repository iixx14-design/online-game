const DEADZONE = 0.16;
const SNAP_TURN = Math.PI / 6;
const SNAP_COOLDOWN_MS = 620;

function axis(value) {
  const number = Number(value) || 0;
  const magnitude = Math.abs(number);
  if (magnitude <= DEADZONE) return 0;
  return Math.sign(number) * Math.min(1, (magnitude - DEADZONE) / (1 - DEADZONE));
}

function stick(gamepad) {
  const axes = gamepad?.axes;
  if (!axes || axes.length < 2) return [0, 0];
  const offset = axes.length >= 4 ? axes.length - 2 : 0;
  return [axis(axes[offset]), axis(axes[offset + 1])];
}

function pressed(gamepad, index) {
  const button = gamepad?.buttons?.[index];
  return Boolean(button && (button.pressed || Number(button.value) > 0.75));
}

function headYaw(frame, referenceSpace) {
  const pose = frame.getViewerPose(referenceSpace);
  const q = pose?.transform?.orientation;
  if (!q) return 0;
  // WebXR's positive Y rotation points local -Z toward -X; Portal's yaw
  // convention points forward toward +X, so the sign is intentionally kept.
  const forwardX = -2 * (q.x * q.z + q.w * q.y);
  const forwardZ = -(1 - 2 * (q.x * q.x + q.y * q.y));
  return Math.atan2(forwardX, -forwardZ);
}

export class PortalVR {
  constructor({ button, getRenderer, getPlayer, onFrame, onEnter, onExit, onStatus } = {}) {
    this.button = button || null;
    this.getRenderer = getRenderer || (() => null);
    this.getPlayer = getPlayer || (() => null);
    this.onFrame = onFrame || (() => {});
    this.onEnter = onEnter || (() => {});
    this.onExit = onExit || (() => {});
    this.onStatus = onStatus || (() => {});
    this.session = null;
    this.referenceSpace = null;
    this.referenceSpaceType = "";
    this.originYaw = 0;
    this.lastSnapTurn = -Infinity;
    this.buttonHistory = new Map();
    this.supported = false;
    this.entering = false;
    this.boundFrame = (time, frame) => this.frame(time, frame);

    this.button?.addEventListener("click", () => {
      if (this.session) void this.exit();
      else void this.enter();
    });
    this.refreshSupport();
  }

  get active() {
    return Boolean(this.session);
  }

  async refreshSupport() {
    try {
      this.supported = Boolean(
        navigator.xr &&
        typeof navigator.xr.isSessionSupported === "function" &&
        await navigator.xr.isSessionSupported("immersive-vr")
      );
    } catch {
      this.supported = false;
    }
    this.updateButton();
    return this.supported;
  }

  updateButton() {
    if (!this.button) return;
    const canEnter = this.supported && Boolean(this.getRenderer()) && Boolean(this.getPlayer());
    this.button.disabled = this.entering || (!this.session && !canEnter);
    this.button.textContent = this.session ? "EXIT H1 VR" : "H1 VR";
    this.button.setAttribute("aria-label", this.session ? "Exit Portal H1 VR" : "Enter Portal H1 VR");
    this.button.title = this.session
      ? "Exit Portal VR"
      : this.supported
        ? "Enter the current Portal world in H1 VR"
        : "H1 VR requires a WebXR-compatible headset browser";
  }

  async enter() {
    if (this.entering || this.session) return;
    const renderer = this.getRenderer();
    const player = this.getPlayer();
    if (!renderer || !player) {
      this.onStatus("Enter a Portal world before starting H1 VR.");
      return;
    }
    if (!navigator.xr || !this.supported) {
      this.onStatus("This browser has not detected a WebXR immersive VR headset.");
      return;
    }

    this.entering = true;
    this.updateButton();
    let session = null;
    try {
      session = await navigator.xr.requestSession("immersive-vr", {
        requiredFeatures: ["local-floor"],
        optionalFeatures: ["bounded-floor"]
      });
      await renderer.prepareXR();
      const layer = new XRWebGLLayer(session, renderer.gl, {
        alpha: false,
        depth: true,
        stencil: false,
        antialias: true
      });
      session.updateRenderState({ baseLayer: layer });
      let referenceSpace;
      let referenceSpaceType = "local-floor";
      try {
        referenceSpace = await session.requestReferenceSpace("local-floor");
      } catch {
        referenceSpaceType = "local";
        referenceSpace = await session.requestReferenceSpace("local");
      }

      this.session = session;
      this.referenceSpace = referenceSpace;
      this.referenceSpaceType = referenceSpaceType;
      this.originYaw = Number(player.yaw) || 0;
      this.lastSnapTurn = -Infinity;
      this.buttonHistory.clear();
      session.addEventListener("end", () => this.handleEnd(), { once: true });
      this.onEnter();
      this.onStatus("H1 VR connected · left stick move · right stick turn · A / X jump");
      this.updateButton();
      session.requestAnimationFrame(this.boundFrame);
    } catch (error) {
      try { await session?.end(); } catch { /* session may already have ended */ }
      this.onStatus(error?.message || "Portal could not start the H1 VR session.");
      this.updateButton();
    } finally {
      this.entering = false;
      this.updateButton();
    }
  }

  frame(timestamp, xrFrame) {
    if (!this.session || !xrFrame) return;
    try {
      const controls = this.readControls(timestamp, xrFrame);
      this.onFrame(timestamp, xrFrame, controls);
    } catch (error) {
      this.onStatus(error?.message || "The H1 VR frame could not be rendered.");
    }
    if (this.session) this.session.requestAnimationFrame(this.boundFrame);
  }

  readControls(timestamp, xrFrame) {
    const sources = [...(xrFrame.session?.inputSources || [])];
    let moveX = 0;
    let moveZ = 0;
    let turnX = 0;
    let jump = false;
    let actionE = false;
    let actionQ = false;
    let actionL = false;

    for (const source of sources) {
      const gamepad = source.gamepad;
      if (!gamepad) continue;
      const [x, y] = stick(gamepad);
      if (source.handedness === "left") {
        moveX = x;
        moveZ = -y;
        jump ||= pressed(gamepad, 4);
        const trigger = pressed(gamepad, 0);
        const key = "left-trigger";
        actionQ ||= trigger && !this.buttonHistory.get(key);
        this.buttonHistory.set(key, trigger);
      } else if (source.handedness === "right") {
        turnX = x;
        jump ||= pressed(gamepad, 4);
        const atlasButton = pressed(gamepad, 5);
        const atlasKey = "right-atlas";
        actionL ||= atlasButton && !this.buttonHistory.get(atlasKey);
        this.buttonHistory.set(atlasKey, atlasButton);
        const trigger = pressed(gamepad, 0);
        const triggerKey = "right-trigger";
        actionE ||= trigger && !this.buttonHistory.get(triggerKey);
        this.buttonHistory.set(triggerKey, trigger);
      }
    }

    if (Math.abs(turnX) > 0.72 && timestamp - this.lastSnapTurn >= SNAP_COOLDOWN_MS) {
      this.originYaw += Math.sign(turnX) * SNAP_TURN;
      this.lastSnapTurn = timestamp;
    }

    const currentHeadYaw = headYaw(xrFrame, this.referenceSpace);
    return {
      moveX,
      moveZ,
      jump,
      actionE,
      actionQ,
      actionL,
      playerYaw: this.originYaw + currentHeadYaw
    };
  }

  getOrigin(player) {
    const position = player?.position || [0, 0.9, 0];
    const originY = this.referenceSpaceType === "local-floor"
      ? (Number(position[1]) || 0.9) - 0.9
      : (Number(position[1]) || 0.9) + 0.7;
    return {
      position: [...position],
      originY,
      yaw: this.originYaw
    };
  }

  async exit() {
    const session = this.session;
    if (!session) return;
    try {
      await session.end();
    } catch {
      this.handleEnd();
    }
  }

  handleEnd() {
    if (!this.session) return;
    this.session = null;
    this.referenceSpace = null;
    this.referenceSpaceType = "";
    this.buttonHistory.clear();
    this.updateButton();
    this.onExit();
    this.onStatus("H1 VR disconnected · Portal returned to standard play.");
  }

  setGameAvailable() {
    this.updateButton();
  }
}

export const portalVrInputMath = Object.freeze({ axis, stick, headYaw });
