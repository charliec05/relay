import icons from './icons.js'
import {marked} from './marked.js'
import purify from './purify.js'
export const $=s=>document.querySelector(s)
export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
export const icon=(k,size=17)=>'<svg class="ico" aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" fill="none">'+(icons[k]||icons.bot)+'</svg>'
export const brand=a=>{
  if(!a)return ''
  if(a.provider==='codex'||a.provider==='claude') return a.provider
  const word=[a.name,a.model,a.provider==='openrouter'?'':a.baseUrl].join(' ').toLowerCase()
  const key=['qwen','deepseek','gemini','claude','grok','moonshot','mistral','ollama','openrouter'].find(x=>word.includes(x))
  return key||({anthropic:'claude',gemini:'gemini',responses:'openai'}[a.provider])||(/openai|gpt/.test(word)?'openai':a.provider==='openrouter'?'openrouter':'')
}
export function avatar(a,size=20){
  const key=brand(a)
  if(!key)return icon('bot',size)
  const n=key==='codex'?Math.round(size*1.25):size
  return '<img class="avatar '+key+'" width="'+n+'" height="'+n+'" src="/icons/'+key+'.svg" alt="">'
}
export const cli=a=>['codex','claude'].includes(a?.provider)
export const label=a=>({codex:'Codex CLI',claude:'Claude Code',openrouter:'OpenRouter',openai:'OpenAI compatible',responses:'Responses',anthropic:'Anthropic',gemini:'Gemini'})[a?.provider] || 'Model'
export const project=r=>r.project?.split(/[\\/]/).filter(Boolean).at(-1)||'Local workspace'
export const when=t=>new Date(t).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit',hour12:false})
export const tool=(action,glyph,hint,disabled=false)=>'<button class="iconbtn" data-do="'+action+'" title="'+esc(hint)+'" aria-label="'+esc(hint)+'" '+(disabled?'disabled':'')+'>'+icon(glyph)+'</button>'
export async function request(action,body) {
  const res=await fetch('/api/'+action, {method:body?'POST':'GET',headers:{'X-Relay':'1','Content-Type':'application/json'},body:body&&JSON.stringify(body)})
  const result=await res.json()
  if(!res.ok)throw Error(result.error||'Request failed.')
  return result
}
let timer
export function notify(msg){
  const box=$('#toast')
  const d=$('#dialog')
  if(d.open)d.append(box)
  else document.body.append(box)
  box.textContent=msg
  box.hidden=false
  clearTimeout(timer)
  timer=setTimeout(()=>box.hidden=true,3800)
}
export function md(text) {
  const html=marked.parse(text,{breaks:true})
  return purify.sanitize(html,{ALLOWED_TAGS:['p','br','strong','em','del','blockquote','pre','code','ul','ol','li','h1','h2','h3','h4','h5','hr','table','thead','tbody','th','tr','td','b','i','a'],ALLOWED_ATTR:['href','title'],ALLOWED_URI_REGEXP:/^https?:\/\//i,ALLOW_DATA_ATTR:false})
}
export function pop(anchor,html){
  const menu=$('#menu')
  menu.innerHTML=html
  menu.hidden=false
  const r=anchor.getBoundingClientRect()
  menu.style.left=Math.max(8,Math.min(innerWidth-menu.offsetWidth-10,r.left))+'px'
  menu.style.top=Math.max(8,r.bottom+menu.offsetHeight+14<innerHeight?r.bottom+5:r.top-menu.offsetHeight-6)+'px'
  menu.querySelector('button:not([disabled])')?.focus({preventScroll:true})
}
export const hideMenu=()=>{$('#menu').hidden=true}
export function modal(title,html,size=''){
  const d=$('#dialog')
  if(d.contains($('#toast'))) document.body.append($('#toast'))
  d.onclick=null
  d.className=size
  d.innerHTML='<div class="modalhead"><h2>'+esc(title)+'</h2><span class="space"></span>'+tool('close','x','Close')+'</div>'+html
  if(!d.open)d.showModal()
  d.scrollTop=0
  d.querySelector('[autofocus]')?.focus()
  return d
}
export const close=()=>$('#dialog').close()
export const row=(action,html,active=false,extra='')=>'<button data-do="'+action+'" '+extra+'>'+html+(active?'<span class="space"></span>'+icon('check',15):'')+'</button>'
