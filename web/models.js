import {$,esc,icon,avatar,label,tool,modal,close,notify,cli} from './base.js'
import {routerButton,routerPanel} from './router.js'
const presets=[
  ['openai','OpenAI compatible','https://api.openai.com/v1',''],
  ['responses','OpenAI Responses','https://api.openai.com/v1','OpenAI'],
  ['anthropic','Anthropic Messages','https://api.anthropic.com/v1','Anthropic'],
  ['gemini','Google Gemini','https://generativelanguage.googleapis.com/v1beta','Gemini'],
  ['openai','DeepSeek','https://api.deepseek.com/v1','DeepSeek'],
  ['openrouter','OpenRouter','https://openrouter.ai/api/v1','OpenRouter'],
  ['openai','Ollama','http://127.0.0.1:11434/v1','Ollama'],
  ['openai','Kimi (global)','https://api.moonshot.ai/v1','Kimi'],
  ['openai','Kimi (China)','https://api.moonshot.cn/v1','KimiCN'],
  ['openai','LM Studio','http://127.0.0.1:1234/v1','Local'],
  ['codex','Codex CLI','','Codex'],
  ['claude','Claude Code','','Claude']
]
function listen(d,handler){
  d.onclick=e=>{
    const node=e.target.closest('[data-panel]')
    if(node)Promise.resolve(handler(node.dataset.panel,node)).catch(e=>notify(e.message))
  }
}
export function modelPanel(ctx){
  const {db,room,post,sync,models,change,tab}=ctx
  const filtered=db.agents.filter(a=>tab==='all'||(cli(a)?'cli':'api')===tab)
  const dialog=modal('Models',`<div class="modelbar">
  <div class="segments">${[['all','All'],['cli','CLI'],['api','API']].map(([k,name])=>`<button data-panel="${k}" class="${tab===k?'chosen':''}">${name}</button>`).join('')}</div>
  <span class="space"></span><button class="iconbtn" title="Refresh local sign-ins and Ollama" data-panel="refresh">${icon('refresh-cw',16)}</button>
  <button class="primary" data-panel="add">${icon('plus',16)}Add model</button></div>
  <div class="models pad">
  ${tab!=='cli'?routerButton(db):''}
  ${filtered.map(a=>`<div class="modelrow ${a.id===room.lead?'selected':''}">
  <div class="brandbox">${avatar(a,24)}</div>
  <div class="modeltext"><strong>${esc(a.name)}</strong><small title="${esc(a.baseUrl||a.model)}">${esc(label(a))}${a.model?' · '+esc(a.model):''}</small></div>
  <span class="space"></span><span class="status ${a.ready?'':'warn'}" title="${esc(a.detail)}">${esc(a.ready?(a.id===room.lead?'Lead':a.detail):a.authError?'Sign in again':a.detail)}</span>
  ${a.id!==room.lead&&a.ready?`<button class="iconbtn" data-panel="use" data-id="${a.id}" title="Set as lead for this chat">${icon('play',15)}</button>`:''}
  <button class="iconbtn" data-panel="edit" data-id="${a.id}" title="Edit ${esc(a.name)}">${icon('pencil',15)}</button>
  </div>`).join('')||'<p>No models in this category.</p>'}
  <p>Use ${icon('play',12)} to pick a lead for this chat. In Auto mode, other invited models can receive messages and context.</p>
  </div>`,'modelbox')
  listen(dialog,async(action,node)=>{
    if(action==='router')return routerPanel(ctx)
    if(action==='add'||action==='edit')return editAgent(ctx,db.agents.find(a=>a.id===node.dataset.id))
    if(action==='use'){await change({lead:node.dataset.id});close();return}
    if(action==='refresh'){
      node.disabled=true
      try{await post('refresh');await sync();if(dialog.open&&node.isConnected)models(tab)}
      finally{node.disabled=false}
      return
    }
    models(action)
  })
}
export function editAgent(ctx,a){
  const {post,sync,models,tab}=ctx
  const shared=a?.provider==='openrouter'
  let index=presets.findIndex(p=>p[0]===a?.provider&&p[2]===(a?.baseUrl||''))
  if(index<0)index=Math.max(0,presets.findIndex(p=>p[0]===a?.provider))
  const d=modal(a?'Edit model':'Add model',`<form id="editor" class="pad stack">
  <div class="split">
    <label>Provider<select name="preset" ${shared?'disabled':''}>${presets.map(([_,n],i)=>`<option value="${i}" ${index===i?'selected':''}>${n}</option>`).join('')}</select></label>
    <label>Agent name<input name="nick" autofocus required maxlength="24" value="${esc(a?.name)}" placeholder="Reviewer"></label>
  </div>
  <div id="api" class="stack">
    <label>Base URL<input name="baseUrl" type="url" placeholder="https://…/v1" value="${esc(a?.baseUrl||presets[index][2])}"></label>
    <label>API Key<input name="apiKey" type="password" autocomplete="new-password" placeholder="${a?.hasKey?'Leave blank to keep the current key':'Optional for local models'}"></label>
    <p>Keys stay in server memory. Re-enter the key after a restart or when changing endpoints.</p>
    ${a?.keyRequired?'<label class="inline"><input type="checkbox" name="forget">Clear the saved key</label>':''}
  </div>
  <label>Model ID<div class="fieldrow"><input name="model" list="choices" value="${esc(a?.model)}"><datalist id="choices"></datalist><button id="load" class="soft" type="button" data-panel="load">Load models</button></div></label>
  <div id="choose-model" hidden></div>
  <p id="login"></p>
  <label>Role (optional)<textarea name="role" rows="2" placeholder="Check edge cases and test coverage">${esc(a?.role)}</textarea></label>
  <label class="inline"><input type="checkbox" name="invite" ${a?.invite===false?'':'checked'}>Allow other chats to invite this model and share context</label>
  <div id="fileaccess"><label class="inline"><input type="checkbox" name="files" ${a?.files?'checked':''}>Allow workspace file access</label>
  <p>Share file names, diffs and requested text with this endpoint. In edit mode, it can also write text files.</p></div>
  <div id="validation" role="alert"></div>
  <div class="end">${a?'<button type="button" class="danger" data-panel="remove">Remove</button><span class="space"></span>':''}
    <button type="button" class="soft" data-panel="cancel">Back</button><button class="primary" type="submit">Save</button>
  </div></form>`,'editbox')
  const form=$('#editor'), f=form.elements
  function fields(reset){
    let [provider,_,base,nick]=presets[f.preset.value]
    if(reset&&provider==='openrouter')return routerPanel(ctx)
    if(reset){
      f.baseUrl.value=base;f.apiKey.value='';f.model.value='';f.files.checked=false
      if(!a||!f.nick.value)f.nick.value=nick
      $('#choose-model').hidden=true;$('#choices').innerHTML=''
    }
    const isCli=cli({provider})
    $('#api').hidden=$('#fileaccess').hidden=$('#load').hidden=isCli
    f.model.placeholder=isCli?'Leave blank for the CLI default':'Enter an ID or load models'
    f.model.required=f.baseUrl.required=!isCli
    if(shared){$('#api').hidden=$('#load').hidden=true;f.model.readOnly=true}
    $('#login').hidden=!isCli
    $('#login').textContent=(provider===a?.provider?a?.detail?.replace(/\.$/,'')+'. ':'')+'Uses your local CLI session. '+(provider==='claude'?'Claude can read and edit files. Ask Codex to run commands.':'Uses this chat’s file access settings.')
  }
  fields(false)
  f.preset.onchange=()=>fields(true)
  f.baseUrl.oninput=()=>{f.apiKey.value='';f.apiKey.placeholder='Enter your key for this endpoint';$('#choose-model').hidden=true;$('#choices').innerHTML=''}
  const config=()=>({id:a?.id,name:f.nick.value,provider:presets[f.preset.value][0],baseUrl:f.baseUrl.value,model:f.model.value,role:f.role.value,apiKey:f.apiKey.value,forgetKey:f.forget?.checked,invite:f.invite.checked,files:f.files.checked})
  const error=err=>{if($('#validation'))$('#validation').textContent=err.message}
  listen(d,async(action,node)=>{
    if(action==='cancel')return models(tab)
    if(action==='remove'){
      if(node.textContent==='Remove'){node.textContent='Confirm removal';return}
      await post('remove',{id:a.id});await sync();models()
    }
    if(action==='load'){
      $('#validation').textContent=''
      node.disabled=true;node.textContent='Loading…'
      try{
        const request=config()
        const {models:names}=await post('models',request)
        if(!form.isConnected||config().baseUrl!==request.baseUrl||request.provider!==config().provider)return
        if(!names.length)throw Error('No models found. Enter a model ID.')
        const options=names.map(n=>`<option value="${esc(n)}">${esc(n)}</option>`).join('')
        $('#choices').innerHTML=options
        $('#choose-model').innerHTML=`<select aria-label="Available models"><option value="">Choose a model (${names.length})</option>${options}</select>`
        $('#choose-model').hidden=false
        $('#choose-model select').onchange=e=>{f.model.value=e.target.value;$('#choose-model').hidden=true}
        if(names.length===1)f.model.value=names[0]
      }catch(e){error(e)}finally{node.disabled=false;node.textContent='Load models'}
    }
  })
  form.onsubmit=async e=>{
    e.preventDefault()
    try{await post('agent',config());await sync();models()}catch(e){error(e)}
  }
}
