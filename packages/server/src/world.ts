/**
 * Authoritative Rapier physics world: the enclosed padel court (floor, the
 * regulation glass-and-mesh cage from `CAGE`, centre net) plus the dynamic
 * ball. Colliders are tagged by kind (cage panels by material) and ball contacts
 * are surfaced each step so the match engine can adjudicate points (which
 * surface the ball hit, in what order).
 *
 * Players are NOT physics bodies — hits are resolved by proximity in the match
 * engine, so the ball never gets pushed around incidentally.
 */
import RAPIER from "@dimforge/rapier3d-compat";
import {
  BALL,
  CAGE,
  COURT,
  FLOOR,
  GLASS,
  GRAVITY,
  MESH,
  TICK_DT,
  netHeightAt,
  sideX,
  surfaceAt,
  type BallMotion,
  type Vec3,
} from "@padel/shared";

/** How many straight slices approximate the net's sagging top (≤ 1 mm from the curve). */
const NET_SLICES = 10;

export interface BallState {
  pos: Vec3;
  vel: Vec3;
}

/** What the ball touched: the floor, the net, or a cage panel by its material. */
export type ContactKind = "floor" | "glass" | "mesh" | "net";

export interface Contact {
  kind: ContactKind;
  pos: Vec3;
  speed: number;
}

/** How far (m) the ground reaches beyond the cage. */
const OUTSIDE_M = 60;

const NO_SPIN: Vec3 = { x: 0, y: 0, z: 0 };
const isWall = (c: Contact) => c.kind === "glass" || c.kind === "mesh";

/**
 * Keep at most one wall contact per step. A ball striking a seam between two panels touches
 * both in the same step; it counts once, as the panel `surfaceAt` finds at the ball.
 */
function oneWallContact(contacts: Contact[]): Contact[] {
  const walls = contacts.filter(isWall);
  if (walls.length <= 1) return contacts;
  const p = walls[0]!.pos;
  const material = surfaceAt(p.x, p.y, p.z);
  const keep = walls.find((c) => c.kind === material) ?? walls[0]!;
  return contacts.filter((c) => !isWall(c) || c === keep);
}

export class PhysicsWorld {
  private constructor(
    readonly world: RAPIER.World,
    private ball: RAPIER.RigidBody,
    private ballColliderHandle: number,
    private eventQueue: RAPIER.EventQueue,
    private kinds: Map<number, ContactKind>,
  ) {}

  static async create(): Promise<PhysicsWorld> {
    await RAPIER.init();
    const world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 });
    world.timestep = TICK_DT;

    const halfW = COURT.width / 2;
    const halfL = COURT.length / 2;
    const t = 0.1;
    const kinds = new Map<number, ContactKind>();

    const fixed = (x: number, y: number, z: number) =>
      world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z));
    const add = (
      desc: RAPIER.ColliderDesc,
      body: RAPIER.RigidBody,
      kind: ContactKind,
    ) => {
      const c = world.createCollider(desc, body);
      kinds.set(c.handle, kind);
    };

    add(
      RAPIER.ColliderDesc.cuboid(halfW, t, halfL).setRestitution(FLOOR.restitution).setFriction(FLOOR.friction),
      fixed(0, -t, 0),
      "floor",
    );

    // Around the cage, for a ball that has left it. Not a kind of its own: the point is over by then.
    // Its slabs stay clear of the court's floor, so no ball in play ever meets a seam.
    for (const s of [-1, 1]) {
      const land = (desc: RAPIER.ColliderDesc, body: RAPIER.RigidBody) =>
        world.createCollider(desc.setRestitution(FLOOR.restitution).setFriction(FLOOR.friction), body);
      land(RAPIER.ColliderDesc.cuboid(OUTSIDE_M, t, OUTSIDE_M / 2), fixed(0, -t, s * (halfL + 3 * t + OUTSIDE_M / 2)));
      land(RAPIER.ColliderDesc.cuboid(OUTSIDE_M / 2, t, halfL + 3 * t), fixed(s * (halfW + 3 * t + OUTSIDE_M / 2), -t, 0));
    }

    // The cage: one slab per panel, open above the panels. Each slab sits just outside the
    // court, so its inner face is exactly on the court's edge (where the client draws it).
    for (const seg of CAGE) {
      const halfH = (seg.y1 - seg.y0) / 2;
      const midY = (seg.y0 + seg.y1) / 2;
      const surface = seg.material === "glass" ? GLASS : MESH;
      const desc =
        seg.side === "back"
          ? RAPIER.ColliderDesc.cuboid((seg.x1 - seg.x0) / 2, halfH, t)
          : RAPIER.ColliderDesc.cuboid(t, halfH, (seg.z1 - seg.z0) / 2);
      desc.setRestitution(surface.restitution).setFriction(surface.friction);
      const body =
        seg.side === "back"
          ? fixed((seg.x0 + seg.x1) / 2, midY, seg.end * (halfL + t))
          : fixed(sideX(seg.side) * (1 + t / halfW), midY, (seg.z0 + seg.z1) / 2);
      add(desc, body, seg.material);
    }

    // The net: wall to wall, its top following the sag (netHeightAt) as a chain of thin
    // convex slices that share their edges, so there is no gap or step between them.
    const netHalfT = 0.03;
    const netBody = fixed(0, 0, 0);
    for (let i = 0; i < NET_SLICES; i++) {
      const xa = -halfW + (COURT.width * i) / NET_SLICES;
      const xb = -halfW + (COURT.width * (i + 1)) / NET_SLICES;
      const pts: number[] = [];
      for (const x of [xa, xb]) {
        for (const z of [-netHalfT, netHalfT]) pts.push(x, 0, z, x, netHeightAt(x), z);
      }
      const desc = RAPIER.ColliderDesc.convexHull(new Float32Array(pts));
      if (!desc) throw new Error("world: net slice hull failed");
      add(desc.setRestitution(0.3), netBody, "net");
    }

    const ballBody = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, 3, 0)
        .setLinearDamping(BALL.linearDamping)
        .setCcdEnabled(true),
    );
    const ballCollider = world.createCollider(
      RAPIER.ColliderDesc.ball(BALL.radius)
        .setRestitution(BALL.restitution)
        .setFriction(BALL.friction)
        .setDensity(2)
        .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS),
      ballBody,
    );

    return new PhysicsWorld(
      world,
      ballBody,
      ballCollider.handle,
      new RAPIER.EventQueue(true),
      kinds,
    );
  }

  /**
   * Step the simulation and return the surfaces the ball started touching, with the
   * ball's position after the step and its speed going into the contact.
   */
  step(): Contact[] {
    const v = this.ball.linvel();
    const speed = Math.hypot(v.x, v.y, v.z);
    this.world.step(this.eventQueue);
    const contacts: Contact[] = [];
    this.eventQueue.drainCollisionEvents((h1, h2, started) => {
      if (!started) return;
      const other =
        h1 === this.ballColliderHandle
          ? h2
          : h2 === this.ballColliderHandle
            ? h1
            : null;
      if (other === null) return;
      const kind = this.kinds.get(other);
      if (kind) contacts.push({ kind, pos: this.ballPosition(), speed });
    });
    return oneWallContact(contacts);
  }

  ballState(): BallState {
    const p = this.ball.translation();
    const v = this.ball.linvel();
    return {
      pos: { x: p.x, y: p.y, z: p.z },
      vel: { x: v.x, y: v.y, z: v.z },
    };
  }

  ballPosition(): Vec3 {
    const p = this.ball.translation();
    return { x: p.x, y: p.y, z: p.z };
  }

  /** The ball's full motion, for a forecast. */
  ballMotion(): BallMotion {
    const w = this.ball.angvel();
    return { ...this.ballState(), spin: { x: w.x, y: w.y, z: w.z }, bounce: this.ball.collider(0).restitution() };
  }

  ballSpeed(): number {
    const v = this.ball.linvel();
    return Math.hypot(v.x, v.y, v.z);
  }

  /** Teleport the ball with a given velocity (tests and dev tools). */
  placeBall(pos: Vec3, vel: Vec3): void {
    this.ball.setTranslation(pos, true);
    this.strikeBall(vel);
  }

  /** Strike the ball where it is: a swing sets its velocity, its spin and how it will bounce, whatever it had. */
  strikeBall(vel: Vec3, spin: Vec3 = NO_SPIN, bounce: number = BALL.restitution): void {
    this.ball.setLinvel(vel, true);
    this.ball.setAngvel(spin, true);
    this.ball.collider(0).setRestitution(bounce);
  }

  /** Freeze the ball at a position (serve setup / between points). */
  holdBall(pos: Vec3): void {
    this.placeBall(pos, { x: 0, y: 0, z: 0 });
  }
}
