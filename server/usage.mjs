const valid = v => Number.isFinite(v) && v>=0
const count = v => Number.isSafeInteger(v) && v>=0

// Keep provider/model snapshots so edits and deleted agents cannot rewrite history.
export function trackUsage(room,agent,observed={}){
  const model=(typeof observed.model==='string' && observed.model.trim().slice(0,200)) ||
    agent.model || ({codex:'Codex default',claude:'Claude default'})[agent.provider] || agent.name
  const provider=agent.provider==='openai'&&agent.baseUrl?.replace(/\/+$/,'')==='https://openrouter.ai/api/v1'?'openrouter':agent.provider
  const rows=room.usage??=[]
  let row=rows.find(r=>r.provider===provider&&r.model===model)
  if(!row){
    row={provider,model,names:[],calls:0,inputTokens:null,outputTokens:null,totalTokens:null,
      costUsd:null,costType:null,missingTokens:0,missingCost:0,missingInput:0,missingOutput:0}
    rows.push(row)
  }
  row.calls++
  if(!row.names.includes(agent.name))row.names.push(agent.name)
  const {inputTokens,outputTokens,costUsd,costType}=observed
  const total=count(observed.totalTokens)?observed.totalTokens:
    count(inputTokens)&&count(outputTokens)?inputTokens+outputTokens:null
  for(const [field,value,missing] of [['inputTokens',inputTokens,'missingInput'],['outputTokens',outputTokens,'missingOutput'],['totalTokens',total,'missingTokens']]){
    if(count(value))row[field]=(row[field]??0)+value
    else row[missing]++
  }
  if(valid(costUsd)&&['reported','estimate'].includes(costType)){
    row.costUsd=(row.costUsd??0)+costUsd
    row.costType=costType==='estimate'||row.costType==='estimate'?'estimate':'reported'
  }else row.missingCost++
}


function dailyRow(db,id,day) {
  const ledger=db.usageDaily??={}
  const bucket=ledger[day]??={}
  return bucket[id]??={calls:0,totalTokens:null,costUsd:null,missingTokens:0,missingCost:0,estimated:false}
}

// Older releases kept totals per chat. Only migrate rows with an unambiguous day and sender.
export function initializeLedger(db){
  if(db.usageDaily)return
  db.usageDaily={}
  for(const room of db.rooms){
    if(!room.usage?.length || !room.messages.length || room.running)continue
    const dates=new Set(room.messages.map(m=>Number.isFinite(m.time)?new Date(m.time).toISOString().slice(0,10):null))
    if(dates.size!==1||dates.has(null))continue
    for(const usage of room.usage){
      if(usage.names?.length!==1)continue
      const senders=new Set(room.messages.filter(m=>m.from && m.name===usage.names[0]).map(m=>m.from))
      if(senders.size!==1)continue
      const [id]=senders
      if(!db.agents.some(a=>a.id===id))continue
      const row=dailyRow(db,id,[...dates][0])
      for(const field of ['calls','missingCost','missingTokens','costUsd','totalTokens']){
        if(valid(usage[field]))row[field]=(row[field]??0)+usage[field]
      }
      if(usage.costType==='estimate')row.estimated=true
    }
  }
}

export function recordDailyUsage(db,agent,observed={},at=new Date()){
  const row=dailyRow(db,agent.id,at.toISOString().slice(0,10))
  row.calls++
  const {inputTokens,outputTokens,costUsd,costType}=observed
  const total=count(observed.totalTokens)?observed.totalTokens:
    count(inputTokens)&&count(outputTokens)?inputTokens+outputTokens:null
  if(total===null)row.missingTokens++
  else row.totalTokens=(row.totalTokens??0)+total
  if(valid(costUsd)&&['reported','estimate'].includes(costType)){
    row.costUsd=(row.costUsd??0)+costUsd
    if(costType==='estimate')row.estimated=true
  }else row.missingCost++
}
