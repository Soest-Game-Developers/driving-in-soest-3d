// AI traffic.
//
// Every car is a real Vehicle, so it collides with the player and with other
// cars. On top of the lane graph this adds the three things that make traffic
// read as traffic rather than as moving boxes:
//
//  - car following with a time headway, so cars keep a sensible gap instead of
//    snapping to a stop;
//  - right of way at junctions: of two cars whose paths cross, the one nearer
//    the crossing goes first and the other waits before it;
//  - density around the player: cars far away are recycled onto streets near
//    the player, so the town never looks abandoned.

import * as THREE from 'three';
import { Vehicle } from '../vehicles/vehicle.js';
import { TRAFFIC_COLORS } from '../world/data.js';
import { TEX } from '../world/textures.js';
import { clamp, pick, rand } from '../core/util.js';
import { projectOnEdge } from '../world/network.js';

const TYPE_IDS = ['compact', 'estate', 'compact', 'estate', 'van', 'sport', 'classic', 'compact', 'estate'];

const laneOffset = (width) => Math.max(1.25, (width * 0.5 - 2.6) * 0.55);

/** The speed a street is driven at, in metres per second. */
function limitFor(edge) {
  if (edge.width > 15) return 22; // the A28
  if (edge.width >= 9.5) return 15;
  if (edge.width >= 8) return 12.5;
  return 10;
}

/**
 * Where a car in this lane actually sits. Dutch traffic keeps right, so the
 * lane is offset to the right of the direction of travel — and the right-hand
 * side flips when the direction flips. (The old code multiplied the direction
 * into the offset twice, which cancelled out, so both directions drove on the
 * same side of the road and met head-on.)
 *
 * `extra` shifts the car further right, for pulling round something parked.
 */
export function laneSpot(edge, s, dir, extra = 0, out = {}) {
  const off = laneOffset(edge.width) + extra;
  const fx = edge.dx * dir;
  const fz = edge.dz * dir;
  // right of travel: (-fz, fx)
  out.x = edge.ax + edge.dx * s - fz * off;
  out.z = edge.az + edge.dz * s + fx * off;
  out.heading = Math.atan2(fx, fz);
  return out;
}

export class TrafficSystem {
  constructor(scene, network, collision, count = 38) {
    this.scene = scene;
    this.network = network;
    this.collision = collision;
    this.cars = [];
    this.night = 0;
    this.nextId = 1;
    this.targetNear = 18;
    this.edges = network.edges.filter((e) => e.len > 28);
    /** node id -> cars approaching it this frame */
    this.approaches = new Map();
    for (let i = 0; i < count; i++) this.spawn();
  }

  /** 0 = broad daylight, 1 = the middle of the night. */
  setNight(night) {
    this.night = night || 0;
  }

  /** Is this point clear of every car we already have? */
  spotFree(x, z, gapSq = 200) {
    for (const c of this.cars) {
      const dx = c.vehicle.x - x;
      const dz = c.vehicle.z - z;
      if (dx * dx + dz * dz < gapSq) return false;
    }
    return true;
  }

  freeSpot() {
    for (let tries = 0; tries < 30; tries++) {
      const edge = pick(this.edges);
      if (!edge) return null;
      const s = rand(6, Math.max(7, edge.len - 6));
      const p = laneSpot(edge, s, 1);
      if (!this.spotFree(p.x, p.z)) continue;
      return { edge, s };
    }
    return null;
  }

  spawn() {
    const spot = this.freeSpot();
    if (!spot) return null;
    const { edge, s } = spot;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const place = laneSpot(edge, s, dir);
    const vehicle = new Vehicle({
      type: pick(TYPE_IDS),
      color: pick(TRAFFIC_COLORS),
      x: place.x,
      z: place.z,
      heading: place.heading,
      liveWheels: false
    });
    this.scene.add(vehicle.group);

    const car = {
      id: this.nextId++,
      vehicle,
      edge,
      s,
      dir,
      side: 0,
      blocked: 0,
      stuck: 0,
      yieldTimer: 0,
      yieldTo: null,
      next: null,
      speedLimit: limitFor(edge),
      // a bit of personality: some drivers are brisker than others
      temper: rand(0.88, 1.06)
    };
    vehicle.speedLimit = car.speedLimit;
    this.chooseNext(car);
    this.cars.push(car);
    return car;
  }

  chooseNext(car) {
    const net = this.network;
    const edge = car.edge;
    const node = net.nodes[car.dir > 0 ? edge.b : edge.a];
    const options = [];
    for (const id of node.edges) {
      const e = net.edges[id];
      if (!e || e.id === edge.id) continue;
      const rid = node.id === e.a ? 1 : -1;
      const dot = e.dx * rid * edge.dx * car.dir + e.dz * rid * edge.dz * car.dir;
      options.push({ edge: e, dir: rid, dot });
    }
    if (!options.length) {
      car.next = { edge, dir: -car.dir };
      return;
    }
    options.sort((a, b) => b.dot - a.dot);
    // mostly carry straight on, sometimes take any other turning
    car.next = options[0].dot > 0.72 && Math.random() < 0.66 ? options[0] : pick(options);
  }

  /** The direction a car will be travelling once it leaves the junction. */
  exitHeading(car) {
    const n = car.next || { edge: car.edge, dir: car.dir };
    return { x: n.edge.dx * n.dir, z: n.edge.dz * n.dir };
  }

  /**
   * Would these two cars' paths cross at the junction? Same-direction traffic
   * (one following the other through) never conflicts, and neither do cars
   * leaving on exactly opposite headings — they pass on their own sides.
   */
  crosses(a, b) {
    const ea = this.exitHeading(a);
    const eb = this.exitHeading(b);
    const dot = ea.x * eb.x + ea.z * eb.z;
    return dot > -0.85 && dot < 0.75;
  }

  /** Is another car heading towards this one, within `range` metres ahead? */
  oncomingNear(car, range) {
    const v = car.vehicle;
    for (const other of this.cars) {
      if (other === car) continue;
      const ov = other.vehicle;
      const dx = ov.x - v.x;
      const dz = ov.z - v.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > range * range || d2 < 1e-4) continue;
      const d = Math.sqrt(d2);
      const ahead = (dx * v.forwardX + dz * v.forwardZ) / d;
      const facing = ov.forwardX * v.forwardX + ov.forwardZ * v.forwardZ;
      if (ahead > 0.2 && facing < -0.4) return true;
    }
    return false;
  }

  /** Distance left before a car reaches the junction at the end of its edge. */
  distanceToNode(car) {
    return car.dir > 0 ? car.edge.len - car.s : car.s;
  }

  /**
   * Work out who has to give way this frame. The car nearest the junction keeps
   * going; crossing traffic behind it waits before the crossing. Ties are
   * broken by id so two cars can never wait for each other forever.
   */
  assignRightOfWay() {
    this.approaches.clear();
    for (const car of this.cars) {
      car.yieldTo = null;
      const d = this.distanceToNode(car);
      if (d > 26) continue;
      const node = this.network.nodes[car.dir > 0 ? car.edge.b : car.edge.a];
      if (!node) continue;
      let list = this.approaches.get(node.id);
      if (!list) {
        list = [];
        this.approaches.set(node.id, list);
      }
      list.push(car);
    }

    for (const list of this.approaches.values()) {
      if (list.length < 2) continue;
      for (const car of list) {
        const a = this.distanceToNode(car);
        for (const other of list) {
          if (other === car) continue;
          if (!this.crosses(car, other)) continue;
          const b = this.distanceToNode(other);
          const otherFirst = b < a - 0.4 || (Math.abs(b - a) <= 0.4 && other.id < car.id);
          if (otherFirst) {
            car.yieldTo = other;
            break;
          }
        }
      }
    }
  }

  update(dt, playerVehicle) {
    this.assignRightOfWay();

    for (const car of this.cars) {
      const v = car.vehicle;
      const edge = car.edge;

      // --- look ahead for the car in front ------------------------------
      const lane = laneOffset(edge.width);
      // where we are aiming sideways: our lane, plus the swerve if we are
      // pulling round something
      const aimLat = lane + car.side * 2.6;
      let gap = 999;
      const blocks = (ox, oz) => {
        const dx = ox - v.x;
        const dz = oz - v.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 1600) return false;
        const d = Math.sqrt(d2);
        const dot = (dx * v.forwardX + dz * v.forwardZ) / (d || 1);
        if (dot <= 0.72) return false;
        // sideways offset of the other car from the lane we are steering for
        const lateral = dx * -v.forwardZ + dz * v.forwardX;
        if (Math.abs(lateral - aimLat) > 1.7) return false;
        if (d < gap) gap = d;
        return true;
      };
      for (const other of this.cars) {
        if (other === car) continue;
        blocks(other.vehicle.x, other.vehicle.z);
      }
      if (playerVehicle) blocks(playerVehicle.x, playerVehicle.z);

      // A car sitting in the lane — usually the player — is driven around after
      // a moment, instead of queueing behind it until the stuck timer teleports
      // the traffic away.
      if (gap < 16 && Math.abs(v.vLong) < 1.3) car.blocked += dt;
      else car.blocked = Math.max(0, car.blocked - dt * 3);
      if (car.blocked > 1.1 && !car.side) {
        // only pull round if nothing is coming the other way, otherwise wait
        if (!this.oncomingNear(car, 38)) car.side = Math.random() < 0.55 ? 1 : -1;
        else car.blocked = 1.2;
      }
      if (!car.blocked) car.side = 0;

      // --- steering: chase a point down the lane -------------------------
      const look = 8 + Math.abs(v.vLong) * 0.6;
      const lookS = clamp(car.s + car.dir * look, 0, edge.len);
      const aim = laneSpot(edge, lookS, car.dir, car.side * 2.6);
      let err = Math.atan2(aim.x - v.x, aim.z - v.z) - v.heading;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      const steer = clamp(err * 2.6, -1, 1);

      // --- speed: street limit, the corner ahead, the car ahead ----------
      let target = car.speedLimit * car.temper;

      const toEnd = this.distanceToNode(car);
      if (car.next && car.next.edge && toEnd < 34) {
        const ne = car.next.edge;
        const dot = ne.dx * car.next.dir * (edge.dx * car.dir) +
          ne.dz * car.next.dir * (edge.dz * car.dir);
        const sharp = 0.4 + 0.6 * clamp((dot + 1) * 0.5, 0, 1);
        const near = 1 - clamp(toEnd / 34, 0, 1);
        target *= 1 - (1 - sharp) * near;
      }

      // keep a gap to whatever is in front: a centre-to-centre distance of
      // about 9.5 m is bumper to bumper for two 4.5 m cars, so stopping
      // closer than that drove into the back of the car ahead
      if (gap < 45) {
        const safe = Math.max(0, (gap - 9.5) / 1.1);
        target = Math.min(target, safe);
      }

      // give way at the junction: brake to a stop just before the crossing
      if (car.yieldTo) {
        car.yieldTimer += dt;
        const other = car.yieldTo;
        const stillComing = other && this.distanceToNode(other) < 30 && other.vehicle.speed > 0.4;
        if (car.yieldTimer > 7 || !stillComing) {
          car.yieldTo = null;
          car.yieldTimer = 0;
        } else {
          const stopAt = Math.max(0, toEnd - 5);
          target = Math.min(target, Math.sqrt(Math.max(0, 2 * 3.6 * stopAt)));
        }
      } else {
        car.yieldTimer = 0;
      }

      let throttle = 0;
      let brake = 0;
      if (v.vLong < target - 0.5) throttle = clamp((target - v.vLong) * 0.5, 0.16, 1);
      else if (v.vLong > target + 0.7) brake = clamp((v.vLong - target) * 0.34, 0.1, 1);

      v.update(dt, { throttle, brake, steer, handbrake: false }, this.collision);
      v.setHeadlights(this.night > 0.42, clamp(this.night * 1.4, 0, 1));

      car.s += car.dir * Math.abs(v.vLong) * dt * 0.95;
      if (car.s > edge.len) car.s = edge.len;
      if (car.s < 0) car.s = 0;
      if ((car.dir > 0 && car.s >= edge.len - 0.5) || (car.dir < 0 && car.s <= 0.5)) {
        this.advance(car);
      }

      if (v.speed < 0.5) {
        car.stuck += dt;
        // waiting at a junction is not being stuck, so it gets longer
        const limit = car.side ? 16 : car.yieldTo ? 12 : 8;
        if (car.stuck > limit) {
          car.stuck = 0;
          car.blocked = 0;
          car.side = 0;
          car.yieldTo = null;
          this.respawn(car);
        }
      } else {
        car.stuck = 0;
      }
    }
  }

  advance(car) {
    const next = car.next || { edge: car.edge, dir: -car.dir };
    car.edge = next.edge;
    car.dir = next.dir;
    // start just inside the new edge, so the car clears the junction
    car.s = next.dir > 0 ? 2.2 : next.edge.len - 2.2;
    car.side = 0;
    car.blocked = 0;
    car.yieldTo = null;
    car.yieldTimer = 0;
    car.speedLimit = limitFor(next.edge);
    car.vehicle.speedLimit = car.speedLimit;
    this.chooseNext(car);
  }

  respawn(car) {
    const spot = this.freeSpot();
    if (!spot) return;
    car.edge = spot.edge;
    car.s = spot.s;
    car.dir = Math.random() < 0.5 ? 1 : -1;
    car.stuck = 0;
    car.side = 0;
    car.blocked = 0;
    car.yieldTo = null;
    car.yieldTimer = 0;
    car.speedLimit = limitFor(spot.edge);
    car.vehicle.speedLimit = car.speedLimit;
    const place = laneSpot(spot.edge, spot.s, car.dir);
    car.vehicle.setPose(place.x, place.z, place.heading);
    this.chooseNext(car);
  }

  /**
   * Put a car on the street the player is looking down, a set distance ahead.
   *
   * Picking a random street within a ring rarely lands on the player's own
   * road (it is a thin strip inside a large annulus), which is why the lane
   * ahead stayed empty however many cars were recycled. This places them on
   * the road in front of the player by construction.
   *
   * `dirMode`: -1 puts oncoming traffic there, 1 traffic going the player's
   * way, 0 either. Returns false if that street offers no room.
   */
  respawnAheadOf(car, px, pz, heading, dirMode = 0, minD = 70, maxD = 150) {
    const near = this.network.nearestEdge(px, pz);
    const e = near && near.edge;
    if (!e || near.dist > 30 || e.len < 40) return false;
    const proj = projectOnEdge(e, px, pz);
    const s0 = proj.t * e.len;
    const along = e.dx * Math.sin(heading) + e.dz * Math.cos(heading);
    const fwd = along >= 0 ? 1 : -1;
    const d = rand(minD, maxD);
    const s = s0 + fwd * d;
    if (s < 8 || s > e.len - 8) return false;
    const dir = dirMode === 0 ? (Math.random() < 0.5 ? 1 : -1) : dirMode > 0 ? fwd : -fwd;
    const place = laneSpot(e, s, dir);
    if (!this.spotFree(place.x, place.z, 190)) return false;
    car.edge = e;
    car.s = s;
    car.dir = dir;
    car.stuck = 0;
    car.side = 0;
    car.blocked = 0;
    car.yieldTo = null;
    car.yieldTimer = 0;
    car.speedLimit = limitFor(e);
    car.vehicle.speedLimit = car.speedLimit;
    car.vehicle.setPose(place.x, place.z, place.heading);
    this.chooseNext(car);
    return true;
  }

  /**
   * Recycle a car onto a street near the player.
   *
   * `face` picks the travel direction: -1 for oncoming traffic, 1 for traffic
   * going the player's way, 0 for either. A spot inside the player's forward
   * cone is skipped, so cars do not pop into existence in plain view.
   */
  respawnNearby(car, px, pz, minD = 80, maxD = 230, face = 0, heading = null) {
    const fx = heading == null ? 0 : Math.sin(heading);
    const fz = heading == null ? 0 : Math.cos(heading);
    for (let tries = 0; tries < 40; tries++) {
      const edge = pick(this.edges);
      if (!edge) return false;
      if (edge.len < 40) continue;
      const s = rand(10, Math.max(11, edge.len - 10));
      let dir = Math.random() < 0.5 ? 1 : -1;
      if (face !== 0 && heading != null) {
        // does this edge, driven this way, go the player's way?
        dir = edge.dx * fx + edge.dz * fz >= 0 ? 1 : -1;
        if (face < 0) dir = -dir;
      }
      const place = laneSpot(edge, s, dir);
      const d = Math.hypot(place.x - px, place.z - pz);
      if (d < minD || d > maxD) continue;
      if (heading != null && d < 120) {
        // a car must never materialise just in front of the player
        const ax = (place.x - px) / d;
        const az = (place.z - pz) / d;
        if (ax * fx + az * fz > 0.8) continue;
      }
      if (!this.spotFree(place.x, place.z, 260)) continue;
      car.edge = edge;
      car.s = s;
      car.dir = dir;
      car.stuck = 0;
      car.side = 0;
      car.blocked = 0;
      car.yieldTo = null;
      car.yieldTimer = 0;
      car.speedLimit = limitFor(edge);
      car.vehicle.speedLimit = car.speedLimit;
      car.vehicle.setPose(place.x, place.z, place.heading);
      this.chooseNext(car);
      return true;
    }
    return false;
  }

  /**
   * Keep the streets around the player busy: recycle anything too far away, top
   * up the number of cars within sight, and make sure there is traffic coming
   * towards the player as well as going the same way. A street where every car
   * drives off in the same direction reads as a conveyor belt, not a road.
   */
  maintain(px, pz, heading) {
    const fx = heading == null ? 0 : Math.sin(heading);
    const fz = heading == null ? 0 : Math.cos(heading);
    let near = 0;
    let oncoming = 0;
    let same = 0;
    let farthest = null;
    let farD = 0;
    let nearestSame = null;
    let nearestSameD = Infinity;

    for (const car of this.cars) {
      const d = Math.hypot(car.vehicle.x - px, car.vehicle.z - pz);
      if (d < 320) near++;
      if (d > farD) {
        farD = d;
        farthest = car;
      }
      if (d < 240 && heading != null) {
        const towards = car.vehicle.forwardX * fx + car.vehicle.forwardZ * fz;
        if (towards < -0.5) oncoming++;
        else if (towards > 0.5) {
          same++;
          if (d < nearestSameD) {
            nearestSameD = d;
            nearestSame = car;
          }
        }
      }
      if (d > 340) this.respawnNearby(car, px, pz, 80, 230, 0, heading);
    }

    if (near < this.targetNear && farthest && farD > 300) {
      this.respawnNearby(farthest, px, pz, 80, 230, 0, heading);
    }
    if (heading == null) return;

    let ahead = 0;
    for (const car of this.cars) {
      const dx = car.vehicle.x - px;
      const dz = car.vehicle.z - pz;
      const d = Math.hypot(dx, dz);
      if (d > 230 || d < 1) continue;
      if ((dx * fx + dz * fz) / d > 0.25) ahead++;
    }

    // the road the player is looking down should never be bare
    if (ahead < 3 && farthest && farD > 200) {
      if (!this.respawnAheadOf(farthest, px, pz, heading, ahead % 2 === 0 ? 1 : -1)) {
        this.respawnAheadOf(farthest, px, pz, heading, 0, 60, 170);
      }
      return;
    }

    // one of each direction within sight, swapped in from far away
    if (oncoming < 2 && farthest && farD > 220) {
      this.respawnNearby(farthest, px, pz, 90, 230, -1, heading);
    }
    if (same < 1 && nearestSame) {
      // the traffic ahead is all coming towards the player: turn one round
      this.respawnNearby(nearestSame, px, pz, 90, 230, 1, heading);
    }
  }

  /**
   * Fill the streets around a point, for the start of a session: half the cars
   * coming towards the player and half going their way.
   */
  populate(px, pz, want = 16, heading = null) {
    let near = 0;
    for (const car of this.cars) {
      if (Math.hypot(car.vehicle.x - px, car.vehicle.z - pz) < 320) near++;
    }
    let face = -1;
    for (const car of this.cars) {
      if (near >= want) break;
      if (Math.hypot(car.vehicle.x - px, car.vehicle.z - pz) < 300) continue;
      // first put cars on the street ahead, then anywhere nearby
      let placed = this.respawnAheadOf(car, px, pz, heading, face, 45, 190);
      if (!placed) placed = this.respawnNearby(car, px, pz, 70, 250, face, heading);
      if (placed) {
        near++;
        face = -face;
      }
    }
  }

  /** Push any car that spawned on top of the player somewhere else. */
  clearAround(x, z, r) {
    for (const car of this.cars) {
      if (Math.hypot(car.vehicle.x - x, car.vehicle.z - z) < r) {
        for (let tries = 0; tries < 8; tries++) {
          this.respawnNearby(car, x, z, r + 20, 320);
          if (Math.hypot(car.vehicle.x - x, car.vehicle.z - z) > r) break;
        }
      }
    }
  }

  vehicles() {
    return this.cars.map((c) => c.vehicle);
  }
}

/** Cars parked along the kerbs: they add life and they mark the parking bays. */
export function spawnParkedCars(scene, network, collision, count = 150) {
  const out = [];
  const edges = network.edges.filter((e) => e.len > 30 && e.width < 15);
  const types = ['compact', 'estate', 'van', 'classic', 'compact', 'estate', 'sport'];
  void collision;
  for (let i = 0; i < count; i++) {
    const edge = pick(edges);
    if (!edge) continue;
    const side = Math.random() < 0.5 ? 1 : -1;
    const s = rand(6, Math.max(7, edge.len - 6));
    const off = (edge.width * 0.5 - 0.95) * side;
    const x = edge.ax + edge.dx * s + edge.dz * off;
    const z = edge.az + edge.dz * s - edge.dx * off;
    const heading = Math.atan2(edge.dx * side, edge.dz * side);
    let blocked = false;
    for (const other of out) {
      if (Math.hypot(other.x - x, other.z - z) < 6.5) { blocked = true; break; }
    }
    if (blocked) continue;
    const v = new Vehicle({
      type: pick(types),
      color: pick(TRAFFIC_COLORS),
      x,
      z,
      heading,
      liveWheels: false,
      noShadow: true,
      lights: false
    });
    scene.add(v.group);
    out.push(v);
  }

  // one instanced blob under every parked car: 150 individual shadows would
  // be 150 draw calls, this is one, and the cars stop looking pasted on
  if (out.length) {
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: TEX.blob(),
      transparent: true,
      opacity: 0.8,
      depthWrite: false
    });
    const mesh = new THREE.InstancedMesh(geo, mat, out.length);
    mesh.frustumCulled = false;
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < out.length; i++) {
      const v = out[i];
      q.setFromAxisAngle(up, v.heading);
      p.set(v.x, 0.115, v.z);
      sc.set(v.profile.w * 1.42, 1, v.profile.l * 1.02);
      m.compose(p, q, sc);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    scene.add(mesh);
  }
  return out;
}
