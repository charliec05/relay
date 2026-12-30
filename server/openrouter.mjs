export const routerBase = 'https://openrouter.ai/api/v1'
const number = value => {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}
const string = v => typeof v === 'string' ? v.slice(0,200) : ''
const perMillion = value => {
  const n = number(value)
  return n === null ? null : n * 1_000_000
}

async function metadata(path,key,signal) {
  let response
  try {
    response=await fetch(routerBase+path,{
      headers:{Authorization:'Bearer '+key,Accept:'application/json'},
      redirect:'error',signal,cache:'no-store'
    })
  } catch {
    throw Error('Could not reach OpenRouter. Check your connection and try again.')
  }
  if (!response.ok) {
    await response.body?.cancel()
    const reason = ({
      401:'The key was rejected. Check the key and its expiration date.',
      402:'OpenRouter reports insufficient credits.',
      403:'This key cannot access this resource. Check workspace permissions.',
      429:'Too many requests. Try again later.'
    })[response.status] || 'Could not check access. Try again later.'
    throw Object.assign(Error('OpenRouter '+response.status+'. '+reason),{status:response.status})
  }
  try {
    const chunks=[]
    let size=0
    for await (const chunk of response.body) {
      size+=chunk.length
      if (size > 24*1024*1024) throw Error()
      chunks.push(chunk)
    }
    return JSON.parse(Buffer.concat(chunks).toString()).data
  } catch { throw Error('OpenRouter returned an invalid response. Try again.') }
}

// The public catalog would include models blocked by the user's guardrails.
export async function discoverRouter(apiKey) {
  const key=apiKey?.trim()
  if (!key || key.length>1024 || /[^\x21-\x7E]/.test(key)) throw Error('Enter a valid OpenRouter API key.')
  const signal=AbortSignal.timeout(25000)
  const [info,entries]=await Promise.all([
    metadata('/key',key,signal),
    metadata('/models/user',key,signal)
  ])
  if(!info || typeof info!=='object' || Array.isArray(info) || !Array.isArray(entries))
    throw Error('OpenRouter could not verify access to these models.')
  if(info.is_management_key===true) throw Error('Use a regular OpenRouter inference key to run models.')
  if(info.expires_at && Date.parse(info.expires_at)<=Date.now()) throw Error('This OpenRouter key has expired.')
  const seen=new Set(),models=[]
  for(const m of entries){
    const id=string(m?.id)
    const input=m?.architecture?.input_modalities,output=m?.architecture?.output_modalities
    if(!id || id!==m.id || seen.has(id) || /[\s\x00-\x1f]/.test(id) || id.includes(key))continue
    if(Array.isArray(input) && !input.includes('text'))continue
    if(Array.isArray(output) && !output.includes('text'))continue
    const name=string(m.name)
    const p=perMillion(m.pricing?.prompt),c=perMillion(m.pricing?.completion)
    const requestFee=number(m.pricing?.request)
    models.push({id,name:name&&!name.includes(key)?name:id,context:number(m.context_length),
      input:p,output:c,free:p===0&&c===0&&(requestFee===0||m.pricing?.request==null)})
    seen.add(id)
  }
  const budget=info.effective_budget
  const free=info.free_model_daily_requests
  return {models,checked:Date.now(),account:{
    spent:number(info.usage),today:number(info.usage_daily),month:number(info.usage_monthly),
    uncapped:info.limit===null&&info.limit_remaining==null,
    limit:number(info.limit),remaining:number(info.limit_remaining),
    reset:['daily','weekly','monthly'].includes(info.limit_reset)?info.limit_reset:null,
    effective:number(budget?.remaining_usd),
    expires:Date.parse(info.expires_at)||null,
    freeLimit:number(free?.limit),freeRemaining:number(free?.remaining),
    freeTier:typeof info.is_free_tier==='boolean'?info.is_free_tier:null
  }}
}

export function createRouter(){
  let apiKey='',access=null,revision=0
  const has=id=>access?.models.some(m=>m.id===id)??false
  return {
    async connect(key){
      const candidate=key?.trim()||apiKey
      const attempt=++revision
      let updated
      try { updated=await discoverRouter(candidate) }
      catch(e){
        if(attempt===revision&&apiKey===candidate){apiKey='';access=null}
        throw e
      }
      if(attempt!==revision) throw Error('This connection was replaced. Please try again.')
      apiKey=candidate
      access=updated
      return access
    },
    catalog(){return access},
    async metadata(){
      if(!apiKey)throw Error('Connect OpenRouter first.')
      return metadata('/key',apiKey,AbortSignal.timeout(15000))
    },
    async balance(){
      if(!apiKey)throw Error('Connect OpenRouter first.')
      return metadata('/credits',apiKey,AbortSignal.timeout(15000))
    },
    has,
    key(model){
      if(!has(model))throw Error('Reconnect OpenRouter and check that this key allows the selected model.')
      return apiKey
    },
    forget(){revision++;apiKey='';access=null}
  }
}

export function appendRouterModels(agents,models,opts,nextId) {
  const existing=new Set(agents.filter(a=>a.provider==='openrouter').map(a=>a.model))
  const names=new Set(['everyone','relay','user','all',...agents.map(a=>a.name.toLowerCase())])
  const added=[]
  for(const model of models){
    if(existing.has(model))continue
    const base=(model.split('/').pop().replace(/[^a-zA-Z0-9_-]+/g,'-').replace(/^-+|-+$/g,'')||'Router').slice(0,20)
    let name=base
    for(let i=2;names.has(name.toLowerCase());i++) name=base+'-'+i
    const agent={id:nextId(),provider:'openrouter',name,model,baseUrl:routerBase,role:'',
      invite:!!opts.invite,files:!!opts.files,keyRequired:true}
    agents.push(agent)
    added.push(agent)
    names.add(name.toLowerCase())
    existing.add(model)
  }
  return added
}
