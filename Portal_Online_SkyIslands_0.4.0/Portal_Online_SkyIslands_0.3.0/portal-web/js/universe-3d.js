import { THREE, GLTFLoader, KTX2Loader, MeshoptDecoder } from "../vendor/portal-three.js";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function mountPortalNexus(canvas) {
  if (!canvas || canvas.dataset.mounted === "true") return;
  canvas.dataset.mounted = "true";

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      powerPreference: "high-performance"
    });
  } catch (error) {
    console.error("Portal Nexus could not start WebGL:", error);
    canvas.parentElement?.classList.add("nexus-renderer-unavailable");
    window.dispatchEvent(new CustomEvent("portal:nexus-renderer-status", {
      detail: { status: "error", message: error?.message || String(error) }
    }));
    return;
  }

  window.dispatchEvent(new CustomEvent("portal:nexus-renderer-status", { detail: { status: "renderer ready" } }));
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, window.innerWidth < 700 ? 1.2 : 1.65));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = window.innerWidth >= 700;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x071020);
  scene.fog = new THREE.FogExp2(0x071020, 0.012);

  const camera = new THREE.PerspectiveCamera(54, 1, 0.1, 900);
  camera.position.set(0, 7.8, 24);

  scene.add(new THREE.HemisphereLight(0x9dbbff, 0x172033, 1.65));
  const key = new THREE.DirectionalLight(0xffe6d0, 3.2);
  key.position.set(-18, 30, 12);
  key.castShadow = true;
  key.shadow.mapSize.set(window.innerWidth < 700 ? 512 : 1536, window.innerWidth < 700 ? 512 : 1536);
  key.shadow.camera.left = -48;
  key.shadow.camera.right = 48;
  key.shadow.camera.top = 48;
  key.shadow.camera.bottom = -48;
  key.shadow.bias = -0.00025;
  scene.add(key);

  const violet = new THREE.PointLight(0x8c65ff, 125, 58, 2);
  violet.position.set(0, 8, -9);
  scene.add(violet);
  const cyan = new THREE.PointLight(0x4bd9ee, 85, 48, 2);
  cyan.position.set(19, 5, -5);
  scene.add(cyan);

  const mat = (color, roughness = 0.72, metalness = 0.05, extra = {}) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });

  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(92, 128),
    mat(0x111a2b, 0.88, 0.18)
  );
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.22;
  ground.receiveShadow = true;
  scene.add(ground);

  const platform = new THREE.Mesh(
    new THREE.CylinderGeometry(23, 25, 1.1, 96, 1, false),
    mat(0x202c42, 0.38, 0.72)
  );
  platform.position.set(0, 0.18, -5);
  platform.receiveShadow = true;
  platform.castShadow = true;
  scene.add(platform);

  const platformEdge = new THREE.Mesh(
    new THREE.TorusGeometry(23.6, 0.14, 12, 160),
    new THREE.MeshStandardMaterial({ color: 0x6f63d8, emissive: 0x34218f, emissiveIntensity: 1.5, metalness: 0.72, roughness: 0.25 })
  );
  platformEdge.rotation.x = Math.PI / 2;
  platformEdge.position.set(0, 0.45, -5);
  scene.add(platformEdge);

  const grid = new THREE.GridHelper(54, 54, 0x405b85, 0x273650);
  grid.position.set(0, 0.77, -5);
  grid.material.transparent = true;
  grid.material.opacity = 0.22;
  scene.add(grid);

  const towerMaterial = mat(0x202b43, 0.34, 0.68);
  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x344c73,
    metalness: 0.22,
    roughness: 0.12,
    transmission: 0.18,
    transparent: true,
    opacity: 0.82,
    thickness: 0.7
  });
  const trimMaterial = new THREE.MeshStandardMaterial({
    color: 0x9a8bff,
    emissive: 0x4933ba,
    emissiveIntensity: 1.1,
    metalness: 0.7,
    roughness: 0.22
  });

  function tower(x, z, height, width, rotation = 0) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    group.rotation.y = rotation;
    const base = new THREE.Mesh(new THREE.BoxGeometry(width, height, width * 0.82), towerMaterial);
    base.position.y = height / 2;
    base.castShadow = true;
    base.receiveShadow = true;
    group.add(base);

    const windowBands = Math.max(3, Math.floor(height / 2.8));
    for (let i = 0; i < windowBands; i++) {
      const band = new THREE.Mesh(
        new THREE.BoxGeometry(width * 1.012, 0.13, width * 0.83),
        i % 3 === 0 ? trimMaterial : glassMaterial
      );
      band.position.y = 1.25 + i * (height - 1.5) / windowBands;
      group.add(band);
    }
    const crown = new THREE.Mesh(new THREE.BoxGeometry(width * 0.72, 0.55, width * 0.62), trimMaterial);
    crown.position.y = height + 0.24;
    group.add(crown);
    scene.add(group);
    return group;
  }

  tower(-20, -14, 17, 5.2, 0.08);
  tower(-13, -24, 11, 4.4, -0.12);
  tower(20, -15, 20, 5.6, 0.18);
  tower(13, -25, 12, 4.5, -0.08);
  tower(-28, 1, 9, 4.2, 0.1);
  tower(28, 2, 10, 4.2, -0.1);

  const hall = new THREE.Group();
  hall.position.set(0, 0, -22);
  const hallBase = new THREE.Mesh(new THREE.BoxGeometry(17, 9, 4.4), towerMaterial);
  hallBase.position.y = 4.5;
  hallBase.castShadow = true;
  hallBase.receiveShadow = true;
  hall.add(hallBase);
  const hallGlass = new THREE.Mesh(new THREE.BoxGeometry(14.5, 6.4, 0.12), glassMaterial);
  hallGlass.position.set(0, 5.1, 2.27);
  hall.add(hallGlass);
  for (const x of [-7.3, -3.7, 0, 3.7, 7.3]) {
    const rib = new THREE.Mesh(new THREE.BoxGeometry(0.18, 8.2, 0.24), trimMaterial);
    rib.position.set(x, 4.6, 2.38);
    hall.add(rib);
  }
  scene.add(hall);

  const gate = new THREE.Group();
  gate.position.set(0, 7.4, -12.2);
  const ringMat = new THREE.MeshPhysicalMaterial({
    color: 0x342d75,
    metalness: 0.92,
    roughness: 0.2,
    clearcoat: 1,
    clearcoatRoughness: 0.16,
    emissive: 0x29166f,
    emissiveIntensity: 0.85
  });
  const ring = new THREE.Mesh(new THREE.TorusGeometry(5.2, 0.78, 28, 144), ringMat);
  ring.scale.set(0.88, 1.25, 0.72);
  ring.castShadow = true;
  gate.add(ring);

  const innerRing = new THREE.Mesh(
    new THREE.TorusGeometry(4.35, 0.075, 12, 144),
    new THREE.MeshStandardMaterial({ color: 0x9d8aff, emissive: 0x7653ff, emissiveIntensity: 4, metalness: 0.5, roughness: 0.2 })
  );
  innerRing.scale.copy(ring.scale);
  gate.add(innerRing);

  const portalSurface = new THREE.Mesh(
    new THREE.CircleGeometry(4.1, 96),
    new THREE.MeshBasicMaterial({ color: 0x1c174d, transparent: true, opacity: 0.88, side: THREE.DoubleSide })
  );
  portalSurface.scale.set(0.88, 1.25, 1);
  portalSurface.position.z = -0.1;
  gate.add(portalSurface);

  const portalGlow = new THREE.PointLight(0x9a70ff, 260, 34, 1.7);
  portalGlow.position.set(0, 0, 1.1);
  gate.add(portalGlow);

  const vortexGroup = new THREE.Group();
  for (let i = 0; i < 7; i++) {
    const arc = new THREE.Mesh(
      new THREE.TorusGeometry(2.1 + i * 0.27, 0.025 + (i % 2) * 0.012, 8, 100),
      new THREE.MeshBasicMaterial({ color: i % 2 ? 0x51d9ef : 0xb18aff, transparent: true, opacity: 0.52 })
    );
    arc.scale.set(1.05, 1.38, 1);
    arc.rotation.z = i * 0.48;
    arc.position.z = 0.12 + i * 0.015;
    vortexGroup.add(arc);
  }
  gate.add(vortexGroup);
  scene.add(gate);

  const planet = new THREE.Mesh(
    new THREE.SphereGeometry(10.5, 64, 48),
    new THREE.MeshStandardMaterial({ color: 0x334a82, roughness: 0.92, metalness: 0.04 })
  );
  planet.position.set(31, 24, -76);
  scene.add(planet);
  const planetClouds = new THREE.Mesh(
    new THREE.SphereGeometry(10.62, 64, 48),
    new THREE.MeshBasicMaterial({ color: 0x91a7ff, transparent: true, opacity: 0.1, wireframe: true })
  );
  planetClouds.position.copy(planet.position);
  scene.add(planetClouds);
  const planetHalo = new THREE.Mesh(
    new THREE.TorusGeometry(14, 0.12, 8, 160),
    new THREE.MeshBasicMaterial({ color: 0x7c9dff, transparent: true, opacity: 0.5 })
  );
  planetHalo.position.copy(planet.position);
  planetHalo.rotation.set(1.12, 0.2, 0.24);
  scene.add(planetHalo);

  const moon = new THREE.Mesh(
    new THREE.SphereGeometry(3.1, 32, 24),
    mat(0x69718e, 0.94, 0.02)
  );
  moon.position.set(-37, 17, -63);
  scene.add(moon);

  const starsGeometry = new THREE.BufferGeometry();
  const starCount = 1800;
  const starPositions = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const radius = 120 + Math.random() * 260;
    const theta = Math.random() * Math.PI * 2;
    const y = (Math.random() - 0.5) * 180;
    starPositions[i * 3] = Math.cos(theta) * radius;
    starPositions[i * 3 + 1] = y;
    starPositions[i * 3 + 2] = Math.sin(theta) * radius - 90;
  }
  starsGeometry.setAttribute("position", new THREE.BufferAttribute(starPositions, 3));
  const stars = new THREE.Points(starsGeometry, new THREE.PointsMaterial({ color: 0xd5e1ff, size: 0.42, sizeAttenuation: true, transparent: true, opacity: 0.88 }));
  scene.add(stars);

  const beaconGeometry = new THREE.CylinderGeometry(0.045, 0.045, 8, 8);
  for (let i = 0; i < 12; i++) {
    const angle = i / 12 * Math.PI * 2;
    const beacon = new THREE.Mesh(beaconGeometry, trimMaterial);
    beacon.position.set(Math.cos(angle) * 18.5, 4.2, Math.sin(angle) * 18.5 - 5);
    scene.add(beacon);
  }

  const ships = [];
  for (let i = 0; i < 4; i++) {
    const ship = new THREE.Group();
    const hull = new THREE.Mesh(new THREE.CapsuleGeometry(0.42, 2.3, 5, 10), mat(0x7889ad, 0.3, 0.78));
    hull.rotation.z = Math.PI / 2;
    hull.castShadow = true;
    ship.add(hull);
    const cockpit = new THREE.Mesh(new THREE.SphereGeometry(0.48, 18, 12), glassMaterial);
    cockpit.position.set(0.65, 0.18, 0);
    cockpit.scale.set(1.35, 0.52, 0.7);
    ship.add(cockpit);
    const engine = new THREE.Mesh(new THREE.SphereGeometry(0.19, 14, 10), new THREE.MeshBasicMaterial({ color: 0x5be5ff }));
    engine.position.x = -1.45;
    ship.add(engine);
    ship.userData.phase = i * Math.PI / 2;
    ship.userData.radius = 14 + i * 2.5;
    ship.userData.speed = 0.075 + i * 0.01;
    ships.push(ship);
    scene.add(ship);
  }


  // Physical planetary kiosks: the destination selector is part of the world,
  // not another flat dashboard panel.
  const kioskTargets = [];
  const kioskData = [
    { id: "vesper", title: "VESPER", subtitle: "VOLCANIC FRONTIER", color: 0xff8a55, position: [-10, 0, 1] },
    { id: "verdant", title: "VERDANT REACH", subtitle: "LIVING WORLD", color: 0x62db9a, position: [10, 0, 1] },
    { id: "cryostation", title: "CRYOSTATION", subtitle: "ICE ORBIT", color: 0x79cfff, position: [-16, 0, -9] },
    { id: "solara", title: "SOLARA", subtitle: "DESERT SYSTEM", color: 0xffd06a, position: [16, 0, -9] }
  ];

  function makeKioskTexture(title, subtitle, color) {
    const canvasTexture = document.createElement("canvas");
    canvasTexture.width = 512;
    canvasTexture.height = 320;
    const ctx = canvasTexture.getContext("2d");
    const gradient = ctx.createLinearGradient(0, 0, 512, 320);
    gradient.addColorStop(0, "rgba(12,20,45,.96)");
    gradient.addColorStop(1, "rgba(22,17,58,.94)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 512, 320);
    ctx.strokeStyle = "#" + color.toString(16).padStart(6, "0");
    ctx.lineWidth = 5;
    ctx.strokeRect(10, 10, 492, 300);
    ctx.fillStyle = "#dce7ff";
    ctx.font = "800 35px system-ui, sans-serif";
    ctx.fillText(title, 30, 115, 450);
    ctx.fillStyle = "#" + color.toString(16).padStart(6, "0");
    ctx.font = "700 18px system-ui, sans-serif";
    ctx.fillText(subtitle, 32, 158, 450);
    ctx.fillStyle = "#aebcda";
    ctx.font = "700 15px system-ui, sans-serif";
    ctx.fillText("TOUCH TO OPEN PLANETARY ATLAS", 32, 260);
    const texture = new THREE.CanvasTexture(canvasTexture);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  for (const data of kioskData) {
    const [x, y, z] = data.position;
    const kiosk = new THREE.Group();
    kiosk.position.set(x, y, z);
    const darkMetal = mat(0x18253c, 0.3, 0.82);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.08, 1.25, 32), darkMetal);
    base.position.y = 0.63;
    base.castShadow = true;
    base.receiveShadow = true;
    kiosk.add(base);
    const baseRing = new THREE.Mesh(new THREE.TorusGeometry(0.86, 0.055, 10, 64), new THREE.MeshBasicMaterial({ color: data.color }));
    baseRing.rotation.x = Math.PI / 2;
    baseRing.position.y = 1.18;
    kiosk.add(baseRing);
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.2, 0.85, 16), darkMetal);
    stem.position.set(0, 1.65, 0);
    kiosk.add(stem);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(2.15, 1.35),
      new THREE.MeshBasicMaterial({ map: makeKioskTexture(data.title, data.subtitle, data.color), side: THREE.DoubleSide })
    );
    screen.position.set(0, 2.45, 0.36);
    kiosk.add(screen);
    const orbMaterial = new THREE.MeshStandardMaterial({
      color: data.color,
      emissive: data.color,
      emissiveIntensity: 1.35,
      roughness: 0.25,
      metalness: 0.2
    });
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.48, 28, 20), orbMaterial);
    orb.position.set(0, 3.55, 0);
    kiosk.add(orb);
    const orbRing = new THREE.Mesh(
      new THREE.TorusGeometry(0.72, 0.025, 8, 64),
      new THREE.MeshBasicMaterial({ color: data.color, transparent: true, opacity: 0.8 })
    );
    orbRing.position.copy(orb.position);
    orbRing.rotation.x = 0.8;
    kiosk.add(orbRing);
    screen.userData.kioskId = data.id;
    orb.userData.kioskId = data.id;
    kioskTargets.push(screen, orb);
    scene.add(kiosk);
    kiosk.userData.orb = orb;
    kiosk.userData.ring = orbRing;
    kioskData[kioskData.indexOf(data)].group = kiosk;
  }

  // Load real, human-made CC0 glTF architecture from Poly Haven through
  // Portal's allowlisted server proxy. Low-resolution textures keep mobile use sane.
  const ktx2Loader = new KTX2Loader()
    .setTranscoderPath("/vendor/basis/")
    .detectSupport(renderer);
  const modelLoader = new GLTFLoader()
    .setKTX2Loader(ktx2Loader)
    .setMeshoptDecoder(MeshoptDecoder);

  // Nexus traffic uses compact CC0 hover cars, while the two front display
  // pads showcase a higher-detail electric grand tourer. Each model is fetched
  // once and cloned so repeated vehicles do not trigger duplicate downloads.
  async function loadPortalNexusShuttles() {
    window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
      detail: { key: "nexus-shuttle", status: "loading", message: "Loading city hover cars and premium display vehicles." }
    }));

    const loadVehicleAsset = async (slug, directUrl) => {
      try {
        return await modelLoader.loadAsync("/api/universe/vehicles/" + slug);
      } catch (proxyError) {
        console.warn("Portal " + slug + " proxy failed; retrying the original CC0 model:", proxyError?.message || proxyError);
        return modelLoader.loadAsync(directUrl);
      }
    };

    const prepareVehicleModel = (source, targetLength) => {
      source.updateMatrixWorld(true);
      const sourceBounds = new THREE.Box3().setFromObject(source);
      const sourceSize = sourceBounds.getSize(new THREE.Vector3());
      const horizontalLength = Math.max(sourceSize.x, sourceSize.z, 0.001);
      const scale = targetLength / horizontalLength;
      const model = source.clone(true);
      model.scale.setScalar(scale);
      model.updateMatrixWorld(true);
      const modelBounds = new THREE.Box3().setFromObject(model);
      const center = modelBounds.getCenter(new THREE.Vector3());
      model.position.set(-center.x, -modelBounds.min.y, -center.z);
      model.traverse((object) => {
        if (!object.isMesh) return;
        object.castShadow = renderer.shadowMap.enabled;
        object.receiveShadow = renderer.shadowMap.enabled;
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => {
          if (material?.map && !material.map.isCompressedTexture) material.map.colorSpace = THREE.SRGBColorSpace;
          if (material) material.needsUpdate = true;
        });
      });
      return model;
    };

    try {
      const hoverGltf = await loadVehicleAsset(
        "hover-car",
        "https://tevy.dev/models/hover-car/v1/lod0.glb"
      );
      ships.forEach((ship) => {
        ship.clear();
        ship.add(prepareVehicleModel(hoverGltf.scene, 4.8));
        ship.userData.modelLoaded = true;
      });

      // Park two high-detail road cars on illuminated display pads in the
      // foreground, instead of filling the Nexus with oversized shuttles.
      try {
        const gtGltf = await loadVehicleAsset(
          "electric-gt",
          "https://tevy.dev/models/electric-gt/v1/lod0.glb"
        );
        const displaySpots = [
          { x: -8.8, z: 10.1, rotation: 0.16 },
          { x: 8.8, z: 10.1, rotation: -0.16 }
        ];
        displaySpots.forEach((spot) => {
          const pad = new THREE.Mesh(
            new THREE.CylinderGeometry(3.05, 3.18, 0.12, 56),
            mat(0x121d31, 0.42, 0.72)
          );
          pad.position.set(spot.x, 0.79, spot.z);
          pad.receiveShadow = true;
          scene.add(pad);

          const padRim = new THREE.Mesh(
            new THREE.TorusGeometry(2.92, 0.045, 8, 72),
            new THREE.MeshBasicMaterial({ color: 0x55d7e8, transparent: true, opacity: 0.78 })
          );
          padRim.rotation.x = Math.PI / 2;
          padRim.position.set(spot.x, 0.87, spot.z);
          scene.add(padRim);

          const display = new THREE.Group();
          display.position.set(spot.x, 0.87, spot.z);
          display.rotation.y = spot.rotation;
          display.add(prepareVehicleModel(gtGltf.scene, 5.05));
          scene.add(display);
        });
      } catch (displayError) {
        console.warn("Portal Nexus premium display cars could not be loaded:", displayError?.message || displayError);
      }

      console.info("Portal loaded CC0 hover-car traffic and premium Nexus display cars.");
      window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
        detail: { key: "nexus-shuttle", status: "loaded" }
      }));
    } catch (error) {
      console.warn("Portal could not load the Nexus hover-car model:", error?.message || error);
      window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
        detail: { key: "nexus-shuttle", status: "error", message: error?.message || String(error) }
      }));
    }
  }

  async function loadPolyHavenModel(slug, x, z, targetWidth, rotation = 0) {
    try {
      const metadataResponse = await fetch("/api/universe/assets/" + encodeURIComponent(slug), { cache: "force-cache" });
      if (!metadataResponse.ok) throw new Error("Asset metadata unavailable");
      const metadata = await metadataResponse.json();
      const gltf = await modelLoader.loadAsync(metadata.url);
      const root = gltf.scene;
      root.rotation.y = rotation;
      let bounds = new THREE.Box3().setFromObject(root);
      const dimensions = bounds.getSize(new THREE.Vector3());
      const horizontalSize = Math.max(dimensions.x, dimensions.z, 0.001);
      root.scale.setScalar(targetWidth / horizontalSize);
      root.updateMatrixWorld(true);
      bounds = new THREE.Box3().setFromObject(root);
      const center = bounds.getCenter(new THREE.Vector3());
      root.position.set(x - center.x, -bounds.min.y, z - center.z);
      root.traverse((object) => {
        if (!object.isMesh) return;
        object.castShadow = renderer.shadowMap.enabled;
        object.receiveShadow = renderer.shadowMap.enabled;
        if (Array.isArray(object.material)) object.material.forEach((material) => { if (material.map) material.map.colorSpace = THREE.SRGBColorSpace; });
        else if (object.material?.map) object.material.map.colorSpace = THREE.SRGBColorSpace;
      });
      scene.add(root);
      return root;
    } catch (error) {
      console.warn("Portal could not load Poly Haven model:", slug, error?.message || error);
      return null;
    }
  }

  const modelLoads = [loadPortalNexusShuttles(), loadPolyHavenModel("modular_urban_apartments_facade", -32, -34, 24, 0.12)];
  if (window.innerWidth >= 700) modelLoads.push(loadPolyHavenModel("modular_factory_facade", 32, -37, 22, -0.08));

  // 3D holographic planetary atlas. It is attached to the camera so it
  // remains legible and usable on touch screens without a DOM modal.
  let atlasGroup = null;
  let atlasTargets = [];
  let atlasWorlds = [];
  let atlasPage = 0;
  let atlasHeaderContext = null;
  let atlasHeaderTexture = null;
  let atlasRaycaster = new THREE.Raycaster();
  let atlasPointer = new THREE.Vector2();

  function atlasCardTexture(world, index) {
    const cardCanvas = document.createElement("canvas");
    cardCanvas.width = 768;
    cardCanvas.height = 512;
    const ctx = cardCanvas.getContext("2d");
    const accent = typeof world.accent === "string" && /^#[0-9a-f]{6}$/i.test(world.accent)
      ? world.accent : ["#8b7bff", "#59d9c8", "#f0a36d", "#73b8ef"][index % 4];
    const bg = ctx.createLinearGradient(0, 0, 768, 512);
    bg.addColorStop(0, "#111b38");
    bg.addColorStop(1, "#080f24");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, 768, 512);
    ctx.strokeStyle = accent;
    ctx.lineWidth = 5;
    ctx.strokeRect(12, 12, 744, 488);
    ctx.fillStyle = accent;
    ctx.globalAlpha = 0.13;
    ctx.beginPath();
    ctx.arc(610, 190, 145, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(610, 190, 102, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(610, 190, 125, -0.5, 1.8);
    ctx.stroke();
    ctx.fillStyle = "#dce8ff";
    ctx.font = "800 42px system-ui, sans-serif";
    ctx.fillText(String(world.title || "UNKNOWN WORLD").toUpperCase().slice(0, 25), 42, 105, 650);
    ctx.fillStyle = accent;
    ctx.font = "700 20px system-ui, sans-serif";
    ctx.fillText(String(world.category || world.mode || "DESTINATION").toUpperCase().slice(0, 34), 44, 151);
    ctx.fillStyle = "#b8c7e4";
    ctx.font = "500 19px system-ui, sans-serif";
    const description = String(world.description || "A destination in the Portal universe.");
    ctx.fillText(description.slice(0, 56), 44, 224, 640);
    ctx.fillStyle = "#eef3ff";
    ctx.font = "800 22px system-ui, sans-serif";
    ctx.fillText(world.mode === "planet" ? "TELEPORT · " + Number(world.travelCostBytes || 0) + " BYTES" : "ENTER WORLD", 44, 365);
    ctx.fillStyle = "#94a5c6";
    ctx.font = "700 16px system-ui, sans-serif";
    ctx.fillText(world.lightSpeed ? "LIGHTSPEED ROUTE AVAILABLE" : "SELECT TO VIEW DESTINATION", 44, 410);
    ctx.fillStyle = "#8294b7";
    ctx.font = "700 14px ui-monospace, monospace";
    ctx.fillText("PORTAL ATLAS  /  " + String(index + 1).padStart(2, "0"), 44, 465);
    const texture = new THREE.CanvasTexture(cardCanvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  function closeAtlas() {
    if (!atlasGroup) return;
    camera.remove(atlasGroup);
    atlasGroup.traverse((object) => {
      if (object.geometry) object.geometry.dispose();
      if (object.material) {
        const materials = Array.isArray(object.material) ? object.material : [object.material];
        materials.forEach((material) => { material.map?.dispose(); material.dispose(); });
      }
    });
    atlasGroup = null;
    atlasTargets = [];
    atlasHeaderTexture?.dispose();
    atlasHeaderTexture = null;
    canvas.style.cursor = "";
  }

  function atlasLabelTexture(label) {
    const labelCanvas = document.createElement("canvas");
    labelCanvas.width = 512;
    labelCanvas.height = 128;
    const context = labelCanvas.getContext("2d");
    context.fillStyle = "rgba(25,39,70,.95)";
    context.fillRect(0, 0, 512, 128);
    context.strokeStyle = "#7895c8";
    context.lineWidth = 4;
    context.strokeRect(3, 3, 506, 122);
    context.fillStyle = "#e2eaff";
    context.font = "800 36px system-ui, sans-serif";
    context.textAlign = "center";
    context.fillText(label, 256, 80);
    const texture = new THREE.CanvasTexture(labelCanvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  function renderAtlasPage() {
    if (!atlasGroup) return;
    atlasGroup.children.filter((object) => object.userData.atlasContent).forEach((object) => {
      atlasGroup.remove(object);
      object.geometry?.dispose();
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => { material.map?.dispose(); material.dispose(); });
    });
    atlasTargets = atlasTargets.filter((object) => object.userData.atlasAction === "close");
    const width = window.innerWidth < 700 ? 2.85 : 5.2;
    const height = window.innerWidth < 700 ? 4.25 : 3.55;
    const columns = window.innerWidth < 700 ? 1 : 2;
    const pageSize = 4;
    const pageCount = Math.max(1, Math.ceil(atlasWorlds.length / pageSize));
    atlasPage = Math.max(0, Math.min(atlasPage, pageCount - 1));
    const headerCanvas = document.createElement("canvas");
    headerCanvas.width = 1024;
    headerCanvas.height = 160;
    const hctx = headerCanvas.getContext("2d");
    hctx.fillStyle = "#dce8ff";
    hctx.font = "900 58px system-ui, sans-serif";
    hctx.fillText("PLANETARY ATLAS", 28, 76);
    hctx.fillStyle = "#9eadd0";
    hctx.font = "700 25px system-ui, sans-serif";
    hctx.fillText("PAGE " + (atlasPage + 1) + " / " + pageCount + "  ·  SELECT A DESTINATION", 30, 124);
    atlasHeaderTexture?.dispose();
    atlasHeaderTexture = new THREE.CanvasTexture(headerCanvas);
    atlasHeaderTexture.colorSpace = THREE.SRGBColorSpace;
    const header = new THREE.Mesh(
      new THREE.PlaneGeometry(width * 0.88, 0.7),
      new THREE.MeshBasicMaterial({ map: atlasHeaderTexture, transparent: true, side: THREE.DoubleSide })
    );
    header.position.set(0, height * 0.39, 0.025);
    header.userData.atlasContent = true;
    atlasGroup.add(header);
    const cardWidth = columns === 1 ? width * 0.82 : width * 0.43;
    const cardHeight = columns === 1 ? 0.76 : 0.94;
    const gapX = columns === 1 ? 0 : width * 0.025;
    const startY = columns === 1 ? height * 0.2 : height * 0.19;
    const gapY = columns === 1 ? 0.11 : 0.12;
    const pageWorlds = atlasWorlds.slice(atlasPage * pageSize, atlasPage * pageSize + pageSize);
    pageWorlds.forEach((world, index) => {
      const col = index % columns;
      const row = Math.floor(index / columns);
      const x = columns === 1 ? 0 : (col === 0 ? -(cardWidth + gapX) / 2 : (cardWidth + gapX) / 2);
      const y = startY - row * (cardHeight + gapY);
      const card = new THREE.Mesh(
        new THREE.PlaneGeometry(cardWidth, cardHeight),
        new THREE.MeshBasicMaterial({ map: atlasCardTexture(world, atlasPage * pageSize + index), transparent: true, side: THREE.DoubleSide })
      );
      card.position.set(x, y, 0.04 + row * 0.001);
      card.userData.worldId = world.id;
      card.userData.atlasAction = "world";
      card.userData.atlasContent = true;
      atlasTargets.push(card);
      atlasGroup.add(card);
    });
    if (pageCount > 1) {
      const previous = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.25), new THREE.MeshBasicMaterial({ map: atlasLabelTexture("PREVIOUS"), transparent: true, side: THREE.DoubleSide }));
      previous.position.set(-width * 0.25, -height * 0.45, 0.08);
      previous.userData.atlasAction = "previous";
      previous.userData.atlasContent = true;
      previous.material.opacity = atlasPage > 0 ? 1 : 0.35;
      atlasTargets.push(previous);
      atlasGroup.add(previous);
      const next = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.25), new THREE.MeshBasicMaterial({ map: atlasLabelTexture("NEXT"), transparent: true, side: THREE.DoubleSide }));
      next.position.set(width * 0.25, -height * 0.45, 0.08);
      next.userData.atlasAction = "next";
      next.userData.atlasContent = true;
      next.material.opacity = atlasPage < pageCount - 1 ? 1 : 0.35;
      atlasTargets.push(next);
      atlasGroup.add(next);
    }
  }

  function openAtlas(worlds) {
    closeAtlas();
    atlasWorlds = Array.isArray(worlds) ? worlds : [];
    if (!atlasWorlds.length) return false;
    atlasPage = 0;
    atlasGroup = new THREE.Group();
    atlasGroup.position.set(0, 0, -7.5);
    const width = window.innerWidth < 700 ? 2.85 : 5.2;
    const height = window.innerWidth < 700 ? 4.25 : 3.55;
    const backing = new THREE.Mesh(
      new THREE.PlaneGeometry(width, height),
      new THREE.MeshBasicMaterial({ color: 0x071126, transparent: true, opacity: 0.91, side: THREE.DoubleSide })
    );
    atlasGroup.add(backing);
    const close = new THREE.Mesh(
      new THREE.PlaneGeometry(0.42, 0.42),
      new THREE.MeshBasicMaterial({ map: atlasLabelTexture("X"), transparent: true, side: THREE.DoubleSide })
    );
    close.position.set(width * 0.44, height * 0.44, 0.06);
    close.userData.atlasAction = "close";
    atlasTargets.push(close);
    atlasGroup.add(close);
    camera.add(atlasGroup);
    renderAtlasPage();
    return true;
  }

  function onAtlasClick(event) {
    if (!atlasGroup) return false;
    const rect = canvas.getBoundingClientRect();
    atlasPointer.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    atlasPointer.y = -(((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    atlasRaycaster.setFromCamera(atlasPointer, camera);
    const hit = atlasRaycaster.intersectObjects(atlasTargets, false)[0];
    if (!hit) return true;
    if (hit.object.userData.atlasAction === "close") {
      closeAtlas();
      window.dispatchEvent(new CustomEvent("portal:nexus-close-atlas"));
    } else if (hit.object.userData.atlasAction === "previous") {
      atlasPage = Math.max(0, atlasPage - 1);
      renderAtlasPage();
    } else if (hit.object.userData.atlasAction === "next") {
      atlasPage = Math.min(Math.ceil(atlasWorlds.length / 4) - 1, atlasPage + 1);
      renderAtlasPage();
    } else if (hit.object.userData.worldId) {
      window.dispatchEvent(new CustomEvent("portal:nexus-select-world", { detail: { worldId: hit.object.userData.worldId } }));
    }
    return true;
  }

  const raycaster = new THREE.Raycaster();
  const rayPointer = new THREE.Vector2();
  const onKioskClick = (event) => {
    if (atlasGroup) { onAtlasClick(event); return; }
    const rect = canvas.getBoundingClientRect();
    rayPointer.x = ((event.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    rayPointer.y = -(((event.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
    raycaster.setFromCamera(rayPointer, camera);
    const hit = raycaster.intersectObjects(kioskTargets, false)[0];
    if (hit?.object?.userData?.kioskId) {
      window.dispatchEvent(new CustomEvent("portal:nexus-open-atlas", { detail: { planet: hit.object.userData.kioskId } }));
    }
  };
  canvas.addEventListener("click", onKioskClick);

  const networkPanelCanvas = document.createElement("canvas");
  networkPanelCanvas.width = 512;
  networkPanelCanvas.height = 128;
  const networkPanelContext = networkPanelCanvas.getContext("2d");
  const networkPanelTexture = new THREE.CanvasTexture(networkPanelCanvas);
  networkPanelTexture.colorSpace = THREE.SRGBColorSpace;
  const networkPanel = new THREE.Mesh(
    new THREE.PlaneGeometry(4.4, 1.1),
    new THREE.MeshBasicMaterial({ map: networkPanelTexture, transparent: true, side: THREE.DoubleSide })
  );
  networkPanel.position.set(0, 2.2, -2.4);
  scene.add(networkPanel);
  function setNetworkStats({ players = 0, servers = 0, online = false, checking = false, activityAvailable = true } = {}) {
    networkPanelContext.clearRect(0, 0, 512, 128);
    networkPanelContext.fillStyle = "rgba(8,15,34,.86)";
    networkPanelContext.fillRect(0, 0, 512, 128);
    networkPanelContext.strokeStyle = online ? "#66e7c2" : "#6f7d9c";
    networkPanelContext.lineWidth = 4;
    networkPanelContext.strokeRect(3, 3, 506, 122);
    networkPanelContext.fillStyle = "#f0f4ff";
    networkPanelContext.font = "800 30px system-ui, sans-serif";
    const headline = checking ? "CONNECTING TO PORTAL" : online ? "PORTAL ONLINE" : "PORTAL OFFLINE";
    networkPanelContext.fillText(headline, 22, 52);
    networkPanelContext.fillStyle = "#aab9d6";
    networkPanelContext.font = "700 18px system-ui, sans-serif";
    const detail = checking
      ? "CHECKING CONNECTION"
      : !online
        ? "RETRYING PORTAL CONNECTION"
        : activityAvailable
          ? String(players) + " PLAYERS · " + String(servers) + " PUBLIC SERVERS LIVE"
          : "PUBLIC SERVER COUNTS UNAVAILABLE";
    networkPanelContext.fillText(detail, 22, 88);
    networkPanelTexture.needsUpdate = true;
  }
  setNetworkStats({ checking: true });

  const pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };
  const onPointerMove = (event) => {
    const rect = canvas.getBoundingClientRect();
    pointer.targetX = ((event.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2;
    pointer.targetY = ((event.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2;
  };
  const onTouchMove = (event) => {
    const touch = event.touches?.[0];
    if (!touch) return;
    const rect = canvas.getBoundingClientRect();
    pointer.targetX = ((touch.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 1.5;
    pointer.targetY = ((touch.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 1.5;
  };
  canvas.addEventListener("pointermove", onPointerMove, { passive: true });
  canvas.addEventListener("touchmove", onTouchMove, { passive: true });

  const resize = () => {
    const width = Math.max(1, canvas.clientWidth || window.innerWidth);
    const height = Math.max(1, canvas.clientHeight || window.innerHeight);
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.fov = width < 700 ? 61 : 54;
    camera.updateProjectionMatrix();
  };
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(resize) : null;
  observer?.observe(canvas);
  window.addEventListener("resize", resize, { passive: true });
  resize();

  const clock = new THREE.Clock();
  let frame = 0;
  let disposed = false;
  const animate = () => {
    if (disposed) return;
    frame = requestAnimationFrame(animate);
    const time = clock.getElapsedTime();
    pointer.x += (pointer.targetX - pointer.x) * 0.035;
    pointer.y += (pointer.targetY - pointer.y) * 0.035;
    camera.position.x = pointer.x * 2.4;
    camera.position.y = 7.8 - pointer.y * 1.1 + Math.sin(time * 0.22) * 0.18;
    camera.lookAt(pointer.x * 1.4, 5.6, -9);
    gate.rotation.y = Math.sin(time * 0.24) * 0.07;
    kioskData.forEach((item, index) => { if (item.group) { item.group.userData.orb.position.y = 3.55 + Math.sin(time * 1.1 + index) * 0.09; item.group.userData.ring.rotation.z = time * (0.18 + index * 0.025); } });
    vortexGroup.rotation.z = time * 0.14;
    innerRing.rotation.z = -time * 0.035;
    planet.rotation.y = time * 0.025;
    planetClouds.rotation.y = -time * 0.018;
    planetHalo.rotation.z = time * 0.025;
    ships.forEach((ship) => {
      const angle = time * ship.userData.speed + ship.userData.phase;
      ship.position.set(Math.cos(angle) * ship.userData.radius, 2.8 + Math.sin(time * 0.8 + ship.userData.phase) * 0.38, Math.sin(angle) * ship.userData.radius - 5);
      ship.rotation.y = -angle + Math.PI / 2;
    });
    renderer.render(scene, camera);
  };
  animate();

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (reduceMotion) {
    ships.forEach((ship) => { ship.userData.speed = 0.015; });
  }

  window.addEventListener("pagehide", () => {
    disposed = true;
    cancelAnimationFrame(frame);
    observer?.disconnect();
    window.removeEventListener("resize", resize);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("touchmove", onTouchMove);
    canvas.removeEventListener("click", onKioskClick);
    ktx2Loader.dispose();
    renderer.dispose();
  }, { once: true });

  return { setNetworkStats, modelLoads, openAtlas, closeAtlas };
}
