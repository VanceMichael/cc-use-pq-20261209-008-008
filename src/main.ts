import { integer, MapFault, MAX_FILE, strictUtf8 } from './format/binary.js';
import { decodeChart, encodeChart, parseChart, MAX_TIME } from './format/trails.js';
import { decodeWorks, encodeWorks } from './format/works.js';
import { bounded, fromJson, replace } from './desk/files.js';
import { assemble, compareReviews, corridor, explainTrail, gateOverview, inspectMinutes, inspectWalk } from './desk/review.js';
import { networkIslands, worksSummary } from './desk/survey.js';
import { mapTile, nearby, junction, atlasGateOverview, atlasBoundary } from './desk/atlas.js';
import { stitchTiles, stitchReview, type TileInput } from './desk/stitch.js';
import { accessPairs, itinerary } from './network/inspection.js';
import { editionReview } from './desk/edition.js';
import { compareProfiles, graphHealth } from './network/corridor.js';
import { closureNotice, markWalk, validateSlip } from './desk/evidence.js';
import { basename, dirname, isAbsolute, join } from 'node:path';

const jsonLimit=2_000_000;
const commands=[
  'pack-chart JSON CHART','pack-works JSON WORKS','chart CHART','works WORKS',
  'route CHART PROFILE MINUTE FROM TO [WORKS...]',
  'trail CHART PROFILE MINUTE ID [WORKS...]','junction CHART PROFILE MINUTE ID [WORKS...]',
  'overview CHART PROFILE MINUTE [WORKS...]','islands CHART PROFILE MINUTE [WORKS...]',
  'works-summary CHART PROFILE MINUTE [WORKS...]',
  'compare CHART PROFILE FIRST LAST FROM TO [WORKS...]',
  'windows CHART PROFILE FIRST LAST FROM TO [WORKS...]',
  'tile CHART PROFILE MINUTE X1 Y1 X2 Y2 [WORKS...]',
  'near CHART PROFILE MINUTE X Y LIMIT [WORKS...]',
  'rests CHART PROFILE MINUTE MAX-METRES [WORKS...]',
  'walk CHART PROFILE MINUTE ROUTE-JSON [WORKS...]',
  'itinerary CHART PROFILE MINUTE STOPS-JSON MAX-METRES [WORKS...]',
  'mark CHART PROFILE MINUTE ROUTE-JSON SLIP [WORKS...]',
  'check CHART PROFILE MINUTE SLIP [WORKS...]',
  'notice CHART PROFILE MINUTE TRAILS-JSON [WORKS...]',
  'health CHART PROFILE MINUTE [WORKS...]',
  'editions OLD-CHART NEW-CHART PROFILE MINUTE',
  'profiles CHART MINUTE FROM TO PROFILE...',
  'write-review CHART PROFILE MINUTE FROM TO REPORT [WORKS...]',
  'stitch MANIFEST',
  'stitch-tiles TILE...',
  'atlas-view MANIFEST',
];

function emit(payload:unknown):void {
  console.log(JSON.stringify(payload,null,2));
}

function number(word:string, min:number,max:number):number {
  if (!/^-?\d+$/.test(word)) {
    throw new MapFault('contract','numeric argument must be a decimal integer');
  }
  return integer(Number(word),'numeric argument',min,max);
}

function minute(word:string):number {
  return number(word,0,MAX_TIME-1);
}

async function workfiles(paths:string[]) {
  integer(paths.length,'works file count',0,32);
  const items=[];
  for (const entry of paths) {
    items.push(await bounded(entry,MAX_FILE));
  }
  return items;
}

async function inputs(chart:string,profile:string,works:string[]) {
  return {chart:await bounded(chart,MAX_FILE),profile:await fromJson(profile,16_384),works:await workfiles(works)};
}

async function review(chart:string,profile:string,when:string,work:string[]) {
  const context=await inputs(chart,profile,work);
  return assemble(context.chart,context.works,context.profile,minute(when));
}

function pathList(input:unknown):string[] {
  if (!Array.isArray(input) || input.some(item=>typeof item!=='string')) {
    throw new MapFault('contract','path must be a list of identifiers');
  }
  return input;
}

async function walkInput(path:string) {
  const data=await fromJson(path,16_384);
  if (!data || typeof data!=='object' || !('origin' in data) || typeof data.origin!=='string' || !('trails' in data)) {
    throw new MapFault('contract','walk input requires origin and trails');
  }
  return {origin:data.origin,trails:pathList(data.trails)};
}

async function files(mode:string,args:string[]):Promise<boolean> {
  if ((mode==='pack-chart'||mode==='pack-works') && args.length===2) {
    const content=await fromJson(args[0],jsonLimit);
    const bytes=mode==='pack-chart'?encodeChart(content):encodeWorks(content);
    await replace(args[1],bytes);
    emit({path:args[1],bytes:bytes.length});
    return true;
  }
  if ((mode==='chart'||mode==='works') && args.length===1) {
    const bytes=await bounded(args[0],MAX_FILE);
    emit(mode==='chart'?decodeChart(bytes):decodeWorks(bytes));
    return true;
  }
  return false;
}

async function lookups(mode:string,args:string[]):Promise<boolean> {
  const [chart,profile,at,...more]=args;
  if (mode==='route' && more.length>=2) {
    emit(corridor(await review(chart,profile,at,more.slice(2)),more[0],more[1],3));
    return true;
  }
  if ((mode==='trail'||mode==='junction') && more.length>=1) {
    const point=await review(chart,profile,at,more.slice(1));
    emit(mode==='trail'?explainTrail(point,more[0]):junction(point,more[0]));
    return true;
  }
  if (mode==='overview'||mode==='islands'||mode==='works-summary'||mode==='health') {
    if (args.length<3) {
      return false;
    }
    const point=await review(chart,profile,at,more);
    emit(mode==='overview'?gateOverview(point):mode==='islands'?networkIslands(point):mode==='health'?graphHealth(point):worksSummary(point));
    return true;
  }
  if (mode==='near' && more.length>=3) {
    const point=await review(chart,profile,at,more.slice(3));
    emit(nearby(point,number(more[0],-1_000_000,1_000_000),number(more[1],-1_000_000,1_000_000),
      number(more[2],1,25),true));
    return true;
  }
  if (mode==='tile' && more.length>=4) {
    const point=await review(chart,profile,at,more.slice(4));
    const [minX,minY,maxX,maxY]=more.slice(0,4).map(a=>number(a,-1_000_000,1_000_000));
    emit(mapTile(point,{minX,minY,maxX,maxY}));
    return true;
  }
  return false;
}

async function verification(mode:string,args:string[]):Promise<boolean> {
  const [chart,profile,at,...more]=args;
  if (mode==='compare' && more.length>=3) {
    const context=await inputs(chart,profile,more.slice(3));
    const initial=assemble(context.chart,context.works,context.profile,minute(at));
    const final=assemble(context.chart,context.works,context.profile,minute(more[0]));
    emit(compareReviews(initial,final,more[1],more[2]));
    return true;
  }
  if (mode==='windows' && more.length>=3) {
    const context=await inputs(chart,profile,more.slice(3));
    emit(inspectMinutes(context.chart,context.works,context.profile,more[1],more[2],
      minute(at),number(more[0],1,MAX_TIME)));
    return true;
  }
  if (mode==='rests' && more.length>=1) {
    const point=await review(chart,profile,at,more.slice(1));
    emit(accessPairs(point.net,number(more[0],1,1_000_000)));
    return true;
  }
  if (mode==='walk' && more.length>=1) {
    const point=await review(chart,profile,at,more.slice(1));
    const walk=await walkInput(more[0]);
    const outcome=inspectWalk(point.net,walk.origin,walk.trails);
    emit(outcome);
    if (!outcome.valid) process.exitCode=2;
    return true;
  }
  if (mode==='itinerary' && more.length>=2) {
    const point=await review(chart,profile,at,more.slice(2));
    const stops=pathList(await fromJson(more[0],16_384));
    const plan=itinerary(point.net,stops,number(more[1],1,1_000_000));
    emit(plan);
    if (!plan.complete) process.exitCode=2;
    return true;
  }
  return false;
}

async function delivery(mode:string,args:string[]):Promise<boolean> {
  const [chart,profile,at,...more]=args;
  if (mode==='write-review' && more.length>=3) {
    const outcome=corridor(await review(chart,profile,at,more.slice(3)),more[0],more[1],3);
    await replace(more[2],JSON.stringify(outcome,null,2)+'\n');
    emit({source:outcome.source,path:more[2],connected:outcome.primary!==null});
    return true;
  }
  if (mode==='mark' && more.length>=2) {
    const point=await review(chart,profile,at,more.slice(2));
    const walk=await walkInput(more[0]);
    const slip=markWalk(point,walk.origin,walk.trails);
    await replace(more[1],JSON.stringify(slip,null,2)+'\n');
    emit({source:slip.source,path:more[1],checksum:slip.checksum});
    return true;
  }
  if (mode==='check' && more.length>=1) {
    const point=await review(chart,profile,at,more.slice(1));
    const outcome=validateSlip(point,await fromJson(more[0],32_768));
    emit(outcome);
    if (!outcome.ok) process.exitCode=2;
    return true;
  }
  if (mode==='notice' && more.length>=1) {
    const point=await review(chart,profile,at,more.slice(1));
    emit(closureNotice(point,pathList(await fromJson(more[0],16_384))));
    return true;
  }
  return false;
}

async function comparison(mode:string,args:string[]) {
  if (mode==='editions' && args.length===4) {
    const [before,after,profile,at]=args;
    emit(editionReview(await review(before,profile,at,[]),await review(after,profile,at,[])));
    return true;
  }
  if (mode==='profiles' && args.length>=5) {
    const [chart,at,from,to,...names]=args;
    integer(names.length,'profile count',1,12);
    const data=await bounded(chart,MAX_FILE);
    const list=[];
    for (const file of names) {
      list.push(assemble(data,[],await fromJson(file,16_384),minute(at)));
    }
    emit(compareProfiles(list,from,to));
    return true;
  }
  return false;
}

async function loadTileInput(path:string):Promise<TileInput> {
  const name=basename(path);
  const bytes=await bounded(path,MAX_FILE);
  if (bytes.subarray(0,4).toString('ascii')==='LKCH') {
    return { name, bytes };
  }
  try {
    const data=JSON.parse(strictUtf8(bytes,'tile file')) as unknown;
    return { name, chart: parseChart(data) };
  } catch {
    // Not a valid JSON chart: hand the bytes to the envelope decoder so the
    // damaged sheet is recorded as a rejected tile instead of crashing.
    return { name, bytes };
  }
}

function manifestPaths(manifest:Record<string,unknown>,key:string,baseDir:string):string|undefined {
  const value=manifest[key];
  if (value===undefined) {
    return undefined;
  }
  if (typeof value!=='string' || !value.length) {
    throw new MapFault('contract',`manifest field ${key} must be a non-empty path`);
  }
  return isAbsolute(value)?value:join(baseDir,value);
}

async function atlasCommands(mode:string,args:string[]):Promise<boolean> {
  const stitchModes=['stitch','stitch-tiles','merge-tiles','join-tiles'];
  if (stitchModes.includes(mode)) {
    // `stitch MANIFEST.json` (a JSON file with a "tiles" list) drives file
    // outputs; otherwise all arguments are tile paths and the full report is
    // printed to stdout.
    let manifest:Record<string,unknown>|null=null;
    let manifestPath:string|null=null;
    if (mode==='stitch' && args.length===1 && /\.json$/i.test(args[0]!)) {
      try {
        const parsed=await fromJson(args[0]!,65_536) as unknown;
        if (parsed && typeof parsed==='object' &&
          Array.isArray((parsed as {tiles?:unknown}).tiles)) {
          manifest=parsed as Record<string,unknown>;
          manifestPath=args[0]!;
        }
      } catch {
        // A JSON chart tile or unreadable file falls through to tile loading.
      }
    }
    if (manifest && manifestPath) {
      const listed=manifest.tiles;
      if (!Array.isArray(listed) || listed.length<1 || listed.length>16 ||
        listed.some(item=>typeof item!=='string' || !item.length)) {
        throw new MapFault('contract','stitch manifest requires 1..16 tile paths in "tiles"');
      }
      const baseDir=dirname(manifestPath);
      const inputs=[] as TileInput[];
      for (const entry of listed as string[]) {
        inputs.push(await loadTileInput(isAbsolute(entry)?entry:join(baseDir,entry)));
      }
      const result=stitchTiles(inputs);
      const reportPath=manifestPaths(manifest,'report',baseDir);
      const chartPath=manifestPaths(manifest,'chart',baseDir);
      if (reportPath) {
        await replace(reportPath,JSON.stringify(result,null,2)+'\n');
      }
      if (chartPath) {
        if (!result.chart) {
          throw new MapFault('conflict','no accepted tile chart exists; merged chart was not written');
        }
        await replace(chartPath,encodeChart(result.chart));
      }
      emit({command:'stitch',ok:result.ok,edition:result.edition,stamp:result.stamp,
        tiles:{total:result.tiles.length,accepted:result.accepted.length,rejected:result.rejected.length},
        boundaries:result.boundaries.length,fragments:result.fragments.length,
        exits:result.exits.length,contacts:result.contacts.length,conflicts:result.conflicts.length,
        report:reportPath??null,chart:chartPath??null});
      if (!result.ok) {
        process.exitCode=2;
      }
      return true;
    }
    if (args.length<1) {
      return false;
    }
    const inputs=[] as TileInput[];
    for (const path of args) {
      inputs.push(await loadTileInput(path));
    }
    const result=stitchTiles(inputs);
    emit(result);
    if (!result.ok) {
      process.exitCode=2;
    }
    return true;
  }
  if (mode==='atlas-view') {
    if (args.length!==1) {
      return false;
    }
    const manifestPath=args[0]!;
    const manifest=await fromJson(manifestPath,65_536) as Record<string,unknown>;
    const listed=manifest.tiles;
    if (!Array.isArray(listed) || listed.length<1 || listed.length>16 ||
      listed.some(item=>typeof item!=='string' || !item.length)) {
      throw new MapFault('contract','atlas-view manifest requires 1..16 tile paths in "tiles"');
    }
    const baseDir=dirname(manifestPath);
    const inputs=[] as TileInput[];
    for (const entry of listed as string[]) {
      inputs.push(await loadTileInput(isAbsolute(entry)?entry:join(baseDir,entry)));
    }
    const profilePath=manifestPaths(manifest,'profile',baseDir);
    if (!profilePath) {
      throw new MapFault('contract','atlas-view manifest requires a "profile" path');
    }
    const minuteValue=manifest.minute;
    if (typeof minuteValue!=='number' || !Number.isSafeInteger(minuteValue)) {
      throw new MapFault('contract','atlas-view manifest requires an integer "minute"');
    }
    const worksList=Array.isArray(manifest.works)?manifest.works:[];
    if (worksList.some(item=>typeof item!=='string')) {
      throw new MapFault('contract','atlas-view manifest "works" must be paths');
    }
    const profile=await fromJson(profilePath,16_384);
    const works=[] as Buffer[];
    for (const entry of worksList as string[]) {
      works.push(await bounded(isAbsolute(entry)?entry:join(baseDir,entry),MAX_FILE));
    }
    const {stitch,review}=stitchReview(inputs,works,profile,integer(minuteValue,'observation minute',0,MAX_TIME-1));
    emit({command:'atlas-view',ok:stitch.ok,source:review.stamp,minute:review.minute,
      profile:review.net.profile.name,edition:stitch.edition,
      gates:atlasGateOverview(stitch,review),boundaries:atlasBoundary(stitch,review),
      works:worksSummary(review),
      tiles:stitch.tiles.map(row=>({name:row.name,status:row.status,edition:row.edition,
        rejectionCode:row.rejectionCode??null,detail:row.detail??null})),
      conflicts:stitch.conflicts,contacts:stitch.contacts});
    if (!stitch.ok) {
      process.exitCode=2;
    }
    return true;
  }
  return false;
}

async function main([mode,...args]:string[]) {
  if (!mode||mode==='--help') {
    emit({usage:'npm start -- COMMAND',commands});
    return;
  }
  if (await files(mode,args) || await lookups(mode,args) || await verification(mode,args) ||
      await delivery(mode,args) || await comparison(mode,args) || await atlasCommands(mode,args)) {
    return;
  }
  throw new MapFault('contract','unknown command or incorrect argument count');
}

void main(process.argv.slice(2)).catch((error:unknown)=>{
  emit(error instanceof MapFault ? { error:error.message,kind:error.kind,offset:error.offset }
    : {error:error instanceof Error?error.message:String(error),kind:'io'});
  process.exitCode=1;
});
