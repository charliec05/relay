import {schedulePanel} from './schedules.js'
import {budgetPanel} from './budgets.js'
import {initDesktop,showUpdates} from './desktop.js'
import {$,esc,icon,avatar,label,project,when,tool,request,notify,md,pop,hideMenu,modal,close,row} from './base.js'
import {setupUsage,refreshUsage,openUsage} from './usage.js'
import {routerPanel} from './router.js'
import {modelPanel} from './models.js'

const prompt=$('#prompt'), ui=$('#shell'), feed=$('#feed'), scroller=$('#messages')
for(const node of document.querySelectorAll('[data-icon]'))node.innerHTML=icon(node.dataset.icon)
let db,room,selected=localStorage.getItem('relay:task'),peer='',busy=false,draw=0,menuRoom=''
let groups=[],hoverTimer,lastFeed='',offline=false
const expanded=new Set(),folded=new Set(),drafts=new Map()
const agent=k=>db?.agents.find(a=>a.id===k)
const post=async(action,body={})=>{
  if(action==='pick'&&window.relayDesktop)return {path:await window.relayDesktop.pickProject()}
  return request(action,{room:selected,...body})
}
const time=t=>{const d=(Date.now()-t)/60000;return d<1?'Now':d<60?Math.floor(d)+'m':d<1440?Math.floor(d/60)+'h':new Date(t).toLocaleDateString('en-US',{month:'numeric',day:'numeric'})}
const input=()=>{prompt.style.height='auto';prompt.style.height=Math.min(212,Math.max(64,prompt.scrollHeight))+'px';const b=$('[data-do="send"]');if(b)b.disabled=busy||!prompt.value.trim()}
function sidebar(){
  const peek=$('.task.peek')?.dataset.room
  const map=new Map()
  for(const r of db.rooms.filter(x=>!x.archived)){
    if(!map.has(r.project))map.set(r.project,[])
    map.get(r.project).push(r)
  }
  groups=[...map.keys()]
  $('#tree').innerHTML=[...map.entries()].map(([path,rooms],i)=>`
    <div class="proj" data-index="${i}">
      <button data-do="fold" title="${esc(path||'Each chat has its own local folder')}">${icon(folded.has(path)?'folder':'folder-open',16)}<strong>${esc(project(rooms[0]))}</strong></button>${tool('in-project','square-pen','New chat in this project')}
    </div>
    ${folded.has(path)?'':rooms.sort((a,b)=>b.updated-a.updated).map(r=>`
      <div class="task ${expanded.has(r.id)?'pinned':peek===r.id?'peek':''} ${r.peers.length?'has-peers':''}" data-room="${r.id}">
        <div class="taskline ${r.id===selected&&!peer?'current':''}">
          <button class="twist" data-do="pin" title="Show or hide collaborators" ${r.peers.length?'':'disabled'}>${r.peers.length?icon('chevron-right',13):''}</button>
          <button class="taskname" data-do="task" aria-label="${esc(r.title)}. Right-click for usage."><span>${esc(r.title)}</span>${r.progress?'<i class="active-dot"></i>':`<small>${time(r.updated)}</small>`}</button>
          ${tool('more','ellipsis','Chat options')}
        </div>
        <div class="children">
          ${r.peers.map(p=>`<button class="child ${r.id===selected&&p.id===peer?'current':''}" data-do="peer" data-id="${p.id}">${avatar(agent(p.id),15)}${esc(p.name)}${r.progress?.active[p.id]?'<i class="active-dot"></i>':''}</button>`).join('')}
        </div>
      </div>`).join('')}`).join('')
}
function tag(a){return avatar(a,18)+'<b>'+esc(a?.name||'Choose lead')+'</b>'}
function render(){
  if(!room)return
  const lead=agent(room.lead), running=room.progress, fresh=!room.count&&!peer
  document.title=room.title+' · Relay'
  sidebar()
  refreshUsage(db.rooms)
  $('#top').innerHTML=`<div class="reopen">${tool('sidebar','panel-left','Show sidebar')}</div>
    ${peer?tool('return','arrow-left','Back to chat'):''}
    <button class="top-title" data-do="${peer?'return':'more'}"><strong>${esc(room.title)}</strong>${peer?'':icon('chevron-down',14)}</button>
    ${peer?`<span class="sep">/</span>${tag(agent(peer)||room.peers.find(a=>a.id===peer))}`:''}
    <span class="space"></span>
    ${room.workspace?tool('open','folder-open','Open workspace'):''}
    <button class="changes" data-do="diff" title="Review changes">${icon('file-diff',16)}<span>Changes</span></button>`
  $('#view').className=(fresh?'fresh ':'')+(peer?'watch':'')
  $('#intro').innerHTML=fresh?`<div class="hero-logo">${lead?avatar(lead,53):'<img src="/relay.svg" width="50" alt="Relay">'}</div>
    <h1>What would you like to work on?</h1>`:''
  $('#tools').innerHTML=`<button class="plain" data-do="lead" title="Choose the lead for this chat" ${running?'disabled':''}>${tag(lead)}${icon('chevron-down',13)}</button>
    <span class="vline"></span><button class="plain" data-do="auto" title="Collaboration" ${running?'disabled':''}>${icon(room.auto?'workflow':'user-round',16)}${room.auto?'Auto':'Solo'}${icon('chevron-down',13)}</button>
    <span class="space"></span>
    ${running?`<button class="submit" data-do="stop" title="Stop"><span class="stop"></span></button>`:`<button class="submit" data-do="send" title="Send" aria-label="Send">${icon('arrow-up',20)}</button>`}`
  $('#options').innerHTML=`<button class="plain" data-do="project" title="${esc(room.workspace?.cwd||room.project||'Choose workspace')}">${icon('folder',15)}<span>${esc(project(room))}</span>${icon('chevron-down',12)}</button>
    <button class="plain" data-do="mode" title="File access" ${running?'disabled':''}>${icon(room.writable?'shield-check':'eye',15)}${room.writable?'Can edit':'Read only'}${icon('chevron-down',12)}</button>
    <span class="space"></span>${!lead?.ready?'<button class="issue" data-do="models">Check connection</button>':running?`<small>Calls ${running.calls} / ${running.limit}</small>`:''}`
  $('#suggestions').innerHTML=fresh?['Build a feature','Fix a bug','Code review'].map((v,i)=>`<button data-do="example" data-i="${i}">${icon(['braces','bug','git-pull-request'][i],16)}${v}</button>`).join(''):''
  $('#back').innerHTML=peer?`<button class="soft" data-do="return">${icon('arrow-left',16)}Back to chat</button><span>Agent messages · Read only</span>`:''
  input()
  const signature=JSON.stringify([room.id,peer,room.count,running])
  if(signature===lastFeed)return
  const bottom=scroller.scrollHeight-scroller.scrollTop-scroller.clientHeight<96||!lastFeed
  lastFeed=signature
  let lines='',inside=false,participants=[]
  function summary(){
    if(!inside)return
    const distinct=[...new Set(participants)]
    const roster=distinct.map(k=>agent(k)||room.peers.find(a=>a.id===k)).filter(Boolean)
    if(roster.length)lines+=`<button class="trace" data-do="trace" data-ids="${distinct.join(',')}">${icon('git-fork',15)}<span>${roster.map(a=>esc(a.name)).join(', ')} collaborated</span>${icon('chevron-right',13)}</button>`
    participants=[];inside=false
  }
  for(const [index,m] of (room.messages||[]).entries()){
    const child=m.lead&&m.kind!=='user'&&m.from!==m.lead
    if(peer){
      if(m.from!==peer&&m.to!==peer)continue
    }else if(m.kind==='direct'||child){
      inside=true
      participants.push(...[m.from,m.to].filter(k=>k&&k!==m.lead))
      if(m.kind!=='error')continue
    }else summary()
    if(m.kind==='user')lines+=`<div class="user"><div>${esc(m.text)}</div></div>`
    else if(m.kind==='event'||m.kind==='error')lines+=`<div class="note ${m.kind}">${icon(m.kind==='error'?'circle-dot':'file-text',15)}<span>${m.name?esc(m.name)+' · ':''}${esc(m.text)}</span></div>`
    else lines+=`<article><div class="author">${avatar(agent(m.from),21)}<b>${esc(m.name)}</b>${m.kind==='direct'?icon('arrow-right',14)+avatar(agent(m.to),19)+'<b>'+esc(m.target)+'</b>':''}<time>${when(m.time)}</time><button class="iconbtn" data-do="copy" title="Copy" data-i="${index}">${icon('copy',14)}</button></div><div class="prose">${md(m.text)}</div></article>`
  }
  summary()
  if(running)lines+=`<div class="progress">${Object.entries(running.active).filter(([id])=>!peer||peer===id).map(([id,s])=>`<span><i class="active-dot"></i>${esc(agent(id)?.name)} ${esc(s)}…</span>`).join('')||'Working…'}</div>`
  feed.innerHTML=lines
  for(const a of feed.querySelectorAll('a')){a.target='_blank';a.rel='noopener noreferrer'}
  if(bottom)scroller.scrollTop=scroller.scrollHeight
}
async function sync(force=true){
  const pass=++draw
  const data=await request('state?room='+encodeURIComponent(selected||'')+(!force&&db?'&rev='+db.rev:''))
  if(pass!==draw||!data.rooms)return
  db=data
  room=db.rooms.find(r=>r.id===selected&&!r.archived)
  if(!room){
    selected=db.rooms.find(r=>!r.archived)?.id
    if(!selected)return
    prompt.value=drafts.get(selected)||''
    lastFeed=''
    localStorage.setItem('relay:task',selected)
    peer=''
    return sync()
  }
  render()
}
async function go(id,sub=''){
  close()
  drafts.set(selected,prompt.value)
  selected=id;peer=sub
  if(peer)expanded.add(selected)
  localStorage.setItem('relay:task',selected)
  lastFeed=''
  prompt.value=drafts.get(id)||''
  ui.classList.remove('show')
  await sync()
  if(!peer&&innerWidth>750)prompt.focus()
}
async function change(data){
  await post('room',data)
  await sync()
}
async function create(projectPath=''){
  const result=await post('new',{project:projectPath,lead:agent(room.lead)?.ready?room.lead:undefined})
  folded.delete(projectPath)
  return go(result.room)
}
async function send(){
  const message=prompt.value.trim()
  if(!message||room.progress||busy||peer)return
  if(!agent(room.lead)?.ready)return models()
  const target=selected
  busy=true; input()
  try{
    await post('send',{message})
    drafts.delete(target)
    if(selected===target&&prompt.value.trim()===message)prompt.value=''
    await sync()
    scroller.scrollTop=scroller.scrollHeight
  }finally{busy=false;input()}
}
function leadMenu(el){
  pop(el,`<div class="menutitle">Choose lead</div>${db.agents.map(a=>row('choose',avatar(a,19)+esc(a.name)+'<small>'+esc(a.ready?a.model||label(a):'Unavailable')+'</small>',a.id===room.lead,`data-id="${a.id}" ${a.ready?'':'disabled'}`)).join('')}<hr>${row('router','<img src="/icons/openrouter.svg" width="17" alt="">'+(db.router?.connected?'Browse OpenRouter':'Connect OpenRouter'))}${row('models',icon('settings-2',16)+'Models')}`)
}
const schedules=()=>schedulePanel({db,post,sync,go,room,refresh:schedules})
const models=(tab='all')=>modelPanel({db,room,post,sync,models,change,tab})
function projectDialog(add){
  const used=!!room.workspace
  modal(used&&!add?'Workspace':'Choose project',used&&!add?`<div class="pad stack"><label>Workspace folder<input readonly value="${esc(room.workspace.cwd)}"></label><label>Branch<input readonly value="${esc(room.workspace.branch)}"></label><p>Agents in this chat share this folder. Start a new chat to switch projects.</p><button class="primary" data-do="open">Open folder</button></div>`:`
  <form id="projectForm" class="pad stack">
    <label>Git repository<div class="fieldrow"><input name="path" placeholder="/Users/…/my-project" value="${esc(add?'':room.project)}" autofocus>${(window.relayDesktop||db.platform==='darwin')?'<button class="soft" type="button" data-do="pick">Browse</button>':''}</div></label>
    <p>Select a trusted repository to create a worktree at its latest commit. Uncommitted changes stay in the original folder. Leave blank to start with an empty directory.</p>
    <div class="end"><button class="soft" type="button" data-do="close">Cancel</button><button class="primary">${add?'New chat':'Use workspace'}</button></div>
  </form>`)
  const form=$('#projectForm')
  if(form)form.onsubmit=e=>{
    e.preventDefault()
    guard(async()=>{
    const path=form.elements.path.value.trim().replace(/\/$/,'')
    if(add)return create(path)
    await change({project:path});close()
    })
  }
}
function search(archive=false){
  modal(archive?'Archived':'Search chats',`<div class="pad stack"><input id="lookup" autofocus placeholder="Search by chat or project name"><div id="found"></div></div>`)
  const lookup=$('#lookup')
  lookup.oninput=()=>{
    const q=lookup.value.trim().toLowerCase()
    $('#found').innerHTML=db.rooms.filter(r=>!!r.archived===archive&&(r.title+' '+project(r)).toLowerCase().includes(q)).map(r=>`<button data-do="${archive?'restore':'task'}" data-room="${r.id}">${icon(archive?'undo-2':'message-square',15)}<span>${esc(r.title)}</span><small>${archive?'Restore':esc(project(r))}</small></button>`).join('')||'<p>No matching chats</p>'
  }
  lookup.oninput()
}
async function diff(){
  const from=selected
  modal('File changes','<div class="pad">Checking…</div>','wide')
  const d=await post('inspect')
  if(!$('#dialog').open||from!==selected||$('#dialog h2')?.textContent!=='File changes')return
  modal('File changes',`<div class="pad stack">
    <div class="diffhead">${icon('git-branch',15)}${esc(room.workspace?.branch||'New workspace')}<span class="space"></span>${room.workspace?tool('open','folder-open','Open folder'):''}${tool('diff','refresh-cw','Refresh')}</div>
    <div>${d.files.map(f=>`<div class="filerow"><code>${esc(f.status)}　${esc(f.path)}</code><span class="space"></span><b>+${f.additions}</b><em>−${f.deletions}</em></div>`).join('')||'<p>No changes to show</p>'}</div>
    ${d.truncated?'<p>Some files were filtered by size, type or possible sensitive content. Review them in the workspace.</p>':''}
    ${d.diff?`<pre class="patch">${d.diff.split('\n').map(line=>`<span class="${line.startsWith('+')?'add':line.startsWith('-')?'del':line.startsWith('@@')?'loc':''}">${esc(line)}\n</span>`).join('')}</pre>`:''}
    </div>`,'wide')
}


async function guard(fn){try{return await fn()}catch(e){notify(e.message||'Action failed.');console.error(e)}}
function settings(){
  modal('Settings',`<form id="prefs" class="pad stack">
  <label>Model calls per message<input type="number" name="limit" required min="1" max="24" value="${db.limit}"></label>
  <p>This limit applies to all chats. Allow at least 3 calls for a handoff and a final answer from the lead.</p>
  <label>Collaboration</label><p>Auto lets the lead invite other agents. They receive chat context and can message each other directly. Use trusted services or choose Solo to work with your lead alone.</p>
  <label>Chat usage</label><p>Hover over a chat title for a second to see model costs and token totals. Right-click the title for the full breakdown.</p>
  <label>Local data</label><p>Chats and workspaces stay on this computer. API keys stay in memory until the service stops. Keep Relay running for scheduled tasks.</p>
  ${window.relayDesktop?'<button type="button" class="soft" data-do="updates">Desktop updates</button>':''}
  <div class="end"><button type="button" class="soft" data-do="close">Cancel</button><button class="primary">Save</button></div></form>`)
  $('#prefs').onsubmit=e=>{
    e.preventDefault()
    guard(async()=>{await change({limit:+$('#prefs').elements.limit.value});close()})
  }
}
function more(el,k){
  menuRoom=k
  pop(el,row('usage',icon('activity',15)+'Usage')+row('rename',icon('pencil',15)+'Rename')+row('archive',icon('archive',15)+'Archive chat'))
}
async function act(el){
  const {do:action,id,i}=el.dataset
  const k=el.closest('[data-room]')?.dataset.room||selected
  const projectPath=groups[el.closest('[data-index]')?.dataset.index]
  if(!$('#menu').contains(el)&&!$('#menu').hidden)hideMenu()
  hideMenu()
  switch(action){
    case 'sidebar':return ui.classList.toggle(innerWidth>750?'closed':'show')
    case 'new':return create(room.project)
    case 'in-project':return create(projectPath)
    case 'fold':folded.has(projectPath)?folded.delete(projectPath):folded.add(projectPath);return sidebar()
    case 'search':return search()
    case 'archives':return search(true)
    case 'pin':return pin(k)
    case 'task':if(k!==selected||peer||$('#dialog').open)return go(k);return ui.classList.remove('show')
    case 'peer':return go(k,id)
    case 'trace':{
      const ids=el.dataset.ids.split(',')
      if(ids.length===1)return go(selected,ids[0])
      return pop(el,ids.map(key=>row('peer',tag(agent(key)||room.peers.find(p=>p.id===key)),false,`data-id="${key}"`)).join(''))
    }
    case 'return':return go(selected)
    case 'more':return more(el,k)
    case 'usage':return openUsage(db.rooms.find(r=>r.id===menuRoom))
    case 'rename':{
      const t=db.rooms.find(r=>r.id===menuRoom)
      modal('Rename chat',`<form class="pad stack" id="title-form"><input name="title" autofocus maxlength="60" required value="${esc(t.title)}"><div class="end"><button type="button" data-do="close" class="soft">Cancel</button><button class="primary">Save</button></div></form>`)
      const f=$('#title-form');f.elements.title.select()
      f.onsubmit=e=>{e.preventDefault();guard(async()=>{await change({room:t.id,title:f.elements.title.value});close()})}
      return
    }
    case 'archive':return change({room:menuRoom,archived:true})
    case 'restore':await post('room',{room:k,archived:false});return go(k)
    case 'settings':return settings()
    case 'router':return routerPanel({db,room,post,sync,models,change,tab:'all'})
    case 'models':return models()
    case 'schedules':return schedules()
    case 'budgets':return budgetPanel({db,post,sync,room,models})
    case 'browser':return window.relayDesktop?.openBrowser()
    case 'updates':return showUpdates()
    case 'lead':return leadMenu(el)
    case 'choose':await change({lead:id});return prompt.focus()
    case 'auto':return pop(el,`<div class="menutitle">Collaboration</div>`+
      row('together',icon('workflow',16)+'<span>Auto<small>Allow agents to share chat context</small></span>',room.auto)+
      row('solo',icon('user-round',16)+'<span>Solo<small>Use your lead only</small></span>',!room.auto))
    case 'together':case 'solo':return change({auto:action==='together'})
    case 'mode':return pop(el,row('write',icon('pencil-line',16)+'Can edit workspace',room.writable)+row('read',icon('eye',16)+'Read only',!room.writable))
    case 'write':case 'read':return change({writable:action==='write'})
    case 'project':return projectDialog(false)
    case 'add-project':return projectDialog(true)
    case 'pick':{
      const input=$('#projectForm input')
      const {path}=await post('pick')
      if(path)input.value=path
      return
    }
    case 'send':return send()
    case 'stop':await post('stop');return sync()
    case 'open':return post('open')
    case 'diff':return diff()
    case 'close':return close()
    case 'copy':await navigator.clipboard.writeText(room.messages[i].text);return notify('Copied')
    case 'example':{
      const templates=['Build this feature in the current workspace. Ask another agent to review it, then summarize the result.\n\nRequirements\n','Reproduce this issue, fix it and verify the result.\n\nIssue\n','Review the code in this workspace and ask a second agent for an independent review. Prioritize the findings and leave the files unchanged.']
      prompt.value=templates[i];input();prompt.focus();return
    }
  }
}
function pin(k){
  if(!db.rooms.find(t=>t.id===k)?.peers.length)return
  const node=$('.task[data-room="'+k+'"]')
  clearTimeout(hoverTimer)
  if(expanded.has(k)){expanded.delete(k);node?.classList.remove('peek','pinned')}
  else{expanded.add(k);node?.classList.add('pinned')}
}
function init(){
  initDesktop()
  setupUsage(id=>db.rooms.find(r=>r.id===id))
  // Keep hover transient. A double-click pins the same branch across rerenders.
  $('#tree').addEventListener('mouseover',e=>{
    const task=e.target.closest('.has-peers')
    if(!task||task.contains(e.relatedTarget))return
    clearTimeout(hoverTimer)
    hoverTimer=setTimeout(()=>task.classList.add('peek'),220)
  })
  $('#tree').addEventListener('mouseout',e=>{
    const task=e.target.closest('.has-peers')
    if(!task||task.contains(e.relatedTarget))return
    clearTimeout(hoverTimer)
    task.classList.remove('peek')
  })
  let lastClick=null
  document.addEventListener('click',e=>{
    const el=e.target.closest('[data-do]')
    if(!el){if(!$('#menu').contains(e.target))hideMenu();return}
    if(el.dataset.do==='task'&&el.classList.contains('taskname')){
      const k=el.closest('[data-room]').dataset.room
      const now=performance.now()
      if(lastClick?.id===k&&now-lastClick.at<460){lastClick=null;pin(k);return}
      lastClick={id:k,at:now}
    }
    guard(()=>act(el))
  })
  $('#dialog').addEventListener('close',()=>{
    if(!$('#dialog').open)for(const f of $('#dialog').querySelectorAll('input[type="password"]'))f.value=''
    const t=$('#toast');if(t&&$('#dialog').contains(t))document.body.append(t)})
  $('#dialog').addEventListener('click',e=>{
    if(e.target!==$('#dialog'))return
    const r=e.target.getBoundingClientRect()
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close()
  })
  window.addEventListener('resize',hideMenu)
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'){hideMenu();ui.classList.remove('show')}
    if($('#dialog').open||e.isComposing)return
    if((e.metaKey||e.ctrlKey)&&['k','n'].includes(e.key.toLowerCase())){
      e.preventDefault()
      guard(()=>e.key.toLowerCase()==='k'?search():create(room.project))
    }
  })
  prompt.addEventListener('input',input)
  prompt.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){
      e.preventDefault();guard(send)
    }
  })
}
async function poll(){
  try{
    await sync(offline||!db)
    if(offline)notify('Reconnected')
    offline=false
  }catch{
    if(!offline)notify('Reconnecting to the local service…')
    offline=true
  }finally{setTimeout(poll,db?.rooms.some(r=>r.progress)?650:2000)}
}
init()
poll()
