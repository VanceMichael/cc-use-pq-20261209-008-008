import { identifier, integer, MapFault } from '../format/binary.js';
import type { Trail, Vertex } from '../format/trails.js';
import type { Review } from './review.js';
import { gateOverview } from './review.js';
import type { StitchResult } from './stitch.js';

export {
  stitchTiles, mergeTiles, combineTiles, joinTiles, stitchCharts, stitchAtlas,
  mergeAtlas, combineAtlas, stitchSheets, mergeTileCharts, atlasStitch,
  stitchReview, reviewTile,
} from './stitch.js';
export type {
  StitchResult, StitchOptions, StitchReview, TileInput, TileReport, TileDescriptor,
  BoundaryReport, SeamReport, FragmentReport, SharedVertexReport, SharedTrailReport,
  ExitReport, GeometricContact, StitchConflict,
} from './stitch.js';

interface Area {
  minX:number;
  maxX:number;
  minY:number;
  maxY:number;
}

function normalize(value:Area):Area {
  const minX=integer(value.minX,'minimum x',-1_000_000,1_000_000);
  const minY=integer(value.minY,'minimum y',-1_000_000,1_000_000);
  const maxX=integer(value.maxX,'maximum x',minX,1_000_000);
  const maxY=integer(value.maxY,'maximum y',minY,1_000_000);
  return {minX,minY,maxX,maxY};
}

function inside(point:Vertex,area:Area):boolean {
  return area.minX<=point.x && point.x<=area.maxX && area.minY<=point.y && point.y<=area.maxY;
}

function sign(ax:number,ay:number,bx:number,by:number,cx:number,cy:number):number {
  return Math.sign((bx-ax)*(cy-ay)-(by-ay)*(cx-ax));
}

type Point=[number,number];

function cross(a:Point,b:Point,c:Point,d:Point):boolean {
  if (Math.max(a[0],b[0])<Math.min(c[0],d[0]) ||
      Math.max(c[0],d[0])<Math.min(a[0],b[0]) ||
      Math.max(a[1],b[1])<Math.min(c[1],d[1]) ||
      Math.max(c[1],d[1])<Math.min(a[1],b[1])) {
    return false;
  }
  return sign(...a,...b,...c)*sign(...a,...b,...d)<=0 &&
    sign(...c,...d,...a)*sign(...c,...d,...b)<=0;
}

function touches(a:Vertex,b:Vertex,area:Area):boolean {
  if (inside(a,area)||inside(b,area)) {
    return true;
  }
  const original:Point=[a.x,a.y];
  const end:Point=[b.x,b.y];
  const corners:Point[]=[
    [area.minX,area.minY],[area.minX,area.maxY],[area.maxX,area.maxY],[area.maxX,area.minY],
  ];
  return corners.some((point,i)=>cross(original,end,point,corners[(i+1)%corners.length]));
}

export function mapTile(review:Review,areaValue:Area) {
  const area=normalize(areaValue);
  const vertices=new Map(review.net.chart.vertices.map(vertex=>[vertex.id,vertex]));
  const points=[...vertices.values()].filter(vertex=>inside(vertex,area));
  const owned=new Set(points.map(v=>v.id));
  const edges=[];
  const references=new Set<string>();
  for (const {state,reason} of review.net.considered.values()) {
    const trail=state.trail;
    if (touches(vertices.get(trail.from)!,vertices.get(trail.to)!,area)) {
      edges.push({trail,restricted:reason,width:state.width});
      if (!owned.has(trail.from)) {
        references.add(trail.from);
      }
      if (!owned.has(trail.to)) {
        references.add(trail.to);
      }
    }
  }
  return {source:review.stamp,area,points,edges,references:[...references].sort().map(id=>vertices.get(id)!)};
}

function axes(trail:Trail, vertices:Map<string,Vertex>) {
  const a=vertices.get(trail.from)!;
  const b=vertices.get(trail.to)!;
  return {a,b};
}

function squared(ax:number,ay:number,bx:number,by:number):number {
  return (ax-bx)**2 + (ay-by)**2;
}

function proximity(x:number,y:number,a:Vertex,b:Vertex) {
  const len=squared(a.x,a.y,b.x,b.y);
  const ratio=len ? Math.max(0,Math.min(1,((x-a.x)*(b.x-a.x)+(y-a.y)*(b.y-a.y))/len)) : 0;
  const point={x:a.x+ratio*(b.x-a.x),y:a.y+ratio*(b.y-a.y)};
  return {point,offset:ratio,squaredDistance:squared(x,y,point.x,point.y)};
}

export function nearby(review:Review,xValue:number,yValue:number,limitValue:number,includeRestricted:boolean) {
  const x=integer(xValue,'x',-1_000_000,1_000_000);
  const y=integer(yValue,'y',-1_000_000,1_000_000);
  const limit=integer(limitValue,'trail limit',1,25);
  const vertices=new Map(review.net.chart.vertices.map(row=>[row.id,row]));
  const scored=[];
  for (const {state,reason} of review.net.considered.values()) {
    if (includeRestricted || !reason.length) {
      const {a,b}=axes(state.trail,vertices);
      scored.push({id:state.trail.id,from:a.id,to:b.id,restriction:reason,...proximity(x,y,a,b)});
    }
  }
  scored.sort((a,b)=>a.squaredDistance-b.squaredDistance||a.id.localeCompare(b.id));
  return {source:review.stamp, location:{x,y},trails:scored.slice(0,limit)};
}

export function junction(review:Review,idValue:string) {
  const id=identifier(idValue,'junction identity');
  const vertex=review.net.chart.vertices.find(v=>v.id===id);
  if (!vertex) {
    throw new MapFault('unknown',`junction ${id} not found`);
  }
  const links=[];
  for (const {state,reason} of review.net.considered.values()) {
    const {trail}=state;
    if (trail.from===id || trail.to===id) {
      links.push({ trail:trail.id, adjacent:trail.from===id?trail.to:trail.from,
        away:!reason.length && (!trail.oneway||trail.from===id),
        towards:!reason.length && (!trail.oneway||trail.to===id), restriction:reason, width:state.width });
    }
  }
  return {source:review.stamp,vertex,links};
}

/**
 * One row per *physical* gate in the stitched atlas: a gate registered by both
 * adjacent sheets collapses to a single row with both sources, so the same
 * exit is never counted twice.
 */
export function atlasGateOverview(stitch:StitchResult, review:Review) {
  const provenance=new Map(stitch.exits.map(exit=>[exit.id,exit]));
  return gateOverview(review).map(row=>{
    const exit=provenance.get(row.gate);
    return { ...row, shared:exit?.shared??false, sources:exit?.sources??[review.net.chart.edition] };
  });
}

/**
 * Query every registered boundary node through the merged route map and pair
 * the result with each sheet's local side. Querying from either side of the
 * seam therefore resolves the same node id while `away`/`towards` keep the
 * registered bidirectional or one-way obligations.
 */
export function atlasBoundary(stitch:StitchResult, review:Review) {
  return stitch.seams.map(seam=>({
    node:seam.node,
    status:seam.status,
    tiles:seam.tiles,
    sides:seam.sides,
    query:junction(review,seam.node),
  }));
}
