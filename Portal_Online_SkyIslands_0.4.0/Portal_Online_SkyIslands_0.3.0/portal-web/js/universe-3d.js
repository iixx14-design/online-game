import * as THREE from "three";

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
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.8));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;
  renderer.shadowMap.enabled = true;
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
  key.shadow.mapSize.set(2048, 2048);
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
    ship.userData.radius = 13 + i * 2.1;
    ship.userData.speed = 0.08 + i * 0.012;
    ships.push(ship);
    scene.add(ship);
  }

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
    vortexGroup.rotation.z = time * 0.14;
    innerRing.rotation.z = -time * 0.035;
    planet.rotation.y = time * 0.025;
    planetClouds.rotation.y = -time * 0.018;
    planetHalo.rotation.z = time * 0.025;
    ships.forEach((ship) => {
      const angle = time * ship.userData.speed + ship.userData.phase;
      ship.position.set(Math.cos(angle) * ship.userData.radius, 4.5 + Math.sin(time * 0.8 + ship.userData.phase) * 0.8, Math.sin(angle) * ship.userData.radius - 5);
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
    renderer.dispose();
  }, { once: true });
}
