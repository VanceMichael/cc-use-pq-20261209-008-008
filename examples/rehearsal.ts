import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { chartFile, workFile, profile } from './fixtures.js';

const home=await mkdtemp(join(tmpdir(),'lake-review-'));
const files=Object.fromEntries(['chart','works','profile','review','bad'].map(name=>[name,join(home,name)]));
function run(args:string[],expected=0) {
  const processResult=spawnSync(process.execPath,['dist/src/main.js',...args],{encoding:'utf8',timeout:6000});
  if (processResult.error) {
    throw processResult.error;
  }
  assert.equal(processResult.status,expected,processResult.stdout+'\n'+processResult.stderr);
  return JSON.parse(processResult.stdout);
}

try {
  const work=workFile();
  await writeFile(files.chart,chartFile());
  await writeFile(files.works,work);
  await writeFile(files.bad,work.subarray(0,-3));
  await writeFile(files.profile,JSON.stringify(profile));
  run(['write-review',files.chart,files.profile,'11','west','east',files.review,files.works]);
  const old=await readFile(files.review,'utf8');
  assert.deepEqual(JSON.parse(old).primary.steps.map((row:{trail:string})=>row.trail),['ramp','shore','bend','board']);
  run(['write-review',files.chart,files.profile,'14','west','east',files.review,files.bad],1);
  assert.equal(await readFile(files.review,'utf8'),old);
  const blocked=run(['route',files.chart,files.profile,'14','west','east',files.works]);
  assert.equal(blocked.primary,null);
  assert.ok(blocked.frontier.some((edge:{trail:string})=>edge.trail==='bend'));
  const clear=run(['route',files.chart,files.profile,'20','west','east',files.works]);
  assert.equal(clear.primary.distance,200);
  console.log(JSON.stringify({detour:JSON.parse(old).primary.distance,missing:blocked.primary===null,restored:clear.primary.distance}));
} finally {
  await rm(home,{recursive:true,force:true});
}
