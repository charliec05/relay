const { contextBridge, ipcRenderer }=require('electron')
contextBridge.exposeInMainWorld('relayDesktop',{
  pickProject:()=>ipcRenderer.invoke('relay:pick'),
  openBrowser:()=>ipcRenderer.invoke('relay:browser'),
  updates:command=>ipcRenderer.invoke('relay:updates',command),
  onUpdate:fn=>{
    const listener=(_,state)=>fn(state)
    ipcRenderer.on('relay:update-state',listener)
    return ()=>ipcRenderer.removeListener('relay:update-state',listener)
  }
})
