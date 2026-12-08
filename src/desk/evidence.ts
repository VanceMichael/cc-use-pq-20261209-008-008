import { hash, identifier, MapFault } from '../format/binary.js';
import { explainTrail, inspectWalk, type Review } from './review.js';

export interface WalkSlip {
  source:string;
  chart:string;
  profile:string;
  works:string[];
  minute:number;
  origin:string;
  trails:string[];
  distance:number;
  end:string;
  checksum:string;
}

function tuple(value:Omit<WalkSlip,'checksum'>) {
  return [value.source,value.chart,value.profile,value.works,value.minute,value.origin,
    value.trails,value.distance,value.end];
}

export function markWalk(review:Review, origin:string, trailIds:string[]):WalkSlip {
  const observation=inspectWalk(review.net,origin,trailIds);
  if (!observation.valid || !observation.destination) {
    throw new MapFault('conflict',`walk could not be verified: ${observation.cause}`);
  }
  const slip={ source:review.stamp,chart:review.net.chart.fingerprint,profile:review.net.profile.name,
    works:review.workSources,minute:review.minute,origin,trails:[...trailIds],distance:observation.distance,
    end:observation.destination };
  return {...slip,checksum:hash(JSON.stringify(tuple(slip))).toString('hex')};
}

function slipFields(receipt:unknown):WalkSlip {
  if (!receipt || typeof receipt!=='object' || Array.isArray(receipt)) {
    throw new MapFault('contract','walk slip must be an object');
  }
  const value=receipt as WalkSlip;
  if (typeof value.checksum!=='string' || typeof value.source!=='string' || !Array.isArray(value.trails)) {
    throw new MapFault('contract','walk slip lacks evidence fields');
  }
  return value;
}

export function validateSlip(review:Review, receipt:unknown) {
  const value=slipFields(receipt);
  const digest=hash(JSON.stringify(tuple(value))).toString('hex');
  if (value.checksum!==digest) {
    return {ok:false,reason:'slip checksum differs'};
  }
  if (value.source!==review.stamp) {
    return {ok:false,reason:'slip has different source inputs'};
  }
  const correct=markWalk(review,value.origin,value.trails);
  return {ok:correct.checksum===digest, reason:correct.checksum===digest ? null : 'walk result differs',
    checkedTrails:correct.trails.length, distance:correct.distance};
}

export function closureNotice(review:Review,trailIds:string[]) {
  if (new Set(trailIds).size!==trailIds.length) {
    throw new MapFault('conflict','a trail may appear once in the notice');
  }
  const entries=trailIds.map(value=>explainTrail(review,identifier(value,'trail')));
  return {source:review.stamp,minute:review.minute,entries,available:entries.filter(row=>row.countsAsOpen).length,
    restricted:entries.filter(row=>!row.countsAsOpen).length};
}
