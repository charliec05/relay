import { createRouter, appendRouterModels, routerBase } from './openrouter.mjs'
import { createScheduler } from './schedules.mjs'
import { createBudgets } from './budgets.mjs'
import { initializeLedger, recordDailyUsage, trackUsage } from './usage.mjs'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { cliStatus, runCLI } from './cli.mjs'
import { runModel, listModels, validateConnection } from './models.mjs'
import { createWorkspace, inspectWorkspace, applyFiles, readFiles, readContext } from './workspace.mjs'
import { makePrompt, runRound, isCLI } from './round.mjs'

const root=fileURLToPath(new URL('../',import.meta.url))
const web=join(root,'web')
const data=resolve(process.env.RELAY_DATA_DIR || join(root,'.relay'))
const stateFile=join(data,'state.json')
const host='127.0.0.1'
let port=Number(process.env.RELAY_PORT || 43171)
let base='http://'+host+':'+port
const localUrl='http://127.0.0.1:11434/v1'
const run=promisify(execFile)
const id=()=>randomUUID().slice(0,12)
const text=v=>typeof v==='string'?v.trim():''
function check(ok,message) { if (!ok) throw Error(message) }
const keys=new Map(), jobs=new Map(), router=createRouter()
let checkingKey=false
let rev=Date.now(), catalog={}
mkdirSync(data,{recursive:true,mode:0o700})
const db=existsSync(stateFile) ? JSON.parse(readFileSync(stateFile,'utf8')) : {
  agents:[{id:'codex',name:'Codex',provider:'codex',model:''},
          {id:'claude',name:'Claude',provider:'claude',model:''}],
  rooms:[],limit:8
}
initializeLedger(db)
// Translate built-in labels once while preserving chat content and user-defined titles.
for (const r of db.rooms) {
  if (!r.messages.length && r.title==='新会话') r.title='New chat'
}
for (const a of db.agents) if (a.authError && /登录失效/.test(a.authError)) {
  a.authError='Sign in again with '+(a.provider==='claude'?'claude auth login':'codex login')+' and refresh Models.'
}
function save(){
  writeFileSync(stateFile+'.tmp',JSON.stringify(db),{mode:0o600})
  renameSync(stateFile+'.tmp',stateFile)
  rev++
}
function add(room,m){
  room.messages.push({...m,time:Date.now()})
  room.updated=Date.now()
  save()
}
function status(a){
  if(a.provider==='openrouter'){
    if(!router.catalog()) return {ready:false,detail:'Connect OpenRouter'}
    if(!router.has(a.model)) return {ready:false,detail:'Outside key access'}
    return {ready:true,detail:'Connected'}
  }
  if(a.authError) return {ready:false,detail:a.authError}
  if(isCLI(a.provider)) return catalog[a.provider] || {ready:false,detail:'Checking…'}
  if(a.keyRequired&&!keys.has(a.id)) return {ready:false,detail:'Key required'}
  if (a.baseUrl===localUrl) return catalog.ollama?.includes(a.model)?
    {ready:true,detail:'Available locally'}:{ready:false,detail:'Check Ollama and model ID'}
  return {ready:true,detail:'Configured'}
}
function view(roomId) {
  return {rev,limit:db.limit,schedules:db.schedules,router:{connected:!!router.catalog(),count:router.catalog()?.models.length??0},platform:process.platform,agents:db.agents.map(a=>({...a,...status(a),hasKey:keys.has(a.id)})),
    rooms:db.rooms.map(({messages,...r})=>({...r,count:messages.length,progress:jobs.get(r.id)?.progress,
      peers:[...new Set(messages.flatMap(m=>[m.from,m.to].filter(k=>k&&k!==m.lead)))].map(k=>({id:k,name:agentById(k)?.name || messages.find(m=>m.from===k)?.name || 'Agent'})),
      ...(roomId===r.id ? {messages} : {})}))}
}
async function refresh(){
  const [codex,claude,ollama]=await Promise.all([cliStatus('codex'),cliStatus('claude'),
    listModels({config:{provider:'openai',baseUrl:localUrl},signal:AbortSignal.timeout(1600)}).catch(()=>[])])
  catalog={codex,claude,ollama}
  rev++
}
function seed(){
  if(catalog.ollama.length){
    const model=catalog.ollama[0]
    const name=/qwen/i.test(model)?'Qwen':'Ollama'
    db.agents.push({id:'ollama',name,provider:'openai',baseUrl:localUrl,model,files:true})
  }
}
function available() {return db.agents.filter(a=>status(a).ready).map(a=>a.id)}
function newRoom(project='',lead){
  const room={id:id(),title:'New chat',project,writable:true,auto:true,lead:lead||available()[0]||db.agents[0]?.id,messages:[],updated:Date.now()}
  db.rooms.unshift(room)
  save()
  return room
}

const agentById=k=>db.agents.find(a=>a.id===k)
function configFor(body){
  const old=agentById(body.id)
  const provider=text(body.provider), baseUrl=text(body.baseUrl)
  const same=old && old.provider===provider && old.baseUrl===baseUrl
  const apiKey=text(body.apiKey) || (same&&!body.forgetKey ? keys.get(body.id):'')
  check(provider!=='openrouter','Use the OpenRouter connection to add models.')
  if(!isCLI(provider)) validateConnection({provider,baseUrl,apiKey})
  return {provider,baseUrl,apiKey,model:text(body.model)}
}
function editAgent(body,room){
  check(!body.id || agentById(body.id),'Agent not found.')
  check(body.id || db.agents.length<24,'You can save up to 24 agents.')
  const name=text(body.name)
  check(/^[\p{L}\p{N}_-]{1,24}$/u.test(name) && !['everyone','user','relay','all'].includes(name.toLowerCase()),'Choose a unique name with 1–24 letters, digits, underscores or hyphens.')
  check(!db.agents.some(a=>a.id!==body.id && a.name.toLowerCase()===name.toLowerCase()),'This agent name is already in use.')
  const priorRouter=agentById(body.id)
  if(priorRouter?.provider==='openrouter'){
    Object.assign(priorRouter,{name,role:text(body.role).slice(0,2000),invite:!!body.invite,files:!!body.files})
    save()
    return {id:priorRouter.id}
  }
  const {apiKey,provider,model,baseUrl}=configFor(body)
  const cli=isCLI(provider)
  check((cli || model) && model.length<=200 && !/[\r\n]/.test(model),'Enter a valid model ID.')
  const a={id:body.id||id(),name,provider,model,role:text(body.role).slice(0,2000),invite:body.invite!==false}
  if(!cli){
    const prior=agentById(body.id)
    if(prior?.keyRequired && !body.forgetKey && !apiKey)throw Error('Enter the key for this endpoint or choose to clear it.')
    a.baseUrl=baseUrl
    a.files=!!body.files
    a.keyRequired=!!apiKey
  }
  if(!cli&&apiKey) keys.set(a.id,apiKey)
  else keys.delete(a.id)
  const old=agentById(a.id)
  if(old) db.agents[db.agents.indexOf(old)]=a
  else db.agents.push(a)
  if(room && status(a).ready && !agentById(room.lead)) room.lead=a.id
  save()
  return {id:a.id}
}

async function perform(room, team, targets, message, job) {
  const record=m=>add(room,m)
  const {signal}=job.controller
  const workspace=room.workspace
  await runRound({
    agents:team, lead:room.lead, targets, message,history:room.messages,limit:db.limit,writable:room.writable,signal,record,
    progress:p=>{job.progress=p;rev++},
    read:paths=>readFiles(workspace,paths), apply:files=>applyFiles(workspace,files),
    execute:async input=>{
      const {agent, signal, onActivity}=input
      const cli=isCLI(agent.provider)
      const writable=room.writable&&(cli||agent.files)
      const context=!cli&&agent.files?await readContext(workspace):''
      const prompt=makePrompt({...input,writable,context})
      let observed=false
      const onUsage=metrics=>{
        observed=true
        trackUsage(room,agent,metrics)
        recordDailyUsage(db,agent,metrics)
        save()
      }
      try{
        if(cli) return await runCLI({...agent,cwd:workspace.cwd,prompt,writable,signal,onActivity,onUsage})
        const apiKey=agent.provider==='openrouter'?router.key(agent.model):keys.get(agent.id)
        return await runModel({config:{...agent,apiKey},prompt,signal,onUsage})
      }catch(e){
        if(cli&&e.code==='AUTH_FAILED'){
          agent.authError=e.message
          save()
        }
        throw e
      }finally{
        // Preserve missing usage as unknown, including failures before a usage event.
        if(!observed)onUsage({})
      }
    }
  })
}
async function start(room,body){
  check(!checkingKey,'Wait for the OpenRouter access check to finish.')
  const message=text(body.message)
  check(message&&message.length<=30000,'Enter a message of up to 30,000 characters.')
  if(room.messages.length&&!room.usage)room.legacyUsage=true
  const team=db.agents.filter(a=>status(a).ready && ((room.auto && a.invite!==false) || a.id===room.lead))
  const ids=team.map(a=>a.id)
  const targets=[room.lead]
  check(targets.length>0 && targets.every(k=>ids.includes(k)),'Your lead agent is unavailable. Select another model or check its connection.')
  check(targets.length<=db.limit,'Increase the model call limit in Settings.')
  const job={controller:new AbortController(),progress:{calls:0,active:{},limit:db.limit,waiting:targets}}
  jobs.set(room.id,job)
  rev++
  try{
    if (!room.workspace) room.workspace=await createWorkspace({dir:join(data,'workspaces',room.id),project:room.project})
    if (job.controller.signal.aborted) {jobs.delete(room.id);save();return}
    if (!room.messages.length && room.title==='New chat') room.title=message.split(/[。！？\n]/)[0].trim().slice(0,26)||message.slice(0,24)
    room.running=true
    add(room,{kind:'user',name:'User',lead:room.lead,text:message,target:targets.map(k=>agentById(k).name).join(', '),targets})
  } catch(error) {jobs.delete(room.id);rev++;throw error}
  job.done=perform(room,team,targets,message,job)
    .catch(error=>add(room,{kind:'error',text:error.message}))
    .finally(()=>{room.running=false;jobs.delete(room.id);save()})
  return job
}

const budgets=createBudgets({db,save,router,getKey:a=>a.provider==='openrouter'?router.key(a.model):keys.get(a.id)})
let scheduler,clock,stopping=false
async function runScheduled(schedule){
  check(!stopping,'Relay is shutting down.')
  const a=agentById(schedule.lead)
  check(a && status(a).ready,'The scheduled model is unavailable. Check Models and sign in or reconnect the key.')
  const room=newRoom(schedule.project||'',a.id)
  Object.assign(room,{title:schedule.title,auto:!!schedule.auto,writable:!!schedule.writable,scheduleId:schedule.id})
  save()
  let job
  try{
    job=await start(room,{message:schedule.message})
    check(job,'Run interrupted before launch.')
  }catch(error){
    add(room,{kind:'error',text:error.message})
    return {room:room.id,done:Promise.reject(error)}
  }
  return {room:room.id,done:job.done.then(()=>{
    if(job.controller.signal.aborted)throw Error('Run stopped.')
    const error=room.messages.find(m=>m.kind==='error')
    if(error)throw Error(error.text)
    if(!room.messages.some(m=>m.kind==='answer'&&m.from===room.lead))throw Error('The lead did not return a final response.')
  })}
}

async function handle(action,body) {
  const room=db.rooms.find(r=>r.id===body.room)
  const idle=()=>check(!jobs.has(room.id),'Stop this run before making changes.')
  if(action.startsWith('schedule-'))return scheduler.handle(action,body)
  if(action.startsWith('budget-'))return budgets.handle(action,body)
  if(action==='router-catalog')return {access:router.catalog()}
  if(action==='router-connect'||action==='router-forget'){
    check(!checkingKey,'Another access check is in progress.')
    check(!jobs.size,'Wait for active chats to finish before changing OpenRouter access.')
    if(action==='router-forget'){router.forget();rev++;return {}}
    checkingKey=true
    try {return await router.connect(text(body.apiKey))}
    finally {checkingKey=false;rev++}
  }
  if(action==='router-add'){
    check(room,'Select a chat first.')
    check(!checkingKey && router.catalog(),'Connect OpenRouter first.')
    const models=Array.isArray(body.models)?[...new Set(body.models)]:[]
    check(models.length&&models.every(k=>router.has(k)),'Select models available to the connected key.')
    const added=models.filter(m=>!db.agents.some(a=>a.provider==='openrouter'&&a.model===m))
    check(db.agents.length+added.length<=24,'Relay can use up to 24 configured agents. Select fewer models or remove unused ones.')
    const entries=appendRouterModels(db.agents,added,body,id)
    if(entries.length&&!agentById(room.lead))room.lead=entries[0].id
    save()
    return {ids:entries.map(a=>a.id)}
  }
  if(action==='models'){
    const config=configFor(body)
    if(config.baseUrl.replace(/\/+$/,'')===routerBase && config.provider==='openai')config.provider='openrouter'
    return {models:await listModels({config})}
  }
  if(action==='refresh'){
    await refresh()
    for(const a of db.agents) delete a.authError
    save()
    return {}
  }
  if(action==='pick'){
    check(process.platform==='darwin','Enter the root folder of a Git repository.')
    try{
      const {stdout}=await run('/usr/bin/osascript',['-e','POSIX path of (choose folder with prompt "Select a Git repository")'],{timeout:120000})
      return {path:stdout.trim().replace(/\/$/,'')}
    }catch{return {path:''}}
  }
  if(action==='new') return {room:newRoom(text(body.project),agentById(body.lead)?.id).id}
  check(room,'Select a chat first.')
  if(action==='stop'){jobs.get(room.id)?.controller.abort();return {}}
  if(action==='inspect') return room.workspace?await inspectWorkspace(room.workspace):{files:[],diff:'',truncated:false}
  if(action==='open'){
    check(room.workspace,'The workspace will be created when you send the first message.')
    await run(process.platform==='darwin'?'/usr/bin/open':process.platform==='win32'?'explorer.exe':'xdg-open',[room.workspace.cwd])
    return {}
  }
  idle()
  if(action==='send'){await start(room,body);return {}}
  if(action==='agent'||action==='remove'){
    check(!body.id||!jobs.size,'Wait for active chats to finish before editing agents.')
    if(action==='agent')return editAgent(body,room)
    db.agents=db.agents.filter(a=>a.id!==body.id)
    for(const r of db.rooms) if(r.lead===body.id) r.lead=undefined
    keys.delete(body.id)
  } else if(action==='room'){
    if(typeof body.title==='string') room.title=text(body.title).slice(0,60)||'New chat'
    if(typeof body.writable==='boolean') room.writable=body.writable
    if(typeof body.auto==='boolean') room.auto=body.auto
    if(typeof body.lead==='string'){
      check(agentById(body.lead),'Choose a configured lead agent.')
      room.lead=body.lead
    }
    if(typeof body.project==='string'){
      check(!room.workspace,'Start a new chat to change projects.')
      room.project=text(body.project)
    }
    if(Number.isInteger(body.limit)) db.limit=Math.max(1,Math.min(24,body.limit))
    if(typeof body.archived==='boolean') room.archived=body.archived
    if(!db.rooms.some(r=>!r.archived))newRoom()
  } else throw Error('Unknown action.')
  save()
  return {}
}

const mime={'.js':'text/javascript','.css':'text/css','.svg':'image/svg+xml','.html':'text/html'}
let initialized=false
const server=createServer(async (req,res)=>{
  function json(body,status=200){
    res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
    res.end(JSON.stringify(body))
  }
  res.setHeader('Cache-Control','no-store')
  res.setHeader('Content-Security-Policy',"default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
  res.setHeader('X-Content-Type-Options','nosniff')
  res.setHeader('Referrer-Policy','no-referrer')
  if(req.headers.host!==host+':'+port || (req.headers.origin && req.headers.origin!==base)) return json({},403)
  try {
    const url=new URL(req.url,base)
    if(url.pathname.startsWith('/api/')){
      if(!initialized||stopping)return json({error:'Relay is starting or stopping.'},503)
      if(req.headers['x-relay']!=='1') return json({},403)
      if(req.method==='GET'&&url.pathname==='/api/state'){
        const prior=Number(url.searchParams.get('rev'))
        return json(prior===rev?{rev}:view(url.searchParams.get('room')))
      }
      if(req.method!=='POST'||req.headers['content-type']!=='application/json')return json({},405)
      let raw=''
      req.setEncoding('utf8')
      for await (const chunk of req){raw+=chunk;check(raw.length<200000,'Request too large.')}
      let body
      try{body=JSON.parse(raw)}catch{throw Error('Invalid request format.')}
      return json(await handle(url.pathname.slice(5),body))
    }
    const name=url.pathname==='/'?'index.html':url.pathname.slice(1)
    const type=mime[extname(name)]
    if(req.method!=='GET'||!type||!/^([\w-]+\/)?[\w.-]+$/.test(name)) return json({},404)
    const file=readFileSync(join(web,name))
    res.writeHead(200,{'Content-Type':type+'; charset=utf-8'})
    res.end(file)
  } catch(err){json({error:err.code==='ENOENT'?'File not found.':String(err.message||'Request failed.').slice(0,500)},400)}
})
export const ready=new Promise((resolveReady,reject)=>{
  server.once('error',reject)
  server.listen(port,host,async()=>{
    try{
      port=server.address().port
      base='http://'+host+':'+port
      const first=!existsSync(stateFile)
      await refresh()
      if(first)seed()
      for(const room of db.rooms) if(room.running){
        room.running=false
        add(room,{kind:'event',text:'The server restarted during this run. Review the changes before continuing.'})
      }
      if(!db.rooms.length)newRoom()
      scheduler=createScheduler({db,save,run:runScheduled})
      initialized=true
      const tick=()=>Promise.resolve().then(()=>scheduler.tick()).catch(()=>console.error('Schedule check failed.'))
      clock=setInterval(tick,15000)
      tick()
      resolveReady(base)
    }catch(error){server.close();reject(error)}
  })
})
export const isBusy=()=>jobs.size>0 || checkingKey
export const hasSchedules=()=>db.schedules?.some(s=>s.enabled) || false
export async function shutdown(){
  if(stopping)return
  stopping=true
  clearInterval(clock)
  server.close()
  for(const job of jobs.values())job.controller.abort()
  await Promise.allSettled([...jobs.values()].map(job=>job.done))
  server.closeAllConnections()
}
if(!process.versions.electron){
  ready.then(url=>{
    console.log('Relay  '+url)
    if(process.argv.includes('--open'))execFile('open',[url])
  }).catch(error=>{
    console.error(error.code==='EADDRINUSE'?'Port in use. Check '+base:error.message)
    process.exitCode=1
  })
  for(const sig of ['SIGINT','SIGTERM']) process.once(sig,async()=>{await shutdown();process.exit()})
}
