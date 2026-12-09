import { hash, identifier, integer, MapFault } from '../format/binary.js';
import { decodeChart, MAX_TIME, type FrozenChart } from '../format/trails.js';
import { decodeWorks, type FrozenWorks } from '../format/works.js';
import { parseProfile, restrictions } from '../network/plan.js';
import { reachable, routeMap, shortest, substitutes, type RouteMap } from '../network/routes.js';

export function assemble(chart:Buffer, works:Buffer[], profile:unknown, minute:number) {
  const frozen=decodeChart(chart);
  const overlays=works.map(decodeWorks);
  return assembleSources(frozen,overlays,profile,minute);
}

export function assembleFrozen(chart:FrozenChart, works:Buffer[], profile:unknown, minute:number) {
  const overlays=works.map(decodeWorks);
  return assembleSources(chart,overlays,profile,minute);
}

function assembleSources(chart:FrozenChart,works:FrozenWorks[],profile:unknown,minute:number) {
  const policy=parseProfile(profile);
  const net=routeMap(chart,restrictions(chart,works,minute),policy);
  const workSources=[...new Set(works.map(source=>source.fingerprint))].sort();
  const stamp=hash(JSON.stringify([chart.fingerprint,workSources,policy,minute])).toString('hex');
  return {net,minute,stamp,workSources};
}

export type Review = ReturnType<typeof assemble>;

export function corridor(review:Review, from:string,to:string,alternatives=1) {
  const primary=shortest(review.net,from,to);
  const graph=reachable(review.net,from);
  return { source:review.stamp,minute:review.minute,profile:review.net.profile.name,
    chart:review.net.chart.fingerprint,works:review.workSources,primary,
    alternatives:primary ? substitutes(review.net,from,to,alternatives) : [],
    unexplored:graph.missing,frontier:graph.frontier };
}

export function explainTrail(review:Review, trail:string) {
  const found=review.net.considered.get(identifier(trail,'trail'));
  if (!found) {
    throw new MapFault('unknown',`trail ${trail} is outside this chart`);
  }
  const {state,reason}=found;
  return {trail:state.trail,minute:review.minute,source:review.stamp,countsAsOpen:reason.length===0,
    width:state.width,restrictions:reason,orders:state.orders};
}

export function compareReviews(before:Review,after:Review,from:string,to:string) {
  if (before.net.chart.fingerprint!==after.net.chart.fingerprint) {
    throw new MapFault('conflict','comparison requires matching frozen charts');
  }
  const old=shortest(before.net,from,to);
  const current=shortest(after.net,from,to);
  const changed=[];
  for (const [id,entry] of before.net.considered) {
    const next=after.net.considered.get(id)!;
    const left=entry.reason.map(reason=>reason.type);
    const right=next.reason.map(reason=>reason.type);
    if (left.join()!==right.join() || entry.state.width!==next.state.width ||
        entry.state.orders.map(row=>row.id).join()!==next.state.orders.map(row=>row.id).join()) {
      changed.push({trail:id,before:left,after:right,width:[entry.state.width,next.state.width],
        sources:[entry.state.orders.map(x=>x.id),next.state.orders.map(x=>x.id)]});
    }
  }
  return { from,to,before:before.stamp,after:after.stamp,old,current,changed };
}

export function gateOverview(review:Review) {
  const {net}=review;
  const stops=net.chart.vertices.filter(v=>v.kind==='rest').map(v=>v.id);
  return net.chart.vertices.filter(v=>v.kind==='gate').map(gate=>{
    const info=reachable(net,gate.id);
    const reached=new Set(info.reached);
    return {gate:gate.id,stops:stops.filter(id=>reached.has(id)),reached:info.reached.length,
      separated:info.missing.length,frontier:info.frontier};
  });
}

export function inspectMinutes(
  chartBytes:Buffer,worksBytes:Buffer[],profile:unknown,from:string,to:string,start:number,end:number,
) {
  integer(start,'interval start',0,MAX_TIME-1);
  integer(end,'interval end',start+1,MAX_TIME);
  const chart=decodeChart(chartBytes);
  const works=worksBytes.map(decodeWorks);
  const times=new Set([start,end]);
  for (const order of works.flatMap(file=>file.orders)) {
    if (order.start>start && order.start<end) {
      times.add(order.start);
    }
    if (order.until>start && order.until<end) {
      times.add(order.until);
    }
    if (times.size>130) {
      throw new MapFault('capacity','comparison interval has too many works boundaries');
    }
  }
  const ticks=[...times].sort((a,b)=>a-b);
  return ticks.slice(0,-1).map((when,index)=>{
    const review=assembleSources(chart,works,profile,when);
    const route=shortest(review.net,from,to);
    return {start:when,end:ticks[index+1],source:review.stamp,route,
      frontier:route ? [] : reachable(review.net,from).frontier};
  });
}

export function inspectWalk(net:RouteMap,from:string,trails:string[]) {
  if (!net.adjacency.has(identifier(from,'start vertex'))) {
    throw new MapFault('unknown',`vertex ${from} is outside this chart`);
  }
  integer(trails.length,'walk length',1,160);
  let current=from;
  let distance=0;
  const visited=[current];
  for (const [index,selected] of trails.entries()) {
    const id=identifier(selected,'trail');
    const considered=net.considered.get(id);
    if (!considered) {
      return {valid:false,visited,distance,offending:id,index,cause:'unknown trail',restrictions:[]};
    }
    const found=net.adjacency.get(current)!.find(step=>step.trail.id===id);
    if (!found) {
      const edgesMatch=considered.state.trail.from===current || considered.state.trail.to===current;
      return {valid:false,visited,distance,offending:id,index,
        cause:edgesMatch ? considered.reason.length ? 'restricted' : 'reverse direction' : 'disconnected',
        restrictions:considered.reason};
    }
    current=found.to;
    visited.push(current);
    distance+=found.trail.distance;
  }
  return {valid:true,visited,distance,destination:current};
}
