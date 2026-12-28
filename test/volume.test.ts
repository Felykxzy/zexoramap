import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const page = readFileSync(new URL('../public/iso.html', import.meta.url), 'utf8');
const start = page.indexOf('function volumeData()');
const code = page.slice(start, page.indexOf('const frag3=', start));

function fixture(openSky=false) {
  const N=8,H=12,data=new Uint16Array(N*N*H);
  const index=(x:number,y:number,z:number)=>x+z*N+y*N*N;
  for(let y=0;y<9;y++)data.fill(1,y*64,(y+1)*64);
  for(let y=3;y<(openSky?9:6);y++)for(let x=1;x<7;x++)data[index(x,y,3)]=0;
  data[index(2,2,3)]=2;
  data[index(5,2,3)]=3;
  const heights=new Int16Array(64).fill(8);
  const packed: Uint32Array=runInNewContext(code+';volumeData().packed',{
    N,H,data,heights,names:['air','stone','water','lava'],water:2,
    plants:new Set(),glassIds:new Set(),sprite:()=>new Uint32Array(256)
  });
  return (x:number,y:number,z:number)=>packed[index(x,y,z)]!;
}
test('cave mode keeps floor and side walls while omitting continuous stone and surface',()=>{
  const at=fixture();
  assert.ok(at(3,2,3)&65536);
  assert.ok(at(3,4,4)&65536);
  assert.equal(at(3,1,3)&65536,0);
  assert.equal(at(3,8,3)&65536,0);
  assert.equal(at(3,4,3),0);
});
test('an open trench is not an underground room',()=>{
  assert.equal(fixture(true)(3,2,3)&65536,0);
});
test('water is transparent and lava lights neighbouring stone',()=>{
  const at=fixture();
  assert.ok(at(2,2,3)&131072);
  assert.ok(at(5,2,3)&524288);
  assert.equal(at(5,2,3)>>>24,255);
  assert.ok(at(4,2,3)>>>24);
});
