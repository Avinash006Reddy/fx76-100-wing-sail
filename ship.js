import * as THREE from "three";

const PI = Math.PI;
const G = 9.81;

/**
 * Creates a CPU-side Gerstner wave height sampler synchronized with oceanShaders.js
 * so the ship's 6-point buoyancy solver rides the exact GPU wave surface.
 */
export function createGerstnerHeightSampler(getOceanParams) {
  const waves = [
    { ang: 0.0, steep: 0.14, len: 84.0, ampMul: 1.0 },
    { ang: 0.24, steep: 0.13, len: 52.0, ampMul: 0.92 },
    { ang: -0.31, steep: 0.12, len: 35.0, ampMul: 0.84 },
    { ang: 0.52, steep: 0.11, len: 23.0, ampMul: 0.72 },
    { ang: -0.62, steep: 0.10, len: 15.0, ampMul: 0.62 },
    { ang: 0.85, steep: 0.09, len: 10.0, ampMul: 0.50 },
    { ang: -1.05, steep: 0.08, len: 6.5, ampMul: 0.42 },
    { ang: 0.14, steep: 0.07, len: 4.0, ampMul: 0.36 }
  ];

  return function getWaveHeight(wx, wz, time) {
    const { windSpeed, windDir, waveHeight, choppiness, shipSpeed } = getOceanParams();
    const windFactor = Math.max(0.30, Math.min(1.6, 0.32 + windSpeed * 0.055));
    const ampGlobal = waveHeight * windFactor;
    const chopGlobal = choppiness * Math.max(0.45, Math.min(1.3, 0.45 + windSpeed * 0.04));

    const px = wx;
    const pz = wz - time * shipSpeed * 0.45;
    let y = 0;

    for (let i = 0; i < waves.length; i++) {
      const w = waves[i];
      const theta = windDir + w.ang;
      const dx = Math.sin(theta);
      const dz = -Math.cos(theta);
      const k = (2 * PI) / w.len;
      const c = Math.sqrt(G / k);
      const f = k * (dx * px + dz * pz - c * time);
      const a = ((w.steep * chopGlobal) / k) * (ampGlobal * w.ampMul);
      y += a * Math.sin(f);
    }
    return y;
  };
}

/**
 * Generates procedural hull weathering roughness & rust/salt-spray variation
 * with zero external texture dependencies.
 */
function createWeatheringTexture() {
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#a8a8a8";
  ctx.fillRect(0, 0, 128, 128);
  // Subtle panel/weld lines
  ctx.strokeStyle = "rgba(70,70,70,0.35)";
  ctx.lineWidth = 1;
  for (let y = 0; y < 128; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(128, y);
    ctx.stroke();
  }
  // Salt-spray grime & rust streaks
  for (let i = 0; i < 380; i++) {
    const x = Math.random() * 128;
    const y = Math.random() * 128;
    const v = Math.floor(125 + Math.random() * 95);
    ctx.fillStyle = `rgba(${v},${v},${v},0.32)`;
    ctx.fillRect(x, y, 2 + Math.random() * 5, 1 + Math.random() * 4);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 2);
  return tex;
}

/**
 * Realistic GTA V–Style Cargo Container Ship with:
 * - Tapered & bulbous bow, keel, rudder, spinning propeller, Plimsoll/waterline band
 * - Procedural PBR weathering, InstancedMesh containers, railings, bollards, cranes, lifeboats
 * - COLREGs navigation lights (Port red, Starboard green, Masthead/Stern white) + bridge glow
 * - 6-point Gerstner buoyancy solver with inertia & turning heel
 * - Wind-drifted bow spray, propeller wash foam particles, funnel exhaust smoke, and fluttering flag
 */
export class Ship {
  constructor() {
    this.group = new THREE.Group();
    this.sailPivot = new THREE.Group();
    this.mastTopY = 2.02;

    this.heave = 0;
    this.heaveVel = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;
    this.rudderAngle = 0;

    this._buildShip();
    this._buildParticlesAndFlag();
  }

  _buildShip() {
    const weatherTex = createWeatheringTexture();

    // 1. Hull Profile (Bow at -Z, Stern at +Z)
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, 8.8);
    hullShape.quadraticCurveTo(1.55, 6.4, 1.88, 3.0);
    hullShape.lineTo(1.88, -6.4);
    hullShape.quadraticCurveTo(1.70, -8.0, 1.05, -8.3);
    hullShape.lineTo(-1.05, -8.3);
    hullShape.quadraticCurveTo(-1.70, -8.0, -1.88, -6.4);
    hullShape.lineTo(-1.88, 3.0);
    hullShape.quadraticCurveTo(-1.55, 6.4, 0, 8.8);

    const hullDarkMat = new THREE.MeshStandardMaterial({
      color: 0x162432,
      roughness: 0.48,
      roughnessMap: weatherTex,
      metalness: 0.25
    });
    const wetBandMat = new THREE.MeshStandardMaterial({
      color: 0x0b131c,
      roughness: 0.16,
      metalness: 0.35
    });
    const redAntiFoulMat = new THREE.MeshStandardMaterial({
      color: 0x991b1b,
      roughness: 0.56,
      roughnessMap: weatherTex,
      metalness: 0.14
    });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.36, metalness: 0.08 });
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0x3b4856,
      roughness: 0.72,
      roughnessMap: weatherTex,
      metalness: 0.14
    });
    const craneYellowMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.42, metalness: 0.24 });
    const orangeMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.36, metalness: 0.15 });

    // Lower red anti-fouling hull + submerged keel & bulbous bow
    const lowerGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.75, bevelEnabled: false });
    lowerGeo.rotateX(-PI / 2);
    const lowerHull = new THREE.Mesh(lowerGeo, redAntiFoulMat);
    lowerHull.position.y = -0.40;
    this.group.add(lowerHull);

    const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.45, 14, 10), redAntiFoulMat);
    bulb.scale.set(0.85, 0.85, 2.1);
    bulb.position.set(0, -0.08, -8.35);
    this.group.add(bulb);

    // Wet-sheen waterline band + white Plimsoll boot-top stripe
    const wetGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.12, bevelEnabled: false });
    wetGeo.rotateX(-PI / 2);
    wetGeo.scale(1.003, 1, 1.002);
    const wetBand = new THREE.Mesh(wetGeo, wetBandMat);
    wetBand.position.y = 0.28;
    this.group.add(wetBand);

    const stripeGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.08, bevelEnabled: false });
    stripeGeo.rotateX(-PI / 2);
    stripeGeo.scale(1.006, 1, 1.004);
    const stripeMesh = new THREE.Mesh(stripeGeo, whiteMat);
    stripeMesh.position.y = 0.38;
    this.group.add(stripeMesh);

    // Dark teal-charcoal upper hull (strictly separate y = 0.46..1.50, zero z-fighting)
    const upperGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 1.04, bevelEnabled: false });
    upperGeo.rotateX(-PI / 2);
    const upperHull = new THREE.Mesh(upperGeo, hullDarkMat);
    upperHull.position.y = 0.46;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.group.add(upperHull);

    // Main weather deck (y = 1.52..1.58)
    const deckGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.06, bevelEnabled: false });
    deckGeo.rotateX(-PI / 2);
    deckGeo.scale(0.95, 1, 0.96);
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.position.y = 1.52;
    deckMesh.receiveShadow = true;
    this.group.add(deckMesh);

    // Submerged Propeller & Rudder
    this.propeller = new THREE.Group();
    this.propeller.position.set(0, -0.22, 8.35);
    const bronzeMat = new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.78, roughness: 0.28 });
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.14, 0.32, 10), bronzeMat);
    hub.rotation.x = PI / 2;
    this.propeller.add(hub);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.52, 0.04), bronzeMat);
      blade.rotation.z = (i * PI) / 2;
      blade.position.set(Math.sin((i * PI) / 2) * 0.24, Math.cos((i * PI) / 2) * 0.24, 0);
      this.propeller.add(blade);
    }
    this.group.add(this.propeller);

    this.rudder = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.85, 0.65), redAntiFoulMat);
    this.rudder.position.set(0, -0.18, 8.65);
    this.group.add(this.rudder);

    // Bow Forecastle, Anchor Windlass & Foremast
    const bowBulwark = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 1.32, 0.42, 14), hullDarkMat);
    bowBulwark.scale.set(1.0, 1.0, 1.7);
    bowBulwark.position.set(0, 1.76, -6.95);
    bowBulwark.castShadow = true;
    this.group.add(bowBulwark);

    const windlass = new THREE.Mesh(
      new THREE.CylinderGeometry(0.16, 0.16, 0.75, 10),
      new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.6, roughness: 0.4 })
    );
    windlass.rotation.z = PI / 2;
    windlass.position.set(0, 2.02, -6.6);
    this.group.add(windlass);

    const foremast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.06, 2.2, 8), whiteMat);
    foremast.position.set(0, 2.75, -7.05);
    foremast.castShadow = true;
    this.group.add(foremast);

    // 2. InstancedMesh Shipping Containers, Railings & Bollards
    const contGeo = new THREE.BoxGeometry(0.92, 0.68, 1.92);
    const contMat = new THREE.MeshStandardMaterial({ roughness: 0.45, roughnessMap: weatherTex, metalness: 0.20 });
    const containerSlots = [];
    const palette = [0x0284c7, 0xb91c1c, 0x15803d, 0xd97706, 0x475569, 0xe2e8f0];

    [-4.6, 1.1, 3.2].forEach((cz, bIdx) => {
      [-1.0, 0, 1.0].forEach((cx, cIdx) => {
        containerSlots.push({ x: cx, y: 1.92, z: cz, colorIdx: (bIdx * 5 + cIdx) % palette.length });
        if ((bIdx + cIdx) % 2 === 0 || cz > 0) {
          containerSlots.push({ x: cx, y: 2.60, z: cz, colorIdx: (bIdx * 3 + cIdx + 2) % palette.length });
        }
      });
    });

    const contInst = new THREE.InstancedMesh(contGeo, contMat, containerSlots.length);
    contInst.castShadow = true;
    contInst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    const col = new THREE.Color();
    containerSlots.forEach((slot, i) => {
      dummy.position.set(slot.x, slot.y, slot.z);
      dummy.updateMatrix();
      contInst.setMatrixAt(i, dummy.matrix);
      col.setHex(palette[slot.colorIdx]);
      contInst.setColorAt(i, col);
    });
    contInst.instanceMatrix.needsUpdate = true;
    if (contInst.instanceColor) contInst.instanceColor.needsUpdate = true;
    this.group.add(contInst);

    // Deck Railings & Bollards (InstancedMesh)
    const postGeo = new THREE.CylinderGeometry(0.025, 0.025, 0.34, 6);
    const postMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.5, roughness: 0.4 });
    const railPosts = [];
    for (let z = -5.8; z <= 4.0; z += 1.1) {
      railPosts.push([-1.74, 1.72, z], [1.74, 1.72, z]);
    }
    const postInst = new THREE.InstancedMesh(postGeo, postMat, railPosts.length);
    railPosts.forEach(([x, y, z], i) => {
      dummy.position.set(x, y, z);
      dummy.updateMatrix();
      postInst.setMatrixAt(i, dummy.matrix);
    });
    postInst.instanceMatrix.needsUpdate = true;
    this.group.add(postInst);

    // 3. Yellow Marine Deck Cranes
    [-3.1, 2.15].forEach(cz => {
      const craneGroup = new THREE.Group();
      craneGroup.position.set(-1.38, 1.58, cz);
      const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.20, 1.35, 10), craneYellowMat);
      ped.position.y = 0.68;
      ped.castShadow = true;
      const cab = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.45, 0.52), craneYellowMat);
      cab.position.set(0, 1.52, 0);
      cab.castShadow = true;
      const boom = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.14, 2.75), craneYellowMat);
      boom.position.set(0.16, 2.22, -0.95);
      boom.rotation.x = 0.42;
      boom.castShadow = true;
      craneGroup.add(ped, cab, boom);
      this.group.add(craneGroup);
    });

    // 4. Multi-Tier Aft Bridge Superstructure + Reflective Windows + Warm Glow
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b1520,
      roughness: 0.08,
      metalness: 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
      emissive: new THREE.Color(0xf59e0b),
      emissiveIntensity: 0.14
    });

    const tier1 = new THREE.Mesh(new THREE.BoxGeometry(3.0, 1.05, 2.4), whiteMat);
    tier1.position.set(0, 2.10, 5.5);
    tier1.castShadow = true;
    tier1.receiveShadow = true;
    this.group.add(tier1);

    const tier2 = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.90, 2.0), whiteMat);
    tier2.position.set(0, 3.07, 5.65);
    tier2.castShadow = true;
    this.group.add(tier2);

    const bridge = new THREE.Mesh(new THREE.BoxGeometry(3.55, 0.72, 1.35), whiteMat);
    bridge.position.set(0, 3.88, 5.55);
    bridge.castShadow = true;
    this.group.add(bridge);

    const windows = new THREE.Mesh(new THREE.BoxGeometry(3.59, 0.28, 1.08), glassMat);
    windows.position.set(0, 3.94, 5.48);
    this.group.add(windows);

    // Orange Lifeboats on Port & Starboard
    [-1.65, 1.65].forEach(bx => {
      const boat = new THREE.Mesh(new THREE.CapsuleGeometry(0.20, 0.80, 6, 10), orangeMat);
      boat.rotation.x = PI / 2;
      boat.position.set(bx, 2.85, 5.8);
      boat.castShadow = true;
      this.group.add(boat);
    });

    // Radar Mast, Rotating Scanner, SATCOM Radome & Funnel
    const radarPole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.065, 1.35, 8), whiteMat);
    radarPole.position.set(0, 4.90, 5.65);
    this.group.add(radarPole);

    this.radarBar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.07, 0.12), whiteMat);
    this.radarBar.position.set(0, 5.55, 5.65);
    this.group.add(this.radarBar);

    const radome = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), whiteMat);
    radome.position.set(0.9, 4.42, 5.65);
    this.group.add(radome);

    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.38, 1.25, 14), hullDarkMat);
    funnel.position.set(0, 3.55, 6.95);
    funnel.castShadow = true;
    this.group.add(funnel);

    const funnelBand = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.28, 14), orangeMat);
    funnelBand.position.set(0, 3.92, 6.95);
    this.group.add(funnelBand);

    // 5. COLREGs Navigation Lights (Port Red, Starboard Green, Masthead/Stern White)
    const addNavLight = (x, y, z, colorHex) => {
      const bulb = new THREE.Mesh(
        new THREE.SphereGeometry(0.09, 10, 10),
        new THREE.MeshBasicMaterial({ color: colorHex })
      );
      bulb.position.set(x, y, z);
      this.group.add(bulb);
    };
    addNavLight(-1.82, 4.02, 5.52, 0xef4444); // Port Red
    addNavLight(1.82, 4.02, 5.52, 0x22c55e);  // Starboard Green
    addNavLight(0, 5.62, 5.65, 0xffffff);     // Masthead White
    addNavLight(0, 2.08, 8.05, 0xffffff);     // Stern White

    // 6. Wing Sail Pedestal & Pivot
    const pedPos = new THREE.Vector3(0, 1.58, -1.7);
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.42, 0.44, 20),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.5 })
    );
    pedestal.position.copy(pedPos).add(new THREE.Vector3(0, 0.22, 0));
    pedestal.castShadow = true;
    this.group.add(pedestal);

    this.sailPivot.position.copy(pedPos).add(new THREE.Vector3(0, 0.44, 0));
    this.group.add(this.sailPivot);
    this.mastTopY = 2.02;
  }

  _buildParticlesAndFlag() {
    // 1. Bow Spray Particles (wind-drifted)
    const bowCount = 60;
    const bowPos = new Float32Array(bowCount * 3);
    this.sprayVel = [];
    for (let i = 0; i < bowCount; i++) {
      bowPos[i * 3] = (Math.random() - 0.5) * 1.4;
      bowPos[i * 3 + 1] = 0.2 + Math.random() * 0.9;
      bowPos[i * 3 + 2] = -8.4 + Math.random() * 1.4;
      this.sprayVel.push({
        vx: (Math.random() - 0.5) * 2.0,
        vy: 1.1 + Math.random() * 2.2,
        vz: 1.5 + Math.random() * 2.5,
        life: Math.random()
      });
    }
    const bowGeo = new THREE.BufferGeometry();
    bowGeo.setAttribute("position", new THREE.BufferAttribute(bowPos, 3));
    this.bowSpray = new THREE.Points(
      bowGeo,
      new THREE.PointsMaterial({ color: 0xf8fafc, size: 0.26, transparent: true, opacity: 0.55, depthWrite: false })
    );
    this.group.add(this.bowSpray);

    // 2. Aerated Stern Propeller Wash Particles (natural foam dots, no flat triangle)
    const washCount = 55;
    const washPos = new Float32Array(washCount * 3);
    this.washVel = [];
    for (let i = 0; i < washCount; i++) {
      washPos[i * 3] = (Math.random() - 0.5) * 1.0;
      washPos[i * 3 + 1] = 0.08;
      washPos[i * 3 + 2] = 8.4 + Math.random() * 7.5;
      this.washVel.push({
        vx: (Math.random() - 0.5) * 0.6,
        vz: 2.0 + Math.random() * 2.4,
        life: Math.random()
      });
    }
    const washGeo = new THREE.BufferGeometry();
    washGeo.setAttribute("position", new THREE.BufferAttribute(washPos, 3));
    this.propWash = new THREE.Points(
      washGeo,
      new THREE.PointsMaterial({ color: 0xe0f2fe, size: 0.30, transparent: true, opacity: 0.42, depthWrite: false })
    );
    this.group.add(this.propWash);

    // 3. Funnel Exhaust Smoke Particles
    const smokeCount = 28;
    const smokePos = new Float32Array(smokeCount * 3);
    this.smokeVel = [];
    for (let i = 0; i < smokeCount; i++) {
      smokePos[i * 3] = 0;
      smokePos[i * 3 + 1] = 4.2 + Math.random() * 2.2;
      smokePos[i * 3 + 2] = 6.95;
      this.smokeVel.push({
        vy: 0.9 + Math.random() * 0.7,
        life: Math.random()
      });
    }
    const smokeGeo = new THREE.BufferGeometry();
    smokeGeo.setAttribute("position", new THREE.BufferAttribute(smokePos, 3));
    this.exhaustSmoke = new THREE.Points(
      smokeGeo,
      new THREE.PointsMaterial({ color: 0xcbd5e1, size: 0.38, transparent: true, opacity: 0.22, depthWrite: false })
    );
    this.group.add(this.exhaustSmoke);

    // 4. Vertex-Animated Mast Flag
    const flagGeo = new THREE.PlaneGeometry(0.85, 0.45, 10, 4);
    flagGeo.translate(0.425, 0, 0);
    this.flagBasePos = flagGeo.attributes.position.array.slice();
    this.flagMesh = new THREE.Mesh(
      flagGeo,
      new THREE.MeshStandardMaterial({ color: 0xdc2626, side: THREE.DoubleSide, roughness: 0.6 })
    );
    this.flagMesh.position.set(0, 5.15, 5.65);
    this.group.add(this.flagMesh);
  }

  update(dt, elapsed, getWaveHeight, {
    shipSpeed = 6,
    windHeel = 0,
    rudder = 0,
    windDir = Math.PI / 2,
    windSpeed = 10
  } = {}) {
    const safeDt = Math.min(dt, 0.05);

    // 6-point hull wave probing (Bow, Stern, Port-Fore, Stbd-Fore, Port-Aft, Stbd-Aft)
    const hBow = getWaveHeight(0, -7.8, elapsed);
    const hStern = getWaveHeight(0, 7.8, elapsed);
    const hPF = getWaveHeight(-1.8, -3.5, elapsed);
    const hSF = getWaveHeight(1.8, -3.5, elapsed);
    const hPA = getWaveHeight(-1.8, 3.5, elapsed);
    const hSA = getWaveHeight(1.8, 3.5, elapsed);

    const targetHeave = (hBow + hStern + hPF + hSF + hPA + hSA) / 6;
    const targetPitch = Math.atan2(hBow - hStern, 15.6);
    const portAvg = (hPF + hPA) * 0.5;
    const stbdAvg = (hSF + hSA) * 0.5;
    const targetRoll = Math.atan2(portAvg - stbdAvg, 3.6) - windHeel - rudder * shipSpeed * 0.005;

    const stiffness = 13.0;
    const damping = 5.4;

    this.heaveVel += ((targetHeave - this.heave) * stiffness - this.heaveVel * damping) * safeDt;
    this.heave += this.heaveVel * safeDt;

    this.pitchVel += ((targetPitch - this.pitch) * stiffness - this.pitchVel * damping) * safeDt;
    this.pitch += this.pitchVel * safeDt;

    this.rollVel += ((targetRoll - this.roll) * stiffness - this.rollVel * damping) * safeDt;
    this.roll += this.rollVel * safeDt;

    this.group.position.y = this.heave;
    this.group.rotation.x = this.pitch;
    this.group.rotation.z = this.roll;

    this.propeller.rotation.z += safeDt * (2.5 + shipSpeed * 1.4);
    this.rudder.rotation.y = rudder;
    this.radarBar.rotation.y += safeDt * 2.2;

    // Wind drift vector in ship-local XZ
    const windFlowX = -Math.sin(windDir) * (windSpeed * 0.12);
    const windFlowZ = Math.cos(windDir) * (windSpeed * 0.12);

    // Bow spray particles
    const bowArr = this.bowSpray.geometry.attributes.position.array;
    const sprayRate = Math.min(1.5, 0.35 + shipSpeed * 0.09);
    for (let i = 0; i < this.sprayVel.length; i++) {
      const p = this.sprayVel[i];
      p.life += safeDt * (0.9 + sprayRate * 0.4);
      if (p.life >= 1) {
        p.life = 0;
        bowArr[i * 3] = (Math.random() - 0.5) * 1.1;
        bowArr[i * 3 + 1] = 0.25;
        bowArr[i * 3 + 2] = -8.45;
      } else {
        bowArr[i * 3] += (p.vx + windFlowX * 0.5) * safeDt;
        bowArr[i * 3 + 1] += (p.vy - 4.8 * p.life) * safeDt;
        bowArr[i * 3 + 2] += (p.vz * sprayRate + windFlowZ * 0.5) * safeDt;
      }
    }
    this.bowSpray.geometry.attributes.position.needsUpdate = true;

    // Stern propeller wash particles
    const washArr = this.propWash.geometry.attributes.position.array;
    for (let i = 0; i < this.washVel.length; i++) {
      const p = this.washVel[i];
      p.life += safeDt * (0.45 + shipSpeed * 0.08);
      if (p.life >= 1) {
        p.life = 0;
        washArr[i * 3] = (Math.random() - 0.5) * 0.7;
        washArr[i * 3 + 1] = 0.08;
        washArr[i * 3 + 2] = 8.4;
      } else {
        washArr[i * 3] += p.vx * safeDt;
        washArr[i * 3 + 2] += p.vz * (0.4 + shipSpeed * 0.14) * safeDt;
      }
    }
    this.propWash.geometry.attributes.position.needsUpdate = true;

    // Funnel exhaust smoke particles
    const smokeArr = this.exhaustSmoke.geometry.attributes.position.array;
    for (let i = 0; i < this.smokeVel.length; i++) {
      const p = this.smokeVel[i];
      p.life += safeDt * 0.55;
      if (p.life >= 1) {
        p.life = 0;
        smokeArr[i * 3] = (Math.random() - 0.5) * 0.15;
        smokeArr[i * 3 + 1] = 4.22;
        smokeArr[i * 3 + 2] = 6.95;
      } else {
        smokeArr[i * 3] += windFlowX * 1.4 * safeDt;
        smokeArr[i * 3 + 1] += p.vy * safeDt;
        smokeArr[i * 3 + 2] += (windFlowZ * 1.4 + shipSpeed * 0.25) * safeDt;
      }
    }
    this.exhaustSmoke.geometry.attributes.position.needsUpdate = true;

    // Vertex-animated mast flag aligned with apparent wind
    this.flagMesh.rotation.y = Math.atan2(windFlowZ, windFlowX);
    const fArr = this.flagMesh.geometry.attributes.position.array;
    const flutterAmp = 0.04 + Math.min(0.12, windSpeed * 0.008);
    for (let i = 0; i < fArr.length; i += 3) {
      const bx = this.flagBasePos[i];
      const wave = Math.sin(bx * 8.5 - elapsed * (6.0 + windSpeed * 0.7)) * flutterAmp * bx;
      fArr[i + 2] = this.flagBasePos[i + 2] + wave;
    }
    this.flagMesh.geometry.attributes.position.needsUpdate = true;
  }
}
