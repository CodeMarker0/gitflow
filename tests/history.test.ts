import test from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './repo'
import {metadata,history} from '../src/git/history'
import {Graph} from '../src/graph'
import {parse,quote} from '../src/query'
import type {Commit} from '../src/protocol'
test('quoted terms, natural dates, literal paths and invalid syntax',()=>{
 assert.deepEqual(parse('author:"Alex Li" file:"中文 目录/a" @me redis -is:merge').map(x=>x.value),['Alex Li','中文 目录/a','@me','redis','-is:merge'])
 assert.equal(parse('path:'+quote('a\nb "c"'))[0].value,'a\nb "c"')
 for(const s of ['after:2026-02-30','bad:value','"redis','path:../a','sha:--help'])assert.throws(()=>parse(s))
})
test('graph is append-only across pages, including octopus, disconnected roots and folds',()=>{
 const row=(id:string,...parents:string[])=>({id,parents} as Commit)
 const g=new Graph()
 const top=g.append(row('x','a','b','c'))!
 const snap=JSON.stringify(top)
 assert.deepEqual(top.edges.map(x=>[x.from,x.to]),[[0,0],[0,1],[0,2]])
 assert.equal(g.append(row('c','a'))?.lane,2)
 assert.equal(g.append(row('b','a'))?.lane,1)
 assert.equal(g.append(row('a'))?.lane,0)
 assert.equal(g.append(row('z'))?.lane,0)
 assert.equal(JSON.stringify(top),snap)
 const folded=new Graph(new Set(),new Set(['saved']),new Set(['x']))
 folded.append(row('x','a','b','saved'))
 assert.equal(folded.append(row('b','a')),undefined)
 assert.ok(folded.append(row('saved','a')))
 assert.ok(folded.append(row('a')))
})
test('real Git, initial 300, next page, match at 5000, abort',async t=>{
 const g=await fixture();t.after(()=>g.close())
 assert.equal((await metadata(g)).head,'')
 await g.generate(5100)
 const m=await metadata(g)
 async function log(query='',skip=0,ctrl=new AbortController()){
  const rows:Commit[]=[]
  await history(g,m,{op:'log',scope:'all',query,skip,first:false},ctrl.signal,r=>rows.push(...r.rows))
  return rows
 }
 const page=await log()
 assert.equal(page.length,300)
 assert.equal(page[0].id,m.head)
 assert.equal(page[299].parents[0],(await log('',300))[0].id)
 assert.deepEqual((await log('author:"Alex Li" branch:main path:src/ UNIQUE-5000 -is:merge')).map(r=>r.title),['unique-5000 Update worker 101'])
 assert.equal((await log('@me after:2020-01-01 before:2030-01-01 redis')).length,510)
 assert.equal((await log('sha:'+m.head.slice(0,9))).length,1)
 const ctrl=new AbortController()
 const p=log('worker',0,ctrl);ctrl.abort()
 await assert.rejects(p,{name:'AbortError'})
})
