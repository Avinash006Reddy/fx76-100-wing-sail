import * as THREE from "three";

const PI = Math.PI;
const G = 9.81;

/**
 * Creates a CPU-side Gerstner wave height sampler synchronized with oceanShaders.js
 * so the ship's 4-point buoyancy solver rides the exact GPU wave surface.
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
 * GTA V Style Cargo Container Ship:
 * - Zero z-fighting (cleanly separated deck & hull elevation layers)
 * - Dark teal-charcoal hull, red anti-fouling lower hull, crisp white waterline stripe
 * - Multi-colored InstancedMesh shipping containers (blue, rust-red, green, amber, slate, white)
 * - Yellow marine deck cranes, tall white aft bridge with black/amber funnel & lifeboats
 * - 4-point Gerstner buoyancy solver & natural bow spray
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

    this._buildGTACargoShip();
    this._buildBowSpray();
  }

  _buildGTACargoShip() {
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

    const hullDarkMat = new THREE.MeshStandardMaterial({ color: 0x162432, roughness: 0.50, metalness: 0.24 });
    const redAntiFoulMat = new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.58, metalness: 0.14 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.36, metalness: 0.08 });
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x3b4856, roughness: 0.72, metalness: 0.14 });
    const craneYellowMat = new THREE.MeshStandardMaterial({ color: 0xeab308, roughness: 0.42, metalness: 0.24 });
    const orangeMat = new THREE.MeshStandardMaterial({ color: 0xea580c, roughness: 0.36, metalness: 0.15 });

    // Lower red anti-fouling hull (y = -0.40 to +0.35)
    const lowerGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.75, bevelEnabled: false });
    lowerGeo.rotateX(-PI / 2);
    const lowerHull = new THREE.Mesh(lowerGeo, redAntiFoulMat);
    lowerHull.position.y = -0.40;
    this.group.add(lowerHull);

    // White waterline boot-top stripe (y = +0.35 to +0.44)
    const stripeGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.09, bevelEnabled: false });
    stripeGeo.rotateX(-PI / 2);
    stripeGeo.scale(1.005, 1, 1.003);
    const stripeMesh = new THREE.Mesh(stripeGeo, whiteMat);
    stripeMesh.position.y = 0.35;
    this.group.add(stripeMesh);

    // Dark teal-charcoal upper hull (y = +0.44 to +1.50, no coplanar bevel overlap)
    const upperGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 1.06, bevelEnabled: false });
    upperGeo.rotateX(-PI / 2);
    const upperHull = new THREE.Mesh(upperGeo, hullDarkMat);
    upperHull.position.y = 0.44;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.group.add(upperHull);

    // Main weather deck (strictly above upperHull top at y = 1.50 -> 1.52..1.58, ZERO z-fighting!)
    const deckGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.06, bevelEnabled: false });
    deckGeo.rotateX(-PI / 2);
    deckGeo.scale(0.95, 1, 0.96);
    const deckMesh = new THREE.Mesh(deckGeo, deckMat);
    deckMesh.position.y = 1.52;
    deckMesh.receiveShadow = true;
    this.group.add(deckMesh);

    // Bow Forecastle Raised Bulwark & Foremast
    const bowBulwark = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 1.32, 0.42, 14), hullDarkMat);
    bowBulwark.scale.set(1.0, 1.0, 1.7);
    bowBulwark.position.set(0, 1.76, -6.95);
    bowBulwark.castShadow = true;
    this.group.add(bowBulwark);

    const foremast = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.06, 2.2, 8), whiteMat);
    foremast.position.set(0, 2.75, -7.05);
    foremast.castShadow = true;
    this.group.add(foremast);

    // 2. Colorful GTA V Style Shipping Containers (InstancedMesh)
    // Placed in forward and aft-mid bays, leaving space around the central wing sail mount (-1.6)
    const contGeo = new THREE.BoxGeometry(0.92, 0.68, 1.92);
    const contMat = new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0.20 });
    const containerSlots = [];
    const palette = [
      0x0284c7, // Ocean Blue
      0xb91c1c, // Rust Red
      0x15803d, // Cargo Green
      0xd97706, // Amber/Gold
      0x475569, // Steel Slate
      0xe2e8f0  // Crisp White
    ];

    // Bay 1 (Fore, z = -4.6) & Bay 2 (Aft of sail, z = +1.1) & Bay 3 (z = +3.2)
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

    // 3. Yellow Marine Deck Cranes (GTA V cargo ship style)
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

    // 4. Tall White Aft Bridge Superstructure (GTA V style)
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0b1520,
      roughness: 0.1,
      metalness: 0.3,
      reflectivity: 0.9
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

    const bridge = new THREE.Mesh(new THREE.BoxGeometry(3.45, 0.72, 1.35), whiteMat);
    bridge.position.set(0, 3.88, 5.55);
    bridge.castShadow = true;
    this.group.add(bridge);

    const windows = new THREE.Mesh(new THREE.BoxGeometry(3.49, 0.28, 1.08), glassMat);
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

    // Radar Mast & SATCOM Radome
    const radarPole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.065, 1.25, 8), whiteMat);
    radarPole.position.set(0, 4.86, 5.65);
    this.group.add(radarPole);

    this.radarBar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.07, 0.12), whiteMat);
    this.radarBar.position.set(0, 5.48, 5.65);
    this.group.add(this.radarBar);

    const radome = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), whiteMat);
    radome.position.set(0.9, 4.42, 5.65);
    this.group.add(radome);

    // Classic Black & Amber Funnel
    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.30, 0.38, 1.25, 14), hullDarkMat);
    funnel.position.set(0, 3.55, 6.95);
    funnel.castShadow = true;
    this.group.add(funnel);

    const funnelBand = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.34, 0.28, 14), orangeMat);
    funnelBand.position.set(0, 3.92, 6.95);
    this.group.add(funnelBand);

    // 5. Wing Sail Pedestal & Pivot (clear fore-midship deck at z = -1.7)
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

  _buildBowSpray() {
    const count = 64;
    const pos = new Float32Array(count * 3);
    this.sprayVel = [];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 1.4;
      pos[i * 3 + 1] = 0.2 + Math.random() * 0.9;
      pos[i * 3 + 2] = -8.4 + Math.random() * 1.4;
      this.sprayVel.push({
        vx: (Math.random() - 0.5) * 2.2,
        vy: 1.2 + Math.random() * 2.4,
        vz: 1.5 + Math.random() * 2.6,
        life: Math.random()
      });
    }
    const sprayGeo = new THREE.BufferGeometry();
    sprayGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const sprayMat = new THREE.PointsMaterial({
      color: 0xf8fafc,
      size: 0.28,
      transparent: true,
      opacity: 0.55,
      depthWrite: false
    });
    this.bowSpray = new THREE.Points(sprayGeo, sprayMat);
    this.group.add(this.bowSpray);
  }

  update(dt, elapsed, getWaveHeight, { shipSpeed = 6, windHeel = 0, rudder = 0 } = {}) {
    const safeDt = Math.min(dt, 0.05);

    const hBow = getWaveHeight(0, -7.8, elapsed);
    const hStern = getWaveHeight(0, 7.8, elapsed);
    const hPort = getWaveHeight(-1.8, 0, elapsed);
    const hStbd = getWaveHeight(1.8, 0, elapsed);

    const targetHeave = (hBow + hStern + hPort + hStbd) * 0.25;
    const targetPitch = Math.atan2(hBow - hStern, 15.6);
    const targetRoll = Math.atan2(hPort - hStbd, 3.6) - windHeel - rudder * shipSpeed * 0.004;

    const stiffness = 14.0;
    const damping = 5.2;

    this.heaveVel += ((targetHeave - this.heave) * stiffness - this.heaveVel * damping) * safeDt;
    this.heave += this.heaveVel * safeDt;

    this.pitchVel += ((targetPitch - this.pitch) * stiffness - this.pitchVel * damping) * safeDt;
    this.pitch += this.pitchVel * safeDt;

    this.rollVel += ((targetRoll - this.roll) * stiffness - this.rollVel * damping) * safeDt;
    this.roll += this.rollVel * safeDt;

    this.group.position.y = this.heave;
    this.group.rotation.x = this.pitch;
    this.group.rotation.z = this.roll;

    this.radarBar.rotation.y += safeDt * 2.2;

    const arr = this.bowSpray.geometry.attributes.position.array;
    const sprayRate = Math.min(1.5, 0.35 + shipSpeed * 0.09);
    for (let i = 0; i < this.sprayVel.length; i++) {
      const p = this.sprayVel[i];
      p.life += safeDt * (0.9 + sprayRate * 0.4);
      if (p.life >= 1) {
        p.life = 0;
        arr[i * 3] = (Math.random() - 0.5) * 1.1;
        arr[i * 3 + 1] = 0.25;
        arr[i * 3 + 2] = -8.45;
      } else {
        arr[i * 3] += p.vx * safeDt;
        arr[i * 3 + 1] += (p.vy - 4.8 * p.life) * safeDt;
        arr[i * 3 + 2] += p.vz * sprayRate * safeDt;
      }
    }
    this.bowSpray.geometry.attributes.position.needsUpdate = true;
  }
}
