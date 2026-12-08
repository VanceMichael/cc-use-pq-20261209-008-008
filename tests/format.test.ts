import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hash, MapFault, MAX_FILE, Reader, Writer } from '../src/format/binary.js';
import { decodeChart, encodeChart, parseChart } from '../src/format/trails.js';
import { decodeWorks, encodeWorks, parseWorks } from '../src/format/works.js';
import { chart, chartFile, works, workFile } from '../examples/fixtures.js';

function signed(bytes:Buffer):Buffer {
  const body=bytes.subarray(0,-32);
  return Buffer.concat([body,hash(body)]);
}

test('chart writes canonical vertex and trail ordering without changing any physical attributes',()=>{
  const published=chartFile();
  const decoded=decodeChart(published);
  const {fingerprint,...rest}=decoded;
  assert.equal(fingerprint,published.subarray(-32).toString('hex'));
  assert.deepEqual(rest,parseChart(chart));
  assert.deepEqual(encodeChart(rest),published);
  assert.deepEqual(encodeChart({...chart,vertices:[...chart.vertices].reverse(),trails:[...chart.trails].reverse()}),published);
  assert.equal(decoded.trails.find(x=>x.id==='timed')?.oneway,true);
  assert.equal(decoded.vertices.find(x=>x.id==='west')?.label,'西入口');
});

test('every truncated prefix of either valid file is rejected inside the parser',()=>{
  for (const [bytes,parse] of [[chartFile(),decodeChart],[workFile(),decodeWorks]] as const) {
    for (let length=0;length<bytes.length;length+=1) {
      assert.throws(()=>parse(bytes.subarray(0,length)),e=>e instanceof MapFault && e.kind==='format');
    }
    assert.ok(parse(bytes).fingerprint);
  }
  assert.throws(()=>decodeChart(Buffer.alloc(MAX_FILE+1)),e=>e instanceof MapFault && e.kind==='capacity');
  assert.throws(()=>decodeWorks(Buffer.alloc(MAX_FILE+1)),e=>e instanceof MapFault && e.kind==='capacity');
});

test('outer envelopes distinguish format errors before returning any chart',()=>{
  const base=chartFile();
  const edit=(offset:number)=>{
    const result=Buffer.from(base);
    result[offset]^=1;
    return result;
  };
  assert.throws(()=>decodeChart(edit(0)),/file identifier/);
  assert.throws(()=>decodeChart(edit(4)),/version/);
  assert.throws(()=>decodeChart(edit(5)),/flags/);
  assert.throws(()=>decodeChart(edit(9)),/declared length/);
  assert.throws(()=>decodeChart(edit(14)),/checksum/);
  assert.throws(()=>decodeChart(Buffer.concat([base,Buffer.of(0)])),/declared length/);
  assert.throws(()=>decodeChart(workFile()),/file identifier/);
  assert.throws(()=>decodeWorks(base),/file identifier/);
});

test('updated checksum cannot bless an invalid nested vertex or unknown flags',()=>{
  const base=chartFile();
  const start=10+1+chart.edition.length+4;
  const oversized=Buffer.from(base);
  oversized.writeUInt16BE(127,start);
  assert.throws(()=>decodeChart(signed(oversized)),/vertex frame size/);
  const wrong=Buffer.from(base);
  const tail=start+2+wrong.readUInt16BE(start)-1;
  wrong[tail]=255;
  assert.throws(()=>decodeChart(signed(wrong)),/vertex kind/);
  const extended=Buffer.from(base);
  extended.writeUInt16BE(extended.readUInt16BE(start)+1,start);
  assert.throws(()=>decodeChart(signed(extended)),/extra bytes/);
  const broken=Buffer.from(base);
  broken[start+3]=255;
  assert.throws(()=>decodeChart(signed(broken)),/UTF-8/);
});

test('work records preserve half-open bounds and distinguish closure zero width',()=>{
  const encoded=workFile();
  const {fingerprint,...decoded}=decodeWorks(encoded);
  assert.deepEqual(decoded,parseWorks(works));
  assert.equal(encoded.subarray(-32).toString('hex'),fingerprint);
  assert.equal(decoded.orders[0].width,130);
  assert.equal(decoded.orders[1].width,0);
  const empty=encodeWorks({...works,orders:[]});
  assert.equal(decodeWorks(empty).orders.length,0);
});

test('works check declared record size and required UTF-8 captions independently',()=>{
  const bytes=workFile();
  const start=10+1+works.edition.length+1+works.name.length+2;
  const raised=Buffer.from(bytes);
  raised.writeUInt16BE(205,start);
  assert.throws(()=>decodeWorks(signed(raised)),/unexpected end of field|extra bytes/);
  const caption=Buffer.from(bytes);
  caption[start+2+caption.readUInt16BE(start)-1]=255;
  assert.throws(()=>decodeWorks(signed(caption)),/UTF-8/);
  const alter=Buffer.from(bytes);
  alter.writeUInt16BE(0,start);
  assert.throws(()=>decodeWorks(signed(alter)),/section size/);
});

test('editor detects duplicate topology and malformed geometry at ingestion',()=>{
  assert.throws(()=>encodeChart({...chart,vertices:[chart.vertices[0],chart.vertices[0]]}),/duplicate vertex/);
  assert.throws(()=>encodeChart({...chart,trails:[chart.trails[0],chart.trails[0]]}),/duplicate trail/);
  assert.throws(()=>encodeChart({...chart,trails:[{...chart.trails[0],to:'absent'}]}),/invalid endpoints/);
  assert.throws(()=>encodeChart({...chart,trails:[{...chart.trails[0],to:chart.trails[0].from}]}),/invalid endpoints/);
  assert.throws(()=>encodeChart({...chart,trails:[{...chart.trails[0],surface:'mud'}]}),/unsupported surface/);
  assert.throws(()=>encodeChart({...chart,trails:[{...chart.trails[0],oneway:'yes'}]}),/boolean/);
  assert.throws(()=>encodeChart({...chart,vertices:[{...chart.vertices[0],label:' bad '},...chart.vertices.slice(1)]}),
    /empty, too long/);
});

test('work editor rejects bad coverage, elapsed clock and repeated identity',()=>{
  const start=works.orders[0];
  assert.throws(()=>encodeWorks({...works,orders:[start,{...start}]}),/order appears more than once/);
  assert.throws(()=>encodeWorks({...works,orders:[{...start,until:start.start}]}),/work end/);
  assert.throws(()=>encodeWorks({...works,orders:[{...start,width:90}]}),/closed width/);
  assert.throws(()=>encodeWorks({...works,orders:[{...start,action:'avoid'}]}),/work restriction/);
  assert.throws(()=>encodeWorks({...works,orders:[{...start,action:'narrow',width:0}]}),/work width/);
  assert.throws(()=>encodeWorks({...works,orders:[{...start,note:'测'.repeat(55)}]}),/too long/);
});

test('sample corruptions damage the file without putting the decoder into a different state',()=>{
  const initial=chartFile();
  let state=473;
  for (let count=0;count<150;count+=1) {
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const malformed=Buffer.from(initial);
    malformed[state%initial.length]^=1<<(state%8);
    assert.throws(()=>decodeChart(malformed),e=>e instanceof MapFault);
  }
  assert.equal(decodeChart(initial).edition,chart.edition);
});

test('binary cursor offsets and write limits agree on nested frames',()=>{
  const parent=new Writer();
  parent.u8(5);
  parent.u16(1024);
  parent.u32(4_000_000);
  parent.i32(-45);
  parent.id('east','vertex');
  parent.title('临时通道','label',60);
  const input=new Reader(parent.bytes(),50);
  assert.equal(input.u8(),5);
  const inner=input.section(2);
  assert.equal(inner.u16(),1024);
  assert.throws(()=>inner.u8(),e=>e instanceof MapFault && e.offset===53);
  inner.end();
  assert.equal(input.u32(),4_000_000);
  assert.equal(input.i32(),-45);
  assert.equal(input.id('vertex'),'east');
  assert.equal(input.title('label',60),'临时通道');
  input.end();
  assert.throws(()=>parent.u8(256),/integer/);
});
