import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test, type TestContext } from 'node:test';
import {
  stitchTiles, mergeTiles, stitchReview, reviewTile,
  type StitchResult,
} from '../src/desk/stitch.js';
import { atlasBoundary, atlasGateOverview, junction, mergeAtlas } from '../src/desk/atlas.js';
import { assemble, assembleFrozen } from '../src/desk/review.js';
import { shortest } from '../src/network/routes.js';
import { decodeChart } from '../src/format/trails.js';
import { MapFault } from '../src/format/binary.js';
import {
  westTileFile, eastTileFile, eastWrongTileFile, eastV2TileFile,
  corruptWestTileFile, flippedEastTileFile, atlasWorkFile, eastScopedWorkFile,
  atlasProfile, tileWest, tileEast,
} from '../examples/tiles.js';

const wBytes = westTileFile();
const eBytes = eastTileFile();
const worksBytes = atlasWorkFile();

test('adjacent tiles stitch by registered identity: shared exit counted once and fragments deduped', () => {
  const result = stitchTiles([wBytes, eBytes]);
  assert.equal(result.ok, true);
  assert.equal(result.edition, 'bay-v1');
  assert.ok(result.stamp.length === 64);
  assert.deepEqual(result.tiles.map(t => [t.name, t.status]),
    [['tile-1', 'accepted'], ['tile-2', 'accepted']]);

  assert.deepEqual(result.chart!.vertices.map(v => v.id).sort(),
    ['bench', 'east', 'fork', 'grove', 'jetty', 'quay', 'touch-e', 'touch-w', 'west']);
  assert.deepEqual(result.chart!.trails.map(t => t.id).sort(),
    ['bend', 'board', 'cross-seam', 'ghost-walk-e', 'ghost-walk-w', 'pier', 'quay-walk', 'ramp', 'shore']);
  // The duplicated boundary fragment survives exactly once.
  assert.equal(result.chart!.trails.filter(t => t.id === 'cross-seam').length, 1);
  assert.equal(new Set(result.chart!.vertices.map(v => v.id)).size, result.chart!.vertices.length);

  assert.deepEqual(result.sharedNodes.map(n => n.id).sort(), ['east', 'fork']);
  assert.ok(result.sharedNodes.every(n => n.status === 'consistent'));
  assert.deepEqual(result.sharedTrails.map(t => [t.id, t.status]), [['cross-seam', 'identical']]);
  assert.deepEqual(result.fragments.map(f => [f.trail, f.status, f.tiles]),
    [['cross-seam', 'identical', ['tile-1', 'tile-2']]]);

  const fork = result.seams.find(s => s.node === 'fork')!;
  assert.equal(fork.status, 'matched');
  assert.deepEqual(fork.tiles, ['tile-1', 'tile-2']);
  const westSide = fork.sides.find(s => s.tile === 'tile-1')!;
  const eastSide = fork.sides.find(s => s.tile === 'tile-2')!;
  assert.deepEqual(westSide.links.map(l => l.trail).sort(), ['cross-seam', 'quay-walk', 'ramp']);
  assert.deepEqual(eastSide.links.map(l => l.trail).sort(), ['cross-seam', 'shore']);

  // The east gate is registered by both sheets but is one physical exit.
  assert.deepEqual(result.exits.map(e => e.id), ['east', 'west']);
  const eastExit = result.exits.find(e => e.id === 'east')!;
  assert.equal(eastExit.shared, true);
  assert.deepEqual(eastExit.sources, ['tile-1', 'tile-2']);
  assert.equal(result.exits.filter(e => e.kind === 'gate').length, 2);

  // Geometric-only contacts are reported as such and never linked.
  assert.ok(result.contacts.some(c => c.kind === 'coincident-node' &&
    [c.a.id, c.b.id].sort().join('|') === 'touch-e|touch-w' && c.linked === false));
  assert.ok(result.contacts.every(c => c.linked === false));

  // The public merge aliases (including the atlas module re-export) are the same implementation.
  assert.equal(mergeTiles, stitchTiles);
  assert.equal(mergeAtlas, stitchTiles);
});

test('stitching output and evidence digest are invariant when tile order is swapped', () => {
  const first = stitchTiles([wBytes, eBytes]);
  const swapped = stitchTiles([eBytes, wBytes]);
  assert.equal(swapped.stamp, first.stamp);
  assert.deepEqual(swapped.chart, first.chart);
  assert.deepEqual(swapped.sharedNodes.map(n => [n.id, n.status]),
    first.sharedNodes.map(n => [n.id, n.status]));
  assert.deepEqual(swapped.sharedTrails.map(t => [t.id, t.status, t.differences.join(',')]),
    first.sharedTrails.map(t => [t.id, t.status, t.differences.join(',')]));
  assert.deepEqual(swapped.boundaries.map(b => [b.key, b.status]).sort(),
    first.boundaries.map(b => [b.key, b.status]).sort());
  assert.deepEqual(swapped.exits.map(x => [x.id, x.shared]).sort(),
    first.exits.map(x => [x.id, x.shared]).sort());
  assert.deepEqual(swapped.contacts.map(c => [c.kind, c.a.id, c.b.id]).sort(),
    first.contacts.map(c => [c.kind, c.a.id, c.b.id]).sort());
  assert.deepEqual(swapped.conflicts.map(c => [c.code, c.id ?? c.tile ?? '']).sort(),
    first.conflicts.map(c => [c.code, c.id ?? c.tile ?? '']).sort());

  // Named descriptors travel with their files; swapping arguments swaps ordinals only.
  const namedA = stitchTiles([{ name: 'west-sheet', bytes: wBytes }, { name: 'east-sheet', bytes: eBytes }]);
  const namedB = stitchTiles([{ name: 'east-sheet', bytes: eBytes }, { name: 'west-sheet', bytes: wBytes }]);
  assert.equal(namedA.stamp, namedB.stamp);
  assert.deepEqual(namedA.chart, namedB.chart);
  assert.deepEqual(namedA.exits.map(e => [e.id, e.sources]), namedB.exits.map(e => [e.id, e.sources]));
  assert.deepEqual(namedA.tiles.map(t => [t.ordinal, t.name]),
    [[0, 'west-sheet'], [1, 'east-sheet']]);
  assert.deepEqual(namedB.tiles.map(t => [t.ordinal, t.name]),
    [[0, 'east-sheet'], [1, 'west-sheet']]);
  // Provenance lists are canonical and do not follow argument order.
  assert.deepEqual(namedA.fragments[0]!.tiles, ['east-sheet', 'west-sheet']);
});

test('the merged review recognizes one boundary junction from both sides and keeps one-way duties', () => {
  const stitch = stitchTiles([wBytes, eBytes]);
  const review = assembleFrozen(stitch.chart!, [worksBytes], atlasProfile, 11);

  const direct = shortest(review.net, 'west', 'east')!;
  assert.deepEqual(direct.steps.map(s => s.trail), ['ramp', 'cross-seam']);
  assert.equal(direct.distance, 220);

  const fromFork = junction(review, 'fork');
  const seamLink = fromFork.links.find(l => l.trail === 'cross-seam')!;
  assert.equal(seamLink.away, true);
  assert.equal(seamLink.towards, false);
  // The reverse direction of the one-way seam is unavailable directly...
  assert.equal(shortest(review.net, 'east', 'fork')!.steps.map(s => s.trail).join('/'),
    'board/bend/shore');
  assert.equal(shortest(review.net, 'east', 'fork')!.distance, 310);

  // The atlas boundary view runs the same junction query over the merged map.
  const boundaries = atlasBoundary(stitch, review);
  const forkView = boundaries.find(b => b.node === 'fork')!;
  assert.equal(forkView.query.vertex.id, 'fork');
  assert.deepEqual(forkView.query.links.map(l => l.trail).sort(),
    ['cross-seam', 'quay-walk', 'ramp', 'shore']);

  // Gate overview has one row per unique physical exit, with both sheet sources.
  const gates = atlasGateOverview(stitch, review);
  assert.deepEqual(gates.map(g => g.gate).sort(), ['east', 'west']);
  const eastRow = gates.find(g => g.gate === 'east')!;
  assert.equal(eastRow.shared, true);
  assert.deepEqual(eastRow.sources, ['tile-1', 'tile-2']);
  const westRow = gates.find(g => g.gate === 'west')!;
  assert.equal(westRow.shared, false);
});

test('temporary works from both sheets apply on the merged atlas with half-open windows', () => {
  const stitch = stitchTiles([wBytes, eBytes]);
  const open = assembleFrozen(stitch.chart!, [worksBytes], atlasProfile, 11);
  assert.deepEqual(shortest(open.net, 'west', 'east')!.steps.map(s => s.trail), ['ramp', 'cross-seam']);

  const cut = assembleFrozen(stitch.chart!, [worksBytes], atlasProfile, 14);
  const detour = shortest(cut.net, 'west', 'east')!;
  assert.deepEqual(detour.steps.map(s => s.trail),
    ['pier', 'quay-walk', 'shore', 'bend', 'board']);
  assert.equal(detour.distance, 470);
  const seam = cut.net.considered.get('cross-seam')!;
  assert.equal(seam.reason[0]!.type, 'closed');
  assert.deepEqual(seam.reason[0]!.orders, ['seam-close']);
  const ramp = cut.net.considered.get('ramp')!;
  assert.equal(ramp.reason[0]!.type, 'width');
  assert.equal(ramp.state.width, 120);

  const restored = assembleFrozen(stitch.chart!, [worksBytes], atlasProfile, 20);
  assert.deepEqual(shortest(restored.net, 'west', 'east')!.steps.map(s => s.trail), ['ramp', 'cross-seam']);
});

test('a wrong next point invalidates that cross-boundary association but the intact sheet still queries', () => {
  const wrong = stitchTiles([wBytes, eastWrongTileFile()]);
  assert.equal(wrong.ok, false);
  const conflict = wrong.conflicts.find(c => c.code === 'trail-disagreement' && c.id === 'cross-seam')!;
  assert.ok(conflict.message.includes('next point'));
  const disputed = wrong.sharedTrails.find(t => t.id === 'cross-seam')!;
  assert.equal(disputed.status, 'conflict');
  assert.equal(disputed.endpointMismatch, true);
  assert.ok(disputed.differences.includes('to'));
  assert.equal(wrong.fragments.find(f => f.trail === 'cross-seam')!.status, 'conflict');
  // The registered node junction itself still handshakes.
  assert.equal(wrong.seams.find(s => s.node === 'fork')!.status, 'matched');
  assert.throws(() => stitchTiles([wBytes, eastWrongTileFile()], { strict: true }),
    (error:unknown) => error instanceof MapFault && error.kind === 'conflict');

  // The good west sheet carries the correct fragment and answers the original query alone.
  const westOnly = assemble(wBytes, [worksBytes], atlasProfile, 11);
  assert.deepEqual(shortest(westOnly.net, 'west', 'east')!.steps.map(s => s.trail), ['ramp', 'cross-seam']);
  const viaHelper = reviewTile({ name: 'west', bytes: wBytes }, [worksBytes], atlasProfile, 11);
  assert.equal(viaHelper.stamp, westOnly.stamp);

  // Even the disputed merged materialisation never turns the geometric trap into a link.
  const mergedWrong = assembleFrozen(wrong.chart!, [], atlasProfile, 11);
  assert.deepEqual(mergedWrong.net.adjacency.get('touch-w')!.map(h => h.trail.id), ['ghost-walk-w']);
  assert.deepEqual(mergedWrong.net.adjacency.get('touch-e')!.map(h => h.trail.id), ['ghost-walk-e']);
  const trapQuery = junction(mergedWrong, 'touch-w');
  assert.deepEqual(trapQuery.links.map(l => l.adjacent), ['quay']);
});

test('different editions and relabelled look-alike sheets are not merged by proximity', () => {
  const mixed = stitchTiles([wBytes, eBytes, eastV2TileFile()]);
  assert.equal(mixed.ok, false);
  assert.equal(mixed.edition, 'bay-v1');
  assert.equal(mixed.accepted.length, 2);
  assert.equal(mixed.rejected.length, 1);
  const outlier = mixed.rejected[0]!;
  assert.equal(outlier.edition, 'bay-v2');
  assert.equal(outlier.rejectionCode, 'edition');
  assert.match(outlier.detail ?? '', /differs from atlas edition bay-v1/);
  // The relabelled v2 caption never enters the bay-v1 union.
  assert.equal(mixed.chart!.vertices.find(v => v.id === 'fork')!.label, '湖岔口');
  assert.ok(mixed.chart!.trails.some(t => t.id === 'shore'));
  assert.ok(mixed.conflicts.some(c => c.code === 'edition' && c.tile === 'tile-3'));

  // With one tile per edition the deterministic largest-group tie-break keeps bay-v1.
  const pair = stitchTiles([wBytes, eastV2TileFile()]);
  assert.equal(pair.edition, 'bay-v1');
  assert.equal(pair.chart!.edition, 'bay-v1');
  assert.equal(pair.chart!.vertices.length, 5);
  assert.equal(pair.rejected[0]!.edition, 'bay-v2');

  // The foreign edition remains a complete standalone chart with its new caption.
  const v2 = decodeChart(eastV2TileFile());
  assert.equal(v2.edition, 'bay-v2');
  assert.equal(v2.vertices.find(v => v.id === 'fork')!.label, '湖岔口·二版');
  const v2View = assemble(eastV2TileFile(), [], atlasProfile, 11);
  assert.equal(junction(v2View, 'fork').vertex.label, '湖岔口·二版');
  // Works for bay-v1 cannot be silently applied to a bay-v2 chart.
  assert.throws(() => assemble(eastV2TileFile(), [worksBytes], atlasProfile, 11), /another chart/);
});

test('corrupted bytes isolate the damaged tile and the intact side keeps serving queries', () => {
  const truncated = stitchTiles([corruptWestTileFile(), eBytes]);
  assert.equal(truncated.ok, false);
  assert.equal(truncated.rejected.length, 1);
  const bad = truncated.rejected[0]!;
  assert.equal(bad.rejectionCode, 'bad-bytes');
  assert.equal(bad.fault?.kind, 'format');
  assert.equal(truncated.accepted.length, 1);
  assert.equal(truncated.chart!.edition, 'bay-v1');
  assert.equal(truncated.chart!.trails.length, 5);

  // The intact east sheet still answers its original boundary query with the
  // works orders that are registered inside that sheet.
  const eastOnly = reviewTile({ name: 'east', bytes: eBytes }, [eastScopedWorkFile()], atlasProfile, 11);
  assert.equal(shortest(eastOnly.net, 'fork', 'east')!.distance, 120);
  assert.equal(eastOnly.net.considered.get('cross-seam')!.state.trail.oneway, true);

  const flipped = stitchTiles([flippedEastTileFile()]);
  assert.equal(flipped.ok, false);
  assert.equal(flipped.rejected[0]!.fault?.kind, 'format');
  assert.equal(flipped.chart, null);

  const allBad = stitchTiles([corruptWestTileFile(), flippedEastTileFile()]);
  assert.equal(allBad.chart, null);
  assert.equal(allBad.rejected.length, 2);
  assert.throws(() => stitchReview([corruptWestTileFile()], [], atlasProfile, 11), /no complete tile/);
});

test('chart objects and named descriptors are accepted and bad arguments are contracts', () => {
  const fromObjects = stitchTiles([tileWest, tileEast]);
  assert.equal(fromObjects.ok, true);
  assert.equal(fromObjects.chart!.trails.length, 9);
  const descriptor = stitchTiles([{ name: 'w', chart: tileWest }, { name: 'e', chart: tileEast }]);
  assert.equal(descriptor.stamp, fromObjects.stamp);
  assert.throws(() => stitchTiles([]), /at least one tile/);
  assert.throws(() => stitchTiles([42 as unknown as Buffer]), /must be encoded chart bytes/);
});

test('stitchReview builds the query review over the union with the stitch report attached', () => {
  const bundle = stitchReview([wBytes, eBytes], [worksBytes], atlasProfile, 14);
  assert.equal(bundle.stitch.ok, true);
  assert.equal(bundle.review.minute, 14);
  assert.equal(shortest(bundle.review.net, 'west', 'east')!.distance, 470);
});

async function cliWorkspace(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'lake-stitch-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'w.chart'), wBytes);
  await writeFile(join(root, 'e.chart'), eBytes);
  await writeFile(join(root, 'bad.chart'), corruptWestTileFile());
  await writeFile(join(root, 'works.lkw'), worksBytes);
  await writeFile(join(root, 'profile.json'), JSON.stringify(atlasProfile));
  return root;
}

function cli(args: string[], expected = 0, cwd?: string) {
  const result = spawnSync(process.execPath, [join(process.cwd(), 'dist/src/main.js'), ...args],
    { encoding: 'utf8', timeout: 6000, ...(cwd ? { cwd } : {}) });
  assert.equal(result.status, expected, result.stdout + '\n' + result.stderr);
  return JSON.parse(result.stdout);
}

test('CLI stitch manifest writes a report and merged chart that every existing query consumes', async t => {
  const root = await cliWorkspace(t);
  await writeFile(join(root, 'manifest.json'), JSON.stringify({
    tiles: ['w.chart', 'e.chart'], report: 'stitch-report.json', chart: 'merged.chart',
  }));
  const summary = cli(['stitch', join(root, 'manifest.json')], 0, root);
  assert.equal(summary.command, 'stitch');
  assert.equal(summary.ok, true);
  assert.equal(summary.tiles.accepted, 2);
  assert.equal(summary.report, join(root, 'stitch-report.json'));
  assert.equal(summary.chart, join(root, 'merged.chart'));

  const report = JSON.parse(await readFile(join(root, 'stitch-report.json'), 'utf8')) as StitchResult;
  assert.equal(report.ok, true);
  assert.equal(report.exits.length, 2);
  const merged = decodeChart(await readFile(join(root, 'merged.chart')));
  assert.equal(merged.edition, 'bay-v1');
  assert.equal(merged.trails.length, 9);

  const route = cli(['route', 'merged.chart', 'profile.json', '11', 'west', 'east', 'works.lkw'], 0, root);
  assert.deepEqual(route.primary.steps.map((s: { trail: string }) => s.trail), ['ramp', 'cross-seam']);

  await writeFile(join(root, 'view-manifest.json'), JSON.stringify({
    tiles: ['w.chart', 'e.chart'], profile: 'profile.json', minute: 11, works: ['works.lkw'],
  }));
  const handheld = cli(['atlas-view', join(root, 'view-manifest.json')], 0, root);
  assert.equal(handheld.ok, true);
  assert.deepEqual(handheld.gates.map((g: { gate: string }) => g.gate).sort(), ['east', 'west']);
  const forkView = handheld.boundaries.find((b: { node: string }) => b.node === 'fork');
  assert.equal(forkView.query.links.length, 4);
  assert.equal(handheld.works.unrestricted, 9);

  const stdoutReport = cli(['stitch-tiles', 'w.chart', 'e.chart'], 0, root);
  assert.equal(stdoutReport.ok, true);
  assert.equal(stdoutReport.chart.trails.length, 9);

  await writeFile(join(root, 'mixed-manifest.json'), JSON.stringify({
    tiles: ['w.chart', 'bad.chart', 'e.chart'], report: 'mixed-report.json',
  }));
  const mixed = cli(['stitch', join(root, 'mixed-manifest.json')], 2, root);
  assert.equal(mixed.ok, false);
  assert.equal(mixed.tiles.rejected, 1);
  const mixedReport = JSON.parse(await readFile(join(root, 'mixed-report.json'), 'utf8')) as StitchResult;
  assert.equal(mixedReport.rejected[0]!.fault?.kind, 'format');
  assert.equal(mixedReport.accepted.length, 2);
});
