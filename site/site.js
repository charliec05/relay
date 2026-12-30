import { detectPlatform } from './platform.js'

const $ = selector => document.querySelector(selector)
const $$ = selector => Array.from(document.querySelectorAll(selector))
const nav = $('#primary')
function menu(open) {
  nav.classList.toggle('open', open)
  $('.menu').setAttribute('aria-expanded', String(open))
}
$('.menu').onclick = () => menu(!nav.classList.contains('open'))
document.addEventListener('click', event => {
  if (!event.target.closest('.menu')) menu(false)
})
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && nav.classList.contains('open')) {
    menu(false)
    $('.menu').focus()
  }
})

const builds = new Map($$('.build[data-build]').map(a => [a.dataset.build, a]))
const main = $('#recommend')
const modal = $('#install')
const steps = {
  macOS: ['Open the downloaded DMG and drag Relay to Applications.', 'Open Relay from Applications. Choose Models to connect your first agent.'],
  Windows: ['Open the downloaded EXE. Review any Windows prompts.', 'The installer sets up Relay for your account and launches it. Choose Models to connect your first agent.'],
  Linux: ['In your file manager, open the AppImage properties and allow execution as a program.', 'Open the AppImage and choose Models. Your distribution may require FUSE support.']
}
function guide(link) {
  const os = link.dataset.os
  $('#steps-title').textContent = 'Install Relay on ' + os
  $('.filename').textContent = link.href.split('/').at(-1)
  $('#again').href = link.href
  $('dialog ol').replaceChildren(...steps[os].map(step => {
    const item = document.createElement('li')
    item.textContent = step
    return item
  }))
  modal.showModal()
}
function onDownload(event) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  const build = builds.get(event.currentTarget.dataset.build)
  if (build && typeof modal.showModal === 'function') guide(build)
  // Keep native navigation so the browser downloads the GitHub attachment directly.
}
for (const link of [...builds.values(),main]) link.addEventListener('click',onDownload)
$('.dismiss').onclick = $('#change').onclick = () => modal.close()
modal.addEventListener('click',event => {
  if (event.target !== modal) return
  const b = modal.getBoundingClientRect()
  if (event.clientX < b.left || event.clientX > b.right || event.clientY < b.top || event.clientY > b.bottom) modal.close()
})
detectPlatform().then(id => {
  const build = builds.get(id)
  if (!build) {
    main.querySelector('span').textContent = 'View downloads'
    return
  }
  main.dataset.build = id
  main.href = build.href
  main.title = build.querySelector('b').textContent + ' · ' + build.querySelector('small').textContent
  main.querySelector('span').textContent = 'Download for ' + (build.dataset.os === 'macOS' ? 'Mac' : build.dataset.os)
  const label = {macOS:'Windows & Linux',Windows:'Mac & Linux',Linux:'Mac & Windows'}
  $('#alternatives').textContent = 'Also for ' + label[build.dataset.os] + ' · All builds'
  build.classList.add('current')
  build.querySelector('small').prepend('Recommended · ')
}).catch(() => { /* All links are available without browser hints. */ })

$('.note a[href="#updates"]')?.addEventListener('click', () => { $('#updates').open = true })
const tabs = $$('[role=tab]')
const summaries = {
  chat: ['Retry policy', 'Pick a lead for each chat. Open a collaborator’s thread to see who asked what.'],
  diff: ['File changes', 'Each project chat has its own Git worktree. Review changes before you merge.'],
  usage: ['Usage & budgets', 'See how much each model used, including calls from collaborators.'],
  jobs: ['Schedules', 'Choose a lead and a time. Schedules start in read-only mode with one model.']
}
function show(id, peer = '') {
  for (const tab of tabs) {
    const active = tab.getAttribute('aria-controls') === id
    tab.setAttribute('aria-selected', String(active))
    tab.tabIndex = active ? 0 : -1
    $('#' + tab.getAttribute('aria-controls')).hidden = !active
  }
  for (const btn of $$('.rail button')) {
    btn.classList.toggle('active',peer ? btn.dataset.peer === peer : btn.dataset.panel === id)
  }
  $('.preview-chat').hidden = !!peer
  $('.conversation').hidden = !peer
  $('.conversation').classList.toggle('compact',peer === 'qwen')
  $('#win-title').textContent = summaries[id][0] + (peer ? ' / ' + (peer === 'claude' ? 'Claude' : 'Qwen') : '')
  $('#tour-caption').textContent = peer ? 'Agents can ask one another for a second opinion and send the result back to your lead.' : summaries[id][1]
}
for (const [i, tab] of tabs.entries()) {
  tab.onclick = () => show(tab.getAttribute('aria-controls'))
  tab.onkeydown = event => {
    const target = {ArrowLeft:(i+tabs.length-1)%tabs.length, ArrowRight:(i+1)%tabs.length, Home:0, End:tabs.length-1}[event.key]
    if (target === undefined) return
    event.preventDefault()
    tabs[target].focus()
    tabs[target].click()
  }
}
for (const button of $$('[data-panel], [data-peer]')) {
  button.onclick = () => {
    show(button.dataset.panel || 'chat',button.dataset.peer)
    if (!button.getClientRects().length) {
      const next = button.dataset.peer ? $('.conversation .back') : $('[role=tab][aria-selected=true]')
      next.focus({preventScroll:true})
    }
  }
}
show('chat')

// Three strands meet at the workspace. Draw once per layout, never on a frame loop.
const canvas = $('.threads canvas')
function draw() {
  const width = canvas.clientWidth, height = canvas.clientHeight
  const scale = Math.min(2,devicePixelRatio || 1)
  canvas.width = Math.round(width*scale)
  canvas.height = Math.round(height*scale)
  const ctx = canvas.getContext('2d')
  ctx.scale(scale,scale)
  ctx.globalCompositeOperation = 'lighter'
  const colors = [[88,147,255],[103,88,247],[76,192,238]]
  for (const side of [0,1]) {
    ctx.save()
    if (side) { ctx.translate(width,0); ctx.scale(-1,1) }
    const glow = ctx.createRadialGradient(0,height*.42,0,0,height*.42,width*.34)
    glow.addColorStop(0,'#233d902d')
    glow.addColorStop(1,'#11246600')
    ctx.fillStyle = glow
    ctx.fillRect(0,0,width/2,height)
    const span = width * (width < 740 ? .44 : .465)
    for(let k=0;k<3;k++) {
      const gradient = ctx.createLinearGradient(0,0,span,0)
      const rgb = colors[k].join(',')
      gradient.addColorStop(0,'rgba('+rgb+',.85)')
      gradient.addColorStop(.4,'rgba('+rgb+',.6)')
      gradient.addColorStop(.84,'rgba('+rgb+',.12)')
      gradient.addColorStop(1,'rgba('+rgb+',0)')
      ctx.strokeStyle=gradient
      for(let j=0;j<46;j++) {
        const v = j/45-.5
        ctx.beginPath()
        for(let sample=0;sample<=130;sample++) {
          const u = sample/130
          const phi = u*6.9 + k*2.094 + (side ? 1.2 : -.5) + v*.8
          const arc = .31 + u*.69 + .063*Math.sin(4.5*u-.4)
          const y = arc + (.135-.05*u)*Math.sin(phi) + v*.126*Math.cos(phi*.77+1.4)
          ctx.lineTo(span*u,height*y)
        }
        ctx.globalAlpha=(.23 + .28*Math.cos(v*3.14)**4) * (width < 740 ? .5 : 1)
        ctx.lineWidth = j%7 === 0 ? .95 : .52
        ctx.stroke()
      }
    }
    ctx.restore()
  }
}
draw()
let timer
window.addEventListener('resize',()=>{ clearTimeout(timer); timer=setTimeout(draw,120) })
