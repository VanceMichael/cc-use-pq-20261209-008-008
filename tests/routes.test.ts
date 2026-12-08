import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chart, chartFile, firm, profile, workFile, works } from '../examples/fixtures.js';
import { encodeChart } from '../src/format/trails.js';
import { encodeWorks } from '../src/format/works.js';
import { assemble, compareReviews, corridor, explainTrail, gateOverview, inspectMinutes, inspectWalk } from '../src/desk/review.js';
import { networkIslands, worksSummary } from '../src/desk/survey.js';
import { accessPairs, itinerary } from '../src/network/inspection.js';
import { compareProfiles,graphHealth } from '../src/network/corridor.js';
import { compareRest, editionReview } from '../src/desk/edition.js';
import { junction,mapTile,nearby } from '../src/desk/atlas.js';
import { closureNotice,markWalk,validateSlip } from '../src/desk/evidence.js';

const view=(minute:number)=>assemble(chartFile(),[workFile()],profile,minute);

test('route evidence distinguishes the short path, construction detour and disconnection',()=>{
  const open=corridor(view(9),'west','east',3);
  const diversion=corridor(view(11),'west','east',3);
  const cut=corridor(view(14),'west','east',3);
  assert.equal(open.primary?.distance,200);
  assert.deepEqual(open.primary?.steps.map(x=>x.trail),['ramp','bridge']);
  assert.equal(open.alternatives.length,2);
  assert.equal(diversion.primary?.distance,450);
  assert.deepEqual(diversion.primary?.steps.map(x=>x.trail),['ramp','shore','bend','board']);
  assert.equal(cut.primary,null);
  assert.deepEqual(cut.frontier.map(x=>x.trail),['bend','bridge']);
  assert.equal(corridor(view(20),'west','east').primary?.distance,200);
});

test('closure causality and minimum width use independent decisions with exact boundaries',()=>{
  assert.equal(explainTrail(view(9),'bridge').countsAsOpen,true);
  assert.deepEqual(explainTrail(view(10),'bridge').restrictions[0].orders,['bridge-fix']);
  assert.equal(explainTrail(view(10),'bridge').width,0);
  assert.deepEqual(explainTrail(view(15),'bend').restrictions[0].orders,['bend-fence']);
  assert.equal(explainTrail(view(16),'bend').width,225);
  assert.equal(explainTrail(view(20),'bridge').width,225);
  assert.throws(()=>explainTrail(view(1),'unlisted'),/outside this chart/);
});

test('overlays are stable under reordering, repeated sources and shared identical orders',()=>{
  const doc=encodeWorks({...works,name:'duplicate-order'});
  const mixed=assemble(chartFile(),[workFile(),doc,workFile()],profile,14);
  const reverse=assemble(chartFile(),[doc,workFile()],profile,14);
  assert.equal(mixed.stamp,reverse.stamp);
  assert.equal(explainTrail(mixed,'bridge').orders.length,1);
  assert.deepEqual(worksSummary(mixed),worksSummary(reverse));
  assert.equal(worksSummary(mixed).blocked.closed,1);
  assert.equal(worksSummary(mixed).blocked.width,1);
});

test('catalogue resolves conflicts even when affected work is currently out of range',()=>{
  const different=encodeWorks({...works,edition:'bay-v2'});
  assert.throws(()=>assemble(chartFile(),[different],profile,1),/another chart/);
  const stray=encodeWorks({...works,orders:[{...works.orders[0],trail:'not-there'}]});
  assert.throws(()=>assemble(chartFile(),[stray],profile,1),/unknown trail/);
  const tooWide=encodeWorks({...works,orders:[{...works.orders[1],width:400}]});
  assert.throws(()=>assemble(chartFile(),[tooWide],profile,1),/widens a path/);
  const competing=encodeWorks({...works,orders:[{...works.orders[0],until:31}]});
  assert.throws(()=>assemble(chartFile(),[workFile(),competing],profile,1),/different versions/);
  const other=encodeWorks({...works,name:'later',orders:[{...works.orders[0],until:31}]});
  assert.throws(()=>assemble(chartFile(),[other,workFile()],profile,1),/two descriptions/);
});

test('profile limitations remain independent and explain the material excluded from the route',()=>{
  const visitor=assemble(chartFile(),[],profile,1);
  const avoid=assemble(chartFile(),[],{...firm,bridge:false},1);
  const result=compareProfiles([visitor,avoid],'west','east');
  assert.deepEqual(result.missing,['firm']);
  assert.deepEqual(result.references.find(r=>r.trail==='bridge')?.excluded[0].reason.map(x=>x.type),['bridge']);
  assert.deepEqual(explainTrail(avoid,'shore').restrictions.map(x=>x.type),['surface']);
  const exactly=assemble(chartFile(),[workFile()],{...profile,minWidth:130,maxIncline:28},14);
  assert.equal(explainTrail(exactly,'bend').countsAsOpen,true);
  assert.throws(()=>compareProfiles([visitor,visitor],'west','east'),/distinct names/);
  assert.throws(()=>compareProfiles([visitor,view(9)],'west','east'),/one evidence set/);
});

test('one-way paths contribute differently to reachability, return journeys and physical islands',()=>{
  const current=view(7);
  assert.equal(corridor(current,'east','island').primary?.distance,90);
  const reverse=corridor(current,'island','east');
  assert.equal(reverse.primary,null);
  assert.equal(reverse.frontier[0].directionOnly,true);
  const physical=networkIslands(current);
  assert.equal(physical.components.length,2);
  assert.ok(physical.components.some(x=>x.vertices.includes('island')&&x.vertices.includes('east')));
  const east=accessPairs(current.net,1000).find(x=>x.gate==='east');
  assert.equal(east?.visits.find(x=>x.stop==='island')?.within,false);
  assert.equal(east?.visits.find(x=>x.stop==='bench')?.within,true);
  assert.equal(graphHealth(current).find(v=>v.id==='island')?.state,'arrival-only');
});

test('closure windows report a separate route for every observed work boundary',()=>{
  const windows=inspectMinutes(chartFile(),[workFile()],profile,'west','east',8,21);
  assert.deepEqual(windows.map(row=>[row.start,row.end,row.route?.distance??null]),
    [[8,10,200],[10,13,450],[13,16,null],[16,20,450],[20,21,200]]);
  assert.equal(new Set(windows.map(x=>x.source)).size,5);
  assert.ok(windows[2].frontier.some(x=>x.trail==='bridge'));
  assert.throws(()=>inspectMinutes(chartFile(),[],profile,'west','east',21,21),/interval end/);
});

test('walk validity identifies a wrong direction and saves independently conditioned evidence',()=>{
  const state=view(11);
  const good=inspectWalk(state.net,'west',['ramp','shore','bend','board']);
  assert.equal(good.valid,true);
  assert.equal(good.distance,450);
  assert.deepEqual(good.visited,['west','fork','grove','bench','east']);
  const falseTurn=inspectWalk(state.net,'island',['timed']);
  assert.equal(falseTurn.valid,false);
  assert.equal(falseTurn.cause,'reverse direction');
  const blocked=inspectWalk(state.net,'west',['ramp','bridge']);
  assert.equal(blocked.offending,'bridge');
  assert.equal(blocked.restrictions[0].type,'closed');
  const slip=markWalk(state,'west',['ramp','shore','bend','board']);
  assert.equal(validateSlip(state,slip).ok,true);
  assert.equal(validateSlip(view(14),slip).reason,'slip has different source inputs');
  assert.equal(validateSlip(state,{...slip,distance:99}).reason,'slip checksum differs');
});

test('topology revisions preserve graph field differences and compare entry reachability',()=>{
  const before=assemble(chartFile(),[],profile,9);
  const newChart=structuredClone(chart);
  newChart.edition='bay-v2';
  newChart.trails=newChart.trails.map(e=>e.id==='timed'?{...e,oneway:false}:e);
  newChart.trails.push({id:'shortcut',from:'remote',to:'island',distance:89,width:220,incline:2,
    surface:'paved',setting:'dry',oneway:false});
  const after=assemble(encodeChart(newChart),[],profile,9);
  const history=editionReview(before,after);
  assert.equal(history.graph.trails.added[0].id,'shortcut');
  assert.deepEqual(history.graph.trails.updated[0].fields,[{field:'oneway',previous:true,current:false}]);
  assert.deepEqual(history.entrances.find(x=>x.gate==='remote')?.rest.newly,['bench','island']);
  assert.ok(compareRest(before,after,'east','island').changed);
  assert.equal(compareRest(before,after,'east','island').before.return,null);
  assert.equal(compareRest(before,after,'east','island').after.return?.distance,90);
  assert.throws(()=>compareReviews(before,after,'west','east'),/matching frozen charts/);
});

test('tile results include tracks crossing the tile and never invent location endpoints',()=>{
  const result=mapTile(view(11),{minX:17,minY:-1,maxX:19,maxY:1});
  assert.deepEqual(result.points,[]);
  assert.deepEqual(result.edges.map(x=>x.trail.id),['bridge']);
  assert.deepEqual(result.references.map(v=>v.id),['east','fork']);
  assert.equal(result.edges[0].restricted[0].type,'closed');
  const found=nearby(view(11),18,0,1,true);
  assert.equal(found.trails[0].id,'bridge');
  assert.equal(found.trails[0].squaredDistance,0);
  assert.notEqual(nearby(view(11),18,0,1,false).trails[0].id,'bridge');
  assert.throws(()=>mapTile(view(11),{minX:19,minY:-1,maxX:17,maxY:1}),/maximum x/);
});

test('ordered route audits preserve completed legs when a later checkpoint is inaccessible',()=>{
  const point=view(11);
  const possible=itinerary(point.net,['west','bench','east'],450);
  assert.equal(possible.complete,true);
  assert.deepEqual(possible.itineraries.map(r=>r.distance),[370,80]);
  assert.equal(itinerary(point.net,['west','bench','east'],449).reason,'distance budget');
  const impossible=itinerary(point.net,['west','bench','east','island','west'],1000);
  assert.equal(impossible.complete,false);
  assert.deepEqual(impossible.remaining,['west']);
  assert.equal(impossible.itineraries.length,3);
  assert.equal(impossible.from,'island');
});

test('traceable notices and gate summaries agree with the path restrictions',()=>{
  const data=view(14);
  const notice=closureNotice(data,['bridge','bend','ramp']);
  assert.equal(notice.available,1);
  assert.equal(notice.restricted,2);
  assert.equal(notice.source,data.stamp);
  assert.throws(()=>closureNotice(data,['bridge','bridge']),/appear once/);
  const gate=gateOverview(data).find(g=>g.gate==='west');
  assert.deepEqual(gate?.stops,[]);
  assert.equal(gate?.separated,4);
  assert.equal(junction(data,'fork').links.find(x=>x.trail==='bridge')?.away,false);
  assert.equal(junction(data,'fork').links.find(x=>x.trail==='shore')?.away,true);
});
