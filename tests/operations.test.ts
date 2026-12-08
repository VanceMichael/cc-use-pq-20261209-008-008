import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test,type TestContext } from 'node:test';
import { chart, chartFile, profile, firm, works, workFile } from '../examples/fixtures.js';
import { bounded, fromJson, replace } from '../src/desk/files.js';
import { decodeChart, encodeChart } from '../src/format/trails.js';

async function workspace(t:TestContext) {
  const root=await mkdtemp(join(tmpdir(),'lake-bench-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const p=Object.fromEntries(['map','works','base','firm','out','editable','outline','evidence','spare'].map(x=>[x,join(root,x)]));
  await writeFile(p.map,chartFile());
  await writeFile(p.works,workFile());
  await writeFile(p.base,JSON.stringify(profile));
  await writeFile(p.firm,JSON.stringify(firm));
  return {root,...p} as Record<string,string>;
}

function cli(args:string[],expected=0) {
  const result=spawnSync(process.execPath,['dist/src/main.js',...args],{encoding:'utf8',timeout:6000});
  if (result.error) {
    throw result.error;
  }
  assert.equal(result.status,expected,result.stdout+'\n'+result.stderr);
  return JSON.parse(result.stdout);
}

test('the command-line helps an operator find actual ingest and review commands',()=>{
  const source=cli(['--help']);
  assert.equal(source.usage,'npm start -- COMMAND');
  for (const name of ['pack-chart','pack-works','route','junction','itinerary','write-review','mark','check']) {
    assert.ok(source.commands.some((line:string)=>line.startsWith(name+' ')));
  }
  assert.deepEqual(cli(['wrong'],1),{error:'unknown command or incorrect argument count',kind:'contract'});
  assert.equal(cli(['route'],1).kind,'contract');
});

test('editor chart and works can regenerate the original bytes through command entries',async t=>{
  const w=await workspace(t);
  await writeFile(w.editable,JSON.stringify(chart));
  const entry=cli(['pack-chart',w.editable,w.out]);
  assert.equal(entry.bytes,chartFile().length);
  assert.deepEqual(await readFile(w.out),chartFile());
  const chartRead=cli(['chart',w.out]);
  assert.equal(chartRead.vertices.length,chart.vertices.length);
  assert.equal(chartRead.edition,chart.edition);
  await writeFile(w.editable,JSON.stringify(works));
  cli(['pack-works',w.editable,w.spare]);
  assert.deepEqual(await readFile(w.spare),workFile());
  const workRead=cli(['works',w.spare]);
  assert.deepEqual(workRead.orders.map((e:{id:string})=>e.id),['bend-fence','bridge-fix']);
});

test('report writes are atomic when incompatible or truncated overlays arrive',async t=>{
  const w=await workspace(t);
  cli(['write-review',w.map,w.base,'11','west','east',w.out,w.works]);
  const old=await readFile(w.out);
  const result=JSON.parse(old.toString());
  assert.equal(result.primary.distance,450);
  await writeFile(w.spare,workFile().subarray(0,-5));
  const corrupted=cli(['write-review',w.map,w.base,'14','west','east',w.out,w.spare],1);
  assert.equal(corrupted.kind,'format');
  assert.match(corrupted.error,/declared length/);
  assert.deepEqual(await readFile(w.out),old);
  const live=cli(['write-review',w.map,w.base,'14','west','east',w.out,w.works]);
  assert.equal(live.connected,false);
  assert.equal(JSON.parse(await readFile(w.out,'utf8')).primary,null);
  assert.ok((await readdir(w.root)).every(file=>!file.endsWith('.tmp')));
});

test('console timelines and catalogue notices use the same observation minute',async t=>{
  const w=await workspace(t);
  const route=cli(['route',w.map,w.base,'14','west','east',w.works]);
  const closed=cli(['trail',w.map,w.base,'14','bridge',w.works]);
  assert.equal(route.source,closed.source);
  assert.equal(closed.countsAsOpen,false);
  const compare=cli(['compare',w.map,w.base,'9','14','west','east',w.works]);
  assert.equal(compare.old.distance,200);
  assert.equal(compare.current,null);
  assert.deepEqual(compare.changed.map((entry:{trail:string})=>entry.trail),['bend','bridge']);
  const windows=cli(['windows',w.map,w.base,'9','21','west','east',w.works]);
  assert.deepEqual(windows.map((entry:{start:number})=>entry.start),[9,10,13,16,20]);
  await writeFile(w.editable,JSON.stringify(['bridge','bend','ramp']));
  const notice=cli(['notice',w.map,w.base,'14',w.editable,w.works]);
  assert.equal(notice.source,route.source);
  assert.equal(notice.restricted,2);
});

test('a checked walk slip remains tied to actual time, chart and ordered evidence',async t=>{
  const w=await workspace(t);
  await writeFile(w.editable,JSON.stringify({origin:'west',trails:['ramp','shore','bend','board']}));
  assert.equal(cli(['walk',w.map,w.base,'11',w.editable,w.works]).valid,true);
  assert.equal(cli(['walk',w.map,w.base,'14',w.editable,w.works],2).offending,'bend');
  const accepted=cli(['mark',w.map,w.base,'11',w.editable,w.evidence,w.works]);
  const receipt=JSON.parse(await readFile(w.evidence,'utf8'));
  assert.equal(accepted.checksum,receipt.checksum);
  assert.equal(receipt.trails.length,4);
  assert.equal(cli(['check',w.map,w.base,'11',w.evidence,w.works]).ok,true);
  assert.equal(cli(['check',w.map,w.base,'14',w.evidence,w.works],2).ok,false);
  await writeFile(w.evidence,JSON.stringify({...receipt,end:'wrong'}));
  assert.match(cli(['check',w.map,w.base,'11',w.evidence,w.works],2).reason,/checksum/);
});

test('map tile, nearest trail and profile comparison work against saved inputs',async t=>{
  const w=await workspace(t);
  const clip=cli(['tile',w.map,w.base,'11','17','-1','19','1',w.works]);
  assert.equal(clip.edges[0].trail.id,'bridge');
  assert.equal(clip.edges[0].restricted[0].type,'closed');
  assert.equal(clip.references.length,2);
  const nearest=cli(['near',w.map,w.base,'11','18','0','1',w.works]);
  assert.equal(nearest.trails[0].squaredDistance,0);
  const corner=cli(['junction',w.map,w.base,'11','fork',w.works]);
  assert.equal(corner.links.find((item:{trail:string})=>item.trail==='bridge').away,false);
  const compared=cli(['profiles',w.map,'1','west','east',w.base,w.firm]);
  assert.deepEqual(compared.profiles,['visitor','firm']);
  assert.equal(compared.routes[0].route.distance,200);
  assert.equal(compared.routes[1].route.distance,200);
});

test('access and route checkpoint commands expose isolated facilities and unreachable segments',async t=>{
  const w=await workspace(t);
  const rest=cli(['rests',w.map,w.base,'11','900',w.works]);
  assert.equal(rest.find((r:{gate:string})=>r.gate==='remote').nearest,null);
  const pieces=cli(['islands',w.map,w.base,'14',w.works]).components;
  assert.ok(pieces.some((r:{vertices:string[]})=>r.vertices.length===1&&r.vertices[0]==='remote'));
  await writeFile(w.editable,JSON.stringify(['west','bench','east','island']));
  const tooLong=cli(['itinerary',w.map,w.base,'11',w.editable,'500',w.works],2);
  assert.equal(tooLong.reason,'distance budget');
  assert.equal(tooLong.distance,540);
  const notConnected=cli(['itinerary',w.map,w.base,'14',w.editable,'900',w.works],2);
  assert.equal(notConnected.reason,'disconnected');
  assert.equal(notConnected.from,'west');
});

test('file helpers enforce storage and UTF-8 limits while safely handling write failures',async t=>{
  const w=await workspace(t);
  const bytes=chartFile();
  assert.deepEqual(await bounded(w.map,bytes.length),bytes);
  await assert.rejects(bounded(w.map,bytes.length-1),/exceeds allowed size/);
  await assert.rejects(bounded(w.root,bytes.length),/regular file/);
  await mkdir(w.spare);
  await assert.rejects(replace(w.spare,'text'));
  assert.ok((await readdir(w.root)).every(path=>!path.endsWith('.tmp')));
  await writeFile(w.editable,Buffer.of(255));
  await assert.rejects(fromJson(w.editable,1000),/UTF-8/);
  await replace(w.editable,'{}');
  assert.deepEqual(await fromJson(w.editable,1000),{});
  const shifted=encodeChart({...chart,edition:'bay-v2'});
  await replace(w.out,shifted);
  assert.equal(decodeChart(await bounded(w.out,shifted.length)).edition,'bay-v2');
});
