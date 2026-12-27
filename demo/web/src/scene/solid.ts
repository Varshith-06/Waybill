import { BufferAttribute, BufferGeometry, IcosahedronGeometry, Vector3 } from "three";

const NONE = 9; // "no edge anywhere near", in the shader's terms

/** One smooth or flat stretch of a surface, and how far each point on it is from the edges that light up. */
export type Face = {
  tris: Vector3[];
  /** Up to four distances to a lit edge. */
  rim: (p: Vector3) => number[];
  /** Up to two distances to a seam: an edge that only lights while the parts move. */
  seam?: (p: Vector3) => number[];
  /** Curved faces give their own normal, and the radius they bend by. */
  normal?: (p: Vector3, out: Vector3) => Vector3;
  round?: number;
};

const v = (x = 0, y = 0, z = 0): Vector3 => new Vector3(x, y, z);

/** A flat polygon, corners anticlockwise from outside. Every side is a lit edge unless it is marked as a seam. */
function flat(corners: Vector3[], step: number, seams: boolean[] = []): Face {
  const tris: Vector3[] = [], [o] = corners;
  const n = v().copy(corners[1]).sub(o).cross(v().copy(corners[2]).sub(o)).normalize();
  for (let k = 1; k < corners.length - 1; k++) {
    const b = corners[k], c = corners[k + 1];
    const cuts = Math.max(1, Math.ceil(Math.max(b.distanceTo(o), c.distanceTo(o), b.distanceTo(c)) / step));
    const at = (i: number, j: number): Vector3 => v().copy(o).multiplyScalar(1 - (i + j) / cuts).addScaledVector(b, i / cuts).addScaledVector(c, j / cuts);
    for (let i = 0; i < cuts; i++) for (let j = 0; j < cuts - i; j++) {
      tris.push(at(i, j), at(i + 1, j), at(i, j + 1));
      if (i + j < cuts - 1) tris.push(at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
    }
  }
  const sides = corners.map((a, k) => {
    const into = v().copy(n).cross(v().copy(corners[(k + 1) % corners.length]).sub(a)).normalize();
    return { into, far: into.dot(a), seam: seams[k] ?? false };
  });
  const of = (seam: boolean) => (p: Vector3): number[] => sides.filter((s) => s.seam === seam).map((s) => s.into.dot(p) - s.far);
  return { tris, rim: of(false), seam: of(true) };
}

export function sphere(r: number, detail: number): Face[] {
  const g = new IcosahedronGeometry(r, detail), p = g.getAttribute("position");
  const tris = Array.from({ length: p.count }, (_, i) => v().fromBufferAttribute(p, i));
  return [{ tris, rim: () => [], normal: (q, out) => out.copy(q).normalize(), round: r }];
}

/** A box, or one storey of a taller one: then the storeys meet in seams, not lit edges. */
export function box(w: number, h: number, d: number, step = 0.3, storey: { top?: boolean; bottom?: boolean } = {}): Face[] {
  const x = w / 2, y = h / 2, z = d / 2, { top: up = false, bottom: low = false } = storey;
  const wall = [low, false, up, false];
  return [
    flat([v(-x, -y, z), v(x, -y, z), v(x, y, z), v(-x, y, z)], step, wall),
    flat([v(x, -y, z), v(x, -y, -z), v(x, y, -z), v(x, y, z)], step, wall),
    flat([v(x, -y, -z), v(-x, -y, -z), v(-x, y, -z), v(x, y, -z)], step, wall),
    flat([v(-x, -y, -z), v(-x, -y, z), v(-x, y, z), v(-x, y, -z)], step, wall),
    flat([v(-x, y, z), v(x, y, z), v(x, y, -z), v(-x, y, -z)], step),
    flat([v(-x, -y, -z), v(x, -y, -z), v(x, -y, z), v(-x, -y, z)], step),
  ];
}

/** One slice of a four sided pyramid. */
export function slice(low: number, high: number, h: number, step = 0.3): Face[] {
  const y = h / 2, at = (r: number, k: number, up: number): Vector3 => v([-r, r, r, -r][k], up, [r, r, -r, -r][k]);
  const sides = [0, 1, 2, 3].map((k) => flat([at(low, k, -y), at(low, (k + 1) % 4, -y), at(high, (k + 1) % 4, y), at(high, k, y)], step));
  return [...sides, flat([0, 1, 2, 3].map((k) => at(high, k, y)), step), flat([3, 2, 1, 0].map((k) => at(low, k, -y)), step)];
}

export function cylinder(r: number, h: number, around = 64): Face[] {
  const y = h / 2, at = (i: number, q: number, up: number): Vector3 => v(Math.cos((i / around) * Math.PI * 2) * q, up, -Math.sin((i / around) * Math.PI * 2) * q);
  const wall: Vector3[] = [], top: Vector3[] = [], bottom: Vector3[] = [], rings = [0.001, 0.4, 0.75, 1];
  for (let i = 0; i < around; i++) {
    wall.push(at(i, r, -y), at(i + 1, r, -y), at(i, r, y), at(i + 1, r, -y), at(i + 1, r, y), at(i, r, y));
    for (let k = 0; k < rings.length - 1; k++) {
      const a = rings[k] * r, b = rings[k + 1] * r;
      top.push(at(i, a, y), at(i, b, y), at(i + 1, b, y), at(i, a, y), at(i + 1, b, y), at(i + 1, a, y));
      bottom.push(at(i, a, -y), at(i + 1, b, -y), at(i, b, -y), at(i, a, -y), at(i + 1, a, -y), at(i + 1, b, -y));
    }
  }
  const cap = (tris: Vector3[]): Face => ({ tris, rim: (p) => [r - Math.hypot(p.x, p.z)] });
  return [{ tris: wall, rim: (p) => [y - p.y, y + p.y], normal: (p, out) => out.set(p.x, 0, p.z).normalize(), round: r }, cap(top), cap(bottom)];
}

/** A flat hoop with a square edge. */
export function hoop(r: number, wide: number, tall: number, around = 96): Face[] {
  const a = r - wide / 2, b = r + wide / 2, y = tall / 2;
  const at = (i: number, q: number, up: number): Vector3 => v(Math.cos((i / around) * Math.PI * 2) * q, up, -Math.sin((i / around) * Math.PI * 2) * q);
  const strip = (q0: number, y0: number, q1: number, y1: number): Vector3[] => Array.from({ length: around }, (_, i) =>
    [at(i, q0, y0), at(i + 1, q0, y0), at(i, q1, y1), at(i + 1, q0, y0), at(i + 1, q1, y1), at(i, q1, y1)]).flat();
  const flatRim = (p: Vector3): number[] => { const q = Math.hypot(p.x, p.z); return [q - a, b - q]; };
  return [
    { tris: strip(b, -y, b, y), rim: (p) => [y - p.y, y + p.y], normal: (p, o) => o.set(p.x, 0, p.z).normalize() },
    { tris: strip(a, y, a, -y), rim: (p) => [y - p.y, y + p.y], normal: (p, o) => o.set(-p.x, 0, -p.z).normalize() },
    { tris: strip(b, y, a, y), rim: flatRim }, { tris: strip(a, -y, b, -y), rim: flatRim },
  ];
}

/** Any solid three.js makes from flat triangles, with every edge lit. */
export function gem(g: BufferGeometry, step = 0.4): Face[] {
  const s = g.index ? g.toNonIndexed() : g, p = s.getAttribute("position"), out: Face[] = [];
  for (let i = 0; i < p.count; i += 3) out.push(flat([0, 1, 2].map((k) => v().fromBufferAttribute(p, i + k)), step));
  return out;
}

type Corner = { p: Vector3; cut: boolean }; // cut: the side from here to the next corner is a break

/**
 * Break a solid into chunks that fit together without a gap. Each chunk has its
 * outer skin, an inner face and walls, so whole it looks like one piece and in
 * the air it has thickness. `core` is what each point is pulled toward.
 */
export function fracture(faces: Face[], pieces: number, inner = 0.5,
                         core: (p: Vector3, out: Vector3) => Vector3 = (_, out) => out.set(0, 0, 0)): BufferGeometry {
  const tris: { c: [Vector3, Vector3, Vector3]; face: Face; upTo: number }[] = [];
  let area = 0;
  const e = v(), f = v();
  for (const face of faces) for (let i = 0; i < face.tris.length; i += 3) {
    const c: [Vector3, Vector3, Vector3] = [face.tris[i], face.tris[i + 1], face.tris[i + 2]];
    const size = e.copy(c[1]).sub(c[0]).cross(f.copy(c[2]).sub(c[0])).length() / 2;
    if (size < 1e-9) continue;
    tris.push({ c, face, upTo: (area += size) });
  }
  const somewhere = (): Vector3 => {
    const at = Math.random() * area, t = tris.find((x) => x.upTo >= at) ?? tris[tris.length - 1];
    let a = Math.random(), b = Math.random(); if (a + b > 1) { a = 1 - a; b = 1 - b; }
    return v().copy(t.c[0]).multiplyScalar(1 - a - b).addScaledVector(t.c[1], a).addScaledVector(t.c[2], b);
  };
  const seeds: Vector3[] = [];
  while (seeds.length < pieces) { // spread out, but not evenly
    const tries = Array.from({ length: 6 }, somewhere);
    const room = (p: Vector3): number => Math.min(99, ...seeds.map((s) => s.distanceToSquared(p)));
    seeds.push(tries.reduce((best, p) => (room(p) > room(best) ? p : best)));
  }

  const chunks = seeds.map(() => ({ polys: [] as { corners: Corner[]; face: Face; n: Vector3 }[], mid: v(), count: 0 }));
  const middle = v();
  for (const { c, face } of tris) {
    middle.copy(c[0]).add(c[1]).add(c[2]).multiplyScalar(1 / 3);
    const reach = Math.max(...c.map((q) => q.distanceTo(middle))), far = seeds.map((s) => s.distanceTo(middle));
    const near = Math.min(...far), who = far.flatMap((d, i) => (d <= near + 2 * reach + 1e-6 ? [i] : []));
    const n = v().copy(c[1]).sub(c[0]).cross(e.copy(c[2]).sub(c[0])).normalize();
    for (const i of who) {
      let poly: Corner[] = c.map((p) => ({ p, cut: false }));
      for (const j of who) {
        if (i === j || poly.length < 3) continue;
        const inside = (p: Vector3): number => p.distanceToSquared(seeds[j]) - p.distanceToSquared(seeds[i]);
        const next: Corner[] = [];
        poly.forEach((A, k) => {
          const B = poly[(k + 1) % poly.length], da = inside(A.p), db = inside(B.p);
          const cross = (): Vector3 => v().lerpVectors(A.p, B.p, da / (da - db));
          if (da >= 0) { next.push(A); if (db < 0) next.push({ p: cross(), cut: true }); }
          else if (db >= 0) next.push({ p: cross(), cut: A.cut });
        });
        poly = next;
      }
      if (poly.length < 3) continue;
      chunks[i].polys.push({ corners: poly, face, n });
      for (const q of poly) { chunks[i].mid.add(q.p); chunks[i].count += 1; }
    }
  }

  const at: number[] = [], normal: number[] = [], mid: number[] = [], rim: number[] = [], seam: number[] = [], kind: number[] = [], seed: number[] = [];
  chunks.forEach((chunk, i) => {
    if (!chunk.count) return;
    const m = chunk.mid.multiplyScalar(1 / chunk.count);
    m.lerp(core(m, e), (1 - inner) * 0.4);
    const r = [Math.random(), Math.random(), Math.random(), Math.random()];
    const put = (p: Vector3, n: Vector3, face: Face | null): void => {
      at.push(p.x, p.y, p.z); normal.push(n.x, n.y, n.z); mid.push(m.x, m.y, m.z); seed.push(...r);
      const d = face?.rim(p) ?? [], s = face?.seam?.(p) ?? [];
      rim.push(d[0] ?? NONE, d[1] ?? NONE, d[2] ?? NONE, d[3] ?? NONE);
      let edge = NONE;
      if (face) seeds.forEach((q, j) => {
        if (j !== i) edge = Math.min(edge, Math.abs(p.distanceToSquared(q) - p.distanceToSquared(seeds[i])) / (2 * q.distanceTo(seeds[i])));
      });
      seam.push(s[0] ?? NONE, s[1] ?? NONE, edge);
      kind.push(face ? 1 : 0, face?.round ?? 0);
    };
    const deep = (p: Vector3): Vector3 => { const c = core(p, v()); return c.lerp(p, inner); };
    for (const { corners, face, n } of chunk.polys) {
      const smooth = (p: Vector3): Vector3 => (face.normal ? face.normal(p, v()) : n), back = v().copy(n).negate();
      const low = corners.map((c) => deep(c.p));
      for (let k = 1; k < corners.length - 1; k++) {
        for (const c of [corners[0], corners[k], corners[k + 1]]) put(c.p, smooth(c.p), face);
        if (inner > 0) for (const p of [low[0], low[k + 1], low[k]]) put(p, back, null);
      }
      corners.forEach((A, k) => {
        if (!A.cut) return;
        const b = (k + 1) % corners.length, B = corners[b].p;
        const side = v().copy(B).sub(A.p).cross(n);
        if (side.lengthSq() < 1e-12) return;
        side.normalize();
        for (const p of [A.p, low[k], B, B, low[k], low[b]]) put(p, side, null);
      });
    }
  });
  const g = new BufferGeometry(), set = (name: string, data: number[], size: number): void => { g.setAttribute(name, new BufferAttribute(new Float32Array(data), size)); };
  set("position", at, 3); set("normal", normal, 3); set("aMid", mid, 3); set("aSeed", seed, 4);
  set("aRim", rim, 4); set("aSeam", seam, 3); set("aKind", kind, 2);
  return g;
}
