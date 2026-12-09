import { hash, MapFault, type ErrorKind } from '../format/binary.js';
import {
  decodeChart, encodeChart,
  type Chart, type FrozenChart, type Trail, type Vertex,
} from '../format/trails.js';
import { assembleFrozen, type Review } from './review.js';

/**
 * 图幅拼接（atlas stitching）。
 *
 * 拼接只承认图档里登记过的身份：同一 `id` 的节点/边才是跨界关联。
 * 坐标相近、线段看似接触、图幅输入顺序都不能制造连接，也不能改变合并结果。
 * 损坏字节、版本不一致或关联冲突的图幅会被逐幅记录并排除出合并，
 * 其余完整图幅仍可独立通过 `assemble` / `reviewTile` 提供原有查询。
 */

export type TileStatus = 'accepted' | 'rejected';
export type RejectionCode = 'bad-bytes' | 'edition' | 'input';

export interface TileFault {
  kind: ErrorKind;
  message: string;
  offset?: number;
}

export interface TileReport {
  /** Position in the caller's input list; diagnostics only, never a merge key. */
  ordinal: number;
  name: string;
  status: TileStatus;
  edition: string | null;
  fingerprint: string | null;
  vertices: number;
  trails: number;
  rejectionCode?: RejectionCode;
  fault?: TileFault;
  detail?: string;
}

export interface TileDescriptor {
  name?: string;
  /** Encoded LKCH chart bytes, as produced by `pack-chart`. */
  bytes?: Buffer;
  /** A parsed chart (or decoded frozen chart) supplied in memory. */
  chart?: Chart | FrozenChart;
}

/** A tile arrives as encoded bytes, a chart object, or a named descriptor. */
export type TileInput = Buffer | Chart | FrozenChart | TileDescriptor;

export interface VertexCopy {
  tile: string;
  id: string;
  label: string;
  x: number;
  y: number;
  kind: Vertex['kind'];
}

export interface SharedVertexReport {
  id: string;
  kind: Vertex['kind'];
  x: number;
  y: number;
  /**
   * consistent  – every registered copy carries identical geometry and caption;
   * label-drift – same physical node/geometry but a changed caption (e.g. a
   *               relabelled junction from another edition);
   * conflict    – copies disagree on coordinates or kind, so the identity is invalid.
   */
  status: 'consistent' | 'label-drift' | 'conflict';
  tiles: string[];
  labels: Record<string, string>;
  copies: VertexCopy[];
  /** Tile whose copy was used for the materialised merged chart (order-independent). */
  winner: string;
}

export interface TrailCopy {
  tile: string;
  trail: Trail;
}

export interface SharedTrailReport {
  id: string;
  /**
   * identical                  – both sheets register the exact same fragment;
   * reversed-bidirectional    – same endpoints/attributes, only stored orientation
   *                              differs on a two-way trail (equivalent adjacency);
   * conflict                   – wrong next point, attribute drift or a one-way
   *                              orientation contradiction: the association fails.
   */
  status: 'identical' | 'reversed-bidirectional' | 'conflict';
  tiles: string[];
  differences: string[];
  endpointMismatch: boolean;
  winner: string;
  copies: TrailCopy[];
}

export interface SeamSideLink {
  trail: string;
  other: string;
  /** Whether this sheet's copy leaves the seam node via the trail's `from` or `to`. */
  role: 'from' | 'to';
  oneway: boolean;
}

export interface SeamReport {
  kind: 'node';
  key: string;
  node: string;
  status: 'matched' | 'conflict';
  tiles: string[];
  sides: {
    tile: string;
    label: string;
    x: number;
    y: number;
    kind: Vertex['kind'];
    links: SeamSideLink[];
  }[];
}

export interface FragmentReport {
  kind: 'fragment';
  key: string;
  trail: string;
  status: SharedTrailReport['status'];
  tiles: string[];
  differences: string[];
  endpointMismatch: boolean;
  winner: string;
}

export type BoundaryReport = SeamReport | FragmentReport;

export interface ExitReport {
  id: string;
  label: string;
  kind: Vertex['kind'];
  x: number;
  y: number;
  /** Every tile that registered this physical exit; a shared exit appears once. */
  sources: string[];
  shared: boolean;
}

export interface GeometricContact {
  kind: 'coincident-node' | 'segment-touch';
  /** Always false: geometric contact alone never registers a connection. */
  linked: false;
  a: { tile: string; id: string; x?: number; y?: number };
  b: { tile: string; id: string; x?: number; y?: number };
  at?: { x: number; y: number };
}

export interface StitchConflict {
  code: 'bad-bytes' | 'edition' | 'vertex-identity' | 'trail-disagreement';
  message: string;
  tile?: string;
  id?: string;
}

export interface StitchResult {
  /** True only when every tile decoded, editions agreed and no identity conflict. */
  ok: boolean;
  edition: string | null;
  /** Order-independent evidence digest over the accepted canonical content. */
  stamp: string;
  /** One record per input, in caller order. */
  tiles: TileReport[];
  accepted: TileReport[];
  rejected: TileReport[];
  /** Canonical union chart; null when no tile could participate. */
  chart: FrozenChart | null;
  boundaries: BoundaryReport[];
  seams: SeamReport[];
  fragments: FragmentReport[];
  sharedNodes: SharedVertexReport[];
  sharedTrails: SharedTrailReport[];
  exits: ExitReport[];
  contacts: GeometricContact[];
  contactsTruncated: boolean;
  conflicts: StitchConflict[];
}

export interface StitchOptions {
  /** Throw a MapFault(conflict) instead of returning a report when `ok` is false. */
  strict?: boolean;
}

interface NormalizedTile {
  ordinal: number;
  name: string;
  bytes?: Buffer;
  chart?: FrozenChart;
  fault?: TileFault;
}

const CONTACT_LIMIT = 128;

function toFault(error: unknown): TileFault {
  if (error instanceof MapFault) {
    return { kind: error.kind, message: error.message, ...(error.offset === undefined ? {} : { offset: error.offset }) };
  }
  return { kind: 'format', message: error instanceof Error ? error.message : String(error) };
}

function canonicalChart(chart: Chart | FrozenChart): FrozenChart {
  // Encoding re-validates the chart and yields the canonical envelope fingerprint.
  return decodeChart(encodeChart(chart as Chart));
}

function normalizeInput(input: TileInput, ordinal: number): NormalizedTile {
  const fallbackName = `tile-${ordinal + 1}`;
  if (Buffer.isBuffer(input)) {
    return { ordinal, name: fallbackName, bytes: input };
  }
  if (input && typeof input === 'object') {
    const descriptor = input as TileDescriptor;
    if (Buffer.isBuffer(descriptor.bytes)) {
      return { ordinal, name: descriptor.name ?? fallbackName, bytes: descriptor.bytes };
    }
    if (descriptor.chart) {
      return { ordinal, name: descriptor.name ?? fallbackName, chart: canonicalChart(descriptor.chart) };
    }
    if (typeof (input as Chart).edition === 'string' && Array.isArray((input as Chart).vertices)) {
      return { ordinal, name: fallbackName, chart: canonicalChart(input as Chart) };
    }
  }
  throw new MapFault('contract', `tile ${ordinal + 1} must be encoded chart bytes, a chart or a tile descriptor`);
}

function decodeTile(tile: NormalizedTile): NormalizedTile {
  if (tile.chart) {
    return tile;
  }
  try {
    return { ...tile, chart: decodeChart(tile.bytes as Buffer) };
  } catch (error) {
    return { ...tile, fault: toFault(error) };
  }
}

/** Deterministic, input-order-independent ordering for conflict winner selection. */
function canonicalCompare(a: NormalizedTile, b: NormalizedTile): number {
  const fa = a.chart?.fingerprint ?? '';
  const fb = b.chart?.fingerprint ?? '';
  return fa.localeCompare(fb) || a.name.localeCompare(b.name) || a.ordinal - b.ordinal;
}

function fieldDiffs<T extends object>(before: T, after: T, keys: (keyof T)[]): string[] {
  return keys.filter(key => before[key] !== after[key]).map(key => String(key));
}

const TRAIL_FIELDS: (keyof Trail)[] =
  ['from', 'to', 'distance', 'width', 'incline', 'surface', 'setting', 'oneway'];

function segmentsTouch(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const cross = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    Math.sign((qx - px) * (ry - py) - (qy - py) * (rx - px));
  if (Math.max(ax, bx) < Math.min(cx, dx) || Math.max(cx, dx) < Math.min(ax, bx) ||
      Math.max(ay, by) < Math.min(cy, dy) || Math.max(cy, dy) < Math.min(ay, by)) {
    return false;
  }
  return cross(ax, ay, bx, by, cx, cy) * cross(ax, ay, bx, by, dx, dy) <= 0 &&
    cross(cx, cy, dx, dy, ax, ay) * cross(cx, cy, dx, dy, bx, by) <= 0;
}

function geometricContacts(tiles: NormalizedTile[]): { contacts: GeometricContact[]; truncated: boolean } {
  const contacts: GeometricContact[] = [];
  let truncated = false;
  const push = (contact: GeometricContact): void => {
    if (contacts.length >= CONTACT_LIMIT) {
      truncated = true;
      return;
    }
    contacts.push(contact);
  };

  // Same coordinates, different registered identities: a tempting but unregistered join.
  const firstAtCoordinate = new Map<string, VertexCopy>();
  for (const tile of tiles) {
    for (const vertex of tile.chart!.vertices) {
      const key = `${vertex.x},${vertex.y}`;
      const copy: VertexCopy = { tile: tile.name, id: vertex.id, label: vertex.label,
        x: vertex.x, y: vertex.y, kind: vertex.kind };
      const existing = firstAtCoordinate.get(key);
      if (existing) {
        if (existing.tile !== tile.name && existing.id !== vertex.id) {
          push({
            kind: 'coincident-node', linked: false,
            a: { tile: existing.tile, id: existing.id, x: existing.x, y: existing.y },
            b: { tile: tile.name, id: vertex.id, x: vertex.x, y: vertex.y },
            at: { x: vertex.x, y: vertex.y },
          });
        }
      } else {
        firstAtCoordinate.set(key, copy);
      }
    }
  }

  // Segment crossings/touches between different sheets with no registered endpoint identity.
  const lines = tiles.flatMap(tile => {
    const points = new Map(tile.chart!.vertices.map(v => [v.id, v]));
    return tile.chart!.trails.map(trail => ({ tile: tile.name, trail,
      a: points.get(trail.from)!, b: points.get(trail.to)! }));
  });
  for (let i = 0; i < lines.length; i += 1) {
    for (let j = i + 1; j < lines.length; j += 1) {
      const left = lines[i];
      const right = lines[j];
      if (left.tile === right.tile || left.trail.id === right.trail.id) {
        continue;
      }
      const leftEndpoints = new Set([left.trail.from, left.trail.to]);
      const rightEndpoints = new Set([right.trail.from, right.trail.to]);
      let registered = false;
      for (const id of leftEndpoints) {
        if (rightEndpoints.has(id)) {
          registered = true;
          break;
        }
      }
      if (registered) {
        continue;
      }
      if (segmentsTouch(left.a.x, left.a.y, left.b.x, left.b.y,
        right.a.x, right.a.y, right.b.x, right.b.y)) {
        push({
          kind: 'segment-touch', linked: false,
          a: { tile: left.tile, id: left.trail.id, x: left.a.x, y: left.a.y },
          b: { tile: right.tile, id: right.trail.id, x: right.a.x, y: right.a.y },
        });
      }
    }
  }
  return { contacts, truncated };
}

export function stitchTiles(inputs: readonly TileInput[], options: StitchOptions = {}): StitchResult {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    throw new MapFault('contract', 'stitch requires at least one tile chart');
  }
  if (inputs.length > 16) {
    throw new MapFault('capacity', 'a stitch batch accepts at most 16 tiles');
  }

  const normalized = inputs.map((input, index) => normalizeInput(input, index)).map(decodeTile);

  // Edition grouping. The authoritative edition is the largest consistent group;
  // ties resolve lexicographically so the choice never depends on input order.
  const groups = new Map<string, NormalizedTile[]>();
  for (const tile of normalized) {
    if (!tile.chart) {
      continue;
    }
    const list = groups.get(tile.chart.edition) ?? [];
    list.push(tile);
    groups.set(tile.chart.edition, list);
  }
  const primaryEdition = [...groups.keys()].sort((a, b) =>
    (groups.get(b)!.length - groups.get(a)!.length) || a.localeCompare(b))[0] ?? null;

  const reports: TileReport[] = normalized.map(tile => {
    if (tile.fault || !tile.chart) {
      const fault = tile.fault ?? { kind: 'format' as ErrorKind, message: 'tile could not be decoded' };
      return { ordinal: tile.ordinal, name: tile.name, status: 'rejected', edition: null,
        fingerprint: null, vertices: 0, trails: 0, rejectionCode: 'bad-bytes', fault,
        detail: fault.message };
    }
    const chart = tile.chart;
    if (chart.edition !== primaryEdition) {
      const detail = `tile edition ${chart.edition} differs from atlas edition ${primaryEdition}`;
      return { ordinal: tile.ordinal, name: tile.name, status: 'rejected', edition: chart.edition,
        fingerprint: chart.fingerprint, vertices: chart.vertices.length, trails: chart.trails.length,
        rejectionCode: 'edition', fault: { kind: 'conflict', message: detail }, detail };
    }
    return { ordinal: tile.ordinal, name: tile.name, status: 'accepted', edition: chart.edition,
      fingerprint: chart.fingerprint, vertices: chart.vertices.length, trails: chart.trails.length };
  });

  const acceptedTiles = normalized
    .filter(tile => tile.chart && !tile.fault && tile.chart.edition === primaryEdition)
    .sort(canonicalCompare);
  const acceptedReports = reports.filter(report => report.status === 'accepted')
    .sort((a, b) => a.ordinal - b.ordinal);
  const rejectedReports = reports.filter(report => report.status === 'rejected');

  const conflicts: StitchConflict[] = rejectedReports.map(report => ({
    code: report.rejectionCode === 'edition' ? 'edition' : 'bad-bytes',
    message: report.detail ?? report.fault?.message ?? 'tile rejected',
    tile: report.name,
  }));

  // ---- Registered identity union -------------------------------------------------
  const vertexMaster = new Map<string, VertexCopy & { sources: string[] }>();
  const vertexCopies = new Map<string, VertexCopy[]>();
  const trailMaster = new Map<string, TrailCopy & { sources: string[] }>();
  const trailCopies = new Map<string, TrailCopy[]>();

  for (const tile of acceptedTiles) {
    const chart = tile.chart!;
    for (const vertex of chart.vertices) {
      const copy: VertexCopy = { tile: tile.name, id: vertex.id, label: vertex.label,
        x: vertex.x, y: vertex.y, kind: vertex.kind };
      const copies = vertexCopies.get(vertex.id) ?? [];
      copies.push(copy);
      vertexCopies.set(vertex.id, copies);
      const master = vertexMaster.get(vertex.id);
      if (!master) {
        vertexMaster.set(vertex.id, { ...copy, sources: [tile.name] });
      } else if (!master.sources.includes(tile.name)) {
        master.sources.push(tile.name);
      }
    }
    for (const trail of chart.trails) {
      const copy: TrailCopy = { tile: tile.name, trail };
      const copies = trailCopies.get(trail.id) ?? [];
      copies.push(copy);
      trailCopies.set(trail.id, copies);
      const master = trailMaster.get(trail.id);
      if (!master) {
        trailMaster.set(trail.id, { ...copy, sources: [tile.name] });
      } else if (!master.sources.includes(tile.name)) {
        master.sources.push(tile.name);
      }
    }
  }

  const sharedNodes: SharedVertexReport[] = [];
  for (const [id, copies] of vertexCopies) {
    if (copies.length < 2) {
      continue;
    }
    const physical = copies.every(copy => copy.x === copies[0]!.x && copy.y === copies[0]!.y &&
      copy.kind === copies[0]!.kind);
    const labelsAgree = copies.every(copy => copy.label === copies[0]!.label);
    const status: SharedVertexReport['status'] =
      !physical ? 'conflict' : labelsAgree ? 'consistent' : 'label-drift';
    const winner = copies[0]!.tile; // acceptedTiles is canonically sorted; first copy wins deterministically
    sharedNodes.push({ id, kind: copies[0]!.kind, x: copies[0]!.x, y: copies[0]!.y, status,
      tiles: copies.map(copy => copy.tile).sort(),
      labels: Object.fromEntries(copies.map(copy => [copy.tile, copy.label])),
      copies, winner });
    if (status === 'conflict') {
      conflicts.push({ code: 'vertex-identity',
        message: `boundary node ${id} is registered with different coordinates or kind: ${copies.map(c => `${c.tile}@(${c.x},${c.y})/${c.kind}`).join('; ')}`,
        id });
    }
  }
  sharedNodes.sort((a, b) => a.id.localeCompare(b.id));

  const sharedTrails: SharedTrailReport[] = [];
  for (const [id, copies] of trailCopies) {
    if (copies.length < 2) {
      continue;
    }
    const reference = copies[0]!.trail;
    const differences = new Set<string>();
    let endpointMismatch = false;
    let reversedBidirectional = true;
    for (const copy of copies.slice(1)) {
      const diffs = fieldDiffs(reference, copy.trail, TRAIL_FIELDS);
      for (const field of diffs) {
        differences.add(field);
        if (field === 'from' || field === 'to') {
          endpointMismatch = true;
        }
      }
      const sameEndpointSet =
        (copy.trail.from === reference.from && copy.trail.to === reference.to) ||
        (copy.trail.from === reference.to && copy.trail.to === reference.from);
      if (!sameEndpointSet) {
        reversedBidirectional = false;
      }
    }
    let status: SharedTrailReport['status'] = 'identical';
    if (differences.size > 0) {
      const onlyOrientation = differences.size === 2 && differences.has('from') && differences.has('to') &&
        !differences.has('oneway') && reference.oneway === false &&
        copies.every(copy => copy.trail.oneway === false) && reversedBidirectional;
      status = onlyOrientation ? 'reversed-bidirectional' : 'conflict';
    }
    const report: SharedTrailReport = { id, status, tiles: copies.map(copy => copy.tile).sort(),
      differences: [...differences].sort(), endpointMismatch, winner: copies[0]!.tile, copies };
    sharedTrails.push(report);
    if (status === 'conflict') {
      conflicts.push({ code: 'trail-disagreement',
        message: `boundary fragment ${id} has conflicting registrations (${report.differences.join(', ')}): one sheet points to a different next point or obligations`,
        id });
    }
  }
  sharedTrails.sort((a, b) => a.id.localeCompare(b.id));

  // ---- Boundary associations viewed from each side --------------------------------
  const chartByName = new Map(acceptedTiles.map(tile => [tile.name, tile.chart!]));
  const seams: SeamReport[] = sharedNodes.map(node => ({
    kind: 'node' as const, key: `seam:${node.id}`, node: node.id,
    status: (node.status === 'conflict' ? 'conflict' : 'matched') as SeamReport['status'],
    tiles: node.tiles,
    sides: node.copies.map(copy => {
      const chart = chartByName.get(copy.tile)!;
      const links: SeamSideLink[] = chart.trails
        .filter(trail => trail.from === node.id || trail.to === node.id)
        .map(trail => ({ trail: trail.id,
          other: trail.from === node.id ? trail.to : trail.from,
          role: trail.from === node.id ? ('from' as const) : ('to' as const),
          oneway: trail.oneway }))
        .sort((a, b) => a.trail.localeCompare(b.trail) || a.other.localeCompare(b.other));
      return { tile: copy.tile, label: copy.label, x: copy.x, y: copy.y, kind: copy.kind, links };
    }),
  })).sort((a, b) => a.key.localeCompare(b.key));

  const fragments: FragmentReport[] = sharedTrails.map(report => ({
    kind: 'fragment' as const, key: `fragment:${report.id}`, trail: report.id,
    status: report.status, tiles: report.tiles, differences: report.differences,
    endpointMismatch: report.endpointMismatch, winner: report.winner,
  })).sort((a, b) => a.key.localeCompare(b.key));

  const boundaries: BoundaryReport[] = [...seams, ...fragments]
    .sort((a, b) => a.key.localeCompare(b.key));

  // ---- Unique physical exits ------------------------------------------------------
  const exits: ExitReport[] = [...vertexMaster.values()]
    .filter(vertex => vertex.kind === 'gate')
    .map(vertex => ({ id: vertex.id, label: vertex.label, kind: vertex.kind,
      x: vertex.x, y: vertex.y, sources: [...vertex.sources].sort(),
      shared: vertex.sources.length > 1 }))
    .sort((a, b) => a.id.localeCompare(b.id));

  // ---- Geometric contacts are observations only -----------------------------------
  const { contacts, truncated: contactsTruncated } = geometricContacts(acceptedTiles);
  contacts.sort((a, b) =>
    (a.at?.x ?? 0) - (b.at?.x ?? 0) || (a.at?.y ?? 0) - (b.at?.y ?? 0) ||
    a.a.id.localeCompare(b.a.id) || a.b.id.localeCompare(b.b.id));

  // ---- Materialise the canonical merged chart -------------------------------------
  let chart: FrozenChart | null = null;
  if (primaryEdition && acceptedTiles.length > 0) {
    const merged: Chart = {
      edition: primaryEdition,
      vertices: [...vertexMaster.values()].map(({ sources: _sources, ...vertex }) => vertex),
      trails: [...trailMaster.values()].map(({ sources: _sources, ...copy }) => copy.trail),
    };
    // encodeChart runs the same ingestion validation and canonical ordering as pack-chart.
    chart = decodeChart(encodeChart(merged));
  }

  const ok = rejectedReports.length === 0 &&
    sharedNodes.every(node => node.status !== 'conflict') &&
    sharedTrails.every(trail => trail.status !== 'conflict');

  const stamp = hash(JSON.stringify({
    edition: primaryEdition,
    acceptedFingerprints: acceptedTiles.map(tile => tile.chart!.fingerprint).sort(),
    rejected: rejectedReports.map(report => [report.rejectionCode ?? null, report.detail ?? null]).sort(),
    chart: chart?.fingerprint ?? null,
    boundaries: boundaries.map(boundary => [boundary.key, boundary.status]).sort(),
  })).toString('hex');

  const result: StitchResult = {
    ok, edition: primaryEdition, stamp,
    tiles: reports, accepted: acceptedReports, rejected: rejectedReports,
    chart, boundaries, seams, fragments, sharedNodes, sharedTrails, exits,
    contacts, contactsTruncated, conflicts,
  };

  if (options.strict && !ok) {
    const first = conflicts[0] ?? rejectedReports[0];
    throw new MapFault('conflict', first ? `${first.code}: ${first.message}` : 'tile stitching failed');
  }
  return result;
}

/** Aliases for callers that think of the operation as merging atlas sheets. */
export const mergeTiles = stitchTiles;
export const combineTiles = stitchTiles;
export const joinTiles = stitchTiles;
export const stitchCharts = stitchTiles;
export const stitchAtlas = stitchTiles;
export const mergeAtlas = stitchTiles;
export const combineAtlas = stitchTiles;
export const stitchSheets = stitchTiles;
export const mergeTileCharts = stitchTiles;
export const atlasStitch = stitchTiles;

export default stitchTiles;

export interface StitchReview {
  stitch: StitchResult;
  review: Review;
}

/**
 * Stitch tiles and build the ordinary route-map review over the merged chart,
 * so every existing query (`route`, `junction`, `overview`, `islands`, ...)
 * works unchanged across the seam. Works documents must belong to the shared
 * atlas edition and may reference any trail in the union.
 */
export function stitchReview(
  inputs: readonly TileInput[], works: Buffer[], profile: unknown, minute: number,
  options: StitchOptions = {},
): StitchReview {
  const stitch = stitchTiles(inputs, options);
  if (!stitch.chart) {
    throw new MapFault('conflict', 'no complete tile remains to stitch into an atlas chart');
  }
  return { stitch, review: assembleFrozen(stitch.chart, works, profile, minute) };
}

/** Build the original standalone query view for one still-complete local tile. */
export function reviewTile(
  input: TileInput, works: Buffer[], profile: unknown, minute: number,
): Review {
  const tile = decodeTile(normalizeInput(input, 0));
  if (tile.fault || !tile.chart) {
    const fault = tile.fault ?? { kind: 'format' as ErrorKind, message: 'tile could not be decoded' };
    throw new MapFault(fault.kind, `tile ${tile.name} cannot be queried: ${fault.message}`, fault.offset);
  }
  return assembleFrozen(tile.chart, works, profile, minute);
}
