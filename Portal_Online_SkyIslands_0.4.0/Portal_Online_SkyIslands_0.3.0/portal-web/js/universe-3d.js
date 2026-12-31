import { THREE, GLTFLoader, KTX2Loader, MeshoptDecoder } from "../vendor/portal-three.js";

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

const VEHICLE_HELPER_NODE_NAME = /(?:collision|collider|hitbox|physics|bounding[_ -]?box|bounds?|proxy)/i;

function pruneVehicleHelperMeshes(root) {
  const pruneChildren = (parent) => {
    for (const child of [...parent.children]) {
      if (child.visible === false || VEHICLE_HELPER_NODE_NAME.test(String(child.name || ''))) {
        parent.remove(child);
      } else {
        pruneChildren(child);
      }
    }
  };
  pruneChildren(root);
  root.updateMatrixWorld(true);
}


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
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType("local-floor");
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
  const cameraRig = new THREE.Group();
  scene.add(cameraRig);
  cameraRig.add(camera);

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
  // Keep the Nexus traffic deliberately small and use actual road-car geometry.
  // Empty groups are hidden until the CC0 glTF has decoded; no capsule/cube stand-ins.
  for (let i = 0; i < 2; i++) {
    const ship = new THREE.Group();
    ship.visible = false;
    ship.userData.phase = i * Math.PI;
    ship.userData.radius = 14 + i * 4;
    ship.userData.speed = 0.075 + i * 0.01;
    ships.push(ship);
    scene.add(ship);
  }


  // Physical planetary kiosks: the destination selector is part of the world,
  // not another flat dashboard panel.
  const kioskTargets = [];
  const kioskData = [
    { id: "vesper", title: "VESPER", subtitle: "VOLCANIC FRONTIER", color: 0xff8a55, position: [-10, 0, 1] },
    { id: "verdant", title: "VERDANT REACH", subtitle: "PLANET · PORTAL UNIVERSE", color: 0x62db9a, position: [10, 0, 1] },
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
    ctx.fillText("TOUCH TO OPEN UNIVERSE ATLAS", 32, 260);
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

  // Nexus traffic and planet-world road vehicles all use the same detailed
  // CC0 Electric GT, avoiding the faceted hover-car variant.
  async function loadPortalNexusShuttles() {
    window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
      detail: { key: "nexus-electric-gt", status: "loading", message: "Loading the detailed Electric GT for Nexus traffic and display stands." }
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
      const model = source.clone(true);
      pruneVehicleHelperMeshes(model);
      const sourceBounds = new THREE.Box3().setFromObject(model);
      if (sourceBounds.isEmpty()) throw new Error('Vehicle model has no visible body geometry.');
      const sourceSize = sourceBounds.getSize(new THREE.Vector3());
      const horizontalLength = Math.max(sourceSize.x, sourceSize.z, 0.001);
      const scale = targetLength / horizontalLength;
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
      const gtGltf = await loadVehicleAsset(
        "electric-gt",
        "https://tevy.dev/models/electric-gt/v1/lod0.glb"
      );
      // Measure the real, visible GLB geometry before cloning it into the Nexus.
      const diagnosticVehicle = gtGltf.scene.clone(true);
      pruneVehicleHelperMeshes(diagnosticVehicle);
      const vehicleBounds = new THREE.Box3().setFromObject(diagnosticVehicle);
      const vehicleSize = vehicleBounds.getSize(new THREE.Vector3());
      let vehicleMeshCount = 0;
      let vehicleTriangleCount = 0;
      const vehicleNodeNames = [];
      diagnosticVehicle.traverse((object) => {
        if (!object.isMesh || !object.geometry?.attributes?.position) return;
        vehicleMeshCount++;
        const indexCount = object.geometry.index?.count ?? object.geometry.attributes.position.count;
        vehicleTriangleCount += Math.floor(indexCount / 3);
        if (vehicleNodeNames.length < 8) {
          vehicleNodeNames.push(String(object.name || object.type || 'unnamed').slice(0, 48));
        }
      });
      const vehicleDimensions = {
        x: Number(vehicleSize.x.toFixed(2)),
        y: Number(vehicleSize.y.toFixed(2)),
        z: Number(vehicleSize.z.toFixed(2))
      };
      diagnosticVehicle.clear();
      // One detailed GT model is cloned for the traffic and display stands.
      // This avoids the deliberately faceted hover-car asset being mistaken
      // for a normal road car.
      ships.forEach((ship) => {
        ship.clear();
        ship.add(prepareVehicleModel(gtGltf.scene, 4.8));
        ship.visible = true;
        ship.userData.modelLoaded = true;
      });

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

      console.info("Portal loaded detailed CC0 Electric GT traffic and display cars:",
        vehicleMeshCount, "visible meshes,", vehicleTriangleCount, "triangles,", vehicleDimensions, vehicleNodeNames);
      window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
        detail: {
          key: "nexus-electric-gt", status: "loaded", pipeline: "nexus-three",
          meshCount: vehicleMeshCount, triangleCount: vehicleTriangleCount,
          dimensions: vehicleDimensions, nodeNames: vehicleNodeNames
        }
      }));
    } catch (error) {
      // Do not leave fake primitive ships visible when the real model fails.
      ships.forEach((ship) => { ship.clear(); ship.visible = false; });
      console.warn("Portal could not load the Nexus Electric GT model:", error?.message || error);
      window.dispatchEvent(new CustomEvent("portal:vehicle-model-status", {
        detail: { key: "nexus-electric-gt", status: "error", message: error?.message || String(error) }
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
    ctx.fillText(String(world.title || "UNKNOWN LOCATION").toUpperCase().slice(0, 25), 42, 105, 650);
    ctx.fillStyle = accent;
    ctx.font = "700 20px system-ui, sans-serif";
    ctx.fillText(String(world.locationType || world.category || world.mode || "DESTINATION").toUpperCase().slice(0, 34), 44, 151);
    ctx.fillStyle = "#b8c7e4";
    ctx.font = "500 19px system-ui, sans-serif";
    const description = String(world.description || "A destination in the Portal universe.");
    ctx.fillText(description.slice(0, 56), 44, 224, 640);
    ctx.fillStyle = "#eef3ff";
    ctx.font = "800 22px system-ui, sans-serif";
    ctx.fillText(world.mode === "planet" ? "TELEPORT · " + Number(world.travelCostBytes || 0) + " BYTES" : "VISIT LOCATION", 44, 365);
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
    atlasGroup.parent?.remove(atlasGroup);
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
    hctx.fillText("PORTAL UNIVERSE ATLAS", 28, 76);
    hctx.fillStyle = "#9eadd0";
    hctx.font = "700 25px system-ui, sans-serif";
    hctx.fillText("PAGE " + (atlasPage + 1) + " / " + pageCount + "  ·  PLACES IN ONE UNIVERSE", 30, 124);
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
    if (renderer.xr.isPresenting) scene.add(atlasGroup);
    else camera.add(atlasGroup);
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
    activateAtlasObject(hit.object);
    return true;
  }

  const raycaster = new THREE.Raycaster();
  const rayPointer = new THREE.Vector2();

  function activateAtlasObject(object) {
    if (object?.userData?.atlasAction === "close") {
      closeAtlas();
      window.dispatchEvent(new CustomEvent("portal:nexus-close-atlas"));
    } else if (object?.userData?.atlasAction === "previous") {
      atlasPage = Math.max(0, atlasPage - 1);
      renderAtlasPage();
    } else if (object?.userData?.atlasAction === "next") {
      atlasPage = Math.min(Math.ceil(atlasWorlds.length / 4) - 1, atlasPage + 1);
      renderAtlasPage();
    } else if (object?.userData?.worldId) {
      window.dispatchEvent(new CustomEvent("portal:nexus-select-world", { detail: { worldId: object.userData.worldId } }));
    }
  }

  const xrControllers = [];
  const xrButtonHistory = new Map();
  const xrRayMatrix = new THREE.Matrix4();
  const xrWorldUp = new THREE.Vector3(0, 1, 0);
  const xrForward = new THREE.Vector3();
  const xrRight = new THREE.Vector3();
  const xrMove = new THREE.Vector3();
  let xrLastSnapTurn = 0;
  let xrSession = null;
  let xrSupported = false;
  const vrButton = document.querySelector("#nexusVrButton");
  const vrStatus = document.querySelector("#nexusVrStatus");

  const setVrStatus = (message) => {
    if (vrStatus) vrStatus.textContent = message;
    window.dispatchEvent(new CustomEvent("portal:nexus-vr-status", { detail: { message } }));
  };
  const updateVrButton = () => {
    if (!vrButton) return;
    vrButton.disabled = !xrSupported && !renderer.xr.isPresenting;
    vrButton.textContent = renderer.xr.isPresenting ? "EXIT H1 VR" : "ENTER H1 VR";
    vrButton.classList.toggle("is-active", renderer.xr.isPresenting);
    vrButton.title = renderer.xr.isPresenting
      ? "Exit Portal Nexus H1 VR"
      : xrSupported
        ? "Enter the Portal Nexus in H1 VR"
        : "A WebXR-compatible H1 browser is required";
  };

  void (async () => {
    try {
      xrSupported = Boolean(navigator.xr && await navigator.xr.isSessionSupported("immersive-vr"));
    } catch {
      xrSupported = false;
    }
    updateVrButton();
    if (!xrSupported) setVrStatus("H1 VR unavailable in this browser · use a WebXR-compatible headset browser.");
    else setVrStatus("H1 VR ready · enter the Nexus to explore in room scale.");
  })();

  function createXRControllers() {
    if (xrControllers.length) return;
    for (let index = 0; index < 2; index++) {
      const controller = renderer.xr.getController(index);
      controller.userData.handedness = index === 0 ? "left" : "right";
      controller.addEventListener("connected", (event) => {
        controller.userData.handedness = event.data?.handedness || controller.userData.handedness;
      });
      controller.addEventListener("selectstart", () => selectFromXRController(controller));
      const beam = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]),
        new THREE.LineBasicMaterial({
          color: index === 0 ? 0x9b83ff : 0x62e3f2,
          transparent: true,
          opacity: 0.88,
          depthWrite: false
        })
      );
      beam.scale.z = 5;
      beam.name = "Portal Nexus VR pointer";
      beam.visible = false;
      controller.add(beam);
      const handle = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.042, 0.16, 4, 8),
        new THREE.MeshStandardMaterial({
          color: index === 0 ? 0x7460d8 : 0x378ca9,
          metalness: 0.48,
          roughness: 0.38,
          emissive: index === 0 ? 0x21164f : 0x0b2637,
          emissiveIntensity: 0.7
        })
      );
      handle.rotation.x = Math.PI / 2;
      controller.add(handle);
      controller.userData.portalBeam = beam;
      cameraRig.add(controller);
      xrControllers.push(controller);
    }
  }

  function updateAtlasVRAnchor() {
    if (!atlasGroup || !renderer.xr.isPresenting) return;
    if (atlasGroup.parent !== scene) scene.add(atlasGroup);
    const xrCamera = renderer.xr.getCamera(camera);
    xrCamera.updateMatrixWorld(true);
    const position = xrCamera.getWorldPosition(new THREE.Vector3());
    const direction = xrCamera.getWorldDirection(new THREE.Vector3());
    atlasGroup.position.copy(position).addScaledVector(direction, 5.2);
    atlasGroup.quaternion.copy(xrCamera.getWorldQuaternion(new THREE.Quaternion()));
  }

  function activateFromXRRay(controller) {
    controller.updateMatrixWorld(true);
    xrRayMatrix.identity().extractRotation(controller.matrixWorld);
    raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
    raycaster.ray.direction.set(0, 0, -1).applyMatrix4(xrRayMatrix).normalize();
    if (atlasGroup) {
      const hit = raycaster.intersectObjects(atlasTargets, false)[0];
      if (hit) activateAtlasObject(hit.object);
      return;
    }
    const hit = raycaster.intersectObjects(kioskTargets, false)[0];
    if (hit?.object?.userData?.kioskId) {
      window.dispatchEvent(new CustomEvent("portal:nexus-open-atlas", {
        detail: { planet: hit.object.userData.kioskId }
      }));
    }
  }

  function selectFromXRController(controller) {
    if (!renderer.xr.isPresenting) return;
    activateFromXRRay(controller);
  }

  function updateXRControls(timestamp, delta) {
    const session = renderer.xr.getSession();
    if (!session) return;
    let moveX = 0;
    let moveZ = 0;
    let turnX = 0;
    for (const source of session.inputSources || []) {
      const gamepad = source.gamepad;
      if (!gamepad) continue;
      const offset = gamepad.axes?.length >= 4 ? gamepad.axes.length - 2 : 0;
      const x = Number(gamepad.axes?.[offset]) || 0;
      const y = Number(gamepad.axes?.[offset + 1]) || 0;
      if (source.handedness === "left") {
        moveX = Math.abs(x) < 0.16 ? 0 : Math.sign(x) * (Math.abs(x) - 0.16) / 0.84;
        moveZ = Math.abs(y) < 0.16 ? 0 : -Math.sign(y) * (Math.abs(y) - 0.16) / 0.84;
      } else if (source.handedness === "right") {
        turnX = x;
        const atlasPressed = Boolean(gamepad.buttons?.[5]?.pressed);
        const historyKey = "atlas-toggle";
        if (atlasPressed && !xrButtonHistory.get(historyKey)) {
          if (atlasGroup) {
            closeAtlas();
            window.dispatchEvent(new CustomEvent("portal:nexus-close-atlas"));
          } else {
            window.dispatchEvent(new CustomEvent("portal:nexus-open-atlas"));
          }
        }
        xrButtonHistory.set(historyKey, atlasPressed);
      }
    }

    if (Math.abs(turnX) > 0.72 && timestamp - xrLastSnapTurn > 560) {
      cameraRig.rotation.y -= Math.sign(turnX) * Math.PI / 6;
      xrLastSnapTurn = timestamp;
    }

    if (Math.abs(moveX) + Math.abs(moveZ) > 0.01) {
      const xrCamera = renderer.xr.getCamera(camera);
      xrCamera.getWorldDirection(xrForward);
      xrForward.y = 0;
      if (xrForward.lengthSq() > 0.0001) xrForward.normalize();
      xrRight.crossVectors(xrForward, xrWorldUp).normalize();
      xrMove.set(0, 0, 0)
        .addScaledVector(xrForward, moveZ)
        .addScaledVector(xrRight, moveX);
      if (xrMove.lengthSq() > 1) xrMove.normalize();
      cameraRig.position.addScaledVector(xrMove, 3.8 * delta);
      const radius = Math.hypot(cameraRig.position.x, cameraRig.position.z);
      if (radius > 72) {
        cameraRig.position.x *= 72 / radius;
        cameraRig.position.z *= 72 / radius;
      }
    }

    xrControllers.forEach((controller) => {
      if (controller.userData.portalBeam) controller.userData.portalBeam.visible = true;
    });
  }

  function enterVR() {
    if (renderer.xr.isPresenting || xrSession) return Promise.resolve(false);
    if (!navigator.xr || !xrSupported) {
      setVrStatus("H1 VR unavailable · open Portal in a WebXR-compatible headset browser.");
      return Promise.resolve(false);
    }
    if (vrButton) {
      vrButton.disabled = true;
      vrButton.textContent = "CONNECTING…";
    }
    return navigator.xr.requestSession("immersive-vr", {
      optionalFeatures: ["local-floor", "bounded-floor"]
    }).then(async (session) => {
      xrSession = session;
      createXRControllers();
      if (atlasGroup && atlasGroup.parent !== scene) scene.add(atlasGroup);
      const hasFloorReference = Boolean(session.enabledFeatures?.has?.("local-floor"));
      renderer.xr.setReferenceSpaceType(hasFloorReference ? "local-floor" : "local");
      cameraRig.position.set(0, hasFloorReference ? 0 : 1.6, 12);
      cameraRig.rotation.set(0, 0, 0);
      camera.position.set(0, 0, 0);
      camera.rotation.set(0, 0, 0);
      camera.updateMatrixWorld(true);
      session.addEventListener("end", () => {
        xrSession = null;
        xrButtonHistory.clear();
        xrControllers.forEach((controller) => {
          if (controller.userData.portalBeam) controller.userData.portalBeam.visible = false;
        });
        if (atlasGroup) closeAtlas();
        cameraRig.position.set(0, 0, 0);
        cameraRig.rotation.set(0, 0, 0);
        camera.position.set(0, 7.8, 24);
        camera.rotation.set(0, 0, 0);
        document.body.classList.remove("nexus-vr-active");
        updateVrButton();
        setVrStatus("H1 VR disconnected · back in the Portal Nexus browser view.");
      }, { once: true });
      await renderer.xr.setSession(session);
      document.body.classList.add("nexus-vr-active");
      updateVrButton();
      setVrStatus("H1 VR connected · left stick move · right stick turn · trigger select · B/Y atlas.");
      return true;
    }).catch((error) => {
      xrSession = null;
      updateVrButton();
      setVrStatus(error?.message || "Portal could not start the H1 VR session.");
      return false;
    }).finally(() => updateVrButton());
  }

  async function exitVR() {
    const session = xrSession || renderer.xr.getSession();
    if (!session) return;
    try {
      await session.end();
    } catch {
      xrSession = null;
      updateVrButton();
    }
  }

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
  let disposed = false;
  const animate = (timestamp = 0) => {
    if (disposed) return;
    const delta = Math.min(clock.getDelta() || 1 / 60, 0.05);
    const time = clock.elapsedTime;
    const presenting = renderer.xr.isPresenting;
    if (presenting) {
      updateXRControls(timestamp, delta);
      updateAtlasVRAnchor();
    } else {
      pointer.x += (pointer.targetX - pointer.x) * 0.035;
      pointer.y += (pointer.targetY - pointer.y) * 0.035;
      cameraRig.position.set(0, 0, 0);
      camera.position.x = pointer.x * 2.4;
      camera.position.y = 7.8 - pointer.y * 1.1 + Math.sin(time * 0.22) * 0.18;
      camera.position.z = 24;
      camera.lookAt(pointer.x * 1.4, 5.6, -9);
    }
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
    if (renderer.xr.isPresenting) updateAtlasVRAnchor();
  };
  renderer.setAnimationLoop(animate);

  const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (reduceMotion) {
    ships.forEach((ship) => { ship.userData.speed = 0.015; });
  }

  window.addEventListener("pagehide", () => {
    disposed = true;
    renderer.setAnimationLoop(null);
    if (xrSession) void xrSession.end().catch(() => {});
    observer?.disconnect();
    window.removeEventListener("resize", resize);
    canvas.removeEventListener("pointermove", onPointerMove);
    canvas.removeEventListener("touchmove", onTouchMove);
    canvas.removeEventListener("click", onKioskClick);
    ktx2Loader.dispose();
    renderer.dispose();
  }, { once: true });

  return { setNetworkStats, modelLoads, openAtlas, closeAtlas, enterVR, exitVR };
}
