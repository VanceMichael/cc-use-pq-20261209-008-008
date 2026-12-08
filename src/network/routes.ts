import { identifier, integer, MapFault } from '../format/binary.js';
import type { FrozenChart, Trail } from '../format/trails.js';
import { assess, type Exclusion, type State, type Profile } from './plan.js';

interface Hop {
  from:string;
  to:string;
  trail:Trail;
  cost:number;
}

interface Candidate {
  end:string;
  score:number;
  pathKey:string;
}

export interface Route {
  from:string;
  to:string;
  distance:number;
  cost:number;
  steps:{ trail:string; from:string; to:string; distance:number; cost:number }[];
}

interface Entry {
  state:State;
  reason:Exclusion[];
}

export interface RouteMap {
  chart:FrozenChart;
  profile:Profile;
  adjacency:Map<string,Hop[]>;
  considered:Map<string,Entry>;
}

function price(edge:Trail):number {
  const coefficient = edge.surface==='paved' ? 10 : edge.surface==='boardwalk' ? 11 : 13;
  return edge.distance*coefficient + Math.ceil(edge.incline*edge.distance/100);
}

export function routeMap(chart:FrozenChart,states:Map<string,State>,profile:Profile):RouteMap {
  const adjacency=new Map<string,Hop[]>(chart.vertices.map(v=>[v.id,[]]));
  const considered=new Map<string,Entry>();
  for (const state of states.values()) {
    const trail=state.trail;
    const reason=assess(state,profile);
    considered.set(trail.id,{state,reason});
    if (!reason.length) {
      const cost=price(trail);
      adjacency.get(trail.from)!.push({from:trail.from,to:trail.to,trail,cost});
      if (!trail.oneway) {
        adjacency.get(trail.to)!.push({from:trail.to,to:trail.from,trail,cost});
      }
    }
  }
  return {chart,profile,adjacency,considered};
}

function precedes(a:Candidate,b:Candidate):boolean {
  return a.score<b.score || a.score===b.score && a.pathKey<b.pathKey;
}

class Agenda {
  private readonly items:Candidate[]=[];

  push(item:Candidate):void {
    let i=this.items.length;
    this.items.push(item);
    while (i>0) {
      const p=(i-1)>>1;
      if (!precedes(item,this.items[p])) {
        break;
      }
      this.items[i]=this.items[p];
      i=p;
    }
    this.items[i]=item;
  }

  next():Candidate|undefined {
    const head=this.items[0];
    const tail=this.items.pop();
    if (!head || !tail || !this.items.length) {
      return head;
    }
    let pos=0;
    while (pos*2+1<this.items.length) {
      let child=pos*2+1;
      if (child+1<this.items.length && precedes(this.items[child+1],this.items[child])) {
        child+=1;
      }
      if (!precedes(this.items[child],tail)) {
        break;
      }
      this.items[pos]=this.items[child];
      pos=child;
    }
    this.items[pos]=tail;
    return head;
  }
}

function requireVertex(net:RouteMap,id:string):string {
  const value=identifier(id,'vertex');
  if (!net.adjacency.has(value)) {
    throw new MapFault('unknown',`vertex ${value} is outside this chart`);
  }
  return value;
}

function traverse(net:RouteMap,from:string,destination?:string,exclude='') {
  requireVertex(net,from);
  const agenda=new Agenda();
  const origin={ end:from,score:0,pathKey:'' };
  agenda.push(origin);
  const best=new Map<string,Candidate>([[from,origin]]);
  const arrivals=new Map<string,Hop>();
  const settled=new Set<string>();
  for (let next=agenda.next();next;next=agenda.next()) {
    if (best.get(next.end)!==next || settled.has(next.end)) {
      continue;
    }
    settled.add(next.end);
    if (next.end===destination) {
      break;
    }
    for (const step of net.adjacency.get(next.end)!) {
      if (step.trail.id===exclude || settled.has(step.to)) {
        continue;
      }
      const visited={end:step.to,score:next.score+step.cost,pathKey:next.pathKey+'/'+step.trail.id};
      const old=best.get(step.to);
      if (!old || precedes(visited,old)) {
        best.set(step.to,visited);
        arrivals.set(step.to,step);
        agenda.push(visited);
      }
    }
  }
  return {settled,arrivals};
}

export function shortest(net:RouteMap,from:string,to:string,exclude=''):Route|null {
  requireVertex(net,to);
  const {settled,arrivals}=traverse(net,from,to,exclude);
  if (!settled.has(to)) {
    return null;
  }
  const steps:Route['steps']=[];
  let cursor=to;
  let distance=0;
  let cost=0;
  while (cursor!==from) {
    const step=arrivals.get(cursor)!;
    steps.push({trail:step.trail.id,from:step.from,to:step.to,distance:step.trail.distance,cost:step.cost});
    cursor=step.from;
    distance+=step.trail.distance;
    cost+=step.cost;
  }
  return {from,to,cost,distance,steps:steps.reverse()};
}

export function reachable(net:RouteMap,origin:string) {
  const {settled}=traverse(net,origin);
  const reached=[...settled].sort();
  const missing=net.chart.vertices.map(v=>v.id).filter(id=>!settled.has(id));
  const frontier=[];
  for (const [key,{state,reason}] of net.considered) {
    const {trail}=state;
    if (settled.has(trail.from) && !settled.has(trail.to) && reason.length ||
        settled.has(trail.to) && !settled.has(trail.from) && (reason.length || trail.oneway)) {
      frontier.push({trail:key,from:trail.from,to:trail.to,reason,
        directionOnly:trail.oneway && settled.has(trail.to)});
    }
  }
  return {origin,reached,missing,frontier};
}

export function substitutes(net:RouteMap,from:string,to:string,limit:number):Route[] {
  integer(limit,'alternative limit',1,8);
  const original=shortest(net,from,to);
  if (!original) {
    return [];
  }
  const found=new Map<string,Route>([[original.steps.map(x=>x.trail).join('/'),original]]);
  for (const step of original.steps.slice(0,32)) {
    const next=shortest(net,from,to,step.trail);
    if (next) {
      found.set(next.steps.map(x=>x.trail).join('/'),next);
    }
  }
  return [...found.entries()].sort(([a,left],[b,right])=>left.cost-right.cost || a.localeCompare(b))
    .slice(0,limit).map(([,route])=>route);
}
