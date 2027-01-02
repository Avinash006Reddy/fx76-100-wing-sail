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
 * Red-Hatch General Cargo Coaster (modeled after modern coastal bulk carrier):
 * - Dark marine blue hull with white waterline stripe & red anti-fouling lower hull
 * - Long flat terracotta-red cargo hatch covers with transverse ribs
 * - White forecastle bow bulwark & foremast
 * - White aft bridge superstructure with red wheelhouse roof & red external aft frame
 * - 4-point Gerstner buoyancy solver & natural bow spray (no flat translucent wake triangle)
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

    this._buildCoaster();
    this._buildBowSpray();
  }

  _buildCoaster() {
    // 1. Sculpted Hull Profile (Bow at -Z, Stern at +Z)
    const hullShape = new THREE.Shape();
    hullShape.moveTo(0, 8.6);
    hullShape.quadraticCurveTo(1.45, 6.2, 1.72, 3.0);
    hullShape.lineTo(1.72, -6.2);
    hullShape.quadraticCurveTo(1.55, -7.8, 0.95, -8.1);
    hullShape.lineTo(-0.95, -8.1);
    hullShape.quadraticCurveTo(-1.55, -7.8, -1.72, -6.2);
    hullShape.lineTo(-1.72, 3.0);
    hullShape.quadraticCurveTo(-1.45, 6.2, 0, 8.6);

    const redMat = new THREE.MeshStandardMaterial({ color: 0xb91c1c, roughness: 0.48, metalness: 0.16 });
    const hatchRedMat = new THREE.MeshStandardMaterial({ color: 0x9f231b, roughness: 0.52, metalness: 0.18 });
    const navyMat = new THREE.MeshStandardMaterial({ color: 0x0f2d4a, roughness: 0.46, metalness: 0.22 });
    const whiteMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.36, metalness: 0.08 });
    const deckGrayMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.68, metalness: 0.14 });

    // Lower hull (anti-fouling)
    const lowerGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.75, bevelEnabled: false });
    lowerGeo.rotateX(-PI / 2);
    const lowerHull = new THREE.Mesh(lowerGeo, redMat);
    lowerHull.position.y = -0.36;
    this.group.add(lowerHull);

    // White waterline boot-top stripe
    const stripeGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.09, bevelEnabled: false });
    stripeGeo.rotateX(-PI / 2);
    stripeGeo.scale(1.005, 1, 1.003);
    const stripeMesh = new THREE.Mesh(stripeGeo, whiteMat);
    stripeMesh.position.y = 0.38;
    this.group.add(stripeMesh);

    // Dark marine blue upper hull
    const upperGeo = new THREE.ExtrudeGeometry(hullShape, {
      depth: 1.08,
      bevelEnabled: true,
      bevelThickness: 0.05,
      bevelSize: 0.04,
      bevelSegments: 2
    });
    upperGeo.rotateX(-PI / 2);
    const upperHull = new THREE.Mesh(upperGeo, navyMat);
    upperHull.position.y = 0.47;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.group.add(upperHull);

    // Red side coaming / bulwark along cargo hold
    const coaming = new THREE.Mesh(new THREE.BoxGeometry(3.26, 0.38, 10.6), redMat);
    coaming.position.set(0, 1.62, -0.8);
    coaming.castShadow = true;
    coaming.receiveShadow = true;
    this.group.add(coaming);

    // Main weather deck
    const deckGeo = new THREE.ExtrudeGeometry(hullShape, { depth: 0.06, bevelEnabled: false });
    deckGeo.rotateX(-PI / 2);
    deckGeo.scale(0.94, 1, 0.96);
    const deckMesh = new THREE.Mesh(deckGeo, deckGrayMat);
    deckMesh.position.y = 1.54;
    deckMesh.receiveShadow = true;
    this.group.add(deckMesh);

    // 2. Long Flat Red Hatch Covers with Transverse Ribs (signature look from reference)
    const hatchBase = new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.24, 10.2), hatchRedMat);
    hatchBase.position.set(0, 1.84, -0.8);
    hatchBase.castShadow = true;
    hatchBase.receiveShadow = true;
    this.group.add(hatchBase);

    const ribGeo = new THREE.BoxGeometry(2.74, 0.05, 0.10);
    const ribMat = new THREE.MeshStandardMaterial({ color: 0xd97706, roughness: 0.5, metalness: 0.2 });
    const ribInst = new THREE.InstancedMesh(ribGeo, ribMat, 11);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < 11; i++) {
      dummy.position.set(0, 1.98, -5.4 + i * 0.92);
      dummy.updateMatrix();
      ribInst.setMatrixAt(i, dummy.matrix);
    }
    ribInst.instanceMatrix.needsUpdate = true;
    this.group.add(ribInst);

    // 3. White Bow Forecastle Bulwark & Foremast
    const bowBulwark = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 1.25, 0.42, 12), whiteMat);
    bowBulwark.scale.set(1.0, 1.0, 1.7);
    bowBulwark.position.set(0, 1.76, -6.8);
    bowBulwark.castShadow = true;
    this.group.add(bowBulwark);

    const foremast = new THREE.Mesh(
      new THREE.CylinderGeometry(0.035, 0.06, 2.2, 8),
      whiteMat
    );
    foremast.position.set(0, 2.75, -6.9);
    foremast.castShadow = true;
    this.group.add(foremast);

    // 4. White Aft Superstructure with Red Bridge Roof & Red Aft Framing
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0f172a,
      roughness: 0.1,
      metalness: 0.25,
      reflectivity: 0.9
    });

    const tier1 = new THREE.Mesh(new THREE.BoxGeometry(2.85, 1.05, 2.4), whiteMat);
    tier1.position.set(0, 2.08, 5.4);
    tier1.castShadow = true;
    tier1.receiveShadow = true;
    this.group.add(tier1);

    const tier2 = new THREE.Mesh(new THREE.BoxGeometry(2.55, 0.85, 1.95), whiteMat);
    tier2.position.set(0, 3.02, 5.55);
    tier2.castShadow = true;
    this.group.add(tier2);

    // Red structural framing on forward face of accommodation block
    const redFrame = new THREE.Mesh(new THREE.BoxGeometry(2.62, 0.14, 0.18), redMat);
    redFrame.position.set(0, 2.65, 4.45);
    this.group.add(redFrame);

    // Bridge wheelhouse + signature red roof
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(3.25, 0.68, 1.3), whiteMat);
    bridge.position.set(0, 3.78, 5.45);
    bridge.castShadow = true;
    this.group.add(bridge);

    const bridgeRoof = new THREE.Mesh(new THREE.BoxGeometry(3.38, 0.16, 1.42), redMat);
    bridgeRoof.position.set(0, 4.18, 5.45);
    bridgeRoof.castShadow = true;
    this.group.add(bridgeRoof);

    const windows = new THREE.Mesh(new THREE.BoxGeometry(3.29, 0.26, 1.05), glassMat);
    windows.position.set(0, 3.84, 5.38);
    this.group.add(windows);

    // Radar mast & SATCOM radome on red bridge roof
    const radarPole = new THREE.Mesh(
      new THREE.CylinderGeometry(0.04, 0.065, 1.25, 8),
      whiteMat
    );
    radarPole.position.set(0, 4.88, 5.55);
    this.group.add(radarPole);

    this.radarBar = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.07, 0.12), whiteMat);
    this.radarBar.position.set(0, 5.48, 5.55);
    this.group.add(this.radarBar);

    const radome = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), whiteMat);
    radome.position.set(0.85, 4.42, 5.55);
    this.group.add(radome);

    // Aft Funnel
    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.36, 1.15, 14), redMat);
    funnel.position.set(0, 3.45, 6.85);
    funnel.castShadow = true;
    this.group.add(funnel);

    // 5. Wing Sail Pedestal & Pivot on mid-fore deck
    const pedPos = new THREE.Vector3(0, 1.96, -1.6);
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.34, 0.42, 0.36, 20),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.5 })
    );
    pedestal.position.copy(pedPos).add(new THREE.Vector3(0, 0.18, 0));
    pedestal.castShadow = true;
    this.group.add(pedestal);

    this.sailPivot.position.copy(pedPos).add(new THREE.Vector3(0, 0.36, 0));
    this.group.add(this.sailPivot);
    this.mastTopY = 2.32;
  }

  _buildBowSpray() {
    // Natural bow splash particles (no flat translucent wake triangle)
    const count = 64;
    const pos = new Float32Array(count * 3);
    this.sprayVel = [];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 1.4;
      pos[i * 3 + 1] = 0.2 + Math.random() * 0.9;
      pos[i * 3 + 2] = -8.2 + Math.random() * 1.4;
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
    const hStern = getWaveHeight(0, 7.6, elapsed);
    const hPort = getWaveHeight(-1.7, 0, elapsed);
    const hStbd = getWaveHeight(1.7, 0, elapsed);

    const targetHeave = (hBow + hStern + hPort + hStbd) * 0.25;
    const targetPitch = Math.atan2(hBow - hStern, 15.4);
    const targetRoll = Math.atan2(hPort - hStbd, 3.4) - windHeel - rudder * shipSpeed * 0.004;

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
        arr[i * 3 + 2] = -8.25;
      } else {
        arr[i * 3] += p.vx * safeDt;
        arr[i * 3 + 1] += (p.vy - 4.8 * p.life) * safeDt;
        arr[i * 3 + 2] += p.vz * sprayRate * safeDt;
      }
    }
    this.bowSpray.geometry.attributes.position.needsUpdate = true;
  }
}
