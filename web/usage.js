import {$,esc,icon,avatar,label,modal,hideMenu} from './base.js'

const fmt=new Intl.NumberFormat('en-US')
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:2,maximumFractionDigits:8})
export const money=n=>!Number.isFinite(n)?'—':n>0&&n<0.00000001?'<$0.00000001':usd.format(n)
const tokens=n=>Number.isFinite(n)?fmt.format(n):'—'
function metric(value,missing,format=tokens,estimate=false){
  if(!Number.isFinite(value))return '<span class="muted">—</span>'
  return (estimate?'≈ ':'')+esc(format(value))+(missing?'<sup>*</sup>':'')
}
function totals(rows,field){
  const values=rows.map(r=>r[field]).filter(Number.isFinite)
  return values.length?values.reduce((a,b)=>a+b,0):null
}
function usageTable(r,compact=false){
  const rows=r.usage||[]
  if(!rows.length) return `<div class="empty-usage">${icon('clock',16)}${r.count?'No usage was recorded for this chat.':'Usage will appear after the first model call.'}</div>`
  const incomplete=rows.some(x=>x.missingCost||x.missingTokens||x.missingInput||x.missingOutput)
  const estimates=rows.some(x=>x.costType==='estimate')
  const summary={
    costType:estimates?'estimate':null,calls:totals(rows,'calls')
  }
  for(const [key,missing] of [['totalTokens','missingTokens'],['inputTokens','missingInput'],['outputTokens','missingOutput'],['costUsd','missingCost']]){
    summary[key]=totals(rows,key)
    summary[missing]=rows.some(x=>x[missing])
  }
  const partial=['inputTokens','outputTokens','totalTokens','costUsd'].some((k,i)=>summary[k]!=null&&summary[['missingInput','missingOutput','missingTokens','missingCost'][i]])
  const cells=x=>`${compact?'':`<td>${metric(x.inputTokens,x.missingInput)}</td><td>${metric(x.outputTokens,x.missingOutput)}</td>`}
    <td>${metric(x.totalTokens,x.missingTokens)}</td><td>${metric(x.costUsd,x.missingCost,money,x.costType==='estimate')}</td>`
  return `<div class="usagescroll"><table class="usagetable">
    <thead><tr><th>Model</th>${compact?'':'<th>Input</th><th>Output</th>'}<th>Tokens</th><th>Cost</th></tr></thead>
    <tbody>${rows.map(x=>`<tr><td><div class="usage-model">${avatar({provider:x.provider,model:x.model},17)}<span>${esc(x.model)}${compact?'':`<small>${esc(label(x))} · ${esc(x.names.join(', '))} · ${tokens(x.calls)} ${x.calls===1?'call':'calls'}</small>`}</span></div></td>${cells(x)}</tr>`).join('')}</tbody>
    <tfoot><tr><td>Total</td>${cells(summary)}</tr></tfoot></table></div>
    ${incomplete||estimates||r.legacyUsage?`<div class="usage-notes">${incomplete?'— Unreported. ':''}${partial?'* Partial total. ':''}${estimates?'≈ Includes estimated costs. ':''}${r.legacyUsage?'Earlier messages predate usage tracking.':''}</div>`:''}
    ${compact?'':`<p>Costs are in USD. Totals include the lead and all collaborators in this chat. Subscription tools may report tokens without a separate charge.</p>`}`
}

let timer,showing='',detail=''
function hide(){
  clearTimeout(timer)
  const tip=$('#usage-tip')
  if(tip)tip.hidden=true
  showing=''
}
export function openUsage(r){
  hide()
  hideMenu()
  detail=r.id
  modal('Chat usage',`<div class="pad stack usage-body"><strong>${esc(r.title)}</strong><div id="usage-detail">${usageTable(r)}</div></div>`,'usage-dialog')
}
export function refreshUsage(rooms){
  if(detail&&$('#dialog').open&&$('#usage-detail')){
    const r=rooms.find(r=>r.id===detail)
    if(r)$('#usage-detail').innerHTML=usageTable(r)
  }
  if(showing){
    const item=$('.task[data-room="'+showing+'"] .taskname')
    const r=rooms.find(r=>r.id===showing)
    if(!r||!item?.matches(':hover'))hide()
    else preview(r,item)
  }
}
function preview(r,item){
  if(!item||!r||!$('#menu').hidden||$('#dialog').open)return
  const tip=$('#usage-tip')
  tip.innerHTML=`<div class="tiphead">Chat usage<small>Right-click for details</small></div>${usageTable(r,true)}`
  showing=r.id
  tip.hidden=false
  const rect=item.getBoundingClientRect()
  tip.style.left=Math.max(10,Math.min($('aside').getBoundingClientRect().right+10,innerWidth-tip.offsetWidth-10))+'px'
  tip.style.top=Math.max(10,Math.min(rect.top-8,innerHeight-tip.offsetHeight-10))+'px'
}
export function setupUsage(getRoom){
  const tree=$('#tree')
  const tip=document.createElement('div')
  tip.id='usage-tip'
  tip.hidden=true
  tip.setAttribute('role','tooltip')
  document.body.append(tip)
  tree.addEventListener('contextmenu',e=>{
    const task=e.target.closest('.taskline')?.closest('.task')
    if(!task)return
    e.preventDefault()
    openUsage(getRoom(task.dataset.room))
  })
  tree.addEventListener('mouseover',e=>{
    const name=e.target.closest('.taskname')
    if(!name||name.contains(e.relatedTarget)||!matchMedia('(hover: hover)').matches)return
    hide()
    const id=name.closest('.task').dataset.room
    timer=setTimeout(()=>{
      const current=$('.task[data-room="'+id+'"] .taskname')
      if(current?.matches(':hover'))preview(getRoom(id),current)
    },950)
  })
  tree.addEventListener('mouseout',e=>{
    const name=e.target.closest('.taskname')
    if(name&&!name.contains(e.relatedTarget))hide()
  })
  tree.addEventListener('scroll',hide)
  document.addEventListener('pointerdown',hide,true)
  window.addEventListener('blur',hide)
  window.addEventListener('resize',hide)
  document.addEventListener('keydown',e=>{if(e.key==='Escape')hide()})
}
