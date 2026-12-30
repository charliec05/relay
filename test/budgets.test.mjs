import test from 'node:test'
import assert from 'node:assert/strict'
import { createBudgets } from '../server/budgets.mjs'
import { initializeLedger, recordDailyUsage } from '../server/usage.mjs'

test('older chat totals are imported once, only for an unambiguous sender and UTC date',()=>{
  const msg={name:'A',from:'a',time:Date.parse('2026-03-31T23:59:00Z')}
  const usage=[{names:['A'],calls:2,totalTokens:90,missingTokens:1,missingCost:2,costUsd:null}]
  const db={agents:[{id:'a'}],rooms:[
    {messages:[msg],usage},{messages:[msg,{...msg,time:msg.time+60000}],usage},
    {messages:[msg,{...msg,from:'b'}],usage},{messages:[msg],usage,running:true}
  ]}
  initializeLedger(db)
  initializeLedger(db)
  assert.deepEqual(db.usageDaily,{'2026-03-31':{a:{calls:2,totalTokens:90,missingTokens:1,missingCost:2,costUsd:null,estimated:false}}})
})

const agent = {id:'custom',name:'Custom',provider:'openai'}
const cli = {id:'codex',name:'Codex',provider:'codex'}
const shared = {id:'router',name:'Hosted',provider:'openrouter'}
function setup(agents, {info, credits, key='example-secret'}={}) {
  const db = {agents}
  let saves = 0
  const router = {
    catalog:()=>info ? {} : null,
    async metadata() { return info },
    async balance() {
      if (credits) return credits
      throw Object.assign(Error('sensitive details'), {status:403})
    }
  }
  const {handle} = createBudgets({db,router,getKey:()=>key,save:()=>saves++})
  return {db,saves:()=>saves,handle,view:()=>handle('budget-view'),live:id=>handle('budget-provider',{id})}
}

test('OpenRouter uses active cap remaining and separates account-wide credit spending', async () => {
  const app = setup([shared],{
    info:{ limit:10,limit_reset:'weekly',limit_remaining:7,usage:331,usage_monthly:32,usage_weekly:2,
      include_byok_in_limit:true,byok_usage_weekly:1,private:'secret',
      effective_budget:{scope:'workspace',limit_usd:50,spend_usd:48,remaining_usd:2,reset_interval:'monthly'},
      free_model_daily_requests:{used:30,limit:50,remaining:20} },
    credits:{total_usage:250,total_credits:1000}
  })
  const data = await app.live('router')
  assert.deepEqual(data.key,{used:3,limit:10,remaining:7,percent:30,reset:'weekly',byok:true,uncapped:false})
  assert.deepEqual(data.account,{used:250,limit:1000,remaining:750,percent:25,reset:'lifetime'})
  assert.equal(data.extra.percent,96)
  assert.equal(data.free.percent,60)
  assert.doesNotMatch(JSON.stringify([data,app.db]),/secret/)
  assert.equal(app.saves(),0)
})

test('OpenRouter is available without agents and never turns 403 into a zero account balance', async () => {
  const app = setup([],{info:{limit:null,limit_remaining:null,usage:80,usage_monthly:5}})
  const option = (await app.view()).agents.find(a => a.provider === 'OpenRouter')
  assert.ok(option.connected)
  const data = await app.live(option.id)
  assert.equal(data.key.percent,null)
  assert.equal(data.key.uncapped,true)
  assert.equal(data.month,5)
  assert.equal(data.account,null)
  assert.match(data.accountError,/cannot read account/)
  assert.doesNotMatch(JSON.stringify(data),/sensitive/)
})

test('cap fallback uses only the matching period and counts BYOK only where applicable', async () => {
  for (const [period,expected] of [['daily',3],['weekly',8],['monthly',24],[null,72],['unknown',null]]) {
    const app = setup([shared],{info:{limit:100,limit_reset:period,usage:70,usage_daily:1,usage_weekly:6,
      usage_monthly:22,include_byok_in_limit:true,byok_usage:2,byok_usage_daily:2,byok_usage_weekly:2,byok_usage_monthly:2}})
    const data = await app.live('router')
    assert.equal(data.key.used,expected)
  }
  const without = setup([shared],{info:{limit:100,limit_reset:'daily',usage_daily:3,byok_usage_daily:5}})
  assert.equal((await without.live('router')).key.used,3)
  const missing = setup([shared],{info:{limit:100,limit_reset:'monthly',usage:37}})
  assert.equal((await missing.live('router')).key.percent,null)
})

test('zero caps and overdrawn accounts never create nonfinite percentages', async () => {
  const app = setup([shared],{info:{limit:0,limit_remaining:0,limit_reset:null},credits:{total_credits:0,total_usage:1}})
  const data = await app.live('router')
  assert.equal(data.key.percent,null)
  assert.equal(data.key.uncapped,false)
  assert.equal(data.account.percent,null)
  assert.equal(data.account.remaining,-1)
  const other = setup([shared],{info:{effective_budget:{scope:'key_limit',reset_interval:'daily',limit_usd:4,
    remaining_usd:-1,spend_usd:5}}})
  assert.equal((await other.live('router')).key.percent,125)
})

test('DeepSeek and Kimi use allowlisted origins, preserve currencies and never invent a plan total', async t => {
  const requests = []
  t.mock.method(globalThis,'fetch',async (url,init)=>{
    requests.push([url,init])
    if (url.includes('deepseek')) return Response.json({balance_infos:[
      {currency:'CNY',total_balance:'6.25',granted_balance:'2.50'},
      {currency:'USD',total_balance:'9.85'}],debug:'private'})
    return Response.json({data:{available_balance:4.5,voucher_balance:2,cash_balance:2.5}})
  })
  const agents = ['api.deepseek.com','api.moonshot.ai','api.moonshot.cn'].map((host,i)=>
    ({...agent,id:String(i),baseUrl:'https://'+host+'/v1'}))
  const app = setup(agents)
  assert.deepEqual(await app.live('0'),{balances:[{currency:'CNY',amount:6.25},{currency:'USD',amount:9.85}]})
  assert.deepEqual(await app.live('1'),{balances:[{currency:'USD',amount:4.5}]})
  assert.deepEqual(await app.live('2'),{balances:[{currency:'CNY',amount:4.5}]})
  assert.deepEqual(requests.map(([url])=>url),['https://api.deepseek.com/user/balance',
    'https://api.moonshot.ai/v1/users/me/balance','https://api.moonshot.cn/v1/users/me/balance'])
  for (const [,init] of requests) {
    assert.equal(init.redirect,'error')
    assert.equal(init.headers.Authorization,'Bearer example-secret')
  }
  assert.doesNotMatch(JSON.stringify(await app.view()),/example-secret|private/)
})

test('unrecognized endpoints and CLI providers never receive balance queries',async t=>{
  const fetch = t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected')})
  for (const baseUrl of ['https://api.deepseek.com.evil.example/v1','https://api.deepseek.com/v1?url=other',
    'http://api.deepseek.com/v1','https://api.openai.com/v1','https://openrouter.ai.evil.example/api/v1']) {
    const app = setup([{...agent,baseUrl},cli])
    assert.deepEqual(await app.live('custom'),{})
    assert.deepEqual(await app.live('codex'),{})
  }
  const missing = setup([{...agent,baseUrl:'https://api.deepseek.com/v1'}],{key:''})
  await assert.rejects(missing.live('custom'),/Reconnect/)
  assert.equal(fetch.mock.callCount(),0)
})

test('local month uses UTC, aggregates across chats and preserves incomplete and estimated totals', async () => {
  const app = setup([cli,agent])
  const now = new Date()
  const previous = new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()-1,15))
  recordDailyUsage(app.db,cli,{costUsd:100,costType:'reported',totalTokens:300},previous)
  recordDailyUsage(app.db,cli,{costUsd:2,costType:'estimate',totalTokens:25},now)
  recordDailyUsage(app.db,cli,{totalTokens:50},now)
  recordDailyUsage(app.db,agent,{costUsd:4,costType:'reported'},now)
  const saved = await app.handle('budget-save',{id:'codex',usd:10,tokens:100})
  const local = saved.agents.find(a=>a.id==='codex').local
  assert.equal(local.calls,2)
  assert.equal(local.estimated,true)
  assert.equal(local.cost.percent,20)
  assert.equal(local.missingCost,1)
  assert.equal(local.tokens.percent,75)
  assert.equal(saved.agents.find(a=>a.id==='custom').local.tokens.used,null)
  const all = saved.agents.find(a=>a.id==='@all').local
  assert.equal(all.calls,3)
  assert.equal(all.cost.used,6)
  assert.equal(all.missingTokens,1)
  const result = await app.handle('budget-save',{id:'codex',usd:null,tokens:null})
  assert.equal(result.agents.find(a=>a.id==='codex').local.tokens.percent,null)
  assert.deepEqual(app.db.budgets,{})
  assert.equal(app.saves(),2)
})

test('invalid local targets do not change saved budgets',async()=>{
  const app = setup([cli])
  for (const data of [{usd:0},{usd:-1},{usd:Infinity},{tokens:1.2},{tokens:'5'}]) {
    await assert.rejects(app.handle('budget-save',{id:'codex',...data}),/positive/)
  }
  await assert.rejects(app.handle('budget-save',{id:'__proto__',tokens:1}),/configured agent/)
  assert.equal(app.saves(),0)
})
