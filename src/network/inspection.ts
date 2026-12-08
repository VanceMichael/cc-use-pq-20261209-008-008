import { identifier, integer, MapFault } from '../format/binary.js';
import type { Route, RouteMap } from './routes.js';
import { shortest } from './routes.js';

export function itinerary(net:RouteMap, stops:string[], maximum:number) {
  integer(stops.length,'checkpoints',2,20);
  const bound=integer(maximum,'maximum distance',1,1_000_000);
  const names=stops.map(x=>identifier(x,'checkpoint'));
  const itineraries:Route[]=[];
  let distance=0;
  let cost=0;
  for (let i=1;i<names.length;i+=1) {
    const from=names[i-1];
    const to=names[i];
    const result=shortest(net,from,to);
    if (!result) {
      return {complete:false, reason:'disconnected',from,to,distance,cost,itineraries,remaining:names.slice(i)};
    }
    itineraries.push(result);
    distance+=result.distance;
    cost+=result.cost;
  }
  return {complete:distance<=bound, reason:distance<=bound ? null : 'distance budget',
    distance,cost,itineraries,remaining:[]};
}

export function accessPairs(net:RouteMap,maximumValue:number) {
  const maximum=integer(maximumValue,'gate distance limit',1,1_000_000);
  const gates=net.chart.vertices.filter(v=>v.kind==='gate').map(v=>v.id);
  const rests=net.chart.vertices.filter(v=>v.kind==='rest').map(v=>v.id);
  if (gates.length*rests.length>400) {
    throw new MapFault('capacity','gate-to-rest analysis exceeds pair budget');
  }
  return gates.map(gate=>{
    const visits=rests.map(stop=>{
      const there=shortest(net,gate,stop);
      const back=shortest(net,stop,gate);
      const distance=there && back ? there.distance+back.distance : null;
      return {stop, there,back,total:distance,within:distance!==null && distance<=maximum};
    });
    const usable=visits.filter(v=>v.within).sort((a,b)=>a.total!-b.total!||a.stop.localeCompare(b.stop));
    return {gate,nearest:usable[0]?.stop??null,visits};
  });
}
