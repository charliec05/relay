import {$,esc,icon,avatar,modal,notify} from './base.js'
import {money} from './usage.js'
const logo='<img src="/icons/openrouter.svg" alt="" width="20" height="20">'
const format=n=>n==null?'—':n.toLocaleString('en-US')
const context=n=>n>=1000?Math.round(n/1000)+'k':format(n)
const rate=m=>m.free?'Free':m.input===null||m.output===null?'Variable':money(m.input)+' / '+money(m.output)

export function routerButton(db){
  return `<button class="router-banner" data-panel="router">${logo}<span><b>OpenRouter</b><small>${db.router?.connected?format(db.router.count)+' text models available':'Use one key to discover models'}</small></span><span class="space"></span><strong>${db.router?.connected?'Browse':'Connect'}</strong>${icon('chevron-right',15)}</button>`
}
export async function routerPanel(ctx,replace=false){
  const {db,post,sync,models}=ctx
  const d=modal('OpenRouter',`<div class="pad stack" id="router-connect">
    <div class="router-intro">${logo}<div><strong>${replace?'Change API key':'Connect your account'}</strong>
    <p>Relay checks which text models this key can access and reads its spending limits. No test prompts are sent.</p></div></div>
    <form id="routerform" class="stack">
    <label>OpenRouter API key<input id="router-key" type="password" autocomplete="new-password" placeholder="sk-or-v1-…" required autofocus spellcheck="false"></label>
    <p>Use a regular inference key. Relay keeps it in server memory until you disconnect or restart. ${replace?'A new key replaces access for all linked models.':''}</p>
    <div id="validation" role="alert"></div>
    <div class="end"><button class="soft" type="button" id="router-back">Back</button><button class="primary">Connect</button></div>
    </form>
  </div>`,'router-connect')
  const form=$('#routerform'),field=$('#router-key'),submit=form.querySelector('.primary'),error=$('#validation')
  const pending=()=>{field.disabled=true;submit.disabled=true;submit.textContent='Checking access…';error.textContent=''}
  $('#router-back').onclick=()=>models()
  async function connect(lookup){
    if(submit.disabled)return
    const key=field.value.trim()
    if(!lookup&&!key)return
    pending()
    try {
      const data=lookup?(await post('router-catalog')).access:await post('router-connect',{apiKey:key})
      field.value=''
      await sync()
      if(data&&form.isConnected&&d.open)catalog(ctx,data)
    } catch(e) {
      error.textContent=e.message
      await sync().catch(()=>{})
    } finally {
      if(form.isConnected){
        field.disabled=false;submit.disabled=false;submit.textContent='Connect'
        field.focus()
      }
    }
  }
  form.onsubmit=e=>{e.preventDefault();connect(false)}
  field.oninput=e=>{
    if(e.inputType==='insertFromPaste'&&field.value.trim().length>12)connect(false)
  }
  if(db.router?.connected&&!replace)await connect(true)
}

function limits(account){
  const lines=[
    ['Key spend',money(account.spent)],
    ['This month',money(account.month)],
    ['Key remaining',account.uncapped?'No key cap':money(account.remaining)]
  ]
  if(account.effective!==null&&account.effective!==account.remaining)lines.push(['Budget left',money(account.effective)])
  const notes=[]
  if(account.freeTier===true)notes.push('Free tier')
  if(account.limit!==null)notes.push('Key cap '+money(account.limit)+(account.reset?' ('+account.reset+')':''))
  if(account.freeLimit!=null)notes.push(format(account.freeRemaining)+' of '+format(account.freeLimit)+' free requests left today')
  if(account.expires)notes.push('Expires '+new Date(account.expires).toLocaleDateString('en-US'))
  return `<div class="router-limits">${lines.map(([title,n])=>`<span><small>${title}</small><b>${esc(n)}</b></span>`).join('')}</div>
  ${notes.length?`<p class="cap-note">${esc(notes.join(' · '))}</p>`:''}
  ${account.effective===0||account.remaining===0?'<p class="plan-warning">The spending limit is exhausted. Paid requests may be blocked.</p>':''}`
}

function catalog(ctx,data){
  const {db,post,sync,models}=ctx
  const linked=new Set(db.agents.filter(a=>a.provider==='openrouter').map(a=>a.model))
  const selected=new Set()
  const d=modal('OpenRouter',`<div id="router-catalog" class="pad">
    <div class="router-info">${logo}<strong>${format(data.models.length)} available text models</strong><span class="space"></span>
    <button id="router-refresh" title="Refresh limits and models" aria-label="Refresh limits and models" class="iconbtn">${icon('refresh-cw',16)}</button>
    <button class="textbtn" id="router-replace">Change key</button>
    <button class="textbtn" id="router-forget">Disconnect</button></div>
    ${limits(data.account)}
    <div class="router-search"><div>${icon('search',16)}<input id="router-search" type="search" placeholder="Search models or providers" aria-label="Search models or providers" autofocus></div>
    <label class="inline"><input type="checkbox" id="router-free">Free only</label></div>
    <div class="rate-head"><span id="router-count"></span><span>Context</span><span>Input / output per 1M</span></div>
    <div id="router-list"></div>
    <div class="router-access">
      <label class="inline"><input type="checkbox" id="router-invite" checked>Allow automatic collaboration and share chat context</label>
      <label class="inline"><input type="checkbox" id="router-files">Share workspace files and allow edits in edit mode</label>
      <p>Access reflects this key’s policies. Credits and provider availability can still affect requests.</p>
    </div>
    <div id="validation" role="alert"></div>
    <div class="end"><button class="soft" id="router-done">Back to models</button><button class="primary" id="router-add" disabled>Add models</button></div>
  </div>`,'router-browser')
  const wrapper=$('#router-catalog'),list=$('#router-list'),query=$('#router-search'),free=$('#router-free'),add=$('#router-add'),error=$('#validation')
  const active=()=>wrapper.isConnected&&d.open
  const capacity=Math.max(0,24-db.agents.length)
  function update(){
    add.disabled=selected.size===0||selected.size>capacity
    add.textContent=selected.size?'Add '+selected.size+(selected.size===1?' model':' models'):'Add models'
    error.textContent=selected.size>capacity?'Choose up to '+capacity+' more models or remove unused agents.':''
  }
  function render(){
    const q=query.value.trim().toLowerCase()
    const filtered=data.models.filter(m=>(!free.checked||m.free)&&(m.name+' '+m.id).toLowerCase().includes(q))
    $('#router-count').textContent='Model ('+format(filtered.length)+')'
    list.innerHTML=filtered.map(m=>`<label class="router-row">
      <span class="router-model"><input type="checkbox" value="${esc(m.id)}" ${linked.has(m.id)?'checked disabled':selected.has(m.id)?'checked':''}>
      ${avatar({provider:'openai',model:m.id},19)}
      <span><b title="${esc(m.name)}">${esc(m.name)}${linked.has(m.id)?' · Added':''}</b><small title="${esc(m.id)}">${esc(m.id)}</small></span></span>
      <span>${context(m.context)}</span><span class="${m.free?'free':''}">${esc(rate(m))}</span>
      </label>`).join('')||`<p>${data.models.length?'No matching models.':'This key has no eligible text models.'}</p>`
    list.scrollTop=0
    update()
  }
  query.oninput=free.onchange=render
  list.onchange=e=>{const {checked,value}=e.target;checked?selected.add(value):selected.delete(value);update()}
  render()
  $('#router-done').onclick=()=>models()
  $('#router-replace').onclick=()=>routerPanel(ctx,true)
  async function run(btn,action){
    error.textContent=''
    btn.disabled=true
    try {await action()}catch(e){error.textContent=e.message;await sync().catch(()=>{})}
    finally{btn.disabled=false}
  }
  $('#router-refresh').onclick=e=>run(e.currentTarget,async()=>{
    const result=await post('router-connect')
    await sync()
    if(active())catalog(ctx,result)
  })
  $('#router-forget').onclick=e=>run(e.currentTarget,async()=>{
    await post('router-forget')
    await sync()
    if(active())models()
  })
  add.onclick=()=>run(add,async()=>{
    const {ids}=await post('router-add',{models:[...selected],invite:$('#router-invite').checked,files:$('#router-files').checked})
    await sync()
    if(active())models()
    notify(ids.length===1?'1 model added':ids.length+' models added')
  })
}
