import { MapFault } from '../format/binary.js';
import type { FrozenChart, Trail, Vertex } from '../format/trails.js';
import type { Review } from './review.js';
import { reachable, shortest } from '../network/routes.js';

interface FieldsChanged {
  field:string;
  previous:unknown;
  current:unknown;
}

function values<T extends object>(before:T,after:T,keys:(keyof T)[]):FieldsChanged[] {
  return keys.flatMap(field=>before[field]===after[field]?[]:[
    {field:String(field),previous:before[field],current:after[field]},
  ]);
}

function changes<T extends {id:string}>(before:T[],after:T[],columns:(keyof T)[]) {
  const prior=new Map(before.map(row=>[row.id,row]));
  const latest=new Map(after.map(row=>[row.id,row]));
  const added=after.filter(row=>!prior.has(row.id));
  const removed=before.filter(row=>!latest.has(row.id));
  const updated=after.flatMap(row=>{
    const last=prior.get(row.id);
    if (!last) {
      return [];
    }
    const fields=values(last,row,columns);
    return fields.length ? [{id:row.id,fields}] : [];
  });
  return {added,removed,updated};
}

export function graphDifference(before:FrozenChart,after:FrozenChart) {
  const vertexKeys:(keyof Vertex)[]=['label','x','y','kind'];
  const trailKeys:(keyof Trail)[]=['from','to','distance','width','incline','surface','setting','oneway'];
  return { old:{edition:before.edition,source:before.fingerprint},next:{edition:after.edition,source:after.fingerprint},
    vertices:changes(before.vertices,after.vertices,vertexKeys),trails:changes(before.trails,after.trails,trailKeys) };
}

function split<T>(before:T[],after:T[]) {
  const previous=new Set(before);
  const latest=new Set(after);
  return {newly:after.filter(item=>!previous.has(item)),formerly:before.filter(item=>!latest.has(item))};
}

export function entranceChanges(before:Review,after:Review) {
  if (before.minute!==after.minute || JSON.stringify(before.net.profile)!==JSON.stringify(after.net.profile)) {
    throw new MapFault('conflict','edition comparison needs one shared observation minute and policy');
  }
  const left=new Map(before.net.chart.vertices.filter(v=>v.kind==='gate').map(v=>[v.id,v]));
  const right=new Map(after.net.chart.vertices.filter(v=>v.kind==='gate').map(v=>[v.id,v]));
  const leftStops=new Set(before.net.chart.vertices.filter(v=>v.kind==='rest').map(v=>v.id));
  const rightStops=new Set(after.net.chart.vertices.filter(v=>v.kind==='rest').map(v=>v.id));
  return [...new Set([...left.keys(),...right.keys()])].sort().map(gate=>{
    const previous=left.has(gate) ? reachable(before.net,gate).reached : [];
    const current=right.has(gate) ? reachable(after.net,gate).reached : [];
    return {gate,registered:[left.has(gate),right.has(gate)],vertices:split(previous,current),
      rest:split(previous.filter(v=>leftStops.has(v)),current.filter(v=>rightStops.has(v)))};
  });
}

export function editionReview(before:Review,after:Review) {
  return {graph:graphDifference(before.net.chart,after.net.chart),
    inputs:{old:before.stamp,new:after.stamp},entrances:entranceChanges(before,after)};
}

export function compareRest(before:Review,after:Review,origin:string,stop:string) {
  const reports=[before,after].map(state=>{
    const maybe=state.net.chart.vertices.find(row=>row.id===stop);
    if (!maybe || maybe.kind!=='rest' || !state.net.adjacency.has(origin)) {
      return {source:state.stamp,registered:false,arrival:null,return:null};
    }
    return {source:state.stamp,registered:true,arrival:shortest(state.net,origin,stop),
      return:shortest(state.net,stop,origin)};
  });
  const [left,right]=reports;
  return {origin,stop,before:left,after:right,changed:JSON.stringify({...left,source:''})!==
    JSON.stringify({...right,source:''})};
}
