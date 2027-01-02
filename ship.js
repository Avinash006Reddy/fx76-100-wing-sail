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
 * Generates procedural corrugated 20ft ISO shipping container diffuse & bump textures
 * (vertical steel ribs, corner frame rails, double door locking bars).
 */
function createContainerTextures() {
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = 256;
  diffCanvas.height = 128;
  const dCtx = diffCanvas.getContext("2d");

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = 256;
  bumpCanvas.height = 128;
  const bCtx = bumpCanvas.getContext("2d");

  // Base metallic gray/white so InstancedMesh instanceColor tints it cleanly
  dCtx.fillStyle = "#e2e8f0";
  dCtx.fillRect(0, 0, 256, 128);
  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, 256, 128);

  // Vertical corrugation ribs
  for (let x = 10; x < 246; x += 8) {
    dCtx.fillStyle = "#cbd5e1";
    dCtx.fillRect(x, 8, 4, 112);
    dCtx.fillStyle = "#f8fafc";
    dCtx.fillRect(x + 4, 8, 2, 112);

    bCtx.fillStyle = "#ffffff";
    bCtx.fillRect(x, 8, 4, 112);
    bCtx.fillStyle = "#303030";
    bCtx.fillRect(x + 4, 8, 4, 112);
  }

  // Heavy top, bottom, and corner frame rails
  dCtx.strokeStyle = "#94a3b8";
  dCtx.lineWidth = 8;
  dCtx.strokeRect(4, 4, 248, 120);

  bCtx.strokeStyle = "#ffffff";
  bCtx.lineWidth = 8;
  bCtx.strokeRect(4, 4, 248, 120);

  const map = new THREE.CanvasTexture(diffCanvas);
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  return { map, bumpMap };
}

/**
 * Generates procedural side-hull window band texture (sleek black stripe with
 * rounded-rectangle silver-framed windows).
 */
function createSideWindowTexture() {
  const c = document.createElement("canvas");
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext("2d");

  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, 512, 64);

  for (let i = 0; i < 16; i++) {
    const x = 18 + i * 30;
    const y = 12;
    const w = 22;
    const h = 40;
    ctx.fillStyle = "#1e293b";
    ctx.strokeStyle = "#94a3b8";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 5);
    ctx.fill();
    ctx.stroke();
  }
  return new THREE.CanvasTexture(c);
}

/**
 * Generates procedural photovoltaic solar array texture for the upper deck.
 */
function createSolarTexture() {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1e293b";
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = "#94a3b8";
  ctx.lineWidth = 2;
  for (let x = 0; x <= 256; x += 32) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }
  for (let y = 0; y <= 256; y += 32) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(256, y);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 4);
  return tex;
}

/**
 * Realistic Sleek Yellow Hybrid/Solar Cargo Vessel with:
 * - Sculpted tapered raked bow, open bow prow arch, stainless bow railings
 * - Glossy yellow clearcoat hull with sleek side window band & dark lower hull
 * - Aerodynamic sloped forward bridge cabin with tinted glass & mullions
 * - Solar array deck + corrugated 20ft ISO shipping containers (InstancedMesh + bumpMap)
 * - 4 white stern life-raft canisters + 6-point Gerstner buoyancy solver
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

    this._buildSleekVessel();
    this._buildParticlesAndFlag();
  }

  _buildSleekVessel() {
    const yellowMat = new THREE.MeshPhysicalMaterial({
      color: 0xfacc15,
      roughness: 0.24,
      metalness: 0.14,
      clearcoat: 0.85,
      clearcoatRoughness: 0.15
    });
    const darkHullMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.52, metalness: 0.22 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.34, metalness: 0.1 });
    const railMat = new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.75, roughness: 0.25 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0f172a,
      roughness: 0.06,
      metalness: 0.25,
      clearcoat: 1.0,
      clearcoatRoughness: 0.04
    });

    // 1. Sculpted Hull Profile (Bow at -Z, Stern at +Z)
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, 9.2);
    hullShape.quadraticCurveTo(1.55, 6.6, 1.95, 2.8);
    hullShape.lineTo(1.95, -7.8);
    hullShape.lineTo(1.65, -8.5);
    hullShape.lineTo(-1.65, -8.5);
    hullShape.lineTo(-1.95, -7.8);
    hullShape.lineTo(-1.95, 2.8);
    hullShape.quadraticCurveTo(-1.55, 6.6, 0, 9.2);

    // Lower dark submerged hull
    const lowerGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.72, bevelEnabled: false });
    lowerGeo.rotateX(-PI / 2);
    const lowerHull = new THREE.Mesh(lowerGeo, darkHullMat);
    lowerHull.position.y = -0.36;
    this.group.add(lowerHull);

    // Main glossy yellow hull body
    const upperGeo = new THREE.ExtrudeGeometry(hullShape, {
      depth: 1.32,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: 2
    });
    upperGeo.rotateX(-PI / 2);
    const upperHull = new THREE.Mesh(upperGeo, yellowMat);
    upperHull.position.y = 0.36;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.group.add(upperHull);

    // Side Hull Black Window Bands (Port & Starboard)
    const winTex = createSideWindowTexture();
    const winBandMat = new THREE.MeshStandardMaterial({
      map: winTex,
      roughness: 0.18,
      metalness: 0.35
    });
    [-1.97, 1.97].forEach(wx => {
      const band = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.56, 10.6), winBandMat);
      band.position.set(wx, 1.18, 0.6);
      this.group.add(band);
    });

    // 2. Bow Open Prow Arch & Stainless Railings (matching reference vessel)
    const bowDeck = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.08, 2.6), whiteMat);
    bowDeck.position.set(0, 1.20, -7.2);
    this.group.add(bowDeck);

    [-0.9, 0.9].forEach(rx => {
      const archArm = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.18, 2.8), yellowMat);
      archArm.position.set(rx * 0.55, 1.75, -7.3);
      archArm.rotation.x = 0.18;
      archArm.rotation.y = rx > 0 ? 0.32 : -0.32;
      archArm.castShadow = true;
      this.group.add(archArm);

      const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 2.2, 6), railMat);
      rail.rotation.x = PI / 2;
      rail.position.set(rx * 0.72, 1.48, -7.1);
      this.group.add(rail);
    });

    // 3. Flat Solar & Cargo Deck (strictly above hull top at y = 1.74, zero z-fighting)
    const solarTex = createSolarTexture();
    const solarMat = new THREE.MeshStandardMaterial({
      map: solarTex,
      roughness: 0.25,
      metalness: 0.45
    });
    const aftDeck = new THREE.Mesh(new THREE.BoxGeometry(3.65, 0.08, 11.2), solarMat);
    aftDeck.position.set(0, 1.76, 2.0);
    aftDeck.receiveShadow = true;
    this.group.add(aftDeck);

    // 4. Aerodynamic Sloped Forward Bridge Cabin (matching yellow vessel)
    const cabinGeo = new THREE.CylinderGeometry(0.95, 1.45, 0.95, 4);
    cabinGeo.rotateY(PI / 4);
    cabinGeo.scale(1.15, 1.0, 1.35);
    const cabin = new THREE.Mesh(cabinGeo, yellowMat);
    cabin.position.set(0, 2.18, -4.4);
    cabin.castShadow = true;
    this.group.add(cabin);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(1.72, 0.38, 1.15), glassMat);
    visor.position.set(0, 2.18, -4.85);
    visor.rotation.x = -0.25;
    this.group.add(visor);

    // 5. Corrugated 20ft ISO Shipping Containers (from user's CAD reference!)
    const { map: contMap, bumpMap: contBump } = createContainerTextures();
    const contGeo = new THREE.BoxGeometry(0.95, 0.76, 2.25);
    const contMat = new THREE.MeshStandardMaterial({
      map: contMap,
      bumpMap: contBump,
      bumpScale: 0.055,
      roughness: 0.42,
      metalness: 0.32
    });

    const slots = [
      { x: -0.98, y: 2.18, z: 2.6, col: 0x94a3b8 },  // Silver/Steel ISO container
      { x: 0.0,   y: 2.18, z: 2.6, col: 0x0284c7 },  // Ocean Blue ISO container
      { x: 0.98,  y: 2.18, z: 2.6, col: 0xb91c1c },  // Rust Red ISO container
      { x: -0.50, y: 2.18, z: 5.1, col: 0x15803d },  // Cargo Green ISO container
      { x: 0.50,  y: 2.18, z: 5.1, col: 0xd97706 },  // Amber ISO container
      { x: 0.0,   y: 2.94, z: 2.6, col: 0xcbd5e1 }   // Top-tier Steel ISO container
    ];
    const contInst = new THREE.InstancedMesh(contGeo, contMat, slots.length);
    contInst.castShadow = true;
    contInst.receiveShadow = true;
    const dummy = new THREE.Object3D();
    const cColor = new THREE.Color();
    slots.forEach((s, i) => {
      dummy.position.set(s.x, s.y, s.z);
      dummy.updateMatrix();
      contInst.setMatrixAt(i, dummy.matrix);
      cColor.setHex(s.col);
      contInst.setColorAt(i, cColor);
    });
    contInst.instanceMatrix.needsUpdate = true;
    if (contInst.instanceColor) contInst.instanceColor.needsUpdate = true;
    this.group.add(contInst);

    // 6. 4 White Ribbed Life-Raft Canisters on Stern Transom (matching reference!)
    [
      [-1.05, 1.55, 8.65],
      [-1.05, 1.10, 8.85],
      [1.05,  1.55, 8.65],
      [1.05,  1.10, 8.85]
    ].forEach(([lx, ly, lz]) => {
      const raft = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.52, 6, 12), whiteMat);
      raft.rotation.z = PI / 2;
      raft.position.set(lx, ly, lz);
      raft.castShadow = true;
      this.group.add(raft);
    });

    // Submerged Propeller & Rudder
    this.propeller = new THREE.Group();
    this.propeller.position.set(0, -0.22, 8.45);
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

    this.rudder = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.85, 0.65), darkHullMat);
    this.rudder.position.set(0, -0.18, 8.75);
    this.group.add(this.rudder);

    // 7. Wing Sail Pedestal & Pivot on Forward-Mid Deck (clear of bridge & containers)
    const pedPos = new THREE.Vector3(0, 1.80, -1.35);
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.42, 0.40, 20),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.5 })
    );
    pedestal.position.copy(pedPos).add(new THREE.Vector3(0, 0.20, 0));
    pedestal.castShadow = true;
    this.group.add(pedestal);

    this.sailPivot.position.copy(pedPos).add(new THREE.Vector3(0, 0.40, 0));
    this.group.add(this.sailPivot);
    this.mastTopY = 2.20;
  }

  _buildParticlesAndFlag() {
    // 1. Bow Spray Particles
    const bowCount = 56;
    const bowPos = new Float32Array(bowCount * 3);
    this.sprayVel = [];
    for (let i = 0; i < bowCount; i++) {
      bowPos[i * 3] = (Math.random() - 0.5) * 1.4;
      bowPos[i * 3 + 1] = 0.2 + Math.random() * 0.9;
      bowPos[i * 3 + 2] = -8.8 + Math.random() * 1.4;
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

    // 2. Aerated Stern Propeller Wash Particles
    const washCount = 50;
    const washPos = new Float32Array(washCount * 3);
    this.washVel = [];
    for (let i = 0; i < washCount; i++) {
      washPos[i * 3] = (Math.random() - 0.5) * 1.0;
      washPos[i * 3 + 1] = 0.08;
      washPos[i * 3 + 2] = 8.6 + Math.random() * 7.5;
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
      new THREE.PointsMaterial({ color: 0xe0f2fe, size: 0.28, transparent: true, opacity: 0.42, depthWrite: false })
    );
    this.group.add(this.propWash);

    // 3. Vertex-Animated Stern Flag
    const flagGeo = new THREE.PlaneGeometry(0.85, 0.45, 10, 4);
    flagGeo.translate(0.425, 0, 0);
    this.flagBasePos = flagGeo.attributes.position.array.slice();
    this.flagMesh = new THREE.Mesh(
      flagGeo,
      new THREE.MeshStandardMaterial({ color: 0xdc2626, side: THREE.DoubleSide, roughness: 0.6 })
    );
    this.flagMesh.position.set(0, 2.75, 7.35);
    this.group.add(this.flagMesh);

    const flagPole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.025, 0.03, 1.1, 8),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.6, roughness: 0.3 })
    );
    flagPole.position.set(0, 2.35, 7.35);
    this.group.add(flagPole);
  }

  update(dt, elapsed, getWaveHeight, {
    shipSpeed = 6,
    windHeel = 0,
    rudder = 0,
    windDir = Math.PI / 2,
    windSpeed = 10
  } = {}) {
    const safeDt = Math.min(dt, 0.05);

    const hBow = getWaveHeight(0, -8.2, elapsed);
    const hStern = getWaveHeight(0, 8.2, elapsed);
    const hPF = getWaveHeight(-1.9, -3.5, elapsed);
    const hSF = getWaveHeight(1.9, -3.5, elapsed);
    const hPA = getWaveHeight(-1.9, 3.5, elapsed);
    const hSA = getWaveHeight(1.9, 3.5, elapsed);

    const targetHeave = (hBow + hStern + hPF + hSF + hPA + hSA) / 6;
    const targetPitch = Math.atan2(hBow - hStern, 16.4);
    const portAvg = (hPF + hPA) * 0.5;
    const stbdAvg = (hSF + hSA) * 0.5;
    const targetRoll = Math.atan2(portAvg - stbdAvg, 3.8) - windHeel - rudder * shipSpeed * 0.005;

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

    const windFlowX = -Math.sin(windDir) * (windSpeed * 0.12);
    const windFlowZ = Math.cos(windDir) * (windSpeed * 0.12);

    const bowArr = this.bowSpray.geometry.attributes.position.array;
    const sprayRate = Math.min(1.5, 0.35 + shipSpeed * 0.09);
    for (let i = 0; i < this.sprayVel.length; i++) {
      const p = this.sprayVel[i];
      p.life += safeDt * (0.9 + sprayRate * 0.4);
      if (p.life >= 1) {
        p.life = 0;
        bowArr[i * 3] = (Math.random() - 0.5) * 1.1;
        bowArr[i * 3 + 1] = 0.25;
        bowArr[i * 3 + 2] = -8.85;
      } else {
        bowArr[i * 3] += (p.vx + windFlowX * 0.5) * safeDt;
        bowArr[i * 3 + 1] += (p.vy - 4.8 * p.life) * safeDt;
        bowArr[i * 3 + 2] += (p.vz * sprayRate + windFlowZ * 0.5) * safeDt;
      }
    }
    this.bowSpray.geometry.attributes.position.needsUpdate = true;

    const washArr = this.propWash.geometry.attributes.position.array;
    for (let i = 0; i < this.washVel.length; i++) {
      const p = this.washVel[i];
      p.life += safeDt * (0.45 + shipSpeed * 0.08);
      if (p.life >= 1) {
        p.life = 0;
        washArr[i * 3] = (Math.random() - 0.5) * 0.7;
        washArr[i * 3 + 1] = 0.08;
        washArr[i * 3 + 2] = 8.6;
      } else {
        washArr[i * 3] += p.vx * safeDt;
        washArr[i * 3 + 2] += p.vz * (0.4 + shipSpeed * 0.14) * safeDt;
      }
    }
    this.propWash.geometry.attributes.position.needsUpdate = true;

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
