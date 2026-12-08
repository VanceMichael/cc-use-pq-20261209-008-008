import type { Review } from './review.js';
import type { State } from '../network/plan.js';

function undirected(states:State[]) {
  const index=new Map<string,Set<string>>();
  for (const {trail} of states) {
    const a=index.get(trail.from)??new Set();
    const b=index.get(trail.to)??new Set();
    a.add(trail.to);
    b.add(trail.from);
    index.set(trail.from,a);
    index.set(trail.to,b);
  }
  return index;
}

export function networkIslands(review:Review) {
  const { net }=review;
  const index=undirected([...net.considered.values()].filter(row=>!row.reason.length).map(row=>row.state));
  const unseen=new Set(net.chart.vertices.map(v=>v.id));
  const mapped=new Map(net.chart.vertices.map(v=>[v.id,v.kind]));
  const components=[];
  for (const start of unseen) {
    unseen.delete(start);
    const vertices=[start];
    for (let head=0;head<vertices.length;head+=1) {
      for (const next of index.get(vertices[head])??[]) {
        if (unseen.delete(next)) {
          vertices.push(next);
        }
      }
    }
    vertices.sort();
    components.push({vertices,gates:vertices.filter(x=>mapped.get(x)==='gate'),
      rest:vertices.filter(x=>mapped.get(x)==='rest')});
  }
  return {source:review.stamp, minute:review.minute,profile:net.profile.name, components};
}

export function worksSummary(review:Review) {
  const blocked={closed:0,width:0,slope:0,surface:0,bridge:0};
  const work=new Map<string,{id:string;trail:string;width:number;distance:number;used:boolean}>();
  let unrestricted=0;
  let length=0;
  for (const {state,reason} of review.net.considered.values()) {
    if (!reason.length) {
      unrestricted+=1;
      length+=state.trail.distance;
    }
    for (const item of reason) {
      blocked[item.type]+=1;
    }
    for (const item of state.orders) {
      work.set(item.id,{id:item.id,trail:item.trail,width:item.width,distance:state.trail.distance,
        used:reason.some(r=>r.orders.includes(item.id))});
    }
  }
  return {source:review.stamp,unrestricted,length,blocked,work:[...work.values()].sort((a,b)=>a.id.localeCompare(b.id))};
}
