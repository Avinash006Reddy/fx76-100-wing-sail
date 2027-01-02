import * as THREE from "three";

const PI = Math.PI;
const G = 9.81;

/**
 * Creates a CPU-side Gerstner wave height sampler synchronized with oceanShaders.js
 * so the deck's 4-point buoyancy solver rides the exact GPU wave surface.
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
 * Clean Straight-Deck Vessel Platform with 4-point Gerstner buoyancy,
 * spring-damper inertia smoothing, Kelvin wake, and bow spray.
 */
export class Ship {
  constructor() {
    this.group = new THREE.Group();
    this.sailPivot = new THREE.Group();
    this.mastTopY = 1.95;

    this.heave = 0;
    this.heaveVel = 0;
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.rollVel = 0;

    this._buildStraightDeck();
    this._buildWakeAndSpray();
  }

  _buildStraightDeck() {
    const deckLen = 15.0;
    const deckWidth = 3.6;

    // Lower anti-fouling red hull (straight rectangular barge/deck hull)
    const lowerHull = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth, 0.85, deckLen),
      new THREE.MeshStandardMaterial({ color: 0x991b1b, roughness: 0.6, metalness: 0.12 })
    );
    lowerHull.position.y = -0.02;
    this.group.add(lowerHull);

    // White waterline boot-top stripe
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth + 0.04, 0.09, deckLen + 0.04),
      new THREE.MeshStandardMaterial({ color: 0xf1f5f9, roughness: 0.5 })
    );
    stripe.position.y = 0.43;
    this.group.add(stripe);

    // Dark steel upper hull freeboard
    const upperHull = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth, 0.98, deckLen),
      new THREE.MeshStandardMaterial({ color: 0x1e293b, roughness: 0.48, metalness: 0.25 })
    );
    upperHull.position.y = 0.96;
    upperHull.castShadow = true;
    upperHull.receiveShadow = true;
    this.group.add(upperHull);

    // Clean straight flat weather deck
    const deckTop = new THREE.Mesh(
      new THREE.BoxGeometry(deckWidth - 0.16, 0.08, deckLen - 0.16),
      new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.68, metalness: 0.12 })
    );
    deckTop.position.y = 1.48;
    deckTop.receiveShadow = true;
    this.group.add(deckTop);

    // Subtle bow direction chevron marker on the straight deck
    const bowMarker = new THREE.Mesh(
      new THREE.ConeGeometry(0.42, 0.95, 3),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.45 })
    );
    bowMarker.rotation.x = -PI / 2;
    bowMarker.scale.set(1, 1, 0.08);
    bowMarker.position.set(0, 1.54, -deckLen * 0.40);
    this.group.add(bowMarker);

    // Wing Sail Pedestal & Pivot centered on deck
    const pedPos = new THREE.Vector3(0, 1.52, -1.2);
    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.36, 0.44, 0.44, 24),
      new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.35, metalness: 0.5 })
    );
    pedestal.position.copy(pedPos).add(new THREE.Vector3(0, 0.22, 0));
    pedestal.castShadow = true;
    this.group.add(pedestal);

    this.sailPivot.position.copy(pedPos).add(new THREE.Vector3(0, 0.44, 0));
    this.group.add(this.sailPivot);
    this.mastTopY = 1.96;
  }

  _buildWakeAndSpray() {
    const wakeShape = new THREE.Shape();
    wakeShape.moveTo(-1.1, 7.5);
    wakeShape.lineTo(-3.4, 20.0);
    wakeShape.lineTo(3.4, 20.0);
    wakeShape.lineTo(1.1, 7.5);
    wakeShape.closePath();
    const wakeGeo = new THREE.ShapeGeometry(wakeShape);
    wakeGeo.rotateX(PI / 2);
    this.wakeMat = new THREE.MeshBasicMaterial({
      color: 0xe0f2fe,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    this.wakeMesh = new THREE.Mesh(wakeGeo, this.wakeMat);
    this.wakeMesh.position.y = 0.06;
    this.group.add(this.wakeMesh);

    const count = 42;
    const pos = new Float32Array(count * 3);
    this.sprayVel = [];
    for (let i = 0; i < count; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 2.4;
      pos[i * 3 + 1] = 0.2 + Math.random() * 0.6;
      pos[i * 3 + 2] = -7.5 + Math.random() * 1.2;
      this.sprayVel.push({
        vx: (Math.random() - 0.5) * 1.5,
        vy: 1.0 + Math.random() * 1.8,
        vz: 1.4 + Math.random() * 2.2,
        life: Math.random()
      });
    }
    const sprayGeo = new THREE.BufferGeometry();
    sprayGeo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const sprayMat = new THREE.PointsMaterial({
      color: 0xf1f5f9,
      size: 0.24,
      transparent: true,
      opacity: 0.5,
      depthWrite: false
    });
    this.bowSpray = new THREE.Points(sprayGeo, sprayMat);
    this.group.add(this.bowSpray);
  }

  update(dt, elapsed, getWaveHeight, { shipSpeed = 6, windHeel = 0, rudder = 0 } = {}) {
    const safeDt = Math.min(dt, 0.05);

    const hBow = getWaveHeight(0, -7.0, elapsed);
    const hStern = getWaveHeight(0, 7.0, elapsed);
    const hPort = getWaveHeight(-1.8, 0, elapsed);
    const hStbd = getWaveHeight(1.8, 0, elapsed);

    const targetHeave = (hBow + hStern + hPort + hStbd) * 0.25;
    const targetPitch = Math.atan2(hBow - hStern, 14.0);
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

    this.wakeMat.opacity = Math.min(0.36, 0.08 + shipSpeed * 0.018);

    const arr = this.bowSpray.geometry.attributes.position.array;
    const sprayRate = Math.min(1.5, 0.35 + shipSpeed * 0.09);
    for (let i = 0; i < this.sprayVel.length; i++) {
      const p = this.sprayVel[i];
      p.life += safeDt * (0.9 + sprayRate * 0.4);
      if (p.life >= 1) {
        p.life = 0;
        arr[i * 3] = (Math.random() - 0.5) * 2.2;
        arr[i * 3 + 1] = 0.2;
        arr[i * 3 + 2] = -7.5;
      } else {
        arr[i * 3] += p.vx * safeDt;
        arr[i * 3 + 1] += (p.vy - 4.5 * p.life) * safeDt;
        arr[i * 3 + 2] += p.vz * sprayRate * safeDt;
      }
    }
    this.bowSpray.geometry.attributes.position.needsUpdate = true;
  }
}
