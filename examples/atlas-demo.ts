import assert from 'node:assert/strict';
import { stitchTiles, stitchReview } from '../src/desk/stitch.js';
import { shortest } from '../src/network/routes.js';
import { atlasBoundary, atlasGateOverview, junction } from '../src/desk/atlas.js';
import {
  westTileFile, eastTileFile, eastWrongTileFile, eastV2TileFile,
  corruptWestTileFile, atlasWorkFile, eastScopedWorkFile, atlasProfile,
} from './tiles.js';

const w = westTileFile();
const e = eastTileFile();
const works = atlasWorkFile();

// 1. Correct stitching of two adjacent sheets around the boundary junction.
const happy = stitchTiles([w, e]);
assert.equal(happy.ok, true);
assert.equal(happy.chart!.trails.length, 9);
assert.equal(happy.exits.find(x => x.id === 'east')!.shared, true);

const at11 = stitchReview([w, e], [works], atlasProfile, 11);
const open = shortest(at11.review.net, 'west', 'east')!;
assert.deepEqual(open.steps.map(s => s.trail), ['ramp', 'cross-seam']);
assert.equal(junction(at11.review, 'fork').links.find(l => l.trail === 'cross-seam')!.towards, false);

const at14 = stitchReview([w, e], [works], atlasProfile, 14);
const detour = shortest(at14.review.net, 'west', 'east')!;
assert.deepEqual(detour.steps.map(s => s.trail), ['pier', 'quay-walk', 'shore', 'bend', 'board']);

const at20 = stitchReview([w, e], [works], atlasProfile, 20);
assert.equal(shortest(at20.review.net, 'west', 'east')!.distance, 220);

const gates = atlasGateOverview(happy, at11.review);
const boundary = atlasBoundary(happy, at11.review).find(b => b.node === 'fork')!;

// 2. One sheet points the shared fragment at the wrong next point.
const wrong = stitchTiles([w, eastWrongTileFile()]);
assert.equal(wrong.ok, false);
assert.equal(wrong.sharedTrails.find(t => t.id === 'cross-seam')!.status, 'conflict');
const westStillWorks = stitchReview([w], [works], atlasProfile, 11);
assert.equal(shortest(westStillWorks.review.net, 'west', 'east')!.distance, 220);

// 3. A look-alike sheet from another edition with a relabelled junction.
const mixedEdition = stitchTiles([w, e, eastV2TileFile()]);
assert.equal(mixedEdition.rejected[0]!.edition, 'bay-v2');
assert.equal(mixedEdition.chart!.vertices.find(v => v.id === 'fork')!.label, '湖岔口');

// 4. Damaged bytes are quarantined; the intact sheet still answers locally.
const damaged = stitchTiles([corruptWestTileFile(), e]);
assert.equal(damaged.rejected[0]!.fault?.kind, 'format');
const eastLocal = stitchReview([e], [eastScopedWorkFile()], atlasProfile, 11);
assert.equal(shortest(eastLocal.review.net, 'fork', 'east')!.distance, 120);

console.log(JSON.stringify({
  stitched: {
    edition: happy.edition,
    vertices: happy.chart!.vertices.length,
    trails: happy.chart!.trails.length,
    uniqueExits: gates.length,
    sharedBoundaryLinks: boundary.query.links.length,
    contactsNotLinked: happy.contacts.length,
  },
  routeMinutes: { 11: open.distance, 14: detour.distance, 20: shortest(at20.review.net, 'west', 'east')!.distance },
  failures: {
    wrongNextPoint: wrong.conflicts.map(c => c.id),
    editionOutlier: mixedEdition.rejected.map(t => t.edition),
    badBytes: damaged.rejected.map(t => t.fault?.kind),
    intactEastQuery: shortest(eastLocal.review.net, 'fork', 'east')!.distance,
  },
}, null, 2));
